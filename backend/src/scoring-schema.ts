import { sql } from "drizzle-orm";
import { boolean, check, date, index, integer, jsonb, pgTable, primaryKey, serial, smallint, text, timestamp, uuid } from "drizzle-orm/pg-core";
import type { KeyQuestion, MarkedAnswers } from "./scoring-contract.js";

export const scoringSheets = pgTable("scoring_sheets", {
  candidateId: uuid("candidate_id").primaryKey(),
  shift: smallint("shift").notNull(),
  birthDate: date("birth_date").notNull(),
  objectKey: text("object_key").notNull(),
  answers: jsonb("answers").$type<MarkedAnswers>().notNull(),
});

export const keyVersions = pgTable("key_versions", {
  shift: smallint("shift").notNull(),
  version: integer("version").notNull(),
  questions: jsonb("questions").$type<KeyQuestion[]>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [primaryKey({ columns: [table.shift, table.version] })]);

export const scoreRuns = pgTable("score_runs", {
  id: serial("id").primaryKey(),
  keyVersions: integer("key_versions").array().notNull(),
  requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  resultCount: integer("result_count"),
  normalisation: jsonb("normalisation"),
});

export const scoreResults = pgTable("score_results", {
  candidateId: uuid("candidate_id").notNull().references(() => scoringSheets.candidateId),
  runId: integer("run_id").notNull().references(() => scoreRuns.id),
  keyVersion: integer("key_version").notNull(),
  rawQuarters: integer("raw_quarters").notNull(),
  normalisedCents: integer("normalised_cents").notNull(),
  wrongCount: smallint("wrong_count").notNull(),
  rank: integer("rank").notNull(),
}, (table) => [
  primaryKey({ columns: [table.candidateId, table.runId] }),
  index("score_results_run_rank").on(table.runId, table.rank),
]);

export const resultPublication = pgTable("result_publication", {
  id: boolean("id").primaryKey().default(true),
  runId: integer("run_id").notNull().references(() => scoreRuns.id),
  releaseAt: timestamp("release_at", { withTimezone: true }).notNull(),
  confirmedAt: timestamp("confirmed_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [check("one_result_publication", sql`${table.id}`)]);
