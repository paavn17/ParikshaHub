CREATE TABLE "scan_batch_items" (
	"batch_id" uuid NOT NULL,
	"item_number" smallint NOT NULL,
	"candidate_id" uuid NOT NULL,
	"centre_shift_id" smallint NOT NULL,
	"shift" smallint NOT NULL,
	"seat_number" smallint NOT NULL,
	"sha256" text NOT NULL,
	"received" boolean DEFAULT false NOT NULL,
	CONSTRAINT "scan_batch_items_batch_id_item_number_pk" PRIMARY KEY("batch_id","item_number")
);
--> statement-breakpoint
CREATE TABLE "scan_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"hub" text NOT NULL,
	"external_id" uuid NOT NULL,
	"manifest_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scan_batch_per_hub" UNIQUE("hub","external_id")
);
--> statement-breakpoint
CREATE TABLE "scanned_sheets" (
	"candidate_id" uuid PRIMARY KEY NOT NULL,
	"centre_shift_id" smallint NOT NULL,
	"shift" smallint NOT NULL,
	"seat_number" smallint NOT NULL,
	"sha256" text NOT NULL,
	"object_key" text NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scanned_sheets_object_key_unique" UNIQUE("object_key")
);
--> statement-breakpoint
ALTER TABLE "scan_batch_items" ADD CONSTRAINT "scan_batch_items_batch_id_scan_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."scan_batches"("id") ON DELETE cascade ON UPDATE no action;