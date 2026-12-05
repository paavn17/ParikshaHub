CREATE TYPE "public"."admit_card_status" AS ENUM('queued', 'ready', 'failed');--> statement-breakpoint
CREATE TABLE "admit_card_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"queued_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"failed_count" integer
);
--> statement-breakpoint
CREATE TABLE "admit_cards" (
	"account_id" uuid PRIMARY KEY NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"full_name" varchar(120) NOT NULL,
	"photo_key" text NOT NULL,
	"centre_shift_id" smallint NOT NULL,
	"seat_number" smallint NOT NULL,
	"status" "admit_card_status" DEFAULT 'queued' NOT NULL,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "admit_cards_id_unique" UNIQUE("id")
);
--> statement-breakpoint
ALTER TABLE "admit_cards" ADD CONSTRAINT "admit_cards_account_id_candidate_applications_account_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."candidate_applications"("account_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admit_cards" ADD CONSTRAINT "admit_cards_centre_shift_id_centre_shifts_id_fk" FOREIGN KEY ("centre_shift_id") REFERENCES "public"."centre_shifts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "admit_card_one_open_batch" ON "admit_card_batches" USING btree ((1)) WHERE "admit_card_batches"."finished_at" IS NULL;--> statement-breakpoint
CREATE INDEX "admit_cards_queue" ON "admit_cards" USING btree ("next_attempt_at","id") WHERE "admit_cards"."status" = 'queued';