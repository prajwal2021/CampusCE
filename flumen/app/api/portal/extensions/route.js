import { NextResponse } from 'next/server';
import { q } from '@/lib/db';
import { GROUPS } from '@/lib/portal';
import { parseFilters, Params } from '@/lib/filters';
import { AS_OF_SQL, regWhere, coursesSql, KIND_EXPR, KINDS, FEE_PAYS, EXT_FROM, EXT_STATUS, EXT_STATUSES, EXT_PAY } from '@/lib/cce';

export const dynamic = 'force-dynamic';

const ST = EXT_STATUS('r');
const PAY = EXT_PAY('r');
const AMT = 'r.x_amount';
const AT = 'r.x_at';
const st = (s, as) => `count(*) FILTER (WHERE ${ST} = '${s}')::int AS ${as}`;
const STATUS_COLS = `${st('In progress', 'in_progress')}, ${st('Expiring in 30 days', 'expiring')}, ${st('Expired, not completed', 'expired')},
                     ${st('Completed', 'completed')}, ${st('Not paid', 'not_paid')}, ${st('Dropped or cancelled', 'dropped')}`;

/**
 * GET /api/portal/extensions?scope&group&course&from&to&grain&tests&type
 * Course extensions (lib/cce.js EXT_FROM): a fee for extending a course on the student's own registration, or a CLA
 * extension bought as its own section and tied to the student's registration in that microcertificate. Status is
 * where the extended registration stands now. The date range applies to the date the extension was added.
 */
export async function GET(request) {
  try {
    const sp = new URL(request.url).searchParams;
    const f = parseFilters(sp);
    const type = KINDS.includes(sp.get('type')) ? sp.get('type') : null;

    const where = p => {
      const w = [regWhere(f, p, { dates: false, counted: false })];
      if (type) w.push(`${KIND_EXPR('r')} = ${p.add(type)}`);
      if (f.from) w.push(`${AT} >= ${p.add(f.from)}::date`);
      if (f.to) w.push(`${AT} < ${p.add(f.to)}::date + 1`);
      return w.join(' AND ');
    };
    const run = build => { const p = new Params(); const sql = build(p); return q(sql, p.values); };

    const [kpi, statuses, pay, trend, byCourse, byUnit, courses, asOf] = await Promise.all([
      run(p => `SELECT count(*)::int AS extensions, count(DISTINCT r.student_key)::int AS students, count(DISTINCT r.sku)::int AS courses,
                       coalesce(sum(${AMT}), 0)::float AS charged,
                       count(*) FILTER (WHERE ${PAY} = 'Paid')::int AS paid, coalesce(sum(${AMT}) FILTER (WHERE ${PAY} = 'Paid'), 0)::float AS paid_amt,
                       count(*) FILTER (WHERE ${PAY} = 'Balance due')::int AS due, coalesce(sum(r.x_order_balance) FILTER (WHERE ${PAY} = 'Balance due'), 0)::float AS due_amt,
                       ${STATUS_COLS}, count(*) FILTER (WHERE r.x_cla)::int AS cla,
                       count(*) FILTER (WHERE r.x_cla AND NOT r.x_separate)::int AS cla_unmatched
                FROM ${EXT_FROM} WHERE ${where(p)}`),
      run(p => `SELECT ${ST} AS label, count(*)::int AS value FROM ${EXT_FROM} WHERE ${where(p)} GROUP BY 1`),
      run(p => `SELECT ${PAY} AS label, count(*)::int AS value, coalesce(sum(${AMT}), 0)::float AS amount FROM ${EXT_FROM} WHERE ${where(p)} GROUP BY 1`),
      run(p => `SELECT date_trunc(${p.add(f.grain)}, ${AT}) AS period, count(*)::int AS extensions, coalesce(sum(${AMT}), 0)::float AS charged,
                       count(*) FILTER (WHERE ${PAY} = 'Paid')::int AS paid
                FROM ${EXT_FROM} WHERE ${where(p)} GROUP BY 1 ORDER BY 1`),
      run(p => `SELECT max(r.course_id) AS id, max(r.name) AS name, r.sku, count(*)::int AS extensions, count(DISTINCT r.student_key)::int AS students,
                       coalesce(sum(${AMT}), 0)::float AS charged, count(*) FILTER (WHERE ${PAY} = 'Paid')::int AS paid, ${STATUS_COLS},
                       max(${AT}) AS last_extended
                FROM ${EXT_FROM} WHERE ${where(p)} GROUP BY r.sku ORDER BY 4 DESC, 1 LIMIT 60`),
      run(p => `SELECT coalesce(r.unit, 'Unassigned') AS label, count(*)::int AS extensions, count(DISTINCT r.student_key)::int AS students,
                       coalesce(sum(${AMT}), 0)::float AS charged
                FROM ${EXT_FROM} WHERE ${where(p)} GROUP BY 1 ORDER BY 2 DESC`),
      run(p => coursesSql(regWhere(f, p, { dates: false, counted: false }))),
      q(AS_OF_SQL),
    ]);

    const order = (rows, keys) => keys.map(k => rows.find(r => r.label === k) || { label: k, value: 0 });
    return NextResponse.json({
      kpis: kpi.rows[0],
      statuses: order(statuses.rows, EXT_STATUSES),
      payment: order(pay.rows, FEE_PAYS).filter(r => r.value),
      trend: trend.rows,
      by_course: byCourse.rows,
      by_unit: byUnit.rows,
      types: KINDS,
      courses: courses.rows,
      programs: Object.entries(GROUPS).map(([key, g]) => ({ key, label: g.label })),
      data_as_of: asOf.rows[0]?.t || null,
    });
  } catch (err) {
    console.error('[flumen] extensions', err.message);
    return NextResponse.json({ error: 'Could not load extension data right now.' }, { status: 500 });
  }
}
