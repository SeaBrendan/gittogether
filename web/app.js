/* GitTogether: the page. All data lives behind the gatekeeper (see ../worker). */
{
const API = (window.POTLUCK_API || '').replace(/\/$/, '');
const $ = (id) => document.getElementById(id);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const SP = window.POTLUCK_STORE_PREFIX || '';
const store = {
  get(k) { try { return localStorage.getItem(SP + k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(SP + k, v); } catch {} },
  del(k) { try { localStorage.removeItem(SP + k); } catch {} },
};
const pl = (n, one, many) => `${n} ${n === 1 ? one : (many || one + 's')}`;
const clone = (o) => JSON.parse(JSON.stringify(o));
const uid = () => { const a = new Uint8Array(9); crypto.getRandomValues(a); return Array.from(a, (b) => 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b % 56]).join(''); };

const DEFAULT_CATS = [{ name: 'Mains', target: 4 }, { name: 'Sides', target: 4 }, { name: 'Salads', target: 2 }, { name: 'Desserts', target: 3 }, { name: 'Drinks', target: 3 }, { name: 'Plates & cups', target: 1 }];
const LABEL = { going: 'Going', maybe: 'Maybe', no: 'No' };
const PHRASE = { going: 'is going', maybe: 'is a maybe', no: 'can’t make it', pending: 'hasn’t replied yet' };

// ---------- state ----------
const qs = new URLSearchParams(location.search);
const BASE = location.origin + location.pathname.replace(/index\.html$/, '');
let EID = qs.get('e');
const START = qs.get('start');
const JOIN = qs.get('p');
let PK = store.get('potluck-planner') || '';      // this phone's planner key, if it has one
let P = null;                                      // the planner (lists, saved events, my events, shared planners)
let plannerOff = false;
let plannerGone = false;                          // this device's planner access was removed or turned down
let pendingInfo = null;                            // this device is waiting for the organiser's approval
let S = null;                                      // the open event
let me = store.get('potluck-me') || '';
let view = null, flashId = null, busy = false, loadErr = '', loadFail = false;
// The RSVP being filled in on the event page. Nothing is saved until Send RSVP.
let R = null, RM = null, RO = null, DF = null, DR = new Map(), openTab = '', menuOpen = false, thanks = false;   // '', 'who' or 'dish': one section at a time

const eventLink = (id) => `${BASE}?e=${id}`;
// Change the address bar without reloading (ignored where the browser doesn't allow it).
const go = (url, replace) => { try { history[replace ? 'replaceState' : 'pushState'](null, '', url + location.hash); } catch {} };
const lists = () => P?.lists || [];
// Every event's guest list has a name. Event guest lists show in Guest lists; reusing one always makes a copy.
const evLists = () => P?.events || [];
const gName = (d) => (d?.gname || '').trim() || `${d?.event?.title || d?.title || 'Event'} guests`;
const XL = new Map(); // event guest lists copied in for a new event, keyed by a made-up list id
const findList = (id) => lists().find((l) => l.id === id) || XL.get(id);
const listNames = (ids) => ids.map((id) => findList(id)?.name).filter(Boolean).join(' + ');
const tpls = () => P?.tpls || [];
const isOwner = () => P?.role === 'owner';

async function api(method, path, body) {
  const headers = { 'content-type': 'application/json' };
  if (PK) headers['x-planner-key'] = PK;
  let res;
  try { res = await fetch(API + path, { method, headers, body: body ? JSON.stringify(body) : undefined }); }
  catch { const e = new Error('Couldn’t reach the server. Check your connection and try again.'); e.status = 0; throw e; }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(data.error || 'Something went wrong. Please try again.'); e.status = res.status; e.data = data; throw e; }
  return data;
}
// A friendly name for this device, shown to the organiser when it asks for approval.
function deviceLabel() {
  const u = navigator.userAgent || '';
  const dev = /iPad/.test(u) || (/Macintosh/.test(u) && navigator.maxTouchPoints > 1) ? 'iPad' : /iPhone/.test(u) ? 'iPhone' : /Android/.test(u) ? 'Android' : /Mac/.test(u) ? 'Mac' : /Windows/.test(u) ? 'Windows PC' : 'Computer';
  const br = /EdgA?\/|EdgiOS/.test(u) ? 'Edge' : /CriOS|Chrome/.test(u) ? 'Chrome' : /FxiOS|Firefox/.test(u) ? 'Firefox' : /Safari/.test(u) ? 'Safari' : 'browser';
  let app = false; try { app = navigator.standalone || matchMedia('(display-mode: standalone)').matches; } catch {}
  return `${dev} · ${app ? 'Home Screen app' : br}`;
}
const fmtDay = (d) => (d ? new Date(d + 'T12:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '');
const ago = (t) => { if (!t) return ''; const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };
function linkBlock(link) {
  return `<div class="lbl big">Send this link:</div><div class="linkbox"><input id="linkOut" readonly value="${esc(link)}" aria-label="Link"><button type="button" class="btn" id="copyLink">Copy</button></div>`;
}
function setPlanner(r) {
  PK = r.key; store.set('potluck-planner', PK); plannerOff = false; plannerGone = false;
  if (r.status === 'pending') { P = null; pendingInfo = { name: r.name, ownerName: r.ownerName }; return; }
  P = r.planner; pendingInfo = null;
  if (!me && P.name) { me = P.name; store.set('potluck-me', me); }
}
function remember(doc) {
  let v = []; try { v = JSON.parse(store.get('potluck-visited')) || []; } catch {}
  v = [{ id: doc.id, title: doc.event.title, date: doc.event.date }, ...v.filter((x) => x.id !== doc.id)].slice(0, 30);
  store.set('potluck-visited', JSON.stringify(v));
}

// ---------- event helpers ----------
// Every event offers an "Other" category for dishes that don't fit, unless the planner already made one.
const OTHER = { id: 'other', name: 'Other', target: 0 };
const allCats = () => (!S ? [] : S.cats.some((c) => /^other$/i.test(c.name.trim())) && !S.dishes.some((d) => d.cat === OTHER.id) ? S.cats : S.cats.concat(OTHER));
const catName = (id) => allCats().find((c) => c.id === id)?.name || '';
const people = () => (S ? S.households.flatMap((h) => h.people) : []);
const mine = () => (me && S ? S.households.find((h) => h.people.some((p) => p.name.toLowerCase() === me.toLowerCase())) : null);
function fmtWhen(e) {
  if (!e || !e.date) return e?.time ? fmtTime(e.time) : '';
  const d = new Date(e.date + 'T' + (e.time || '12:00'));
  if (isNaN(d)) return e.date;
  const day = d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) });
  return e.time ? `${day} · ${fmtTime(e.time)}` : day;
}
function fmtTime(t) { const [h, m] = t.split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')}${h < 12 ? 'am' : 'pm'}`; }
function tally() {
  const ps = people(), g = ps.filter((p) => p.status === 'going');
  return {
    going: g.length, adults: g.filter((p) => !p.kid).length, kids: g.filter((p) => p.kid).length, maybe: ps.filter((p) => p.status === 'maybe').length,
    families: S.households.filter((h) => h.people.some((p) => p.status === 'going')).length,
    waiting: S.households.filter((h) => h.people.length && h.people.every((p) => p.status === 'pending')),
  };
}
// Dishes as this person sees them: everyone's sent dishes, with their own unsent changes applied (marked unsent).
const viewDishes = () => [RM, RO, ...DR.values()].filter((X) => X && X.eid === S.id).reduce((all, X) => all.filter((d) => d.hid !== X.hid)
  .concat(X.draft.dishes.map((d) => ({ ...d, hid: X.hid, unsent: !X.orig.dishes.some((o) => JSON.stringify(o) === JSON.stringify(d)) }))), S.dishes);
const needed = () => { const all = viewDishes(); return S.cats.map((c) => ({ ...c, left: c.target - all.filter((d) => d.cat === c.id).length })).filter((c) => c.target && c.left > 0); };
const when = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : m < 1440 ? Math.round(m / 60) + ' hr ago' : new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }); };

// ---------- logos ----------
const I = (d, bg) => ({ d, bg });
const LOGOS = {
  potluck: I('<path d="M11 4.5c-1.6 2 1.6 3 0 5M16 3.5c-1.6 2 1.6 3 0 5M21 4.5c-1.6 2 1.6 3 0 5M6 14.5h20M14 12.5h4M8 14.5v8a4.5 4.5 0 0 0 4.5 4.5h7a4.5 4.5 0 0 0 4.5-4.5v-8M8 18H4.5M24 18h3.5"/>', '#ff7a2f'),
  rsvp: I('<rect x="4" y="7" width="24" height="18" rx="3"/><path d="M5 9l11 8 11-8"/><circle cx="24" cy="24" r="6" fill="#12a06a" stroke="#fff"/><path d="M21.3 24l1.9 1.9 3.6-3.7"/>', '#12a06a'),
  dish: I('<path d="M4 16h24a12 10 0 0 1-24 0zM11 5c-1.4 1.8 1.4 2.7 0 4.5M16 4c-1.4 1.8 1.4 2.7 0 4.5M21 5c-1.4 1.8 1.4 2.7 0 4.5M9 27h14"/>', '#e8505b'),
  who: I('<circle cx="16" cy="11" r="5"/><path d="M6.5 27c1.2-5.2 5-7.5 9.5-7.5s8.3 2.3 9.5 7.5"/>', '#7a5af8'),
  menu: I('<path d="M10 9h14M10 16h14M10 23h10"/><circle cx="6" cy="9" r=".8"/><circle cx="6" cy="16" r=".8"/><circle cx="6" cy="23" r=".8"/>', '#d99a00'),
  hist: I('<circle cx="16" cy="16" r="11"/><path d="M16 9.5V16l4.5 3"/>', '#4f6f95'),
  share: I('<path d="M7 7h18a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H14l-6 5v-5H7a3 3 0 0 1-3-3V10a3 3 0 0 1 3-3z"/><path d="M11 15h10M16 10.5V19.5"/>', '#1f9d55'),
  christmas: I('<path d="M16 3.5l-7.5 9.5h4L6 21.5h20l-6.5-8.5h4z"/><path d="M14 21.5V27h4v-5.5"/>', '#1f8f4e'),
  birthday: I('<rect x="6" y="15" width="20" height="12" rx="2"/><path d="M6 20.5c2.5 2 5 2 7.5 0s5-2 7.5 0 3.5 2 5 0M11 15v-4M16 15v-4M21 15v-4M11 6.5v.5M16 6.5v.5M21 6.5v.5"/>', '#e64980'),
  bbq: I('<path d="M5 12h22a11 8 0 0 1-22 0z"/><path d="M10.5 19l-3 8M21.5 19l3 8M16 20v7M12 3.5c-1.4 1.8 1.4 2.7 0 4.5M20 3.5c-1.4 1.8 1.4 2.7 0 4.5"/>', '#d9480f'),
  picnic: I('<path d="M5 14h22l-2.5 12h-17z"/><path d="M10 14a6 6 0 0 1 12 0M6.3 20h19.4M12 14l1.2 12M20 14l-1.2 12"/>', '#2b8a3e'),
  thanksgiving: I('<path d="M7 25C7 13 15 6 26 6c0 11-7 19-19 19z"/><path d="M7 25l12-12M12 20h5M15 17v-5"/>', '#b5651d'),
  gamenight: I('<g transform="rotate(-12 10 13)"><rect x="3" y="3.5" width="14" height="19" rx="2.2"/><path d="M10 9l2.6 4-2.6 4-2.6-4z" fill="currentColor" stroke="none"/></g><rect x="14.5" y="13.5" width="14" height="14" rx="3" fill="#0b7285"/><circle cx="18.5" cy="17.5" r="1.4" fill="currentColor" stroke="none"/><circle cx="21.5" cy="20.5" r="1.4" fill="currentColor" stroke="none"/><circle cx="24.5" cy="23.5" r="1.4" fill="currentColor" stroke="none"/>', '#0b7285'),
  easter: I('<path d="M16 4c-6 0-10 9-10 15a10 8.5 0 0 0 20 0c0-6-4-15-10-15z"/><path d="M6.6 17l3.1 2 3.1-2 3.2 2 3.1-2 3.1 2 3.1-2"/>', '#9c6ade'),
  newyear: I('<path d="M16 4v6M16 22v6M4 16h6M22 16h6M7.5 7.5l4.2 4.2M20.3 20.3l4.2 4.2M24.5 7.5l-4.2 4.2M11.7 20.3l-4.2 4.2"/>', '#3b5bdb'),
  wedding: I('<circle cx="12" cy="20" r="7"/><circle cx="20" cy="20" r="7"/><path d="M14 5h4l2 3-4 4-4-4z"/>', '#b08d2e'),
  baby: I('<rect x="11" y="10" width="10" height="17" rx="4"/><path d="M13 10V7.5a3 3 0 0 1 6 0V10M11 16h4M11 20h4"/>', '#3d8fd1'),
  graduation: I('<path d="M3 12l13-6 13 6-13 6z"/><path d="M9 15v6c0 2 3.5 3.5 7 3.5s7-1.5 7-3.5v-6M27 12.5v7"/>', '#495057'),
  gameday: I('<circle cx="16" cy="16" r="11"/><path d="M16 11l4.3 3.1-1.6 5h-5.4l-1.6-5zM16 5v6M26.5 13l-6.2 1.1M22.5 25l-3.8-5.9M9.5 25l3.8-5.9M5.5 13l6.2 1.1"/>', '#1971c2'),
  dinner: I('<path d="M10 4h12c0 7-2.5 11-6 11s-6-4-6-11zM16 15v10M11 27h10"/>', '#a61e4d'),
  family: I('<circle cx="11" cy="10" r="4"/><circle cx="22" cy="12" r="3.2"/><path d="M3.5 26c.8-5 3.7-8 7.5-8s6.7 3 7.5 8M17.5 20.5c1.2-1.8 2.8-2.8 4.5-2.8 3 0 5.2 2.6 6 7"/>', '#0ca678'),
};
const EVENT_TYPES = [['potluck', 'Potluck'], ['christmas', 'Christmas'], ['thanksgiving', 'Thanksgiving'], ['birthday', 'Birthday'], ['bbq', 'BBQ'], ['picnic', 'Picnic'], ['gamenight', 'Game night'], ['easter', 'Easter'], ['newyear', 'New Year'], ['wedding', 'Wedding'], ['baby', 'Baby shower'], ['graduation', 'Graduation'], ['gameday', 'Game day'], ['dinner', 'Dinner party'], ['family', 'Reunion']];
const typeLabel = (k) => (EVENT_TYPES.find((e) => e[0] === k) || [, 'Event'])[1];
const logo = (k) => { const L = LOGOS[k] || LOGOS.potluck; return `<span class="logo" style="background:${L.bg}"><svg viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${L.d}</svg></span>`; };
const CLOSE = '<button type="button" class="x" data-close aria-label="Close this window"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 5l10 10M15 5L5 15" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg>Close</button>';
const RMX = '<span><svg viewBox="0 0 14 14" aria-hidden="true"><path d="M3 3l8 8M11 3l-8 8" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg></span>';
const OK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const CX = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"/></svg>';
const PENCIL = '<span class="edit" aria-hidden="true"><svg viewBox="0 0 16 16"><path d="M10.5 2.5l3 3L6 13H3v-3z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg></span>';
const stepbar = (n, t, m) => `<div class="stepbar"><div class="n">Step ${n}</div><div class="t">${esc(t)}</div>${m ? `<p>${m}</p>` : ''}</div>`;
const ehead = (t, k, okLabel, word) => `<div class="sh"><div class="brand">${logo(k)}<h2>${esc(t)}</h2></div><div class="acts"><button type="button" class="okbtn${word ? ' word' : ''}" data-ok${word ? '' : ` aria-label="${esc(okLabel)}"`}>${word ? esc(word) : OK}</button><button type="button" class="cxbtn" data-cancel aria-label="Cancel and discard changes">${CX}</button></div></div>`;
const head = (t, back, k = 'rsvp') => back
  ? `<div class="sh"><button type="button" class="back" data-back>‹ Back</button>${CLOSE}</div><div class="brand" style="margin:8px 0 14px">${logo(k)}<h2 style="font-size:24px;letter-spacing:-.02em;margin:0">${esc(t)}</h2></div>`
  : `<div class="sh"><div class="brand">${logo(k)}<h2>${esc(t)}</h2></div>${CLOSE}</div>`;

let st;
function snack(msg) {
  clearTimeout(st);
  $('snackHost').innerHTML = `<div class="snack" role="status"><span>${esc(msg)}</span></div>`;
  st = setTimeout(() => { $('snackHost').innerHTML = ''; }, 4500);
}

// ---------- the page ----------
function approvalsHTML() {
  const reqs = [...(P.pending || []).map((d) => ({ ...d, pid: P.id, who: 'You' })),
    ...(P.shared || []).flatMap((s) => s.pending.map((d) => ({ ...d, pid: s.plannerId, who: s.name })))];
  if (!reqs.length) return '';
  return `<div class="approve"><div class="lbl" style="margin-top:0">Waiting for your approval</div>` + reqs.map((d) => `<div class="dev"><span class="t">${esc(d.who)}</span><span class="m">${esc(d.label)} · ${esc(ago(d.at))}</span>
    <span class="acts"><button type="button" class="tog2 yes" data-dact="approve" data-pid="${esc(d.pid)}" data-did="${esc(d.id)}">Approve</button><button type="button" class="tog2" data-dact="deny" data-pid="${esc(d.pid)}" data-did="${esc(d.id)}">Deny</button></span></div>`).join('') + '</div>';
}
function thanksHTML() {
  let visited = []; try { visited = JSON.parse(store.get('potluck-visited')) || []; } catch {}
  const here = { id: S.id, title: S.event.title, date: S.event.date, time: S.event.time };
  const all = [here, ...(P?.events || []), ...visited].filter((e, i, a) => a.findIndex((x) => x.id === e.id) === i);
  return `<div class="thx"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" stroke-width="2"/><path d="M7.5 12.5l3 3 6-6.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg><h2>Thanks for your response!</h2></div>
    <div class="thx-ev"><div class="lbl">Your events</div>${all.map((e) => `<a href="${esc(eventLink(e.id))}" ${e.id === S.id ? 'data-here' : ''}>${esc(e.title)}<span>${esc(fmtWhen(e) || 'No date yet')}${e.id === S.id ? ' · change your RSVP' : ''}</span></a>`).join('')}</div>`;
}
function homeEventsHTML() {
  let visited = []; try { visited = JSON.parse(store.get('potluck-visited')) || []; } catch {}
  const all = [...(P?.events || []), ...visited].filter((e, i, a) => a.findIndex((x) => x.id === e.id) === i);
  if (!all.length) return '';
  const now = new Date().toISOString().slice(0, 10);
  all.sort((a, b) => (b.date || '9999').localeCompare(a.date || '9999'));
  return `<div class="lbl" style="margin-top:28px">Your events</div>` + all.map((e) => `<a class="home-ev" href="${esc(eventLink(e.id))}"><span class="t">${esc(e.title)}</span><span class="m">${esc(fmtWhen(e) || 'No date yet')}${e.date && e.date < now ? ' · finished' : ''}</span></a>`).join('');
}
function render() {
  const has = !!S;
  $('eventHead').hidden = !has; $('eventBody').hidden = !has; $('welcome').hidden = has;
  // After Send RSVP: a simple thank-you screen, with small links to this person's events at the bottom.
  $('thanks').hidden = !(has && thanks);
  if (has && thanks) { $('eventHead').hidden = true; $('eventBody').hidden = true; $('thanks').innerHTML = thanksHTML(); }
  $('eventLogo').innerHTML = logo(has ? S.icon : 'potluck') + (has && canEdit() ? PENCIL : '');
  $('eventLogo').disabled = !has || !canEdit();
  $('editEvBtn').hidden = !canEdit();
  $('accBtn').hidden = !(has && S.access?.creator);
  if (has) $('accBtn').textContent = `Who can edit: ${S.lock ? (S.pin ? 'only me and co-planners' : 'only me') : 'anyone invited'}`;
  $('coBtn').hidden = !(has && P && S.coOn && !S.access?.creator && !S.access?.co);
  $('kindBox').hidden = has; $('evTitle').hidden = !has;
  for (const id of ['listsBtn2', 'tplsBtn2']) $(id).hidden = !P;
  $('plannerBtn2').hidden = !isOwner();
  $('pnameBtn').hidden = !P || has;
  if (P) $('pnameBtn').innerHTML = `Planning as <b>${esc(P.name)}</b> · change`;
  $('pasteBtn').hidden = true; // planner wording is never shown to people who aren't planners
  $('checkBtn').hidden = !pendingInfo || has;
  $('approvals').innerHTML = !has && isOwner() ? approvalsHTML() : '';
  $('homeLink').hidden = !P || !has;
  if (!has) {
    document.title = 'GitTogether';
    $('mainBtn').hidden = !P;
    $('mainBtn').textContent = 'Set up event';
    $('wLinks').hidden = !P;
    const again = loadFail ? ' <button type="button" class="recent" id="retryLoad">Try again</button>' : '';
    $('wNote').innerHTML = loadErr && P ? `<div class="offline">${loadFail ? 'That event couldn\u2019t be loaded just now.' : 'That event link didn\u2019t work.'} ${esc(loadErr)}${again}</div>` : loadErr && loadFail ? again : '';
    if (loadErr && !P) { $('wTitle').textContent = loadFail ? 'Couldn\u2019t load the event' : 'Event not found'; $('wText').textContent = loadErr; }
    else if (pendingInfo && !P) {
      const own = pendingInfo.ownerName === pendingInfo.name;
      $('wTitle').textContent = 'Waiting for approval';
      $('wText').textContent = own ? 'This device is waiting to join your planner. Approve it from a device you already use (Home, at the top), then tap Check again.' : `This device is waiting for ${pendingInfo.ownerName} to approve it for ${pendingInfo.name}’s planner. Let ${pendingInfo.ownerName} know, then tap Check again.`;
    }
    else if (P) { $('wTitle').textContent = 'Plan a get-together'; $('wText').textContent = 'Set up the event, then share the link in your family WhatsApp group. Everyone can RSVP for their household and say what they’re bringing.'; }
    else { $('wTitle').textContent = 'GitTogether'; $('wText').textContent = plannerOff ? 'You’re no longer a planner, so you can’t set up new events. You can still open event links.' : plannerGone ? 'This device no longer has planner access. To ask for access again, open your planner link. You can still open event links.' : 'Open the event link you were sent to RSVP.'; }
    $('homeEvents').innerHTML = homeEventsHTML();
    return;
  }
  const E = S.event;
  document.title = E.title;
  $('mainBtn').hidden = true;
  $('evTitle').textContent = E.title;
  // To-do flag: hollow until this household has sent an RSVP, filled once it has.
  const mh = mine(), sent = !!(mh && mh.people.some((x) => x.status && x.status !== 'pending'));
  $('guide').className = 'guide' + (sent ? ' done' : ' todo');
  $('guide').innerHTML = (sent ? FLAG_DONE : FLAG_TODO) + `<span>${sent ? 'Your RSVP has been sent. You can change it any time, then tap <b>Send RSVP</b> again.' : 'Review the event details, choose your RSVP, then tap <b>Send RSVP</b>. Nothing will be saved until you tap <b>Send RSVP</b>.'}</span>`;
  // Dishes signed up against what the event asks for.
  const goal = S.cats.reduce((n, c) => n + (c.target || 0), 0);
  const got = S.cats.reduce((n, c) => n + (c.target ? Math.min(c.target, S.dishes.filter((d) => d.cat === c.id).length) : 0), 0);
  $('evDish').hidden = !goal && !S.dishes.length;
  $('evDish').innerHTML = ICON_DISH + `<span>${goal ? `<b>${got} of ${goal}</b> dishes assigned` : `<b>${S.dishes.length}</b> ${S.dishes.length === 1 ? 'dish' : 'dishes'} signed up`}. Tap the <b>Bring a dish</b> button below to sign up</span>`;
  const wt = fmtWhen(E);
  $('evWhen').innerHTML = (wt ? `<div class="evinv">${ICON_CAL}<span>${esc(wt)}</span></div>` : '') + (E.place ? `<div class="evinv">${ICON_HOUSE}<span>${esc(E.place)}</span></div>` : '');
  const det = [E.host ? `Hosted by ${E.host}` : '', E.details].filter(Boolean).join('. ');
  $('evDetails').hidden = !det; $('evDetails').innerHTML = det ? ICON_INFO + `<span>${esc(det)}</span>` : '';
  const invP = S.households.reduce((n, h) => n + h.people.length, 0);
  $('evInv').hidden = !invP; $('evInv').innerHTML = `${ICON_PEOPLE}<span><b>${invP}</b> invited · ${pl(S.households.length, 'household')}</span>`;
  const coming = S.households.reduce((n, h) => n + h.people.filter((p) => p.status === 'going').length, 0);
  $('evCome').hidden = !invP; $('evCome').innerHTML = `${ICON_RSVP}<span><b>${coming}</b> coming so far<small>Tap <b>Who’s coming</b> below for details</small></span>`;
  $('meName').innerHTML = me ? `Responding as <b>${esc(me)}</b>${S.households.length && !mine() && askedMap()[S.id] !== me.toLowerCase() ? ' · <span class="offlist">not on the guest list</span>' : ''}` : 'Responding as: <b>not chosen yet</b>';
  $('meBtn').textContent = me ? 'Change user' : 'Choose who you are';
  const T = tally();
  $('stats').innerHTML = `<span class="n">${T.going}</span><span class="l">${T.going === 1 ? 'person' : 'people'}</span><span class="r"><b class="fig">${pl(T.families, 'family', 'families')}</b> · <b class="fig">${pl(T.adults, 'adult')}</b> · <b class="fig">${pl(T.kids, 'kid')}</b></span><span class="r">${T.maybe} maybe · ${pl(S.dishes.length, 'dish', 'dishes')}${T.waiting.length ? ` · waiting on ${pl(T.waiting.length, 'family', 'families')}` : ''}</span>`;
  const my = mine();
  const waitingH = T.waiting;
  // YOU sits next to the person this device belongs to (or the RSVP contact if the name isn't listed).
  const youAt = (h) => (h !== my ? -1 : Math.max(0, h.people.findIndex((p) => p.name.trim().toLowerCase() === (me || '').trim().toLowerCase())));
  const names = (h) => { const y = youAt(h); return h.people.map((p, i) => `<span class="nm ${p.status}"><span class="dot ${p.status}"></span>${esc(p.name)}${i === 0 ? CDOT : ''}${i === y ? ' <span class="you">YOU</span>' : ''}</span>`).join(''); };
  const waitOthers = waitingH.filter((h) => h !== my);
  $('list').innerHTML = [...(my ? [my] : []), ...S.households.filter((h) => h !== my && !waitingH.includes(h))].map((h) => {
    const going = h.people.filter((p) => p.status === 'going').length, maybe = h.people.filter((p) => p.status === 'maybe').length, none = h.people.every((p) => p.status === 'pending');
    const ds = S.dishes.filter((d) => d.hid === h.id);
    return `<li><div class="row static" data-id="${esc(h.id)}">
      <div class="a"><span class="names">${names(h)}</span><span class="cnt">${going || maybe ? `${going} going${maybe ? `<span class="cmaybe">${maybe} maybe</span>` : ''}` : none ? 'No reply yet' : 'not coming'}</span></div>
      ${ds.length ? `<div class="food">${ds.map((d) => `<div><b>${esc(d.title)}</b> · ${esc(catName(d.cat))}</div>`).join('')}</div>` : '<div class="none">Not bringing anything yet</div>'}
      ${rforBtn(h)}
    </div></li>`;
  }).join('') || '<li class="none" style="padding:16px 0">Nobody has replied yet.</li>';
  $('wait').innerHTML = waitOthers.length ? `<div class="h"><span>Waiting to hear from</span><span>${waitOthers.length}</span></div><ul class="list">${waitOthers.map((h) => `<li><div class="row static" data-id="${esc(h.id)}"><div class="a"><span class="names">${names(h)}</span><span class="cnt">No reply yet</span></div>${rforBtn(h)}</div></li>`).join('')}</ul>` : '';
  renderRsvp();
  if (flashId) { document.querySelector(`[data-id="${CSS.escape(flashId)}"]`)?.classList.add('flash'); flashId = null; }
}

// ---------- the RSVP on the event page ----------
const rforBtn = (h) => `<div class="rforrow"><button type="button" class="rfor" data-rfor="${esc(h.id)}">${h === mine() ? 'RSVP for my household' : `RSVP for ${esc(h.people.length > 1 ? `${h.people[0].name}’s household` : h.people[0]?.name || 'this household')}`}</button>${unsentAway(h.id) ? '<span class="nsent">Not sent yet</span>' : ''}</div>`;
const ICON_PEOPLE = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="3.2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M3 20c0-3.3 2.7-5.5 6-5.5s6 2.2 6 5.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="17" cy="9" r="2.6" fill="none" stroke="currentColor" stroke-width="2"/><path d="M17 14.5c2.4.3 4 2.2 4 4.8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
const ICON_RSVP = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="3" width="16" height="18" rx="2.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8.5 12.5l2.5 2.5 4.5-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const ICON_CAL = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M3 10h18M8 3v4M16 3v4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
const ICON_HOUSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 11.5L12 4l9 7.5M5.5 9.5V20h13V9.5M10 20v-5h4v5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const ICON_INFO = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 11v6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="12" cy="7.5" r="1.3" fill="currentColor"/></svg>';
const ICON_DISH = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 13h18a9 9 0 0 1-18 0z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M8 9c0-1.5 1-1.5 1-3M12 9c0-1.5 1-1.5 1-3M16 9c0-1.5 1-1.5 1-3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
const FLAG_TODO = '<svg viewBox="0 0 24 24" aria-label="Not sent yet"><path d="M5 21V4m0 0h11l-2 4 2 4H5" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/></svg>';
const FLAG_DONE = '<svg viewBox="0 0 24 24" aria-label="Sent"><path d="M5 21V4m0 0h11l-2 4 2 4H5z" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/></svg>';
const THUMBS = [['going', '👍', 'Going'], ['no', '👎', 'Can’t go'], ['maybe', '❓', 'Maybe']];
// The RSVP section shows one household at a time: your own (RM) or another you're answering for (RO).
// Switching keeps unsent changes: your own stay in RM, another household's are parked in DR until you go back.
// R is the household on screen. DF is the dish form for it.
function mkRsvp(hid, other) {
  const h = hid && S.households.find((x) => x.id === hid);
  const D = h ? { people: clone(h.people), note: h.note || '', dishes: clone(S.dishes.filter((d) => d.hid === h.id)) }
    : { people: me ? [{ id: uid(), name: me, status: 'pending', kid: false }] : [], note: '', dishes: [] };
  return { key: other ? 'o' : 'm', eid: S.id, hid: h ? h.id : uid(), isNew: !h, other: !!(h && other), orig: h ? clone(D) : { people: [], note: '', dishes: [] }, draft: D };
}
const xDirty = (X) => !!X && (X.isNew ? X.draft.people.some((p) => p.status !== 'pending') || X.draft.dishes.length > 0 || !!X.draft.note
  : JSON.stringify(X.draft) !== JSON.stringify(X.orig));
const act = () => RO || RM;
const rDirty = () => xDirty(act());
const rBusy = () => rDirty() || !!DF;
// Households with changes that aren't on screen and aren't sent yet.
const unsentAway = (hid) => (DR.has(hid) && xDirty(DR.get(hid))) || (!!RO && !!RM && RM.hid === hid && xDirty(RM));
const slot = (k) => (k === 'o' ? RO : RM);
const hhName = (X) => (X.draft.people.length > 1 || X.orig.people.length > 1 ? `${(X.orig.people[0] || X.draft.people[0]).name}’s household` : (X.orig.people[0] || X.draft.people[0] || { name: 'this household' }).name);
function syncRsvp() {
  // Follow the server while nothing is typed in; keep unsent changes otherwise.
  const keep = (X) => X && X.eid === S.id && (xDirty(X) || X.editing || (DF && DF.owner === X.key));
  const gone = (X) => !X.isNew && !S.households.some((h) => h.id === X.hid);
  if (!(keep(RM) && !gone(RM))) RM = mkRsvp(mine()?.id || null, false);
  if (RO && (RO.eid !== S.id || gone(RO) || RO.hid === RM.hid)) RO = null;
  else if (RO && !keep(RO)) { const ed = RO.editing; RO = mkRsvp(RO.hid, true); RO.editing = ed; }
  for (const [hid, X] of DR) if (X.eid !== S.id || gone(X) || !xDirty(X) || (RO && RO.hid === hid) || hid === RM.hid) DR.delete(hid);
  if (DF && slot(DF.owner) !== act()) DF = null;
  R = act();
}
function boxHTML(X) {
  const D = X.draft;
  if (!me && !X.other) return `<div class="rh"><h2>Your RSVP</h2></div><p class="sub">First, tell us who you are.</p><button type="button" class="btn" data-ract="who">Who are you?</button>`;
  return `<div class="rh"><h2>${esc(X.other ? 'RSVP for ' + hhName(X) : 'Your RSVP')}</h2></div>
    ${X.isNew ? '<p class="sub">You’re not on the guest list yet. Sending adds your household.</p>' : X.other ? `<p class="sub">You’re answering for this household. Anyone can.${RM ? ` <button type="button" class="linkbtn" data-rfor="${esc(RM.hid)}">Back to my household</button>` : ''}</p>` : ''}
    ${D.people.map((p, i) => `<div class="rp${X.editing ? ' ed' : ''}">${X.editing ? `<span class="nmf">${i === 0 ? CDOT : CGAP}<input data-rname="${esc(p.id)}" value="${esc(p.name)}" aria-label="Name" maxlength="60"></span>` : `<span class="who">${esc(p.name)}${i === 0 ? CDOT : ''}${p.kid ? '<small>Child</small>' : ''}</span>`}
      <span class="thumbs" role="group" aria-label="${esc(p.name)}">${THUMBS.map(([v, e, l]) => `<button type="button" data-rs="${v}" data-rp="${esc(p.id)}" aria-pressed="${p.status === v}" aria-label="${esc(p.name)}: ${l}" title="${l}">${e}</button>`).join('')}</span>
      ${X.editing ? `<span class="redit"><button type="button" class="kid" data-rkid="${esc(p.id)}" aria-pressed="${!!p.kid}">${p.kid ? 'Child ✓' : 'Child'}</button><button type="button" class="kid rrm" data-rrm="${esc(p.id)}" aria-label="Take ${esc(p.name || 'this person')} off this RSVP">Remove</button></span>` : ''}</div>`).join('') || '<p class="sub">Nobody on this RSVP yet.</p>'}
    ${X.editing ? `<div class="add"><input data-raddname placeholder="Add someone" aria-label="Add a person" maxlength="60"><button type="button" data-ract="addgo">Add</button></div>
      <label class="f" style="margin:12px 0 4px">Note<textarea data-rnote placeholder="Allergies, arriving late…" maxlength="300">${esc(D.note)}</textarea></label>
      ${X.isNew ? '' : '<div class="rmore"><button type="button" class="danger" data-ract="remove">Remove from event</button></div>'}` : ''}
    <p class="rkey">👍 Going · 👎 Can’t go · ❓ Maybe</p>
    ${D.note && !X.editing ? `<p class="sub" style="margin-top:6px">Note: ${esc(D.note)}</p>` : ''}
    ${D.dishes.length ? `<p class="sub" style="margin-top:6px">Bringing: <b>${esc(D.dishes.map((d) => d.title).join(', '))}</b></p>` : ''}
    <div class="rmore"><button type="button" data-ract="more" aria-expanded="${!!X.editing}">${X.editing ? 'Hide people and note options' : 'Add people, children or a note'}</button></div>
    <p class="unsent" data-unsent hidden>Not sent yet. Tap Send RSVP when you’re ready.</p><p class="err" data-rerr></p>`;
}
// Keeps Reset RSVP, the Send highlight and the "not sent yet" notes current, including while someone types.
function refreshDirty() {
  for (const X of [act()]) { if (!X) continue; const u = document.querySelector(`[data-box="${X.key}"] [data-unsent]`); if (u) u.hidden = !(xDirty(X) || (DF && DF.owner === X.key)); }
  $('sendRsvp').classList.toggle('dirty', rDirty());
  $('resetRsvp').disabled = !rBusy();
}
function renderNeed() {
  $('need').innerHTML = `<div class="seg two" role="group" aria-label="Dishes"><button type="button" data-dv="need" aria-pressed="${!menuOpen}">Still needed</button><button type="button" data-dv="menu" aria-pressed="${menuOpen}">Full menu</button></div>` +
    '<p class="nhint">Select a category to bring a dish. Nothing is saved until you tap <b>Send RSVP</b>.</p>' + menuHTML(!menuOpen);
}
function dishListHTML(X) {
  return `<div data-box="${X.key}"><div class="lbl" style="margin-top:18px">${X.other ? esc(hhName(X)) + ' is bringing' : 'You’re bringing'}</div>` +
    (X.draft.dishes.map((d) => `<button type="button" class="mydish" data-rd="${esc(d.id)}"><div class="t">${esc(d.title)}</div><div class="m">${esc([catName(d.cat), d.desc, d.by ? 'from ' + d.by : ''].filter(Boolean).join(' · '))}</div></button>`).join('') || '<p class="sub" style="margin:4px 0 0">Nothing yet. Tap a category above, or add a dish.</p>') +
    `<button type="button" class="plus" data-ract="adddish">+ Add a dish</button></div>`;
}
function renderRsvp() {
  syncRsvp();
  $('rsvpBox').dataset.box = act().key; $('rsvpBox').innerHTML = boxHTML(act());
  $('rsvpBox2').hidden = true; $('rsvpBox2').innerHTML = '';
  $('whoSec').hidden = openTab !== 'who'; $('dishSec').hidden = openTab !== 'dish';
  $('whoTab').setAttribute('aria-pressed', openTab === 'who'); $('dishTab').setAttribute('aria-pressed', openTab === 'dish');
  $('dishForm').innerHTML = DF ? dishFormHTML() : '';
  $('myDishes').innerHTML = dishListHTML(act());
  refreshDirty();
  renderNeed();
  growAll($('eventBody'));
}
// Adding or changing a dish happens right here in Bring a dish. Nothing is sent until Send RSVP.
// "From" lists the people in both open RSVPs; the dish goes to the household of whoever is picked.
function dishFormHTML() {
  const f = DF, opts = (X) => X.draft.people.map((p) => p.name).filter(Boolean).map((n) => `<option value="${X.key}|${esc(n)}" ${f.by === X.key + '|' + n ? 'selected' : ''}>${esc(n)}</option>`).join('') +
    `<option value="${X.key}|__all" ${f.by === X.key + '|__all' ? 'selected' : ''}>${X.other ? 'The whole of ' + esc(hhName(X)) : 'The whole household'}</option>`;
  const from = opts(slot(f.owner));
  return `<div class="dform" id="dform"><div class="lbl" style="margin-top:0">${f.did ? 'Change this dish' : 'Add a dish'}</div>
    <label class="f" for="dfCat">Category<select id="dfCat"><option value="" ${f.cat ? '' : 'selected'} disabled>Choose…</option>${allCats().map((c) => `<option value="${esc(c.id)}" ${f.cat === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
    <label class="f" for="dfTitle">Dish<input id="dfTitle" value="${esc(f.title)}" placeholder="e.g. Trifle" maxlength="100"></label>
    <label class="f" for="dfDesc">Description<textarea id="dfDesc" placeholder="Optional: what’s in it, allergens, how much" maxlength="500">${esc(f.desc)}</textarea></label>
    <label class="f" for="dfBy">From<select id="dfBy">${from}</select></label>
    <p class="err" id="dfErr"></p>
    <button type="button" class="btn" id="dfAdd">${f.did ? 'Update' : 'Add'} <span class="wn">(won’t send yet)</span></button>
    <div class="rmore" style="justify-content:space-between"><button type="button" id="dfCancel">${f.did ? 'Leave it as it was' : 'Don’t add a dish'}</button>${f.did ? '<button type="button" class="danger" id="dfRemove">Remove this dish</button>' : ''}</div></div>`;
}
function openDishForm(X, extra) {
  if (!X.draft.people.length) return rErr(me ? 'Add at least one person first.' : 'Tell us who you are first.', X);
  const d = extra.did && X.draft.dishes.find((x) => x.id === extra.did);
  const by = d ? (X.draft.people.some((p) => p.name === d.by) ? d.by : '__all') : (X.draft.people.some((p) => p.name === me) ? me : X.draft.people[0].name);
  DF = { owner: X.key, did: d ? d.id : null, cat: d ? d.cat : extra.cat || '', title: d ? d.title : '', desc: d ? d.desc || '' : '', by: X.key + '|' + by };
  if (openTab !== 'dish') openTab = 'dish';
  renderRsvp();
  setTimeout(() => { if (!$('dform')) return; try { $('dform').scrollIntoView({ block: 'start', behavior: 'smooth' }); } catch {} ($('dfCat').value ? $('dfTitle') : $('dfCat')).focus({ preventScroll: true }); }, 50);
}
function saveDishForm() {
  const f = DF;
  if (!f.cat) return void ($('dfErr').textContent = 'Pick a category.');
  if (!f.title.trim()) return void ($('dfErr').textContent = 'What are you bringing?');
  const [k, who] = f.by.split('|'), T = slot(k) || slot(f.owner), O = slot(f.owner);
  const by = who === '__all' ? T.draft.people.map((p) => p.name).join(' & ') : who;
  const vals = { cat: f.cat, title: f.title.trim(), desc: f.desc.trim(), by };
  const d = f.did && O.draft.dishes.find((x) => x.id === f.did);
  if (d) Object.assign(d, vals); else T.draft.dishes.push({ id: uid(), ...vals });
  DF = null; renderRsvp(); snack(d ? 'Updated. Not sent yet.' : 'Added. Not sent yet.');
}
function resetRsvp() {
  if (!rBusy()) return;
  const X = act(), who = X.other ? hhName(X) : 'your household';
  confirmBox('Reset my RSVP?', `The changes you haven’t sent yet for ${who} will be cleared. Answers that were already sent, by you or anyone else, aren’t changed.`, 'Reset my RSVP', () => {
    if (X === RO) RO = mkRsvp(RO.hid, true); else RM = null;
    R = null; DF = null; render(); snack('RSVP reset');
  });
}
function rErr(m, X = R) {
  const e = X && document.querySelector(`[data-box="${X.key}"] [data-rerr]`); if (!e) return snack(m);
  e.textContent = m; try { e.closest('.rsvp').scrollIntoView({ block: 'start', behavior: 'smooth' }); } catch {}
}
// Switch the RSVP section to another household (or back to your own). Unsent changes are kept, not lost.
function openOther(hid) {
  if (!(RO && RO.hid === hid)) {
    if (RO) { if (xDirty(RO)) DR.set(RO.hid, RO); RO = null; }
    if (hid !== RM.hid) { RO = DR.get(hid) || mkRsvp(hid, true); DR.delete(hid); }
    DF = null;
  }
  R = act(); render(); try { $('rsvpBox').scrollIntoView({ block: 'start', behavior: 'smooth' }); } catch {}
}
async function sendRsvp() {
  if (busy) return;
  const list = [act()].filter((X) => X && xDirty(X));
  if (!list.length) return snack(DF ? 'Tap Add (won’t send yet) on the dish first.' : 'Nothing new to send. Your RSVP is up to date.');
  if (list.includes(RM) && !me) return open({ type: 'who' });
  for (const X of list) {
    if (!X.draft.people.length) return rErr('Add at least one person.', X);
    if (X.draft.people.some((p) => p.status === 'pending')) return rErr('Choose 👍, 👎 or ❓ for everyone.', X);
  }
  const lines = list.flatMap((X) => rsvpLines(X.orig, X.draft, X.isNew));
  if (!lines.length) return snack('Nothing new to send. Your RSVP is up to date.');
  busy = true; $('sendRsvp').disabled = true;
  try {
    const myName = RM.orig.people.find((p) => p.name === me);
    await send(list.flatMap((X) => rsvpOps(X.orig, X.draft, X.isNew, X.hid)), lines.join('; '));
    const renamedMe = myName && RM.draft.people.find((p) => p.id === myName.id);
    if (renamedMe && renamedMe.name !== me) { me = renamedMe.name; store.set('potluck-me', me); }
    flashId = list[0].hid; if (list[0] === RO) RO = null; else RM = null; R = null; DF = null;
    render(); openShare(lines); view.thanks = true;
  } catch (e) { rErr(e.message, list[0]); } finally { busy = false; $('sendRsvp').disabled = false; }
}
function toggleSec(k) {
  openTab = openTab === k ? '' : k; renderRsvp();
  if (openTab) { const el = $(k === 'who' ? 'whoSec' : 'dishSec'); try { el.scrollIntoView({ block: 'start', behavior: 'smooth' }); } catch {} }
}
window.addEventListener('beforeunload', (e) => { if (S && rDirty()) { e.preventDefault(); e.returnValue = ''; } });

// ---------- windows ----------
function open(v) { view = v; redraw(true); }
// True while the person is typing in a window, so background refreshes leave it alone.
const typing = () => { const a = document.activeElement; return !!(a && a.closest && a.closest('.sheet') && a.matches('input,textarea,select')); };
const typingOnPage = () => { const a = document.activeElement; return !!(a && a.closest && a.closest('#eventBody') && a.matches('input,textarea,select')); };
function close() {
  const th = view?.thanks;
  view = null; $('layer').innerHTML = '';
  if (th) showThanks(true);
}
function showThanks(on) { thanks = on; render(); try { document.querySelector('.app').scrollTop = 0; } catch {} }
function redraw(first) {
  if (!view) return;
  if (view.form && !first) return; // never rebuild a form someone is typing in
  const old = document.querySelector('.sheet'), top = old?.scrollTop || 0;
  $('layer').innerHTML = `<div class="scrim" id="scrim"><div class="sheet pad" role="dialog" aria-modal="true">${VIEWS[view.type]()}</div></div>`;
  const sh = document.querySelector('.sheet');
  if (!first) { sh.style.animation = 'none'; sh.scrollTop = top; }
  fit(); growAll(sh);
  if (view.type === 'ev') updTpl();
}
const backOrClose = () => (view?.back ? open(view.back) : close());
// The full menu opens in place, under the categories; it never takes you to another screen.
// One list of categories. "Still needed" is the same list, filtered to the categories that still need dishes.
// Tapping a category opens the dish form for it, on this page.
function menuHTML(onlyNeeded) {
  const all = viewDishes();
  const cats = allCats().map((c) => ({ c, ds: all.filter((d) => d.cat === c.id) })).map((x) => ({ ...x, l: x.c.target - x.ds.length }))
    .filter((x) => (x.c !== OTHER || x.ds.length) && (!onlyNeeded || (x.c.target && x.l > 0)));
  if (!cats.length) return '<div class="done">Everything’s covered</div>';
  return '<div class="menu" id="menuList">' + cats.map(({ c, ds, l }) =>
    `<button type="button" class="mcat" data-need="${esc(c.id)}"><span class="mn">${esc(c.name)}</span><span class="ml">${!c.target ? '' : l > 0 ? l + ' needed' : 'covered'}</span><span class="mp" aria-hidden="true">+</span></button>` +
    (ds.length ? `<ul>${ds.map((d) => `<li><span>${esc(d.title)}${d.unsent ? ' <em class="ns">not sent yet</em>' : ''}</span><span>${esc(d.by)}</span></li>`).join('')}</ul>` : '')
  ).join('') + '</div>';
}
const isEditView = () => view && ['h', 'ev', 'dish', 'list', 'tpl'].includes(view.type);
const rctx = () => ({ hid: view.hid, isNew: view.isNew, draft: view.draft, orig: view.orig, inline: view.inline });
// Text boxes grow to show everything in them, so nobody has to scroll inside a box.
const grow = (t) => { if (!t || t.id === 'msg' || !t.isConnected) return; t.style.height = 'auto'; if (t.scrollHeight) t.style.height = Math.max(64, t.scrollHeight + 4) + 'px'; };
const growAll = (root = document) => root.querySelectorAll('textarea').forEach(grow);
// On phones, the keyboard keeps pulling the window back to the box being typed in. Dragging the window anywhere
// outside that box, or tapping a blank spot, closes the keyboard so people can scroll freely.
let touchY = null;
document.addEventListener('touchstart', (e) => { touchY = e.touches[0]?.clientY ?? null; }, { passive: true });
document.addEventListener('touchmove', (e) => {
  const a = document.activeElement;
  if (touchY === null || !a || !a.matches || !a.matches('input,textarea,select') || a.contains(e.target)) return;
  if (Math.abs((e.touches[0]?.clientY ?? touchY) - touchY) < 10) return;
  a.blur(); touchY = null;
}, { passive: true });
document.addEventListener('touchend', (e) => {
  const a = document.activeElement;
  if (touchY !== null && a && a.matches && a.matches('input,textarea,select') && !(e.target.closest && e.target.closest('input,textarea,select,label,button,a'))) a.blur();
  touchY = null;
}, { passive: true });
function fit() { const m = $('msg'); if (m) { m.style.height = 'auto'; m.style.height = (m.scrollHeight + 4) + 'px'; } }
function waLink(txt) { return 'https://wa.me/?text=' + encodeURIComponent(txt); }
function msgBlock(txt, closeLabel = 'Not now') {
  return `<textarea class="msg" id="msg" aria-label="Message">${esc(txt)}</textarea>
    <a class="btn" id="waGo" href="${esc(waLink(txt))}" target="_blank" rel="noopener">Open WhatsApp</a>
    <div class="links"><button type="button" class="danger" data-close>${closeLabel}</button><button type="button" class="danger" id="copy">Copy text</button></div>`;
}

// A blue dot marks the RSVP contact: the first person in a household, who replies for everyone in it.
const CDOT = '<span class="cdot" title="RSVP contact" aria-label="RSVP contact"></span>';
const CGAP = '<span class="cdot gap" aria-hidden="true"></span>';
const CKEY = '<p class="ckey"><span class="cdot"></span>RSVP contact: replies for the household</p>';
const VIEWS = {
  redeem() {
    return head('Welcome', false, 'family') + `<p class="sub">This sets you up as the organiser on this device. You can open this link on each of your devices.</p>
      <div class="note-box">Afterwards, bookmark this page or add it to your Home Screen.</div>
      <label class="f" for="rName">Your name<input id="rName" autocomplete="name" placeholder="Your name" value="${esc(me)}"></label>
      <p class="err" id="rErr"></p>
      <button type="button" class="btn" id="rGo">Set me up</button>`;
  },
  pname() {
    return head('Your name', false, 'who') + `<p class="sub">This is the name family members see, for example when a device is waiting for approval. It also becomes your name on events on this device, so use the same name as on your guest lists.</p>
      <label class="f" for="pnIn">Your name<input id="pnIn" value="${esc(P.name)}" autocomplete="name" maxlength="60"></label>
      <p class="err" id="pnErr"></p>
      <button type="button" class="btn" id="pnGo">Save</button>`;
  },
  acc() {
    return head('Who can edit', false, 'family') + `<p class="sub">Guests can always RSVP and say what they’re bringing. This decides who can change the event itself.</p>
      <div class="access" id="accRows">${accessHTML()}</div>
      <p class="err" id="accErr"></p>
      <button type="button" class="btn" id="accSave">Save</button>`;
  },
  copin() {
    return head('Co-planner', false, 'family') + `<p class="sub">Enter the PIN the event’s planner gave you. As a co-planner you can edit this event, just like them.</p>
      <label class="f" for="cpIn">Co-planner PIN<input id="cpIn" inputmode="numeric" pattern="[0-9]*" maxlength="8" autocomplete="off"></label>
      <p class="err" id="cpErr"></p>
      <button type="button" class="btn" id="cpGo">Continue</button>`;
  },
  join() {
    return head('Planner setup', false, 'family') + `<p class="sub">Set yourself up as a planner on this device, so you can create events, guest lists and saved events.</p>
      <div class="note-box">The first device you use is ready straight away. Each extra device or browser needs the organiser’s approval. Afterwards, bookmark this page or add it to your Home Screen.</div>
      <p class="err" id="jErr"></p>
      <button type="button" class="btn" id="jGo">Set up on this device</button>`;
  },
  paste() {
    return head('Use a planner link', false, 'family') + `<p class="sub">If you were sent a planner link, or this is your Home Screen app, paste the link here.</p>
      <label class="f" for="pasteIn">Planner link<input id="pasteIn" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="https://…"></label>
      <p class="err" id="pasteErr"></p>
      <button type="button" class="btn" id="pasteGo">Continue</button>`;
  },
  who() {
    let ask = '';
    if (view.pending) {
      const hit = view.hit, hh = S.households.find((h) => h.people.includes(hit));
      ask = `<div class="ask"><p><b>${esc(hit.name)}</b> is already on ${esc(hh.people[0].name)}’s RSVP. Is that you?</p><div class="two"><button type="button" class="btn" data-pick="${esc(hit.name)}">Yes, that’s me</button><button type="button" class="btn sec" data-pick="${esc(view.pending)}">No</button></div></div>`;
    }
    // One name per household: the first person, who replies for everyone in it.
    const heads = S.households.map((h) => h.people[0]).filter(Boolean);
    return head('Who are you?', false, 'who') + `<p class="sub">Tap your name, or the name of whoever replies for your household. This phone remembers it. No sign-in.</p>
      <div class="picker">${heads.map((p) => `<button type="button" data-pick="${esc(p.name)}">${esc(p.name)}${CDOT}</button>`).join('')}</div>
      <label class="f" for="newName">Not listed?<input id="newName" autocomplete="name" placeholder="Your name" value="${esc(view.pending || '')}"></label>
      ${ask || '<button type="button" class="btn" id="newGo">Continue</button>'}`;
  },
  h() {
    const D = view.draft, h = view.hid && S.households.find((x) => x.id === view.hid);
    const title = view.isNew || h === mine() ? 'Your RSVP' : `${(h || D).people[0]?.name || 'This'}’s RSVP`;
    return ehead(title, 'rsvp', 'Save RSVP') + `<p class="sub">${view.inline ? 'Make your changes and tap ✓. Nothing is sent until you tap Send RSVP on the event page.' : 'Make your changes, then tap ✓ to save or ✕ to cancel. Anyone in the family can update this.'}</p>
      <div class="lbl">Who’s coming</div>
      ${D.people.length ? CKEY : ''}${D.people.map((p, i) => `<div class="p">
        <button type="button" class="rmx" data-rmp="${esc(p.id)}" aria-label="Remove ${esc(p.name)}">${RMX}</button>
        <span class="nmf">${i === 0 ? CDOT : CGAP}<input aria-label="Name" value="${esc(p.name)}" data-rename="${esc(p.id)}" maxlength="60"></span>
        <button type="button" class="kid" data-kid="${esc(p.id)}" aria-pressed="${p.kid}">${p.kid ? 'Child ✓' : 'Child'}</button>
        <div class="seg" role="group" aria-label="${esc(p.name)}">${['going', 'maybe', 'no'].map((s) => `<button type="button" data-s="${s}" data-st="${esc(p.id)}" aria-pressed="${p.status === s}">${LABEL[s]}</button>`).join('')}</div>
      </div>`).join('') || '<p class="sub" style="margin:10px 0">Nobody on this RSVP yet.</p>'}
      <div class="add"><input id="addName" placeholder="Add someone" aria-label="Add a person" maxlength="60"><button type="button" id="addGo">Add</button></div>
      <div class="lbl">Bringing</div>
      ${D.dishes.map((d) => `<button type="button" class="d" data-d="${esc(d.id)}"><div class="t">${esc(d.title)}</div><div class="m">${esc([catName(d.cat), d.desc, 'from ' + d.by].filter(Boolean).join(' · '))}</div></button>`).join('')}
      <button type="button" class="plus" id="addDish">+ Add a dish</button>
      <div class="lbl">Note</div>
      <div class="note"><textarea id="note" placeholder="Allergies, arriving late…" aria-label="Note" maxlength="300">${esc(D.note)}</textarea></div>
      <p class="err" id="hErr"></p>
      ${view.isNew ? '' : '<div class="links"><span></span><button type="button" class="danger" id="rmH">Remove from event</button></div>'}`;
  },
  dish() {
    const D = view.draft, d = D.dishes.find((x) => x.id === view.did);
    const by = d?.by || (D.people.some((p) => p.name === me) ? me : D.people[0]?.name || me);
    const cat = d?.cat || view.cat;
    return head(d ? 'Edit dish' : 'Add a dish', true, 'dish') + `
      <label class="f" for="dc">Category<select id="dc"><option value="" ${cat ? '' : 'selected'} disabled>Choose…</option>${allCats().map((c) => `<option value="${esc(c.id)}" ${cat === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
      <label class="f" for="dt">Dish<input id="dt" value="${esc(d?.title || '')}" placeholder="e.g. Trifle" maxlength="100"></label>
      <label class="f" for="dd">Description<textarea id="dd" placeholder="Optional: what’s in it, allergens, how much" maxlength="500">${esc(d?.desc || '')}</textarea></label>
      <label class="f" for="db">From<select id="db">${D.people.map((p) => `<option ${p.name === by ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}<option value="__all">The whole household</option></select></label>
      <p class="err" id="derr"></p>
      <button type="button" class="btn" id="dsave">${d ? 'Done' : 'Add to RSVP'}</button>
      ${d ? '<div class="links"><span></span><button type="button" class="danger" id="drm">Remove this dish</button></div>' : ''}
      <p class="sub" style="margin-top:14px">${view.toPage ? 'This goes into your RSVP. Tap Send RSVP to send it.' : view.inline ? 'This goes into your RSVP. Tap ✓, then Send RSVP.' : 'This goes into your RSVP. Tap ✓ there to save.'}</p>`;
  },
  ev() {
    const f = view.f, edit = view.mode === 'edit', e = f.vals || (edit ? S.event : { title: '', date: '', time: '', place: '', host: me, details: '' });
    const tm = view.mode === 'tpl';
    const tp = !edit && !tm && f.tpl && tpls().find((t) => t.id === f.tpl);
    const fl = !edit && !tm && !tp && f.fromList && findList(f.fromList);
    const need = !!(tp || fl);   // started from saved information: point at what's still missing
    const miss = (v, word) => (need ? ` <span class="pickme"${v ? ' hidden' : ''}>${word}</span>` : '');
    const intro = tm ? `<label class="f" for="tName2">Saved event name<input id="tName2" value="${esc(f.tname)}" placeholder="e.g. Annual potluck" maxlength="120"></label><p class="sub">Every new event made from this starts with these details. The date is picked each time.</p>`
      : edit ? `<p class="sub">${S.lock ? 'Only the event’s organiser and co-planners can change these.' : 'Anyone invited can change these.'} Tap ✓ to save or ✕ to cancel.</p>`
      : tp ? `<div class="from-tpl">${logo(tp.icon)}<div><div class="k">New event based on your saved event</div><div class="n">${esc(tp.name)}</div><p>Change anything you like. The saved event itself stays as it is.</p><button type="button" class="recent" id="tplSwitch">Choose something else</button></div></div>`
      : fl ? `<div class="from-tpl">${logo('family')}<div><div class="k">${XL.has(fl.id) ? 'New event with a copy of this guest list' : 'New event for your saved guest list'}</div><div class="n">${esc(fl.name)}</div><p>${esc(listSize(fl))} invited.</p><button type="button" class="recent" id="tplSwitch">Choose something else</button></div></div>`
      : '';
    const stepN = f.path === 'direct' || f.path === 'tplv' ? 1 : f.path === 'saved' ? 3 : 2;
    const stepTop = edit || tm ? '' : tp ? stepbar(stepN, 'Pick a date and check the details', 'Guests come from the saved event’s guest list. You can replace it below.')
      : fl ? stepbar(stepN, 'Add the event details', `Guests are already added from “${esc(fl.name)}”.`)
      : stepbar(stepN, 'Fill in the event details', P ? 'Guests: pick a guest list below, or skip it and people add themselves when they RSVP.' : 'Guests add themselves when they RSVP from the link you send.');
    return ehead(tm ? 'Edit saved event' : edit ? 'Edit event' : 'New event', f.icon, tm ? 'Save saved event' : edit ? 'Save event changes' : tp ? `Create event from ${tp.name}` : 'Create event') + stepTop + intro + `
      ${f.acc ? `<div class="lbl" style="margin-top:4px">Who can edit this event?</div><div class="access" id="accRows" style="margin-bottom:12px">${accessHTML()}</div>` : ''}
      ${edit ? `<button type="button" class="btn sec" id="evInvite" style="margin-bottom:20px">Invite the group</button>` : ''}
      ${P && !edit ? `<div class="lbl" style="margin-top:4px">${tm ? 'Guest lists to invite' : 'Who’s invited?'}</div>
      ${tp ? '' : `<p class="sub" style="margin:0 0 8px">${tm ? 'Everyone on these lists is added to each new event as “no reply yet”.' : 'Optional. Pick saved lists and those families can just tap their names to reply.'}</p>`}
      ${tp ? (() => {
        const own = tp.lists.filter((id) => lists().some((l) => l.id === id)), names = own.map((id) => lists().find((l) => l.id === id).name);
        if (!own.length) return '';
        return f.listsReplaced
          ? `<div class="note-box">Pick the guest list to use instead.<br><button type="button" class="recent" id="restoreLists" style="margin:4px 0 0;padding:4px 0">Use the saved event’s list again</button></div>`
          : `<div class="note-box">Guest list from the saved event: <b>${esc(names.join(', '))}</b><br><button type="button" class="recent" id="replLists" style="margin:4px 0 0;padding:4px 0">Replace with a different list</button></div>`;
      })() : ''}
      <div class="chips" id="flists"><button type="button" class="chip newchip" id="newListF">+ New guest list</button>${listChips(f, true)}</div>
      <p class="sub" id="invSum" style="margin:8px 0 0">${inviteSummary(f, edit)}</p>` : ''}
      <div class="lbl">Type of get-together</div>
      <div class="typerow">${EVENT_TYPES.map(([k, l]) => `<button type="button" data-ficon="${k}" aria-pressed="${f.icon === k}">${logo(k)}<span>${esc(l)}</span></button>`).join('')}</div>
      <label class="f${need && !e.title ? ' pick' : ''}" for="eTitle" id="eTitleL">Event name${miss(e.title, 'add one')}<input id="eTitle" value="${esc(e.title)}" placeholder="e.g. ${esc(typeLabel(f.icon))} at Nana’s" maxlength="120"></label>
      ${tm ? `<label class="f" for="eTime">Time<input id="eTime" type="time" value="${esc(e.time)}"></label>` : `<div class="two2"><label class="f${need && !e.date ? ' pick' : ''}" for="eDate" id="eDateL">Date${miss(e.date, 'pick one')}<input id="eDate" type="date" value="${esc(e.date)}"></label><label class="f" for="eTime">Time<input id="eTime" type="time" value="${esc(e.time)}"></label></div>`}
      <label class="f" for="ePlace">Where<input id="ePlace" value="${esc(e.place)}" placeholder="Address or place" maxlength="200"></label>
      <label class="f" for="eHost">Hosted by<input id="eHost" value="${esc(e.host)}" placeholder="Your name" autocomplete="name" maxlength="60"></label>
      <label class="f" for="eDet">Details <span style="font-weight:400">(optional)</span><textarea id="eDet" placeholder="Parking, kids welcome, anything else to bring…" maxlength="2000">${esc(e.details)}</textarea></label>
      <div class="lbl">What should people bring?</div>
      <p class="sub" style="margin:0 0 4px">Roughly how many of each you’d like. “Any” means no target.</p>
      <div id="catRows">${catRowsHTML()}</div>
      <button type="button" class="plus" id="addCat">+ Add a category</button>
      ${edit ? `<div class="lbl big" style="margin-top:28px">Guest list</div><div id="gSec">${guestSecHTML()}</div>` : ''}
      ${edit && (S.access?.creator || S.access?.co) ? `<button type="button" class="btn dangerbtn" id="evReset" style="margin-top:32px">Reset event</button>` : ''}
      <p class="err" id="eErr"></p>
      ${tp ? `<div class="tpl-sum"><div id="tplSum"></div>
        <div class="tpl-save" id="tplSave" hidden>
          <div class="k">What about your saved event?</div>
          ${[['keep', `Keep \u201c${esc(tp.name)}\u201d as it is`], ['update', `Update \u201c${esc(tp.name)}\u201d with my changes`], ['new', 'Save my changes as a new saved event']].map(([v, l]) => `<button type="button" class="opt" data-tplsave="${v}" aria-pressed="${(f.tplSave || 'keep') === v}"><span class="radio"></span>${l}</button>`).join('')}
          <label class="f" for="tplNewName" id="tplNewWrap" ${f.tplSave === 'new' ? '' : 'hidden'} style="margin:6px 0 0">Name for the new saved event<input id="tplNewName" value="${esc(f.tplNewName ?? tp.name + ' (new)')}" maxlength="120"></label>
        </div></div>` : ''}
      ${edit || tm ? '' : `<button type="button" class="btn" id="eSave" style="margin-top:8px">${tp ? `Create event from “${esc(tp.name)}”` : 'Create event'}</button>`}`;
  },
  start() {
    const card = (go, k, t, m) => `<button type="button" class="choice" data-start="${go}">${logo(k)}<span class="c"><span class="t">${t}</span><span class="m">${m}</span></span><span class="go" aria-hidden="true">›</span></button>`;
    return head('Set up event', false, 'potluck') + stepbar(1, 'Choose how to start', 'A blank event, or one filled in from your saved events and guest lists.') + `
      ${card('new', 'potluck', 'New event', 'Start with a blank event and fill in everything yourself')}
      ${card('saved', 'family', 'From saved information', `Start from ${[tpls().length ? pl(tpls().length, 'saved event') : '', (lists().length + evLists().length) ? pl(lists().length + evLists().length, 'guest list') : ''].filter(Boolean).join(' or ')}. You add whatever is missing.`)}`;
  },
  startSaved() {
    const card = (attr, id, k, t, m) => `<button type="button" class="choice" ${attr}="${esc(id)}">${logo(k)}<span class="c"><span class="t">${esc(t)}</span><span class="m">${esc(m)}</span></span><span class="go" aria-hidden="true">›</span></button>`;
    return head('From saved information', true, 'family') + stepbar(2, 'Pick what to start from', 'Only what’s saved is filled in. You’ll add the rest in the next step.') + `
      ${tpls().length ? `<div class="lbl big" style="margin-top:4px">Start from a saved event</div><p class="sub" style="margin:0 0 8px">Fills in everything except the date.</p>${tpls().map((t) => card('data-usetpl', t.id, t.icon, t.name, tplSummary(t))).join('')}` : ''}
      ${lists().length ? `<div class="lbl big">Start from a saved guest list</div><p class="sub" style="margin:0 0 8px">Fills in who’s invited. You add the event details.</p>${lists().map((l) => card('data-uselist', l.id, 'family', l.name, listSize(l))).join('')}` : ''}
      ${evLists().length ? `<div class="lbl big">Start from an event’s guest list</div><p class="sub" style="margin:0 0 8px">Uses a copy, so the other event isn’t changed.</p>${evLists().map((e) => card('data-useev', e.id, 'family', gName(e), 'From ' + e.title)).join('')}` : ''}`;
  },
  guests() {
    const how = view.how === 'scratch' ? 'Starting over with an empty list. ' : view.how === 'pick' ? 'Filled in from the guest lists you picked. People already on the event keep their answers. ' : '';
    return ehead('Guest list', S.icon, 'Keep these guest list changes', 'Done') + `<label class="f" for="gName">Guest list name<input id="gName" value="${esc(view.f.gname)}" maxlength="120"></label><p class="sub" style="margin:-4px 0 12px">You’ll find it under Guest lists on the home page.</p><div class="note-box" style="margin:4px 0 12px"><b>Changes to guests affect their RSVPs and the dishes they’re bringing.</b> Anyone you remove loses their RSVP and dishes.</div>
      <p class="sub">${how}<span id="gCount">${guestCount()}</span>. Tap Done to keep these changes and go back to Edit event, then ✓ there to save. Tap ✕ to go back without changes.</p>
      <div id="gHH">${guestRowsHTML()}</div><button type="button" class="plus" id="gAddHH">+ Add a household</button><p class="err" id="guErr"></p>`;
  },
  reset() {
    const sel = view.sel, og = origGuests();
    if (view.step === 2) return head('Reset event', true, S.icon) + `<p class="sub">Are you sure this is what you want to reset?</p>
      <ul class="rslist">${resetPlan(sel).map((l) => `<li>${esc(l)}</li>`).join('')}</ul>
      <p class="sub">The event’s name, date, place, details and who can edit stay as they are. This can’t be undone.</p><p class="err" id="rsErr"></p>
      <button type="button" class="btn dangerbtn" id="rsGo">Reset event</button><div class="links"><button type="button" id="rsCancel">Cancel</button><span></span></div>`;
    const box = (k, t, d, off) => `<button type="button" class="opt chk" data-rsel="${k}" aria-pressed="${!!sel[k]}" ${off ? 'disabled' : ''}><span class="box">${sel[k] ? '✓' : ''}</span><span><b>${t}</b><br><small>${d}</small></span></button>`;
    return head('Reset event', true, S.icon) + `<p class="sub">What do you want to reset? You’ll see exactly what changes before anything happens.</p>
      ${view.dirty ? '<div class="note-box">You have changes in Edit event that aren’t saved. If you reset the event, they’ll be dropped.</div>' : ''}
      <div class="access">${box('rsvps', 'RSVPs', 'Everyone goes back to “not answered yet”. People stay on the guest list.')}
      ${box('dishes', 'Menu selections', sel.menu ? 'Included, because the menu is being reset.' : 'Every dish people signed up for is removed. The food categories stay.', sel.menu)}
      ${box('menu', 'Menu', 'The food categories and how many of each go back to the standard set.')}
      ${box('guests', 'Guest list', og ? 'Back to the guest list the event started with. People still on it keep their answers and dishes.' : 'Not available: this event was set up before the original guest list was kept, and not from a saved guest list.', !og)}</div>
      <p class="err" id="rsErr"></p><button type="button" class="btn" id="rsNext">Next</button><div class="links"><button type="button" id="rsCancel">Cancel</button><span></span></div>`;
  },
  invite() {
    return head('Invite the group', !!view.back, 'share') + (view.step ? stepbar(view.step, 'Send the invite to your WhatsApp group', 'Your event is set up. Guests reply from the link in this message.') : '') + (view.note ? `<div class="note-box">${esc(view.note)}</div>` : '') + `<p class="sub">${view.back ? 'Send' : 'Your event is ready. Send'} this to your family WhatsApp group so everyone can RSVP. Pick the group in WhatsApp and tap Send.</p>` + msgBlock(inviteText(), view.back ? 'Back to Edit event' : 'Not now');
  },
  share() {
    return head('Tell the group?', false, 'share') + `<p class="sub">Saved. Send a quick update so everyone in the WhatsApp group knows what changed. Edit the message if you like, then pick the group and tap Send.</p>` + msgBlock(updateText(view.lines));
  },
  icons() {
    return head('Event icon', false, S.icon) + `<p class="sub">Pick the one that fits this get-together. Everyone sees it.</p>
      <div class="icons">${EVENT_TYPES.map(([k, l]) => `<button type="button" data-icon="${k}" aria-pressed="${S.icon === k}">${logo(k)}<span>${esc(l)}</span></button>`).join('')}</div>`;
  },
  menu() {
    return head('Full menu', false, 'menu') + menuHTML();
  },
  hist() {
    return head('Recent changes', false, 'hist') + '<ul class="hist">' + S.history.slice().reverse().map((e) => `<li><b>${esc(e.who)}</b> ${esc(e.text)}<small>${when(e.t)}</small></li>`).join('') + '</ul>';
  },
  tpls() {
    return head('Saved events', !!view.back, 'potluck') + `<p class="sub">Events you can repeat. Starting from one fills in the type, name, time, place, details, food categories and guest lists. You just pick the date.</p>
      ${tpls().map((t) => `<button type="button" class="d" data-tid="${esc(t.id)}"><div class="t">${esc(t.name)}</div><div class="m">${esc(tplSummary(t))}</div></button>`).join('') || '<p class="sub">No saved events yet.</p>'}
      ${S ? '<button type="button" class="plus" id="tplFromEvent">+ Save this event for next time</button>' : '<p class="sub" style="margin-top:14px">To save one, open an event and come back here.</p>'}`;
  },
  tplv() {
    const T = tpls().find((x) => x.id === view.tid);
    if (!T) return head('Saved event', !!view.back, 'potluck') + '<p class="sub">This saved event was deleted.</p>';
    return head(T.name, !!view.back, T.icon) + `<p class="sub">A saved event you can reuse. Starting from it fills in everything except the date.</p>
      <button type="button" class="btn" id="tplUse">Set up a new event from this</button>
      <button type="button" class="btn sec" id="tplEdit" style="margin-top:10px">Edit saved event</button>
      <div class="lbl">What’s included</div>
      ${tplDetails(T)}
      <div class="links"><span></span><button type="button" class="danger" id="rmTpl">Delete this saved event</button></div>`;
  },
  tpl() {
    const T = view.draft;
    return ehead(view.isNew ? 'Save for next time' : 'Saved event', T.icon, 'Save') + `<p class="sub">${view.isNew ? 'Saves this event’s set-up so it’s quick to repeat.' : 'Tap ✓ to save or ✕ to cancel.'} The date isn’t saved; you choose it each time.</p>
      <label class="f" for="tName">Name<input id="tName" value="${esc(T.name)}" placeholder="e.g. Annual potluck" maxlength="120"></label>
      <div class="lbl">What’s included</div>
      <ul class="hist">
        <li><b>Type</b> ${esc(typeLabel(T.icon))}</li>
        <li><b>Event name</b> ${esc(T.event.title)}</li>
        <li><b>Time and place</b> ${esc([T.event.time ? fmtTime(T.event.time) : '', T.event.place].filter(Boolean).join(' · ') || 'Not set')}</li>
        <li><b>Hosted by</b> ${esc(T.event.host || 'Not set')}</li>
        <li><b>Food categories</b> ${esc(T.cats.map((c) => c.name + (c.target ? ` (${c.target})` : '')).join(', '))}</li>
        <li><b>Guest lists</b> ${esc(T.lists.map((id) => lists().find((l) => l.id === id)?.name).filter(Boolean).join(', ') || 'None')}</li>
      </ul>
      <p class="err" id="tErr"></p>
      ${view.isNew ? '' : '<div class="links"><span></span><button type="button" class="danger" id="rmTpl">Delete this saved event</button></div>'}`;
  },
  lists() {
    return head('Guest lists', !!view.back, 'family') + `<p class="sub">Saved groups of people you usually invite. Pick one when you set up an event and everyone on it is added as “no reply yet”.</p>
      <button type="button" class="plus" id="newList" style="border-top:1px solid var(--win-line)">+ New guest list</button>
      ${lists().map((l) => `<button type="button" class="d" data-lid="${esc(l.id)}"><div class="t">${esc(l.name)}</div><div class="m">${esc(listSize(l))} · ${esc(l.households.map((h) => h[0]?.name).filter(Boolean).slice(0, 4).join(', '))}${l.households.length > 4 ? '…' : ''}</div></button>`).join('') || '<p class="sub" style="margin-top:12px">No saved lists yet.</p>'}
      ${S && S.households.length ? '<button type="button" class="plus" id="listFromEvent">+ New list from this event’s guests</button>' : ''}
      ${evLists().length ? `<div class="lbl big" style="margin-top:26px">Guest lists in your events</div><p class="sub" style="margin:0 0 6px">Each event keeps its own guest list. Change it from the event’s Edit event. Using one for a new event makes a copy.</p>
      ${evLists().map((e) => `<button type="button" class="d" data-elist="${esc(e.id)}"><div class="t">${esc(gName(e))}</div><div class="m">From the event ${esc(e.title)}${e.date ? ' · ' + esc(fmtWhen({ date: e.date })) : ''}</div></button>`).join('')}` : ''}`;
  },
  elist() {
    const d = view.doc, e = evLists().find((x) => x.id === view.eid) || {};
    if (!d) return head(gName(e), true, 'family') + `<p class="sub" id="elMsg">${view.err ? esc(view.err) : 'Loading…'}</p>`;
    const n = d.households.reduce((a, h) => a + h.people.length, 0);
    return head(gName(d), true, 'family') + `<p class="sub">From the event <b>${esc(d.event.title)}</b>${d.event.date ? ' · ' + esc(fmtWhen(d.event)) : ''}. ${pl(d.households.length, 'household')} · ${pl(n, 'person', 'people')}.</p>
      <ul class="rslist">${d.households.map((h) => `<li>${esc(h.people.map((p) => p.name).join(', '))}</li>`).join('') || '<li>No one on this guest list yet.</li>'}</ul>
      <button type="button" class="btn" id="elNew" style="margin-top:14px">Use a copy for a new event</button>
      ${srcList(d) ? `<button type="button" class="btn sec" id="elUpd" style="margin-top:10px">Update “${esc(srcList(d).name)}”</button><p class="sub" style="margin:6px 0 0">The saved guest list this event started from. Other events that used it keep their own copies.</p>` : ''}
      <button type="button" class="btn sec" id="elCopy" style="margin-top:10px">Save a copy to my guest lists</button>
      <button type="button" class="btn sec" id="elOpen" style="margin-top:10px">Open the event</button>
      <p class="sub" style="margin-top:12px">To change who’s on it, open the event and tap Edit event, then Edit guest list.</p>`;
  },
  list() {
    const L = view.draft;
    return ehead(view.isNew ? 'New guest list' : 'Edit guest list', 'family', 'Save guest list') + `<p class="sub">Group people by household so each family can reply together. Tap ✓ to save or ✕ to cancel. Put the person who replies for each household first.</p>
      <label class="f" for="lName">List name<input id="lName" value="${esc(L.name)}" placeholder="e.g. My family, Annual potluck" maxlength="120"></label>
      ${L.households.length ? CKEY : ''}
      ${L.households.map((hh, hi) => `<div class="hh"><div class="hhh"><span>Household ${hi + 1}</span><button type="button" class="danger" data-rmhh="${hi}">Remove</button></div>
        ${hh.map((p, pi) => `<div class="lp"><button type="button" class="rmx" data-rmlp="${hi}:${pi}" aria-label="Remove ${esc(p.name || 'person')}">${RMX}</button><span class="nmf">${pi === 0 ? CDOT : CGAP}<input data-lpname="${hi}:${pi}" value="${esc(p.name)}" placeholder="Name" aria-label="Name" maxlength="60"></span><button type="button" class="kid" data-lpkid="${hi}:${pi}" aria-pressed="${!!p.kid}">${p.kid ? 'Child ✓' : 'Child'}</button></div>`).join('')}
        <div class="add"><input id="lpAdd${hi}" data-lpaddin="${hi}" placeholder="Add a person" aria-label="Add a person" maxlength="60"><button type="button" data-lpadd="${hi}">Add</button></div></div>`).join('')}
      <button type="button" class="plus" id="addHH">+ Add a household</button>
      <p class="err" id="lErr"></p>
      ${view.isNew ? '' : '<div class="links"><span></span><button type="button" class="danger" id="rmList">Delete this list</button></div>'}`;
  },
  planner() {
    const sel = view.sel, inc = plannerIncludes(sel);
    const devRow = (pid, d, mine) => `<div class="dev"><span class="t">${esc(d.label)}</span><span class="m">${d.id === P.thisDevice && mine ? 'This device' : 'Since ' + esc(fmtDay(d.added))}</span>${d.id === P.thisDevice && mine ? '' : `<span class="acts"><button type="button" class="tog2" data-dact="remove" data-pid="${esc(pid)}" data-did="${esc(d.id)}" data-dname="${esc(d.label)}">Remove</button></span>`}</div>`;
    const penRow = (pid, d) => `<div class="dev pend"><span class="t">${esc(d.label)}</span><span class="m">Waiting for approval · ${esc(ago(d.at))}</span><span class="acts"><button type="button" class="tog2 yes" data-dact="approve" data-pid="${esc(pid)}" data-did="${esc(d.id)}">Approve</button><button type="button" class="tog2" data-dact="deny" data-pid="${esc(pid)}" data-did="${esc(d.id)}">Deny</button></span></div>`;
    if (view.code) {
      return head('Add a planner', false, 'share') + `<p class="sub">${view.who ? `This link is just for ${esc(view.who)}.` : 'This link is just for them.'}</p>
        ${linkBlock(`${BASE}?p=${view.code}`)}
        <div class="note-box" style="margin-top:14px">The first device ${esc(view.who || 'they')} open${view.who ? 's' : ''} it on is ready straight away. Any other device or browser asks you first, and you approve it on your Home.</div>
        <button type="button" class="btn" id="pDone">Done</button>`;
    }
    const shared = P.shared || [];
    return head('Add a planner', false, 'share') + `<p class="sub">Makes a family member a planner, so they can set up their own events. Only you can do this.</p>
      <label class="f" for="pWho">Who is it for?<input id="pWho" value="${esc(view.who)}" placeholder="e.g. Aunt Mary" autocomplete="off" maxlength="60"></label>
      <label class="f" for="pContact">Email or phone <span class="opt">(optional, just for your list)</span><input id="pContact" value="${esc(view.contact || '')}" autocomplete="off" autocapitalize="off" maxlength="100"></label>
      <div class="lbl big">What to give them</div>
      <p class="sub" style="margin:0 0 6px">Take a whole group with All, or tap to pick one or more.</p>
      ${shareGroup('Guest lists', 'lists', lists().map((l) => [l.id, l.name]))}
      ${shareGroup('Saved events', 'tpls', tpls().map((t) => [t.id, t.name]))}
      ${shareGroup('Your events', 'events', (P.events || []).map((e) => [e.id, e.title + (e.date ? ' · ' + fmtWhen({ date: e.date }) : '')]))}
      <p class="sub" style="margin:10px 0 0">Guest lists and saved events are copied, so changes they make won’t affect yours. A saved event brings its guest lists with it. Events you pick appear in their “Your events”.${inc.length ? '' : ''}</p>
      <p class="err" id="pErr"></p>
      <button type="button" class="btn" id="pCreate" style="margin-top:8px">Create their planner link</button>
      <div class="lbl big" style="margin-top:30px">Planners</div>
      ${shared.map((x) => `<div class="pcard${x.on ? '' : ' off'}">
        <div class="ph"><span class="t">${esc(x.name)}</span><span class="m">${[x.contact, !x.on ? 'Turned off' : x.devices.length ? pl(x.devices.length, 'device') : 'Link not opened yet'].filter(Boolean).map(esc).join(' · ')}</span></div>
        ${x.pending.map((d) => penRow(x.plannerId, d)).join('')}${x.devices.map((d) => devRow(x.plannerId, d)).join('')}
        <div class="links"><button type="button" class="danger" data-plink="${esc(x.id)}">Show their link</button><button type="button" class="danger" data-sp="${esc(x.id)}" data-spa="${x.on ? 'off' : 'on'}">${x.on ? 'Turn off' : 'Turn on'}</button></div>
      </div>`).join('') || '<p class="sub">None yet.</p>'}
      <div class="lbl big" style="margin-top:30px">Your devices</div>
      <p class="sub" style="margin:0 0 4px">To use GitTogether on another of your devices, open your own link (the one you first set up with) there. It works straight away.</p>
      <div class="pcard">${(P.pending || []).map((d) => penRow(P.id, d)).join('')}${(P.devices || []).map((d) => devRow(P.id, d, true)).join('')}</div>`;
  },
};

// ---------- event set-up and editing ----------
function catRowsHTML() {
  return view.f.cats.map((c, i) => `<div class="cr">
    <button type="button" class="rmx" data-rmcat="${i}" aria-label="Remove ${esc(c.name || 'category')}">${RMX}</button>
    <input data-catname="${i}" value="${esc(c.name)}" placeholder="Category name" aria-label="Category name" maxlength="60">
    <div class="step" role="group" aria-label="How many wanted"><button type="button" data-step="${i}" data-delta="-1" aria-label="Fewer">−</button><span>${c.target || 'Any'}</span><button type="button" data-step="${i}" data-delta="1" aria-label="More">+</button></div>
  </div>`).join('');
}
function openSetup() { if (tpls().length || lists().length || evLists().length) return open({ type: 'start' }); openBlank('direct'); }
function openBlank(path = 'new') { open({ type: 'ev', mode: 'setup', form: true, f: { path, lists: [], icon: 'potluck', cats: DEFAULT_CATS.map((c) => ({ ...c, id: null })), acc: newAccess() } }); }
const newAccess = () => ({ lock: false, pinOn: false, pin: '', co: [], coRm: [] });
function tplChanges() {
  const f = view?.f, t = f?.tpl && tpls().find((x) => x.id === f.tpl);
  if (!t || !$('eTitle')) return null;
  const v = { title: $('eTitle').value.trim(), time: $('eTime').value, place: $('ePlace').value.trim(), host: $('eHost').value.trim(), details: $('eDet').value.trim() }, L = [];
  if (v.title !== t.event.title) L.push('name');
  if (f.icon !== t.icon) L.push('type');
  if (v.time !== (t.event.time || '')) L.push('time');
  if (v.place !== (t.event.place || '')) L.push('place');
  if (v.host !== (t.event.host || me || '')) L.push('host');
  if (v.details !== (t.event.details || '')) L.push('details');
  const known = t.lists.filter((id) => lists().some((l) => l.id === id));
  if (JSON.stringify([...f.lists].sort()) !== JSON.stringify([...known].sort())) L.push('guest lists');
  if (JSON.stringify(f.cats.map((c) => [c.name.trim(), c.target || 0])) !== JSON.stringify(t.cats.map((c) => [c.name, c.target || 0]))) L.push('food categories');
  return { t, date: $('eDate').value, L };
}
function tplSumHTML() {
  const c = tplChanges(); if (!c) return '';
  const sv = $('tplSave'); if (sv) sv.hidden = !c.L.length;
  return `<div class="k">You’re creating a new event from “${esc(c.t.name)}”</div>
    <div><b>Date:</b> ${c.date ? esc(fmtWhen({ date: c.date })) : '<span class="warn">not picked yet</span>'}</div>
    <div><b>Changed from the saved event:</b> ${c.L.length ? esc(c.L.join(', ')) : 'nothing'}</div>`;
}
function updTpl() {
  const box = $('tplSum'); if (box) box.innerHTML = tplSumHTML();
  for (const [lid, iid] of [['eTitleL', 'eTitle'], ['eDateL', 'eDate']]) {
    const lab = $(lid), pm = lab?.querySelector('.pickme');
    if (pm) { const has = !!$(iid).value.trim(); lab.classList.toggle('pick', !has); pm.hidden = has; }
  }
}
const curAccess = () => (S.access?.creator ? { lock: !!S.lock, pinOn: !!S.pin, pin: S.pin || '', co: clone(S.co || []), coRm: [] } : null);
function openAccess() { open({ type: 'acc', mode: 'edit', form: true, f: { acc: curAccess() } }); }
function openEdit() {
  const acc = curAccess();
  open({ type: 'ev', mode: 'edit', form: true, f: { lists: [], icon: S.icon, cats: S.cats.map((c) => ({ ...c })), hh: clone(S.households), acc } });
}
// Can this device change the event's details? Old events (and old servers) let everyone.
const canEdit = () => !!S && S.access?.edit !== false;
// "Who can edit this event?": shown when setting up, and in Edit event for the planner who made it.
function accessHTML() {
  const a = view.f.acc, edit = view.mode === 'edit';
  const radio = (v, l, d) => `<button type="button" class="opt" data-lock="${v ? 1 : 0}" aria-pressed="${a.lock === v}"><span class="radio"></span><span><b>${l}</b><br><small>${d}</small></span></button>`;
  const co = a.co.filter((c) => !a.coRm.includes(c.id));
  return radio(false, 'Anyone invited', 'Guests can change the details, food and guest list.') +
    radio(true, 'Only me', 'Guests can still RSVP and say what they’re bringing.') +
    (a.lock ? `<button type="button" class="opt chk" data-copin aria-pressed="${a.pinOn}"><span class="box">${a.pinOn ? '✓' : ''}</span><span><b>Allow co-planners</b><br><small>Other planners can help run this event if you give them a PIN.</small></span></button>
      ${a.pinOn ? `<label class="f" for="coPin" style="margin-top:8px">Co-planner PIN<input id="coPin" value="${esc(a.pin)}" inputmode="numeric" pattern="[0-9]*" maxlength="8" autocomplete="off" placeholder="4 to 8 digits"></label>
      <p class="sub" style="margin:0">Give this PIN only to the planners you want. On the event page they tap <b>Co-planner</b> and enter it.</p>
      ${edit ? `<div class="lbl" style="margin-top:12px">Co-planners</div>${co.length ? co.map((c) => `<div class="dev"><span>${esc(c.name)}</span><button type="button" class="danger" data-corm="${esc(c.id)}">Remove</button></div>`).join('') : '<p class="sub" style="margin:0">No one yet.</p>'}` : ''}` : ''}` : '');
}
function redrawAccess() { const el = $('accRows'); if (el) el.innerHTML = accessHTML(); }
// Changes to who can edit. The PIN and co-planner changes are kept out of the group message.
function accessOps(a) {
  const ops = [], parts = [], pin = a.lock && a.pinOn ? a.pin.trim() : '';
  if (a.lock !== !!S.lock || pin !== (S.pin || '')) ops.push({ op: 'event.access', lock: a.lock, pin });
  if (a.lock !== !!S.lock) parts.push(a.lock ? 'made it so only the event’s planners can change the event' : 'made it so anyone invited can change the event');
  a.coRm.forEach((pid) => ops.push({ op: 'co.remove', pid }));
  return { ops, parts };
}
function accessCheck(a) {
  if (a && a.lock && a.pinOn && !/^\d{4,8}$/.test(a.pin.trim())) return 'The co-planner PIN must be 4 to 8 digits.';
  return '';
}
// The event's own guests, editable inside Edit event.
function guestRowsHTML() {
  const hh = view.f.hh;
  if (!hh.length) return '<p class="sub">No one yet. People can still add themselves when they RSVP.</p>';
  return CKEY + hh.map((h, hi) => `<div class="hh"><div class="hhh"><span>${h.people[0]?.name ? esc(h.people.length > 1 ? `${h.people[0].name}’s household` : h.people[0].name) : 'New household'}</span><span class="hhact">${hi > 0 ? `<button type="button" data-ghmv="${hi}:-1" aria-label="Move this household up">Move up</button>` : ''}${hi < hh.length - 1 ? `<button type="button" data-ghmv="${hi}:1" aria-label="Move this household down">Move down</button>` : ''}<button type="button" class="danger" data-ghrm="${hi}">Remove</button></span></div>
    ${h.people.map((p, pi) => `<div class="lp"><button type="button" class="rmx" data-gprm="${hi}:${pi}" aria-label="Remove ${esc(p.name || 'person')}">${RMX}</button><span class="nmf">${pi === 0 ? CDOT : CGAP}<input data-gpname="${hi}:${pi}" value="${esc(p.name)}" placeholder="Name" aria-label="Name" maxlength="60"></span><button type="button" class="kid" data-gpkid="${hi}:${pi}" aria-pressed="${!!p.kid}">${p.kid ? 'Child ✓' : 'Child'}</button></div>`).join('')}
    <div class="add"><input id="gpAdd${hi}" data-gpaddin="${hi}" placeholder="Add a person" aria-label="Add a person" maxlength="60"><button type="button" data-gpadd="${hi}">Add</button></div></div>`).join('');
}
const redrawGuests = () => { $('gHH').innerHTML = guestRowsHTML(); const c = $('gCount'); if (c) c.textContent = guestCount(); };
const redrawGSec = () => { $('gSec').innerHTML = guestSecHTML(); };
const guestCount = () => { const hh = view.f.hh, n = hh.reduce((a, h) => a + h.people.length, 0); return hh.length ? `${pl(hh.length, 'household')} · ${pl(n, 'person', 'people')}` : 'No one on the guest list yet'; };
// Edit guest list: choose a different saved list, edit the current one, or start over. Nothing is saved until ✓.
function guestSecHTML() {
  const f = view.f, m = f.gmode || '';
  const top = `<p style="margin:0 0 4px;font-weight:600">${esc(f.gname || gName(S))}</p><p class="sub" style="margin:0 0 10px"><span id="gCount">${guestCount()}</span>. Changes here are for this event only. Saved guest lists aren’t changed.</p>`;
  const more = '<div class="rmore"><button type="button" data-gm="menu">Other guest list options</button></div>';
  const opt = (k, t, d) => `<button type="button" class="opt" data-gm="${k}"><span><b>${t}</b><br><small>${d}</small></span></button>`;
  if (!m) return top + (f.gChanged ? '<p class="note-box" style="margin:0 0 10px">Guest list changed. It’s saved when you tap ✓ for the event.</p>' : '') + '<button type="button" class="btn sec" id="gEdit">Edit guest list</button>';
  if (m === 'menu') return top + `<div class="access">${lists().length ? opt('pick', 'Choose a different guest list', 'Use one or more of your saved guest lists instead. People already on the event keep their answers and dishes.') : ''}${opt('edit', 'Edit the current guest list', 'Add or remove people and households, mark children, or change the order.')}${opt('scratch', 'Start over', 'Clear the guest list and add people from scratch. Everyone’s RSVPs and dishes go.')}</div>`;
  if (m === 'pick') return top + `<div class="lbl" style="margin-top:4px">Pick saved guest lists</div><div class="chips">${lists().map((l) => `<button type="button" class="chip" data-gpick="${esc(l.id)}" aria-pressed="${(f.gpick || []).includes(l.id)}">${esc(l.name)} <small>${l.households.length}</small></button>`).join('')}</div>
    <p class="err" id="gPickErr"></p><button type="button" class="btn sec" data-gm="usepick">Use the picked lists</button>${more}`;
  return top + '<button type="button" class="btn sec" id="gEdit">Edit guest list</button>';
}
// The guest list editor, on its own page. ✓ keeps the changes and goes back to Edit event; the event's ✓ saves them.
function openGuests(hh, how, name) { const ev = view; captureEv(); const gname = name || ev.f.gname || gName(S); open({ type: 'guests', form: true, how, f: { hh: clone(hh), gname }, orig: clone(hh), oname: ev.f.gname || gName(S), back: ev, ev }); }
function applyGuests() {
  const hh = view.f.hh.filter((h) => h.people.length);
  if (hh.some((h) => h.people.some((p) => !p.name.trim()))) return void ($('guErr').textContent = 'Every guest needs a name.');
  const nm = ($('gName')?.value || '').trim(); if (!nm) return void ($('guErr').textContent = 'Give the guest list a name.');
  const ev = view.ev; ev.f.hh = hh; ev.f.gname = nm; ev.f.gmode = ''; ev.f.gChanged = JSON.stringify(hh) !== JSON.stringify(S.households) || nm !== gName(S); open(ev);
}
// Same rule as the server: people found by name keep their answers, and their household keeps its id (and dishes).
function mergeGuests(cur, target) {
  const key = (n) => String(n || '').trim().toLowerCase(), byName = new Map(), used = new Set(), seen = new Set();
  cur.forEach((h) => h.people.forEach((p) => { if (!byName.has(key(p.name))) byName.set(key(p.name), { h, p }); }));
  return target.map((t) => {
    const hit = t.people.map((p) => byName.get(key(p.name))).find((m) => m && !used.has(m.h.id));
    if (hit) used.add(hit.h.id);
    const people = t.people.map((p) => { const m = byName.get(key(p.name)); const q = m ? { ...m.p } : { ...p, status: 'pending' }; if (seen.has(q.id)) q.id = uid(); seen.add(q.id); return q; });
    return { id: hit ? hit.h.id : t.id, note: hit ? hit.h.note || '' : t.note || '', people };
  }).filter((h, i, a) => a.findIndex((x) => x.id === h.id) === i);
}
// The guest list the event started with. Older events don't have it saved; then use the saved lists it was made from.
function origGuests() {
  if (Array.isArray(S.origGuests)) return S.origGuests;
  const ids = (S.lists || []).filter((id) => lists().some((l) => l.id === id));
  if (!ids.length) return null;
  const o = fromLists(ids, []); return o.length ? o.map((h) => ({ id: h.id, note: h.note, people: h.people })) : null;
}
function resetPlan(sel) {
  const L = [], fam = (h) => (h.people.length > 1 ? `${h.people[0].name}’s household` : h.people[0]?.name || 'a household');
  let hh = S.households, dishes = S.dishes;
  if (sel.guests) {
    const og = origGuests(), next = mergeGuests(S.households, og), key = (n) => n.trim().toLowerCase();
    const curNames = new Set(S.households.flatMap((h) => h.people.map((p) => key(p.name)))), nextNames = new Set(next.flatMap((h) => h.people.map((p) => key(p.name))));
    const goneH = S.households.filter((h) => !next.some((x) => x.id === h.id)), goneD = dishes.filter((d) => goneH.some((h) => h.id === d.hid));
    const back = next.flatMap((h) => h.people).filter((p) => !curNames.has(key(p.name))).map((p) => p.name);
    const goneP = S.households.filter((h) => next.some((x) => x.id === h.id)).flatMap((h) => h.people).filter((p) => !nextNames.has(key(p.name))).map((p) => p.name);
    if (goneH.length || goneP.length || back.length) L.push(`The guest list goes back to the original: ${pl(next.length, 'household')}, ${pl(next.reduce((a, h) => a + h.people.length, 0), 'person', 'people')}.`);
    if (goneH.length) L.push(`Removed: ${goneH.map(fam).join(', ')}${goneD.length ? `, with ${pl(goneD.length, 'dish', 'dishes')}` : ''}.`);
    if (goneP.length) L.push(`Taken off their household: ${goneP.join(', ')}.`);
    if (back.length) L.push(`Coming back as not answered: ${back.join(', ')}.`);
    if (!goneH.length && !goneP.length && !back.length) L.push('Guest list: nothing changes. It already matches the original.');
    hh = next; dishes = dishes.filter((d) => next.some((h) => h.id === d.hid));
  }
  if (sel.rsvps) {
    const host = (S.event.host || '').trim().toLowerCase(), all = hh.flatMap((h) => h.people), isHost = (p) => host && p.name.trim().toLowerCase() === host;
    const n = all.filter((p) => p.status !== 'pending' && !isHost(p)).length;
    L.push(`${pl(n, 'person’s answer', 'people’s answers')} go${n === 1 ? 'es' : ''} back to “not answered yet”${all.some(isHost) ? ` (${S.event.host}, the host, stays 👍)` : ''}.`);
  }
  if (sel.dishes || sel.menu) L.push(`${dishes.length ? `All ${pl(dishes.length, 'dish', 'dishes')} people signed up for ${dishes.length === 1 ? 'is' : 'are'} removed` : 'No dishes to remove'}.`);
  if (sel.menu) L.push(`The food categories go back to: ${DEFAULT_CATS.map((c) => `${c.name} ${c.target}`).join(', ')}.`);
  return L;
}
// What changed in the event's guests, as ops plus readable lines for the update message.
function guestChanges(O, N) {
  const ops = [], parts = [], fam = (h) => (h.people.length > 1 ? `${h.people[0].name}’s family` : h.people[0]?.name || 'a household');
  N.forEach((h) => {
    const o = O.find((x) => x.id === h.id);
    if (!o) { if (h.people.length) { ops.push({ op: 'household.add', household: { ...h, people: h.people.map((p) => ({ ...p, name: p.name.trim() })) } }); parts.push(`invited ${fam(h)}`); } return; }
    if (!h.people.length) { ops.push({ op: 'household.remove', hid: h.id }); parts.push(`removed ${fam(o)}`); return; }
    const hops = rsvpOps({ ...o, dishes: [] }, { ...o, people: h.people.map((p) => { const n = p.name.trim(), was = o.people.find((x) => x.id === p.id); return { ...p, name: was && was.name.trim() === n ? was.name : n }; }), dishes: [] }, false, h.id);
    ops.push(...hops);
    hops.forEach((x) => {
      if (x.op === 'person.add') parts.push(`added ${x.person.name}`);
      if (x.op === 'person.remove') parts.push(`removed ${o.people.find((p) => p.id === x.pid)?.name}`);
      if (x.op === 'person.set' && x.fields.name) parts.push(`renamed ${o.people.find((p) => p.id === x.pid)?.name} to ${x.fields.name}`);
    });
  });
  O.filter((o) => !N.some((h) => h.id === o.id)).forEach((o) => { ops.push({ op: 'household.remove', hid: o.id }); parts.push(`removed ${fam(o)}`); });
  // Order: only households that existed before and are still here; compare their relative order.
  const kept = N.filter((h) => h.people.length && O.some((o) => o.id === h.id)).map((h) => h.id);
  const before = O.filter((o) => kept.includes(o.id)).map((o) => o.id);
  if (kept.join() !== before.join()) { ops.push({ op: 'household.order', ids: N.filter((h) => h.people.length).map((h) => h.id) }); parts.push('changed the order of the guest list'); }
  return { ops, parts };
}
function inviteText() {
  const E = S.event;
  return `You’re invited: ${E.title}\n${[fmtWhen(E), E.place].filter(Boolean).join('\n')}${E.host ? `\nHosted by ${E.host}` : ''}${E.details ? `\n\n${E.details}` : ''}\n\nTap the link to RSVP for your household and say what you’re bringing:\n${eventLink(S.id)}`;
}
function listChips(f, inForm) { return lists().map((l) => `<button type="button" class="chip" data-flist="${esc(l.id)}" aria-pressed="${f.lists.includes(l.id)}">${esc(l.name)} <small>${l.households.length}</small></button>`).join('') || (inForm ? '' : '<span class="sub">No saved lists yet.</span>'); }
function fromLists(ids, existing) {
  // New households to add, plus .joins: people who belong with a household already on the event.
  const key = (n) => n.trim().toLowerCase(), where = new Map(), out = [], joins = [];
  existing.forEach((h) => h.people.forEach((p) => where.set(key(p.name), { h, isNew: false })));
  ids.forEach((id) => {
    const l = findList(id); if (!l) return;
    l.households.forEach((hh) => {
      const named = hh.filter((p) => p.name.trim()), missing = named.filter((p) => !where.has(key(p.name)));
      if (!missing.length) return;
      const anchor = named.map((p) => where.get(key(p.name))).find(Boolean);
      const ppl = missing.map((p) => ({ id: uid(), name: p.name.trim(), status: 'pending', kid: !!p.kid }));
      if (anchor) { if (anchor.isNew) anchor.h.people.push(...ppl); else joins.push({ hid: anchor.h.id, to: anchor.h.people[0].name, people: ppl }); ppl.forEach((p) => where.set(key(p.name), anchor)); }
      else { const h = { id: uid(), note: '', people: ppl }; out.push(h); ppl.forEach((p) => where.set(key(p.name), { h, isNew: true })); }
    });
  });
  out.joins = joins; return out;
}
function inviteSummary(f, edit) {
  if (!f.lists.length) return edit ? '' : 'No list picked. People can still add themselves when they RSVP.';
  const add = fromLists(f.lists, edit ? S.households : []);
  const extra = add.flatMap((h) => h.people).length + add.joins.reduce((n, j) => n + j.people.length, 0);
  if (edit) return extra ? `Will add ${pl(extra, 'person', 'people')} who ${extra === 1 ? 'isn’t' : 'aren’t'} on this event yet.` : 'Everyone on that list is already on this event.';
  return `${pl(add.length, 'household')}, ${pl(add.flatMap((h) => h.people).length, 'person', 'people')} will be listed as “no reply yet”.`;
}
function captureEv() { if ($('tName2')) view.f.tname = $('tName2').value; view.f.vals = { title: $('eTitle').value, date: $('eDate')?.value || '', time: $('eTime').value, place: $('ePlace').value, host: $('eHost').value, details: $('eDet').value }; }
function evDirty() {
  const f = view.f;
  if (view.mode === 'tpl') { const o = tpls().find((x) => x.id === f.tplEditId); return !o || JSON.stringify(tplFromForm()) !== JSON.stringify({ ...o, id: f.tplEditId }); }
  if (f.lists.length && !f.tpl && !(f.fromList && f.lists.length === 1 && f.lists[0] === f.fromList)) return true;
  if (view.mode === 'setup' && f.tpl) { const c = tplChanges(); return !!(c && (c.date || c.L.length)); }
  if (view.mode === 'setup' && f.acc?.lock) return true;
  if (view.mode === 'setup') return ['eTitle', 'eDate', 'eTime', 'ePlace', 'eDet'].some((id) => $(id)?.value.trim());
  const O = S.event, cur = { title: $('eTitle').value.trim(), date: $('eDate').value, time: $('eTime').value, place: $('ePlace').value.trim(), host: $('eHost').value.trim(), details: $('eDet').value.trim() };
  if (f.hh && guestChanges(S.households, f.hh).ops.length) return true;
  if (f.acc && accessOps(f.acc).ops.length) return true;
  return Object.keys(cur).some((k) => cur[k] !== (O[k] || '')) || f.icon !== S.icon || JSON.stringify(f.cats.map((c) => [c.id, c.name.trim(), c.target || 0])) !== JSON.stringify(S.cats.map((c) => [c.id, c.name, c.target || 0]));
}
async function saveEvent() {
  if (busy) return;
  const f = view.f, edit = view.mode === 'edit', err = (m) => { $('eErr').textContent = m; };
  const E = { title: $('eTitle').value.trim(), date: $('eDate').value, time: $('eTime').value, place: $('ePlace').value.trim(), host: $('eHost').value.trim(), details: $('eDet').value.trim() };
  if (!E.title) return err('Give the event a name.');
  const cats = f.cats.map((c) => ({ ...c, name: c.name.trim() })).filter((c) => c.name);
  if (!cats.length) return err('Add at least one category for food.');
  const lower = cats.map((c) => c.name.toLowerCase()); if (new Set(lower).size !== lower.length) return err('Two categories have the same name.');
  const accErr = accessCheck(f.acc); if (accErr) return err(accErr);
  busy = true;
  try {
    if (!edit) {
      const tc = f.tpl ? tplChanges() : null;
      const households = fromLists(f.lists, []);
      if (E.host) {
        // The host is marked going and their household goes first. Only an event with no guest list gets a household for them.
        // Who this phone responds as is never changed by the host.
        const hk = E.host.toLowerCase(), hi = households.findIndex((h) => h.people.some((p) => p.name.toLowerCase() === hk));
        if (hi >= 0) { households[hi].people.find((p) => p.name.toLowerCase() === hk).status = 'going'; if (hi > 0) households.unshift(households.splice(hi, 1)[0]); }
        else if (!households.length) households.push({ id: uid(), note: '', people: [{ id: uid(), name: E.host, status: 'going', kid: false }] });
      }
      const doc = await api('POST', '/api/events', { event: E, icon: f.icon, cats: cats.map(({ name, target }) => ({ name, target })), households, lists: f.lists.filter((id) => !XL.has(id)), gname: listNames(f.lists) || `${E.title} guests`, who: me, lock: !!f.acc?.lock, pin: f.acc?.lock && f.acc.pinOn ? f.acc.pin.trim() : '' });
      S = doc; EID = doc.id; remember(doc); loadErr = '';
      go(eventLink(doc.id));
      P = await api('GET', '/api/me').catch(() => P);
      let note = '';
      if (tc && tc.L.length && (f.tplSave === 'update' || f.tplSave === 'new')) {
        const upd = f.tplSave === 'update';
        const name = upd ? tc.t.name : ((f.tplNewName ?? tc.t.name + ' (new)').trim() || E.title);
        const tpl = { id: upd ? tc.t.id : 't' + uid(), name, icon: f.icon, event: { title: E.title, time: E.time, place: E.place, host: E.host, details: E.details }, cats: cats.map(({ name: n, target }) => ({ name: n, target })), lists: f.lists.filter((id) => !XL.has(id)) };
        const next = clone(tpls()), i = next.findIndex((x) => x.id === tpl.id);
        if (i >= 0) next[i] = tpl; else next.push(tpl);
        try { await saveTpls(next); note = upd ? `Saved event \u201c${name}\u201d updated with your changes.` : `Your changes are saved as \u201c${name}\u201d.`; }
        catch (e2) { note = `The event was created, but the saved event couldn\u2019t be saved: ${e2.message}`; }
      }
      const step = f.path === 'direct' || f.path === 'tplv' ? 2 : f.path === 'saved' ? 4 : 3;
      close(); render(); open({ type: 'invite', note, step });
      return;
    }
    // Blank and missing count as the same, so only real edits from this save are listed.
    const O = Object.fromEntries(Object.keys(E).map((k) => [k, S.event[k] || ''])), parts = [];
    if (E.title !== O.title) parts.push(`renamed it “${E.title}”`);
    if (E.date !== O.date || E.time !== O.time) parts.push(`moved it to ${fmtWhen(E) || 'no set time'}`);
    if (E.place !== O.place) parts.push(E.place ? `changed the place to ${E.place}` : 'removed the place');
    if (E.host !== O.host) parts.push(`set the host to ${E.host || 'nobody'}`);
    if (E.details !== O.details) parts.push('updated the details');
    if (f.icon !== S.icon) parts.push(`changed the icon to ${typeLabel(f.icon)}`);
    const added = cats.filter((c) => !c.id), removed = S.cats.filter((c) => !cats.some((n) => n.id === c.id));
    if (added.length) parts.push(`added ${added.map((c) => c.name).join(', ')}`);
    if (removed.length) parts.push(`removed ${removed.map((c) => c.name).join(', ')}`);
    const tweaked = cats.filter((c) => { const o = c.id && S.cats.find((x) => x.id === c.id); return o && (o.name !== c.name || (+o.target || 0) !== (+c.target || 0)); });
    if (tweaked.length) parts.push(`updated ${tweaked.map((c) => c.name).join(', ')}`);
    if (f.hh.some((h) => h.people.some((p) => !p.name.trim()))) { busy = false; return err('Every guest needs a name.'); }
    if (E.host && E.host !== O.host) {
      // A new host goes to the top of the guest list, and is marked going if they hadn't answered yet.
      const hk = E.host.toLowerCase(), hi = f.hh.findIndex((h) => h.people.some((p) => p.name.trim().toLowerCase() === hk));
      if (hi >= 0) { const hp = f.hh[hi].people.find((p) => p.name.trim().toLowerCase() === hk); if (hp.status === 'pending') hp.status = 'going'; if (hi > 0) f.hh.unshift(f.hh.splice(hi, 1)[0]); }
    }
    const gone = S.households.filter((h) => !f.hh.some((n) => n.id === h.id && n.people.length));
    if (gone.length && !view.okRemove) {
      busy = false;
      const nd = S.dishes.filter((d) => gone.some((h) => h.id === d.hid)).length, fam = (h) => (h.people.length > 1 ? `${h.people[0].name}’s household` : h.people[0]?.name || 'a household');
      return confirmBox('Take guests off this event?', `${pl(gone.length, 'household')}${nd ? ` and ${pl(nd, 'dish', 'dishes')}` : ''} will be removed from this event: ${gone.map(fam).join(', ')}. Their RSVPs go too.`, 'Save', () => { view.okRemove = true; saveEvent(); });
    }
    view.okRemove = false;
    const g = guestChanges(S.households, f.hh);
    parts.push(...g.parts);
    const a = f.acc ? accessOps(f.acc) : { ops: [], parts: [] };
    parts.push(...a.parts);
    const gn = f.gname != null && f.gname.trim() && f.gname.trim() !== gName(S) ? f.gname.trim() : null;
    if (!parts.length && !a.ops.length && !gn) { close(); return snack('No changes'); }
    const ops = [{ op: 'event.set', fields: E, icon: f.icon, ...(gn ? { gname: gn } : {}), cats: cats.map((c) => (c.id ? c : { name: c.name, target: c.target })), lists: [...new Set([...(S.lists || []), ...f.lists])] }, ...g.ops, ...a.ops];
    await send(ops, parts.length ? `updated the event: ${parts.join('; ')}` : a.ops.length ? 'updated the event: changed the co-planner settings' : `renamed the guest list “${gn}”`);
    P = await api('GET', '/api/me').catch(() => P);
    close(); if (parts.length) openShare(parts); else snack('Saved');
  } catch (e) { err(e.message); } finally { busy = false; }
}

// ---------- RSVPs ----------
function openRsvp(hid, dishCat) {
  const h = hid && S.households.find((x) => x.id === hid);
  const D = h ? { people: clone(h.people), note: h.note, dishes: clone(S.dishes.filter((x) => x.hid === h.id)) } : { people: [{ id: uid(), name: me, status: 'going', kid: false }], note: '', dishes: [] };
  open({ type: 'h', hid: h ? h.id : null, isNew: !h, draft: D, orig: h ? clone(D) : { people: [], note: '', dishes: [] } });
  if (dishCat) open({ ...rctx(), type: 'dish', cat: dishCat, form: true });
}
function needMe(then) { if (me) return then(); open({ type: 'who', after: then }); }
function myRsvp(dishCat) { needMe(() => { const h = mine(); openRsvp(h ? h.id : null, dishCat); }); }
function rsvpLines(O, D, isNew) {
  const L = [];
  if (isNew) L.push(`RSVP’d for ${D.people.map((p) => p.name + (p.status === 'going' ? '' : ` (${p.status === 'maybe' ? 'maybe' : 'not coming'})`)).join(', ')}`);
  else {
    D.people.forEach((p) => {
      const o = O.people.find((x) => x.id === p.id);
      if (!o) return L.push(`added ${p.name}${p.kid ? ' (child)' : ''}, who ${PHRASE[p.status]}`);
      if (p.name !== o.name) L.push(`renamed ${o.name} to ${p.name}`);
      if (p.status !== o.status) L.push(`${p.name} ${PHRASE[p.status]}`);
      if (p.kid !== o.kid) L.push(`${p.name} marked as ${p.kid ? 'a child' : 'an adult'}`);
    });
    O.people.filter((o) => !D.people.some((p) => p.id === o.id)).forEach((o) => L.push(`removed ${o.name}`));
  }
  if (D.note !== O.note && D.note) L.push(isNew ? `note: “${D.note}”` : 'updated the note');
  D.dishes.forEach((d) => {
    const o = O.dishes.find((x) => x.id === d.id);
    if (!o) return L.push(`${d.by} is bringing ${d.title} (${catName(d.cat)})`);
    if (JSON.stringify(o) !== JSON.stringify(d)) L.push(`updated ${d.title}`);
  });
  O.dishes.filter((o) => !D.dishes.some((d) => d.id === o.id)).forEach((o) => L.push(`no longer bringing ${o.title}`));
  return L;
}
function rsvpOps(O, D, isNew, hid) {
  // Only what changed, so other people's edits made meanwhile are kept.
  const ops = [];
  if (isNew) ops.push({ op: 'household.add', household: { id: hid, note: D.note, people: D.people } });
  else {
    D.people.forEach((p) => {
      const o = O.people.find((x) => x.id === p.id);
      if (!o) return ops.push({ op: 'person.add', hid, person: p });
      const fields = {};
      if (p.name !== o.name) fields.name = p.name;
      if ((p.status || '') !== (o.status || '')) fields.status = p.status;
      if (!!p.kid !== !!o.kid) fields.kid = !!p.kid;
      if (Object.keys(fields).length) ops.push({ op: 'person.set', hid, pid: p.id, fields });
    });
    O.people.filter((o) => !D.people.some((p) => p.id === o.id)).forEach((o) => ops.push({ op: 'person.remove', hid, pid: o.id }));
    if ((D.note || '') !== (O.note || '')) ops.push({ op: 'household.note', hid, note: D.note });
  }
  D.dishes.forEach((d) => {
    const o = O.dishes.find((x) => x.id === d.id);
    if (!o) return ops.push({ op: 'dish.add', dish: { ...d, hid } });
    if (JSON.stringify(o) !== JSON.stringify(d)) ops.push({ op: 'dish.set', id: d.id, fields: { cat: d.cat, title: d.title, desc: d.desc, by: d.by } });
  });
  O.dishes.filter((o) => !D.dishes.some((d) => d.id === o.id)).forEach((o) => ops.push({ op: 'dish.remove', id: o.id }));
  return ops;
}
async function send(ops, text) {
  const doc = await api('POST', `/api/events/${S.id}/ops`, { ops, text, who: me || 'Someone' });
  S = doc; remember(S); render();
  return doc;
}
function removeWholeRsvp(hid = view?.hid, ppl = view?.orig?.people) {
  // Takes the household off the event (with its dishes). Saved guest lists aren't changed.
  if (!hid && R) { hid = R.hid; ppl = R.orig.people; }
  const names = ppl.map((x) => x.name).join(', '), errEl = () => $('hErr') || document.querySelector('[data-rerr]');
  return confirmBox('Remove from event?', `${names} will be taken off this event completely, along with what they’re bringing. Saved guest lists aren’t changed.`, 'Remove from event', async () => {
    const l = `removed ${names} from the event`;
    try { await send([{ op: 'household.remove', hid }], l); if (view) close(); if (RO && RO.hid === hid) RO = null; if (RM && RM.hid === hid) RM = null; DR.delete(hid); R = null; render(); openShare([l]); } catch (err) { const e = errEl(); if (e) e.textContent = err.message; else snack(err.message); }
  });
}
async function commitRsvp() {
  if (busy) return;
  if (view?.inline) {
    const D = view.draft;
    if (!D.people.length) { $('hErr').textContent = 'Keep at least one person, or use Remove from event.'; return; }
    if (D.people.some((p) => !p.name.trim())) { $('hErr').textContent = 'Every person needs a name.'; return; }
    R.draft = D; close(); renderRsvp(); snack('Not sent yet. Tap Send RSVP when you’re ready.'); return;
  }
  const v = view, D = v.draft, O = v.orig, err = (m) => { const e = $('hErr'); e.textContent = m; try { e.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch {} };
  if (!D.people.length) return v.isNew ? err('Add at least one person.') : removeWholeRsvp();
  if (D.people.some((p) => !p.name.trim())) return err('Every person needs a name.');
  const lines = rsvpLines(O, D, v.isNew);
  if (!lines.length) { close(); return snack('No changes'); }
  const hid = v.hid || uid();
  busy = true;
  try {
    const myName = O.people.find((p) => p.name === me);
    await send(rsvpOps(O, D, v.isNew, hid), lines.join('; '));
    const renamedMe = myName && D.people.find((p) => p.id === myName.id);
    if (renamedMe && renamedMe.name !== me) { me = renamedMe.name; store.set('potluck-me', me); }
    close(); flashId = hid; render(); openShare(lines);
  } catch (e) { err(e.message); } finally { busy = false; }
}
function updateText(lines) {
  // Only what this save changed. Nothing carries over from earlier saves.
  const L = (lines || []).map((t) => '• ' + t[0].toUpperCase() + t.slice(1));
  return `${me || 'Someone'} updated ${S.event.title}:\n${L.join('\n')}\n\nSee event details here:\n${eventLink(S.id)}`;
}
function openShare(lines) { open({ type: 'share', lines }); }

// ---------- guest lists and saved events (stored with your planner) ----------
const listSize = (l) => `${pl(l.households.length, 'household')} · ${pl(l.households.flat().length, 'person', 'people')}`;
function openList(l, back) { const d = l ? clone(l) : { id: 'l' + uid(), name: '', households: [[]] }; open({ type: 'list', isNew: !l || !lists().some((x) => x.id === l.id), draft: d, orig: clone(d), back }); }
// Copy an event's guest list into a new event (never shared between events).
async function useEvList(eid) {
  let d; try { d = await api('GET', `/api/events/${eid}`); } catch (e) { return snack(e.message); }
  const id = 'x' + uid();
  XL.set(id, { id, name: gName(d), households: d.households.filter((h) => h.people.length).map((h) => h.people.map((p) => ({ name: p.name, ...(p.kid ? { kid: true } : {}) }))) });
  openBlank('saved'); view.f.fromList = id; view.f.lists = [id]; open(view);
}
// The saved guest list an event started from: only when it started from exactly one of this planner's lists.
const srcList = (d) => (Array.isArray(d.lists) && d.lists.length === 1 ? lists().find((l) => l.id === d.lists[0]) || null : null);
const evHH = (d) => d.households.filter((h) => h.people.length).map((h) => h.people.map((p) => ({ name: p.name.trim(), ...(p.kid ? { kid: true } : {}) })));
function listDiff(oldHH, newHH) {
  const k = (n) => n.trim().toLowerCase(), flat = (hh) => new Map(hh.flat().filter((p) => p.name.trim()).map((p) => [k(p.name), p]));
  const a = flat(oldHH), b = flat(newHH), out = [];
  const add = [...b.values()].filter((p) => !a.has(k(p.name))).map((p) => p.name), rm = [...a.values()].filter((p) => !b.has(k(p.name))).map((p) => p.name);
  const kids = [...b.values()].filter((p) => a.has(k(p.name)) && !!a.get(k(p.name)).kid !== !!p.kid).map((p) => `${p.name} ${p.kid ? 'now marked as a child' : 'no longer marked as a child'}`);
  if (add.length) out.push(`Adds: ${add.join(', ')}.`);
  if (rm.length) out.push(`Removes: ${rm.join(', ')}.`);
  if (kids.length) out.push(kids.join('. ') + '.');
  const shape = (hh) => JSON.stringify(hh.map((h) => h.filter((p) => p.name.trim()).map((p) => k(p.name))).filter((h) => h.length));
  if (!out.length && shape(oldHH) !== shape(newHH)) out.push('Changes how people are grouped into households, or their order.');
  else if (out.length && shape(oldHH) !== shape(newHH) && !add.length && !rm.length) out.push('Also changes household groupings or order.');
  return out;
}
async function openEvList(eid, back) {
  const v = { type: 'elist', eid, back }; open(v);
  try { v.doc = await api('GET', `/api/events/${eid}`); } catch (e) { v.err = e.message; }
  if (view === v) redraw(true);
}
function listFromEvent(back, hh = S.households, name = `${S.event.title} guests`) { openList({ id: 'l' + uid(), name, households: hh.filter((h) => h.people.length).map((h) => h.people.map((p) => ({ name: p.name, ...(p.kid ? { kid: true } : {}) }))) }, back); }
async function saveLists(next) { P = await api('PUT', '/api/me/lists', { lists: next }); }
async function saveTpls(next) { P = await api('PUT', '/api/me/tpls', { tpls: next }); }
async function saveList() {
  if (busy) return;
  const L = view.draft, err = (m) => { $('lErr').textContent = m; };
  const name = L.name.trim(); if (!name) return err('Give the list a name.');
  const hhs = L.households.map((h) => h.map((p) => ({ name: p.name.trim(), ...(p.kid ? { kid: true } : {}) })).filter((p) => p.name)).filter((h) => h.length);
  if (!hhs.length) return err('Add at least one person.');
  const clean = { id: L.id, name, households: hhs }, next = clone(lists()), i = next.findIndex((x) => x.id === L.id);
  if (i >= 0) next[i] = clean; else next.push(clean);
  busy = true;
  try { await saveLists(next); if (i < 0 && view.back?.type === 'ev' && !view.back.f.lists.includes(clean.id)) view.back.f.lists.push(clean.id); backOrClose(); snack(`Saved “${name}”`); } catch (e) { err(e.message); } finally { busy = false; }
}
function tplDetails(T) {
  return `<ul class="hist">
    <li><b>Type</b> ${esc(typeLabel(T.icon))}</li>
    <li><b>Event name</b> ${esc(T.event.title)}</li>
    <li><b>Time and place</b> ${esc([T.event.time ? fmtTime(T.event.time) : '', T.event.place].filter(Boolean).join(' · ') || 'Not set')}</li>
    <li><b>Hosted by</b> ${esc(T.event.host || 'Not set')}</li>
    ${T.event.details ? `<li><b>Details</b> ${esc(T.event.details)}</li>` : ''}
    <li><b>Food categories</b> ${esc(T.cats.map((c) => c.name + (c.target ? ` (${c.target})` : '')).join(', '))}</li>
    <li><b>Guest lists</b> ${esc(T.lists.map((id) => lists().find((l) => l.id === id)?.name).filter(Boolean).join(', ') || 'None')}</li>
  </ul>`;
}
function openTplEdit(T, back) {
  open({ type: 'ev', mode: 'tpl', form: true, back, f: { tplEditId: T.id, tname: T.name, icon: T.icon, cats: T.cats.map((c) => ({ ...c, id: null })), lists: T.lists.filter((id) => lists().some((l) => l.id === id)), vals: { title: T.event.title, date: '', time: T.event.time || '', place: T.event.place || '', host: T.event.host || '', details: T.event.details || '' } } });
}
function tplFromForm() {
  const f = view.f;
  return { id: f.tplEditId, name: ($('tName2')?.value ?? f.tname).trim(), icon: f.icon,
    event: { title: $('eTitle').value.trim(), time: $('eTime').value, place: $('ePlace').value.trim(), host: $('eHost').value.trim(), details: $('eDet').value.trim() },
    cats: f.cats.map((c) => ({ name: c.name.trim(), target: c.target || 0 })).filter((c) => c.name), lists: [...f.lists] };
}
async function saveTplForm() {
  if (busy) return;
  const T = tplFromForm(), err = (m) => { $('eErr').textContent = m; };
  if (!T.name) return err('Give the saved event a name.');
  if (!T.event.title) return err('Give the event a name.');
  if (!T.cats.length) return err('Add at least one category for food.');
  const next = clone(tpls()), i = next.findIndex((x) => x.id === T.id);
  if (i >= 0) next[i] = T; else next.push(T);
  busy = true;
  try { await saveTpls(next); backOrClose(); snack(`Saved “${T.name}”`); } catch (e) { err(e.message); } finally { busy = false; }
}
function tplSummary(t) { return [typeLabel(t.icon), t.event.time ? fmtTime(t.event.time) : '', t.event.place, t.lists.length ? pl(t.lists.length, 'guest list') : ''].filter(Boolean).join(' · '); }
function tplFromEvent(back) {
  const E = S.event;
  const d = { id: 't' + uid(), name: E.title, icon: S.icon, event: { title: E.title, time: E.time, place: E.place, host: E.host, details: E.details }, cats: S.cats.map(({ name, target }) => ({ name, target })), lists: (S.lists || []).filter((id) => lists().some((l) => l.id === id)) };
  open({ type: 'tpl', isNew: true, draft: d, orig: clone(d), back });
}
async function saveTpl() {
  if (busy) return;
  const T = view.draft, name = T.name.trim();
  if (!name) return void ($('tErr').textContent = 'Give it a name.');
  T.name = name;
  const next = clone(tpls()), i = next.findIndex((x) => x.id === T.id);
  if (i >= 0) next[i] = clone(T); else next.push(clone(T));
  busy = true;
  try { await saveTpls(next); backOrClose(); snack(`Saved “${name}”`); } catch (e) { $('tErr').textContent = e.message; } finally { busy = false; }
}
function applyTpl(t) {
  const f = view.f;
  f.tpl = t.id; f.icon = t.icon; f.cats = t.cats.map((c) => ({ ...c, id: null })); f.lists = t.lists.filter((id) => lists().some((l) => l.id === id));
  f.vals = { title: t.event.title, date: '', time: t.event.time || '', place: t.event.place || '', host: t.event.host || me, details: t.event.details || '' };
  open(view);
}
function shareGroup(title, key, items) {
  const sel = view.sel[key], all = items.length && items.every(([id]) => sel.includes(id));
  return `<div class="sgrp"><div class="sgh"><span>${esc(title)}</span>${items.length ? `<span class="sga"><button type="button" class="tog2" data-shall="${key}" aria-pressed="${all}">All</button><button type="button" class="tog2" data-shnone="${key}" aria-pressed="${!sel.length}">None</button></span>` : ''}</div>
    <div class="chips">${items.map(([id, label]) => `<button type="button" class="chip" data-shpick="${key}" data-shid="${esc(id)}" aria-pressed="${sel.includes(id)}">${esc(label)}</button>`).join('') || '<span class="sub">None yet</span>'}</div></div>`;
}
function plannerIncludes(sel) {
  const tl = sel.tpls.map((id) => tpls().find((t) => t.id === id)).filter(Boolean);
  const lids = [...new Set([...sel.lists, ...tl.flatMap((t) => t.lists)])];
  const ev = sel.events.map((id) => (P.events || []).find((e) => e.id === id)).filter(Boolean);
  return [...lids.map((id) => lists().find((l) => l.id === id)).filter(Boolean).map((l) => `${l.name} (guest list)`), ...tl.map((t) => `${t.name} (saved event)`), ...ev.map((e) => `${e.title} (event)`)];
}
function openPlanner() { if (isOwner()) open({ type: 'planner', who: '', contact: '', code: '', sel: { lists: lists().map((l) => l.id), tpls: tpls().map((t) => t.id), events: [] } }); }

// ---------- confirmations ----------
function confirmBox(title, msg, okLabel, onOk, noLabel = 'Keep editing') {
  const w = document.createElement('div'); w.className = 'cwrap';
  w.innerHTML = `<div class="cbox" role="alertdialog" aria-modal="true" aria-labelledby="cbT"><h3 id="cbT">${esc(title)}</h3><p>${esc(msg)}</p><div class="two"><button type="button" class="btn sec" data-cno>${esc(noLabel)}</button><button type="button" class="btn red" data-cok>${esc(okLabel)}</button></div></div>`;
  document.body.appendChild(w);
  w.querySelector('[data-cno]').onclick = () => w.remove();
  w.querySelector('[data-cok]').onclick = () => { w.remove(); onOk(); };
  w.querySelector('[data-cno]').focus();
}
function cancelEdit() {
  const v = view; if (!v) return;
  const dirty = v.type === 'guests' ? JSON.stringify(v.f.hh) !== JSON.stringify(v.orig) || ($('gName')?.value || '').trim() !== v.oname : v.type === 'ev' ? evDirty() : (v.type === 'list' || v.type === 'tpl') ? (v.type === 'tpl' && v.isNew) || JSON.stringify(v.draft) !== JSON.stringify(v.orig) : (v.isNew || JSON.stringify(v.draft) !== JSON.stringify(v.orig));
  if (!dirty) return backOrClose();
  confirmBox(v.isNew && v.type === 'h' ? 'Discard this RSVP?' : 'Discard your changes?',
    v.type === 'tpl' ? (v.isNew ? 'This saved event hasn’t been saved yet.' : 'Your changes to this saved event haven’t been saved and will be lost.')
      : v.type === 'guests' ? 'Your changes to the guest list will be dropped. The event isn’t changed.'
      : v.type === 'list' ? 'Your changes to this guest list haven’t been saved and will be lost.'
        : v.type === 'ev' ? 'Your changes to the event haven’t been saved and will be lost.'
          : v.isNew ? 'Your RSVP hasn’t been saved yet. If you close now, it will be lost.' : 'The changes you made to this RSVP haven’t been saved and will be lost.',
    'Discard changes', backOrClose);
}
// Ask Who are you? when this device has no name yet, or its name isn't on this event.
// Asked once per event and name, so picking a name that isn't listed yet doesn't nag.
function askedMap() { try { return JSON.parse(store.get('potluck-asked')) || {}; } catch { return {}; } }
function needWho() {
  if (!S || !S.households.length) return false;
  if (!me) return true;
  return !mine() && askedMap()[S.id] !== me.toLowerCase();
}
function pick(name) {
  me = name.trim(); store.set('potluck-me', me);
  if (S) { const a = askedMap(); a[S.id] = me.toLowerCase(); store.set('potluck-asked', JSON.stringify(Object.fromEntries(Object.entries(a).slice(-50)))); } const after = view?.after; close(); render(); snack(`Hi ${me}`); if (after) after(); }

// ---------- taps ----------
$('meBtn').onclick = () => open({ type: 'who' });
$('recentBtn').onclick = () => open({ type: 'hist' });
$('accBtn').onclick = openAccess;
$('mainBtn').onclick = () => (S ? myRsvp() : P ? openSetup() : null);
$('editEvBtn').onclick = openEdit;
$('listsBtn2').onclick = () => open({ type: 'lists' });
$('tplsBtn2').onclick = () => open({ type: 'tpls' });
$('plannerBtn2').onclick = openPlanner;
$('pasteBtn').onclick = () => open({ type: 'paste' });
$('pnameBtn').onclick = () => open({ type: 'pname' });

// Only a tap that starts AND ends on the dimmed area closes a window. A drag that starts in a field
// (e.g. selecting text) and ends outside must not. Edit windows ignore outside taps: use ✓ or ✕.
let downOnScrim = false;
document.addEventListener('pointerdown', (e) => { downOnScrim = e.target.id === 'scrim'; }, true);
document.addEventListener('click', async (e) => {
  if (e.target.id === 'scrim') { const ok = downOnScrim; downOnScrim = false; if (!ok || isEditView() || view?.form) return; return backOrClose(); }
  if (e.target.closest('.cwrap')) return;
  const t = e.target.closest('button,a'); if (!t) return;
  if (t.hasAttribute('data-here')) { e.preventDefault(); return showThanks(false); }
  const ds = t.dataset;
  if (ds.close !== undefined) return backOrClose();
  if (ds.cancel !== undefined) return cancelEdit();
  if (ds.ok !== undefined) return view.type === 'guests' ? applyGuests() : view.type === 'ev' ? (view.mode === 'tpl' ? saveTplForm() : saveEvent()) : view.type === 'list' ? saveList() : view.type === 'tpl' ? saveTpl() : commitRsvp();
  if (ds.back !== undefined) return view.toPage ? close() : view.back ? open(view.back) : open({ ...rctx(), type: 'h' });
  if (t.dataset && t.dataset.dv) { menuOpen = t.dataset.dv === 'menu'; return renderNeed(); }
  if (t.id === 'retryLoad') { location.reload(); return; }
  if (t.id === 'eventLogo') return S && canEdit() ? open({ type: 'icons' }) : null;
  if (t.id === 'coBtn') return open({ type: 'copin' });
  if (t.id === 'waGo') { setTimeout(() => { if (view && view.type !== 'planner') backOrClose(); }, 400); return; }
  // Switch between events and the home screen without reloading the page.
  if (t.classList.contains('home-ev') && !view) {
    e.preventDefault(); EID = new URL(t.href).searchParams.get('e'); go(eventLink(EID));
    await loadEvent(); render(); $('app').scrollTop = 0; if (needWho()) open({ type: 'who' }); return;
  }
  if (t.id === 'homeLink') {
    e.preventDefault(); go(BASE); S = null; EID = null; loadErr = '';
    if (PK) P = await api('GET', '/api/me').catch(() => P);
    render(); $('app').scrollTop = 0; return;
  }
  if (t.id === 'copy') { navigator.clipboard?.writeText($('msg')?.value || '').then(() => snack('Copied'), () => snack('Copy isn’t allowed here. Select the text instead')); return; }

  if (t.id === 'copyLink') {
    const inp = $('linkOut');
    navigator.clipboard?.writeText(inp.value).then(() => snack('Link copied'), () => { inp.select(); snack('Copy isn’t allowed here. The link is selected: copy it from there'); });
    if (!navigator.clipboard) { inp.select(); snack('The link is selected: copy it from there'); }
    return;
  }
  if (ds.dact) {
    const act = ds.dact;
    const run = async () => { try { P = await api('POST', '/api/devices', { pid: ds.pid, did: ds.did, action: act }); if (view) redraw(); render(); snack(act === 'approve' ? 'Approved' : act === 'deny' ? 'Request turned down' : 'Device removed'); } catch (err) { snack(err.message); } };
    if (act === 'remove') return confirmBox(`Remove ${ds.dname}?`, 'That device won’t have planner access any more. Opening the planner link there again will ask for your approval.', 'Remove', run);
    return run();
  }
  if (view?.type === 'copin' && t.id === 'cpGo') {
    const pin = $('cpIn').value.trim();
    if (!pin) { $('cpErr').textContent = 'Enter the PIN'; return; }
    if (busy) return; busy = true;
    try { S = await api('POST', `/api/events/${S.id}/coplan`, { pin }); remember(S); close(); render(); snack('You’re a co-planner of this event now'); P = await api('GET', '/api/me').catch(() => P); }
    catch (err) { $('cpErr').textContent = err.message; } finally { busy = false; }
    return;
  }
  if (view?.type === 'pname' && t.id === 'pnGo') {
    const name = $('pnIn').value.trim();
    if (!name) { $('pnErr').textContent = 'Enter your name'; return; }
    if (busy) return; busy = true;
    try { P = await api('PUT', '/api/me/name', { name }); me = name; store.set('potluck-me', me); close(); render(); snack(`Saved. You’re ${name}`); }
    catch (err) { $('pnErr').textContent = err.message; } finally { busy = false; }
    return;
  }
  if (t.id === 'checkBtn') {
    try { P = await api('GET', '/api/me'); pendingInfo = null; render(); snack(`Approved. You’re set up as a planner${P.name ? ', ' + P.name : ''}`); }
    catch (err) { if (err.status === 401) { PK = ''; store.del('potluck-planner'); pendingInfo = null; plannerGone = true; render(); } else snack(err.data?.pending ? 'Still waiting for approval' : err.message); }
    return;
  }
  if (view?.type === 'paste' && t.id === 'pasteGo') {
    const v = ($('pasteIn').value || '').trim();
    const pm = v.match(/[?&]p=([A-Za-z0-9_-]+)/), sm = v.match(/[?&]start=([^&#\s]+)/);
    if (pm) return open({ type: 'join', code: pm[1] });
    if (sm) return open({ type: 'redeem', code: decodeURIComponent(sm[1]) });
    $('pasteErr').textContent = 'That isn’t a planner link. Paste the whole link, starting with https://';
    return;
  }
  if (view?.type === 'join' && t.id === 'jGo') {
    if (busy) return; busy = true;
    try {
      const r = await api('POST', '/api/join', { code: view.code, device: deviceLabel() });
      setPlanner(r); go(BASE, true); close(); render();
      snack(r.status === 'pending' ? 'Request sent. Waiting for approval' : `You’re set up as a planner${P.name ? ', ' + P.name : ''}`);
    } catch (err) { $('jErr').textContent = err.message; } finally { busy = false; }
    return;
  }
  if (view?.type === 'redeem' && t.id === 'rGo') {
    if (busy) return; busy = true;
    try {
      const name = $('rName').value.trim();
      const r = await api('POST', '/api/redeem', { code: view.code || START, name, device: deviceLabel() });
      if (name) { me = name; store.set('potluck-me', me); }
      setPlanner(r);
      go(BASE, true);
      close(); render(); snack(r.recovered ? `Your planner access is back${P.name ? ', ' + P.name : ''}. Any other copy has stopped working.` : `You’re set up as a planner${P.name ? ', ' + P.name : ''}`);
    } catch (err) { $('rErr').textContent = err.message; } finally { busy = false; }
    return;
  }
  if (view?.type === 'tpls') {
    if (ds.tid) return open({ type: 'tplv', tid: ds.tid, back: view });
    if (t.id === 'tplFromEvent') return tplFromEvent(view);
  }
  if (view?.type === 'tplv') {
    const T = tpls().find((x) => x.id === view.tid);
    if (T && t.id === 'tplUse') { openBlank('tplv'); return applyTpl(T); }
    if (T && t.id === 'tplEdit') return openTplEdit(T, view);
  }
  if ((view?.type === 'tpl' || view?.type === 'tplv') && t.id === 'rmTpl') {
    const T = view.draft || tpls().find((x) => x.id === view.tid);
    return confirmBox(`Delete “${T.name}”?`, 'Events already set up from it aren’t affected.', 'Delete', async () => {
      try { await saveTpls(tpls().filter((x) => x.id !== T.id)); backOrClose(); snack('Saved event deleted'); } catch (err) { snack(err.message); }
    });
  }
  if (view?.type === 'planner') {
    if (ds.sp) {
      const act = ds.spa, x = (P.shared || []).find((y) => y.id === ds.sp);
      const go = async () => { try { P = await api('POST', `/api/shared/${ds.sp}`, { action: act }); redraw(); } catch (err) { snack(err.message); } };
      if (act === 'off') return confirmBox(`Stop ${x.name} being a planner?`, 'They won’t be able to set up new events or use their guest lists and saved events. Events they already set up keep working.', 'Turn off', go);
      return go();
    }
    const groupIds = (k) => (k === 'lists' ? lists() : k === 'tpls' ? tpls() : P.events || []).map((x) => x.id);
    if (ds.shpick) { const a = view.sel[ds.shpick], i = a.indexOf(ds.shid); i < 0 ? a.push(ds.shid) : a.splice(i, 1); return redraw(); }
    if (ds.shall) { view.sel[ds.shall] = groupIds(ds.shall); return redraw(); }
    if (ds.shnone) { view.sel[ds.shnone] = []; return redraw(); }
    if (t.id === 'pCreate') {
      if (busy) return; busy = true;
      try { const r = await api('POST', '/api/invites', { name: view.who.trim(), contact: (view.contact || '').trim(), lists: view.sel.lists, tpls: view.sel.tpls, events: view.sel.events }); P = r.planner; view.code = r.code; redraw(); }
      catch (err) { $('pErr').textContent = err.message; } finally { busy = false; }
      return;
    }
    if (ds.plink) { const x = (P.shared || []).find((y) => y.id === ds.plink); if (x) { view.code = x.link; view.who = x.name; view.fromList = true; redraw(); } return; }
    if (t.id === 'pDone') { if (view.fromList) { view.code = ''; view.who = ''; view.fromList = false; return redraw(); } return openPlanner(); }
  }
  if (view?.type === 'lists') {
    if (ds.lid) return openList(lists().find((l) => l.id === ds.lid), view);
    if (t.id === 'newList') return openList(null, view);
    if (t.id === 'listFromEvent') return listFromEvent(view);
    if (ds.elist) return openEvList(ds.elist, view);
  }
  if (view?.type === 'list') {
    const L = view.draft, ix = (k) => k.split(':').map(Number);
    if (ds.rmhh !== undefined) { L.households.splice(+ds.rmhh, 1); return redraw(); }
    if (ds.rmlp) { const [a, b] = ix(ds.rmlp); L.households[a].splice(b, 1); return redraw(); }
    if (ds.lpkid) { const [a, b] = ix(ds.lpkid); L.households[a][b].kid = !L.households[a][b].kid; return redraw(); }
    if (ds.lpadd !== undefined) { const inp = $('lpAdd' + ds.lpadd), v = inp.value.trim(); if (!v) return inp.focus(); L.households[+ds.lpadd].push({ name: v }); redraw(); return $('lpAdd' + ds.lpadd)?.focus(); }
    if (t.id === 'addHH') { L.households.push([]); redraw(); return $('lpAdd' + (L.households.length - 1))?.focus(); }
    if (t.id === 'rmList') {
      return confirmBox(`Delete “${L.name || 'this list'}”?`, 'Events that already used it keep their guests.', 'Delete list', async () => {
        try {
          await saveLists(lists().filter((x) => x.id !== L.id));
          const b = view.back; if (b?.back?.f) b.back.f.lists = b.back.f.lists.filter((x) => x !== L.id);
          backOrClose(); snack('List deleted');
        } catch (err) { snack(err.message); }
      });
    }
  }
  if (view?.type === 'start' && ds.start) return ds.start === 'new' ? openBlank('new') : open({ type: 'startSaved', back: { type: 'start' } });
  if (view?.type === 'elist' && view.doc) {
    const d = view.doc;
    if (t.id === 'elNew') return useEvList(d.id);
    if (t.id === 'elCopy') return listFromEvent(view, d.households, gName(d));
    if (t.id === 'elUpd') {
      const src = srcList(d); if (!src) return;
      const hh = evHH(d), diff = listDiff(src.households, hh);
      if (!diff.length) return snack(`“${src.name}” already matches this event’s guest list`);
      return confirmBox(`Update “${src.name}”?`, `${diff.join(' ')} The event and other events aren’t changed.`, 'Update', async () => {
        const next = clone(lists()), i = next.findIndex((l) => l.id === src.id); if (i < 0) return;
        next[i] = { ...next[i], households: hh };
        try { await saveLists(next); snack(`“${src.name}” updated`); redraw(true); } catch (e) { snack(e.message); }
      }, 'Cancel');
    }
    if (t.id === 'elOpen') { close(); EID = d.id; go(eventLink(EID)); await loadEvent(); render(); $('app').scrollTop = 0; if (needWho()) open({ type: 'who' }); return; }
  }
  if (view?.type === 'startSaved') {
    if (ds.usetpl) { const tp = tpls().find((x) => x.id === ds.usetpl); openBlank('saved'); if (tp) applyTpl(tp); return; }
    if (ds.useev) return useEvList(ds.useev);
    if (ds.uselist) { openBlank('saved'); view.f.fromList = ds.uselist; view.f.lists = [ds.uselist]; return open(view); }
  }
  if (view?.f?.acc) {
    const a = view.f.acc;
    if (ds.lock !== undefined) { a.lock = ds.lock === '1'; redrawAccess(); return; }
    if (ds.copin !== undefined) { a.pinOn = !a.pinOn; if (a.pinOn && !a.pin) a.pin = String(Math.floor(1000 + Math.random() * 9000)); redrawAccess(); return; }
    if (ds.corm) { a.coRm.push(ds.corm); redrawAccess(); return; }
  }
  if (view?.type === 'acc' && t.id === 'accSave') {
    const a = view.f.acc, e = accessCheck(a);
    if (e) { $('accErr').textContent = e; return; }
    const x = accessOps(a);
    if (!x.ops.length) { close(); return snack('No changes'); }
    if (busy) return; busy = true;
    try { await send(x.ops, x.parts.join('; ') || 'changed the co-planner settings'); close(); if (x.parts.length) openShare(x.parts); else snack('Saved'); }
    catch (err) { $('accErr').textContent = err.message; } finally { busy = false; }
    return;
  }
  if (view?.type === 'guests') {
    const f = view.f;
      const ix = (v) => v.split(':').map(Number);
      if (ds.ghrm !== undefined) { f.hh.splice(+ds.ghrm, 1); return redrawGuests(); }
      if (ds.ghmv) { const [i, d] = ds.ghmv.split(':').map(Number), j = i + d; if (j < 0 || j >= f.hh.length) return; [f.hh[i], f.hh[j]] = [f.hh[j], f.hh[i]]; redrawGuests(); return document.querySelector(`[data-ghmv^="${j}:"]`)?.focus(); }
      if (ds.gprm) { const [a, b] = ix(ds.gprm); f.hh[a].people.splice(b, 1); if (!f.hh[a].people.length) f.hh.splice(a, 1); return redrawGuests(); }
      if (ds.gpkid) { const [a, b] = ix(ds.gpkid); f.hh[a].people[b].kid = !f.hh[a].people[b].kid; return redrawGuests(); }
      if (ds.gpadd !== undefined) { const inp = $('gpAdd' + ds.gpadd), v = inp.value.trim(); if (!v) return inp.focus(); f.hh[+ds.gpadd].people.push({ id: uid(), name: v, status: 'pending', kid: false }); redrawGuests(); return $('gpAdd' + ds.gpadd)?.focus(); }
      if (t.id === 'gAddHH') { f.hh.push({ id: uid(), note: '', people: [] }); redrawGuests(); return $('gpAdd' + (f.hh.length - 1))?.focus(); }
  }
  if (view?.type === 'ev') {
    const f = view.f;
    setTimeout(updTpl);
    if (t.id === 'tplSwitch') return open({ type: 'startSaved', back: { type: 'start' } });
    if (t.id === 'replLists') { captureEv(); f.lists = []; f.listsReplaced = true; return open(view); }
    if (t.id === 'restoreLists') { const tp = tpls().find((x) => x.id === f.tpl); captureEv(); f.lists = tp ? tp.lists.filter((id) => lists().some((l) => l.id === id)) : []; f.listsReplaced = false; return open(view); }
    if (ds.tplsave) {
      f.tplSave = ds.tplsave;
      document.querySelectorAll('[data-tplsave]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.tplsave === f.tplSave));
      $('tplNewWrap').hidden = f.tplSave !== 'new';
      if (f.tplSave === 'new') $('tplNewName').select();
      return;
    }
    if (ds.ficon) { f.icon = ds.ficon; document.querySelectorAll('[data-ficon]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.ficon === f.icon)); document.querySelector('.sheet .sh .logo').outerHTML = logo(f.icon); $('eTitle').placeholder = `e.g. ${typeLabel(f.icon)} at Nana’s`; return; }
    if (ds.rmcat !== undefined) {
      const c = f.cats[+ds.rmcat], n = c.id ? S.dishes.filter((d) => d.cat === c.id).length : 0;
      if (n) { $('eErr').textContent = `${c.name} already has ${n} dish${n > 1 ? 'es' : ''}. Move or remove ${n > 1 ? 'them' : 'it'} first.`; return; }
      f.cats.splice(+ds.rmcat, 1); $('catRows').innerHTML = catRowsHTML(); $('eErr').textContent = ''; return;
    }
    if (ds.step !== undefined) { const c = f.cats[+ds.step]; c.target = Math.max(0, Math.min(20, (c.target || 0) + (+ds.delta))); $('catRows').innerHTML = catRowsHTML(); return; }
    if (ds.flist) { const i = f.lists.indexOf(ds.flist); i < 0 ? f.lists.push(ds.flist) : f.lists.splice(i, 1); t.setAttribute('aria-pressed', f.lists.includes(ds.flist)); $('invSum').textContent = inviteSummary(f, view.mode === 'edit'); return; }
    if (t.id === 'newListF') { captureEv(); return openList(null, view); }
    if (t.id === 'addCat') { f.cats.push({ id: null, name: '', target: 0 }); $('catRows').innerHTML = catRowsHTML(); document.querySelector('#catRows .cr:last-child input').focus(); return; }
    if (t.id === 'eSave') return saveEvent();
    if (t.id === 'evReset') { const dirty = evDirty(); captureEv(); return open({ type: 'reset', ev: view, back: view, dirty, sel: { rsvps: false, dishes: false, menu: false, guests: false } }); }
    if (t.id === 'gEdit') { f.gmode = 'menu'; return redrawGSec(); }
    if (ds.gm) {
      if (ds.gm === 'scratch') { f.gmode = ''; return openGuests([], 'scratch'); }
      if (ds.gm === 'edit') { f.gmode = ''; return openGuests(f.hh, 'edit'); }
      if (ds.gm === 'usepick') {
        if (!(f.gpick || []).length) return void ($('gPickErr').textContent = 'Pick at least one guest list.');
        const target = fromLists(f.gpick, []).map((h) => ({ id: h.id, note: h.note, people: h.people }));
        f.gmode = ''; return openGuests(mergeGuests(f.hh, target), 'pick', listNames(f.gpick));
      }
      f.gmode = ds.gm; return redrawGSec();
    }
    if (ds.gpick) { f.gpick = f.gpick || []; const i = f.gpick.indexOf(ds.gpick); i < 0 ? f.gpick.push(ds.gpick) : f.gpick.splice(i, 1); t.setAttribute('aria-pressed', f.gpick.includes(ds.gpick)); return; }
    if (t.id === 'evInvite') { const dirty = evDirty(); captureEv(); return open({ type: 'invite', back: view, note: dirty ? 'You have changes in Edit event that aren’t saved yet. This invite shows the event as last saved. Save first if you want the new details in it.' : '' }); }
  }
  if (ds.icon) {
    const k = ds.icon; close();
    if (k !== S.icon) {
      const l = `changed the event icon to ${typeLabel(k)}`;
      try { await send([{ op: 'event.set', icon: k }], l); openShare([l]); } catch (err) { snack(err.message); }
    }
    return;
  }
  if (!view && S && R) {
    const bx = t.closest('[data-box]'); if (bx && slot(bx.dataset.box)) R = slot(bx.dataset.box);
    const ra = ds.ract;
    if (ds.rs) { const q = R.draft.people.find((x) => x.id === ds.rp); if (q) q.status = ds.rs; return renderRsvp(); }
    if (ra === 'who') return open({ type: 'who' });
    if (t.id === 'sendRsvp') return sendRsvp();
    if (t.id === 'whoTab') return toggleSec('who');
    if (t.id === 'dishTab') return toggleSec('dish');
    if (ra === 'more') { R.editing = !R.editing; return renderRsvp(); }
    if (ds.rrm) { R.draft.people = R.draft.people.filter((x) => x.id !== ds.rrm); return renderRsvp(); }
    if (ds.rkid) { const q = R.draft.people.find((x) => x.id === ds.rkid); q.kid = !q.kid; return renderRsvp(); }
    if (ra === 'addgo') {
      const key = R.key, inp = () => document.querySelector(`[data-box="${key}"] [data-raddname]`), v = inp().value.trim();
      if (!v) return inp().focus(); R.draft.people.push({ id: uid(), name: v, status: 'pending', kid: false }); renderRsvp(); return inp().focus();
    }
    if (ra === 'remove') return removeWholeRsvp(R.hid, R.orig.people);
    if (t.id === 'resetRsvp') return resetRsvp();
    if (t.id === 'dfAdd') return saveDishForm();
    if (t.id === 'dfCancel') { DF = null; return renderRsvp(); }
    if (t.id === 'dfRemove') { const O = slot(DF.owner); O.draft.dishes = O.draft.dishes.filter((x) => x.id !== DF.did); DF = null; renderRsvp(); return snack('Removed. Not sent yet.'); }
    if (ds.rfor) return openOther(ds.rfor);
    if (ds.need) return openDishForm(act(), { cat: ds.need });
    if (ds.rd) return openDishForm(R, { did: ds.rd });
    if (ra === 'adddish') return openDishForm(R, {});
  }
  if (ds.need) return myRsvp(ds.need);
  if (ds.pick !== undefined) return pick(ds.pick);
  if (t.id === 'newGo') {
    const v = $('newName').value.trim(); if (!v) return $('newName').focus();
    const lv = v.toLowerCase(), hit = people().find((p) => p.name.toLowerCase() === lv || p.name.toLowerCase().startsWith(lv + ' '));
    return hit ? open({ ...view, pending: v, hit }) : pick(v);
  }
  if (!view) return;
  if (view.type === 'reset') {
    const sel = view.sel;
    if (ds.rsel && !t.disabled) { sel[ds.rsel] = !sel[ds.rsel]; if (sel.menu) sel.dishes = true; return redraw(); }
    if (t.id === 'rsCancel') return open(view.ev);
    if (t.id === 'rsNext') { if (!sel.rsvps && !sel.dishes && !sel.menu && !sel.guests) return void ($('rsErr').textContent = 'Pick at least one thing to reset.'); return open({ ...view, step: 2, back: { ...view, step: 1 } }); }
    if (t.id === 'rsGo') {
      if (busy) return; busy = true;
      const what = [sel.rsvps && 'the RSVPs', (sel.dishes || sel.menu) && 'the menu selections', sel.menu && 'the menu', sel.guests && 'the guest list'].filter(Boolean);
      const op = { op: 'event.reset', rsvps: !!sel.rsvps, dishes: !!(sel.dishes || sel.menu), menu: !!sel.menu, ...(sel.menu ? { cats: DEFAULT_CATS } : {}), ...(sel.guests ? { guests: origGuests() } : {}) };
      try { await send([op], `reset ${what.join(', ')}`); RM = null; RO = null; R = null; DF = null; DR.clear(); close(); render(); openShare([`reset ${what.join(', ').replace(/, ([^,]*)$/, ' and $1')}`]); }
      catch (e) { $('rsErr').textContent = e.message; } finally { busy = false; }
      return;
    }
  }
  if (view.type === 'h') {
    const D = view.draft, p = (id) => D.people.find((x) => x.id === id), err = $('hErr'); if (err) err.textContent = '';
    if (ds.st) { p(ds.st).status = ds.s; return redraw(); }
    if (ds.kid) { const q = p(ds.kid); q.kid = !q.kid; return redraw(); }
    if (ds.rmp) { D.people = D.people.filter((x) => x.id !== ds.rmp); return redraw(); }
    if (t.id === 'addGo') { const v = $('addName').value.trim(); if (!v) return $('addName').focus(); D.people.push({ id: uid(), name: v, status: 'going', kid: false }); return redraw(); }
    if (ds.d) return open({ ...rctx(), type: 'dish', did: ds.d, form: true });
    if (t.id === 'addDish') return open({ ...rctx(), type: 'dish', form: true });
    if (t.id === 'rmH') return removeWholeRsvp();
  }
  if (view.type === 'dish') {
    const D = view.draft, d = D.dishes.find((x) => x.id === view.did);
    if (t.id === 'dsave') {
      const title = $('dt').value.trim();
      if (!$('dc').value) return void ($('derr').textContent = 'Pick a category.');
      if (!title) return void ($('derr').textContent = 'What are you bringing?');
      let by = $('db').value; if (by === '__all') by = D.people.map((p) => p.name).join(' & ');
      const vals = { cat: $('dc').value, title, desc: $('dd').value.trim(), by };
      if (d) Object.assign(d, vals); else D.dishes.push({ id: uid(), ...vals });
      if (view.toPage) { close(); renderRsvp(); return snack('Added to your RSVP. Tap Send RSVP to send it.'); }
      return open({ ...rctx(), type: 'h' });
    }
    if (t.id === 'drm') { const i = D.dishes.indexOf(d); if (i >= 0) D.dishes.splice(i, 1); if (view.toPage) { close(); return renderRsvp(); } return open({ ...rctx(), type: 'h' }); }
  }
});
document.addEventListener('input', (e) => {
  const x = e.target;
  if (x.matches && x.matches('textarea')) grow(x);
  if (R && !view) {
    const bx = x.closest && x.closest('[data-box]'), X = bx ? slot(bx.dataset.box) : null;
    if (X && x.dataset.rname !== undefined) { const q = X.draft.people.find((p) => p.id === x.dataset.rname); if (q) q.name = x.value; return refreshDirty(); }
    if (X && x.dataset.rnote !== undefined) { X.draft.note = x.value; return refreshDirty(); }
    if (DF && x.id === 'dfTitle') { DF.title = x.value; return refreshDirty(); }
    if (DF && x.id === 'dfDesc') { DF.desc = x.value; return refreshDirty(); }
  }
  if (view?.type === 'planner' && x.id === 'pWho') view.who = x.value;
  if (view?.type === 'planner' && x.id === 'pContact') view.contact = x.value;
  if (view?.type === 'tpl' && x.id === 'tName') view.draft.name = x.value;
  if (view?.type === 'list') {
    if (x.id === 'lName') view.draft.name = x.value;
    if (x.dataset.lpname) { const [a, b] = x.dataset.lpname.split(':').map(Number); view.draft.households[a][b].name = x.value; }
  }
  if (x.dataset.catname !== undefined && view?.f) view.f.cats[+x.dataset.catname].name = x.value;
  if (view?.f?.acc && x.id === 'coPin') { view.f.acc.pin = x.value.replace(/\D/g, ''); if (x.value !== view.f.acc.pin) x.value = view.f.acc.pin; return; }
  if (view?.type === 'guests' && x.dataset.gpname) { const [a, b] = x.dataset.gpname.split(':').map(Number); view.f.hh[a].people[b].name = x.value; return; }
  if (view?.type === 'ev') { if (x.id === 'tplNewName') view.f.tplNewName = x.value; else updTpl(); }
  if (x.id === 'msg') { fit(); $('waGo').href = waLink(x.value); }
});
document.addEventListener('change', (e) => {
  if (DF && !view && (e.target.id === 'dfCat' || e.target.id === 'dfBy')) { DF[e.target.id === 'dfCat' ? 'cat' : 'by'] = e.target.value; return refreshDirty(); }
  if (view?.type !== 'h') return;
  const D = view.draft, x = e.target;
  if (x.dataset.rename) { const q = D.people.find((p) => p.id === x.dataset.rename), v = x.value.trim(); if (v && v !== q.name) { D.dishes.forEach((d) => { if (d.by === q.name) d.by = v; }); q.name = v; } else x.value = q.name; }
  if (x.id === 'note') D.note = x.value.trim();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !view) { document.querySelector('.cwrap')?.remove(); }
  if (e.key === 'Escape' && view) { const c = document.querySelector('.cwrap'); if (c) return c.remove(); return isEditView() ? (view.type === 'dish' ? (view.toPage ? close() : open({ ...rctx(), type: 'h' })) : cancelEdit()) : backOrClose(); }
  if (e.key !== 'Enter') return;
  const x = e.target;
  if (x.id === 'addName') { e.preventDefault(); $('addGo').click(); }
  if (x.dataset.gpaddin !== undefined) { e.preventDefault(); document.querySelector(`[data-gpadd="${x.dataset.gpaddin}"]`)?.click(); }
  if (x.dataset.lpaddin !== undefined) { e.preventDefault(); document.querySelector(`[data-lpadd="${x.dataset.lpaddin}"]`)?.click(); }
  if (x.id === 'newName') { e.preventDefault(); $('newGo')?.click(); }
  if (x.dataset.raddname !== undefined) { e.preventDefault(); x.closest('[data-box]')?.querySelector('[data-ract="addgo"]')?.click(); }
});

// ---------- start up and stay fresh ----------
async function loadEvent() {
  // A hiccup on the server or the network gets two quiet retries before showing an error.
  for (let tries = 0; ; tries++) {
    try { S = await api('GET', `/api/events/${encodeURIComponent(EID)}`); remember(S); loadErr = ''; loadFail = false; break; }
    catch (e) {
      const passing = e.status === 0 || e.status >= 500;
      if (passing && tries < 2) { await new Promise((r) => setTimeout(r, tries ? 2500 : 800)); continue; }
      S = null; loadErr = e.message; loadFail = passing;
      if (e.status === 404) { EID = null; go(BASE, true); }
      break;
    }
  }
  // Planners keep every event they open in Your events, on all their devices.
  if (S && P && !(P.events || []).some((x) => x.id === S.id)) api('PUT', `/api/me/events/${S.id}`).then((v) => { P = v; }, () => {});
}
async function refresh() {
  if (!S || document.visibilityState !== 'visible' || busy) return;
  try {
    const doc = await api('GET', `/api/events/${S.id}`);
    $('offline').innerHTML = '';
    if (doc.v !== S.v) { S = doc; remember(S); if (typingOnPage()) return; render(); if (view && !view.form && !isEditView() && !typing()) redraw(); }
  } catch (e) { if (e.status === 0) $('offline').innerHTML = '<div class="offline">You’re offline. Changes from others will show when you reconnect.</div>'; }
}
async function boot() {
  if (PK) {
    try { P = await api('GET', '/api/me'); }
    catch (e) { if (e.status === 403) { if (e.data?.pending) pendingInfo = e.data; else plannerOff = true; } if (e.status === 401) { PK = ''; store.del('potluck-planner'); plannerGone = true; } }
  }
  if (EID) await loadEvent();
  render();
  if (START) return open({ type: 'redeem' });
  if (JOIN) return open({ type: 'join', code: JOIN });
  if (needWho()) open({ type: 'who' });
}
window.addEventListener('popstate', () => location.reload());
document.addEventListener('visibilitychange', refresh);
setInterval(refresh, 15000);
boot();
}
