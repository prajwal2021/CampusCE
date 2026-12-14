import { NextResponse } from 'next/server';
import { q } from '@/lib/db';
import { studentProgress, progressMetrics, instructorsOfCourse } from '@/lib/portal-queries';
import { GROUPS, groupExpr } from '@/lib/portal';
import { notTestReg } from '@/lib/exclusions';
import { FEE_FROM, FEE_AT, FEE_PAY, EXT_COND, EXT_STATUS, DONE_AT } from '@/lib/cce';

export const dynamic = 'force-dynamic';

export async function GET(request, { params }) {
  try {
    const id = parseInt(params.id);
    if (!Number.isSafeInteger(id)) return NextResponse.json({ error: 'Course not found' }, { status: 404 });

    const course = await q(
      `SELECT c.id, c.name, c.course_code AS code, c.sis_source_id AS sku, c.account_desc AS account,
              CASE c.workflow_state WHEN 'available' THEN 'Published' WHEN 'claimed' THEN 'Unpublished'
                   WHEN 'completed' THEN 'Concluded' ELSE c.workflow_state END AS status,
              c.created_at AS created, c.start_at, c.conclude_at, ${groupExpr('c')} AS program_key
       FROM dbo.canvas_courses c WHERE c.id = $1 AND c.workflow_state <> 'deleted'`, [id]);
    if (course.rows.length === 0) return NextResponse.json({ error: 'Course not found' }, { status: 404 });
    course.rows[0].program = GROUPS[course.rows[0].program_key]?.label || null;

    // CampusCE registrations of this course: the source of truth for who is enrolled (Canvas supplies progress)
    const [students, instructors, sections, assignments, totals, regs, extensions] = await Promise.all([
      studentProgress(id),
      instructorsOfCourse(id),
      q(`SELECT s.id, s.name, CASE s.workflow_state WHEN 'active' THEN 'Active' ELSE s.workflow_state END AS status,
                (SELECT count(*) FROM dbo.canvas_enrollments e WHERE e.course_section_id = s.id
                   AND e.type = 'StudentEnrollment' AND e.workflow_state = 'active') AS students
         FROM dbo.canvas_course_sections s WHERE s.course_id = $1 AND s.workflow_state <> 'deleted' ORDER BY s.name`, [id]),
      q(`SELECT a.id, a.title,
                CASE a.workflow_state WHEN 'published' THEN 'Published' ELSE 'Unpublished' END AS status,
                a.points_possible AS points, a.due_at AS due,
                (SELECT count(*) FROM dbo.canvas_submissions s WHERE s.assignment_id = a.id
                   AND s.workflow_state IN ('submitted', 'graded', 'pending_review')) AS submissions,
                (SELECT round(avg(s.score)::numeric, 1) FROM dbo.canvas_submissions s WHERE s.assignment_id = a.id
                   AND s.workflow_state = 'graded' AND s.score IS NOT NULL) AS avg_score
         FROM dbo.canvas_assignments a
         WHERE a.context_id = $1 AND a.context_type = 'Course' AND a.workflow_state <> 'deleted'
         ORDER BY a.due_at NULLS LAST, a.title`, [id]),
      q(`SELECT (SELECT count(*) FROM dbo.canvas_quizzes WHERE context_id = $1 AND context_type = 'Course' AND workflow_state <> 'deleted') AS quizzes,
                (SELECT count(*) FROM dbo.canvas_submissions WHERE course_id = $1 AND workflow_state = 'graded') AS graded_submissions,
                (SELECT count(*) FROM dbo.canvas_submissions WHERE course_id = $1 AND workflow_state IN ('submitted', 'pending_review')) AS awaiting_grading`, [id]),
      q(`SELECT r.id, r.canvas_user_id AS user_id, r.student, r.ce_number, r.state, r.registered_at, r.dropped_at, r.completed_at,
                r.canvas_enrollment_id, r.canvas_state, (r.counted AND ${notTestReg('r')}) AS real
         FROM cce.registrations r WHERE r.course_id = $1 ORDER BY r.registered_at DESC`, [id]),
      // course extensions (CampusCE's charge for extending a course) on this course's registrations; test students left out
      q(`SELECT concat_ws('-', f.orderdetailid, f.itemid, f.feediscountcode) AS id, r.canvas_user_id AS user_id, r.student, r.ce_number,
                ${EXT_STATUS('r')} AS status, ${FEE_AT('f')} AS extended, f.discountfeeamount::float AS amount,
                ${FEE_PAY('r')} AS payment, r.order_balance::float AS order_balance, r.access_end_at,
                CASE WHEN r.access_end_at IS NOT NULL THEN floor(extract(epoch FROM r.access_end_at - now()) / 86400)::int END AS days_left,
                CASE WHEN r.state = 'Completed' THEN ${DONE_AT('r')} END AS completed_at, r.grade, r.last_activity_at, r.order_number
         FROM ${FEE_FROM}
         WHERE ${EXT_COND('f')} AND r.course_id = $1 AND ${notTestReg('r')}
         ORDER BY extended DESC`, [id]),
    ]);

    const real = regs.rows.filter(r => r.real);
    const fromCampusCE = regs.rows.length > 0;   // a Canvas-only course (no CampusCE registrations) keeps Canvas counts
    const enrolledRegs = real.filter(r => r.state !== 'Dropped');
    const enrolment = fromCampusCE ? {
      source: 'campusce',
      students: enrolledRegs.length,
      students_active: real.filter(r => r.state === 'Active').length,
      students_completed: real.filter(r => r.state === 'Completed').length,
      students_dropped: real.filter(r => r.state === 'Dropped').length,
      canvas_students: students.rows.length,
    } : { source: 'canvas' };
    // still in progress in CampusCE but with no live enrollment in Canvas (not provisioned yet, the Canvas copy is behind,
    // or the CampusCE number doesn't match a Canvas login). Completed ones are left out: Canvas often removes or
    // concludes enrollments after a course ends, so a missing one is expected there.
    const notInCanvas = real.filter(r => r.state === 'Active' && (!r.canvas_enrollment_id || r.canvas_state === 'deleted'))
      .map(({ real: _r, canvas_enrollment_id: _e, ...r }) => r);

    return NextResponse.json({
      course: course.rows[0],
      metrics: {
        ...progressMetrics(students.rows),
        ...enrolment,
        instructors: instructors.rows.length,
        sections: sections.rows.length,
        assignments: assignments.rows.length,
        assignments_published: assignments.rows.filter(a => a.status === 'Published').length,
        quizzes: parseInt(totals.rows[0].quizzes),
        graded_submissions: parseInt(totals.rows[0].graded_submissions),
        awaiting_grading: parseInt(totals.rows[0].awaiting_grading),
      },
      instructors: instructors.rows,
      sections: sections.rows,
      assignments: assignments.rows,
      students: students.rows,
      not_in_canvas: notInCanvas,
      extensions: extensions.rows,
    });
  } catch (err) {
    return NextResponse.json({ error: 'Could not load this course right now.' }, { status: 500 });
  }
}
