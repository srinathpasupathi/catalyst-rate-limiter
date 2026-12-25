'use strict';

// A small API with a limit in front of it. The limiter itself is in rate-limit.js.
const { createHash, timingSafeEqual } = require('crypto');
const { rateLimit, cleanUp, addressOf, isBusy } = require('./rate-limit');

const { env } = process;
const shared = { limit: Number(env.RATE_LIMIT || 5), windowSeconds: Number(env.WINDOW_SECONDS || 60), whenDown: env.WHEN_DOWN || 'refuse' };
const limiters = {
  '/exact': rateLimit({ ...shared, name: 'exact', mode: 'exact' }),
  '/approximate': rateLimit({ ...shared, name: 'approximate', mode: 'approximate' })
};
// Wrong keys are counted by address, so that nobody can try keys without end.
const wrongKeys = rateLimit({ name: 'wrong-keys', mode: 'approximate', limit: 20, windowSeconds: 600, whenDown: 'refuse' });

function fits(key, hash) {
  if (!/^[0-9a-f]{64}$/.test(hash || '')) return false;
  return timingSafeEqual(createHash('sha256').update(String(key)).digest(), Buffer.from(hash, 'hex'));
}

// CALLER_KEYS is a list such as shop:HASH,blog:HASH
function callerOf(key) {
  for (const entry of (env.CALLER_KEYS || '').split(',')) {
    const [name, hash] = entry.trim().split(':');
    if (name && fits(key, hash)) return name;
  }
  return null;
}

function reply(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}
const refuse = (res, { status, headers }) => reply(res, status, { error: status === 429 ? 'rate_limited' : 'try_again_later' }, headers);

module.exports = async (req, res) => {
  try {
    const path = new URL(req.url, 'http://localhost').pathname.replace(/\/+$/, '');
    const key = req.headers['x-api-key'];

    if (path === '/cleanup') {
      if (req.method !== 'POST') return reply(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' });
      if (!fits(key, env.CLEANUP_KEY_HASH)) return reply(res, 401, { error: 'wrong_key' });
      return reply(res, 200, await cleanUp(req));
    }

    const limiter = Object.hasOwn(limiters, path) ? limiters[path] : null;
    if (!limiter) return reply(res, 404, { error: 'not_found' });
    if (req.method !== 'GET') return reply(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET' });

    // With a key we count the key. Without one we count the address.
    const caller = key === undefined ? null : callerOf(key);
    if (key !== undefined && !caller) {
      const tries = await wrongKeys.check(req, `address:${addressOf(req)}`);
      return tries.allowed ? reply(res, 401, { error: 'wrong_key' }) : refuse(res, tries);
    }
    const answer = await limiter.check(req, caller ? `key:${caller}` : `address:${addressOf(req)}`);
    if (!answer.allowed) return refuse(res, answer);

    // Your own code starts here.
    return reply(res, 200, { hello: caller || 'visitor' }, answer.headers);
  } catch (err) {
    console.error('Request failed', err && err.code, err && err.message);
    if (isBusy(err)) return reply(res, 503, { error: 'try_again_later' }, { 'Retry-After': '5' });
    return reply(res, 500, { error: 'internal_error' });
  }
};
