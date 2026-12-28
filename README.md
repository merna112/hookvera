# Hookvera

Lightweight, open-source **webhooks platform** you can self-host with Docker.
Send an event once; Hookvera delivers it to every subscribed endpoint
reliably — with HMAC signing, automatic retries with exponential backoff,
a full delivery log, and manual resend.

Built on the same stack and conventions as the
[Backend Starter Kit](https://github.com/merna112/backend-starter-kit):
Node.js, TypeScript, Express, Prisma/PostgreSQL, Redis/BullMQ-ready.

## Features (v0.1 MVP)

- **Applications & endpoints** — register endpoints subscribed to event types (`order.created`, or `*` for all)
- **Signed deliveries** — every POST carries `hookvera-signature: t=<timestamp>,v1=<HMAC-SHA256>` plus event/delivery headers
- **Retries** — exponential backoff with jitter (1m, 5m, 30m, 2h, 6h), then dead-letter
- **Delivery log** — every attempt recorded with status code, response excerpt, error, and duration
- **Manual resend** — replay any failed/dead delivery
- **Idempotency** — send with an `Idempotency-Key` header; duplicates return the original event instead of re-delivering
- **SSRF guard** — endpoint URLs pointing at private/loopback/metadata addresses are rejected
- **Zero-setup dev mode** — runs on an in-memory store out of the box; Prisma schema included for PostgreSQL

## Quickstart

```bash
cp .env.example .env   # set HOOKVERA_ADMIN_KEY
npm install
npm run dev            # API on :3000
```

Or with Docker:

```bash
docker compose up --build
```

## Usage

Create an application (returns an API key, shown once):

```bash
curl -X POST localhost:3000/applications \
  -H 'x-api-key: <admin-key>' -H 'content-type: application/json' \
  -d '{"name":"My Shop"}'
```

Register an endpoint (returns the signing secret, shown once):

```bash
curl -X POST localhost:3000/applications/<app-id>/endpoints \
  -H 'x-api-key: <admin-key>' -H 'content-type: application/json' \
  -d '{"url":"https://example.com/hooks","eventTypes":["order.created"]}'
```

Send an event:

```bash
curl -X POST localhost:3000/applications/<app-id>/events \
  -H 'x-api-key: <app-api-key>' -H 'content-type: application/json' \
  -H 'idempotency-key: order-42-created' \
  -d '{"type":"order.created","payload":{"orderId":42}}'
```

Inspect deliveries and resend failures:

```bash
curl 'localhost:3000/deliveries?status=dead' -H 'x-api-key: <admin-key>'
curl localhost:3000/deliveries/<delivery-id>/attempts -H 'x-api-key: <admin-key>'
curl -X POST localhost:3000/deliveries/<delivery-id>/resend -H 'x-api-key: <admin-key>'
```

## Verifying signatures (receiver side)

The signature is `HMAC-SHA256(secret, "<timestamp>.<rawBody>")`, sent as
`hookvera-signature: t=<unix-seconds>,v1=<hex>`. Verify against the **raw**
request body and reject timestamps older than a few minutes:

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

function verify(secret, rawBody, header) {
  const { t, v1 } = Object.fromEntries(
    header.split(',').map((p) => p.split('=').map((s) => s.trim())),
  );
  if (Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
  const expected = createHmac('sha256', secret)
    .update(`${t}.${rawBody}`)
    .digest('hex');
  return timingSafeEqual(Buffer.from(v1, 'hex'), Buffer.from(expected, 'hex'));
}
```

## Architecture

- **API** (`src/app.ts`) — applications, endpoints CRUD, event ingestion, delivery log, resend. API-key auth.
- **Delivery engine** (`src/delivery.ts`) — signs, POSTs with timeout, records attempts, schedules retries or dead-letters.
- **Store** (`src/store.ts`) — in-memory implementation for zero-setup dev/tests. `prisma/schema.prisma` is the production PostgreSQL model (Application, Endpoint, Event, Delivery, DeliveryAttempt).
- **Worker** (`src/worker.ts`) — polls for due retries; BullMQ/Redis queue is the production path (see ISSUES.md).

## Development

```bash
npm run typecheck
npm test        # 9 tests, no database or network needed
npm run build
```

## Roadmap

See [ISSUES.md](ISSUES.md) — contributor issues include the Prisma-backed
store, BullMQ queue, DNS-rebinding protection, a dashboard, and more.

## License

MIT
