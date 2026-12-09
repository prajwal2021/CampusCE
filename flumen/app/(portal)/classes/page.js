'use client';

import { Suspense, useMemo, useState } from 'react';
import Link from 'next/link';
import clsx from 'clsx';
import { Search } from 'lucide-react';
import { useFetch, Loading, ErrorBox, PageShell, PageHeader, fmtNum, fmtDate } from '@/components/portal';
import { ExportMenu } from '@/components/charts';
import { Segmented } from '@/components/filters';
import { useScope, programLabel } from '@/components/scope';
import { downloadExcel, downloadPDF } from '@/lib/export';
import { useWho, WhoNum } from '@/components/who';

const pct = v => (v === null || v === undefined ? '—' : `${v}%`);
const SORTS = {
  recent: { label: 'Newest', fn: (a, b) => new Date(b.last_registration || 0) - new Date(a.last_registration || 0) },
  size: { label: 'Most enrolled', fn: (a, b) => b.enrollments - a.enrollments },
  drops: { label: 'Highest drop rate', fn: (a, b) => (b.drop_rate ?? -1) - (a.drop_rate ?? -1) || b.dropped - a.dropped },
};

function ClassList() {
  const { program } = useScope();
  const { data, error } = useFetch('/portal/class', { withProgram: true });
  const [term, setTerm] = useState('');
  const [sort, setSort] = useState('recent');
  const [running, setRunning] = useState('all');
  const [whoEl, who] = useWho('');

  const rows = useMemo(() => {
    if (!data) return [];
    const t = term.trim().toLowerCase();
    const today = new Date().toISOString().slice(0, 10);
    return data.classes
      .filter(c => !t || [c.name, c.sku, c.unit, c.term].some(v => v && String(v).toLowerCase().includes(t)))
      .filter(c => running === 'all' || (running === 'active' ? c.active > 0 : c.end_date && String(c.end_date).slice(0, 10) < today))
      .sort(SORTS[sort].fn);
  }, [data, term, sort, running]);

  const table = {
    columns: [
      { key: 'name', label: 'Class' }, { key: 'sku', label: 'SKU' }, { key: 'program', label: 'Program' }, { key: 'unit', label: 'CampusCE unit' },
      { key: 'term', label: 'Term' }, { key: 'enrollments', label: 'Enrollments', num: true }, { key: 'active', label: 'In progress', num: true },
      { key: 'completed', label: 'Completed', num: true }, { key: 'dropped', label: 'Dropped', num: true },
      { key: 'drop_rate', label: 'Drop rate', num: true, fmt: v => (v === null ? '' : `${v}%`) }, { key: 'waitlisted', label: 'Waitlisted', num: true },
      { key: 'last_registration', label: 'Last registration', fmt: v => (v ? fmtDate(v) : '') },
    ],
    rows,
  };

  const header = (
    <PageHeader eyebrow="Insights" title="Class reports"
      description={`A full report for any class: registrations, drops and completions over time, Canvas progress, final grades, money and the roster. ${programLabel(program)}.`}
      actions={data && <ExportMenu label="Export list"
        onPDF={() => downloadPDF({ title: 'Classes', reports: [{ title: 'Classes', table }], dataAsOf: data.data_as_of })}
        onExcel={() => downloadExcel({ title: 'Classes', sheets: [{ title: 'Classes', table }], dataAsOf: data.data_as_of })} />} />
  );
  if (error) return <PageShell>{header}<ErrorBox message={error} /></PageShell>;
  if (!data) return <PageShell>{header}<Loading /></PageShell>;

  return (
    <PageShell>
      {header}
      <section className="card p-0">
        <div className="px-5 pt-4 pb-3 flex flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="w-4 h-4 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input className="select pl-8 w-full" placeholder="Find a class by name, SKU, unit or term" value={term} onChange={e => setTerm(e.target.value)} autoFocus />
          </div>
          <Segmented value={running} onChange={setRunning} options={[{ value: 'all', label: 'All' }, { value: 'active', label: 'With students in progress' }, { value: 'ended', label: 'Ended' }]} />
          <Segmented value={sort} onChange={setSort} options={Object.entries(SORTS).map(([value, s]) => ({ value, label: s.label }))} />
          <span className="text-sm text-zinc-500 tabular-nums">{fmtNum(rows.length)} classes</span>
        </div>
        <div className="table-scroll mx-3 mb-4 rounded-lg border border-surface-3 max-h-[70vh]">
          <table className="w-full text-sm">
            <thead><tr className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 text-left">
              {['Class', 'Unit / term', 'Enrolled', 'In progress', 'Completed', 'Dropped', 'Drop rate', 'Last registration'].map(h => (
                <th key={h} className={clsx('px-3 py-2 bg-surface-1 border-b border-surface-4 whitespace-nowrap sticky top-0',
                  ['Enrolled', 'In progress', 'Completed', 'Dropped', 'Drop rate'].includes(h) && 'text-right')}>{h}</th>
              ))}
            </tr></thead>
            <tbody>
              {rows.length === 0 && <tr><td colSpan={8} className="px-3 py-10 text-center text-zinc-500">No classes match.</td></tr>}
              {rows.slice(0, 600).map(c => (
                <tr key={c.sku} className="hover:bg-surface-3/50">
                  <td className="px-3 py-2 border-b border-surface-3 max-w-[420px]">
                    <Link href={`/classes/${encodeURIComponent(c.sku)}`} className="font-medium text-zinc-100 hover:text-accent block truncate" title={c.name}>{c.name}</Link>
                    <span className="font-mono text-[11px] text-zinc-500">{c.sku}</span>
                  </td>
                  <td className="px-3 py-2 border-b border-surface-3 text-xs text-zinc-400 max-w-[240px] truncate" title={`${c.unit || ''} ${c.term || ''}`}>{c.unit || '—'}{c.term ? ` · ${c.term}` : ''}</td>
                  <td className="px-3 py-2 border-b border-surface-3 text-right"><WhoNum value={c.enrollments} onClick={() => who(`Enrolled: ${c.name}`, { kind: 'enrolled', sku: c.sku })} /></td>
                  <td className="px-3 py-2 border-b border-surface-3 text-right"><WhoNum value={c.active} onClick={() => who(`In progress: ${c.name}`, { kind: 'active', sku: c.sku })} /></td>
                  <td className="px-3 py-2 border-b border-surface-3 text-right"><WhoNum value={c.completed} onClick={() => who(`Completed: ${c.name}`, { kind: 'completed', sku: c.sku })} /></td>
                  <td className="px-3 py-2 border-b border-surface-3 text-right"><WhoNum value={c.dropped} onClick={() => who(`Dropped: ${c.name}`, { kind: 'dropped', sku: c.sku })} /></td>
                  <td className="px-3 py-2 border-b border-surface-3 text-right tabular-nums">{pct(c.drop_rate)}</td>
                  <td className="px-3 py-2 border-b border-surface-3 whitespace-nowrap">{c.last_registration ? fmtDate(c.last_registration) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {whoEl}
        {rows.length > 600 && <p className="px-5 pb-4 text-xs text-zinc-500">Showing 600 of {fmtNum(rows.length)}; search to narrow it down, or export the full list.</p>}
      </section>
    </PageShell>
  );
}

export default function ClassesPage() {
  return <Suspense fallback={null}><ClassList /></Suspense>;
}
