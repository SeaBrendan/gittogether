// Run: node --test test/   (from gittogether/worker). Uses the in-memory store, no network.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';

const env = { UPSTASH_URL: 'memory', OWNER_SETUP_CODE: 'owner-first-run-code', ALLOWED_ORIGIN: 'https://family.github.io' };

async function call(method, path, body, key, origin) {
  const headers = { 'content-type': 'application/json' };
  if (key) headers['x-planner-key'] = key;
  if (origin) headers.origin = origin;
  const res = await worker.fetch(new Request('https://potluck.test' + path, { method, headers, body: body ? JSON.stringify(body) : undefined }), env);
  const data = res.status === 204 ? null : await res.json();
  return { status: res.status, data, headers: res.headers };
}
const person = (id, name, status = 'going', kid = false) => ({ id, name, status, kid });
const CATS = [{ name: 'Mains', target: 2 }, { name: 'Desserts', target: 1 }];

beforeEach(() => { globalThis.__potluckMemory = new Map(); });

async function owner() {
  const r = await call('POST', '/api/redeem', { code: 'owner-first-run-code', name: 'Brendan' });
  assert.equal(r.status, 200);
  return r.data.key;
}

const join = (code, device = 'iPhone · Safari') => call('POST', '/api/join', { code, device });
async function approve(ownerKey, pid, did) { return call('POST', '/api/devices', { pid, did, action: 'approve' }, ownerKey); }

test('owner code: first run makes the owner; opening it again adds another owner device', async () => {
  const key = await owner();
  const me = await call('GET', '/api/me', null, key);
  assert.equal(me.data.role, 'owner');
  assert.equal(me.data.name, 'Brendan');
  await call('PUT', '/api/me/lists', { lists: [{ id: 'l1', name: 'Family', households: [[{ name: 'Brendan' }]] }] }, key);
  const ipad = await call('POST', '/api/redeem', { code: 'owner-first-run-code', name: 'Someone else', device: 'iPad · Safari' });
  assert.equal(ipad.status, 200);
  assert.equal(ipad.data.planner.name, 'Brendan');
  assert.equal(ipad.data.planner.lists[0].name, 'Family');
  assert.equal(ipad.data.planner.devices.length, 2);
  assert.equal((await call('GET', '/api/me', null, key)).status, 200, 'phone still works');
  assert.equal((await call('GET', '/api/me', null, ipad.data.key)).status, 200, 'iPad works too');
  assert.equal((await call('POST', '/api/redeem', { code: 'wrong-code' })).status, 410);
});

test('personal planner link: first device works, later devices wait for the owner', async () => {
  const ok = await owner();
  const lists = [{ id: 'l1', name: 'My family', households: [[{ name: 'Brendan' }, { name: 'Liam', kid: true }], [{ name: 'Siobhan' }]] },
    { id: 'l2', name: 'Work friends', households: [[{ name: 'Pat' }]] }];
  assert.equal((await call('PUT', '/api/me/lists', { lists }, ok)).status, 200);
  const tpls = [{ id: 't1', name: 'Christmas Eve', icon: 'christmas', event: { title: 'Christmas Eve potluck', time: '17:00', place: 'Home' }, cats: CATS, lists: ['l1'] }];
  assert.equal((await call('PUT', '/api/me/tpls', { tpls }, ok)).status, 200);

  const inv = await call('POST', '/api/invites', { name: 'Aunt Mary', contact: 'mary@example.com', lists: [], tpls: ['t1'] }, ok);
  assert.equal(inv.status, 200);
  const sh = inv.data.planner.shared[0];
  assert.equal(sh.name, 'Aunt Mary'); assert.equal(sh.contact, 'mary@example.com'); assert.equal(sh.link, inv.data.code);
  assert.equal(sh.devices.length, 0);

  const first = await join(inv.data.code);
  assert.equal(first.status, 200);
  assert.equal(first.data.status, 'active');
  const mary = first.data.key;
  assert.equal(first.data.planner.role, 'member');
  assert.deepEqual(first.data.planner.lists.map((l) => l.id), ['l1'], 'saved event brings its guest list; unselected list not copied');
  assert.equal(first.data.planner.tpls[0].name, 'Christmas Eve');
  assert.ok(!JSON.stringify(first.data).includes('keyHash'), 'never expose key hashes');

  // A second device (or a forwarded link) waits for approval.
  const second = await join(inv.data.code, 'iPad · Safari');
  assert.equal(second.data.status, 'pending');
  assert.equal(second.data.ownerName, 'Brendan');
  const wait = await call('GET', '/api/me', null, second.data.key);
  assert.equal(wait.status, 403); assert.equal(wait.data.pending, true);
  assert.equal((await call('POST', '/api/events', { event: { title: 'x' }, cats: CATS }, second.data.key)).status, 403);

  const ownerMe = (await call('GET', '/api/me', null, ok)).data;
  const req = ownerMe.shared[0].pending[0];
  assert.equal(req.label, 'iPad · Safari');
  assert.equal((await call('POST', '/api/devices', { pid: ownerMe.shared[0].plannerId, did: req.id, action: 'approve' }, mary)).status, 403, 'members cannot approve');
  const ap = await approve(ok, ownerMe.shared[0].plannerId, req.id);
  assert.equal(ap.status, 200);
  assert.equal(ap.data.shared[0].devices.length, 2);
  assert.equal((await call('GET', '/api/me', null, second.data.key)).status, 200, 'approved device works');

  // Deny and remove.
  const third = await join(inv.data.code, 'Android · Chrome');
  const den = await call('POST', '/api/devices', { pid: ownerMe.shared[0].plannerId, did: (await call('GET', '/api/me', null, ok)).data.shared[0].pending[0].id, action: 'deny' }, ok);
  assert.equal(den.status, 200);
  assert.equal((await call('GET', '/api/me', null, third.data.key)).status, 401, 'denied device is out');
  const ipadId = den.data.shared[0].devices[1].id;
  await call('POST', '/api/devices', { pid: ownerMe.shared[0].plannerId, did: ipadId, action: 'remove' }, ok);
  assert.equal((await call('GET', '/api/me', null, second.data.key)).status, 401, 'removed device is out');
  assert.equal((await call('GET', '/api/me', null, mary)).status, 200, 'other devices keep working');

  assert.equal((await call('POST', '/api/invites', { name: 'X' }, mary)).status, 403, 'members cannot share planners');
  // Copies: Mary editing her list does not change the owner's.
  await call('PUT', '/api/me/lists', { lists: [{ id: 'l1', name: 'Mary’s family', households: [[{ name: 'Mary' }]] }] }, mary);
  assert.equal((await call('GET', '/api/me', null, ok)).data.lists[0].name, 'My family');
  assert.equal((await join('nonsense')).status, 410);
});

test('owner approves their own new device from an existing one; cannot remove the device in use', async () => {
  const ok = await owner();
  const me = (await call('GET', '/api/me', null, ok)).data;
  assert.equal((await call('POST', '/api/devices', { pid: me.id, did: me.thisDevice, action: 'remove' }, ok)).status, 400);
});

test('owner can turn a planner off and on; pending requests are capped', async () => {
  const ok = await owner();
  const inv = await call('POST', '/api/invites', { name: 'Dara' }, ok);
  const dara = (await join(inv.data.code)).data.key;
  const sid = inv.data.planner.shared[0].id;
  assert.equal((await call('POST', `/api/shared/${sid}`, { action: 'off' }, ok)).data.shared[0].on, false);
  assert.equal((await call('POST', '/api/events', { event: { title: 'Party' }, cats: CATS }, dara)).status, 403);
  assert.equal((await join(inv.data.code)).status, 403, 'a turned-off planner takes no new devices');
  await call('POST', `/api/shared/${sid}`, { action: 'on' }, ok);
  assert.equal((await call('POST', '/api/events', { event: { title: 'Party' }, cats: CATS }, dara)).status, 201);
  for (let i = 0; i < 8; i++) await join(inv.data.code, 'Spam ' + i);
  assert.equal((await call('GET', '/api/me', null, ok)).data.shared[0].pending.length, 5);
  const c = await call('POST', `/api/shared/${sid}`, { action: 'contact', contact: '+1 555 0100' }, ok);
  assert.equal(c.data.shared[0].contact, '+1 555 0100');
});

test('planners from before devices existed keep working and become a first device', async () => {
  const ok = await owner();
  const pid = globalThis.__potluckMemory.get('pl:owner');
  const d = JSON.parse(globalThis.__potluckMemory.get('pl:p:' + pid));
  d.keyHash = d.devices[0].keyHash; delete d.devices; delete d.pending;
  globalThis.__potluckMemory.set('pl:p:' + pid, JSON.stringify(d));
  const me = await call('GET', '/api/me', null, ok);
  assert.equal(me.status, 200);
  assert.equal(me.data.devices.length, 1);
});

test('creating events needs a planner; anyone with the link can view and RSVP', async () => {
  assert.equal((await call('POST', '/api/events', { event: { title: 'x' }, cats: CATS })).status, 401);
  const ok = await owner();
  const ev = await call('POST', '/api/events', {
    event: { title: 'Christmas Eve potluck', date: '2026-12-24', time: '17:00', place: '14 Harbour Rd', host: 'Brendan' },
    icon: 'christmas', cats: CATS,
    households: [{ id: 'h1', note: '', people: [person('p1', 'Brendan')] }, { id: 'h2', note: '', people: [person('p2', 'Dara', 'pending')] }],
  }, ok);
  assert.equal(ev.status, 201);
  const eid = ev.data.id;
  assert.equal((await call('GET', '/api/me', null, ok)).data.events[0].id, eid);

  // A guest with no planner replies for Dara's household and adds a dish.
  const desserts = ev.data.cats.find((c) => c.name === 'Desserts').id;
  const r = await call('POST', `/api/events/${eid}/ops`, {
    who: 'Dara', text: 'Dara is going',
    ops: [{ op: 'person.set', hid: 'h2', pid: 'p2', fields: { status: 'going' } },
      { op: 'person.add', hid: 'h2', person: person('p3', 'Sam', 'going', true) },
      { op: 'dish.add', dish: { id: 'd1', hid: 'h2', cat: desserts, title: 'Trifle', desc: '', by: 'Dara' } }],
  });
  assert.equal(r.status, 200);
  const h2 = r.data.households.find((h) => h.id === 'h2');
  assert.deepEqual(h2.people.map((p) => [p.name, p.status, p.kid]), [['Dara', 'going', false], ['Sam', 'going', true]]);
  assert.equal(r.data.dishes[0].title, 'Trifle');
  assert.equal(r.data.history.at(-1).text, 'Dara is going');
  assert.equal(r.data.v, 2);
});

test('simultaneous edits to the same household are merged, not overwritten', async () => {
  const ok = await owner();
  const ev = await call('POST', '/api/events', {
    event: { title: 'BBQ' }, cats: CATS,
    households: [{ id: 'h1', note: '', people: [person('p1', 'Aoife'), person('p2', 'Liam', 'pending', true)] }],
  }, ok);
  const eid = ev.data.id, mains = ev.data.cats[0].id;
  const a = call('POST', `/api/events/${eid}/ops`, { who: 'Aoife', ops: [{ op: 'person.set', hid: 'h1', pid: 'p2', fields: { status: 'going' } }] });
  const b = call('POST', `/api/events/${eid}/ops`, { who: 'Nana', ops: [{ op: 'person.add', hid: 'h1', person: person('p3', 'Nana Rose', 'maybe') }] });
  const c = call('POST', `/api/events/${eid}/ops`, { who: 'Brendan', ops: [{ op: 'dish.add', dish: { id: 'd1', hid: 'h1', cat: mains, title: 'Burgers', desc: '', by: 'Brendan' } }] });
  await Promise.all([a, b, c]);
  const doc = (await call('GET', `/api/events/${eid}`)).data;
  const h1 = doc.households[0];
  assert.equal(h1.people.find((p) => p.id === 'p2').status, 'going');
  assert.ok(h1.people.some((p) => p.name === 'Nana Rose'));
  assert.equal(doc.dishes.length, 1);
  assert.equal(doc.v, 4);
});

test('validation and guards', async () => {
  const ok = await owner();
  const ev = await call('POST', '/api/events', { event: { title: 'Party' }, cats: CATS, households: [{ id: 'h1', note: '', people: [person('p1', 'A')] }] }, ok);
  const eid = ev.data.id, desserts = ev.data.cats[1];
  const send = (ops) => call('POST', `/api/events/${eid}/ops`, { ops });
  assert.equal((await send([{ op: 'person.set', hid: 'h1', pid: 'p1', fields: { status: 'perhaps' } }])).status, 400);
  assert.equal((await send([{ op: 'household.add', household: { id: 'h2', people: [person('p9', '')] } }])).status, 400);
  assert.equal((await send([{ op: 'nope' }])).status, 400);
  assert.equal((await send([])).status, 400);
  assert.equal((await call('POST', '/api/events', { event: { title: '' }, cats: CATS }, ok)).status, 400);
  assert.equal((await call('POST', '/api/events', { event: { title: 'X', date: '24/12' }, cats: CATS }, ok)).status, 400);

  // Can't remove a category that already has dishes.
  await send([{ op: 'dish.add', dish: { id: 'd1', hid: 'h1', cat: desserts.id, title: 'Pie', desc: '', by: 'A' } }]);
  const rm = await send([{ op: 'event.set', cats: [ev.data.cats[0]] }]);
  assert.equal(rm.status, 409);
  assert.match(rm.data.error, /Desserts already has 1 dish/);

  // Removing everyone from an RSVP removes it and its dishes.
  const gone = await send([{ op: 'person.remove', hid: 'h1', pid: 'p1' }]);
  assert.equal(gone.data.households.length, 0);
  assert.equal(gone.data.dishes.length, 0);

  assert.equal((await call('GET', '/api/events/doesnotexist')).status, 404);
  assert.equal((await call('GET', '/api/me')).status, 401);
  assert.equal((await call('GET', '/api/me', null, 'made-up-key')).status, 401);
});

test('event edits update the creator’s event list; CORS only for the allowed origin', async () => {
  const ok = await owner();
  const ev = await call('POST', '/api/events', { event: { title: 'Lunch', date: '2027-01-02' }, cats: CATS }, ok);
  await call('POST', `/api/events/${ev.data.id}/ops`, { ops: [{ op: 'event.set', fields: { title: 'Long lunch', date: '2027-01-03' }, icon: 'dinner' }] });
  const me = await call('GET', '/api/me', null, ok);
  assert.deepEqual(me.data.events[0], { id: ev.data.id, title: 'Long lunch', date: '2027-01-03', gname: '' });
  // The event's guest list name is kept on the event and in the planner's event list.
  await call('POST', `/api/events/${ev.data.id}/ops`, { ops: [{ op: 'event.set', gname: 'Lunch crowd' }] });
  assert.equal((await call('GET', `/api/events/${ev.data.id}`)).data.gname, 'Lunch crowd');
  assert.equal((await call('GET', '/api/me', null, ok)).data.events[0].gname, 'Lunch crowd');
  const ev2 = await call('POST', '/api/events', { event: { title: 'Tea' }, cats: CATS, gname: 'Family' }, ok);
  assert.equal(ev2.data.gname, 'Family');

  const allowed = await call('GET', `/api/events/${ev.data.id}`, null, null, 'https://family.github.io');
  assert.equal(allowed.headers.get('access-control-allow-origin'), 'https://family.github.io');
  const other = await call('GET', `/api/events/${ev.data.id}`, null, null, 'https://evil.example');
  assert.equal(other.headers.get('access-control-allow-origin'), null);
});

test('planner links can include chosen past events in the new planner’s event list', async () => {
  const ok = await owner();
  const a = await call('POST', '/api/events', { event: { title: 'Summer BBQ', date: '2026-07-04' }, cats: CATS }, ok);
  const b = await call('POST', '/api/events', { event: { title: 'Christmas Eve', date: '2026-12-24' }, cats: CATS }, ok);
  assert.equal(a.status, 201);
  const inv = await call('POST', '/api/invites', { name: 'Siobhan', lists: [], tpls: [], events: [b.data.id, 'not-mine'] }, ok);
  const red = await join(inv.data.code);
  assert.deepEqual(red.data.planner.events.map((e) => e.id), [b.data.id]);
});

test('co-planning: an event a planner opens is saved to their planner and renames reach everyone', async () => {
  const ok = await owner();
  const inv = await call('POST', '/api/invites', { name: 'Siobhan' }, ok);
  const sib = (await join(inv.data.code)).data.key;
  const ev = await call('POST', '/api/events', { event: { title: 'Game night', date: '2027-01-09' }, cats: CATS }, ok);
  assert.equal((await call('PUT', `/api/me/events/${ev.data.id}`)).status, 401, 'needs a planner');
  const r = await call('PUT', `/api/me/events/${ev.data.id}`, null, sib);
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.events.map((e) => e.title), ['Game night']);
  await call('PUT', `/api/me/events/${ev.data.id}`, null, sib);
  assert.equal((await call('GET', '/api/me', null, sib)).data.events.length, 1, 'no duplicates');
  // Siobhan renames it; the owner's list and hers both update.
  assert.equal((await call('POST', `/api/events/${ev.data.id}/ops`, { who: 'Siobhan', ops: [{ op: 'event.set', fields: { title: 'Board game night', date: '2027-01-16' } }] })).status, 200);
  assert.equal((await call('GET', '/api/me', null, ok)).data.events[0].title, 'Board game night');
  assert.equal((await call('GET', '/api/me', null, sib)).data.events[0].date, '2027-01-16');
  assert.equal((await call('PUT', '/api/me/events/nope', null, sib)).status, 404);
});

test('planners can change their own name; the organiser sees the new name', async () => {
  const ok = await owner();
  const r = await call('PUT', '/api/me/name', { name: 'Brendan O’Meara' }, ok);
  assert.equal(r.status, 200); assert.equal(r.data.name, 'Brendan O’Meara');
  const inv = await call('POST', '/api/invites', { name: 'Siobhan' }, ok);
  const sib = (await join(inv.data.code)).data.key;
  assert.equal((await call('PUT', '/api/me/name', { name: 'Siobhan Kelly' }, sib)).data.name, 'Siobhan Kelly');
  assert.equal((await call('GET', '/api/me', null, ok)).data.shared[0].name, 'Siobhan Kelly');
  const d2 = (await join(inv.data.code, 'iPad')).data;
  assert.equal(d2.name, 'Siobhan Kelly'); assert.equal(d2.ownerName, 'Brendan O’Meara');
  assert.equal((await call('PUT', '/api/me/name', { name: '' }, ok)).status, 400);
  assert.equal((await call('PUT', '/api/me/name', { name: 'x' })).status, 401);
});

test('removing a household also removes what it was bringing', async () => {
  const ok = await owner();
  const ev = await call('POST', '/api/events', { event: { title: 'Party' }, cats: CATS,
    households: [{ id: 'h1', note: '', people: [person('p1', 'Brendan')] }, { id: 'h2', note: '', people: [person('p2', 'Dara')] }] }, ok);
  const cat = ev.data.cats[0].id;
  await call('POST', `/api/events/${ev.data.id}/ops`, { ops: [{ op: 'dish.add', dish: { id: 'd1', hid: 'h2', cat, title: 'Pie', desc: '', by: 'Dara' } }, { op: 'dish.add', dish: { id: 'd2', hid: 'h1', cat, title: 'Ham', desc: '', by: 'Brendan' } }] });
  const r = await call('POST', `/api/events/${ev.data.id}/ops`, { ops: [{ op: 'household.remove', hid: 'h2' }] });
  assert.deepEqual(r.data.dishes.map((d) => d.title), ['Ham']);
});

test('locked events: only the creator and co-planners (with the PIN) can edit; guests can still RSVP', async () => {
  const ok = await owner();
  const sib = (await join((await call('POST', '/api/invites', { name: 'Siobhan' }, ok)).data.code)).data.key;
  const pat = (await join((await call('POST', '/api/invites', { name: 'Pat' }, ok)).data.code)).data.key;
  assert.equal((await call('POST', '/api/events', { event: { title: 'X' }, cats: CATS, lock: true, pin: '12' }, ok)).status, 400, 'PIN must be 4-8 digits');
  const ev = await call('POST', '/api/events', { event: { title: 'Easter lunch', date: '2027-04-04' }, cats: CATS, lock: true, pin: '4821' }, ok);
  assert.equal(ev.status, 201);
  assert.equal(ev.data.pin, '4821'); assert.equal(ev.data.access.creator, true);
  const id = ev.data.id, set = { op: 'event.set', fields: { title: 'Hacked' } };
  // Guests and other planners see no PIN and can't edit.
  const g = await call('GET', `/api/events/${id}`);
  assert.equal(g.data.pin, undefined); assert.equal(g.data.co, undefined); assert.equal(g.data.coOn, true); assert.equal(g.data.access.edit, false);
  assert.equal((await call('POST', `/api/events/${id}/ops`, { ops: [set] })).status, 403);
  assert.equal((await call('POST', `/api/events/${id}/ops`, { ops: [set] }, sib)).status, 403);
  // RSVPs still work.
  assert.equal((await call('POST', `/api/events/${id}/ops`, { ops: [{ op: 'household.add', household: { id: 'h1', note: '', people: [person('p1', 'Nana')] } }] })).status, 200);
  // Co-planner PIN.
  assert.equal((await call('POST', `/api/events/${id}/coplan`, { pin: '4821' })).status, 401, 'needs a planner');
  assert.equal((await call('POST', `/api/events/${id}/coplan`, { pin: '0000' }, sib)).status, 403);
  const co = await call('POST', `/api/events/${id}/coplan`, { pin: '4821' }, sib);
  assert.equal(co.status, 200); assert.equal(co.data.access.co, true); assert.equal(co.data.pin, undefined);
  assert.equal((await call('POST', `/api/events/${id}/ops`, { ops: [{ op: 'event.set', fields: { title: 'Easter brunch' } }] }, sib)).status, 200);
  assert.equal((await call('GET', '/api/me', null, sib)).data.events[0].title, 'Easter brunch');
  // Only the creator changes access or removes co-planners.
  assert.equal((await call('POST', `/api/events/${id}/ops`, { ops: [{ op: 'event.access', lock: false, pin: '' }] }, sib)).status, 403);
  const sibId = (await call('GET', `/api/events/${id}`, null, ok)).data.co[0].id;
  assert.equal((await call('POST', `/api/events/${id}/ops`, { ops: [{ op: 'co.remove', pid: sibId }] }, ok)).status, 200);
  assert.equal((await call('POST', `/api/events/${id}/ops`, { ops: [set] }, sib)).status, 403, 'removed co-planner');
  // Wrong PINs lock out after 5 tries.
  for (let i = 0; i < 5; i++) assert.equal((await call('POST', `/api/events/${id}/coplan`, { pin: '1111' }, pat)).status, 403);
  assert.equal((await call('POST', `/api/events/${id}/coplan`, { pin: '4821' }, pat)).status, 429);
  // Unlocking lets anyone edit again.
  assert.equal((await call('POST', `/api/events/${id}/ops`, { ops: [{ op: 'event.access', lock: false, pin: '' }] }, ok)).status, 200);
  assert.equal((await call('POST', `/api/events/${id}/ops`, { ops: [{ op: 'event.set', fields: { title: 'Open again' } }] })).status, 200);
  // Events made before this keep working for everyone.
  const old = await call('POST', '/api/events', { event: { title: 'Old style' }, cats: CATS }, ok);
  assert.equal(old.data.access.edit, true); assert.equal((await call('GET', `/api/events/${old.data.id}`)).data.access.edit, true);
});

test('the organiser has the creator’s controls on every event; others see whether they are a planner', async () => {
  const ok = await owner();
  const sib = (await join((await call('POST', '/api/invites', { name: 'Siobhan' }, ok)).data.code)).data.key;
  const ev = await call('POST', '/api/events', { event: { title: 'Siobhan’s party' }, cats: CATS, lock: true, pin: '2468' }, sib);
  const asOwner = await call('GET', `/api/events/${ev.data.id}`, null, ok);
  assert.equal(asOwner.data.access.creator, true); assert.equal(asOwner.data.pin, '2468');
  assert.equal((await call('POST', `/api/events/${ev.data.id}/ops`, { ops: [{ op: 'event.access', lock: false, pin: '' }] }, ok)).status, 200);
  const guest = await call('GET', `/api/events/${ev.data.id}`);
  assert.equal(guest.data.access.planner, false); assert.equal(guest.data.access.creator, false);
});

test('every event accepts dishes under the built-in Other category; unknown categories are still refused', async () => {
  const ok = await owner();
  const ev = await call('POST', '/api/events', { event: { title: 'BBQ' }, cats: CATS, households: [{ id: 'h1', note: '', people: [person('p1', 'Aoife')] }] }, ok);
  const eid = ev.data.id;
  const add = (cat, id) => call('POST', `/api/events/${eid}/ops`, { ops: [{ op: 'dish.add', dish: { id, hid: 'h1', cat, title: 'Napkins', desc: '', by: 'Aoife' } }] });
  assert.equal((await add('other', 'd1')).status, 200);
  assert.equal((await add('nope', 'd2')).status, 400);
  const doc = (await call('GET', `/api/events/${eid}`)).data;
  assert.deepEqual(doc.dishes.map((d) => d.cat), ['other']);
});

test('households can be reordered without touching RSVPs or dishes; locked events only let planners reorder', async () => {
  const ok = await owner();
  const hh = ['h1', 'h2', 'h3'].map((h, i) => ({ id: h, note: '', people: [person('p' + i, 'Name' + i)] }));
  const ev = await call('POST', '/api/events', { event: { title: 'Brunch' }, cats: CATS, households: hh }, ok);
  const eid = ev.data.id;
  await call('POST', `/api/events/${eid}/ops`, { ops: [{ op: 'dish.add', dish: { id: 'd1', hid: 'h3', cat: ev.data.cats[0].id, title: 'Ham', desc: '', by: 'Name2' } }] });
  const r = await call('POST', `/api/events/${eid}/ops`, { ops: [{ op: 'household.order', ids: ['h1', 'h3', 'h2'] }] });
  assert.equal(r.status, 200);
  const doc = (await call('GET', `/api/events/${eid}`)).data;
  assert.deepEqual(doc.households.map((h) => h.id), ['h1', 'h3', 'h2']);
  assert.equal(doc.households[1].people[0].status, 'going');
  assert.equal(doc.dishes.length, 1);
  // Not listed: keep their place after the listed ones.
  await call('POST', `/api/events/${eid}/ops`, { ops: [{ op: 'household.order', ids: ['h2'] }] });
  assert.deepEqual((await call('GET', `/api/events/${eid}`)).data.households.map((h) => h.id), ['h2', 'h1', 'h3']);
  // Locked: a guest can't reorder, the creator can.
  await call('POST', `/api/events/${eid}/ops`, { ops: [{ op: 'event.access', lock: true }] }, ok);
  assert.equal((await call('POST', `/api/events/${eid}/ops`, { ops: [{ op: 'household.order', ids: ['h1'] }] })).status, 403);
  assert.equal((await call('POST', `/api/events/${eid}/ops`, { ops: [{ op: 'household.order', ids: ['h1'] }] }, ok)).status, 200);
});

test('reset event: guest list back to the original keeps matching answers; RSVPs, dishes and menu reset; organiser and co-planners only', async () => {
  const ok = await owner();
  const ev = await call('POST', '/api/events', { event: { title: 'Brunch', host: 'Ann' }, cats: CATS, lock: true, pin: '1234',
    households: [{ id: 'h1', note: '', people: [person('p1', 'Ann', 'going'), person('p2', 'Bob', 'pending')] }, { id: 'h2', note: '', people: [person('p3', 'Cat', 'pending')] }] }, ok);
  const eid = ev.data.id, mains = ev.data.cats[0].id;
  assert.equal(ev.data.origGuests.length, 2);
  const ops = (o, key) => call('POST', `/api/events/${eid}/ops`, { ops: o }, key);
  await ops([
    { op: 'person.set', hid: 'h1', pid: 'p2', fields: { status: 'maybe' } },
    { op: 'person.remove', hid: 'h2', pid: 'p3' },
    { op: 'household.add', household: { id: 'h3', note: '', people: [person('p4', 'Dee', 'going')] } },
    { op: 'dish.add', dish: { id: 'd1', hid: 'h1', cat: mains, title: 'Ham', desc: '', by: 'Ann' } },
    { op: 'dish.add', dish: { id: 'd2', hid: 'h3', cat: mains, title: 'Pie', desc: '', by: 'Dee' } },
  ]);
  const orig = ev.data.origGuests;
  // A guest can't reset.
  assert.equal((await ops([{ op: 'event.reset', rsvps: true }])).status, 403);
  // Guest list back to the original.
  assert.equal((await ops([{ op: 'event.reset', guests: orig }], ok)).status, 200);
  let doc = (await call('GET', `/api/events/${eid}`)).data;
  assert.deepEqual(doc.households.map((h) => h.id), ['h1', 'h2']);
  assert.equal(doc.households[0].people.find((p) => p.name === 'Bob').status, 'maybe', 'Bob keeps his answer');
  assert.equal(doc.households[1].people[0].name, 'Cat');
  assert.equal(doc.households[1].people[0].status, 'pending', 'Cat comes back as not answered');
  assert.deepEqual(doc.dishes.map((d) => d.id), ['d1'], "Dee's household and dish are gone");
  // RSVPs: everyone pending except the host.
  await ops([{ op: 'event.reset', rsvps: true }], ok);
  doc = (await call('GET', `/api/events/${eid}`)).data;
  assert.deepEqual(doc.households.flatMap((h) => h.people.map((p) => p.status)), ['going', 'pending', 'pending']);
  // Menu: dishes cleared, categories replaced. Event details untouched.
  await ops([{ op: 'event.reset', menu: true, cats: [{ name: 'Food', target: 3 }] }], ok);
  doc = (await call('GET', `/api/events/${eid}`)).data;
  assert.equal(doc.dishes.length, 0);
  assert.deepEqual(doc.cats.map((c) => c.name), ['Food']);
  assert.equal(doc.event.title, 'Brunch');
  assert.equal(doc.lock, true);
});
