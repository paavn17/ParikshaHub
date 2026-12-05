import { count, eq, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import express from "express";
import { scannedSheets, scanIntakeClosure } from "./scanning-schema.js";

export const scanIntakeLock = 910411;

export function createScanIntakeRouter(database: NodePgDatabase, token: string) {
  const router = express.Router();
  router.use((request, response, next) => {
    response.set("Cache-Control", "no-store");
    if (request.get("authorization") !== `Bearer ${token}`) {
      response.sendStatus(401);
      return;
    }
    next();
  });

  router.post("/close", express.json({ limit: "1kb" }), async (request, response) => {
    const { sheetCount, fingerprint } = request.body ?? {};
    if (!Number.isSafeInteger(sheetCount) || sheetCount < 1 || typeof fingerprint !== "string"
      || !/^[0-9a-f]{32}$/.test(fingerprint)) {
      response.status(400).json({ error: "A valid scoring cohort is required." });
      return;
    }

    const closed = await database.transaction(async (transaction) => {
      await transaction.execute(sql`SELECT pg_advisory_xact_lock(${scanIntakeLock})`);
      const [existing] = await transaction.select().from(scanIntakeClosure).where(eq(scanIntakeClosure.id, true));
      if (existing) return existing.sheetCount === sheetCount && existing.fingerprint === fingerprint;

      const [current] = await transaction.select({
        sheetCount: count(),
        fingerprint: sql<string>`md5(string_agg(${scannedSheets.candidateId}::text, ',' ORDER BY ${scannedSheets.candidateId}))`,
      }).from(scannedSheets);
      if (current.sheetCount !== sheetCount || current.fingerprint !== fingerprint) return false;

      await transaction.insert(scanIntakeClosure).values({ sheetCount, fingerprint });
      return true;
    });

    if (!closed) {
      response.status(409).json({ error: "At least one uploaded sheet is missing from the scoring run. Import and score every sheet before publishing." });
      return;
    }
    response.sendStatus(204);
  });

  return router;
}
