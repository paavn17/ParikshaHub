# ParikshaHub

## Reviewer quick start

Clone the repository and open its root directory. Start Docker Desktop on Windows or macOS, or Docker Engine with the Compose plugin on Linux.

```sh
docker compose up --build
```

Open [ParikshaHub](http://localhost:5173) and sign in using one of the demo accounts below. The [health endpoint](http://localhost:5173/api/applications/health) checks that the API can reach PostgreSQL.

Stop the stack with `docker compose down`. PostgreSQL, Redis, RabbitMQ, and SeaweedFS keep their data in named volumes.

## Submission documents

- [Solution and scenario coverage](docs/solution.md)
- [OpenAPI contract](docs/openapi.yaml)
- [Events and queues](docs/events.md)
- [Operations and recovery](docs/operations.md)

The reviewer demo runs locally from the repository. The walkthrough link will be added after recording. The commands below cover the individual checks. The recovery and load checks also have standalone commands.

| Container | Role | Address inside Compose |
| --- | --- | --- |
| `frontend` | React and Vite | `frontend:5173` |
| `applications-api` | Express and TypeScript | `applications-api:3000` |
| `postgres` | Applications database | `postgres:5432` |
| `allocation-worker` | Assigns seats in the background | Internal worker |
| `admit-card-worker` | Generates admit card PDFs in the background | Internal worker |
| `payment-gateway` | Simulated charges and callbacks | `payment-gateway:3001` |
| `scanning-api` | Matches and stores scanned answer sheets | `scanning-api:3010` |
| `scoring-api` | Owns answer-key versions and provisional scores | `scoring-api:3020` |
| `scoring-worker` | Imports marked answers and runs scoring | Internal worker |
| `scanning-hub` | On-demand scanning simulator | Internal tool |
| `redis` | Cache and simulator records | `redis:6379` |
| `rabbitmq` | Event broker and job queues | `rabbitmq:5672` |
| `object-storage` | SeaweedFS S3-compatible file storage | `object-storage:8333` |

## Local demo logins

| Role | Email | Password |
| --- | --- | --- |
| Candidate | `candidate@parikshahub.test` | `pariksha-local-candidate` |
| Candidate with a fee waiver | `waived-candidate@parikshahub.test` | `pariksha-local-waived` |
| Exam admin | `admin@parikshahub.test` | `pariksha-local-admin` |

Docker Compose creates these accounts after applying the migrations. Starting the stack again preserves existing accounts and data. Candidates can submit one exam application with three district preferences, accessibility needs, and a JPEG or PNG photo. Candidate accounts can also be created from the sign-up form.

To check both TypeScript workspaces outside Docker, use Node.js 22 and run `npm ci` followed by `npm run build` from the repository root.

## Simulated exam fee

Submit an application to see the fee on the same page. The simulator charges no real money. The waived demo candidate is marked eligible by the server during seeding.

With the stack running, exercise a timeout, the first callback, and the duplicate scheduled one hour later. The test advances the simulator's delivery schedule and uses a fresh synthetic application.

```sh
docker compose exec -T applications-api node backend/test/payment-timeout.mjs
```

## Seat allocation

Log in as the exam admin and select **Run allocation**. Candidates who submitted an application and paid or received a waiver can view their seat below the fee panel.

The worker claims queued runs in PostgreSQL and publishes the complete assignment in one transaction. First preferences are processed before second and third preferences, in submission-time order. Ties use account ID. Remaining candidates are offered a suitable seat in another district. Demo ground-floor seats are reserved for candidates who need them, and each centre shift has a fixed scribe capacity. If any candidate cannot be seated, the run reports the shortage and preserves the previous assignments.

The algorithm test uses all 450 demo centres and 900,000 synthetic candidates.

```sh
docker compose exec -T applications-api node backend/test/seat-allocation.mjs
```

## Admit cards

After a candidate submits their form, pays or gets a waiver, and has a seat assigned, the exam admin can select **Generate admit cards**. Candidates can download their PDF below their seat details. The QR verifier reports validity without exposing candidate details.

The worker uses a durable PostgreSQL queue and stores each private PDF in object storage. If the worker is killed, restart it with `docker compose start admit-card-worker`. Pending cards resume using their existing document IDs. Set `PUBLIC_APP_URL` to the deployed frontend origin before generating cards when the QR codes need to work outside the local demo.

### Admit card recovery check

Use a fresh Compose project with a free local port 5173. The host also needs Node.js 22 to run the check.

```sh
docker compose -p parikshahub-card-verify up -d --build --wait
node backend/test/admit-card-recovery.mjs parikshahub-card-verify
docker compose -p parikshahub-card-verify down
```

The script generates a small synthetic cohort, kills the admit card worker mid-batch, restarts it, and checks the completed PDFs and their IDs. Use an unused project name for the next run, with the same `parikshahub-...-verify` pattern.

## Answer-sheet uploads

After allocation, copy the centre, shift, and seat number from each candidate's seat details into the simulator. It generates example scan images and uploads them as a batch. To simulate an interruption, use a batch ID and stop after the first sheet. Replace the example seat references with two assigned seats.

```sh
docker compose run --rm scanning-hub --batch-id 44d50b40-91df-416d-8f39-40e27fbd0d4f --seat "Centre 001,1,121" --seat "Centre 001,1,122" --stop-after 1
docker compose run --rm scanning-hub --batch-id 44d50b40-91df-416d-8f39-40e27fbd0d4f --seat "Centre 001,1,121" --seat "Centre 001,1,122"
```

The second command sends only missing sheets. Use `--replay` to resend a full batch. Each manifest row has an image checksum. Scanning matches seat references through the Applications API and keeps one private scan per candidate in its own database and object storage.

Run Scenario 7 in a fresh Compose project so its synthetic applications and allocations are isolated.

```sh
docker compose -p parikshahub-scan-test up -d --build --wait scanning-api payment-gateway allocation-worker
docker compose -p parikshahub-scan-test exec -T scanning-api node backend/test/scanning-batch.mjs
docker compose -p parikshahub-scan-test down --volumes
```

## Answer-key corrections and scoring

The scanning simulator attaches 150 synthetic marked answers to each scan. The Scoring service imports them through RabbitMQ. Wait for the sheet count in the exam-admin **Answer keys and scoring** panel, then select **Calculate current scores** to produce the first provisional scores.

Choose a shift, enter one or more question corrections, and select **Publish revised key**. An accepted-answer list can contain multiple choices. A dropped question gives every candidate in that shift one mark. A new version queues re-scoring and recalculates normalised marks and ranks across shifts. Candidates can see their provisional marks and per-question changes below their seat details. Normalisation uses population standard deviations. A zero-variance shift receives the overall mean.

Run the scanning and scoring scenario in a fresh Compose project. The test uses synthetic applications and replayed scans, then revises three answers and drops one question.

```sh
docker compose -p parikshahub-score-test up -d --build --wait scanning-api payment-gateway allocation-worker scoring-worker
docker compose -p parikshahub-score-test exec -T scanning-api node backend/test/scanning-batch.mjs --scoring
docker compose -p parikshahub-score-test exec -T scoring-api node backend/test/scoring-math.mjs
docker compose -p parikshahub-score-test down --volumes
```

## Final result publication

Once every uploaded answer sheet has been scored, open **Final result publication** as the exam admin. Enter the release date and time in IST and select **Confirm keys and schedule**. Scheduling confirms the current answer-key versions, checks the full scored batch, and closes scan intake. Candidates see the release time until the result becomes available. At release, they can see their final marks and rank. The admin can open the published merit list.

The release time is enforced when results are requested. The scoring worker can be stopped once publication is scheduled and the completed results will still release.

Run the final publication test in a fresh Compose project. It checks an unscored upload, the release gate, and the published merit list.

```sh
docker compose -p parikshahub-final-test up -d --build --wait scanning-api payment-gateway allocation-worker scoring-worker
docker compose -p parikshahub-final-test exec -T scanning-api node backend/test/scanning-batch.mjs --scoring --publication
docker compose -p parikshahub-final-test down --volumes
```

## Result lookup load check

With the stack running on port 5173, set `LOAD_CANDIDATE_EMAIL` and `LOAD_CANDIDATE_PASSWORD` in your shell to a synthetic candidate account with a released result. Run `node backend/test/result-lookup-load.mjs` on the host. The script sends 300 lookups each at concurrency 1, 10, 25, and 50, then reports throughput, latency, and errors. See [operations](docs/operations.md) for the observed local results.

## Database migrations

Create a new migration file for every schema change or one-off data correction required by a release. This includes creating tables, changing columns, adding constraints or indexes, and backfilling data. Keep each service's migrations with the backend code for that service.

Commit migration files in Git with the code that uses them. Use descriptive names and apply migrations in order. Once a migration has been applied, keep it in the history and put any correction in a new file.

The Applications API applies Drizzle migrations from `backend/migrations/` before it starts. To generate a new named migration after editing `backend/src/schema.ts`, run `npm run db:generate --workspace backend -- --name describe-the-change` and commit the generated SQL and metadata.

The scanning service keeps its migration history in `backend/scanning-migrations/`. Use `npm run db:generate:scanning --workspace backend -- --name describe-the-change` after editing its schema.

The scoring service keeps its migrations in `backend/scoring-migrations/`. Generate a new file with `npm run db:generate:scoring --workspace backend -- --name describe-the-change`.
