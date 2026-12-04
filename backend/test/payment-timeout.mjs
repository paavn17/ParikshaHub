import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

const api = `http://127.0.0.1:${process.env.PORT ?? 3000}/api/applications`;
const gateway = process.env.PAYMENT_GATEWAY_URL;
const gatewayHeaders = { Authorization: `Bearer ${process.env.PAYMENT_GATEWAY_TOKEN}` };
const json = { "Content-Type": "application/json" };

async function checked(url, status, options) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(8000) });
  assert.equal(response.status, status, `${url} expected ${status}, got ${response.status}`);
  return response;
}

async function waitFor(check) {
  const until = Date.now() + 15000;
  while (Date.now() < until) {
    const result = await check();
    if (result) return result;
    await delay(250);
  }
  throw new Error("Timed out waiting for the payment scenario");
}

const signup = await checked(`${api}/auth/signup`, 201, {
  method: "POST", headers: json,
  body: JSON.stringify({
    email: `payment-scenario-${randomUUID()}@example.test`,
    password: "scenario-password",
  }),
});
const { account } = await signup.json();
const candidateHeaders = { Cookie: signup.headers.get("set-cookie").split(";")[0] };
const pay = () => checked(`${api}/fee`, 200, {
  method: "POST", headers: { ...candidateHeaders, ...json }, body: "{}",
}).then((response) => response.json());
const getFee = () => checked(`${api}/fee`, 200, { headers: candidateHeaders }).then((response) => response.json());
const getCharges = () => checked(`${gateway}/test/charges/${account.id}`, 200, {
  headers: gatewayHeaders,
}).then((response) => response.json()).then(({ charges }) => charges);

assert.equal((await getFee()).status, "not_submitted");

const application = new FormData();
for (const [field, value] of Object.entries({
  fullName: "Payment Scenario Candidate",
  dateOfBirth: "2000-01-01",
  firstDistrict: "1",
  secondDistrict: "2",
  thirdDistrict: "3",
})) {
  application.set(field, value);
}
application.set("photo", new Blob([
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR9sAAAAASUVORK5CYII=", "base64"),
], { type: "image/png" }), "scenario.png");
await checked(`${api}/application`, 200, {
  method: "PUT", headers: candidateHeaders, body: application,
});
assert.deepEqual(await getFee(), { status: "unpaid", amountPaise: 50000 });

await checked(`${gateway}/test/timeout/${account.id}`, 204, { method: "POST", headers: gatewayHeaders });
assert.equal((await pay()).status, "pending", "The gateway timeout should keep the payment pending.");
await checked(`${api}/fee/callback`, 401, { method: "POST", headers: json, body: "{}" });

const first = await waitFor(async () => {
  const charges = await getCharges();
  return charges.length === 1 && charges[0].deliveredCallbacks === 1 && charges[0];
});
const paid = await getFee();
assert.equal(paid.status, "paid");
assert.equal(paid.amountPaise, 50000);
assert.ok(first.duplicateScheduledAt - Date.now() > 55 * 60 * 1000);

await checked(`${gateway}/test/advance-duplicate/${first.reference}`, 204, {
  method: "POST", headers: gatewayHeaders,
});
await waitFor(async () => {
  const charges = await getCharges();
  return charges.length === 1 && charges[0].deliveredCallbacks === 2;
});

assert.deepEqual(await getFee(), paid, "The late duplicate must preserve the original payment.");
for (const retried of await Promise.all([pay(), pay(), pay()])) assert.deepEqual(retried, paid);
assert.deepEqual((await getCharges()).map(({ reference }) => reference), [first.reference]);
console.log("Scenario 1 passed: one charge, two success callbacks, and an unchanged paid record after retries.");
