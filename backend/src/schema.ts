import { sql } from "drizzle-orm";
import { boolean, check, date, pgEnum, pgTable, smallint, text, timestamp, uuid, varchar } from "drizzle-orm/pg-core";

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
