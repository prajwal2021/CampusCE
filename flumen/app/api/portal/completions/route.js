import { NextResponse } from 'next/server';
import { q } from '@/lib/db';
import { GROUPS, groupLabelExpr } from '@/lib/portal';
import { parseFilters, Params } from '@/lib/filters';
import { REG, R_DONE, R_DROP, R_ACTIVE, AS_OF_SQL, regWhere, coursesSql, rate, KIND_EXPR, KINDS, DONE_AT, RESULT_EXPR, RESULTS } from '@/lib/cce';

export const dynamic = 'force-dynamic';

const DAYS = `extract(epoch FROM ${DONE_AT('r')} - r.registered_at) / 86400`;
const SPEED = [
  ['Within a week', 0, 7], ['1 to 4 weeks', 7, 31], ['1 to 3 months', 31, 91], ['3 to 6 months', 91, 183], ['Over 6 months', 183, 1e6],
];

/**
 * GET /api/portal/completions?scope&group&course&from&to&grain&tests&type
 * Course completions from CampusCE registrations (Completed = CampusCE has a completion date or a grade).
 * The date range applies to the completion date. type narrows to Microcertificate, Short course or Course.
 */
export async function GET(request) {
  try {
    const sp = new URL(request.url).searchParams;
    const f = parseFilters(sp);
    const type = KINDS.includes(sp.get('type')) ? sp.get('type') : null;

    // registrations in scope (program, course, tests, type), without dates
    const scoped = p => [regWhere(f, p, { dates: false }), type ? `${KIND_EXPR('r')} = ${p.add(type)}` : 'TRUE'].join(' AND ');
    // completions whose completion date is in the range
    const done = p => {
      const w = [scoped(p), R_DONE];
      if (f.from) w.push(`${DONE_AT('r')} >= ${p.add(f.from)}::date`);
      if (f.to) w.push(`${DONE_AT('r')} < ${p.add(f.to)}::date + 1`);
      return w.join(' AND ');
    };
    const run = (build) => { const p = new Params(); const sql = build(p); return q(sql, p.values); };

    const [kpi, trend, byKind, byCourse, byProgram, speed, people, courses, asOf] = await Promise.all([
      run(p => `SELECT count(*)::int AS completions, count(DISTINCT r.student_key)::int AS completers,
                       count(*) FILTER (WHERE ${KIND_EXPR('r')} = 'Microcertificate')::int AS microcertificates,
                       count(*) FILTER (WHERE ${KIND_EXPR('r')} = 'Short course')::int AS short_courses,
                       count(*) FILTER (WHERE ${KIND_EXPR('r')} = 'MC program course')::int AS mc_courses,
                       count(*) FILTER (WHERE ${RESULT_EXPR('r')} = 'Passed')::int AS passed,
                       count(*) FILTER (WHERE ${RESULT_EXPR('r')} = 'Failed')::int AS failed,
                       count(*) FILTER (WHERE ${RESULT_EXPR('r')} = 'Incomplete')::int AS incomplete,
                       round(percentile_cont(0.5) WITHIN GROUP (ORDER BY ${DAYS})::numeric)::int AS median_days,
                       count(*) FILTER (WHERE r.access_end_at IS NOT NULL AND ${DONE_AT('r')} > r.access_end_at)::int AS after_access
                FROM ${REG} WHERE ${done(p)}`),
      run(p => `SELECT date_trunc(${p.add(f.grain)}, ${DONE_AT('r')}) AS period,
                       count(*) FILTER (WHERE ${KIND_EXPR('r')} = 'Microcertificate')::int AS microcertificate,
                       count(*) FILTER (WHERE ${KIND_EXPR('r')} = 'Short course')::int AS short_course,
                       count(*) FILTER (WHERE ${KIND_EXPR('r')} = 'MC program course')::int AS mc_course,
                       count(*) FILTER (WHERE ${KIND_EXPR('r')} = 'Course')::int AS course,
                       count(*) FILTER (WHERE ${RESULT_EXPR('r')} = 'Passed')::int AS passed,
                       count(*)::int AS total
                FROM ${REG} WHERE ${done(p)} GROUP BY 1 ORDER BY 1`),
      // enrolled / completed per type over every registration in scope, so the rate is not cut by the date range
      run(p => `SELECT ${KIND_EXPR('r')} AS label, count(*)::int AS enrolled, count(*) FILTER (WHERE ${R_DONE})::int AS completed,
                       count(*) FILTER (WHERE ${R_DONE} AND ${RESULT_EXPR('r')} = 'Passed')::int AS passed,
                       count(*) FILTER (WHERE ${R_ACTIVE})::int AS active, count(*) FILTER (WHERE ${R_DROP})::int AS dropped
                FROM ${REG} WHERE ${scoped(p)} GROUP BY 1 ORDER BY 2 DESC`),
      run(p => `SELECT max(r.course_id) AS id, max(r.name) AS name, r.sku, max(${KIND_EXPR('r')}) AS type,
                       count(*)::int AS enrolled, count(*) FILTER (WHERE ${R_DONE})::int AS completed,
                       count(*) FILTER (WHERE ${R_DONE} AND ${RESULT_EXPR('r')} = 'Passed')::int AS passed,
                       count(*) FILTER (WHERE ${R_ACTIVE})::int AS active, count(*) FILTER (WHERE ${R_DROP})::int AS dropped,
                       round(percentile_cont(0.5) WITHIN GROUP (ORDER BY ${DAYS}) FILTER (WHERE ${R_DONE})::numeric)::int AS median_days
                FROM ${REG} WHERE ${scoped(p)} GROUP BY r.sku
                HAVING count(*) FILTER (WHERE ${R_DONE}) > 0 OR count(*) FILTER (WHERE ${R_ACTIVE}) > 0
                ORDER BY completed DESC, enrolled DESC LIMIT 40`),
      run(p => `SELECT ${groupLabelExpr('r')} AS label, count(*)::int AS completions, count(DISTINCT r.student_key)::int AS completers
                FROM ${REG} WHERE ${done(p)} GROUP BY 1 ORDER BY 2 DESC`),
      run(p => `SELECT ${SPEED.map(([l, a, b]) => `count(*) FILTER (WHERE ${DAYS} >= ${a} AND ${DAYS} < ${b})::int AS "${l}"`).join(', ')}
                FROM ${REG} WHERE ${done(p)}`),
      // people by how many courses they have completed
      run(p => `SELECT n::text AS label, count(*)::int AS value FROM (
                  SELECT r.student_key, CASE WHEN count(*) >= 4 THEN '4+' ELSE count(*)::text END AS n
                  FROM ${REG} WHERE ${done(p)} GROUP BY 1) x GROUP BY 1 ORDER BY 1`),
      run(p => coursesSql(regWhere(f, p, { dates: false }))),
      q(AS_OF_SQL),
    ]);

    const k = kpi.rows[0];
    const kinds = byKind.rows.map(r => ({ ...r, rate: rate(r.completed, r.enrolled), pass_rate: rate(r.passed, r.completed) }));
    const enrolled = kinds.reduce((s, r) => s + r.enrolled, 0);
    const completedAll = kinds.reduce((s, r) => s + r.completed, 0);
    k.completion_rate = rate(completedAll, enrolled);
    k.enrolled = enrolled;
    k.pass_rate = rate(k.passed, k.completions);
    const sp0 = speed.rows[0] || {};

    return NextResponse.json({
      kpis: k,
      trend: trend.rows,
      by_type: kinds,
      by_course: byCourse.rows.map(r => ({ ...r, rate: rate(r.completed, r.enrolled), pass_rate: rate(r.passed, r.completed) })),
      by_result: RESULTS.map(x => ({ label: x, value: k[{ Passed: 'passed', Failed: 'failed', Incomplete: 'incomplete' }[x]] })),
      by_program: by(byProgram.rows),
      speed: SPEED.map(([l]) => ({ label: l, value: sp0[l] || 0 })),
      per_person: people.rows.map(r => ({ label: `${r.label} course${r.label === '1' ? '' : 's'}`, value: r.value })),
      types: KINDS,
      courses: courses.rows,
      programs: Object.entries(GROUPS).map(([key, g]) => ({ key, label: g.label })),
      data_as_of: asOf.rows[0]?.t || null,
    });
  } catch (err) {
    console.error('[flumen] completions', err.message);
    return NextResponse.json({ error: 'Could not load completions right now.' }, { status: 500 });
  }
}

const by = rows => rows.map(r => ({ ...r, label: r.label || 'Other' }));
