import { NextResponse } from 'next/server';
import { q } from '@/lib/db';
import { GROUPS, groupExpr, scopeCond } from '@/lib/portal';
import { notTest, notTestReg } from '@/lib/exclusions';

export const dynamic = 'force-dynamic';

export async function GET(request) {
  try {
    const sp = new URL(request.url).searchParams;
    const T = notTest('e');   // leave CampusCE test enrollments out
    const scope = sp.get('scope') === 'all' ? 'all' : 'ce';
    const group = GROUPS[sp.get('group')] ? sp.get('group') : null;   // whitelisted key, safe to inline
    const sc = (scopeCond(scope) ? ` AND ${scopeCond(scope)}` : '') + (group ? ` AND ${groupExpr('c')} = '${group}'` : '');
    const scopeOnly = `c.workflow_state <> 'deleted'${scopeCond(scope) ? ` AND ${scopeCond(scope)}` : ''}`;
    const live = `c.workflow_state <> 'deleted'${sc}`;
    const R = `r.counted AND ${notTestReg('r')}${group ? ` AND ${groupExpr('r')} = '${group}'` : ''}`;   // CampusCE registrations

    const res = await q(`
      SELECT
        (SELECT count(*) FROM dbo.canvas_courses c WHERE ${live}) AS courses,
        (SELECT count(*) FROM dbo.canvas_courses c WHERE c.workflow_state = 'available'${sc}) AS courses_published,
        (SELECT count(*) FROM dbo.canvas_courses WHERE workflow_state <> 'deleted') AS courses_all,
        (SELECT count(*) FROM dbo.canvas_course_sections s JOIN dbo.canvas_courses c ON c.id = s.course_id
          WHERE s.workflow_state <> 'deleted' AND ${live}) AS sections,
        (SELECT count(DISTINCT r.student_key) FROM cce.registrations r WHERE ${R}) AS students,
        (SELECT count(DISTINCT r.student_key) FROM cce.registrations r WHERE ${R} AND r.state = 'Active') AS students_active,
        (SELECT count(DISTINCT e.user_id) FROM dbo.canvas_enrollments e JOIN dbo.canvas_courses c ON c.id = e.course_id
          WHERE e.type = 'TeacherEnrollment' AND e.workflow_state NOT IN ('deleted', 'rejected') AND ${live}) AS instructors,
        (SELECT count(DISTINCT e.user_id) FROM dbo.canvas_enrollments e JOIN dbo.canvas_courses c ON c.id = e.course_id
          WHERE e.type = 'TeacherEnrollment' AND e.workflow_state = 'active' AND ${live}) AS instructors_active,
        (SELECT count(*) FROM cce.registrations r WHERE ${R}) AS enrollments,
        (SELECT count(*) FROM cce.registrations r WHERE ${R} AND r.state = 'Active') AS enrollments_active,
        (SELECT count(*) FROM cce.registrations r WHERE ${R} AND r.state = 'Dropped') AS enrollments_dropped,
        (SELECT max(synced_at) FROM etl.sync_state WHERE source = 'campusce') AS campusce_as_of,
        (SELECT count(*) FROM dbo.canvas_assignments a JOIN dbo.canvas_courses c ON c.id = a.context_id AND a.context_type = 'Course'
          WHERE a.workflow_state <> 'deleted' AND ${live}) AS assignments,
        (SELECT count(*) FROM dbo.canvas_assignments a JOIN dbo.canvas_courses c ON c.id = a.context_id AND a.context_type = 'Course'
          WHERE a.workflow_state = 'published' AND ${live}) AS assignments_published,
        (SELECT max(finished_at) FROM etl.run_table) AS data_as_of
    `);

    const groups = await q(`
      SELECT g.key, count(DISTINCT c.id) AS courses,
             count(DISTINCT e.user_id) FILTER (WHERE e.type = 'StudentEnrollment' AND ${T} AND e.workflow_state = 'active') AS students,
             count(DISTINCT e.user_id) FILTER (WHERE e.type = 'TeacherEnrollment' AND e.workflow_state = 'active') AS instructors
      FROM (SELECT c.id, ${groupExpr('c')} AS key FROM dbo.canvas_courses c WHERE ${scopeOnly}) g
      JOIN dbo.canvas_courses c ON c.id = g.id
      LEFT JOIN dbo.canvas_enrollments e ON e.course_id = c.id
      GROUP BY g.key`);
    const regGroups = await q(`SELECT ${groupExpr('r')} AS key, count(DISTINCT r.student_key) FILTER (WHERE r.state = 'Active') AS students
      FROM cce.registrations r WHERE r.counted AND ${notTestReg('r')} GROUP BY 1`);
    const regByKey = Object.fromEntries(regGroups.rows.map(r => [r.key, r]));
    // programs sold through CampusCE count CampusCE students; Canvas-only programs (CCFCS) keep their Canvas count
    const byKey = Object.fromEntries(groups.rows.map(r => [r.key, { ...r, students: regByKey[r.key] ? regByKey[r.key].students : r.students }]));

    return NextResponse.json({
      ...res.rows[0],
      scope,
      group,
      groups: Object.entries(GROUPS).map(([key, g]) => ({
        key, label: g.label, short: g.short, blurb: g.blurb,
        courses: byKey[key]?.courses ?? 0, students: byKey[key]?.students ?? 0, instructors: byKey[key]?.instructors ?? 0,
      })),
    });
  } catch (err) {
    console.error('[flumen] summary', err.message);
    return NextResponse.json({ error: 'Could not load the overview right now.' }, { status: 500 });
  }
}
