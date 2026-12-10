// CDS Hub · Care plan days · My Month links (2026-12-10, Samantha "Full My Month page").
// One row per active or starting consumer: their state care plan (units, end date), whether they have a
// private My Month link, whether they have chosen their days, and buttons to copy, open or print it.
// The link is the consumer's own; the office sends it from the CDS line or mails the printed sheet.
// Reads statePlans (tools/care_plans_import.py), myMonthLinks (made here), myMonthPlans (saved by the consumer).
// mountMyMonth(el, { consumers, plans, links, saved, makeLink(id) -> Promise<token>, today })
// No em dashes in anything a person reads.

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const short = iso => iso ? MON[+iso.slice(5, 7) - 1] + ' ' + (+iso.slice(8, 10)) + ', ' + iso.slice(0, 4) : '';
export const linkFor = token => 'https://hub.caringcds.com/my-month/?k=' + token;

// The rows, sorted: no plan last. Pure, for tests.
export function rows({ consumers, plans, links, saved, today }) {
  return (consumers || []).filter(c => c && /^(active|starting)$/i.test(String(c.status || '')))
    .map(c => {
      const p = plans && plans[c.id], tok = links && links[c.id], sv = saved && saved[c.id];
      let state = 'ok', note = '';
      if (!p) { state = 'noplan'; note = 'No state care plan loaded'; }
      else if (p.end < today) { state = 'ended'; note = 'Care plan ended ' + short(p.end); }
      return { id: c.id, name: c.name, status: String(c.status).toLowerCase(), units: p ? p.units : null, end: p ? p.end : '',
               tasks: p ? p.sections.reduce((a, s) => a + s.tasks.length, 0) : 0, token: tok || '', chosenAt: sv && sv.at ? sv.at.slice(0, 10) : '', state, note };
    })
    .sort((a, b) => (a.state === 'noplan') - (b.state === 'noplan') || a.name.localeCompare(b.name));
}

export function mountMyMonth(el, o) {
  function draw() {
    const R = rows({ consumers: o.consumers(), plans: (o.plans() || {}).plans || {}, links: o.links(), saved: o.saved(), today: o.today() });
    const withPlan = R.filter(r => r.state !== 'noplan');
    let h = '<div class="card"><div class="card-title"><span class="icon">🗓️</span> My Month pages</div>' +
      '<div style="font-size:13px;line-height:1.6;margin-bottom:10px">Each consumer’s private page: their state care plan with the exact task names, minutes and times a week, ' +
      'the days they choose, and hours worked this month from WellSky. They are in charge; the page only helps them plan. ' +
      'Make a link, then send it from the CDS line or print the sheet to mail. Anyone with the link can see that consumer’s plan, so send it only to the consumer.</div>';
    h += '<div style="overflow-x:auto"><table style="width:100%;font-size:13px;border-collapse:collapse"><thead><tr style="text-align:left;color:#5f6b76">' +
      '<th style="padding:6px 4px">Consumer</th><th style="padding:6px 4px">Care plan</th><th style="padding:6px 4px">Days chosen</th><th style="padding:6px 4px">Link</th></tr></thead><tbody>';
    for (const r of R) {
      const plan = r.state === 'noplan' ? '<span style="color:#a8342a">' + esc(r.note) + '</span>'
        : r.units + ' units a month, ' + r.tasks + ' tasks, to ' + esc(short(r.end)) + (r.state === 'ended' ? ' <span style="color:#a8342a">(ended)</span>' : '');
      const btns = r.state === 'noplan' ? '' : r.token
        ? '<button class="btn btn-outline" style="font-size:11.5px;padding:3px 8px" data-copy="' + esc(r.id) + '">📋 Copy link</button> ' +
          '<a class="btn btn-outline" style="font-size:11.5px;padding:3px 8px" target="_blank" rel="noopener noreferrer" href="' + esc(linkFor(r.token)) + '">Open</a> ' +
          '<a class="btn btn-outline" style="font-size:11.5px;padding:3px 8px" target="_blank" rel="noopener noreferrer" href="' + esc(linkFor(r.token)) + '&print=1">🖨️ Print</a>'
        : '<button class="btn btn-outline" style="font-size:11.5px;padding:3px 8px" data-make="' + esc(r.id) + '">Make link</button>';
      h += '<tr style="border-top:1px solid #e9ecef"><td style="padding:6px 4px">' + esc(r.name) + (r.status === 'starting' ? ' <span style="font-size:11px;color:#5f6b76">(starting)</span>' : '') + '</td>' +
        '<td style="padding:6px 4px">' + plan + '</td><td style="padding:6px 4px">' + (r.chosenAt ? 'Yes, ' + esc(short(r.chosenAt)) : r.token ? 'Not yet' : '') + '</td>' +
        '<td style="padding:6px 4px;white-space:nowrap">' + btns + '</td></tr>';
    }
    h += '</tbody></table></div>';
    h += '<div style="font-size:12px;color:#5f6b76;margin-top:8px">' + withPlan.length + ' of ' + R.length + ' have a state care plan loaded. ' +
      'A new care plan from eMOMED goes in with tools/care_plans_import.py (ask Claude).</div></div>';
    el.innerHTML = h;
    el.querySelectorAll('[data-make]').forEach(b => b.addEventListener('click', async () => {
      b.disabled = true; b.textContent = 'Making...';
      try { await o.makeLink(b.dataset.make); draw(); } catch (e) { b.disabled = false; b.textContent = 'Try again'; alert('The link was not made: ' + (e.message || e)); }
    }));
    el.querySelectorAll('[data-copy]').forEach(b => b.addEventListener('click', () => {
      const tok = (o.links() || {})[b.dataset.copy];
      navigator.clipboard.writeText(linkFor(tok)).then(() => { b.textContent = '✓ Copied'; setTimeout(() => (b.textContent = '📋 Copy link'), 1800); });
    }));
  }
  draw();
  return { draw };
}
