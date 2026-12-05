CREATE TABLE "scan_answer_outbox" (
	"candidate_id" uuid PRIMARY KEY NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "scan_answer_outbox" ADD CONSTRAINT "scan_answer_outbox_candidate_id_scanned_sheets_candidate_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."scanned_sheets"("candidate_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "scan_answer_outbox_pending" ON "scan_answer_outbox" USING btree ("created_at") WHERE "scan_answer_outbox"."published_at" IS NULL;