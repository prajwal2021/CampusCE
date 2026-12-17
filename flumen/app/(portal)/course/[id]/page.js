'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import {
  useFetch, Loading, ErrorBox, PageShell, Crumbs, Metric, Panel, Table, Facts, StatusBadge, ProgressBar,
  L, fmtDate, fmtDateTime, fmtNum, fmtPct, jumpTo } from '@/components/portal';

export default function CoursePage() {
  const { id } = useParams();
  const { data, error, loading } = useFetch(`/portal/course/${id}`);

  if (loading) return <Loading />;
  if (error) return <PageShell><ErrorBox message={error} /></PageShell>;

  const { course: c, metrics: m, instructors, sections, assignments, students } = data;
  const notInCanvas = data.not_in_canvas || [];
  const exts = data.extensions || [];
  const money = v => (v === null || v === undefined ? '—' : `$${Math.round(v).toLocaleString('en-US')}`);

  return (
    <PageShell>
      <div className="space-y-2">
        <Crumbs items={[{ label: 'Home', href: '/' }, { label: 'Courses', href: '/browse/courses' }, { label: c.name }]} />
        <div className="flex items-start gap-3 flex-wrap">
          <h1 className="page-title">{c.name}</h1>
          <StatusBadge status={c.status} />
          {c.sku && <Link href={`/classes/${encodeURIComponent(c.sku)}`} className="btn-outline text-sm ml-auto">Class report</Link>}
        </div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-8 gap-4">
        {m.source === 'campusce'
          ? <Metric label="Students" onClick={() => jumpTo('students')} value={fmtNum(m.students)} sub={`${fmtNum(m.students_active)} active · ${fmtNum(m.students_completed)} completed · ${fmtNum(m.students_dropped)} dropped (CampusCE)`} />
          : <Metric label="Students" onClick={() => jumpTo('students')} value={fmtNum(m.students)} sub={`${fmtNum(m.students_active)} active · ${fmtNum(m.students_inactive)} inactive · ${fmtNum(m.students_completed)} completed`} />}
        <Metric label="Avg completion" onClick={() => jumpTo('students')} value={fmtPct(m.avg_completion_pct)} sub={`${fmtNum(m.finished_all)} finished every assignment`} />
        <Metric label="Avg grade" onClick={() => jumpTo('students')} value={fmtPct(m.avg_grade_pct)} sub="Current course score" />
        <Metric label="Instructors" onClick={() => jumpTo('instructors')} value={fmtNum(m.instructors)} sub={`${fmtNum(m.sections)} section${m.sections === 1 ? '' : 's'}`} />
        <Metric label="Assignments" onClick={() => jumpTo('assignments')} value={fmtNum(m.assignments_published)} sub={`${fmtNum(m.assignments)} including unpublished`} />
        <Metric label="Quizzes" onClick={() => jumpTo('assignments')} value={fmtNum(m.quizzes)} />
        <Metric label="Graded submissions" onClick={() => jumpTo('assignments')} value={fmtNum(m.graded_submissions)} />
        <Metric label="Awaiting grading" onClick={() => jumpTo('assignments')} value={fmtNum(m.awaiting_grading)} />
      </div>

      <Panel title="Course details">
        <Facts items={[
          ['Program', c.program ? <Link href={`/group/${c.program_key}`} className="text-accent hover:underline">{c.program}</Link> : null],
          ['Course code', c.code],
          ['Account', c.account],
          ['Created', fmtDate(c.created)],
          ['Starts', fmtDate(c.start_at)],
          ['Ends', fmtDate(c.conclude_at)],
        ]} />
      </Panel>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
      <Panel id="instructors" title="Instructors" count={instructors.length}>
        <Table
          rows={instructors}
          empty="No instructors are assigned yet."
          columns={[
            { label: 'Name', render: r => L.person(r.user_id, r.name) },
            { label: 'Status', render: r => <StatusBadge status={r.status} /> },
            { label: 'Last activity', render: r => fmtDateTime(r.last_activity), nowrap: true },
          ]}
        />
      </Panel>

      <Panel title="Sections" count={sections.length}>
        <Table
          rows={sections}
          rowKey={r => r.id}
          columns={[
            { label: 'Section', render: r => L.section(r.id, r.name) },
            { label: 'Status', render: r => <StatusBadge status={r.status} /> },
            { label: 'Active students', num: true, render: r => fmtNum(r.students) },
          ]}
        />
      </Panel>
      </div>

      {notInCanvas.length > 0 && (
        <Panel title="In progress in CampusCE, not enrolled in Canvas" count={notInCanvas.length}>
          <Table
            rows={notInCanvas}
            rowKey={r => r.id}
            columns={[
              { label: 'Student', render: r => (r.user_id ? L.person(r.user_id, r.student) : r.student || '—') },
              { label: 'CampusCE #', render: r => (r.ce_number ? <span className="font-mono text-xs">{r.ce_number}</span> : '—'), nowrap: true },
              { label: 'Status', render: r => <StatusBadge status={r.state} /> },
              { label: 'Registered', render: r => fmtDate(r.registered_at), nowrap: true },
            ]}
          />
          <p className="px-5 py-3 text-xs text-zinc-500 border-t border-surface-3">
            They are counted above. Usually Canvas hasn't created their enrollment yet or the last ADS pull came before it; for older registrations, their CampusCE number may not match a Canvas login.
          </p>
        </Panel>
      )}

      {exts.length > 0 && (
        <Panel title="Extensions" count={exts.length}>
          <Table
            rows={exts}
            rowKey={r => r.id}
            columns={[
              { label: 'Student', render: r => (r.user_id ? L.person(r.user_id, r.student) : r.student || '—') },
              { label: 'CampusCE #', render: r => (r.ce_number ? <span className="font-mono text-xs">{r.ce_number}</span> : '—'), nowrap: true },
              { label: 'Status', render: r => <StatusBadge status={r.status} /> },
              { label: 'Extension', render: r => r.item || '—', className: 'max-w-[260px]' },
              { label: 'Extended on', render: r => fmtDate(r.extended), nowrap: true },
              { label: 'Charge', num: true, render: r => money(r.amount) },
              { label: 'Order payment', render: r => <StatusBadge status={r.payment} /> },
              { label: 'Order balance', num: true, render: r => money(r.order_balance) },
              { label: 'Access ends', render: r => fmtDate(r.access_end_at), nowrap: true },
              { label: 'Days left', num: true, render: r => (r.days_left === null ? '—' : r.days_left < 0 ? 'Ended' : fmtNum(r.days_left)) },
              { label: 'Completed', render: r => fmtDate(r.completed_at), nowrap: true },
              { label: 'Grade', render: r => r.grade || '—' },
              { label: 'Last Canvas activity', render: r => fmtDate(r.last_activity_at), nowrap: true },
              { label: 'Order', render: r => <span className="font-mono text-xs">{r.order_number || '—'}</span>, nowrap: true },
            ]}
          />
          <p className="px-5 py-3 text-xs text-zinc-500 border-t border-surface-3">
            {fmtNum(exts.length)} extension{exts.length === 1 ? '' : 's'} · {money(exts.reduce((s, e) => s + (e.amount || 0), 0))} charged · {fmtNum(exts.filter(e => e.payment === 'Paid').length)} paid. The access end date is the extended one; payment is the order the extension sits on.
          </p>
        </Panel>
      )}

      <Panel id="students" title="Students in Canvas" count={students.length}>
        <Table
          rows={students}
          rowKey={r => r.enrollment_id}
          empty="No students are enrolled yet."
          columns={[
            { label: 'Student', render: r => L.person(r.user_id, r.name) },
            { label: 'CampusCE #', render: r => (r.ce_number ? <span className="font-mono text-xs">{r.ce_number}</span> : '—'), nowrap: true },
            { label: 'Status', render: r => <StatusBadge status={r.status} /> },
            { label: 'Section', render: r => r.section || '—' },
            { label: 'Completion', render: r => <ProgressBar pct={r.completion_pct} label={`${r.completed_assignments} of ${r.total_assignments} assignments`} /> },
            { label: 'Assignments', num: true, render: r => `${fmtNum(r.completed_assignments)} / ${fmtNum(r.total_assignments)}`, nowrap: true },
            { label: 'Grade', num: true, render: r => fmtPct(r.grade_pct) },
            { label: 'Hours active', num: true, render: r => fmtNum(r.hours_active) },
            { label: 'Enrolled', render: r => fmtDate(r.enrolled), nowrap: true },
            { label: 'Last activity', render: r => fmtDate(r.last_activity), nowrap: true },
          ]}
        />
      </Panel>

      <Panel id="assignments" title="Assignments" count={assignments.length}>
        <Table
          rows={assignments}
          rowKey={r => r.id}
          empty="This course has no assignments yet."
          columns={[
            { label: 'Assignment', render: r => L.assignment(r.id, r.title) },
            { label: 'Status', render: r => <StatusBadge status={r.status} /> },
            { label: 'Points', num: true, render: r => fmtNum(r.points) },
            { label: 'Due', render: r => fmtDate(r.due), nowrap: true },
            { label: 'Turned in', num: true, render: r => `${fmtNum(r.submissions)} / ${fmtNum(students.length)}`, nowrap: true },
            { label: 'Avg score', num: true, render: r => fmtNum(r.avg_score) },
          ]}
        />
      </Panel>
    </PageShell>
  );
}
