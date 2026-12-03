// Checks the Cloudflare D1 storage against a real SQLite database (node:sqlite), through a small D1-shaped wrapper.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { d1Store } from '../src/store.js';
import worker from '../src/index.js';

function fakeD1() {
  const db = new DatabaseSync(':memory:');
  const prep = (sql, args = []) => ({
    bind: (...a) => prep(sql, a),
    async first() { const st = db.prepare(sql); return /^\s*(select|delete|insert|update)/i.test(sql) && /returning|select/i.test(sql) ? (st.get(...args) ?? null) : null; },
    async run() { const r = db.prepare(sql).run(...args); return { meta: { changes: Number(r.changes) } }; },
  });
  return { prepare: (sql) => prep(sql) };
}

test('D1 store: get/set, create-only, compare-and-set, get-and-delete, expiry', async () => {
  const s = d1Store(fakeD1());
  assert.equal(await s.get('a'), null);
  await s.set('a', 'one');
  assert.equal(await s.get('a'), 'one');
  assert.equal(await s.cas('a', 'one', 'two'), true);
  assert.equal(await s.cas('a', 'one', 'three'), false, 'stale write refused');
  assert.equal(await s.get('a'), 'two');
  assert.equal(await s.cas('b', null, 'x'), true);
  assert.equal(await s.cas('b', null, 'y'), false, 'create-only refused when it exists');
  assert.equal(await s.setnx('c', '1'), true);
  assert.equal(await s.setnx('c', '2'), false);
  assert.equal(await s.getdel('c'), '1');
  assert.equal(await s.get('c'), null);
  await s.set('t', 'temp', 1);
  const realNow = Date.now; Date.now = () => realNow() + 5000;
  try {
    assert.equal(await s.get('t'), null, 'expired value is gone');
    assert.equal(await s.cas('t', null, 'fresh'), true, 'expired key can be created again');
    assert.equal(await s.getdel('missing'), null);
  } finally { Date.now = realNow; }
  await s.del('a');
  assert.equal(await s.get('a'), null);
});

test('the whole gatekeeper works on D1: owner, event, RSVP, merge', async () => {
  const env = { DB: fakeD1(), OWNER_SETUP_CODE: 'code' };
  const call = async (method, path, body, key) => {
    const headers = { 'content-type': 'application/json' }; if (key) headers['x-planner-key'] = key;
    const r = await worker.fetch(new Request('https://t' + path, { method, headers, body: body ? JSON.stringify(body) : undefined }), env);
    return { status: r.status, data: await r.json() };
  };
  const first = (await call('POST', '/api/redeem', { code: 'code', name: 'Brendan' })).data.key;
  const again = await call('POST', '/api/redeem', { code: 'code' });
  assert.equal(again.status, 200, 'owner code recovers the owner planner');
  assert.equal(again.data.planner.name, 'Brendan');
  assert.equal((await call('GET', '/api/me', null, first)).status, 401);
  const key = again.data.key;
  const ev = await call('POST', '/api/events', { event: { title: 'Lunch' }, cats: [{ name: 'Mains', target: 2 }], households: [{ id: 'h1', note: '', people: [{ id: 'p1', name: 'Ann', status: 'pending', kid: false }] }] }, key);
  assert.equal(ev.status, 201);
  await Promise.all([
    call('POST', `/api/events/${ev.data.id}/ops`, { ops: [{ op: 'person.set', hid: 'h1', pid: 'p1', fields: { status: 'going' } }] }),
    call('POST', `/api/events/${ev.data.id}/ops`, { ops: [{ op: 'person.add', hid: 'h1', person: { id: 'p2', name: 'Bob', status: 'maybe', kid: false } }] }),
  ]);
  const doc = (await call('GET', `/api/events/${ev.data.id}`)).data;
  assert.deepEqual(doc.households[0].people.map((p) => [p.name, p.status]), [['Ann', 'going'], ['Bob', 'maybe']]);
  assert.equal((await call('GET', '/api/me', null, key)).data.events[0].title, 'Lunch');
});
