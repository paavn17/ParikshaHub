import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

const project = process.argv[2];
assert.match(project ?? "", /^parikshahub-[a-z0-9-]+-verify$/, "Use an isolated project named parikshahub-<name>-verify.");
const fixtureCount = 600;

function compose(...args) {
  return execFileSync("docker", ["compose", "-p", project, ...args], { encoding: "utf8", timeout: 30000 }).trim();
}

function sql(query) {
  return compose("exec", "-T", "postgres", "psql", "-XAt", "-v", "ON_ERROR_STOP=1",
    "-U", "pariksha", "-d", "applications", "-c", query);
}

const publicPort = compose("port", "frontend", "5173");
assert.match(publicPort, /^127\.0\.0\.1:\d+$/);
const api = "http://" + publicPort + "/api/applications";

async function request(path, status, options) {
  const response = await fetch(api + path, { ...options, signal: AbortSignal.timeout(15000) });
  assert.equal(response.status, status, path + " responded " + response.status);
  return response;
}

function post(body, headers = {}) {
  return { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

async function session(email, password) {
  const response = await request("/auth/login", 200, post({ email, password }));
  return { Cookie: response.headers.get("set-cookie").split(";")[0] };
}

async function waitFor(description, check) {
  const until = Date.now() + 120000;
  while (Date.now() < until) {
    const result = await check();
    if (result) return result;
    await delay(150);
  }
  throw new Error("Timed out waiting for " + description);
}

function cards() {
  return JSON.parse(sql("SELECT coalesce(json_agg(json_build_object('account', account_id, 'id', id, 'status', status) ORDER BY account_id), '[]'::json) FROM admit_cards"));
}

assert.equal(sql("SELECT count(*) FROM admit_card_batches"), "0", "Use a project with no prior admit card batch.");
assert.equal(sql("SELECT count(*) FROM accounts WHERE email LIKE 'admit-recovery-%@example.test'"), "0");

const [admin, candidate] = await Promise.all([
  session("admin@parikshahub.test", "pariksha-local-admin"),
  session("waived-candidate@parikshahub.test", "pariksha-local-waived"),
]);
const form = new FormData();
for (const [key, value] of Object.entries({
  fullName: "Synthetic Admit Card Candidate", dateOfBirth: "2000-01-01",
  firstDistrict: "1", secondDistrict: "2", thirdDistrict: "3",
})) form.set(key, value);
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR9sAAAAASUVORK5CYII=", "base64");
form.set("photo", new Blob([png], { type: "image/png" }), "fixture.png");
await request("/application", 200, { method: "PUT", headers: candidate, body: form });

sql([
  "WITH fixtures AS (",
  "INSERT INTO accounts (email, password_hash, exam_fee_waiver_eligible)",
  "SELECT 'admit-recovery-' || n || '@example.test', 'fixture-login-disabled', true",
  "FROM generate_series(1, " + fixtureCount + ") AS n RETURNING id",
  ") INSERT INTO candidate_applications (account_id, full_name, date_of_birth,",
  "first_district, second_district, third_district, photo_key, photo_type)",
  "SELECT fixtures.id, a.full_name, a.date_of_birth, a.first_district, a.second_district,",
  "a.third_district, a.photo_key, a.photo_type FROM fixtures CROSS JOIN candidate_applications a",
  "JOIN accounts ON accounts.id = a.account_id WHERE accounts.email = 'waived-candidate@parikshahub.test'",
].join(" "));

const { run: queued } = await (await request("/allocation/run", 202, post({}, admin))).json();
const allocation = await waitFor("seat allocation", async () => {
  const { run } = await (await request("/allocation/run", 200, { headers: admin })).json();
  assert.notEqual(run.status, "failed");
  return run.id === queued.id && run.status === "completed" && run;
});
assert.ok(allocation.eligibleCount >= fixtureCount + 1);
await request("/admit-cards/batch", 202, post({}, admin));

try {
  const before = await waitFor("partially generated cards", () => {
    const rows = cards();
    return rows.some((card) => card.status === "ready") && rows.some((card) => card.status === "queued") && rows;
  });
  compose("kill", "-s", "SIGKILL", "admit-card-worker");
  const interrupted = cards();
  const completed = interrupted.filter((card) => card.status === "ready").length;
  assert.equal(interrupted.length, allocation.eligibleCount);
  assert.ok(completed > 0 && completed < interrupted.length, "The worker must stop before the batch finishes.");
  assert.deepEqual(interrupted.map(({ id }) => id), before.map(({ id }) => id));
  console.log("Killed the admit-card worker after " + completed + " of " + interrupted.length + " cards were ready.");

  compose("start", "admit-card-worker");
  const after = await waitFor("recovered batch", async () => {
    const { batch } = await (await request("/admit-cards/batch", 200, { headers: admin })).json();
    if (!batch?.finishedAt) return null;
    assert.equal(batch.failedCount, 0);
    return cards();
  });
  assert.equal(after.length, allocation.eligibleCount);
  assert.equal(new Set(after.map(({ id }) => id)).size, allocation.eligibleCount);
  assert.deepEqual(after.map(({ id }) => id), interrupted.map(({ id }) => id));
  assert.ok(after.every(({ status }) => status === "ready"));

  const listPDFs = [
    "import { ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';",
    "const storage = new S3Client({ endpoint: process.env.S3_ENDPOINT, forcePathStyle: true });",
    "const objects = [];",
    "let ContinuationToken;",
    "do {",
    "  const page = await storage.send(new ListObjectsV2Command({ Bucket: process.env.CANDIDATE_PHOTOS_BUCKET, Prefix: 'admit-cards/', ContinuationToken }));",
    "  objects.push(...(page.Contents ?? []).map(({ Key }) => Key));",
    "  ContinuationToken = page.NextContinuationToken;",
    "} while (ContinuationToken);",
    "console.log(JSON.stringify(objects.sort()));",
  ].join("\n");
  const stored = JSON.parse(compose("exec", "-T", "applications-api", "node", "--input-type=module", "-e", listPDFs));
  assert.deepEqual(stored, after.map(({ id }) => "admit-cards/" + id + ".pdf").sort());
  const { valid } = await (await request("/admit-cards/verify/" + after[0].id, 200)).json();
  assert.equal(valid, true);
  const pdf = await request("/admit-cards/me/download", 200, { headers: candidate });
  assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString(), "%PDF-");
  console.log("Recovery passed: " + after.length + " cards ready, no missing or duplicate PDF keys, and a candidate downloaded a valid PDF.");
} finally {
  compose("start", "admit-card-worker");
}
