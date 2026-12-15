/**
 * Record lists built on CampusCE registrations (cce.registrations r), served by /api/portal/list next to TYPES.
 * Same shape as the TYPES entries in lib/portal.js; `select` is a getter so the SQL is built at request time.
 */
import { notTestReg } from '@/lib/exclusions';
import { KIND_EXPR, KINDS, DONE_AT, ACCESS_BUCKET, ACCESS_BUCKETS, RESULT_EXPR, RESULTS, FEE_FROM, FEE_AT, FEE_CAT, FEE_CATS, FEE_PAY, EXT_COND, EXT_STATUS, EXT_STATUSES, EXT_FROM, EXT_PAY, EXT_ID, EXT_DAYS_LEFT } from '@/lib/cce';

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

  // fee and discount lines (extensions, retake fees, scholarships...) on registrations; status filter is the category
  fees: regList({
    title: 'Fees and discounts',
    from: FEE_FROM,
    get where() { return `NOT (${EXT_COND('f')})`; },
    get dateCol() { return FEE_AT('f'); },
    get select() {
      return `concat_ws('-', f.orderdetailid, f.itemid, f.feediscountcode, f.discountfeetype) AS id, r.canvas_user_id AS user_id, r.course_id, r.student, r.ce_number,
              r.name AS course, r.sku, ${FEE_CAT('f')} AS category, f.title AS item, f.descr AS description,
              f.discountfeeamount::float AS amount, ${FEE_AT('f')} AS added, r.order_number, r.status AS registration,
              ${FEE_PAY('r')} AS payment, r.order_paid::float AS order_paid, r.order_balance::float AS order_balance,
              nullif(f.promocodeused, '') AS promo_code, ${KIND_EXPR('r')} AS type, r.unit`;
    },
    get statusExpr() { return FEE_CAT('f'); },
    statuses: opts(FEE_CATS.filter(c => c !== 'Extension')),
    search: ['r.student', 'r.ce_number', 'r.name', 'r.sku', 'f.title', 'f.descr', 'r.order_number::text', 'r.unit'],
    columns: [
      { key: 'student', label: 'Student' },
      { key: 'ce_number', label: 'CampusCE #', mono: true },
      { key: 'course', label: 'Course', courseLink: true },
      { key: 'sku', label: 'SKU', mono: true },
      { key: 'category', label: 'Category' },
      { key: 'item', label: 'Fee or discount' },
      { key: 'description', label: 'Description' },
      { key: 'amount', label: 'Amount', money: true },
      { key: 'added', label: 'Added', date: true },
      { key: 'payment', label: 'Order payment', badge: true },
      { key: 'order_paid', label: 'Order paid', money: true },
      { key: 'order_balance', label: 'Order balance', money: true },
      { key: 'order_number', label: 'Order #', mono: true },
      { key: 'registration', label: 'Registration' },
      { key: 'promo_code', label: 'Promo code', mono: true },
      { key: 'unit', label: 'Unit' },
    ],
    sort: { student: 'r.student', ce_number: 'r.ce_number', course: 'r.name', sku: 'r.sku', category: 'category', item: 'f.title',
            description: 'f.descr', amount: 'amount', added: 'added', payment: 'payment', order_paid: 'order_paid',
            order_balance: 'order_balance', order_number: 'r.order_number', registration: 'r.status', promo_code: 'promo_code', unit: 'r.unit' },
    defaultSort: 'added',
    defaultDir: 'desc',
  }),

  // course extensions: one row per extension line, on the registration it extends (lib/cce.js EXT_FROM)
  extensions: regList({
    title: 'Extensions',
    from: `${EXT_FROM} ${SCORE_JOIN}`,
    where: 'TRUE',
    dateCol: 'r.x_at',
    get select() {
      return `${EXT_ID('r')} AS id, r.canvas_user_id AS user_id, r.course_id, r.student, r.ce_number,
              r.name AS course, r.sku, ${EXT_STATUS('r')} AS status, r.x_at AS extended, r.x_item AS item, r.x_amount::float AS amount,
              ${EXT_PAY('r')} AS payment, r.x_order_balance::float AS order_balance,
              r.registered_at AS registered, r.x_access_end AS access_ends, ${EXT_DAYS_LEFT('r')} AS days_left,
              CASE WHEN r.state = 'Completed' THEN ${DONE_AT('r')} END AS completed, r.grade,
              sc.score::float AS canvas_score, r.last_activity_at AS last_activity,
              CASE WHEN r.canvas_enrollment_id IS NULL THEN 'No' WHEN r.canvas_state = 'deleted' THEN 'Removed' ELSE 'Yes' END AS in_canvas,
              CASE WHEN r.x_separate THEN r.x_section || ' (' || r.x_sku || ')' WHEN r.x_cla THEN 'No microcertificate registration found' END AS bought_as,
              CASE WHEN r.x_separate AND r.x_status IN ('Registered', 'Registered Not Paid') AND r.state <> 'Completed' AND r.access_end_at < r.x_at
                   THEN 'Access end date not moved' END AS check_note,
              r.x_order_number AS order_number, r.x_status AS registration, r.unit`;
    },
    get statusExpr() { return EXT_STATUS('r'); },
    statuses: opts(EXT_STATUSES),
    search: ['r.student', 'r.ce_number', 'r.name', 'r.sku', 'r.x_item', 'r.x_order_number::text', 'r.unit'],
    columns: [
      { key: 'student', label: 'Student' },
      { key: 'ce_number', label: 'CampusCE #', mono: true },
      { key: 'course', label: 'Course extended', courseLink: true },
      { key: 'sku', label: 'SKU', mono: true },
      { key: 'status', label: 'Status', badge: true },
      { key: 'item', label: 'Extension' },
      { key: 'extended', label: 'Extended on', date: true },
      { key: 'amount', label: 'Charge', money: true },
      { key: 'payment', label: 'Order payment', badge: true },
      { key: 'order_balance', label: 'Order balance', money: true },
      { key: 'registered', label: 'Registered', date: true },
      { key: 'access_ends', label: 'Access ends', date: true },
      { key: 'days_left', label: 'Days left', num: true },
      { key: 'completed', label: 'Completed', date: true },
      { key: 'grade', label: 'Grade' },
      { key: 'canvas_score', label: 'Canvas score %', num: true },
      { key: 'last_activity', label: 'Last Canvas activity', date: true },
      { key: 'in_canvas', label: 'In Canvas' },
      { key: 'bought_as', label: 'Bought as' },
      { key: 'check_note', label: 'Check' },
      { key: 'order_number', label: 'Order #', mono: true },
      { key: 'registration', label: 'CampusCE status' },
      { key: 'unit', label: 'Unit' },
    ],
    sort: { student: 'r.student', ce_number: 'r.ce_number', course: 'r.name', sku: 'r.sku', status: 'status', item: 'r.x_item', extended: 'r.x_at',
            amount: 'amount', payment: 'payment', order_balance: 'order_balance', registered: 'r.registered_at', access_ends: 'r.x_access_end',
            days_left: 'days_left', completed: 'completed', grade: 'r.grade', canvas_score: 'canvas_score', last_activity: 'r.last_activity_at',
            in_canvas: 'in_canvas', bought_as: 'bought_as', check_note: 'check_note', order_number: 'r.x_order_number', registration: 'r.x_status', unit: 'r.unit' },
    defaultSort: 'extended',
    defaultDir: 'desc',
  }),
};
