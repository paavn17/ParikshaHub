# ParikshaHub solution

ParikshaHub models a three-shift recruitment exam from application and fee payment through seat allocation, admit card generation, answer-sheet intake, scoring, and scheduled results. The reviewer demo runs locally from a fresh clone with Docker Compose. It uses seeded centres and roles, a simulated gateway, and generated scans and marks.

## Requirements and decisions

| Decision | Reason and consequence |
| --- | --- |
| Confirm charges by reference | The gateway can time out after taking a payment. Applications saves a reference per candidate, checks the gateway's recorded charge, and requires a signed callback with matching charge details before recording payment. A retry reuses the reference. Waivers are a server-side eligibility decision. |
| Allocate in district-preference passes | Process first, second, then third preferences, with submission time and account ID determining order within a pass. Try a suitable seat in another district for remaining applicants. Ground-floor seats are reserved for people who need them, and scribe capacity limits placements. A run with a shortage preserves the previously published assignments. |
| Generate a private PDF per card version | A durable queue splits the batch into cards. Retries reuse the same object key for that card ID. The public QR check returns a boolean and checks the card against the current seat and application details. If those details change, a later batch can reissue the affected card. |
| Separate image intake from marked answers | Hubs can resume individual items using a manifest and checksums. A candidate has one accepted scan. A matching replay is safe, while a conflicting image or set of marks requires operator investigation. A simulator supplies marked answers for the same image. |
| Use RabbitMQ where data crosses a service boundary | Scanning writes a transactional outbox entry before publishing a sheet-ready message. Publisher confirms and an idempotent consumer address retries across services. The allocation, card, and scoring job queues use their owning PostgreSQL databases so state and job creation can commit together. |
| Version answer keys and scoring runs | A revision stores a key version for one shift and a run pins all three versions. Scores use integer quarter-marks before normalisation. A completed run retains its statistics and result rows. Candidate explanations compare question-level changes with the previous run when that shift's key changes. |
| Resolve ambiguity in ranking | Apply population standard deviations and round normalised marks to two decimals. Use the overall mean for a zero-variance shift. Rank by rounded normalised marks, fewer wrong answers, earlier birth date, then candidate ID when all specified tie-breakers match. |
| Gate results by the scheduled instant | The Scoring API requires a completed run against the latest keys and a matching cohort in Scanning. After confirmation, Scanning closes intake. The database clock gates final reads from the chosen run. The candidate's provisional result is available before scheduling and hidden while the scheduled publication is pending. |

## Architecture

```mermaid
flowchart LR
  Browser["Candidate or exam admin"] --> Frontend["Vite frontend and API proxy"]
  Frontend --> Applications["Applications API"]
  Applications --> AppsDB[("Applications database")]
  Applications --> Gateway["Payment simulator"]
  Gateway --> Redis[("Redis receipts and callbacks")]
  Gateway -->|"Signed callback"| Applications
  Allocation["Allocation worker"] --> AppsDB
  Cards["Admit card worker"] --> AppsDB
  Cards --> Objects[("Private S3-compatible storage")]
  Applications --> Objects
  Hub["Scanning hub simulator"] --> Scanning["Scanning API and outbox publisher"]
  Scanning -->|"Seat lookup"| Applications
  Scanning --> ScanDB[("Scanning database and outbox")]
  Scanning --> Objects
  Scanning -->|"Sheet-ready v1"| Broker["RabbitMQ"]
  Broker --> ScoreWorker["Scoring worker"]
  ScoreWorker -->|"Birth date for tie-breaks"| Applications
  ScoreWorker --> ScoreDB[("Scoring database")]
  Applications --> Scoring["Scoring API"]
  Scoring --> ScoreDB
  Scoring -->|"Confirm sheet cohort and close intake"| Scanning
```

Applications owns the candidate record, fee state, seat assignment, and admit card status. Its two workers use the same database because they perform work within that service boundary. Scanning owns images and manifest progress. Scoring owns imported marks, answer keys, score runs, and publication. The three logical databases share a PostgreSQL instance in the local demo. Calls between services use HTTP or RabbitMQ.

## Scenario coverage

The table records evidence from a fresh, isolated Docker Compose run. Scenario numbers refer to the assessment brief.

| # | Status | Evidence or remaining gap |
| --- | --- | --- |
| 1 | Passed | `payment-timeout.mjs` confirmed one charge, two success callbacks, and an unchanged paid record after retries. |
| 2 | Algorithm passed | `seat-allocation.mjs` verified capacity, accessibility, and identical rerun output for 900,000 synthetic candidates. Full-volume submission and database execution remain unverified. |
| 3 | Gap | Centre cancellation, targeted reallocation, and notification are missing. |
| 4 | Scaled-down recovery passed | The worker was killed at 24 of 606 cards ready. After restart all 606 cards were ready, with the same IDs and one PDF per card. The 900,000-card run remains unverified. |
| 5 | Partial | A changed photo invalidates the old card and a subsequent batch can reissue it. Automatic priority reissue is missing. |
| 6 | Partial | Candidate status and download endpoints exist. Concurrent download capacity remains unmeasured. |
| 7 | Passed | `scanning-batch.mjs` verified interrupted upload, resume, and replay with one scan file per candidate. |
| 8 | Gap | Human review for unreadable scans is missing. |
| 9 | Gap | Paid objections and refunds are missing. |
| 10 | Passed for the test cohort | The scoring scenario verified three revised answers and a dropped question. The math checks covered scoring, population normalisation, and rank tie-breaks. |
| 11 | Recovery path implemented | An interrupted scoring transaction is rolled back and the run remains pending. A 300,000-sheet worker-kill run is missing. |
| 12 | Partial | Publication gating and merit access passed. A short local check completed 1,200 lookups with the scoring worker stopped. Peak traffic and reads during a Scoring API outage remain unverified. |
| 13 | Gap | SMS, WhatsApp, delivery tracking, and fallback are missing. |
| 14 | Gap | Published-result revisions and department delivery are missing. |
| 15 | Gap | Offline attendance and absence reconciliation are missing. |
| 16 | Partial | Intake rejects invalid signatures or mismatched checksums. A human alert and review workflow are missing. |
| 17 | Partial | The event has an explicit version and invalid payloads are dead-lettered. Mixed-version compatibility is missing. |
| 18 | Gap | A command for rebuilding the deleted published merit list from historical inputs is missing. |

The repository provides individual checks, including a small result lookup load test. A unified seeded scenario runner and random action-sequence coverage remain outstanding.

### Known limitations

- Scan intake closure and scoring publication are separate transactions. If Scanning closes intake before the Scoring write commits, scheduling can be retried with the same cohort. Operators have no reopen workflow. A snapshot mismatch blocks publication.
- Result reads use the Scoring API and its database. They can run after the scoring worker stops. An independent result read service and rebuild procedure remain outstanding.
- Normalisation and ranking accumulate candidate rows in memory. A long scoring transaction redoes the run from the beginning after interruption.
- The prototype uses fixed demo shifts and test identities. Final selection, signed department notifications, and audit trails across every service are outside the implemented scope.

## AI assistance

Codex assisted with implementation and submission documentation. The documentation was checked against the routes, schemas, worker code, and existing scenario scripts. Runtime and scale claims above are limited to the checks exercised in the local verification run.
