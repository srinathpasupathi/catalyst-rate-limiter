'use strict';

const http = require('http');
const { createHash } = require('crypto');
const { startFake } = require('./fake-catalyst');

// The table from the README.
const schema = {
  RateSlots: {
    slot_key: { max: 40, unique: true, mandatory: true },
    window_key: { max: 32, mandatory: true },
    slot_no: { type: 'int', mandatory: true },
    token: { max: 36, mandatory: true },
    ends_at: { type: 'int', mandatory: true }
  }
};
const hash = (key) => createHash('sha256').update(key).digest('hex');

// Runs the real function behind a local server, with the fake behind the real SDK.
async function setup() {
  const fake = await startFake(schema);
  Object.assign(process.env, {
    CALLER_KEYS: `shop:${hash('shop-key')}, blog:${hash('blog-key')}`, CLEANUP_KEY_HASH: hash('clean-key'),
    RATE_LIMIT: '5', WINDOW_SECONDS: '86400', WHEN_DOWN: 'refuse'
  });
  const handler = require('../functions/limited_api');
  const server = http.createServer((req, res) => { Object.assign(req.headers, fake.catalystHeaders); handler(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  return {
    fake, url,
    async call(path, { key, method = 'GET', from = '203.0.113.1' } = {}) {
      const res = await fetch(url + path, { method, headers: { 'x-forwarded-for': from, ...(key && { 'x-api-key': key }) } });
      return { status: res.status, headers: res.headers, body: await res.json() };
    },
    reset() { fake.tables.RateSlots = []; fake.cache.clear(); fake.calls.length = 0; fake.before = fake.after = null; },
    stop() { fake.stop(); server.closeAllConnections(); server.close(); }
  };
}

module.exports = { setup };
