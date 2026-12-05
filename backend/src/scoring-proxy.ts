import express, { type RequestHandler } from "express";
import type { AccountLookup } from "./auth.js";

export function createScoringProxy(getAccount: AccountLookup, baseUrl: string, token: string) {
  const router = express.Router();

  function forward(role: "exam_admin" | "candidate", path: (accountId: string, shift: string, after: string) => string): RequestHandler {
    return async (request, response) => {
      response.set("Cache-Control", "no-store");
      const account = await getAccount(request);
      if (!account || account.role !== role) {
        response.status(account ? 403 : 401).json({ error: "This account cannot access that scoring action." });
        return;
      }
      if (request.method === "POST" && !request.is("application/json")) {
        response.status(415).json({ error: "Send a JSON request." });
        return;
      }

      try {
        const upstream = await fetch(new URL(path(account.id, String(request.params.shift ?? ""), String(request.query.after ?? "")), baseUrl), {
          method: request.method,
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: request.method === "POST" ? JSON.stringify(request.body ?? {}) : undefined,
          signal: AbortSignal.timeout(10000),
        });
        response.status(upstream.status)
          .type(upstream.headers.get("content-type") ?? "application/json")
          .send(await upstream.text());
      } catch {
        response.status(503).json({ error: "Scoring is temporarily unavailable." });
      }
    };
  }

  router.get("/admin", forward("exam_admin", () => "/admin"));
  router.post("/runs", express.json({ limit: "16kb" }), forward("exam_admin", () => "/runs"));
  router.post("/keys/:shift/revisions", express.json({ limit: "16kb" }),
    forward("exam_admin", (_id, shift) => `/keys/${encodeURIComponent(shift!)}/revisions`));
  router.post("/publication", express.json({ limit: "2kb" }), forward("exam_admin", () => "/publication"));
  router.get("/publication/merit", forward("exam_admin",
    (_id, _shift, after) => `/publication/merit?after=${encodeURIComponent(after)}`));
  router.get("/me", forward("candidate", (id) => `/results/${id}`));
  return router;
}
