CREATE TABLE "key_versions" (
	"shift" smallint NOT NULL,
	"version" integer NOT NULL,
	"questions" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "key_versions_shift_version_pk" PRIMARY KEY("shift","version")
);
--> statement-breakpoint
CREATE TABLE "score_results" (
	"candidate_id" uuid NOT NULL,
	"run_id" integer NOT NULL,
	"key_version" integer NOT NULL,
	"raw_quarters" integer NOT NULL,
	"normalised_cents" integer NOT NULL,
	"wrong_count" smallint NOT NULL,
	"rank" integer NOT NULL,
	CONSTRAINT "score_results_candidate_id_run_id_pk" PRIMARY KEY("candidate_id","run_id")
);
--> statement-breakpoint
CREATE TABLE "score_runs" (
	"id" serial PRIMARY KEY NOT NULL,
	"key_versions" integer[] NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"result_count" integer,
	"normalisation" jsonb
);
--> statement-breakpoint
CREATE TABLE "scoring_sheets" (
	"candidate_id" uuid PRIMARY KEY NOT NULL,
	"shift" smallint NOT NULL,
	"birth_date" date NOT NULL,
	"object_key" text NOT NULL,
	"answers" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "score_results" ADD CONSTRAINT "score_results_candidate_id_scoring_sheets_candidate_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."scoring_sheets"("candidate_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "score_results" ADD CONSTRAINT "score_results_run_id_score_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."score_runs"("id") ON DELETE no action ON UPDATE no action;