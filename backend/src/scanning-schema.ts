import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, pgTable, primaryKey, smallint, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import type { SheetReady } from "./scoring-contract.js";

export const scanBatches = pgTable("scan_batches", {
  id: uuid("id").defaultRandom().primaryKey(),
  hub: text("hub").notNull(),
  externalId: uuid("external_id").notNull(),
  manifestHash: text("manifest_hash").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  unique("scan_batch_per_hub").on(table.hub, table.externalId),
]);

export const scannedSheets = pgTable("scanned_sheets", {
  candidateId: uuid("candidate_id").primaryKey(),
  centreShiftId: smallint("centre_shift_id").notNull(),
  shift: smallint("shift").notNull(),
  seatNumber: smallint("seat_number").notNull(),
  sha256: text("sha256").notNull(),
  objectKey: text("object_key").notNull().unique(),
  receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
});

export const scanBatchItems = pgTable("scan_batch_items", {
  batchId: uuid("batch_id").notNull().references(() => scanBatches.id, { onDelete: "cascade" }),
  itemNumber: smallint("item_number").notNull(),
  candidateId: uuid("candidate_id").notNull(),
  centreShiftId: smallint("centre_shift_id").notNull(),
  shift: smallint("shift").notNull(),
  seatNumber: smallint("seat_number").notNull(),
  sha256: text("sha256").notNull(),
  received: boolean("received").notNull().default(false),
}, (table) => [
  primaryKey({ columns: [table.batchId, table.itemNumber] }),
]);

export const scanAnswerOutbox = pgTable("scan_answer_outbox", {
  candidateId: uuid("candidate_id").primaryKey().references(() => scannedSheets.candidateId),
  payload: jsonb("payload").$type<SheetReady>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  publishedAt: timestamp("published_at", { withTimezone: true }),
}, (table) => [index("scan_answer_outbox_pending").on(table.createdAt).where(sql`${table.publishedAt} IS NULL`)]);

export const scanIntakeClosure = pgTable("scan_intake_closure", {
  id: boolean("id").primaryKey().default(true),
  sheetCount: integer("sheet_count").notNull(),
  fingerprint: text("fingerprint").notNull(),
  closedAt: timestamp("closed_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [check("one_scan_intake_closure", sql`${table.id}`)]);
