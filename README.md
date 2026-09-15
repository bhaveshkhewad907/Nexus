# Nexus

**Production-oriented real-time messaging platform built with TypeScript, Next.js, Node.js, Express, Socket.IO, MongoDB, and Redis.**

Nexus started as a real-time chat application and was intentionally evolved into a deeper software-engineering project covering **distributed realtime coordination, secure session management, concurrency safety, role-based group governance, presence, read receipts, private media, durable notifications, observability, failure handling, testing, and deployment operations**.

> This project is designed to demonstrate how a realtime product changes when it must work safely across multiple server instances and unreliable networks. It does **not** claim measured production scale or end-to-end encryption.

## What this project demonstrates

| Engineering area | Nexus implementation |
| --- | --- |
| **Realtime systems** | WebSocket-only Socket.IO, authenticated rooms, reconnect restoration, typing, presence, read receipts, ephemeral events |
| **Horizontal scaling** | Official Socket.IO Redis adapter, shared Redis-backed abuse controls, cross-instance fan-out, multi-instance integration tests |
| **Consistency & concurrency** | Transactional message writes, idempotency keys, concurrency-safe direct-chat creation, membership revalidation |
| **Security** | HttpOnly cookie sessions, refresh rotation/revocation, CSRF protection, REST + Socket.IO authorization, private object storage |
| **Group governance** | Owner/admin/member roles, promotion/demotion, ownership transfer, membership lifecycle, audit events |
| **Media pipeline** | Presigned direct-to-storage uploads, private R2/MinIO objects, checksum/type validation, ClamAV scanning, lifecycle states |
| **Notifications** | Durable MongoDB notification state, Redis scheduling/leases/retries, Web Push opt-in, dead-letter handling |
| **Observability** | Prometheus-compatible metrics, W3C trace propagation, privacy-safe structured logs, liveness/readiness checks |
| **Operations** | Docker local infrastructure, graceful shutdown, failure-aware readiness, CI, staging smoke checks and load-test tooling |

## Architecture

```mermaid
flowchart LR
    U[Browser / Next.js] -->|REST + HttpOnly cookies + CSRF| API[Express API instances]
    U <-->|Authenticated WebSocket| RT[Socket.IO instances]

    API --> DB[(MongoDB replica set)]
    RT --> DB

    API --> R[(Redis)]
    RT --> R

    R --> MW[Media worker]
    MW --> S3[(Private R2 / MinIO)]
    MW --> AV[ClamAV]
    U -->|Presigned upload/download| S3

    API --> N[(Durable notification records)]
    N --> R
    R --> NW[Notification worker]
    NW --> PUSH[Web Push]

    API --> OBS[Metrics / traces / structured logs]
```

### Source of truth boundaries

- **MongoDB** is the durable source of truth for users, chats, messages, membership, read cursors, media metadata and notifications.
- **Redis** is coordination infrastructure for Socket.IO fan-out, shared rate limits, presence leases, worker scheduling, retries and transient realtime state.
- **R2 / MinIO** stores private binary objects; media is not considered consumable until its database lifecycle reaches the ready state.
- **REST** handles durable application mutations; Socket.IO is used for authenticated realtime delivery and ephemeral events.

This separation keeps transient coordination out of the durable data model and avoids treating Redis as a replacement for persistent state.

## Key engineering decisions

### 1. Redis-backed Socket.IO instead of process-local rooms

A single Node.js process can maintain Socket.IO rooms in memory, but that model breaks once clients connect to different server instances. Nexus uses the official **Socket.IO Redis adapter** so authenticated events can fan out across instances while MongoDB remains authoritative for membership.

The system uses **WebSocket-only transport**, so reconnects may land on a different instance without relying on sticky sessions. Clients restore authorized rooms after reconnect.

### 2. Idempotent and transactional message persistence

Network retries can submit the same logical message more than once. Clients attach UUID idempotency keys, and message persistence is designed around atomic/transactional writes so retries do not silently create duplicate durable messages or inconsistent `latestMessage` state.

### 3. Server-side session lifecycle instead of long-lived localStorage auth

Authentication uses **HttpOnly cookie sessions**, access/refresh lifecycle handling, refresh-token rotation and revocation, plus CSRF protection for state-changing requests. Socket connections are authenticated independently and sensitive operations revalidate authorization rather than trusting client-supplied membership state.

### 4. Presence is a lease, not a permanent database flag

Online presence is transient. Nexus stores presence leases in Redis with heartbeat/TTL behavior rather than persisting an unreliable boolean in MongoDB. Stale leases expire, multiple devices can coexist, and presence is shared only where authorization permits it.

### 5. Private direct-to-storage media pipeline

The API does not proxy large media bodies. It issues constrained presigned storage operations while keeping objects private. Uploads move through lifecycle states such as **initiated → uploaded → scanning → ready / rejected / failed / expired**.

A dedicated media worker verifies uploaded objects and integrates with **ClamAV** before media becomes consumable. This keeps expensive scanning work away from API request latency and separates object storage from application authorization.

### 6. Durable notifications with Redis used only for scheduling

Notification records live durably in MongoDB. Redis coordinates leases, retries, scheduling and dead-letter processing for the notification worker. Push delivery is opt-in, and active-conversation suppression prevents unnecessary push noise when a user is already viewing the relevant conversation.

### 7. Readiness reflects dependencies

`/live` answers whether the process is running. `/ready` answers whether the instance is safe to receive traffic based on required dependencies such as MongoDB, Redis and enabled worker-backed services.

Redis failure is intentionally treated as an operational degradation rather than silently pretending process-local coordination is equivalent in a horizontally scaled deployment.

## Product capabilities

### Messaging

- Direct and group conversations
- Persistent cursor-paginated message history
- Transactional/idempotent message creation
- Cross-instance realtime delivery
- Reconnect room restoration and obsolete-room cleanup
- Ephemeral emoji events

### Groups and authorization

- `owner`, `admin`, and `member` roles
- Group creation and rename
- Add/remove members
- Promote/demote administrators
- Transfer ownership
- Owner-safe leave rules
- Membership revalidation for protected operations
- Transactional audit events

### Presence, typing and receipts

- Redis-backed multi-device presence with heartbeat/TTL semantics
- Rate-limited typing start/stop events with automatic expiry
- Private per-chat read cursors
- Unread counts
- Direct-message Seen state
- Privacy-conscious group read aggregates

### Secure attachments

- JPEG, PNG, WebP and PDF workflows
- Server-generated object keys
- Private S3-compatible storage
- Presigned PUT/GET flows
- Upload lifecycle tracking
- Checksum and magic-byte verification
- ClamAV scanning
- Authorized downloads only after media reaches `ready`

### Notifications

- Durable in-app notification inbox
- Cursor pagination and unread counts
- Mark one/all as read
- User preferences
- Web Push subscribe/unsubscribe
- Retry scheduling, worker leases and dead letters
- Active-conversation push suppression

## Reliability and observability

Nexus treats operability as part of the application rather than an afterthought:

- Shared Redis-backed HTTP/socket/message/room/emoji abuse controls
- MongoDB and Redis-aware readiness
- Graceful shutdown
- Protected Prometheus/OpenTelemetry-Collector-compatible metrics endpoint
- Bounded metric labels
- W3C `traceparent` propagation across HTTP and worker boundaries
- Structured JSON logs without message content or secrets
- Queue, worker, auth, CSRF, rate-limit and dependency-health instrumentation
- Incident-response and rollback documentation
- Staging smoke workflow and guarded non-production load tooling

## Tech stack

### Frontend

- **Next.js / React / TypeScript**
- **TanStack React Query** for server-state synchronization
- **Socket.IO Client** for realtime transport
- **Tailwind CSS** and accessible component primitives

### Backend

- **Node.js / Express / TypeScript**
- **Socket.IO** with the official Redis adapter
- **MongoDB / Mongoose**
- **Redis** for coordination and distributed ephemeral state
- **Zod** for request validation
- **JWT-based session internals**, HttpOnly cookies and CSRF protection
- **S3-compatible storage** via Cloudflare R2 in production and MinIO locally
- **ClamAV** media scanning
- **Web Push** for opt-in browser notifications

### Engineering / operations

- **Docker Compose** for MongoDB, Redis, MinIO and ClamAV locally
- **GitHub Actions** CI
- **Render** backend/worker topology
- **Vercel** frontend deployment
- **Prometheus-compatible metrics** and trace propagation
- **Playwright / integration / distributed test suites**

## Repository structure

```text
Nexus/
├── client/                 # Next.js frontend
├── server/                 # Express API, Socket.IO and workers
├── docs/                   # architecture, phase, operations and interview docs
├── ops/                    # operational/load tooling
├── compose.yaml            # local MongoDB/Redis/MinIO/ClamAV infrastructure
├── render.yaml             # API + worker + Redis deployment topology
├── DEPLOYMENT.md           # production deployment and rollback guide
└── README.md
```

The repository contains two independent npm applications rather than an npm-workspaces monorepo.

## Local development

### Requirements

- Node.js 22+
- npm
- Docker

For the complete setup guide, use [`docs/LOCAL_DEVELOPMENT.md`](./docs/LOCAL_DEVELOPMENT.md).

Start local infrastructure:

```bash
docker compose up -d mongo redis mongo-init minio minio-init clamav
docker compose ps
```

Configure environment files:

```text
server/.env.example  -> server/.env
client/.env.example  -> client/.env.local
```

Use a strong local `JWT_SECRET`; never place secrets in `NEXT_PUBLIC_*` variables.

Start the backend and workers:

```bash
cd server
npm ci
npm run dev
npm run dev:media-worker
npm run dev:notification-worker
```

Start the frontend in another terminal:

```bash
cd client
npm ci
npm run dev
```

Open `http://localhost:3000`.

## Verification

### Server

```bash
cd server
npm run lint
npm run typecheck
npm test
npm run test:integration
npm run build
npm audit --omit=dev --audit-level=high
```

Additional integration suites cover distributed Redis behavior, secure media and notifications:

```bash
npm run test:distributed
npm run test:media
npm run test:notifications
```

These suites require disposable local dependencies. The distributed suite intentionally disrupts Redis to validate failure behavior, so it must never point at shared or production infrastructure.

### Client

```bash
cd client
npm run lint
npm run typecheck
npm test
npm run test:e2e
npm run build
npm audit --omit=dev --audit-level=high
```

## Deployment model

The intended topology is:

- **Next.js client** on Vercel
- **Express/Socket.IO API** on Render
- **Redis / Render Key Value** in the same private region as the API
- **MongoDB Atlas replica set** for durable data and transactions
- **Private Cloudflare R2 bucket** for media
- Dedicated **media** and **notification** workers
- Network-restricted **ClamAV** for media scanning

See [`DEPLOYMENT.md`](./DEPLOYMENT.md) for health gates, scaling, rollback and operational requirements.

The repository includes load-test tooling and staging gates, but **does not claim a production throughput number until a recorded staging run exists**.

## Engineering documentation

The repository intentionally keeps deeper design material outside the README:

- [`docs/NEXUS_SYSTEM_DESIGN_AND_INTERVIEW_GUIDE.md`](./docs/NEXUS_SYSTEM_DESIGN_AND_INTERVIEW_GUIDE.md) — architecture decisions and interview-oriented system walkthrough
- [`docs/PHASE_1_IMPLEMENTATION.md`](./docs/PHASE_1_IMPLEMENTATION.md) — session security, pagination and reliability foundation
- [`docs/PHASE_2A_SCALING.md`](./docs/PHASE_2A_SCALING.md) — horizontal realtime scaling and shared Redis controls
- [`docs/PHASE_2B_GROUP_CONVERSATIONS.md`](./docs/PHASE_2B_GROUP_CONVERSATIONS.md) — group roles and governance
- [`docs/PHASE_2C_AWARENESS_AND_RECEIPTS.md`](./docs/PHASE_2C_AWARENESS_AND_RECEIPTS.md) — presence, typing and read receipts
- [`docs/PHASE_3A_SECURE_MEDIA.md`](./docs/PHASE_3A_SECURE_MEDIA.md) — private attachment lifecycle and scanning
- [`docs/PHASE_3B_NOTIFICATIONS.md`](./docs/PHASE_3B_NOTIFICATIONS.md) — durable notification delivery
- [`docs/PHASE_3C_OPERATIONS.md`](./docs/PHASE_3C_OPERATIONS.md) — observability and operations
- [`docs/INCIDENT_RESPONSE_RUNBOOK.md`](./docs/INCIDENT_RESPONSE_RUNBOOK.md) — operational failure procedures
- [`docs/LOAD_TESTING.md`](./docs/LOAD_TESTING.md) — guarded load-testing process

## Current boundaries

Nexus intentionally does **not** claim features that are not implemented or verified. Current non-goals include:

- End-to-end encrypted messaging
- Message editing/deletion
- Message search
- Group deletion/moderation workflows
- Resumable media uploads
- Email notifications
- A measured production-scale throughput claim

## Why I built Nexus

I built Nexus to move beyond a basic CRUD/chat clone and practice the engineering problems that appear once a realtime application must remain correct across **multiple users, multiple devices, multiple server instances, unreliable connections, background workers and external dependencies**.

The most valuable parts of the project were not individual framework features, but the trade-offs around **durable vs ephemeral state, idempotency, authorization boundaries, failure behavior, horizontal scaling, worker isolation, private storage, observability and deployment safety**.
