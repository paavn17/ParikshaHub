CREATE TABLE "result_publication" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"run_id" integer NOT NULL,
	"release_at" timestamp with time zone NOT NULL,
	"confirmed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "one_result_publication" CHECK ("result_publication"."id")
);
--> statement-breakpoint
ALTER TABLE "result_publication" ADD CONSTRAINT "result_publication_run_id_score_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."score_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "score_results_run_rank" ON "score_results" USING btree ("run_id","rank");