import { NextResponse } from 'next/server';
import { q } from '@/lib/db';
import { GROUPS, CLA_EXPECTED, groupExpr, scopeCond } from '@/lib/portal';
import { notTest, notTestReg } from '@/lib/exclusions';

export const dynamic = 'force-dynamic';

export async function GET(request, { params }) {
  try {
    const key = params.key;
    const T = notTest('e');   // leave CampusCE test enrollments out
    const def = GROUPS[key];
    if (!def) return NextResponse.json({ error: 'Group not found' }, { status: 404 });

    const scope = new URL(request.url).searchParams.get('scope') === 'all' ? 'all' : 'ce';
    const inGroup = `${groupExpr('c')} = '${key}' AND c.workflow_state <> 'deleted'${scopeCond(scope) ? ` AND ${scopeCond(scope)}` : ''}`;
    // CampusCE registrations in this program (the source of truth for students and enrollments)
    const R = `r.counted AND ${notTestReg('r')} AND ${groupExpr('r')} = '${key}'`;
    // a program with no CampusCE registrations (CCFCS lives only in Canvas) is counted from Canvas
    const hasCce = (await q(`SELECT EXISTS (SELECT 1 FROM cce.registrations r WHERE ${R}) AS x`)).rows[0].x;
    // active students per Canvas course, from the source that applies
    const ACTIVE = hasCce
      ? `SELECT r.course_id, r.student_key AS who FROM cce.registrations r WHERE ${R} AND r.state = 'Active' AND r.course_id IS NOT NULL`
      : `SELECT e.course_id, e.user_id::text AS who FROM dbo.canvas_enrollments e WHERE e.type = 'StudentEnrollment' AND ${T} AND e.workflow_state = 'active'`;

    const [counts, breakdown, topCourses, completion, instructors] = await Promise.all([
      q(`SELECT
           (SELECT count(*) FROM dbo.canvas_courses c WHERE ${inGroup}) AS courses,
           (SELECT count(*) FROM dbo.canvas_courses c WHERE ${inGroup} AND c.workflow_state = 'available') AS courses_published,
           (SELECT count(*) FROM dbo.canvas_course_sections s JOIN dbo.canvas_courses c ON c.id = s.course_id
             WHERE ${inGroup} AND s.workflow_state <> 'deleted') AS sections,
           (SELECT count(DISTINCT r.student_key) FROM cce.registrations r WHERE ${R}) AS students,
           (SELECT count(DISTINCT r.student_key) FROM cce.registrations r WHERE ${R} AND r.state = 'Active') AS students_active,
           (SELECT count(DISTINCT e.user_id) FROM dbo.canvas_enrollments e JOIN dbo.canvas_courses c ON c.id = e.course_id
             WHERE ${inGroup} AND e.type = 'TeacherEnrollment' AND e.workflow_state NOT IN ('deleted', 'rejected')) AS instructors,
           (SELECT count(*) FROM cce.registrations r WHERE ${R}) AS enrollments,
           (SELECT count(*) FROM cce.registrations r WHERE ${R} AND r.state = 'Dropped') AS dropped,
           (SELECT count(DISTINCT e.user_id) FROM dbo.canvas_enrollments e JOIN dbo.canvas_courses c ON c.id = e.course_id
             WHERE ${inGroup} AND e.type = 'StudentEnrollment' AND ${T} AND e.workflow_state NOT IN ('deleted', 'rejected')) AS canvas_students,
           (SELECT count(DISTINCT e.user_id) FROM dbo.canvas_enrollments e JOIN dbo.canvas_courses c ON c.id = e.course_id
             WHERE ${inGroup} AND e.type = 'StudentEnrollment' AND ${T} AND e.workflow_state = 'active') AS canvas_students_active,
           (SELECT count(*) FROM dbo.canvas_enrollments e JOIN dbo.canvas_courses c ON c.id = e.course_id
             WHERE ${inGroup} AND e.type = 'StudentEnrollment' AND ${T} AND e.workflow_state NOT IN ('deleted', 'rejected')) AS canvas_enrollments,
           (SELECT count(*) FROM dbo.canvas_assignments a JOIN dbo.canvas_courses c ON c.id = a.context_id AND a.context_type = 'Course'
             WHERE ${inGroup} AND a.workflow_state = 'published') AS assignments`),

      q(`WITH s AS (${ACTIVE})
         SELECT ${def.breakdown} AS label, count(DISTINCT c.id) AS courses, count(DISTINCT s.who) AS students
         FROM dbo.canvas_courses c
         LEFT JOIN s ON s.course_id = c.id
         WHERE ${inGroup}
         GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 40`),

      q(`SELECT c.id, c.name,
                CASE c.workflow_state WHEN 'available' THEN 'Published' WHEN 'claimed' THEN 'Unpublished'
                     WHEN 'completed' THEN 'Concluded' ELSE c.workflow_state END AS status,
                (SELECT count(*) FROM (${ACTIVE}) s WHERE s.course_id = c.id) AS students
         FROM dbo.canvas_courses c WHERE ${inGroup}
         ORDER BY students DESC, c.name LIMIT 8`),

      q(`WITH gc AS (SELECT c.id FROM dbo.canvas_courses c WHERE ${inGroup}),
              pub AS (SELECT a.context_id AS course_id, count(*) AS n FROM dbo.canvas_assignments a
                      WHERE a.context_type = 'Course' AND a.workflow_state = 'published' AND a.context_id IN (SELECT id FROM gc) GROUP BY 1),
              done AS (SELECT s.course_id, s.user_id, count(*) AS n FROM dbo.canvas_submissions s
                       JOIN dbo.canvas_assignments a ON a.id = s.assignment_id AND a.workflow_state = 'published'
                       WHERE s.course_id IN (SELECT id FROM gc) AND s.workflow_state IN ('submitted', 'graded', 'pending_review')
                       GROUP BY 1, 2)
         SELECT round(avg(100.0 * coalesce(done.n, 0) / pub.n)) AS avg_completion_pct
         FROM dbo.canvas_enrollments e
         JOIN pub ON pub.course_id = e.course_id
         LEFT JOIN done ON done.course_id = e.course_id AND done.user_id = e.user_id
         WHERE e.type = 'StudentEnrollment' AND ${T} AND e.workflow_state = 'active'`),

      q(`SELECT u.id AS user_id, u.name, count(DISTINCT e.course_id) AS courses
         FROM dbo.canvas_enrollments e
         JOIN dbo.canvas_users u ON u.id = e.user_id
         JOIN dbo.canvas_courses c ON c.id = e.course_id
         WHERE ${inGroup} AND e.type = 'TeacherEnrollment' AND e.workflow_state = 'active'
         GROUP BY u.id, u.name, u.sortable_name ORDER BY courses DESC, u.sortable_name LIMIT 12`),
    ]);

    let shortStats = null;
    if (key === 'cla') {
      const s = await q(`WITH en AS (
          SELECT r.student_key AS user_id, r.sku, bool_or(r.state = 'Completed') AS done
          FROM cce.registrations r
          WHERE ${R} AND r.state <> 'Dropped' AND substr(r.sku, 3, 1) <> '0'
          GROUP BY r.student_key, r.sku),
        per AS (SELECT user_id, count(*) AS enrolled, count(*) FILTER (WHERE done) AS completed FROM en GROUP BY user_id)
        SELECT coalesce((SELECT count(*) FROM en WHERE done), 0) AS short_completed,
               coalesce((SELECT count(*) FROM en), 0) AS short_enrolled,
               (SELECT round(avg(100.0 * completed / enrolled)) FROM per) AS avg_short_pct`);
      shortStats = s.rows[0];
    }

    let expected = null;
    if (key === 'cla') {
      const found = await q(`SELECT id, sis_source_id, workflow_state FROM dbo.canvas_courses WHERE sis_source_id = ANY($1) AND workflow_state <> 'deleted'`, [CLA_EXPECTED.map(e => e.sis)]);
      const bySis = Object.fromEntries(found.rows.map(r => [r.sis_source_id, r]));
      expected = CLA_EXPECTED.map(e => ({ ...e, found: !!bySis[e.sis], course_id: bySis[e.sis]?.id ?? null }));
    }

    // a program with no CampusCE registrations (CCFCS lives only in Canvas) keeps its Canvas counts
    const mc = counts.rows[0];
    const fromCanvas = !hasCce;
    if (fromCanvas) Object.assign(mc, { students: mc.canvas_students, students_active: mc.canvas_students_active, enrollments: mc.canvas_enrollments, dropped: null });
    return NextResponse.json({
      source: fromCanvas ? 'canvas' : 'campusce',
      scope,
      group: { key, label: def.label, short: def.short, blurb: def.blurb, breakdownTitle: def.breakdownTitle },
      metrics: { ...counts.rows[0], avg_completion_pct: shortStats ? (shortStats.avg_short_pct ?? null) : (completion.rows[0]?.avg_completion_pct ?? null), ...(shortStats ? { short_completed: shortStats.short_completed, short_enrolled: shortStats.short_enrolled } : {}) },
      breakdown: breakdown.rows,
      top_courses: topCourses.rows,
      instructors: instructors.rows,
      expected,
    });
  } catch (err) {
    console.error('[flumen] group', err.message);
    return NextResponse.json({ error: 'Could not load this group right now.' }, { status: 500 });
  }
}
