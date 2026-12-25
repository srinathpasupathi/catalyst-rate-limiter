# Test results

Measured on 25 December 2026 in the Development environment. One short session with made-up callers, so these are observations, not guarantees. Other tests ran in the same project at the same time.

## Setup

| | |
|---|---|
| Data centre | India |
| Function | Advanced I/O, stack `node24` |
| Packages | `@zcatalyst/auth` 1.0.1, `@zcatalyst/datastore` 1.0.0, `@zcatalyst/cache` 1.0.0 |
| Table | As in the README, with no permissions for the App User role |
| Settings | `RATE_LIMIT` 5, `WINDOW_SECONDS` 3600 |

```bash
npm run setup && npm test      # 24 tests, 24 passed
catalyst deploy --only functions:limited_api
```

For the tests inside one function, a second function with a copy of `rate-limit.js` started all checks together with `Promise.all`. Each check had a limiter of its own, so none of them knew that a window was full. That function is not in this repo.

## Exact, over HTTP

```bash
CALLER_KEY=... npm run burst -- "$URL/exact" 20
```

A new caller for each round. The last column is Catalyst's own answer, given before the function runs.

| Round | Sent at once | Allowed | 429 from the limiter | 429 from Catalyst |
|---|---|---|---|---|
| 1 | 20 | 5 | 8 | 7 |
| 2 | 40 | 5 | 9 | 26 |
| 3 | 20 | 5 | 11 | 4 |
| 4 | 40 | 5 | 11 | 24 |
| 5 | 20 | 5 | 10 | 5 |
| 6 | 40 | 5 | 10 | 25 |
| 7 | 20 | 5 | 12 | 3 |
| 8 | 40 | 5 | 11 | 24 |
| 9 | 20 | 5 | 10 | 5 |
| 10 | 40 | 5 | 11 | 24 |

16 more rounds with one caller at a time also let in 5 each. When three callers sent 20 at the same moment, 5, 4 and 5 got in. For the one with 4, Catalyst had refused the other 16 itself.

## Exact, inside one function

| Limit | Checks at once | Rounds | Allowed |
|---|---|---|---|
| 5 | 20 | 5 | 5 in every round |
| 5 | 40 | 5 | 5 in every round |
| 5 | 100 | 1 | 5 |
| 20 | 20 | 3 | 20 in every round |
| 30 | 40 | 2 | 30 in every round |
| 100 | 100 | 2 | 100 in every round |
| 100 | 320, from 8 function calls with the same caller | 1 | 100 in total |

No check in this table ended in a 503.

## A busy Data Store

8 function calls at the same moment, each with 40 checks and a caller of its own, limit 40. All 320 checks should be allowed.

| Version | Rounds | 503 |
|---|---|---|
| Gives up after 4 tries | 1 | 34 of 320, all with `TOO_MANY_REQUESTS` |
| Tries again until `timeoutMs`, as in this repo | 1, straight after a deploy | 199 of 320, no answer within 3 seconds |
| The same | 8 | 1 of 2,560 |

The slowest check in the last 8 rounds took 1.9 to 3.0 seconds.

## Approximate

| Limit | Sent at once | Rounds | Allowed |
|---|---|---|---|
| 5 | 20 over HTTP | 5 | 15, 15, 14, 14, 13 |
| 5 | 40 over HTTP | 5 | 15, 15, 14, 15, 15 |
| 5 | 20 inside one function | 3 | 20, 20, 20 |
| 5 | 40 inside one function | 3 | 40, 40, 40 |

## How long a check takes

Inside a function that was already running, one check after the other, 30 for each number, 3 runs. Milliseconds.

| | Exact, median | Approximate, median |
|---|---|---|
| Allowed | 37.8, 38, 36 | 34.3, 33.2, 33.7 |
| Refused after one read | 14.8, 16, 15.4 | 17.1, 16.6, 16 |
| Refused from memory | less than 0.1 | less than 0.1 |

While one window filled from 30 to 260 rows, an allowed exact check kept taking 38 ms (three medians: 38.2, 37.7 and 37.9).

## Headers, addresses and keys

```text
HTTP 429
ratelimit-policy: "exact";q=5;w=3600
ratelimit: "exact";a=0;w=2257
retry-after: 2257
{"error":"rate_limited"}
```

| Check | Result |
|---|---|
| The three headers | Arrived unchanged, with the quotes |
| Another made-up `x-forwarded-for` with each request | Catalyst added the real address at the end. The count went on, and the 429 came after the 5th request |
| 22 wrong keys from one address, with made-up addresses in front | 20 times 401, then 429 |
| A key with quotes and SQL, a key with 6,000 characters | 401 |
| `/constructor`, `/__proto__`, `/` | 404 |
| `POST /exact`, `GET /cleanup` | 405 with `Allow` |
| `/cleanup` without a key or with the key of a caller | 401 |
| Log of the function | No key, no hash of a key and no address in the messages read |

## The store does not answer

The table name in the deployed copy was wrong on purpose.

| Setting | `/exact` | `/approximate` | `/cleanup` |
|---|---|---|---|
| `refuse` | 503, `Retry-After: 5` | 200, it does not need the table | 500 |
| `allow` | 200 for 7 of 7 requests, without a `RateLimit` header | not tried | 500 |

## Cleanup

| Old rows | Calls | Answer | Old rows left |
|---|---|---|---|
| 350 | 1 | `{"deleted":350,"more":false}` | 0 |
| 1,100 | 2, one after the other | 1,000 with `more: true`, then 100 | 0 |
| 400 | 2 at once, 4 rounds | both 200, both say 400 | 0 in every round |

The rows of running windows stayed. Two cleanups at the same moment can both count the same rows, so do not add up `deleted`.

## Not tested live

- Lost answers, a store that hangs, the change of window, and IPv6 callers. Local tests cover them.
- Production, other data centres, load over a longer time, a scheduler that calls `/cleanup`, and API Gateway in front.
