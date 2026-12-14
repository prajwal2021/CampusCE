import { NextResponse } from 'next/server';
import { q } from '@/lib/db';
import { GROUPS } from '@/lib/portal';
import { parseFilters, Params } from '@/lib/filters';
import { AS_OF_SQL, regWhere, coursesSql, KIND_EXPR, KINDS, FEE_FROM, FEE_AT, FEE_CAT, FEE_CATS, FEE_PAY, FEE_PAYS } from '@/lib/cce';

export const dynamic = 'force-dynamic';

const CAT = FEE_CAT('f');
const AMT = 'f.discountfeeamount';
const EXT = `${CAT} = 'Extension'`;
const FEE = `f.discountfeetype = 'Fee'`;
const OTHER_FEE = `${FEE} AND NOT (${EXT})`;
const DISC = `f.discountfeetype <> 'Fee'`;
// count and dollars of one slice of lines
const slice = (cond, as) => `count(*) FILTER (WHERE ${cond})::int AS ${as}_n, coalesce(sum(${AMT}) FILTER (WHERE ${cond}), 0)::float AS ${as}_amt`;
const SLICES = `${slice(EXT, 'ext')}, ${slice(OTHER_FEE, 'fee')}, ${slice(DISC, 'disc')}`;

/**
 * GET /api/portal/fees?scope&group&course&from&to&grain&tests&type
 * CampusCE fee and discount lines on registrations: course extensions (CampusCE's "50% charge extending a course"),
 * other fees (retake, registration, certificate...) and discounts or scholarships. The date range applies to the
 * date the line was added. Payment is the registration's order (CampusCE records payments per order).
 */
export async function GET(request) {
  try {
    const sp = new URL(request.url).searchParams;
    const f = parseFilters(sp);
    const type = KINDS.includes(sp.get('type')) ? sp.get('type') : null;

    const where = p => {
      const w = [regWhere(f, p, { dates: false, counted: false })];
      if (type) w.push(`${KIND_EXPR('r')} = ${p.add(type)}`);
      if (f.from) w.push(`${FEE_AT('f')} >= ${p.add(f.from)}::date`);
      if (f.to) w.push(`${FEE_AT('f')} < ${p.add(f.to)}::date + 1`);
      return w.join(' AND ');
    };
    const run = build => { const p = new Params(); const sql = build(p); return q(sql, p.values); };

    const [kpi, extPay, trend, byCat, byCourse, byItem, courses, asOf] = await Promise.all([
      run(p => `SELECT count(*)::int AS lines, ${SLICES},
                       count(DISTINCT r.student_key) FILTER (WHERE ${FEE})::int AS fee_students,
                       count(DISTINCT r.student_key) FILTER (WHERE ${EXT})::int AS ext_students,
                       count(DISTINCT r.student_key) FILTER (WHERE ${DISC})::int AS disc_students,
                       count(*) FILTER (WHERE ${EXT} AND ${FEE_PAY('r')} = 'Paid')::int AS ext_paid,
                       count(*) FILTER (WHERE ${EXT} AND ${FEE_PAY('r')} = 'Balance due')::int AS ext_due,
                       count(*) FILTER (WHERE ${FEE} AND ${FEE_PAY('r')} = 'Balance due')::int AS fee_due_n,
                       coalesce(sum(${AMT}) FILTER (WHERE ${FEE} AND ${FEE_PAY('r')} = 'Balance due'), 0)::float AS fee_due_amt
                FROM ${FEE_FROM} WHERE ${where(p)}`),
      run(p => `SELECT ${FEE_PAY('r')} AS label, count(*)::int AS value, coalesce(sum(${AMT}), 0)::float AS amount
                FROM ${FEE_FROM} WHERE ${where(p)} AND ${FEE} GROUP BY 1`),
      run(p => `SELECT date_trunc(${p.add(f.grain)}, ${FEE_AT('f')}) AS period, ${SLICES}
                FROM ${FEE_FROM} WHERE ${where(p)} GROUP BY 1 ORDER BY 1`),
      run(p => `SELECT ${CAT} AS label, count(*)::int AS lines, coalesce(sum(${AMT}), 0)::float AS amount,
                       count(DISTINCT r.student_key)::int AS students,
                       count(*) FILTER (WHERE ${FEE_PAY('r')} = 'Paid')::int AS paid,
                       count(*) FILTER (WHERE ${FEE_PAY('r')} = 'Balance due')::int AS balance_due
                FROM ${FEE_FROM} WHERE ${where(p)} GROUP BY 1`),
      run(p => `SELECT max(r.course_id) AS id, max(r.name) AS name, r.sku, count(*)::int AS lines, ${SLICES},
                       count(*) FILTER (WHERE ${FEE} AND ${FEE_PAY('r')} = 'Balance due')::int AS fee_balance_due
                FROM ${FEE_FROM} WHERE ${where(p)} GROUP BY r.sku
                ORDER BY count(*) FILTER (WHERE ${EXT}) DESC, count(*) FILTER (WHERE ${FEE}) DESC, 4 DESC LIMIT 40`),
      run(p => `SELECT ${CAT} AS category, f.title AS label, max(f.descr) AS description, count(*)::int AS lines,
                       coalesce(sum(${AMT}), 0)::float AS amount, min(${FEE_AT('f')}) AS first_added, max(${FEE_AT('f')}) AS last_added
                FROM ${FEE_FROM} WHERE ${where(p)} GROUP BY 1, 2 ORDER BY 4 DESC LIMIT 60`),
      run(p => coursesSql(regWhere(f, p, { dates: false, counted: false }))),
      q(AS_OF_SQL),
    ]);

    const order = (rows, keys) => keys.map(k => rows.find(r => r.label === k)).filter(Boolean);
    const pay = order(extPay.rows, FEE_PAYS);

    return NextResponse.json({
      kpis: kpi.rows[0],
      fee_payment: pay,
      trend: trend.rows,
      by_category: order(byCat.rows, FEE_CATS),
      by_course: byCourse.rows,
      by_item: byItem.rows,
      categories: FEE_CATS,
      types: KINDS,
      courses: courses.rows,
      programs: Object.entries(GROUPS).map(([key, g]) => ({ key, label: g.label })),
      data_as_of: asOf.rows[0]?.t || null,
    });
  } catch (err) {
    console.error('[flumen] fees', err.message);
    return NextResponse.json({ error: 'Could not load fee data right now.' }, { status: 500 });
  }
}
