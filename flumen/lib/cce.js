/**
 * CampusCE registrations: the source of truth for enrollments, drops and money. CampusCE's own database is synced
 * to the cce schema every few minutes (sync_campusce.py on 0003), and cce.registrations (cce_model.sql) holds one row
 * per registration with a clean state, UTC timestamps and its Canvas course / person / enrollment attached.
 *
 * Canvas (dbo, from ADS) still supplies what CampusCE doesn't know: assignment progress, activity and scores.
 *
 * Columns used here (alias r): id, state (Active | Completed | Dropped | Waitlisted | Not paid | ...), counted,
 * refunded, registered_at, dropped_at, completed_at, student_key, ce_number, student, unit, term, sku, title,
 * course_id, name, sis_source_id, account_desc (so groupExpr('r') works), canvas_user_id, canvas_enrollment_id,
 * canvas_state, last_activity_at, net_amount, tuition, reg_source, changed_by, order_id, order_balance.
 */
import { groupExpr } from '@/lib/portal';
import { notTestReg } from '@/lib/exclusions';

export const REG = 'cce.registrations r';
export const R_DROP = `r.state = 'Dropped'`;
export const R_DONE = `r.state = 'Completed'`;
export const R_ACTIVE = `r.state = 'Active'`;
/** When CampusCE registrations last synced (every r.* timestamp is UTC, like the Canvas tables). */
export const AS_OF_SQL = `SELECT max(synced_at) AS t FROM etl.sync_state WHERE source = 'campusce' AND table_name = 'registrations_ttu'`;
/** CampusCE amounts (Transactions / Orders) are Pacific wall-clock times; convert like the model does. */
export const utc = col => `((${col} AT TIME ZONE 'America/Los_Angeles') AT TIME ZONE 'UTC')`;

/**
 * WHERE clause for registrations (alias r), the counterpart of enrollWhere.
 *   counted: only real enrollments (Registered / Dropped / Dropped and Refunded); false keeps waitlist, unpaid etc.
 *   dates:   filter registered_at by the date range (or `range`); `on` picks another date column.
 * Test registrations are left out unless the filter asks for them.
 */
export function regWhere(f, p, { dates = true, range, counted = true, on = 'r.registered_at' } = {}) {
  const w = [];
  if (counted) w.push('r.counted');
  if (!f.tests) w.push(notTestReg('r'));
  if (f.group) w.push(`${groupExpr('r')} = '${f.group}'`);
  if (f.course) w.push(`r.course_id = ${p.add(f.course)}`);
  const from = range ? range.from : f.from;
  const to = range ? range.to : f.to;
  if (dates && from) w.push(`${on} >= ${p.add(from)}::date`);
  if (dates && to) w.push(`${on} < ${p.add(to)}::date + 1`);
  return w.length ? w.join(' AND ') : 'TRUE';
}

/** Courses for the filter menu: Canvas courses that have CampusCE registrations. */
export const coursesSql = where => `
  SELECT r.course_id AS id, max(r.name) AS name, max(r.sku) AS sku, count(*)::int AS n
  FROM ${REG} WHERE ${where} AND r.course_id IS NOT NULL GROUP BY 1 ORDER BY 2 LIMIT 500`;

export const rate = (n, d) => (d ? Math.round((1000 * n) / d) / 10 : null);

/**
 * What kind of offering a registration is: a microcertificate (CLA x0/x7 SKUs or a CampusCE title that says
 * MicroCertificate), a course of the 10K MC program (sections coded -MC1, -MC2...), a CLA short course (x1 to x6),
 * or any other course.
 */
export const KIND_EXPR = (a = 'r') => `CASE
  WHEN ${a}.sku ~ '^9[0-2][07][.]' OR ${a}.title ~* 'micro-?cert' THEN 'Microcertificate'
  WHEN ${a}.name ~* '-MC[0-9]+([^0-9]|$)' THEN 'MC program course'
  WHEN ${a}.sku ~ '^9[0-2][1-6][.]' THEN 'Short course'
  ELSE 'Course' END`;
export const KINDS = ['Microcertificate', 'MC program course', 'Short course', 'Course'];

/** How a completed registration ended, from its CampusCE grade: Failed (F, Fail), Incomplete (I, Incomplete) or Passed. */
export const RESULT_EXPR = (a = 'r') => `CASE
  WHEN ${a}.grade ~* '^(f|fail|failed)$' THEN 'Failed'
  WHEN ${a}.grade ~* '^(i|inc|incomplete)$' THEN 'Incomplete'
  ELSE 'Passed' END`;
export const RESULTS = ['Passed', 'Failed', 'Incomplete'];

/** When a completed registration finished: CampusCE's completion date, or (grade only) when it was last changed. */
export const DONE_AT = (a = 'r') => `coalesce(${a}.completed_at, ${a}.modified_at)`;

/**
 * Where a registration stands against its CampusCE access end date (dropped registrations are left out by callers):
 *   Expired, completed      access has ended and the course was completed
 *   Expired, not completed  access ended before the student completed
 *   Expiring in 30 days     not completed and access ends within 30 days
 *   Access open             not completed, access ends later
 *   Completed, access open  completed and access has not ended yet
 *   No access date          CampusCE has no access end date for it
 */
export const ACCESS_BUCKET = (a = 'r') => `CASE
  WHEN ${a}.access_end_at IS NULL THEN 'No access date'
  WHEN ${a}.access_end_at < now() AND ${a}.state = 'Completed' THEN 'Expired, completed'
  WHEN ${a}.access_end_at < now() THEN 'Expired, not completed'
  WHEN ${a}.state = 'Completed' THEN 'Completed, access open'
  WHEN ${a}.access_end_at < now() + interval '30 days' THEN 'Expiring in 30 days'
  ELSE 'Access open' END`;
export const ACCESS_BUCKETS = ['Expired, not completed', 'Expired, completed', 'Expiring in 30 days', 'Access open', 'Completed, access open', 'No access date'];

/**
 * CampusCE fee and discount lines (FeeDiscount_ttu), one per charge or discount added to a registration.
 * A line's registrationid is the registration's order detail id (cce.registrations.id).
 *   category: Extension (CampusCE's "50% charge extending a course"), Retake fee, Registration fee, Certificate fee,
 *             Other fee, Scholarship, Fee waiver, Discount.
 *   payment:  where the registration's order stands (CampusCE keeps payments per order, not per fee line).
 */
export const FEE_FROM = `cce.feediscount_ttu f JOIN cce.registrations r ON r.id = f.registrationid`;
export const FEE_AT = (a = 'f') => utc(`${a}.createddate`);
export const FEE_CAT = (a = 'f') => `CASE
  WHEN ${a}.discountfeetype = 'Fee' AND (${a}.descr ~* 'exten' OR ${a}.title ~* 'exten') THEN 'Extension'
  WHEN ${a}.discountfeetype = 'Fee' AND ${a}.descr ~* 'retake' THEN 'Retake fee'
  WHEN ${a}.discountfeetype = 'Fee' AND ${a}.descr ~* 'registration fee' THEN 'Registration fee'
  WHEN ${a}.discountfeetype = 'Fee' AND ${a}.descr ~* 'certificate' THEN 'Certificate fee'
  WHEN ${a}.discountfeetype = 'Fee' THEN 'Other fee'
  WHEN ${a}.title ~* 'scholarship' THEN 'Scholarship'
  WHEN ${a}.title ~* 'waiver' THEN 'Fee waiver'
  ELSE 'Discount' END`;
export const FEE_CATS = ['Extension', 'Retake fee', 'Registration fee', 'Certificate fee', 'Other fee', 'Scholarship', 'Fee waiver', 'Discount'];
export const FEE_PAY = (r = 'r') => `CASE
  WHEN ${r}.status IN ('Dropped', 'Dropped and Refunded', 'Cancelled', 'Not Registered') THEN 'Dropped or cancelled'
  WHEN coalesce(${r}.order_balance, 0) > 0 THEN 'Balance due'
  WHEN coalesce(${r}.order_paid, 0) > 0 THEN 'Paid'
  ELSE 'No payment' END`;
export const FEE_PAYS = ['Paid', 'Balance due', 'No payment', 'Dropped or cancelled'];

/**
 * Course extensions. Two ways CampusCE records one:
 *   * a fee on the student's own registration ("50% charge extending a course", self-paced college courses);
 *   * CLA: the student registers for a separate extension section (CLA Extensions, 373.1116) whose fee names the
 *     microcertificate it extends: "CLA Communication / Leadership / Technical Skills Microcertificate Extension".
 *     That registration is not an enrollment (cce_model.sql marks it state 'Extension', not counted); the extension
 *     belongs to the student's registration in that microcertificate (90x Leadership, 91x Technical Skills,
 *     92x Communication; x0 or x7). Staff move the access end date on that microcertificate registration, so its date
 *     is the extended one. A student is registered in the extension section once: every later extension is another
 *     fee added to that same registration and order, so each fee line (with its own date) is one extension, and the
 *     order's payment covers all of them.
 * EXT_FROM gives one row per extension line, aliased r and shaped like cce.registrations: the registration that was
 * extended (the microcertificate for CLA, else the fee's own registration), plus x_* columns from the extension
 * itself (its fee line and the registration/order that carries it).
 */
export const EXT_COND = (a = 'f') => `${FEE_CAT(a)} = 'Extension'`;
// program prefix of the CLA microcertificate an extension fee names, or NULL
export const EXT_TARGET = (a = 'f') => `CASE WHEN ${a}.title ~* 'micro-?cert' THEN CASE
  WHEN ${a}.title ~* 'communication' THEN '92' WHEN ${a}.title ~* 'leadership' THEN '90' WHEN ${a}.title ~* 'technical' THEN '91' END END`;
export const EXT_SQL = `
  SELECT t.*, f.orderdetailid AS x_detail, f.itemid AS x_itemid, f.feediscountcode AS x_code, f.title AS x_item,
         f.discountfeeamount AS x_amount, ${FEE_AT('f')} AS x_at,
         e.id AS x_reg_id, e.sku AS x_sku, e.title AS x_section, e.status AS x_status, e.order_number AS x_order_number,
         e.order_paid AS x_order_paid, e.order_balance AS x_order_balance,
         t.access_end_at AS x_access_end,
         (t.id <> e.id) AS x_separate, (${EXT_TARGET('f')}) IS NOT NULL AS x_cla
  FROM cce.feediscount_ttu f
  JOIN cce.registrations e ON e.id = f.registrationid
  LEFT JOIN LATERAL (
    SELECT m.id FROM cce.registrations m
    WHERE m.student_key = e.student_key AND m.id <> e.id AND m.sku ~ ('^' || (${EXT_TARGET('f')}) || '[07][.]')
    ORDER BY (m.status = 'Registered') DESC, (m.registered_at <= e.registered_at) DESC, m.registered_at DESC
    LIMIT 1) m ON (${EXT_TARGET('f')}) IS NOT NULL
  JOIN cce.registrations t ON t.id = coalesce(m.id, e.id)
  WHERE ${EXT_COND('f')}`;
export const EXT_FROM = `(${EXT_SQL}) r`;
const GONE = `('Dropped', 'Dropped and Refunded', 'Cancelled', 'Not Registered')`;
/** Where an extension stands now: the extension's own order first, then the extended registration. */
export const EXT_STATUS = (r = 'r') => `CASE
  WHEN ${r}.x_status IN ${GONE} OR ${r}.status IN ${GONE} THEN 'Dropped or cancelled'
  WHEN ${r}.x_status = 'Registered Not Paid' THEN 'Not paid'
  WHEN ${r}.state = 'Completed' THEN 'Completed'
  WHEN ${r}.x_access_end < now() THEN 'Expired, not completed'
  WHEN ${r}.x_access_end < now() + interval '30 days' THEN 'Expiring in 30 days'
  ELSE 'In progress' END`;
export const EXT_STATUSES = ['In progress', 'Expiring in 30 days', 'Expired, not completed', 'Completed', 'Not paid', 'Dropped or cancelled'];
/** Payment of the order the extension fee sits on. */
export const EXT_PAY = (r = 'r') => `CASE
  WHEN ${r}.x_status IN ${GONE} THEN 'Dropped or cancelled'
  WHEN coalesce(${r}.x_order_balance, 0) > 0 THEN 'Balance due'
  WHEN coalesce(${r}.x_order_paid, 0) > 0 THEN 'Paid'
  ELSE 'No payment' END`;
// shared select pieces for extension rows
export const EXT_ID = (r = 'r') => `concat_ws('-', ${r}.x_detail, ${r}.x_itemid, ${r}.x_code)`;
export const EXT_DAYS_LEFT = (r = 'r') => `CASE WHEN ${r}.x_access_end IS NOT NULL THEN floor(extract(epoch FROM ${r}.x_access_end - now()) / 86400)::int END`;
