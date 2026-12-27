# Tomato Live
Run: `docker run -d -p 5432:5432 -e POSTGRES_PASSWORD=dev postgres:16`, copy `.env.example` to `.env`, `npm install`, `node --env-file=.env src/app.js`. Docs: `/docs`.
Test logins: admin from `.env`; others via `POST /api/auth/register`.
Tracking: SSE at `/api/orders/:id/track` (Bearer header or `?token=`).
## Status
Done: auth, state machine, locations, dispatch, SSE and ETA, webhook.
Not done: AI support, tests, simulator, request schemas in OpenAPI.
## AI usage log
- Claude (Anthropic): generated the initial code and docs. (Add your own changes here.)
