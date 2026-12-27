# Architecture
```mermaid
flowchart LR
  Client --> API --> DB[(Postgres)]
  API -->|order READY: add job| DB
  Worker[Dispatch worker] -->|claim job, offer rider| DB
  DB -->|read every 1s| SSE[SSE tracking] --> Client
  API --> AI[Gemini with tool calls]
```
One deployable: `app.js` (API, SSE), `dispatch.js` (worker), `support.js` (AI), `db.js` (schema).

## Data model
users (role, latest location, last seen), orders, offers, jobs (dispatch queue), events (processed webhooks).

## No double assignment
- Each job is claimed with `FOR UPDATE SKIP LOCKED`.
- A unique index allows one pending offer per order.
- The rider row is locked before capacity is counted.
- Accept is a conditional update. A late accept gets 409 `OFFER_EXPIRED`.

## Location writes
One row update per ping (100 riders every 5 s = 20 writes/s). Riders silent for 60 s are skipped.

## AI support
The model reads order data only through tools. Delay reasons come from fixed rules.
If the model is unavailable, a rule-based answer is returned (`source: "rules"`).

## Trade-offs
- Postgres as the queue: one service to run, less throughput than a dedicated broker.
- SSE reads the database every second: simple, but costly with many viewers. Next: pub/sub.
- Rider search filters in the app after a bounding box. Next: Redis GEO or PostGIS.
- ETA is straight-line distance at 20 km/h.
