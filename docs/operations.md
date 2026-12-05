# ParikshaHub operations

## Reviewer setup

The demo runs locally through Docker Compose. Start at the repository root with `docker compose up --build`, then open `http://localhost:5173`. The [README](../README.md) has demo accounts and scenario commands. The exposed frontend port binds to loopback, and internal services use the Compose network. Named volumes retain PostgreSQL, RabbitMQ, Redis, and object storage state between restarts. Use synthetic records for the demo.

Public deployment is outside the current submission package. If a public environment is added, set `PUBLIC_APP_URL` before generating cards, use HTTPS and secure cookies, replace local service credentials, and expose only the frontend and intended HTTP routes.

## Recovery and scaling

- **Allocation.** A queued run is retried if its transaction is interrupted. Check the latest run and unassigned count before generating cards. The current allocator builds the result in memory and publishes the assignments together.
- **Admit cards.** Use `docker compose logs admit-card-worker` and check the batch or candidate status. After a worker crash, `docker compose start admit-card-worker` resumes pending cards. For a local concurrency exercise, `docker compose up -d --scale admit-card-worker=2 admit-card-worker` adds a replica. Each worker attempts up to four cards concurrently, and replicas share the PostgreSQL work queue. For terminal failures, investigate the candidate photo and object storage, then enqueue a new batch from the admin UI.
- **Scanning.** Resume a partial batch with the same hub and batch UUID. The response distinguishes pending image rows from pending answer rows. Check both counts before expecting the batch to be fully scoreable. For broker outages, inspect unpublished outbox rows and allow the publisher to reconnect. Inspect dead letters after correcting the root cause before any manual replay.
- **Scoring and publication.** Check that the imported candidate count matches the expected intake, then score using the latest key versions. Score outputs and run completion commit together. Confirm a future release only after the complete cohort scores. If scheduling times out, retry with the same cohort and check whether intake has already closed. Final lookups use the pinned run and the database clock, so the scoring worker can stop after scheduling.
- **Payments.** Inspect the stored reference, simulator receipt, and callback delivery status when a fee remains pending. Preserve the original reference on retry. Redis stores simulator receipts and deliveries, and PostgreSQL stores the authoritative application fee state.

## Capacity targets and measurements

| Workload from the brief | Average throughput implied by the brief | First constraints to measure |
| --- | --- | --- |
| 900,000 card downloads over 48 hours | 5.2 downloads/s before bursts | API buffering, database lookups, and object-store throughput |
| 2,000,000 result lookups in one hour | 556 lookups/s | Auth and score reads, database connection pools, API latencies |
| 900,000 notifications in 30 minutes | 500 sends/s | A single 100 sends/s SMS vendor can attempt only 180,000 sends in that window. A future design needs additional provider capacity and a delivery reconciliation strategy. |

### Local result lookup measurement

The Windows Docker Desktop run used one synthetic candidate session and 300 authenticated requests per level against one released result. The scoring worker was stopped. The frontend, Applications API, Scoring API, and their databases stayed online.

| Concurrent requests | Successful lookups/s | p50 (ms) | p95 (ms) | Failures |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 121.7 | 7.3 | 13.4 | 0 |
| 10 | 482.8 | 18.1 | 31.4 | 0 |
| 25 | 421.9 | 45.3 | 173.8 | 0 |
| 50 | 533.1 | 86.5 | 119.1 | 0 |

Median latency increased as concurrency rose. Peak tested throughput was about 533 lookups/s at 50 concurrent requests. These are short localhost measurements with a small result cohort and one login, so sustained peak capacity and the failure threshold remain unverified. Merit-list pagination and concurrent admit card downloads were outside this measurement. The recovery check verified 606 completed cards with a worker kill mid-batch. A production capacity estimate still needs a measured card generation and download rate.

## Monitoring and cost

The current demo exposes service health checks, worker logs, and basic admin progress. For a hosted deployment, alert on growth in oldest queued-job age, new dead letters, repeated card failures, unmatched payment callbacks, storage errors, and rising result lookup latency or HTTP error rates. Back up PostgreSQL and object storage together and verify restore before public use.

Local execution adds no hosting subscription. A future production estimate should price compute and PostgreSQL, broker/cache, storage and egress, backups, observability, and per-message fees separately. A production monthly total remains open until there is a hosting configuration and sustained capacity measurement.
