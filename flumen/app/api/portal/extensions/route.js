import { NextResponse } from 'next/server';
import { q } from '@/lib/db';
import { GROUPS } from '@/lib/portal';
import { parseFilters, Params } from '@/lib/filters';
import { AS_OF_SQL, regWhere, coursesSql, KIND_EXPR, KINDS, FEE_FROM, FEE_AT, FEE_PAY, FEE_PAYS, EXT_COND, EXT_STATUS, EXT_STATUSES } from '@/lib/cce';

export const dynamic = 'force-dynamic';

const ST = EXT_STATUS('r');
const PAY = FEE_PAY('r');
const AMT = 'f.discountfeeamount';
const st = (s, as) => `count(*) FILTER (WHERE ${ST} = '${s}')::int AS ${as}`;
const STATUS_COLS = `${st('In progress', 'in_progress')}, ${st('Expiring in 30 days', 'expiring')}, ${st('Expired, not completed', 'expired')},
                     ${st('Completed', 'completed')}, ${st('Not paid', 'not_paid')}, ${st('Dropped or cancelled', 'dropped')}`;

/**
 * GET /api/portal/extensions?scope&group&course&from&to&grain&tests&type
 * Course extensions: CampusCE fee lines described as a charge for extending a course, each on the student's own
 * registration. Status is where that registration stands now (its access end date is the extended one). The date
 * range applies to the date the extension was added.
 */
export async function GET(request) {
  try {
    const sp = new URL(request.url).searchParams;
    const f = parseFilters(sp);
    const type = KINDS.includes(sp.get('type')) ? sp.get('type') : null;

    const where = p => {
      const w = [EXT_COND('f'), regWhere(f, p, { dates: false, counted: false })];
      if (type) w.push(`${KIND_EXPR('r')} = ${p.add(type)}`);
      if (f.from) w.push(`${FEE_AT('f')} >= ${p.add(f.from)}::date`);
      if (f.to) w.push(`${FEE_AT('f')} < ${p.add(f.to)}::date + 1`);
      return w.join(' AND ');
    };
    const run = build => { const p = new Params(); const sql = build(p); return q(sql, p.values); };

    const [kpi, statuses, pay, trend, byCourse, byUnit, courses, asOf] = await Promise.all([
      run(p => `SELECT count(*)::int AS extensions, count(DISTINCT r.student_key)::int AS students, count(DISTINCT r.sku)::int AS courses,
                       coalesce(sum(${AMT}), 0)::float AS charged,
                       count(*) FILTER (WHERE ${PAY} = 'Paid')::int AS paid, coalesce(sum(${AMT}) FILTER (WHERE ${PAY} = 'Paid'), 0)::float AS paid_amt,
                       count(*) FILTER (WHERE ${PAY} = 'Balance due')::int AS due, coalesce(sum(r.order_balance) FILTER (WHERE ${PAY} = 'Balance due'), 0)::float AS due_amt,
                       ${STATUS_COLS},
                       round(avg(extract(epoch FROM ${FEE_AT('f')} - r.registered_at) / 86400) FILTER (WHERE ${FEE_AT('f')} > r.registered_at + interval '1 day')::numeric)::int AS avg_days_to_extend,
                       count(*) FILTER (WHERE ${FEE_AT('f')} <= r.registered_at + interval '1 day')::int AS at_registration
                FROM ${FEE_FROM} WHERE ${where(p)}`),
      run(p => `SELECT ${ST} AS label, count(*)::int AS value FROM ${FEE_FROM} WHERE ${where(p)} GROUP BY 1`),
      run(p => `SELECT ${PAY} AS label, count(*)::int AS value, coalesce(sum(${AMT}), 0)::float AS amount FROM ${FEE_FROM} WHERE ${where(p)} GROUP BY 1`),
      run(p => `SELECT date_trunc(${p.add(f.grain)}, ${FEE_AT('f')}) AS period, count(*)::int AS extensions, coalesce(sum(${AMT}), 0)::float AS charged,
                       count(*) FILTER (WHERE ${PAY} = 'Paid')::int AS paid
                FROM ${FEE_FROM} WHERE ${where(p)} GROUP BY 1 ORDER BY 1`),
      run(p => `SELECT max(r.course_id) AS id, max(r.name) AS name, r.sku, count(*)::int AS extensions, count(DISTINCT r.student_key)::int AS students,
                       coalesce(sum(${AMT}), 0)::float AS charged, count(*) FILTER (WHERE ${PAY} = 'Paid')::int AS paid, ${STATUS_COLS},
                       max(${FEE_AT('f')}) AS last_extended
                FROM ${FEE_FROM} WHERE ${where(p)} GROUP BY r.sku ORDER BY 4 DESC, 1 LIMIT 60`),
      run(p => `SELECT coalesce(r.unit, 'Unassigned') AS label, count(*)::int AS extensions, count(DISTINCT r.student_key)::int AS students,
                       coalesce(sum(${AMT}), 0)::float AS charged
                FROM ${FEE_FROM} WHERE ${where(p)} GROUP BY 1 ORDER BY 2 DESC`),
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
