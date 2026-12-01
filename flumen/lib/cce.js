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
