import { fileURLToPath } from "node:url";
import { and, count, desc, eq, inArray, lte, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import express, { type ErrorRequestHandler } from "express";
import pg from "pg";
import { choices, demoKey, isChoice, questionCount, type KeyQuestion } from "./scoring-contract.js";
import { questionScore } from "./scoring-math.js";
import { createPublicationRouter, currentKeys, readPublication, scoringChangeLock } from "./score-publication.js";
import { keyVersions, scoreResults, scoreRuns, scoringSheets } from "./scoring-schema.js";
import { initializeServiceDatabase } from "./service-database.js";

const connectionString = process.env.SCORING_DATABASE_URL;
const token = process.env.SCORING_TOKEN;
if (!connectionString || !token) throw new Error("Scoring database and service credentials are required");

await initializeServiceDatabase(
  connectionString, fileURLToPath(new URL("../scoring-migrations/", import.meta.url)),
  process.env.SCORING_CREATE_DATABASE === "true",
);
const database = new pg.Pool({ connectionString, connectionTimeoutMillis: 10000, query_timeout: 7000 });
database.on("error", (error) => console.error("Scoring database connection error", error.name));
const store = drizzle(database);
await store.insert(keyVersions).values([1, 2, 3].map((shift) => ({
  shift, version: 1, questions: demoKey(shift),
}))).onConflictDoNothing();

const app = express();
app.disable("x-powered-by");
app.get("/health", async (_request, response) => {
  await database.query("SELECT 1");
  response.json({ status: "ready" });
});
app.use((request, response, next) => {
  response.set("Cache-Control", "no-store");
  if (request.get("authorization") !== `Bearer ${token}`) {
    response.sendStatus(401);
    return;
  }
  next();
});
app.use(express.json({ limit: "16kb" }));

const scanningUrl = process.env.SCANNING_API_URL;
const publicationToken = process.env.SCAN_PUBLICATION_TOKEN;
if (scanningUrl && publicationToken) {
  app.use("/publication", createPublicationRouter(store, { url: scanningUrl, token: publicationToken }));
}

app.get("/admin", async (_request, response) => {
  const [keys, [run], [{ count: sheetCount }], publication] = await Promise.all([
    currentKeys(store),
    store.select({
      id: scoreRuns.id, finishedAt: scoreRuns.finishedAt, resultCount: scoreRuns.resultCount,
    }).from(scoreRuns).orderBy(desc(scoreRuns.id)).limit(1),
    store.select({ count: count() }).from(scoringSheets),
    readPublication(store),
  ]);
  response.json({ keys, run: run ?? null, sheetCount, publication });
});

app.post("/runs", async (_request, response) => {
  const run = await store.transaction(async (transaction) => {
    await transaction.execute(sql`SELECT pg_advisory_xact_lock(${scoringChangeLock})`);
    if (await readPublication(transaction)) return null;
    const keys = await currentKeys(transaction);
    const [queued] = await transaction.insert(scoreRuns).values({ keyVersions: keys.map((key) => key.version) })
      .returning({ id: scoreRuns.id });
    return queued;
  });
  if (!run) {
    response.status(409).json({ error: "Final results are scheduled. The scoring run is locked." });
    return;
  }
  response.status(202).json(run);
});

function readChanges(value: unknown) {
  if (!Array.isArray(value) || !value.length || value.length > questionCount) return null;
  const changes = new Map<number, KeyQuestion>();
  for (const row of value) {
    if (!row || typeof row !== "object" || !Number.isInteger(row.question)
      || row.question < 1 || row.question > questionCount || changes.has(row.question)
      || typeof row.dropped !== "boolean" || !Array.isArray(row.accepted) || !row.accepted.every(isChoice)) {
      return null;
    }
    const accepted = row.dropped ? [] : choices.filter((choice) => row.accepted.includes(choice));
    if (!row.dropped && !accepted.length) return null;
    changes.set(row.question, { accepted, dropped: row.dropped });
  }
  return changes;
}

app.post("/keys/:shift/revisions", async (request, response) => {
  const shift = Number(request.params.shift);
  const changes = readChanges(request.body?.changes);
  if (![1, 2, 3].includes(shift) || !changes || !Number.isInteger(request.body?.expectedVersion)) {
    response.status(400).json({ error: "Choose a shift and enter distinct questions with accepted answers or a drop." });
    return;
  }

  const result = await store.transaction(async (transaction) => {
    await transaction.execute(sql`SELECT pg_advisory_xact_lock(${scoringChangeLock})`);
    if (await readPublication(transaction)) return { status: "locked" } as const;
    const keys = await currentKeys(transaction);
    const previous = keys[shift - 1];
    if (previous.version !== request.body.expectedVersion) return { status: "stale" } as const;
    const questions = previous.questions.map((question, index) => changes.get(index + 1) ?? question);
    if ([...changes].every(([number, edit]) => {
      const old = previous.questions[number - 1];
      return old.dropped === edit.dropped && old.accepted.join(",") === edit.accepted.join(",");
    })) return { status: "unchanged" } as const;

    const version = previous.version + 1;
    await transaction.insert(keyVersions).values({ shift, version, questions });
    const versions = keys.map((key) => key.shift === shift ? version : key.version);
    const [run] = await transaction.insert(scoreRuns).values({ keyVersions: versions }).returning({ id: scoreRuns.id });
    return { status: "queued", version, runId: run.id } as const;
  });

  if (result.status === "locked") {
    response.status(409).json({ error: "Final results are scheduled. The answer keys are locked." });
  } else if (result.status === "stale") {
    response.status(409).json({ error: "The answer key has changed. Reload it before publishing." });
  } else if (result.status === "unchanged") {
    response.status(400).json({ error: "Change an answer or drop a question before publishing." });
  } else {
    response.status(202).json(result);
  }
});

app.get("/results/:candidateId", async (request, response) => {
  const id = request.params.candidateId;
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) {
    response.sendStatus(400);
    return;
  }
  const publication = await readPublication(store);
  if (publication && !publication.released) {
    response.json({ publication, result: null });
    return;
  }
  const [current, previous] = await store.select({
    runId: scoreResults.runId, keyVersion: scoreResults.keyVersion,
    rawQuarters: scoreResults.rawQuarters, normalisedCents: scoreResults.normalisedCents,
    wrongCount: scoreResults.wrongCount, rank: scoreResults.rank,
    shift: scoringSheets.shift,
  }).from(scoreResults).innerJoin(scoringSheets, eq(scoreResults.candidateId, scoringSheets.candidateId))
    .where(and(eq(scoreResults.candidateId, id), publication ? lte(scoreResults.runId, publication.runId) : undefined))
    .orderBy(desc(scoreResults.runId)).limit(2);
  if (!current || (publication && current.runId !== publication.runId)) {
    response.json({ publication, result: null });
    return;
  }
  const changes = [];
  if (previous && previous.keyVersion !== current.keyVersion) {
    const [[sheet], keys] = await Promise.all([
      store.select({ answers: scoringSheets.answers }).from(scoringSheets).where(eq(scoringSheets.candidateId, id)),
      store.select().from(keyVersions).where(and(eq(keyVersions.shift, current.shift),
        inArray(keyVersions.version, [previous.keyVersion, current.keyVersion]))),
    ]);
    const before = keys.find((key) => key.version === previous.keyVersion)!.questions;
    const after = keys.find((key) => key.version === current.keyVersion)!.questions;
    for (let index = 0; index < questionCount; index++) {
      const original = questionScore(sheet.answers[index], before[index]);
      const revised = questionScore(sheet.answers[index], after[index]);
      if (original !== revised) changes.push({
        question: index + 1, answer: sheet.answers[index], accepted: after[index].accepted,
        dropped: after[index].dropped, before: original / 4, after: revised / 4,
      });
    }
  }
  response.json({ publication, result: { ...current, previous: previous ?? null, changes } });
});

const handleError: ErrorRequestHandler = (error, _request, response, _next) => {
  if (error.status === 400 || error.status === 413) {
    response.status(error.status).json({ error: "Invalid scoring request." });
    return;
  }
  console.error("Scoring request failed", error instanceof Error ? error.name : "Unknown error");
  response.status(503).json({ error: "Scoring is temporarily unavailable." });
};
app.use(handleError);

const port = Number(process.env.PORT ?? 3020);
const server = app.listen(port, "0.0.0.0", () => console.log(`Scoring API listening on port ${port}`));
function shutdown() { server.close(() => { void database.end(); }); }
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
