# CampusCE

Pipeline that copies the ELEARNING_CampusCE database from the ADS SQL Server into a PostgreSQL
database (CampusCE_ADS_DB) on tosmonline0003.

- pull.ps1: runs on the laptop (off VPN). Reads ADS in throttled batches and writes gzipped CSV files.
  Resumes from the last finished batch if it fails. Read-only against ADS. Only the canvas_* tables are pulled
  (Canvas coursework: enrollments, submissions, scores, assignments, quizzes). The legacy Blackboard BB_* tables,
  bb_courses_debug and sysdiagrams are skipped (-SkipPattern); their last copies on 0003 are left as they are.
  Registrations, drops, completions and payments come from the CampusCE server instead (sync_campusce.py).
- push.ps1: runs on the laptop (on VPN). Copies finished runs to 0003, updates the server's clone of this repo
  and runs loader.py in the campusce-etl container.
- loader.py: merges each table into Postgres, one transaction per table. Tables with a primary key are upserted
  and rows missing from the snapshot are deleted. Tables without a key are replaced only if their content changed.
- install-tasks.ps1: registers two hourly Windows scheduled tasks. The pull only does work when 8 hours have passed
  since the last finished run and ADS is reachable; the push only does work when a finished run is waiting and 0003
  is reachable. Because ADS needs the VPN off and 0003 needs it on, each task simply waits for its turn.

On 0003 the Postgres container (campusce-pg) listens on 127.0.0.1:5433. Data is in schema dbo with lower-case
table names; load history is in etl.run_table.

## CampusCE registration data (source of truth)

CampusCE's own database (conduit.corp.campusce.com, database Reporting, read-only SQL login) holds registrations,
students, sections, orders and payments. It is the source of truth for enrollments, drops and money; Canvas (ADS)
still supplies course activity, assignments and scores.

- sync_campusce.py: runs on 0003 inside the campusce-etl container, started every 5 minutes by cron through
  sync_campusce.sh (`*/5 * * * * $HOME/campusce_pipeline/repo/sync_campusce.sh`). Copies every `*_ttu` view into
  schema cce with loader.load_table. Sensitive personal columns (dates of birth, PINs, SSN flags, tax ids, card codes,
  addresses, phone numbers, emails, usernames, demographics, notes) are never copied. Needs neither the laptop nor
  the VPN. State per view is in etl.sync_state; logs in ~/campusce_pipeline/logs.
- cce_model.sql: builds cce.registrations, one row per registration with a clean state, UTC timestamps and its
  Canvas course, person and enrollment. Rebuilt after every sync; Flumen reads it.
- Credentials: campusce_db.env (git-ignored) on the laptop, ~/campusce_pipeline/secrets/campusce_db.env on 0003.

The staging folder, logs and credentials are not tracked.
