// Hours texts to consumers (2026-12-10, Samantha: "Yes, build it", for the idea "Monday where you stand text +
// early warning before units run out"). The consumer is the boss: we give them their numbers, they decide the
// schedule. Nothing is ever sent to the attendant.
//
// Two kinds of text, both to the CONSUMER only:
//  1. Monday hours update: once a week, on Monday from 10am, the hours used this month, the hours left, and
//     about how many hours a day that leaves through the end of the month.
//  2. Low hours warning: once a month at each step, when the hours used reach 75%, 90%, and 100% of the
//     approved hours. Only the highest new step is sent (a jump from 70% to 95% sends the 90% text, once).
//     The attendant packet says time past the monthly units is not paid, so the consumer hears it before payroll.
//  On a Monday when a warning goes out, the Monday update is skipped (the warning has the same numbers).
//
// Where the numbers come from: hours used = the month tally built from the daily WellSky email "Authorization Care
// Logs" (see addToLedger below); approved hours = the email's Initial Hours when it has them, otherwise the last
// WellSky authorizations report. Personal care hours only (no case management). Starting consumers (not served
// yet) and inactive ones are left out. No texts in a month the tally does not fully cover.
// A stale email (over 36 hours old) sends nothing: the numbers could be wrong.
//
// Rules:
//  - 9am to 6pm Central (her rule: no night texts); the Monday update waits for 10am (after the 6am email is read)
//  - switch units_texts (cds_match_settings, starts OFF): off = practice, the texts are written and saved as
//    "would send" in agency_data unitsTexts, nobody gets one
//  - once per consumer per week (Monday update) and once per consumer per month per step (warnings), marks in unitsTexts
// No em dashes, no sentence starting with "And" (her rules).
import './wellsky.js';
const W = globalThis.CDSWellSky;

export const AGENCY_ID = 'caring-companions-cds';
export const SETTING = 'units_texts';
export const MARKS = 'unitsTexts';
export const LEDGER = 'unitsLedger';
export const OFFICE_PHONE = '(417) 218-2888';
export const STEPS = [75, 90, 100];
export const START_HOUR = 9, END_HOUR = 18, MONDAY_HOUR = 10;
export const FRESH_HOURS = 36;

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MON3 = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const digits10 = p => { const d = String(p || '').replace(/\D/g, ''); return d.length === 11 && d[0] === '1' ? d.slice(1) : d.length === 10 ? d : ''; };
// hours to the nearest quarter, written plainly: 17.5, 2, 0.25
export const h = n => { const q = Math.round(Math.max(0, +n || 0) * 4) / 4; return String(q); };
const hrsWord = n => h(n) + (h(n) === '1' ? ' hour' : ' hours');
const firstName = n => { const s = String(n || '').trim(); const m = /^([^,]+),\s*(.+)$/.exec(s); return (m ? m[2] : s).split(/\s+/)[0] || ''; };

export function chi(ms) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', weekday: 'short', hourCycle: 'h23' })
    .formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, h: +p.hour, dow: p.weekday };
}
// The Monday of the week holding this date (yyyy-mm-dd), for the once-a-week mark.
export function weekOf(date) {
  const d = new Date(date + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10);
}
const lastDay = ym => { const d = new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7), 0)); return MON3[d.getUTCMonth()] + ' ' + d.getUTCDate(); };

// The words. r = { name, authorized, used, left, perDay, ym }
// r.link (2026-12-10): the consumer's private My Month page, added at the end when they have one.
const withLink = (t, r) => r.link ? t.replace(/ Questions\? Call us/, ' See your month: ' + r.link + ' Questions? Call us') : t;
export function mondayText(r) { return withLink(mondayText0(r), r); }
function mondayText0(r) {
  const month = MONTHS[+r.ym.slice(5, 7) - 1];
  const hi = firstName(r.name) ? 'Hi ' + firstName(r.name) + ', your' : 'Your';
  if (r.left <= 0) return `Caring Companions CDS: ${hi} hours update. You have used all ${h(r.authorized)} of your approved hours for ${month}. Time worked after this can't be paid until your new month starts on the 1st. Questions? Call us at ${OFFICE_PHONE}.`;
  return `Caring Companions CDS: ${hi} hours update. You have used ${h(r.used)} of your ${h(r.authorized)} approved hours for ${month}. That leaves ${hrsWord(r.left)}, about ${hrsWord(r.perDay)} a day through ${lastDay(r.ym)}. You set the schedule, this is just to help you plan. Questions? Call us at ${OFFICE_PHONE}.`;
}
export function warnText(r, step) { return withLink(warnText0(r, step), r); }
function warnText0(r, step) {
  const month = MONTHS[+r.ym.slice(5, 7) - 1];
  const hi = firstName(r.name) ? 'Hi ' + firstName(r.name) + ', a' : 'A';
  if (step >= 100) return `Caring Companions CDS: ${hi} heads up. You have used all ${h(r.authorized)} of your approved hours for ${month}. Your attendant can't be paid for time worked after this until your new month starts on the 1st. Questions? Call us at ${OFFICE_PHONE}.`;
  return `Caring Companions CDS: ${hi} heads up. You have used ${h(r.used)} of your ${h(r.authorized)} approved hours for ${month} (${step}%). ${hrsWord(r.left)} left through ${lastDay(r.ym)}. Your attendant can't be paid for time past your approved hours, so you may want to plan the rest of the month. Questions? Call us at ${OFFICE_PHONE}.`;
}

// ---------- the month tally (2026-12-10) ----------
// The daily WellSky email holds only the last 7 days of care logs and (today) no approved hours, and the Chrome
// authorizations report stopped on 11-23. So each run adds the email's care logs to a running tally
// (agency_data unitsLedger): one entry per clocked out care log, the newest email wins, and a care log the office
// deleted in WellSky drops out when a later email covers that day without it. days = the days an email covered.
// A month is only used once every day from the 1st to yesterday was covered: a missed week means no text, never a
// wrong number.
const addDays = (date, n) => new Date(Date.parse(date + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
export const WINDOW_DAYS = 6;   // the email at 6am on the 10th holds the 4th to the 9th
export function addToLedger(ledger, authLogs) {
  const L = ledger && ledger.days ? ledger : { days: {}, logs: {}, read: [] };
  if (!authLogs || !authLogs.at || (L.read || []).includes(authLogs.at)) return L;
  const sent = chi(Date.parse(authLogs.at)).date, from = addDays(sent, -WINDOW_DAYS), to = addDays(sent, -1);
  // the care logs this email covers replace what the tally had for those days
  for (const k of Object.keys(L.logs)) { const d = L.logs[k].clockIn.slice(0, 10); if (d >= from && d <= to) delete L.logs[k]; }
  for (const x of authLogs.shifts || []) {
    if (!x || !x.consumer || !x.clockOut || !(+x.hours > 0)) continue;
    const d = String(x.clockIn).slice(0, 10);
    if (d < from || d > to) continue;
    L.logs[W.nameKey(x.consumer) + '|' + String(x.clockIn).slice(0, 16)] = { consumer: x.consumer, clockIn: String(x.clockIn).slice(0, 19), hours: +x.hours, authHours: +x.authHours || undefined };
  }
  for (let d = from; d <= to; d = addDays(d, 1)) L.days[d] = true;
  L.read = [...(L.read || []), authLogs.at].slice(-40);
  // keep this month and last month
  const keep = addDays(sent.slice(0, 7) + '-01', -1).slice(0, 7) + '-01';
  for (const k of Object.keys(L.logs)) if (L.logs[k].clockIn < keep) delete L.logs[k];
  for (const d of Object.keys(L.days)) if (d < keep) delete L.days[d];
  return L;
}
// Is the whole month so far (the 1st to yesterday) in the tally?
export function monthCovered(ledger, today) {
  for (let d = today.slice(0, 7) + '-01'; d < today; d = addDays(d, 1)) if (!(ledger && ledger.days && ledger.days[d])) return false;
  return true;
}
// Approved personal care hours a month per consumer (nameKey -> hours): the WellSky email when it carries Initial
// Hours, otherwise the last WellSky authorizations report (Active personal care only; approved hours rarely change).
// statePlans (2026-12-10, my-month.js): the state care plan's units, when loaded, win over WellSky, so the
// text and the consumer's My Month page always show the same approved hours.
export function approvedHours(check, ledger, statePlans, consumers) {
  const out = new Map();
  const rep = check && check.auths;
  for (const c of (rep && rep.consumers) || []) {
    const sum = (c.auths || []).filter(a => W.isPersonalCare(a) && /^active$/i.test(a.status || '') && +a.perMonth > 0).reduce((t, a) => t + +a.perMonth, 0);
    if (sum > 0) out.set(W.nameKey(c.name), sum);
  }
  for (const x of Object.values((ledger && ledger.logs) || {})) if (x.authHours > 0) out.set(W.nameKey(x.consumer), x.authHours);
  const plans = (statePlans && statePlans.plans) || {};
  for (const c of consumers || []) { const p = c && plans[c.id]; if (p && p.units > 0) out.set(W.nameKey(c.name), p.units / 4); }
  return out;
}

// Each consumer's hours this month. Returns { covered, rows: [{ name, authorized, used, left, perDay, remainingDays, ym, pct }], noApproved: [names] }
export function hoursNow(check, ledger, consumers, today, statePlans) {
  const ym = today.slice(0, 7);
  const dim = new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7), 0)).getUTCDate();
  const remainingDays = dim - (+today.slice(8, 10)) + 1;   // today counts: the tally has nothing from today yet
  const covered = monthCovered(ledger, today);
  const approved = approvedHours(check, ledger, statePlans, consumers);
  const starting = new Set((consumers || []).filter(c => String(c.status || '').toLowerCase() === 'starting').map(c => W.nameKey(c.name)));
  const used = new Map(), names = new Map();
  for (const x of Object.values((ledger && ledger.logs) || {})) {
    if (x.clockIn.slice(0, 7) !== ym) continue;
    const k = W.nameKey(x.consumer); names.set(k, x.consumer);
    used.set(k, (used.get(k) || 0) + x.hours);
  }
  for (const c of consumers || []) if (c && c.name && String(c.status || '').toLowerCase() === 'active' && !names.has(W.nameKey(c.name))) names.set(W.nameKey(c.name), c.name);
  const rows = [], noApproved = [];
  for (const [k, name] of names) {
    if (starting.has(k)) continue;
    const authorized = approved.get(k);
    if (!(authorized > 0)) { noApproved.push(name); continue; }
    const u = Math.round((used.get(k) || 0) * 100) / 100, left = Math.round((authorized - u) * 100) / 100;
    rows.push({ name, authorized, used: u, left, remainingDays, ym, perDay: Math.max(0, left) / remainingDays, pct: Math.round(u / authorized * 100) });
  }
  return { covered, rows, noApproved };
}

// What to send right now. input = { check, ledger, consumers, marks, nowMs }
// Returns { due: [{ key, kind: 'monday'|'warn', step?, consumerName, pct, to: { phone10, text } | { missing } }], skipped: [...] }
export function plan({ check, ledger, consumers = [], marks = {}, nowMs, links = {}, statePlans = null }) {
  const out = { due: [], skipped: [] };
  const c = chi(nowMs), ym = c.date.slice(0, 7), week = weekOf(c.date);
  const monday = c.dow === 'Mon' && c.h >= MONDAY_HOUR;
  const cBy = new Map();
  for (const x of consumers) if (x && x.name) cBy.set(W.nameKey(x.name), x);
  const HN = hoursNow(check, ledger, consumers, c.date, statePlans);
  out.covered = HN.covered;
  for (const n of HN.noApproved) out.skipped.push({ name: n, why: 'no approved hours on file from WellSky' });
  if (!HN.covered) { out.skipped.push({ why: 'the WellSky emails do not cover every day of this month yet, so no hours texts (a missed week would give wrong numbers)' }); return out; }
  for (const r of HN.rows) {
    const hub = cBy.get(W.nameKey(r.name));
    const name = hub ? hub.name : W.firstLast(r.name);
    if (hub && /^(inactive|closed|ended|discharged)$/i.test(String(hub.status || ''))) { out.skipped.push({ name, why: 'consumer is not active' }); continue; }
    const phone10 = hub ? digits10(hub.phone) : '';
    const to = t => phone10 ? { phone10, text: t } : { missing: hub ? 'no phone on the consumer' : 'consumer not found in the hub' };
    const R = { ...r, name, link: hub && links[hub.id] ? 'hub.caringcds.com/my-month/?k=' + links[hub.id] : '' };
    // the highest step reached this month that has not been texted yet
    const step = [...STEPS].reverse().find(s => r.pct >= s);
    const sent = s => marks['warn|' + W.nameKey(r.name) + '|' + ym + '|' + s];
    let warned = false;
    if (step && !sent(step)) {
      out.due.push({ key: 'warn|' + W.nameKey(r.name) + '|' + ym + '|' + step, also: STEPS.filter(s => s < step && !sent(s)).map(s => 'warn|' + W.nameKey(r.name) + '|' + ym + '|' + s),
                     kind: 'warn', step, consumerName: name, pct: r.pct, used: r.used, authorized: r.authorized, to: to(warnText(R, step)) });
      warned = true;
    }
    if (!monday) continue;
    const mk = 'monday|' + W.nameKey(r.name) + '|' + week;
    if (marks[mk]) { out.skipped.push({ name, why: 'Monday update already sent this week' }); continue; }
    if (warned) { out.skipped.push({ name, why: 'warning sent today instead of the Monday update', key: mk }); continue; }
    out.due.push({ key: mk, kind: 'monday', consumerName: name, pct: r.pct, used: r.used, authorized: r.authorized, to: to(mondayText(R)) });
  }
  return out;
}

// deps = { db: { query(text, params) -> { rows } }, sms(phone10, text, name) -> Promise, now?: () => ms }
export function createUnitsTexts(deps) {
  const q = async (t, p = []) => (await deps.db.query(t, p)).rows;
  const now = () => (deps.now ? deps.now() : Date.now());
  async function run({ force = false } = {}) {
    const t = now(), c = chi(t);
    const cfgRow = (await q('select value from cds_match_settings where key=$1', [SETTING]))[0];
    if (!cfgRow) return { ok: false, error: SETTING + ' is not set up' };
    const live = cfgRow.value && cfgRow.value.live === true;
    // force (tests and checks) only skips the clock while practicing: real texts always keep the hours
    if ((!force || live) && (c.h < START_HOUR || c.h >= END_HOUR)) return { ok: true, skipped: 'outside 9am to 6pm Central', live };
    const s = Object.fromEntries((await q('select data_key, data_value from agency_data where agency_id=$1 and data_key = any($2)', [AGENCY_ID, ['wellskyCheck', 'consumers', MARKS, LEDGER, 'myMonthLinks', 'statePlans']]))
      .map(r => [r.data_key, r.data_value]));
    const check = s.wellskyCheck || {};
    const L = check.analytics && check.analytics.authLogs;
    if (!L || !L.at) return { ok: false, error: 'No Authorization Care Logs email has been read yet', live };
    // the tally grows every run, even when the email is too old to text from
    const ledger = addToLedger(s[LEDGER], L);
    await q(`insert into agency_data (agency_id, data_key, data_value) values ($1, $2, $3::jsonb)
             on conflict (agency_id, data_key) do update set data_value = excluded.data_value`, [AGENCY_ID, LEDGER, JSON.stringify(ledger)]);
    const marks = (s[MARKS] && s[MARKS].sent) || {};
    const consumers = Array.isArray(s.consumers) ? s.consumers : Object.values(s.consumers || {});
    if (t - Date.parse(L.at) > FRESH_HOURS * 36e5) return { ok: false, error: 'The newest WellSky care log email is from ' + String(L.at).slice(0, 10) + ', too old to text hours from', live };
    const P = plan({ check, ledger, consumers, marks, nowMs: t, links: s.myMonthLinks || {}, statePlans: s.statePlans || null });
    if (!P.covered) return { ok: true, live, skipped: 'This month is not fully in the tally yet (the WellSky emails must cover every day from the 1st). Hours texts start next month.' };
    const sum = { ok: true, live, due: P.due.length, sent: 0, practice: 0, missing: 0, failed: 0 };
    const at = new Date(t).toISOString();
    for (const d of P.due) {
      const rec = { at, kind: d.kind, step: d.step, consumer: d.consumerName, used: d.used, authorized: d.authorized, pct: d.pct, live };
      const r = d.to;
      if (r.missing) { rec.missing = r.missing; sum.missing++; }
      else if (!live) { Object.assign(rec, { phone10: r.phone10, text: r.text, practice: true }); sum.practice++; }
      else {
        try { await deps.sms(r.phone10, r.text, d.consumerName); Object.assign(rec, { phone10: r.phone10, text: r.text, sent: true }); sum.sent++; }
        catch (e) { Object.assign(rec, { phone10: r.phone10, text: r.text, error: String((e && e.message) || e).slice(0, 200) }); sum.failed++; continue; }   // not marked: tries again next hour
      }
      marks[d.key] = rec;
      for (const k of d.also || []) marks[k] = { at, kind: 'warn', covered: d.key };
    }
    // a Monday when a warning went out: mark the week so the update is not sent later that day
    for (const sk of P.skipped) if (sk.key && !marks[sk.key]) marks[sk.key] = { at, kind: 'monday', covered: 'warning' };
    // keep 70 days of marks
    const cutoff = new Date(t - 70 * 864e5).toISOString();
    for (const k of Object.keys(marks)) if (String(marks[k].at || '') < cutoff) delete marks[k];
    await q(`insert into agency_data (agency_id, data_key, data_value) values ($1, $2, $3::jsonb)
             on conflict (agency_id, data_key) do update set data_value = excluded.data_value`,
      [AGENCY_ID, MARKS, JSON.stringify({ at, lastRun: sum, sent: marks })]);
    return sum;
  }
  return { run };
}
