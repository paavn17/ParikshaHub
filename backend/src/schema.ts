import { sql } from "drizzle-orm";
import { boolean, check, date, index, integer, pgEnum, pgTable, smallint, text, timestamp, unique, uniqueIndex, uuid, varchar } from "drizzle-orm/pg-core";

export const accountRole = pgEnum("account_role", ["candidate", "exam_admin"]);

export const accounts = pgTable("accounts", {
  id: uuid("id").defaultRandom().primaryKey(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  role: accountRole("role").notNull().default("candidate"),
  examFeeWaiverEligible: boolean("exam_fee_waiver_eligible").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const sessions = pgTable("sessions", {
  tokenHash: text("token_hash").primaryKey(),
  accountId: uuid("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});

export const candidateApplications = pgTable("candidate_applications", {
  accountId: uuid("account_id").primaryKey().references(() => accounts.id, { onDelete: "cascade" }),
  fullName: varchar("full_name", { length: 120 }).notNull(),
  dateOfBirth: date("date_of_birth").notNull(),
  firstDistrict: smallint("first_district").notNull(),
  secondDistrict: smallint("second_district").notNull(),
  thirdDistrict: smallint("third_district").notNull(),
  needsGroundFloor: boolean("needs_ground_floor").notNull().default(false),
  needsScribe: boolean("needs_scribe").notNull().default(false),
  photoKey: text("photo_key").notNull(),
  photoType: text("photo_type").notNull(),
  submittedAt: timestamp("submitted_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  check("candidate_district_preferences", sql`
    ${table.firstDistrict} BETWEEN 1 AND 30
    AND ${table.secondDistrict} BETWEEN 1 AND 30
    AND ${table.thirdDistrict} BETWEEN 1 AND 30
    AND ${table.firstDistrict} <> ${table.secondDistrict}
    AND ${table.firstDistrict} <> ${table.thirdDistrict}
    AND ${table.secondDistrict} <> ${table.thirdDistrict}
  `),
]);

export const examFeePayments = pgTable("exam_fee_payments", {
  accountId: uuid("account_id").primaryKey().references(() => candidateApplications.accountId),
  reference: uuid("reference").notNull().defaultRandom().unique(),
  chargeId: uuid("charge_id").unique(),
  paidAt: timestamp("paid_at", { withTimezone: true }),
}, (table) => [
  check("exam_fee_settled_together", sql`(${table.chargeId} IS NULL) = (${table.paidAt} IS NULL)`),
]);

export const centreShifts = pgTable("centre_shifts", {
  id: smallint("id").primaryKey(),
  district: smallint("district").notNull(),
  centreName: text("centre_name").notNull(),
  shift: smallint("shift").notNull(),
  capacity: smallint("capacity").notNull(),
  groundFloorSeats: smallint("ground_floor_seats").notNull(),
  scribeCapacity: smallint("scribe_capacity").notNull(),
}, (table) => [
  unique("centre_shifts_centre_and_shift").on(table.centreName, table.shift),
  check("centre_shift_inventory", sql`
    ${table.district} BETWEEN 1 AND 30 AND ${table.shift} BETWEEN 1 AND 3
    AND ${table.capacity} BETWEEN 200 AND 1200
    AND ${table.groundFloorSeats} BETWEEN 0 AND ${table.capacity}
    AND ${table.scribeCapacity} BETWEEN 0 AND ${table.capacity}
  `),
]);

export const seatAssignments = pgTable("seat_assignments", {
  accountId: uuid("account_id").primaryKey().references(() => candidateApplications.accountId),
  centreShiftId: smallint("centre_shift_id").notNull().references(() => centreShifts.id),
  seatNumber: smallint("seat_number").notNull(),
  groundFloor: boolean("ground_floor").notNull(),
  usesScribe: boolean("uses_scribe").notNull(),
}, (table) => [
  unique("seat_assignments_one_candidate_per_seat").on(table.centreShiftId, table.seatNumber),
  check("seat_assignments_positive_number", sql`${table.seatNumber} > 0`),
]);

export const allocationStatus = pgEnum("allocation_status", ["queued", "completed", "failed"]);

export const seatAllocationRuns = pgTable("seat_allocation_runs", {
  id: uuid("id").defaultRandom().primaryKey(),
  status: allocationStatus("status").notNull().default("queued"),
  eligibleCount: integer("eligible_count"),
  unassignedCount: integer("unassigned_count"),
  requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
}, (table) => [
  uniqueIndex("seat_allocation_one_queued_run").on(table.status).where(sql`${table.status} = 'queued'`),
]);

export const admitCardStatus = pgEnum("admit_card_status", ["queued", "ready", "failed"]);

export const admitCardBatches = pgTable("admit_card_batches", {
  id: uuid("id").defaultRandom().primaryKey(),
  requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
  queuedAt: timestamp("queued_at", { withTimezone: true }),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  failedCount: integer("failed_count"),
}, (table) => [
  uniqueIndex("admit_card_one_open_batch").on(sql`(1)`).where(sql`${table.finishedAt} IS NULL`),
]);

export const admitCards = pgTable("admit_cards", {
  accountId: uuid("account_id").primaryKey().references(() => candidateApplications.accountId),
  id: uuid("id").notNull().defaultRandom().unique(),
  fullName: varchar("full_name", { length: 120 }).notNull(),
  photoKey: text("photo_key").notNull(),
  centreShiftId: smallint("centre_shift_id").notNull().references(() => centreShifts.id),
  seatNumber: smallint("seat_number").notNull(),
  status: admitCardStatus("status").notNull().default("queued"),
  attempts: smallint("attempts").notNull().default(0),
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("admit_cards_queue").on(table.nextAttemptAt, table.id).where(sql`${table.status} = 'queued'`),
]);
