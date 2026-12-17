'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import {
  useFetch, Loading, ErrorBox, PageShell, Crumbs, Metric, Panel, Table, StatusBadge, ProgressBar,
  L, linkCls, IdPill, fmtDate, fmtDateTime, fmtNum, fmtPct, jumpTo } from '@/components/portal';

export default function PersonPage() {
  const { id } = useParams();
  const { data, error, loading } = useFetch(`/portal/person/${id}`);

  if (loading) return <Loading />;
  if (error) return <PageShell><ErrorBox message={error} /></PageShell>;

  const { person: p, metrics: m, taking, teaching, submissions } = data;
  const regs = data.registrations || [];
  const exts = data.extensions || [];
  const money = v => (v === null || v === undefined ? '—' : `$${Math.round(v).toLocaleString('en-US')}`);
  const isInstructor = teaching.length > 0;
  const isStudent = taking.length > 0;

  return (
    <PageShell>
      <div className="space-y-2">
        <Crumbs items={[
          { label: 'Home', href: '/' },
          { label: isStudent || !isInstructor ? 'Students' : 'Instructors', href: isStudent || !isInstructor ? '/browse/students' : '/browse/instructors' },
          { label: p.name },
        ]} />
        <div className="flex items-center gap-3 flex-wrap">
          <h1 className="page-title">{p.name}</h1>
          {isStudent && <span className="badge-info">Student</span>}
          {isInstructor && <span className="badge-info">Instructor</span>}
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <IdPill label="CampusCE #" value={p.ce_number} />
          <IdPill label="R#" value={p.r_number} />
          <span className="text-sm text-zinc-500">In Canvas since {fmtDate(p.first_seen)}</span>
        </div>
      </div>

      {isStudent && (
        <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-6 gap-4">
          <Metric label="Courses" onClick={() => jumpTo('enrolled')} value={fmtNum(m.courses_taking)} sub={`${fmtNum(m.courses_active)} active · ${fmtNum(m.courses_completed)} completed · ${fmtNum(m.courses_inactive)} inactive`} />
          <Metric label="Avg completion" onClick={() => jumpTo('enrolled')} value={fmtPct(m.avg_completion_pct)} sub="Across their courses" />
          <Metric label="Avg grade" onClick={() => jumpTo('enrolled')} value={fmtPct(m.avg_grade_pct)} sub="Current course scores" />
          <Metric label="Assignments done" onClick={() => jumpTo('work')} value={fmtNum(m.submitted_assignments)} sub={`${fmtNum(m.graded_assignments)} graded`} />
          {exts.length > 0 && <Metric label="Extensions" onClick={() => jumpTo('extensions')} value={fmtNum(exts.length)} sub={`${money(exts.reduce((s, e) => s + (e.amount || 0), 0))} charged · ${fmtNum(exts.filter(e => e.payment === 'Paid').length)} paid`} />}
        </div>
      )}
      {!isStudent && isInstructor && (
        <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-6 gap-4">
          <Metric label="Courses teaching" onClick={() => jumpTo('teaching')} value={fmtNum(m.courses_teaching)} />
          <Metric label="Active students" onClick={() => jumpTo('teaching')} value={fmtNum(teaching.reduce((s, r) => s + Number(r.students), 0))} sub="Across their courses" />
        </div>
      )}

      {isStudent && (
        <Panel id="enrolled" title="Enrolled in" count={taking.length}>
          <Table
            rows={taking}
            rowKey={r => r.enrollment_id}
            columns={[
              { label: 'Course', render: r => L.course(r.course_id, r.course), className: 'max-w-[320px]' },
              { label: 'Section', render: r => (r.section_id ? L.section(r.section_id, r.section) : '—'), className: 'max-w-[220px]' },
              { label: 'Professor', render: r => (r.instructors?.length
                  ? r.instructors.map((t, i) => (
                      <span key={t.user_id}>{i > 0 && ', '}<Link href={`/person/${t.user_id}`} className={linkCls}>{t.name}</Link></span>))
                  : '—') },
              { label: 'Status', render: r => <StatusBadge status={r.status} /> },
              { label: 'Completion', render: r => <ProgressBar pct={r.completion_pct} label={`${r.completed_assignments} of ${r.total_assignments} assignments`} /> },
              { label: 'Grade', num: true, render: r => fmtPct(r.current_grade) },
              { label: 'Hours active', num: true, render: r => fmtNum(r.hours_active) },
              { label: 'Enrolled', render: r => fmtDate(r.enrolled), nowrap: true },
              { label: 'Last activity', render: r => fmtDate(r.last_activity), nowrap: true },
            ]}
          />
        </Panel>
      )}

      {exts.length > 0 && (
        <Panel id="extensions" title="Extensions" count={exts.length}>
          <Table
            rows={exts}
            rowKey={r => r.id}
            columns={[
              { label: 'Course', render: r => (r.course_id ? L.course(r.course_id, r.course) : r.course), className: 'max-w-[320px]' },
              { label: 'SKU', render: r => <span className="font-mono text-xs">{r.sku || '—'}</span>, nowrap: true },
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
              { label: 'Order', render: r => <span className="font-mono text-xs">{r.order_number || '—'}</span>, nowrap: true },
            ]}
          />
        </Panel>
      )}

      {regs.length > 0 && (
        <Panel title="CampusCE registrations" count={regs.length}>
          <Table
            rows={regs}
            rowKey={r => r.id}
            columns={[
              { label: 'Course', render: r => (<>{r.course_id ? L.course(r.course_id, r.course) : r.course}{r.extended && <span className="badge-info ml-2">Extended</span>}</>), className: 'max-w-[360px]' },
              { label: 'SKU', render: r => <span className="font-mono text-xs">{r.sku || '—'}</span>, nowrap: true },
              { label: 'Term', render: r => r.term || '—', nowrap: true },
              { label: 'Status', render: r => <span title={r.campusce_status}><StatusBadge status={r.status} /></span> },
              { label: 'Registered', render: r => fmtDate(r.registered_at), nowrap: true },
              { label: 'Completed / dropped', render: r => fmtDate(r.dropped_at || r.completed_at), nowrap: true },
              { label: 'Grade', render: r => r.grade || '—' },
              { label: 'Access ends', render: r => fmtDate(r.access_end_at), nowrap: true },
              { label: 'Amount', num: true, render: r => money(r.amount) },
              { label: 'Order', render: r => <span className="font-mono text-xs">{r.order_number || '—'}</span>, nowrap: true },
            ]}
          />
        </Panel>
      )}

      {isInstructor && (
        <Panel id="teaching" title="Teaching" count={teaching.length}>
          <Table
            rows={teaching}
            rowKey={r => r.enrollment_id}
            columns={[
              { label: 'Course', render: r => L.course(r.course_id, r.course), className: 'max-w-[360px]' },
              { label: 'Section', render: r => (r.section_id ? L.section(r.section_id, r.section) : '—'), className: 'max-w-[220px]' },
              { label: 'Status', render: r => <StatusBadge status={r.status} /> },
              { label: 'Active students', num: true, render: r => fmtNum(r.students) },
              { label: 'Assignments', num: true, render: r => fmtNum(r.assignments) },
              { label: 'Since', render: r => fmtDate(r.since), nowrap: true },
              { label: 'Last activity', render: r => fmtDateTime(r.last_activity), nowrap: true },
            ]}
          />
        </Panel>
      )}

      {isStudent && (
        <Panel id="work" title="Recent assignment work" count={submissions.length}>
          <Table
            rows={submissions}
            rowKey={r => `${r.assignment_id}-${r.submitted_at}`}
            empty="No submitted work yet."
            columns={[
              { label: 'Assignment', render: r => L.assignment(r.assignment_id, r.title), className: 'max-w-[320px]' },
              { label: 'Course', render: r => L.course(r.course_id, r.course), className: 'max-w-[280px]' },
              { label: 'Status', render: r => <StatusBadge status={r.status} /> },
              { label: 'Score', num: true, render: r => (r.score === null ? '—' : `${fmtNum(r.score)} / ${fmtNum(r.points)}`), nowrap: true },
              { label: 'Submitted', render: r => fmtDateTime(r.submitted_at), nowrap: true },
              { label: 'Graded', render: r => fmtDate(r.graded_at), nowrap: true },
            ]}
          />
        </Panel>
      )}

      {!isStudent && !isInstructor && (
        <p className="text-sm text-zinc-500">No course activity is linked to this person.</p>
      )}
    </PageShell>
  );
}
