// node tests/units_texts_test.mjs
import { plan, mondayText, warnText, hoursNow, weekOf, createUnitsTexts, addToLedger, monthCovered, approvedHours, STEPS } from '../supabase/functions/_shared/office/units-texts.js';
let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log('FAIL', m); } else console.log('ok  ', m); };

// Mon 2026-12-14 16:00 UTC = 10:00 AM Central
const MON10 = Date.parse('2026-12-14T16:00:00Z');
const consumers = [
  { name: 'Mary Smith', phone: '(417) 555-0101', status: 'active' },
  { name: 'Bob Jones', phone: '4175550102', status: 'active' },
  { name: 'Sue Full', phone: '4175550103', status: 'active' },
  { name: 'New Start', phone: '4175550104', status: 'starting' },
  { name: 'Old Person', phone: '4175550105', status: 'inactive' },
  { name: 'No Phone', status: 'active' },
];
const log = (consumer, day, hours) => ({ consumer, auth: 'CDS Care Plan',
  clockIn: `2026-12-${day}T09:00:00`, clockOut: `2026-12-${day}T${String(9 + Math.floor(hours)).padStart(2, '0')}:${String((hours % 1) * 60).padStart(2, '0')}:00`, hours });
const shifts = [
  log('Smith, Mary', '02', 4), log('Smith, Mary', '05', 4), log('Smith, Mary', '09', 4),          // 12 of 40 = 30%
  log('Jones, Bob', '02', 8), log('Jones, Bob', '04', 8), log('Jones, Bob', '08', 8), log('Jones, Bob', '11', 7),   // 31 of 40 = 78%
  log('Full, Sue', '01', 8), log('Full, Sue', '03', 8), log('Full, Sue', '05', 8), log('Full, Sue', '07', 8), log('Full, Sue', '10', 8),  // 40 = 100%
  log('Start, New', '10', 4), log('Person, Old', '10', 4), log('Phone, No', '10', 4),
];
// approved hours from the last authorizations report (40 a month each; case management left out)
const pc = (name, perMonth = 40) => ({ name, auths: [{ label: name + ' PC', service: 'DSDS - CDS Personal Care', status: 'Active', perMonth },
  { label: name + ' ILW', service: 'DSDS - ILW Case Management', status: 'Active', perMonth: 19 }] });
const auths = { at: '2026-11-23T17:00:00Z', consumers: ['Smith, Mary', 'Jones, Bob', 'Full, Sue', 'Start, New', 'Person, Old', 'Phone, No'].map(n => pc(n)) };
// three daily emails (each holds the 6 days before it): Dec 2 (Nov 26-Dec 1), Dec 8 (Dec 2-7), Dec 14 (Dec 8-13)
const email = (at, from, to) => ({ at, shifts: shifts.filter(x => x.clockIn.slice(0, 10) >= from && x.clockIn.slice(0, 10) <= to) });
let ledger = null;
for (const e of [email('2026-12-02T12:20:00Z', '2026-11-26', '2026-12-01'), email('2026-12-08T12:20:00Z', '2026-12-02', '2026-12-07'), email('2026-12-14T12:20:00Z', '2026-12-08', '2026-12-13')]) ledger = addToLedger(ledger, e);
const check = { auths, analytics: { authLogs: email('2026-12-14T12:20:00Z', '2026-12-08', '2026-12-13') } };

ok(monthCovered(ledger, '2026-12-14'), 'tally covers Dec 1 to 13');
ok(approvedHours(check, ledger).get('bob jones') === 40, 'approved = personal care only (case management left out)');
// a missed week: no texts at all
const gap = addToLedger(addToLedger(null, email('2026-12-02T12:20:00Z', '2026-11-26', '2026-12-01')), email('2026-12-14T12:20:00Z', '2026-12-08', '2026-12-13'));
ok(!monthCovered(gap, '2026-12-14'), 'missed Dec 2-7: month not covered');
// a care log the office deleted in WellSky drops out when a later email covers that day without it
const del = addToLedger(addToLedger(null, { at: '2026-12-08T12:20:00Z', shifts: [log('Jones, Bob', '04', 8)] }), { at: '2026-12-09T12:20:00Z', shifts: [] });
ok(Object.keys(del.logs).length === 0, 'deleted in WellSky: gone from the tally');
ok(addToLedger(del, { at: '2026-12-09T12:20:00Z', shifts: [log('Jones, Bob', '04', 8)] }).logs && Object.keys(del.logs).length === 0, 'same email twice: read once');

const H = hoursNow(check, ledger, consumers, '2026-12-14').rows;
const bob = H.find(x => /Bob/.test(x.name));
ok(bob && bob.used === 31 && bob.authorized === 40 && bob.pct === 78, 'Bob 31 of 40 hours, 78%');
ok(bob.remainingDays === 18 && Math.abs(bob.perDay - 0.5) < 0.01, 'Bob 9 hours over 18 days left = 0.5 a day');
ok(!H.some(x => /Start/.test(x.name)), 'Starting consumer left out');

const P = plan({ check, ledger, consumers, marks: {}, nowMs: MON10 });
const by = n => P.due.filter(d => d.consumerName === n);
ok(by('Mary Smith').length === 1 && by('Mary Smith')[0].kind === 'monday', 'Mary: Monday update only');
const mt = by('Mary Smith')[0].to.text;
ok(mt.includes('used 12 of your 40 approved hours for December') && mt.includes('28 hours, about 1.5 hours a day through Dec 31'), 'Monday words: ' + mt);
ok(by('Bob Jones').length === 1 && by('Bob Jones')[0].kind === 'warn' && by('Bob Jones')[0].step === 75, 'Bob: 75% warning replaces the Monday update');
ok(P.skipped.some(s => s.name === 'Bob Jones' && s.key), 'Bob Monday update marked as covered');
const sue = by('Sue Full');
ok(sue.length === 1 && sue[0].step === 100 && sue[0].also.length === 2, 'Sue: jumps to the 100% text, 75 and 90 marked covered');
ok(sue[0].to.text.includes('used all 40 of your approved hours') && sue[0].to.text.includes("can't be paid"), '100% words');
ok(!by('Old Person').length && P.skipped.some(s => s.why === 'consumer is not active'), 'inactive skipped');
ok(by('No Phone')[0] && by('No Phone')[0].to.missing === 'no phone on the consumer', 'no phone: nothing sent, reason kept');
for (const d of P.due) if (d.to.text) {
  ok(!/[—–]/.test(d.to.text) && !/(^|[.!?]\s)And\b/.test(d.to.text) && !/\bAI\b/.test(d.to.text), 'house rules: ' + d.consumerName);
  ok(d.to.text.length <= 320, 'short enough (' + d.to.text.length + ' chars): ' + d.consumerName);
}

// Not Monday: only warnings. Tue 2026-12-15 10am Central
const TUE = Date.parse('2026-12-15T16:00:00Z');
const ledgerTue = addToLedger(JSON.parse(JSON.stringify(ledger)), email('2026-12-15T12:20:00Z', '2026-12-09', '2026-12-14'));
const P2 = plan({ check, ledger: ledgerTue, consumers, marks: {}, nowMs: TUE });
ok(P2.due.every(d => d.kind === 'warn') && P2.due.length === 2, 'Tuesday: only the 2 warnings');
const PG = plan({ check, ledger: gap, consumers, marks: {}, nowMs: MON10 });
ok(PG.due.length === 0 && PG.covered === false, 'missed week: nothing due');
// Monday before 10am: no update yet
ok(plan({ check, ledger, consumers, marks: {}, nowMs: Date.parse('2026-12-14T15:00:00Z') }).due.every(d => d.kind === 'warn'), 'Monday 9am: update waits for 10');
ok(weekOf('2026-12-20') === '2026-12-14' && weekOf('2026-12-14') === '2026-12-14', 'week starts Monday');
ok(warnText({ name: 'Bob Jones', authorized: 40, used: 36, left: 4, ym: '2026-12' }, 90).includes('(90%). 4 hours left through Dec 31'), '90% words');
ok(mondayText({ name: 'Bob Jones', authorized: 40, used: 41, left: -1, perDay: 0, ym: '2026-12' }).includes('used all 40'), 'Monday when over: used all');

// The job: practice, marks, live, stale
function fakeDb(live, at = check.analytics.authLogs.at, startLedger = ledger) {
  const data = { wellskyCheck: { auths, analytics: { authLogs: { ...check.analytics.authLogs, at } } }, consumers, unitsLedger: JSON.parse(JSON.stringify(startLedger)) };
  return { data, query: async (t, p) => {
    if (/from cds_match_settings/.test(t)) return { rows: [{ value: { live } }] };
    if (/select data_key/.test(t)) return { rows: Object.entries(data).filter(([k]) => p[1].includes(k)).map(([k, v]) => ({ data_key: k, data_value: v })) };
    if (/insert into agency_data/.test(t)) { data[p[1]] = JSON.parse(p[2]); return { rows: [] }; }
    throw new Error('unexpected ' + t);
  } };
}
const sent = [];
const dbP = fakeDb(false);
let r = await createUnitsTexts({ db: dbP, sms: async (...a) => sent.push(a), now: () => MON10 }).run();
ok(r.ok && !r.live && r.practice === 3 && r.missing === 1 && sent.length === 0, 'practice: 3 written, 1 missing, nothing sent ' + JSON.stringify(r));
r = await createUnitsTexts({ db: dbP, sms: async (...a) => sent.push(a), now: () => MON10 + 36e5 }).run();
ok(r.due === 0, 'next hour: nothing new (marked once)');
const dbL = fakeDb(true);
r = await createUnitsTexts({ db: dbL, sms: async (...a) => sent.push(a), now: () => MON10 }).run();
ok(r.live && r.sent === 3 && sent.length === 3 && sent.every(s => /^\d{10}$/.test(s[0])), 'live: 3 texts sent');
r = await createUnitsTexts({ db: fakeDb(true), sms: async () => { throw new Error('GHL down'); }, now: () => MON10 }).run();
ok(r.failed === 3, 'failed sends counted, not marked');
r = await createUnitsTexts({ db: fakeDb(true, '2026-12-12T12:00:00Z'), sms: async () => {}, now: () => MON10 }).run();
ok(!r.ok && /too old/.test(r.error), 'stale email sends nothing');
const dbG = fakeDb(true, check.analytics.authLogs.at, gap);
r = await createUnitsTexts({ db: dbG, sms: async () => { throw new Error('should not send'); }, now: () => MON10 }).run();
ok(r.ok && /not fully/.test(r.skipped) && dbG.data.unitsLedger.read.length === 2, 'not covered: nothing sent, tally still saved');
r = await createUnitsTexts({ db: fakeDb(true), sms: async () => {}, now: () => Date.parse('2026-12-15T03:00:00Z') }).run();
ok(r.skipped && /outside/.test(r.skipped), 'no night texts');

// My Month link + state plan units (2026-12-10)
const withIds = consumers.map((c, i) => ({ ...c, id: 'c' + i }));
const PL = plan({ check, ledger, consumers: withIds, marks: {}, nowMs: MON10, links: { c0: 'a'.repeat(32) }, statePlans: { plans: { c0: { units: 200 } } } });
const mary = PL.due.find(d => d.consumerName === 'Mary Smith');
ok(mary.to.text.includes('of your 50 approved hours') && mary.to.text.includes('See your month: hub.caringcds.com/my-month/?k=' + 'a'.repeat(32) + ' Questions?'), 'state plan units + My Month link: ' + mary.to.text);
ok(!PL.due.find(d => d.consumerName === 'Bob Jones').to.text.includes('my-month'), 'no link, no link text');
console.log(fails ? fails + ' FAILED' : 'all passed'); process.exit(fails ? 1 : 0);
