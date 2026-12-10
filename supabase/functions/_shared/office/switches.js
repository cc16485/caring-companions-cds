// The CDS switches card (2026-10-20, Samantha: "build the CDS switches card ... only me can change
// them for now (Zach in March, Krystal view only), and include the Caregiver Match messages switch
// with the stronger warning").
//
// The switches live in cds_match_settings, which the hub page may not read or write. The server
// function cds-switches wraps this file: any signed-in CDS hub user can SEE them; only an email in
// setting switch_owners can CHANGE one. Every change is written to cds_audit (who, when, from, to).
// Only the on/off of these seven; recipients, hours and owners are not changeable here.
// No em dashes in anything a person reads (her rule).
//
// 2026-10-22, Communication Center step 2: "Who owns each need" (setting comm_center.owners), on
// the same page and under the same rule: anyone signed in sees it, only a switch owner changes it.
import { NEEDS } from './comms.js';

export const DEFAULT_OWNERS = ['samantha@mo-care.com', 'samantha@caringcds.com'];
const firstName = e => { const n = String(e || '').split('@')[0].replace(/[^a-z]/gi, ''); return n ? n[0].toUpperCase() + n.slice(1).toLowerCase() : ''; };
const listNames = a => { const u = [...new Set(a.filter(Boolean))]; return u.length < 2 ? (u[0] || 'nobody') : u.slice(0, -1).join(', ') + ' and ' + u[u.length - 1]; };

// key = cds_match_settings key; field 'live' means value.live, null means the value itself is true/false.
export const SWITCHES = [
  { key: 'lead_alerts', field: 'live', label: 'New lead alerts',
    does: v => 'Emails ' + listNames((v.recipients || []).map(r => r.name)) + ' the moment a website lead comes in. Texts them weekdays '
      + hour(v.text_from ?? 9) + ' to ' + hour(v.text_until ?? 16) + ', plus one reminder after ' + (v.reminder_minutes || 30) + ' minutes if nobody has called.',
    on: 'Website leads will start alerting the office again by email and text.', off: 'Website leads will not alert anyone. The morning email still lists them.' },
  { key: 'morning_email', field: 'live', label: '8am morning email',
    does: v => 'Emails the "Do this first" list to ' + listNames((v.emails || []).map(firstName)) + ' at 8am on weekdays.',
    on: 'The 8am email starts again tomorrow morning on the next weekday.', off: 'No 8am email until it is turned back on.' },
  { key: 'lead_ghl', field: 'live', label: 'Website leads into GoHighLevel',
    does: () => 'Adds each new website lead to GoHighLevel with name, phone and email only. No tags, and nothing is sent to them.',
    on: 'New website leads will be added to GoHighLevel within about 2 minutes. Nothing is sent to them.', off: 'New website leads will not be added to GoHighLevel. Contacts already added stay.' },
  { key: 'attendant_check', field: 'live', label: 'Attendant check in the morning email',
    does: () => 'Adds the "Check against WellSky" lists to the 8am email. The Attendants page shows them either way.',
    on: 'The 8am email will include the attendant check.', off: 'The 8am email will leave out the attendant check. The Attendants page still shows it.' },
  { key: 'wellsky_check', field: 'live', label: 'WellSky check in the morning email',
    does: () => 'Adds long shifts, open shifts and authorization hours from the daily WellSky check to the 8am email.',
    on: 'The 8am email will include the WellSky check.', off: 'The 8am email will leave out the WellSky check. The hub still shows it.' },
  { key: 'office_alerts', field: 'live', label: 'Caregiver sign-up alerts',
    does: v => 'Emails ' + listNames((v.emails || []).map(firstName)) + ' when someone signs up on findcdscaregivers.com.',
    on: 'The office will be emailed about each new caregiver sign-up.', off: 'No sign-up emails. Sign-ups still become to-dos in Caregiver Match.' },
  { key: 'packet_alerts', field: 'live', label: 'Attendant application alerts',
    does: v => 'Emails ' + listNames((v.recipients || []).map(r => r.name)) + ' the moment an attendant signs Step 1 ("run EDL and FCSR"). Texts them too on weekdays 9am to 4pm.',
    on: 'The office will be told the moment an attendant signs Step 1.', off: 'No Step 1 alerts. The to-do still appears on the Dashboard and in Active Attendants.' },
  { key: 'packet_messages', field: 'live', label: 'Attendant application texts', warn: 'This one reaches attendants.',
    does: () => 'Texts and emails attendants who apply at caringcds.com/apply: their private link, the orientation and handbook links after Step 1, up to 2 reminders, and "your checks are clear". While off, they wait in Messages.',
    on: 'Attendants who apply will get their texts and emails.', off: 'Attendant texts and emails will wait in Messages instead of being sent.' },
  { key: 'fcsr_notices', field: 'live', label: 'FCSR notices to attendants', warn: 'This one reaches attendants.',
    does: () => 'When the office records that an FCSR came back with something and presses Save and send, texts and emails the attendant: the Good Cause Waiver steps, or that the EDL means they cannot work in CDS. Plus one waiver reminder text 3 weeks later. While off, they wait in Messages.',
    on: 'Attendants will get the FCSR notice the office sends from their profile.', off: 'FCSR notices will wait in Messages instead of being sent.' },
  { key: 'id_room', field: 'live', label: 'ID check video room texts', warn: 'This one reaches attendants.',
    does: v => 'When an attendant books their 5-minute ID check, texts and emails them the time and the video room link, then texts the link again about 15 minutes before. '
      + (v.url ? 'Room link saved below.' : 'No room link saved yet: add it below first.') + ' While off, they wait in Messages.',
    on: 'Attendants who book an ID check will get the room link by text and email.', off: 'ID check room texts will wait in Messages instead of being sent.' },
  { key: 'enroll_alerts', field: 'live', label: 'Enrollment packet alerts',
    does: v => 'Emails ' + listNames((v.recipients || []).map(r => r.name)) + ' the moment a consumer signs every form in their enrollment packet ("sign 2678 and 2827 as agent"). Texts them too on weekdays 9am to 4pm.',
    on: 'The office will be told the moment a consumer signs their enrollment packet.', off: 'No enrollment packet alerts. The to-do still appears, and the lead shows it is signed.' },
  { key: 'enroll_messages', field: 'live', label: 'Enrollment packet texts', warn: 'This one reaches consumers.',
    does: () => 'Texts and emails consumers their private enrollment packet link when the office presses Send enrollment packet on a lead, and up to 2 reminders. While off, they wait in Messages.',
    on: 'Consumers will get their enrollment packet link by text and email.', off: 'Enrollment packet texts and emails will wait in Messages instead of being sent.' },
  { key: 'oig_check', field: 'live', label: 'Automatic OIG check',
    does: () => 'Checks attendants against the OIG exclusion list when they sign Step 1 and every month on the 11th. On: a clear result counts as their OIG check, and a possible match becomes a to-do. Off: it still checks and saves results on Active Attendants, nothing more.',
    on: 'Clear OIG results will count as the OIG check, and possible matches will become to-dos.', off: 'OIG results will be saved on Active Attendants only. Run OIG by hand.' },
  { key: 'messages_live', field: null, label: 'Caregiver Match messages', warn: 'This one reaches caregivers and families.',
    does: () => 'Lets Caregiver Match text and email caregivers and families. While off, messages wait in Messages (the office\'s test phones still get them).',
    on: 'From now on, texts and emails written in Caregiver Match go to real caregivers and families.', off: 'Caregiver Match messages will wait in Messages instead of being sent.' },
  { key: 'consumer_forms', field: 'live', label: 'Missouri forms texts', warn: 'This one reaches consumers.',
    does: () => 'Texts and emails a consumer their private link when the office presses Send on their profile: rights and responsibilities, office details, and the yearly pandemic policy. While off, they wait in Messages.',
    on: 'Consumers will get their Missouri form links by text and email.', off: 'Missouri form texts and emails will wait in Messages instead of being sent.' },
  { key: 'medicaid_messages', field: 'live', label: 'Starting texts to families', warn: 'This one reaches families.',
    does: () => 'Sends the after-call text or email and the Medicaid application instructions a coordinator reviews and presses Send for, from a lead or a Starting profile. While off, they wait in Messages.',
    on: 'Families will get the after-call messages and Medicaid application instructions when a coordinator presses Send.', off: 'After-call messages and Medicaid application instructions will wait in Messages instead of being sent.' },
  { key: 'apply_questions', field: 'live', label: 'Missouri questions on the attendant application',
    does: () => 'Asks 3 more questions on caringcds.com/apply: legal guardian or conservator, gets CDS themself, ever involved in Medicaid fraud. A Yes stops the application with a short message, like husband or wife does.',
    on: 'New applications will ask the 3 Missouri questions.', off: 'The application will not ask the 3 Missouri questions.' },
  { key: 'comm_center', field: 'live', label: 'Follow-ups on Today and the 8am email',
    does: () => 'Missed calls and texts nobody answered, read from GoHighLevel every 5 minutes, show on Today and in the 8am email. The Follow-ups page shows them either way. Nothing is ever sent to anyone.',
    on: 'Today and the 8am email will list calls and texts to follow up.', off: 'Today and the 8am email will leave them out. The Follow-ups page still shows them.' },
  { key: 'call_notes', field: 'live', label: 'Call notes from recorded calls',
    does: v => 'After each answered call on the CDS lines of ' + (v.min_seconds || 60) + ' seconds or more, reads GoHighLevel\u2019s transcript and writes a short note and a suggested call back date for the person. The note waits on their profile and on Leads until someone presses OK; nothing is saved to the person or sent to anyone before that.',
    on: 'New recorded calls will get a note to check within about 10 minutes.', off: 'No new call notes. Notes already made stay where they are.' },
  { key: 'voicemail_leads', field: 'live', label: 'Text when a voicemail sounds like a new lead',
    does: v => 'Every voicemail on the CDS lines is read. When one sounds like someone new asking about CDS, ' + ((v.emails || []).map(firstName).join(' and ') || 'nobody yet') + ' get' + ((v.emails || []).length === 1 ? 's' : '') + ' a text with a private link to hear it and call back, weekdays 9am to 4pm (later ones wait for 9am). No text if someone already called them back. Nothing is sent to the caller. While off, the texts are written as practice only.',
    on: 'The next voicemail that sounds like a new lead will text Samantha and Zach.', off: 'No voicemail texts. Voicemails are still read, and Follow-ups shows what they said.' },
  { key: 'open_shift_texts', field: 'live', label: 'Never clocked out texts', warn: 'This one reaches consumers.',
    does: () => 'Texts the consumer once when a WellSky shift has a clock in and no clock out for 8 hours, or was clocked out the next day (ran overnight); a same-day shift over 8 hours with a real clock out is paid, no text: the attendant, the day, the times, that it will not be paid until we know the real hours worked, and the EVV form link (due Saturday at midnight). Only 9am to 6pm. Shifts with no clock in at all are left alone. While off, the texts are written as practice only.',
    on: 'Consumers will get a text about shifts with no clock out.', off: 'No clock out texts. They are written as practice only.' },
  { key: 'units_texts', field: 'live', label: 'Hours texts to consumers', warn: 'This one reaches consumers.',
    does: () => 'Texts the consumer (never the attendant) their own hours from the daily WellSky email: every Monday from 10am, hours used this month, hours left, and about how many a day that leaves; and once a month when they reach 75%, 90% and all of their approved hours, a heads up that time past their approved hours cannot be paid. They set the schedule, this only helps them plan. 9am to 6pm. While off, the texts are written as practice only.',
    on: 'Consumers will get the Monday hours update and the low hours heads up.', off: 'No hours texts. They are written as practice only.' },
  { key: 'lead_texts', field: 'live', label: 'Texting new website leads', warn: 'This one reaches families.',
    does: () => 'When someone fills out a form on our websites, the text helper texts them from the CDS line, asks one question at a time to see if CDS fits, and ends by saying Samantha will call the consumer (with their name and date of birth so Medicaid can be checked first). It never says it is a person and never uses the word AI. Monday to Saturday, 9am to 7pm. STOP ends it. While off, each text waits on the lead for someone to press Send.',
    on: 'New website leads will be texted by themselves, 9am to 7pm.', off: 'Texts to new website leads will wait on the lead for someone to press Send.' },
  { key: 'welcome_texts', field: 'live', label: 'Welcome texts to new consumers', warn: 'This one reaches consumers and attendants.',
    does: () => 'Warm texts at real moments from the day a consumer says yes to their first month: welcome, the orientation link once the packet is signed (and one reminder before the start date), a good-morning text on the first day to the consumer and the attendant, "how did it go" that evening, check-ins at 1, 2 and 4 weeks, and the attendant\'s first payday. 9am to 7pm. While off, each one waits on the profile for someone to press Send.',
    on: 'Welcome texts will go to new consumers and their attendants by themselves.', off: 'Welcome texts will wait on the profile for someone to press Send.' },
  { key: 'coordinator_texts', field: 'live', label: "The Coordinator's texts and answers", warn: 'This one reaches consumers, attendants and leads.',
    does: () => 'Clock-in help 3 days before a start date, "has the state called" 14 days after a referral, a check-in on the day someone said they would do something, and short answers when someone texts back after one of these. Anything a person must decide (Medicaid, hours, pay, a worry, someone upset) goes to My Week and the 4:30 email instead, and nothing is texted. Monday to Saturday, 9am to 7pm, only texts written after this is turned on. While off, each one waits on the profile for someone to press Send.',
    on: "The Coordinator's texts and answers will go by themselves, 9am to 7pm, Monday to Saturday.", off: "The Coordinator's texts and answers will wait on the profile for someone to press Send." },
  { key: 'fax_sends', field: 'live', label: 'The Coordinator faxes tax forms',
    does: () => 'Once a consumer\'s signed SS-4, 2643A or 2827 is saved in Tax Setup, the Coordinator faxes it with the same one-click fax as the Fax it now button: the same fax numbers, the SS-4 only with no EIN on file, the Missouri forms only once the EIN is in. Once per form, never twice, Monday to Friday 8am to 4pm. One-click fax must be on too. While off, each one waits on the profile for someone to press Send.',
    on: 'Signed tax forms will be faxed by themselves, weekdays 8am to 4pm.', off: 'Tax form faxes will wait on the profile for someone to press Send.' },
  { key: 'packet_sends', field: 'live', label: 'The Coordinator sends packets', warn: 'This one reaches consumers and attendants.',
    does: () => 'When a Starting row says Send the packet, or Text the attendant the application, and a phone or email is on file, the Coordinator sends it with the same button the hub has. Once per person, never twice, Monday to Saturday 9am to 7pm. The Enrollment packet texts and Attendant application texts switches still apply. While off, each one waits on the profile for someone to press Send.',
    on: 'Packets will go out by themselves, 9am to 7pm, Monday to Saturday.', off: 'Packets will wait on the profile for someone to press Send.' },
  { key: 'checkin_calls', field: 'live', label: 'Monthly check-in calls', warn: 'This one calls consumers.',
    does: () => 'On the 1st of each month (through the 7th for anyone not called yet), 10am to 5pm, every active consumer with a phone gets one automated check-in call from 417-218-2888: the Caring Companions check-in line asks the 7 monthly questions. A finished call is saved as that month\'s check-in. Any concern, change or request becomes a follow-up card to call them back. No answer: the month stays open on Today for the office. While off, nobody is called.',
    on: 'Active consumers will get the check-in call starting on the 1st.', off: 'No check-in calls. The office makes the monthly calls.' },
];
function hour(h) { h = +h; return (h % 12 || 12) + (h < 12 ? 'am' : 'pm'); }

export class SwitchError extends Error { constructor(m, status = 400) { super(m); this.status = status; } }

// deps: { db: { query(text, params) -> { rows } }, now?: () => ms }
export function createSwitches(deps) {
  const q = async (t, p) => (await deps.db.query(t, p)).rows;
  const one = async (t, p) => (await q(t, p))[0] || null;
  const now = () => new Date(deps.now ? deps.now() : Date.now()).toISOString();
  async function owners() {
    const r = await one(`select value from cds_match_settings where key='switch_owners'`);
    const v = r && Array.isArray(r.value) ? r.value : DEFAULT_OWNERS;
    return v.map(e => String(e).trim().toLowerCase());
  }
  const isOn = (sw, value) => sw.field ? !!(value && value[sw.field] === true) : value === true;

  async function list(email) {
    const can = (await owners()).includes(String(email || '').toLowerCase());
    const rows = await q(`select key, value, updated_at, updated_by from cds_match_settings where key = any($1)`, [SWITCHES.map(s => s.key)]);
    const last = await q(`select distinct on (target) target, actor, at, detail from cds_audit where action='switch' order by target, at desc`);
    const cc = rows.find(x => x.key === 'comm_center');
    const room = rows.find(x => x.key === 'id_room');
    return { canChange: can, needOwners: needOwnersOf(cc ? cc.value : null), idRoom: room ? { url: String((room.value || {}).url || '') } : null, switches: SWITCHES.map(sw => {
      const r = rows.find(x => x.key === sw.key);
      const l = last.find(x => x.target === sw.key);
      const value = r ? r.value : null;
      return { key: sw.key, label: sw.label, warn: sw.warn || '', ready: !!r, on: r ? isOn(sw, value) : false,
               does: sw.does(value && typeof value === 'object' ? value : {}), confirmOn: sw.on, confirmOff: sw.off,
               last: l ? { by: firstName(l.actor), at: l.at, to: l.detail && l.detail.to } : (r ? { by: '', at: r.updated_at, script: r.updated_by || '' } : null) };
    }) };
  }

  async function set(email, key, on) {
    email = String(email || '').toLowerCase();
    if (!(await owners()).includes(email)) throw new SwitchError('Only Samantha can change switches.', 403);
    const sw = SWITCHES.find(s => s.key === key);
    if (!sw) throw new SwitchError('That is not one of the switches.');
    if (typeof on !== 'boolean') throw new SwitchError('Say on or off.');
    const r = await one(`select value from cds_match_settings where key=$1`, [key]);
    if (!r) throw new SwitchError('This switch is not set up yet, so it cannot be changed here.');
    const was = isOn(sw, r.value);
    const value = sw.field ? Object.assign({}, r.value, { [sw.field]: on }) : on;
    await q(`update cds_match_settings set value=$2::jsonb, updated_at=$3, updated_by=$4 where key=$1`, [key, JSON.stringify(value), now(), email]);
    await q(`insert into cds_audit (actor, action, target, detail) values ($1, 'switch', $2, $3::jsonb)`,
      [email, key, JSON.stringify({ from: was ? 'on' : 'off', to: on ? 'on' : 'off', label: sw.label })]);
    return { ok: true, key, on, message: 'Done. Turned ' + (on ? 'on' : 'off') + ' by ' + firstName(email) + '.' };
  }

  // Who owns each need. A new follow-up card goes to this person; moving one card never changes this.
  function needOwnersOf(v) {
    if (!v || typeof v !== 'object') return null;
    const people = (Array.isArray(v.people) ? v.people : []).map(p => ({ email: String(p.email || '').toLowerCase(), name: p.name || firstName(p.email) })).filter(p => p.email);
    const owners = v.owners || {};
    return { people, needs: NEEDS.map(n => ({ key: n.key, label: n.label, owner: owners[n.key] ? String(owners[n.key]).toLowerCase() : '' })) };
  }
  async function setNeedOwner(email, need, owner) {
    email = String(email || '').toLowerCase();
    if (!(await owners()).includes(email)) throw new SwitchError('Only Samantha can change who owns each need.', 403);
    if (!NEEDS.some(n => n.key === need)) throw new SwitchError('That is not one of the needs.');
    const r = await one(`select value from cds_match_settings where key='comm_center'`);
    if (!r) throw new SwitchError('Follow-ups are not set up yet, so this cannot be changed here.');
    owner = String(owner || '').toLowerCase();
    const no = needOwnersOf(r.value);
    if (owner && !no.people.some(p => p.email === owner)) throw new SwitchError('Pick someone from the list.');
    const was = (r.value.owners || {})[need] || '';
    await q(`update cds_match_settings set value = jsonb_set(value, '{owners}', coalesce(value->'owners','{}'::jsonb) || jsonb_build_object($2::text, $3::text)),
             updated_at=$4, updated_by=$5 where key=$1`, ['comm_center', need, owner || null, now(), email]);
    await q(`insert into cds_audit (actor, action, target, detail) values ($1, 'need_owner', $2, $3::jsonb)`,
      [email, need, JSON.stringify({ from: was || null, to: owner || null })]);
    const label = NEEDS.find(n => n.key === need).label;
    const name = owner ? (no.people.find(p => p.email === owner).name) : 'nobody';
    return { ok: true, message: 'Done. New ' + label + ' cards go to ' + name + '.' };
  }

  // The GoHighLevel Meeting Room link for the 5-minute ID check (2026-10-27). Pasted here by Samantha,
  // so the passcode in the link never goes through anyone else. Empty clears it.
  async function setRoomLink(email, url) {
    email = String(email || '').toLowerCase();
    if (!(await owners()).includes(email)) throw new SwitchError('Only Samantha can change the room link.', 403);
    url = String(url || '').trim();
    if (url && !/^https:\/\/[^\s<>"']+$/.test(url)) throw new SwitchError('Paste the whole room link, starting with https://');
    if (url.length > 400) throw new SwitchError('That link is too long.');
    const r = await one(`select value from cds_match_settings where key='id_room'`);
    if (!r) throw new SwitchError('The ID check room is not set up yet, so this cannot be changed here.');
    const was = String((r.value || {}).url || '');
    await q(`update cds_match_settings set value = value || jsonb_build_object('url', $2::text), updated_at=$3, updated_by=$4 where key=$1`, ['id_room', url, now(), email]);
    // The link holds the room passcode, so the record keeps only that it changed.
    await q(`insert into cds_audit (actor, action, target, detail) values ($1, 'id_room_link', 'id_room', $2::jsonb)`,
      [email, JSON.stringify({ from: was ? 'set' : 'empty', to: url ? 'set' : 'empty' })]);
    return { ok: true, message: url ? 'Done. Room link saved.' : 'Done. Room link removed.' };
  }

  async function handle(email, body) {
    const action = String(body && body.action || 'list');
    if (action === 'list') return list(email);
    if (action === 'set') return set(email, String(body.key || ''), body.on);
    if (action === 'set_need_owner') return setNeedOwner(email, String(body.need || ''), body.owner);
    if (action === 'set_room_link') return setRoomLink(email, body.url);
    throw new SwitchError('Unknown request');
  }
  return { list, set, setNeedOwner, setRoomLink, handle };
}
