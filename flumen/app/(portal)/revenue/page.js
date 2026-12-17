'use client';

import { Suspense, useMemo, useState } from 'react';
import Link from 'next/link';
import clsx from 'clsx';
import { DollarSign, RotateCcw, Receipt, Wallet, Gift, AlertCircle, Search } from 'lucide-react';
import { useFetch, Loading, ErrorBox, PageShell, PageHeader, fmtNum, fmtDate, fmtDateTime, jumpTo } from '@/components/portal';
import { ReportRegistry, useRegistry, ReportCard, TrendChart, Bars, ShareBars, Kpi, ExportMenu, fmtPeriod } from '@/components/charts';
import { FilterBar, useFilters, describe, Segmented, GRAIN_LABEL } from '@/components/filters';
import { useChartColors } from '@/components/theme';
import { downloadExcel, downloadPDF } from '@/lib/export';

const money = v => (v === null || v === undefined ? '—' : `$${Math.round(v).toLocaleString('en-US')}`);
const moneyFmt = v => (v === null || v === undefined ? '' : `$${Math.round(v).toLocaleString('en-US')}`);
const shortMoney = v => (Math.abs(v) >= 1000 ? `$${Math.round(v / 1000).toLocaleString('en-US')}k` : `$${Math.round(v)}`);

function ExportAll({ title, filters, dataAsOf }) {
  const reg = useRegistry();
  return (
    <ExportMenu label="Export all"
      onPDF={() => downloadPDF({ title, reports: reg.all(), filters, dataAsOf })}
      onExcel={() => downloadExcel({ title, sheets: reg.all(), filters, dataAsOf })} />
  );
}

function Dashboard() {
  const { f, set, query, scope } = useFilters();
  const { data: d, error, loading } = useFetch(`/portal/revenue?${query}`);
  const c = useChartColors();
  const [trendMetric, setTrendMetric] = useState('flow');
  const [ledgerKind, setLedgerKind] = useState('all');
  const showLedger = kind => {
    setLedgerKind(kind);
    document.getElementById('payments-ledger')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const label = describe(f, { programs: d?.programs || [], courses: d?.courses || [], scope });

  const header = (
    <PageHeader eyebrow="Insights" title="Revenue & payments"
      description="Payments, refunds, balances still owed and how full sections are, straight from CampusCE. Every chart follows the filters and can be exported."
      actions={d && <ExportAll title="Revenue and payments" filters={label} dataAsOf={d.data_as_of} />} />
  );
  if (error) return <PageShell>{header}<ErrorBox message={error} /></PageShell>;
  if (!d) return <PageShell>{header}<Loading /></PageShell>;

  const k = d.kpis;
  const grainName = GRAIN_LABEL[f.grain].toLowerCase();
  const periodCol = { key: 'period', label: 'Period', fmt: v => fmtPeriod(v, f.grain, true) };

  return (
    <PageShell>
      {header}
      <FilterBar f={f} set={set} programs={d.programs} courses={d.courses} />
      <div className={clsx('space-y-6', loading && 'opacity-60 transition-opacity')}>
        <div className="grid grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6 gap-4">
          <Kpi label="Payments received" icon={DollarSign} onClick={() => showLedger('Real payment')} value={money(k.received)} sub={`${fmtNum(k.payments)} payments · ${fmtNum(k.orders_paid)} orders`} />
          <Kpi label="Refunded" icon={RotateCcw} onClick={() => showLedger('Refunded')} value={money(k.refunded)} sub={`${fmtNum(k.refunds)} refunds · net ${money(k.net)}`} />
          <Kpi label="Average order" icon={Receipt} onClick={() => showLedger('Real payment')} value={money(k.avg_order)} sub="Payments received per paid order" />
          <Kpi label="Registration value" icon={Wallet} onClick={() => jumpTo('value-courses')} value={money(k.registration_value)} sub={`${fmtNum(k.registrations)} registrations · ${money(k.dropped_value)} dropped`} />
          <Kpi label="Still owed" icon={AlertCircle} onClick={() => jumpTo('unpaid')} value={money(k.owed)} sub={`${fmtNum(k.owed_registrations)} registrations on ${fmtNum(k.owed_orders)} orders`} />
          <Kpi label="Waived" icon={Gift} onClick={() => showLedger('Waived (no money)')} value={money(k.waived)} sub={`${money(k.voided)} voided payments`} />
        </div>

        <ReportCard title="Payments over time" filters={label} dataAsOf={d.data_as_of}
          subtitle={trendMetric === 'flow' ? `Payments received and refunds, ${grainName}` : `Running total of payments less refunds, ${grainName}`}
          right={<div className="hidden md:flex" data-no-export>
            <Segmented value={trendMetric} onChange={setTrendMetric} options={[{ value: 'flow', label: 'Per period' }, { value: 'cumulative', label: 'Cumulative' }]} />
          </div>}
          table={{ columns: [periodCol, { key: 'received', label: 'Received', num: true, fmt: moneyFmt }, { key: 'refunded', label: 'Refunded', num: true, fmt: moneyFmt },
            { key: 'net', label: 'Net', num: true, fmt: moneyFmt }, { key: 'orders', label: 'Paid orders', num: true }, { key: 'cumulative', label: 'Running net', num: true, fmt: moneyFmt }], rows: d.trend }}>
          {trendMetric === 'flow'
            ? <TrendChart data={d.trend} grain={f.grain} kind="bar" height={320} valueFmt={shortMoney}
                series={[{ key: 'received', label: 'Received', slot: 1 }, { key: 'refunded', label: 'Refunded', slot: 0 }]} />
            : <TrendChart data={d.trend} grain={f.grain} kind="area" height={320} valueFmt={shortMoney} series={[{ key: 'cumulative', label: 'Running net', slot: 1 }]} />}
        </ReportCard>

        <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
          <ReportCard className="xl:col-span-2" title="Registration value by CampusCE unit" subtitle="Net amount of registrations made in the date range that were not dropped" filters={label} dataAsOf={d.data_as_of}
            table={{ columns: [{ key: 'label', label: 'Unit' }, { key: 'registrations', label: 'Registrations', num: true }, { key: 'value', label: 'Value', num: true, fmt: moneyFmt }, { key: 'dropped_value', label: 'Dropped value', num: true, fmt: moneyFmt }], rows: d.by_unit }}>
            <Bars data={d.by_unit} horizontal catWidth={260} labels valueFmt={shortMoney} series={[{ key: 'value', label: 'Value', slot: 1 }]} />
          </ReportCard>
          <ReportCard title="How people paid" subtitle="Payments received by method" filters={label} dataAsOf={d.data_as_of} minH={220}
            table={{ columns: [{ key: 'label', label: 'Method' }, { key: 'payments', label: 'Payments', num: true }, { key: 'value', label: 'Amount', num: true, fmt: moneyFmt }], rows: d.by_method }}>
            <div className="pt-2"><ShareBars items={d.by_method} format={moneyFmt} colors={[c.series[0], c.series[1], c.series[2], c.series[3], c.series[4], c.axis, c.axis, c.axis]} /></div>
          </ReportCard>
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
          <ReportCard title="Registration value by program" subtitle="Net amount of registrations that were not dropped" filters={label} dataAsOf={d.data_as_of}
            table={{ columns: [{ key: 'label', label: 'Program' }, { key: 'registrations', label: 'Registrations', num: true }, { key: 'value', label: 'Value', num: true, fmt: moneyFmt }], rows: d.by_program }}>
            <Bars data={d.by_program} horizontal catWidth={210} labels valueFmt={shortMoney} series={[{ key: 'value', label: 'Value', slot: 1 }]} />
          </ReportCard>
          <ReportCard title="Online or walk-in" subtitle="Registrations through the online store or entered by staff" filters={label} dataAsOf={d.data_as_of}
            table={{ columns: [{ key: 'label', label: 'Source' }, { key: 'value', label: 'Registrations', num: true }, { key: 'amount', label: 'Value', num: true, fmt: moneyFmt }], rows: d.by_source }}>
            <Bars data={d.by_source} labels height={260} series={[{ key: 'value', label: 'Registrations', slot: 0 }]} />
          </ReportCard>
        </div>

        <ReportCard anchor="value-courses" title="Top courses by value" subtitle="The 20 SKUs with the highest registration value in the date range" filters={label} dataAsOf={d.data_as_of}
          table={{ columns: [
            { key: 'name', label: 'Course', link: { key: 'sku', href: r => `/classes/${encodeURIComponent(r.sku)}` } }, { key: 'sku', label: 'SKU' }, { key: 'unit', label: 'Unit' },
            { key: 'registrations', label: 'Registrations', num: true }, { key: 'dropped', label: 'Dropped', num: true }, { key: 'refunded', label: 'Refunded', num: true },
            { key: 'avg_price', label: 'Average price', num: true, fmt: moneyFmt }, { key: 'value', label: 'Value', num: true, fmt: moneyFmt },
          ], rows: d.by_sku }}>
          <Bars data={d.by_sku} category="name" horizontal catWidth={320} valueFmt={shortMoney} series={[{ key: 'value', label: 'Value', slot: 1 }]} />
        </ReportCard>

        <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
          <ReportCard title="Discounts and fees" subtitle="Promotions, discounts and extra fees applied to registrations in the date range" filters={label} dataAsOf={d.data_as_of}
            table={{ columns: [{ key: 'label', label: 'Discount or fee' }, { key: 'kind', label: 'Type' }, { key: 'uses', label: 'Times used', num: true }, { key: 'amount', label: 'Amount', num: true, fmt: moneyFmt }], rows: d.discounts }}>
            <Bars data={d.discounts} horizontal catWidth={240} valueFmt={shortMoney} series={[{ key: 'amount', label: 'Amount', slot: 3 }]} />
          </ReportCard>
          <Unpaid d={d} label={label} />
        </div>

        <Ledger d={d} label={label} kind={ledgerKind} setKind={setLedgerKind} />

        <Sections d={d} label={label} />

        <p className="text-xs text-zinc-500">
          CampusCE data as of {d.data_as_of ? fmtDateTime(d.data_as_of) : '—'} CST (synced every 5 minutes). Payments are dated by when they were paid,
          refunds by when they were refunded. Waived payments are not money received. Registration value is CampusCE's net amount for each registration.
          Orders holding a test registration are left out unless test enrollments are included.
        </p>
      </div>
    </PageShell>
  );
}

const KIND_TONE = {
  'Real payment': 'bg-emerald-500/15 text-emerald-300',
  'Waived (no money)': 'bg-amber-500/15 text-amber-300',
  'Test account': 'bg-rose-500/15 text-rose-300',
  Refunded: 'bg-sky-500/15 text-sky-300',
};

/** Every payment in the date range, test accounts included, labelled so anyone can see which money is real and who paid it. */
function Ledger({ d, label, kind, setKind }) {
  const c = useChartColors();
  const [term, setTerm] = useState('');
  const rows = useMemo(() => {
    const t = term.trim().toLowerCase();
    return (d.ledger || []).filter(r => (kind === 'all' || r.kind === kind)
      && (!t || [r.payer, r.payer_company, r.students, r.ce_numbers, r.classes, r.skus, r.order_number, r.pay_type].some(v => v && String(v).toLowerCase().includes(t))));
  }, [d.ledger, kind, term]);
  const table = {
    columns: [
      { key: 'at', label: 'Date', fmt: v => (v ? fmtDate(v) : '') }, { key: 'kind', label: 'Real or not' }, { key: 'amount', label: 'Amount', num: true, fmt: moneyFmt },
      { key: 'payer', label: 'Paid by' }, { key: 'payer_company', label: 'Company' }, { key: 'pay_type', label: 'Paid with' }, { key: 'status', label: 'CampusCE status' },
      { key: 'students', label: 'Student(s)' }, { key: 'ce_numbers', label: 'CampusCE #' }, { key: 'classes', label: 'Class(es)' }, { key: 'skus', label: 'SKU(s)' }, { key: 'unit', label: 'Unit' },
      { key: 'order_number', label: 'Order' },
    ],
    rows,
  };
  const kinds = d.by_kind || [];
  return (<>
    <div id="payments-ledger" className="scroll-mt-4" />
    <ReportCard title="Every payment: real or not, and who paid" filters={label} dataAsOf={d.data_as_of} table={table}
      subtitle="Each CampusCE payment in the date range. Real payment = money actually received from a real student or payer. Waived moves no money; test-account payments are staff testing the store; refunded, void and pending are not money kept.">
      <div className="pt-2 pb-4"><ShareBars items={kinds} format={moneyFmt} colors={kinds.map(k => (k.label === 'Real payment' ? c.series[1] : k.label === 'Test account' ? c.series[0] : c.axis))} /></div>
      <div className="flex flex-wrap items-center gap-3 pb-3" data-no-export>
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-4 h-4 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input className="select pl-8 w-full" placeholder="Find a payer, student, class, SKU or order" value={term} onChange={e => setTerm(e.target.value)} />
        </div>
        <Segmented value={kind} onChange={setKind} options={[{ value: 'all', label: 'All' }, ...kinds.map(k => ({ value: k.label, label: `${k.label} ${fmtNum(k.payments)}` }))]} />
      </div>
      <div className="table-scroll max-h-[460px] rounded-lg border border-surface-3">
        <table className="w-full text-sm">
          <thead><tr className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 text-left">
            {['Date', 'Real or not', 'Paid by', 'Student', 'Course', 'Paid with', 'Amount'].map(h => (
              <th key={h} className={clsx('px-3 py-2 bg-surface-1 border-b border-surface-4 whitespace-nowrap sticky top-0', h === 'Amount' && 'text-right')}>{h}</th>))}
          </tr></thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={7} className="px-3 py-8 text-center text-zinc-500">No payments match.</td></tr>}
            {rows.slice(0, 400).map(r => (
              <tr key={r.id} className="hover:bg-surface-3/50 align-top">
                <td className="px-3 py-2 border-b border-surface-3 whitespace-nowrap">{r.at ? fmtDate(r.at) : '—'}<div className="font-mono text-[11px] text-zinc-500">{r.order_number}</div></td>
                <td className="px-3 py-2 border-b border-surface-3 whitespace-nowrap">
                  <span className={clsx('inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold', KIND_TONE[r.kind] || 'bg-surface-3 text-zinc-400')}>{r.kind}</span>
                </td>
                <td className="px-3 py-2 border-b border-surface-3">
                  <span className="font-medium text-zinc-100">{r.payer || '—'}</span>
                  {r.payer_company && <div className="text-xs text-zinc-500">{r.payer_company}</div>}
                </td>
                <td className="px-3 py-2 border-b border-surface-3 max-w-[220px]">
                  <div className="truncate" title={r.students}>{r.students || '—'}</div>
                  {r.ce_numbers && <div className="font-mono text-[11px] text-zinc-500 truncate">{r.ce_numbers}</div>}
                </td>
                <td className="px-3 py-2 border-b border-surface-3 max-w-[380px]">
                  {(r.items || []).length === 0 && <span className="text-zinc-500">No registration on this order</span>}
                  {(r.items || []).map((it, i) => (
                    <div key={i} className={clsx(i > 0 && 'mt-1.5')}>
                      {it.sku
                        ? <Link href={`/classes/${encodeURIComponent(it.sku)}`} className="text-zinc-200 hover:text-accent block truncate" title={it.name}>{it.name}</Link>
                        : <span className="block truncate" title={it.name}>{it.name}</span>}
                      <div className="text-[11px] text-zinc-500 truncate">
                        {[it.sku, it.term, it.status, it.amount !== null && it.amount !== undefined ? money(it.amount) : null, (r.items.length > 1 && it.student) ? it.student : null].filter(Boolean).join(' · ')}
                      </div>
                    </div>
                  ))}
                </td>
                <td className="px-3 py-2 border-b border-surface-3 whitespace-nowrap">{r.pay_type || '—'}{r.status !== 'Paid' && <div className="text-xs text-zinc-500">{r.status}</div>}</td>
                <td className="px-3 py-2 border-b border-surface-3 text-right tabular-nums">{money(r.amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > 400 && <p className="pt-2 text-xs text-zinc-500">Showing 400 of {fmtNum(rows.length)}; search or export for the rest.</p>}
    </ReportCard>
  </>);
}

function Unpaid({ d, label }) {
  const table = {
    columns: [
      { key: 'student', label: 'Student' }, { key: 'ce_number', label: 'CampusCE #' }, { key: 'course', label: 'Course' }, { key: 'sku', label: 'SKU' },
      { key: 'status', label: 'Status' }, { key: 'registered_at', label: 'Registered', fmt: v => (v ? fmtDate(v) : '') },
      { key: 'order_number', label: 'Order' }, { key: 'amount', label: 'Amount', num: true, fmt: moneyFmt }, { key: 'balance', label: 'Order balance due', num: true, fmt: moneyFmt },
    ],
    rows: d.unpaid,
  };
  return (
    <ReportCard anchor="unpaid" title="Enrolled but not yet paid" subtitle="Registrations whose order still has a balance due, newest first (not limited by the date range)" filters={label} dataAsOf={d.data_as_of} table={table}>
      <div className="table-scroll max-h-[340px] rounded-lg border border-surface-3">
        <table className="w-full text-sm">
          <thead><tr className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 text-left">
            {['Student', 'Course', 'Registered', 'Balance'].map(h => <th key={h} className={clsx('px-3 py-2 bg-surface-1 border-b border-surface-4 whitespace-nowrap sticky top-0', h === 'Balance' && 'text-right')}>{h}</th>)}
          </tr></thead>
          <tbody>
            {d.unpaid.length === 0 && <tr><td colSpan={4} className="px-3 py-8 text-center text-zinc-500">Nothing owed.</td></tr>}
            {d.unpaid.slice(0, 200).map(r => (
              <tr key={r.id} className="hover:bg-surface-3/50">
                <td className="px-3 py-2 border-b border-surface-3 whitespace-nowrap">
                  {r.user_id ? <Link href={`/person/${r.user_id}`} className="font-medium text-zinc-100 hover:text-accent">{r.student}</Link> : <span className="font-medium text-zinc-100">{r.student}</span>}
                  {r.ce_number && <span className="ml-1.5 font-mono text-[11px] text-zinc-500">{r.ce_number}</span>}
                </td>
                <td className="px-3 py-2 border-b border-surface-3 max-w-[260px] truncate" title={r.course}>{r.course}</td>
                <td className="px-3 py-2 border-b border-surface-3 whitespace-nowrap">{fmtDate(r.registered_at)}</td>
                <td className="px-3 py-2 border-b border-surface-3 text-right tabular-nums">{money(r.balance)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </ReportCard>
  );
}

function Sections({ d, label }) {
  const [show, setShow] = useState('all');
  const [term, setTerm] = useState('');
  const rows = useMemo(() => {
    const t = term.trim().toLowerCase();
    return d.sections.filter(s => (show === 'all' || (show === 'full' ? s.max > 0 && s.enrolled >= s.max : show === 'low' ? s.min > 0 && s.enrolled < s.min : s.waitlist > 0))
      && (!t || [s.title, s.sku, s.unit, s.term].some(v => v && String(v).toLowerCase().includes(t))));
  }, [d.sections, show, term]);
  const counts = {
    full: d.sections.filter(s => s.max > 0 && s.enrolled >= s.max).length,
    low: d.sections.filter(s => s.min > 0 && s.enrolled < s.min).length,
    wait: d.sections.filter(s => s.waitlist > 0).length,
  };
  const table = {
    columns: [
      { key: 'title', label: 'Section' }, { key: 'sku', label: 'SKU' }, { key: 'unit', label: 'Unit' }, { key: 'term', label: 'Term' }, { key: 'modality', label: 'Modality' },
      { key: 'start_date', label: 'Starts', fmt: v => (v ? fmtDate(v) : '') }, { key: 'end_date', label: 'Ends', fmt: v => (v ? fmtDate(v) : '') },
      { key: 'enrolled', label: 'Enrolled', num: true }, { key: 'min', label: 'Minimum', num: true }, { key: 'max', label: 'Maximum', num: true },
      { key: 'fill', label: 'Full %', num: true, fmt: v => (v === null ? '' : `${v}%`) }, { key: 'waitlist', label: 'Waitlist', num: true },
      { key: 'tuition', label: 'Tuition', num: true, fmt: moneyFmt },
    ],
    rows,
  };
  return (
    <ReportCard title="Sections running or coming up" subtitle="Active CampusCE sections that haven't ended, with enrollment against their minimum and maximum" filters={label} dataAsOf={d.data_as_of} table={table}
      right={<div className="flex flex-wrap items-center gap-2" data-no-export>
        <Segmented value={show} onChange={setShow} options={[{ value: 'all', label: `All ${d.sections.length}` }, { value: 'full', label: `Full ${counts.full}` },
          { value: 'low', label: `Below minimum ${counts.low}` }, { value: 'wait', label: `Waitlist ${counts.wait}` }]} />
        <div className="relative">
          <Search className="w-4 h-4 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input className="select pl-8 w-full sm:w-48" placeholder="Section, SKU, unit" value={term} onChange={e => setTerm(e.target.value)} />
        </div>
      </div>}>
      <div className="table-scroll max-h-[460px] rounded-lg border border-surface-3">
        <table className="w-full text-sm">
          <thead><tr className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 text-left">
            {['Section', 'Starts', 'Enrolled', 'Min', 'Max', 'Full', 'Waitlist'].map(h => (
              <th key={h} className={clsx('px-3 py-2 bg-surface-1 border-b border-surface-4 whitespace-nowrap sticky top-0', !['Section', 'Starts'].includes(h) && 'text-right')}>{h}</th>
            ))}
          </tr></thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={7} className="px-3 py-8 text-center text-zinc-500">No sections match.</td></tr>}
            {rows.map(s => (
              <tr key={s.classid} className="hover:bg-surface-3/50">
                <td className="px-3 py-2 border-b border-surface-3 max-w-[420px]">
                  <div className="truncate" title={s.title}>{s.course_id ? <Link href={`/course/${s.course_id}`} className="font-medium text-zinc-100 hover:text-accent">{s.title}</Link> : <span className="font-medium text-zinc-100">{s.title}</span>}</div>
                  <div className="text-[11px] text-zinc-500"><span className="font-mono">{s.sku}</span> · {s.unit}{s.term ? ` · ${s.term}` : ''}</div>
                </td>
                <td className="px-3 py-2 border-b border-surface-3 whitespace-nowrap">{s.start_date ? fmtDate(s.start_date) : '—'}</td>
                <td className="px-3 py-2 border-b border-surface-3 text-right tabular-nums">{fmtNum(s.enrolled)}</td>
                <td className={clsx('px-3 py-2 border-b border-surface-3 text-right tabular-nums', s.min > 0 && s.enrolled < s.min && 'text-amber-500 font-semibold')}>{s.min || '—'}</td>
                <td className="px-3 py-2 border-b border-surface-3 text-right tabular-nums">{s.max || '—'}</td>
                <td className={clsx('px-3 py-2 border-b border-surface-3 text-right tabular-nums', s.fill >= 100 && 'text-accent font-semibold')}>{s.fill === null ? '—' : `${s.fill}%`}</td>
                <td className="px-3 py-2 border-b border-surface-3 text-right tabular-nums">{s.waitlist || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </ReportCard>
  );
}

export default function RevenuePage() {
  return (
    <Suspense fallback={null}>
      <ReportRegistry>
        <Dashboard />
      </ReportRegistry>
    </Suspense>
  );
}
