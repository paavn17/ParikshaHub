import express, { type ErrorRequestHandler } from "express";
import type pg from "pg";
import { maxBatchSheets, readSeatReference, type ResolvedSeat } from "./scan-contract.js";

export function createScanSeatLookup(database: pg.Pool, token: string) {
  const router = express.Router();

  router.use((request, response, next) => {
    response.set("Cache-Control", "no-store");
    if (request.get("authorization") !== `Bearer ${token}`) {
      response.sendStatus(401);
      return;
    }
    next();
  });

  router.post("/resolve", express.json({ limit: "128kb" }), async (request, response) => {
    const seats: unknown = request.body?.seats;
    if (!Array.isArray(seats) || seats.length === 0 || seats.length > maxBatchSheets) {
      response.status(400).json({ error: "Provide a batch of seat references." });
      return;
    }
    const parsed = seats.map(readSeatReference);
    if (parsed.some((seat) => seat === null)) {
      response.status(400).json({ error: "Invalid seat reference." });
      return;
    }

    const { rows } = await database.query<Omit<ResolvedSeat, "candidateId"> & { candidateId: string | null }>(`
      SELECT assignments.account_id AS "candidateId", centres.id AS "centreShiftId",
        requested.shift, requested."seatNumber"
      FROM jsonb_to_recordset($1::jsonb)
        AS requested(position integer, centre text, shift smallint, "seatNumber" smallint)
      LEFT JOIN centre_shifts centres ON centres.centre_name = requested.centre AND centres.shift = requested.shift
      LEFT JOIN seat_assignments assignments
        ON assignments.centre_shift_id = centres.id AND assignments.seat_number = requested."seatNumber"
      ORDER BY requested.position
    `, [JSON.stringify(parsed.map((seat, position) => ({ ...seat, position })))]);
    const missing = rows.flatMap((row, position) => row.candidateId ? [] : [position + 1]);
    if (missing.length) {
      response.status(422).json({ error: "These manifest rows do not have an assigned candidate.", missing });
      return;
    }
    response.json({ seats: rows });
  });

  router.get("/birth-date/:candidateId", async (request, response) => {
    const id = request.params.candidateId;
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) {
      response.sendStatus(400);
      return;
    }
    const { rows: [candidate] } = await database.query<{ birthDate: string }>(
      'SELECT date_of_birth::text AS "birthDate" FROM candidate_applications WHERE account_id = $1', [id],
    );
    if (!candidate) {
      response.sendStatus(404);
      return;
    }
    response.json(candidate);
  });

  const handleError: ErrorRequestHandler = (error, _request, response, _next) => {
    const status = error.status === 400 || error.status === 413 ? error.status : 503;
    response.status(status).json({ error: "Could not resolve seat references." });
  };
  router.use(handleError);
  return router;
}
