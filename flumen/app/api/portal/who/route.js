import { NextResponse } from 'next/server';
import { q } from '@/lib/db';
import { groupExpr, groupLabelExpr } from '@/lib/portal';
import { parseFilters, Params } from '@/lib/filters';
import { isTestReg } from '@/lib/exclusions';
import { REG, R_DROP, R_DONE, R_ACTIVE, AS_OF_SQL, regWhere, DONE_AT, KIND_EXPR, KINDS as OFFERING_TYPES } from '@/lib/cce';

export const dynamic = 'force-dynamic';

/** What each clickable number counts (alias r). `counted` false lets in registrations that are not enrollments. */
const KINDS = {
  dropped: { label: 'Dropped', cond: R_DROP },
  enrolled: { label: 'Enrolled', cond: 'TRUE' },
  completed: { label: 'Completed', cond: R_DONE },
  active: { label: 'In progress', cond: R_ACTIVE },
  refunded: { label: 'Dropped and refunded', cond: `${R_DROP} AND r.refunded` },
  before_start: { label: 'Dropped before the class started', cond: `${R_DROP} AND r.dropped_before_start` },
  free_dropped: { label: 'Dropped from a no-cost class', cond: `${R_DROP} AND r.free` },
  still_in_canvas: { label: 'Dropped but still active in Canvas', cond: `${R_DROP} AND r.canvas_state = 'active'` },
  switched: { label: 'Switched to another registration of the class', cond: 'r.switched', counted: false },
  never_paid: { label: 'Dropped without ever paying', cond: 'r.never_paid', counted: false },
  not_counted: { label: 'Not counted as drops', cond: `(r.switched OR r.never_paid OR (${R_DROP} AND {TEST}))`, counted: false, tests: 'all' },
  waitlisted: { label: 'Waitlisted', cond: `r.state = 'Waitlisted'`, counted: false },
  not_paid: { label: 'Registered, not paid', cond: `r.state = 'Not paid'`, counted: false },
  // enrollments linked to Canvas (drops left out): the ones behind the average assignment progress
  progress: { label: 'Assignment progress', cond: `r.canvas_enrollment_id IS NOT NULL AND NOT ${R_DROP}`, progress: true },
};
const DAYS = { t0: [0, 1], t1: [1, 8], t2: [8, 31], t3: [31, 91], t4: [91, 100000] };

/**
 * GET /api/portal/who?kind=dropped&[usual filters]&on=registered|dropped&unit&prog&sku&term&by&period&days&test=real|test|all&progress=1&otype
 *   on=done: the completion date the Completions page uses (completion date, else when CampusCE last changed it).
 *   otype: offering type (Microcertificate, MC program course, Short course, Course).
 * The people behind a number on any page: the registrations it counts, with who they are, the class and what happened.
 *   on:     which date the page's date range (and `period`) applies to: registration date (default) or drop date.
 *   unit / prog / sku / by: narrow to a CampusCE unit, a program key, a class SKU or the CampusCE user who changed it.
 *   period: a period start from a chart, with the page's grain.
 *   test:   real (default, unless the filters include tests), test, or all.
 */
export async function GET(request) {
  try {
    const sp = new URL(request.url).searchParams;
    const f = parseFilters(sp);
    const kind = KINDS[sp.get('kind')] || KINDS.dropped;
    const on = sp.get('on') === 'dropped' ? 'r.dropped_at' : sp.get('on') === 'completed' ? 'r.completed_at' : sp.get('on') === 'done' ? DONE_AT('r') : 'r.registered_at';
    const T = isTestReg('r');
    // Canvas assignment progress per row: on the progress list, or when asked (progress=1)
    const progress = !!kind.progress || sp.get('progress') === '1';
    // rows returned: 2,000 by default; per-student views ask for more (max, up to 20,000) so every student is counted
    const cap = Math.min(20000, Math.max(2000, parseInt(sp.get('max')) || 2000));
    const p = new Params();
    const w = [regWhere({ ...f, tests: true }, p, { counted: kind.counted !== false, on }), kind.cond.replace('{TEST}', T)];
    const test = kind.tests || sp.get('test') || (f.tests ? 'all' : 'real');
    if (test === 'real') w.push(`NOT ${T}`);
    else if (test === 'test') w.push(T);
    if (sp.get('unit')) w.push(sp.get('unit') === 'Unassigned' ? 'r.unit IS NULL' : `r.unit = ${p.add(sp.get('unit'))}`);
    if (sp.get('prog')) w.push(`${groupExpr('r')} = ${p.add(sp.get('prog'))}`);
    if (sp.get('sku')) w.push(`r.sku = ${p.add(sp.get('sku'))}`);
    if (OFFERING_TYPES.includes(sp.get('otype'))) w.push(`${KIND_EXPR('r')} = ${p.add(sp.get('otype'))}`);
    if (sp.get('term')) w.push(sp.get('term') === 'No term' ? 'r.term IS NULL' : `r.term = ${p.add(sp.get('term'))}`);
    if (sp.get('by')) w.push(sp.get('by') === 'Unknown' ? 'r.changed_by IS NULL' : `r.changed_by = ${p.add(sp.get('by'))}`);
    if (sp.get('period') && !Number.isNaN(Date.parse(sp.get('period')))) {
      const g = p.add(f.grain);
      w.push(`date_trunc(${g}, ${on}) = date_trunc(${g}, ${p.add(sp.get('period'))}::timestamp)`);
    }
    if (DAYS[sp.get('days')]) {
      const [a, b] = DAYS[sp.get('days')];
      w.push(`extract(epoch FROM r.dropped_at - r.registered_at) / 86400 >= ${a} AND extract(epoch FROM r.dropped_at - r.registered_at) / 86400 < ${b}`);
    }

    const cols = `r.id, r.canvas_user_id AS user_id, r.student, r.ce_number, r.course_id, r.name AS course, r.title, r.sku,
             ${groupLabelExpr('r')} AS program, r.unit, r.term, r.state, r.status,
             r.registered_at, r.dropped_at, r.completed_at, r.start_date,
             round((extract(epoch FROM r.dropped_at - r.registered_at) / 86400)::numeric, 1)::float AS days_enrolled,
             r.changed_by, r.net_amount::float AS amount, r.refunded, r.reg_source, r.grade,
             r.switched, r.never_paid, r.dropped_before_start AS before_start, r.free,
             r.last_activity_at AS last_activity,
             CASE r.canvas_state WHEN 'active' THEN 'Still active' WHEN 'inactive' THEN 'Deactivated' WHEN 'deleted' THEN 'Removed'
                  WHEN 'completed' THEN 'Concluded' ELSE CASE WHEN r.course_id IS NULL THEN 'Course not in Canvas' ELSE 'Not in Canvas' END END AS canvas,
             ${T} AS is_test`;
    const order = 'coalesce(r.dropped_at, r.completed_at, r.registered_at) DESC NULLS LAST';
    // progress: published assignments per course and turned-in ones per student, counted once for the whole list
    // (the same way the Enrollments page computes its average)
    const sql = progress ? `
      WITH r AS (SELECT ${cols} FROM ${REG} WHERE ${w.join(' AND ')} ORDER BY ${order} LIMIT ${cap}),
      pub AS (SELECT context_id AS course_id, count(*)::int AS n FROM dbo.canvas_assignments
              WHERE context_type = 'Course' AND workflow_state = 'published' AND context_id IN (SELECT course_id FROM r) GROUP BY 1),
      done AS (SELECT s.course_id, s.user_id, count(*)::int AS n FROM dbo.canvas_submissions s
               JOIN dbo.canvas_assignments a ON a.id = s.assignment_id AND a.workflow_state = 'published'
               WHERE s.course_id IN (SELECT course_id FROM r) AND s.workflow_state IN ('submitted', 'graded', 'pending_review')
               GROUP BY 1, 2)
      SELECT r.*, coalesce(pub.n, 0) AS total_assignments, coalesce(done.n, 0) AS done_assignments,
             CASE WHEN pub.n > 0 THEN least(100, round(100.0 * coalesce(done.n, 0) / pub.n))::int END AS progress_pct
      FROM r LEFT JOIN pub ON pub.course_id = r.course_id LEFT JOIN done ON done.course_id = r.course_id AND done.user_id = r.user_id
      ORDER BY progress_pct ASC NULLS LAST, coalesce(r.dropped_at, r.completed_at, r.registered_at) DESC NULLS LAST` : `
      SELECT ${cols} FROM ${REG} WHERE ${w.join(' AND ')}
      ORDER BY ${order} LIMIT ${cap}`;
    const [rows, asOf] = await Promise.all([q(sql, p.values), q(AS_OF_SQL)]);
    return NextResponse.json({ kind: kind.label, data_as_of: asOf.rows[0]?.t || null, rows: rows.rows, capped: rows.rows.length === cap });
  } catch (err) {
    console.error('[flumen] who', err.message);
    return NextResponse.json({ error: 'Could not load the list right now.' }, { status: 500 });
  }
}
