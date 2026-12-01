'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import {
  Users, GraduationCap, CheckCircle2, TrendingUp, BookOpen, UserSquare2, ArrowRight, FileBarChart2, RefreshCw,
  Search, Layers, ListChecks, UserMinus, DollarSign, BookMarked,
} from 'lucide-react';
import { useFetch, Loading, ErrorBox, PageShell, StatusBadge, fmtNum, fmtDate, fmtDateTime, linkCls } from '@/components/portal';
import { Kpi, Delta, Sparkline, TrendChart, Bars, ShareBars, ReportCard } from '@/components/charts';
import { useScope, programParam, programLabel } from '@/components/scope';
import { useChartColors } from '@/components/theme';

const CST = 'America/Chicago';
const day = (offset = 0) => { const d = new Date(Date.now() + offset * 86400000); return d.toLocaleDateString('en-CA', { timeZone: CST }); };

function greeting() {
  const h = Number(new Date().toLocaleString('en-US', { timeZone: CST, hour: 'numeric', hour12: false }));
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

function ago(iso) {
  if (!iso) return null;
  const h = (Date.now() - new Date(iso).getTime()) / 3600000;
  if (h < 1) return 'less than an hour ago';
  if (h < 48) return `${Math.round(h)} hour${Math.round(h) === 1 ? '' : 's'} ago`;
  return `${Math.round(h / 24)} days ago`;
}

export default function Home() {
  const { scope, program, setProgram } = useScope();
  const c = useChartColors();
  const opt = { withProgram: true };
  const summary = useFetch('/portal/summary', opt);
  const all = useFetch('/portal/enrollments?grain=month', opt);
  const recent = useFetch(`/portal/enrollments?grain=day&from=${day(-29)}&to=${day(0)}`, opt);
  const [span, setSpan] = useState(90);
  const RANGES = [{ days: 30, label: '30 days' }, { days: 90, label: '90 days' }, { days: 180, label: '6 months' }, { days: 365, label: '12 months' }];
  const daily = useFetch(`/portal/enrollments?grain=day&from=${day(1 - span)}&to=${day(0)}`, opt);
  const latest = useFetch('/portal/list?type=registrations&sort=enrolled&dir=desc&limit=8', opt);
  const pg = programParam(program);
  const pname = programLabel(program);

  if (summary.loading || all.loading) return <Loading />;
  if (summary.error || all.error) return <PageShell><ErrorBox message={summary.error || all.error} /></PageShell>;

  const s = summary.data;
  const e = all.data;
  const r = recent.data;
  const k = e.kpis;
  const trend = e.trend.slice(-18);
  // CampusCE syncs every 5 minutes; Canvas (ADS) once or twice a day
  const fresh = ago(s.campusce_as_of || s.data_as_of);
  const stale = s.campusce_as_of && Date.now() - new Date(s.campusce_as_of).getTime() > 3600000;

  return (
    <PageShell>
      {/* welcome */}
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="page-title">{greeting()}</h1>
          <p className="page-sub">
            {pg ? <>Showing <span className="font-semibold text-zinc-200">{pname}</span>. Change the program at the top right to see others.</>
                : <>Enrollments, completions and programs across {scope === 'ce' ? 'CampusCE courses' : 'every Canvas course'} at a glance.</>}
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {fresh && (
            <span title={`CampusCE synced ${fmtDateTime(s.campusce_as_of)} CST · Canvas loaded ${fmtDateTime(s.data_as_of)} CST`}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium border ${stale ? 'border-amber-500/30 bg-amber-500/10 text-amber-400' : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400'}`}>
              <RefreshCw className="w-3.5 h-3.5" /> Data synced {fresh}
            </span>
          )}
          <Link href="/enrollments" className="btn-outline"><Users className="w-4 h-4" /> Enrollments</Link>
          <Link href="/reports" className="btn-primary"><FileBarChart2 className="w-4 h-4" /> Reports</Link>
        </div>
      </div>

      {/* headline numbers */}
      <div className="grid grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6 gap-4">
        <Kpi label="Enrollments" icon={Users} value={fmtNum(k.enrollments)} href="/enrollments"
          delta={r ? <Delta cur={r.kpis.enrollments} prev={r.previous?.enrollments} suffix="last 30 days" /> : null}
          sub={r ? `${fmtNum(r.kpis.enrollments)} new in the last 30 days` : null}
          spark={<Sparkline data={trend} k="enrollments" />} />
        <Kpi label="Students" icon={GraduationCap} value={fmtNum(s.students)} sub={`${fmtNum(s.students_active)} currently active`} href="/browse/students" />
        <Kpi label="Completed" icon={CheckCircle2} value={k.completion_rate === null ? '—' : `${k.completion_rate}%`}
          sub={`${fmtNum(k.completed)} enrollments · ${k.finished_rate ?? 0}% finished every Canvas assignment`} href="/reports?tab=completion" />
        <Kpi label="Avg assignment progress" icon={TrendingUp} value={k.avg_progress === null ? '—' : `${k.avg_progress}%`}
          sub="Canvas: published assignments turned in" href="/enrollments" />
        <Kpi label="Courses" icon={BookOpen} value={fmtNum(s.courses)} sub={`${fmtNum(s.courses_published)} published`} href="/browse/courses" />
        <Kpi label="Instructors" icon={UserSquare2} value={fmtNum(s.instructors)} sub={`${fmtNum(s.instructors_active)} active`} href="/browse/instructors" />
      </div>

      {/* trend + status */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        <ReportCard className="xl:col-span-2" title="Enrollments over time" subtitle={`Day by day: new registrations, new students, completions and drops, last ${RANGES.find(r => r.days === span).label}`}
          dataAsOf={e.data_as_of} filters={`${pname} · last ${RANGES.find(r => r.days === span).label}`}
          right={<div className="flex items-center gap-2" data-no-export>
            <select className="select py-1 text-xs" value={span} onChange={ev => setSpan(Number(ev.target.value))} aria-label="Time span">
              {RANGES.map(r => <option key={r.days} value={r.days}>{r.label}</option>)}
            </select>
            <Link href="/enrollments?range=90d&grain=day" className="text-xs font-medium text-accent hover:underline hidden sm:inline">Open</Link>
          </div>}
          table={{ columns: [
            { key: 'period', label: 'Day', fmt: v => new Date(v).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' }) },
            { key: 'enrollments', label: 'New registrations', num: true }, { key: 'new_students', label: 'New students', num: true },
            { key: 'completions', label: 'Completions', num: true }, { key: 'drops', label: 'Drops', num: true },
          ], rows: daily.data?.trend || [] }}>
          {daily.data
            ? <div className={daily.loading ? 'opacity-60 transition-opacity' : ''}>
                <TrendChart data={daily.data.trend} grain="day" kind="line" height={300}
                  series={[{ key: 'enrollments', label: 'New registrations', slot: 1 }, { key: 'new_students', label: 'New students', slot: 4 },
                    { key: 'completions', label: 'Completions', slot: 2 }, { key: 'drops', label: 'Drops', slot: 0 }]} />
              </div>
            : <div className="h-[300px] flex items-center justify-center text-sm text-zinc-500">Loading…</div>}
        </ReportCard>

        <ReportCard title="Enrollment status" subtitle="Where every CampusCE registration stands today" dataAsOf={e.data_as_of}
          table={{ columns: [{ key: 'label', label: 'Status' }, { key: 'value', label: 'Enrollments', num: true }], rows: e.by_status }}
          minH={240}
          footer={<span>{fmtNum(k.students)} students across {fmtNum(k.courses)} courses with enrollments.</span>}>
          <div className="pt-2"><ShareBars items={e.by_status} colors={[c.series[1], c.series[2], c.series[0], c.series[3], c.axis]} /></div>
        </ReportCard>
      </div>

      {/* programs + top courses */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        {pg ? (
          <ReportCard title="Enrollments by course" subtitle={`${pname}: enrolled and finished every assignment`} dataAsOf={s.data_as_of}
            right={<Link href={`/group/${pg}`} className="text-xs font-medium text-accent hover:underline">Program page</Link>}
            table={{ columns: [{ key: 'name', label: 'Course' }, { key: 'sku', label: 'SKU' }, { key: 'enrollments', label: 'Enrollments', num: true }, { key: 'finished_all', label: 'Finished all', num: true }, { key: 'completed', label: 'Completed', num: true }], rows: e.by_course }}>
            <Bars data={e.by_course} category="name" horizontal catWidth={260} labels
              series={[{ key: 'enrollments', label: 'Enrollments' }, { key: 'finished_all', label: 'Finished all assignments' }]}
              onClick={d => { const id = d?.payload?.id || d?.id; if (id) window.location.href = `${process.env.NEXT_PUBLIC_BASE_PATH || ''}/course/${id}`; }} />
          </ReportCard>
        ) : (
          <ReportCard title="Enrollments by program" subtitle="Select a program to focus every page on it" dataAsOf={s.data_as_of}
            right={<Link href="/programs" className="text-xs font-medium text-accent hover:underline">All programs</Link>}
            table={{ columns: [{ key: 'label', label: 'Program' }, { key: 'enrollments', label: 'Enrollments', num: true }, { key: 'completed', label: 'Completed', num: true }, { key: 'students', label: 'Students', num: true }], rows: e.by_program }}>
            <Bars data={e.by_program} horizontal catWidth={190} labels height={Math.max(300, e.by_program.length * 70)}
              series={[{ key: 'enrollments', label: 'Enrollments' }, { key: 'completed', label: 'Completed' }]}
              onClick={d => { const k = d?.payload?.key || d?.key; if (k) setProgram(k); }} />
          </ReportCard>
        )}

        <section className="card p-0 overflow-hidden flex flex-col">
          <div className="px-5 pt-4 pb-3 flex items-center justify-between">
            <div>
              <h3 className="section-title">Top courses</h3>
              <p className="text-xs text-zinc-500 mt-0.5">By enrollments, with the share who finished every assignment</p>
            </div>
            <Link href={`/browse/courses${pg ? `?group=${pg}` : ''}`} className="text-xs font-medium text-accent hover:underline">All courses</Link>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm table-fixed">
              <colgroup><col /><col className="w-[84px]" /><col className="w-[72px]" /><col className="w-[124px]" /></colgroup>
              <thead><tr>
                {['Course', 'Enrolled', 'Active', 'Finished all'].map((h, i) => (
                  <th key={h} className={`${i ? 'px-3' : 'px-5'} py-2 text-[11px] font-semibold uppercase tracking-wider text-zinc-500 bg-surface-1 border-y border-surface-4 ${i ? 'text-right' : 'text-left'}`}>{h}</th>
                ))}
              </tr></thead>
              <tbody>
                {e.by_course.slice(0, 8).map(row => (
                  <tr key={row.sku} className="hover:bg-surface-3/50">
                    <td className="px-5 py-2.5 border-b border-surface-3 min-w-0">
                      <Link href={`/classes/${encodeURIComponent(row.sku)}`} className={`${linkCls} block truncate`} title={`${row.name}: class report`}>{row.name}</Link>
                      {row.sku && <span className="text-[11px] font-mono text-zinc-500">{row.sku}</span>}
                    </td>
                    <td className="px-3 py-2.5 border-b border-surface-3 text-right tabular-nums text-zinc-300">{fmtNum(row.enrollments)}</td>
                    <td className="px-3 py-2.5 border-b border-surface-3 text-right tabular-nums text-zinc-300">{fmtNum(row.active)}</td>
                    <td className="pl-3 pr-5 py-2.5 border-b border-surface-3">
                      <div className="flex items-center justify-end gap-2">
                        <div className="w-12 h-1.5 rounded-full bg-surface-3 overflow-hidden"><div className="h-full rounded-full" style={{ width: `${row.finished_rate || 0}%`, background: c.series[0] }} /></div>
                        <span className="text-xs tabular-nums text-zinc-300 w-9 text-right">{row.finished_rate ?? 0}%</span>
                      </div>
                    </td>
                  </tr>
                ))}
                {e.by_course.length === 0 && <tr><td colSpan={4} className="px-5 py-10 text-center text-zinc-500">No enrollments yet.</td></tr>}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      {/* recent + shortcuts */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        <section className="card p-0 overflow-hidden xl:col-span-2">
          <div className="px-5 pt-4 pb-3 flex items-center justify-between">
            <div>
              <h3 className="section-title">Latest enrollments</h3>
              <p className="text-xs text-zinc-500 mt-0.5">The most recent CampusCE registrations</p>
            </div>
            <Link href="/enrollments" className="text-xs font-medium text-accent hover:underline">All registrations</Link>
          </div>
          <ul className="divide-y divide-surface-3 border-t border-surface-4">
            {(latest.data?.rows || []).map(row => (
              <li key={row.id} className="px-5 py-3 flex items-center gap-4 hover:bg-surface-3/40">
                <span className="w-9 h-9 rounded-full bg-accent/10 text-accent text-xs font-semibold flex items-center justify-center shrink-0">
                  {String(row.student || '?').split(/\s+/).map(p => p[0]).slice(0, 2).join('').toUpperCase()}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-sm truncate">
                    {row.user_id ? <Link href={`/person/${row.user_id}`} className={linkCls}>{row.student}</Link> : <span className="text-zinc-100">{row.student}</span>}
                    {row.ce_number && <span className="ml-2 text-[11px] font-mono text-zinc-500">{row.ce_number}</span>}
                  </p>
                  <p className="text-xs text-zinc-500 truncate">
                    {row.course_id ? <Link href={`/course/${row.course_id}`} className="hover:text-zinc-200">{row.course}</Link> : row.course}
                  </p>
                </div>
                <StatusBadge status={row.status} />
                <span className="text-xs text-zinc-500 tabular-nums w-24 text-right hidden sm:block">{fmtDate(row.enrolled)}</span>
              </li>
            ))}
            {latest.loading && <li className="px-5 py-8 text-center text-sm text-zinc-500">Loading…</li>}
          </ul>
        </section>

        <section className="card">
          <h3 className="section-title">Jump to</h3>
          <p className="text-xs text-zinc-500 mt-0.5 mb-4">Common places to start</p>
          <div className="grid grid-cols-1 gap-2">
            {[
              { href: '/enrollments', icon: Users, title: 'Enrollment dashboard', text: 'Filter by date, program and course' },
              { href: '/drops', icon: UserMinus, title: 'Drops & retention', text: 'Drop rate without test enrollments' },
              { href: '/revenue', icon: DollarSign, title: 'Revenue & payments', text: 'Payments, refunds, balances owed' },
              { href: '/classes', icon: BookMarked, title: 'Class reports', text: 'One report per class, with its roster' },
              { href: '/reports', icon: FileBarChart2, title: 'Reports', text: 'Trends, comparisons and exports' },
              { href: '/browse/students', icon: Search, title: 'Find a student', text: 'By name or CampusCE number' },
              { href: '/programs', icon: Layers, title: 'Programs', text: 'CLA, microcertificates, CCFCS' },
              { href: '/browse/enrollments', icon: ListChecks, title: 'Enrollment records', text: 'Every enrollment, searchable' },
            ].map(l => (
              <Link key={l.href} href={l.href} className="group flex items-center gap-3 p-3 rounded-lg border border-surface-4 hover:border-accent/40 hover:bg-surface-3/40 transition-colors">
                <span className="w-9 h-9 rounded-lg bg-surface-1 border border-surface-4 flex items-center justify-center shrink-0"><l.icon className="w-4 h-4 text-accent" /></span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium text-zinc-100">{l.title}</span>
                  <span className="block text-xs text-zinc-500">{l.text}</span>
                </span>
                <ArrowRight className="w-4 h-4 text-zinc-600 group-hover:text-accent group-hover:translate-x-0.5 transition-all" />
              </Link>
            ))}
          </div>
        </section>
      </div>

      <p className="text-xs text-zinc-500">
        {s.scope === 'ce'
          ? `Showing the ${fmtNum(s.courses)} courses created from CampusCE, out of ${fmtNum(s.courses_all)} in Canvas. Use “All Canvas” at the top right to include development, sandbox and migrated courses.`
          : `Showing all ${fmtNum(s.courses_all)} courses in Canvas.`}
        {s.data_as_of && ` Data as of ${fmtDateTime(s.data_as_of)} CST.`}
      </p>
    </PageShell>
  );
}
