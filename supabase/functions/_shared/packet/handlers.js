// CDS attendant packet: the server logic (2026-10-21, Samantha: "build it").
// Runs inside createMatch (supabase/functions/_shared/match/handlers.js), so it
// shares the caregiver's private link, their attendant_pool row, the sealed SSN
// (cds_screening_secret), the FCSR steps and the outbox with Caregiver Match.
//
// Public  : applyStart (the one link everyone forwards: caringcds.com/apply)
// Attendant (their private link): packet, packetSave, packetEsign, packetIdentity,
//           packetSign, packetBookCall, packetSelf (orientation / Empeon done)
// Office  : packetList, packetGet, packetFormView, packetMark, packetCountersign, packetCopy,
//           packetStartFromLead, packetSendLink (an attendant typed on a lead, 2026-11-05)
// Job     : packetJob (reminders, Step 2 opening, orientation completions)
//
// Her rules built in: as little office work as possible; nothing signed in Step 2
// before checks are clear; each form saved write-once the moment it is signed;
// messages held until the packet switches are on; office texts only in office
// hours (weekdays 9 to 4 Central), email any time. No em dashes.
import { FORMS, STEP1, STEP2, CONTRACT_PARTS, formText, COMPANY, HANDBOOK_URL, ORIENTATION_URL } from './forms.js';
import { answerSections, docBlocks } from './view.js';
import * as P from './rules.js';
import { PACKET_TEMPLATES, fill } from './messages.js';
import { CONSENT_WORDING } from '../match/messages.js';
import { createOig } from '../office/oig.js';

const addDays = (iso, d) => new Date(new Date(iso).getTime() + d * 86400000).toISOString();
const digits10 = v => String(v ?? '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
const fmtPhone = d => '(' + d.slice(0, 3) + ') ' + d.slice(3, 6) + '-' + d.slice(6);
const chicago = (iso, opts) => new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', ...opts }).format(new Date(iso));
function officeHours(iso) {
  const wd = chicago(iso, { weekday: 'short' }), hr = +chicago(iso, { hour: 'numeric', hourCycle: 'h23' });
  return !['Sat', 'Sun'].includes(wd) && hr >= 9 && hr < 16;
}
// Due time for a consumer-linked applicant: today 4pm Central if it is a weekday before 2pm,
// otherwise noon on the next weekday.
function urgentDue(iso) {
  const at = (d, h) => { const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
    const off = chicago(d.toISOString(), { timeZoneName: 'shortOffset' }).match(/GMT([+-]\d+)/); return new Date(ymd + 'T' + String(h - (off ? +off[1] : -6)).padStart(2, '0') + ':00:00Z').toISOString(); };
  const now = new Date(iso), wd = chicago(iso, { weekday: 'short' }), hr = +chicago(iso, { hour: 'numeric', hourCycle: 'h23' });
  if (!['Sat', 'Sun'].includes(wd) && hr < 14) return at(now, 16);
  let d = new Date(now.getTime() + 86400000);
  while (['Sat', 'Sun'].includes(chicago(d.toISOString(), { weekday: 'short' }))) d = new Date(d.getTime() + 86400000);
  return at(d, 12);
}
// 10am Central, n days after iso (rounded to that day's 10am).
function tenAm(iso, n) {
  const d = new Date(new Date(iso).getTime() + n * 86400000);
  const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  const off = chicago(d.toISOString(), { timeZoneName: 'shortOffset' }).match(/GMT([+-]\d+)/);
  const h = 10 - (off ? +off[1] : -6);
  return new Date(ymd + 'T' + String(h).padStart(2, '0') + ':00:00Z').toISOString();
}

export function createPacket(h) {
  const { q, one, nowIso, audit, setting, crypto, links, ensureProfile, caregiverLink, loadCaregiver, R, fail, deps } = h;
  const media = h.media, finishTask = h.finishTask || (async () => {});
  // Office to-dos close themselves when their step is done.
  const closeTasks = (poolId, kind, by) => q(`update cds_tasks set done_at=now(), done_by=$3 where pool_id=$1 and kind=$2 and done_at is null`, [poolId, kind, by || 'packet']);

  // ---------- sending (every message lands in the outbox, nothing fails silently) ----------
  async function send({ template, channel, audience, pool_id, to, vars, by }) {
    const t = PACKET_TEMPLATES[template];
    if (!t || !t[channel] || !to) return null;
    const body = fill(t[channel], vars), subject = channel === 'email' ? fill(t.email_subject, vars) : null;
    const swKey = t.switch || (audience === 'office' ? 'packet_alerts' : 'packet_messages');
    const sw = await setting(swKey, { live: false });
    let status, error = null;
    if (deps.mode === 'practice') status = 'practice';
    else if (t.room && !vars.room) { status = 'held'; error = 'No video room link saved yet (Switches card, ID check video room).'; }
    else if (!sw.live) { status = 'held'; error = { packet_alerts: 'Attendant application alerts are switched off (Switches card).', fcsr_notices: 'FCSR notices to attendants are switched off (Switches card).', id_room: 'ID check video room texts are switched off (Switches card).' }[swKey] || 'Attendant application texts are switched off (Switches card).'; }
    else { try { await deps.send({ channel, to, subject, body }); status = 'sent'; } catch (e) { status = 'failed'; error = String(e && e.message || e).slice(0, 300); } }
    return one(`insert into cds_outbox (audience, pool_id, channel, template, to_display, body, status, error, automatic, created_by)
      values ($1,$2,$3,$4,$5,$6,$7,$8,true,$9) returning id, status`,
      [audience, pool_id || null, channel, 'packet_' + template, channel === 'sms' ? R.maskPhone(to) : R.maskEmail(to),
       (subject ? subject + '\n\n' : '') + body, status, error, by || 'packet']);
  }

  async function load(poolId) {
    const p = await one('select * from cds_packets where pool_id=$1', [poolId]);
    if (!p) return null;
    const rows = await q('select * from cds_packet_forms where pool_id=$1', [poolId]);
    const forms = Object.fromEntries(rows.map(r => [r.form_key, r]));
    const c = await loadCaregiver(poolId);
    const st = P.status(p, forms, c && c.screening, c && c.profile);
    return { p, forms, c, st };
  }
  async function ensurePacket(poolId, via, consumer) {
    await ensureProfile(poolId);
    await q(`insert into cds_packets (pool_id, via, consumer_name) values ($1,$2,$3) on conflict (pool_id) do nothing`, [poolId, via, consumer || null]);
  }
  // Her call 2026-10-21: the packet lives on caringcds.com (caringcds.com/apply/?c=...),
  // the agency's own site; findcdscaregivers.com is only the directory profile.
  const packetLink = token => (links.packet ? links.packet(token) : links.caregiver(token) + '&view=packet');
  // Date of birth on file and the SSN sealed.
  const identityDone = async (poolId, scr) => !!(scr && scr.dob) && !!(await one('select 1 as y from cds_screening_secret where pool_id=$1', [poolId]));
  const nameOf = (pool) => [pool.first_name, pool.last_name].filter(Boolean).join(' ');
  // The ID check video room (setting id_room). The link goes to the attendant only once its switch is on.
  const roomUrl = async () => String((await setting('id_room', { live: false, url: '' })).url || '');
  const roomLive = async () => { const r = await setting('id_room', { live: false, url: '' }); return r.live === true && !!r.url; };
  // Open times already booked by someone else, as 'YYYY-MM-DD HH:MM' Central.
  const takenSlots = async () => (await q(`select to_char(call_at at time zone 'America/Chicago', 'YYYY-MM-DD HH24:MI') as v
    from cds_packets where call_at > now() and id_checked_at is null`)).map(r => r.v);

  // ================= PUBLIC: the one application link =================
  const pub = {
    async applyStart(i) {
      if (i.website) return { ok: true };   // spam trap
      const first = String(i.first_name || '').trim().slice(0, 60), last = String(i.last_name || '').trim().slice(0, 60);
      const consumer = String(i.consumer_name || '').trim().slice(0, 120);
      const d = digits10(i.phone), email = String(i.email || '').trim().toLowerCase().slice(0, 120);
      if (!consumer) fail('Please tell us who you will care for.');
      if (!first || !last) fail('Please add your first and last name.');
      if (d.length !== 10) fail('Please give us a 10-digit cell phone number, with area code.');
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fail('Please check your email address.');
      const existing = await one(`select id, first_name, phone, email from attendant_pool where coalesce(archived,false)=false
        and right(regexp_replace(coalesce(phone,''), '[^0-9]', '', 'g'), 10) = $1 order by submitted_at limit 1`, [d]);
      const now = await nowIso();
      if (existing) {
        // Whoever typed this might not be that person: the link goes only to the phone on file.
        await ensurePacket(existing.id, 'apply', consumer);
        const token = await crypto.token();
        await q('insert into cds_cg_links (pool_id, token_hash, created_by, expires_at) values ($1,$2,$3,$4)',
          [existing.id, await crypto.hash(token), 'apply-repeat', addDays(now, R.CAREGIVER_LINK_DAYS)]);
        await send({ template: 'att_link', channel: 'sms', audience: 'caregiver', pool_id: existing.id, to: existing.phone,
          vars: { first: existing.first_name, link: packetLink(token) }, by: 'apply' });
        await audit('public', 'packet_start_repeat', 'pool:' + existing.id, {});
        return { ok: true, repeat: true, message: 'We already have you on file, so we texted your private link to the phone number we have. Questions? Call (417) 218-2888.' };
      }
      const r = await one(`insert into attendant_pool (agency_id, source, status, background_ok, show_anonymously, first_name, last_name, phone, email,
          has_potential_consumer, knows_consumer) values ('caring-companions-cds', 'apply', 'new', true, false, $1,$2,$3,$4,'Yes',$5) returning id`,
        [first, last, fmtPhone(d), email, consumer]);
      await ensurePacket(r.id, 'apply', consumer);
      await q('update cds_packets set answers = $2::jsonb where pool_id=$1',
        [r.id, JSON.stringify(P.cleanAnswers({ first, last, phone: fmtPhone(d), email, consumer_name: consumer, has_consumer: 'yes' }))]);
      const token = await crypto.token();
      await q('insert into cds_cg_links (pool_id, token_hash, created_by, expires_at) values ($1,$2,$3,$4)',
        [r.id, await crypto.hash(token), 'apply', addDays(now, R.CAREGIVER_LINK_DAYS)]);
      const link = packetLink(token);
      await send({ template: 'att_link', channel: 'sms', audience: 'caregiver', pool_id: r.id, to: fmtPhone(d), vars: { first, link }, by: 'apply' });
      // Not finished in 2 and 4 days: one reminder each, daytime only.
      await q('update cds_packets set reminders = $2::jsonb where pool_id=$1',
        [r.id, JSON.stringify([{ kind: 'step1', due_at: tenAm(now, 2) }, { kind: 'step1', due_at: tenAm(now, 4) }])]);
      await audit('public', 'packet_start', 'pool:' + r.id, {});
      return { ok: true, link };
    },
  };

  // ================= ATTENDANT (private link) =================
  async function mine(link) {
    const { pool_id, now } = await caregiverLink(link);
    let x = await load(pool_id);
    if (!x) { const pool = await one('select knows_consumer from attendant_pool where id=$1', [pool_id]); await ensurePacket(pool_id, 'list', pool && pool.knows_consumer); x = await load(pool_id); }
    return { ...x, pool_id, now };
  }
  function vars(x) {
    const a = x.p.answers || {};
    return { attendant: [a.first || x.c.pool.first_name, a.last || x.c.pool.last_name].filter(Boolean).join(' '), consumer: x.p.consumer_name || a.consumer_name || 'your consumer' };
  }
  const att = {
    async packet({ link }) {
      const x = await mine(link);
      if (x.st.step2Open && !x.p.step2_opened_at) await q('update cds_packets set step2_opened_at=now() where pool_id=$1', [x.pool_id]);
      const v = vars(x);
      const docs = Object.fromEntries(Object.entries(FORMS).filter(([k, f]) => f.step === 1 || x.st.step2Open)
        .map(([k, f]) => [k, { title: f.title, version: f.version, initials: f.initials, doc: f.doc.map(b => b.p ? { p: b.p.replace(/\{(\w+)\}/g, (m, kk) => v[kk] ?? m) } : b) }]));
      const scr = x.c.screening.raw || {};
      return {
        first: (x.p.answers || {}).first || x.c.pool.first_name, via: x.p.via, consumer: x.p.consumer_name, list_choice: x.p.list_choice,
        answers: x.p.answers || {}, esign: !!x.p.esign_at,
        identity_done: await identityDone(x.pool_id, scr),
        signed: Object.fromEntries(Object.entries(x.forms).map(([k, f]) => [k, { at: f.signed_at, name: f.signed_name }])),
        // 'papers': application signed before 2026-11-04, contract/pay/units/handbook not yet (they sign them now, checks or not)
        step: !x.st.step1 ? 1 : !x.st.step2Signed ? 'papers' : !x.st.step2Open ? 'checks' : !x.p.call_slot ? 2 : 'done',
        mo_questions: (await setting('apply_questions', { live: false })).live === true ? P.MO_QUESTIONS : null,
        missing: { application: P.applicationMissing(x.p.answers || {}, { mo: (await setting('apply_questions', { live: false })).live === true }), background: P.backgroundMissing(x.p.answers || {}, await identityDone(x.pool_id, scr)) },
        docs, contract_parts: CONTRACT_PARTS, company: COMPANY,
        orientation_done: !!x.p.orientation_done_at, empeon_done: !!x.p.empeon_done_at, call_slot: x.p.call_slot,
        call_slots: x.st.step2Open && !x.p.call_slot ? P.callSlots(x.now, await takenSlots()) : [],
        room_url: x.p.call_slot && !x.p.id_checked_at && await roomLive() ? await roomUrl() : null,
        handbook_url: HANDBOOK_URL, orientation_url: ORIENTATION_URL,
        listing_consent: CONSENT_WORDING.profile.text,
        profile: { photo: !!(x.c.profile && (x.c.profile.photo_draft || x.c.profile.photo_approved)), draft: (x.c.profile && x.c.profile.draft) || {},
          consent: R.hasConsent(x.c.consents || [], 'profile'), review_status: x.c.profile && x.c.profile.review_status },   // the wording approved for Caregiver Match (2026-10-15)
      };
    },
    async packetSave({ link, answers }) {
      const x = await mine(link);
      if (x.forms.application) fail('Your application is already signed. Call us at (417) 218-2888 to change an answer.');
      const clean = P.cleanAnswers(answers || {});
      await q('update cds_packets set answers = answers || $2::jsonb, list_choice = coalesce($3, list_choice), consumer_name = coalesce($4, consumer_name), updated_at=now() where pool_id=$1',
        [x.pool_id, JSON.stringify(clean), clean.list || null, clean.consumer_name || null]);
      return { ok: true };
    },
    async packetEsign({ link, ip, agent }) {
      const x = await mine(link);
      if (!x.p.esign_at) await q('update cds_packets set esign_at=now(), esign_ip=$2, esign_agent=$3 where pool_id=$1', [x.pool_id, String(ip || '').slice(0, 60), String(agent || '').slice(0, 300)]);
      return { ok: true };
    },
    // Date of birth, SSN and legal name go into the same sealed screening record
    // Caregiver Match uses. Never stored in answers, never shown back.
    async packetIdentity({ link, dob, ssn, ssn2, other_ssn }) {
      const x = await mine(link);
      if (x.st.step1) fail('Your application is already signed.');
      const dgt = String(ssn || '').replace(/\D/g, '');
      if (dgt.length !== 9) fail('Please enter all 9 digits of your Social Security number.');
      if (dgt !== String(ssn2 || '').replace(/\D/g, '')) fail('The two Social Security numbers do not match.');
      if (deps.mode === 'practice' && dgt[0] !== '9') fail('Practice mode: use a made-up number that starts with 9. Never a real one.');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dob || ''))) fail('Please enter your date of birth.');
      const age = R.ageOn(dob, x.now);
      if (age === null || age > 110) fail('Please check your date of birth.');
      if (age < 18) fail('CDS attendants must be at least 18. Please call us at (417) 218-2888.');
      const a = x.p.answers || {};
      await q(`update cds_screening set legal_first=coalesce(nullif($2,''), legal_first), legal_middle=coalesce(nullif($3,''), legal_middle), legal_last=coalesce(nullif($4,''), legal_last),
               dob=$5, ssn_last4=$6, other_names=coalesce(nullif($7,''), other_names), updated_at=now() where pool_id=$1`,
        [x.pool_id, a.first || '', a.mi || '', a.last || '', dob, dgt.slice(-4), a.aliases || '']);
      await q(`insert into cds_screening_secret (pool_id, ssn_ciphertext) values ($1,$2) on conflict (pool_id) do update set ssn_ciphertext=excluded.ssn_ciphertext, created_at=now()`,
        [x.pool_id, await crypto.encrypt(dgt)]);
      const other = String(other_ssn || '').replace(/[^\d,; ]/g, '').trim();
      if (other) await q(`update cds_packets set answers = answers || jsonb_build_object('other_ssn_sealed', $2::text) where pool_id=$1`, [x.pool_id, await crypto.encrypt(other)]);
      // Age 18 or older is proven by the date of birth: record it so the office doesn't have to.
      if (!(await one(`select 1 as y from cds_screening_checks where pool_id=$1 and check_key='age18' and result='clear'`, [x.pool_id])))
        await q(`insert into cds_screening_checks (pool_id, check_key, result, checked_on, note, recorded_by)
                 values ($1,'age18','clear',(now() at time zone 'America/Chicago')::date,'From the date of birth on the application','packet')`, [x.pool_id]);
      await audit('caregiver:' + x.pool_id, 'packet_identity', 'pool:' + x.pool_id, {});
      return { ok: true };
    },
    async packetSign({ link, form, typed_name, agree, initials, ip, agent }) {
      const x = await mine(link);
      const f = FORMS[form];
      if (!f) fail('Unknown form');
      if (x.forms[form]) return { ok: true, already: true };
      if (!x.p.esign_at) fail('Please agree to sign electronically first.');
      if (agree !== true) fail('Please tick the box to say you read it and agree.');
      const name = String(typed_name || '').trim().replace(/\s+/g, ' ').slice(0, 120);
      if (name.split(' ').length < 2) fail('Please type your full name, first and last, to sign.');
      if (f.step === 2 && !x.st.step2Open) fail('This opens once your background checks are clear.');
      const a = x.p.answers || {};
      if (form === 'application') { const m = P.applicationMissing(a, { mo: (await setting('apply_questions', { live: false })).live === true }); if (m.length) fail('Before you sign, please add: ' + m.join('; ') + '.'); }
      if (form === 'background') {
        if (!x.forms.application) fail('Please sign your application first.');
        const m = P.backgroundMissing(a, await identityDone(x.pool_id, x.c.screening.raw || {}));
        if (m.length) fail('Before you sign, please add: ' + m.join('; ') + '.');
      }
      let ini = null;
      if (f.initials) {
        ini = {};
        for (const part of CONTRACT_PARTS) { const v = String((initials || {})[part] || '').trim().toUpperCase().slice(0, 4); if (!/^[A-Z]{2,4}$/.test(v)) fail('Please put your initials after every part of the contract.'); ini[part] = v; }
      }
      const fp = await crypto.hash(formText(form, vars(x)));
      const snapshot = form === 'application' ? a : form === 'background' ? { gender: a.gender, addrs: a.addrs, mo_only: a.mo_only } : {};
      await q(`insert into cds_packet_forms (pool_id, form_key, version, fingerprint, answers, initials, signed_name, signed_ip, signed_agent)
               values ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,$8,$9) on conflict (pool_id, form_key) do nothing`,
        [x.pool_id, form, f.version, fp, JSON.stringify(snapshot), ini ? JSON.stringify(ini) : null, name, String(ip || '').slice(0, 60), String(agent || '').slice(0, 300)]);
      await audit('caregiver:' + x.pool_id, 'packet_signed', 'pool:' + x.pool_id, { form, version: f.version });
      if (form === 'background') {
        // The screening authorization is this signature.
        await q('update cds_screening set authorization_signed_at=coalesce(authorization_signed_at, now()) where pool_id=$1', [x.pool_id]);
        await step1Done(x.pool_id);
      }
      if (STEP2.includes(form)) {
        const n = await one(`select count(*)::int c from cds_packet_forms where pool_id=$1 and form_key = any($2)`, [x.pool_id, STEP2]);
        if (n.c === STEP2.length) await q('update cds_packets set step2_signed_at=coalesce(step2_signed_at, now()) where pool_id=$1', [x.pool_id]);
      }
      return { ok: true };
    },
    async packetBookCall({ link, slot }) {
      const x = await mine(link);
      if (!x.st.step2Open) fail('This opens once your background checks are clear.');
      if (x.p.call_slot) fail('Your ID check is already booked for ' + x.p.call_slot + '. Need a different time? Call (417) 218-2888.');
      if (!P.callSlots(x.now).some(s => s.value === slot)) fail('Please pick one of the times shown.');
      const ok = P.callSlots(x.now, await takenSlots()).find(s => s.value === slot);
      if (!ok) fail('That time was just taken. Please pick another one.');
      // One attendant per time (unique index cds_packets_one_call_per_time backs this up).
      const r = await one(`update cds_packets set call_slot=$2, call_at=($3::timestamp at time zone 'America/Chicago'), call_booked_at=now()
        where pool_id=$1 and not exists (select 1 from cds_packets o where o.pool_id<>$1 and o.id_checked_at is null
          and o.call_at = ($3::timestamp at time zone 'America/Chicago')) returning pool_id`, [x.pool_id, ok.label, slot]).catch(() => null);
      if (!r) fail('That time was just taken. Please pick another one.');
      await h.task('packet_call', ('5-minute ID check: ' + nameOf(x.c.pool) + ', ' + ok.label + '. See their ID live, then I-9 Section 2 in Empeon.').slice(0, 300),
        { pool_id: x.pool_id }, 'packet_call:' + x.pool_id + ':' + slot, null);
      const room = await roomUrl(), first = (x.p.answers || {}).first || x.c.pool.first_name;
      for (const ch of ['sms', 'email']) await send({ template: 'att_id_booked', channel: ch, audience: 'caregiver', pool_id: x.pool_id,
        to: ch === 'sms' ? x.c.pool.phone : x.c.pool.email, vars: { first, time: ok.label, room } });
      return { ok: true, slot: ok.label };
    },
    // Things the attendant tells us they finished (the office sees who said so).
    async packetSelf({ link, what }) {
      const x = await mine(link);
      const col = { orientation: 'orientation_done_at', empeon: 'empeon_done_at' }[what];
      if (!col) fail('Unknown request');
      await q(`update cds_packets set ${col}=coalesce(${col}, now()), updated_at=now() where pool_id=$1`, [x.pool_id]);
      await audit('caregiver:' + x.pool_id, 'packet_self_' + what, 'pool:' + x.pool_id, {});
      return { ok: true };
    },
  };

  // Step 1 is fully signed: alert the office, send orientation + handbook, set reminders.
  async function step1Done(poolId) {
    const x = await load(poolId);
    if (x.p.step1_signed_at) return;
    const now = await nowIso();
    await q('update cds_packets set step1_signed_at=now(), reminders=$2::jsonb, updated_at=now() where pool_id=$1',
      [poolId, JSON.stringify([{ kind: 'orientation', due_at: tenAm(now, 1) }, { kind: 'orientation', due_at: tenAm(now, 3) }])]);
    const a = x.p.answers || {}, name = nameOf(x.c.pool);
    if (a.fcsr === 'no' || a.fcsr === 'notsure') await q(`update cds_screening set reg_needed_at=coalesce(reg_needed_at, now()), reg_needed_source=coalesce(reg_needed_source, 'application') where pool_id=$1`, [poolId]);
    if (x.p.list_choice === 'join') {
      const { profile: draft } = R.cleanProfileDraft({ town: a.city || '' });
      await q('update cds_cg_profiles set draft = draft || $2::jsonb, updated_at=now() where pool_id=$1', [poolId, JSON.stringify(draft)]);
    }
    // A consumer is waiting on this attendant: due today by 4pm when signed before 2pm on a
    // weekday, otherwise by noon the next weekday (her call 2026-10-21: these are urgent).
    await h.task('packet_checks', ((x.p.consumer_name ? 'Consumer waiting: ' : '') + 'Run EDL and FCSR' + (a.mo_only === 'more' ? ', and send for fingerprints (lived outside Missouri),' : '') + ' for ' + name + ' (Step 1 signed' + (x.p.consumer_name ? ', for ' + x.p.consumer_name : '') + ').').slice(0, 300),
      { pool_id: poolId }, 'packet_checks:' + poolId, x.p.consumer_name ? urgentDue(now) : (await one('select cds_next_business_4pm(now()) as d')).d);
    // OIG runs itself (cds-oig, 2026-10-21): name + birth date against this month's list.
    // A clear result is recorded as the OIG check only when the OIG switch is on; a possible
    // match is never decided by software (the OIG module makes the office to-do).
    let oigLine = 'OIG: check it with EDL (the automatic OIG list is not loaded yet).';
    try {
      const scr = await one('select legal_first, legal_middle, legal_last, dob from cds_screening where pool_id=$1', [poolId]);
      const oig = createOig({ db: deps.db });
      const r = await oig.check({ source: 'check', people: [{ ref: 'pool:' + poolId, first: (scr && scr.legal_first) || x.c.pool.first_name,
        middle: (scr && scr.legal_middle) || '', last: (scr && scr.legal_last) || x.c.pool.last_name, dob: scr && scr.dob ? String(scr.dob).slice(0, 10) : '', state: a.state || 'MO' }] });
      const me = r.ok && r.people && r.people[0];
      if (me && me.ok && me.result === 'clear') {
        if (r.live) {
          await q(`insert into cds_screening_checks (pool_id, check_key, result, checked_on, note, recorded_by)
                   values ($1,'oig','clear',(now() at time zone 'America/Chicago')::date,$2,'oig-automatic')`, [poolId, 'Not on the OIG list (' + r.file_month + '), checked automatically']);
          oigLine = 'OIG: clear, checked automatically.';
        } else oigLine = 'OIG: clear on the automatic check (practice, not recorded yet). Check it with EDL.';
      } else if (me && me.ok) oigLine = 'OIG: POSSIBLE MATCH on the OIG list. Look at it before anything else.';
    } catch (e) { /* the list isn't loaded or the check failed: the office runs OIG by hand */ }
    const v = { name, for: x.p.consumer_name ? ' for ' + x.p.consumer_name : '', urgent: x.p.consumer_name ? 'Consumer waiting: ' : '',
      oig: oigLine,
      fcsr: { yes: 'already registered (no fee)', no: 'NOT registered yet: they get the registration steps', notsure: 'not sure' }[a.fcsr] || 'not answered',
      list: x.p.list_choice === 'join' ? 'yes, wants to be listed' : 'no, works for their consumer only' };
    const cfg = await setting('packet_alerts', { recipients: [] });
    const inHours = officeHours(now);
    for (const r of cfg.recipients || []) {
      if (r.email) await send({ template: 'office_step1', channel: 'email', audience: 'office', pool_id: poolId, to: r.email, vars: v });
      if (r.phone && inHours) await send({ template: 'office_step1', channel: 'sms', audience: 'office', pool_id: poolId, to: r.phone, vars: v });
    }
    const first = a.first || x.c.pool.first_name;
    await send({ template: 'att_after_step1', channel: 'sms', audience: 'caregiver', pool_id: poolId, to: x.c.pool.phone, vars: { first } });
    await send({ template: 'att_after_step1', channel: 'email', audience: 'caregiver', pool_id: poolId, to: x.c.pool.email, vars: { first } });
    await audit('system', 'packet_step1_done', 'pool:' + poolId, { office_texts: inHours });
  }

  // ================= OFFICE =================
  const who = s => { if (!s) fail('Please sign in to the CDS Hub.', 401); return s; };
  const office = {
    async packetList({ staff }) {
      who(staff);
      const rows = await q(`select k.pool_id, a.first_name, a.last_name, a.phone, k.consumer_name, k.updated_at from cds_packets k
                            join attendant_pool a on a.id=k.pool_id where coalesce(a.archived,false)=false order by k.created_at desc limit 300`);
      // An office to-do past its due time makes the row red on the Onboarding table (2026-11-04).
      const late = Object.fromEntries((await q(`select pool_id, min(due_at) as due from cds_tasks where pool_id is not null and done_at is null
        and due_at < now() group by pool_id`)).map(r => [r.pool_id, r.due]));
      const out = [];
      for (const r of rows) { const x = await load(r.pool_id);
        // Added from a lead and their link never texted (2026-11-05): no reminders are going out yet, so say what is next.
        const noLink = x.p.via === 'office' && !x.st.step1 && !(x.p.reminders || []).length;
        out.push({ pool_id: r.pool_id, name: [r.first_name, r.last_name].join(' '), consumer: r.consumer_name,
        label: x.st.label, tone: x.st.tone, next: noLink ? 'Their application link has not been texted yet. Text it from their lead (Text their application link).' : x.st.next, needs_link: noLink, active: x.st.active, list_choice: x.p.list_choice,
        consumer_waiting: !!r.consumer_name && !x.st.active && !['gcw_needed', 'edl', 'not_moving'].includes(x.c.screening.review), started_at: x.p.created_at, step1_at: x.p.step1_signed_at,
        active_at: x.p.active_at || null, updated_at: x.p.updated_at, late_since: late[r.pool_id] || null,
        table: x.st.active ? null : P.tableRow(x.p, x.forms, x.c.screening, x.st) }); }
      return { attendants: out };
    },
    // One signed form, as they signed it, for View and Print on the profile (2026-10-22). The
    // wording is rebuilt and checked against the fingerprint kept at signing; a later version of the
    // form says so instead of pretending. Each view is in the audit log.
    async packetFormView({ staff, pool_id, form }) {
      who(staff);
      const x = await load(pool_id);
      if (!x) fail('Not found', 404);
      const f = x.forms[form], def = FORMS[form];
      if (!f || !def) fail('That form is not signed yet.', 404);
      const v = vars(x);
      const same = f.version === def.version && (await crypto.hash(formText(form, v))) === f.fingerprint;
      await audit('staff:' + staff, 'packet_form_viewed', 'pool:' + pool_id, { form });
      return { form, title: def.title, company: COMPANY, attendant: v.attendant, consumer: x.p.consumer_name || '',
        version: f.version, wording: same ? 'exact' : f.version === def.version ? 'names_changed' : 'newer_version',
        blocks: same || f.version === def.version ? docBlocks(def, v) : [],
        answers: answerSections(f.answers || {}), initials: f.initials || null,
        signed_name: f.signed_name, signed_at: f.signed_at, signed_ip: f.signed_ip || '', signed_agent: f.signed_agent || '',
        countersigned_name: f.countersigned_name || '', countersigned_at: f.countersigned_at || null, fingerprint: f.fingerprint };
    },
    async packetGet({ staff, pool_id }) {
      who(staff);
      const x = await load(pool_id);
      if (!x) fail('Not found', 404);
      return { pool: { first: x.c.pool.first_name, last: x.c.pool.last_name, phone: x.c.pool.phone, email: x.c.pool.email },
        packet: { ...x.p, answers: undefined, reminders: x.p.reminders }, answers: { ...(x.p.answers || {}), other_ssn_sealed: undefined },
        forms: Object.fromEntries(Object.entries(x.forms).map(([k, f]) => [k, { title: FORMS[k].title, version: f.version, signed_name: f.signed_name, signed_at: f.signed_at, countersigned_at: f.countersigned_at, countersigned_name: f.countersigned_name }])),
        screening: { missing: x.c.screening.missing, eligible: x.c.screening.eligible, findings: x.c.screening.findings, checks: x.c.screening.steps[6].checks,
          review: x.c.screening.review, screened: x.c.screening.screened, requested_at: (x.c.screening.raw || {}).screen_requested_at || null,
          result: (x.c.screening.raw || {}).screen_result || null, result_at: (x.c.screening.raw || {}).screen_result_at || null,
          reviewed_at: (x.c.screening.raw || {}).finding_reviewed_at || null, reviewed_by: (x.c.screening.raw || {}).finding_reviewed_by || null,
          notice: (x.c.screening.raw || {}).finding_notice || null, decided_at: (x.c.screening.raw || {}).gcw_decided_at || null, note: (x.c.screening.raw || {}).findings_note || null },
        status: x.st, listing: x.c.listing, room_url: (await roomUrl()) || null };
    },
    async packetMark({ staff, pool_id, what }) {
      who(staff);
      const col = { empeon_invited: ['empeon_invited_at', 'empeon_invited_by'], id_checked: ['id_checked_at', 'id_checked_by'], i9_done: ['i9_done_at', 'i9_done_by'],
        fingerprints_sent: ['fingerprints_sent_at', 'fingerprints_sent_by'] }[what];
      if (!col) fail('Unknown step');
      const x = await load(pool_id);
      if (!x) fail('Not found', 404);
      if (what === 'fingerprints_sent' && !(x.c.screening.steps[6].checks || []).some(c => c.key === 'fingerprints')) fail('They do not need fingerprints: their Step 1 says they lived only in Missouri the last 5 years.');
      if (!['empeon_invited', 'fingerprints_sent'].includes(what) && !x.st.checksClear) fail('Their background checks are not clear yet.');
      await q(`update cds_packets set ${col[0]}=coalesce(${col[0]}, now()), ${col[1]}=coalesce(${col[1]}, $2), updated_at=now() where pool_id=$1`, [pool_id, staff]);
      if (what === 'id_checked') await q(`insert into cds_screening_checks (pool_id, check_key, result, checked_on, note, recorded_by)
        values ($1,'id_match','clear', (now() at time zone 'America/Chicago')::date, 'Seen on the 5-minute ID video call', $2)`, [pool_id, staff]);
      await closeTasks(pool_id, { empeon_invited: 'packet_empeon', id_checked: 'packet_call' }[what] || '-', staff);
      await audit('staff:' + staff, 'packet_' + what, 'pool:' + pool_id, {});
      const y = await load(pool_id);
      if (y.st.active && !y.p.active_at) { await q('update cds_packets set active_at=now() where pool_id=$1', [pool_id]); await audit('system', 'packet_active', 'pool:' + pool_id, {}); }
      return { ok: true, status: y.st };
    },
    async packetCountersign({ staff, pool_id, typed_name }) {
      who(staff);
      const name = String(typed_name || '').trim().replace(/\s+/g, ' ').slice(0, 120);
      if (name.split(' ').length < 2) fail('Type your full name to countersign.');
      // 2026-11-04 (her pick): they sign the contract in Step 1 now, so the office countersigns only once the checks are clear
      const cx = await load(pool_id);
      if (!cx || !cx.st.checksClear) fail('Countersign once their background checks are clear.');
      const r = await one(`update cds_packet_forms set countersigned_name=$3, countersigned_by=$2, countersigned_at=now()
                           where pool_id=$1 and form_key='contract' and countersigned_at is null returning id`, [pool_id, staff, name]);
      if (!r) fail('There is no signed contract waiting for a countersignature.');
      await audit('staff:' + staff, 'packet_countersign', 'pool:' + pool_id, {});
      const y = await load(pool_id);
      if (y.st.active && !y.p.active_at) await q('update cds_packets set active_at=now() where pool_id=$1', [pool_id]);
      return { ok: true };
    },
    // Copy buttons: everything a form needs, in the order it asks, so the office pastes
    // instead of retyping. The SSN is never in here: "Show for the request" (revealSsn) does that, audited.
    async packetCopy({ staff, pool_id, kind }) {
      who(staff);
      const x = await load(pool_id);
      if (!x) fail('Not found', 404);
      const s = x.c.screening.raw || {}, a = x.p.answers || {};
      const dob = s.dob ? String(s.dob).slice(0, 10) : '';
      const fields = kind === 'empeon'
        ? [['First name', x.c.pool.first_name], ['Last name', x.c.pool.last_name], ['Email', x.c.pool.email], ['Phone', x.c.pool.phone], ['Consumer (employer)', x.p.consumer_name]]
        : kind === 'fcsr' || kind === 'edl'
          ? [['Legal last name', s.legal_last], ['Legal first name', s.legal_first], ['Middle initial', (s.legal_middle || '').slice(0, 1)], ['Other names', s.other_names],
             ['Date of birth', dob], ['SSN last 4 (full number: Show for the request)', s.ssn_last4], ['Address', [a.street, a.apt, a.city, a.state, a.zip].filter(Boolean).join(', ')]]
          : fail('Unknown copy');
      await audit('staff:' + staff, 'packet_copy_' + kind, 'pool:' + pool_id, {});
      return { fields: fields.map(([label, value]) => ({ label, value: value || '' })) };
    },
    // The FCSR result, recorded right on the profile (2026-10-23, her yes to the mockup):
    //   result 'clear'   : the result page proves registration and screening, so one proof records all three.
    //   result 'pending' : asked the state, waiting; a follow-up to-do in 7 days.
    //   result 'finding' : kind gcw_needed | edl | cleared_no_waiver. For the first two the attendant is told
    //                      (notify 'send': text + email; 'phone': the office already told them) and the office
    //                      gets "Call <consumer>". Her rule: the office tells the consumer, never the system.
    async packetFcsr({ staff, pool_id, result, kind, notify, proof }) {
      who(staff);
      const x = await load(pool_id);
      if (!x) fail('Not found', 404);
      if (!x.st.step1) fail('Their Step 1 is not signed yet.');
      const raw = x.c.screening.raw || {};
      const now = await nowIso();
      if (result === 'pending') {
        await q(`update cds_screening set screen_requested_at=coalesce(screen_requested_at, now()), screen_requested_by=coalesce(screen_requested_by, $2),
                 screen_requested_method=coalesce(screen_requested_method, 'online'), updated_at=now() where pool_id=$1`, [pool_id, staff]);
        await h.task('fcsr_result', ('Follow up on ' + nameOf(x.c.pool) + '\'s FCSR result (FCSR 866-422-6872)').slice(0, 300), { pool_id }, 'fcsr_result:' + pool_id, addDays(now, 7));
        await audit('staff:' + staff, 'packet_fcsr_pending', 'pool:' + pool_id, {});
        return { ok: true };
      }
      if (result !== 'clear' && result !== 'finding') fail('Choose what came back.');
      if (result === 'finding' && !P.FINDING_PICKS.includes(kind)) fail('Pick which one it is.');
      if (raw.finding_review && raw.finding_review !== 'cleared_no_waiver') fail('This FCSR finding is already recorded. Use the waiver buttons below.');
      const already = result === 'finding' && raw.screen_result === 'findings' && raw.screen_proof;
      let proofId = null;
      if (proof && proof.data) proofId = await media.put({ pool_id, kind: 'proof', mime: proof.mime, data: proof.data, by: 'staff:' + staff });
      if (!proofId && !already) fail('Add the FCSR result page (a screenshot or PDF) first.');
      if (result === 'finding' && (kind === 'gcw_needed' || kind === 'edl') && !['send', 'phone'].includes(notify)) fail('Choose how they hear about it: send the text and email, or you told them by phone.');
      await q(`update cds_screening set reg_verified_at=coalesce(reg_verified_at, now()), reg_verified_by=coalesce(reg_verified_by, $2), reg_verified_proof=coalesce(reg_verified_proof, $3),
               screen_requested_at=coalesce(screen_requested_at, now()), screen_requested_by=coalesce(screen_requested_by, $2), screen_requested_method=coalesce(screen_requested_method, 'online'),
               screen_result_at=case when $4 and screen_result_at is not null then screen_result_at else now() end, screen_result=$5, screen_proof=coalesce($3, screen_proof), screen_recorded_by=$2,
               finding_review=$6, finding_reviewed_at=$7, finding_reviewed_by=$8, finding_notice=$9, updated_at=now() where pool_id=$1`,
        [pool_id, staff, proofId, !!already, result === 'clear' ? 'no_findings' : 'findings', result === 'clear' ? null : kind,
         result === 'clear' ? null : now, result === 'clear' ? null : staff, result === 'finding' && (kind === 'gcw_needed' || kind === 'edl') ? (notify === 'send' ? 'sent' : 'phone') : null]);
      // Same as Caregiver Match: the full SSN is not kept once the result is in.
      await q('delete from cds_screening_secret where pool_id=$1', [pool_id]);
      await finishTask('fcsr_result:' + pool_id, staff);
      await finishTask('owner_review:' + pool_id, staff);
      let sent = [];
      if (result === 'finding' && (kind === 'gcw_needed' || kind === 'edl')) {
        await closeTasks(pool_id, 'packet_checks', staff);
        const consumer = x.p.consumer_name || (x.p.answers || {}).consumer_name || '';
        const first = (x.p.answers || {}).first || x.c.pool.first_name;
        if (notify === 'send') {
          const tpl = kind === 'gcw_needed' ? 'att_fcsr_gcw' : 'att_fcsr_edl', v = { first, consumer: consumer || 'your consumer' };
          for (const ch of ['sms', 'email']) { const m = await send({ template: tpl, channel: ch, audience: 'caregiver', pool_id, to: ch === 'sms' ? x.c.pool.phone : x.c.pool.email, vars: v, by: staff }); if (m) sent.push({ channel: ch, status: m.status }); }
        }
        if (consumer) await h.task('packet_consumer_call', ('Call ' + consumer + ': ' + nameOf(x.c.pool) + (kind === 'gcw_needed' ? ' can\'t start yet (needs a Good Cause Waiver).' : ' can\'t be approved for CDS (on the EDL).')).slice(0, 300),
          { pool_id }, 'packet_consumer_call:' + pool_id + ':' + kind, urgentDue(now));
        if (kind === 'gcw_needed') {
          const rem = (Array.isArray(x.p.reminders) ? x.p.reminders : []).filter(r => r.kind !== 'gcw');
          rem.push({ kind: 'gcw', due_at: tenAm(now, 21) });
          await q('update cds_packets set reminders=$2::jsonb, updated_at=now() where pool_id=$1', [pool_id, JSON.stringify(rem)]);
        }
      }
      await audit('staff:' + staff, 'packet_fcsr_' + result, 'pool:' + pool_id, { kind: kind || null, notify: notify || null, sent });
      return { ok: true, sent };
    },
    // The state's letter came back: the office decides (an approved waiver never clears by itself, her CC rule
    // 2026-10-11). 'clear' needs the approval letter; 'not_moving' needs a reason. Nothing is sent from here:
    // a clear result opens Step 2, and the job sends "your checks are clear" like for everyone else.
    async packetWaiver({ staff, pool_id, decision, proof, reason }) {
      who(staff);
      const x = await load(pool_id);
      if (!x) fail('Not found', 404);
      const raw = x.c.screening.raw || {};
      if (!['gcw_needed', 'edl'].includes(raw.finding_review)) fail('There is no FCSR finding waiting on a decision.');
      let proofId = null;
      if (proof && proof.data) proofId = await media.put({ pool_id, kind: 'proof', mime: proof.mime, data: proof.data, by: 'staff:' + staff });
      if (decision === 'clear') {
        if (raw.finding_review !== 'gcw_needed') fail('Someone on the EDL cannot be cleared with a waiver.');
        if (!proofId) fail('Add the approval letter (a photo or PDF) first.');
        await q(`update cds_screening set finding_review='cleared_waiver', gcw_letter=$2, gcw_decided_at=now(), gcw_decided_by=$3, updated_at=now() where pool_id=$1`, [pool_id, proofId, staff]);
      } else if (decision === 'not_moving') {
        const why = String(reason || '').trim();
        if (why.length < 3) fail('Write a short reason first.');
        await q(`update cds_screening set finding_review='not_moving', findings_note=$2, gcw_letter=coalesce($3, gcw_letter), gcw_decided_at=now(), gcw_decided_by=$4, updated_at=now() where pool_id=$1`,
          [pool_id, why.slice(0, 500), proofId, staff]);
        await closeTasks(pool_id, 'packet_checks', staff);
      } else fail('Choose clear to continue or not moving forward.');
      await closeTasks(pool_id, 'packet_gcw_status', staff);
      await audit('staff:' + staff, 'packet_waiver_' + decision, 'pool:' + pool_id, { letter: !!proofId });
      const y = await load(pool_id);
      // The waiver only clears the FCSR: anything else still open comes back as a to-do.
      if (decision === 'clear' && !y.st.checksClear) await h.task('packet_checks', ('Waiver approved: finish the checks for ' + nameOf(x.c.pool) + (x.p.consumer_name ? ' (for ' + x.p.consumer_name + ')' : '') + '.').slice(0, 300),
        { pool_id }, 'packet_checks:' + pool_id + ':waiver', (await one('select cds_next_business_4pm(now()) as d')).d);
      return { ok: true, status: y.st };
    },
    // ---------- an attendant typed on a lead (2026-11-05, her yes) ----------
    // Save on a lead's "Their attendant" puts them in Attendants, Onboarding (for that consumer) and makes their
    // GoHighLevel contact tagged 'attendant onboarding'. Nothing is sent: packetSendLink is the office's own button.
    // The same 10-digit phone is the same person, as on caringcds.com/apply.
    async packetStartFromLead({ staff, name, phone, email, consumer }) {
      who(staff);
      const parts = String(name || '').trim().replace(/\s+/g, ' ').split(' ');
      const first = parts[0].slice(0, 60), last = parts.slice(1).join(' ').slice(0, 60);
      const d = digits10(phone), mail = String(email || '').trim().toLowerCase().slice(0, 120);
      const who4 = String(consumer || '').trim().slice(0, 120);
      if (!first) fail('Type their name first.');
      if (d.length !== 10) fail('Add their 10-digit phone number to put them in Onboarding.');
      if (mail && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail)) fail('Please check their email address.');
      let pool = await one(`select id, first_name, last_name, phone, email, ghl_contact_id from attendant_pool where coalesce(archived,false)=false
        and right(regexp_replace(coalesce(phone,''), '[^0-9]', '', 'g'), 10) = $1 order by submitted_at limit 1`, [d]);
      const repeat = !!pool;
      if (!pool) {
        pool = await one(`insert into attendant_pool (agency_id, source, status, background_ok, show_anonymously, first_name, last_name, phone, email,
            has_potential_consumer, knows_consumer) values ('caring-companions-cds', 'office', 'new', true, false, $1,$2,$3,$4,'Yes',$5)
            returning id, first_name, last_name, phone, email, ghl_contact_id`, [first, last || null, fmtPhone(d), mail || null, who4 || null]);
        await ensurePacket(pool.id, 'office', who4);
        await q('update cds_packets set answers = $2::jsonb where pool_id=$1',
          [pool.id, JSON.stringify(P.cleanAnswers({ first, last, phone: fmtPhone(d), email: mail, consumer_name: who4, has_consumer: 'yes' }))]);
      } else {
        await ensurePacket(pool.id, 'office', who4);
        // Someone already on file: fill in what we did not have, never overwrite.
        if (who4) await q('update cds_packets set consumer_name = coalesce(consumer_name, $2) where pool_id=$1', [pool.id, who4]);
        // The application reads the consumer from its answers, and hides the box when the office named them
        // (2026-12-07: an attendant was stuck at "add your consumer name" with nowhere to type it).
        if (who4) await q(`update cds_packets set answers = answers || jsonb_build_object('consumer_name', consumer_name, 'has_consumer', 'yes')
          where pool_id=$1 and coalesce(answers->>'consumer_name','') = '' and consumer_name is not null`, [pool.id]);
        if (mail && !pool.email) await q('update attendant_pool set email=$2 where id=$1', [pool.id, mail]);
      }
      // GoHighLevel: a failure is said out loud on the hub, and Save again tries again.
      let ghl = { ok: true };
      try {
        const id = pool.ghl_contact_id || await deps.ghl.upsert({ first_name: pool.first_name || first, last_name: pool.last_name || last, phone: fmtPhone(d), email: pool.email || mail || undefined });
        if (!id) throw new Error('GoHighLevel did not return a contact');
        await deps.ghl.addTags(id, ['attendant onboarding']);
        if (!pool.ghl_contact_id) await q('update attendant_pool set ghl_contact_id=$2 where id=$1', [pool.id, id]);
      } catch (e) { ghl = { ok: false, error: String(e && e.message || e).slice(0, 200) }; }
      await audit('staff:' + staff, 'packet_start_from_lead', 'pool:' + pool.id, { repeat, ghl: ghl.ok });
      const x = await load(pool.id);
      return { ok: true, pool_id: pool.id, repeat, ghl, status: x.st };
    },
    // The office's button: text them their private Step 1 link, the same text caringcds.com/apply sends, with the
    // same day 2 and day 4 reminders while Step 1 is not signed. Held while the attendant texts switch is off.
    async packetSendLink({ staff, pool_id }) {
      who(staff);
      const x = await load(pool_id);
      if (!x) fail('Not found', 404);
      if (!x.c.pool.phone) fail('There is no phone number on file for them.');
      const now = await nowIso(), token = await crypto.token();
      await q('insert into cds_cg_links (pool_id, token_hash, created_by, expires_at) values ($1,$2,$3,$4)',
        [pool_id, await crypto.hash(token), 'office', addDays(now, R.CAREGIVER_LINK_DAYS)]);
      const sent = await send({ template: 'att_link', channel: 'sms', audience: 'caregiver', pool_id, to: x.c.pool.phone,
        vars: { first: x.c.pool.first_name, link: packetLink(token) }, by: 'staff:' + staff });
      if (!x.st.step1) await q('update cds_packets set reminders = $2::jsonb where pool_id=$1',
        [pool_id, JSON.stringify([{ kind: 'step1', due_at: tenAm(now, 2) }, { kind: 'step1', due_at: tenAm(now, 4) }])]);
      await audit('staff:' + staff, 'packet_link_sent', 'pool:' + pool_id, { status: sent && sent.status });
      return { ok: true, status: sent ? sent.status : 'failed' };
    },
  };

  // ================= JOB (every 15 minutes) =================
  async function packetJob() {
    const now = await nowIso();
    let sent = 0, opened = 0;
    const rows = await q(`select pool_id from cds_packets where active_at is null and (created_at > now() - interval '120 days'
      or pool_id in (select pool_id from cds_screening where finding_review = 'gcw_needed'))`);
    for (const { pool_id } of rows) {
      const x = await load(pool_id);
      if (!x) continue;
      const pool = x.c.pool, first = (x.p.answers || {}).first || pool.first_name;
      // Step 2 opens: tell them once.
      if (x.st.step2Open && !x.p.step2_opened_at) {
        await q('update cds_packets set step2_opened_at=now() where pool_id=$1', [pool_id]);
        await closeTasks(pool_id, 'packet_checks', 'checks clear');
        const token = await crypto.token();
        await q('insert into cds_cg_links (pool_id, token_hash, created_by, expires_at) values ($1,$2,$3,$4)', [pool_id, await crypto.hash(token), 'packet-step2', addDays(now, R.CAREGIVER_LINK_DAYS)]);
        const link = packetLink(token);
        // 2026-11-04: papers are signed in Step 1 now, so the text asks only for Empeon and the ID check; anyone who signed
        // their application before that and still has papers to sign gets the older words that mention them.
        const tpl = x.st.step2Signed ? 'att_checks_clear' : 'att_step2_open';
        await send({ template: tpl, channel: 'sms', audience: 'caregiver', pool_id, to: pool.phone, vars: { first, link } });
        await send({ template: tpl, channel: 'email', audience: 'caregiver', pool_id, to: pool.email, vars: { first, link } });
        await h.task('packet_empeon', ('Checks clear: send the Empeon invite to ' + nameOf(pool) + ' (Copy for Empeon).').slice(0, 300), { pool_id }, 'packet_empeon:' + pool_id,
          (await one('select cds_next_business_4pm(now()) as d')).d);
        opened++;
      }
      // ID check starting soon: one text with the room link, on the job run 0 to 20 minutes before.
      if (x.p.call_at && !x.p.call_reminded_at && !x.p.id_checked_at) {
        const mins = (new Date(x.p.call_at) - new Date(now)) / 60000;
        if (mins > 0 && mins <= 20) {
          await q('update cds_packets set call_reminded_at=now() where pool_id=$1', [pool_id]);
          await send({ template: 'att_id_soon', channel: 'sms', audience: 'caregiver', pool_id, to: pool.phone,
            vars: { first, clock: chicago(x.p.call_at, { hour: 'numeric', minute: '2-digit' }), room: await roomUrl() } });
          sent++;
        } else if (mins <= 0) await q('update cds_packets set call_reminded_at=now() where pool_id=$1', [pool_id]);
      }
      // Waiting on a Good Cause Waiver: a "check the waiver status" to-do every 2 weeks (her yes 2026-10-23).
      const raw = x.c.screening.raw || {};
      if (raw.finding_review === 'gcw_needed' && raw.finding_reviewed_at) {
        const n = Math.floor((new Date(now) - new Date(raw.finding_reviewed_at)) / (14 * 86400000));
        if (n >= 1) await h.task('packet_gcw_status', ('Check ' + nameOf(pool) + '\'s Good Cause Waiver status (FCSR site: Good Cause Waiver tab, Waiver Status).').slice(0, 300),
          { pool_id }, 'packet_gcw_status:' + pool_id + ':' + n, (await one('select cds_next_business_4pm(now()) as d')).d);
      }
      // Reminders: only daytime, only while still needed.
      const rem = Array.isArray(x.p.reminders) ? x.p.reminders : [];
      let changed = false;
      for (const r of rem) {
        if (r.sent_at || new Date(r.due_at) > new Date(now)) continue;
        const still = r.kind === 'step1' ? !x.st.step1 : r.kind === 'orientation' ? (!x.p.orientation_done_at && !x.p.step2_opened_at) : r.kind === 'gcw' ? raw.finding_review === 'gcw_needed' : false;
        if (!still) { r.sent_at = 'not needed'; changed = true; continue; }
        { const hr = +chicago(now, { hour: 'numeric', hourCycle: 'h23' }); if (hr < 9 || hr >= 19) continue; }   // daytime only
        if (r.kind === 'step1') {
          const token = await crypto.token();
          await q('insert into cds_cg_links (pool_id, token_hash, created_by, expires_at) values ($1,$2,$3,$4)', [pool_id, await crypto.hash(token), 'packet-reminder', addDays(now, R.CAREGIVER_LINK_DAYS)]);
          await send({ template: 'att_step1_reminder', channel: 'sms', audience: 'caregiver', pool_id, to: pool.phone, vars: { first, link: packetLink(token) } });
        } else if (r.kind === 'gcw') await send({ template: 'att_gcw_reminder', channel: 'sms', audience: 'caregiver', pool_id, to: pool.phone, vars: { first } });
        else await send({ template: 'att_orient_reminder', channel: 'sms', audience: 'caregiver', pool_id, to: pool.phone, vars: { first } });
        r.sent_at = now; changed = true; sent++;
      }
      if (changed) await q('update cds_packets set reminders=$2::jsonb where pool_id=$1', [pool_id, JSON.stringify(rem)]);
    }
    return { ok: true, checked: rows.length, reminders: sent, step2_opened: opened };
  }

  return { pub, att, office, packetJob, step1Done };
}
