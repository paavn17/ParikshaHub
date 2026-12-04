CREATE TABLE "exam_fee_payments" (
	"account_id" uuid PRIMARY KEY NOT NULL,
	"reference" uuid DEFAULT gen_random_uuid() NOT NULL,
	"charge_id" uuid,
	"paid_at" timestamp with time zone,
	CONSTRAINT "exam_fee_payments_reference_unique" UNIQUE("reference"),
	CONSTRAINT "exam_fee_payments_charge_id_unique" UNIQUE("charge_id"),
	CONSTRAINT "exam_fee_settled_together" CHECK (("exam_fee_payments"."charge_id" IS NULL) = ("exam_fee_payments"."paid_at" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "exam_fee_waiver_eligible" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "exam_fee_payments" ADD CONSTRAINT "exam_fee_payments_account_id_candidate_applications_account_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."candidate_applications"("account_id") ON DELETE no action ON UPDATE no action;