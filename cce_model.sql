-- cce.registrations: one row per CampusCE registration (Registrations_ttu), the table Flumen reads.
-- Rebuilt by sync_campusce.py after every sync (built as cce.registrations_next, then swapped in), so a change here
-- takes effect on the next sync without any migration.
--
--   * Timestamps: CampusCE stores US Pacific wall-clock time; here they are UTC like the Canvas tables,
--     and Flumen shows them in Central time.
--   * state:   Dropped (Dropped, Dropped and Refunded), Completed (has a completion date or a grade),
--              Active (Registered, not finished), and the statuses that are not enrollments
--              (Waitlisted, Not paid, Cancelled, Not registered).
--   * counted: the registration is a real enrollment (Registered, Dropped, Dropped and Refunded).
--              Waitlisted, Registered Not Paid, Cancelled and Not Registered are not counted. Two kinds of CampusCE
--              drop are not real drops either, so they are not counted (as enrollments or as drops):
--                Switched:  the student still has a live (Registered) registration for the same class (same SKU or
--                           title), i.e. they moved section/term or re-registered rather than leaving; or they dropped
--                           a module of a series ("Leadership for the Workplace: Leadership as Service") and are
--                           registered for the whole program in the same unit ("TTU Leadership for the Workplace").
--                Not paid:  a priced registration that was dropped with no payment of any kind on its order
--                           (an abandoned checkout or a non-payment cancellation; the student never started).
--   * extension:  a registration in an extension section (CLA Extensions): it carries a microcertificate extension fee
--              ("CLA ... Microcertificate Extension"), or its title says extension and it carries any extension fee.
--              The production section has its own SKU, so this goes by the fees, not the SKU or title. It buys more time on another registration, so it is not an enrollment:
--              state 'Extension', not counted. Flumen ties the fee to the extended registration (lib/cce.js EXT_FROM).
--   * dropped_before_start: a counted drop made before the class's start date (a cancellation, not a withdrawal).
--   * free:    no tuition and no net amount (grant-funded and no-cost classes).
--   * Canvas:  course by SKU (= Canvas SIS course id), person by CampusCE number (= Canvas SIS user id),
--              enrollment = that person's student enrollment in that course (a live one before a deleted one).
--   * name / sis_source_id / account_desc carry the Canvas course values (or CampusCE's when the course isn't in
--     Canvas) so Flumen's program grouping (groupExpr) works on this table unchanged.
CREATE MATERIALIZED VIEW cce.registrations_next AS
WITH ce_users AS (
  SELECT DISTINCT ON (upper(sis_user_id)) upper(sis_user_id) AS ce, user_id
  FROM dbo.canvas_pseudonyms WHERE sis_user_id ~* '^CE[0-9]+$'
  ORDER BY upper(sis_user_id), (workflow_state = 'deleted'), id
),
canvas_enr AS (
  SELECT DISTINCT ON (user_id, course_id) id, user_id, course_id, workflow_state, created_at, last_activity_at, completed_at
  FROM dbo.canvas_enrollments WHERE type = 'StudentEnrollment'
  ORDER BY user_id, course_id, (workflow_state = 'deleted'), id DESC
),
base AS (
  SELECT r.*, upper(nullif(trim(st.studentid), '')) AS ce,
         coalesce(nullif(trim(r.lmsid), ''), nullif(trim(r.sku), '')) AS sku_n
  FROM cce.registrations_ttu r LEFT JOIN cce.students_ttu st ON st.profileid = r.profileid
),
live AS (
  SELECT DISTINCT profileid, adminunit, sku_n, lower(trim(title)) AS t FROM base WHERE itemstatus = 'Registered'
),
paid_orders AS (SELECT DISTINCT orderid FROM cce.transactions_ttu),
ext_fee AS (
  SELECT registrationid, bool_or(title ~* 'micro-?cert') AS microcert FROM cce.feediscount_ttu
  WHERE discountfeetype = 'Fee' AND (descr ~* 'exten' OR title ~* 'exten') GROUP BY 1
),
src AS (
  SELECT b.*,
    (b.itemstatus IN ('Dropped', 'Dropped and Refunded') AND EXISTS (
       SELECT 1 FROM live l WHERE l.profileid = b.profileid
         AND (l.sku_n = b.sku_n OR (l.t = lower(trim(b.title)) AND l.t <> '')
              OR (l.adminunit = b.adminunit AND strpos(b.title, ':') > 0 AND strpos(l.t, ':') = 0
                  AND length(trim(split_part(b.title, ':', 1))) >= 8
                  AND strpos(l.t, lower(trim(split_part(b.title, ':', 1)))) > 0)))) AS switched,
    (b.itemstatus IN ('Dropped', 'Dropped and Refunded') AND coalesce(b.netamount, 0) > 0
       AND NOT EXISTS (SELECT 1 FROM paid_orders po WHERE po.orderid = b.orderid)) AS never_paid,
    EXISTS (SELECT 1 FROM ext_fee x WHERE x.registrationid = b.orderdetailid AND (x.microcert OR b.title ~* 'extension')) AS extension
  FROM base b
)
SELECT
  r.orderdetailid::bigint AS id,
  r.orderid AS order_id, r.ordernumber AS order_number, r.classid AS class_id, r.profileid AS profile_id,
  r.ce AS ce_number,
  coalesce(r.ce, 'P' || r.profileid) AS student_key,
  nullif(trim(concat_ws(' ', nullif(trim(r.firstname), ''), nullif(trim(r.lastname), ''))), '') AS student,
  r.itemstatus AS status,
  CASE
    WHEN r.extension THEN 'Extension'
    WHEN r.switched THEN 'Switched'
    WHEN r.never_paid THEN 'Not paid'
    WHEN r.itemstatus IN ('Dropped', 'Dropped and Refunded') THEN 'Dropped'
    WHEN r.itemstatus = 'Registered' AND (r.completiondate IS NOT NULL OR nullif(trim(r.grade), '') IS NOT NULL) THEN 'Completed'
    WHEN r.itemstatus = 'Registered' THEN 'Active'
    WHEN r.itemstatus = 'WaitListed' THEN 'Waitlisted'
    WHEN r.itemstatus = 'Registered Not Paid' THEN 'Not paid'
    ELSE coalesce(r.itemstatus, 'Unknown')
  END AS state,
  (r.itemstatus IN ('Registered', 'Dropped', 'Dropped and Refunded') AND NOT r.switched AND NOT r.never_paid AND NOT r.extension) AS counted,
  r.switched, r.never_paid, r.extension,
  (r.itemstatus IN ('Dropped', 'Dropped and Refunded') AND NOT r.switched AND NOT r.never_paid AND NOT r.extension AND r.startdate IS NOT NULL
     AND coalesce(r.dropdate, r.modifieddate)::date < r.startdate::date) AS dropped_before_start,
  (coalesce(r.tuition, 0) = 0 AND coalesce(r.netamount, 0) = 0) AS free,
  r.itemstatus = 'Dropped and Refunded' AS refunded,
  r.classstatus AS class_status, r.orderstatus AS order_status,
  r.adminunit AS unit, r.term, r.fiscalyear AS fiscal_year,
  r.title, r.sku_n AS sku,
  ((r.orderdate      AT TIME ZONE 'America/Los_Angeles') AT TIME ZONE 'UTC') AS registered_at,
  ((r.enrollmentdate AT TIME ZONE 'America/Los_Angeles') AT TIME ZONE 'UTC') AS enrolled_at,
  ((r.dropdate       AT TIME ZONE 'America/Los_Angeles') AT TIME ZONE 'UTC') AS dropped_at_raw,
  CASE WHEN r.itemstatus IN ('Dropped', 'Dropped and Refunded')
       THEN ((coalesce(r.dropdate, r.modifieddate) AT TIME ZONE 'America/Los_Angeles') AT TIME ZONE 'UTC') END AS dropped_at,
  ((r.completiondate AT TIME ZONE 'America/Los_Angeles') AT TIME ZONE 'UTC') AS completed_at,
  ((r.modifieddate   AT TIME ZONE 'America/Los_Angeles') AT TIME ZONE 'UTC') AS modified_at,
  r.startdate::date AS start_date, r.enddate::date AS end_date,
  ((r.lastaccessed   AT TIME ZONE 'America/Los_Angeles') AT TIME ZONE 'UTC') AS last_accessed,
  ((r.accessenddate  AT TIME ZONE 'America/Los_Angeles') AT TIME ZONE 'UTC') AS access_end_at,
  sec.accessdays AS access_days,
  r.modifiedby AS changed_by,
  nullif(trim(r.grade), '') AS grade,
  r.tuition, r.itemamount AS item_amount, r.netamount AS net_amount, r.ceu, r.contacthour AS contact_hours,
  o.registrationsource AS reg_source,
  o.balancedue AS order_balance, o.totalpaid AS order_paid, o.orderstatus AS order_state,
  r.marketingcode AS marketing_code,
  -- Canvas link
  c.id AS course_id,
  coalesce(c.name, r.title) AS name,
  coalesce(c.sis_source_id, r.sku_n) AS sis_source_id,
  c.account_desc,
  cu.user_id AS canvas_user_id,
  ce.id AS canvas_enrollment_id,
  ce.workflow_state AS canvas_state,
  ce.created_at AS canvas_enrolled_at,
  ce.last_activity_at
FROM src r
LEFT JOIN cce.orders_ttu o ON o.orderid = r.orderid
LEFT JOIN cce.sections_ttu sec ON sec.classid = r.classid
LEFT JOIN dbo.canvas_courses c ON c.sis_source_id = r.sku_n AND r.sku_n IS NOT NULL
LEFT JOIN ce_users cu ON cu.ce = r.ce
LEFT JOIN canvas_enr ce ON ce.user_id = cu.user_id AND ce.course_id = c.id;

CREATE UNIQUE INDEX ON cce.registrations_next (id);
CREATE INDEX ON cce.registrations_next (registered_at);
CREATE INDEX ON cce.registrations_next (dropped_at);
CREATE INDEX ON cce.registrations_next (course_id);
CREATE INDEX ON cce.registrations_next (student_key);
