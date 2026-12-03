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

test('owner first-run code works once', async () => {
  const key = await owner();
  const me = await call('GET', '/api/me', null, key);
  assert.equal(me.data.role, 'owner');
  assert.equal(me.data.name, 'Brendan');
  // Using the owner code again recovers the same owner planner here; the old copy stops working.
  await call('PUT', '/api/me/lists', { lists: [{ id: 'l1', name: 'Family', households: [[{ name: 'Brendan' }]] }] }, key);
  const again = await call('POST', '/api/redeem', { code: 'owner-first-run-code', name: 'Someone else' });
  assert.equal(again.status, 200);
  assert.equal(again.data.planner.name, 'Brendan');
  assert.equal(again.data.planner.lists[0].name, 'Family');
  assert.equal((await call('GET', '/api/me', null, key)).status, 401, 'lost phone no longer works');
  assert.equal((await call('GET', '/api/me', null, again.data.key)).status, 200);
  assert.equal((await call('POST', '/api/redeem', { code: 'wrong-code' })).status, 410);
});

test('only the owner can create setup links; each works once; copies lists and saved events', async () => {
  const ok = await owner();
  const lists = [{ id: 'l1', name: 'My family', households: [[{ name: 'Brendan' }, { name: 'Liam', kid: true }], [{ name: 'Siobhan' }]] },
    { id: 'l2', name: 'Work friends', households: [[{ name: 'Pat' }]] }];
  assert.equal((await call('PUT', '/api/me/lists', { lists }, ok)).status, 200);
  const tpls = [{ id: 't1', name: 'Christmas Eve', icon: 'christmas', event: { title: 'Christmas Eve potluck', time: '17:00', place: 'Home' }, cats: CATS, lists: ['l1'] }];
  assert.equal((await call('PUT', '/api/me/tpls', { tpls }, ok)).status, 200);

  const inv = await call('POST', '/api/invites', { name: 'Aunt Mary', lists: [], tpls: ['t1'] }, ok);
  assert.equal(inv.status, 200);
  assert.equal(inv.data.planner.shared[0].status, 'invited');
  assert.ok(!('codeHash' in inv.data.planner.shared[0]), 'never expose the code hash');

  const red = await call('POST', '/api/redeem', { code: inv.data.code });
  assert.equal(red.status, 200);
  const mary = red.data.key;
  assert.equal(red.data.planner.role, 'member');
  assert.equal(red.data.planner.name, 'Aunt Mary');
  assert.deepEqual(red.data.planner.lists.map((l) => l.id), ['l1'], 'saved event brings its guest list; unselected list not copied');
  assert.equal(red.data.planner.tpls[0].name, 'Christmas Eve');

  assert.equal((await call('POST', '/api/redeem', { code: inv.data.code })).status, 410, 'forwarded link no longer works');
  assert.equal((await call('POST', '/api/invites', { name: 'X' }, mary)).status, 403, 'members cannot create setup links');

  // Copies: Mary editing her list does not change the owner's.
  await call('PUT', '/api/me/lists', { lists: [{ id: 'l1', name: 'Mary’s family', households: [[{ name: 'Mary' }]] }] }, mary);
  const ownerMe = await call('GET', '/api/me', null, ok);
  assert.equal(ownerMe.data.lists[0].name, 'My family');
  assert.equal(ownerMe.data.shared[0].status, 'active');
});

test('owner can turn a planner off and on, and cancel unused links', async () => {
  const ok = await owner();
  const inv = await call('POST', '/api/invites', { name: 'Dara' }, ok);
  const dara = (await call('POST', '/api/redeem', { code: inv.data.code })).data.key;
  const sid = inv.data.planner.shared[0].id;

  assert.equal((await call('POST', `/api/shared/${sid}`, { action: 'off' }, ok)).data.shared[0].status, 'off');
  const blocked = await call('POST', '/api/events', { event: { title: 'Party' }, cats: CATS }, dara);
  assert.equal(blocked.status, 403);
  await call('POST', `/api/shared/${sid}`, { action: 'on' }, ok);
  assert.equal((await call('POST', '/api/events', { event: { title: 'Party' }, cats: CATS }, dara)).status, 201);

  const inv2 = await call('POST', '/api/invites', { name: 'Unused' }, ok);
  const sid2 = inv2.data.planner.shared[0].id;
  await call('POST', `/api/shared/${sid2}`, { action: 'cancel' }, ok);
  assert.equal((await call('POST', '/api/redeem', { code: inv2.data.code })).status, 410);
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
  assert.deepEqual(me.data.events[0], { id: ev.data.id, title: 'Long lunch', date: '2027-01-03' });

  const allowed = await call('GET', `/api/events/${ev.data.id}`, null, null, 'https://family.github.io');
  assert.equal(allowed.headers.get('access-control-allow-origin'), 'https://family.github.io');
  const other = await call('GET', `/api/events/${ev.data.id}`, null, null, 'https://evil.example');
  assert.equal(other.headers.get('access-control-allow-origin'), null);
});

test('setup links can include chosen past events in the new planner\u2019s event list', async () => {
  const ok = await owner();
  const a = await call('POST', '/api/events', { event: { title: 'Easter lunch', date: '2026-04-05' }, cats: CATS }, ok);
  const b = await call('POST', '/api/events', { event: { title: 'Summer BBQ', date: '2026-07-18' }, cats: CATS }, ok);
  const inv = await call('POST', '/api/invites', { name: 'Siobhan', lists: [], tpls: [], events: [b.data.id, 'not-mine'] }, ok);
  const red = await call('POST', '/api/redeem', { code: inv.data.code });
  assert.deepEqual(red.data.planner.events.map((e) => e.title), ['Summer BBQ']);
  assert.notEqual(a.data.id, b.data.id);
});

test('move link: works once, moves the planner, old copy stops working', async () => {
  const ok = await owner();
  assert.equal((await call('POST', '/api/me/move', null)).status, 401, 'needs a planner');
  const mv = await call('POST', '/api/me/move', null, ok);
  assert.equal(mv.status, 200);
  const moved = await call('POST', '/api/move', { code: mv.data.code });
  assert.equal(moved.status, 200);
  assert.equal(moved.data.planner.role, 'owner');
  assert.equal(moved.data.planner.name, 'Brendan');
  assert.notEqual(moved.data.key, ok);
  assert.equal((await call('GET', '/api/me', null, moved.data.key)).status, 200, 'new copy works');
  assert.equal((await call('GET', '/api/me', null, ok)).status, 401, 'old copy stops working');
  assert.equal((await call('POST', '/api/move', { code: mv.data.code })).status, 410, 'move link works once');
  assert.equal((await call('POST', '/api/move', { code: 'nonsense' })).status, 410);
});

test('a turned-off manager cannot move their planner', async () => {
  const ok = await owner();
  const inv = await call('POST', '/api/invites', { name: 'Aunt Mary' }, ok);
  const mary = (await call('POST', '/api/redeem', { code: inv.data.code })).data.key;
  const mv = await call('POST', '/api/me/move', null, mary);
  assert.equal(mv.status, 200);
  const sid = inv.data.planner.shared[0].id;
  assert.equal((await call('POST', `/api/shared/${sid}`, { action: 'off' }, ok)).status, 200);
  assert.equal((await call('POST', '/api/move', { code: mv.data.code })).status, 403);
  assert.equal((await call('POST', '/api/me/move', null, mary)).status, 403);
});

test('a new move link cancels the earlier one, so a planner can never end up in two places', async () => {
  const ok = await owner();
  const first = (await call('POST', '/api/me/move', null, ok)).data.code;
  const second = (await call('POST', '/api/me/move', null, ok)).data.code;
  assert.equal((await call('POST', '/api/move', { code: first })).status, 410, 'earlier link cancelled');
  const moved = await call('POST', '/api/move', { code: second });
  assert.equal(moved.status, 200);
  assert.equal((await call('GET', '/api/me', null, ok)).status, 401);
  assert.equal((await call('GET', '/api/me', null, moved.data.key)).status, 200);
  assert.ok(!('moveHash' in moved.data.planner));
});

test('owner recovery also cuts off planners made before keys were tracked', async () => {
  const key = await owner();
  const pid = globalThis.__potluckMemory.get('pl:owner');
  const d = JSON.parse(globalThis.__potluckMemory.get('pl:p:' + pid)); delete d.keyHash;
  globalThis.__potluckMemory.set('pl:p:' + pid, JSON.stringify(d));  // as stored by the first release
  assert.equal((await call('GET', '/api/me', null, key)).status, 200);
  const again = await call('POST', '/api/redeem', { code: 'owner-first-run-code' });
  assert.equal(again.status, 200);
  assert.equal((await call('GET', '/api/me', null, key)).status, 401);
});
