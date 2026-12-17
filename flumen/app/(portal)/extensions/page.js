'use client';

import { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { CalendarPlus, CircleDollarSign, PlayCircle, CalendarX2, CheckCircle2, XCircle } from 'lucide-react';
import { useFetch, ErrorBox, Loading, PageShell, PageHeader, fmtNum, fmtDate, fmtDateTime, jumpTo } from '@/components/portal';
import { ReportRegistry, useRegistry, ReportCard, TrendChart, Bars, ShareBars, Kpi, ExportMenu, fmtPeriod } from '@/components/charts';
import { FilterBar, useFilters, describe } from '@/components/filters';
import { useChartColors } from '@/components/theme';
import ListTable from '@/components/ListTable';
import { downloadExcel, downloadPDF } from '@/lib/export';

const TYPE_LABEL = { Microcertificate: 'Microcertificates', 'MC program course': 'MC program courses (10K)', 'Short course': 'CLA short courses', Course: 'Other courses' };
const money = v => (v === null || v === undefined ? '—' : `${v < 0 ? '-' : ''}$${fmtNum(Math.round(Math.abs(v)))}`);
const plural = (n, one, many = `${one}s`) => `${fmtNum(n)} ${n === 1 ? one : many}`;
const STATUS_COLS = [
  { key: 'in_progress', label: 'In progress', num: true },
  { key: 'expiring', label: 'Expiring in 30 days', num: true },
  { key: 'expired', label: 'Expired, not completed', num: true },
  { key: 'completed', label: 'Completed', num: true },
  { key: 'not_paid', label: 'Not paid', num: true },
  { key: 'dropped', label: 'Dropped or cancelled', num: true },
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
  const status = sp.get('status') || '';
  const { data: d, error, loading } = useFetch(`/portal/extensions?${query}${type ? `&type=${encodeURIComponent(type)}` : ''}`);
  const c = useChartColors();

  if (error) return <PageShell><ErrorBox message={error} /></PageShell>;
  const programs = d?.programs || [];
  const courses = d?.courses || [];
  const label = [describe(f, { programs, courses, scope }), type && `Type: ${TYPE_LABEL[type] || type}`].filter(Boolean).join(' · ');

  const header = (
    <PageHeader eyebrow="Insights" title="Extensions"
      description="Students who paid to extend a course. Self-paced college courses carry the extension as a charge (50% of the course) on the student's own registration; CLA sells it as a separate extension section whose fee names the microcertificate, and it is shown here against the student's registration in that microcertificate. Each row shows who, which course, when it was extended, whether it was paid, and where the course stands now. The date range applies to the date of the extension."
      actions={d && <ExportAll title="Extensions" filters={label} dataAsOf={d.data_as_of} />} />
  );
  if (!d && loading) return <PageShell>{header}<Loading /></PageShell>;

  const k = d.kpis;
  const show = s => { set({ status: s }); document.getElementById('extension-records')?.scrollIntoView({ behavior: 'smooth' }); };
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
  const statusColors = { 'In progress': c.series[1], 'Expiring in 30 days': c.series[3], 'Expired, not completed': c.series[0], Completed: c.series[2], 'Not paid': c.series[4], 'Dropped or cancelled': c.axis };
  const payColors = { Paid: c.series[1], 'Balance due': c.series[0], 'No payment': c.series[3], 'Dropped or cancelled': c.axis };
  const statusItems = d.statuses.filter(s => s.value);
  const payItems = d.payment.map(r => ({ label: r.label, value: r.value }));

  return (
    <PageShell>
      {header}
      <FilterBar f={f} set={set} programs={programs} courses={courses} right={typeSelect} />

      <div className={loading ? 'opacity-60 transition-opacity space-y-6' : 'space-y-6'}>
        <div className="grid grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6 gap-4">
          <Kpi label="Extensions" icon={CalendarPlus} value={fmtNum(k.extensions)} onClick={() => show('')}
            sub={`${plural(k.students, 'student')} · ${plural(k.courses, 'course')}`} />
          <Kpi label="Charged" icon={CircleDollarSign} value={money(k.charged)} onClick={() => jumpTo('ext-payment')}
            sub={`${fmtNum(k.paid)} paid (${money(k.paid_amt)})${k.due ? ` · ${fmtNum(k.due)} with ${money(k.due_amt)} due` : ''}`} />
          <Kpi label="In progress" icon={PlayCircle} value={fmtNum(k.in_progress + k.expiring)} onClick={() => show('In progress')}
            sub={k.expiring ? `${fmtNum(k.expiring)} expiring in 30 days` : 'Extended access still open'} />
          <Kpi label="Expired, not completed" icon={CalendarX2} value={fmtNum(k.expired)} onClick={() => show('Expired, not completed')}
            sub="Extended access has run out" />
          <Kpi label="Completed" icon={CheckCircle2} value={fmtNum(k.completed)} onClick={() => show('Completed')}
            sub="Completed after extending" />
          <Kpi label="Dropped or cancelled" icon={XCircle} value={fmtNum(k.dropped + k.not_paid)} onClick={() => show('Dropped or cancelled')}
            sub={k.not_paid ? `${fmtNum(k.not_paid)} never paid` : 'Extension charge not kept'} />
        </div>

        <div className="space-y-3" id="extension-records">
          <div>
            <h2 className="section-title">Who has extended</h2>
            <p className="text-xs text-zinc-500 mt-0.5">One row per extension: the student, the course, when it was extended and what it cost, whether the order is paid, and where the course stands now (access end, days left, completion, grade, Canvas score and last activity). Pick a status in the list (or click a number above), search by name, CampusCE #, SKU or order #, and export every matching row.</p>
          </div>
          <ListTable key={`${scope}-${f.group}-${listExtra}-${status}`} type="extensions" group={f.group} extra={listExtra}
            initialStatus={status} initialSort="extended" initialDir="desc" filtersLabel={label} />
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
          <ReportCard className="xl:col-span-2" title="Extensions over time" subtitle="By the period the extension was added"
            filters={label} dataAsOf={d.data_as_of}
            table={{ columns: [{ key: 'period', label: 'Extended', fmt: v => fmtPeriod(v, f.grain, true) }, { key: 'extensions', label: 'Extensions', num: true },
              { key: 'paid', label: 'Paid', num: true }, { key: 'charged', label: 'Charged', num: true, fmt: money }], rows: d.trend }}>
            <TrendChart data={d.trend} grain={f.grain} kind="bar" height={280}
              series={[{ key: 'extensions', label: 'Extensions', slot: 0 }, { key: 'paid', label: 'Paid', slot: 1 }]} />
          </ReportCard>
          <ReportCard title="Where they stand" subtitle="Extended registrations by their status now" filters={label} dataAsOf={d.data_as_of} minH={220}
            table={{ columns: [{ key: 'label', label: 'Status' }, { key: 'value', label: 'Extensions', num: true }], rows: d.statuses }}>
            <div className="pt-2"><ShareBars items={statusItems} colors={statusItems.map(i => statusColors[i.label])} /></div>
          </ReportCard>
        </div>

        <ReportCard title="By course" subtitle="Courses (SKUs) students extended, most extensions first" filters={label} dataAsOf={d.data_as_of}
          table={{ columns: [
            { key: 'name', label: 'Course', link: { key: 'id', href: r => `/course/${r.id}` } }, { key: 'sku', label: 'SKU' },
            { key: 'extensions', label: 'Extensions', num: true }, { key: 'students', label: 'Students', num: true },
            { key: 'charged', label: 'Charged', num: true, fmt: money }, { key: 'paid', label: 'Paid', num: true },
            ...STATUS_COLS, { key: 'last_extended', label: 'Last extended', fmt: v => (v ? fmtDate(v) : '') },
          ], rows: d.by_course }}>
          <Bars data={d.by_course.slice(0, 15)} category="name" horizontal catWidth={320} stacked
            series={[{ key: 'in_progress', label: 'In progress', slot: 1 }, { key: 'expiring', label: 'Expiring in 30 days', slot: 3 }, { key: 'expired', label: 'Expired, not completed', slot: 0 },
                     { key: 'completed', label: 'Completed', slot: 2 }, { key: 'dropped', label: 'Dropped or cancelled', color: c.axis }]}
            onClick={x => { const id = x?.payload?.id || x?.id; if (id) set({ course: String(id) }); }} />
        </ReportCard>

        <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
          <ReportCard className="xl:col-span-2" title="By CampusCE unit" filters={label} dataAsOf={d.data_as_of}
            table={{ columns: [{ key: 'label', label: 'Unit' }, { key: 'extensions', label: 'Extensions', num: true }, { key: 'students', label: 'Students', num: true },
              { key: 'charged', label: 'Charged', num: true, fmt: money }], rows: d.by_unit }}>
            <Bars data={d.by_unit} horizontal catWidth={260} labels series={[{ key: 'extensions', label: 'Extensions' }]} />
          </ReportCard>
          <ReportCard anchor="ext-payment" title="Payment" subtitle="Extensions by where the registration's order stands" filters={label} dataAsOf={d.data_as_of} minH={220}
            table={{ columns: [{ key: 'label', label: 'Order payment' }, { key: 'value', label: 'Extensions', num: true }, { key: 'amount', label: 'Charged', num: true, fmt: money }], rows: d.payment }}>
            <div className="pt-2"><ShareBars items={payItems} colors={payItems.map(i => payColors[i.label])} /></div>
          </ReportCard>
        </div>

        {d.data_as_of && <p className="text-xs text-zinc-500">CampusCE data as of {fmtDateTime(d.data_as_of)} CST (synced every 5 minutes). An extension is a fee line CampusCE describes as a charge for extending a course; it sits on the student&apos;s own registration, so the access end date shown is the extended one (CampusCE does not keep the original date). For CLA, staff move the access end date on the microcertificate registration; Check flags a CLA extension whose microcertificate access ended before the extension was bought and was not moved. Payment is per order in CampusCE, not per fee line; a CLA student's extensions all sit on one extension-section order, so its payment covers all of them. Status: dropped or cancelled and not paid come from CampusCE; completed means a completion date or grade; otherwise it is placed by the access end date.</p>}
      </div>
    </PageShell>
  );
}

export default function ExtensionsPage() {
  return (
    <Suspense fallback={null}>
      <ReportRegistry>
        <Dashboard />
      </ReportRegistry>
    </Suspense>
  );
}
