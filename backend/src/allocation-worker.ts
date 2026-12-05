import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
import { allocateSeats, type AllocationCandidate, type CentreShift } from "./seat-allocation.js";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("DATABASE_URL is required");

const database = new pg.Pool({ connectionString, max: 1, connectionTimeoutMillis: 5000 });
database.on("error", (error) => console.error("Allocation worker connection failed", error.name));

async function processRun() {
  const client = await database.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
    const { rows: [run] } = await client.query<{ id: string }>(`
      SELECT id FROM seat_allocation_runs WHERE status = 'queued'
      ORDER BY requested_at, id LIMIT 1 FOR UPDATE SKIP LOCKED
    `);
    if (!run) {
      await client.query("COMMIT");
      return;
    }

    const { rows: candidates } = await client.query<AllocationCandidate>(`
      SELECT ca.account_id AS "accountId", ca.first_district AS "firstDistrict",
        ca.second_district AS "secondDistrict", ca.third_district AS "thirdDistrict",
        ca.needs_ground_floor AS "needsGroundFloor", ca.needs_scribe AS "needsScribe"
      FROM candidate_applications ca
      JOIN accounts a ON a.id = ca.account_id
      LEFT JOIN exam_fee_payments fee ON fee.account_id = ca.account_id
      WHERE a.exam_fee_waiver_eligible OR fee.paid_at IS NOT NULL
      ORDER BY ca.submitted_at, ca.account_id
    `);
    const { rows: centres } = await client.query<CentreShift>(`
      SELECT id, district, centre_name AS "centreName", shift, capacity,
        ground_floor_seats AS "groundFloorSeats", scribe_capacity AS "scribeCapacity"
      FROM centre_shifts
    `);
    const { assignments, unassigned } = allocateSeats(candidates, centres);

    if (!unassigned) {
      // Replace the entire visible allocation only after all eligible candidates have a seat.
      await client.query("DELETE FROM seat_assignments");
      for (let start = 0; start < assignments.length; start += 10000) {
        const batch = assignments.slice(start, start + 10000);
        await client.query(`
          INSERT INTO seat_assignments (account_id, centre_shift_id, seat_number, ground_floor, uses_scribe)
          SELECT * FROM unnest($1::uuid[], $2::smallint[], $3::smallint[], $4::boolean[], $5::boolean[])
        `, [
          batch.map((seat) => seat.accountId), batch.map((seat) => seat.centreShiftId),
          batch.map((seat) => seat.seatNumber), batch.map((seat) => seat.groundFloor),
          batch.map((seat) => seat.usesScribe),
        ]);
      }
    }

    await client.query(`
      UPDATE seat_allocation_runs
      SET status = $2, eligible_count = $3, unassigned_count = $4, finished_at = now()
      WHERE id = $1
    `, [run.id, unassigned ? "failed" : "completed", candidates.length, unassigned]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

let stopping = false;
process.once("SIGINT", () => { stopping = true; });
process.once("SIGTERM", () => { stopping = true; });

console.log("Seat allocation worker ready");
while (!stopping) {
  try {
    await processRun();
    await delay(750);
  } catch (error) {
    console.error("Allocation run will be retried", error instanceof Error ? error.message : "Unknown error");
    await delay(2000);
  }
}
await database.end();
