# Nexus

For a complete terminal-based environment using only local Docker dependencies, start with [Local development](./docs/LOCAL_DEVELOPMENT.md).

Nexus is a production-minded direct and group messaging application built with Next.js, Express, Socket.IO, MongoDB, and Redis. MongoDB and REST are the durable source of truth; Redis coordinates cross-instance realtime delivery and abuse controls.

## Verified features

- Secure email/password registration with rotated, revocable HttpOnly cookie sessions
- CSRF protection and authorization on REST and Socket.IO boundaries
- User discovery and concurrency-safe one-to-one chat creation
- Accessible group creation and settings with owner/admin/member governance
- Transactional membership changes, audit records, realtime additions, and immediate cross-instance removal
- Transactional, idempotent message persistence and stable cursor history
- Authenticated cross-instance Socket.IO rooms through the official Redis adapter
- Redis-backed shared HTTP, connection, room, message-forwarding, and emoji limits
- Redis-leased multi-device presence scoped to authorized conversation participants
- Rate-limited ephemeral typing with automatic expiry and reconnect cleanup
- Private per-chat unread cursors, direct Seen state, and privacy-conscious group read counts
- Private direct-to-storage image/PDF uploads with checksum and magic-byte verification, ClamAV scanning, transactional consumption, and short authorized downloads
- Durable paginated in-app notifications, explicit Web Push opt-in, private VAPID payloads, preferences, retries, and dead letters
- Reconnect room restoration, obsolete-room cleanup, and ephemeral emoji blasts
- Responsive, failure-aware chat UI
- MongoDB/Redis readiness, protected Prometheus/OpenTelemetry-Collector-compatible metrics, privacy-safe correlated logs, graceful shutdown, CI, and real multi-instance tests

Nexus does not claim email notifications, message editing/deletion, search, group deletion/moderation, resumable media uploads, or end-to-end encryption.

## Architecture

```mermaid
flowchart LR
    Web[Next.js on Vercel] -->|Cookie REST + CSRF| API[Express instances on Render]
    Web <-->|Cookie-authenticated WebSocket| RT[Socket.IO instances on Render]
    API --> Mongo[(MongoDB replica set)]
    RT --> Mongo
    API --> Redis[(Redis / Render Key Value)]
    RT --> Redis
    API -->|Read cursors| Mongo
    Web -->|Presigned PUT/GET| S3[(Private R2 / MinIO)]
    API --> S3
    Redis --> Worker[Media scan worker]
    Worker --> S3
    Worker --> AV[ClamAV]
    API --> Notify[(Durable notifications)]
    Notify --> NQ[(Redis notification queue)]
    NQ --> NW[Push worker]
```

This repository contains two independent npm applications, not an npm-workspaces monorepo:

- `client/` — Next.js App Router, React Query, Tailwind CSS, Socket.IO client
- `server/` — Express REST API, Socket.IO, Mongoose, Redis, and Zod validation

## Local setup

Requirements: Node.js 22+, npm, and Docker.

1. Start replica-set MongoDB, Redis, private MinIO, and ClamAV:

   ```bash
   docker compose up -d mongo redis mongo-init minio minio-init clamav
   docker compose ps
   ```

2. Copy `server/.env.example` to `server/.env` and replace `JWT_SECRET` with at least 32 cryptographically random characters. The example URLs target Compose.
3. Copy `client/.env.example` to `client/.env.local`.
4. Install and start each application:

   ```bash
   cd server
   npm ci
   npm run dev
   npm run dev:media-worker
   npm run dev:notification-worker

   cd ../client
   npm ci
   npm run dev
   ```

Open `http://localhost:3000`. Frontend `NEXT_PUBLIC_*` values are public service URLs, never secrets.

## Quality commands

```bash
cd server
npm run lint
npm run typecheck
npm test
npm run test:integration
npm run build
npm audit --omit=dev --audit-level=high

cd ../client
npm run lint
npm run typecheck
npm test
npm run test:e2e
npm run build
npm audit --omit=dev --audit-level=high
```

The distributed suite requires a disposable real Redis and intentionally shuts it down for its failure-mode proof:

```bash
docker compose up -d redis
cd server
$env:TEST_REDIS_URL="redis://127.0.0.1:6379" # PowerShell
npm run test:distributed
npm run test:media # requires disposable Redis, MinIO, and ClamAV
npm run test:notifications # requires disposable Redis and MongoDB replica set
docker compose up -d redis                 # restore local Redis afterward
```

Never point `TEST_REDIS_URL` at shared development, staging, or production Redis.

## Deployment

The root `render.yaml` provisions the backend, media worker, notification worker, and private Render Key Value instance. Deploy `client/` on Vercel and enable each worker-backed feature only after readiness passes. Phase 3C adds a manually approved staging smoke workflow and opt-in non-production k6 workload; it does not claim measured production scale. See [DEPLOYMENT.md](./DEPLOYMENT.md), [Phase 3C operations](./docs/PHASE_3C_OPERATIONS.md), the [incident runbook](./docs/INCIDENT_RESPONSE_RUNBOOK.md), and [load testing](./docs/LOAD_TESTING.md).

## Resume-safe description

> Built a secure, horizontally scalable direct and group messaging application with Next.js, Express, Socket.IO, MongoDB, and Redis, featuring role-governed transactional membership, multi-device presence, ephemeral typing, private unread cursors, read receipts, rotated server-side sessions, distributed abuse controls, and automated multi-instance and browser testing.
