import { NextResponse } from 'next/server';
import { q } from '@/lib/db';
import { GROUPS, groupExpr, groupLabelExpr } from '@/lib/portal';
import { parseFilters, Params } from '@/lib/filters';
import { isTestReg, loadExclusions } from '@/lib/exclusions';
import { REG, R_DROP, R_DONE, R_ACTIVE, AS_OF_SQL, regWhere, coursesSql, rate } from '@/lib/cce';

export const dynamic = 'force-dynamic';

/**
 * GET /api/portal/drops?scope&group&course&from&to&grain&tests=include
 * Drops and retention from CampusCE registrations, with test registrations shown separately. Every figure is
 * computed both ways, so the page can say how much the tests would have moved the drop rate.
 *   A drop is a registration CampusCE marks Dropped or Dropped and Refunded; its date is CampusCE's drop date.
 *   Rates use registrations made in the date range (a cohort) and how many of those were dropped.
 *   "Drops over time" and the records use the drop date.
 */
export async function GET(request) {
  try {
    const f = parseFilters(new URL(request.url).searchParams);
    const all = { ...f, tests: true };          // filters always include tests; is_test splits them
    const T = isTestReg('r');

    const kp = new Params();
    const kpiSql = `
      SELECT count(*) FILTER (WHERE NOT t)::int AS enrollments,
             count(*) FILTER (WHERE NOT t AND d)::int AS dropped,
             count(*) FILTER (WHERE t)::int AS test_enrollments,
             count(*) FILTER (WHERE t AND d)::int AS test_dropped,
             count(*) FILTER (WHERE NOT t AND done)::int AS completed,
             count(*) FILTER (WHERE NOT t AND active)::int AS active,
             count(*) FILTER (WHERE NOT t AND d AND refunded)::int AS refunded,
             count(*) FILTER (WHERE NOT t AND d AND canvas_state = 'active')::int AS still_in_canvas,
             count(*) FILTER (WHERE NOT t AND d AND before_start)::int AS before_start,
             count(*) FILTER (WHERE NOT t AND d AND free)::int AS free_dropped,
             count(DISTINCT student_key) FILTER (WHERE NOT t AND d)::int AS students_dropped,
             percentile_cont(0.5) WITHIN GROUP (ORDER BY days) FILTER (WHERE NOT t AND d) AS median_days
      FROM (SELECT r.student_key, ${T} AS t, ${R_DROP} AS d, ${R_DONE} AS done, ${R_ACTIVE} AS active, r.refunded, r.canvas_state,
                   r.dropped_before_start AS before_start, r.free,
                   extract(epoch FROM r.dropped_at - r.registered_at) / 86400 AS days
            FROM ${REG} WHERE ${regWhere(all, kp)}) x`;

    // CampusCE drops that are not counted: the student switched to another registration of the same class, or the
    // registration was never paid for (see cce_model.sql). Shown so the drop rate can be traced back to CampusCE.
    const np = new Params();
    const notCountedSql = `
      SELECT count(*) FILTER (WHERE r.switched)::int AS switched, count(*) FILTER (WHERE r.never_paid)::int AS never_paid
      FROM ${REG} WHERE ${regWhere(f, np, { counted: false })} AND (r.switched OR r.never_paid)`;

    // Drops by the day / week / month they happened (drop date in range)
    const tp = new Params();
    const tWhere = regWhere(all, tp, { on: 'r.dropped_at' });
    const g = tp.add(f.grain);
    const fromP = tp.add(f.from);
    const toP = tp.add(f.to);
    const trendSql = `
      WITH base AS (SELECT r.dropped_at AS at, ${T} AS t, r.refunded FROM ${REG} WHERE ${tWhere} AND ${R_DROP}),
      bounds AS (SELECT date_trunc(${g}, coalesce(${fromP}::date, min(at))) AS lo, date_trunc(${g}, coalesce(${toP}::date, max(at))) AS hi FROM base),
      periods AS (SELECT generate_series(lo, hi, ('1 ' || ${g})::interval) AS p FROM bounds WHERE lo IS NOT NULL LIMIT 1500),
      agg AS (SELECT date_trunc(${g}, at) AS p, count(*) FILTER (WHERE NOT t) AS real, count(*) FILTER (WHERE t) AS test,
                     count(*) FILTER (WHERE NOT t AND refunded) AS refunded FROM base GROUP BY 1)
      SELECT periods.p AS period, coalesce(agg.real, 0)::int AS drops, coalesce(agg.test, 0)::int AS test_drops,
             coalesce(agg.refunded, 0)::int AS refunded,
             sum(coalesce(agg.real, 0)) OVER (ORDER BY periods.p)::int AS cumulative
      FROM periods LEFT JOIN agg ON agg.p = periods.p ORDER BY 1`;

    // Drop rate of each registration cohort (registered in the period, dropped at any time since)
    const cp = new Params();
    const cWhere = regWhere(all, cp);
    const cg = cp.add(f.grain);
    const cohortSql = `
      SELECT date_trunc(${cg}, r.registered_at) AS period,
             count(*) FILTER (WHERE NOT ${T})::int AS enrollments,
             count(*) FILTER (WHERE NOT ${T} AND ${R_DROP})::int AS dropped,
             count(*)::int AS enrollments_all,
             count(*) FILTER (WHERE ${R_DROP})::int AS dropped_all
      FROM ${REG} WHERE ${cWhere} GROUP BY 1 ORDER BY 1 LIMIT 1500`;

    const bp = new Params();
    const bWhere = regWhere(all, bp);
    const breakdown = (key, label, order = '4 DESC, 3 DESC') => `
      SELECT ${key} AS key, ${label} AS label,
             count(*) FILTER (WHERE NOT ${T})::int AS enrollments,
             count(*) FILTER (WHERE NOT ${T} AND ${R_DROP})::int AS dropped,
             count(*) FILTER (WHERE ${T})::int AS test_enrollments,
             count(*) FILTER (WHERE ${T} AND ${R_DROP})::int AS test_dropped,
             count(*) FILTER (WHERE NOT ${T} AND ${R_DROP} AND r.refunded)::int AS refunded
      FROM ${REG} WHERE ${bWhere} GROUP BY 1, 2 ORDER BY ${order}`;
    const byProgramSql = breakdown(groupExpr('r'), groupLabelExpr('r'));
    const byUnitSql = breakdown(`coalesce(r.unit, 'Unassigned')`, `coalesce(r.unit, 'Unassigned')`);
    const byCourseSql = `
      SELECT max(r.course_id) AS id, max(r.name) AS name, r.sku,
             count(*) FILTER (WHERE NOT ${T})::int AS enrollments,
             count(*) FILTER (WHERE NOT ${T} AND ${R_DROP})::int AS dropped,
             count(*) FILTER (WHERE ${T})::int AS test_enrollments,
             count(*) FILTER (WHERE ${T} AND ${R_DROP})::int AS test_dropped
      FROM ${REG} WHERE ${bWhere} GROUP BY r.sku
      HAVING count(*) FILTER (WHERE ${R_DROP}) > 0
      ORDER BY 5 DESC, 7 DESC, 2 LIMIT 15`;

    // How long after registering, and how engaged in Canvas, the (real) drops were
    const shapeSql = `
      WITH d AS (SELECT r.canvas_user_id AS user_id, r.course_id, r.canvas_enrollment_id, r.last_activity_at,
                        extract(epoch FROM r.dropped_at - r.registered_at) / 86400 AS days
                 FROM ${REG} WHERE ${bWhere} AND ${R_DROP} AND NOT ${T}),
      sub AS (SELECT DISTINCT s.user_id, s.course_id FROM dbo.canvas_submissions s
              WHERE s.course_id IN (SELECT course_id FROM d WHERE course_id IS NOT NULL)
                AND s.workflow_state IN ('submitted', 'graded', 'pending_review'))
      SELECT count(*) FILTER (WHERE days < 1)::int AS t0, count(*) FILTER (WHERE days >= 1 AND days < 8)::int AS t1,
             count(*) FILTER (WHERE days >= 8 AND days < 31)::int AS t2, count(*) FILTER (WHERE days >= 31 AND days < 91)::int AS t3,
             count(*) FILTER (WHERE days >= 91)::int AS t4,
             count(*) FILTER (WHERE d.canvas_enrollment_id IS NULL)::int AS no_canvas,
             count(*) FILTER (WHERE d.canvas_enrollment_id IS NOT NULL AND d.last_activity_at IS NULL)::int AS never,
             count(*) FILTER (WHERE d.last_activity_at IS NOT NULL AND sub.user_id IS NULL)::int AS looked,
             count(*) FILTER (WHERE d.last_activity_at IS NOT NULL AND sub.user_id IS NOT NULL)::int AS worked
      FROM d LEFT JOIN sub ON sub.user_id = d.user_id AND sub.course_id = d.course_id`;

    // Who processed the drops in CampusCE
    const byStaffSql = `
      SELECT coalesce(r.changed_by, 'Unknown') AS label, count(*) FILTER (WHERE NOT ${T})::int AS drops,
             count(*) FILTER (WHERE ${T})::int AS test_drops, count(*) FILTER (WHERE NOT ${T} AND r.refunded)::int AS refunded
      FROM ${REG} WHERE ${bWhere} AND ${R_DROP} GROUP BY 1 ORDER BY 2 DESC, 3 DESC LIMIT 12`;

    // Drop records (drop date in range), tests included and flagged
    const rp = new Params();
    const recordsSql = `
      SELECT r.id, r.canvas_user_id AS user_id, r.student, r.ce_number, r.course_id, r.name AS course, r.sku,
             ${groupLabelExpr('r')} AS program, r.unit, r.term, r.registered_at AS enrolled, r.dropped_at,
             round((extract(epoch FROM r.dropped_at - r.registered_at) / 86400)::numeric, 1)::float AS days_enrolled,
             r.last_activity_at AS last_activity, r.status, r.refunded, r.changed_by, r.net_amount::float AS amount,
             CASE r.canvas_state WHEN 'active' THEN 'Still active' WHEN 'inactive' THEN 'Deactivated' WHEN 'deleted' THEN 'Removed'
                  WHEN 'completed' THEN 'Concluded' ELSE CASE WHEN r.course_id IS NULL THEN 'Course not in Canvas' ELSE 'Not in Canvas' END END AS canvas,
             ${T} AS is_test
      FROM ${REG} WHERE ${regWhere(all, rp, { on: 'r.dropped_at' })} AND ${R_DROP}
      ORDER BY r.dropped_at DESC NULLS LAST LIMIT 3000`;

    const lp = new Params();
    const courseList = coursesSql(regWhere({ ...all, course: null, from: null, to: null }, lp));

    const [kpi, trend, cohort, byProgram, byUnit, byCourse, shape, byStaff, records, asOf, courses, notCounted] = await Promise.all([
      q(kpiSql, kp.values), q(trendSql, tp.values), q(cohortSql, cp.values), q(byProgramSql, bp.values),
      q(byUnitSql, bp.values), q(byCourseSql, bp.values), q(shapeSql, bp.values), q(byStaffSql, bp.values),
      q(recordsSql, rp.values), q(AS_OF_SQL), q(courseList, lp.values), q(notCountedSql, np.values),
    ]);

    const k = kpi.rows[0];
    const allEnr = k.enrollments + k.test_enrollments, allDrop = k.dropped + k.test_dropped;
    const kpis = {
      ...k,
      ...notCounted.rows[0],
      median_days: k.median_days === null ? null : Math.round(k.median_days * 10) / 10,
      drop_rate: rate(k.dropped, k.enrollments),
      drop_rate_with_tests: rate(allDrop, allEnr),
      retention_rate: k.enrollments ? Math.round((1000 * (k.enrollments - k.dropped)) / k.enrollments) / 10 : null,
    };
    const shown = f.tests
      ? { enrollments: allEnr, dropped: allDrop, drop_rate: kpis.drop_rate_with_tests }
      : { enrollments: k.enrollments, dropped: k.dropped, drop_rate: kpis.drop_rate };

    const s = shape.rows[0] || {};
    const ex = loadExclusions();
    const withRate = r => ({ ...r, drop_rate: rate(r.dropped, r.enrollments) });
    return NextResponse.json({
      source: 'campusce',
      filters: f,
      data_as_of: asOf.rows[0]?.t || null,
      kpis: { ...kpis, shown },
      trend: trend.rows,
      cohort: cohort.rows.map(r => ({
        ...r, drop_rate: rate(r.dropped, r.enrollments), drop_rate_with_tests: rate(r.dropped_all, r.enrollments_all),
      })),
      by_program: byProgram.rows.map(withRate),
      by_unit: byUnit.rows.filter(r => r.enrollments + r.test_enrollments > 0).map(withRate),
      by_course: byCourse.rows.map(withRate),
      by_staff: byStaff.rows,
      time_to_drop: [['t0', 'Same day', s.t0], ['t1', '1–7 days', s.t1], ['t2', '8–30 days', s.t2], ['t3', '31–90 days', s.t3], ['t4', 'Over 90 days', s.t4]]
        .map(([key, label, value]) => ({ key, label, value: value || 0 })),
      engagement: [['Never opened the course', s.never], ['Opened, turned nothing in', s.looked], ['Turned in some work', s.worked], ['Not linked to Canvas', s.no_canvas]]
        .map(([label, value]) => ({ label, value: value || 0 })),
      records: records.rows,
      excluded: { users: ex.users.length + ex.students.length, enrollments: ex.enrollments.length + ex.registrations.length },
      courses: courses.rows,
      programs: Object.entries(GROUPS).map(([key, gr]) => ({ key, label: gr.label })),
    });
  } catch (err) {
    console.error('[flumen] drops', err.message);
    return NextResponse.json({ error: 'Could not load drop figures right now.' }, { status: 500 });
  }
}
