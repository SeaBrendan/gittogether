// Checks the Upstash REST calls the gatekeeper makes, with fetch replaced by a fake Redis.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { upstashStore } from '../src/store.js';

test('upstash store sends Redis commands with the bearer token and handles compare-and-set', async () => {
  const db = new Map(), calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url, auth: init.headers.Authorization, body: JSON.parse(init.body) });
    const [cmd, ...a] = JSON.parse(init.body);
    let result = null;
    if (cmd === 'GET') result = db.get(a[0]) ?? null;
    else if (cmd === 'SET') {
      if (a.includes('NX') && db.has(a[0])) result = null; else { db.set(a[0], a[1]); result = 'OK'; }
    } else if (cmd === 'GETDEL') { result = db.get(a[0]) ?? null; db.delete(a[0]); }
    else if (cmd === 'DEL') { db.delete(a[0]); result = 1; }
    else if (cmd === 'EVAL') { // emulate the CAS script: KEYS[1]=a[2], ARGV=a[3..]
      const [key, expected, value, , missingOnly] = a.slice(2);
      const cur = db.get(key);
      const okToWrite = missingOnly === '1' ? cur === undefined : cur === expected;
      if (okToWrite) db.set(key, value);
      result = okToWrite ? 1 : 0;
    }
    return new Response(JSON.stringify({ result }), { status: 200 });
  };
  try {
    const s = upstashStore('https://example.upstash.io', 'secret-token');
    await s.set('k', 'v1', 60);
    assert.deepEqual(calls[0].body, ['SET', 'k', 'v1', 'EX', '60']);
    assert.equal(calls[0].auth, 'Bearer secret-token');
    assert.equal(await s.get('k'), 'v1');
    assert.equal(await s.cas('k', 'v1', 'v2', 0), true);
    assert.equal(await s.cas('k', 'v1', 'v3', 0), false, 'stale write refused');
    assert.equal(await s.cas('new', null, 'x', 0), true);
    assert.equal(await s.cas('new', null, 'y', 0), false, 'create-only refused when key exists');
    assert.equal(await s.setnx('once', '1'), true);
    assert.equal(await s.setnx('once', '2'), false);
    assert.equal(await s.getdel('once'), '1');
    assert.equal(await s.get('once'), null);
    const evalCall = calls.find((c) => c.body[0] === 'EVAL');
    assert.equal(evalCall.body[2], '1', 'one key');
  } finally {
    globalThis.fetch = realFetch;
  }
});
