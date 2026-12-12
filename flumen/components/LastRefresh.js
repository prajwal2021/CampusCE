'use client';

import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import clsx from 'clsx';
import { get } from '@/lib/api';
import { fmtDateTime } from '@/components/portal';

const MIN = 60_000;
// CampusCE syncs every 5 minutes; Canvas comes from the ADS pull (roughly every 8 hours when the laptop runs it)
const CAMPUSCE_STALE = 30 * MIN;
const CANVAS_STALE = 36 * 60 * MIN;

const ago = (iso, now) => {
  if (!iso) return 'never';
  const m = Math.max(0, Math.round((now - new Date(iso).getTime()) / MIN));
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} hour${h === 1 ? '' : 's'} ago`;
  return `${Math.round(h / 24)} days ago`;
};

/**
 * "Last refresh" stamp for the top bar: when CampusCE data last synced, with Canvas (ADS) in the tooltip and,
 * on wide screens, next to it. Re-checks every minute; a source that is late is shown in amber.
 */
export default function LastRefresh() {
  const [d, setD] = useState(null);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    let live = true;
    const load = () => get('/portal/freshness').then(x => live && setD(x)).catch(() => {});
    load();
    const t = setInterval(() => { load(); setNow(Date.now()); }, MIN);
    return () => { live = false; clearInterval(t); };
  }, []);

  if (!d) return null;
  const cceLate = !d.campusce || now - new Date(d.campusce).getTime() > CAMPUSCE_STALE || d.campusce_errors > 0;
  const canvasLate = !d.canvas || now - new Date(d.canvas).getTime() > CANVAS_STALE;
  const title = [
    `CampusCE registrations, enrollments, drops and payments: last synced ${d.campusce ? `${fmtDateTime(d.campusce)} CST (${ago(d.campusce, now)})` : 'never'}. Syncs every 5 minutes.`,
    d.campusce_errors ? `${d.campusce_errors} CampusCE view${d.campusce_errors === 1 ? '' : 's'} failed on the latest sync.` : null,
    `Canvas coursework, grades and activity: last loaded ${d.canvas ? `${fmtDateTime(d.canvas)} CST (${ago(d.canvas, now)})` : 'never'} from ADS.`,
  ].filter(Boolean).join('\n');

  return (
    <div className="flex items-center gap-2 text-xs text-zinc-500 whitespace-nowrap" title={title} aria-label={title.replace(/\n/g, ' ')}>
      <RefreshCw className={clsx('w-3.5 h-3.5', cceLate ? 'text-amber-500' : 'text-emerald-500')} />
      <span>
        <span className="hidden md:inline">Last refresh </span>
        <span className={clsx('font-medium', cceLate ? 'text-amber-500' : 'text-zinc-300')}>{d.campusce ? `${fmtDateTime(d.campusce)} CST` : '—'}</span>
        <span className="hidden 2xl:inline"> · Canvas <span className={clsx('font-medium', canvasLate ? 'text-amber-500' : 'text-zinc-300')}>{d.canvas ? fmtDateTime(d.canvas) : '—'}</span></span>
      </span>
    </div>
  );
}
