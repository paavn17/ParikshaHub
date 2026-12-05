# ParikshaHub

Start the local scaffold with Docker Desktop running.

```sh
docker compose up --build
```

Open [ParikshaHub](http://localhost:5173). Log in with either demo account below as soon as the app starts. The [health endpoint](http://localhost:5173/api/applications/health) checks that the API can reach PostgreSQL.

Stop the stack with `docker compose down`. PostgreSQL, Redis, RabbitMQ, and SeaweedFS keep their data in named volumes.

| Container | Role | Address inside Compose |
| --- | --- | --- |
| `frontend` | React and Vite | `frontend:5173` |
| `applications-api` | Express and TypeScript | `applications-api:3000` |
| `postgres` | Applications database | `postgres:5432` |
| `allocation-worker` | Assigns seats in the background | Internal worker |
| `admit-card-worker` | Generates admit card PDFs in the background | Internal worker |
| `payment-gateway` | Simulated charges and callbacks | `payment-gateway:3001` |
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

## Database migrations

Create a new migration file for every schema change or one-off data correction required by a release. This includes creating tables, changing columns, adding constraints or indexes, and backfilling data. Keep each service's migrations with the backend code for that service.

Commit migration files in Git with the code that uses them. Use descriptive names and apply migrations in order. Once a migration has been applied, keep it in the history and put any correction in a new file.

The Applications API applies Drizzle migrations from `backend/migrations/` before it starts. To generate a new named migration after editing `backend/src/schema.ts`, run `npm run db:generate --workspace backend -- --name describe-the-change` and commit the generated SQL and metadata.
