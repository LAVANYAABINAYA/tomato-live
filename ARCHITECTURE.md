# Architecture
```mermaid
flowchart LR
 Client --> API --> DB[(Postgres)]
 API -->|READY: job| DB
 Worker -->|claim job, make offer| DB
 DB -->|poll 1s| SSE --> Client
```
Data: users (with latest location), orders, offers, jobs (queue), events (webhook dedupe).
No double assignment: order row lock, one pending offer per order (unique index), rider row lock before capacity count.
Late accept: conditional update on `expires_at` returns 409.
Location scaling: 100 riders at 5 s is 20 writes/s, latest position only. At larger scale move to Redis GEO.
Trade-offs: Postgres as queue (one service); SSE polls the DB; straight-line ETA at 20 km/h.
