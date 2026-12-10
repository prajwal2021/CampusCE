import { NextResponse } from 'next/server';
import { q } from '@/lib/db';
import { GROUPS } from '@/lib/portal';
import { parseFilters, Params } from '@/lib/filters';
import { REG, AS_OF_SQL, regWhere, coursesSql, rate, KIND_EXPR, KINDS, DONE_AT, ACCESS_BUCKET, ACCESS_BUCKETS } from '@/lib/cce';

export const dynamic = 'force-dynamic';

const B = ACCESS_BUCKET('r');
const cnt = (bucket, as) => `count(*) FILTER (WHERE ${B} = '${bucket}')::int AS ${as}`;

/**
 * GET /api/portal/access?scope&group&course&from&to&grain&tests&type
 * Registrations (dropped ones left out) against their CampusCE access end date: expired with or without completion,
 * expiring soon, still open. The date range applies to the access end date; registrations with no access end date
 * are counted separately and only when no date range is set.
 */
export async function GET(request) {
  try {
    const sp = new URL(request.url).searchParams;
    const f = parseFilters(sp);
    const type = KINDS.includes(sp.get('type')) ? sp.get('type') : null;

    const scoped = p => [regWhere(f, p, { dates: false }), `r.state <> 'Dropped'`, type ? `${KIND_EXPR('r')} = ${p.add(type)}` : 'TRUE'].join(' AND ');
    const inRange = p => {
      const w = [scoped(p)];
      if (f.from) w.push(`r.access_end_at >= ${p.add(f.from)}::date`);
      if (f.to) w.push(`r.access_end_at < ${p.add(f.to)}::date + 1`);
      return w.join(' AND ');
    };
    const run = build => { const p = new Params(); const sql = build(p); return q(sql, p.values); };
    const buckets = `${cnt('Expired, not completed', 'expired_open')}, ${cnt('Expired, completed', 'expired_done')},
                     ${cnt('Expiring in 30 days', 'expiring')}, ${cnt('Access open', 'open')}, ${cnt('Completed, access open', 'done_open')}`;

    const [kpi, trend, byCourse, byUnit, lengths, courses, asOf] = await Promise.all([
      run(p => `SELECT count(*)::int AS registrations, count(r.access_end_at)::int AS with_date, ${buckets},
                       count(*) FILTER (WHERE r.access_end_at IS NULL)::int AS no_date,
                       count(*) FILTER (WHERE r.state = 'Completed' AND r.access_end_at IS NOT NULL AND ${DONE_AT('r')} > r.access_end_at)::int AS done_after_end,
                       round(avg(extract(epoch FROM r.access_end_at - r.registered_at) / 86400)::numeric)::int AS avg_days
                FROM ${REG} WHERE ${inRange(p)}`),
      run(p => `SELECT date_trunc(${p.add(f.grain)}, r.access_end_at) AS period, ${buckets}
                FROM ${REG} WHERE ${inRange(p)} AND r.access_end_at IS NOT NULL GROUP BY 1 ORDER BY 1`),
      run(p => `SELECT max(r.course_id) AS id, max(r.name) AS name, r.sku, count(*)::int AS registrations, ${buckets},
                       count(*) FILTER (WHERE r.access_end_at IS NULL)::int AS no_date,
                       round(avg(extract(epoch FROM r.access_end_at - r.registered_at) / 86400)::numeric)::int AS avg_days
                FROM ${REG} WHERE ${inRange(p)} GROUP BY r.sku
                HAVING count(r.access_end_at) > 0 ORDER BY count(*) FILTER (WHERE ${B} LIKE 'Expired%') DESC, 4 DESC LIMIT 40`),
      run(p => `SELECT coalesce(r.unit, 'Unassigned') AS label, count(r.access_end_at)::int AS with_date, ${buckets}
                FROM ${REG} WHERE ${inRange(p)} GROUP BY 1 HAVING count(r.access_end_at) > 0 ORDER BY 2 DESC`),
      run(p => `SELECT CASE WHEN d < 31 THEN 'Up to 30 days' WHEN d < 91 THEN '31 to 90 days' WHEN d < 181 THEN '91 to 180 days'
                            WHEN d < 366 THEN '181 days to a year' ELSE 'Over a year' END AS label, count(*)::int AS value, min(d) AS o
                FROM (SELECT extract(epoch FROM r.access_end_at - r.registered_at) / 86400 AS d FROM ${REG}
                      WHERE ${inRange(p)} AND r.access_end_at IS NOT NULL) x GROUP BY 1 ORDER BY 3`),
      run(p => coursesSql(regWhere(f, p, { dates: false }))),
      q(AS_OF_SQL),
    ]);

    const k = kpi.rows[0];
    if (f.from || f.to) k.no_date = null;   // a date range only keeps registrations that have an access end date
    k.expired = k.expired_open + k.expired_done;
    k.expired_open_rate = rate(k.expired_open, k.expired);
    const withRates = r => ({ ...r, expired: r.expired_open + r.expired_done, expired_open_rate: rate(r.expired_open, r.expired_open + r.expired_done) });

    return NextResponse.json({
      kpis: k,
      trend: trend.rows,
      by_course: byCourse.rows.map(withRates),
      by_unit: byUnit.rows.map(withRates),
      lengths: lengths.rows.map(({ o: _o, ...r }) => r),
      buckets: ACCESS_BUCKETS,
      types: KINDS,
      courses: courses.rows,
      programs: Object.entries(GROUPS).map(([key, g]) => ({ key, label: g.label })),
      data_as_of: asOf.rows[0]?.t || null,
    });
  } catch (err) {
    console.error('[flumen] access', err.message);
    return NextResponse.json({ error: 'Could not load access data right now.' }, { status: 500 });
  }
}
