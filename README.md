# Tomato Live: order dispatch and live tracking backend

**Live API docs:** https://tomato-live-2pwn.onrender.com/docs
(free hosting: the first request may take about a minute)

## Setup
Node 20.6+ and a Postgres database.

    npm install
    cp .env.example .env    # set DATABASE_URL and secrets
    node --env-file=.env src/app.js

Extra variables: `GEMINI_API_KEY`, `GEMINI_MODEL` (optional).

## Test logins (password for all: Demo@12345)
| Role | Email |
|---|---|
| customer | customer@demo.test |
| restaurant | restaurant@demo.test |
| rider | rider@demo.test |

Login: `POST /api/auth/login`. Automated tests can use `POST /api/eval/actors`.

## API notes
- Order body: `{"restaurant_id", "items": [{"name", "qty", "price"}]}` plus the `Idempotency-Key` header.
- Tracking: SSE at `GET /api/orders/:id/track` (Bearer header or `?token=`).
- Support: `POST /api/support/ask` with `{"order_id", "question"}`. Tools: `get_order_status`, `get_delay_reason`.
- Ops: `GET /api/ops/delays` (admin).

## Load test
`node --env-file=.env simulate.mjs` (set `BASE_URL` for a remote server).
Result on the live deployment, 100 riders and 300 orders:
300 delivered, 0 double assignments, 0 over capacity, 0 server errors, 132 s.

## Feature status
Done: M1 to M7 and the G2 simulator.
Not done: separate integration test suite, order batching, surge assignment, rate limiting, request schemas in OpenAPI.

## AI usage log
- Claude (Anthropic): generated the code, test scripts and docs, and guided setup and deployment.
- Me: set up the database and deployment, and ran the tests.
- Gemini: answers support questions at runtime.
