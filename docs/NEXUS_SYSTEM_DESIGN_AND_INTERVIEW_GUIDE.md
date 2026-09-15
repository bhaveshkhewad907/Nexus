# Nexus System Design and Interview Guide

> **Purpose:** A code-grounded study guide for explaining Nexus in SDE and full-stack interviews.
>
> **Accuracy legend**
>
> - **Implemented and locally verified:** present in the current repository and covered by local tests.
> - **Implemented, staging validation required:** code and deployment hooks exist, but real provider topology is not proven.
> - **Deferred:** deliberately absent and must not be claimed.
> - **Future improvement:** a reasonable next step, not current functionality.

## 1. Project overview

### What Nexus is

Nexus is a real-time direct and group messaging application. Its main engineering goal is not just to move text between two browsers, but to preserve authorization, durable history, retry safety, and privacy while multiple API instances and background workers operate concurrently.

Users can create accounts, discover people, open a single canonical direct chat, create role-governed groups, exchange messages and private attachments, see scoped presence and typing, track unread/read state, and receive durable in-app or opt-in browser-push notifications.

### The user problem

A useful chat system must answer more than “can a message appear quickly?” It must also answer:

- Is the message durably stored before the UI announces it?
- Can a retry create a duplicate?
- Can a removed member still receive an event or download a file?
- Can multiple backend instances agree on rooms, limits, and presence?
- Can asynchronous scanning or push fail without corrupting core messaging?

Nexus addresses these problems with MongoDB as durable truth, Redis as coordination infrastructure, and Socket.IO as a low-latency delivery channel.

### Current capability status

| Status | Capabilities |
|---|---|
| Implemented and locally verified | Cookie authentication, refresh rotation, CSRF, direct and group chat, transactional messaging, cursor history, multi-instance Socket.IO, distributed limits, presence, typing, unread/read state, private attachments, ClamAV scanning, in-app notifications, opt-in Web Push, responsive failure-aware UI |
| Implemented; staging/provider validation required | Render/Vercel topology, Atlas, managed TLS Redis, Cloudflare R2, private ClamAV, VAPID delivery, protected metrics collection, log drains, alerts, backups, restore drills, load/resilience measurements |
| Deferred | E2EE, message edit/delete, search, threads/replies, durable reactions, moderation/reporting/bans, group deletion, resumable uploads, email notifications |

### 30-second introduction

> Nexus is a production-minded chat application built with Next.js, Express, Socket.IO, MongoDB, and Redis. I designed MongoDB and REST as the durable source of truth, while Socket.IO and Redis handle authenticated real-time fan-out across API instances. It supports direct and governed group chats, cursor history, presence, read state, private malware-scanned attachments, durable notifications, rotated cookie sessions, and failure-aware testing.

### 90-second project explanation

> Nexus began as a direct messaging app, then I hardened it in layers. First, I replaced client-stored bearer tokens with short-lived HttpOnly access cookies and rotated server-side refresh sessions, added CSRF protection, strict validation, idempotent messages, stable cursor pagination, and transactional writes. Next, I added the Socket.IO Redis adapter and Redis-backed limits so multiple API instances can coordinate safely. Group membership, role changes, read cursors, and immediate removal are enforced by MongoDB transactions and fresh authorization checks.
>
> Presence and typing are ephemeral Redis leases rather than durable user fields. Attachments upload directly to private object storage through presigned URLs, but a separate worker rechecks size, checksum, magic bytes, and ClamAV results before a file becomes sendable. Notifications are durable MongoDB records; Redis only schedules push delivery, and push payloads intentionally omit message text and filenames. The API is a modular monolith with independently deployable workers, which keeps consistency boundaries simple without falsely claiming microservices. Local unit, replica-set, real-Redis, MinIO/ClamAV, and browser tests exist; provider configuration, scale, SLOs, and disaster recovery still require staging evidence.

### Resume-ready description

> Built a secure, horizontally scalable direct and group messaging application using Next.js, Express, Socket.IO, MongoDB, and Redis. Implemented rotated HttpOnly sessions, transactional/idempotent messaging, role-governed membership, multi-device presence, read state, private malware-scanned attachments, durable notifications, and multi-instance/browser verification.

## 2. Technology stack and why each choice was made

| Layer | Technology actually used | Responsibility in Nexus | Why it was chosen | Trade-offs / alternatives |
|---|---|---|---|---|
| Frontend | Next.js App Router, React 19, TypeScript | Authentication UI, chat workspace, routing and production build | Mature React framework, strong TypeScript integration, Vercel-compatible deployment | A client-only Vite SPA would be simpler; Nexus currently uses little server rendering |
| Client data | TanStack React Query | Session, chats, messages, notifications, retries and cache updates | Separates server state from view state and supports paginated queries/invalidation | Adds cache-coordination complexity; Redux could centralize more state but would duplicate server-state features |
| UI/styling | Tailwind CSS 4, Radix/shadcn-style primitives, Lucide | Responsive themes, accessible dialogs, controls and icons | Fast consistent UI work with accessible headless primitives | Utility-heavy JSX can become dense; CSS Modules or a design-system package could enforce stronger component boundaries |
| API | Node.js, Express 5, TypeScript | REST authentication, chat, message, media and notification APIs | Direct control of middleware, cookies, transactions and error contracts | NestJS offers stronger conventions; a typed RPC layer could reduce client/server contract drift |
| Validation | Zod | Strict bodies, params and queries; normalization and bounds | Runtime safety at untrusted boundaries | Schemas are not automatically shared with the client; OpenAPI generation could improve discoverability |
| Database/ODM | MongoDB replica set, Mongoose | Durable users, sessions, chats, messages, attachments and notifications | Chat documents map naturally to membership projections and evolving metadata; transactions and indexes cover consistency | PostgreSQL offers stronger relational constraints and SQL analytics; MongoDB arrays can become costly for very large groups |
| Realtime | Socket.IO, WebSocket-only transport | Authenticated rooms, message signals, group changes, presence, typing, receipts and emoji blasts | Rooms, acknowledgements, reconnection semantics and Redis adapter reduce protocol work | More overhead than raw WebSockets; WebSocket-only mode avoids polling fallbacks and requires compatible networks |
| Coordination | Redis 7, Socket.IO Redis adapter | Cross-instance Pub/Sub, rate limits, leases, worker queues and active-chat state | Atomic Lua operations, TTLs, sorted sets and Pub/Sub solve shared ephemeral state | Redis becomes a critical dependency; production deliberately fails closed for security-sensitive operations |
| Workers/queues | Separate Node media and notification processes; Redis sorted-set queues | Slow/retryable scanning and push delivery outside request latency | Independent deployment and failure isolation while reusing domain models | Home-grown queue code requires careful leasing/recovery; BullMQ, SQS or Kafka could provide more tooling |
| Object storage | S3-compatible API; MinIO locally, Cloudflare R2 target | Private attachment bytes and short-lived presigned PUT/GET | Removes file bytes from API instances and supports opaque private objects | Requires CORS, lifecycle, authorization and database/object consistency management |
| Malware scanning | ClamAV INSTREAM | Fail-closed scanning of uploaded media | Known open-source scanner with a simple network protocol | Memory/signature-update cost; not a replacement for content sandboxing or moderation |
| Push | Web Push and VAPID | Explicitly opted-in browser notifications | Standards-based browser delivery without a native app | Browser/OS policy varies; provider acceptance does not prove user-visible delivery |
| Testing | Node test runner, Supertest, mongodb-memory-server, real Redis, MinIO, ClamAV, Playwright | Unit, integration, distributed, media, notification and browser proof | Tests important boundaries with real dependencies where mocks would hide failures | Integration suites are slower and gated; provider behavior still needs staging |
| CI/CD | GitHub Actions, Render Blueprint, Vercel zero-config approach | Quality gates and deployment declarations | Clear repeatable commands and staging smoke workflow | Current provider rollout and exact release commit are not yet validated |
| Observability | Structured JSON logger, request/trace IDs, in-process Prometheus exposition | Safe diagnosis, dependency/queue/security metrics | Bounded labels and protected scraping reduce privacy and cardinality risks | Metrics are process-local; no full OTLP tracing or proven production dashboards yet |

### Practical technology comparisons

**MongoDB versus PostgreSQL:** MongoDB fits evolving chat documents and embedded membership/read projections. Nexus still uses transactions and explicit invariants because document storage does not remove consistency requirements. PostgreSQL would be attractive if membership, reporting, moderation and analytics became dominant; foreign keys and relational queries would be stronger, but migrations and high-volume message partitioning would need deliberate design.

**Socket.IO versus plain WebSockets:** Socket.IO provides rooms, acknowledgements, reconnection and an official Redis adapter. Raw WebSockets could reduce protocol overhead, but Nexus would need to build framing, room membership, acknowledgements, reconnection and cross-instance fan-out itself.

**Redis versus in-memory coordination:** memory works only inside one process. Redis lets two API instances share event delivery, rate budgets, leases and queues. The cost is operational dependency and explicit outage policy.

**Direct object upload versus API upload:** presigned direct upload prevents large file bodies from consuming Express memory and bandwidth. The API still authorizes the intent and download; the worker independently verifies the object before use.

## 3. High-level system architecture

```mermaid
flowchart LR
    B[Browser / Next.js] -->|Cookie REST + CSRF| A[Express API]
    B <-->|Authenticated WebSocket| S[Socket.IO]
    A --> M[(MongoDB durable state)]
    S --> M
    A <--> R[(Redis)]
    S <--> R
    B -->|Presigned PUT/GET| O[(Private object storage)]
    R --> MW[Media worker]
    MW --> M
    MW --> O
    MW --> C[ClamAV]
    A -->|Queue after durable commit| R
    R --> NW[Notification worker]
    NW --> M
    NW --> P[Web Push provider]
```

### Synchronous and asynchronous paths

- **Synchronous:** authentication, authorization, chat reads/writes, message commit, read advancement, attachment intent/completion metadata, inbox queries and download authorization.
- **Asynchronous:** media scanning, cleanup/recovery, Web Push delivery/retry, ephemeral presence and typing expiry, cross-instance Pub/Sub fan-out.
- **Messages:** MongoDB is truth. A Socket.IO event never creates a message.
- **Attachments:** MongoDB is lifecycle truth; private object storage holds bytes; Redis holds scan work.
- **Notifications:** MongoDB is truth; Redis holds delivery coordination.
- **Redis:** never the durable truth for messages, attachments or notifications.

## 4. Architecture style: monolith, workers and microservices

### What Nexus is today

Nexus is best described as a **modular monolith/API with independently deployable background workers**.

The API is one deployable codebase and process that owns authentication, users, chats, groups, messages, media metadata, notifications and Socket.IO. Modules are separated into routes, controllers, models, services, middleware and runtime configuration, but they share:

- one repository and server package;
- one MongoDB ownership boundary;
- common domain models and environment parser;
- common release compatibility requirements.

The media and notification workers are separate processes because their jobs are slow, retryable and operationally independent. They can restart or roll back without stopping core chat traffic. They still share the server package, MongoDB collections and Redis coordination, so they are not independently owned microservices.

### Why this is appropriate now

- Transactions stay inside one database boundary.
- One team can change related chat invariants atomically.
- Deployment and debugging remain manageable.
- Worker failures are isolated where isolation matters.
- The design avoids network calls between artificially separated domain services.

### What would need to change for true microservices

Nexus would need independently owned bounded contexts, separate deployment/version lifecycles, explicit service APIs or event contracts, and usually separate data ownership. For example, a media service would own its attachment store and expose stable commands/events rather than importing the same Mongoose model. That separation would introduce distributed transactions, event versioning and eventual consistency.

### How to say this in an interview

> I would not call Nexus a microservices project. The main backend is a modular monolith, while media scanning and push delivery run as independently deployable worker processes. They share the same codebase and MongoDB domain, so calling them microservices would overstate the boundaries. This is intentional: it keeps core consistency simple for an early-stage product while isolating expensive asynchronous work. I would split services only when independent ownership, scaling or release pressure justifies the added distributed-systems cost.

## 5. End-to-end core request flows

### 5.1 Register, login, refresh and logout

```mermaid
sequenceDiagram
    participant B as Browser
    participant A as API
    participant M as MongoDB
    B->>A: GET /api/user/csrf
    A-->>B: CSRF proof + readable cookie
    B->>A: POST register/login + CSRF header
    A->>M: Validate user; hash/check password; create Session
    A-->>B: HttpOnly access/refresh cookies
    B->>A: Protected request
    alt Access expired
      A-->>B: 401
      B->>A: POST refresh + CSRF
      A->>M: Atomically rotate refresh hash
      A-->>B: New cookies and CSRF proof
    end
    B->>A: POST logout + CSRF
    A->>M: Revoke session
    A-->>B: Clear auth cookies
```

Registration normalizes email, enforces strong password rules, hashes with bcrypt cost 12, and creates a server-side session. Raw refresh credentials are never stored. Refresh-token reuse revokes the session family. The Axios client coordinates one refresh attempt and retries the original request once. Missing or invalid CSRF proof returns 403. Logout revokes the refresh session before clearing cookies.

### 5.2 Create or open a direct chat

```mermaid
sequenceDiagram
    participant B as Browser
    participant A as API
    participant M as MongoDB
    B->>A: POST /api/chat {userId}
    A->>A: Authenticate + validate target
    A->>M: Atomic upsert by sorted directChatKey
    M-->>A: Canonical chat
    A-->>B: Existing or newly created chat
```

The pair’s ObjectIds are sorted into a deterministic key. A unique partial index plus atomic upsert prevents two simultaneous requests from creating duplicate one-to-one chats. A duplicate-key race falls back to reading the canonical result. Redis is not involved because chat identity is durable database state.

### 5.3 Send a realtime message

```mermaid
sequenceDiagram
    participant B as Sender
    participant A as API
    participant M as MongoDB
    participant R as Redis
    participant S as Recipient socket
    B->>A: POST /api/message + clientMessageId
    A->>M: Verify membership
    A->>M: Transaction: Message + latestMessage + notifications
    A-->>B: Committed message
    B->>A: Socket event: new message {messageId, chatId}
    A->>M: Re-read persisted message and membership
    A->>R: Publish to private recipient rooms
    R-->>S: Metadata signal
```

Persistence happens only through REST. The transaction also consumes ready attachments and updates chat/notification state when applicable. The sender’s UUID and a unique index make retries idempotent; conflicting reuse is rejected. The socket event references a committed message, verifies the sender and current members, and emits a metadata signal. If fan-out fails, history remains correct and clients can refetch.

### 5.4 Reconnect and restore chat state

```mermaid
sequenceDiagram
    participant B as Browser
    participant S as Socket.IO
    participant M as MongoDB
    B-xS: Connection drops
    B->>B: Clear stale presence/typing
    B->>S: Reconnect with access cookie
    S->>M: Verify JWT session and user
    S-->>B: connected
    B->>S: join chat(selectedChatId)
    S->>M: Re-check membership
    S-->>B: Ack + fresh presence snapshot
```

Selected-room state is client state, not durable server state. Every reconnect can land on another API instance; the client rejoins and the server authorizes again. Obsolete rooms are left when selection changes. If the access token expires, the socket disconnect timer prevents indefinite authorization.

### 5.5 Presence and typing

```mermaid
sequenceDiagram
    participant B as Browser
    participant A as API socket
    participant R as Redis
    participant P as Shared participants
    B->>A: Authenticated socket connect
    A->>R: Create 45s device lease
    A-->>P: First-device online transition
    loop Every 15s
      A->>R: Refresh lease
    end
    B->>A: typing:start(chatId)
    A->>A: Validate membership + rate limit
    A-->>P: typing:update with expiry
    A-->>P: stop or automatic 5s expiry
```

Presence is online when at least one device lease is active. The 10-second sweeper cleans missed disconnects; a user becomes offline only after the last lease disappears. Presence is sent only to current shared-chat participants and exposes no last-seen timestamp. Typing is ephemeral, rate-limited, membership-checked, and expires independently on server and client.

### 5.6 Read receipts and unread counts

```mermaid
sequenceDiagram
    participant B as Reader
    participant A as API
    participant M as MongoDB
    participant O as Other members
    B->>A: POST /api/chat/:id/read {messageId}
    A->>M: Verify member and message belongs to chat
    A->>M: Transactionally advance cursor if newer
    A-->>B: unreadCount 0 + advanced flag
    A-->>O: Direct Seen or aggregate group count
```

The cursor is the ordered pair `(createdAt, ObjectId)`. It advances monotonically, so an older mobile-device retry cannot move state backward. Chat-list unread counts exclude the viewer’s messages and count after their private cursor. Direct chats expose Seen; groups expose only an aggregate reader count, not a reader roster.

### 5.7 Attachment lifecycle

```mermaid
sequenceDiagram
    participant B as Browser
    participant A as API
    participant O as Private storage
    participant R as Redis queue
    participant W as Media worker
    participant C as ClamAV
    participant M as MongoDB
    B->>A: Create upload intent
    A->>M: Membership + quota reservation
    A-->>B: Short presigned PUT
    B->>O: Direct upload
    B->>A: Complete intent
    A->>O: HEAD and metadata verification
    A->>R: Enqueue scan
    R->>W: Leased job
    W->>O: Stream object
    W->>C: INSTREAM scan
    W->>M: ready or rejected/failed
    B->>A: Send message with ready attachment ID
    A->>M: Transactionally consume attachment
    B->>A: Request download
    A->>M: Current membership check
    A-->>B: Short presigned GET
```

The API controls opaque storage keys and limits. The worker recalculates size/checksum, checks magic bytes and requires a clean ClamAV outcome. Scanner/storage uncertainty never produces `ready`. Leases are requeued after worker crashes, retries are bounded, and abandoned uploads expire. Removal immediately blocks new download URLs, although an already issued URL remains valid for its short lifetime.

### 5.8 Notification lifecycle

```mermaid
sequenceDiagram
    participant A as API transaction
    participant M as MongoDB
    participant R as Redis queue
    participant W as Notification worker
    participant P as Push provider
    participant B as Browser
    A->>M: Commit message + recipient notification
    A->>R: Enqueue notification ID
    A-->>B: notification:new refresh signal
    R->>W: Leased job
    W->>M: Re-check membership/preferences
    W->>R: Check active-chat lease
    W->>P: Generic VAPID payload if eligible
    W->>M: delivered/suppressed/dead
```

Notification records are durable and idempotent by recipient plus event key. Queue publication occurs after commit; reconciliation finds pending records if enqueue was lost. Push checks membership, preferences, active-chat suppression and current subscriptions at delivery time. Payloads omit message bodies, filenames, actors, group names and URLs. Invalid endpoints are removed; retryable errors back off; terminal failures enter a bounded dead-letter path.

### 5.9 Group removal and immediate revocation

```mermaid
sequenceDiagram
    participant O as Owner/admin
    participant A as API
    participant M as MongoDB
    participant R as Redis adapter
    participant X as Removed user
    O->>A: DELETE group member
    A->>M: Verify actor role
    A->>M: Transaction: users + memberships + readStates + audit
    A->>R: Evict all user sockets from chat room
    A-->>X: group removed
    X->>A: Later history/send/join/download
    A->>M: Current membership check
    A-->>X: Access denied
```

The synchronized `Chat.users` projection is used by authorization paths. Removal updates role membership and read state atomically. Adapter-wide room eviction limits stale delivery, while private-user-room fan-out and fresh database checks provide the final authorization boundary. Removed users lose history, send, join, typing, emoji, notification navigation and new download authorization.

## 6. Data model and database design

```mermaid
erDiagram
    USER ||--o{ SESSION : owns
    USER }o--o{ CHAT : participates
    CHAT ||--o{ MESSAGE : contains
    USER ||--o{ MESSAGE : sends
    CHAT ||--o{ ATTACHMENT : authorizes
    USER ||--o{ ATTACHMENT : uploads
    MESSAGE ||--o{ ATTACHMENT : consumes
    CHAT ||--o{ NOTIFICATION : causes
    USER ||--o{ NOTIFICATION : receives
    USER ||--|| NOTIFICATION_PREFERENCE : configures
    USER ||--o{ PUSH_SUBSCRIPTION : registers
    CHAT ||--o{ GROUP_AUDIT_EVENT : records
```

This diagram shows logical references. MongoDB does not enforce foreign keys; controllers, transactions, schema validation and authorization checks maintain the invariants.

### Models and responsibilities

| Model | What it stores | Important indexes/invariants |
|---|---|---|
| User | Name, normalized unique email, hidden password hash, avatar URL; legacy `isOnline` field is not authoritative presence | Unique email; password excluded by default |
| Session | User, hidden refresh-token hash, session family/device IDs, expiry, rotation and revocation metadata | TTL on expiry; user/family lookup; raw refresh token never stored |
| Chat | Direct/group flag, user projection, canonical direct key, latest message, group owner projection, embedded role memberships and private read states | Member/update-time list index; unique partial direct-pair index; one group owner; no duplicate memberships/read states |
| Message | Sender, content, chat, client UUID, attachment references, timestamps | `{chat, createdAt desc, _id desc}` cursor index; unique sender/client UUID |
| Attachment | Uploader/chat binding, client upload UUID, declared and verified metadata, private storage key, lifecycle, scan and consumption | Unique uploader/upload UUID; state/expiry, chat/uploader/state and message indexes; sensitive fields hidden |
| MediaQuota | Synthetic user/chat quota key and reserved pending bytes | Atomic counters by stable `_id` |
| Notification | Recipient/type/actor/chat, internal source, idempotency key, read time, retention and push state | Inbox cursor, unread, recipient/event uniqueness, TTL and delivery recovery |
| NotificationPreference | Per-user global push opt-in plus direct/group preferences | One record per user |
| PushSubscription | User, endpoint hash and hidden endpoint/key material | Unique endpoint hash, user recency and optional expiry TTL |
| GroupAuditEvent | Immutable group actor/action/targets and role transition | Chat/time index; not publicly exposed |

### Cursor pagination

Messages and notifications use opaque base64url cursors containing a timestamp and ObjectId. Queries sort both fields descending and request records strictly older than that pair. ObjectId breaks ties when timestamps match.

Offset pagination would shift when new messages arrive. Cursor pagination gives stable “load older” behavior and uses a compound index. Cursors are routing data, not authorization tokens; every query still verifies membership.

### Transaction boundaries

MongoDB replica-set transactions cover consistency-critical multi-document changes:

- Message creation, attachment consumption, `latestMessage`, quota release and message notifications.
- Group creation/governance, synchronized users/memberships/read states, and audit records.
- Read-cursor advancement.
- Attachment intent/quota reservation and lifecycle cleanup where records must agree.
- Worker lifecycle changes that release quota or finalize attachments.

Object upload, ClamAV and Web Push cannot join MongoDB transactions. They use state machines, idempotent transitions, reconciliation and retries instead.

### Idempotency

- Messages use a client UUID unique per sender. An identical retry returns the original; incompatible reuse conflicts.
- Direct chats use one sorted pair key enforced by a unique index.
- Attachment intents are unique by uploader/client UUID.
- Notifications are unique by recipient/event key.
- Queue insertion and completion operations converge instead of duplicating durable records.

### Why read cursors must be monotonic

A laptop can read message 20 while a delayed phone request reports message 15. Accepting the late older request would move unread state backward. Nexus compares `(createdAt, _id)` and only advances, so devices converge on the greatest committed cursor.

## 7. Realtime and distributed-system design

### Durable truth versus realtime delivery

Socket.IO improves latency but does not provide durable history, exactly-once persistence or authorization truth. Nexus commits through REST/MongoDB first and uses Socket.IO to tell authorized clients what changed. A missed event becomes a refetch problem, not lost data.

### Multi-instance Socket.IO

Every instance authenticates the access cookie and checks its server-side session. The Redis adapter carries room operations and Pub/Sub between instances. WebSocket-only transport means a connection stays on one instance and does not need polling stickiness. On reconnect, the browser may land elsewhere and rejoins after authorization.

### Distributed rate limits

Redis Lua scripts atomically increment fixed-window counters and set TTL on first write. HTTP, authentication, socket connection, join, forwarding, emoji and typing budgets are shared across instances. Identities are hashed before entering limiter keys. Production Redis limiter failure is fail-closed rather than silently switching to process memory.

### Presence leases

- One lease per active socket/device.
- 45-second lease, refreshed every 15 seconds.
- 10-second sweeper, bounded to 200 expired entries.
- First device produces online; last device disconnect/expiry produces offline.
- Keys have bounded TTLs.
- Visibility is restricted to current shared-chat participants.

### Worker queues

Media and notification queues use Redis ready/scheduled and processing sorted sets. Claiming creates a processing lease. If a worker crashes, expired work is requeued. Retry delays are bounded; terminal notification failures enter dead letters. MongoDB reconciliation recovers work after a crash between commit and enqueue.

### Cross-instance delivery

Message, group, receipt and notification signals target private `user:<id>` rooms through Redis. Chat rooms support active conversations, but current database membership remains authoritative. This keeps stale room state from becoming an authorization boundary.

### What can go wrong in distributed systems?

| Failure | Nexus-specific risk | Mitigation |
|---|---|---|
| Duplicate retry | Two messages | Sender/client UUID unique index |
| Concurrent direct-chat creation | Duplicate chat | Deterministic key, unique index, atomic upsert |
| Crash after DB commit | Missed event/enqueue | Durable state, refetch and reconciliation |
| Reconnect to another API | Room disappears | Redis adapter and authorized rejoin |
| Removed user in stale room | Data disclosure | Adapter eviction, private user rooms and fresh checks |
| Missed disconnect | Permanent online status | Leases, heartbeat and sweep |
| Lost typing stop | Permanent indicator | Server and client expiry |
| Delayed device read | Cursor regresses | Monotonic ordered cursor |
| Worker crash | Stuck job | Processing lease and requeue |
| Scanner outage | Unsafe file becomes ready | Fail-closed state machine |
| Redis outage | Limits and fan-out diverge | Readiness failure and fail-closed protection |
| MongoDB outage | Durability unavailable | Readiness 503; no in-memory substitute |
| Push accepted but unseen | False delivery certainty | Record provider outcome only |
| DB/object restore mismatch | Broken attachments | Coordinated recovery points and isolated validation |

## 8. Security and privacy design

| Control | Implementation | Threat reduced |
|---|---|---|
| HttpOnly credentials | Short access JWT and opaque refresh credential in cookies | JavaScript token theft/local-storage exposure |
| Refresh rotation | Hashed server record and family revocation on reuse | Stolen/old refresh replay |
| CSRF | Cookie/bootstrap proof matched to `X-CSRF-Token` | Cross-site mutation with ambient cookies |
| Exact CORS | Exact production HTTPS origins, credentialed allowlist | Untrusted browser response access |
| Socket auth | Cookie JWT verified against active session/user | Client-supplied identity spoofing |
| Membership checks | Current chat membership on every protected surface | Cross-chat access |
| Strict Zod validation | Bodies, params and queries with bounds | Malformed/oversized/type-confused input |
| Distributed limits | Redis HTTP and socket counters | Brute force/spam across instances |
| Role governance | Server owner/admin/member matrix | UI-based privilege escalation |
| Immediate revocation | Transactional removal, room eviction and repeated checks | Access after removal |
| Private storage | Opaque keys and short signed URLs | Permanent public attachments |
| File verification | HEAD, size/checksum, magic bytes and ClamAV | MIME spoofing, tampering and malware |
| Quotas | File/message/user/chat limits | Storage and abandoned-upload abuse |
| Generic push | No content, filenames, emails, actors or group names | Lock-screen/provider disclosure |
| Safe telemetry | Allowlisted logs, normalized paths and bounded labels | Operational data leakage |
| Protected metrics | Disabled by default; strong bearer token; 404 on denial | Public internal telemetry |
| Environment validation | Fails startup on unsafe production configuration | Misconfiguration reaching traffic |

### Remaining limitations

- No end-to-end encryption; the server and storage pipeline process content.
- Unrelated Vercel/Render domains depend on third-party-cookie policy; sibling custom domains are preferable.
- Session/membership checks add MongoDB reads and may need a carefully invalidated cache later.
- Already issued download URLs last until their short expiry after removal.
- Antivirus reduces risk but cannot guarantee harmless content.
- No block lists, moderation, reports, legal hold or configurable presence privacy.
- Provider IAM, network isolation, secret rotation and recovery remain staging work.

## 9. Scalability and performance

### Current mechanisms

- Redis-backed stateless coordination permits horizontal API instances.
- WebSocket-only Socket.IO avoids long-polling stickiness.
- Compound indexes support membership lists, cursor history and notification inboxes.
- Direct upload moves file bytes off API instances.
- Separate workers isolate asynchronous work and can scale after testing.
- TTLs bound ephemeral presence, active-chat and limiter state.
- Media quotas bound work and storage pressure.
- Pagination avoids loading full history.

### Known bottlenecks

- Chat listing performs one indexed unread count per chat: correct, but N+1 at large conversation counts.
- Session and membership checks rely on MongoDB.
- Embedded membership/read arrays become expensive for very large groups.
- Worker, ClamAV, Redis and Socket.IO capacity is not measured in staging.
- Process-local metrics must be scraped from every instance.

### How I would scale Nexus from 100 users to 100,000 users

1. **100–1,000:** keep the modular monolith, managed replica set/Redis, direct storage and one worker each; establish baselines.
2. **1,000–10,000:** multiple API instances, capacity-test Atlas/Redis, control worker concurrency, aggregate unread queries, paginate chat lists.
3. **10,000–50,000:** materialize per-user unread counters, partition queues, tune from query plans, introduce short-lived authorization caching with explicit invalidation.
4. **50,000–100,000:** partition messages only from measured need; move very large group membership out of embedded arrays; split bounded contexts only for real ownership/scaling pressure; regionalize carefully.
5. **Always:** preserve durable-first messaging and base changes on p95/p99, queue age, connections, saturation and restore evidence.

The repository has guarded k6 scenarios and initial thresholds, but no measured production capacity or achieved SLO.

## 10. Reliability, observability and operations

### Health and shutdown

- `/live`: process liveness, 200 while running.
- `/ready`: 503 when required MongoDB/Redis or enabled dependencies fail.
- `/health`: compatibility liveness alias.
- Graceful shutdown stops traffic and disconnects coordination/database exactly once.

### Correlation and privacy

Requests receive safe IDs and W3C-style trace context. Attachment/notification work may store a non-public correlation ID. Dynamic identifiers are normalized in metric paths. Full OTLP trace export is not implemented.

### Metrics, dashboards and alerts

Implemented metrics cover HTTP, sockets, authorization, limits, dependencies, queues, attachment outcomes, notifications, sessions and CSRF. The operations document defines initial target SLOs, not achieved measurements. Dashboards, alerts, collectors and log drains require staging.

### Smoke, backups and rollback

- A guarded smoke script verifies health, cookie login, chat creation, transactional send and cross-instance delivery with dedicated staging accounts.
- Atlas continuous backup/PITR and R2 versioning/lifecycle are requirements, not code-proven facts.
- Restore drills must use isolated destinations and compatible database/object recovery points.
- API, each worker and frontend can roll back independently while schemas remain additive.
- Redis is coordination, never a message backup.
- Production follows staging; worker-backed features begin disabled.

### Still unverified

Real Vercel/Render cookies, Atlas behavior at staging size, managed Redis failover, R2 IAM/CORS/versioning, private ClamAV capacity, real push delivery, dashboards, alerts, restores, load limits and achieved SLOs all need staging evidence.

## 11. Architecture decision cards

### Decision: HttpOnly cookie authentication
- Problem: Browser-readable tokens are exposed to token theft through XSS.
- Chosen approach: Short-lived JWT access cookies plus opaque refresh cookies with `HttpOnly`, `Secure` in production and explicit `SameSite` policy.
- Why: JavaScript cannot directly read the credentials, while browsers attach them consistently to API and Socket.IO handshakes.
- Trade-off: Cookie authentication requires deliberate CSRF and cross-origin configuration.
- Alternative considered: Tokens in local or session storage.
- Interview answer: “I reduced token-exfiltration risk with HttpOnly cookies, then addressed the resulting CSRF and CORS obligations explicitly.”

### Decision: Rotating server-side refresh sessions
- Problem: A stolen long-lived refresh token could otherwise be replayed until expiry.
- Chosen approach: Store only token hashes in `Session`, rotate on refresh, track token families and revoke a family on reuse.
- Why: Rotation detects replay and supports logout, expiry and per-session revocation.
- Trade-off: Refresh is stateful and adds a database dependency.
- Alternative considered: Stateless long-lived refresh JWTs.
- Interview answer: “Access stays cheap and short-lived; refresh remains controllable and replay-aware.”

### Decision: MongoDB transactions for multi-document invariants
- Problem: A message, chat preview and idempotency result—or group membership and audit state—must not partially commit.
- Chosen approach: Transactions on a MongoDB replica set.
- Why: They preserve cross-document invariants and make retries predictable.
- Trade-off: Replica-set deployment and transaction overhead are required.
- Alternative considered: Independent writes with compensating repair.
- Interview answer: “I use transactions only where partial success would violate a user-visible invariant.”

### Decision: Persist messages before realtime fan-out
- Problem: Socket delivery is transient and cannot be the source of truth.
- Chosen approach: Authorize and persist through REST, commit, then emit message metadata through Socket.IO.
- Why: Reconnect can always recover durable history.
- Trade-off: Realtime delivery has a small post-commit emission window; clients must refetch/reconcile.
- Alternative considered: Socket-only message creation.
- Interview answer: “Sockets accelerate visibility; MongoDB determines truth.”

### Decision: Redis-backed Socket.IO coordination
- Problem: Process-local rooms cannot deliver events between API instances.
- Chosen approach: Socket.IO’s Redis adapter with explicit dependency readiness.
- Why: Any API instance can broadcast to sockets connected elsewhere.
- Trade-off: Redis becomes a required coordination dependency and outage mode.
- Alternative considered: Sticky sessions with an in-memory adapter.
- Interview answer: “The adapter removes instance affinity; readiness prevents silently degraded realtime behavior.”

### Decision: WebSocket-only production transport
- Problem: Long polling across replicas often needs sticky sessions and creates extra request churn.
- Chosen approach: Configure Socket.IO clients and servers for WebSocket transport.
- Why: It simplifies horizontal routing for Nexus’s target environments.
- Trade-off: Networks that block WebSockets have no polling fallback.
- Alternative considered: Polling plus WebSocket upgrade and load-balancer affinity.
- Interview answer: “I accepted narrower transport compatibility to avoid hidden session-affinity requirements.”

### Decision: Deterministic direct-chat identity
- Problem: Concurrent requests from the same user pair can create duplicate one-to-one chats.
- Chosen approach: A sorted participant-pair key with a unique partial index and atomic upsert.
- Why: Database uniqueness settles races across processes.
- Trade-off: The key must be derived consistently and legacy duplicates require migration.
- Alternative considered: Find-then-create application logic.
- Interview answer: “Concurrency safety belongs in a database constraint, not a timing assumption.”

### Decision: Cursor pagination for messages
- Problem: Offset pagination slows down and shifts when new messages arrive.
- Chosen approach: Stable `(createdAt, _id)` cursors and a matching compound index.
- Why: Ties are deterministic and query cost does not grow with page number.
- Trade-off: Arbitrary page-number navigation is not natural.
- Alternative considered: `skip`/`limit` pagination.
- Interview answer: “A compound cursor gives stable history under concurrent inserts.”

### Decision: Monotonic read cursors
- Problem: Per-message receipt writes are noisy and out-of-order requests can move state backward.
- Chosen approach: Store each member’s latest `(createdAt, messageId)` cursor and update only forward.
- Why: One compact state supports unread counts and reconnect-safe reads.
- Trade-off: Exact per-message reader lists are intentionally unavailable.
- Alternative considered: A receipt document per user and message.
- Interview answer: “I optimized for privacy and write volume by recording progress, not surveillance-like detail.”

### Decision: TTL leases for presence
- Problem: Disconnect events are unreliable and users may have several devices.
- Chosen approach: Redis connection leases renewed by heartbeat; first lease emits online and last expiry emits offline.
- Why: Crashes self-heal and multi-device presence does not flap.
- Trade-off: Presence is eventually consistent within the lease window.
- Alternative considered: A single online boolean in MongoDB.
- Interview answer: “Presence is ephemeral coordination state, so bounded staleness is preferable to false permanence.”

### Decision: Direct-to-object-storage uploads
- Problem: Proxying large file bytes through API instances consumes memory, bandwidth and request time.
- Chosen approach: The API authorizes an upload intent and returns a short-lived signed upload URL.
- Why: Application servers stay focused on control-plane work.
- Trade-off: Storage CORS, checksum verification and abandoned-object cleanup become necessary.
- Alternative considered: Multipart upload through Express.
- Interview answer: “The API controls permission and metadata while object storage handles the data plane.”

### Decision: Fail-closed attachment scanning
- Problem: Client MIME claims do not prove that an uploaded file is safe.
- Chosen approach: Verify object metadata, checksum and magic bytes, then scan with ClamAV before marking it ready.
- Why: Messages cannot expose unverified bytes as usable attachments.
- Trade-off: Scanner outage delays files and antivirus cannot prove absolute safety.
- Alternative considered: Trusting extension/MIME or scanning after publication.
- Interview answer: “Unknown is not safe; scanner failure keeps the object unavailable.”

### Decision: Generic web-push payloads
- Problem: Push providers and lock screens are inappropriate places for private chat content.
- Chosen approach: Send a generic notification signal and fetch authorized details after the app opens.
- Why: It limits metadata and content disclosure outside Nexus.
- Trade-off: Notifications are less descriptive and require a follow-up API request.
- Alternative considered: Embedding sender, chat and message previews in push payloads.
- Interview answer: “The notification is a wake-up hint, not a second copy of the conversation.”

### Decision: Workers within a modular monolith
- Problem: Media scanning and notification delivery are asynchronous, but independent services would add operational complexity.
- Chosen approach: Separate worker processes from one repository and shared domain/model modules.
- Why: Workloads can scale and fail independently without premature service boundaries.
- Trade-off: Deployments and schemas remain coupled.
- Alternative considered: Dedicated media and notification microservices.
- Interview answer: “I separated runtime responsibility before separating organizational ownership.”

### Decision: Feature-gated worker capabilities
- Problem: Enabling media or push before dependencies and provider configuration are proven can create broken user flows.
- Chosen approach: Keep worker-backed capabilities behind explicit environment flags and include enabled dependencies in readiness checks.
- Why: Staging can validate each capability before traffic depends on it, and rollback remains narrow.
- Trade-off: Operators must manage flag/configuration consistency across processes.
- Alternative considered: Automatically enabling a feature whenever partial credentials are present.
- Interview answer: “Capability activation is an operational decision backed by readiness, not an accidental side effect of one environment variable.”

## 12. Testing strategy and proof

### Test layers

| Layer | What it proves | Representative scope |
|---|---|---|
| Static checks | Type and lint contracts | Client/server lint and TypeScript |
| Unit tests | Pure rules and middleware behavior | Validation, authorization, cursor and security helpers |
| MongoDB integration | Transactions and database constraints | Auth sessions, direct chats, messages, groups, media and notifications |
| Real-Redis integration | Cross-process coordination | Adapter delivery, rate limiting, presence and worker primitives |
| MinIO/ClamAV integration | Real object and scanner boundaries | Upload completion, verification, quarantine, ready state and authorized access |
| Browser E2E | User-visible flows | Direct/group messaging, media and notifications |
| Quality gates | Compile and supply-chain baseline | Lint, type-check, builds and dependency audit |
| Deployment tests | Configuration invariants | Required variables, production flags and health behavior |
| Smoke tests | Staging wiring | Cookies, chat creation, durable send and cross-instance receipt |
| Load tests | Capacity hypotheses | HTTP, sockets, messages, media intents and notification inbox |

The GitHub Actions workflow runs client lint/type/test/audit/build; server lint/type/unit/integration/audit/build; browser direct/group suites; real-Redis distributed tests; and gated media and notification integration/browser suites. Gating flags make expensive dependency-backed tests explicit rather than silently substituting mocks.

### Evidence currently documented

- Phase 2A records 41 server tests, five Phase 1 integration tests, one distributed Redis test, four client tests and one browser direct-message test passing on 2026-08-25.
- Phase 2C records 46 server tests, six MongoDB integration tests, one distributed test, four client tests and two browser journeys passing on 2026-08-25.
- Phase 3A and 3B document dedicated secure-media and notification suites and their gates, but their counts must not be added to older phase totals as though they were one run.
- The operational package defines staging smoke and guarded k6 checks; it does not provide measured production capacity, a completed restore drill or achieved SLO evidence.

These are repository records, not a timeless guarantee. A release candidate still needs one fresh, commit-specific CI run plus staging evidence. Useful missing additions include accessibility automation, visual regression, chaos/failover exercises, browser matrix coverage and a scheduled restore drill.

## 13. Interview preparation

### Top 25 system-design questions and concise answers

1. **What is Nexus?** A security-conscious realtime chat platform with durable direct/group messaging, multi-instance Socket.IO, presence/read state, private media and durable notifications.
2. **What is the source of truth?** MongoDB for durable domain state; Redis coordinates transient distributed work; object storage owns file bytes.
3. **Why MongoDB?** Conversation documents and evolving message/notification metadata fit its model, while indexes and replica-set transactions cover current invariants.
4. **Why Redis?** It provides low-latency shared state for fan-out, leases, distributed limits and queues that cannot remain process-local.
5. **Why REST and Socket.IO together?** REST owns authorized durable mutations and recovery; sockets deliver low-latency invalidation and ephemeral signals.
6. **How do you prevent duplicate direct chats?** A deterministic sorted-pair key enforced by a unique partial index and atomic upsert.
7. **How do you prevent duplicate messages?** A client-generated idempotency key scoped to sender/chat and committed transactionally with the message.
8. **How does pagination remain stable?** A descending compound index and strict `(createdAt, _id)` cursor avoid offsets and timestamp ties.
9. **How is socket authentication performed?** The handshake verifies the access credential and derives identity server-side; event payload user IDs are never trusted.
10. **How is room membership protected?** Every join and sensitive event rechecks current membership, and removal evicts sockets from the room.
11. **How does reconnect recover missed data?** Sockets are hints; the client refetches durable messages, chat metadata, reads and notifications.
12. **How does presence handle multiple tabs?** Each connection gets a TTL lease; only first/last connection transitions are broadcast.
13. **How does typing work?** It is membership-authorized, debounced, ephemeral and expires automatically without database writes.
14. **How are reads represented?** One monotonic cursor per member rather than per-message receipt rows.
15. **How are groups governed?** Owner/admin/member capabilities are enforced server-side in transactions, with audit events and invariants such as preserving ownership.
16. **How are uploads secured?** Intent authorization, bounded signed upload, HEAD/checksum/magic-byte verification, antivirus scanning and authorized download signing.
17. **Why upload directly to storage?** It removes large data-plane traffic from API instances while retaining API control over authorization and state.
18. **How do notifications avoid leaking content?** Durable inbox records remain server-side and browser push contains only a generic signal.
19. **What happens when Redis fails?** Required distributed capabilities fail closed/readiness fails; durable MongoDB content remains recoverable.
20. **Why is this not microservices?** Processes are separately deployable but share a repository, models, database and domain ownership: a modular monolith with workers.
21. **Where are transactions essential?** Message plus chat summary/idempotency, membership/read synchronization, audit writes and quota consumption.
22. **How is CSRF handled?** Cookie mutations require a double-submit token with strict origin/CORS policy; login/register also receive abuse controls.
23. **How do you observe the system?** Structured safe logs, request/trace correlation, protected bounded-cardinality metrics, health probes and queue/dependency signals.
24. **What is the largest current performance risk?** N+1 unread counting and embedded arrays at large group or chat-list sizes, before measurement-driven redesign.
25. **Is it production-ready?** The architecture has strong controls, but provider wiring, load/failover, alerts, backups/restores and staging gates still require evidence.

### Ten deeper follow-ups

1. **Could commit succeed but emit fail?** Yes. Clients reconcile by refetching; an outbox would be the next step if measured loss of immediate fan-out is unacceptable.
2. **Could removal race with a send?** Fresh authorization inside the mutation path and transactional membership changes narrow the race; emitted data remains metadata-minimal.
3. **Why not cache membership now?** Revocation correctness matters more than saving a read. Add a short cache only with explicit invalidation and stale-access tests.
4. **What if two messages share a timestamp?** `_id` is the deterministic cursor tie-breaker and belongs in both predicate and index.
5. **What if a worker crashes after claiming a job?** Visibility/lease expiry enables retry; idempotent state transitions prevent double effects.
6. **How do quotas survive concurrency?** Reservation and consumption are atomic/transactional rather than read-then-write counters.
7. **Can a removed member use an old download URL?** Until its short expiry, potentially; short TTLs limit this unavoidable signed-URL window.
8. **Why protect metrics with 404 instead of 401?** It avoids advertising an operational endpoint while a strong bearer secret still gates access.
9. **When would you split a service?** When workload scaling, fault isolation, ownership or release cadence produces measured benefit greater than distributed-system cost.
10. **How would you partition messages?** Only after measurement; likely by stable chat hash while preserving per-chat ordering and keeping metadata routing explicit.

### Ten recruiter or non-technical questions

1. **What user problem does it solve?** It makes private, persistent conversations feel immediate across devices and reconnects.
2. **What makes the project credible?** Important behavior is enforced on the server and exercised across database, Redis, browser and deployment boundaries.
3. **What are you most proud of?** A strong answer is the durable-first realtime model: speed without pretending sockets are durable.
4. **What was the hardest trade-off?** Balancing immediate revocation/security checks against additional database work.
5. **How did you prioritize?** Secure direct messaging first, then distributed realtime, group governance, collaboration state, media, notifications and operations.
6. **How did you handle ambiguity?** Convert claims into explicit invariants and acceptance tests before choosing technology.
7. **How do you know it scales?** The design removes obvious single-process assumptions, while honestly reserving capacity claims for load tests.
8. **What did you learn?** Realtime UX is mainly a reconciliation and authorization problem, not merely opening a WebSocket.
9. **What would you do with another month?** Complete staging drills, tune from measurements, improve accessibility and simplify operational handoff.
10. **How would you work with a team?** Use decision records, ownership boundaries, observable contracts and incremental rollout flags.

### Prepared answers for named prompts

**Biggest challenge — sample answer:** “The hardest part was immediate authorization in a distributed realtime system. A socket may be connected to any instance while membership can change at any moment. I treated rooms as delivery optimization, never permission: authenticate the handshake, recheck membership on sensitive events, distribute forced room eviction through Redis, and recover from races using durable state.”

**What I would improve next — sample answer:** “I would finish staging evidence before adding features: provider configuration, cross-origin cookies, failure drills, backup restore, alert routing and capacity baselines. Then I would address N+1 unread queries based on traces.”

**How security works — sample answer:** “Credentials use protected cookies, refresh rotation and CSRF controls. HTTP and socket actions derive identity server-side and reauthorize membership. Validation is strict, limits are distributed, private files are verified and scanned, and push/logging/metrics are designed to minimize disclosure.”

**Why it is scalable — sample answer:** “API state is externalized to MongoDB and Redis; Socket.IO fan-out crosses replicas; history is cursor-paginated; uploads bypass API data planes; and workers isolate async load. That makes horizontal scaling possible, though only staging load evidence can establish actual capacity.”

**Why Redis is used — sample answer:** “Redis owns fast, expiring coordination: cross-instance socket broadcasts, connection leases, rate limits and worker queues. It never replaces MongoDB as durable conversation truth.”

**How attachment security works — sample answer:** “The API grants a bounded upload intent; storage receives bytes privately; a worker verifies declared and actual properties and scans them; only a ready attachment can be consumed; downloads require current membership and use short signed URLs.”

**Hypothetical incident scenario:** Suppose Redis latency spikes and notification queue age rises. Readiness removes unhealthy API replicas where coordination is mandatory, alerts use queue age and dependency latency, workers stop aggressive claiming, and durable messages/notification records remain in MongoDB. The operator checks correlation-safe logs and saturation, restores Redis capacity or rolls back the responsible release, verifies backlog drain without duplicates, and documents the timeline. This is a design exercise, not evidence that such an incident occurred.

## 14. Revision cheat sheet

### Twenty terms to know

1. **Source of truth:** authoritative durable state.
2. **Idempotency:** safe retry without duplicate effect.
3. **Cursor pagination:** navigation using the last stable sort key.
4. **Compound index:** index ordered by several query fields.
5. **Partial unique index:** uniqueness only for matching documents.
6. **Transaction:** atomic multi-operation commit or rollback.
7. **Fan-out:** distributing one event to relevant consumers.
8. **Reconciliation:** refetching truth after possible missed signals.
9. **Lease:** expiring ownership renewed by heartbeat.
10. **Backpressure:** slowing producers/consumers before overload.
11. **Visibility timeout:** retry window after a worker claims work.
12. **Fail closed:** deny/withhold when verification is unavailable.
13. **CSRF:** browser-induced authenticated request forgery.
14. **CORS:** browser policy for cross-origin requests.
15. **CSP:** policy limiting executable/resource origins.
16. **Opaque token:** random credential with meaning stored server-side.
17. **Bounded cardinality:** controlled metric-label variety.
18. **SLO:** measurable reliability target.
19. **P95/P99:** latency experienced below the 95th/99th percentile.
20. **Modular monolith:** one product boundary with strong internal modules.

### One-page architecture walkthrough

1. Next.js renders the application and uses credentialed HTTP plus an authenticated Socket.IO connection.
2. Express applies security headers, strict CORS, validation, CSRF where applicable, distributed limits, authentication and authorization.
3. REST commits durable actions to MongoDB; compound indexes and transactions protect ordering, uniqueness and invariants.
4. After commit, Socket.IO publishes low-latency metadata through the Redis adapter to authorized rooms.
5. Redis also holds expiring presence/active-chat state, distributed limiter state and asynchronous queues; losing it never erases chat history.
6. Media goes directly to private object storage, remains unusable while a worker verifies/scans it, then receives membership-gated signed access.
7. Notification workers derive durable, preference-aware inbox items and generic web-push signals without chat content.
8. Reconnect always reconciles from HTTP/database truth; realtime events improve latency rather than correctness.
9. Health probes, structured privacy-safe logs and protected metrics support operation, while feature flags allow worker-backed capabilities to remain off until staging passes.

### Pre-interview review checklist

- Be able to draw the client/API/MongoDB/Redis/storage/worker diagram from memory.
- Explain one durable flow and one ephemeral flow.
- State which data store owns each category of state.
- Explain direct-chat and message idempotency under concurrency.
- Walk through authorization at HTTP, socket room and download boundaries.
- Explain cursor pagination including the `_id` tie-breaker.
- State three honest limitations and the next evidence required.
- Never call the workers separate microservices or claim end-to-end encryption.
- Distinguish implemented controls, documented test history and unverified staging operations.
- Prepare one trade-off, one failure scenario and one measurement-led scaling answer.

### Good questions to ask an interviewer

- Which reliability or privacy invariant matters most for your messaging domain?
- Where does your system draw the boundary between durable commands and realtime signals?
- What evidence triggers architecture changes: load, incidents, team ownership or cost?
- How are authorization changes propagated and tested across caches and persistent connections?
- What is your restore-test cadence, and who owns recovery objectives?
- How do frontend, backend and platform teams agree on observability contracts?

## Sources

This guide was derived from the current repository, especially:

- `package.json`, `client/package.json`, `server/package.json` and TypeScript/Next.js/Tailwind configuration
- `server/src/index.ts`, routes, controllers, middleware, services, socket modules, workers and Mongoose models
- `client/src/app`, components, providers, API/query hooks, socket integration and service worker code
- `.github/workflows/ci.yml`, `render.yaml`, Docker/Compose, Nginx and environment example files
- `docs/PHASE_0_PROJECT_AUDIT.md`, `docs/PHASE_1_IMPLEMENTATION.md`, `docs/PHASE_2A_IMPLEMENTATION.md`, `docs/PHASE_2B_IMPLEMENTATION.md`, `docs/PHASE_2C_IMPLEMENTATION.md`, `docs/PHASE_3A_IMPLEMENTATION.md`, `docs/PHASE_3B_IMPLEMENTATION.md`, `docs/PHASE_3C_IMPLEMENTATION.md`
- `docs/OPERATIONS.md`, `docs/INCIDENT_RESPONSE.md`, `docs/LOAD_TESTING.md`, `docs/LOCAL_DEVELOPMENT.md`, test suites and scripts

Where implementation notes and executable code differ, executable code is the authority. Test counts are dated evidence from their respective documents, not combined release certification.
