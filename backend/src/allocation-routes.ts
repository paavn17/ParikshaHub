import { desc, eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import express, { type ErrorRequestHandler, type RequestHandler } from "express";
import type { AccountLookup } from "./auth.js";
import { demoCentreShifts } from "./seat-allocation.js";
import { centreShifts, seatAllocationRuns, seatAssignments } from "./schema.js";

export async function seedAllocationCentres(database: NodePgDatabase) {
  await database.insert(centreShifts).values(demoCentreShifts()).onConflictDoNothing();
}

export function createAllocationRouter(database: NodePgDatabase, getAccount: AccountLookup) {
  const router = express.Router();

  function requireRole(role: "candidate" | "exam_admin"): RequestHandler {
    return async (request, response, next) => {
      response.set("Cache-Control", "no-store");
      const account = await getAccount(request);
      if (!account || account.role !== role) {
        response.status(account ? 403 : 401).json({ error: "This account cannot access that allocation action." });
        return;
      }
      response.locals.accountId = account.id;
      next();
    };
  }

  router.use("/run", requireRole("exam_admin"));

  router.get("/run", async (_request, response) => {
    const [run] = await database.select().from(seatAllocationRuns)
      .orderBy(desc(seatAllocationRuns.requestedAt), desc(seatAllocationRuns.id)).limit(1);
    response.json({ run: run ?? null });
  });

  router.post("/run", async (request, response) => {
    if (!request.is("application/json")) {
      response.status(415).json({ error: "Send a JSON request." });
      return;
    }

    const pending = () => database.select().from(seatAllocationRuns).where(eq(seatAllocationRuns.status, "queued"));
    const [existing] = await pending();
    if (existing) {
      response.status(202).json({ run: existing });
      return;
    }

    const [created] = await database.insert(seatAllocationRuns).values({})
      .onConflictDoNothing().returning();
    if (created) {
      response.status(202).json({ run: created });
      return;
    }

    const [concurrent] = await database.select().from(seatAllocationRuns)
      .orderBy(desc(seatAllocationRuns.requestedAt), desc(seatAllocationRuns.id)).limit(1);
    response.status(202).json({ run: concurrent });
  });

  router.get("/me", requireRole("candidate"), async (_request, response) => {
    const [assignment] = await database.select({
      centre: centreShifts.centreName,
      district: centreShifts.district,
      shift: centreShifts.shift,
      seatNumber: seatAssignments.seatNumber,
      groundFloor: seatAssignments.groundFloor,
      scribe: seatAssignments.usesScribe,
    }).from(seatAssignments).innerJoin(centreShifts, eq(centreShifts.id, seatAssignments.centreShiftId))
      .where(eq(seatAssignments.accountId, response.locals.accountId));
    response.json({ assignment: assignment ?? null });
  });

  const handleError: ErrorRequestHandler = (error, _request, response, _next) => {
    console.error("Allocation request failed", error instanceof Error ? error.name : "Unknown error");
    response.status(500).json({ error: "Could not load or start seat allocation. Try again." });
  };
  router.use(handleError);
  return router;
}
