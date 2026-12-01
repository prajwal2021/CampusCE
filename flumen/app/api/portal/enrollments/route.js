import { NextResponse } from 'next/server';
import { q } from '@/lib/db';
import { GROUPS, groupExpr, groupLabelExpr } from '@/lib/portal';
import { parseFilters, Params, comparisonRange } from '@/lib/filters';
import { REG, R_DROP, R_DONE, R_ACTIVE, AS_OF_SQL, regWhere, coursesSql } from '@/lib/cce';

export const dynamic = 'force-dynamic';

/** Headline counts for one period (or the whole filter when range is undefined). */
async function kpis(f, range) {
  const p = new Params();
  const where = regWhere(f, p, range ? { range } : {});
  const w2 = new Params();
  const pending = regWhere(f, w2, { counted: false, ...(range ? { range } : {}) });
  const [r, x] = await Promise.all([
    q(`SELECT count(*)::int AS enrollments,
              count(DISTINCT r.student_key)::int AS students,
              count(*) FILTER (WHERE ${R_ACTIVE})::int AS active,
              count(*) FILTER (WHERE ${R_DONE})::int AS completed,
              count(*) FILTER (WHERE ${R_DROP})::int AS dropped,
              count(*) FILTER (WHERE ${R_DROP} AND r.refunded)::int AS refunded,
              count(DISTINCT r.sku)::int AS courses,
              coalesce(sum(r.net_amount) FILTER (WHERE NOT ${R_DROP}), 0)::float AS revenue
       FROM ${REG} WHERE ${where}`, p.values),
    q(`SELECT count(*) FILTER (WHERE r.state = 'Waitlisted')::int AS waitlisted,
              count(*) FILTER (WHERE r.state = 'Not paid')::int AS not_paid
       FROM ${REG} WHERE ${pending} AND NOT r.counted`, w2.values),
  ]);
  const k = { ...r.rows[0], ...x.rows[0] };
  k.completion_rate = k.enrollments ? Math.round((1000 * k.completed) / k.enrollments) / 10 : null;
  k.drop_rate = k.enrollments ? Math.round((1000 * k.dropped) / k.enrollments) / 10 : null;
  return k;
}

/**
 * GET /api/portal/enrollments?scope&group&course&from&to&grain
 * Everything the enrollment dashboard draws. Counts come from CampusCE registrations (the source of truth);
 * assignment progress and activity come from the Canvas enrollments those registrations are linked to.
 */
export async function GET(request) {
  try {
    const f = parseFilters(new URL(request.url).searchParams);
    const prevRange = comparisonRange(f, 'prev');

    const tp = new Params();
    const tWhere = regWhere(f, tp, { dates: false });
    const g = tp.add(f.grain);
    const fromP = tp.add(f.from);
    const toP = tp.add(f.to);
    const inRange = col => `(${fromP}::date IS NULL OR ${col} >= ${fromP}::date) AND (${toP}::date IS NULL OR ${col} < ${toP}::date + 1)`;
    const trendSql = `
      WITH base AS (SELECT r.student_key, r.registered_at, r.completed_at, r.dropped_at, r.state FROM ${REG} WHERE ${tWhere}),
      firsts AS (SELECT student_key, min(registered_at) AS first_at FROM base GROUP BY 1),
      ns AS (SELECT date_trunc(${g}, first_at) AS p, count(*) AS c FROM firsts WHERE ${inRange('first_at')} GROUP BY 1),
      bounds AS (SELECT date_trunc(${g}, coalesce(${fromP}::date, min(registered_at))) AS lo,
                        date_trunc(${g}, coalesce(${toP}::date, greatest(max(registered_at), max(completed_at)))) AS hi FROM base),
      periods AS (SELECT generate_series(lo, hi, ('1 ' || ${g})::interval) AS p FROM bounds WHERE lo IS NOT NULL LIMIT 1000),
      n AS (SELECT date_trunc(${g}, registered_at) AS p, count(*) AS c FROM base WHERE ${inRange('registered_at')} GROUP BY 1),
      d AS (SELECT date_trunc(${g}, completed_at) AS p, count(*) AS c FROM base WHERE state = 'Completed' AND completed_at IS NOT NULL AND ${inRange('completed_at')} GROUP BY 1),
      x AS (SELECT date_trunc(${g}, dropped_at) AS p, count(*) AS c FROM base WHERE state = 'Dropped' AND ${inRange('dropped_at')} GROUP BY 1),
      cum0 AS (SELECT count(*) AS c FROM base WHERE ${fromP}::date IS NOT NULL AND registered_at < ${fromP}::date)
      SELECT periods.p AS period, coalesce(n.c, 0)::int AS enrollments, coalesce(ns.c, 0)::int AS new_students,
             coalesce(d.c, 0)::int AS completions, coalesce(x.c, 0)::int AS drops,
             ((SELECT c FROM cum0) + sum(coalesce(n.c, 0)) OVER (ORDER BY periods.p))::int AS cumulative
      FROM periods LEFT JOIN n ON n.p = periods.p LEFT JOIN ns ON ns.p = periods.p LEFT JOIN d ON d.p = periods.p LEFT JOIN x ON x.p = periods.p
      ORDER BY 1`;

    const bp = new Params();
    const bWhere = regWhere(f, bp);
    const counts = `count(*)::int AS enrollments, count(DISTINCT r.student_key)::int AS students,
             count(*) FILTER (WHERE ${R_DONE})::int AS completed, count(*) FILTER (WHERE ${R_ACTIVE})::int AS active,
             count(*) FILTER (WHERE ${R_DROP})::int AS dropped,
             coalesce(sum(r.net_amount) FILTER (WHERE NOT ${R_DROP}), 0)::float AS revenue`;
    const byProgramSql = `SELECT ${groupExpr('r')} AS key, ${groupLabelExpr('r')} AS label, ${counts}
      FROM ${REG} WHERE ${bWhere} GROUP BY 1, 2 ORDER BY 3 DESC`;
    const byUnitSql = `SELECT coalesce(r.unit, 'Unassigned') AS label, ${counts}
      FROM ${REG} WHERE ${bWhere} GROUP BY 1 ORDER BY 2 DESC`;
    const byTermSql = `SELECT coalesce(r.term, 'No term') AS label, min(r.registered_at) AS first, ${counts}
      FROM ${REG} WHERE ${bWhere} GROUP BY 1 ORDER BY 2 DESC LIMIT 12`;
    const bySourceSql = `SELECT coalesce(r.reg_source, 'Unknown') AS label, count(*)::int AS value
      FROM ${REG} WHERE ${bWhere} GROUP BY 1 ORDER BY 2 DESC`;
    const byCourseSql = `
      SELECT max(r.course_id) AS id, max(r.name) AS name, r.sku, ${counts},
             max(r.registered_at) AS latest
      FROM ${REG} WHERE ${bWhere} GROUP BY r.sku ORDER BY 4 DESC, 2 LIMIT 15`;

    // Canvas side: the registrations that have a Canvas enrollment
    const canvasBase = `SELECT r.canvas_enrollment_id AS id, r.canvas_user_id AS user_id, r.course_id, r.last_activity_at, r.sku,
                               ${groupExpr('r')} AS key
                        FROM ${REG} WHERE ${bWhere} AND r.canvas_enrollment_id IS NOT NULL AND NOT ${R_DROP}`;
    const progressSql = `
      WITH f AS (${canvasBase}),
      pub AS (SELECT context_id AS course_id, count(*) AS n FROM dbo.canvas_assignments
              WHERE context_type = 'Course' AND workflow_state = 'published' AND context_id IN (SELECT course_id FROM f) GROUP BY 1),
      done AS (SELECT s.course_id, s.user_id, count(*) AS n FROM dbo.canvas_submissions s
               JOIN dbo.canvas_assignments a ON a.id = s.assignment_id AND a.workflow_state = 'published'
               WHERE s.course_id IN (SELECT course_id FROM f) AND s.workflow_state IN ('submitted', 'graded', 'pending_review')
               GROUP BY 1, 2),
      pct AS (SELECT f.id, CASE WHEN pub.n > 0 THEN least(100, 100.0 * coalesce(done.n, 0) / pub.n) END AS v, f.last_activity_at
              FROM f LEFT JOIN pub ON pub.course_id = f.course_id LEFT JOIN done ON done.course_id = f.course_id AND done.user_id = f.user_id)
      SELECT round(avg(v))::int AS avg_progress, count(*)::int AS linked,
             count(*) FILTER (WHERE v = 0)::int AS b0,
             count(*) FILTER (WHERE v > 0 AND v <= 25)::int AS b1,
             count(*) FILTER (WHERE v > 25 AND v <= 50)::int AS b2,
             count(*) FILTER (WHERE v > 50 AND v <= 75)::int AS b3,
             count(*) FILTER (WHERE v > 75 AND v < 100)::int AS b4,
             count(*) FILTER (WHERE v >= 100)::int AS b5,
             count(*) FILTER (WHERE v IS NULL)::int AS no_assignments,
             count(*) FILTER (WHERE last_activity_at >= now() - interval '7 days')::int AS a7,
             count(*) FILTER (WHERE last_activity_at < now() - interval '7 days' AND last_activity_at >= now() - interval '30 days')::int AS a30,
             count(*) FILTER (WHERE last_activity_at < now() - interval '30 days' AND last_activity_at >= now() - interval '90 days')::int AS a90,
             count(*) FILTER (WHERE last_activity_at < now() - interval '90 days')::int AS aold,
             count(*) FILTER (WHERE last_activity_at IS NULL)::int AS anever
      FROM pct`;
    const finishedSql = `
      WITH f AS (${canvasBase}),
      pub AS (SELECT context_id AS course_id, count(*) AS n FROM dbo.canvas_assignments
              WHERE context_type = 'Course' AND workflow_state = 'published' AND context_id IN (SELECT course_id FROM f) GROUP BY 1),
      done AS (SELECT s.course_id, s.user_id, count(*) AS n FROM dbo.canvas_submissions s
               JOIN dbo.canvas_assignments a ON a.id = s.assignment_id AND a.workflow_state = 'published'
               WHERE s.course_id IN (SELECT course_id FROM f) AND s.workflow_state IN ('submitted', 'graded', 'pending_review')
               GROUP BY 1, 2)
      SELECT f.sku, f.key,
             count(*) FILTER (WHERE pub.n > 0 AND coalesce(done.n, 0) >= pub.n)::int AS finished,
             count(*) FILTER (WHERE pub.n > 0)::int AS with_assignments
      FROM f LEFT JOIN pub ON pub.course_id = f.course_id LEFT JOIN done ON done.course_id = f.course_id AND done.user_id = f.user_id
      GROUP BY 1, 2`;

    const cp = new Params();
    const courseList = coursesSql(regWhere({ ...f, course: null, from: null, to: null }, cp));

    const [cur, prev, trend, byProgram, byUnit, byTerm, bySource, byCourse, progress, courses, asOf, finished] = await Promise.all([
      kpis(f),
      prevRange ? kpis(f, prevRange) : null,
      q(trendSql, tp.values),
      q(byProgramSql, bp.values),
      q(byUnitSql, bp.values),
      q(byTermSql, bp.values),
      q(bySourceSql, bp.values),
      q(byCourseSql, bp.values),
      q(progressSql, bp.values),
      q(courseList, cp.values),
      q(AS_OF_SQL),
      q(finishedSql, bp.values),
    ]);

    const rate = (n, d) => (d ? Math.round((100 * n) / d) : null);
    const fin = { course: new Map(), program: new Map(), finished: 0, with: 0 };
    for (const r of finished.rows) {
      const c = fin.course.get(r.sku) || { finished: 0, with_assignments: 0 };
      c.finished += r.finished; c.with_assignments += r.with_assignments;
      fin.course.set(r.sku, c);
      const pg = fin.program.get(r.key) || { finished: 0, with_assignments: 0 };
      pg.finished += r.finished; pg.with_assignments += r.with_assignments;
      fin.program.set(r.key, pg);
      fin.finished += r.finished; fin.with += r.with_assignments;
    }
    const withFinished = (row, src) => ({
      ...row,
      completion_rate: rate(row.completed, row.enrollments),
      finished_all: src?.finished ?? 0,
      finished_rate: rate(src?.finished ?? 0, src?.with_assignments ?? 0),
    });

    const pr = progress.rows[0] || {};
    const statuses = [
      { label: 'Active', value: cur.active },
      { label: 'Completed', value: cur.completed },
      { label: 'Dropped', value: cur.dropped },
      { label: 'Waitlisted (not counted)', value: cur.waitlisted },
      { label: 'Not paid (not counted)', value: cur.not_paid },
    ];
    const progressBuckets = [
      ['Not started', pr.b0], ['1–25%', pr.b1], ['26–50%', pr.b2], ['51–75%', pr.b3], ['76–99%', pr.b4], ['All done', pr.b5],
    ].map(([label, value]) => ({ label, value: value || 0 }));
    const activity = [
      ['Last 7 days', pr.a7], ['8–30 days', pr.a30], ['31–90 days', pr.a90], ['90+ days', pr.aold], ['Never', pr.anever],
    ].map(([label, value]) => ({ label, value: value || 0 }));

    return NextResponse.json({
      source: 'campusce',
      filters: f,
      previous_range: prevRange,
      data_as_of: asOf.rows[0]?.t || null,
      kpis: { ...cur, avg_progress: pr.avg_progress ?? null, finished_all: fin.finished, with_assignments: fin.with, finished_rate: rate(fin.finished, fin.with), canvas_linked: pr.linked || 0 },
      previous: prev,
      trend: trend.rows,
      by_program: byProgram.rows.map(r => withFinished(r, fin.program.get(r.key))),
      by_unit: byUnit.rows,
      by_term: byTerm.rows,
      by_source: bySource.rows,
      by_status: statuses,
      by_course: byCourse.rows.map(r => withFinished(r, fin.course.get(r.sku))),
      progress: progressBuckets,
      no_assignments: pr.no_assignments || 0,
      activity,
      courses: courses.rows,
      programs: Object.entries(GROUPS).map(([key, g]) => ({ key, label: g.label })),
    });
  } catch (err) {
    console.error('[flumen] enrollments', err.message);
    return NextResponse.json({ error: 'Could not load enrollment figures right now.' }, { status: 500 });
  }
}
