'use client';

import { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { CalendarX2, CalendarCheck2, CalendarClock, CalendarDays, HelpCircle, Hourglass } from 'lucide-react';
import { useFetch, ErrorBox, Loading, PageShell, PageHeader, fmtNum, fmtDateTime, jumpTo } from '@/components/portal';
import { ReportRegistry, useRegistry, ReportCard, TrendChart, Bars, ShareBars, Kpi, ExportMenu, fmtPeriod } from '@/components/charts';
import { FilterBar, useFilters, describe } from '@/components/filters';
import { useChartColors } from '@/components/theme';
import ListTable from '@/components/ListTable';
import { downloadExcel, downloadPDF } from '@/lib/export';

const TYPE_LABEL = { Microcertificate: 'Microcertificates', 'MC program course': 'MC program courses (10K)', 'Short course': 'CLA short courses', Course: 'Other courses' };
const pct = v => (v === null || v === undefined ? '—' : `${v}%`);
const BUCKET_COLS = [
  { key: 'expired_open', label: 'Expired, not completed', num: true },
  { key: 'expired_done', label: 'Expired, completed', num: true },
  { key: 'expiring', label: 'Expiring in 30 days', num: true },
  { key: 'open', label: 'Access open', num: true },
  { key: 'done_open', label: 'Completed, access open', num: true },
];

function ExportAll({ title, filters, dataAsOf }) {
  const reg = useRegistry();
  return (
    <ExportMenu label="Export dashboard"
      onPDF={() => downloadPDF({ title, reports: reg.all(), filters, dataAsOf })}
      onExcel={() => downloadExcel({ title, sheets: reg.all(), filters, dataAsOf })} />
  );
}

function Dashboard() {
  const { f, set, query, scope } = useFilters();
  const sp = useSearchParams();
  const type = sp.get('type') || '';
  const status = sp.get('access') || '';
  const { data: d, error, loading } = useFetch(`/portal/access?${query}${type ? `&type=${encodeURIComponent(type)}` : ''}`);
  const c = useChartColors();

  if (error) return <PageShell><ErrorBox message={error} /></PageShell>;
  const programs = d?.programs || [];
  const courses = d?.courses || [];
  const label = [describe(f, { programs, courses, scope }), type && `Type: ${TYPE_LABEL[type] || type}`].filter(Boolean).join(' · ');

  const header = (
    <PageHeader eyebrow="Insights" title="Access & expiry"
      description="Each registration's access end date in CampusCE: whose access has expired with or without completing, whose runs out soon and who still has time. The date range applies to the access end date; dropped registrations are left out."
      actions={d && <ExportAll title="Access and expiry" filters={label} dataAsOf={d.data_as_of} />} />
  );
  if (!d && loading) return <PageShell>{header}<Loading /></PageShell>;

  const k = d.kpis;
  const show = bucket => { set({ access: bucket }); document.getElementById('access-records')?.scrollIntoView({ behavior: 'smooth' }); };
  const listExtra = new URLSearchParams({ ...(f.from && { from: f.from }), ...(f.to && { to: f.to }), ...(f.course && { course: f.course }), ...(f.tests && { tests: 'include' }), ...(type && { kind: type }) }).toString();
  const typeSelect = (
    <label className="flex flex-col gap-1">
      <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">Type</span>
      <select className="select" value={type} onChange={e => set({ type: e.target.value })}>
        <option value="">All types</option>
        {d.types.map(t => <option key={t} value={t}>{TYPE_LABEL[t] || t}</option>)}
      </select>
    </label>
  );
  const share = [
    { label: 'Expired, not completed', value: k.expired_open },
    { label: 'Expired, completed', value: k.expired_done },
    { label: 'Expiring in 30 days', value: k.expiring },
    { label: 'Access open', value: k.open },
    { label: 'Completed, access open', value: k.done_open },
  ];

  return (
    <PageShell>
      {header}
      <FilterBar f={f} set={set} programs={programs} courses={courses} right={typeSelect} />

      <div className={loading ? 'opacity-60 transition-opacity space-y-6' : 'space-y-6'}>
        <div className="grid grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6 gap-4">
          <Kpi label="Expired without completion" icon={CalendarX2} value={fmtNum(k.expired_open)} onClick={() => show('Expired, not completed')}
            sub={k.expired ? `${pct(k.expired_open_rate)} of expired access` : 'Access ended, course not completed'} />
          <Kpi label="Expired with completion" icon={CalendarCheck2} value={fmtNum(k.expired_done)} onClick={() => show('Expired, completed')}
            sub={k.done_after_end ? `${fmtNum(k.done_after_end)} completed after their access end date` : 'Completed, access has ended'} />
          <Kpi label="Expiring in 30 days" icon={CalendarClock} value={fmtNum(k.expiring)} onClick={() => show('Expiring in 30 days')} sub="Not completed yet" />
          <Kpi label="Access open" icon={CalendarDays} value={fmtNum(k.open + k.done_open)} onClick={() => show('Access open')}
            sub={`${fmtNum(k.open)} in progress · ${fmtNum(k.done_open)} already completed`} />
          <Kpi label="Average access period" icon={Hourglass} onClick={() => jumpTo('access-length')} value={k.avg_days === null ? '—' : `${fmtNum(k.avg_days)} days`} sub="Registration to access end" />
          <Kpi label="No access date" icon={HelpCircle} value={k.no_date === null ? '—' : fmtNum(k.no_date)} onClick={k.no_date ? () => show('No access date') : undefined}
            sub={k.no_date === null ? 'Not shown with a date range' : 'CampusCE has no access end date'} />
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
          <ReportCard className="xl:col-span-2" title="Access ending over time" subtitle="Registrations by the period their access ends; past periods split by whether they completed"
            filters={label} dataAsOf={d.data_as_of}
            table={{ columns: [{ key: 'period', label: 'Access ends', fmt: v => fmtPeriod(v, f.grain, true) }, ...BUCKET_COLS], rows: d.trend }}>
            <TrendChart data={d.trend} grain={f.grain} kind="bar" stacked height={300}
              series={[{ key: 'expired_open', label: 'Expired, not completed', slot: 0 }, { key: 'expired_done', label: 'Expired, completed', slot: 2 },
                       { key: 'expiring', label: 'Expiring in 30 days', slot: 3 }, { key: 'open', label: 'Access open', slot: 1 }, { key: 'done_open', label: 'Completed, access open', slot: 4 }]} />
          </ReportCard>
          <ReportCard title="Where access stands" subtitle="Registrations with an access end date" filters={label} dataAsOf={d.data_as_of} minH={220}
            table={{ columns: [{ key: 'label', label: 'Access' }, { key: 'value', label: 'Registrations', num: true }], rows: share }}>
            <div className="pt-2"><ShareBars items={share} colors={[c.series[0], c.series[2], c.series[3], c.series[1], c.axis]} /></div>
          </ReportCard>
        </div>

        <ReportCard title="By course" subtitle="Courses (SKUs) with access end dates, most expirations first" filters={label} dataAsOf={d.data_as_of}
          table={{ columns: [
            { key: 'name', label: 'Course', link: { key: 'id', href: r => `/course/${r.id}` } }, { key: 'sku', label: 'SKU' },
            ...BUCKET_COLS, { key: 'expired_open_rate', label: 'Expired without completion %', num: true, fmt: pct },
            { key: 'avg_days', label: 'Avg days of access', num: true },
          ], rows: d.by_course }}>
          <Bars data={d.by_course.slice(0, 15)} category="name" horizontal catWidth={320} stacked
            series={[{ key: 'expired_open', label: 'Expired, not completed', slot: 0 }, { key: 'expired_done', label: 'Expired, completed', slot: 2 }, { key: 'expiring', label: 'Expiring in 30 days', slot: 3 }, { key: 'open', label: 'Access open', slot: 1 }]}
            onClick={x => { const id = x?.payload?.id || x?.id; if (id) set({ course: String(id) }); }} />
        </ReportCard>

        <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
          <ReportCard className="xl:col-span-2" title="By CampusCE unit" filters={label} dataAsOf={d.data_as_of}
            table={{ columns: [{ key: 'label', label: 'Unit' }, ...BUCKET_COLS, { key: 'expired_open_rate', label: 'Expired without completion %', num: true, fmt: pct }], rows: d.by_unit }}>
            <Bars data={d.by_unit} horizontal catWidth={260} stacked
              series={[{ key: 'expired_open', label: 'Expired, not completed', slot: 0 }, { key: 'expired_done', label: 'Expired, completed', slot: 2 }, { key: 'expiring', label: 'Expiring in 30 days', slot: 3 }, { key: 'open', label: 'Access open', slot: 1 }]} />
          </ReportCard>
          <ReportCard anchor="access-length" title="Length of access" subtitle="From registration to access end" filters={label} dataAsOf={d.data_as_of} minH={220}
            table={{ columns: [{ key: 'label', label: 'Access period' }, { key: 'value', label: 'Registrations', num: true }], rows: d.lengths }}>
            <Bars data={d.lengths} labels series={[{ key: 'value', label: 'Registrations' }]} height={240} />
          </ReportCard>
        </div>

        <div className="space-y-3" id="access-records">
          <div>
            <h2 className="section-title">Access records</h2>
            <p className="text-xs text-zinc-500 mt-0.5">One row per registration, with its access end date and whether it was completed. Pick an access state in the list (or click a number above), search by name, CampusCE # or SKU, and export every matching row.</p>
          </div>
          <ListTable key={`${scope}-${f.group}-${listExtra}-${status}`} type="access" group={f.group} extra={listExtra}
            initialStatus={status} initialSort="access_ends" initialDir={status === 'Expiring in 30 days' || status === 'Access open' ? 'asc' : 'desc'} filtersLabel={label} />
        </div>

        {d.data_as_of && <p className="text-xs text-zinc-500">CampusCE data as of {fmtDateTime(d.data_as_of)} CST (synced every 5 minutes). The access end date is the one CampusCE keeps on each registration; completed means CampusCE has a completion date or a grade. Courses whose sections have no access period in CampusCE show under No access date.</p>}
      </div>
    </PageShell>
  );
}

export default function AccessPage() {
  return (
    <Suspense fallback={null}>
      <ReportRegistry>
        <Dashboard />
      </ReportRegistry>
    </Suspense>
  );
}
