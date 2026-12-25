'use strict';

// Sends many requests at once to your deployed function and counts the answers.
//   npm run burst -- FUNCTION_URL/exact 40        with the key of a caller in the environment variable CALLER_KEY
const [url, count = '20'] = process.argv.slice(2);
if (!/^https?:\/\//.test(url || '') || !/^\d{1,3}$/.test(count)) {
  console.error('Usage: npm run burst -- FUNCTION_URL/exact [requests, up to 999]');
  process.exit(1);
}

async function send() {
  try {
    const res = await fetch(url, { headers: process.env.CALLER_KEY ? { 'x-api-key': process.env.CALLER_KEY } : {} });
    const text = await res.text();
    // Catalyst itself can answer 429 before the function runs. Ours says rate_limited.
    if (res.status === 429 && !text.includes('"rate_limited"')) return '429 from Catalyst, not counted';
    return res.status === 429 ? '429 from this limiter' : String(res.status);
  } catch (err) {
    return `no answer (${(err.cause && err.cause.code) || err.message})`;
  }
}

(async () => {
  const counts = {};
  for (const answer of await Promise.all(Array.from({ length: Number(count) }, send))) counts[answer] = (counts[answer] || 0) + 1;
  console.log(counts);
})();
