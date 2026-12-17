'use client';

import { Suspense, useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import clsx from 'clsx';
import { Users, PlayCircle, CheckCircle2, UserMinus, TrendingUp, Wallet, Search, FlaskConical, ExternalLink } from 'lucide-react';
import { useFetch, Loading, ErrorBox, PageShell, PageHeader, Crumbs, StatusBadge, ProgressBar, fmtNum, fmtDate, fmtDateTime, linkCls, jumpTo } from '@/components/portal';
import { ReportRegistry, useRegistry, ReportCard, TrendChart, Bars, ShareBars, Kpi, ExportMenu, fmtPeriod } from '@/components/charts';
import { Segmented } from '@/components/filters';
import { useChartColors } from '@/components/theme';
import { downloadExcel, downloadPDF } from '@/lib/export';
import { useWho } from '@/components/who';

const pct = v => (v === null || v === undefined ? '—' : `${v}%`);
const money = v => (v === null || v === undefined ? '—' : `$${Math.round(v).toLocaleString('en-US')}`);
const moneyFmt = v => (v === null || v === undefined ? '' : `$${Math.round(v).toLocaleString('en-US')}`);
const when = v => (v ? fmtDate(v) : '');

function ExportAll({ title, filters, dataAsOf }) {
  const reg = useRegistry();
  return (
    <ExportMenu label="Export report"
      onPDF={() => downloadPDF({ title, reports: reg.all(), filters, dataAsOf })}
      onExcel={() => downloadExcel({ title, sheets: reg.all(), filters, dataAsOf })} />
  );
}

function Fact({ label, children }) {
  return (
    <div className="min-w-0">
      <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-zinc-500">{label}</p>
      <p className="text-sm text-zinc-200 truncate">{children || '—'}</p>
    </div>
  );
}

function Report() {
  const { sku: raw } = useParams();
  const sku = decodeURIComponent(raw);
  const [grain, setGrain] = useState('day');
  const [tests, setTests] = useState(false);
  const [trendView, setTrendView] = useState('flow');
  const { data: d, error, loading } = useFetch(`/portal/class?sku=${encodeURIComponent(sku)}&grain=${grain}${tests ? '&tests=include' : ''}`);
  const [whoEl, who] = useWho(tests ? 'tests=include' : '');
  const whoHere = (title, kind) => who(`${title}: ${d?.section?.title || d?.course?.name || sku}`, { kind, sku });
  const c = useChartColors();

  if (error) return <PageShell><ErrorBox message={error} /></PageShell>;
  if (!d) return <Loading />;

  const s = d.section || {};
  const k = d.kpis;
  const title = s.title || d.course?.name || d.roster[0]?.course || sku;
  const label = `${title} (${sku})${tests ? ' · test enrollments included' : ''}`;
  const periodCol = { key: 'period', label: 'Period', fmt: v => fmtPeriod(v, grain, true) };

  return (
    <PageShell>
      <div className="space-y-2">
        <Crumbs items={[{ label: 'Home', href: '/' }, { label: 'Class reports', href: '/classes' }, { label: title }]} />
      </div>
      <PageHeader eyebrow="Class report" title={title}
        description={[sku, s.term, s.unit, s.start_date && `${fmtDate(s.start_date)}${s.end_date ? ` to ${fmtDate(s.end_date)}` : ''}`].filter(Boolean).join(' · ')}
        actions={<ExportAll title={`Class report: ${title}`} filters={label} dataAsOf={d.data_as_of} />} />

      <section className="card-sm grid grid-cols-2 md:grid-cols-4 xl:grid-cols-8 gap-4 py-4">
        <Fact label="Canvas course">{d.course ? <Link href={`/course/${d.course.id}`} className={linkCls}>Open in Flumen <ExternalLink className="inline w-3 h-3" /></Link> : 'Not in Canvas'}</Fact>
        <Fact label="Program">{d.course?.program}</Fact>
        <Fact label="Instructors">{s.instructors || d.teachers.map(t => t.name).join(', ')}</Fact>
        <Fact label="Program manager">{s.manager}</Fact>
        <Fact label="Modality">{[s.modality, s.course_type].filter(Boolean).join(' · ')}</Fact>
        <Fact label="Tuition">{s.tuition !== undefined && s.tuition !== null ? money(s.tuition) : null}</Fact>
        <Fact label="Seats">{s.max ? `${fmtNum(s.enrolled)} of ${fmtNum(s.max)}${s.min ? ` (min ${s.min})` : ''}` : s.enrolled !== undefined ? `${fmtNum(s.enrolled)} enrolled` : null}</Fact>
        <Fact label="Waitlist">{s.waitlist ? fmtNum(s.waitlist) : 'None'}</Fact>
      </section>

      <div className="card-sm flex flex-wrap items-center gap-3 py-3">
        <span className="text-xs font-semibold uppercase tracking-[0.12em] text-zinc-500">Interval</span>
        <Segmented value={grain} onChange={setGrain} options={[{ value: 'day', label: 'Daily' }, { value: 'week', label: 'Weekly' }, { value: 'month', label: 'Monthly' }]} />
        <span className="text-xs font-semibold uppercase tracking-[0.12em] text-zinc-500 ml-2">Test enrollments</span>
        <Segmented value={tests ? 'in' : 'out'} onChange={v => setTests(v === 'in')} options={[{ value: 'out', label: 'Excluded' }, { value: 'in', label: 'Included' }]} />
        {k.test_enrollments > 0 && <span className="text-xs text-zinc-500 flex items-center gap-1"><FlaskConical className="w-3.5 h-3.5" />{fmtNum(k.test_enrollments)} test enrollment{k.test_enrollments === 1 ? '' : 's'} in this class</span>}
      </div>

      <div className={clsx('space-y-6', loading && 'opacity-60 transition-opacity')}>
        <div className="grid grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6 gap-4">
          <Kpi label="Enrollments" icon={Users} onClick={() => whoHere('Enrolled', 'enrolled')} value={fmtNum(k.enrollments)} sub={`${fmtNum(k.students)} students${k.waitlisted ? ` · ${fmtNum(k.waitlisted)} waitlisted` : ''}`} />
          <Kpi label="In progress" icon={PlayCircle} onClick={() => whoHere('In progress', 'active')} value={fmtNum(k.active)} sub={`${fmtNum(k.in_canvas)} linked to Canvas`} />
          <Kpi label="Completed" icon={CheckCircle2} onClick={() => whoHere('Completed', 'completed')} value={fmtNum(k.completed)} sub={`${pct(k.completion_rate)} of enrollments`} />
          <Kpi label="Dropped" icon={UserMinus} onClick={() => whoHere('Dropped', 'dropped')} value={fmtNum(k.dropped)} sub={`Drop rate ${pct(k.drop_rate)}${k.refunded ? ` · ${fmtNum(k.refunded)} refunded` : ''}`} />
          <Kpi label="Avg Canvas progress" icon={TrendingUp} onClick={() => whoHere('Assignment progress', 'progress')} value={pct(k.avg_progress)} sub={`${fmtNum(k.finished_all)} finished every assignment`} />
          <Kpi label="Registration value" icon={Wallet} onClick={() => jumpTo('roster')} value={money(k.value)} sub={k.owing ? `${fmtNum(k.owing)} still owe a balance` : `${money(k.dropped_value)} dropped`} />
        </div>

        <ReportCard title="Over time" filters={label} dataAsOf={d.data_as_of}
          subtitle={trendView === 'flow' ? 'New registrations, completions and drops' : 'How many were enrolled (registrations less drops)'}
          right={<div className="hidden md:flex" data-no-export>
            <Segmented value={trendView} onChange={setTrendView} options={[{ value: 'flow', label: 'Activity' }, { value: 'enrolled', label: 'Enrolled' }]} />
          </div>}
          table={{ columns: [periodCol, { key: 'registrations', label: 'Registrations', num: true }, { key: 'completions', label: 'Completions', num: true },
            { key: 'drops', label: 'Drops', num: true }, { key: 'enrolled', label: 'Enrolled', num: true }], rows: d.trend }}>
          {trendView === 'flow'
            ? <TrendChart data={d.trend} grain={grain} kind="line" height={300}
                series={[{ key: 'registrations', label: 'Registrations', slot: 1 }, { key: 'completions', label: 'Completions', slot: 2 }, { key: 'drops', label: 'Drops', slot: 0 }]} />
            : <TrendChart data={d.trend} grain={grain} kind="area" height={300} series={[{ key: 'enrolled', label: 'Enrolled', slot: 1 }]} />}
        </ReportCard>

        <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
          <ReportCard title="Status" subtitle="Where every registration stands" filters={label} dataAsOf={d.data_as_of} minH={220}
            table={{ columns: [{ key: 'label', label: 'Status' }, { key: 'value', label: 'Registrations', num: true }], rows: d.status }}>
            <div className="pt-2"><ShareBars items={d.status} colors={[c.series[1], c.series[2], c.series[0], c.series[3], c.axis]} /></div>
          </ReportCard>
          <ReportCard title="How people registered" subtitle="Online store or entered by staff" filters={label} dataAsOf={d.data_as_of} minH={220}
            table={{ columns: [{ key: 'label', label: 'Source' }, { key: 'value', label: 'Registrations', num: true }], rows: d.sources }}>
            <div className="pt-2"><ShareBars items={d.sources} colors={[c.series[0], c.series[1], c.axis]} /></div>
          </ReportCard>
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
          <ReportCard title="Canvas progress" subtitle="Share of published assignments each student in progress or completed has turned in" filters={label} dataAsOf={d.data_as_of}
            table={{ columns: [{ key: 'label', label: 'Progress' }, { key: 'value', label: 'Students', num: true }], rows: d.progress }}
            footer={!d.course ? 'This class has no Canvas course.' : k.with_progress === 0 ? 'No published assignments in the Canvas course yet.' : null}>
            <Bars data={d.progress} labels height={260} series={[{ key: 'value', label: 'Students' }]} />
          </ReportCard>
          <ReportCard title="Last Canvas activity" subtitle="When each student in progress or completed was last active" filters={label} dataAsOf={d.data_as_of}
            table={{ columns: [{ key: 'label', label: 'Last active' }, { key: 'value', label: 'Students', num: true }], rows: d.activity }}>
            <Bars data={d.activity} labels height={260} series={[{ key: 'value', label: 'Students' }]} />
          </ReportCard>
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
          <ReportCard title="Final grades" subtitle="The grade or result CampusCE recorded" filters={label} dataAsOf={d.data_as_of}
            table={{ columns: [{ key: 'label', label: 'Grade' }, { key: 'value', label: 'Registrations', num: true }], rows: d.grades }}>
            <Bars data={d.grades} labels height={260} series={[{ key: 'value', label: 'Registrations', slot: 2 }]} />
          </ReportCard>
          <ReportCard title="How long before dropping" subtitle={`Days between registering and dropping${k.median_days_to_drop !== null ? ` (median ${k.median_days_to_drop} days)` : ''}`} filters={label} dataAsOf={d.data_as_of}
            table={{ columns: [{ key: 'label', label: 'Time enrolled' }, { key: 'value', label: 'Drops', num: true }], rows: d.time_to_drop }}>
            <Bars data={d.time_to_drop} labels height={260} series={[{ key: 'value', label: 'Drops', slot: 0 }]} />
          </ReportCard>
        </div>

        <Roster d={d} label={label} tests={tests} />

        <p className="text-xs text-zinc-500">
          CampusCE data as of {d.data_as_of ? fmtDateTime(d.data_as_of) : '—'} CST (synced every 5 minutes). Enrollments are registrations that are registered or
          dropped; waitlisted and unpaid ones are listed in the roster but not counted. Progress, grades in Canvas and activity come from the Canvas course.
        </p>
      </div>
      {whoEl}
    </PageShell>
  );
}

function Roster({ d, label, tests }) {
  const [show, setShow] = useState('all');
  const [term, setTerm] = useState('');
  const base = useMemo(() => d.roster.filter(r => tests || !r.is_test), [d.roster, tests]);
  const counts = useMemo(() => Object.fromEntries(['Active', 'Completed', 'Dropped'].map(st => [st, base.filter(r => r.status === st).length])), [base]);
  const rows = useMemo(() => {
    const t = term.trim().toLowerCase();
    return base.filter(r => (show === 'all' || (show === 'other' ? !['Active', 'Completed', 'Dropped'].includes(r.status) : r.status === show))
      && (!t || [r.student, r.ce_number, r.order_number].some(v => v && String(v).toLowerCase().includes(t))));
  }, [base, show, term]);
  const table = {
    columns: [
      { key: 'student', label: 'Student' }, { key: 'ce_number', label: 'CampusCE #' }, { key: 'status', label: 'Status' }, { key: 'campusce_status', label: 'CampusCE status' },
      { key: 'registered_at', label: 'Registered', fmt: when }, { key: 'completed_at', label: 'Completed', fmt: when }, { key: 'dropped_at', label: 'Dropped', fmt: when },
      { key: 'grade', label: 'Final grade' }, { key: 'progress', label: 'Canvas progress %', num: true }, { key: 'canvas_grade', label: 'Canvas score %', num: true },
      { key: 'hours_active', label: 'Hours active', num: true }, { key: 'last_activity', label: 'Last Canvas activity', fmt: when }, { key: 'canvas', label: 'Canvas enrollment' },
      { key: 'amount', label: 'Amount', num: true, fmt: moneyFmt }, { key: 'balance', label: 'Order balance', num: true, fmt: moneyFmt },
      { key: 'order_number', label: 'Order' }, { key: 'reg_source', label: 'Source' }, { key: 'changed_by', label: 'Last changed by' },
      { key: 'is_test', label: 'Test enrollment', fmt: v => (v ? 'Yes' : 'No') },
    ],
    rows,
  };
  return (
    <ReportCard anchor="roster" title="Roster" subtitle="Everyone registered in this class, newest first" filters={label} dataAsOf={d.data_as_of} table={table}
      right={<div className="flex flex-wrap items-center gap-2" data-no-export>
        <Segmented value={show} onChange={setShow} options={[{ value: 'all', label: `All ${base.length}` }, { value: 'Active', label: `In progress ${counts.Active}` },
          { value: 'Completed', label: `Completed ${counts.Completed}` }, { value: 'Dropped', label: `Dropped ${counts.Dropped}` }, { value: 'other', label: 'Other' }]} />
        <div className="relative">
          <Search className="w-4 h-4 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input className="select pl-8 w-full sm:w-48" placeholder="Name, CE #, order" value={term} onChange={e => setTerm(e.target.value)} />
        </div>
      </div>}>
      <div className="table-scroll max-h-[560px] rounded-lg border border-surface-3">
        <table className="w-full text-sm">
          <thead><tr className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 text-left">
            {['Student', 'Status', 'Registered', 'Completed / dropped', 'Grade', 'Canvas progress', 'Last activity', 'Amount'].map(h => (
              <th key={h} className={clsx('px-3 py-2 bg-surface-1 border-b border-surface-4 whitespace-nowrap sticky top-0', h === 'Amount' && 'text-right')}>{h}</th>
            ))}
          </tr></thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={8} className="px-3 py-8 text-center text-zinc-500">No one matches.</td></tr>}
            {rows.map(r => (
              <tr key={r.id} className={clsx('hover:bg-surface-3/50', r.is_test && 'text-zinc-500')}>
                <td className="px-3 py-2 border-b border-surface-3 whitespace-nowrap">
                  {r.user_id ? <Link href={`/person/${r.user_id}`} className="font-medium text-zinc-100 hover:text-accent">{r.student}</Link> : <span className="font-medium text-zinc-100">{r.student}</span>}
                  {r.ce_number && <span className="ml-1.5 font-mono text-[11px] text-zinc-500">{r.ce_number}</span>}
                  {r.is_test && <span className="ml-1.5 inline-flex items-center gap-1 rounded-full bg-surface-3 px-2 py-0.5 text-[11px] font-semibold text-zinc-400"><FlaskConical className="w-3 h-3" />Test</span>}
                </td>
                <td className="px-3 py-2 border-b border-surface-3 whitespace-nowrap" title={`CampusCE: ${r.campusce_status} · Canvas: ${r.canvas}`}>
                  <StatusBadge status={r.status} />{r.refunded && <span className="ml-1 text-[11px] text-zinc-500">refunded</span>}
                </td>
                <td className="px-3 py-2 border-b border-surface-3 whitespace-nowrap">{fmtDate(r.registered_at)}</td>
                <td className="px-3 py-2 border-b border-surface-3 whitespace-nowrap">{r.dropped_at || r.completed_at ? fmtDate(r.dropped_at || r.completed_at) : '—'}</td>
                <td className="px-3 py-2 border-b border-surface-3">{r.grade || '—'}</td>
                <td className="px-3 py-2 border-b border-surface-3">{r.progress === null ? <span className="text-zinc-600 text-xs">{r.canvas}</span> : <ProgressBar pct={r.progress} />}</td>
                <td className="px-3 py-2 border-b border-surface-3 whitespace-nowrap">{r.last_activity ? fmtDate(r.last_activity) : r.canvas === 'Not in Canvas' ? '—' : 'Never'}</td>
                <td className="px-3 py-2 border-b border-surface-3 text-right tabular-nums" title={r.balance > 0 ? `Order balance due ${money(r.balance)}` : undefined}>
                  {money(r.amount)}{r.balance > 0 && <span className="ml-1 text-[11px] text-amber-500">owes</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </ReportCard>
  );
}

export default function ClassReportPage() {
  return (
    <Suspense fallback={null}>
      <ReportRegistry>
        <Report />
      </ReportRegistry>
    </Suspense>
  );
}
