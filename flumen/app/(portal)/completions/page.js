'use client';

import { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { CheckCircle2, GraduationCap, Award, BookOpen, Timer, Percent } from 'lucide-react';
import { useFetch, ErrorBox, Loading, PageShell, PageHeader, fmtNum, fmtDateTime, jumpTo } from '@/components/portal';
import { ReportRegistry, useRegistry, ReportCard, TrendChart, Bars, ShareBars, Kpi, ExportMenu, fmtPeriod } from '@/components/charts';
import { FilterBar, useFilters, describe } from '@/components/filters';
import { useChartColors } from '@/components/theme';
import ListTable from '@/components/ListTable';
import { useWho } from '@/components/who';
import { downloadExcel, downloadPDF } from '@/lib/export';

const TYPE_LABEL = { Microcertificate: 'Microcertificates', 'MC program course': 'MC program courses (10K)', 'Short course': 'CLA short courses', Course: 'Other courses' };
const pct = v => (v === null || v === undefined ? '—' : `${v}%`);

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
  const result = sp.get('result') || '';
  const [whoEl, who] = useWho(query);
  const { data: d, error, loading } = useFetch(`/portal/completions?${query}${type ? `&type=${encodeURIComponent(type)}` : ''}`);
  const c = useChartColors();

  if (error) return <PageShell><ErrorBox message={error} /></PageShell>;
  const programs = d?.programs || [];
  const courses = d?.courses || [];
  const label = [describe(f, { programs, courses, scope }), type && `Type: ${TYPE_LABEL[type] || type}`].filter(Boolean).join(' · ');

  const header = (
    <PageHeader eyebrow="Insights" title="Course completions"
      description="Who has completed which courses and microcertificates in CampusCE, how long it took them and how many finish. The date range applies to the completion date."
      actions={d && <ExportAll title="Course completions" filters={label} dataAsOf={d.data_as_of} />} />
  );
  if (!d && loading) return <PageShell>{header}<Loading /></PageShell>;

  const k = d.kpis;
  const show = r => { set({ result: r }); jumpTo('completion-records'); };
  // the list shows the same completions: date range on the completion date, type as its status filter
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

  return (
    <PageShell>
      {header}
      <FilterBar f={f} set={set} programs={programs} courses={courses} right={typeSelect} />

      <div className={loading ? 'opacity-60 transition-opacity space-y-6' : 'space-y-6'}>
        <div className="grid grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6 gap-4">
          <Kpi label="Completions" icon={CheckCircle2} value={fmtNum(k.completions)} onClick={() => show('')} sub={`${fmtNum(k.passed)} passed · ${fmtNum(k.failed)} failed · ${fmtNum(k.incomplete)} incomplete`} />
          <Kpi label="Students who completed" icon={GraduationCap} value={fmtNum(k.completers)}
            onClick={() => who('Students who completed', { kind: 'completed', on: 'done', view: 'student', ...(type && { otype: type }) })}
            sub={k.completers ? `${(k.completions / k.completers).toFixed(1)} courses each` : null} />
          <Kpi label="Microcertificates" icon={Award} value={fmtNum(k.microcertificates)} onClick={() => set({ type: 'Microcertificate' })}
            sub={`${fmtNum(k.mc_courses)} MC program courses · ${fmtNum(k.short_courses)} CLA short courses`} />
          <Kpi label="Pass rate" icon={BookOpen} value={pct(k.pass_rate)} onClick={() => show('Passed')} sub="Completions with a passing (or no) grade" />
          <Kpi label="Completion rate" icon={Percent} value={pct(k.completion_rate)} onClick={() => jumpTo('by-course')} sub={`${fmtNum(k.enrolled)} enrollments in these courses, any date`} />
          <Kpi label="Median time to complete" icon={Timer} value={k.median_days === null ? '—' : `${fmtNum(k.median_days)} days`} onClick={() => jumpTo('time-to-complete')}
            sub={k.after_access ? `${fmtNum(k.after_access)} completed after access ended` : 'From registration to completion'} />
        </div>

        <ReportCard title="Completions over time" subtitle="By completion date and type" filters={label} dataAsOf={d.data_as_of}
          table={{ columns: [{ key: 'period', label: 'Period', fmt: v => fmtPeriod(v, f.grain, true) }, { key: 'microcertificate', label: 'Microcertificates', num: true }, { key: 'mc_course', label: 'MC program courses', num: true }, { key: 'short_course', label: 'CLA short courses', num: true }, { key: 'course', label: 'Other courses', num: true }, { key: 'passed', label: 'Passed', num: true }, { key: 'total', label: 'Total', num: true }], rows: d.trend }}>
          <TrendChart data={d.trend} grain={f.grain} kind="bar" stacked height={300}
            series={[{ key: 'microcertificate', label: 'Microcertificates', slot: 2 }, { key: 'mc_course', label: 'MC program courses', slot: 4 }, { key: 'short_course', label: 'CLA short courses', slot: 1 }, { key: 'course', label: 'Other courses', slot: 3 }]} />
        </ReportCard>

        <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
          <ReportCard className="xl:col-span-2" title="By type" subtitle="Every enrollment in scope (any date): how many completed, are still in progress or dropped"
            filters={label} dataAsOf={d.data_as_of}
            table={{ columns: [{ key: 'label', label: 'Type' }, { key: 'enrolled', label: 'Enrolled', num: true }, { key: 'completed', label: 'Completed', num: true }, { key: 'passed', label: 'Passed', num: true }, { key: 'active', label: 'In progress', num: true }, { key: 'dropped', label: 'Dropped', num: true }, { key: 'rate', label: 'Completion %', num: true, fmt: pct }, { key: 'pass_rate', label: 'Pass %', num: true, fmt: pct }], rows: d.by_type.map(r => ({ ...r, label: TYPE_LABEL[r.label] || r.label, key: r.label })) }}>
            <Bars data={d.by_type.map(r => ({ ...r, key: r.label, label: TYPE_LABEL[r.label] || r.label }))} horizontal catWidth={190} stacked labels
              series={[{ key: 'completed', label: 'Completed', slot: 2 }, { key: 'active', label: 'In progress', slot: 1 }, { key: 'dropped', label: 'Dropped', slot: 0 }]}
              onClick={x => { const t = x?.payload?.key || x?.key; if (t) set({ type: t }); }} />
          </ReportCard>
          <ReportCard anchor="time-to-complete" title="Time to complete" subtitle="From registration to completion" filters={label} dataAsOf={d.data_as_of} minH={220}
            table={{ columns: [{ key: 'label', label: 'Took' }, { key: 'value', label: 'Completions', num: true }], rows: d.speed }}>
            <div className="pt-2"><ShareBars items={d.speed} colors={[c.series[2], c.series[1], c.series[0], c.series[3], c.axis]} /></div>
          </ReportCard>
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
          <ReportCard title="Result" subtitle="Completions by CampusCE grade" filters={label} dataAsOf={d.data_as_of} minH={220}
            table={{ columns: [{ key: 'label', label: 'Result' }, { key: 'value', label: 'Completions', num: true }], rows: d.by_result }}
            footer="Failed: grade F or Fail. Incomplete: grade I or Incomplete. Everything else (letter grades, Pass, Complete or no grade) counts as passed.">
            <div className="pt-2"><ShareBars items={d.by_result} colors={[c.series[2], c.series[0], c.series[3]]} /></div>
          </ReportCard>
          <ReportCard title="By program" subtitle="Completions in the date range" filters={label} dataAsOf={d.data_as_of}
            table={{ columns: [{ key: 'label', label: 'Program' }, { key: 'completions', label: 'Completions', num: true }, { key: 'completers', label: 'Students', num: true }], rows: d.by_program }}>
            <Bars data={d.by_program} horizontal catWidth={210} labels series={[{ key: 'completions', label: 'Completions' }]} />
          </ReportCard>
          <ReportCard title="Courses completed per student" subtitle="Students by how many courses they completed in the date range" filters={label} dataAsOf={d.data_as_of}
            table={{ columns: [{ key: 'label', label: 'Completed' }, { key: 'value', label: 'Students', num: true }], rows: d.per_person }}>
            <Bars data={d.per_person} labels series={[{ key: 'value', label: 'Students' }]} height={260} />
          </ReportCard>
        </div>

        <ReportCard anchor="by-course" title="By course" subtitle="Courses (SKUs) with completions or students in progress; every enrollment in scope, any date"
          filters={label} dataAsOf={d.data_as_of}
          table={{ columns: [
            { key: 'name', label: 'Course', link: { key: 'id', href: r => `/course/${r.id}` } }, { key: 'sku', label: 'SKU' }, { key: 'type', label: 'Type' },
            { key: 'enrolled', label: 'Enrolled', num: true }, { key: 'completed', label: 'Completed', num: true }, { key: 'active', label: 'In progress', num: true },
            { key: 'dropped', label: 'Dropped', num: true }, { key: 'rate', label: 'Completion %', num: true, fmt: pct }, { key: 'pass_rate', label: 'Pass %', num: true, fmt: pct }, { key: 'median_days', label: 'Median days', num: true },
          ], rows: d.by_course }}>
          <Bars data={d.by_course.slice(0, 15)} category="name" horizontal catWidth={320} stacked
            series={[{ key: 'completed', label: 'Completed', slot: 2 }, { key: 'active', label: 'In progress', slot: 1 }, { key: 'dropped', label: 'Dropped', slot: 0 }]}
            onClick={x => { const id = x?.payload?.id || x?.id; if (id) set({ course: String(id) }); }} />
        </ReportCard>

        <div className="space-y-3 scroll-mt-4" id="completion-records">
          <div>
            <h2 className="section-title">Students who completed</h2>
            <p className="text-xs text-zinc-500 mt-0.5">One row per completed course, matching the filters above. Filter by Result in the list (passed, failed, incomplete), search by name, CampusCE # or SKU, and export every matching row.</p>
          </div>
          <ListTable key={`${scope}-${f.group}-${listExtra}-${type}-${result}`} type="completions" group={f.group} extra={listExtra}
            initialStatus={result} initialSort="completed" initialDir="desc" filtersLabel={label} />
        </div>

        {whoEl}
        {d.data_as_of && <p className="text-xs text-zinc-500">CampusCE data as of {fmtDateTime(d.data_as_of)} CST (synced every 5 minutes). Completed means CampusCE has a completion date or a grade for the registration; when it has only a grade, the completion date is when CampusCE last changed it. Microcertificates are the CLA microcertificates (90x, 91x, 92x ending in 0 or 7) and any CampusCE course titled MicroCertificate; MC program courses are the single courses of the 10K program (sections coded -MC1, -MC2…). Canvas scores come from the linked Canvas enrollment.</p>}
      </div>
    </PageShell>
  );
}

export default function CompletionsPage() {
  return (
    <Suspense fallback={null}>
      <ReportRegistry>
        <Dashboard />
      </ReportRegistry>
    </Suspense>
  );
}
