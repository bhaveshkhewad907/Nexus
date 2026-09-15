# Nexus Phase 1 — Secure and Reliable Direct Messaging Foundation

> Historical Phase 1 record. Phase 2A now supersedes the single-instance deployment boundary and Redis roadmap described below; use `docs/PHASE_2A_SCALING.md` for the current production topology.

## Scope and architecture decisions

Phase 1 hardens the existing one-to-one product without adding group-chat UX, presence, typing, receipts, attachments, edits/deletes, durable reactions, or end-to-end encryption.

The supported production topology remains:

- Next.js frontend on Vercel
- One intentional Express + Socket.IO backend instance on Render
- MongoDB Atlas replica-set deployment

Vercel and Render are cross-origin. Production cookies are host-only API cookies with `Secure; SameSite=None`; Axios and Socket.IO opt into credentialed cross-origin requests. The long-term preferred topology is a custom parent domain such as `app.example.com` and `api.example.com`. This reduces third-party-cookie risk and makes browser privacy-policy behavior more predictable.

## Session lifecycle

### Credentials

| Credential | Storage | Lifetime | Purpose |
|---|---|---:|---|
| Access JWT | `nexus_access` HttpOnly cookie, path `/` | 15 minutes by default | REST and Socket.IO authentication |
| Refresh credential | `nexus_refresh` HttpOnly cookie, path `/api/user` | 30 days by default | Rotate and renew the active session |
| CSRF proof | `nexus_csrf` readable cookie plus in-memory frontend value | 24 hours | Double-submit proof on every mutation |

No access or refresh credential is returned in a JSON body or persisted in `localStorage`, `sessionStorage`, or a JavaScript-readable cookie.
On first load, the client removes only the legacy `userInfo` storage key so JWTs left by the pre-Phase 1 deployment do not remain in the browser.

### Server-side session record

`Session` stores the user reference, SHA-256 refresh-token hash, random session family ID, device ID, expiry, revocation time/reason, rotation time, and timestamps. The raw refresh credential is never stored in MongoDB.

The opaque refresh credential contains the session document ID plus 48 random bytes. Rotation atomically replaces the stored hash. Presenting an older credential for the same session ID is treated as reuse and revokes every active record in that session family. A concurrent double refresh is deliberately fail-closed and also revokes the family.

Access JWTs use HS256 with explicit issuer `nexus-api`, audience `nexus-web`, subject, session ID, family ID, token type, JWT ID, and expiry. REST and Socket.IO both verify the JWT and confirm that its server-side session exists, is unrevoked, and is unexpired. A socket disconnect timer prevents an established connection from outliving its access credential indefinitely.

### REST lifecycle

1. `GET /api/user/csrf` creates a CSRF proof and cookie.
2. Registration/login requires that proof, creates a session, and sets access/refresh cookies.
3. Protected requests use only the access cookie.
4. On a protected 401, the Axios interceptor coordinates exactly one `POST /api/user/refresh`, rotates the refresh credential, and retries the original request once.
5. Failed refresh emits the frontend `nexus:session-expired` event, clears React Query's in-memory UI cache, and returns to login without parsing browser storage.
6. Logout revokes the active refresh session and clears both authentication cookies.

Logout-all-sessions is intentionally deferred to Phase 2; the model already supports revoking all sessions by user/family when that product control is designed.

### CSRF design

All non-GET/HEAD/OPTIONS requests under `/api` require exact equality between the `nexus_csrf` cookie and `X-CSRF-Token` header. The proof is random, rotated after authentication/refresh/logout, and returned by the CSRF bootstrap endpoint because JavaScript on the Vercel origin cannot read a host-only cookie belonging to Render. A cross-site attacker may cause a browser to send cookies, but cannot read the proof response through the strict origin policy and therefore cannot construct the required header.

## Environment reference

### Server

| Variable | Required | Description |
|---|---|---|
| `NODE_ENV` | Yes in deployment | `development`, `test`, or `production` |
| `PORT` | Render supplies | HTTP port; defaults to 5000 outside production configuration |
| `MONGO_URI` | Yes | MongoDB replica-set/Atlas connection URI |
| `JWT_SECRET` | Yes | Random value of at least 32 characters; changing it invalidates access cookies |
| `CLIENT_URLS` | Yes in production | Comma-separated exact HTTPS frontend origins, no paths/trailing slash |
| `TRUST_PROXY` | Host-specific | Render uses `1` so IP-based HTTP limits see the client address |
| `ACCESS_TOKEN_TTL_MINUTES` | Optional | 5–30, default 15 |
| `REFRESH_SESSION_TTL_DAYS` | Optional | 1–90, default 30 |

`CLIENT_URL` remains accepted as a temporary compatibility alias, but new deployments should use `CLIENT_URLS`. Production startup rejects missing origins, HTTP origins, and localhost origins.

### Client

| Variable | Description |
|---|---|
| `NEXT_PUBLIC_API_URL` | Render HTTPS URL including `/api` |
| `NEXT_PUBLIC_SOCKET_URL` | Render HTTPS origin without `/api` |

These are public build-time URLs, never secrets.

## API contract changes

### Authentication

- `GET /api/user/csrf` → `{ csrfToken }`
- `POST /api/user/register` → `{ user, csrfToken }` and cookies
- `POST /api/user/login` → `{ user, csrfToken }` and cookies
- `POST /api/user/refresh` → `{ user, csrfToken }` and rotated cookies
- `POST /api/user/logout` → `{ ok, csrfToken }` and cleared/revoked auth cookies
- `GET /api/user/me` → `{ user }`

All failures use a stable primary shape:

```json
{
  "error": {
    "code": "STABLE_MACHINE_CODE",
    "message": "Safe user-facing message",
    "requestId": "correlation-id"
  }
}
```

Compatibility `message`/validation `errors` fields are temporarily retained for older clients. Stack traces, raw database errors, tokens, cookies, credentials, and message text are never returned or logged.

### Cursor messages

`GET /api/message/:chatId?limit=20&cursor=<opaque>` returns:

```json
{
  "messages": [],
  "hasMore": true,
  "nextCursor": "opaque-or-null"
}
```

The cursor encodes the oldest returned `createdAt` and `_id`. Queries order both fields descending, so concurrent new insertions do not shift older pages.

`POST /api/message` now requires `{ content, chatId, clientMessageId }`, where `clientMessageId` is a client-generated UUID. A retry with the same user/key/content/chat returns the original message; reuse with different data returns `IDEMPOTENCY_KEY_CONFLICT`. Message creation and `Chat.latestMessage` update run in one MongoDB transaction.

## Socket.IO contracts

The handshake uses the `nexus_access` HttpOnly cookie; client-supplied user IDs or bearer auth payloads are ignored.

| Client event | Payload | Ack behavior |
|---|---|---|
| `join chat` | `chatId` | Membership check; 5-second client timeout |
| `leave chat` | `chatId` | Leaves obsolete room; 5-second timeout |
| `new message` | `{ messageId, chatId }` | Verifies persisted sender/message/membership; sends metadata-only recipient signal |
| `emoji_blast` | `{ chatId, emoji }` | Membership/allowlist check; ephemeral room event |

Acks are `{ ok: true, requestId }` or `{ ok: false, error: { code, message, requestId } }`. The client restores the selected room whenever the socket reconnects and leaves the previous room when selection changes. Persistence remains REST-only, so notification retries cannot duplicate messages.

Connection attempts and join/notification/emoji events have bounded single-instance memory limits behind a `SocketEventLimiter` interface. This is explicitly not horizontally scalable. Phase 2 should replace the limiter store and Socket.IO adapter with Redis before increasing Render instance count.

## Observability and health

- Every REST response receives `X-Request-ID`; completion/failure logs are structured JSON.
- Socket logs include connection ID and safe user/session identifiers where needed.
- Log call sites use allowlisted metadata only. Bodies, queries, email addresses, message content, headers, cookies, and credentials are excluded.
- `GET /live` reports process liveness and always returns 200 while the process runs.
- `GET /ready` reports MongoDB readiness and returns 503 while disconnected.
- `/health` remains a liveness compatibility alias; Render uses `/ready`.

## Index and migration steps

Phase 1 adds:

1. Message `{ chat: 1, createdAt: -1, _id: -1 }` for cursor history.
2. Unique partial Message `{ sender: 1, clientMessageId: 1 }` for idempotency.
3. Session TTL `{ expiresAt: 1 }`.
4. Session lookup `{ user: 1, familyId: 1 }`.

The server calls `createIndexes()` before accepting traffic. Before deployment, verify Atlas can build these indexes and that no manually created index uses the same name with a different definition. After confirming the new cursor index is active, the obsolete `messages_by_chat_and_created_at` index may be removed in Atlas to avoid duplicate write overhead. Existing messages without `clientMessageId` remain valid because the unique index is partial.

No data backfill is required. MongoDB Atlas clusters support the transactions used by Phase 1; standalone local MongoDB does not.

## Local verification

```bash
cd server
npm ci
npm run lint
npm run typecheck
npm test
npm run test:integration
npm run build
npm audit --omit=dev --audit-level=high

cd ../client
npm ci
npm run lint
npm run typecheck
npm test
npx playwright install chromium
npm run test:e2e
npm run build
npm audit --omit=dev --audit-level=high
```

The integration and browser suites create a disposable replica set. Set `MONGOMS_VERSION=7.0.24` in CI for a stable Linux binary.

## Vercel + Render deployment checklist

1. Back up the Atlas database and confirm the cluster is a replica set.
2. Configure Render `MONGO_URI`, a strong `JWT_SECRET`, and `CLIENT_URLS=https://<vercel-production-host>`.
3. Keep Render at one backend instance for Phase 1 and set `TRUST_PROXY=1`.
4. Deploy the backend; confirm `/live` is 200 and `/ready` is 200.
5. Inspect Atlas indexes listed above.
6. Configure Vercel `NEXT_PUBLIC_API_URL=https://<render-host>/api` and `NEXT_PUBLIC_SOCKET_URL=https://<render-host>` and redeploy because they are build-time values.
7. Verify register, login, refresh after 15 minutes, direct messaging between two browsers, reconnect, pagination, and logout.
8. Confirm an unapproved Origin is rejected and that state-changing calls without `X-CSRF-Token` return 403.
9. Confirm Render logs contain request/connection IDs but no message bodies, emails, cookies, or authorization data.
10. Prefer custom `app.<domain>` and `api.<domain>` endpoints before broad public launch. Browser policies may restrict third-party cookies on unrelated Vercel/Render domains; test every supported browser in the real production topology.

## Known Phase 1 boundaries

- Exactly one backend instance is supported. Memory HTTP/socket limits and the default Socket.IO adapter are not distributed.
- Cross-site cookies can be affected by browser third-party-cookie policies. Custom sibling domains are the production-preferred path.
- Logout revokes the current session only; account-wide logout is Phase 2.
- Presence, group UX, read/delivery state, offline notifications, files, durable reactions, moderation, and E2E encryption remain out of scope.
- Session validation adds a MongoDB read during protected access/socket authentication. Phase 2 should evaluate a short-lived revocation cache only with clear consistency rules.

## Phase 2 Redis path

Introduce a shared Redis service, implement `SocketEventLimiter` with atomic expiring counters, configure the Socket.IO Redis adapter, and document load-balancer behavior. Add multi-instance integration/load tests before changing the single-instance claim or Render scaling configuration.
