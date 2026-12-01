import { NextResponse } from 'next/server';
import { q } from '@/lib/db';
import { CLA_EXPECTED, CLA_FREE_SKUS, CLA_MC_SKUS, CLA_CAREER_SKUS, CLA_TRACKS, trackOfSku } from '@/lib/portal';
import { notTestReg } from '@/lib/exclusions';
import { utc } from '@/lib/cce';

export const dynamic = 'force-dynamic';

// A person is a CampusCE student (student_key); user_id is their Canvas login when they have one (for links).
const uniq = list => [...new Map(list.map(r => [r.key, r])).values()];
const people = list => uniq(list).map(r => ({ key: r.key, user_id: r.user_id, name: r.name || r.key })).sort((a, b) => a.name.localeCompare(b.name)).slice(0, 300);

/**
 * Career Learning Academy reporting, from CampusCE registrations of the announced offerings (cce.registrations):
 * sign-ups, completions, drops and payments. RFIs live in Smartsheet and are returned unavailable.
 */
export async function GET(request, { params }) {
  try {
    if (params.key !== 'cla') return NextResponse.json({ error: 'Reporting is not set up for this program' }, { status: 404 });

    const skus = CLA_EXPECTED.map(e => e.sis);
    const [res, pays] = await Promise.all([
      q(`SELECT r.id, r.student_key AS key, r.canvas_user_id AS user_id, r.student AS name, r.state, r.counted,
                r.registered_at AS created_at, r.modified_at AS updated_at, r.completed_at, r.access_end_at AS end_at,
                r.sku AS sis, r.order_id, r.order_balance::float AS balance, r.net_amount::float AS amount
         FROM cce.registrations r
         WHERE r.sku = ANY($1) AND (r.counted OR r.state = 'Not paid') AND ${notTestReg('r')}`, [skus]),
      // payments on orders that hold a CLA registration
      q(`SELECT t.orderid AS order_id, t.amount::float AS amount, ${utc('coalesce(t.paiddate, t.createddate)')} AS at
         FROM cce.transactions_ttu t
         WHERE t.paystatus = 'Paid' AND t.paytype <> 'Waived'
           AND EXISTS (SELECT 1 FROM cce.registrations r WHERE r.order_id = t.orderid AND r.sku = ANY($1) AND ${notTestReg('r')})`, [skus]),
    ]);

    const now = Date.now();
    const all = res.rows.map(r => {
      const free = CLA_FREE_SKUS.includes(r.sis);
      const mc = CLA_MC_SKUS.includes(r.sis);
      const career = CLA_CAREER_SKUS.includes(r.sis);
      return {
        ...r, free, mc, career, short: !free && !mc && !career,
        done: r.state === 'Completed',
        dropped: r.state === 'Dropped',
        doneAt: new Date(r.completed_at || r.updated_at).getTime(),
      };
    });
    const rows = all.filter(r => r.counted);          // enrollments: registered or dropped
    const notPaidYet = all.filter(r => r.state === 'Not paid');

    const free = rows.filter(r => r.free);
    const freeDone = free.filter(r => r.done);
    const convertedTo = pred => freeDone.filter(f =>
      rows.some(o => o.key === f.key && !o.free && !o.dropped && pred(o) && new Date(o.created_at).getTime() >= f.doneAt));

    const timedOut = hasEndDates ? rows.filter(r => !r.done && r.end_at && new Date(r.end_at).getTime() < now) : [];
    const drops = rows.filter(r => r.dropped);

    /* ---- free vs paid layer ---- */
    const shortOf = t => CLA_EXPECTED.filter(e => e.track === t.key && e.kind === 'Short course').map(e => e.sis);
    const live = rows.filter(r => !r.dropped);
    const byUser = new Map();
    for (const r of live) {
      if (!byUser.has(r.key)) byUser.set(r.key, { key: r.key, user_id: r.user_id, name: r.name || r.key, rows: [] });
      byUser.get(r.key).rows.push(r);
    }
    const learners = [...byUser.values()].map(u => {
      const f = u.rows.find(r => r.free);
      const paid = u.rows.filter(r => !r.free);
      const mcRow = u.rows.find(r => r.mc);
      const firstFree = u.rows.filter(r => r.free).sort((a, b) => new Date(a.created_at) - new Date(b.created_at))[0];
      const paidAfterFree = firstFree ? paid.filter(p => new Date(p.created_at).getTime() >= new Date(firstFree.created_at).getTime()) : [];
      const done = {};
      for (const t of CLA_TRACKS) {
        const six = shortOf(t);
        done[t.key] = six.filter(s => u.rows.some(r => r.sis === s && r.done)).length;
      }
      return {
        key: u.key, user_id: u.user_id, name: u.name,
        free: f ? (u.rows.some(r => r.free && r.done) ? 'Completed' : 'Enrolled') : 'No',
        paid_enrolled: paid.length,
        paid_completed: paid.filter(p => p.done).length,
        done,
        microcert: mcRow ? (u.rows.some(r => r.mc && r.done) ? 'Completed' : 'Enrolled') : 'No',
        took_free_then_paid: !!f && paidAfterFree.length > 0,
        free_only: !!f && paid.length === 0,
        paid_no_free: !f && paid.length > 0,
        all_six: Object.fromEntries(CLA_TRACKS.map(t => [t.key, shortOf(t).length > 0 && done[t.key] === shortOf(t).length])),
        // per track: free course taken, and any paid course in the same track
        track: Object.fromEntries(CLA_TRACKS.map(t => {
          const inT = u.rows.filter(r => trackOfSku(r.sis)?.key === t.key);
          const tf = inT.some(r => r.free);
          const tp = inT.some(r => !r.free);
          return [t.key, { free: tf, paid: tp }];
        })),
      };
    }).sort((a, b) => a.name.localeCompare(b.name));

    const seg = (key, label, note, pred) => {
      const list = learners.filter(pred);
      return { key, label, note, count: list.length, people: list.map(l => ({ key: l.key, user_id: l.user_id, name: l.name })).slice(0, 300) };
    };
    const segments = [
      seg('free_only', 'Free course only', 'Enrolled in the free course and in no paid course.', l => l.free_only),
      seg('free_then_paid', 'Free course, then a paid course', 'Enrolled in the free course, then enrolled in at least one paid course.', l => l.took_free_then_paid),
      seg('paid_no_free', 'Paid course without the free course', 'Went straight to a paid course.', l => l.paid_no_free),
      ...CLA_TRACKS.map(t => seg(`all_six_${t.key}`, `Completed all 6 ${t.label.split(' for ')[0]} short courses`, `Concluded all six ${t.label} short courses.`, l => l.all_six[t.key])),
    ];
    const trackStats = CLA_TRACKS.map(t => {
      const ls = learners.filter(l => l.track[t.key].free || l.track[t.key].paid);
      const freeL = learners.filter(l => l.track[t.key].free);
      return {
        key: t.key, label: t.label,
        learners: ls.length,
        free_learners: freeL.length,
        free_then_paid: freeL.filter(l => l.track[t.key].paid).length,
        free_only: freeL.filter(l => !l.track[t.key].paid).length,
        paid_no_free: ls.filter(l => !l.track[t.key].free).length,
        completed_all_six: learners.filter(l => l.all_six[t.key]).length,
      };
    });

    const courseStats = CLA_EXPECTED.map(e => {
      const rs = rows.filter(r => r.sis === e.sis);
      const liveRs = rs.filter(r => !r.dropped);
      return {
        sis: e.sis, name: e.name, kind: e.kind, track: e.track,
        pricing: CLA_FREE_SKUS.includes(e.sis) ? 'Free' : 'Paid',
        enrolled: liveRs.length,
        completed: liveRs.filter(r => r.done).length,
        in_progress: liveRs.filter(r => r.state === 'Active').length,
        dropped: rs.filter(r => r.dropped).length,
      };
    });
    const sum = (list, k) => list.reduce((s, c) => s + c[k], 0);
    const pricing = ['Free', 'Paid'].map(p => {
      const cs = courseStats.filter(c => c.pricing === p);
      return { pricing: p, courses: cs.length, enrolled: sum(cs, 'enrolled'), completed: sum(cs, 'completed'), in_progress: sum(cs, 'in_progress'), dropped: sum(cs, 'dropped') };
    });
    const freeLearners = learners.filter(l => l.free !== 'No').length;
    const funnel = {
      free_learners: freeLearners,
      free_completed: learners.filter(l => l.free === 'Completed').length,
      free_then_paid: segments[1].count,
      free_only: segments[0].count,
      rate_free_to_paid: freeLearners ? Math.round((100 * segments[1].count) / freeLearners) : null,
      total_learners: learners.length,
    };

    const m = (key, group, label, list, note, opts = {}) => ({
      key, group, label, note,
      status: opts.unavailable ? 'needs_campusce' : 'ok',
      value: opts.unavailable ? null : (opts.count ?? uniq(list).length),
      people: opts.unavailable ? [] : people(list),
      need: opts.need || null,
    });
    const noAccess = 'Extensions and time-outs come from the access end date of each registration in CampusCE, compared with the section\'s access period. The Career Learning Academy sections have no access period set in CampusCE yet (AccessDays is 0 and no registration has an access end date), so there is nothing to measure until CampusCE sets them.';
    const rfi = 'RFIs are not in Canvas, and none of the CampusCE views we can see holds them. The closest are Students.InterestArea and Registrations.MarketingCode. Ask CampusCE where RFIs are stored.';
    // payments: a paid course is paid when its order has no balance left (card or cheque marked paid by staff)
    const paidCourse = r => !r.free && !r.dropped;
    const unpaid = [...rows.filter(r => paidCourse(r) && (r.balance || 0) > 0), ...notPaidYet.filter(r => !r.free)];
    const paid = rows.filter(r => paidCourse(r) && (r.balance || 0) <= 0 && (r.amount || 0) > 0);
    const payers = uniq(rows.filter(r => pays.rows.some(p => p.order_id === r.order_id)));
    const received = pays.rows.reduce((s, p) => s + (p.amount || 0), 0);
    // extensions / time-outs need an access period on the section; the CLA sections have none in CampusCE yet
    const hasEndDates = rows.some(r => r.end_at);

    const metrics = [
      m('unpaid_enrolled', 'Payments', 'Enrolled but not yet paid', unpaid, 'People enrolled in a paid course whose order still has a balance due, or whose registration is waiting for payment.'),
      m('paid_enrolled', 'Payments', 'Enrolled and paid', paid, 'People enrolled in a paid course whose order is paid in full, by card or cheque.'),
      m('pay_trend', 'Payments', 'People who have paid', payers, `Payments received on CLA orders: $${Math.round(received).toLocaleString('en-US')} in ${pays.rows.length} payment${pays.rows.length === 1 ? '' : 's'}. The weekly trend is on the Revenue & payments page (filter to the Career Learning Academy).`),
      m('free_signups', 'Free course', 'Free course sign-ups', free, 'People enrolled in the free course.'),
      m('free_completions', 'Free course', 'Free course completions', freeDone, 'People who finished the free course.'),
      m('conv_additional', 'Free course', 'Free course conversions: additional course', convertedTo(() => true), 'Finished the free course, then signed up for another course.'),
      m('conv_mc', 'Free course', 'Free course conversions: microcertificate', convertedTo(o => o.mc), 'Finished the free course, then signed up for the microcertificate.'),
      m('conv_career', 'Free course', 'Free course conversions: career certificate', convertedTo(o => o.career), CLA_CAREER_SKUS.length ? 'Finished the free course, then signed up for the career certificate.' : 'No career certificate course has been created yet.'),

      m('rfi_count', 'Interest', 'RFI count', [], 'Requests for information received.', { unavailable: true, need: rfi }),
      m('rfi_conv', 'Interest', 'RFI conversion to an enrollment', [], 'RFIs that went on to enroll.', { unavailable: true, need: rfi }),

      m('comp_short', 'Completions', 'Short course completions', rows.filter(r => r.short && r.done), 'People who finished a paid short course.'),
      m('comp_mc', 'Completions', 'Microcertificate completions', rows.filter(r => r.mc && r.done), 'People who finished the microcertificate.'),
      m('comp_career', 'Completions', 'Career certificate completions', rows.filter(r => r.career && r.done), CLA_CAREER_SKUS.length ? 'People who finished the career certificate.' : 'No career certificate course has been created yet.'),

      m('drops', 'Retention', 'Drops', drops, 'Registrations CampusCE marks dropped (including dropped and refunded).', { count: drops.length }),
      hasEndDates
        ? m('timeouts', 'Retention', 'Time out count', timedOut, 'Enrollments whose access end date passed before completion.', { count: timedOut.length })
        : m('timeouts', 'Retention', 'Time out count', [], 'Enrollments whose access end date passed before completion.', { unavailable: true, need: noAccess }),
      m('ext_granted', 'Retention', 'Extensions granted', [], 'Access extensions given to enrolled students.', { unavailable: true, need: noAccess }),
      m('ext_completed', 'Retention', 'Extensions granted and completed', [], 'Students with an extension who then finished.', { unavailable: true, need: noAccess }),
      m('ext_timedout', 'Retention', 'Extensions granted and timed out', [], 'Students with an extension who still ran out of time.', { unavailable: true, need: noAccess }),
    ];

    const SRC = { rfi_count: 'Smartsheet', rfi_conv: 'Smartsheet' };
    const NEED = {
      rfi_count: 'RFIs are logged in the Smartsheet RFI sheet. Needs a read-only Smartsheet token or an export of the sheet.',
      rfi_conv: 'RFIs are logged in the Smartsheet RFI sheet. Matching each RFI to an enrollment needs a person column (such as email) in the sheet.',
    };
    for (const mm of metrics) { mm.source = SRC[mm.key] || 'CampusCE'; if (NEED[mm.key]) mm.need = NEED[mm.key]; mm.interim = false; }

    const name = sis => CLA_EXPECTED.find(e => e.sis === sis)?.name || sis;
    return NextResponse.json({
      funnel, segments, trackStats, courseStats, pricing, learners,
      metrics,
      config: {
        free_courses: CLA_FREE_SKUS.map(name),
        free_is_assumed: false,
        free_note: 'Free courses, as confirmed by the program team: Putting Your People First, Leadership as Service, Introduction to AI and The Big Picture (Communication).',
        enrollments_counted: rows.length,
      },
    });
  } catch (err) {
    console.error('[flumen] reporting', err.message);
    return NextResponse.json({ error: 'Could not load reporting right now.' }, { status: 500 });
  }
}
