// Clinic admin pages for daily connection (contract: clinic-sponsorship/v1/daily-connection.md).
// Served by the licensing control surface (loopback) and the public clinic host. Calls only same-origin admin routes with the clinic-admin
// bearer token, which stays in this tab's sessionStorage. Never shows or stores patient names.
import { toQR } from './vendor/toqr.mjs';

const app = document.getElementById('app');
const TOKEN_KEY = 'healthmd.clinic-admin-token';
const DATA = [
  ['sleep', 'Sleep'], ['heart_rate', 'Heart rate'], ['heart_rate_variability', 'Heart rate variability'],
  ['steps', 'Steps'], ['workouts', 'Workouts'], ['body_mass', 'Body weight'],
];
const STATUS = {
  connected: ['Connected', '#1F7A4D'], not_checking_in: ['Not checking in', '#C97A16'],
  left: ['Disconnected by patient', '#B8B6BF'], removed: ['Removed', '#B8B6BF'],
  waiting: ['Invited · waiting', '#7240E8'], expired: ['Invitation expired', '#A23B2C'],
};

/** Element builder: text is always set as text, never parsed as HTML. */
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style') el.style.cssText = v;
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}

// Local QA sign-in: #token=<clinic admin token> is read once and removed from the address bar. Only on a loopback
// address: on the public clinic host a key in a link would end up in browser history and shared links, so it is
// removed unread there and the key must be typed on the sign-in page.
const fragment = new URLSearchParams(location.hash.slice(1));
if (fragment.get('token')) {
  if (['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname)) sessionStorage.setItem(TOKEN_KEY, fragment.get('token'));
  history.replaceState(null, '', location.pathname + '#/patients');
}

class SignedOut extends Error {}
// Shown once on the sign-in page after a refused key or a lockout ('rejected' | 'locked').
let signInProblem = null;
async function api(path, body = {}, token = sessionStorage.getItem(TOKEN_KEY)) {
  if (!token) throw new SignedOut();
  const res = await fetch(path, { method: 'POST', cache: 'no-store', credentials: 'omit',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  if (res.status === 401) { sessionStorage.removeItem(TOKEN_KEY); signInProblem = 'rejected'; throw new SignedOut(); }
  const json = await res.json().catch(() => ({}));
  if (res.status === 429 && json.error === 'sign_in_locked') { sessionStorage.removeItem(TOKEN_KEY); signInProblem = 'locked'; throw new SignedOut(); }
  if (res.status === 403 && json.error === 'clinic_suspended') { sessionStorage.removeItem(TOKEN_KEY); signInProblem = 'suspended'; throw new SignedOut(); }
  if (!res.ok) throw new Error(json.error || 'request_failed');
  return json;
}

const day = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const since = ms => ms == null ? '—' : day.format(ms);

function shell(active, clinic, ...content) {
  const link = (id, label) => h('a', { href: `#/${id}`, 'aria-current': active === id ? 'page' : null }, label);
  return h('div', { className: 'shell' },
    h('nav', { className: 'side', 'aria-label': 'Clinic' },
      h('div', { className: 'brand' }, h('b', {}, 'Health.md for clinics'), h('span', { 'data-testid': 'clinic-name' }, clinic.clinicName)),
      h('div', { className: 'nav' }, link('patients', 'Connected patients'), link('setup', 'Connection setup')),
      h('button', { className: 'out', onclick: () => { sessionStorage.removeItem(TOKEN_KEY); route(); } }, 'Sign out')),
    h('main', {}, ...content));
}

function dialog(labelId, ...content) {
  const overlay = h('div', { className: 'overlay' },
    h('div', { className: 'dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': labelId }, ...content));
  overlay.addEventListener('keydown', e => { if (e.key === 'Escape') overlay.remove(); });
  document.body.append(overlay);
  overlay.querySelector('button')?.focus();
  return overlay;
}

function qrSVG(text) {
  const cells = toQR(text), size = Math.sqrt(cells.length);
  let d = '';
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (cells[y * size + x]) d += `M${x} ${y}h1v1h-1z`;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `-2 -2 ${size + 4} ${size + 4}`);
  svg.setAttribute('class', 'qr'); svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'Code the patient scans with their phone camera');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', d); path.setAttribute('fill', '#111113');
  svg.append(path);
  return svg;
}

async function invite() {
  let created;
  try { created = await api('/v1/admin/invitations'); }
  catch (e) { if (e instanceof SignedOut) return route(); return alertBanner('Could not create an invitation. Try again.'); }
  const until = `${day.format(created.expiresAtMilliseconds)}, ${time.format(created.expiresAtMilliseconds)}`;
  const copy = h('button', { className: 'btn small', 'data-testid': 'copy-link', onclick: async () => {
    try { await navigator.clipboard.writeText(created.link); copy.textContent = 'Copied'; } catch { copy.textContent = 'Select the link to copy it'; }
  } }, 'Copy link');
  const overlay = dialog('invt',
    h('h2', { id: 'invt' }, `Invitation ${created.handle}`),
    h('p', {}, `Write ${created.handle} in this patient's record. The link works once, on one phone, until ${until}. It is shown only now.`),
    h('div', { className: 'qrrow' }, qrSVG(created.link),
      h('div', { style: 'flex:1;min-width:200px;display:flex;flex-direction:column;gap:8px' },
        h('span', { style: 'font-size:14px;color:var(--muted)' }, 'Link'),
        h('span', { className: 'code mono', 'data-testid': 'invite-link' }, created.link), copy)),
    h('p', { className: 'note' }, 'The link carries a one-time code, never a password or the patient\'s name.'),
    h('div', { className: 'actions' }, h('button', { className: 'btn sec small', onclick: () => { overlay.remove(); route(); } }, 'Done')));
}

function confirmRemove(m) {
  const overlay = dialog('rmt',
    h('h2', { id: 'rmt' }, `Remove ${m.handle}?`),
    h('p', {}, 'Their phone stops sending to you within a day, and the access you pay for ends. Data already on your server stays there.'),
    h('div', { className: 'actions' },
      h('button', { className: 'btn sec small', onclick: () => overlay.remove() }, 'Keep'),
      h('button', { className: 'btn danger small', 'data-testid': 'confirm-remove', onclick: async () => {
        try { await api('/v1/admin/revoke', { sponsorshipID: m.sponsorshipID }); overlay.remove(); route(); }
        catch (e) { overlay.remove(); if (e instanceof SignedOut) return route(); alertBanner('Could not remove. Try again.'); }
      } }, 'Remove')));
}

function alertBanner(text) {
  const main = document.querySelector('main');
  main?.prepend(h('div', { className: 'banner bad', role: 'alert' }, text));
  window.scrollTo(0, 0);
}

async function patientsPage() {
  const [clinic, { memberships }, { invitations }] = await Promise.all([
    api('/v1/admin/clinic'), api('/v1/admin/memberships', { after: '' }), api('/v1/admin/invitations/list')]);
  const count = s => memberships.filter(m => m.status === s).length;
  const waiting = invitations.filter(i => i.status === 'waiting').length;
  const expired = invitations.filter(i => i.status === 'expired').length;
  const stat = (k, v, n, bad) => h('div', { className: 'stat' }, h('span', { className: 'k' }, k),
    h('span', { className: 'v' }, v), h('span', { className: `n${bad ? ' bad' : ''}` }, n));
  const rows = [
    ...memberships.filter(m => m.status === 'connected' || m.status === 'not_checking_in')
      .sort((a, b) => (a.status === b.status ? 0 : a.status === 'not_checking_in' ? -1 : 1) || b.createdAtMilliseconds - a.createdAtMilliseconds),
    ...invitations,
    ...memberships.filter(m => m.status === 'left' || m.status === 'removed'),
  ];
  const statusCell = r => { const [label, c] = STATUS[r.status]; return h('span', { className: 'dot', style: `--c:${c}` },
    r.status === 'left' || r.status === 'removed' ? `${label} · ${day.format(r.endedAtMilliseconds)}` : label); };
  const action = r => r.sponsorshipID && (r.status === 'connected' || r.status === 'not_checking_in')
    ? h('button', { className: 'linkbtn', onclick: () => confirmRemove(r), 'aria-label': `Remove ${r.handle}` }, 'Remove')
    : r.status === 'expired' ? h('button', { className: 'linkbtn', onclick: invite, 'aria-label': `New link instead of ${r.handle}` }, 'New link') : '';
  const table = rows.length ? [
    h('div', { className: 'tablewrap' }, h('table', {},
      h('caption', { className: 'sr' }, 'Connected patients'),
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Reference'), h('th', { scope: 'col' }, 'Status'),
        h('th', { scope: 'col' }, 'Since'), h('th', { scope: 'col' }, h('span', { className: 'sr' }, 'Actions')))),
      h('tbody', {}, rows.map(r => h('tr', { 'data-testid': `row-${r.handle}` },
        h('th', { scope: 'row', className: 'mono' }, r.handle ?? '—'), h('td', {}, statusCell(r)),
        h('td', { className: 'mono', style: 'font-size:14px' }, since(r.createdAtMilliseconds)), h('td', {}, action(r))))))),
    h('p', { className: 'note' }, 'Not checking in means the phone hasn\'t reached Health.md for more than three days. Health.md doesn\'t tell you when a phone checks in; your own server knows when data last arrived.'),
  ] : [h('section', { className: 'card empty', 'aria-labelledby': 'none' },
    h('h2', { id: 'none' }, 'No patients connected yet'),
    h('p', {}, 'Invite a patient here. They open the link on their phone, see what you receive, and agree.'),
    h('button', { className: 'btn small', onclick: invite, disabled: !clinic.policy }, 'Invite a patient'))];
  return shell('patients', clinic,
    h('header', { className: 'head' },
      h('div', {}, h('h1', {}, 'Connected patients'),
        h('p', { className: 'lede' }, `Their phones send data to ${new URL(clinic.endpoint).host} every morning. Health.md only knows who is connected, never their data or names.`)),
      h('button', { className: 'btn', onclick: invite, disabled: !clinic.policy, 'data-testid': 'invite' }, 'Invite a patient')),
    !clinic.policy && h('div', { className: 'banner warn', role: 'status' }, 'Choose what is sent in ',
      h('a', { href: '#/setup' }, 'Connection setup'), ' before inviting patients.'),
    h('div', { className: 'stats' },
      stat('Connected', String(count('connected') + count('not_checking_in')), 'Phones sending to you'),
      stat('Waiting to join', String(waiting), expired ? `${expired} invitation${expired > 1 ? 's' : ''} expired` : 'Links last one day', expired > 0),
      stat('Not checking in', String(count('not_checking_in')), 'For 3 days or more', count('not_checking_in') > 0),
      stat('Paid through', day.format(clinic.paidThroughMilliseconds), 'Billed by Health.md')),
    ...table);
}

async function setupPage(saved) {
  const clinic = await api('/v1/admin/clinic');
  const p = clinic.policy ?? { data: ['sleep', 'heart_rate', 'heart_rate_variability', 'steps', 'workouts'], sendAt: '07:00', patientMayChange: true, refreshRequests: true, locale: 'en' };
  const form = h('form', { 'aria-label': 'Connection setup', onsubmit: async e => {
    e.preventDefault();
    const fd = new FormData(form);
    const policy = { data: fd.getAll('data'), sendAt: fd.get('sendAt'), patientMayChange: fd.get('change') === 'yes',
      refreshRequests: fd.get('refresh') === 'on', locale: fd.get('locale') };
    const returnURL = String(fd.get('returnURL') || '').trim();
    if (returnURL) policy.returnURL = returnURL;
    if (!policy.data.length) return alertBanner('Choose at least one kind of data.');
    try { const r = await api('/v1/admin/policy', { policy }); app.replaceChildren(await setupPage(r.changed ? 'changed' : 'same')); window.scrollTo(0, 0); }
    catch (err) { if (err instanceof SignedOut) return route(); alertBanner('Could not save. Check the time and the link back to your clinic, then try again.'); }
  } },
  h('div', { className: 'grid' },
    h('section', { className: 'card', 'aria-labelledby': 'dest' }, h('h2', { id: 'dest' }, 'Where data goes'),
      h('div', { className: 'row' }, h('span', {}, 'Your server'), h('span', { className: 'mono', style: 'font-size:14px' }, clinic.endpoint)),
      h('p', { className: 'note' }, 'To change it, contact Health.md. Every patient would be asked to agree again.'),
      h('label', { className: 'f' }, h('span', {}, 'Language patients see when they join'),
        h('select', { name: 'locale' }, h('option', { value: 'pt-BR', selected: p.locale === 'pt-BR' }, 'Português (Brasil)'),
          h('option', { value: 'en', selected: p.locale === 'en' }, 'English')))),
    h('section', { className: 'card', 'aria-labelledby': 'what' }, h('h2', { id: 'what' }, 'What is sent, and when'),
      h('fieldset', { style: 'border:0;margin:0;padding:0' }, h('legend', { className: 'sr' }, 'Data'),
        DATA.map(([id, label]) => h('label', { className: 'check' }, h('input', { type: 'checkbox', name: 'data', value: id, checked: p.data.includes(id) }), h('span', {}, label)))),
      h('label', { className: 'f' }, h('span', {}, 'Send every morning at'),
        h('input', { type: 'time', name: 'sendAt', value: p.sendAt, required: true, style: 'width:140px' }),
        h('span', { className: 'note' }, 'The patient\'s local time. iPhones send when first unlocked after this.'))),
    h('section', { className: 'card', 'aria-labelledby': 'ch' }, h('h2', { id: 'ch' }, 'Can patients change these?'),
      h('fieldset', { style: 'border:0;margin:0;padding:0;display:flex;flex-direction:column;gap:10px' }, h('legend', { className: 'sr' }, 'Patient changes'),
        h('label', { className: 'radio' }, h('input', { type: 'radio', name: 'change', value: 'no', checked: !p.patientMayChange }),
          h('span', {}, h('b', {}, 'No, keep them fixed'), h('span', {}, 'Patients see "Managed by your clinic". They can still turn sharing off.'))),
        h('label', { className: 'radio' }, h('input', { type: 'radio', name: 'change', value: 'yes', checked: p.patientMayChange }),
          h('span', {}, h('b', {}, 'Yes, they can turn types off and change the time'), h('span', {}, 'They can never add data or change where it goes.'))))),
    h('section', { className: 'card', 'aria-labelledby': 'rl' }, h('h2', { id: 'rl' }, 'Link back to your clinic (optional)'),
      h('input', { type: 'url', name: 'returnURL', value: p.returnURL ?? '', placeholder: 'https://', 'data-testid': 'return-url', 'aria-describedby': 'rl-note' }),
      h('p', { className: 'note', id: 'rl-note' }, 'After joining, patients see "Back to ' + clinic.clinicName + '" and this page opens. Must start with https://.')),
    h('section', { className: 'card', 'aria-labelledby': 'rf' }, h('h2', { id: 'rf' }, 'Fresh data on request'),
      h('label', { className: 'check', style: 'border:0' }, h('input', { type: 'checkbox', name: 'refresh', checked: p.refreshRequests }), h('span', {}, 'Let your app ask phones for the latest data')),
      h('p', { className: 'note' }, 'Patients choose whether to allow it. Android phones can send in the background; iPhones show a notification and send when the patient taps it.'),
      h('div', { className: 'row', style: 'border-top:1px solid var(--line2);padding-top:10px' }, h('span', {}, 'Paid through'), h('span', {}, day.format(clinic.paidThroughMilliseconds))))),
  h('div', { style: 'display:flex;gap:10px;margin-top:16px' }, h('button', { className: 'btn', type: 'submit', 'data-testid': 'save-setup' }, 'Save')));
  return shell('setup', clinic,
    h('header', {}, h('h1', {}, 'Connection setup'), h('p', { className: 'lede' }, 'Every connected phone uses these settings. Patients see them before they agree.')),
    saved === 'changed' && h('div', { className: 'banner ok', role: 'status' }, 'Saved. Phones pick this up the next time they check in, and each patient is asked to agree again.'),
    saved === 'same' && h('div', { className: 'banner ok', role: 'status' }, 'Nothing changed.'),
    !clinic.policy && !saved && h('div', { className: 'banner warn', role: 'status' }, 'Not set up yet. Patients can\'t join until you save.'),
    form);
}

const SIGN_IN_PROBLEMS = {
  rejected: 'That clinic key did not work. Check it and try again.',
  locked: 'Too many tries from this network. Wait 15 minutes, then sign in again.',
  offline: 'Could not reach Health.md. Check your connection and try again.',
  suspended: 'This clinic\'s Health.md access is suspended. Contact Health.md to restore it; patients can\'t join until then.',
};
function signInPage() {
  const problem = signInProblem; signInProblem = null;
  // Not type=password: password managers would offer to save a key the clinic shares between staff. Masked with
  // CSS instead, and marked as a one-time code so browsers neither save nor autofill it.
  const input = h('input', { type: 'text', id: 'tok', className: 'masked', autocomplete: 'one-time-code', autocapitalize: 'off',
    spellcheck: false, required: true, 'data-1p-ignore': true, 'data-lpignore': 'true', 'data-bwignore': true });
  const button = h('button', { className: 'btn', type: 'submit', 'data-testid': 'sign-in' }, 'Sign in');
  // One check with the typed key before it is kept, so a wrong key counts as one failed try, not one per page call.
  const submit = async e => {
    e.preventDefault();
    const key = input.value.trim();
    button.disabled = true;
    try { await api('/v1/admin/clinic', {}, key); sessionStorage.setItem(TOKEN_KEY, key); }
    catch (err) { if (!(err instanceof SignedOut)) signInProblem = 'offline'; }
    // Changing the hash routes by itself (hashchange); routing twice would drop the sign-in message.
    if (location.hash !== '#/patients') location.hash = '#/patients'; else route();
  };
  return h('form', { className: 'signin', onsubmit: submit },
    h('h1', {}, 'Health.md for clinics'),
    problem && h('div', { className: 'banner bad', role: 'alert', 'data-testid': 'sign-in-problem' }, SIGN_IN_PROBLEMS[problem]),
    h('p', { className: 'lede' }, 'Sign in with the clinic key Health.md gave you. It stays in this tab only.'),
    h('label', { className: 'f', htmlFor: 'tok' }, h('span', {}, 'Clinic key'), input),
    button);
}

async function route() {
  document.querySelectorAll('.overlay').forEach(o => o.remove());
  const page = location.hash.replace('#/', '') || 'patients';
  try {
    if (!sessionStorage.getItem(TOKEN_KEY)) throw new SignedOut();
    const view = page === 'setup' ? await setupPage() : await patientsPage();
    document.title = `${page === 'setup' ? 'Connection setup' : 'Connected patients'} · Health.md for clinics`;
    app.replaceChildren(view);
    app.querySelector('h1')?.setAttribute('tabindex', '-1');
  } catch (e) {
    if (e instanceof SignedOut) { document.title = 'Sign in · Health.md for clinics'; app.replaceChildren(signInPage()); return; }
    app.replaceChildren(h('div', { className: 'signin' }, h('div', { className: 'banner bad', role: 'alert' }, 'Could not load. Check your connection and reload.')));
  }
}
addEventListener('hashchange', route);
route();
