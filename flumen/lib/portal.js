/**
 * Read-only definitions behind the overview. Only the columns listed here ever leave the server:
 * names, the CampusCE number (and R number), course facts and progress. No emails, logins or IP addresses.
 */

/**
 * CampusCE number: CampusCE provisions Canvas logins with a SIS user id of the form CE1234567
 * (canvas_pseudonyms.sis_user_id). TTU students may also carry an R number (R12345678).
 * A live login wins over a deleted one.
 */
const idJoin = (alias, col, pattern, userAlias) => `LEFT JOIN (
    SELECT DISTINCT ON (user_id) user_id, upper(sis_user_id) AS ${col}
    FROM dbo.canvas_pseudonyms WHERE sis_user_id ~* '${pattern}'
    ORDER BY user_id, (workflow_state = 'deleted'), id) ${alias} ON ${alias}.user_id = ${userAlias}.id`;
export const CE_JOIN = (userAlias = 'u', alias = 'cen') => idJoin(alias, 'ce_number', '^CE[0-9]+$', userAlias);
export const RNUM_JOIN = (userAlias = 'u', alias = 'rn') => idJoin(alias, 'r_number', '^R[0-9]{8}$', userAlias);

import { notTest, notTestReg } from '@/lib/exclusions';

const CANVAS_STUDENTS = `(SELECT count(*) FROM dbo.canvas_enrollments e WHERE e.course_id = c.id AND e.type = 'StudentEnrollment' AND e.workflow_state = 'active')`;
/**
 * Active students of course c. CampusCE is the source of truth for who is enrolled, so a course sold through CampusCE
 * counts its Active registrations (Canvas may lag behind the ADS pull or keep people CampusCE dropped). A course with
 * no CampusCE registrations at all (CCFCS and other Canvas-only courses) keeps its Canvas count.
 */
const SUB_STUDENTS = () => `coalesce((SELECT CASE WHEN count(*) > 0 THEN count(*) FILTER (WHERE r.counted AND r.state = 'Active' AND ${notTestReg('r')}) END
  FROM cce.registrations r WHERE r.course_id = c.id), ${CANVAS_STUDENTS})`;
const SUB_TEACHERS = `(SELECT count(DISTINCT e.user_id) FROM dbo.canvas_enrollments e WHERE e.course_id = c.id AND e.type = 'TeacherEnrollment' AND e.workflow_state = 'active')`;

const COURSE_STATE = `CASE c.workflow_state WHEN 'available' THEN 'Published' WHEN 'claimed' THEN 'Unpublished' WHEN 'completed' THEN 'Concluded' ELSE c.workflow_state END`;
const ENROLL_STATE = `CASE e.workflow_state WHEN 'active' THEN 'Active' WHEN 'inactive' THEN 'Inactive' WHEN 'completed' THEN 'Completed' WHEN 'invited' THEN 'Invited' ELSE e.workflow_state END`;

/**
 * Program groups, derived from course names and Canvas accounts. Order matters:
 * a "CLA-MC01" course is CLA, not MC.
 */
export const GROUPS = {
  cla: {
    label: 'Career Learning Academy (new)',
    short: 'CLA',
    blurb: 'The new open-enrollment Career Learning Academy offerings created in CampusCE: Leadership, Technical Skills and Communication, each a microcertificate plus six short courses.',
    breakdownTitle: 'By track',
    breakdown: `CASE substr(c.sis_source_id, 2, 1) WHEN '0' THEN 'Leadership' WHEN '1' THEN 'Technical Skills' ELSE 'Communication' END`,
  },
  mc: {
    label: 'Microcertificates',
    short: 'MC / 10K',
    blurb: 'Sections coded MC1, MC2 and so on (the 10K program).',
    breakdownTitle: 'By section code',
    breakdown: `'MC' || ((regexp_match(c.name, '-MC([0-9]+)([^0-9]|$)', 'i'))[1])::int`,
  },
  ccfcs: {
    label: 'CCFCS',
    short: 'CCFCS',
    blurb: 'Career and college readiness courses.',
    breakdownTitle: 'By account',
    breakdown: `coalesce(c.account_desc, 'Unassigned')`,
  },
  other: {
    label: 'Everything else',
    short: 'Other',
    blurb: 'Flexible Learning courses, templates, sandboxes, development and migrated courses.',
    breakdownTitle: 'By account',
    breakdown: `coalesce(c.account_desc, 'Unassigned')`,
  },
};

export const groupExpr = (a = 'c') => `CASE
  WHEN ${a}.sis_source_id ~ '^9[0-2][0-9][.][0-9]+[.]OPEN$' THEN 'cla'
  WHEN ${a}.name ~* '-MC[0-9]+([^0-9]|$)' OR ${a}.account_desc = '10K' THEN 'mc'
  WHEN ${a}.account_desc = 'CCFCS' OR ${a}.name ~* '^CCFCS' THEN 'ccfcs'
  ELSE 'other' END`;

/** CampusCE-provisioned courses carry a SIS id of the form <course>.<class>.<term>, e.g. 900.100.OPEN. */
export const CE_PATTERN = '^[0-9]+[.][0-9]+[.][A-Za-z0-9]+$';
export const scopeCond = (scope, a = 'c') => (scope === 'all' ? '' : `${a}.sis_source_id ~ '${CE_PATTERN}'`);

export const groupLabelExpr = (a = 'c') =>
  `CASE ${groupExpr(a)} ${Object.entries(GROUPS).map(([k, g]) => `WHEN '${k}' THEN '${g.label.replace(/'/g, "''")}'`).join(' ')} END`;

const canvasPeople = (type, group, scope) => `(
  SELECT u.id, u.name, u.sortable_name, cen.ce_number,
         count(*) AS enrollments,
         count(*) FILTER (WHERE e.workflow_state = 'active') AS active_enrollments,
         CASE WHEN count(*) FILTER (WHERE e.workflow_state = 'active') > 0 THEN 'Active' ELSE 'Inactive' END AS status,
         max(e.last_activity_at) AS last_activity
  FROM dbo.canvas_enrollments e
  JOIN dbo.canvas_users u ON u.id = e.user_id
  JOIN dbo.canvas_courses c ON c.id = e.course_id AND c.workflow_state <> 'deleted'
  ${CE_JOIN('u')}
  WHERE e.type = '${type}' AND e.workflow_state NOT IN ('deleted', 'rejected')
    ${type === 'StudentEnrollment' ? `AND ${notTest('e')}` : ''}
    ${group ? `AND ${groupExpr('c')} = '${group}'` : ''}
    ${scopeCond(scope) ? `AND ${scopeCond(scope)}` : ''}
  GROUP BY u.id, u.name, u.sortable_name, cen.ce_number) p`;

/**
 * Students, counted the way CampusCE counts them: one row per person with their registrations (registered or dropped,
 * test registrations left out). Courses = registrations that were not dropped; Active courses = still in progress.
 * People in Canvas-only courses (no CampusCE registration for the course at all, e.g. CCFCS) come from Canvas, so
 * they still appear. id is the Canvas login (for the link); someone not in Canvas yet has none.
 */
const studentPeople = (group, scope) => `(
  SELECT max(x.uid) AS id, max(x.name) AS name, max(x.sortable) AS sortable_name, max(x.ce) AS ce_number,
         count(DISTINCT x.course) FILTER (WHERE x.state <> 'Dropped') AS enrollments,
         count(DISTINCT x.course) FILTER (WHERE x.state = 'Active') AS active_enrollments,
         CASE WHEN bool_or(x.state = 'Active') THEN 'Active' WHEN bool_or(x.state = 'Completed') THEN 'Completed'
              WHEN bool_or(x.state = 'Inactive') THEN 'Inactive' ELSE 'Dropped' END AS status,
         max(x.last_activity) AS last_activity
  FROM (
    SELECT coalesce(r.canvas_user_id::text, r.student_key) AS who, r.canvas_user_id AS uid, coalesce(r.student, r.student_key) AS name,
           coalesce((SELECT cu.sortable_name FROM dbo.canvas_users cu WHERE cu.id = r.canvas_user_id), r.student, r.student_key) AS sortable,
           r.ce_number AS ce, coalesce(r.course_id::text, r.sku, r.title) AS course, r.state, r.last_activity_at AS last_activity
    FROM cce.registrations r
    WHERE r.counted AND ${notTestReg('r')} ${group ? `AND ${groupExpr('r')} = '${group}'` : ''}
    UNION ALL
    SELECT u.id::text, u.id, u.name, u.sortable_name, cen.ce_number, c.id::text,
           CASE e.workflow_state WHEN 'active' THEN 'Active' WHEN 'completed' THEN 'Completed' ELSE 'Inactive' END, e.last_activity_at
    FROM dbo.canvas_enrollments e
    JOIN dbo.canvas_users u ON u.id = e.user_id
    JOIN dbo.canvas_courses c ON c.id = e.course_id AND c.workflow_state <> 'deleted'
    ${CE_JOIN('u')}
    WHERE e.type = 'StudentEnrollment' AND e.workflow_state NOT IN ('deleted', 'rejected') AND ${notTest('e')}
      AND NOT EXISTS (SELECT 1 FROM cce.registrations r2 WHERE r2.course_id = c.id)
      ${group ? `AND ${groupExpr('c')} = '${group}'` : ''}
      ${scopeCond(scope) ? `AND ${scopeCond(scope)}` : ''}
  ) x
  GROUP BY x.who) p`;

const personType = (title, type, noun) => ({
  title,
  from: (group, scope) => (type === 'StudentEnrollment' ? studentPeople(group, scope) : canvasPeople(type, group, scope)),
  where: 'TRUE',
  select: `p.id, p.name, p.ce_number, p.status,
           p.enrollments AS courses, p.active_enrollments AS active_courses,
           p.last_activity`,
  statusExpr: `lower(p.status)`,
  statuses: type === 'StudentEnrollment'
    ? [{ value: 'active', label: 'Active' }, { value: 'completed', label: 'Completed' }, { value: 'dropped', label: 'Dropped' }, { value: 'inactive', label: 'Inactive' }]
    : [{ value: 'active', label: 'Active' }, { value: 'inactive', label: 'Inactive' }],
  search: ['p.name', 'p.ce_number'],
  columns: [
    { key: 'name', label: noun },
    { key: 'ce_number', label: 'CampusCE #', mono: true },
    { key: 'status', label: 'Status', badge: true },
    { key: 'courses', label: 'Courses', num: true },
    { key: 'active_courses', label: 'Active courses', num: true },
    { key: 'last_activity', label: 'Last activity', date: true },
  ],
  sort: { name: 'p.sortable_name', ce_number: 'p.ce_number', status: 'status', courses: 'p.enrollments', active_courses: 'p.active_enrollments', last_activity: 'p.last_activity' },
  defaultSort: 'name',
  link: { kind: 'person', key: 'id' },
});

export const TYPES = {
  courses: {
    title: 'Courses',
    from: 'dbo.canvas_courses c',
    where: `c.workflow_state <> 'deleted'`,
    // a getter: the test-registration filter inside SUB_STUDENTS reads the exclusions file on every request
    get select() {
      return `c.id, c.name, c.course_code AS code, c.sis_source_id AS sku, ${COURSE_STATE} AS status,
             ${groupExpr('c')} AS program_key, ${groupLabelExpr('c')} AS program,
             ${SUB_STUDENTS()} AS students, ${SUB_TEACHERS} AS instructors, c.created_at AS created`;
    },
    statusExpr: 'c.workflow_state',
    statuses: [
      { value: 'available', label: 'Published' },
      { value: 'claimed', label: 'Unpublished' },
      { value: 'completed', label: 'Concluded' },
    ],
    search: ['c.name', 'c.course_code', 'c.sis_source_id'],
    columns: [
      { key: 'name', label: 'Course' },
      { key: 'sku', label: 'SKU', mono: true },
      { key: 'program', label: 'Program', programLink: true },
      { key: 'status', label: 'Status', badge: true },
      { key: 'students', label: 'Students', num: true },
      { key: 'instructors', label: 'Instructors', num: true },
      { key: 'created', label: 'Created', date: true },
    ],
    sort: { name: 'c.name', sku: 'c.sis_source_id', program: 'program', status: 'status', students: 'students', instructors: 'instructors', created: 'c.created_at' },
    defaultSort: 'name',
    link: { kind: 'course', key: 'id' },
  },

  sections: {
    title: 'Sections',
    from: 'dbo.canvas_course_sections s JOIN dbo.canvas_courses c ON c.id = s.course_id',
    where: `s.workflow_state <> 'deleted' AND c.workflow_state <> 'deleted'`,
    select: `s.id, c.id AS course_id, s.name, c.name AS course,
             CASE s.workflow_state WHEN 'active' THEN 'Active' ELSE s.workflow_state END AS status,
             (SELECT count(*) FROM dbo.canvas_enrollments e WHERE e.course_section_id = s.id AND e.type = 'StudentEnrollment' AND e.workflow_state = 'active') AS students,
             s.created_at AS created`,
    statusExpr: 's.workflow_state',
    statuses: [{ value: 'active', label: 'Active' }],
    search: ['s.name', 'c.name'],
    columns: [
      { key: 'name', label: 'Section' },
      { key: 'course', label: 'Course', courseLink: true },
      { key: 'students', label: 'Students', num: true },
      { key: 'created', label: 'Created', date: true },
    ],
    sort: { name: 's.name', course: 'c.name', students: 'students', created: 's.created_at' },
    defaultSort: 'name',
    link: { kind: 'section', key: 'id' },
  },

  students: personType('Students', 'StudentEnrollment', 'Student'),
  instructors: personType('Instructors', 'TeacherEnrollment', 'Instructor'),

  enrollments: {
    title: 'Enrollments',
    from: `dbo.canvas_enrollments e
           JOIN dbo.canvas_users u ON u.id = e.user_id
           JOIN dbo.canvas_courses c ON c.id = e.course_id
           LEFT JOIN dbo.canvas_course_sections s ON s.id = e.course_section_id
           ${CE_JOIN('u')}`,
    dateCol: 'e.created_at',
    courseCol: 'c.id',
    testAlias: 'e',
    where: `e.type = 'StudentEnrollment' AND e.workflow_state NOT IN ('deleted', 'rejected') AND c.workflow_state <> 'deleted'`,
    select: `e.id, u.id AS user_id, c.id AS course_id, u.name AS student, cen.ce_number, c.name AS course, c.sis_source_id AS sku, s.name AS section,
             ${ENROLL_STATE} AS status, e.created_at AS enrolled, coalesce(e.completed_at, CASE WHEN e.workflow_state = 'completed' THEN e.updated_at END) AS completed,
             e.last_activity_at AS last_activity`,
    statusExpr: 'e.workflow_state',
    statuses: [
      { value: 'active', label: 'Active' },
      { value: 'inactive', label: 'Inactive' },
      { value: 'completed', label: 'Completed' },
      { value: 'invited', label: 'Invited' },
    ],
    search: ['u.name', 'cen.ce_number', 'c.name', 'c.sis_source_id', 's.name'],
    columns: [
      { key: 'student', label: 'Student' },
      { key: 'ce_number', label: 'CampusCE #', mono: true },
      { key: 'course', label: 'Course', courseLink: true },
      { key: 'sku', label: 'SKU', mono: true },
      { key: 'status', label: 'Status', badge: true },
      { key: 'enrolled', label: 'Enrolled', date: true },
      { key: 'completed', label: 'Completed', date: true },
      { key: 'last_activity', label: 'Last activity', date: true },
    ],
    sort: { student: 'u.sortable_name', ce_number: 'cen.ce_number', course: 'c.name', sku: 'c.sis_source_id', status: 'status', enrolled: 'e.created_at', completed: 'completed', last_activity: 'e.last_activity_at' },
    defaultSort: 'student',
    link: { kind: 'person', key: 'user_id' },
  },

  // CampusCE registrations (cce.registrations): every registration, including waitlisted and unpaid ones
  registrations: {
    title: 'Registrations',
    from: 'cce.registrations r',
    groupAlias: 'r',
    noScope: true,
    dateCol: 'r.registered_at',
    courseCol: 'r.course_id',
    testCond: () => notTestReg('r'),
    where: 'TRUE',
    select: `r.id, r.canvas_user_id AS user_id, r.course_id, r.student, r.ce_number, r.name AS course, r.sku, r.unit, r.term,
             r.state AS status, r.registered_at AS enrolled, coalesce(r.dropped_at, r.completed_at) AS ended, r.grade,
             r.net_amount::float AS amount, r.reg_source, r.last_activity_at AS last_activity`,
    statusExpr: 'r.state',
    statuses: [
      { value: 'Active', label: 'Active' },
      { value: 'Completed', label: 'Completed' },
      { value: 'Dropped', label: 'Dropped' },
      { value: 'Waitlisted', label: 'Waitlisted' },
      { value: 'Not paid', label: 'Not paid' },
      { value: 'Cancelled', label: 'Cancelled' },
    ],
    search: ['r.student', 'r.ce_number', 'r.name', 'r.sku', 'r.unit', 'r.order_number'],
    columns: [
      { key: 'student', label: 'Student' },
      { key: 'ce_number', label: 'CampusCE #', mono: true },
      { key: 'course', label: 'Course', courseLink: true },
      { key: 'sku', label: 'SKU', mono: true },
      { key: 'unit', label: 'Unit' },
      { key: 'status', label: 'Status', badge: true },
      { key: 'enrolled', label: 'Registered', date: true },
      { key: 'ended', label: 'Completed / dropped', date: true },
      { key: 'grade', label: 'Grade' },
      { key: 'amount', label: 'Amount', money: true },
      { key: 'reg_source', label: 'Source' },
      { key: 'last_activity', label: 'Last Canvas activity', date: true },
    ],
    sort: { student: 'r.student', ce_number: 'r.ce_number', course: 'r.name', sku: 'r.sku', unit: 'r.unit', status: 'r.state', enrolled: 'r.registered_at',
            ended: 'ended', grade: 'r.grade', amount: 'r.net_amount', reg_source: 'r.reg_source', last_activity: 'r.last_activity_at' },
    defaultSort: 'enrolled',
    defaultDir: 'desc',
    link: { kind: 'person', key: 'user_id' },
  },

  assignments: {
    title: 'Assignments',
    from: `dbo.canvas_assignments a JOIN dbo.canvas_courses c ON c.id = a.context_id AND a.context_type = 'Course'`,
    where: `a.workflow_state <> 'deleted' AND c.workflow_state <> 'deleted'`,
    select: `a.id, c.id AS course_id, a.title, c.name AS course,
             CASE a.workflow_state WHEN 'published' THEN 'Published' WHEN 'unpublished' THEN 'Unpublished' ELSE a.workflow_state END AS status,
             a.points_possible AS points, a.due_at AS due`,
    statusExpr: 'a.workflow_state',
    statuses: [{ value: 'published', label: 'Published' }, { value: 'unpublished', label: 'Unpublished' }],
    search: ['a.title', 'c.name'],
    columns: [
      { key: 'title', label: 'Assignment' },
      { key: 'course', label: 'Course', courseLink: true },
      { key: 'status', label: 'Status', badge: true },
      { key: 'points', label: 'Points', num: true },
      { key: 'due', label: 'Due', date: true },
    ],
    sort: { title: 'a.title', course: 'c.name', status: 'status', points: 'a.points_possible', due: 'a.due_at' },
    defaultSort: 'due',
    defaultDir: 'desc',
    link: { kind: 'assignment', key: 'id' },
  },
};

/* Instructors do not have CampusCE numbers; keep that column for students only. */
TYPES.instructors.columns = TYPES.instructors.columns.filter(c => c.key !== 'ce_number');

export const escapeLike = s =>s.replace(/[\\%_]/g, m => '\\' + m);

/**
 * Career Learning Academy offerings created in CampusCE. The SIS id is the CampusCE SKU:
 * 90x Leadership, 91x Technical Skills, 92x Communication; x0 is the microcertificate, x1 to x6 the short courses
 * and x7 the TTU microcertificate. The middle part is the class: 100 is the first, 101 a second class of the same course.
 * Every 9[0-2]x.<class>.OPEN course is CLA (groupExpr), so a new class counts even before it is listed here.
 */
export const CLA_TRACKS = [
  { key: 'leadership', label: 'Leadership for the Workplace', digit: '0' },
  { key: 'technical', label: 'Technical Skills for the Workplace', digit: '1' },
  { key: 'communication', label: 'Communication for the Workplace', digit: '2' },
];
export const trackOfSku = sis => CLA_TRACKS.find(t => t.digit === String(sis)[1]) || null;

const E = (sis, canvas_id, name) => ({ sis, canvas_id, name, kind: '07'.includes(sis[2]) ? 'Microcertificate' : 'Short course', track: trackOfSku(sis).key });
export const CLA_EXPECTED = [
  E('900.100.OPEN', 1678, 'Leadership for the Workplace (CLAMC-01)'),
  E('901.100.OPEN', 1683, 'Leadership for the Workplace: Putting Your People First'),
  E('902.100.OPEN', 1679, 'Leadership for the Workplace: The Role of Foresight'),
  E('903.100.OPEN', 1680, 'Leadership for the Workplace: The Role of Character'),
  E('904.100.OPEN', 1681, 'Leadership for the Workplace: The Leadership Triangle'),
  E('905.100.OPEN', 1682, 'Leadership for the Workplace: Skilled Collaboration'),
  E('906.100.OPEN', 1684, 'Leadership for the Workplace: Leadership as Service'),
  E('900.101.OPEN', 1727, 'Leadership for the Workplace (CLAMC-02)'),
  E('907.100.OPEN', 1725, 'TTU Leadership for the Workplace (CLAMC-01)'),
  E('910.100.OPEN', 1690, 'Technical Skills for the Workplace: AI (CLAMC-01)'),
  E('911.100.OPEN', 1685, 'Technical Skills for the Workplace: Introduction to AI'),
  E('912.100.OPEN', 1686, 'Technical Skills for the Workplace: AI in the Workplace'),
  E('913.100.OPEN', 1691, 'Technical Skills for the Workplace: Advanced AI in the Workplace'),
  E('914.100.OPEN', 1687, 'Technical Skills for the Workplace: Applications for AI in Business'),
  E('915.100.OPEN', 1692, 'Technical Skills for the Workplace: Advanced AI Applications in Business'),
  E('916.100.OPEN', 1689, 'Technical Skills for the Workplace: Coding With AI'),
  E('917.100.OPEN', 1758, 'TTU Technical Skills for the Workplace: AI (CLAMC-01)'),
  E('920.100.OPEN', 1699, 'Communication for the Workplace (CLAMC-01)'),
  E('921.100.OPEN', 1694, 'Communication for the Workplace: The Big Picture: Good Communication is Good for Business'),
  E('922.100.OPEN', 1693, 'Communication for the Workplace: Workplace writing and what makes it work'),
  E('923.100.OPEN', 1695, 'Communication for the Workplace: Speaking on the job'),
  E('924.100.OPEN', 1696, 'Communication for the Workplace: Communicating with a team'),
  E('925.100.OPEN', 1697, 'Communication for the Workplace: Communicating with clients, customers, and partners'),
  E('926.100.OPEN', 1698, 'Communication for the Workplace: Navigating the tricky parts'),
  E('927.100.OPEN', 1757, 'TTU Communication for the Workplace (CLAMC-01)'),
];

/** Free courses, as confirmed by the program team. Everything else is paid. */
export const CLA_FREE_SKUS = ['901.100.OPEN', '906.100.OPEN', '911.100.OPEN', '921.100.OPEN'];
export const CLA_MC_SKUS = CLA_EXPECTED.filter(e => e.kind === 'Microcertificate').map(e => e.sis);
export const CLA_CAREER_SKUS = []; // no career certificate courses exist yet
