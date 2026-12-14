'use client';

import { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { CalendarPlus, Receipt, BadgePercent, AlertCircle, Users } from 'lucide-react';
import { useFetch, ErrorBox, Loading, PageShell, PageHeader, fmtNum, fmtDate, fmtDateTime } from '@/components/portal';
import { ReportRegistry, useRegistry, ReportCard, TrendChart, Bars, ShareBars, Kpi, ExportMenu, fmtPeriod } from '@/components/charts';
import { FilterBar, useFilters, describe } from '@/components/filters';
import { useChartColors } from '@/components/theme';
import ListTable from '@/components/ListTable';
import { downloadExcel, downloadPDF } from '@/lib/export';

const TYPE_LABEL = { Microcertificate: 'Microcertificates', 'MC program course': 'MC program courses (10K)', 'Short course': 'CLA short courses', Course: 'Other courses' };
const money = v => (v === null || v === undefined ? '—' : `${v < 0 ? '-' : ''}$${fmtNum(Math.round(Math.abs(v)))}`);
const plural = (n, one, many = `${one}s`) => `${fmtNum(n)} ${n === 1 ? one : many}`;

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
  const category = sp.get('category') || '';
  const { data: d, error, loading } = useFetch(`/portal/fees?${query}${type ? `&type=${encodeURIComponent(type)}` : ''}`);
  const c = useChartColors();

  if (error) return <PageShell><ErrorBox message={error} /></PageShell>;
  const programs = d?.programs || [];
  const courses = d?.courses || [];
  const label = [describe(f, { programs, courses, scope }), type && `Type: ${TYPE_LABEL[type] || type}`].filter(Boolean).join(' · ');

  const header = (
    <PageHeader eyebrow="Insights" title="Fees & extensions"
      description="Fee and discount lines CampusCE adds to registrations: course extensions (the 50% charge for extending a course), other fees such as retake, registration and certificate fees, and discounts and scholarships. The date range applies to the date the line was added."
      actions={d && <ExportAll title="Fees and extensions" filters={label} dataAsOf={d.data_as_of} />} />
  );
  if (!d && loading) return <PageShell>{header}<Loading /></PageShell>;

  const k = d.kpis;
  const show = cat => { set({ category: cat }); document.getElementById('fee-records')?.scrollIntoView({ behavior: 'smooth' }); };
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
  // discounts are stored as negative amounts; charts show what was given
  const trend = d.trend.map(r => ({ ...r, disc_given: -r.disc_amt }));
  const byCourse = d.by_course.map(r => ({ ...r, disc_given: -r.disc_amt }));
  const payItems = d.fee_payment.map(r => ({ label: r.label, value: r.value }));
  const payColors = { Paid: c.series[1], 'Balance due': c.series[0], 'No payment': c.series[3], 'Dropped or cancelled': c.axis };

  return (
    <PageShell>
      {header}
      <FilterBar f={f} set={set} programs={programs} courses={courses} right={typeSelect} />

      <div className={loading ? 'opacity-60 transition-opacity space-y-6' : 'space-y-6'}>
        <div className="grid grid-cols-2 lg:grid-cols-3 2xl:grid-cols-5 gap-4">
          <Kpi label="Course extensions" icon={CalendarPlus} value={fmtNum(k.ext_n)} onClick={() => show('Extension')}
            sub={k.ext_n ? `${money(k.ext_amt)} charged · ${plural(k.ext_students, 'student')} · ${fmtNum(k.ext_paid)} paid${k.ext_due ? ` · ${fmtNum(k.ext_due)} with balance due` : ''}` : 'No extensions in this view'} />
          <Kpi label="Other fees" icon={Receipt} value={fmtNum(k.fee_n)} onClick={() => show('')}
            sub={`${money(k.fee_amt)} charged · ${plural(k.fee_students, 'student')} with any fee`} />
          <Kpi label="Fees on orders with a balance" icon={AlertCircle} value={fmtNum(k.fee_due_n)} onClick={k.fee_due_n ? () => show('') : undefined}
            sub={k.fee_due_n ? `${money(k.fee_due_amt)} in fees on unpaid orders` : 'Every fee order is settled'} />
          <Kpi label="Discounts & scholarships" icon={BadgePercent} value={fmtNum(k.disc_n)} onClick={() => show('')}
            sub={`${money(-k.disc_amt)} given · ${plural(k.disc_students, 'student')}`} />
          <Kpi label="Fee and discount lines" icon={Users} value={fmtNum(k.lines)} sub="Every line in this view" />
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
          <ReportCard className="xl:col-span-2" title="Fees and discounts over time" subtitle="Dollars by the period the line was added; discounts shown as the amount given"
            filters={label} dataAsOf={d.data_as_of}
            table={{ columns: [{ key: 'period', label: 'Added', fmt: v => fmtPeriod(v, f.grain, true) },
              { key: 'ext_n', label: 'Extensions', num: true }, { key: 'ext_amt', label: 'Extension $', num: true, fmt: money },
              { key: 'fee_n', label: 'Other fees', num: true }, { key: 'fee_amt', label: 'Other fee $', num: true, fmt: money },
              { key: 'disc_n', label: 'Discounts', num: true }, { key: 'disc_given', label: 'Discount $ given', num: true, fmt: money }], rows: trend }}>
            <TrendChart data={trend} grain={f.grain} kind="bar" height={300} valueFmt={money}
              series={[{ key: 'ext_amt', label: 'Extensions', slot: 0 }, { key: 'fee_amt', label: 'Other fees', slot: 2 }, { key: 'disc_given', label: 'Discounts given', slot: 1 }]} />
          </ReportCard>
          <ReportCard title="Fee payment" subtitle="Fee lines by where the registration's order stands" filters={label} dataAsOf={d.data_as_of} minH={220}
            table={{ columns: [{ key: 'label', label: 'Order payment' }, { key: 'value', label: 'Fee lines', num: true }, { key: 'amount', label: 'Fee $', num: true, fmt: money }], rows: d.fee_payment }}>
            <div className="pt-2"><ShareBars items={payItems} colors={payItems.map(i => payColors[i.label])} /></div>
          </ReportCard>
        </div>

        <ReportCard title="By category" subtitle="Click a category to list its lines" filters={label} dataAsOf={d.data_as_of}
          table={{ columns: [{ key: 'label', label: 'Category' }, { key: 'lines', label: 'Lines', num: true }, { key: 'amount', label: 'Amount', num: true, fmt: money },
            { key: 'students', label: 'Students', num: true }, { key: 'paid', label: 'Order paid', num: true }, { key: 'balance_due', label: 'Balance due', num: true }], rows: d.by_category }}>
          <Bars data={d.by_category} horizontal catWidth={180} labels series={[{ key: 'lines', label: 'Lines' }]}
            onClick={x => { const l = x?.payload?.label || x?.label; if (l) show(l); }} />
        </ReportCard>

        <ReportCard title="By course" subtitle="Courses (SKUs) with fee or discount lines, most extensions first" filters={label} dataAsOf={d.data_as_of}
          table={{ columns: [
            { key: 'name', label: 'Course', link: { key: 'id', href: r => `/course/${r.id}` } }, { key: 'sku', label: 'SKU' },
            { key: 'ext_n', label: 'Extensions', num: true }, { key: 'ext_amt', label: 'Extension $', num: true, fmt: money },
            { key: 'fee_n', label: 'Other fees', num: true }, { key: 'fee_amt', label: 'Other fee $', num: true, fmt: money },
            { key: 'disc_n', label: 'Discounts', num: true }, { key: 'disc_given', label: 'Discount $ given', num: true, fmt: money },
            { key: 'fee_balance_due', label: 'Fees with balance due', num: true },
          ], rows: byCourse }}>
          <Bars data={byCourse.slice(0, 15)} category="name" horizontal catWidth={320} stacked
            series={[{ key: 'ext_n', label: 'Extensions', slot: 0 }, { key: 'fee_n', label: 'Other fees', slot: 2 }, { key: 'disc_n', label: 'Discounts', slot: 1 }]}
            onClick={x => { const id = x?.payload?.id || x?.id; if (id) set({ course: String(id) }); }} />
        </ReportCard>

        <ReportCard title="Fees and discounts by name" subtitle="Each fee or discount as CampusCE names it" filters={label} dataAsOf={d.data_as_of}
          table={{ columns: [{ key: 'category', label: 'Category' }, { key: 'label', label: 'Fee or discount' }, { key: 'description', label: 'Description' },
            { key: 'lines', label: 'Lines', num: true }, { key: 'amount', label: 'Amount', num: true, fmt: money },
            { key: 'first_added', label: 'First added', fmt: v => (v ? fmtDate(v) : '') }, { key: 'last_added', label: 'Last added', fmt: v => (v ? fmtDate(v) : '') }], rows: d.by_item }}>
          <Bars data={d.by_item.slice(0, 15)} horizontal catWidth={300} labels series={[{ key: 'lines', label: 'Lines' }]} />
        </ReportCard>

        <div className="space-y-3" id="fee-records">
          <div>
            <h2 className="section-title">Fee and discount records</h2>
            <p className="text-xs text-zinc-500 mt-0.5">One row per fee or discount line, with the student, course and where their order&apos;s payment stands. Pick a category in the list (or click a number above), search by name, CampusCE #, SKU, order # or fee name, and export every matching row.</p>
          </div>
          <ListTable key={`${scope}-${f.group}-${listExtra}-${category}`} type="fees" group={f.group} extra={listExtra}
            initialStatus={category} initialSort="added" initialDir="desc" filtersLabel={label} />
        </div>

        {d.data_as_of && <p className="text-xs text-zinc-500">CampusCE data as of {fmtDateTime(d.data_as_of)} CST (synced every 5 minutes). An extension is a fee line CampusCE describes as a charge for extending a course. CampusCE records payments per order, not per fee line, so payment shows whether the order the fee sits on is paid, has a balance, or was dropped or cancelled. Fees on registrations that never became enrollments (not paid, cancelled) are included.</p>}
      </div>
    </PageShell>
  );
}

export default function FeesPage() {
  return (
    <Suspense fallback={null}>
      <ReportRegistry>
        <Dashboard />
      </ReportRegistry>
    </Suspense>
  );
}
