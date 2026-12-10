// My Month (2026-12-10, Samantha "Full My Month page" then "Yes, build it" after asking for the real care plan
// detail: "how many times per week and for how many minutes per time and the exact name of the task").
//
// Each consumer gets a private link (hub.caringcds.com/my-month/?k=<token>, no login). The page shows:
//  - their care plan from the state (agency_data statePlans, read from the eMOMED care plan files by
//    tools/care_plans_import.py): every task's exact name, minutes each time and times a week
//  - a week grid where THEY choose which days each task happens (the consumer is the boss, her rule 10-21)
//  - hours used this month from WellSky (the unitsLedger tally from units-texts.js) and what their week adds up to
// Nothing goes to the attendant from us; the consumer can share their own plan from their own phone.
//
// Stores: agency_data myMonthLinks { consumerId: token } (written by the hub when the office makes a link),
//         agency_data myMonthPlans { consumerId: { days: { taskKey: [0..6] }, at } } (written by cds-my-month).
// What the page gets back never holds the DCN, the address, the phone or the last name.
// No em dashes, no sentence starting with "And" (her rules).
import './wellsky.js';
const W = globalThis.CDSWellSky;

export const OFFICE_PHONE = '(417) 218-2888';
export const TOKEN = /^[a-f0-9]{32}$/;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export const taskKey = (si, name) => si + ':' + String(name);
export function chiDate(ms) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}
const addDays = (date, n) => new Date(Date.parse(date + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);

// The consumer whose link this is: { id, consumer } or null.
export function byToken(links, token) {
  if (!TOKEN.test(String(token || ''))) return null;
  for (const [id, t] of Object.entries(links || {})) if (t === token) return id;
  return null;
}

// The days the page starts with when the consumer has not chosen yet: every day for 7 a week, otherwise
// spread over the week (Mon Wed Fri for 3). Only a starting point; they change it.
const SPREAD = { 1: [3], 2: [2, 5], 3: [1, 3, 5], 4: [1, 2, 4, 5], 5: [1, 2, 3, 4, 5], 6: [1, 2, 3, 4, 5, 6], 7: [0, 1, 2, 3, 4, 5, 6] };
export function startDays(perWeek) { return (SPREAD[Math.max(1, Math.min(7, perWeek | 0))] || []).slice(); }

// Clean what the page sends: only tasks in this plan, only days 0 to 6, no repeats.
export function cleanDays(plan, days) {
  const out = {};
  const keys = new Set();
  (plan.sections || []).forEach((s, si) => s.tasks.forEach(t => { if (t.mins) keys.add(taskKey(si, t.name)); }));
  for (const [k, v] of Object.entries(days && typeof days === 'object' ? days : {})) {
    if (!keys.has(k) || !Array.isArray(v)) continue;
    out[k] = [...new Set(v.map(Number).filter(d => Number.isInteger(d) && d >= 0 && d <= 6))].sort();
  }
  return out;
}

// Hours worked each day this month from the WellSky tally. covered = every day from the 1st is in the tally.
export function usedThisMonth(ledger, consumerName, today) {
  const ym = today.slice(0, 7), k = W.nameKey(consumerName);
  const byDay = {};
  for (const x of Object.values((ledger && ledger.logs) || {})) {
    if (W.nameKey(x.consumer) !== k || x.clockIn.slice(0, 7) !== ym) continue;
    const d = +x.clockIn.slice(8, 10);
    byDay[d] = Math.round(((byDay[d] || 0) + x.hours) * 100) / 100;
  }
  let countedFrom = null, covered = true;
  for (let d = ym + '-01'; d < today; d = addDays(d, 1)) {
    if (ledger && ledger.days && ledger.days[d]) { if (!countedFrom) countedFrom = d; }
    else { covered = false; countedFrom = null; }
  }
  return { byDay, covered, countedFrom: covered ? ym + '-01' : countedFrom };
}

// Everything the page shows. plan = statePlans.plans[id]; consumer = hub consumer; saved = myMonthPlans[id].
export function view({ plan, consumer, saved, ledger, nowMs }) {
  const today = chiDate(nowMs), ym = today.slice(0, 7);
  const y = +ym.slice(0, 4), mo = +ym.slice(5, 7);
  const dim = new Date(Date.UTC(y, mo, 0)).getUTCDate(), firstDow = new Date(Date.UTC(y, mo - 1, 1)).getUTCDay();
  const days = {};
  const sections = (plan.sections || []).map((s, si) => ({
    units: s.units,
    tasks: s.tasks.map(t => {
      const key = taskKey(si, t.name);
      if (t.mins) days[key] = saved && saved.days && Array.isArray(saved.days[key]) ? saved.days[key] : startDays(t.perWeek);
      return t.mins ? { key, name: t.name, mins: t.mins, perWeek: t.perWeek } : { key, name: t.name, unitsMonth: t.unitsMonth };
    }),
  }));
  const first = String(consumer && consumer.name || plan.consumer || '').trim().split(/\s+/)[0] || '';
  return {
    first, month: MONTHS[mo - 1], ym, today, day: +today.slice(8, 10), daysInMonth: dim, firstDow,
    approvedUnits: plan.units, approvedHours: plan.units / 4,
    planStart: plan.start, planEnd: plan.end, planEnded: plan.end < today,
    sections, days, chosen: !!(saved && saved.days), savedAt: saved && saved.at || null,
    used: usedThisMonth(ledger, (consumer && consumer.name) || plan.consumer, today),
    officePhone: OFFICE_PHONE,
  };
}

// deps = { db: { query(text, params) -> { rows } }, now?: () => ms }
export function createMyMonth(deps) {
  const AG = 'caring-companions-cds';
  const q = async (t, p = []) => (await deps.db.query(t, p)).rows;
  const now = () => (deps.now ? deps.now() : Date.now());
  const load = async keys => Object.fromEntries((await q('select data_key, data_value from agency_data where agency_id=$1 and data_key = any($2)', [AG, keys])).map(r => [r.data_key, r.data_value]));
  async function find(token) {
    const s = await load(['myMonthLinks', 'statePlans', 'consumers']);
    const id = byToken(s.myMonthLinks, token);
    if (!id) return { error: 'This link is not working. Call us at ' + OFFICE_PHONE + ' for a new one.', status: 404 };
    const consumers = Array.isArray(s.consumers) ? s.consumers : Object.values(s.consumers || {});
    const consumer = consumers.find(c => c && String(c.id) === id);
    if (!consumer || /^(inactive|closed|ended|discharged)$/i.test(String(consumer.status || ''))) return { error: 'This link is not working. Call us at ' + OFFICE_PHONE + '.', status: 404 };
    const plan = s.statePlans && s.statePlans.plans && s.statePlans.plans[id];
    if (!plan) return { error: 'Your care plan is not in yet. Call us at ' + OFFICE_PHONE + '.', status: 404 };
    return { id, consumer, plan };
  }
  async function get(token) {
    const f = await find(token); if (f.error) return f;
    const s = await load(['myMonthPlans', 'unitsLedger']);
    return { ok: true, view: view({ plan: f.plan, consumer: f.consumer, saved: (s.myMonthPlans || {})[f.id], ledger: s.unitsLedger, nowMs: now() }) };
  }
  async function save(token, days) {
    const f = await find(token); if (f.error) return f;
    const rec = { days: cleanDays(f.plan, days), at: new Date(now()).toISOString() };
    // one consumer's row inside the object, so two people saving at once never undo each other
    await q(`insert into agency_data (agency_id, data_key, data_value) values ($1, 'myMonthPlans', jsonb_build_object($2::text, $3::jsonb))
             on conflict (agency_id, data_key) do update set data_value = coalesce(agency_data.data_value, '{}'::jsonb) || jsonb_build_object($2::text, $3::jsonb)`,
      [AG, f.id, JSON.stringify(rec)]);
    return { ok: true, savedAt: rec.at };
  }
  return { get, save };
}
