// Clinic pages (contract: clinic-sponsorship/v1/daily-connection.md).
// Two servers, two keys, both kept in this tab's sessionStorage only:
//  - Health.md licensing (same origin, clinic key): who is connected, by reference. Never a name.
//  - the clinic's own server (its patient API, its own key): names, record IDs, requests. Straight from this
//    browser; Health.md never receives any of it. Never a patient's health data on these pages.
import { toQR } from './vendor/toqr.mjs';

const app = document.getElementById('app');
const TOKEN_KEY = 'healthmd.clinic-admin-token', SERVER_KEY = 'healthmd.clinic-server-key';
const SUPPORT = 'mailto:support@healthmd.app';

/** Element builder: text is always set as text, never parsed as HTML. */
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(3)) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}

// Local QA sign-in: #token=<clinic key>&server=<clinic server key> is read once and removed from the address bar.
// Only on a loopback address: on the public clinic host a key in a link would end up in browser history and
// shared links, so it is removed unread there and the key must be typed on the sign-in page.
const fragment = new URLSearchParams(location.hash.slice(1));
if (fragment.get('token')) {
  if (['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname)) {
    sessionStorage.setItem(TOKEN_KEY, fragment.get('token'));
    if (fragment.get('server')) sessionStorage.setItem(SERVER_KEY, fragment.get('server'));
  }
  history.replaceState(null, '', location.pathname + '#/patients');
}

class SignedOut extends Error {}
// Shown once on the sign-in page after a refused key or a lockout ('rejected' | 'locked' | 'suspended' | 'offline').
let signInProblem = null;
function signOut(problem = null) {
  sessionStorage.removeItem(TOKEN_KEY); sessionStorage.removeItem(SERVER_KEY); signInProblem = problem;
}
async function api(path, body = {}, token = sessionStorage.getItem(TOKEN_KEY)) {
  if (!token) throw new SignedOut();
  const res = await fetch(path, { method: 'POST', cache: 'no-store', credentials: 'omit',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  const refused = res.status === 401 ? 'rejected' : json.error === 'sign_in_locked' ? 'locked' : json.error === 'clinic_suspended' ? 'suspended' : null;
  if (refused) { signOut(refused); throw new SignedOut(); }
  if (!res.ok) throw new Error(json.error || 'request_failed');
  return json;
}

/** The clinic's own server. Throws ServerProblem: 'key' (none typed), 'rejected' or 'offline'. */
class ServerProblem extends Error {}
async function server(base, method, path, body, key = sessionStorage.getItem(SERVER_KEY)) {
  if (!key) throw new ServerProblem('key');
  let res;
  try {
    res = await fetch(base + path, { method, cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(15000), headers: { Authorization: `Bearer ${key}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body && JSON.stringify(body) });
  } catch { throw new ServerProblem('offline'); }
  if (res.status === 401 || res.status === 403) { sessionStorage.removeItem(SERVER_KEY); throw new ServerProblem('rejected'); }
  const json = await res.json().catch(() => null);
  if (!res.ok || !json) throw new ServerProblem('offline');
  return json;
}
const sha256 = async text => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
/** SHA-256 (hex) of a key the phone derives from its invitation code; the only thing the clinic's server keeps. */
async function keyHash(label, code) {
  const key = btoa(String.fromCharCode(...await sha256(`${label}\n${code}`))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return [...await sha256(key)].map(b => b.toString(16).padStart(2, '0')).join('');
}
const requestKeyHash = code => keyHash('healthmd-clinic-request-v1', code), uploadKeyHash = code => keyHash('healthmd-clinic-upload-v1', code);

// ---- Formatting -------------------------------------------------------------------------------------------
const dayFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const day = ms => (Number.isFinite(ms) ? dayFormat.format(ms) : 'Unknown');
// `endedAtMilliseconds` is the start of a UTC day: in local time it would read a day early in the Americas.
const utcDayFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const utcDay = ms => (Number.isFinite(ms) ? utcDayFormat.format(ms) : 'Unknown');
/** "Today, 7:02 AM"; the date for anything older than yesterday. */
const moment = ms => {
  const midnight = new Date().setHours(0, 0, 0, 0), name = ms >= midnight && ms < midnight + 86_400_000 ? 'Today' : ms < midnight && ms >= midnight - 86_400_000 ? 'Yesterday' : ms >= midnight && ms < midnight + 2 * 86_400_000 ? 'Tomorrow' : day(ms);
  return `${name}, ${timeFormat.format(ms)}`;
};
/** A calendar date without a time zone shift. */
const birthday = iso => { const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(iso ?? ''); return m ? dayFormat.format(new Date(+m[1], m[2] - 1, +m[3])) : null; };
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const types = n => plural(n, 'type');
const host = url => new URL(url).host;
const mark = t => h('mark', {}, t);

// ---- Data -------------------------------------------------------------------------------------------------
let catalogue;
async function loadCatalogue() {
  if (!catalogue) {
    const res = await fetch('/clinic/data-types.json', { credentials: 'omit' });
    if (!res.ok) throw new Error('request_failed');
    catalogue = await res.json();
    catalogue.byID = new Map(catalogue.types.map(t => [t.id, t]));
  }
  return catalogue;
}
const PHONES = { ios: 'iPhone', android: 'Android' };
const onPhone = (id, platform) => !platform || !!catalogue.byID.get(id)?.[platform];
const inGroup = (...groups) => catalogue.types.filter(t => groups.includes(t.group)).map(t => t.id);
const BLOOD_PRESSURE = ['blood_pressure_systolic', 'blood_pressure_diastolic'];
/** Starting points for a request, besides the clinic's own usual one. */
const presets = () => [
  ['daily', 'Sleep, heart, steps and workouts', [...inGroup('sleep'), 'heart_rate_avg', 'heart_rate_min', 'heart_rate_max', 'resting_heart_rate', 'hrv', 'android.hrv_rmssd', 'steps', 'workouts']],
  ['sleep', 'Sleep', [...inGroup('sleep'), 'resting_heart_rate', 'hrv', 'android.hrv_rmssd', 'respiratory_rate']],
  ['heart', 'Heart and blood pressure', [...inGroup('heart'), ...BLOOD_PRESSURE, 'steps']],
].map(([id, name, list]) => ({ id, name, types: list.filter(x => catalogue.byID.has(x)) }));

/** Everything the pages show, joined by reference: licensing rows plus what the clinic's own server says. */
async function load() {
  const [clinic] = await Promise.all([api('/v1/admin/clinic'), loadCatalogue()]);
  // The clinic's own server is reachable only from the clinic's own page address (its CSP names that one server).
  const base = clinic.policy?.api ?? null, own = `/clinic/c/${clinic.clinicID}/`;
  if (base && location.pathname !== own) { location.replace(own + (location.hash || '#/patients')); return new Promise(() => {}); }
  const memberships = [];
  for (let after = ''; after !== null;) { const page = await api('/v1/admin/memberships', { after }); memberships.push(...page.memberships); after = page.nextCursor; }
  const { invitations } = await api('/v1/admin/invitations/list');
  let state = base ? 'ok' : 'none', details = new Map();
  if (base) {
    try {
      const reply = await server(base, 'GET', 'patients');
      if (!Array.isArray(reply.patients)) throw new ServerProblem('offline');
      details = new Map(reply.patients.filter(p => p && typeof p.reference === 'string').map(p => [p.reference, p]));
    } catch (e) { if (!(e instanceof ServerProblem)) throw e; state = e.message; }
  }
  const people = [...memberships, ...invitations].filter(r => r.handle).map(r => {
    const p = details.get(r.handle) ?? {};
    return { ref: r.handle, status: r.status, sponsorshipID: r.sponsorshipID, since: r.createdAtMilliseconds, ended: r.endedAtMilliseconds, expires: r.expiresAtMilliseconds,
      name: p.name || null, birthDate: p.birthDate ?? null, recordID: p.recordID ?? null, arrived: p.lastReceivedAt ? Date.parse(p.lastReceivedAt) : null,
      // Licensing keeps serving a request it already holds; every other request lives on the clinic's server.
      heldHere: !!r.request || !base, request: r.request ?? p.request ?? null, selection: r.selection ?? p.selection ?? null };
  });
  return { clinic, people, base, state };
}
const joined = p => p.status === 'connected' || p.status === 'not_checking_in';
const who = p => p.name ?? p.ref;

/** Requested types this patient has not answered yet. */
const pending = p => (!p.selection || p.selection.requestRevision >= p.request.revision ? []
  : p.request.types.filter(x => onPhone(x, p.selection.platform) && !p.selection.types.includes(x) && !p.selection.declined.includes(x)));
/** What the patient does with a request, in words. */
function answer(p) {
  if (!p.request) return null;
  if (!p.selection) return 'No answer yet';
  const { types: sent, declined } = p.selection, sends = p.request.types.filter(x => sent.includes(x)).length;
  const added = sent.filter(x => !p.request.types.includes(x)).length, open = pending(p).length;
  if (open) return `${open} ${open === 1 ? 'needs' : 'need'} approval`;
  if (!p.selection.types.length) return 'Turned everything off';
  return (!p.request.types.some(x => declined.includes(x)) ? 'Sends all' : `Sends ${sends}`) + (added ? `, added ${added}` : '');
}

// ---- Layout ----------------------------------------------------------------------------------------------
function shell(active, clinic, ...content) {
  const link = (id, label) => h('a', { href: `#/${id}`, 'aria-current': active === id ? 'page' : null }, active === id ? mark(label) : label);
  return h('div', { className: 'shell' },
    h('header', { className: 'side' },
      h('div', { className: 'brand' }, h('b', { 'data-testid': 'clinic-name' }, clinic.clinicName), h('span', {}, `Paid through ${day(clinic.paidThroughMilliseconds)}`)),
      h('nav', { 'aria-label': 'Main' }, link('patients', 'Patients'), link('setup', 'Setup'),
        h('button', { type: 'button', className: 'navout', onclick: () => { signOut(); route(); } }, 'Sign out'))),
    h('main', {}, h('div', { id: 'alerts', role: 'alert' }), ...content));
}
const title = text => h('h1', { tabIndex: -1 }, h('span', { className: 'hash', 'aria-hidden': 'true' }, '#'), h('span', {}, text));
const lead = (...x) => h('p', { className: 'lead' }, ...x);
const small = (...x) => h('p', { className: 'small' }, ...x);
const top = (...x) => h('section', { className: 'top' }, ...x);
const back = () => h('a', { href: '#/patients', className: 'back' }, 'Back to patients');
const section = (name, side, ...x) => h('section', {}, h('div', { className: 'sechead' },
  h('h2', {}, h('span', { className: 'hash', 'aria-hidden': 'true' }, '##'), h('span', {}, name)), side && h('span', { className: 'side-note' }, side)), ...x);
const list = (...x) => h('ul', { className: 'plain' }, ...x);
const item = (strong, text, action) => h('li', {}, h('span', { className: 'dash', 'aria-hidden': 'true' }, '-'), h('span', { className: 'grow' }, h('b', {}, strong), ' ', text), action);
const linkButton = (label, onclick, aria, id) => h('button', { type: 'button', className: 'linkbtn', onclick, 'aria-label': aria, 'data-testid': id }, label);
const field = (label, input, note) => h('label', { className: 'field' }, h('span', {}, label), input, note && h('span', { className: 'small' }, note));

function alertBanner(...text) {
  const box = document.getElementById('alerts');
  if (box) { box.replaceChildren(h('p', { className: 'banner bad' }, ...text)); window.scrollTo(0, 0); }
}
/** Runs a page action; a refused key goes back to sign-in, anything else becomes a message on the page. */
async function attempt(action, message) {
  try { await action(); return true; }
  catch (e) {
    if (e instanceof SignedOut) { await route(); return false; }
    alertBanner(e instanceof ServerProblem && e.message !== 'offline' ? 'Your server did not accept its key. Go back to Patients and connect to it again.' : typeof message === 'function' ? message() : message);
    return false;
  }
}
function dialog(name, detail, text, actions) {
  const opener = document.activeElement, close = () => { overlay.remove(); opener?.focus?.(); };
  const buttons = actions(close);
  const box = h('div', { className: 'dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'dialog-title' },
    h('h2', { id: 'dialog-title' }, name), detail && small(detail), h('p', {}, text), h('div', { className: 'row' }, buttons));
  const overlay = h('div', { className: 'overlay', onkeydown: e => {
    if (e.key === 'Escape') return close();
    if (e.key !== 'Tab') return;
    const all = [...box.querySelectorAll('button')], i = all.indexOf(document.activeElement);
    e.preventDefault(); all[(i + (e.shiftKey ? all.length - 1 : 1)) % all.length].focus();
  } }, box);
  document.body.append(overlay);
  box.querySelector('button').focus();
}

/** Asks for the clinic server's own key, or says the server can't be reached. */
function serverCard(base, state) {
  if (state === 'none' || state === 'ok') return null;
  const at = host(base);
  if (state === 'offline') return h('section', { className: 'card', 'data-testid': 'server-offline' },
    h('p', {}, h('b', {}, `Could not reach ${at}. `), 'Patients are listed by reference until your server answers.'),
    h('div', {}, h('button', { type: 'button', className: 'btn sec', onclick: route }, 'Try again')));
  const input = keyInput('server-key');
  return h('form', { className: 'card', 'data-testid': 'server-sign-in', onsubmit: async e => {
    e.preventDefault(); const key = input.value.trim();
    if (!/^[\x21-\x7e]{1,512}$/.test(key)) return alertBanner('That does not look like a server key. Check it and try again.');
    sessionStorage.setItem(SERVER_KEY, key); route();
  } },
  h('p', {}, h('b', {}, state === 'rejected' ? `${at} did not accept that key. ` : 'See names instead of references. '),
    `Names and record IDs are on your own server, ${at}. Enter the key your own server uses.`),
  h('label', { className: 'field', htmlFor: 'server-key' }, h('span', {}, 'Key for your server'), input),
  h('div', {}, h('button', { className: 'btn', type: 'submit', 'data-testid': 'server-connect' }, 'Show names')),
  small('This key goes only to your server, never to Health.md, and stays in this tab.'));
}
/** Not type=password: password managers would offer to save a key the clinic shares between staff. Masked with
 * CSS instead, and marked as a one-time code so browsers neither save nor autofill it. */
const keyInput = id => h('input', { type: 'text', id, className: 'masked', autocomplete: 'one-time-code', autocapitalize: 'off',
  spellcheck: false, required: true, 'data-1p-ignore': true, 'data-lpignore': 'true', 'data-bwignore': true });

// ---- Patients --------------------------------------------------------------------------------------------
function confirmRemove(p) {
  const detail = [p.birthDate && `born ${birthday(p.birthDate)}`, p.recordID && `record ${p.recordID}`].filter(Boolean).join(', ');
  dialog(`Remove ${who(p)}?`, detail && detail[0].toUpperCase() + detail.slice(1),
    'Their phone stops sending to you within a day, and the access you pay for ends. Data already on your server stays there.', close => [
      h('button', { type: 'button', className: 'btn sec', onclick: close }, 'Keep'),
      h('button', { type: 'button', className: 'btn danger', 'data-testid': 'confirm-remove', onclick: async () => {
        close();
        if (await attempt(() => api('/v1/admin/revoke', { sponsorshipID: p.sponsorshipID }), 'Could not remove this patient. Try again.')) route();
      } }, 'Remove')]);
}

function table(label, columns, rows) {
  return h('div', { className: 'tablewrap', tabIndex: 0, role: 'region', 'aria-label': label }, h('table', {}, h('caption', { className: 'sr' }, label),
    h('thead', {}, h('tr', {}, columns.map(c => h('th', { scope: 'col' }, c || h('span', { className: 'sr' }, 'Actions'))))),
    h('tbody', {}, rows)));
}
function recordLink(clinic, p) {
  if (!p.name) return 'No name yet';
  if (!clinic.recordURL || !p.recordID) return p.name;
  return h('a', { href: clinic.recordURL.replace('{recordID}', () => encodeURIComponent(p.recordID)), target: '_blank', rel: 'noopener noreferrer' }, p.name);
}

async function patientsPage() {
  const data = await load(), { clinic, people, base, state } = data, names = state === 'ok';
  // A replaced invitation (same record, joined or invited again later) is no longer news.
  const replaced = p => p.status === 'expired' && p.recordID && people.some(q => q !== p && q.recordID === p.recordID && q.since > p.since);
  const of = f => people.filter(f), byName = (a, b) => who(a).localeCompare(who(b));
  const connected = of(joined).sort(byName), quiet = connected.filter(p => p.status === 'not_checking_in'), fine = connected.filter(p => p.status === 'connected');
  const waiting = of(p => p.status === 'waiting'), expired = of(p => p.status === 'expired' && !replaced(p)), ended = of(p => p.status === 'left' || p.status === 'removed');
  const canInvite = !!clinic.policy && (state === 'none' || names);
  const invite = h('button', { type: 'button', className: 'btn', disabled: !canInvite, 'data-testid': 'invite', onclick: () => { location.hash = '#/invite'; } }, 'Invite a patient');
  const setupFirst = !clinic.policy && h('p', { className: 'banner warn', role: 'status' }, 'Choose what to ask for in ', h('a', { href: '#/setup' }, 'Setup'), ' before inviting patients.');
  const some = l => (l.length === 1 ? who(l[0]) : plural(l.length, 'patient'));

  if (!people.length) return shell('patients', clinic,
    top(title('No patients connected yet'), lead('Invite a patient here. They open the link on their phone, and choose what to send.'), setupFirst, h('div', {}, invite)),
    serverCard(base, state),
    section('How it works', null, h('ol', {},
      h('li', {}, base ? 'You enter their name and record ID, which stay on your own server.' : 'You get a short reference for the patient, and note it in their record.'),
      h('li', {}, 'You give the patient a link or code. It works once, on one phone, for one day.'),
      h('li', {}, 'They see what you ask for and choose what to send.'), h('li', {}, `Their phone sends to ${host(clinic.endpoint)} every morning.`))),
    small('Health.md never receives patient names, record IDs or health data. It only knows that a phone is connected.'));

  const patient = p => [
    h('th', { scope: 'row' }, names ? recordLink(clinic, p) : h('span', { className: 'mono' }, p.ref),
      names && h('span', { className: 'sub' }, p.birthDate ? `Born ${birthday(p.birthDate)}` : p.name ? null : 'Not matched to a record')),
    names && h('td', { className: 'record' }, p.recordID ?? h('span', { className: 'muted' }, 'None'), h('span', { className: 'sub mono' }, p.ref))];
  const row = (p, ...cells) => h('tr', { 'data-testid': `row-${p.ref}` }, patient(p), ...cells.map(c => (c instanceof Node && c.tagName === 'TD' ? c : h('td', {}, c))));
  const first = names ? ['Patient', 'Record ID'] : ['Reference'];
  const asks = p => (p.request ? [h('a', { href: `#/request/${p.ref}`, 'aria-label': `Edit what you ask ${who(p)} for` }, types(p.request.types.length)), h('span', { className: 'sub' }, answer(p))]
    : base && !names && !p.heldHere ? h('span', { className: 'muted' }, 'On your server') : h('a', { href: `#/request/${p.ref}`, 'aria-label': `Choose what to ask ${who(p)} for` }, 'Choose'));
  const active = p => row(p, names ? (p.arrived ? moment(p.arrived) : 'Nothing yet') : day(p.since), asks(p), h('td', { className: 'act' },
    names && !p.name && h('a', { href: `#/details/${p.ref}`, 'aria-label': `Add details for ${p.ref}` }, 'Add details'),
    linkButton('Remove', () => confirmRemove(p), `Remove ${who(p)}`)));
  const columns = [...first, names ? 'Data last arrived' : 'Since', 'Asks for', ''];
  const news = [quiet.length > 0 && [mark(some(quiet)), quiet.length === 1 ? ' has gone quiet for more than 3 days.' : ' have gone quiet for more than 3 days.'],
    expired.length > 0 && [' ', mark(some(expired)), ' never used the invitation.'], fine.length > 0 && (quiet.length || expired.length ? ' Everyone else is checking in.' : 'Everyone is checking in.'),
    !connected.length && waiting.length > 0 && ` ${plural(waiting.length, 'invitation')} waiting.`];
  return shell('patients', clinic,
    top(title(connected.length ? `${plural(connected.length, 'patient')} connected` : 'No patients connected right now'), lead(news), setupFirst, h('div', {}, invite)),
    serverCard(base, state),
    (quiet.length > 0 || expired.length > 0) && section('Needs you', null, list(
      quiet.map(p => item(who(p), `${p.recordID ? `(${p.recordID}) ` : ''}has not checked in for more than 3 days.`, linkButton('Remove', () => confirmRemove(p), `Remove ${who(p)}`, 'remove-quiet'))),
      expired.map(p => item(who(p), `${p.recordID ? `(${p.recordID}) ` : ''}never joined. The link expired ${day(p.expires)}.`,
        canInvite && linkButton('New link', () => { again = p; location.hash = '#/invite'; }, `New link for ${who(p)}`))))),
    fine.length > 0 && section('Checking in', plural(fine.length, 'phone'), table('Patients checking in', columns, fine.map(active))),
    quiet.length > 0 && section('Gone quiet', plural(quiet.length, 'phone'), table('Patients gone quiet', columns, quiet.map(active))),
    waiting.length > 0 && section('Waiting to join', null, table('Waiting invitations', [...first, 'Invitation', 'Asks for'], waiting.map(p => row(p, `Works until ${moment(p.expires)}`, asks(p))))),
    ended.length > 0 && section('Ended', null, table('Ended connections', [...first, 'What happened'], ended.map(p => row(p, `${p.status === 'left' ? 'Disconnected by the patient' : 'Removed by you'}, ${utcDay(p.ended)}`)))),
    names ? small(clinic.recordURL ? 'Pick a name to open that patient’s record in your own software, or what you ask for to change it. ' : 'Pick what you ask for to change it. ',
      `Names, record IDs and arrival times come from your own server, ${host(base)}, straight to this browser. Health.md never receives them. It only knows the short reference under each record ID.`)
      : small('Health.md only knows these references, never names. ', !base && ['To see names here, connect your own server in ', h('a', { href: '#/setup' }, 'Setup'), '.']),
    small('Health.md doesn’t tell you when a phone checks in, only when it has been quiet for more than three days.'));
}

// ---- Choosing data types ---------------------------------------------------------------------------------
/** Searchable list of every type, by group. `chosen` is a Set the caller owns; `word(id)` adds a note per type. */
function picker(chosen, onchange, { word = () => '', platform = null } = {}) {
  let query = ''; const open = new Set();
  const groups = h('div', { className: 'groups' }), none = h('p', { hidden: true }, 'No type matches that search.');
  const change = () => { draw(); onchange(); };
  function draw() {
    const focus = document.activeElement?.dataset?.pick, q = query.trim().toLowerCase();
    groups.replaceChildren(...catalogue.groups.map(g => {
      const all = catalogue.types.filter(t => t.group === g.id), hits = all.filter(t => !q || g.name.toLowerCase().includes(q) || t.name.toLowerCase().includes(q));
      if (!hits.length) return '';
      const n = all.filter(t => chosen.has(t.id)).length, shown = !!q || open.has(g.id);
      const box = h('input', { type: 'checkbox', checked: n > 0, indeterminate: n > 0 && n < all.length, 'data-pick': `g:${g.id}`,
        onchange: () => { for (const t of all) if (n) chosen.delete(t.id); else chosen.add(t.id); change(); } });
      return h('div', { className: 'group' }, h('div', { className: 'grouphead' },
        h('label', {}, box, h('span', {}, h('b', {}, g.name), h('span', { className: 'sub' }, n ? `${n} of ${all.length} asked for` : 'Not asked for'))),
        !q && h('button', { type: 'button', className: 'linkbtn', 'aria-expanded': String(shown), 'aria-label': `${shown ? 'Hide' : 'Show'} ${g.name}`, 'data-pick': `t:${g.id}`,
          onclick: () => { if (shown) open.delete(g.id); else open.add(g.id); draw(); } }, shown ? 'Hide' : 'Show')),
      shown && hits.map(t => {
        const only = !t.ios ? 'Android only' : !t.android ? 'iPhone only' : '';
        const note = platform && !t[platform] ? `Not on this patient’s ${PHONES[platform]}` : [word(t.id), !platform && only].filter(Boolean).join('. ');
        return h('div', { className: 'type' }, h('label', {}, h('input', { type: 'checkbox', checked: chosen.has(t.id), 'data-pick': `i:${t.id}`,
          onchange: () => { if (chosen.has(t.id)) chosen.delete(t.id); else chosen.add(t.id); change(); } }), t.name), h('span', { className: 'muted' }, note));
      }));
    }).filter(Boolean));
    none.hidden = groups.childElementCount > 0;
    if (focus) groups.querySelector(`[data-pick="${CSS.escape(focus)}"]`)?.focus();
  }
  draw();
  return { redraw: draw, element: h('div', { className: 'picker' },
    field(`Search ${catalogue.types.length} types`, h('input', { type: 'search', 'data-testid': 'type-search', oninput: e => { query = e.target.value; draw(); } })), groups, none) };
}
const timeInput = (value, oninput = () => {}) => h('input', { type: 'time', className: 'fill', value, required: true, 'aria-label': 'Send time', 'data-testid': 'send-at', oninput });
const startSelect = (options, selected, onchange = () => {}) => h('select', { className: 'fill', 'aria-label': 'Start from', 'data-testid': 'start-from', onchange },
  options.map(o => h('option', { value: o.id, selected: o.id === selected }, `${o.name}, ${types(o.types.length)}`)));

const sameTypes = (a, b) => a.length === b.length && a.every(x => b.includes(x));

async function requestPage(reference) {
  const { clinic, people, base, state } = await load();
  const p = people.find(x => x.ref === reference && (joined(x) || x.status === 'waiting'));
  if (!p) return shell('patients', clinic, top(back(), title('Not found'), lead('This patient is no longer connected.')));
  if (!p.heldHere && state !== 'ok') return shell('patients', clinic, top(back(), title(`What you ask ${p.ref} for`)), serverCard(base, state));
  const before = p.request ?? { types: [], sendAt: clinic.usualRequest?.sendAt ?? '07:00' }, sends = p.selection?.types ?? [], platform = p.selection?.platform ?? null;
  const starts = [...(p.request ? [{ id: 'now', name: 'What you ask for now', types: before.types }] : []),
    ...(clinic.usualRequest ? [{ id: 'usual', name: 'Your usual request', types: clinic.usualRequest.types }] : []), ...presets()];
  const chosen = new Set(p.request ? before.types : clinic.usualRequest?.types ?? []); let sendAt = before.sendAt;
  const word = id => {
    const asked = before.types.includes(id), sending = sends.includes(id);
    if (chosen.has(id) && !asked) return sending ? 'Already sending' : 'New, needs approval';
    if (!chosen.has(id) && asked) return 'No longer asked for';
    if (sending) return asked ? 'Sending' : `Sending, added by ${who(p)}`;
    if (!chosen.has(id) || !p.selection) return '';
    return p.selection.declined.includes(id) ? `Turned off by ${who(p)}` : pending(p).includes(id) ? 'Needs approval' : '';
  };
  const status = h('p', { className: 'lead', 'data-testid': 'request-summary' });
  const send = h('button', { type: 'submit', className: 'btn', 'data-testid': 'send-request' }, `Send request to ${who(p)}`);
  const update = () => {
    const now = [...chosen], fresh = now.filter(x => !before.types.includes(x));
    const add = fresh.filter(x => !sends.includes(x)).length, have = fresh.length - add, drop = before.types.filter(x => !chosen.has(x)).length;
    const changed = !sameTypes(now, before.types) || sendAt !== before.sendAt;
    const parts = [add && `${add} new, for ${who(p)} to approve.`, have && `${have} that ${who(p)} already sends.`, drop && `${drop} no longer asked for.`, p.request && sendAt !== before.sendAt && 'A new time.'].filter(Boolean);
    status.replaceChildren('You ask for ', mark(types(now.length)), '. ', changed ? parts.join(' ') : 'Nothing has changed yet.');
    send.disabled = !changed || !now.length;
  };
  const pick = picker(chosen, update, { word, platform });
  update();
  const save = async e => {
    e.preventDefault(); if (!sendAt) return alertBanner('Choose a time.');
    send.disabled = true;
    const request = { types: catalogue.types.map(t => t.id).filter(x => chosen.has(x)), sendAt };
    const ok = await attempt(() => (p.heldHere ? api('/v1/admin/request', { reference: p.ref, request }) : server(base, 'PUT', `patients/${p.ref}`, { request })),
      'Could not send the request. Try again.');
    if (!ok) { send.disabled = false; return; }
    flash = `Request sent. ${who(p)} sees it when the app next checks in.`;
    app.replaceChildren(await requestPage(reference)); window.scrollTo(0, 0); app.querySelector('h1').focus();
  };
  const facts = [p.birthDate && `Born ${birthday(p.birthDate)}.`, p.recordID && `Record ${p.recordID}.`, p.name && `Reference ${p.ref}.`].filter(Boolean).join(' ');
  const count = answer(p);
  return shell('patients', clinic, top(back(), takeFlash(), title(`What you ask ${who(p)} for`),
    h('p', { className: 'small' }, facts, ' ', state === 'ok' && h('a', { href: `#/details/${p.ref}` }, p.name ? 'Edit details' : 'Add details')),
    lead(p.status === 'waiting' ? 'They see this request when they open the invitation.' : p.request ? ['Right now: ', mark(count.toLowerCase()), '.'] : 'Choose what to ask for.', ` Change the request here. ${who(p)} decides what to send.`)),
  h('form', { onsubmit: save }, h('section', {},
    h('p', { className: 'sentence' }, 'Start from ', startSelect(starts, starts[0]?.id, e => { chosen.clear(); for (const t of starts.find(s => s.id === e.target.value).types) chosen.add(t); pick.redraw(); update(); }),
      ' and send every morning at ', timeInput(sendAt, e => { sendAt = e.target.value; update(); }), '.'), pick.element),
  h('section', { className: 'finish' }, h('div', { 'aria-live': 'polite' }, status),
    h('div', { className: 'row' }, send, h('a', { className: 'btn sec', href: '#/patients' }, 'Cancel')),
    small(`New types are sent only after ${who(p)} approves them. If you stop asking for a type, the phone stops sending it, unless ${who(p)} added it. ${who(p)} can change any of this later, and you’ll see it here.`))));
}

// ---- Patient details and invitations ---------------------------------------------------------------------
let again = null, flash = null;
const takeFlash = () => { const text = flash; flash = null; return text && h('p', { className: 'banner ok', role: 'status' }, text); };
function detailFields(p = {}) {
  return h('div', { className: 'fields' }, field('Record ID in your software', h('input', { name: 'recordID', type: 'text', value: p.recordID ?? '', autocomplete: 'off', maxLength: 100, 'data-testid': 'record-id' })),
    field('Date of birth', h('input', { name: 'birthDate', type: 'date', value: p.birthDate ?? '', autocomplete: 'off' })),
    field('Patient name', h('input', { name: 'name', type: 'text', value: p.name ?? '', autocomplete: 'off', maxLength: 200, required: true, 'data-testid': 'patient-name' })));
}
const readDetails = form => { const f = new FormData(form), v = k => String(f.get(k) ?? '').trim() || null; return { name: v('name'), birthDate: v('birthDate'), recordID: v('recordID') }; };

async function detailsPage(reference) {
  const { clinic, people, base, state } = await load(), p = people.find(x => x.ref === reference);
  if (!p) return shell('patients', clinic, top(back(), title('Not found')));
  if (state !== 'ok') return shell('patients', clinic, top(back(), title(`Details for ${reference}`)), serverCard(base, state) ?? lead('Names need your own server. Connect it in Setup.'));
  return shell('patients', clinic, top(back(), title(p.name ? `Details for ${p.name}` : `Who is ${p.ref}?`), lead('These details are saved ', mark('on your own server'), ', not with Health.md.')),
    h('form', { onsubmit: async e => {
      e.preventDefault(); const details = readDetails(e.target);
      if (!details.name) return alertBanner('Enter the patient’s name.');
      if (await attempt(() => server(base, 'PUT', `patients/${p.ref}`, details), 'Could not save on your server. Try again.')) location.hash = '#/patients';
    } }, detailFields(p), h('div', { className: 'row' }, h('button', { className: 'btn', type: 'submit', 'data-testid': 'save-details' }, 'Save'), h('a', { className: 'btn sec', href: '#/patients' }, 'Cancel'))));
}

async function invitePage() {
  const { clinic, base, state } = await load(), from = again ?? {}; again = null;
  if (!clinic.policy) { location.hash = '#/setup'; return setupPage(); }
  if (base && state !== 'ok') return shell('patients', clinic, top(back(), title('Invite a patient')), serverCard(base, state));
  const starts = [{ id: 'usual', name: 'Your usual request', types: clinic.usualRequest.types }, ...presets()];
  if (from.request && !sameTypes(from.request.types, clinic.usualRequest.types)) starts.unshift({ id: 'before', name: 'What you asked for before', types: from.request.types });
  const start = startSelect(starts, starts[0].id), create = h('button', { className: 'btn', type: 'submit', 'data-testid': 'create-invitation' }, 'Create invitation');
  let created = null;   // kept when saving on the clinic's server fails, so trying again makes no second invitation
  const submit = async e => {
    e.preventDefault(); create.disabled = true;
    const details = base ? readDetails(e.target) : {}, request = { types: starts.find(s => s.id === start.value).types, sendAt: from.request?.sendAt ?? clinic.usualRequest.sendAt };
    if (base && !details.name) { create.disabled = false; return alertBanner('Enter the patient’s name.'); }
    const ok = await attempt(async () => {
      created ??= await api('/v1/admin/invitations', base ? {} : { request });
      if (base) await server(base, 'PUT', `patients/${created.handle}`, { ...details, request, requestKeyHash: await requestKeyHash(created.invitationCode), uploadKeyHash: await uploadKeyHash(created.invitationCode) });
      else created.uploadKeyHash = await uploadKeyHash(created.invitationCode);
    }, () => (created ? 'Could not save the patient on your server, so there is no link yet. Try again.' : 'Could not create an invitation. Try again.'));
    if (!ok) { create.disabled = false; return; }
    app.replaceChildren(invitationView(clinic, created, details)); window.scrollTo(0, 0); app.querySelector('h1').focus();
  };
  return shell('patients', clinic, top(back(), title('Invite a patient'),
    base ? lead('Say who this is for, so you recognize them in your list. This is saved ', mark('on your own server'), ', not with Health.md.')
      : lead('You get a one-time link and a short reference. Note the reference in the patient’s record: Health.md never learns who it belongs to.')),
  h('form', { onsubmit: submit }, base && detailFields(from), h('p', { className: 'sentence' }, 'Ask for ', start, '.'),
    h('div', { className: 'row' }, create, h('a', { className: 'btn sec', href: '#/patients' }, 'Cancel'))),
  small(base ? 'The patient doesn’t see these details, and they aren’t in the link. ' : '', 'You can change what you ask for at any time, and the patient decides what to send.'));
}

function qrSVG(text) {
  const cells = toQR(text), size = Math.sqrt(cells.length);
  let d = '';
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (cells[y * size + x]) d += `M${x} ${y}h1v1h-1z`;
  const make = (tag, attributes) => { const el = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(attributes)) el.setAttribute(k, v); return el; };
  const svg = make('svg', { viewBox: `-2 -2 ${size + 4} ${size + 4}`, class: 'qr', role: 'img', 'aria-label': 'Code the patient scans with their phone camera' });
  svg.append(make('path', { d, fill: '#16141C' }));
  return svg;
}
function invitationView(clinic, created, details) {
  const link = h('input', { type: 'text', readOnly: true, value: created.link, className: 'mono', 'data-testid': 'invite-link', 'aria-label': 'Link', onfocus: e => e.target.select() });
  const copy = h('button', { type: 'button', className: 'btn', 'data-testid': 'copy-link', onclick: async () => {
    try { await navigator.clipboard.writeText(created.link); copy.textContent = 'Copied'; } catch { link.focus(); copy.textContent = 'Now copy the selected link'; }
  } }, 'Copy link');
  const facts = [details.birthDate && `born ${birthday(details.birthDate)}`, details.recordID && `record ${details.recordID}`].filter(Boolean).join(', ');
  return shell('patients', clinic, top(title(`Invitation for ${details.name ?? created.handle}`),
    details.name ? lead(facts && ['Check it’s the right person: ', mark(facts), '. '], 'The link is shown only now.')
      : lead('Write ', mark(created.handle), ' in this patient’s record. The link is shown only now.')),
  section('Give it to the patient', null, h('div', { className: 'give' }, qrSVG(created.link),
    h('div', { className: 'grow stack' }, h('p', {}, 'They scan this with their phone camera, or open the link.'), field('Link', link), h('div', {}, copy)))),
  list(item('Works once,', `on one phone, until ${moment(created.expiresAtMilliseconds)}.`),
    item('Carries a one-time code,', 'never a password or the patient’s name.'),
    details.name && item(`Reference ${created.handle}`, 'is saved with this record on your server. You don’t need to write it down.')),
  created.uploadKeyHash && section('For your receiving system', null, h('div', { className: 'stack' },
    h('p', {}, 'Save this fingerprint with the reference. It is how your server knows which patient the data came from.'),
    field('Upload fingerprint', h('input', { type: 'text', readOnly: true, value: created.uploadKeyHash, className: 'mono', 'data-testid': 'upload-fingerprint', onfocus: e => e.target.select() })))),
  h('div', { className: 'row' }, h('a', { className: 'btn sec', href: '#/patients', 'data-testid': 'invite-done' }, 'Done')));
}

// ---- Setup -----------------------------------------------------------------------------------------------
async function setupPage() {
  const [clinic] = await Promise.all([api('/v1/admin/clinic'), loadCatalogue()]);
  const policy = clinic.policy ?? { refreshRequests: true }, usual = clinic.usualRequest ?? { types: presets()[0].types, sendAt: '07:00' };
  const chosen = new Set(usual.types), summary = h('p', { className: 'lead', 'aria-live': 'polite' }), chips = h('div', { className: 'chips' });
  const update = () => {
    summary.replaceChildren(mark(types(chosen.size)), chosen.size ? ' in your usual request:' : '. Choose at least one.');
    chips.replaceChildren(...catalogue.groups.flatMap(g => {
      const all = catalogue.types.filter(t => t.group === g.id), n = all.filter(t => chosen.has(t.id)).length;
      return n ? [h('span', { className: 'chip' }, `${g.name}, ${n === all.length ? 'all' : `${n} of ${all.length}`}`)] : [];
    }));
  };
  const pick = picker(chosen, update); update(); pick.element.hidden = true;
  const more = h('button', { type: 'button', className: 'btn sec', 'aria-expanded': 'false', 'data-testid': 'change-types', onclick: () => {
    pick.element.hidden = !pick.element.hidden; more.setAttribute('aria-expanded', String(!pick.element.hidden)); more.textContent = pick.element.hidden ? 'Change types' : 'Hide types';
  } }, 'Change types');
  const url = (name, value, placeholder) => h('input', { type: 'text', inputMode: 'url', className: 'mono', name, value: value ?? '', placeholder, autocomplete: 'off', autocapitalize: 'off', spellcheck: false, maxLength: 512, 'data-testid': name });
  const fresh = h('select', { className: 'fill', name: 'refresh', 'aria-label': 'Can your app ask for fresh data' },
    h('option', { value: 'yes', selected: policy.refreshRequests }, 'can'), h('option', { value: 'no', selected: !policy.refreshRequests }, 'can’t'));
  const save = async body => {
    let reply;
    const ok = await attempt(async () => { reply = await api('/v1/admin/setup', body); }, 'Could not save. Every link must start with https://, and the record link needs {recordID} in it once.');
    if (!ok) return;
    flash = !reply.changed ? 'Nothing changed.' : reply.policyChanged && clinic.connectedCount ? 'Saved. Each connected patient is asked to agree again before the next send.' : 'Saved.';
    if (reply.policy.api !== clinic.policy?.api) {
      // Another server needs another page policy and another key.
      sessionStorage.removeItem(SERVER_KEY);
      const next = reply.policy.api ? `/clinic/c/${clinic.clinicID}/` : '/clinic/';
      sessionStorage.setItem('healthmd.flash', flash);
      if (location.pathname === next) location.reload(); else location.replace(`${next}#/setup`);
      return;
    }
    app.replaceChildren(await setupPage()); window.scrollTo(0, 0);
  };
  const submit = e => {
    e.preventDefault(); const f = new FormData(e.target), v = k => String(f.get(k) ?? '').trim();
    if (!chosen.size) return alertBanner('Choose at least one type for your usual request.');
    const next = { refreshRequests: f.get('refresh') === 'yes', ...(v('api') ? { api: v('api') } : {}), ...(v('returnURL') ? { returnURL: v('returnURL') } : {}) };
    const body = { policy: next, usualRequest: { types: [...chosen], sendAt: f.get('sendAt') }, ...(v('recordURL') ? { recordURL: v('recordURL') } : {}) };
    const slash = s => (s ? s.replace(/\/?$/, '/') : '');
    const asksAgain = next.refreshRequests !== policy.refreshRequests || slash(next.api) !== slash(policy.api) || (next.returnURL ?? '') !== (policy.returnURL ?? '');
    if (!clinic.policy || !clinic.connectedCount || !asksAgain) return save(body);
    dialog('Ask everyone to agree again?', null, `This change is part of what patients agreed to, so ${plural(clinic.connectedCount, 'connected phone stops', 'connected phones stop')} sending until each patient agrees again.`, close => [
      h('button', { type: 'button', className: 'btn sec', onclick: close }, 'Go back'),
      h('button', { type: 'button', className: 'btn', 'data-testid': 'confirm-setup', onclick: () => { close(); save(body); } }, 'Save and ask again')]);
  };
  const time = timeInput(usual.sendAt); time.name = 'sendAt';
  return shell('setup', clinic,
    top(takeFlash(), !clinic.policy && h('p', { className: 'banner warn', role: 'status' }, 'Not set up yet. Patients can’t join until you save.'), title('Connection setup'),
      lead('This is where every new patient starts. You can ask each patient for something different, and they decide what to send.')),
    h('form', { 'aria-label': 'Connection setup', onsubmit: submit },
      section('Your usual request', null, h('p', { className: 'sentence' }, 'Every morning at ', time, ', the patient’s time, ask each phone to send to ', h('b', {}, host(clinic.endpoint)), '.'),
        summary, chips, h('div', {}, more), pick.element),
      section('What patients decide', null, h('p', { className: 'sentence' }, 'Patients choose what they send. They can add any other health data on their phone, turn types off and change the time.'),
        h('p', { className: 'sentence' }, 'Your app ', fresh, ' ask phones for the latest data.')),
      section('Your patient records', null, field('Your patient server (optional)', url('api', policy.api, 'https://'),
        'Shows names and record IDs here, and keeps what you ask each patient for. Your browser and the patient’s phone talk to it directly, so Health.md never receives any of it.'),
      field('Open a patient’s record at (optional)', url('recordURL', clinic.recordURL, 'https://…/{recordID}'), '{recordID} is replaced in your browser when you pick a name.')),
      section('Afterwards', null, field('When a patient has joined, link them back to your clinic (optional)', url('returnURL', policy.returnURL, 'https://'))),
      h('div', { className: 'row' }, h('button', { className: 'btn', type: 'submit', 'data-testid': 'save-setup' }, 'Save'),
        h('p', { className: 'small grow' }, 'Your usual request applies to new invitations. To change what a connected patient is asked for, open their request. To change where health data goes, contact Health.md.'))));
}

// ---- Sign in ---------------------------------------------------------------------------------------------
const SIGN_IN_PROBLEMS = {
  rejected: 'That clinic key did not work. Check it and try again.',
  locked: 'Too many tries from this network. Wait 15 minutes, then sign in again.',
  offline: 'Could not reach Health.md. Check your connection and try again.',
  suspended: 'This clinic’s Health.md access is suspended. Contact Health.md to restore it; patients can’t join until then.',
};
function signInPage() {
  const problem = signInProblem; signInProblem = null;
  const input = keyInput('tok'), button = h('button', { className: 'btn', type: 'submit', 'data-testid': 'sign-in' }, 'Sign in');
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
  return h('div', { className: 'signin' }, h('b', { className: 'wordmark' }, 'Health.md for clinics'),
    h('main', {}, h('form', { onsubmit: submit }, title('Sign in'), lead('Use the clinic key Health.md gave you.'),
      problem && h('p', { className: 'banner bad', role: 'alert', 'data-testid': 'sign-in-problem' }, SIGN_IN_PROBLEMS[problem]),
      h('label', { className: 'field', htmlFor: 'tok' }, h('span', {}, 'Clinic key'), input), h('div', {}, button),
      small('The key stays in this tab only and is gone when you close it.'))),
    h('p', {}, h('a', { href: SUPPORT }, 'Get help')));
}

// ---- Routing ---------------------------------------------------------------------------------------------
const REFERENCE = '([A-Z2-9]{4}-[A-Z2-9]{4})';
const PAGES = [[/^setup$/, setupPage, 'Setup'], [/^invite$/, invitePage, 'Invite a patient'], [new RegExp(`^request/${REFERENCE}$`), requestPage, 'What you ask for'],
  [new RegExp(`^details/${REFERENCE}$`), detailsPage, 'Patient details'], [/(?:)/, patientsPage, 'Patients']];
flash = sessionStorage.getItem('healthmd.flash'); sessionStorage.removeItem('healthmd.flash');
let turn = 0;
async function route() {
  document.querySelectorAll('.overlay').forEach(o => o.remove());
  const mine = ++turn, path = location.hash.replace('#/', '');
  let view, name;
  try {
    if (!sessionStorage.getItem(TOKEN_KEY)) throw new SignedOut();
    const [pattern, page, label] = PAGES.find(([p]) => p.test(path));
    name = label; view = await page(pattern.exec(path)[1]);
  } catch (e) {
    if (e instanceof SignedOut) { name = 'Sign in'; if (mine === turn) view = signInPage(); }
    else { name = 'Problem'; view = h('div', { className: 'signin' }, h('p', { className: 'banner bad', role: 'alert' }, 'Could not load. Check your connection and reload.')); }
  }
  if (mine !== turn) return;   // a newer page was opened while this one loaded
  document.title = `${name} · Health.md for clinics`;
  app.replaceChildren(view);
  window.scrollTo(0, 0);
}
addEventListener('hashchange', route);
route();
