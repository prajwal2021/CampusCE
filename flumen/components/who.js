'use client';

/**
 * "Who is behind this number": any count on a page can open a list of the registrations it counts.
 *   const [whoEl, openWho] = useWho(query);          // query: the page's filter query string
 *   <button onClick={() => openWho('Drops in Online+', { kind: 'dropped', unit: 'Online+' })}>…</button>
 *   {whoEl}
 * Params go to /api/portal/who (kind, on, unit, prog, sku, by, period, days, test).
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import clsx from 'clsx';
import { Search, X } from 'lucide-react';
import { useFetch, Loading, ErrorBox, fmtNum, fmtDate } from '@/components/portal';
import { ExportMenu } from '@/components/charts';
import { downloadExcel, downloadPDF } from '@/lib/export';

const money = v => (v === null || v === undefined ? '—' : `$${Math.round(v).toLocaleString('en-US')}`);
const day = v => (v ? fmtDate(v) : '—');

function Flag({ children, tone }) {
  return <span className={clsx('inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold mr-1', tone || 'bg-surface-3 text-zinc-400')}>{children}</span>;
}

function WhoDialog({ title, query, params, onClose }) {
  const qs = useMemo(() => {
    const n = new URLSearchParams(query || '');
    Object.entries(params || {}).forEach(([k, v]) => (k === 'view' || v === null || v === undefined || v === '' ? n.delete(k) : n.set(k, String(v))));
    if (params?.view === 'student') n.set('max', '20000');
    return n.toString();
  }, [query, params]);
  const { data, error } = useFetch(`/portal/who?${qs}`);
  const [term, setTerm] = useState('');

  useEffect(() => {
    const esc = e => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);

  const rows = useMemo(() => {
    if (!data?.rows) return [];
    const t = term.trim().toLowerCase();
    return t ? data.rows.filter(r => [r.student, r.ce_number, r.course, r.title, r.sku, r.unit, r.changed_by].some(v => v && String(v).toLowerCase().includes(t))) : data.rows;
  }, [data, term]);
  const people = useMemo(() => new Set(rows.map(r => r.ce_number || r.student)).size, [rows]);
  const drops = rows.some(r => r.dropped_at);
  const view = params?.view || '';
  const hasProgress = rows.some(r => r.progress_pct !== undefined);
  // one row per student: their enrollments and where each stands
  const students = useMemo(() => {
    if (view !== 'student') return [];
    const m = new Map();
    for (const r of rows) {
      const k = r.ce_number || r.student || r.id;
      const s = m.get(k) || { key: k, user_id: r.user_id, student: r.student, ce_number: r.ce_number, enrollments: 0, active: 0, completed: 0, dropped: 0, classes: [], last_activity: null, is_test: r.is_test };
      s.enrollments += 1;
      if (r.state === 'Active') s.active += 1;
      if (r.state === 'Completed') s.completed += 1;
      if (r.state === 'Dropped') s.dropped += 1;
      s.classes.push({ sku: r.sku, name: r.course || r.title, state: r.state });
      if (r.last_activity && (!s.last_activity || r.last_activity > s.last_activity)) s.last_activity = r.last_activity;
      s.user_id = s.user_id || r.user_id;
      m.set(k, s);
    }
    return [...m.values()].sort((a, b) => b.enrollments - a.enrollments || String(a.student).localeCompare(String(b.student)));
  }, [rows, view]);

  const table = {
    columns: [
      { key: 'student', label: 'Student' }, { key: 'ce_number', label: 'CampusCE #' }, { key: 'course', label: 'Class' }, { key: 'sku', label: 'SKU' },
      { key: 'unit', label: 'CampusCE unit' }, { key: 'term', label: 'Term' }, { key: 'state', label: 'Status' },
      { key: 'registered_at', label: 'Registered', fmt: day }, { key: 'start_date', label: 'Class starts', fmt: day },
      { key: 'dropped_at', label: 'Dropped', fmt: day }, { key: 'completed_at', label: 'Completed', fmt: day },
      { key: 'days_enrolled', label: 'Days enrolled', num: true }, { key: 'changed_by', label: 'Processed by' },
      { key: 'amount', label: 'Amount', num: true }, { key: 'refunded', label: 'Refunded', fmt: v => (v ? 'Yes' : '') },
      { key: 'canvas', label: 'Canvas enrollment' }, { key: 'last_activity', label: 'Last Canvas activity', fmt: day },
      { key: 'is_test', label: 'Test account', fmt: v => (v ? 'Yes' : '') },
    ],
    rows,
  };
  if (hasProgress) table.columns.splice(4, 0, { key: 'progress_pct', label: 'Assignment progress %', num: true },
    { key: 'done_assignments', label: 'Assignments turned in', num: true }, { key: 'total_assignments', label: 'Published assignments', num: true });
  const studentTable = {
    columns: [{ key: 'student', label: 'Student' }, { key: 'ce_number', label: 'CampusCE #' }, { key: 'enrollments', label: 'Enrollments', num: true },
      { key: 'active', label: 'In progress', num: true }, { key: 'completed', label: 'Completed', num: true }, { key: 'dropped', label: 'Dropped', num: true },
      { key: 'classes_text', label: 'Classes' }, { key: 'last_activity', label: 'Last Canvas activity', fmt: day }],
    rows: students.map(x => ({ ...x, classes_text: x.classes.map(c => `${c.name} (${c.state})`).join('; ') })),
  };
  const exportTable = view === 'student' ? studentTable : table;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 p-3 sm:p-8 overflow-y-auto" onClick={onClose} role="dialog" aria-modal="true" aria-label={title}>
      <div className="card p-0 w-full max-w-6xl" onClick={e => e.stopPropagation()}>
        <div className="px-5 pt-4 pb-3 flex flex-wrap items-start gap-3 border-b border-surface-3">
          <div className="flex-1 min-w-[220px]">
            <h3 className="section-title">{title}</h3>
            <p className="text-xs text-zinc-500 mt-0.5">
              {data ? (view === 'student'
                ? `${fmtNum(students.length)} student${students.length === 1 ? '' : 's'} · ${fmtNum(rows.length)} enrollment${rows.length === 1 ? '' : 's'}${data.capped ? ` (first ${fmtNum(rows.length)})` : ''}`
                : `${fmtNum(rows.length)} registration${rows.length === 1 ? '' : 's'} · ${fmtNum(people)} ${people === 1 ? 'person' : 'people'}${data.capped ? ` (first ${fmtNum(rows.length)})` : ''}`) : 'Loading…'}
              {' '}· from CampusCE, same filters as the page
            </p>
          </div>
          <div className="relative">
            <Search className="w-4 h-4 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input className="select pl-8 w-full sm:w-56" placeholder="Student, CE #, class, SKU" value={term} onChange={e => setTerm(e.target.value)} autoFocus />
          </div>
          {data && <ExportMenu compact
            onPDF={() => downloadPDF({ title, reports: [{ title, table: exportTable }], dataAsOf: data.data_as_of })}
            onExcel={() => downloadExcel({ title, sheets: [{ title, table: exportTable }], dataAsOf: data.data_as_of })} />}
          <button onClick={onClose} className="p-1.5 rounded-md text-zinc-500 hover:text-zinc-100 hover:bg-surface-3" aria-label="Close"><X className="w-5 h-5" /></button>
        </div>
        {error && <div className="p-5"><ErrorBox message={error} /></div>}
        {!data && !error && <div className="p-5"><Loading /></div>}
        {data && view === 'student' && (
          <div className="table-scroll max-h-[70vh]">
            <table className="w-full text-sm">
              <thead><tr className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 text-left">
                {['Student', 'Enrollments', 'In progress', 'Completed', 'Dropped', 'Classes', 'Last Canvas activity'].map(h => (
                  <th key={h} className={clsx('px-3 py-2 bg-surface-1 border-b border-surface-4 whitespace-nowrap sticky top-0', ['Enrollments', 'In progress', 'Completed', 'Dropped'].includes(h) && 'text-right')}>{h}</th>))}
              </tr></thead>
              <tbody>
                {students.length === 0 && <tr><td colSpan={7} className="px-3 py-10 text-center text-zinc-500">No students in this count with the current filters.</td></tr>}
                {students.slice(0, 500).map(x => (
                  <tr key={x.key} className="hover:bg-surface-3/50 align-top">
                    <td className="px-3 py-2 border-b border-surface-3 whitespace-nowrap">
                      {x.user_id
                        ? <Link href={`/person/${x.user_id}`} className="font-medium text-zinc-100 hover:text-accent">{x.student || '—'}</Link>
                        : <span className="font-medium text-zinc-100">{x.student || '—'}</span>}
                      {x.ce_number && <span className="ml-1.5 font-mono text-[11px] text-zinc-500">{x.ce_number}</span>}
                      {x.is_test && <div className="mt-0.5"><Flag tone="bg-rose-500/15 text-rose-300">Test</Flag></div>}
                    </td>
                    {['enrollments', 'active', 'completed', 'dropped'].map(k => (
                      <td key={k} className="px-3 py-2 border-b border-surface-3 text-right tabular-nums">{fmtNum(x[k])}</td>))}
                    <td className="px-3 py-2 border-b border-surface-3 max-w-[420px]">
                      {x.classes.map((c, i) => (
                        <div key={i} className="truncate" title={c.name}>
                          {c.sku ? <Link href={`/classes/${encodeURIComponent(c.sku)}`} className="text-zinc-200 hover:text-accent">{c.name}</Link> : c.name}
                          <span className="text-xs text-zinc-500"> · {c.state}</span>
                        </div>))}
                    </td>
                    <td className="px-3 py-2 border-b border-surface-3 whitespace-nowrap">{day(x.last_activity)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {students.length > 500 && <p className="px-5 py-3 text-xs text-zinc-500">Showing 500 of {fmtNum(students.length)}; search or export for the rest.</p>}
          </div>
        )}
        {data && view !== 'student' && (
          <div className="table-scroll max-h-[70vh]">
            <table className="w-full text-sm">
              <thead><tr className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 text-left">
                {['Student', 'Class', 'Registered', drops ? 'Dropped' : 'Completed', drops ? 'Processed by' : 'Status', hasProgress ? 'Assignment progress' : 'Amount', 'Canvas'].map(h => (
                  <th key={h} className={clsx('px-3 py-2 bg-surface-1 border-b border-surface-4 whitespace-nowrap sticky top-0', (h === 'Amount' || h === 'Assignment progress') && 'text-right')}>{h}</th>))}
              </tr></thead>
              <tbody>
                {rows.length === 0 && <tr><td colSpan={7} className="px-3 py-10 text-center text-zinc-500">{term ? 'Nobody matches the search.' : 'No registrations in this count with the current filters.'}</td></tr>}
                {rows.slice(0, 500).map(r => (
                  <tr key={r.id} className="hover:bg-surface-3/50 align-top">
                    <td className="px-3 py-2 border-b border-surface-3 whitespace-nowrap">
                      {r.user_id
                        ? <Link href={`/person/${r.user_id}`} className="font-medium text-zinc-100 hover:text-accent">{r.student || '—'}</Link>
                        : <span className="font-medium text-zinc-100">{r.student || '—'}</span>}
                      {r.ce_number && <span className="ml-1.5 font-mono text-[11px] text-zinc-500">{r.ce_number}</span>}
                      <div className="mt-0.5">
                        {r.is_test && <Flag tone="bg-rose-500/15 text-rose-300">Test</Flag>}
                        {r.switched && <Flag>Switched</Flag>}
                        {r.never_paid && <Flag>Never paid</Flag>}
                        {r.before_start && <Flag>Before start</Flag>}
                        {r.refunded && <Flag>Refunded</Flag>}
                        {r.free && <Flag>No-cost class</Flag>}
                      </div>
                    </td>
                    <td className="px-3 py-2 border-b border-surface-3 max-w-[360px]">
                      {r.sku
                        ? <Link href={`/classes/${encodeURIComponent(r.sku)}`} className="text-zinc-200 hover:text-accent block truncate" title={r.course}>{r.course || r.title}</Link>
                        : <span className="block truncate" title={r.course}>{r.course || r.title}</span>}
                      <div className="text-xs text-zinc-500 truncate">{[r.sku, r.unit, r.term].filter(Boolean).join(' · ')}</div>
                    </td>
                    <td className="px-3 py-2 border-b border-surface-3 whitespace-nowrap">{day(r.registered_at)}</td>
                    <td className="px-3 py-2 border-b border-surface-3 whitespace-nowrap">
                      {drops ? day(r.dropped_at) : day(r.completed_at)}
                      {drops && r.days_enrolled !== null && <div className="text-xs text-zinc-500">{r.days_enrolled} days in</div>}
                    </td>
                    <td className="px-3 py-2 border-b border-surface-3 whitespace-nowrap">{drops ? (r.changed_by || '—') : r.state}</td>
                    <td className="px-3 py-2 border-b border-surface-3 text-right tabular-nums whitespace-nowrap">
                      {hasProgress
                        ? (r.progress_pct === null ? <span className="text-zinc-500">No assignments</span>
                          : <>{r.progress_pct}%<div className="text-xs text-zinc-500">{fmtNum(r.done_assignments)} of {fmtNum(r.total_assignments)}</div></>)
                        : money(r.amount)}
                    </td>
                    <td className="px-3 py-2 border-b border-surface-3 whitespace-nowrap text-xs">
                      {r.canvas}{r.last_activity && <div className="text-zinc-500">active {day(r.last_activity)}</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {rows.length > 500 && <p className="px-5 py-3 text-xs text-zinc-500">Showing 500 of {fmtNum(rows.length)}; search or export for the rest.</p>}
          </div>
        )}
      </div>
    </div>
  );
}

export function useWho(query) {
  const [req, setReq] = useState(null);
  const open = useCallback((title, params) => setReq({ title, params }), []);
  const close = useCallback(() => setReq(null), []);
  const el = req ? <WhoDialog title={req.title} query={query} params={req.params} onClose={close} /> : null;
  return [el, open];
}

/** A number that opens the list of who it counts. */
export function WhoNum({ value, onClick, className }) {
  if (!value) return <span className={className}>{fmtNum(value)}</span>;
  return (
    <button type="button" onClick={onClick} title="Show who"
      className={clsx('tabular-nums underline decoration-dotted decoration-zinc-500 underline-offset-4 hover:text-accent hover:decoration-accent', className)}>
      {fmtNum(value)}
    </button>
  );
}
