import { createHash } from "node:crypto";
import { and, asc, eq, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import express, { type ErrorRequestHandler } from "express";
import { photoContentType, type createObjectStorage } from "./photo-storage.js";
import { maxBatchSheets, readManifest, type ManifestSheet, type ResolvedSeat } from "./scan-contract.js";
import { scanIntakeLock } from "./scan-intake.js";
import { readAnswers } from "./scoring-contract.js";
import { scanAnswerOutbox, scanBatches, scanBatchItems, scannedSheets, scanIntakeClosure } from "./scanning-schema.js";

const batchIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const digest = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");

class ScanRequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export function createScanningRouter(
  database: NodePgDatabase,
  storage: ReturnType<typeof createObjectStorage>,
  hubTokens: ReadonlyMap<string, string>,
  lookup: { url: string; token: string },
) {
  const router = express.Router();

  router.use((request, response, next) => {
    response.set("Cache-Control", "no-store");
    const hub = hubTokens.get(request.get("authorization")?.slice(7) ?? "");
    if (!request.get("authorization")?.startsWith("Bearer ") || !hub) {
      response.status(401).json({ error: "Scanning hub authorization required." });
      return;
    }
    response.locals.hub = hub;
    next();
  });

  async function findBatch(hub: string, externalId: string) {
    if (!batchIdPattern.test(externalId)) throw new ScanRequestError(400, "Use a UUID for the batch ID.");
    const [batch] = await database.select().from(scanBatches)
      .where(and(eq(scanBatches.hub, hub), eq(scanBatches.externalId, externalId)));
    return batch;
  }

  async function progress(batch: typeof scanBatches.$inferSelect) {
    const rows = await database.select({
      number: scanBatchItems.itemNumber,
      received: scanBatchItems.received,
      answered: scanAnswerOutbox.candidateId,
    }).from(scanBatchItems).leftJoin(scanAnswerOutbox, eq(scanBatchItems.candidateId, scanAnswerOutbox.candidateId)).where(eq(scanBatchItems.batchId, batch.id)).orderBy(asc(scanBatchItems.itemNumber));
    const pending = rows.filter((item) => !item.received).map((item) => item.number);
    return {
      batchId: batch.externalId,
      status: pending.length ? "pending" : "complete",
      expected: rows.length,
      received: rows.length - pending.length,
      pending,
      pendingAnswers: rows.filter((item) => !item.answered).map((item) => item.number),
    };
  }

  async function resolveSeats(sheets: ManifestSheet[]) {
    let response: Response;
    try {
      response = await fetch(new URL("/internal/scan-seats/resolve", lookup.url), {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${lookup.token}` },
        body: JSON.stringify({ seats: sheets.map(({ centre, shift, seatNumber }) => ({ centre, shift, seatNumber })) }),
        signal: AbortSignal.timeout(12000),
      });
    } catch {
      throw new ScanRequestError(503, "Seat lookup is temporarily unavailable. Retry the batch.");
    }
    if (response.status === 422) {
      const { missing } = await response.json() as { missing: number[] };
      throw new ScanRequestError(422, `No assigned candidate for manifest rows ${missing.join(", ")}.`);
    }
    if (!response.ok) throw new ScanRequestError(503, "Seat lookup is temporarily unavailable. Retry the batch.");
    const { seats } = await response.json() as { seats: ResolvedSeat[] };
    if (seats.length !== sheets.length) throw new Error("Seat lookup returned an incomplete batch");
    return seats;
  }

  router.put("/batches/:batchId", express.json({ limit: "256kb" }), async (request, response) => {
    const hub: string = response.locals.hub;
    const { batchId } = request.params;
    const sheets = readManifest(request.body?.sheets);
    if (!sheets) {
      throw new ScanRequestError(400, `Provide 1 to ${maxBatchSheets} unique seats with a SHA-256 hash for each image.`);
    }
    const manifestHash = digest(JSON.stringify(sheets));
    const current = await findBatch(hub, batchId);
    if (current) {
      if (current.manifestHash !== manifestHash) throw new ScanRequestError(409, "This batch ID already has a different manifest.");
      response.json(await progress(current));
      return;
    }

    const seats = await resolveSeats(sheets);
    const created = await database.transaction(async (transaction) => {
      const [batch] = await transaction.insert(scanBatches).values({ hub, externalId: batchId, manifestHash })
        .onConflictDoNothing().returning();
      if (!batch) return undefined;
      await transaction.insert(scanBatchItems).values(seats.map((seat, index) => ({
        ...seat, batchId: batch.id, itemNumber: index + 1, sha256: sheets[index].sha256,
      })));
      return batch;
    });
    const batch = created ?? await findBatch(hub, batchId);
    if (!batch || batch.manifestHash !== manifestHash) {
      throw new ScanRequestError(409, "This batch ID already has a different manifest.");
    }
    response.status(created ? 201 : 200).json(await progress(batch));
  });

  router.get("/batches/:batchId", async (request, response) => {
    const batch = await findBatch(response.locals.hub, request.params.batchId);
    if (!batch) throw new ScanRequestError(404, "Batch not found.");
    response.json(await progress(batch));
  });

  router.put("/batches/:batchId/sheets/:item", express.raw({
    type: ["image/png", "image/jpeg"],
    limit: "4mb",
  }), async (request, response) => {
    const batch = await findBatch(response.locals.hub, request.params.batchId);
    if (!batch) throw new ScanRequestError(404, "Batch not found.");
    const itemNumber = Number(request.params.item);
    if (!/^\d{1,3}$/.test(request.params.item) || itemNumber < 1 || itemNumber > maxBatchSheets) {
      throw new ScanRequestError(400, "Use the sheet's row number from the manifest.");
    }
    if (!Buffer.isBuffer(request.body)) throw new ScanRequestError(415, "Send a JPEG or PNG image.");
    const bytes: Buffer = request.body;
    const contentType = photoContentType(bytes);
    if (!contentType || !request.is(contentType)) throw new ScanRequestError(400, "Invalid JPEG or PNG image.");
    const sha256 = digest(bytes);

    await database.transaction(async (transaction) => {
      const itemKey = and(eq(scanBatchItems.batchId, batch.id), eq(scanBatchItems.itemNumber, itemNumber));
      const [item] = await transaction.select().from(scanBatchItems).where(itemKey).for("update");
      if (!item) throw new ScanRequestError(404, "Sheet is not in this batch.");
      if (item.sha256 !== sha256) throw new ScanRequestError(422, "Image does not match the manifest hash.");
      if (item.received) return;

      await transaction.execute(sql`SELECT pg_advisory_xact_lock_shared(${scanIntakeLock})`);
      const [closure] = await transaction.select({ id: scanIntakeClosure.id })
        .from(scanIntakeClosure).where(eq(scanIntakeClosure.id, true));
      if (closure) {
        const [existing] = await transaction.select({ hash: scannedSheets.sha256 }).from(scannedSheets)
          .where(eq(scannedSheets.candidateId, item.candidateId));
        if (existing?.hash !== sha256) {
          throw new ScanRequestError(409, "Scan intake is closed for final result publication.");
        }
      }

      const objectKey = `answer-sheets/${item.candidateId}/${sha256}`;
      const [inserted] = await transaction.insert(scannedSheets).values({
        candidateId: item.candidateId, centreShiftId: item.centreShiftId,
        shift: item.shift, seatNumber: item.seatNumber, sha256, objectKey,
      }).onConflictDoNothing().returning({ hash: scannedSheets.sha256 });

      if (inserted) {
        // Repeating the write after an interrupted commit uses the same private object key.
        await storage.write(objectKey, bytes, contentType);
      } else {
        const [existing] = await transaction.select({ hash: scannedSheets.sha256 }).from(scannedSheets)
          .where(eq(scannedSheets.candidateId, item.candidateId));
        if (existing?.hash !== sha256) throw new ScanRequestError(409, "A different scan is already stored for this candidate.");
      }

      await transaction.update(scanBatchItems).set({ received: true }).where(itemKey);
    });
    response.sendStatus(204);
  });

  router.put("/batches/:batchId/sheets/:item/answers", express.json({ limit: "4kb" }), async (request, response) => {
    const batch = await findBatch(response.locals.hub, request.params.batchId);
    if (!batch) throw new ScanRequestError(404, "Batch not found.");
    const number = Number(request.params.item);
    const answers = readAnswers(request.body?.answers);
    if (!/^\d{1,3}$/.test(request.params.item) || number < 1 || number > maxBatchSheets || !answers) {
      throw new ScanRequestError(400, "Provide the manifest row and 150 answers using A–D or null for blanks.");
    }

    await database.transaction(async (transaction) => {
      const [sheet] = await transaction.select({
        candidateId: scannedSheets.candidateId, shift: scannedSheets.shift, objectKey: scannedSheets.objectKey,
      }).from(scanBatchItems)
        .innerJoin(scannedSheets, eq(scanBatchItems.candidateId, scannedSheets.candidateId))
        .where(and(eq(scanBatchItems.batchId, batch.id), eq(scanBatchItems.itemNumber, number), eq(scanBatchItems.received, true)));
      if (!sheet) throw new ScanRequestError(409, "Upload the sheet image before sending its marked answers.");

      const [inserted] = await transaction.insert(scanAnswerOutbox).values({
        candidateId: sheet.candidateId,
        payload: { version: 1, ...sheet, answers },
      }).onConflictDoNothing().returning({ candidateId: scanAnswerOutbox.candidateId });
      if (!inserted) {
        const [existing] = await transaction.select({ payload: scanAnswerOutbox.payload }).from(scanAnswerOutbox)
          .where(eq(scanAnswerOutbox.candidateId, sheet.candidateId));
        if (JSON.stringify(existing?.payload.answers) !== JSON.stringify(answers)) {
          throw new ScanRequestError(409, "Different marked answers are already stored for this candidate.");
        }
      }
    });
    response.sendStatus(204);
  });

  const handleError: ErrorRequestHandler = (error, _request, response, _next) => {
    if (error instanceof ScanRequestError) {
      response.status(error.status).json({ error: error.message });
      return;
    }
    if (error.status === 413 || error.status === 400) {
      response.status(error.status).json({ error: "Invalid or oversized upload." });
      return;
    }
    console.error("Scanning request failed", error instanceof Error ? error.name : "Unknown error");
    response.status(503).json({ error: "Could not store or load the scan. Retry the request." });
  };
  router.use(handleError);
  return router;
}
