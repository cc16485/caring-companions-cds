// node tests/my_month_test.mjs
import { view, cleanDays, startDays, byToken, usedThisMonth, createMyMonth, taskKey } from '../supabase/functions/_shared/office/my-month.js';
import { rows } from '../my-month/hub-my-month.js';
let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log('FAIL', m); } else console.log('ok  ', m); };

const plan = { name: 'Pat Sample', consumer: 'Pat Sample', dcn: '00000000', start: '2026-03-01', end: '2027-01-31', units: 533, file: 'x.xlsx',
  sections: [{ units: 533, tasks: [{ name: 'Meal Prep/Eating', mins: 60, perWeek: 7 }, { name: 'Clean Bath', mins: 15, perWeek: 3 }, { name: 'Essential Transportation', unitsMonth: 100 }] }] };
const consumer = { id: 'c1', name: 'Pat Sample', status: 'active', phone: '4175550101', address: '1 Main St' };
const NOW = Date.parse('2026-12-14T16:00:00Z');   // Mon Dec 14, 10am Central
const ledger = { days: Object.fromEntries(Array.from({ length: 13 }, (_, i) => ['2026-12-' + String(i + 1).padStart(2, '0'), true])),
  logs: { a: { consumer: 'Sample, Pat', clockIn: '2026-12-02T09:00:00', hours: 5 }, b: { consumer: 'Sample, Pat', clockIn: '2026-12-02T15:00:00', hours: 1.5 },
          c: { consumer: 'Other, Person', clockIn: '2026-12-03T09:00:00', hours: 9 }, d: { consumer: 'Sample, Pat', clockIn: '2026-11-30T09:00:00', hours: 4 } } };

ok(JSON.stringify(startDays(3)) === '[1,3,5]' && startDays(7).length === 7, 'starting days: Mon Wed Fri for 3, every day for 7');
const V = view({ plan, consumer, saved: null, ledger, nowMs: NOW });
ok(V.first === 'Pat' && V.month === 'December' && V.day === 14 && V.daysInMonth === 31 && V.firstDow === 2, 'month facts (Dec 1 2026 is a Tuesday)');
ok(V.approvedUnits === 533 && V.approvedHours === 133.25, 'approved from the state plan');
ok(V.sections[0].tasks[0].name === 'Meal Prep/Eating' && V.sections[0].tasks[0].mins === 60 && V.sections[0].tasks[0].perWeek === 7, 'exact task, minutes, times a week');
ok(V.sections[0].tasks[2].unitsMonth === 100 && !V.days[taskKey(0, 'Essential Transportation')], 'monthly item: units, no days');
ok(!V.chosen && JSON.stringify(V.days[taskKey(0, 'Clean Bath')]) === '[1,3,5]', 'not chosen yet: starting days');
ok(V.used.covered && V.used.byDay[2] === 6.5 && !V.used.byDay[3] && Object.keys(V.used.byDay).length === 1, 'hours worked by day, this consumer and month only');
const txt = JSON.stringify(V);
ok(!txt.includes('00000000') && !txt.includes('Sample') && !txt.includes('4175550101') && !txt.includes('Main St'), 'never the DCN, last name, phone or address');

const saved = { days: { [taskKey(0, 'Clean Bath')]: [0, 6] }, at: '2026-12-12T10:00:00Z' };
const V2 = view({ plan, consumer, saved, ledger, nowMs: NOW });
ok(V2.chosen && JSON.stringify(V2.days[taskKey(0, 'Clean Bath')]) === '[0,6]', 'their own days come back');

const c = cleanDays(plan, { [taskKey(0, 'Clean Bath')]: [5, 1, 1, 9, -1, 'x', 3.5], 'zz:Fake': [1], [taskKey(0, 'Essential Transportation')]: [1] });
ok(JSON.stringify(c) === JSON.stringify({ [taskKey(0, 'Clean Bath')]: [1, 5] }), 'clean: only real tasks with minutes, days 0 to 6, no repeats');

const gap = { days: { '2026-12-01': true, '2026-12-05': true, '2026-12-06': true, '2026-12-07': true, '2026-12-08': true, '2026-12-09': true, '2026-12-10': true, '2026-12-11': true, '2026-12-12': true, '2026-12-13': true }, logs: {} };
const U = usedThisMonth(gap, 'Pat Sample', '2026-12-14');
ok(!U.covered && U.countedFrom === '2026-12-05', 'gap: counted from the first day after the gap');

const tok = 'b'.repeat(32);
ok(byToken({ c1: tok }, tok) === 'c1' && byToken({ c1: tok }, 'b'.repeat(31)) === null && byToken({ c1: tok }, "x' or 1=1") === null, 'token: exact 32 hex only');

// the server side
function fakeDb(data) {
  return { data, query: async (t, p) => {
    if (/select data_key/.test(t)) return { rows: Object.entries(data).filter(([k]) => p[1].includes(k)).map(([k, v]) => ({ data_key: k, data_value: v })) };
    if (/insert into agency_data/.test(t)) { data.myMonthPlans = Object.assign({}, data.myMonthPlans || {}, { [p[1]]: JSON.parse(p[2]) }); return { rows: [] }; }
    throw new Error('unexpected ' + t);
  } };
}
const db = fakeDb({ myMonthLinks: { c1: tok }, statePlans: { plans: { c1: plan } }, consumers: [consumer], unitsLedger: ledger });
const mm = createMyMonth({ db, now: () => NOW });
let r = await mm.get(tok);
ok(r.ok && r.view.first === 'Pat', 'get by link');
r = await mm.save(tok, { [taskKey(0, 'Clean Bath')]: [2, 4, 6], bogus: [1] });
ok(r.ok && JSON.stringify(db.data.myMonthPlans.c1.days) === JSON.stringify({ [taskKey(0, 'Clean Bath')]: [2, 4, 6] }), 'save cleans and stores');
r = await mm.get(tok);
ok(r.view.chosen && JSON.stringify(r.view.days[taskKey(0, 'Clean Bath')]) === '[2,4,6]', 'saved days come back');
ok((await mm.get('c'.repeat(32))).status === 404, 'unknown link: 404');
const dbI = fakeDb({ myMonthLinks: { c1: tok }, statePlans: { plans: { c1: plan } }, consumers: [{ ...consumer, status: 'inactive' }] });
ok((await createMyMonth({ db: dbI, now: () => NOW }).get(tok)).status === 404, 'inactive consumer: link stops working');
const dbN = fakeDb({ myMonthLinks: { c1: tok }, statePlans: { plans: {} }, consumers: [consumer] });
ok(/not in yet/.test((await createMyMonth({ db: dbN, now: () => NOW }).get(tok)).error), 'no plan: says so');

// the hub card rows
const R = rows({ consumers: [consumer, { id: 'c2', name: 'Ann Bee', status: 'starting' }, { id: 'c3', name: 'Old One', status: 'inactive' }, { id: 'c4', name: 'Ended Plan', status: 'active' }],
  plans: { c1: plan, c4: { ...plan, end: '2026-11-30' } }, links: { c1: tok }, saved: { c1: saved }, today: '2026-12-14' });
ok(R.length === 3 && R[R.length - 1].name === 'Ann Bee' && R[R.length - 1].state === 'noplan', 'hub: active + starting, no plan last');
ok(R.find(x => x.id === 'c4').state === 'ended' && R.find(x => x.id === 'c1').chosenAt === '2026-12-12' && R.find(x => x.id === 'c1').tasks === 3, 'hub: ended plan flagged, days chosen date');

console.log(fails ? fails + ' FAILED' : 'all passed'); process.exit(fails ? 1 : 0);
