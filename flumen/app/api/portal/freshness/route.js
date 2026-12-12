import { NextResponse } from 'next/server';
import { q } from '@/lib/db';

export const dynamic = 'force-dynamic';

/**
 * GET /api/portal/freshness
 * When each source was last refreshed: CampusCE registrations (sync_campusce.py on 0003, every 5 minutes) and the
 * Canvas tables (the latest ADS run loaded by loader.py), plus the latest CampusCE sync error, if any.
 */
export async function GET() {
  try {
    const r = await q(`SELECT
        (SELECT max(synced_at) FROM etl.sync_state WHERE source = 'campusce' AND table_name = 'registrations_ttu') AS campusce,
        (SELECT max(finished_at) FROM etl.run_table) AS canvas,
        (SELECT count(*)::int FROM etl.sync_state WHERE source = 'campusce' AND error IS NOT NULL
           AND error_at > coalesce(synced_at, '-infinity')) AS campusce_errors,
        now() AS server_now`);
    return NextResponse.json(r.rows[0], { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    console.error('[flumen] freshness', err.message);
    return NextResponse.json({ error: 'Could not read the refresh times right now.' }, { status: 500 });
  }
}
