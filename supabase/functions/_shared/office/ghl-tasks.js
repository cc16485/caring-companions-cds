// Follow-ups and to-do items as GoHighLevel Tasks (2026-12-07, Samantha: "Yes, build it"). The office works from
// GoHighLevel's Tasks (on the computer and the phone app) instead of the hub's Follow-ups and To-do tabs.
// The hub keeps doing what GoHighLevel cannot: it still finds the missed calls, voicemails and unanswered texts
// (comms.js), sorts them by need and owner, and closes them when someone calls or texts back. This file only
// mirrors that list into GoHighLevel and reads back what people finish there. Runs after each comms run.
//
//   Follow-ups: each open hub card gets one task on the person's GoHighLevel contact, assigned to the card's
//     owner (comm_center.owners, her setting). The hub closes a card -> the task is marked complete. A person
//     completes the task in GoHighLevel -> the card closes ('done_in_ghl'). Owner, need or "care or safety"
//     changes follow onto the task.
//   To-do: tonight's items on each person's list (todo.js dayList, the Missouri day) become tasks assigned to
//     that person, on one office contact ("CDS Office To-do list"; GoHighLevel tasks must sit on a contact).
//     Completed in GoHighLevel -> checked off on the hub list, and the other way round.
//
// Switch: cds_match_settings 'ghl_tasks' { live, office_contact_id }. Practice only counts. Nothing here texts,
// emails or calls anyone; a task is not a message. The map lives in cds_ghl_tasks (ghl_tasks.sql).
// No em dashes in anything a person reads (her rule).
import { NEED_LABEL } from './comms.js';
import { dayList, moDay } from './todo.js';

export const HUB_FOLLOWUPS = 'https://hub.caringcds.com/#followups';
const MAX_CREATE = 25;              // new tasks per run, so a first run of 72 cards spreads over a few runs
const lc = s => String(s || '').trim().toLowerCase();
const clip = (s, n) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const ten = v => { const d = String(v ?? '').replace(/\D/g, ''); return d.length >= 10 ? d.slice(-10) : ''; };
const phoneOut = p => p ? '(' + p.slice(0, 3) + ') ' + p.slice(3, 6) + '-' + p.slice(6) : '';

// A Missouri wall time on a Missouri day, as a UTC ISO string (handles daylight saving).
export function chicagoTime(day, hhmm) {
  const guess = Date.parse(day + 'T' + hhmm + ':00Z');
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hour12: false, year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(guess));
  const g = Object.fromEntries(parts.map(p => [p.type, p.value]));
  const shown = Date.parse(`${g.year}-${g.month}-${g.day}T${g.hour === '24' ? '00' : g.hour}:${g.minute}:00Z`);
  return new Date(guess + (guess - shown)).toISOString();
}
const shortWhen = iso => new Date(iso).toLocaleString('en-US', { timeZone: 'America/Chicago', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

const EVENT_WORDS = { missed: 'Missed call', voicemail: 'Voicemail', text: 'Text', tried: 'Called back', confirm: 'Check', note: 'Note' };
// One hub follow-up card as a GoHighLevel task: title and body, in plain words.
export function followupTask(t) {
  const need = NEED_LABEL[t.need] || NEED_LABEL.not_sure;
  const who = clip(t.title || (t.kind === 'hidden_number' ? 'Hidden number' : 'Unknown number'), 60);
  const title = (t.urgent ? 'Care or safety today: ' : '') + 'Follow up with ' + who + ' (' + need + ')';
  const lines = [];
  if (t.urgent && t.urgent_why) lines.push(clip(t.urgent_why, 200));
  if (t.phone10) lines.push('Phone: ' + phoneOut(t.phone10));
  const ev = (Array.isArray(t.events) ? t.events : []).slice(-5);
  for (const e of ev) {
    const word = EVENT_WORDS[e.kind] || 'Note';
    const said = e.kind === 'text' && e.text ? ': "' + clip(e.text, 160) + '"' : (e.kind !== 'missed' && e.kind !== 'voicemail' && e.text ? ': ' + clip(e.text, 160) : '');
    lines.push(shortWhen(e.at) + ' · ' + word + said);
  }
  lines.push('This closes by itself when someone on the team calls or texts them back. Mark it done here if it was handled another way.');
  lines.push('In the hub: ' + HUB_FOLLOWUPS);
  return { title: clip(title, 120), body: lines.join('\n') };
}
// When a follow-up task is due: the day someone moved it to ("later this week", 9:00 AM Missouri), else now.
export function followupDue(t, nowMs) {
  if (t.later_until) {
    const d = t.later_until instanceof Date ? t.later_until.toISOString().slice(0, 10) : String(t.later_until).slice(0, 10);
    return chicagoTime(d, '09:00');
  }
  return new Date(nowMs).toISOString();
}

// deps: { db: { query(text, params) -> { rows } }, now?: () => ms,
//         ghl: { users() -> [{ id, email }], createTask(contactId, task) -> id, updateTask(contactId, id, patch),
//                getTask(contactId, id) -> { completed } | null, completeTask(contactId, id), createContact(body) -> id } }
export function createGhlTasks(deps) {
  const now = () => (deps.now ? deps.now() : Date.now());
  const q = async (t, p) => (await deps.db.query(t, p)).rows;
  const one = async (t, p) => (await q(t, p))[0] || null;
  const err = e => String((e && e.message) || e).slice(0, 200);

  async function setting() {
    const r = await one(`select value from cds_match_settings where key='ghl_tasks'`);
    return (r && r.value) || { live: false };
  }
  async function saveSetting(patch) {
    await q(`update cds_match_settings set value = value || $1::jsonb, updated_at = now(), updated_by = 'ghl-tasks' where key='ghl_tasks'`, [JSON.stringify(patch)]);
  }
  const mapRow = (source, id) => one(`select * from cds_ghl_tasks where source=$1 and source_id=$2`, [source, String(id)]);
  async function remember(source, id, r) {
    await q(`insert into cds_ghl_tasks (source, source_id, ghl_task_id, contact_id, assigned_to, title) values ($1,$2,$3,$4,$5,$6)
      on conflict (source, source_id) do nothing`, [source, String(id), r.taskId, r.contactId, r.assignedTo || null, r.title]);
  }
  const markDone = (source, id, by) => q(`update cds_ghl_tasks set done=true, done_by=$3, updated_at=now() where source=$1 and source_id=$2`, [source, String(id), by]);

  // GoHighLevel contact for a card: the newest call or text that named one, else the newest one on that number.
  async function contactFor(t) {
    const ev = (Array.isArray(t.events) ? t.events : []).filter(e => e && e.contactId);
    if (ev.length) return String(ev[ev.length - 1].contactId);
    if (!t.phone10) return null;
    const r = await one(`select ghl_contact_id from cds_comms where phone10=$1 and ghl_contact_id is not null order by at desc limit 1`, [t.phone10]);
    return r ? r.ghl_contact_id : null;
  }

  // ---------- follow-ups ----------
  async function followups(live, users, sum) {
    // Each card already carries its owner (comms.js sortAll, from her comm_center.owners setting).
    const open = await q(`select * from cds_tasks where area='followup' and done_at is null order by due_at`);
    let made = 0;
    for (const t of open) {
      const want = followupTask(t);
      const assignedTo = users[lc(t.owner)] || null;
      const m = await mapRow('followup', t.id);
      if (!m) {
        const contactId = await contactFor(t);
        if (!contactId) { sum.fuNoContact++; continue; }
        if (!live) { sum.fuWouldCreate++; continue; }
        if (made >= MAX_CREATE) { sum.fuNextRun++; continue; }
        try {
          const taskId = String(await deps.ghl.createTask(contactId, { ...want, dueDate: followupDue(t, now()), assignedTo, completed: false }));
          await remember('followup', t.id, { taskId, contactId, assignedTo, title: want.title });
          made++; sum.fuCreated++;
        } catch (e) { sum.errors.push('follow-up ' + t.id + ': ' + err(e)); }
        continue;
      }
      if (m.done) continue;   // finished or removed in GoHighLevel already
      if (!live) continue;
      try {
        const g = await deps.ghl.getTask(m.contact_id, m.ghl_task_id);
        if (!g) { await markDone('followup', t.id, 'deleted'); sum.fuDeletedInGhl++; continue; }
        if (g.completed) {
          // A person finished it in GoHighLevel: the hub card closes too.
          await q(`update cds_tasks set done_at=$2, done_by='GoHighLevel', closed_reason='done_in_ghl' where id=$1 and done_at is null`, [t.id, new Date(now()).toISOString()]);
          await markDone('followup', t.id, 'ghl'); sum.fuClosedFromGhl++; continue;
        }
        if ((m.assigned_to || null) !== assignedTo || m.title !== want.title) {
          await deps.ghl.updateTask(m.contact_id, m.ghl_task_id, { title: want.title, body: want.body, ...(assignedTo ? { assignedTo } : {}) });
          await q(`update cds_ghl_tasks set assigned_to=$3, title=$4, updated_at=now() where source=$1 and source_id=$2`, ['followup', String(t.id), assignedTo, want.title]);
          sum.fuUpdated++;
        }
      } catch (e) { sum.errors.push('follow-up ' + t.id + ': ' + err(e)); }
    }
    // Cards the hub closed (someone texted or called back, Done, Not CDS): their tasks are marked complete.
    const closed = await q(`select m.* from cds_ghl_tasks m join cds_tasks t on t.id::text = m.source_id
      where m.source='followup' and not m.done and t.done_at is not null`, []);
    for (const m of closed) {
      if (!live) { sum.fuWouldComplete++; continue; }
      try { await deps.ghl.completeTask(m.contact_id, m.ghl_task_id); await markDone('followup', m.source_id, 'hub'); sum.fuCompleted++; }
      catch (e) { sum.errors.push('follow-up done ' + m.source_id + ': ' + err(e)); }
    }
  }

  // ---------- to-do ----------
  async function officeContact(live, s) {
    if (s.office_contact_id) return String(s.office_contact_id);
    if (!live) return null;
    const id = String(await deps.ghl.createContact({ firstName: 'CDS Office', lastName: 'To-do list' }));
    await saveSetting({ office_contact_id: id });
    return id;
  }
  async function todos(live, s, users, sum) {
    const day = moDay(now());
    const people = (await q(`select distinct data->>'who' as who from cds_todo where kind='item'`, [])).map(r => lc(r.who)).filter(Boolean);
    let contactId = null;
    for (const who of people) {
      const userId = users[who];
      if (!userId) { sum.tdNoUser.push(who); continue; }
      const rows = await q(`select id, kind, data from cds_todo where data->>'who' = $1 order by id`, [who]);
      const items = [], marks = {};
      for (const x of rows) {
        if (x.kind === 'item') items.push({ id: x.id.slice(2), data: x.data });
        else marks[x.id.slice(2)] = !!(x.data && x.data.done);
      }
      const doneOnce = new Set(Object.keys(marks).filter(k => marks[k]).map(k => k.split('@')[0]));
      const { tonight } = dayList(items, marks, day);
      for (const it of tonight) {
        const once = it.data.when === 'once';
        const key = once ? it.id : it.id + '@' + day;
        const m = await mapRow('todo', key);
        if (it.done) continue;   // checked off on the hub already; the loop below completes its task
        if (m) continue;
        if (!live) { sum.tdWouldCreate++; continue; }
        try {
          contactId = contactId || await officeContact(live, s);
          const title = clip(it.data.t, 120) + (it.late ? ' (late)' : '');
          const body = clip(it.data.how || '', 1200);
          const taskId = String(await deps.ghl.createTask(contactId, { title, body, dueDate: chicagoTime(day, '19:30'), assignedTo: userId, completed: false }));
          await remember('todo', key, { taskId, contactId, assignedTo: userId, title });
          sum.tdCreated++;
        } catch (e) { sum.errors.push('to-do ' + key + ': ' + err(e)); }
      }
      // Both ways for every open to-do task of this person, any day.
      const open = await q(`select * from cds_ghl_tasks where source='todo' and not done and assigned_to=$1`, [userId]);
      for (const m of open) {
        const [itemId, onDay] = m.source_id.split('@');
        const doneInHub = onDay ? !!marks[itemId + '@' + onDay] : doneOnce.has(itemId);
        if (!live) { if (doneInHub) sum.tdWouldComplete++; continue; }
        try {
          if (doneInHub) { await deps.ghl.completeTask(m.contact_id, m.ghl_task_id); await markDone('todo', m.source_id, 'hub'); sum.tdCompleted++; continue; }
          const g = await deps.ghl.getTask(m.contact_id, m.ghl_task_id);
          if (!g) { await markDone('todo', m.source_id, 'deleted'); continue; }
          if (g.completed) {
            // Checked off in GoHighLevel: the same check on the hub list, on that night (one-time items: today).
            const markId = 'm:' + itemId + '@' + (onDay || day);
            await q(`insert into cds_todo (id, kind, data, updated_at, updated_by) values ($1, 'mark', $2::jsonb, now(), 'GoHighLevel')
              on conflict (id) do update set data = excluded.data, updated_at = now(), updated_by = 'GoHighLevel'`,
              [markId, JSON.stringify({ who, done: true, by: 'GoHighLevel', at: new Date(now()).toISOString() })]);
            await markDone('todo', m.source_id, 'ghl'); sum.tdCheckedFromGhl++;
          }
        } catch (e) { sum.errors.push('to-do ' + m.source_id + ': ' + err(e)); }
      }
    }
  }

  async function run() {
    const s = await setting();
    const live = s.live === true;
    const sum = { live, fuCreated: 0, fuWouldCreate: 0, fuNoContact: 0, fuNextRun: 0, fuUpdated: 0, fuClosedFromGhl: 0, fuDeletedInGhl: 0,
      fuCompleted: 0, fuWouldComplete: 0, tdCreated: 0, tdWouldCreate: 0, tdCompleted: 0, tdWouldComplete: 0, tdCheckedFromGhl: 0,
      tdNoUser: [], errors: [] };
    // GoHighLevel users by sign-in email (owners and to-do people are emails). Practice reads nothing from GoHighLevel.
    const users = {};
    if (live) {
      for (const u of await deps.ghl.users()) if (u && u.email && !u.deleted) users[lc(u.email)] = String(u.id);
    } else {
      const known = await q(`select distinct lc from (select lower(owner) lc from cds_tasks where area='followup' and owner is not null
        union select lower(data->>'who') from cds_todo where kind='item') x`, []);
      for (const r of known) users[r.lc] = 'practice:' + r.lc;
    }
    await followups(live, users, sum);
    await todos(live, s, users, sum);
    return sum;
  }
  return { run };
}
