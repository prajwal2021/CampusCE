/**
 * Record lists built on CampusCE registrations (cce.registrations r), served by /api/portal/list next to TYPES.
 * Same shape as the TYPES entries in lib/portal.js; `select` is a getter so the SQL is built at request time.
 */
import { notTestReg } from '@/lib/exclusions';
import { KIND_EXPR, KINDS, DONE_AT, ACCESS_BUCKET, ACCESS_BUCKETS, RESULT_EXPR, RESULTS } from '@/lib/cce';

const opts = list => list.map(v => ({ value: v, label: v }));
// Canvas final score of the enrollment the registration is linked to
const SCORE_JOIN = `LEFT JOIN LATERAL (
    SELECT round(max(s.final_score)::numeric, 1) AS score FROM dbo.canvas_scores s
    WHERE s.enrollment_id = r.canvas_enrollment_id AND s.assignment_group_id IS NULL AND s.workflow_state = 'active') sc ON TRUE`;

const regList = extra => ({
  groupAlias: 'r',
  get kindExpr() { return KIND_EXPR('r'); },
  kinds: KINDS,
  noScope: true,
  courseCol: 'r.course_id',
  testCond: () => notTestReg('r'),
  link: { kind: 'person', key: 'user_id' },
  ...extra,
});

export const CCE_TYPES = {
  // completed registrations; the type filter picks microcertificates, CLA short courses or other courses
  completions: regList({
    title: 'Completions',
    from: `cce.registrations r ${SCORE_JOIN}`,
    where: `r.counted AND r.state = 'Completed'`,
    get dateCol() { return DONE_AT('r'); },
    get select() {
      return `r.id, r.canvas_user_id AS user_id, r.course_id, r.student, r.ce_number, r.name AS course, r.sku,
              ${KIND_EXPR('r')} AS type, ${RESULT_EXPR('r')} AS result, r.unit, r.term, r.registered_at AS registered, ${DONE_AT('r')} AS completed,
              round((extract(epoch FROM ${DONE_AT('r')} - r.registered_at) / 86400)::numeric)::int AS days,
              r.grade, sc.score::float AS canvas_score, r.access_end_at AS access_ends`;
    },
    // the page passes the type as its own filter; the list's status filter is the result
    get statusExpr() { return RESULT_EXPR('r'); },
    statuses: opts(RESULTS),
    search: ['r.student', 'r.ce_number', 'r.name', 'r.title', 'r.sku', 'r.unit'],
    columns: [
      { key: 'student', label: 'Student' },
      { key: 'ce_number', label: 'CampusCE #', mono: true },
      { key: 'course', label: 'Course', courseLink: true },
      { key: 'sku', label: 'SKU', mono: true },
      { key: 'type', label: 'Type' },
      { key: 'result', label: 'Result', badge: true },
      { key: 'registered', label: 'Registered', date: true },
      { key: 'completed', label: 'Completed', date: true },
      { key: 'days', label: 'Days to complete', num: true },
      { key: 'grade', label: 'Grade' },
      { key: 'canvas_score', label: 'Canvas score %', num: true },
      { key: 'access_ends', label: 'Access ends', date: true },
      { key: 'unit', label: 'Unit' },
    ],
    sort: { student: 'r.student', ce_number: 'r.ce_number', course: 'r.name', sku: 'r.sku', type: 'type', result: 'result', registered: 'r.registered_at',
            completed: 'completed', days: 'days', grade: 'r.grade', canvas_score: 'canvas_score', access_ends: 'r.access_end_at', unit: 'r.unit' },
    defaultSort: 'completed',
    defaultDir: 'desc',
  }),

  // registrations that are not dropped, placed against their CampusCE access end date
  access: regList({
    title: 'Access',
    from: `cce.registrations r ${SCORE_JOIN}`,
    where: `r.counted AND r.state <> 'Dropped'`,
    dateCol: 'r.access_end_at',
    get select() {
      return `r.id, r.canvas_user_id AS user_id, r.course_id, r.student, r.ce_number, r.name AS course, r.sku,
              ${KIND_EXPR('r')} AS type, ${ACCESS_BUCKET('r')} AS status, r.registered_at AS registered,
              r.access_end_at AS access_ends,
              round((extract(epoch FROM r.access_end_at - r.registered_at) / 86400)::numeric)::int AS access_days,
              CASE WHEN r.state = 'Completed' THEN ${DONE_AT('r')} END AS completed,
              sc.score::float AS canvas_score, r.last_activity_at AS last_activity, r.unit`;
    },
    get statusExpr() { return ACCESS_BUCKET('r'); },
    statuses: opts(ACCESS_BUCKETS),
    search: ['r.student', 'r.ce_number', 'r.name', 'r.title', 'r.sku', 'r.unit'],
    columns: [
      { key: 'student', label: 'Student' },
      { key: 'ce_number', label: 'CampusCE #', mono: true },
      { key: 'course', label: 'Course', courseLink: true },
      { key: 'sku', label: 'SKU', mono: true },
      { key: 'status', label: 'Access', badge: true },
      { key: 'registered', label: 'Registered', date: true },
      { key: 'access_ends', label: 'Access ends', date: true },
      { key: 'access_days', label: 'Days of access', num: true },
      { key: 'completed', label: 'Completed', date: true },
      { key: 'canvas_score', label: 'Canvas score %', num: true },
      { key: 'last_activity', label: 'Last Canvas activity', date: true },
      { key: 'type', label: 'Type' },
      { key: 'unit', label: 'Unit' },
    ],
    sort: { student: 'r.student', ce_number: 'r.ce_number', course: 'r.name', sku: 'r.sku', status: 'status', registered: 'r.registered_at',
            access_ends: 'r.access_end_at', access_days: 'access_days', completed: 'completed', canvas_score: 'canvas_score',
            last_activity: 'r.last_activity_at', type: 'type', unit: 'r.unit' },
    defaultSort: 'access_ends',
    defaultDir: 'desc',
  }),
};
