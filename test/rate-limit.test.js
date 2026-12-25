'use strict';

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: sleep } = require('timers/promises');
const { inspect } = require('util');
const { setup } = require('./setup');
const { rateLimit, cleanUp, addressOf } = require('../functions/limited_api/rate-limit');

let app, req, clock, logged, n = 0;
const realError = console.error;

before(async () => {
  console.error = (...args) => logged.push(args.map((arg) => inspect(arg, { depth: 9 })).join(' '));
  app = await setup();
});
after(() => { app.stop(); console.error = realError; });
beforeEach(() => {
  app.reset();
  logged = [];
  clock = 1800000000000; // the start of a minute
  req = { headers: { ...app.fake.catalystHeaders } };
});

const make = (options) => rateLimit({ name: 'test', limit: 5, windowSeconds: 60, now: () => clock, log: (...args) => logged.push(args.join(' ')), ...options });
const together = (count, work) => Promise.all(Array.from({ length: count }, (_, i) => work(i)));
const allowed = (answers) => answers.filter((a) => a.allowed).length;
const writes = () => app.fake.calls.filter((c) => c.method !== 'GET' && c.path !== '/query').length;
const slots = () => app.fake.tables.RateSlots;
// A new address for tests that use the function, because its limiters remember full windows.
const newAddress = () => `198.51.100.${++n}`;

for (const mode of ['exact', 'approximate']) {
  test(`${mode}: one after the other, the limit is met and the headers count down`, async () => {
    const limiter = make({ mode });
    for (let i = 1; i <= 5; i++) {
      const answer = await limiter.check(req, 'key:a');
      assert.equal(answer.allowed, true);
      assert.deepEqual(answer.headers, { 'RateLimit-Policy': '"test";q=5;w=60', RateLimit: `"test";a=${5 - i};w=60` });
    }
    clock += 18000;
    const answer = await limiter.check(req, 'key:a');
    assert.equal(answer.status, 429);
    assert.deepEqual(answer.headers, { 'RateLimit-Policy': '"test";q=5;w=60', RateLimit: '"test";a=0;w=42', 'Retry-After': '42' });
  });

  test(`${mode}: callers, names and windows are counted apart`, async () => {
    const limiter = make({ mode, limit: 1 });
    assert.equal((await limiter.check(req, 'key:a')).allowed, true);
    assert.equal((await limiter.check(req, 'key:A')).allowed, true);
    assert.equal((await make({ mode, limit: 1, name: 'other' }).check(req, 'key:a')).allowed, true);
    assert.equal((await limiter.check(req, 'key:a')).allowed, false);
    clock += 59999;
    assert.equal((await limiter.check(req, 'key:a')).allowed, false);
    clock += 1;
    assert.equal((await limiter.check(req, 'key:a')).allowed, true);
  });

  test(`${mode}: when the store fails or hangs, the setting decides`, async () => {
    const down = { refuse: [false, 503, '5'], allow: [true, 200, undefined] };
    for (const [whenDown, wanted] of Object.entries(down)) {
      for (const problem of [() => 'busy', () => 'drop', () => new Promise(() => {})]) {
        app.fake.before = problem;
        const started = Date.now();
        const answer = await make({ mode, whenDown, timeoutMs: 800 }).check(req, 'key:a');
        assert.ok(Date.now() - started < 1500);
        assert.deepEqual([answer.allowed, answer.status, answer.headers['Retry-After']], wanted);
        assert.equal(answer.checked, false);
        assert.equal(answer.headers.RateLimit, undefined);
      }
    }
    assert.equal(logged.length, 6);
  });
}

test('exact: 40 requests at the same moment, 5 get through, in 5 rounds', async () => {
  for (let round = 0; round < 5; round++) {
    app.reset();
    // Hold the first inserts until all requests have seen an empty window.
    let waiting = 0;
    app.fake.before = async (call) => {
      if (!call.path.startsWith('/table') || waiting >= 40) return;
      waiting++;
      while (waiting < 40) await sleep(2);
    };
    const answers = await together(40, () => make({ timeoutMs: 20000 }).check(req, 'key:a'));
    assert.equal(allowed(answers), 5);
    assert.ok(answers.every((a) => a.checked));
    assert.deepEqual(slots().map((row) => Number(row.slot_no)).sort(), [1, 2, 3, 4, 5]);
  }
});

test('exact: as many requests as slots at the same moment all get through', async () => {
  const answers = await together(30, () => make({ limit: 30, timeoutMs: 20000 }).check(req, 'key:a'));
  assert.equal(allowed(answers), 30);
});

test('approximate: requests at the same moment get past the limit', async () => {
  let waiting = 0;
  app.fake.before = async (call) => {
    if (call.method !== 'PUT') return;
    waiting++;
    while (waiting < 20) await sleep(2);
  };
  assert.equal(allowed(await together(20, () => make({ mode: 'approximate', timeoutMs: 20000 }).check(req, 'key:a'))), 20);
  assert.equal([...app.fake.cache.values()][0].value, '1');
});

test('exact: a lost answer costs one slot, not two', async () => {
  let drops = 0;
  app.fake.after = (call) => (call.path.startsWith('/table') && !drops++ ? 'drop' : null);
  assert.equal((await make().check(req, 'key:a')).allowed, true);
  assert.equal(drops, 2);
  assert.equal(slots().length, 1);
});

test('exact: a real failure of the insert is not taken for a full window', async () => {
  app.fake.before = (call) => (call.path.startsWith('/table') ? 'busy' : null);
  const answer = await make().check(req, 'key:a');
  assert.deepEqual([answer.status, answer.checked], [503, false]);
});

test('a short 429 from Catalyst is waited out', async () => {
  let busy = 2;
  app.fake.before = () => (busy-- > 0 ? 'busy' : null);
  assert.equal((await make().check(req, 'key:a')).allowed, true);
});

test('a store that stays busy for longer is waited for, up to timeoutMs', async () => {
  let busy = 6;
  app.fake.before = () => (busy-- > 0 ? 'busy' : null);
  assert.equal((await make({ timeoutMs: 20000 }).check(req, 'key:a')).allowed, true);
  app.fake.before = () => 'busy';
  assert.equal((await make({ timeoutMs: 500 }).check(req, 'key:b')).status, 503);
  assert.match(logged.at(-1), /TOO_MANY_REQUESTS/); // the reason, and not only that time ran out
});

test('what a check costs: one read and one write, and nothing once the window is known to be full', async () => {
  const limiter = make();
  await limiter.check(req, 'key:a');
  assert.deepEqual([app.fake.calls.length, writes()], [2, 1]);
  await together(8, () => limiter.check(req, 'key:a'));
  const before = app.fake.calls.length;
  assert.equal(allowed(await together(50, () => limiter.check(req, 'key:a'))), 0);
  assert.equal(app.fake.calls.length, before);
  // Another process does not know it yet: one read, no write.
  const written = writes();
  assert.equal((await make().check(req, 'key:a')).status, 429);
  assert.deepEqual([app.fake.calls.length, writes()], [before + 1, written]);
});

test('a check that ran out of time stops its work', async () => {
  let release;
  app.fake.before = () => new Promise((resolve) => { release = resolve; });
  assert.equal((await make({ timeoutMs: 100 }).check(req, 'key:a')).status, 503);
  app.fake.before = null;
  release();
  await sleep(100);
  assert.equal(slots().length, 0);
});

test('the caller is stored as a hash, and values fit their columns', async () => {
  await make({ name: 'a'.repeat(30), limit: 300 }).check(req, `address:'; DROP ${'x'.repeat(5000)}`);
  assert.match(slots()[0].slot_key, /^[0-9a-f]{32}-\d{1,3}$/);
  await make({ mode: 'approximate', windowSeconds: 86400 }).check(req, 'key:a');
  const [[key, { hours }]] = app.fake.cache;
  assert.ok(key.length <= 50 && hours === 25);
});

test('settings without sense are refused at the start', () => {
  const bad = [{ limit: 0 }, { limit: 301 }, { limit: NaN }, { limit: 1.5 }, { windowSeconds: 0 }, { windowSeconds: 86401 }, { mode: 'fast' },
    { whenDown: 'maybe' }, { name: 'A"b' }, { name: undefined }];
  for (const options of bad) assert.throws(() => make(options), Error, JSON.stringify(options));
  make({ limit: 1000, mode: 'approximate' });
});

test('cleanup deletes windows that are over, and no others', async () => {
  const limiter = make({ limit: 300 });
  await limiter.check(req, 'key:a');
  const [row] = slots();
  for (let i = 0; i < 250; i++) slots().push({ ...row, ROWID: String(i + 1), slot_key: `old-${i}`, ends_at: String(clock - 60001) });
  slots().push({ ...row, ROWID: '900', slot_key: 'just-over', ends_at: String(clock - 1000) });
  assert.deepEqual(await cleanUp(req, { now: () => clock, batches: 2 }), { deleted: 200, more: true });
  assert.deepEqual(await cleanUp(req, { now: () => clock }), { deleted: 50, more: false });
  assert.deepEqual(slots().map((r) => r.slot_key), [row.slot_key, 'just-over']);
});

test('two cleanups at the same moment do not disturb each other', async () => {
  for (let i = 0; i < 50; i++) slots().push({ ROWID: String(i + 1), slot_key: `old-${i}`, window_key: 'w', slot_no: '1', token: 't', ends_at: '1' });
  await together(5, () => cleanUp(req));
  assert.equal(slots().length, 0);
});

test('the address is the last entry, and IPv6 is counted by its first half', () => {
  const of = (value) => addressOf({ headers: value === undefined ? {} : { 'x-forwarded-for': value } });
  assert.equal(of('1.1.1.1, 203.0.113.7'), '203.0.113.7');
  assert.equal(of('::ffff:203.0.113.7'), '203.0.113.7');
  assert.equal(of('2001:db8:1:2:3:4:5:6'), '2001:db8:1:2::/64');
  assert.equal(of('2001:0DB8:1:2::9'), '2001:db8:1:2::/64');
  assert.equal(of('2001:db8::9'), '2001:db8:0:0::/64');
  assert.equal(of('::1'), '0:0:0:0::/64');
  assert.equal(of(undefined), 'unknown');
});

test('the demo: a made-up address in front does not help, a key has its own count', async () => {
  const from = newAddress();
  const answers = [];
  for (let i = 0; i < 7; i++) answers.push(await app.call('/exact', { from: `10.0.0.${i}, ${from}` }));
  assert.deepEqual(answers.map((a) => a.status), [200, 200, 200, 200, 200, 429, 429]);
  const last = answers.at(-1);
  assert.deepEqual(last.body, { error: 'rate_limited' });
  assert.ok(Number(last.headers.get('retry-after')) > 0);
  assert.equal(last.headers.get('ratelimit-policy'), '"exact";q=5;w=86400');
  const withKey = await app.call('/exact', { from, key: 'shop-key' });
  assert.deepEqual([withKey.status, withKey.body], [200, { hello: 'shop' }]);
  assert.equal((await app.call('/approximate', { from })).status, 200);
});

test('the demo: wrong keys get 401, and 429 after 20 of them', async () => {
  const from = newAddress();
  const statuses = [];
  for (let i = 0; i < 22; i++) statuses.push((await app.call('/exact', { from, key: `wrong-${i}` })).status);
  assert.deepEqual([statuses[0], statuses[19], statuses[20], statuses[21]], [401, 401, 429, 429]);
  assert.equal((await app.call('/exact', { from, key: 'blog-key' })).status, 200);
});

test('the demo: other paths and methods, cleanup only with its key', async () => {
  assert.equal((await app.call('/')).status, 404);
  assert.equal((await app.call('/exact', { method: 'POST' })).status, 405);
  assert.equal((await app.call('/cleanup')).status, 405);
  assert.equal((await app.call('/cleanup', { method: 'POST' })).status, 401);
  assert.equal((await app.call('/cleanup', { method: 'POST', key: 'shop-key' })).status, 401);
  assert.deepEqual((await app.call('/cleanup', { method: 'POST', key: 'clean-key' })).body, { deleted: 0, more: false });
  app.fake.before = () => 'busy';
  assert.equal((await app.call('/cleanup', { method: 'POST', key: 'clean-key' })).status, 503);
});

test('the demo: a missing table gives 503, and no log has a key, a token or an address', async () => {
  const from = newAddress();
  const { RateSlots } = app.fake.tables;
  delete app.fake.tables.RateSlots;
  try {
    const answer = await app.call('/exact', { from, key: 'shop-key' });
    assert.deepEqual([answer.status, answer.body.error, answer.headers.get('retry-after')], [503, 'try_again_later', '5']);
    assert.equal((await app.call('/cleanup', { method: 'POST', key: 'clean-key' })).status, 500);
  } finally { app.fake.tables.RateSlots = RateSlots; }
  assert.ok(logged.length >= 2);
  for (const secret of ['shop-key', 'clean-key', 'fake-admin-token', from]) assert.ok(!logged.join('\n').includes(secret), secret);
});
