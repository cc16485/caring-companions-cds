// Follow-ups and to-do items as GoHighLevel Tasks (2026-12-07): end to end on a local Postgres copy with a fake
// GoHighLevel. Proves practice writes nothing, live makes one task per open card and per tonight's to-do item,
// both directions of "done", owner changes follow, nothing twice, and a failure is kept, not thrown.
//   node tests/ghl_tasks_test.mjs
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import path from 'path';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { PGlite } = await import(process.env.PGLITE || '/Users/samantha/Claude/Projects/.pglite/node_modules/@electric-sql/pglite/dist/index.js');
const T = await import(ROOT + '/supabase/functions/_shared/office/ghl-tasks.js');

let pass = 0, failN = 0;
const ok = (c, m) => { if (c) pass++; else { failN++; console.log('FAIL', m); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), m + '\n   got:  ' + JSON.stringify(a) + '\n   want: ' + JSON.stringify(b));

const pg = new PGlite();
const strip = s => s.replace(/notify pgrst[^;]*;/g, '').replace(/create extension[^;]*;/g, '');
await pg.exec(readFileSync(ROOT + '/caregiver-match/practice/base.sql', 'utf8'));
await pg.exec(strip(readFileSync(ROOT + '/caregiver_match_phase1.sql', 'utf8')));
await pg.exec(`create table agency_data (id uuid primary key default gen_random_uuid(), agency_id text, data_key text, data_value jsonb, unique (agency_id, data_key));`);
await pg.exec(`do $$ begin if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role nologin; end if; end $$;`);
await pg.exec(strip(readFileSync(ROOT + '/comm_center.sql', 'utf8')));
await pg.exec(strip(readFileSync(ROOT + '/comm_center_step2.sql', 'utf8')));
await pg.exec(strip(readFileSync(ROOT + '/todo.sql', 'utf8')).replace(/update public\.cds_match_settings[\s\S]*?;/, ''));
await pg.exec(`delete from cds_todo`);   // todo.sql brings Katlin's starter list; this test uses its own
const SQL = strip(readFileSync(ROOT + '/ghl_tasks.sql', 'utf8'));
await pg.exec(SQL); await pg.exec(SQL);
ok(true, 'SQL runs twice');
eq((await pg.query(`select value from cds_match_settings where key='ghl_tasks'`)).rows[0].value, { live: false, office_contact_id: null }, 'starts in practice');

// the plain parts
eq(T.chicagoTime('2026-12-08', '19:30'), '2026-12-09T01:30:00.000Z', '7:30 PM Missouri in December is 1:30 UTC next day');
eq(T.chicagoTime('2026-07-08', '19:30'), '2026-07-09T00:30:00.000Z', 'and in summer (daylight saving)');
const ft = T.followupTask({ title: 'Kristie Melton', need: 'evv', urgent: true, urgent_why: 'The text says "no show".', phone10: '4176610997',
  events: [{ at: '2026-12-07T21:52:00Z', kind: 'missed' }, { at: '2026-12-07T22:00:00Z', kind: 'text', text: 'My attendant was a no show' }] });
eq(ft.title, 'Care or safety today: Follow up with Kristie Melton (Clock-in & EVV)', 'task title names the person and the need');
ok(ft.body.includes('Phone: (417) 661-0997') && ft.body.includes('Missed call') && ft.body.includes('Text: "My attendant was a no show"') && ft.body.includes(T.HUB_FOLLOWUPS), 'task body: phone, what happened, hub link');
ok(!/[—–]/.test(ft.title + ft.body), 'no em dashes');

// a fake GoHighLevel
let NOW = Date.parse('2026-12-08T00:00:00Z');   // Mon Dec 7, 6:00 PM Missouri
const tasks = new Map(), contactsMade = []; let failCreate = null, nextId = 1;
const ghl = {
  async users() { return [{ id: 'u-sam', email: 'samantha@mo-care.com' }, { id: 'u-zach', email: 'Zach@caringcds.com' }, { id: 'u-kat', email: 'katlin@mo-care.com' }, { id: 'u-old', email: 'kelly@x.com', deleted: true }]; },
  async createTask(contactId, t) { if (failCreate) throw new Error(failCreate); const id = 't' + nextId++; tasks.set(id, { contactId, ...t }); return id; },
  async updateTask(contactId, id, t) { Object.assign(tasks.get(id), t); },
  async getTask(contactId, id) { return tasks.get(id) || null; },
  async completeTask(contactId, id) { tasks.get(id).completed = true; },
  async createContact(c) { contactsMade.push(c); return 'c-office'; },
};
const job = T.createGhlTasks({ db: { query: (t, p) => pg.query(t, p) }, ghl, now: () => NOW });

// two open cards, one closed card, one with no contact anywhere
const card = async (title, owner, extra = {}) => (await pg.query(`insert into cds_tasks (kind, title, area, phone10, owner, need, events, due_at, dedupe_key, urgent, done_at)
  values ('followup', $1, 'followup', $2, $3, $4, $5::jsonb, now(), $6, $7, $8) returning id`,
  [title, extra.phone || null, owner, extra.need || 'not_sure', JSON.stringify(extra.events || []), 'k-' + title, !!extra.urgent, extra.done || null])).rows[0].id;
const a = await card('Ann Attendant', 'zach@caringcds.com', { need: 'evv', events: [{ at: '2026-12-07T23:00:00Z', kind: 'missed', contactId: 'c-ann' }] });
const b = await card('Bob Family', 'samantha@mo-care.com', { need: 'pay', phone: '4175550002', events: [{ at: '2026-12-07T23:10:00Z', kind: 'text', text: 'Where is my check' }] });
await pg.query(`insert into cds_comms (id, channel, direction, at, phone10, ghl_contact_id) values ('m1', 'sms', 'inbound', now(), '4175550002', 'c-bob')`);
await card('Old Closed', 'zach@caringcds.com', { done: new Date().toISOString(), events: [{ at: '2026-12-01T00:00:00Z', kind: 'missed', contactId: 'c-old' }] });
await card('Nobody Known', 'zach@caringcds.com', { phone: '4175559999', events: [{ at: '2026-12-07T23:20:00Z', kind: 'missed' }] });
// Katlin: one every-night item (Mon-Fri), one one-time item due today, one done already tonight
await pg.query(`insert into cds_todo (id, kind, data) values
  ('i:night1','item','{"who":"katlin@mo-care.com","when":"days","days":[1,2,3,4,5],"t":"Call the leads that are ready","how":"Talk with the consumer."}'),
  ('i:once1','item','{"who":"katlin@mo-care.com","when":"once","date":"2026-12-07","t":"START DATE: Monica Fisher","how":"1. Authorization in WellSky"}'),
  ('i:night2','item','{"who":"katlin@mo-care.com","when":"days","days":[1],"t":"Enter the EVV form fixes"}'),
  ('m:night2@2026-12-07','mark','{"who":"katlin@mo-care.com","done":true}')`);

// PRACTICE
let r = await job.run();
eq([r.live, r.fuWouldCreate, r.fuNoContact, r.tdWouldCreate, tasks.size, contactsMade.length], [false, 2, 1, 2, 0, 0], 'practice counts and writes nothing ' + JSON.stringify(r));
eq((await pg.query(`select count(*)::int n from cds_ghl_tasks`)).rows[0].n, 0, 'practice remembers nothing');

// LIVE
await pg.query(`update cds_match_settings set value = '{"live": true, "office_contact_id": null}'::jsonb where key='ghl_tasks'`);
r = await job.run();
eq([r.fuCreated, r.fuNoContact, r.tdCreated, r.errors.length], [2, 1, 2, 0], 'live: two follow-up tasks, two to-do tasks ' + JSON.stringify(r));
const all = [...tasks.entries()];
const ta = all.find(([, t]) => t.contactId === 'c-ann'), tb = all.find(([, t]) => t.contactId === 'c-bob');
ok(ta && ta[1].assignedTo === 'u-zach' && ta[1].title === 'Follow up with Ann Attendant (Clock-in & EVV)', 'Ann\'s card: on her contact, assigned to Zach (email case ignored)');
ok(tb && tb[1].assignedTo === 'u-sam' && tb[1].body.includes('Where is my check'), 'Bob\'s card: contact found from his number, assigned to Samantha');
ok(!all.some(([, t]) => t.contactId === 'c-old'), 'a closed card gets no task');
eq(contactsMade, [{ firstName: 'CDS Office', lastName: 'To-do list' }], 'the office contact made once, name only');
eq((await pg.query(`select value->>'office_contact_id' v from cds_match_settings where key='ghl_tasks'`)).rows[0].v, 'c-office', 'and remembered');
const todoTasks = all.filter(([, t]) => t.contactId === 'c-office').map(([, t]) => [t.title, t.assignedTo, t.dueDate]);
eq(todoTasks.sort(), [['Call the leads that are ready', 'u-kat', '2026-12-08T01:30:00.000Z'], ['START DATE: Monica Fisher', 'u-kat', '2026-12-08T01:30:00.000Z']].sort(), 'tonight\'s open items for Katlin, due 7:30 PM Missouri; the one she already did is left out');

// next run: nothing twice
NOW += 5 * 60000; r = await job.run();
eq([r.fuCreated, r.tdCreated, tasks.size], [0, 0, 4], 'next run: nothing twice');

// the hub closes Bob's card (someone texted back): his task is completed
await pg.query(`update cds_tasks set done_at=now(), closed_reason='texted' where id=$1`, [b]);
NOW += 5 * 60000; r = await job.run();
ok(tb && tasks.get(tb[0]).completed === true && r.fuCompleted === 1, 'hub closed the card: GoHighLevel task completed');
eq((await pg.query(`select done, done_by from cds_ghl_tasks where source='followup' and source_id=$1`, [String(b)])).rows[0], { done: true, done_by: 'hub' }, 'remembered as done by the hub');

// someone completes Ann's task in GoHighLevel: her hub card closes
tasks.get(ta[0]).completed = true;
NOW += 5 * 60000; r = await job.run();
eq((await pg.query(`select closed_reason, done_by from cds_tasks where id=$1`, [a])).rows[0], { closed_reason: 'done_in_ghl', done_by: 'GoHighLevel' }, 'done in GoHighLevel closes the hub card');
eq(r.fuClosedFromGhl, 1, 'counted');

// an owner change follows onto the task
const c = await card('Cara Consumer', 'zach@caringcds.com', { events: [{ at: '2026-12-08T00:20:00Z', kind: 'missed', contactId: 'c-cara' }] });
NOW += 5 * 60000; await job.run();
const tc = [...tasks.entries()].find(([, t]) => t.contactId === 'c-cara');
await pg.query(`update cds_tasks set owner='samantha@mo-care.com', urgent=true where id=$1`, [c]);
NOW += 5 * 60000; r = await job.run();
ok(tasks.get(tc[0]).assignedTo === 'u-sam' && tasks.get(tc[0]).title.startsWith('Care or safety today: ') && r.fuUpdated === 1, 'owner and care or safety follow onto the task');

// Katlin checks off "Call the leads" in GoHighLevel: the hub list shows it done tonight
const tNight = [...tasks.entries()].find(([, t]) => t.title === 'Call the leads that are ready');
tasks.get(tNight[0]).completed = true;
NOW += 5 * 60000; r = await job.run();
eq((await pg.query(`select data->>'done' d, updated_by from cds_todo where id='m:night1@2026-12-07'`)).rows[0], { d: 'true', updated_by: 'GoHighLevel' }, 'done in GoHighLevel checks it off on the hub, that night');
// she checks off the one-time item on the hub instead: its task is completed
const tOnce = [...tasks.entries()].find(([, t]) => t.title === 'START DATE: Monica Fisher');
await pg.query(`insert into cds_todo (id, kind, data) values ('m:once1@2026-12-07','mark','{"who":"katlin@mo-care.com","done":true}')`);
NOW += 5 * 60000; r = await job.run();
ok(tasks.get(tOnce[0]).completed === true && r.tdCompleted === 1, 'done on the hub completes the GoHighLevel task');

// Tuesday night: a new task for the every-night item, none for Monday-only or the finished one-time item
NOW = Date.parse('2026-12-09T00:00:00Z');
r = await job.run();
const tue = [...tasks.values()].filter(t => t.contactId === 'c-office' && t.dueDate === '2026-12-09T01:30:00.000Z').map(t => t.title);
eq(tue, ['Call the leads that are ready'], 'next night: only that night\'s item');

// a create that fails is kept in errors and tried again next run
failCreate = 'GoHighLevel 500 on /contacts/{id}/tasks: down';
await card('Dee Down', 'zach@caringcds.com', { events: [{ at: '2026-12-09T00:01:00Z', kind: 'missed', contactId: 'c-dee' }] });
NOW += 5 * 60000; r = await job.run();
ok(r.errors.some(e => e.includes('500')) && !(await pg.query(`select 1 from cds_ghl_tasks where contact_id is null`)).rows.length, 'failure kept with why');
failCreate = null; NOW += 5 * 60000; r = await job.run();
ok([...tasks.values()].some(t => t.contactId === 'c-dee') && r.fuCreated === 1, 'tried again and made');

// a person with no GoHighLevel login is named, not guessed
await pg.query(`insert into cds_todo (id, kind, data) values ('i:nouser1','item','{"who":"nobody@x.com","when":"days","days":[0,1,2,3,4,5,6],"t":"x"}')`);
NOW += 5 * 60000; r = await job.run();
eq(r.tdNoUser, ['nobody@x.com'], 'no login: listed, no task');

// source rules
const src = readFileSync(ROOT + '/supabase/functions/_shared/office/ghl-tasks.js', 'utf8');
ok(!/[—–]/.test(src.replace(/\/\/.*$/gm, '')), 'no em dashes in ghl-tasks.js');
ok(!/tags|customFields|conversations|sendMessage/.test(src.replace(/\/\/.*$/gm, '')), 'no tags, fields or messages in ghl-tasks.js');

console.log(`\n${pass} passed, ${failN} failed`);
process.exit(failN ? 1 : 0);
