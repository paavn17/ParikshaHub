import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import express, { type ErrorRequestHandler } from "express";
import { createClient } from "redis";
import { examFeePaise, isUuid, signCallback } from "./payment-contract.js";

const redisUrl = process.env.REDIS_URL;
const callbackUrl = process.env.PAYMENT_CALLBACK_URL;
const gatewayToken = process.env.PAYMENT_GATEWAY_TOKEN;
const callbackSecret = process.env.PAYMENT_CALLBACK_SECRET;
if (!redisUrl || !callbackUrl || !gatewayToken || !callbackSecret) {
  throw new Error("Payment simulator configuration is required");
}

const redis = createClient({ url: redisUrl, disableOfflineQueue: true });
redis.on("error", (error) => console.error("Payment simulator Redis error", error.name));
await redis.connect();

const oneHour = 60 * 60 * 1000;
const callbackQueue = "payment-gateway:callbacks";
const receiptKey = (reference: string) => `payment-gateway:receipt:${reference}`;
const chargesKey = (accountId: string) => `payment-gateway:charges:${accountId}`;
const deliveriesKey = (reference: string) => `payment-gateway:deliveries:${reference}`;
const faultKey = (accountId: string) => `payment-gateway:timeout:${accountId}`;

// A new charge and its callback jobs are committed together.
const chargeOnce = `
  local existing = redis.call("GET", KEYS[1])
  if existing then return { existing, "0" } end
  local fault = redis.call("GET", KEYS[3])
  redis.call("SET", KEYS[1], ARGV[1])
  redis.call("SADD", KEYS[2], ARGV[2])
  if fault then
    redis.call("DEL", KEYS[3])
    redis.call("ZADD", KEYS[4], ARGV[4], ARGV[2] .. ":first")
    redis.call("ZADD", KEYS[4], ARGV[5], ARGV[2] .. ":duplicate")
    return { ARGV[1], "1" }
  end
  redis.call("ZADD", KEYS[4], ARGV[3], ARGV[2] .. ":first")
  return { ARGV[1], "0" }
`;

const app = express();
app.disable("x-powered-by");

app.get("/health", async (_request, response) => {
  await redis.ping();
  response.json({ status: "ready" });
});

app.use((request, response, next) => {
  if (request.get("authorization") !== `Bearer ${gatewayToken}`) {
    response.sendStatus(401);
    return;
  }
  next();
});
app.use(express.json({ limit: "2kb" }));

app.post("/payments", async (request, response) => {
  const { reference, accountId, amountPaise } = request.body ?? {};
  if (!isUuid(reference) || !isUuid(accountId) || amountPaise !== examFeePaise) {
    response.status(400).json({ error: "Invalid simulator payment request." });
    return;
  }

  const receipt = JSON.stringify({ reference, chargeId: randomUUID(), amountPaise });
  const now = Date.now();
  const firstAfterTimeout = now + 4000;
  const [savedReceipt, timedOut] = await redis.eval(chargeOnce, {
    keys: [receiptKey(reference), chargesKey(accountId), faultKey(accountId), callbackQueue],
    arguments: [receipt, reference, String(now), String(firstAfterTimeout), String(firstAfterTimeout + oneHour)],
  }) as [string, string];

  if (timedOut === "1") await delay(3500);
  response.type("json").send(savedReceipt);
});

app.get("/payments/:reference", async (request, response) => {
  const receipt = await redis.get(receiptKey(request.params.reference));
  if (!receipt) {
    response.sendStatus(404);
    return;
  }
  response.type("json").send(receipt);
});

app.post("/test/timeout/:accountId", async (request, response) => {
  const accountId = request.params.accountId;
  if (!isUuid(accountId)) {
    response.sendStatus(400);
    return;
  }
  await redis.set(faultKey(accountId), "1", { expiration: { type: "EX", value: 300 } });
  response.sendStatus(204);
});

app.get("/test/charges/:accountId", async (request, response) => {
  const references = await redis.sMembers(chargesKey(request.params.accountId));
  const charges = await Promise.all(references.map(async (reference) => ({
    reference,
    deliveredCallbacks: await redis.sCard(deliveriesKey(reference)),
    duplicateScheduledAt: await redis.zScore(callbackQueue, `${reference}:duplicate`),
  })));
  response.json({ charges });
});

app.post("/test/advance-duplicate/:reference", async (request, response) => {
  const job = `${request.params.reference}:duplicate`;
  const advanced = await redis.zAdd(callbackQueue, { score: Date.now(), value: job }, { condition: "XX", CH: true });
  response.sendStatus(advanced === 1 ? 204 : 404);
});

const handleError: ErrorRequestHandler = (error, _request, response, _next) => {
  console.error("Payment simulator request failed", error instanceof Error ? error.name : "Unknown error");
  response.sendStatus(503);
};
app.use(handleError);

async function deliverCallback(job: string) {
  const [reference] = job.split(":");
  const receipt = await redis.get(receiptKey(reference));
  if (!receipt) throw new Error("Queued callback has no receipt");

  try {
    const response = await fetch(callbackUrl!, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Gateway-Signature": signCallback(receipt, callbackSecret!),
      },
      body: receipt,
      signal: AbortSignal.timeout(5000),
    });
    await response.body?.cancel();
    if (response.ok) {
      await redis.multi().zRem(callbackQueue, job).sAdd(deliveriesKey(reference), job).exec();
      return;
    }
  } catch {
    // Leave the callback queued if the consumer is unreachable.
  }
  await redis.zAdd(callbackQueue, { score: Date.now() + 2000, value: job }, { condition: "XX" });
}

let delivering = false;
const timer = setInterval(async () => {
  if (delivering || !redis.isReady) return;
  delivering = true;
  try {
    const jobs = await redis.zRangeByScore(callbackQueue, 0, Date.now(), { LIMIT: { offset: 0, count: 20 } });
    await Promise.allSettled(jobs.map(deliverCallback));
  } catch (error) {
    console.error("Could not scan the callback queue", error instanceof Error ? error.name : "Unknown error");
  } finally {
    delivering = false;
  }
}, 250);

const port = Number(process.env.PORT ?? 3001);
const server = app.listen(port, "0.0.0.0", () => console.log(`Payment simulator listening on port ${port}`));

function shutdown() {
  clearInterval(timer);
  server.close(() => {
    void redis.close();
  });
}
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
