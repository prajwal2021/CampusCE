import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { q } from '@/lib/db';
import { CE_JOIN, groupLabelExpr } from '@/lib/portal';
import { COOKIE_NAME, readToken } from '@/lib/session';
import { loadExclusions, changeExclusions, isTestReg } from '@/lib/exclusions';

export const dynamic = 'force-dynamic';

const LIVE = `e.type = 'StudentEnrollment' AND e.workflow_state NOT IN ('deleted', 'rejected')`;
const DROP = `(e.workflow_state = 'inactive' AND NOT (e.workflow_state = 'completed' OR e.completed_at IS NOT NULL))`;
const toIds = list => list.map(x => Number(x.id)).filter(Number.isSafeInteger);

/**
 * GET  /api/portal/exclusions  the test accounts and test enrollments kept out of the numbers,
 *      likely test accounts not yet excluded, and the change history.
 * POST /api/portal/exclusions  { action: 'add' | 'remove', kind: 'user' | 'enrollment' | 'registration', ids: [..], reason }
 * Counts come from CampusCE registrations (cce.registrations), matched by Canvas login or CampusCE number.
 */
const REG_COUNTS = (u, ce) => `LEFT JOIN LATERAL (
  SELECT count(*) FILTER (WHERE r.counted)::int AS enrollments, count(*) FILTER (WHERE r.state = 'Dropped')::int AS dropped
  FROM cce.registrations r WHERE r.canvas_user_id = ${u} OR (${ce} IS NOT NULL AND r.ce_number = ${ce})) rc ON TRUE`;
export async function GET() {
  try {
    const ex = loadExclusions();
    const userIds = toIds(ex.users), enrIds = toIds(ex.enrollments), regIds = toIds(ex.registrations);
    const ceIds = ex.students.map(x => String(x.id)).filter(x => /^CE[0-9]+$/.test(x));
    const T = isTestReg('r');

    const [users, students, enrollments, registrations, batches, suggestions, cceSuggestions] = await Promise.all([
      userIds.length ? q(`
        SELECT u.id, u.name, cen.ce_number, rc.enrollments, rc.dropped
        FROM dbo.canvas_users u ${CE_JOIN('u')} ${REG_COUNTS('u.id', 'cen.ce_number')}
        WHERE u.id = ANY($1::bigint[])`, [userIds]) : { rows: [] },
      ceIds.length ? q(`
        SELECT r.ce_number AS id, max(r.student) AS name, r.ce_number, max(r.canvas_user_id) AS user_id,
               count(*) FILTER (WHERE r.counted)::int AS enrollments, count(*) FILTER (WHERE r.state = 'Dropped')::int AS dropped
        FROM cce.registrations r WHERE r.ce_number = ANY($1::text[]) GROUP BY r.ce_number`, [ceIds]) : { rows: [] },
      enrIds.length ? q(`
        SELECT e.id, e.user_id, u.name AS student, cen.ce_number, c.id AS course_id, c.name AS course, c.sis_source_id AS sku,
               CASE WHEN ${DROP} THEN 'Dropped' ELSE initcap(e.workflow_state) END AS status, e.created_at AS enrolled
        FROM dbo.canvas_enrollments e JOIN dbo.canvas_users u ON u.id = e.user_id JOIN dbo.canvas_courses c ON c.id = e.course_id
        ${CE_JOIN('u')} WHERE e.id = ANY($1::bigint[])`, [enrIds]) : { rows: [] },
      regIds.length ? q(`
        SELECT r.id, r.canvas_user_id AS user_id, r.student, r.ce_number, r.course_id, r.name AS course, r.sku, r.state AS status,
               r.registered_at AS enrolled
        FROM cce.registrations r WHERE r.id = ANY($1::bigint[])`, [regIds]) : { rows: [] },
      // Batches of drops one CampusCE user made for 4+ people, each within 30 minutes of the last, where most of the
      // registrations had no charge: how CampusCE clears out staff test enrollments (Nov 24: free CLA course).
      // Bulk drops of unpaid, priced walk-in registrations (non-payment clean-ups) are not flagged.
      q(`
        WITH d AS (SELECT r.* FROM cce.registrations r
                   WHERE r.state = 'Dropped' AND r.dropped_at >= now() - interval '180 days' AND r.changed_by IS NOT NULL AND NOT ${T}),
        o AS (SELECT d.*, CASE WHEN d.dropped_at - lag(d.dropped_at) OVER (PARTITION BY d.changed_by ORDER BY d.dropped_at) <= interval '30 minutes'
                               THEN 0 ELSE 1 END AS brk FROM d),
        s AS (SELECT o.*, sum(brk) OVER (PARTITION BY o.changed_by ORDER BY o.dropped_at) AS grp FROM o),
        b AS (SELECT changed_by, grp, min(dropped_at) AS batch FROM s GROUP BY 1, 2
              HAVING count(DISTINCT student_key) >= 4 AND avg(CASE WHEN coalesce(net_amount, 0) = 0 THEN 1.0 ELSE 0 END) >= 0.5)
        SELECT s.id, s.canvas_user_id AS user_id, s.student, s.ce_number, s.course_id, s.name AS course, s.sku,
               s.dropped_at, s.changed_by, b.batch, s.net_amount::float AS amount, s.reg_source
        FROM s JOIN b USING (changed_by, grp) ORDER BY b.batch DESC, s.student LIMIT 300`),
      // Student accounts that look like tests: "Test" in the name (AlexTest, Test StudentOne) or "test" in the login
      q(`
        SELECT u.id, u.name, cen.ce_number,
               max(rc.enrollments) AS enrollments, max(rc.dropped) AS dropped,
               max(e.created_at) AS latest,
               string_agg(DISTINCT ${groupLabelExpr('c')}, ', ') AS programs,
               CASE WHEN u.name ~ 'Test|TEST' OR u.name ~* '\\mtest\\M' THEN 'Name contains "test"' ELSE 'Login contains "test"' END AS why
        FROM dbo.canvas_enrollments e
        JOIN dbo.canvas_users u ON u.id = e.user_id
        JOIN dbo.canvas_courses c ON c.id = e.course_id AND c.workflow_state <> 'deleted'
        ${CE_JOIN('u')} ${REG_COUNTS('u.id', 'cen.ce_number')}
        WHERE ${LIVE}
          AND (u.name ~ 'Test|TEST' OR u.name ~* '\\mtest\\M'
               OR EXISTS (SELECT 1 FROM dbo.canvas_pseudonyms ps WHERE ps.user_id = u.id AND ps.workflow_state <> 'deleted'
                          AND ps.unique_id ~* '(^|[^a-z])test'))
          AND NOT (u.id = ANY($1::bigint[]))
        GROUP BY u.id, u.name, cen.ce_number ORDER BY max(e.created_at) DESC LIMIT 100`, [userIds]),
      // CampusCE students with "test" in the name that aren't excluded, including people who never reached Canvas
      q(`
        SELECT r.ce_number AS ce, max(r.student) AS name, max(r.canvas_user_id) AS user_id,
               count(*) FILTER (WHERE r.counted)::int AS enrollments, count(*) FILTER (WHERE r.state = 'Dropped')::int AS dropped,
               max(r.registered_at) AS latest, string_agg(DISTINCT r.unit, ', ') AS programs
        FROM cce.registrations r
        WHERE r.ce_number IS NOT NULL AND (r.student ~ 'Test|TEST' OR r.student ~* '\\mtest\\M') AND NOT ${T}
        GROUP BY r.ce_number ORDER BY max(r.registered_at) DESC LIMIT 100`),
    ]);

    const live = (list, rows, key = 'id') => {
      const by = new Map(rows.map(r => [String(r[key]), r]));
      return list.map(x => ({ ...x, live: by.get(String(x.id)) || null }));
    };
    // one list of likely test accounts: Canvas logins, plus CampusCE people not already listed through Canvas
    const canvasIds = new Set(suggestions.rows.map(r => String(r.id)));
    const likely = [
      ...suggestions.rows.map(r => ({ ...r, kind: 'user' })),
      ...cceSuggestions.rows.filter(r => !r.user_id || !canvasIds.has(String(r.user_id)))
        .map(r => ({ ...r, kind: 'student', id: r.ce, ce_number: r.ce, why: r.user_id ? 'Name contains "test"' : 'Name contains "test" (CampusCE only)' })),
    ];
    return NextResponse.json({
      users: live(ex.users, users.rows),
      students: live(ex.students, students.rows),
      enrollments: live(ex.enrollments, enrollments.rows),
      registrations: live(ex.registrations, registrations.rows),
      batches: batches.rows,
      suggestions: likely,
      log: ex.log.slice(0, 300),
    });
  } catch (err) {
    console.error('[flumen] exclusions', err.message);
    return NextResponse.json({ error: 'Could not load the test enrollment list right now.' }, { status: 500 });
  }
}

/**
 * Match a pasted list (one entry per line: CampusCE number, TTU email / login, or full name) to Canvas
 * student accounts, so a list from CampusCE can be excluded in one go. Logins are matched on the
 * server and never returned.
 */
async function resolve(raw) {
  const lines = [...new Set((Array.isArray(raw) ? raw : [])
    .flatMap(l => (String(l).includes('@') ? String(l).split(/[,\s]+/) : [String(l)]))
    .map(l => l.trim().replace(/^["'<]+|["'>]+$/g, ''))
    .filter(l => l.length >= 2))].slice(0, 300);
  if (!lines.length) return NextResponse.json({ results: [] });

  const ex = new Set(loadExclusions().users.map(u => String(u.id)));
  const res = await q(`
    WITH l AS (SELECT v, n FROM unnest($1::text[]) WITH ORDINALITY AS t(v, n))
    SELECT l.n, u.id, u.name, cen.ce_number, s.enrollments, s.dropped
    FROM l
    JOIN dbo.canvas_users u ON
         (l.v ~* '^CE[0-9]+$' AND EXISTS (SELECT 1 FROM dbo.canvas_pseudonyms p WHERE p.user_id = u.id AND upper(p.sis_user_id) = upper(l.v)))
      OR (l.v LIKE '%@%' AND EXISTS (SELECT 1 FROM dbo.canvas_pseudonyms p WHERE p.user_id = u.id
                                     AND (lower(p.unique_id) = lower(l.v) OR lower(p.sis_user_id) = lower(l.v))))
      OR (l.v !~ '@' AND l.v !~* '^CE[0-9]+$'
          AND (lower(regexp_replace(u.name, '\\s+', ' ', 'g')) = lower(regexp_replace(l.v, '\\s+', ' ', 'g'))
               OR lower(u.sortable_name) = lower(l.v)))
    ${CE_JOIN('u')}
    LEFT JOIN LATERAL (SELECT count(*) FILTER (WHERE r.counted)::int AS enrollments, count(*) FILTER (WHERE r.state = 'Dropped')::int AS dropped
                       FROM cce.registrations r WHERE r.canvas_user_id = u.id OR (cen.ce_number IS NOT NULL AND r.ce_number = cen.ce_number)) s ON TRUE
    ORDER BY l.n, s.enrollments DESC`, [lines]);

  const by = new Map();
  for (const r of res.rows) {
    const list = by.get(Number(r.n)) || [];
    if (!list.some(x => x.id === r.id)) list.push({ kind: 'user', id: r.id, name: r.name, ce_number: r.ce_number, enrollments: r.enrollments, dropped: r.dropped, excluded: ex.has(String(r.id)) });
    by.set(Number(r.n), list);
  }

  // lines with no Canvas account: people in CampusCE only, by CampusCE number or full name
  const all = loadExclusions();
  const exCe = new Set([...all.users.map(u => String(u.ce || '').toUpperCase()), ...all.students.map(u => String(u.id))]);
  const rest = lines.map((v, i) => [v, i + 1]).filter(([, n]) => !by.has(n));
  if (rest.length) {
    const cce = await q(`
      WITH l AS (SELECT * FROM unnest($1::text[], $2::int[]) AS t(v, n))
      SELECT l.n, r.ce_number, max(r.student) AS name,
             count(*) FILTER (WHERE r.counted)::int AS enrollments, count(*) FILTER (WHERE r.state = 'Dropped')::int AS dropped
      FROM l JOIN cce.registrations r ON r.ce_number IS NOT NULL AND (
             (l.v ~* '^CE[0-9]+$' AND r.ce_number = upper(l.v))
          OR (l.v !~ '@' AND l.v !~* '^CE[0-9]+$'
              AND lower(regexp_replace(r.student, '\\s+', ' ', 'g')) = lower(regexp_replace(l.v, '\\s+', ' ', 'g'))))
      GROUP BY l.n, r.ce_number ORDER BY l.n, 4 DESC`, [rest.map(x => x[0]), rest.map(x => x[1])]);
    for (const r of cce.rows) {
      const list = by.get(Number(r.n)) || [];
      list.push({ kind: 'student', id: r.ce_number, name: r.name, ce_number: r.ce_number, enrollments: r.enrollments, dropped: r.dropped, excluded: exCe.has(r.ce_number) });
      by.set(Number(r.n), list);
    }
  }
  return NextResponse.json({ results: lines.map((input, i) => ({ input, matches: by.get(i + 1) || [] })) });
}

export async function POST(request) {
  try {
    const session = await readToken(cookies().get(COOKIE_NAME)?.value);
    if (!session) return NextResponse.json({ error: 'Sign-in required' }, { status: 401 });

    const body = await request.json().catch(() => ({}));
    if (body.action === 'resolve') return resolve(body.lines);
    const action =body.action === 'remove' ? 'remove' : body.action === 'add' ? 'add' : null;
    const kind = ['user', 'student', 'enrollment', 'registration'].includes(body.kind) ? body.kind : null;
    const raw = Array.isArray(body.ids) ? body.ids : [];
    const ids = (kind === 'student'
      ? raw.map(x => String(x).trim().toUpperCase()).filter(x => /^CE[0-9]+$/.test(x))
      : raw.map(Number).filter(Number.isSafeInteger)).slice(0, 500);
    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 200) : '';
    if (!action || !kind || !ids.length) return NextResponse.json({ error: 'Nothing to change' }, { status: 400 });

    // Look the ids up so the list and the history read with names, and unknown ids are refused
    const found = kind === 'user'
      ? await q(`SELECT u.id, u.name, cen.ce_number AS ce FROM dbo.canvas_users u ${CE_JOIN('u')} WHERE u.id = ANY($1::bigint[])`, [ids])
      : kind === 'student'
      ? await q(`SELECT r.ce_number AS id, max(r.student) AS name, r.ce_number AS ce FROM cce.registrations r WHERE r.ce_number = ANY($1::text[]) GROUP BY r.ce_number`, [ids])
      : kind === 'registration'
      ? await q(`SELECT r.id, r.student AS name, r.ce_number AS ce, coalesce(r.name, r.title) AS course FROM cce.registrations r WHERE r.id = ANY($1::bigint[])`, [ids])
      : await q(`SELECT e.id, u.name, cen.ce_number AS ce, c.name AS course FROM dbo.canvas_enrollments e
                 JOIN dbo.canvas_users u ON u.id = e.user_id JOIN dbo.canvas_courses c ON c.id = e.course_id ${CE_JOIN('u')}
                 WHERE e.id = ANY($1::bigint[]) AND e.type = 'StudentEnrollment'`, [ids]);
    // removing also works for entries whose Canvas record has since disappeared
    const items = action === 'remove'
      ? ids.map(id => found.rows.find(r => String(r.id) === String(id)) || { id })
      : found.rows;
    if (!items.length) return NextResponse.json({ error: 'No matching Canvas records' }, { status: 404 });

    const { changed } = changeExclusions({ action, kind, items, reason, by: session.user });
    return NextResponse.json({ ok: true, changed });
  } catch (err) {
    console.error('[flumen] exclusions change', err.message);
    return NextResponse.json({ error: 'Could not save the change.' }, { status: 500 });
  }
}
