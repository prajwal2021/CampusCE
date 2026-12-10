import { NextResponse } from 'next/server';
import { q } from '@/lib/db';
import { TYPES, GROUPS, groupExpr, scopeCond, escapeLike } from '@/lib/portal';
import { notTest, includeTests } from '@/lib/exclusions';
import { CCE_TYPES } from '@/lib/cce-lists';

export const dynamic = 'force-dynamic';

export async function GET(request) {
  try {
    const sp = new URL(request.url).searchParams;
    const type = sp.get('type');
    const def = TYPES[type] || CCE_TYPES[type];
    if (!def) return NextResponse.json({ error: 'Unknown list' }, { status: 404 });

    const offset = Math.max(0, parseInt(sp.get('offset') || '0') || 0);
    const cap = sp.get('export') === '1' ? 5000 : 100;
    const limit = Math.min(cap,Math.max(1, parseInt(sp.get('limit') || '50') || 50));
    const search = (sp.get('q') || '').trim().slice(0, 80);
    const status = sp.get('status') || '';
    const sortKey = def.sort[sp.get('sort')] ? sp.get('sort') : def.defaultSort;
    const dir = (sp.get('dir') || def.defaultDir || 'asc').toLowerCase() === 'desc' ? 'DESC' : 'ASC';

    const group = GROUPS[sp.get('group')] ? sp.get('group') : null;
    const scope = sp.get('scope') === 'all' ? 'all' : 'ce';
    const from = typeof def.from === 'function' ? def.from(group, scope) : def.from;

    const params = [];
    const where = [def.where];
    if (def.testAlias && !includeTests(sp)) where.push(notTest(def.testAlias));
    if (def.testCond && !includeTests(sp)) where.push(def.testCond());
    if (group && typeof def.from !== 'function') where.push(`${groupExpr(def.groupAlias || 'c')} = '${group}'`);
    if (!def.noScope && scopeCond(scope) && typeof def.from !== 'function') where.push(scopeCond(scope));
    const iso = v => (/^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : null);
    if (def.dateCol && iso(sp.get('from'))) { params.push(iso(sp.get('from'))); where.push(`${def.dateCol} >= $${params.length}::date`); }
    if (def.dateCol && iso(sp.get('to'))) { params.push(iso(sp.get('to'))); where.push(`${def.dateCol} < $${params.length}::date + 1`); }
    const course = parseInt(sp.get('course'));
    if (def.courseCol && Number.isSafeInteger(course)) { params.push(course); where.push(`${def.courseCol} = $${params.length}`); }
    if (search) {
      params.push(`%${escapeLike(search)}%`);
      where.push('(' + def.search.map(c => `${c} ILIKE $${params.length}`).join(' OR ') + ')');
    }
    // offering type (Microcertificate, Short course...) on lists that define one; `type` already names the list
    const kind = sp.get('kind');
    if (kind && def.kinds?.includes(kind)) { params.push(kind); where.push(`${def.kindExpr} = $${params.length}`); }
    if (status && def.statuses.some(s => s.value === status)) {
      params.push(status);
      where.push(`${def.statusExpr} = $${params.length}`);
    }
    params.push(limit, offset);

    const sql = `SELECT ${def.select}, count(*) OVER() AS _total
                 FROM ${from}
                 WHERE ${where.join(' AND ')}
                 ORDER BY ${def.sort[sortKey]} ${dir} NULLS LAST, 1
                 LIMIT $${params.length - 1} OFFSET $${params.length}`;
    const res = await q(sql, params);

    return NextResponse.json({
      type,
      title: def.title,
      // filtered to a program, a person's course counts cover only that program (their own page lists every course)
      columns: group && typeof def.from === 'function'
        ? def.columns.map(c => (c.key === 'courses' || c.key === 'active_courses'
          ? { ...c, label: `${c.label.replace(/^./, x => x.toUpperCase())} in ${GROUPS[group].short}` } : c))
        : def.columns,
      statuses: def.statuses,
      link: def.link || null,
      group: group ? { key: group, label: GROUPS[group].label } : null,
      scope,
      sort: sortKey,
      dir: dir.toLowerCase(),
      total: res.rows.length ? parseInt(res.rows[0]._total) : 0,
      rows: res.rows.map(({ _total, ...r }) => r),
    });
  } catch (err) {
    console.error('[flumen] list', err.message);
    return NextResponse.json({ error: 'Could not load this list right now.' }, { status: 500 });
  }
}
