import amqp, { type Channel } from "amqplib";
import { setTimeout as delay } from "node:timers/promises";
import type pg from "pg";

export const sheetQueue = "scoring.sheet-ready.v1";

export async function declareSheetQueue(channel: Channel) {
  await channel.assertQueue(`${sheetQueue}.dead`, { durable: true });
  await channel.assertQueue(sheetQueue, {
    durable: true,
    deadLetterExchange: "",
    deadLetterRoutingKey: `${sheetQueue}.dead`,
  });
}

export async function publishScanOutbox(database: pg.Pool, broker: string, signal: AbortSignal) {
  while (!signal.aborted) {
    let connection: Awaited<ReturnType<typeof amqp.connect>> | undefined;
    try {
      connection = await amqp.connect(broker, { timeout: 5000 });
      let connected = true;
      connection.on("error", () => { connected = false; });
      connection.on("close", () => { connected = false; });
      const channel = await connection.createConfirmChannel();
      channel.on("error", () => { connected = false; });
      channel.on("close", () => { connected = false; });
      await declareSheetQueue(channel);

      while (connected && !signal.aborted) {
        const client = await database.connect();
        let count = 0;
        try {
          await client.query("BEGIN");
          const { rows } = await client.query<{ candidate_id: string; payload: object }>(`
            SELECT candidate_id, payload FROM scan_answer_outbox
            WHERE published_at IS NULL ORDER BY created_at, candidate_id LIMIT 100 FOR UPDATE SKIP LOCKED
          `);
          count = rows.length;
          if (count) {
            for (const row of rows) {
              channel.sendToQueue(sheetQueue, Buffer.from(JSON.stringify(row.payload)), {
                persistent: true, contentType: "application/json", messageId: row.candidate_id,
              });
            }
            await channel.waitForConfirms();
            await client.query(
              "UPDATE scan_answer_outbox SET published_at = now() WHERE candidate_id = ANY($1::uuid[])",
              [rows.map((row) => row.candidate_id)],
            );
          }
          await client.query("COMMIT");
        } catch (error) {
          await client.query("ROLLBACK").catch(() => undefined);
          throw error;
        } finally {
          client.release();
        }
        if (!count) await delay(500);
      }
    } catch (error) {
      if (!signal.aborted) console.error("Scan event publisher will retry", error instanceof Error ? error.name : "Unknown error");
      await delay(1500);
    } finally {
      await connection?.close().catch(() => undefined);
    }
  }
}
