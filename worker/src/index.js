// GitTogether gatekeeper: a Cloudflare Worker that sits between the web page and the Upstash database.
// The page never sees the database key. Every request is checked here:
//  - only the owner's planner can create setup links, and each setup link works once;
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
  constructor(status, message) { super(message); this.status = status; }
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
        if (!doc.cats.some((c) => c.id === d.cat)) bad('That food category no longer exists');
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
        if (!doc.cats.some((c) => c.id === m.cat)) bad('That food category no longer exists');
        Object.assign(d, { cat: m.cat, title: m.title, desc: m.desc, by: m.by });
        break;
      }
      case 'dish.remove':
        doc.dishes = doc.dishes.filter((x) => x.id !== o.id);
        break;
      case 'event.set': {
        if (o.fields) doc.event = vEvent({ ...doc.event, ...o.fields });
        if (o.icon) doc.icon = vIcon(o.icon);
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

const MOVE_TTL = DAY;

// ---------- planners ----------
const K = {
  owner: 'pl:owner',
  plannerKey: (hash) => `pl:pk:${hash}`,
  planner: (pid) => `pl:p:${pid}`,
  invite: (hash) => `pl:inv:${hash}`,
  move: (hash) => `pl:mv:${hash}`,
  event: (eid) => `pl:e:${eid}`,
};

async function loadPlanner(req, store, { owner = false } = {}) {
  const key = req.headers.get('x-planner-key');
  if (!key) throw new HttpError(401, 'You need a planner for this. Ask the organiser for a setup link.');
  const hash = await sha256(key);
  const pid = await store.get(K.plannerKey(hash));
  const raw = pid && (await store.get(K.planner(pid)));
  const p = raw && JSON.parse(raw);
  // keyHash is the one browser that currently holds this planner; any older copy is refused.
  if (!p || (p.keyHash && p.keyHash !== hash)) throw new HttpError(401, 'This planner isn’t recognised here any more. It may have been moved to another phone or app.');
  if (!p.on) throw new HttpError(403, 'This planner has been turned off. Ask the organiser if you need it back.');
  if (owner && p.role !== 'owner') throw new HttpError(403, 'Only the organiser can do that.');
  return p;
}
function plannerView(p) {
  const v = { id: p.id, name: p.name, role: p.role, lists: p.lists, tpls: p.tpls, events: p.events };
  if (p.role === 'owner') v.shared = p.shared.map(({ codeHash, ...s }) => s);
  return v;
}

async function createPlanner(store, { role, name, lists = [], tpls = [], events = [] }) {
  const pid = 'p' + rand(9);
  const key = rand(24);
  const keyHash = await sha256(key);
  const doc = { id: pid, role, name: name || (role === 'owner' ? 'Organiser' : 'Planner'), on: true, created: Date.now(), lists, tpls, events, shared: [], keyHash };
  await store.set(K.planner(pid), JSON.stringify(doc));
  await store.set(K.plannerKey(keyHash), pid);
  return { key, doc };
}

// Give planner pid a fresh key for this browser; every other copy stops working.
async function rekey(store, pid, check = () => true) {
  const key = rand(24), keyHash = await sha256(key);
  let old = null;
  const { doc, result: ok } = await update(store, K.planner(pid), (d) => {
    if (!check(d)) return false;
    old = d.keyHash; d.keyHash = keyHash; delete d.moveHash; return true;
  });
  if (!ok) return null;
  await store.set(K.plannerKey(keyHash), pid);
  if (old) await store.del(K.plannerKey(old));
  return { key, doc };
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

  // Set up a planner from a one-time setup link (or the owner's first-run code).
  if (path === '/api/redeem' && req.method === 'POST') {
    const b = await body(req);
    const code = text(b.code, 200, 'Code', true);
    const name = text(b.name, LIMITS.name, 'Your name');
    if (env.OWNER_SETUP_CODE && code === env.OWNER_SETUP_CODE) {
      if (!(await store.setnx(K.owner, 'pending'))) {
        // Already set up: recover the owner planner into this browser (lost phone, cleared data, new app).
        const pid = await store.get(K.owner);
        if (!pid || pid === 'pending') throw new HttpError(409, 'Setup is still finishing. Try again in a moment.');
        const r = await rekey(store, pid);
        return json({ key: r.key, planner: plannerView(r.doc), recovered: true });
      }
      const { key, doc } = await createPlanner(store, { role: 'owner', name });
      await store.set(K.owner, doc.id);
      return json({ key, planner: plannerView(doc) });
    }
    const raw = await store.getdel(K.invite(await sha256(code)));
    if (!raw) throw new HttpError(410, 'This setup link has already been used or has been cancelled. Ask the organiser for a new one.');
    const inv = JSON.parse(raw);
    const { key, doc } = await createPlanner(store, { role: 'member', name: name || inv.name, lists: inv.lists, tpls: inv.tpls, events: inv.events || [] });
    await update(store, K.planner(inv.ownerId), (o) => {
      const s = o.shared.find((x) => x.id === inv.sid);
      if (s) Object.assign(s, { status: 'active', plannerId: doc.id, codeHash: undefined, joined: today(), name: doc.name });
    }).catch(() => {});
    return json({ key, planner: plannerView(doc) });
  }

  // Move this planner to another phone or app: a one-time link, valid for a day.
  // Opening it there gives that browser a new key and switches this one off.
  if (path === '/api/me/move' && req.method === 'POST') {
    const p = await loadPlanner(req, store);
    const code = rand(15), hash = await sha256(code);
    const oldHash = await sha256(req.headers.get('x-planner-key'));
    // Only one move link at a time: a new one cancels any earlier one that hasn't been used.
    const { result: prev } = await update(store, K.planner(p.id), (d) => { const was = d.moveHash; d.moveHash = hash; return was; });
    if (prev) await store.del(K.move(prev));
    await store.set(K.move(hash), JSON.stringify({ pid: p.id, oldHash }), MOVE_TTL);
    return json({ code });
  }
  if (path === '/api/move' && req.method === 'POST') {
    const code = text((await body(req)).code, 200, 'Code', true);
    const hash = await sha256(code);
    const used = 'This move link has already been used, replaced by a newer one, or has expired. Make a new one on the phone or app that has your planner.';
    const raw = await store.getdel(K.move(hash));
    if (!raw) throw new HttpError(410, used);
    const mv = JSON.parse(raw);
    if (!(await store.get(K.planner(mv.pid)))) throw new HttpError(410, 'That planner no longer exists.');
    let off = false;
    const r = await rekey(store, mv.pid, (d) => { if (d.moveHash !== hash) return false; if (!d.on) { off = true; return false; } return true; });
    if (off) throw new HttpError(403, 'This planner has been turned off. Ask the organiser if you need it back.');
    if (!r) throw new HttpError(410, used);
    if (mv.oldHash) await store.del(K.plannerKey(mv.oldHash));  // planners made before keyHash existed
    return json({ key: r.key, planner: plannerView(r.doc) });
  }

  if (path === '/api/me' && req.method === 'GET') {
    return json(plannerView(await loadPlanner(req, store)));
  }
  if (path === '/api/me/lists' && req.method === 'PUT') {
    const p = await loadPlanner(req, store);
    const lists = vLists((await body(req)).lists);
    const { doc } = await update(store, K.planner(p.id), (d) => { d.lists = lists; });
    return json(plannerView(doc));
  }
  if (path === '/api/me/tpls' && req.method === 'PUT') {
    const p = await loadPlanner(req, store);
    const tpls = vTpls((await body(req)).tpls);
    const { doc } = await update(store, K.planner(p.id), (d) => { d.tpls = tpls; });
    return json(plannerView(doc));
  }

  // Owner only: create a one-time setup link for a family member, with copies of chosen lists and saved events.
  if (path === '/api/invites' && req.method === 'POST') {
    const owner = await loadPlanner(req, store, { owner: true });
    const b = await body(req);
    const name = text(b.name, LIMITS.name, 'Name');
    const tplIds = Array.isArray(b.tpls) ? b.tpls : [];
    const tpls = owner.tpls.filter((t) => tplIds.includes(t.id));
    const listIds = new Set([...(Array.isArray(b.lists) ? b.lists : []), ...tpls.flatMap((t) => t.lists)]);
    const lists = owner.lists.filter((l) => listIds.has(l.id));
    const evIds = Array.isArray(b.events) ? b.events : [];
    const events = owner.events.filter((e) => evIds.includes(e.id));
    if (owner.shared.length >= LIMITS.shared) bad('Too many setup links. Cancel some unused ones first.');
    const code = rand(15), sid = 's' + rand(6), codeHash = await sha256(code);
    await store.set(K.invite(codeHash), JSON.stringify({ sid, ownerId: owner.id, name, lists, tpls, events, created: Date.now() }), 30 * DAY);
    const { doc } = await update(store, K.planner(owner.id), (d) => {
      d.shared.unshift({ id: sid, name: name || 'Someone', created: today(), status: 'invited', codeHash });
    });
    return json({ code, planner: plannerView(doc) });
  }
  if ((r = m(/^\/api\/shared\/([A-Za-z0-9_-]+)$/)) && req.method === 'POST') {
    const owner = await loadPlanner(req, store, { owner: true });
    const { action } = await body(req);
    const s = owner.shared.find((x) => x.id === r[1]);
    if (!s) throw new HttpError(404, 'Not found');
    if (action === 'cancel' && s.status === 'invited') {
      if (s.codeHash) await store.del(K.invite(s.codeHash));
    } else if ((action === 'off' || action === 'on') && s.plannerId) {
      await update(store, K.planner(s.plannerId), (d) => { d.on = action === 'on'; });
    } else bad('That can’t be done');
    const status = action === 'cancel' ? 'cancelled' : action === 'on' ? 'active' : 'off';
    const { doc } = await update(store, K.planner(owner.id), (d) => {
      const x = d.shared.find((y) => y.id === s.id);
      if (x) { x.status = status; if (status === 'cancelled') delete x.codeHash; }
    });
    return json(plannerView(doc));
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
      households, dishes: [],
      history: [{ t: Date.now(), who: text(b.who, LIMITS.name, 'Name') || p.name, text: 'set up the event' }],
    };
    if (!(await store.cas(K.event(doc.id), null, JSON.stringify(doc), eventTtl(doc)))) throw new HttpError(409, 'Please try again');
    await update(store, K.planner(p.id), (d) => {
      d.events = [{ id: doc.id, title: doc.event.title, date: doc.event.date }, ...d.events].slice(0, LIMITS.events);
    }).catch(() => {});
    return json(doc, 201);
  }
  if ((r = m(/^\/api\/events\/([A-Za-z0-9_-]+)$/)) && req.method === 'GET') {
    const raw = await store.get(K.event(r[1]));
    if (!raw) throw new HttpError(404, 'We couldn’t find that event. The link may be incomplete, or the event has ended and been tidied away.');
    return new Response(raw, { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
  }
  if ((r = m(/^\/api\/events\/([A-Za-z0-9_-]+)\/ops$/)) && req.method === 'POST') {
    const b = await body(req);
    const who = text(b.who, LIMITS.name, 'Name') || 'Someone';
    const line = text(b.text, LIMITS.history, 'Summary');
    let before;
    const { doc } = await update(store, K.event(r[1]), (d) => {
      before = { title: d.event.title, date: d.event.date };
      applyOps(d, b.ops);
      d.v = (d.v || 0) + 1;
      if (line) d.history = [...d.history, { t: Date.now(), who, text: line }].slice(-200);
    }, eventTtl);
    if (doc.by && (doc.event.title !== before.title || doc.event.date !== before.date)) {
      await update(store, K.planner(doc.by), (p) => {
        const e = p.events.find((x) => x.id === doc.id);
        if (e) Object.assign(e, { title: doc.event.title, date: doc.event.date });
      }).catch(() => {});
    }
    return json(doc);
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
        return json({ error: status === 500 ? 'Something went wrong on the server. Please try again.' : e.message }, status, headers);
      }
    }
    if (!env.ASSETS) return new Response('Not found', { status: 404 });
    const res = await env.ASSETS.fetch(req);
    const isPage = url.pathname === '/' || url.pathname.endsWith('/index.html');
    return isPage && url.searchParams.get('e') ? withPreview(res, makeStore(env), url.searchParams.get('e')) : res;
  },
};
