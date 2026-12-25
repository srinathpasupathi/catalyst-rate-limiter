# Rate limiter for functions on Catalyst by Zoho

Limits how many requests one API key, user or IP address can send to your Node.js function on [Catalyst by Zoho](https://catalyst.zoho.com/). It is one file, [`rate-limit.js`](functions/limited_api/rate-limit.js), that you copy into your own function, with a small demo function around it.

I work on Catalyst at Zoho. This is my own example, not an official Zoho product.

**About Catalyst by Zoho:** it is an [agent-ready, full-stack cloud](https://catalyst.zoho.com/). One project brings front-end hosting, functions, app hosting, databases, file storage, sign-in, jobs, events and AI services. Coding agents can work with it through [agent skills](https://catalyst.zoho.com/catalyst-agent-skills.html), an [MCP server](https://docs.catalyst.zoho.com/en/ai-toolkit/catalyst-mcp-server/overview/) and a [CLI mode without prompts](https://docs.catalyst.zoho.com/en/ai-toolkit/ni-cli/motivation/).

```js
const { rateLimit, addressOf } = require('./rate-limit');
const limiter = rateLimit({ name: 'orders', limit: 100, windowSeconds: 60 });

module.exports = async (req, res) => {
  const { allowed, status, headers } = await limiter.check(req, `address:${addressOf(req)}`);
  if (!allowed) { res.writeHead(status, headers); return res.end(); }
  // your code, and send `headers` with the answer
};
```

## Which way to limit

| What you need | Use |
|---|---|
| One limit for a whole API, or one per IP address, and the numbers can be the same for everybody | [API Gateway throttling](https://docs.catalyst.zoho.com/en/cloud-scale/help/api-gateway/key-concepts/). No code, no call to a store from your function, and a request that is refused does not reach it. It counts over a sliding window |
| A limit per API key or user that must hold, because each request costs you money or a contract says so | This file, `mode: 'exact'` |
| A rough brake per key, user or address, where some requests too many do no harm | This file, `mode: 'approximate'` |
| API keys that you create, rotate and revoke, with a limit for each | [catalyst-api-keys](https://github.com/srinathpasupathi/catalyst-api-keys), which has key management and its own limiter |

API Gateway is [an optional, paid component](https://docs.catalyst.zoho.com/en/cloud-scale/help/api-gateway/introduction/). You can use both: the gateway for addresses, this file for keys.

## Exact or approximate

| | `exact` | `approximate` |
|---|---|---|
| Where it counts | Data Store table `RateSlots` | Cache, default segment |
| How | Each window has as many slots as requests are allowed. An allowed request inserts one row into a unique column and so takes a slot | Reads a number, adds one and writes it back |
| Requests at the same moment | Not more than the limit, because a slot can be taken once | **More than the limit can get through**, with no upper bound. Two requests that read 7 both write 8 |
| An allowed request costs | 1 read and 1 write. More if somebody takes the same slot at the same moment | 1 read and 1 write |
| A refused request costs | 1 read, or nothing if this process has already seen the window full | The same |
| Left behind | One row for each allowed request. Needs a cleanup | Nothing to clean up. The number expires |
| Highest limit | 300 for each window, a setting of this file | 1,000,000 for each window, a setting of this file |

How far can the Cache way go over? With a limit of 5 and 20 or 40 requests at once, 13 to 15 got through in each of 10 rounds. With 20 or 40 checks started together inside one function, all of them got through. In the same tests, `exact` let 5 through every time.

How long does a check take? The median of 30 checks, one after the other, inside a function that was already running:

| | `exact` | `approximate` |
|---|---|---|
| Allowed | 36 to 38 ms | 33 to 34 ms |
| Refused, this process did not know yet that the window is full | 15 to 16 ms | 16 to 17 ms |
| Refused, this process knew it | less than 0.1 ms | less than 0.1 ms |

Many checks at once take longer: with 100 together in one function, the slowest took 0.4 to 0.8 seconds. Measured on 25 December 2026 in one project in the Development environment. Your numbers will differ. More in [RESULTS.md](RESULTS.md).

The two modes need the same number of calls. What you save with `approximate` is the table and its cleanup, and you can go above 300. **Neither is free: each allowed request waits for one read and one write.** If your own code is cheap, the limiter can cost more than what it protects.

## Status

Tested on 25 December 2026.

- **Live, in the Development environment** (India data centre, stack `node24`): both modes one after the other and under parallel load, the headers, made-up addresses, wrong and missing keys, `refuse` and `allow` with a missing table, and the cleanup with up to 1,100 old rows and two at once. With a limit of 5, `exact` let 5 requests through in each of 10 rounds with 20 or 40 at once. The numbers are in [RESULTS.md](RESULTS.md).
- **Only locally**, with 24 automated tests on Node 24: lost answers, a store that hangs, the change of window, and IPv6 addresses. The tests run the real `@zcatalyst` packages over HTTP against a small fake of the Catalyst API (`test/fake-catalyst.js`).
- **Not tested:** Production, other data centres, load over a longer time, a scheduler that calls `/cleanup`, and API Gateway in front.

## How it fits together

```
request --> who is it?  key:shop, user:123 or address:203.0.113.7
              |
              v
        limiter.check() --> window known to be full? --> 429, without a call
              |
              |-- exact:        read the taken slots, insert one that is free --> Data Store
              |-- approximate:  read the number, write number + 1 -------------> Cache
              v
        allowed: your code     full: 429 with Retry-After     no answer from the store: your setting
```

## Quickest way

Clone this repo, open it in Claude Code, Codex or Cursor, and paste the prompt from [PROMPT.md](PROMPT.md).

## Doing it yourself

You need a Catalyst project, Node 24 and the Catalyst CLI (`npm install -g zcatalyst-cli`, then `catalyst login`).

1. In the Catalyst console, open Data Store and create the table `RateSlots`. The names have to match exactly. For `approximate` alone you do not need it.

   | Column | Type | Settings |
   |---|---|---|
   | `slot_key` | Var Char, 40 | Is Mandatory, **Is Unique** |
   | `window_key` | Var Char, 32 | Is Mandatory |
   | `slot_no` | Int | Is Mandatory |
   | `token` | Var Char, 36 | Is Mandatory |
   | `ends_at` | BigInt | Is Mandatory |

   [Is Unique cannot be added later](https://docs.catalyst.zoho.com/en/cloud-scale/help/data-store/columns/), and `exact` does not hold without it. Remove all permissions of the App User role on the table: only the function needs it.

2. Link the folder to your project. Check afterwards that the content of `catalyst.json` is unchanged. The project ID is in the [General settings](https://docs.catalyst.zoho.com/en/getting-started/set-up-a-catalyst-project/general-settings/) of your project, and the org ID is part of the [console URL](https://docs.catalyst.zoho.com/en/getting-started/catalyst-organizations/).

   ```sh
   catalyst init --org YOUR_ORG_ID -p YOUR_PROJECT_ID -ni
   ```

3. Install and test.

   ```sh
   npm run setup
   npm test
   ```

4. Copy the config and make two keys, one for a caller and one for the cleanup. The copy is in `.gitignore`.

   ```sh
   cp functions/limited_api/catalyst-config.example.json functions/limited_api/catalyst-config.json
   npm run new-key
   npm run new-key
   ```

   | Variable | Meaning |
   |---|---|
   | `CALLER_KEYS` | A list such as `shop:HASH,blog:HASH`. Only the hashes go into the config |
   | `CLEANUP_KEY_HASH` | The hash of the key for `/cleanup` |
   | `RATE_LIMIT`, `WINDOW_SECONDS` | The limit of the demo. 5 requests in 60 seconds if you set nothing |
   | `WHEN_DOWN` | `refuse` or `allow`, see below |

5. Deploy.

   ```sh
   catalyst deploy --only functions:limited_api
   ```

6. Call `POST /cleanup` from a scheduler, for example every hour. One call deletes up to 1,000 rows. If the answer says `"more":true`, call it again at once.

## Trying it

Set `URL` to the function URL without a slash at the end.

```sh
curl -i "$URL/exact"                              # counted by address
curl -i "$URL/exact" -H "x-api-key: $CALLER_KEY"  # counted by key
curl -i "$URL/approximate"
curl -X POST "$URL/cleanup" -H "x-api-key: $CLEANUP_KEY"

npm run burst -- "$URL/exact" 20                  # 20 at once, counts the answers
```

The sixth request in a minute gets this:

```
HTTP/1.1 429
RateLimit-Policy: "exact";q=5;w=60
RateLimit: "exact";a=0;w=42
Retry-After: 42

{"error":"rate_limited"}
```

| Header | Meaning |
|---|---|
| `Retry-After` | Seconds until the window ends. The one that clients should follow |
| `RateLimit-Policy` | The rule: `q` requests in `w` seconds |
| `RateLimit` | What is left now: `a` requests, for `w` more seconds. A hint, because others may use the same key |

The two `RateLimit` headers follow [draft 12 of the IETF](https://www.ietf.org/archive/id/draft-ietf-httpapi-ratelimit-headers-12.txt) of 20 November 2026. **It is a draft and has changed before**: earlier versions had other parameter names, and many APIs use `X-RateLimit-...`. Check the [current state](https://datatracker.ietf.org/doc/draft-ietf-httpapi-ratelimit-headers/) before you promise it to your callers.

## Whom to count

The second argument of `check` is a text that you choose. It is stored as a hash.

| Text | Good for | Mind |
|---|---|---|
| `key:shop` | APIs for programs | Look the key up first. Count the name of the caller and never the unchecked value, or each made-up key gets a limit of its own |
| `user:123` | Signed-in people | Take the ID from Catalyst Authentication, not from the request |
| `address:203.0.113.7` | Requests without a key | A whole office can share one address, and one person can have several |

`addressOf(req)` takes the **last** entry of `x-forwarded-for`. Catalyst adds it there. The entries before it come from the caller and can be made up. For IPv6 it uses the first 64 bits, because one connection usually has all addresses that begin with them.

The demo also counts wrong keys by address: 20 in 10 minutes, then 429. This count is approximate.

## When the store does not answer

The Data Store or Cache can be busy or fail. The file repeats a call that Catalyst refused as too many. After 3 seconds (`timeoutMs`) `whenDown` decides:

- `refuse` (default): 503 with `Retry-After: 5`. Not a 429, because the caller did nothing wrong. Take this when a request costs you money.
- `allow`: the request goes through uncounted. Take this when being reachable is more important than the limit. Somebody who can overload the store then also gets past the limit.

`checked` in the answer of `check` is `false` in both cases, and the log has a line that begins with `Rate limit not checked`.

**A missing table or a wrong column name looks the same as a busy store.** With `allow`, every request then goes through and nothing is limited. After the first deploy, send one request more than the limit and look for the 429.

A 503 can also come from load alone. With 320 checks at once from 8 function calls, 1 of 2,560 ended in a 503 in 8 rounds. In the round straight after a deploy, 199 of 320 did, because the store did not answer in 3 seconds. If that is too many for you, raise `timeoutMs`.

## Two kinds of 429

| | From this limiter | From Catalyst |
|---|---|---|
| Why | One caller sent more than you allow | By default, Catalyst answers 429 when too many requests run at once in the project, or when an API Gateway limit is reached |
| How to tell | Body `{"error":"rate_limited"}` and a `RateLimit-Policy` header | Neither. When too many run at once, the code is `TOO_MANY_REQUESTS` |
| Did your function run? | Yes | No |
| What the client should do | Wait for `Retry-After` | Wait a moment and try again, a bit longer each time |

This limiter does not protect you from the second kind: each request that it refuses has already started your function.

## Things that can catch you out

- **Fixed windows allow a double burst.** With 100 a minute, a caller can send 100 at the end of one minute and 100 at the start of the next. If that hurts, use half the limit. API Gateway counts over a sliding window.
- **All refused clients come back at the same moment**, when the window ends. Let clients add a random second or two.
- **A lost answer counts.** If a request took a slot and your code then failed, the slot stays taken. If the store was too slow, a slot can be used by a request that got a 503.
- **The clocks of two processes can differ a little.** At the change of a window, some requests may count in the old one and some in the new one.
- **Lowering `limit` is not exact for the window that is running.** The slots that are taken stay taken, but some of the lower numbers can still be free. The next window is right again. Changing `windowSeconds` starts new windows.
- **Give each limit its own `name`.** Two limits with the same name, window and caller share their count.
- **The table grows without the cleanup.** 10 callers with 100 requests a minute leave up to 1.4 million rows a day. For that, take API Gateway or `approximate`.
- **A hash of an address is not anonymous.** There are few enough IPv4 addresses to try them all. Treat the table as personal data and clean it up.
- **Node 20 breaks this without an error.** The `@zcatalyst/*` 1.x packages need Node 22 or later. On Node 20, npm installs 0.0.x versions instead and says nothing. Use Node 24 and `npm run setup`, which uses the lockfile.
- **A deploy replaces the environment variables** with those in `catalyst-config.json`. Keep the file complete.
- **Browsers hide these headers from other sites.** If a page on another domain should read them, list them in `Access-Control-Expose-Headers`.

## When not to use this

- API Gateway throttling is enough. See the table at the top.
- You want protection against an attack with a great many requests. Each one still starts your function.
- You count something to bill for it. Write down what was used, and do not derive it from a limiter.
- You need several hundred requests a second for one key. Every one reads and writes, and this has not been measured.

## Limits

Limits of Catalyst itself that this repo mentions are defaults or what one test project showed, not fixed ceilings. Catalyst support can raise soft limits on request: write to support@zohocatalyst.com with your project, the limit and the number you need. See [Catalyst limits and how to raise them](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).

## Related examples

- [catalyst-api-keys](https://github.com/srinathpasupathi/catalyst-api-keys): add API keys and rate limits to an API
- [catalyst-feature-flags](https://github.com/srinathpasupathi/catalyst-feature-flags): switch features on for some users without a deployment
- [catalyst-url-shortener](https://github.com/srinathpasupathi/catalyst-url-shortener): make short links and count clicks
- [catalyst-audit-log](https://github.com/srinathpasupathi/catalyst-audit-log): record who did what, and notice later changes

All examples, sorted by what you want to build: [catalyst-examples](https://github.com/srinathpasupathi/catalyst-examples).

## License

[MIT](LICENSE)
