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
--              Waitlisted, Registered Not Paid, Cancelled and Not Registered are not counted.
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
src AS (
  SELECT r.*, upper(nullif(trim(st.studentid), '')) AS ce,
         coalesce(nullif(trim(r.lmsid), ''), nullif(trim(r.sku), '')) AS sku_n
  FROM cce.registrations_ttu r LEFT JOIN cce.students_ttu st ON st.profileid = r.profileid
)
SELECT
  r.orderdetailid::bigint AS id,
  r.orderid AS order_id, r.ordernumber AS order_number, r.classid AS class_id, r.profileid AS profile_id,
  r.ce AS ce_number,
  coalesce(r.ce, 'P' || r.profileid) AS student_key,
  nullif(trim(concat_ws(' ', nullif(trim(r.firstname), ''), nullif(trim(r.lastname), ''))), '') AS student,
  r.itemstatus AS status,
  CASE
    WHEN r.itemstatus IN ('Dropped', 'Dropped and Refunded') THEN 'Dropped'
    WHEN r.itemstatus = 'Registered' AND (r.completiondate IS NOT NULL OR nullif(trim(r.grade), '') IS NOT NULL) THEN 'Completed'
    WHEN r.itemstatus = 'Registered' THEN 'Active'
    WHEN r.itemstatus = 'WaitListed' THEN 'Waitlisted'
    WHEN r.itemstatus = 'Registered Not Paid' THEN 'Not paid'
    ELSE coalesce(r.itemstatus, 'Unknown')
  END AS state,
  r.itemstatus IN ('Registered', 'Dropped', 'Dropped and Refunded') AS counted,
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
