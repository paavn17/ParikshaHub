import { and, asc, count, desc, eq, gt, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import express from "express";
import { keyVersions, resultPublication, scoreResults, scoreRuns } from "./scoring-schema.js";

export const scoringChangeLock = 910409;

export function currentKeys(db: Pick<NodePgDatabase, "selectDistinctOn">) {
  return db.selectDistinctOn([keyVersions.shift]).from(keyVersions)
    .orderBy(asc(keyVersions.shift), desc(keyVersions.version));
}

export async function readPublication(db: Pick<NodePgDatabase, "select">) {
  const [publication] = await db.select({
    runId: resultPublication.runId,
    releaseAt: resultPublication.releaseAt,
    released: sql<boolean>`${resultPublication.releaseAt} <= clock_timestamp()`,
  }).from(resultPublication).where(eq(resultPublication.id, true));
  return publication ?? null;
}

export function createPublicationRouter(
  database: NodePgDatabase,
  intake: { url: string; token: string },
) {
  const router = express.Router();

  router.post("/", async (request, response) => {
    const value: unknown = request.body?.releaseAt;
    const releaseAt = typeof value === "string" && /(Z|[+-]\d{2}:\d{2})$/i.test(value) ? new Date(value) : null;
    if (!releaseAt || !Number.isFinite(releaseAt.getTime())) {
      response.status(400).json({ error: "Enter a valid release date and time." });
      return;
    }

    const result = await database.transaction(async (transaction) => {
      await transaction.execute(sql`SELECT pg_advisory_xact_lock(${scoringChangeLock})`);
      const existing = await readPublication(transaction);
      if (existing) {
        if (existing.releaseAt.getTime() === releaseAt.getTime()) return { status: 200, publication: existing };
        return { status: 409, error: "Final results are already scheduled." };
      }
      const isFuture = async () => {
        const { rows } = await transaction.execute<{ valid: boolean }>(
          sql`SELECT ${releaseAt.toISOString()}::timestamptz > clock_timestamp() AS valid`,
        );
        return rows[0].valid;
      };
      if (!await isFuture()) return { status: 400, error: "Choose a release time in the future." };

      const keys = await currentKeys(transaction);
      const [run] = await transaction.select().from(scoreRuns).orderBy(desc(scoreRuns.id)).limit(1);
      if (!run?.finishedAt || !run.resultCount || run.keyVersions.join(",") !== keys.map((key) => key.version).join(",")) {
        return { status: 409, error: "Complete scoring against the current answer keys before scheduling results." };
      }
      const [cohort] = await transaction.select({
        sheetCount: count(),
        fingerprint: sql<string>`md5(string_agg(${scoreResults.candidateId}::text, ',' ORDER BY ${scoreResults.candidateId}))`,
      }).from(scoreResults).where(eq(scoreResults.runId, run.id));
      if (cohort.sheetCount !== run.resultCount) throw new Error("Scoring run has an incomplete result snapshot");

      let closing: Response;
      try {
        closing = await fetch(new URL("/internal/intake/close", intake.url), {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${intake.token}` },
          body: JSON.stringify(cohort),
          signal: AbortSignal.timeout(12000),
        });
      } catch {
        return { status: 503, error: "Could not confirm the uploaded sheets. Retry scheduling." };
      }
      if (closing.status === 409) return {
        status: 409, error: "At least one uploaded sheet is missing from the scoring run. Import and score every sheet before publishing.",
      };
      if (!closing.ok) return { status: 503, error: "Could not confirm the uploaded sheets. Retry scheduling." };
      if (!await isFuture()) return { status: 400, error: "The selected release time passed. Choose a later time." };

      await transaction.insert(resultPublication).values({ runId: run.id, releaseAt });
      return { status: 201, publication: await readPublication(transaction) };
    });

    if (result.error) response.status(result.status).json({ error: result.error });
    else response.status(result.status).json({ publication: result.publication });
  });

  router.get("/merit", async (request, response) => {
    const after = Number(request.query.after ?? 0);
    if (!Number.isSafeInteger(after) || after < 0 || after > 2147483647) {
      response.status(400).json({ error: "Invalid merit list page." });
      return;
    }
    const publication = await readPublication(database);
    if (!publication?.released) {
      response.status(409).json({ error: "Final results are not available yet." });
      return;
    }

    const pageSize = 25;
    const rows = await database.select({
      candidateId: scoreResults.candidateId,
      rank: scoreResults.rank,
      rawQuarters: scoreResults.rawQuarters,
      normalisedCents: scoreResults.normalisedCents,
    }).from(scoreResults).where(and(eq(scoreResults.runId, publication.runId), gt(scoreResults.rank, after)))
      .orderBy(asc(scoreResults.rank)).limit(pageSize + 1);
    response.json({
      candidates: rows.slice(0, pageSize),
      next: rows.length > pageSize ? rows[pageSize - 1].rank : null,
    });
  });

  return router;
}
