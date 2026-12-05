import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";

const api = "http://127.0.0.1:5173/api/applications";
const email = process.env.LOAD_CANDIDATE_EMAIL;
const password = process.env.LOAD_CANDIDATE_PASSWORD;
assert.ok(email && password, "Set LOAD_CANDIDATE_EMAIL and LOAD_CANDIDATE_PASSWORD for a demo candidate with a released result.");

const login = await fetch(api + "/auth/login", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ email, password }),
  signal: AbortSignal.timeout(10000),
});
assert.equal(login.status, 200, "Demo candidate login failed.");
const headers = { Cookie: login.headers.get("set-cookie").split(";")[0] };

async function result() {
  const response = await fetch(api + "/scoring/me", { headers, signal: AbortSignal.timeout(10000) });
  if (!response.ok) return false;
  const body = await response.json();
  return body.publication?.released === true && Boolean(body.result?.rank);
}

assert.ok(await result(), "Prepare a released result for this candidate first.");
const results = [];
const requests = 300;
for (const concurrency of [1, 10, 25, 50]) {
  const latencies = [];
  let failures = 0;
  let next = 0;
  const started = performance.now();
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (next++ < requests) {
      const start = performance.now();
      try {
        if (!await result()) failures++;
      } catch {
        failures++;
      }
      latencies.push(performance.now() - start);
    }
  }));
  const seconds = (performance.now() - started) / 1000;
  latencies.sort((a, b) => a - b);
  const percentile = (value) => Number(latencies[Math.ceil(latencies.length * value) - 1].toFixed(1));
  results.push({
    concurrency,
    requests,
    successesPerSecond: Number(((requests - failures) / seconds).toFixed(1)),
    p50ms: percentile(0.5),
    p95ms: percentile(0.95),
    failures,
  });
}
console.table(results);
assert.equal(results.reduce((total, row) => total + row.failures, 0), 0, "Some lookups failed.");
