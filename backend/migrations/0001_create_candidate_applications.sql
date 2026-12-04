CREATE TABLE "candidate_applications" (
	"account_id" uuid PRIMARY KEY NOT NULL,
	"full_name" varchar(120) NOT NULL,
	"date_of_birth" date NOT NULL,
	"first_district" smallint NOT NULL,
	"second_district" smallint NOT NULL,
	"third_district" smallint NOT NULL,
	"needs_ground_floor" boolean DEFAULT false NOT NULL,
	"needs_scribe" boolean DEFAULT false NOT NULL,
	"photo_key" text NOT NULL,
	"photo_type" text NOT NULL,
	"submitted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "candidate_district_preferences" CHECK (
    "candidate_applications"."first_district" BETWEEN 1 AND 30
    AND "candidate_applications"."second_district" BETWEEN 1 AND 30
    AND "candidate_applications"."third_district" BETWEEN 1 AND 30
    AND "candidate_applications"."first_district" <> "candidate_applications"."second_district"
    AND "candidate_applications"."first_district" <> "candidate_applications"."third_district"
    AND "candidate_applications"."second_district" <> "candidate_applications"."third_district"
  )
);
--> statement-breakpoint
ALTER TABLE "candidate_applications" ADD CONSTRAINT "candidate_applications_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;