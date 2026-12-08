// GitTogether gatekeeper: a Cloudflare Worker that sits between the web page and the Upstash database.
// The page never sees the database key. Every request is checked here:
//  - only the owner can hand out planner links and approve each extra device;
//  - only active planners can create events, guest lists and saved events;
//  - anyone with an event link can view that event and update its RSVPs and dishes;
//  - edits are sent as small "operations" and merged, so people editing at once don't overwrite each other.
import { makeStore } from './store.js';

const DAY = 86400;
const LIMITS = {
  title: 120, name: 60, by: 200, note: 300, dish: 100, desc: 500, place: 200, details: 2000, cat: 60, history: 1000,
  households: 200, people: 30, dishes: 400, cats: 30, lists: 50, listHouseholds: 200, tpls: 50, events: 100, shared: 200, ops: 300,
};
const STATUSES = ['going', 'maybe', 'no', 'pending'];
export const ICONS = ['potluck', 'christmas', 'thanksgiving', 'birthday', 'bbq', 'picnic', 'gamenight', 'easter', 'newyear',
  'wedding', 'baby', 'graduation', 'gameday', 'dinner', 'family'];
const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;

export class HttpError extends Error {
  constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; }
}
const bad = (message) => { throw new HttpError(400, message); };

// ---------- small helpers ----------
export function rand(bytes = 9) {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return btoa(String.fromCharCode(...a)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
async function sha256(text) {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function text(v, max, label, required = false) {
  if (v == null) v = '';
  if (typeof v !== 'string') bad(`${label} must be text`);
  v = v.trim();
  if (required && !v) bad(`Please fill in ${label.toLowerCase()}`);
  if (v.length > max) bad(`${label} is too long (max ${max} characters)`);
  return v;
}
function id(v, label = 'id') {
  if (typeof v !== 'string' || !ID_RE.test(v)) bad(`Bad ${label}`);
  return v;
}
const today = () => new Date().toISOString().slice(0, 10);

// ---------- validation ----------
function vPerson(p) {
  if (!p || typeof p !== 'object') bad('Bad person');
  if (!STATUSES.includes(p.status)) bad('Pick Going, Maybe or No for everyone');
  return { id: id(p.id, 'person id'), name: text(p.name, LIMITS.name, 'Name', true), status: p.status, kid: !!p.kid };
}
function vHousehold(h) {
  if (!h || typeof h !== 'object') bad('Bad household');
  const people = Array.isArray(h.people) ? h.people : [];
  if (people.length > LIMITS.people) bad(`At most ${LIMITS.people} people in one household`);
  return { id: id(h.id, 'household id'), note: text(h.note, LIMITS.note, 'Note'), people: people.map(vPerson) };
}
function vDish(d) {
  if (!d || typeof d !== 'object') bad('Bad dish');
  return {
    id: id(d.id, 'dish id'), hid: id(d.hid, 'household id'), cat: id(d.cat, 'category'),
    title: text(d.title, LIMITS.dish, 'Dish', true), desc: text(d.desc, LIMITS.desc, 'Description'), by: text(d.by, LIMITS.by, 'From', true),
  };
}
// Every event also accepts dishes under a built-in "Other" category.
const OTHER_CAT = 'other';
function vCats(cats) {
  if (!Array.isArray(cats) || !cats.length) bad('Add at least one food category');
  if (cats.length > LIMITS.cats) bad(`At most ${LIMITS.cats} categories`);
  const out = cats.map((c) => ({
    id: c && c.id ? id(c.id, 'category id') : 'c' + rand(6),
    name: text(c && c.name, LIMITS.cat, 'Category name', true),
    target: Math.max(0, Math.min(99, parseInt(c && c.target, 10) || 0)),
  }));
  const names = out.map((c) => c.name.toLowerCase());
  if (new Set(names).size !== names.length) bad('Two categories have the same name');
  if (new Set(out.map((c) => c.id)).size !== out.length) bad('Duplicate category');
  return out;
}
function vEvent(e) {
  if (!e || typeof e !== 'object') bad('Bad event');
  const date = text(e.date, 10, 'Date'), time = text(e.time, 5, 'Time');
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) bad('Date looks wrong');
  if (time && !/^\d{2}:\d{2}$/.test(time)) bad('Time looks wrong');
  return {
    title: text(e.title, LIMITS.title, 'Event name', true), date, time,
    place: text(e.place, LIMITS.place, 'Place'), host: text(e.host, LIMITS.name, 'Host'), details: text(e.details, LIMITS.details, 'Details'),
  };
}
const vIcon = (k) => (ICONS.includes(k) ? k : bad('Unknown icon'));
function vLists(lists) {
  if (!Array.isArray(lists)) bad('Bad guest lists');
  if (lists.length > LIMITS.lists) bad(`At most ${LIMITS.lists} guest lists`);
  return lists.map((l) => {
    const households = (Array.isArray(l.households) ? l.households : [])
      .map((hh) => (Array.isArray(hh) ? hh : []).map((p) => ({ name: text(p && p.name, LIMITS.name, 'Name'), ...(p && p.kid ? { kid: true } : {}) })).filter((p) => p.name))
      .filter((hh) => hh.length);
    if (households.length > LIMITS.listHouseholds) bad('That guest list is too long');
    if (households.some((hh) => hh.length > LIMITS.people)) bad(`At most ${LIMITS.people} people in one household`);
    return { id: id(l.id, 'list id'), name: text(l.name, LIMITS.title, 'List name', true), households };
  });
}
function vTpls(tpls) {
  if (!Array.isArray(tpls)) bad('Bad saved events');
  if (tpls.length > LIMITS.tpls) bad(`At most ${LIMITS.tpls} saved events`);
  return tpls.map((t) => {
    const e = vEvent({ ...(t.event || {}), date: '' });
    delete e.date;
    return {
      id: id(t.id, 'saved event id'), name: text(t.name, LIMITS.title, 'Name', true), icon: vIcon(t.icon), event: e,
      cats: vCats(t.cats).map(({ name, target }) => ({ name, target })),
      lists: (Array.isArray(t.lists) ? t.lists : []).filter((x) => typeof x === 'string' && ID_RE.test(x)).slice(0, 20),
    };
  });
}

// ---------- event changes ----------
const PIN_RE = /^\d{4,8}$/;
function vPin(v) {
  const pin = typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '';
  if (pin && !PIN_RE.test(pin)) bad('The co-planner PIN must be 4 to 8 digits.');
  return pin;
}
// What this requester may do with an event.
// p: the requesting planner (or null). The organiser (owner) has the creator's controls on every event.
export function eventAccess(doc, p) {
  const pid = p?.id, creator = !!pid && (doc.by === pid || p.role === 'owner'), co = !!pid && (doc.co || []).some((c) => c.id === pid);
  return { creator, co, edit: !doc.lock || creator || co };
}
// The event as one requester sees it: the PIN and co-planner list only go to the planner who made it.
export function eventView(doc, p) {
  const { pin, pinTry, co, ...rest } = doc;
  const access = { ...eventAccess(doc, p), planner: !!p };
  return { ...rest, lock: !!doc.lock, coOn: !!(doc.lock && pin), access, ...(access.creator ? { pin: pin || '', co: co || [] } : {}) };
}
const ONLY_PLANNERS = 'Only the event’s planners can change the event.';
// Puts the guest list back to `target`. People found by name keep their answers (and their household keeps its dishes);
// households not in the target are dropped; people missing from the current list come back as not answered.
export function mergeGuests(cur, target) {
  const key = (n) => String(n || '').trim().toLowerCase(), byName = new Map(), used = new Set(), seen = new Set();
  cur.forEach((h) => h.people.forEach((p) => { if (!byName.has(key(p.name))) byName.set(key(p.name), { h, p }); }));
  return target.map((t) => {
    const hit = t.people.map((p) => byName.get(key(p.name))).find((m) => m && !used.has(m.h.id));
    if (hit) used.add(hit.h.id);
    const people = t.people.map((p) => { const m = byName.get(key(p.name)); const q = m ? { ...m.p } : { ...p, status: 'pending' }; if (seen.has(q.id)) q.id = 'p' + rand(8); seen.add(q.id); return q; });
    return { id: hit ? hit.h.id : t.id, note: hit ? hit.h.note || '' : t.note || '', people };
  }).filter((h, i, a) => a.findIndex((x) => x.id === h.id) === i);
}

export function applyOps(doc, ops) {
  if (!Array.isArray(ops) || !ops.length) bad('No changes');
  if (ops.length > LIMITS.ops) bad('Too many changes at once');
  const H = (hid) => doc.households.find((h) => h.id === hid);
  for (const o of ops) {
    switch (o && o.op) {
      case 'household.add': {
        const h = vHousehold(o.household);
        if (!H(h.id)) {
          if (doc.households.length >= LIMITS.households) bad('This event has too many households');
          doc.households.push(h);
        }
        break;
      }
      case 'household.remove': {
        const hid = id(o.hid, 'household id');
        doc.households = doc.households.filter((h) => h.id !== hid);
        doc.dishes = doc.dishes.filter((d) => d.hid !== hid);
        break;
      }
      case 'event.reset': {
        // Organiser and co-planners only (checked by the caller). Event details and who-can-edit are never touched.
        if (o.guests) {
          const target = (Array.isArray(o.guests) ? o.guests : []).map(vHousehold).filter((h) => h.people.length);
          if (target.length > LIMITS.households) bad('Too many households');
          doc.households = mergeGuests(doc.households, target);
          doc.dishes = doc.dishes.filter((d) => doc.households.some((h) => h.id === d.hid));
        }
        if (o.rsvps) {
          const host = String(doc.event.host || '').trim().toLowerCase();
          doc.households.forEach((h) => h.people.forEach((p) => { p.status = host && p.name.trim().toLowerCase() === host ? 'going' : 'pending'; }));
        }
        if (o.dishes || o.menu) doc.dishes = [];
        if (o.menu) doc.cats = vCats(o.cats);
        break;
      }
      case 'household.order': {
        // Puts households in the given order. Any not listed keep their place after those that are.
        if (!Array.isArray(o.ids) || o.ids.length > LIMITS.households) bad('Bad household order');
        const ids = o.ids.map((x) => id(x, 'household id')), rank = new Map(ids.map((x, i) => [x, i]));
        const listed = doc.households.filter((h) => rank.has(h.id)).sort((a, b) => rank.get(a.id) - rank.get(b.id));
        doc.households = listed.concat(doc.households.filter((h) => !rank.has(h.id)));
        break;
      }
      case 'household.note': {
        const h = H(id(o.hid, 'household id'));
        if (h) h.note = text(o.note, LIMITS.note, 'Note');
        break;
      }
      case 'person.add': {
        const h = H(id(o.hid, 'household id'));
        if (!h) break; // the household was removed meanwhile
        const p = vPerson(o.person);
        if (!h.people.some((x) => x.id === p.id)) {
          if (h.people.length >= LIMITS.people) bad(`At most ${LIMITS.people} people in one household`);
          h.people.push(p);
        }
        break;
      }
      case 'person.set': {
        const h = H(id(o.hid, 'household id'));
        const p = h && h.people.find((x) => x.id === o.pid);
        if (!p) break; // someone removed them meanwhile
        const f = o.fields || {};
        if ('name' in f) {
          const old = p.name;
          p.name = text(f.name, LIMITS.name, 'Name', true);
          for (const d of doc.dishes) if (d.hid === h.id && d.by === old) d.by = p.name;
        }
        if ('status' in f) { if (!STATUSES.includes(f.status)) bad('Bad status'); p.status = f.status; }
        if ('kid' in f) p.kid = !!f.kid;
        break;
      }
      case 'person.remove': {
        const h = H(id(o.hid, 'household id'));
        if (h) h.people = h.people.filter((x) => x.id !== o.pid);
        break;
      }
      case 'dish.add': {
        const d = vDish(o.dish);
        if (!H(d.hid)) break;
        if (d.cat !== OTHER_CAT && !doc.cats.some((c) => c.id === d.cat)) bad('That food category no longer exists');
        if (!doc.dishes.some((x) => x.id === d.id)) {
          if (doc.dishes.length >= LIMITS.dishes) bad('This event has too many dishes');
          doc.dishes.push(d);
        }
        break;
      }
      case 'dish.set': {
        const d = doc.dishes.find((x) => x.id === o.id);
        if (!d) break;
        const m = vDish({ ...d, ...(o.fields || {}), id: d.id, hid: d.hid });
        if (m.cat !== OTHER_CAT && !doc.cats.some((c) => c.id === m.cat)) bad('That food category no longer exists');
        Object.assign(d, { cat: m.cat, title: m.title, desc: m.desc, by: m.by });
        break;
      }
      case 'dish.remove':
        doc.dishes = doc.dishes.filter((x) => x.id !== o.id);
        break;
      case 'event.access': {
        // Who can edit: everyone with the link, or only the planner who made it plus co-planners.
        doc.lock = !!o.lock;
        if (o.pin !== undefined) doc.pin = vPin(o.pin);
        if (doc.lock && doc.pin === undefined) doc.pin = '';
        break;
      }
      case 'co.remove':
        doc.co = (doc.co || []).filter((c) => c.id !== o.pid);
        break;
      case 'event.set': {
        if (o.fields) doc.event = vEvent({ ...doc.event, ...o.fields });
        if (o.icon) doc.icon = vIcon(o.icon);
        if (typeof o.gname === 'string') doc.gname = text(o.gname, LIMITS.title, 'Guest list name');
        if (o.cats) {
          const cats = vCats(o.cats);
          for (const c of doc.cats.filter((c) => !cats.some((n) => n.id === c.id))) {
            const n = doc.dishes.filter((d) => d.cat === c.id).length;
            if (n) throw new HttpError(409, `${c.name} already has ${n} dish${n > 1 ? 'es' : ''}. Move or remove ${n > 1 ? 'them' : 'it'} first.`);
          }
          doc.cats = cats;
        }
        if (Array.isArray(o.lists)) {
          doc.lists = [...new Set([...(doc.lists || []), ...o.lists.filter((x) => typeof x === 'string' && ID_RE.test(x))])].slice(0, 20);
        }
        break;
      }
      default:
        bad('Unknown change');
    }
  }
  // An RSVP with nobody left on it goes, along with its dishes.
  doc.households = doc.households.filter((h) => h.people.length);
  doc.dishes = doc.dishes.filter((d) => doc.households.some((h) => h.id === d.hid));
}

function eventTtl(doc) {
  // Keep an event for six months after its date (or about a year if it has none).
  const when = doc.event.date ? Date.parse(doc.event.date + 'T23:59:59Z') : NaN;
  if (Number.isNaN(when)) return 400 * DAY;
  return Math.max(30 * DAY, Math.round((when - Date.now()) / 1000) + 180 * DAY);
}

// Read-modify-write with compare-and-set, retrying if someone else saved in between.
async function update(store, key, fn, ttl = 0) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const cur = await store.get(key);
    if (cur == null) throw new HttpError(404, 'Not found');
    const doc = JSON.parse(cur);
    const result = await fn(doc);
    const next = JSON.stringify(doc);
    if (next === cur) return { doc, result };
    if (await store.cas(key, cur, next, typeof ttl === 'function' ? ttl(doc) : ttl)) return { doc, result };
  }
  throw new HttpError(409, 'Lots of people are saving right now. Please try again.');
}

// ---------- planners ----------
// A planner (the owner, or a family member the owner shared it with) can be used on several devices.
// Each device keeps its own random key. The planner lists its approved devices and the ones waiting
// for the owner's OK. A planner's personal link is reusable, but only its first device is approved
// without asking; every later device or browser waits for the owner.
const K = {
  owner: 'pl:owner',
  plannerKey: (hash) => `pl:pk:${hash}`,
  planner: (pid) => `pl:p:${pid}`,
  link: (hash) => `pl:ln:${hash}`,
  event: (eid) => `pl:e:${eid}`,
};
const MAX_DEVICES = 12, MAX_PENDING = 5;
const devLabel = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, 60) : '') || 'A device';
const plannerOffMsg = 'Your planner access has been turned off. Ask the organiser if you need it back.';

// The planner behind this request, or null for a guest (or a device that isn't approved).
async function optPlanner(req, store) {
  if (!req.headers.get('x-planner-key')) return null;
  try { return await loadPlanner(req, store); } catch { return null; }
}
async function loadPlanner(req, store, { owner = false } = {}) {
  const key = req.headers.get('x-planner-key');
  if (!key) throw new HttpError(401, 'Only planners can do this. Ask the organiser for a planner link.');
  const hash = await sha256(key);
  const pid = await store.get(K.plannerKey(hash));
  const raw = pid && (await store.get(K.planner(pid)));
  let p = raw && JSON.parse(raw);
  if (p && !p.devices) {
    // Planners made before devices existed: the browser that holds the key becomes the first device.
    if (p.keyHash && p.keyHash !== hash) p = null;
    else ({ doc: p } = await update(store, K.planner(pid), (d) => {
      if (!d.devices) { d.devices = [{ id: 'd' + rand(6), keyHash: hash, label: 'First device', added: today() }]; d.pending = []; delete d.keyHash; delete d.moveHash; }
    }));
  }
  if (!p) throw new HttpError(401, 'This device doesn’t have planner access any more. Open your planner link again.');
  if (!p.on) throw new HttpError(403, plannerOffMsg);
  if (!p.devices.some((d) => d.keyHash === hash)) {
    const owner = p.role === 'owner' ? null : JSON.parse((await store.get(K.planner(await store.get(K.owner)))) || '{}');
    if (p.pending.some((d) => d.keyHash === hash)) throw new HttpError(403, 'Waiting for approval', { pending: true, name: p.name, ownerName: p.role === 'owner' ? p.name : owner?.name || 'the organiser' });
    throw new HttpError(401, 'This device’s planner access was removed. Open your planner link again to ask for approval.');
  }
  if (owner && p.role !== 'owner') throw new HttpError(403, 'Only the organiser can do that.');
  p.thisDevice = p.devices.find((d) => d.keyHash === hash).id;
  return p;
}
const devView = (d) => ({ id: d.id, label: d.label, added: d.added, at: d.at });
function plannerView(p, members = []) {
  const v = { id: p.id, name: p.name, role: p.role, lists: p.lists, tpls: p.tpls, events: p.events,
    devices: (p.devices || []).map(devView), pending: (p.pending || []).map(devView), thisDevice: p.thisDevice };
  if (p.role === 'owner') {
    v.shared = p.shared.filter((s) => s.plannerId).map((s) => {
      const m = members.find((x) => x.id === s.plannerId);
      return { id: s.id, plannerId: s.plannerId, name: m?.name || s.name, contact: s.contact || '', link: s.link || '', created: s.created,
        on: m ? m.on : false, devices: (m?.devices || []).map(devView), pending: (m?.pending || []).map(devView) };
    });
  }
  return v;
}
async function meView(store, p) {
  if (p.role !== 'owner') return plannerView(p);
  const members = [];
  for (const s of p.shared) {
    if (!s.plannerId) continue;
    const raw = await store.get(K.planner(s.plannerId));
    if (raw) members.push(JSON.parse(raw));
  }
  return plannerView(p, members);
}

// A new key for this browser. approved: added as a working device; otherwise it waits for the owner.
async function addDevice(store, pid, label, approved) {
  const key = rand(24), keyHash = await sha256(key);
  let dropped = null, status = null;
  const { doc } = await update(store, K.planner(pid), (d) => {
    if (!d.on) throw new HttpError(403, plannerOffMsg);
    const dev = { id: 'd' + rand(6), keyHash, label: devLabel(label), added: today(), at: Date.now() };
    d.devices ||= []; d.pending ||= [];
    if (approved || !d.devices.length) {
      if (d.devices.length >= MAX_DEVICES) throw new HttpError(400, `A planner can be on at most ${MAX_DEVICES} devices. Remove one first.`);
      d.devices.push(dev); status = 'active';
    } else {
      d.pending.push(dev); status = 'pending';
      if (d.pending.length > MAX_PENDING) dropped = d.pending.shift().keyHash;
    }
  });
  await store.set(K.plannerKey(keyHash), pid);
  if (dropped) await store.del(K.plannerKey(dropped));
  return { key, status, doc };
}

async function createPlanner(store, { role, name, lists = [], tpls = [], events = [] }) {
  const pid = 'p' + rand(9);
  const doc = { id: pid, role, name: name || (role === 'owner' ? 'Organiser' : 'Planner'), on: true, created: Date.now(), lists, tpls, events, shared: [], devices: [], pending: [] };
  await store.set(K.planner(pid), JSON.stringify(doc));
  return doc;
}

// ---------- HTTP ----------
function cors(env, req) {
  const allowed = (env.ALLOWED_ORIGIN || '').split(',').map((s) => s.trim()).filter(Boolean);
  const origin = req.headers.get('origin');
  if (!origin || !allowed.includes(origin)) return {};
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-methods': 'GET,POST,PUT,OPTIONS',
    'access-control-allow-headers': 'content-type,x-planner-key',
    'access-control-max-age': '86400',
    vary: 'origin',
  };
}
const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });

async function body(req) {
  const len = Number(req.headers.get('content-length') || 0);
  if (len > 200_000) throw new HttpError(413, 'That’s too much to save at once');
  const raw = await req.text();
  if (raw.length > 200_000) throw new HttpError(413, 'That’s too much to save at once');
  try { const d = raw ? JSON.parse(raw) : {}; if (d && typeof d === 'object') return d; } catch {}
  bad('Bad request');
}

async function routeApi(req, env, store, path) {
  const m = (re) => path.match(re);
  let r;

  // The owner's first-run code. Opening it again adds this browser as another of the owner's devices.
  if (path === '/api/redeem' && req.method === 'POST') {
    const b = await body(req);
    const code = text(b.code, 200, 'Code', true);
    const name = text(b.name, LIMITS.name, 'Your name');
    if (!env.OWNER_SETUP_CODE || code !== env.OWNER_SETUP_CODE) throw new HttpError(410, 'This link isn’t a planner link, or it’s out of date. Ask the organiser for your planner link.');
    let pid;
    if (await store.setnx(K.owner, 'pending')) {
      pid = (await createPlanner(store, { role: 'owner', name })).id;
      await store.set(K.owner, pid);
    } else {
      pid = await store.get(K.owner);
      if (!pid || pid === 'pending') throw new HttpError(409, 'Setup is still finishing. Try again in a moment.');
    }
    const { key, doc } = await addDevice(store, pid, b.device, true);
    doc.thisDevice = doc.devices[doc.devices.length - 1].id;
    return json({ key, status: 'active', planner: await meView(store, doc) });
  }

  // A planner's personal link, opened on a device. The first device works straight away; later ones wait for the owner.
  if (path === '/api/join' && req.method === 'POST') {
    const b = await body(req);
    const code = text(b.code, 200, 'Code', true);
    const pid = await store.get(K.link(await sha256(code)));
    if (!pid) throw new HttpError(410, 'This planner link doesn’t work any more. Ask the organiser for a new one.');
    const { key, status, doc } = await addDevice(store, pid, b.device, false);
    if (status === 'pending') {
      const owner = doc.role === 'owner' ? doc : JSON.parse((await store.get(K.planner(await store.get(K.owner)))) || '{}');
      return json({ key, status, name: doc.name, ownerName: owner.name || 'the organiser' });
    }
    doc.thisDevice = doc.devices[doc.devices.length - 1].id;
    return json({ key, status, planner: plannerView(doc) });
  }

  if (path === '/api/me' && req.method === 'GET') {
    return json(await meView(store, await loadPlanner(req, store)));
  }
  if (path === '/api/me/name' && req.method === 'PUT') {
    const p = await loadPlanner(req, store);
    const name = text((await body(req)).name, LIMITS.name, 'Your name', true);
    const { doc } = await update(store, K.planner(p.id), (d) => { d.name = name; });
    if (p.role !== 'owner') {
      // Keep the organiser's list in step.
      const oid = await store.get(K.owner);
      if (oid) await update(store, K.planner(oid), (o) => { const x = o.shared.find((y) => y.plannerId === p.id); if (x) x.name = name; }).catch(() => {});
    }
    return json(await meView(store, { ...doc, thisDevice: p.thisDevice }));
  }
  if (path === '/api/me/lists' && req.method === 'PUT') {
    const p = await loadPlanner(req, store);
    const lists = vLists((await body(req)).lists);
    const { doc } = await update(store, K.planner(p.id), (d) => { d.lists = lists; });
    return json(await meView(store, { ...doc, thisDevice: p.thisDevice }));
  }
  if (path === '/api/me/tpls' && req.method === 'PUT') {
    const p = await loadPlanner(req, store);
    const tpls = vTpls((await body(req)).tpls);
    const { doc } = await update(store, K.planner(p.id), (d) => { d.tpls = tpls; });
    return json(await meView(store, { ...doc, thisDevice: p.thisDevice }));
  }

  // Owner only: give a family member their own planner, with copies of chosen lists, saved events and events.
  if (path === '/api/invites' && req.method === 'POST') {
    const owner = await loadPlanner(req, store, { owner: true });
    const b = await body(req);
    const name = text(b.name, LIMITS.name, 'Name') || 'Someone';
    const contact = text(b.contact, 100, 'Email or phone');
    const tplIds = Array.isArray(b.tpls) ? b.tpls : [];
    const tpls = owner.tpls.filter((t) => tplIds.includes(t.id));
    const listIds = new Set([...(Array.isArray(b.lists) ? b.lists : []), ...tpls.flatMap((t) => t.lists)]);
    const lists = owner.lists.filter((l) => listIds.has(l.id));
    const evIds = Array.isArray(b.events) ? b.events : [];
    const events = owner.events.filter((e) => evIds.includes(e.id));
    if (owner.shared.length >= LIMITS.shared) bad('Too many planners.');
    const m = await createPlanner(store, { role: 'member', name, lists, tpls, events });
    const link = rand(15), sid = 's' + rand(6);
    await store.set(K.link(await sha256(link)), m.id);
    const { doc } = await update(store, K.planner(owner.id), (d) => {
      d.shared.unshift({ id: sid, plannerId: m.id, name, contact, link, created: today() });
    });
    return json({ code: link, planner: await meView(store, { ...doc, thisDevice: owner.thisDevice }) });
  }

  // Owner only: turn a shared planner off or on, change its contact note, or approve, deny or remove a device (any planner, including the owner's).
  if ((r = m(/^\/api\/shared\/([A-Za-z0-9_-]+)$/)) && req.method === 'POST') {
    const owner = await loadPlanner(req, store, { owner: true });
    const { action, contact } = await body(req);
    const s = owner.shared.find((x) => x.id === r[1] && x.plannerId);
    if (!s) throw new HttpError(404, 'Not found');
    if (action === 'off' || action === 'on') await update(store, K.planner(s.plannerId), (d) => { d.on = action === 'on'; });
    else if (action === 'contact') {
      const c = text(contact, 100, 'Email or phone');
      await update(store, K.planner(owner.id), (d) => { const x = d.shared.find((y) => y.id === s.id); if (x) x.contact = c; });
    } else bad('That can’t be done');
    const fresh = JSON.parse(await store.get(K.planner(owner.id)));
    return json(await meView(store, { ...fresh, thisDevice: owner.thisDevice }));
  }
  if (path === '/api/devices' && req.method === 'POST') {
    const owner = await loadPlanner(req, store, { owner: true });
    const { pid, did, action } = await body(req);
    if (pid !== owner.id && !owner.shared.some((s) => s.plannerId === pid)) throw new HttpError(404, 'Not found');
    if (pid === owner.id && did === owner.thisDevice && action === 'remove') bad('You can’t remove the device you’re using.');
    let gone = null;
    await update(store, K.planner(pid), (d) => {
      const pi = d.pending.findIndex((x) => x.id === did), di = d.devices.findIndex((x) => x.id === did);
      if (action === 'approve' && pi >= 0) {
        if (d.devices.length >= MAX_DEVICES) throw new HttpError(400, `A planner can be on at most ${MAX_DEVICES} devices. Remove one first.`);
        d.devices.push({ ...d.pending.splice(pi, 1)[0], added: today() });
      } else if (action === 'deny' && pi >= 0) gone = d.pending.splice(pi, 1)[0].keyHash;
      else if (action === 'remove' && di >= 0) gone = d.devices.splice(di, 1)[0].keyHash;
      else throw new HttpError(404, 'That device has already been dealt with.');
    });
    if (gone) await store.del(K.plannerKey(gone));
    const fresh = JSON.parse(await store.get(K.planner(owner.id)));
    return json(await meView(store, { ...fresh, thisDevice: owner.thisDevice }));
  }

  // Create an event (needs an active planner).
  if (path === '/api/events' && req.method === 'POST') {
    const p = await loadPlanner(req, store);
    const b = await body(req);
    const households = (Array.isArray(b.households) ? b.households : []).map(vHousehold).filter((h) => h.people.length);
    if (households.length > LIMITS.households) bad('Too many households');
    const doc = {
      id: rand(9), v: 1, created: Date.now(), by: p.id,
      event: vEvent(b.event), icon: vIcon(b.icon || 'potluck'), cats: vCats(b.cats),
      lists: (Array.isArray(b.lists) ? b.lists : []).filter((x) => typeof x === 'string' && ID_RE.test(x)).slice(0, 20),
      households, dishes: [], origGuests: JSON.parse(JSON.stringify(households)),
      gname: text(b.gname, LIMITS.title, 'Guest list name'),
      history: [{ t: Date.now(), who: text(b.who, LIMITS.name, 'Name') || p.name, text: 'set up the event' }],
      lock: !!b.lock, pin: b.lock ? vPin(b.pin) : '', co: [],
    };
    if (!(await store.cas(K.event(doc.id), null, JSON.stringify(doc), eventTtl(doc)))) throw new HttpError(409, 'Please try again');
    await update(store, K.planner(p.id), (d) => {
      d.events = [{ id: doc.id, title: doc.event.title, date: doc.event.date, gname: doc.gname || '' }, ...d.events].slice(0, LIMITS.events);
    }).catch(() => {});
    return json(eventView(doc, p), 201);
  }
  // A planner opened this event: keep it in their "Your events" on all their devices (co-planning).
  if ((r = m(/^\/api\/me\/events\/([A-Za-z0-9_-]+)$/)) && req.method === 'PUT') {
    const p = await loadPlanner(req, store);
    const raw = await store.get(K.event(r[1]));
    if (!raw) throw new HttpError(404, 'Not found');
    const ev = JSON.parse(raw);
    const { doc } = await update(store, K.planner(p.id), (d) => {
      if (!d.events.some((x) => x.id === ev.id)) d.events = [{ id: ev.id, title: ev.event.title, date: ev.event.date, gname: ev.gname || '' }, ...d.events].slice(0, LIMITS.events);
    });
    if (ev.by !== p.id) await update(store, K.event(ev.id), (d) => {
      d.planners ||= [];
      if (!d.planners.includes(p.id)) d.planners = [...d.planners, p.id].slice(-50);
    }, eventTtl).catch(() => {});
    return json(await meView(store, { ...doc, thisDevice: p.thisDevice }));
  }
  if ((r = m(/^\/api\/events\/([A-Za-z0-9_-]+)$/)) && req.method === 'GET') {
    const raw = await store.get(K.event(r[1]));
    if (!raw) throw new HttpError(404, 'We couldn’t find that event. The link may be incomplete, or the event has ended and been tidied away.');
    const p = await optPlanner(req, store);
    return json(eventView(JSON.parse(raw), p));
  }
  if ((r = m(/^\/api\/events\/([A-Za-z0-9_-]+)\/ops$/)) && req.method === 'POST') {
    const b = await body(req);
    const who = text(b.who, LIMITS.name, 'Name') || 'Someone';
    const line = text(b.text, LIMITS.history, 'Summary');
    let before;
    const p = await optPlanner(req, store);
    const { doc } = await update(store, K.event(r[1]), (d) => {
      before = { title: d.event.title, date: d.event.date, gname: d.gname || '' };
      const acc = eventAccess(d, p), ops = Array.isArray(b.ops) ? b.ops : [];
      if (!acc.edit && ops.some((o) => o?.op === 'event.set' || o?.op === 'household.order')) throw new HttpError(403, ONLY_PLANNERS);
      if (!acc.creator && !acc.co && ops.some((o) => o?.op === 'event.reset')) throw new HttpError(403, 'Only the event’s organiser or a co-planner can reset the event.');
      if (!acc.creator && ops.some((o) => o?.op === 'event.access' || o?.op === 'co.remove')) throw new HttpError(403, 'Only the planner who made this event can change who edits it.');
      applyOps(d, b.ops);
      d.v = (d.v || 0) + 1;
      if (line) d.history = [...d.history, { t: Date.now(), who, text: line }].slice(-200);
    }, eventTtl);
    if (doc.event.title !== before.title || doc.event.date !== before.date || (doc.gname || '') !== before.gname) {
      for (const pid of new Set([doc.by, ...(doc.planners || [])].filter(Boolean))) {
        await update(store, K.planner(pid), (p) => {
          const e = p.events.find((x) => x.id === doc.id);
          if (e) Object.assign(e, { title: doc.event.title, date: doc.event.date, gname: doc.gname || '' });
        }).catch(() => {});
      }
    }
    return json(eventView(doc, p));
  }
  // A planner becomes a co-planner of a locked event with the PIN its creator gave them.
  if ((r = m(/^\/api\/events\/([A-Za-z0-9_-]+)\/coplan$/)) && req.method === 'POST') {
    const p = await loadPlanner(req, store);
    const b = await body(req);
    const pin = typeof b.pin === 'string' ? b.pin.trim() : '';
    const { doc, result } = await update(store, K.event(r[1]), (d) => {
      if (eventAccess(d, p).creator || eventAccess(d, p).co) return 'ok';
      if (!d.lock || !d.pin) throw new HttpError(409, 'This event doesn’t have co-planners turned on.');
      const t = d.pinTry || { n: 0, until: 0 };
      if (t.until > Date.now()) throw new HttpError(429, 'Too many wrong PINs. Try again in 15 minutes.');
      if (pin !== d.pin) {
        t.n += 1; if (t.n >= 5) { t.n = 0; t.until = Date.now() + 15 * 60e3; }
        d.pinTry = t; return 'wrong';
      }
      d.pinTry = { n: 0, until: 0 };
      d.co = [...(d.co || []), { id: p.id, name: p.name }].slice(-20);
      d.planners = [...new Set([...(d.planners || []), p.id])].slice(-50);
      d.history = [...d.history, { t: Date.now(), who: p.name, text: 'became a co-planner' }].slice(-200);
      return 'ok';
    }, eventTtl);
    if (result === 'wrong') throw new HttpError(403, 'That PIN isn’t right.');
    await update(store, K.planner(p.id), (d) => {
      if (!d.events.some((x) => x.id === doc.id)) d.events = [{ id: doc.id, title: doc.event.title, date: doc.event.date, gname: doc.gname || '' }, ...d.events].slice(0, LIMITS.events);
    }).catch(() => {});
    return json(eventView(doc, p));
  }
  throw new HttpError(404, 'Not found');
}

// Event links get a proper WhatsApp preview: the event's name, date and place.
async function withPreview(res, store, eid) {
  if (typeof HTMLRewriter === 'undefined' || !eid || !ID_RE.test(eid)) return res;
  const raw = await store.get(K.event(eid)).catch(() => null);
  if (!raw) return res;
  const doc = JSON.parse(raw);
  const going = doc.households.flatMap((h) => h.people).filter((p) => p.status === 'going').length;
  const when = doc.event.date ? new Date(doc.event.date + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }) : '';
  const desc = [when, doc.event.place, `${going} going`, 'Tap to RSVP and say what you’re bringing'].filter(Boolean).join(' · ');
  const set = (content) => ({ element(el) { el.setAttribute('content', content); } });
  return new HTMLRewriter()
    .on('title', { element(el) { el.setInnerContent(doc.event.title); } })
    .on('meta[property="og:title"]', set(doc.event.title))
    .on('meta[property="og:description"]', set(desc))
    .on('meta[name="description"]', set(desc))
    .transform(res);
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const headers = cors(env, req);
    if (url.pathname.startsWith('/api/')) {
      if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers });
      try {
        const res = await routeApi(req, env, makeStore(env), url.pathname);
        for (const [k, v] of Object.entries(headers)) res.headers.set(k, v);
        return res;
      } catch (e) {
        const status = e instanceof HttpError ? e.status : 500;
        if (status === 500) console.error(e);
        return json({ error: status === 500 ? 'Something went wrong on the server. Please try again.' : e.message, ...(status === 500 ? {} : e.extra) }, status, headers);
      }
    }
    if (!env.ASSETS) return new Response('Not found', { status: 404 });
    const res = await env.ASSETS.fetch(req);
    const isPage = url.pathname === '/' || url.pathname.endsWith('/index.html');
    return isPage && url.searchParams.get('e') ? withPreview(res, makeStore(env), url.searchParams.get('e')) : res;
  },
};
