import { NextResponse } from 'next/server';
import { q } from '@/lib/db';
import { GROUPS, groupExpr, groupLabelExpr } from '@/lib/portal';
import { parseFilters, Params } from '@/lib/filters';
import { isTestReg } from '@/lib/exclusions';
import { studentProgress, instructorsOfCourse } from '@/lib/portal-queries';
import { REG, R_DROP, R_DONE, R_ACTIVE, AS_OF_SQL, regWhere, rate } from '@/lib/cce';

export const dynamic = 'force-dynamic';

const SECTION = `coalesce(nullif(trim(s.lmsid), ''), s.sku)`;

/**
 * GET /api/portal/class                 every class (CampusCE SKU) with registrations, for the class report picker
 * GET /api/portal/class?sku=906.100.OPEN&grain=day&tests=include
 *   One class: section facts from CampusCE, registrations / drops / completions over time, status, money, final
 *   grades, Canvas progress and activity, and the full roster. Keyed by SKU so classes that never reached Canvas work.
 */
export async function GET(request) {
  try {
    const sp = new URL(request.url).searchParams;
    const f = parseFilters(sp);
    const sku = (sp.get('sku') || '').trim().slice(0, 60);
    if (!sku) return list(f);

    const T = isTestReg('r');
    const base = (p, opts, extra = {}) => `${regWhere({ ...f, group: null, course: null, from: null, to: null, ...extra }, p, opts)} AND r.sku = ${p.add(sku)}`;

    const sectionSql = `
      SELECT s.classid, ${SECTION} AS sku, s.title, s.term, s.adminunit AS unit, s.coursetype AS course_type, s.modality,
             s.startdate AS start_date, s.enddate AS end_date, s.accessdays AS access_days, s.minenrollment AS min, s.maxenrollment AS max,
             s.enrolled, s.waitlist, s.tuition::float AS tuition, s.credits::float AS credits, s.ceu::float AS ceu,
             s.contacthour::float AS contact_hours, s.sectionstatus AS status, coalesce(s.sectionprogrammanagername, s.programmanagername) AS manager,
             (SELECT string_agg(DISTINCT ic.instructor, ', ') FROM cce.instructorclass_ttu ic WHERE ic.classid = s.classid) AS instructors
      FROM cce.sections_ttu s WHERE ${SECTION} = $1 ORDER BY s.startdate DESC NULLS LAST LIMIT 1`;
    const canvasSql = `SELECT c.id, c.name, ${groupExpr('c')} AS program_key, ${groupLabelExpr('c')} AS program
      FROM dbo.canvas_courses c WHERE c.sis_source_id = $1 AND c.workflow_state <> 'deleted' LIMIT 1`;

    const kp = new Params();
    const kpiSql = `
      SELECT count(*) FILTER (WHERE r.counted AND NOT t)::int AS enrollments,
             count(DISTINCT r.student_key) FILTER (WHERE r.counted AND NOT t)::int AS students,
             count(*) FILTER (WHERE ${R_ACTIVE} AND NOT t)::int AS active,
             count(*) FILTER (WHERE ${R_DONE} AND NOT t)::int AS completed,
             count(*) FILTER (WHERE ${R_DROP} AND NOT t)::int AS dropped,
             count(*) FILTER (WHERE ${R_DROP} AND r.refunded AND NOT t)::int AS refunded,
             count(*) FILTER (WHERE r.state = 'Waitlisted' AND NOT t)::int AS waitlisted,
             count(*) FILTER (WHERE r.state = 'Not paid' AND NOT t)::int AS not_paid,
             count(*) FILTER (WHERE r.counted AND t)::int AS test_enrollments,
             count(*) FILTER (WHERE r.counted AND NOT t AND r.canvas_enrollment_id IS NOT NULL)::int AS in_canvas,
             coalesce(sum(r.net_amount) FILTER (WHERE r.counted AND NOT ${R_DROP} AND NOT t), 0)::float AS value,
             coalesce(sum(r.net_amount) FILTER (WHERE ${R_DROP} AND NOT t), 0)::float AS dropped_value,
             count(*) FILTER (WHERE r.counted AND NOT ${R_DROP} AND NOT t AND coalesce(r.order_balance, 0) > 0)::int AS owing,
             percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM r.dropped_at - r.registered_at) / 86400)
               FILTER (WHERE ${R_DROP} AND NOT t) AS median_days_to_drop,
             min(r.registered_at) AS first_registration, max(r.registered_at) AS last_registration
      FROM (SELECT r.*, ${f.tests ? 'false' : T} AS t FROM ${REG}) r WHERE ${base(kp, { counted: false }, { tests: true })}`;

    // registrations, drops and completions over the life of the class
    const tp = new Params();
    const tWhere = base(tp);
    const g = tp.add(f.grain);
    const trendSql = `
      WITH b AS (SELECT r.registered_at, r.dropped_at, r.completed_at, r.state FROM ${REG} WHERE ${tWhere}),
      bounds AS (SELECT date_trunc(${g}, min(registered_at)) AS lo,
                        date_trunc(${g}, greatest(max(registered_at), max(dropped_at), max(completed_at), least(now(), max(registered_at) + interval '1 year'))) AS hi FROM b),
      periods AS (SELECT generate_series(lo, hi, ('1 ' || ${g})::interval) AS p FROM bounds WHERE lo IS NOT NULL LIMIT 1500),
      n AS (SELECT date_trunc(${g}, registered_at) AS p, count(*) AS c FROM b GROUP BY 1),
      d AS (SELECT date_trunc(${g}, dropped_at) AS p, count(*) AS c FROM b WHERE state = 'Dropped' AND dropped_at IS NOT NULL GROUP BY 1),
      x AS (SELECT date_trunc(${g}, completed_at) AS p, count(*) AS c FROM b WHERE state = 'Completed' AND completed_at IS NOT NULL GROUP BY 1)
      SELECT periods.p AS period, coalesce(n.c, 0)::int AS registrations, coalesce(d.c, 0)::int AS drops, coalesce(x.c, 0)::int AS completions,
             (sum(coalesce(n.c, 0) - coalesce(d.c, 0)) OVER (ORDER BY periods.p))::int AS enrolled
      FROM periods LEFT JOIN n ON n.p = periods.p LEFT JOIN d ON d.p = periods.p LEFT JOIN x ON x.p = periods.p ORDER BY 1`;

    const gp = new Params();
    const gradesSql = `SELECT r.grade AS label, count(*)::int AS value FROM ${REG}
      WHERE ${base(gp)} AND r.grade IS NOT NULL GROUP BY 1 ORDER BY 2 DESC`;
    const dp = new Params();
    const dropShapeSql = `
      SELECT count(*) FILTER (WHERE days < 1)::int AS t0, count(*) FILTER (WHERE days >= 1 AND days < 8)::int AS t1,
             count(*) FILTER (WHERE days >= 8 AND days < 31)::int AS t2, count(*) FILTER (WHERE days >= 31 AND days < 91)::int AS t3,
             count(*) FILTER (WHERE days >= 91)::int AS t4
      FROM (SELECT extract(epoch FROM r.dropped_at - r.registered_at) / 86400 AS days FROM ${REG} WHERE ${base(dp)} AND ${R_DROP}) x`;
    const sp2 = new Params();
    const sourceSql = `SELECT coalesce(r.reg_source, 'Unknown') AS label, count(*)::int AS value FROM ${REG}
      WHERE ${base(sp2)} GROUP BY 1 ORDER BY 2 DESC`;

    // the roster: every registration, tests flagged, waitlisted and unpaid included
    const rp = new Params();
    const rosterSql = `
      SELECT r.id, r.canvas_user_id AS user_id, r.canvas_enrollment_id, r.student, r.ce_number, r.state AS status, r.status AS campusce_status,
             r.registered_at, r.dropped_at, r.completed_at, r.grade, r.net_amount::float AS amount, r.order_number,
             r.order_balance::float AS balance, r.reg_source, r.changed_by, r.refunded, r.last_activity_at AS last_activity,
             CASE r.canvas_state WHEN 'active' THEN 'Active' WHEN 'inactive' THEN 'Deactivated' WHEN 'deleted' THEN 'Removed'
                  WHEN 'completed' THEN 'Concluded' ELSE 'Not in Canvas' END AS canvas, ${T} AS is_test
      FROM ${REG} WHERE ${regWhere({ ...f, tests: true, group: null, course: null, from: null, to: null }, rp, { counted: false })} AND r.sku = ${rp.add(sku)}
      ORDER BY r.registered_at DESC`;

    const [section, canvas, kpi, trend, grades, shape, sources, roster, asOf] = await Promise.all([
      q(sectionSql, [sku]), q(canvasSql, [sku]), q(kpiSql, kp.values), q(trendSql, tp.values), q(gradesSql, gp.values),
      q(dropShapeSql, dp.values), q(sourceSql, sp2.values), q(rosterSql, rp.values), q(AS_OF_SQL),
    ]);
    if (!roster.rows.length && !section.rows.length) return NextResponse.json({ error: 'No class with that SKU' }, { status: 404 });

    // Canvas progress for the students in this class
    const course = canvas.rows[0] || null;
    const [progress, teachers] = course ? await Promise.all([studentProgress(course.id), instructorsOfCourse(course.id)]) : [{ rows: [] }, { rows: [] }];
    const byEnr = new Map(progress.rows.map(p => [String(p.enrollment_id), p]));
    const byUser = new Map(progress.rows.map(p => [String(p.user_id), p]));
    const rows = roster.rows.map(r => {
      const p = byEnr.get(String(r.canvas_enrollment_id)) || byUser.get(String(r.user_id));
      return { ...r, progress: p?.completion_pct === null || p?.completion_pct === undefined ? null : Number(p.completion_pct),
               canvas_grade: p?.grade_pct === null || p?.grade_pct === undefined ? null : Number(p.grade_pct),
               hours_active: p ? Number(p.hours_active) : null };
    });
    const live = rows.filter(r => !r.is_test && (r.status === 'Active' || r.status === 'Completed'));
    const withProgress = live.filter(r => r.progress !== null);
    const bucket = (lo, hi) => withProgress.filter(r => r.progress >= lo && r.progress <= hi).length;
    const now = Date.now(), days = d => (d ? (now - new Date(d).getTime()) / 86400000 : null);
    const linked = live.filter(r => r.canvas !== 'Not in Canvas');

    const k = kpi.rows[0];
    const s = shape.rows[0] || {};
    return NextResponse.json({
      sku,
      data_as_of: asOf.rows[0]?.t || null,
      section: section.rows[0] || null,
      course,
      teachers: teachers.rows,
      kpis: {
        ...k,
        median_days_to_drop: k.median_days_to_drop === null ? null : Math.round(k.median_days_to_drop * 10) / 10,
        drop_rate: rate(k.dropped, k.enrollments),
        completion_rate: rate(k.completed, k.enrollments),
        avg_progress: withProgress.length ? Math.round(withProgress.reduce((a, r) => a + r.progress, 0) / withProgress.length) : null,
        finished_all: withProgress.filter(r => r.progress >= 100).length,
        with_progress: withProgress.length,
      },
      trend: trend.rows,
      status: [['Active', k.active], ['Completed', k.completed], ['Dropped', k.dropped], ['Waitlisted (not counted)', k.waitlisted], ['Not paid (not counted)', k.not_paid]]
        .map(([label, value]) => ({ label, value: value || 0 })),
      grades: grades.rows,
      sources: sources.rows,
      time_to_drop: [['Same day', s.t0], ['1–7 days', s.t1], ['8–30 days', s.t2], ['31–90 days', s.t3], ['Over 90 days', s.t4]]
        .map(([label, value]) => ({ label, value: value || 0 })),
      progress: [['Not started', bucket(0, 0)], ['1–25%', bucket(0.01, 25)], ['26–50%', bucket(25.01, 50)], ['51–75%', bucket(50.01, 75)],
        ['76–99%', bucket(75.01, 99.99)], ['All done', bucket(100, 1e9)]].map(([label, value]) => ({ label, value })),
      activity: [['Last 7 days', l => l !== null && l <= 7], ['8–30 days', l => l > 7 && l <= 30], ['31–90 days', l => l > 30 && l <= 90],
        ['90+ days', l => l > 90], ['Never', l => l === null]].map(([label, fn]) => ({ label, value: linked.filter(r => fn(days(r.last_activity))).length })),
      roster: rows,
    });
  } catch (err) {
    console.error('[flumen] class', err.message);
    return NextResponse.json({ error: 'Could not load this class right now.' }, { status: 500 });
  }
}

/** Every class with registrations, newest first, following the program filter. */
async function list(f) {
  const p = new Params();
  const where = regWhere({ ...f, from: null, to: null, course: null }, p, { counted: false });
  const res = await q(`
    SELECT r.sku, max(r.name) AS name, max(r.unit) AS unit, max(r.term) AS term, max(r.course_id) AS course_id,
           ${groupLabelExpr('r')} AS program,
           count(*) FILTER (WHERE r.counted)::int AS enrollments, count(*) FILTER (WHERE ${R_ACTIVE})::int AS active,
           count(*) FILTER (WHERE ${R_DONE})::int AS completed, count(*) FILTER (WHERE ${R_DROP})::int AS dropped,
           count(*) FILTER (WHERE r.state = 'Waitlisted')::int AS waitlisted,
           max(r.registered_at) AS last_registration, min(r.start_date) AS start_date, max(r.end_date) AS end_date
    FROM ${REG} WHERE ${where} AND r.sku IS NOT NULL
    GROUP BY r.sku, ${groupLabelExpr('r')} ORDER BY max(r.registered_at) DESC NULLS LAST LIMIT 3000`, p.values);
  const asOf = await q(AS_OF_SQL);
  return NextResponse.json({
    data_as_of: asOf.rows[0]?.t || null,
    classes: res.rows.map(r => ({ ...r, drop_rate: rate(r.dropped, r.enrollments), completion_rate: rate(r.completed, r.enrollments) })),
    programs: Object.entries(GROUPS).map(([key, gr]) => ({ key, label: gr.label })),
  });
}
