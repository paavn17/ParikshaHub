import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import pg from "pg";

const app = process.env.APPLICATIONS_API_URL + "/api/applications";
const scanner = "http://127.0.0.1:3010/api/scanning";
const database = new pg.Pool({ connectionString: process.env.SCANNING_DATABASE_URL });
const storage = new S3Client({ endpoint: process.env.S3_ENDPOINT, forcePathStyle: true });
const run = promisify(execFile);
const json = { "Content-Type": "application/json" };
const photo = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR9sAAAAASUVORK5CYII=", "base64");

async function checked(url, expected, options = {}) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(30000) });
  assert.equal(response.status, expected, `${url} responded ${response.status}, expected ${expected}`);
  return response;
}

function post(data, headers = {}) {
  return { method: "POST", headers: { ...headers, ...json }, body: JSON.stringify(data) };
}

async function waitFor(check) {
  const limit = Date.now() + 45000;
  while (Date.now() < limit) {
    const result = await check();
    if (result) return result;
    await delay(500);
  }
  throw new Error("Timed out waiting for the scan fixture");
}

async function prepareCandidate(runId, index) {
  const signup = await checked(`${app}/auth/signup`, 201, post({
    email: `scan-scenario-${runId}-${index}@example.test`, password: "scenario-password",
  }));
  const { account } = await signup.json();
  const headers = { Cookie: signup.headers.get("set-cookie").split(";")[0] };
  const application = new FormData();
  for (const [key, value] of Object.entries({
    fullName: "Synthetic Scanning Candidate", dateOfBirth: "2000-01-01",
    firstDistrict: "1", secondDistrict: "2", thirdDistrict: "3",
  })) application.set(key, value);
  application.set("photo", new Blob([photo], { type: "image/png" }), "photo.png");
  await checked(`${app}/application`, 200, { method: "PUT", headers, body: application });
  await checked(`${app}/fee`, 200, post({}, headers));
  await waitFor(async () => {
    const fee = await (await checked(`${app}/fee`, 200, { headers })).json();
    return fee.status === "paid";
  });
  return { id: account.id, headers };
}

async function canonical(candidateIds) {
  const { rows } = await database.query(`
    SELECT candidate_id, sha256, object_key, received_at FROM scanned_sheets
    WHERE candidate_id = ANY($1::uuid[]) ORDER BY candidate_id
  `, [candidateIds]);
  return rows;
}

const hubOne = process.env.SCAN_HUB_TOKEN;
const hubTwo = process.env.SCAN_HUB_2_TOKEN;
const id = randomUUID();
const batchUrl = `${scanner}/batches/${id}`;

function authorization(token) {
  return { Authorization: `Bearer ${token}` };
}

async function simulate(seats, token, flags, batchId = id) {
  return run(process.execPath, [
    "backend/dist/scanning-hub.js", "--batch-id", batchId,
    ...seats.flatMap((seat) => ["--seat", `${seat.centre},${seat.shift},${seat.seatNumber}`]), ...flags,
  ], {
    env: { ...process.env, SCANNING_API_URL: "http://127.0.0.1:3010", SCAN_HUB_TOKEN: token },
    timeout: 45000,
  });
}

try {
  assert.ok(hubOne && hubTwo);
  const login = await checked(`${app}/auth/login`, 200, post({
    email: "admin@parikshahub.test", password: process.env.DEMO_ADMIN_PASSWORD ?? "pariksha-local-admin",
  }));
  const admin = { Cookie: login.headers.get("set-cookie").split(";")[0] };
  const initial = await (await checked(`${app}/allocation/run`, 200, { headers: admin })).json();
  assert.equal(initial.run, null, "Run this scenario against a fresh, isolated Compose project.");
  const candidates = await Promise.all([1, 2].map((index) => prepareCandidate(id, index)));
  await checked(`${app}/allocation/run`, 202, post({}, admin));
  await waitFor(async () => {
    const { run } = await (await checked(`${app}/allocation/run`, 200, { headers: admin })).json();
    assert.notEqual(run.status, "failed");
    if (run.status !== "completed") return false;
    assert.equal(run.eligibleCount, 2);
    return true;
  });
  const seats = await Promise.all(candidates.map(async ({ headers }) => {
    const { assignment } = await (await checked(`${app}/allocation/me`, 200, { headers })).json();
    assert.ok(assignment);
    return assignment;
  }));

  await checked(batchUrl, 401);
  assert.match((await simulate(seats, hubOne, ["--stop-after", "1"])).stdout, /1\/2 sheets received/);
  const interrupted = await (await checked(batchUrl, 200, { headers: authorization(hubOne) })).json();
  assert.deepEqual(interrupted.pending, [2]);
  assert.equal((await canonical(candidates.map(({ id }) => id))).length, 1);
  await checked(batchUrl, 404, { headers: authorization(hubTwo) });

  assert.match((await simulate(seats, hubOne, [])).stdout, /2\/2 sheets received/);
  const original = await canonical(candidates.map(({ id }) => id));
  assert.equal(original.length, 2);
  assert.equal(original[0].sha256, createHash("sha256").update(photo).digest("hex"));

  assert.match((await simulate(seats, hubTwo, [])).stdout, /2\/2 sheets received/);
  assert.match((await simulate(seats, hubTwo, ["--replay"])).stdout, /2\/2 sheets received/);
  assert.deepEqual(await canonical(candidates.map(({ id }) => id)), original);
  for (const sheet of original) {
    const objects = await storage.send(new ListObjectsV2Command({
      Bucket: process.env.SCANNED_SHEETS_BUCKET, Prefix: `answer-sheets/${sheet.candidate_id}/`,
    }));
    assert.equal(objects.KeyCount, 1);
    assert.equal(objects.Contents[0].Key, sheet.object_key);
  }
  console.log("Scenario 7 passed: interrupted upload resumed and repeated uploads from the second hub kept one file per candidate.");

  if (process.argv.includes("--scoring")) {
    const scoring = `${app}/scoring`;
    async function scoringState() {
      return (await checked(`${scoring}/admin`, 200, { headers: admin })).json();
    }
    async function result(candidate) {
      return (await (await checked(`${scoring}/me`, 200, { headers: candidate.headers })).json()).result;
    }
    async function completed(id) {
      await waitFor(async () => {
        const { run } = await scoringState();
        return run?.id === id && !!run.finishedAt && run.resultCount === candidates.length;
      });
    }

    await waitFor(async () => (await scoringState()).sheetCount === candidates.length);
    await checked(`${scoring}/admin`, 403, { headers: candidates[0].headers });
    const first = await (await checked(`${scoring}/runs`, 202, post({}, admin))).json();
    await completed(first.id);
    const baseline = await Promise.all(candidates.map(result));
    assert.ok(baseline.every(({ keyVersion }) => keyVersion === 1));

    const blankQuestion = Array.from({ length: 150 }, (_, index) => index + 1)
      .find((number) => number > 12 && (number - 1 + seats[0].seatNumber) % 7 === 0);
    const correction = {
      expectedVersion: 1,
      changes: [
        { question: 2, accepted: ["B", "C"], dropped: false },
        { question: 3, accepted: ["C", "D"], dropped: false },
        { question: 12, accepted: ["B", "C"], dropped: false },
        { question: blankQuestion, accepted: [], dropped: true },
      ],
    };
    await checked(`${scoring}/keys/1/revisions`, 403, post(correction, candidates[0].headers));
    const revision = await (await checked(`${scoring}/keys/1/revisions`, 202, post(correction, admin))).json();
    assert.equal(revision.version, 2);
    await completed(revision.runId);
    const corrected = await Promise.all(candidates.map(result));
    for (const [index, score] of corrected.entries()) {
      assert.equal(score.keyVersion, 2);
      assert.equal(score.previous.runId, first.id);
      assert.equal(score.previous.rawQuarters, baseline[index].rawQuarters);
      assert.equal(score.rawQuarters - baseline[index].rawQuarters,
        4 * score.changes.reduce((total, change) => total + change.after - change.before, 0));
      assert.deepEqual(score.changes.find(({ question }) => question === 12), {
        question: 12, answer: "C", accepted: ["B", "C"], dropped: false, before: -0.25, after: 1,
      });
    }
    const dropped = corrected[0].changes.find(({ question }) => question === blankQuestion);
    assert.equal(dropped.dropped, true);
    assert.equal(dropped.before, 0);
    assert.equal(dropped.after, 1);
    assert.deepEqual(corrected.map(({ rank }) => rank).sort(), [1, 2]);
    await checked(`${scoring}/keys/1/revisions`, 409, post(correction, admin));
    console.log("Scenario 10 passed: three answer corrections and one drop created a new key, re-scored sheets, and preserved the reason for changed marks.");

    if (process.argv.includes("--publication")) {
      const [extra, absent] = await Promise.all([3, 4].map((index) => prepareCandidate(id, index)));
      const allocation = await (await checked(`${app}/allocation/run`, 202, post({}, admin))).json();
      await waitFor(async () => {
        const { run } = await (await checked(`${app}/allocation/run`, 200, { headers: admin })).json();
        return run.id === allocation.run.id && run.status === "completed" && run.eligibleCount === 4;
      });
      const [extraSeat, absentSeat] = await Promise.all([extra, absent].map(async ({ headers }) => {
        const { assignment } = await (await checked(`${app}/allocation/me`, 200, { headers })).json();
        return assignment;
      }));

      const newBatch = randomUUID();
      const lateBatch = randomUUID();
      const sha256 = createHash("sha256").update(photo).digest("hex");
      async function openBatch(batchId, seat) {
        const { centre, shift, seatNumber } = seat;
        await checked(`${scanner}/batches/${batchId}`, 201, {
          method: "PUT", headers: { ...authorization(hubOne), ...json },
          body: JSON.stringify({ sheets: [{ centre, shift, seatNumber, sha256 }] }),
        });
      }
      async function sendImage(batchId, expected) {
        return checked(`${scanner}/batches/${batchId}/sheets/1`, expected, {
          method: "PUT", headers: { ...authorization(hubOne), "Content-Type": "image/png" }, body: photo,
        });
      }
      await openBatch(newBatch, extraSeat);
      await sendImage(newBatch, 204);
      await openBatch(lateBatch, absentSeat);
      const planned = () => ({ releaseAt: new Date(Date.now() + 18000).toISOString() });
      const rejected = await checked(`${scoring}/publication`, 409, post(planned(), admin));
      assert.match((await rejected.json()).error, /missing from the scoring run/);

      await simulate([extraSeat], hubOne, [], newBatch);
      await waitFor(async () => (await scoringState()).sheetCount === 3);
      const finalRun = await (await checked(`${scoring}/runs`, 202, post({}, admin))).json();
      await waitFor(async () => {
        const { run } = await scoringState();
        return run?.id === finalRun.id && !!run.finishedAt && run.resultCount === 3;
      });

      const schedule = planned();
      const scheduled = await (await checked(`${scoring}/publication`, 201, post(schedule, admin))).json();
      assert.equal(scheduled.publication.runId, finalRun.id);
      assert.equal(scheduled.publication.released, false);
      const hidden = await (await checked(`${scoring}/me`, 200, { headers: candidates[0].headers })).json();
      assert.equal(hidden.result, null);
      assert.equal(hidden.publication.released, false);
      await checked(`${scoring}/publication/merit`, 409, { headers: admin });
      await checked(`${scoring}/publication`, 200, post(schedule, admin));
      await sendImage(lateBatch, 409);
      await sendImage(newBatch, 204);
      await checked(`${scoring}/runs`, 409, post({}, admin));
      const locked = await checked(`${scoring}/keys/1/revisions`, 409, post(correction, admin));
      assert.match((await locked.json()).error, /locked/);

      const view = await waitFor(async () => {
        const body = await (await checked(`${scoring}/me`, 200, { headers: candidates[0].headers })).json();
        if (!body.publication.released) {
          assert.equal(body.result, null);
          return false;
        }
        assert.ok(Date.now() >= Date.parse(schedule.releaseAt));
        return body;
      });
      assert.equal(view.result.runId, finalRun.id);
      assert.equal(view.result.keyVersion, 2);
      const merit = await (await checked(`${scoring}/publication/merit`, 200, { headers: admin })).json();
      assert.deepEqual(merit.candidates.map(({ rank }) => rank), [1, 2, 3]);
      assert.equal(merit.candidates.find(({ candidateId }) => candidateId === candidates[0].id).rank, view.result.rank);
      const remainder = await (await checked(`${scoring}/publication/merit?after=1`, 200, { headers: admin })).json();
      assert.deepEqual(remainder.candidates.map(({ rank }) => rank), [2, 3]);
      await checked(`${scoring}/publication/merit`, 403, { headers: candidates[0].headers });
      assert.equal(await result(absent), null);
      console.log("Final publication passed: incomplete scoring rejected, intake and keys locked, and scores and merit became visible at release.");
    }
  }
} finally {
  storage.destroy();
  await database.end();
}
