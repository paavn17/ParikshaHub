import amqp, { type Channel, type ConsumeMessage } from "amqplib";
import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
import { declareSheetQueue, sheetQueue } from "./scan-messaging.js";
import { readSheetReady, type KeyQuestion, type MarkedAnswers } from "./scoring-contract.js";
import { normaliseAndRank, scoreSheet } from "./scoring-math.js";

const connectionString = process.env.SCORING_DATABASE_URL;
const broker = process.env.RABBITMQ_URL;
const applicationsUrl = process.env.APPLICATIONS_API_URL;
const lookupToken = process.env.SCANNER_SEAT_LOOKUP_TOKEN;
if (!connectionString || !broker || !applicationsUrl || !lookupToken) {
  throw new Error("Scoring worker database, broker, and seat lookup configuration are required");
}

const database = new pg.Pool({ connectionString, max: 20, connectionTimeoutMillis: 10000 });
database.on("error", (error) => console.error("Scoring worker database error", error.name));
const stopping = new AbortController();
process.once("SIGTERM", () => stopping.abort());
process.once("SIGINT", () => stopping.abort());
const stopped = new Promise<void>((resolve) => stopping.signal.addEventListener("abort", () => resolve(), { once: true }));

async function importSheet(channel: Channel, message: ConsumeMessage) {
  let payload: unknown;
  try { payload = JSON.parse(message.content.toString("utf8")); } catch { payload = null; }
  const sheet = readSheetReady(payload);
  if (!sheet) {
    channel.reject(message, false);
    return;
  }

  try {
    const existing = await database.query("SELECT 1 FROM scoring_sheets WHERE candidate_id = $1", [sheet.candidateId]);
    if (!existing.rowCount) {
      const response = await fetch(new URL(`/internal/scan-seats/birth-date/${sheet.candidateId}`, applicationsUrl), {
        headers: { Authorization: `Bearer ${lookupToken}` },
        signal: AbortSignal.timeout(12000),
      });
      if (response.status === 404) {
        channel.reject(message, false);
        return;
      }
      if (!response.ok) throw new Error("Candidate lookup unavailable");
      const { birthDate } = await response.json() as { birthDate: string };
      await database.query(`
        INSERT INTO scoring_sheets (candidate_id, shift, birth_date, object_key, answers)
        VALUES ($1, $2, $3, $4, $5::jsonb) ON CONFLICT (candidate_id) DO NOTHING
      `, [sheet.candidateId, sheet.shift, birthDate, sheet.objectKey, JSON.stringify(sheet.answers)]);
    }
    channel.ack(message);
  } catch (error) {
    console.error("Scoring will retry sheet import", error instanceof Error ? error.name : "Unknown error");
    await delay(1500);
    channel.nack(message, false, true);
  }
}

async function consumeSheets() {
  while (!stopping.signal.aborted) {
    let connection: Awaited<ReturnType<typeof amqp.connect>> | undefined;
    try {
      connection = await amqp.connect(broker!, { timeout: 5000 });
      const closed = new Promise<void>((resolve) => {
        connection!.once("close", resolve);
        connection!.on("error", () => resolve());
      });
      const channel = await connection.createChannel();
      const channelClosed = new Promise<void>((resolve) => {
        channel.once("close", resolve);
        channel.on("error", () => resolve());
      });
      await declareSheetQueue(channel);
      await channel.prefetch(16);
      let cancelConsumer: () => void;
      const cancelled = new Promise<void>((resolve) => { cancelConsumer = resolve; });
      await channel.consume(sheetQueue, (message) => {
        if (message) void importSheet(channel, message).catch(() => undefined);
        else cancelConsumer();
      });
      await Promise.race([stopped, closed, channelClosed, cancelled]);
    } catch (error) {
      if (!stopping.signal.aborted) console.error("Scoring consumer will reconnect", error instanceof Error ? error.name : "Unknown error");
    } finally {
      await connection?.close().catch(() => undefined);
    }
    if (!stopping.signal.aborted) await delay(1500);
  }
}

async function scoreNextRun() {
  const client = await database.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
    const { rows: [lock] } = await client.query<{ acquired: boolean }>("SELECT pg_try_advisory_xact_lock(910410) AS acquired");
    const { rows: [run] } = lock.acquired
      ? await client.query<{ id: number; key_versions: number[] }>(
        "SELECT id, key_versions FROM score_runs WHERE finished_at IS NULL ORDER BY id LIMIT 1 FOR UPDATE",
      ) : { rows: [] };
    if (!run) {
      await client.query("COMMIT");
      return;
    }

    const { rows: keys } = await client.query<{ shift: number; questions: KeyQuestion[] }>(`
      SELECT shift, questions FROM key_versions WHERE version = ($1::integer[])[shift] ORDER BY shift
    `, [run.key_versions]);
    if (keys.length !== 3) throw new Error("Run key versions are missing");

    type Sheet = { candidate_id: string; shift: number; birth_date: string; answers: MarkedAnswers };
    const raw: Parameters<typeof normaliseAndRank>[0] = [];
    await client.query(`
      DECLARE scoring_input NO SCROLL CURSOR FOR
      SELECT candidate_id, shift, birth_date::text, answers FROM scoring_sheets
    `);
    for (;;) {
      const { rows } = await client.query<Sheet>("FETCH FORWARD 5000 FROM scoring_input");
      if (!rows.length) break;
      for (const sheet of rows) {
        raw.push({
          candidateId: sheet.candidate_id, shift: sheet.shift, birthDate: sheet.birth_date,
          ...scoreSheet(sheet.answers, keys[sheet.shift - 1].questions),
        });
      }
    }
    await client.query("CLOSE scoring_input");
    const { stats, ranked } = normaliseAndRank(raw);

    for (let start = 0; start < ranked.length; start += 5000) {
      const batch = ranked.slice(start, start + 5000);
      await client.query(`
        INSERT INTO score_results (candidate_id, run_id, key_version, raw_quarters, normalised_cents, wrong_count, rank)
        SELECT candidate_id, $1, key_version, raw_quarters, normalised_cents, wrong_count, rank
        FROM unnest($2::uuid[], $3::integer[], $4::integer[], $5::integer[], $6::smallint[], $7::integer[])
          AS scored(candidate_id, key_version, raw_quarters, normalised_cents, wrong_count, rank)
      `, [run.id, batch.map((row) => row.candidateId), batch.map((row) => run.key_versions[row.shift - 1]),
        batch.map((row) => row.rawQuarters), batch.map((row) => row.normalisedCents), batch.map((row) => row.wrongCount),
        batch.map((_row, index) => start + index + 1)]);
    }
    await client.query(`
      UPDATE score_runs SET finished_at = now(), result_count = $2, normalisation = $3::jsonb WHERE id = $1
    `, [run.id, ranked.length, JSON.stringify(stats)]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

const consumer = consumeSheets();
console.log("Scoring worker ready");
while (!stopping.signal.aborted) {
  try {
    await scoreNextRun();
    await delay(750);
  } catch (error) {
    console.error("Scoring run will retry", error instanceof Error ? error.message : "Unknown error");
    await delay(2000);
  }
}
await consumer;
await database.end();
