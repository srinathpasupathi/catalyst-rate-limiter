'use strict';

// Limits how many requests one caller can send in a time window. Copy this file into your own Catalyst function.
//
//   const { rateLimit, addressOf } = require('./rate-limit');
//   const limiter = rateLimit({ name: 'orders', limit: 100, windowSeconds: 60 });
//
//   const { allowed, status, headers } = await limiter.check(req, `address:${addressOf(req)}`);
//   if (!allowed) { res.writeHead(status, headers); return res.end(); }
//
// mode 'exact'        one row for each allowed request, in a unique column of the Data Store table RateSlots
// mode 'approximate'  one number in Cache. Requests at the same moment can get past the limit
const { createHash, randomInt, randomUUID } = require('crypto');
const { isIPv6 } = require('net');
const { setTimeout: sleep } = require('timers/promises');
const { zcAuth } = require('@zcatalyst/auth');
const { Datastore } = require('@zcatalyst/datastore');
const { Cache } = require('@zcatalyst/cache');

const TABLE = 'RateSlots';
const MAX_EXACT = 300; // by default, one SELECT returns up to 300 rows, and the exact mode reads a window with one SELECT
const DAY = 24 * 60 * 60;

const isBusy = (err) => Boolean(err) && (Number(err.statusCode) === 429 || /TOO_MANY_REQUESTS/.test(String(err.code)));

// By default, Catalyst answers 429 when too many calls run at once. Such a call was not carried out, so repeat it
// for as long as the check may take.
async function patiently(call, { signal, until }) {
  for (let n = 1; ; n++) {
    signal.throwIfAborted();
    try { return await call(); } catch (err) {
      const wait = 50 * 2 ** Math.min(n, 3) * (0.5 + Math.random());
      if (!isBusy(err) || Date.now() + wait >= until) throw err;
      await sleep(wait);
    }
  }
}

// Each window has as many slots as requests are allowed, and an allowed request takes one of them with an insert.
// slot_key is unique, so nobody can take a slot twice, and there is no slot above the limit.
async function takeSlot(app, { windowKey, limit, endsAt, time }) {
  const db = new Datastore(app);
  const token = randomUUID();
  let last; // the slot we tried, and the error we got
  for (;;) {
    // windowKey is hex from our own hash, so it is safe in a query.
    const sql = `SELECT slot_no, token FROM ${TABLE} WHERE window_key = '${windowKey}' LIMIT 1, ${MAX_EXACT}`;
    const rows = (await patiently(() => db.executeZCQLQuery(sql), time)).map((row) => row[TABLE]);
    const taken = new Set(rows.map((row) => Number(row.slot_no))); // numbers come back as strings
    // Our own row: the insert went through, its answer got lost, and the SDK sent it again.
    if (last && rows.some((row) => row.token === token)) return { allowed: true, left: limit - taken.size };
    // Nobody has the slot, so the insert failed for another reason.
    if (last && !taken.has(last.slot)) throw last.err;
    const free = [];
    for (let slot = 1; slot <= limit; slot++) if (!taken.has(slot)) free.push(slot);
    if (!free.length) return { allowed: false, left: 0 };
    // Any free slot, so that requests at the same moment rarely want the same one.
    const slot = free[randomInt(free.length)];
    try {
      await patiently(() => db.table(TABLE).insertRow({
        slot_key: `${windowKey}-${slot}`, window_key: windowKey, slot_no: slot, token, ends_at: endsAt
      }), time);
      return { allowed: true, left: free.length - 1 };
    } catch (err) {
      // Somebody was faster, or a real failure. The next look at the window tells.
      last = { slot, err };
    }
  }
}

// Read, add one, write. The SDK has no call that adds to a number in Cache, so two requests that read 7 both write 8.
async function addOne(app, { windowKey, limit, windowSeconds, time }) {
  const segment = new Cache(app).segment();
  const hits = Number(await patiently(() => segment.getValue(windowKey), time)) || 0;
  if (hits >= limit) return { allowed: false, left: 0 };
  // The time is in whole hours. An old number does no harm, because each window has its own key.
  await patiently(() => segment.update(windowKey, String(hits + 1), Math.ceil(windowSeconds / 3600) + 1), time);
  return { allowed: true, left: limit - hits - 1 };
}

// Admin scope, because callers of an API are often not signed-in Catalyst users.
// Always pass the app to the service class, so calls run with the scope you chose.
const openApp = (req) => zcAuth.init(req, { scope: 'admin' });

function rateLimit({ name, limit, windowSeconds, mode = 'exact', whenDown = 'refuse', timeoutMs = 3000, now = Date.now, log = console.error }) {
  const whole = (value, max) => Number.isInteger(value) && value >= 1 && value <= max;
  if (!/^[a-z][a-z0-9_-]{0,29}$/.test(name || '')) throw new Error('name must have 1 to 30 lower case letters, digits, _ or -');
  if (!['exact', 'approximate'].includes(mode)) throw new Error('mode must be exact or approximate');
  if (!['refuse', 'allow'].includes(whenDown)) throw new Error('whenDown must be refuse or allow');
  if (!whole(limit, mode === 'exact' ? MAX_EXACT : 1e6)) throw new Error(`limit must be a whole number from 1 to ${mode === 'exact' ? MAX_EXACT : 1e6}`);
  if (!whole(windowSeconds, DAY)) throw new Error(`windowSeconds must be a whole number from 1 to ${DAY}`);

  const policy = { 'RateLimit-Policy': `"${name}";q=${limit};w=${windowSeconds}` };
  // Windows that this process has seen full. A full window stays full, so no call is needed to refuse the next request.
  const full = new Map();

  function remember(windowKey, endsAt) {
    if (full.size >= 1000) for (const [key, end] of full) if (end <= now()) full.delete(key);
    if (full.size >= 1000) full.clear();
    full.set(windowKey, endsAt);
  }

  // who says whom to count: `key:shop`, `user:123`, `address:203.0.113.7`.
  async function check(req, who) {
    if (typeof who !== 'string' || !who) throw new Error('who must be a text');
    const windowMs = windowSeconds * 1000;
    const startsAt = Math.floor(now() / windowMs) * windowMs;
    const endsAt = startsAt + windowMs;
    const windowKey = createHash('sha256').update(JSON.stringify([name, windowSeconds, startsAt, who])).digest('hex').slice(0, 32);

    let taken;
    if (full.has(windowKey)) taken = { allowed: false, left: 0 };
    else {
      const controller = new AbortController();
      const time = { signal: controller.signal, until: Date.now() + timeoutMs };
      let timer;
      try {
        const count = async () => {
          const app = await openApp(req);
          return (mode === 'exact' ? takeSlot : addOne)(app, { windowKey, limit, windowSeconds, endsAt, time });
        };
        // The SDK calls have no time limit of their own.
        const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('The store did not answer in time')), timeoutMs); });
        taken = await Promise.race([count(), late]);
      } catch (err) {
        // SDK errors can be plain objects and can carry request headers. Log these two fields only.
        log('Rate limit not checked', name, err && err.code, err && err.message);
        return whenDown === 'allow'
          ? { allowed: true, checked: false, status: 200, headers: { ...policy } }
          : { allowed: false, checked: false, status: 503, headers: { ...policy, 'Retry-After': '5' } };
      } finally {
        clearTimeout(timer);
        controller.abort();
      }
      if (!taken.allowed) remember(windowKey, endsAt);
    }

    const seconds = Math.max(1, Math.ceil((endsAt - now()) / 1000));
    const headers = { ...policy, RateLimit: `"${name}";a=${Math.max(0, taken.left)};w=${seconds}` };
    if (taken.allowed) return { allowed: true, checked: true, status: 200, headers };
    return { allowed: false, checked: true, status: 429, headers: { ...headers, 'Retry-After': String(seconds) } };
  }
  return { check };
}

// Deletes the rows of windows that are over. Call it every hour or so. Only the exact mode has rows.
// Returns { deleted, more }. If more is true, call it again. Two cleanups at the same moment can both count the same rows.
async function cleanUp(req, { now = Date.now, batches = 10 } = {}) {
  const db = new Datastore(await openApp(req));
  let deleted = 0;
  for (let i = 0; i < batches; i++) {
    // One minute of patience, because the clocks of two processes can differ a little.
    const rows = await db.executeZCQLQuery(`SELECT ROWID FROM ${TABLE} WHERE ends_at < ${now() - 60000} LIMIT 1, 100`);
    if (rows.length) {
      try { await db.table(TABLE).deleteRows(rows.map((row) => row[TABLE].ROWID)); } catch (err) {
        // Another cleanup was faster. If the table is missing, the SELECT has failed already.
        if (!err || err.code !== 'INVALID_ID') throw err;
      }
    }
    deleted += rows.length;
    if (rows.length < 100) return { deleted, more: false };
  }
  return { deleted, more: true };
}

// The address of the caller. Catalyst adds it at the end of x-forwarded-for. Everything before it comes from the caller
// and can be made up. For IPv6 it is the first half: one connection usually has all addresses with the same first half.
function addressOf(req) {
  const address = String(req.headers['x-forwarded-for'] || '').split(',').at(-1).trim();
  if (!isIPv6(address)) return address || 'unknown';
  const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (v4) return v4[1];
  const [head, tail] = new URL(`http://[${address.split('%')[0]}]`).hostname.slice(1, -1).split('::');
  const groups = head ? head.split(':') : [];
  const rest = tail ? tail.split(':') : [];
  if (tail !== undefined) groups.push(...Array(8 - groups.length - rest.length).fill('0'), ...rest);
  return `${groups.slice(0, 4).join(':')}::/64`;
}

module.exports = { rateLimit, cleanUp, addressOf, isBusy };
