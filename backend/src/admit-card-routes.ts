import { and, desc, eq, isNull, type SQL } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import express, { type ErrorRequestHandler, type RequestHandler } from "express";
import type { AccountLookup } from "./auth.js";
import { admitCardKey, type createObjectStorage } from "./photo-storage.js";
import { admitCardBatches, admitCards, candidateApplications, seatAssignments } from "./schema.js";

export function createAdmitCardRouter(
  database: NodePgDatabase,
  getAccount: AccountLookup,
  documents: ReturnType<typeof createObjectStorage>,
) {
  const router = express.Router();

  router.use((_request, response, next) => {
    response.set({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    next();
  });

  function requireRole(role: "candidate" | "exam_admin"): RequestHandler {
    return async (request, response, next) => {
      const account = await getAccount(request);
      if (!account || account.role !== role) {
        response.status(account ? 403 : 401).json({ error: "This account cannot access that admit card action." });
        return;
      }
      response.locals.accountId = account.id;
      next();
    };
  }

  async function latestBatch() {
    const [batch] = await database.select().from(admitCardBatches)
      .orderBy(desc(admitCardBatches.requestedAt), desc(admitCardBatches.id)).limit(1);
    return batch;
  }

  async function currentCard(condition: SQL) {
    const [card] = await database.select({ id: admitCards.id, status: admitCards.status }).from(admitCards)
      .innerJoin(candidateApplications, and(
        eq(candidateApplications.accountId, admitCards.accountId),
        eq(candidateApplications.photoKey, admitCards.photoKey),
        eq(candidateApplications.fullName, admitCards.fullName),
      ))
      .innerJoin(seatAssignments, and(
        eq(seatAssignments.accountId, admitCards.accountId),
        eq(seatAssignments.centreShiftId, admitCards.centreShiftId),
        eq(seatAssignments.seatNumber, admitCards.seatNumber),
      )).where(condition).limit(1);
    return card;
  }

  router.use("/batch", requireRole("exam_admin"));

  router.get("/batch", async (_request, response) => {
    response.json({ batch: (await latestBatch()) ?? null });
  });

  router.post("/batch", async (request, response) => {
    if (!request.is("application/json")) {
      response.status(415).json({ error: "Send a JSON request." });
      return;
    }

    const [active] = await database.select().from(admitCardBatches).where(isNull(admitCardBatches.finishedAt));
    if (active) {
      response.status(202).json({ batch: active });
      return;
    }

    const [assigned] = await database.select({ id: seatAssignments.accountId }).from(seatAssignments).limit(1);
    if (!assigned) {
      response.status(409).json({ error: "Run seat allocation before generating admit cards." });
      return;
    }

    const [batch] = await database.insert(admitCardBatches).values({}).onConflictDoNothing().returning();
    response.status(202).json({ batch: batch ?? await latestBatch() });
  });

  router.get("/verify/:id", async (request, response) => {
    const id = request.params.id;
    const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
    const card = uuid.test(id) ? await currentCard(eq(admitCards.id, id)) : undefined;
    response.json({ valid: card?.status === "ready" });
  });

  router.use("/me", requireRole("candidate"));

  router.get("/me", async (_request, response) => {
    const card = await currentCard(eq(admitCards.accountId, response.locals.accountId));
    response.json({ status: card?.status ?? "waiting" });
  });

  router.get("/me/download", async (_request, response) => {
    const card = await currentCard(eq(admitCards.accountId, response.locals.accountId));
    if (!card || card.status !== "ready") {
      response.status(404).json({ error: "Your admit card is not ready." });
      return;
    }

    const bytes = await documents.read(admitCardKey(card.id));
    response.attachment("parikshahub-admit-card.pdf").send(bytes);
  });

  const handleError: ErrorRequestHandler = (error, _request, response, _next) => {
    console.error("Admit card request failed", error instanceof Error ? error.name : "Unknown error");
    response.status(500).json({ error: "Could not load or generate admit cards. Try again." });
  };
  router.use(handleError);
  return router;
}
