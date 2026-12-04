import { and, eq, isNull } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import express, { type ErrorRequestHandler } from "express";
import type { AccountLookup } from "./auth.js";
import { examFeePaise, type GatewayCharge, readCharge, validCallback } from "./payment-contract.js";
import { accounts, candidateApplications, examFeePayments } from "./schema.js";

type FeeRecord = {
  waived: boolean;
  reference: string | null;
  paidAt: Date | null;
};

function feeStatus(fee?: FeeRecord) {
  if (!fee) return { status: "not_submitted", amountPaise: examFeePaise };
  if (fee.paidAt) return { status: "paid", amountPaise: examFeePaise, paidAt: fee.paidAt };
  if (fee.reference) return { status: "pending", amountPaise: examFeePaise };
  if (fee.waived) return { status: "waived", amountPaise: 0 };
  return { status: "unpaid", amountPaise: examFeePaise };
}

export function createExamFeeRouter(
  database: NodePgDatabase,
  getAccount: AccountLookup,
  gateway: { url: string; token: string; callbackSecret: string },
) {
  const router = express.Router();

  async function getFee(accountId: string) {
    const [fee] = await database.select({
      waived: accounts.examFeeWaiverEligible,
      reference: examFeePayments.reference,
      paidAt: examFeePayments.paidAt,
    }).from(candidateApplications)
      .innerJoin(accounts, eq(accounts.id, candidateApplications.accountId))
      .leftJoin(examFeePayments, eq(examFeePayments.accountId, candidateApplications.accountId))
      .where(eq(candidateApplications.accountId, accountId));
    return fee;
  }

  async function gatewayRequest(path: string, body?: object) {
    try {
      const response = await fetch(new URL(path, gateway.url), {
        method: body ? "POST" : "GET",
        headers: { Authorization: `Bearer ${gateway.token}`, "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(1500),
      });
      return response.ok ? readCharge(await response.json()) : null;
    } catch {
      return null;
    }
  }

  async function recordPayment(charge: GatewayCharge) {
    await database.update(examFeePayments)
      .set({ chargeId: charge.chargeId, paidAt: new Date() })
      .where(and(eq(examFeePayments.reference, charge.reference), isNull(examFeePayments.paidAt)));
  }

  router.post("/callback", express.raw({ type: "application/json", limit: "2kb" }), async (request, response) => {
    if (!Buffer.isBuffer(request.body) || !validCallback(
      request.body, request.get("x-gateway-signature"), gateway.callbackSecret,
    )) {
      response.status(401).json({ error: "Invalid gateway signature." });
      return;
    }

    let callback: GatewayCharge | null;
    try {
      callback = readCharge(JSON.parse(request.body.toString("utf8")));
    } catch {
      callback = null;
    }
    if (!callback) {
      response.status(400).json({ error: "Invalid payment callback." });
      return;
    }

    const [payment] = await database.select({ chargeId: examFeePayments.chargeId })
      .from(examFeePayments).where(eq(examFeePayments.reference, callback.reference));
    if (!payment) {
      response.status(404).json({ error: "Unknown payment reference." });
      return;
    }
    if (payment.chargeId === callback.chargeId) {
      response.sendStatus(204);
      return;
    }

    const confirmed = await gatewayRequest(`/payments/${callback.reference}`);
    if (!confirmed || confirmed.reference !== callback.reference) {
      response.status(503).json({ error: "Waiting for gateway confirmation." });
      return;
    }

    // A verified status query wins if the callback and the gateway disagree.
    await recordPayment(confirmed);
    response.sendStatus(204);
  });

  router.use(async (request, response, next) => {
    response.set("Cache-Control", "no-store");
    const account = await getAccount(request);
    if (!account || account.role !== "candidate") {
      response.status(account ? 403 : 401).json({ error: "Log in as a candidate to manage your exam fee." });
      return;
    }
    response.locals.accountId = account.id;
    next();
  });

  router.get("/", async (_request, response) => {
    response.json(feeStatus(await getFee(response.locals.accountId)));
  });

  router.post("/", express.json({ limit: "1kb" }), async (request, response) => {
    if (!request.is("application/json")) {
      response.status(415).json({ error: "Send a JSON request." });
      return;
    }

    const accountId: string = response.locals.accountId;
    let fee = await getFee(accountId);
    if (!fee) {
      response.status(409).json({ error: "Submit your application before paying." });
      return;
    }
    if (!fee.reference && !fee.waived) {
      await database.insert(examFeePayments).values({ accountId })
        .onConflictDoNothing({ target: examFeePayments.accountId });
      fee = await getFee(accountId);
    }

    if (fee?.reference && !fee.paidAt) {
      const charge = await gatewayRequest("/payments", {
        reference: fee.reference, accountId, amountPaise: examFeePaise,
      });
      if (charge?.reference === fee.reference) {
        const confirmed = await gatewayRequest(`/payments/${fee.reference}`);
        if (confirmed?.reference === fee.reference) await recordPayment(confirmed);
      }
      fee = await getFee(accountId);
    }
    response.json(feeStatus(fee));
  });

  const handleError: ErrorRequestHandler = (error, _request, response, _next) => {
    if (error.type === "entity.parse.failed" || error.type === "entity.too.large") {
      response.status(error.status).json({ error: "Invalid payment request." });
      return;
    }
    console.error("Exam fee request failed", error instanceof Error ? error.name : "Unknown error");
    response.status(500).json({ error: "Could not check the exam fee. Try again." });
  };
  router.use(handleError);
  return router;
}
