# Nexus Phase 2A — Horizontally Scalable Realtime Foundation

**Implemented:** 2026-08-25  
**Scope:** distributed realtime delivery, distributed abuse protection, operations, and proof; no collaboration feature expansion

## 1. Distributed architecture

```mermaid
flowchart TB
    BrowserA[Browser A] -->|REST + WebSocket| LB[Render load balancer]
    BrowserB[Browser B] -->|REST + WebSocket| LB
    LB --> A[API / Socket instance A]
    LB --> B[API / Socket instance B]
    A <-->|Pub/Sub room fan-out| Redis[(Render Key Value / Redis)]
    B <-->|Pub/Sub room fan-out| Redis
    A -->|Atomic expiring counters| Redis
    B -->|Atomic expiring counters| Redis
    A --> Mongo[(MongoDB replica set)]
    B --> Mongo
```

Each instance is stateless with respect to coordination. MongoDB remains authoritative for users, active sessions, chat membership, message records, and idempotency. Redis coordinates Socket.IO rooms/fan-out and atomic rate counters only. A browser reconnect may land on either instance; the client authenticates with its HttpOnly access cookie and rejoins its selected chat after the server rechecks membership.

Socket.IO uses only WebSocket transport. This removes the sticky-session requirement associated with multi-request HTTP long-polling. Redis, not process memory, connects sockets and limits across instances.

## 2. Redis responsibilities

The official `@socket.io/redis-adapter` uses dedicated publisher/subscriber connections. A third Redis connection executes atomic fixed-window counters. Counter keys contain a namespace plus SHA-256 of the rate identity; raw IP addresses and user IDs are not placed in limiter keys.

Shared namespaces cover:

- general REST requests per client IP
- registration, login, and refresh attempts per client IP
- Socket.IO handshake attempts per client IP
- chat-room joins per authenticated user
- persisted message forwarding per authenticated user
- emoji blasts per authenticated user

Counter creation uses one Redis script (`INCR`, first-write `PEXPIRE`, `PTTL`) so two instances cannot exceed a budget through a read/write race. A limited REST response is `429 RATE_LIMITED` with `Retry-After` and `error.details.retryAfterSeconds`. Socket event acknowledgements return `SOCKET_RATE_LIMITED` and `retryAfterSeconds`.

Redis never stores cookies, tokens, credentials, message contents, request bodies, or Redis URLs. Logs contain only safe instance IDs, Socket.IO connection IDs, transport, correlation IDs, status, and allowlisted identifiers.

## 3. Environment-variable reference

| Variable | Production | Default | Meaning |
|---|---|---:|---|
| `MONGO_URI` | Required | none | MongoDB Atlas/replica-set URI |
| `REDIS_URL` | Required | none | Private Redis-compatible connection URL |
| `JWT_SECRET` | Required | none | Access-token signing secret, minimum 32 characters |
| `CLIENT_URLS` | Required | none | Comma-separated exact HTTPS frontend origins |
| `PORT` | Render supplies | `5000` | HTTP/WebSocket listener |
| `TRUST_PROXY` | Set to `1` on Render | unset | Trusted proxy hops for the client-IP identity |
| `ACCESS_TOKEN_TTL_MINUTES` | Optional | `15` | Access-cookie lifetime, 5–30 |
| `REFRESH_SESSION_TTL_DAYS` | Optional | `30` | Refresh-session lifetime, 1–90 |
| `HTTP_GENERAL_RATE_LIMIT` | Optional | `100` | General requests per HTTP window |
| `HTTP_AUTH_RATE_LIMIT` | Optional | `10` | Auth/session attempts per HTTP window |
| `HTTP_RATE_WINDOW_SECONDS` | Optional | `900` | Shared HTTP window |
| `SOCKET_CONNECTION_RATE_LIMIT` | Optional | `30` | Handshakes per connection window |
| `SOCKET_CONNECTION_WINDOW_SECONDS` | Optional | `900` | Handshake window |
| `SOCKET_JOIN_RATE_LIMIT` | Optional | `30` | Joins per socket-event window |
| `SOCKET_MESSAGE_RATE_LIMIT` | Optional | `120` | Message forwards per socket-event window |
| `SOCKET_EMOJI_RATE_LIMIT` | Optional | `40` | Emoji blasts per socket-event window |
| `SOCKET_EVENT_WINDOW_SECONDS` | Optional | `60` | Join/message/emoji window |

Production parsing rejects a missing `REDIS_URL`, missing/unsafe frontend origins, weak JWT secret, invalid URLs, and out-of-range limits before the listener opens. `RENDER_INSTANCE_ID`, when available, labels logs; otherwise host and process ID form the instance identity.

## 4. Local development

Start the dependency-only Compose topology:

```bash
docker compose up -d mongo redis mongo-init
docker compose ps
```

`mongo` runs a single-node `rs0` replica set on port 27017. `mongo-init` idempotently initiates it. `redis` runs Redis 7.4 on port 6379 with `noeviction`; both long-running services have health checks. Copy `server/.env.example` to `server/.env`, replace the JWT secret, then run server/client normally.

Useful operations:

```bash
docker compose logs mongo redis mongo-init
docker compose stop
docker compose down                 # preserves the Mongo named volume
docker compose down --volumes       # deliberately deletes local Mongo data
```

Non-production startup without `REDIS_URL` remains possible for quick single-process work and reports Redis as `disabled`. That mode uses the in-memory adapter/limits, is explicitly not a Phase 2A topology, and must not be used for scaling or production verification.

The distributed suite needs a disposable Redis and issues `SHUTDOWN NOSAVE` at its end:

```bash
docker compose up -d redis
cd server
TEST_REDIS_URL=redis://127.0.0.1:6379 npm run test:distributed
docker compose up -d redis
```

Never target a shared or production Redis with this test.

## 5. Render deployment and scaling

1. Create/sync `render.yaml`. It provisions `nexus-api` and private `nexus-coordination` Render Key Value (`starter`, external IP allowlist empty, `noeviction`, persistence off).
2. Keep API and Key Value in the same region. The Blueprint injects the private `connectionString` into `REDIS_URL`.
3. Supply Atlas `MONGO_URI` and exact Vercel `CLIENT_URLS`; preserve the generated `JWT_SECRET` across releases.
4. Deploy one instance. Require `/live` 200 and `/ready` 200 with MongoDB and Redis connected.
5. Run the Phase 1 direct-message smoke journey, then use Render **Scaling → Manual Scaling → 2**.
6. Repeat messaging, cross-browser emoji, forced reconnect, refresh, and logout. A reconnect is expected to land randomly and must still restore the selected room.
7. Add alerts for readiness failures and Redis connection events. Increase instance count only after connection counts, Redis CPU/memory/connections, MongoDB latency, Node event-loop delay, and API latency remain within the service targets.

Render randomly assigns new WebSocket connections and does not promise reconnection affinity. Nexus does not need sticky sessions because polling is disabled and all coordination is shared. See the exact deployment and rollback runbook in `DEPLOYMENT.md`.

## 6. Failure-mode policy

| Failure | Readiness | Traffic behavior | Recovery |
|---|---|---|---|
| MongoDB unavailable | 503 | Session/membership/message operations cannot safely proceed; normal error handling applies | Restore MongoDB; readiness returns when Mongoose reconnects |
| Redis unavailable at production startup | Listener never opens; process exits non-zero | No traffic accepted | Restore/fix `REDIS_URL`, then redeploy/restart |
| Redis disconnects at runtime | 503, Redis `unavailable` | Redis-backed HTTP protection returns 503; new socket handshakes are denied; socket events return `RATE_LIMIT_SERVICE_UNAVAILABLE` | Redis client performs bounded reconnect attempts; restart/redeploy after Redis recovery if exhausted |
| One API instance exits | Remaining instances stay ready | Its WebSockets reconnect with client backoff and rejoin authorization | Render replaces instance; Redis/Mongo state is shared |
| Redis memory exhausted | 503/error path as commands fail | Fail closed; never fall back to memory in production | Increase capacity or clear expired/nonessential keys after diagnosis |

`/live` only proves that the process event loop is running. `/ready` is the traffic gate and exposes only `connected`, `unavailable`, or `disabled`, never hostnames, URLs, credentials, database names, or topology details.

## 7. Capacity assumptions and limitations

- Fixed-window limits permit short boundary bursts of up to roughly twice a configured budget. They are deterministic and shared, but not a sliding-window fairness algorithm.
- One logical server instance opens three Redis connections. Socket.IO adapter request patterns may add Redis work as room/event volume grows.
- The current design does not persist missed realtime notifications. REST/MongoDB is authoritative and query invalidation recovers durable messages after reconnect.
- Room membership is held by Socket.IO and restored by the client after reconnect; there is no server-side durable selected-room state.
- Session validation and membership authorization still read MongoDB and can become a throughput bottleneck before Redis does.
- No load-test-derived concurrency SLO is claimed yet. Establish p95/p99 API latency, event fan-out latency, reconnect rate, event-loop delay, and Redis/Mongo saturation thresholds before autoscaling.
- Render Key Value is configured without persistence because Pub/Sub and rate counters are ephemeral. Restarting Redis clears budgets and rooms; sockets reconnect/rejoin after service recovery.

## 8. Multi-instance evidence

`server/tests/integration/phase2a.distributed.integration.test.cjs` uses one disposable MongoDB replica set, one real Redis process, and two independently listening Nexus server instances with separate Redis clients. It verifies:

- a persisted message forwarded on instance B reaches a private user room on instance A
- an authorized chat-room emoji crosses instances while an unauthorized user receives nothing
- reconnecting from A to B and rejoining restores delivery
- one socket-event budget and one HTTP middleware budget accumulate across instances
- unauthorized joins and message forwarding are rejected
- real Redis shutdown makes readiness 503 and both Redis-protected HTTP and established realtime event traffic fail closed

CI runs the suite in `distributed` with a real Redis 7.4 service. Local implementation verification on 2026-08-25 produced:

- server lint, typecheck, and production build: pass
- server unit suite: 41/41 pass
- Phase 1 replica-set integration: 5/5 pass
- Phase 2A two-instance real-Redis integration: 1/1 pass
- client lint, typecheck, and production build: pass
- client contract suite: 4/4 pass
- Chromium direct-message E2E: 1/1 pass
- client and server `npm audit --omit=dev --audit-level=high`: 0 vulnerabilities each

The local distributed run used Compose MongoDB and Redis; the test intentionally stopped Redis and verified readiness, HTTP protection, and established socket-event traffic failed closed before cleanup.

## 9. Explicit future scope

Phase 2A does **not** implement group-chat UI or administration, presence, typing indicators, delivery/read receipts, attachments/media, notifications, message edits/deletions, durable reactions, threads, search, moderation, or end-to-end encryption. Those remain future phases and must not appear as verified product claims.
