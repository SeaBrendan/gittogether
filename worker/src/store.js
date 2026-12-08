// Storage for the GitTogether gatekeeper.
// Production: Cloudflare D1 (a database binding named DB), or Upstash Redis over its REST API (UPSTASH_URL + UPSTASH_TOKEN).
// Local development and tests: UPSTASH_URL=memory keeps everything in this isolate's memory.

// Compare-and-set: write ARGV[2] only if the key still holds ARGV[1] (or is missing when ARGV[4] == '1').
const CAS_SCRIPT = `
local cur = redis.call('GET', KEYS[1])
if ARGV[4] == '1' then
  if cur then return 0 end
elseif cur ~= ARGV[1] then
  return 0
end
if tonumber(ARGV[3]) > 0 then
  redis.call('SET', KEYS[1], ARGV[2], 'EX', tonumber(ARGV[3]))
else
  redis.call('SET', KEYS[1], ARGV[2])
end
return 1`;

export function makeStore(env) {
  if (env.DB) return d1Store(env.DB);
  if (!env.UPSTASH_URL) throw new Error('No database configured: add the D1 binding named DB (see README)');
  if (env.UPSTASH_URL === 'memory') {
    globalThis.__potluckMemory ||= new Map();
    return memoryStore(globalThis.__potluckMemory);
  }
  if (!env.UPSTASH_TOKEN) throw new Error('UPSTASH_TOKEN is not configured');
  return upstashStore(env.UPSTASH_URL.replace(/\/$/, ''), env.UPSTASH_TOKEN);
}

export function upstashStore(url, token) {
  async function cmd(...args) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(args.map(String)),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) throw new Error(`Database error: ${data.error || res.status}`);
    return data.result;
  }
  return {
    get: (key) => cmd('GET', key),
    async set(key, value, ttl = 0) {
      await (ttl > 0 ? cmd('SET', key, value, 'EX', ttl) : cmd('SET', key, value));
    },
    async setnx(key, value) { return (await cmd('SET', key, value, 'NX')) === 'OK'; },
    getdel: (key) => cmd('GETDEL', key),
    async del(key) { await cmd('DEL', key); },
    async cas(key, expected, value, ttl = 0) {
      const r = await cmd('EVAL', CAS_SCRIPT, 1, key, expected ?? '', value, ttl || 0, expected == null ? '1' : '0');
      return Number(r) === 1;
    },
  };
}

export function memoryStore(map) {
  return {
    async get(key) { return map.has(key) ? map.get(key) : null; },
    async set(key, value) { map.set(key, String(value)); },
    async setnx(key, value) { if (map.has(key)) return false; map.set(key, String(value)); return true; },
    async getdel(key) { const v = map.has(key) ? map.get(key) : null; map.delete(key); return v; },
    async del(key) { map.delete(key); },
    async cas(key, expected, value) {
      const cur = map.has(key) ? map.get(key) : null;
      if (expected == null ? cur !== null : cur !== expected) return false;
      map.set(key, String(value));
      return true;
    },
  };
}

// Cloudflare D1 (SQLite): one key/value table, created automatically on first use.
const d1Ready = new WeakMap(); // per database: has the table been created yet?
// D1 sometimes drops a request for a moment. Reads are safe to repeat, so a failed read is tried once more.
const again = async (fn) => { try { return await fn(); } catch { await new Promise((r) => setTimeout(r, 150)); return fn(); } };
export function d1Store(db) {
  const now = () => Date.now();
  const exp = (ttl) => (ttl > 0 ? now() + ttl * 1000 : null);
  const live = (row) => (row && (row.expires == null || row.expires > now()) ? row.value : null);
  const ready = () => {
    if (!d1Ready.has(db)) d1Ready.set(db, db.prepare('CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires INTEGER)').run().catch((e) => { d1Ready.delete(db); throw e; }));
    return d1Ready.get(db);
  };
  const clearExpired = (key) => db.prepare('DELETE FROM kv WHERE key = ? AND expires IS NOT NULL AND expires <= ?').bind(key, now()).run();
  const changed = (r) => (r?.meta?.changes ?? 0) > 0;
  return {
    async get(key) { return again(async () => { await ready(); return live(await db.prepare('SELECT value, expires FROM kv WHERE key = ?').bind(key).first()); }); },
    async set(key, value, ttl = 0) {
      await ready();
      await db.prepare('INSERT INTO kv (key, value, expires) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires = excluded.expires').bind(key, String(value), exp(ttl)).run();
    },
    async setnx(key, value) {
      await ready(); await clearExpired(key);
      return changed(await db.prepare('INSERT OR IGNORE INTO kv (key, value, expires) VALUES (?, ?, NULL)').bind(key, String(value)).run());
    },
    async getdel(key) {
      await ready();
      const row = await db.prepare('DELETE FROM kv WHERE key = ? RETURNING value, expires').bind(key).first();
      return live(row);
    },
    async del(key) { await ready(); await db.prepare('DELETE FROM kv WHERE key = ?').bind(key).run(); },
    async cas(key, expected, value, ttl = 0) {
      await ready();
      if (expected == null) {
        await clearExpired(key);
        return changed(await db.prepare('INSERT OR IGNORE INTO kv (key, value, expires) VALUES (?, ?, ?)').bind(key, String(value), exp(ttl)).run());
      }
      return changed(await db.prepare('UPDATE kv SET value = ?, expires = ? WHERE key = ? AND value = ? AND (expires IS NULL OR expires > ?)').bind(String(value), exp(ttl), key, expected, now()).run());
    },
  };
}
