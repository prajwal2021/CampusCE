import { NextResponse } from 'next/server';
import { q } from '@/lib/db';
import { GROUPS, groupExpr, groupLabelExpr } from '@/lib/portal';
import { parseFilters, Params } from '@/lib/filters';
import { isTestReg } from '@/lib/exclusions';
import { REG, R_DROP, AS_OF_SQL, regWhere, coursesSql, utc } from '@/lib/cce';

export const dynamic = 'force-dynamic';

/**
 * GET /api/portal/revenue?group&course&from&to&grain&tests=include
 * Money from CampusCE: payments (Transactions), unpaid balances (Orders), discounts (FeeDiscount), registration value
 * (Registrations) and section fill (Sections). Dates are payment dates for payments and registration dates otherwise.
 *   Received = payments marked Paid, except Waived (no money changes hands). Refunded / Void are shown separately.
 *   A payment belongs to a program or course through the registrations on its order; an order that holds a test
 *   registration is a test order and is left out unless tests are included.
 */
export async function GET(request) {
  try {
    const f = parseFilters(new URL(request.url).searchParams);

    // payments: filtered through the registrations on the order. Each query gets its own parameters
    // (Postgres rejects a bound parameter the statement doesn't use).
    const payments = ({ tests = f.tests } = {}) => {
      const p = new Params();
      const w = [];
      if (!tests) w.push(`NOT EXISTS (SELECT 1 FROM ${REG} WHERE r.order_id = t.orderid AND ${isTestReg('r')})`);
      if (f.group || f.course) {
        const c = [];
        if (f.group) c.push(`${groupExpr('r')} = '${f.group}'`);
        if (f.course) c.push(`r.course_id = ${p.add(f.course)}`);
        w.push(`EXISTS (SELECT 1 FROM ${REG} WHERE r.order_id = t.orderid AND ${c.join(' AND ')})`);
      }
      const fromP = p.add(f.from);
      const toP = p.add(f.to);
      const at = `CASE WHEN t.paystatus = 'Paid' THEN ${utc('coalesce(t.paiddate, t.createddate)')} ELSE ${utc('coalesce(t.modifieddate, t.createddate)')} END`;
      const cte = `p AS (SELECT t.*, ${at} AS at FROM cce.transactions_ttu t WHERE ${w.length ? w.join(' AND ') : 'TRUE'}),
        w AS (SELECT * FROM p WHERE (${fromP}::date IS NULL OR at >= ${fromP}::date) AND (${toP}::date IS NULL OR at < ${toP}::date + 1))`;
      return { p, cte, fromP, toP };
    };
    const pa = payments();
    const paymentsSql = `
      WITH ${pa.cte}
      SELECT
        (SELECT coalesce(sum(amount), 0)::float FROM w WHERE paystatus = 'Paid' AND paytype <> 'Waived') AS received,
        (SELECT count(*)::int FROM w WHERE paystatus = 'Paid' AND paytype <> 'Waived') AS payments,
        (SELECT count(DISTINCT orderid)::int FROM w WHERE paystatus = 'Paid' AND paytype <> 'Waived') AS orders_paid,
        (SELECT coalesce(sum(amount), 0)::float FROM w WHERE paystatus = 'Refunded') AS refunded,
        (SELECT count(*)::int FROM w WHERE paystatus = 'Refunded') AS refunds,
        (SELECT coalesce(sum(amount), 0)::float FROM w WHERE paystatus = 'Paid' AND paytype = 'Waived') AS waived,
        (SELECT coalesce(sum(amount), 0)::float FROM w WHERE paystatus = 'Void') AS voided,
        (SELECT json_agg(x ORDER BY x.value DESC) FROM (
           SELECT CASE WHEN paytype = 'Waived' THEN 'Waived (no charge)' ELSE coalesce(paytype, 'Other') END AS label,
                  sum(amount)::float AS value, count(*)::int AS payments
           FROM w WHERE paystatus = 'Paid' GROUP BY 1) x) AS by_method`;
    // Every payment in the range, test accounts included, each labelled: real money, waived (no money), a test account's
    // payment, refunded, void or pending. Who paid is the name / company on the payment; the students and classes come
    // from the registrations on the order.
    const lg = payments({ tests: true });
    const ledgerSql = `
      WITH ${lg.cte},
      o AS (
        SELECT r.order_id, bool_or(${isTestReg('r')}) AS is_test,
               string_agg(DISTINCT r.student, ', ') AS students, string_agg(DISTINCT r.ce_number, ', ') AS ce_numbers,
               string_agg(DISTINCT coalesce(r.name, r.title), ' | ') AS classes, min(r.unit) AS unit,
               string_agg(DISTINCT r.sku, ', ') AS skus,
               json_agg(DISTINCT jsonb_build_object('name', coalesce(r.name, r.title), 'sku', r.sku, 'term', r.term,
                 'student', r.student, 'status', r.state, 'amount', r.net_amount)) AS items
        FROM ${REG} WHERE r.order_id IN (SELECT orderid FROM w) GROUP BY r.order_id)
      SELECT w.paymentid AS id, w.at, w.ordernumber AS order_number, w.amount::float AS amount, w.paystatus AS status, w.paytype AS pay_type,
             nullif(trim(concat_ws(' ', nullif(trim(w.firstname), ''), nullif(trim(w.lastname), ''))), '') AS payer,
             nullif(trim(w.payercompany), '') AS payer_company,
             o.students, o.ce_numbers, o.classes, o.skus, o.items, o.unit, coalesce(o.is_test, false) AS is_test,
             CASE WHEN coalesce(o.is_test, false) THEN 'Test account'
                  WHEN w.paystatus = 'Paid' AND w.paytype = 'Waived' THEN 'Waived (no money)'
                  WHEN w.paystatus = 'Paid' THEN 'Real payment'
                  ELSE coalesce(w.paystatus, 'Other') END AS kind
      FROM w LEFT JOIN o ON o.order_id = w.orderid
      ORDER BY w.at DESC NULLS LAST LIMIT 3000`;

    const pt = payments();
    const g = pt.p.add(f.grain);
    const trendSql = `
      WITH ${pt.cte},
      bounds AS (SELECT date_trunc(${g}, coalesce(${pt.fromP}::date, min(at))) AS lo, date_trunc(${g}, coalesce(${pt.toP}::date, max(at))) AS hi FROM w),
      periods AS (SELECT generate_series(lo, hi, ('1 ' || ${g})::interval) AS p FROM bounds WHERE lo IS NOT NULL LIMIT 1500),
      agg AS (SELECT date_trunc(${g}, at) AS p,
                     sum(amount) FILTER (WHERE paystatus = 'Paid' AND paytype <> 'Waived') AS received,
                     sum(amount) FILTER (WHERE paystatus = 'Refunded') AS refunded,
                     count(DISTINCT orderid) FILTER (WHERE paystatus = 'Paid' AND paytype <> 'Waived') AS orders
              FROM w GROUP BY 1)
      SELECT periods.p AS period, coalesce(agg.received, 0)::float AS received, coalesce(agg.refunded, 0)::float AS refunded,
             (coalesce(agg.received, 0) - coalesce(agg.refunded, 0))::float AS net, coalesce(agg.orders, 0)::int AS orders,
             sum(coalesce(agg.received, 0) - coalesce(agg.refunded, 0)) OVER (ORDER BY periods.p)::float AS cumulative
      FROM periods LEFT JOIN agg ON agg.p = periods.p ORDER BY 1`;

    // registrations (registration date in range)
    const rp = new Params();
    const rWhere = regWhere(f, rp);
    const kept = `NOT ${R_DROP}`;
    const regSql = `
      SELECT coalesce(sum(r.net_amount) FILTER (WHERE ${kept}), 0)::float AS value,
             coalesce(sum(r.net_amount) FILTER (WHERE ${R_DROP}), 0)::float AS dropped_value,
             count(*) FILTER (WHERE ${kept} AND coalesce(r.net_amount, 0) = 0)::int AS free_registrations,
             count(*)::int AS registrations
      FROM ${REG} WHERE ${rWhere}`;
    const byUnitSql = `
      SELECT coalesce(r.unit, 'Unassigned') AS label, count(*)::int AS registrations,
             coalesce(sum(r.net_amount) FILTER (WHERE ${kept}), 0)::float AS value,
             coalesce(sum(r.net_amount) FILTER (WHERE ${R_DROP}), 0)::float AS dropped_value
      FROM ${REG} WHERE ${rWhere} GROUP BY 1 ORDER BY 3 DESC`;
    const byProgramSql = `
      SELECT ${groupExpr('r')} AS key, ${groupLabelExpr('r')} AS label, count(*)::int AS registrations,
             coalesce(sum(r.net_amount) FILTER (WHERE ${kept}), 0)::float AS value
      FROM ${REG} WHERE ${rWhere} GROUP BY 1, 2 ORDER BY 4 DESC`;
    const bySourceSql = `
      SELECT coalesce(r.reg_source, 'Unknown') AS label, count(*)::int AS value,
             coalesce(sum(r.net_amount) FILTER (WHERE ${kept}), 0)::float AS amount
      FROM ${REG} WHERE ${rWhere} GROUP BY 1 ORDER BY 2 DESC`;
    const bySkuSql = `
      SELECT max(r.course_id) AS id, max(r.name) AS name, r.sku, max(r.unit) AS unit, count(*)::int AS registrations,
             count(*) FILTER (WHERE ${R_DROP})::int AS dropped, count(*) FILTER (WHERE r.refunded)::int AS refunded,
             coalesce(sum(r.net_amount) FILTER (WHERE ${kept}), 0)::float AS value,
             round(avg(r.net_amount) FILTER (WHERE ${kept} AND r.net_amount > 0)::numeric, 2)::float AS avg_price
      FROM ${REG} WHERE ${rWhere} GROUP BY r.sku ORDER BY 8 DESC LIMIT 20`;

    // unpaid: registered or awaiting payment with money still owed (not date-filtered: what is owed now)
    const up = new Params();
    const unpaidWhere = regWhere({ ...f, from: null, to: null }, up, { counted: false });
    const unpaidSql = `
      SELECT r.id, r.canvas_user_id AS user_id, r.student, r.ce_number, r.course_id, r.name AS course, r.sku, r.state AS status,
             r.registered_at, r.net_amount::float AS amount, r.order_number, r.order_balance::float AS balance, r.reg_source
      FROM ${REG} WHERE ${unpaidWhere} AND r.state IN ('Active', 'Completed', 'Not paid') AND coalesce(r.order_balance, 0) > 0
      ORDER BY r.registered_at DESC LIMIT 500`;

    const dp = new Params();
    const dWhere = regWhere(f, dp, { counted: false });
    const discountsSql = `
      SELECT coalesce(nullif(trim(d.title), ''), d.discountfeetype) AS label, d.discountfeetype AS kind, count(*)::int AS uses,
             abs(sum(d.discountfeeamount))::float AS amount
      FROM cce.feediscount_ttu d JOIN ${REG} ON r.id = d.registrationid
      WHERE ${dWhere} AND d.status IN ('Registered', 'Dropped', 'Dropped and Refunded')
      GROUP BY 1, 2 ORDER BY 4 DESC LIMIT 15`;

    // sections running now or starting later, with how full they are
    const sp = new Params();
    const secWhere = [`x.sectionstatus = 'Active'`, `(x.end_date IS NULL OR x.end_date >= now() - interval '1 day')`];
    if (f.group) secWhere.push(`${groupExpr('x')} = '${f.group}'`);
    if (f.course) secWhere.push(`x.course_id = ${sp.add(f.course)}`);
    const sectionsSql = `
      SELECT x.* FROM (
        SELECT s.classid, s.sku, s.title, s.adminunit AS unit, s.term, s.startdate AS start_date, s.enddate AS end_date,
               s.minenrollment AS min, s.maxenrollment AS max, s.enrolled, s.waitlist, s.tuition::float AS tuition, s.modality,
               s.sectionstatus, c.id AS course_id, coalesce(c.name, s.title) AS name, coalesce(c.sis_source_id, s.lmsid) AS sis_source_id,
               c.account_desc
        FROM cce.sections_ttu s LEFT JOIN dbo.canvas_courses c ON c.sis_source_id = s.lmsid) x
      WHERE ${secWhere.join(' AND ')}
      ORDER BY (x.max > 0 AND x.enrolled >= x.max) DESC, x.start_date NULLS LAST LIMIT 300`;

    const cp = new Params();
    const courseList = coursesSql(regWhere({ ...f, course: null, from: null, to: null }, cp));

    const [pay, trend, reg, byUnit, byProgram, bySource, bySku, unpaid, discounts, sections, asOf, courses, ledger] = await Promise.all([
      q(paymentsSql, pa.p.values), q(trendSql, pt.p.values), q(regSql, rp.values), q(byUnitSql, rp.values), q(byProgramSql, rp.values),
      q(bySourceSql, rp.values), q(bySkuSql, rp.values), q(unpaidSql, up.values), q(discountsSql, dp.values),
      q(sectionsSql, sp.values), q(AS_OF_SQL), q(courseList, cp.values), q(ledgerSql, lg.p.values),
    ]);
    const kinds = {};
    for (const r of ledger.rows) {
      const kk = kinds[r.kind] || (kinds[r.kind] = { label: r.kind, payments: 0, value: 0 });
      kk.payments++; kk.value += r.amount || 0;
    }

    const p = pay.rows[0];
    const owed = unpaid.rows.reduce((s, r) => s + (r.balance || 0), 0);
    const owedOrders = new Set(unpaid.rows.map(r => r.order_number)).size;
    return NextResponse.json({
      source: 'campusce',
      filters: f,
      data_as_of: asOf.rows[0]?.t || null,
      kpis: {
        received: p.received, payments: p.payments, orders_paid: p.orders_paid,
        avg_order: p.orders_paid ? Math.round((100 * p.received) / p.orders_paid) / 100 : null,
        refunded: p.refunded, refunds: p.refunds, waived: p.waived, voided: p.voided,
        net: p.received - p.refunded,
        registration_value: reg.rows[0].value, dropped_value: reg.rows[0].dropped_value,
        registrations: reg.rows[0].registrations, free_registrations: reg.rows[0].free_registrations,
        owed, owed_orders: owedOrders, owed_registrations: unpaid.rows.length,
      },
      trend: trend.rows,
      by_method: p.by_method || [],
      by_unit: byUnit.rows,
      by_program: byProgram.rows,
      by_source: bySource.rows,
      by_sku: bySku.rows,
      unpaid: unpaid.rows,
      ledger: ledger.rows,
      by_kind: Object.values(kinds).sort((a, b) => b.value - a.value),
      discounts: discounts.rows,
      sections: sections.rows.map(s => ({ ...s, fill: s.max ? Math.round((100 * s.enrolled) / s.max) : null })),
      courses: courses.rows,
      programs: Object.entries(GROUPS).map(([key, gr]) => ({ key, label: gr.label })),
    });
  } catch (err) {
    console.error('[flumen] revenue', err.message);
    return NextResponse.json({ error: 'Could not load revenue figures right now.' }, { status: 500 });
  }
}
