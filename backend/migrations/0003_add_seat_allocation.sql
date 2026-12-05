CREATE TYPE "public"."allocation_status" AS ENUM('queued', 'completed', 'failed');--> statement-breakpoint
CREATE TABLE "centre_shifts" (
	"id" smallint PRIMARY KEY NOT NULL,
	"district" smallint NOT NULL,
	"centre_name" text NOT NULL,
	"shift" smallint NOT NULL,
	"capacity" smallint NOT NULL,
	"ground_floor_seats" smallint NOT NULL,
	"scribe_capacity" smallint NOT NULL,
	CONSTRAINT "centre_shifts_centre_and_shift" UNIQUE("centre_name","shift"),
	CONSTRAINT "centre_shift_inventory" CHECK (
    "centre_shifts"."district" BETWEEN 1 AND 30 AND "centre_shifts"."shift" BETWEEN 1 AND 3
    AND "centre_shifts"."capacity" BETWEEN 200 AND 1200
    AND "centre_shifts"."ground_floor_seats" BETWEEN 0 AND "centre_shifts"."capacity"
    AND "centre_shifts"."scribe_capacity" BETWEEN 0 AND "centre_shifts"."capacity"
  )
);
--> statement-breakpoint
CREATE TABLE "seat_allocation_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"status" "allocation_status" DEFAULT 'queued' NOT NULL,
	"eligible_count" integer,
	"unassigned_count" integer,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "seat_assignments" (
	"account_id" uuid PRIMARY KEY NOT NULL,
	"centre_shift_id" smallint NOT NULL,
	"seat_number" smallint NOT NULL,
	"ground_floor" boolean NOT NULL,
	"uses_scribe" boolean NOT NULL,
	CONSTRAINT "seat_assignments_one_candidate_per_seat" UNIQUE("centre_shift_id","seat_number"),
	CONSTRAINT "seat_assignments_positive_number" CHECK ("seat_assignments"."seat_number" > 0)
);
--> statement-breakpoint
ALTER TABLE "seat_assignments" ADD CONSTRAINT "seat_assignments_account_id_candidate_applications_account_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."candidate_applications"("account_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seat_assignments" ADD CONSTRAINT "seat_assignments_centre_shift_id_centre_shifts_id_fk" FOREIGN KEY ("centre_shift_id") REFERENCES "public"."centre_shifts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "seat_allocation_one_queued_run" ON "seat_allocation_runs" USING btree ("status") WHERE "seat_allocation_runs"."status" = 'queued';