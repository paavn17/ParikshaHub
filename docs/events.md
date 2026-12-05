# Events and queues

## RabbitMQ

| Queue | Producer | Consumer | Delivery and retry |
| --- | --- | --- | --- |
| `scoring.sheet-ready.v1` | Scanning API outbox publisher | Scoring worker | Durable queue, persistent messages, and publisher confirms. The outbox is marked published after confirmation. A crash before that update can replay the event. |
| `scoring.sheet-ready.v1.dead` | RabbitMQ dead-letter routing | Operator inspection | Invalid JSON, unsupported versions, malformed payloads, and unknown candidates are rejected without requeue. Automatic redrive is pending. |

The publisher sends persistent JSON through the default exchange with the queue name as routing key. The AMQP `messageId` is the candidate UUID. Version 1 includes these fields.

| Field | Shape |
| --- | --- |
| `version` | Integer, exactly `1` |
| `candidateId` | Candidate UUID |
| `shift` | Integer from 1 through 3 |
| `objectKey` | Internal object key under `answer-sheets/` |
| `answers` | Exactly 150 entries, each `"A"`, `"B"`, `"C"`, `"D"`, or `null` |

The publisher claims up to 100 unpublished rows per transaction. An empty outbox is polled again after 500 ms. Broker or publisher failures retry after 1.5 seconds. The consumer prefetches 16 messages per channel. It acknowledges after the score input is committed or already present. Candidate ID is the idempotency key in Scoring. Temporary import failures are requeued after a 1.5-second delay. Retries for those failures are currently unbounded.

Submit the image before its answers. Scanning commits the answer payload and its publication intent together in `scan_answer_outbox`. The candidate UUID is present in scan and score records, but the demo does not propagate a correlation ID through every request and job.

## Local job queues

These jobs use database rows or Redis records, with no separate broker schema or wire version.

| Queue or store | Producer and consumer | Job contents and retry |
| --- | --- | --- |
| PostgreSQL `seat_allocation_runs` | Applications API to allocation worker | Run UUID and requested, status, and completion fields. One queued run at a time. The worker claims the row within a transaction. A crash before commit leaves it queued. An allocation shortage is recorded as failed and preserves the previous assignments. |
| PostgreSQL `admit_card_batches` and `admit_cards` | Applications API to admit card worker | A batch UUID queues card rows containing the candidate, document UUID, current name, photo key, and seat. Workers lock available rows. Object writes use the card UUID as part of the key. Generation failures back off for `2 ** attempts` seconds, and the third failure marks the row failed. |
| PostgreSQL `score_runs` | Scoring API to scoring worker | Run ID and one pinned answer-key version per shift. A transaction-level advisory lock serialises scoring runs. On failure the transaction rolls back and the run remains available for retry. |
| Redis `payment-gateway:callbacks` | Payment simulator to its own callback dispatcher | A sorted set stores delivery time and a payment reference plus delivery suffix. A Lua operation creates the receipt and schedules its callback together. Failed HTTP deliveries retry after two seconds. |

## HTTP notifications

The implemented callback is **payment simulator → Applications API**. The header `X-Gateway-Signature` holds a lowercase hexadecimal HMAC-SHA256 over the raw request body. Applications uses a timing-safe comparison, checks the stored payment reference and amount, and verifies the charge ID against the simulator before recording payment. A confirmed duplicate returns `204`.

There are no department endpoints, signed department messages, or candidate notification queues in the prototype.
