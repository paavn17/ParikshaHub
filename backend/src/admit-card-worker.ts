import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
import { renderAdmitCard, type AdmitCardDetails } from "./admit-card-pdf.js";
import { admitCardKey, createObjectStorage } from "./photo-storage.js";

const connectionString = process.env.DATABASE_URL;
const bucket = process.env.CANDIDATE_PHOTOS_BUCKET;
const publicAppUrl = new URL(process.env.PUBLIC_APP_URL ?? "http://localhost:5173").href;
if (!connectionString || !bucket) throw new Error("Admit card database and storage configuration are required");

const concurrency = 4;
const database = new pg.Pool({ connectionString, max: concurrency, connectionTimeoutMillis: 5000 });
database.on("error", (error) => console.error("Admit card worker connection failed", error.name));
const storage = createObjectStorage(bucket);

async function transaction<T>(work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function queueBatch() {
  await transaction(async (client) => {
    const { rows: [batch] } = await client.query<{ id: string }>(`
      SELECT id FROM admit_card_batches
      WHERE finished_at IS NULL AND queued_at IS NULL
      LIMIT 1 FOR UPDATE SKIP LOCKED
    `);
    if (!batch) return;

    await client.query(`
      INSERT INTO admit_cards (account_id, full_name, photo_key, centre_shift_id, seat_number)
      SELECT a.account_id, a.full_name, a.photo_key, s.centre_shift_id, s.seat_number
      FROM seat_assignments s
      JOIN candidate_applications a ON a.account_id = s.account_id
      ON CONFLICT (account_id) DO UPDATE SET id = EXCLUDED.id, full_name = EXCLUDED.full_name,
        photo_key = EXCLUDED.photo_key, centre_shift_id = EXCLUDED.centre_shift_id,
        seat_number = EXCLUDED.seat_number, status = 'queued', attempts = 0, next_attempt_at = now()
      WHERE admit_cards.status = 'failed'
        OR (admit_cards.full_name, admit_cards.photo_key, admit_cards.centre_shift_id, admit_cards.seat_number)
          IS DISTINCT FROM (EXCLUDED.full_name, EXCLUDED.photo_key, EXCLUDED.centre_shift_id, EXCLUDED.seat_number)
    `);
    await client.query("UPDATE admit_card_batches SET queued_at = now() WHERE id = $1", [batch.id]);
  });
}

async function generateCard() {
  return transaction(async (client) => {
    const { rows: [card] } = await client.query<AdmitCardDetails & { photoKey: string; attempts: number }>(`
      SELECT c.id, c.full_name AS "fullName", c.photo_key AS "photoKey", c.attempts,
        c.seat_number AS "seatNumber", s.centre_name AS "centreName", s.district, s.shift
      FROM admit_cards c JOIN centre_shifts s ON s.id = c.centre_shift_id
      WHERE c.status = 'queued' AND c.next_attempt_at <= now()
      ORDER BY c.next_attempt_at, c.id LIMIT 1 FOR UPDATE OF c SKIP LOCKED
    `);
    if (!card) return false;

    try {
      const photo = await storage.read(card.photoKey);
      const pdf = await renderAdmitCard(card, photo, publicAppUrl);
      // Retries after a crash overwrite the same object key for this card version.
      await storage.write(admitCardKey(card.id), pdf, "application/pdf");
    } catch (error) {
      const attempts = card.attempts + 1;
      console.error("Admit card generation failed", card.id, error instanceof Error ? error.name : "Unknown error");
      await client.query(`
        UPDATE admit_cards SET attempts = $2, status = $3, next_attempt_at = $4 WHERE id = $1
      `, [card.id, attempts, attempts >= 3 ? "failed" : "queued", new Date(Date.now() + 1000 * 2 ** attempts)]);
      return true;
    }

    await client.query("UPDATE admit_cards SET status = 'ready' WHERE id = $1", [card.id]);
    return true;
  });
}

async function finishBatch() {
  await database.query(`
    UPDATE admit_card_batches SET finished_at = now(),
      failed_count = (SELECT count(*) FROM admit_cards WHERE status = 'failed')
    WHERE finished_at IS NULL AND queued_at IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM admit_cards WHERE status = 'queued')
  `);
}

let stopping = false;
process.once("SIGINT", () => { stopping = true; });
process.once("SIGTERM", () => { stopping = true; });

console.log("Admit card worker ready");
while (!stopping) {
  try {
    await queueBatch();
    const results = await Promise.allSettled(Array.from({ length: concurrency }, generateCard));
    const rejected = results.find((result) => result.status === "rejected");
    if (rejected) throw rejected.reason;
    if (results.every((result) => result.status === "fulfilled" && !result.value)) {
      await finishBatch();
      await delay(750);
    }
  } catch (error) {
    console.error("Admit card worker will retry", error instanceof Error ? error.message : "Unknown error");
    await delay(2000);
  }
}
await database.end();
