# Nexus Phase 2C — Awareness and Read Receipts

## Outcome

Phase 2C adds privacy-scoped multi-device presence, ephemeral typing, private per-member unread state, and monotonic read receipts. MongoDB remains the durable messaging source of truth. Redis stores only short-lived connection awareness and carries Socket.IO traffic between instances.

This phase does not add notifications, attachments, search, editing/deletion, durable reactions, threads, moderation, group deletion, or end-to-end encryption.

## Presence semantics and privacy

A user is online when at least one authenticated socket has a non-expired presence lease. Multiple tabs and devices are independent leases; only the first active lease emits `online: true`, and only expiration or disconnection of the final lease emits `online: false`.

Presence is disclosed only to users who currently share a direct or group chat. The server derives recipients from committed `Chat.users` membership and re-checks the shared-chat relationship immediately before each transition is emitted. Snapshots contain only currently online shared participants. Exact last-seen data is neither persisted nor exposed. The client clears its presence snapshot on disconnect, so stale data is shown as unknown rather than as a misleading online claim.

### Redis design

All keys are namespaced and bounded:

| Key | Type | Purpose | Bound |
|---|---|---|---|
| `nexus:presence:user:<userId>` | sorted set | socket IDs scored by lease expiry | active devices/tabs for one user; key TTL 90 seconds |
| `nexus:presence:socket:<socketId>` | string | socket-to-user diagnostic/reverse lease | 45-second TTL |
| `nexus:presence:expirations` | sorted set | global expiry schedule (`userId\|socketId`) | one entry per active socket; swept continuously |

The lease TTL is 45 seconds, heartbeat interval 15 seconds, and sweep interval 10 seconds. Connect, heartbeat, disconnect, and sweep mutations use Redis Lua scripts so first/last-device transitions cannot be produced by a read-modify-write race. A sweep processes at most 200 expired entries per pass. A missed disconnect or crashed backend therefore clears within the bounded lease window rather than leaving permanent presence.

Production instances require `REDIS_URL`; readiness fails when distributed coordination is unavailable. The in-memory implementation exists only for single-instance local/test operation.

## Typing contract

Client-to-server events:

- `typing:start(chatId, acknowledgement)`
- `typing:stop(chatId, acknowledgement)`

Successful acknowledgement is `{ "ok": true, "requestId": "uuid" }`. Failures use the stable socket error contract, for example:

```json
{
  "ok": false,
  "error": {
    "code": "CHAT_ACCESS_DENIED",
    "message": "You are not authorized to type in this chat",
    "requestId": "uuid"
  }
}
```

Server-to-client `typing:update` payload:

```json
{
  "chatId": "ObjectId",
  "userId": "ObjectId",
  "typing": true,
  "expiresAt": 1787657000000
}
```

`expiresAt` is `null` for a stop. Every event validates the chat ID and current membership, consumes the existing distributed socket limiter under the `typing` action, and fans out through current members' private user rooms except the sender. `SOCKET_TYPING_RATE_LIMIT` defaults to 60 events per shared `SOCKET_EVENT_WINDOW_SECONDS` window.

Typing starts expire server-side after five seconds even if a stop is lost. The client independently expires received indicators, throttles refresh starts to once per three seconds, and sends a stop after 1.5 seconds of inactivity. Send, clear, chat switch, disconnect, removal, unmount, and socket eviction clean up typing state. A reconnect with a non-empty composer re-announces typing after authentication.

## Read and unread model

`Chat.readStates` is a private, non-selected-by-default membership projection:

```text
readStates[] = {
  user: ObjectId,
  lastReadMessage?: ObjectId,
  lastReadCreatedAt?: Date
}
```

The deterministic `(createdAt, ObjectId)` pair is the read cursor. The array rejects duplicate users and is synchronized with group membership inside the same MongoDB transaction. No public chat or group-details response exposes the raw array.

### Mark-read API

`POST /api/chat/:chatId/read` accepts `{ "messageId": "ObjectId" }`. It requires the HttpOnly-cookie session, CSRF proof, strict Zod validation, current chat membership, and a message that belongs to that chat. The transaction advances only when the requested cursor is later than the stored cursor. Concurrent multi-device updates therefore converge on the greatest committed cursor and older retries return `advanced: false` instead of moving state backward.

```json
{
  "chatId": "ObjectId",
  "lastReadMessageId": "ObjectId",
  "unreadCount": 0,
  "advanced": true
}
```

The chat list calculates `unreadCount` only for the authenticated viewer, excludes their own messages, and counts messages after their cursor using the existing `{ chat: 1, createdAt: -1, _id: -1 }` message index. Raw read state and other members' unread values are never returned.

After a forward commit, `read-state:update` is emitted only to current chat members other than the reader. Direct-chat payloads identify the one partner so the sender can show `Seen`. Group payloads expose only `aggregateReadCount`; they never expose a reader roster. Receipt counts exclude the message sender.

New group members retain the Phase 2B policy of access to existing history, but their read cursor begins at the current latest-message boundary. This prevents an artificial historical unread backlog. Removed members' read entries are deleted transactionally and all later API and realtime access is denied.

## Frontend behavior

- The sidebar shows private unread badges and online dots only from a live authorized presence snapshot.
- Direct headers show `Online` only while realtime is connected and the partner is in that snapshot; otherwise they show connection state without inventing last-seen information.
- Group settings show online dots for current members only.
- The composer provides a fixed-height, polite live region for one or multiple typers without shifting the message list.
- A selected chat is marked read only after its newest loaded message is visible in a foreground/focused document. Receiving a socket notification alone never marks it read.
- The newest outgoing direct message may show `Seen`; the newest outgoing group message may show `Read by N`.
- Disconnect clears stale awareness, reconnect refreshes presence, and membership changes update or revoke relevant caches.

## Authorization boundaries

- Socket identity comes only from the verified HttpOnly access cookie and active server-side session.
- Presence recipients are derived from and re-checked against current shared membership.
- Typing, joins, message notifications, and emoji blasts validate current membership for every event.
- Read writes can affect only `req.user`; a client cannot submit another reader identity.
- Read targets must belong to the requested chat.
- Group removal evicts sockets from the chat room, removes read state, and excludes the former member from all subsequent presence, typing, unread, receipt, message, and group events.
- Private user rooms are used for final fan-out, so stale chat-room membership cannot widen disclosure.

## Migration and deployment

Startup runs `backfillChatReadStates()` after MongoDB indexes and the Phase 2B membership backfill are ready. Chats without read states receive one state per current user. Existing history is initialized as read at the latest-message boundary, deliberately avoiding fabricated unread counts and fabricated historical read behavior. The conditional update makes concurrent rolling-start migrations idempotent.

Deployment steps:

1. Back up MongoDB and confirm it is a replica set (transactions are required).
2. Provision a dedicated Redis with no eviction of active coordination keys and set `REDIS_URL` on every backend instance.
3. Set the same `SOCKET_TYPING_RATE_LIMIT` and other socket-limit values on every instance.
4. Deploy the backend and confirm the structured `chats.read_states.backfilled` count and `/ready` MongoDB/Redis status.
5. Deploy the client with exact `NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_SOCKET_URL` values.
6. Exercise two accounts on separate devices before increasing instance count.

Rollback of application code is structurally safe because legacy `users`, `memberships`, and message fields remain intact. Older code ignores `readStates`; it will not maintain new cursors while rolled back.

## Verification evidence

Verified on 2026-08-25:

| Gate | Result |
|---|---|
| Server lint / TypeScript / production build | Pass |
| Client lint / TypeScript / production build | Pass |
| Server unit suite | 46 passed |
| Client configuration/session suite | 4 passed |
| MongoDB replica-set integration | 6 passed |
| Real Redis, two-instance distributed integration | 1 passed, 0 skipped |
| Chromium direct and group browser E2E | 2 passed |
| Server production dependency audit | 0 vulnerabilities |
| Client production dependency audit | 0 vulnerabilities |

The distributed suite covers authorization-isolated presence, multi-device first/last transitions, stale-lease sweep, cross-instance typing start/stop/expiry, cross-instance read delivery, reconnects, group removal, and Redis fail-closed behavior. The browser suite covers unread badges, foreground read marking, direct Seen, group aggregate receipts, typing debounce and reconnect, online UI, messaging, pagination, and removal.

## Known limitations and deferred work

- Chat-list unread calculation currently issues one indexed count per returned chat. This is correct but should become an aggregation or materialized counter before very large chat lists.
- Presence visibility is conversation-based; block lists and user-selectable presence privacy do not exist yet.
- Presence TTLs are code constants rather than independently configurable deployment values.
- Read receipts represent server-accepted read progress, not cryptographic proof that content was perceived.
- Group receipts intentionally provide only an aggregate, with no reader roster.
- Offline push notifications, attachments, search, edits/deletes, durable reactions, threads, moderation, retention, group deletion, and E2EE remain deferred.
