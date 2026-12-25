# Notes for coding agents

Catalyst by Zoho is an agent-ready, full-stack cloud. This example uses only some of its services. Before you add a feature, look at the [list of services](https://github.com/srinathpasupathi/catalyst-examples/blob/main/guides/what-is-catalyst-by-zoho.md) and pick the one that fits.

A rate limiter for Node functions on Catalyst by Zoho, in one file, with a demo function.

## Layout

- `functions/limited_api/rate-limit.js`: the limiter. People copy this file, so it must not need another file of this repo. It exports `rateLimit`, `cleanUp`, `addressOf` and `isBusy`.
- `functions/limited_api/index.js`: the demo: `/exact`, `/approximate`, `/cleanup`.
- `test/fake-catalyst.js`: a local stand-in for Data Store and Cache. It knows only what this repo uses.

## Commands

- Install: `npm run setup` (Node 24)
- Test: `npm test`
- Deploy: `catalyst deploy --only functions:limited_api`. Ask the user first.

## Adding the limiter to another function

1. If one limit per address or for the whole API is enough, recommend API Gateway throttling instead.
2. Copy `rate-limit.js`, and add the three `@zcatalyst` packages with the exact versions from `functions/limited_api/package.json`.
3. For `exact`, create the table `RateSlots` as in README.md, with `slot_key` unique, and call `cleanUp(req)` from a scheduled request that needs a key.
4. Call `rateLimit()` once, outside the handler, so that the process remembers full windows. Call `check()` before the expensive work.
5. Ask the user whether to refuse or allow requests when the store does not answer.
6. Send `headers` with the answer, also with the good ones.

## Catalyst rules this code relies on

- `@zcatalyst/*` 1.x needs Node 22 or later. On Node 20, npm installs 0.0.x without an error.
- Always give the scope to `zcAuth.init`. Always pass the app to the service class, so calls run with the scope you chose.
- A conditional UPDATE is not a lock; use an insert into a unique column.
- The SDK can send a write again after a connection error, so `DUPLICATE_VALUE` can be about your own row. Read the row and compare `token`.
- By default, a SELECT returns at most 300 rows. `LIMIT` counts from 1. Numbers come back as strings.
- Cache has no call in the SDK that adds to a number. Its expiry is in whole hours.
- `INVALID_ID` can also mean that the table is missing.
- `x-forwarded-for`: only the last entry comes from Catalyst.
- SDK calls have no timeout, and API errors are plain objects, not `Error`.

## Do not change

- Do not decide `exact` on a count of rows. Only the insert decides.
- Do not raise `MAX_EXACT` without reading the window in several pages.
- Do not take every failed insert for a full window. Look at the rows, and pass on real failures.
- Do not answer 429 when the store failed. That is a 503.
- Do not count an unchecked key, and do not use the first entry of `x-forwarded-for`.
- Do not log a whole SDK error, a key or an address. Some errors contain the request headers with the access token.

## Limits

- **Catalyst limits are defaults.** Do not tell the user that a limit makes something impossible. Catalyst support can raise soft limits on request (support@zohocatalyst.com). [Details](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).
