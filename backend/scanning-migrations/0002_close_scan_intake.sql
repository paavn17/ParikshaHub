CREATE TABLE "scan_intake_closure" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"sheet_count" integer NOT NULL,
	"fingerprint" text NOT NULL,
	"closed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "one_scan_intake_closure" CHECK ("scan_intake_closure"."id")
);
