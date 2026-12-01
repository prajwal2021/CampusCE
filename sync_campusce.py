"""
Keeps the cce schema in CampusCE_ADS_DB in step with CampusCE's own registration database
(conduit.corp.campusce.com, database Reporting): every *_ttu reporting view, every few minutes.

Runs on 0003 inside the campusce-etl container (ODBC Driver 18 + psycopg2), started by cron through
scripts/sync_campusce.sh. CampusCE is reachable from 0003 directly, so this needs neither the laptop nor the VPN.

  - Read-only on CampusCE's side: SELECT from the views, ApplicationIntent=ReadOnly.
  - Each view is a full snapshot merged with loader.load_table (upsert by key, or replace when anything changed),
    one transaction per view, so Flumen always sees a complete table.
  - Sensitive personal columns never leave CampusCE's server (DENY below): dates of birth, PINs, SSN flags,
    tax ids, card authorisation codes, street addresses, phone numbers, email addresses, demographics, free-text notes.
  - A column CampusCE's server can't return (some views read through a linked server that occasionally sends bad
    data) is skipped and logged rather than failing the view.
  - Timestamps are stored as CampusCE keeps them (US Pacific, no time zone); Flumen converts them.
  - etl.sync_state holds one row per view: when it last synced, rows, what changed, and the last error.

Environment: CAMPUSCE_DB_SERVER / _PORT / _NAME / _USER / _PASSWORD and POSTGRES_USER / _PASSWORD / _DB.
"""
import datetime as dt
import decimal
import io
import os
import re
import sys
import time

import pyodbc

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from loader import connect, ensure_state_tables, load_table, log  # noqa: E402

SCHEMA = 'cce'
DENY = re.compile(
    r'^(DOB|Pin|Student SSN|TaxID|AuthCode|TransID|refNumber|Ethnicity|Race|Gender|LegalSex|Pronouns|SSOAuth|UserName|'
    r'Notes|OrderNote|InternalComment)$|(Address[0-9]?|Phone|Mobile|Fax|E-?mail[0-9]?)$', re.I)
# Columns of a particular view never copied: who created / changed an order is the student's own login
# (often an email address) when they bought online.
DENY_VIEW = {'Orders_ttu': {'CreatedBy', 'ModifiedBy'}}
# Keys are checked for uniqueness every run; a view without a usable key is replaced whenever anything changed.
KEYS = {
    'Registrations_ttu': 'OrderDetailID', 'Students_ttu': 'ProfileID', 'Sections_ttu': 'ClassID', 'Orders_ttu': 'OrderID',
    'Transactions_ttu': 'PaymentID', 'Terms_ttu': 'TermID', 'Instructors_ttu': 'ProfileID',
    'InstructorClass_ttu': 'InstructorClassID', 'Sessions_ttu': 'SessionID', 'OrgInfo_ttu': 'OrganizationID',
    'AdminUsers_ttu': 'ProfileID',
}
PG_TYPES = {
    'int': 'integer', 'bigint': 'bigint', 'smallint': 'smallint', 'tinyint': 'smallint', 'bit': 'boolean',
    'money': 'numeric(19,4)', 'smallmoney': 'numeric(10,4)', 'float': 'double precision', 'real': 'real',
    'date': 'date', 'datetime': 'timestamp(3)', 'smalldatetime': 'timestamp(3)', 'datetime2': 'timestamp(3)',
}


def pg_type(t, precision, scale):
    if t in ('decimal', 'numeric'):
        return f'numeric({precision},{scale})'
    return PG_TYPES.get(t, 'text')


def safe_name(n):
    """'Opt Out Email' -> Opt_Out_Email, '7:00AM' -> c_7_00AM, 'W-9' -> W_9 (lower-cased by the loader)."""
    s = re.sub(r'[^A-Za-z0-9]+', '_', n).strip('_')
    return f'c_{s}' if re.match(r'[0-9]', s) else s


def mssql():
    e = os.environ
    return pyodbc.connect(
        'DRIVER={ODBC Driver 18 for SQL Server};'
        f"SERVER={e['CAMPUSCE_DB_SERVER']},{e.get('CAMPUSCE_DB_PORT') or 1433};DATABASE={e['CAMPUSCE_DB_NAME']};"
        f"UID={e['CAMPUSCE_DB_USER']};PWD={{{e['CAMPUSCE_DB_PASSWORD'].replace('}', '}}')}}};"
        'Encrypt=yes;TrustServerCertificate=yes;ApplicationIntent=ReadOnly;APP=ttu-flumen-sync;',
        timeout=20, readonly=True)


def cell(v):
    """One CSV field in the loader's COPY format: NULL is an unquoted empty field."""
    if v is None:
        return None
    if isinstance(v, bool):
        return 't' if v else 'f'
    if isinstance(v, (dt.datetime, dt.date)):
        return v.isoformat(sep=' ') if isinstance(v, dt.datetime) else v.isoformat()
    if isinstance(v, (int, float, decimal.Decimal)):
        return str(v)
    return str(v).replace('\x00', '')


def fetch(src, view, cols):
    """All rows of one view as CSV text, skipping columns the server can't return. Returns (csv, cols, skipped)."""
    skipped = []
    for _ in range(6):
        try:
            cur = src.cursor()
            cur.execute('SELECT ' + ', '.join(f'[{c["source"]}]' for c in cols) + f' FROM dbo.[{view}]')
            buf = io.StringIO()
            n = 0
            for row in cur:
                fields = [cell(v) for v in row]
                # strings always quoted (so '' stays an empty string), NULL as an unquoted empty field
                buf.write(','.join('' if f is None else '"' + f.replace('"', '""') + '"' for f in fields) + '\n')
                n += 1
            cur.close()
            buf.seek(0)
            return buf, n, cols, skipped
        except pyodbc.Error as exc:
            m = re.search(r"for column '[^']*\.\[?([^\].']+)\]?'", str(exc))
            bad = m and m.group(1)
            if not bad or not any(c['source'] == bad for c in cols):
                raise
            cols = [c for c in cols if c['source'] != bad]
            skipped.append(bad)
    raise RuntimeError(f'{view}: too many unreadable columns ({", ".join(skipped)})')


def prepare_target(pg, view, cols, pk):
    """Keep the cce copy shaped like the snapshot: drop columns no longer pulled (so a column added to DENY is
    removed from the copy too), and rebuild the table if its key changed. Every view is fully reloaded anyway."""
    t = view.lower()
    with pg.cursor() as c:
        c.execute('SELECT column_name FROM information_schema.columns WHERE table_schema = %s AND table_name = %s',
                  (SCHEMA, t))
        existing = [r[0] for r in c.fetchall()]
        if not existing:
            return
        c.execute("""SELECT coalesce(array_agg(a.attname::text ORDER BY a.attname), '{}') FROM pg_index i
                     JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
                     WHERE i.indrelid = %s::regclass AND i.indisprimary""", (f'{SCHEMA}.{t}',))
        if sorted(c.fetchone()[0]) != sorted(p.lower() for p in pk):
            c.execute(f'DROP TABLE {SCHEMA}."{t}" CASCADE')   # cascade: cce.registrations is rebuilt after the sync
            log(f'{view}: key changed, table rebuilt')
            return
        keep = {x['name'].lower() for x in cols}
        for col in existing:
            if col not in keep:
                c.execute(f'ALTER TABLE {SCHEMA}."{t}" DROP COLUMN "{col}" CASCADE')
                log(f'{view}: dropped column {col} (no longer pulled)')


def build_model(pg):
    """Rebuild cce.registrations (the table Flumen reads) from cce_model.sql, in one short transaction."""
    with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'cce_model.sql'), encoding='utf-8') as fh:
        model = fh.read()
    with pg.cursor() as c:
        c.execute('SET LOCAL lock_timeout = 30000')
        c.execute(f'DROP MATERIALIZED VIEW IF EXISTS {SCHEMA}.registrations_next')
        c.execute(f'DROP MATERIALIZED VIEW IF EXISTS {SCHEMA}.registrations')
        c.execute(model)
        c.execute(f'ALTER MATERIALIZED VIEW {SCHEMA}.registrations_next RENAME TO registrations')
        # Flumen may connect as a read-only role
        c.execute("SELECT string_agg(quote_ident(rolname), ', ') FROM pg_roles WHERE rolname = ANY(%s)",
                  ([r for r in os.environ.get('CCE_READERS', '').split(',') if r],))
        readers = c.fetchone()[0]
        if readers:
            c.execute(f'GRANT USAGE ON SCHEMA {SCHEMA} TO {readers}')
            c.execute(f'GRANT SELECT ON ALL TABLES IN SCHEMA {SCHEMA} TO {readers}')
    pg.commit()


def main():
    started = time.time()
    src = mssql()
    cur = src.cursor()
    cur.execute("""
        SELECT v.name, c.name, ty.name, c.precision, c.scale
        FROM sys.views v JOIN sys.schemas s ON s.schema_id = v.schema_id AND s.name = 'dbo'
        JOIN sys.columns c ON c.object_id = v.object_id JOIN sys.types ty ON ty.user_type_id = c.system_type_id
        ORDER BY v.name, c.column_id""")
    views = {}
    for view, col, typ, prec, scale in cur.fetchall():
        views.setdefault(view, [])
        if not DENY.search(col) and col not in DENY_VIEW.get(view, ()):
            views[view].append({'name': safe_name(col), 'source': col, 'type': typ,
                                'pgtype': pg_type(typ, prec, scale), 'nullable': True})
    cur.close()

    pg = connect()
    ensure_state_tables(pg)
    with pg, pg.cursor() as c:
        c.execute("""CREATE TABLE IF NOT EXISTS etl.sync_state (
            source text NOT NULL, table_name text NOT NULL, synced_at timestamptz, rows bigint,
            changed_rows bigint, deleted_rows bigint, skipped_columns text, error text, error_at timestamptz,
            PRIMARY KEY (source, table_name))""")

    total = changed_total = 0
    failures = []
    for view, cols in views.items():
        try:
            buf, n, cols, skipped = fetch(src, view, cols)
            pk = []
            key = KEYS.get(view)
            if key and any(c['source'] == key for c in cols):
                k = src.cursor()
                k.execute(f'SELECT COUNT(*) - COUNT(DISTINCT [{key}]) + SUM(CASE WHEN [{key}] IS NULL THEN 1 ELSE 0 END) FROM dbo.[{view}]')
                bad = k.fetchone()[0]
                k.close()
                if not bad:
                    pk = [safe_name(key)]
            schema_json = {'table': view, 'target_schema': SCHEMA, 'pk': pk, 'columns': cols}
            prepare_target(pg, view, cols, pk)
            rows, changed, deleted = load_table(pg, schema_json, n, [buf])
            with pg.cursor() as c:
                c.execute("""INSERT INTO etl.sync_state (source, table_name, synced_at, rows, changed_rows, deleted_rows, skipped_columns, error)
                             VALUES ('campusce', %s, now(), %s, %s, %s, %s, NULL)
                             ON CONFLICT (source, table_name) DO UPDATE SET synced_at = now(), rows = EXCLUDED.rows,
                               changed_rows = EXCLUDED.changed_rows, deleted_rows = EXCLUDED.deleted_rows,
                               skipped_columns = EXCLUDED.skipped_columns, error = NULL""",
                          (view.lower(), rows, changed, deleted, ', '.join(skipped) or None))
            pg.commit()
            total += rows
            changed_total += changed + deleted
            if changed or deleted or skipped:
                log(f'{view}: {rows} rows, {changed} changed, {deleted} deleted'
                    + (f', skipped unreadable {", ".join(skipped)}' if skipped else ''))
        except Exception as exc:  # one view failing must not stop the others
            pg.rollback()
            failures.append(view)
            log(f'FAILED {view}: {exc}')
            with pg, pg.cursor() as c:
                c.execute("""INSERT INTO etl.sync_state (source, table_name, error, error_at) VALUES ('campusce', %s, %s, now())
                             ON CONFLICT (source, table_name) DO UPDATE SET error = EXCLUDED.error, error_at = now()""",
                          (view.lower(), str(exc)[:500]))
            try:
                src.close()
            except Exception:
                pass
            src = mssql()
    src.close()
    try:
        build_model(pg)
    except Exception as exc:
        pg.rollback()
        failures.append('cce.registrations')
        log(f'FAILED to rebuild cce.registrations: {exc}')
    pg.close()
    log(f'sync done in {time.time() - started:.0f}s: {len(views)} views, {total} rows, {changed_total} row changes'
        + (f'; FAILED {", ".join(failures)}' if failures else ''))
    sys.exit(1 if failures else 0)


if __name__ == '__main__':
    main()
