# Nexus Phase 2B — Group Conversations and Membership Governance

## Outcome

Phase 2B adds a complete group-conversation workflow without weakening the Phase 1 session/CSRF/message guarantees or the Phase 2A Redis topology. Users can create groups, receive them in realtime, inspect membership, rename, add/remove members, promote/demote administrators, transfer ownership, and leave according to server-enforced roles.

Presence, typing, delivery/read receipts, attachments, message edits/deletes, durable reactions, threads, search, moderation, group deletion, and E2EE remain outside this phase.

## Domain model

`Chat.users` remains the indexed membership projection used by chat lists and message/socket authorization. Group chats additionally store explicit `memberships` entries:

```text
memberships[] = { user: ObjectId, role: owner|admin|member, joinedAt: Date }
```

The schema rejects duplicate users and requires exactly one owner. Every controller transaction synchronizes `users`, `memberships`, and the legacy `groupAdmin` owner projection. Direct chats remain unchanged. `GroupAuditEvent` stores immutable actor/action/target/role-transition records with `{ chat: 1, createdAt: -1 }` for future moderation tooling; audit records are not exposed by the public API.

The existing `{ users: 1, updatedAt: -1 }` index remains the single membership/list index. A second multikey index on `memberships.user` is deliberately avoided because authorization uses the synchronized `users` projection.

## Role matrix

| Action | Owner | Admin | Member |
|---|---:|---:|---:|
| View details/history and send | Yes | Yes | Yes |
| Rename or add members | Yes | Yes | No |
| Remove ordinary member | Yes | Yes | No |
| Remove/alter admin | Yes | No | No |
| Alter/remove owner | Transfer only | No | No |
| Promote/demote admin | Yes | No | No |
| Transfer ownership | Yes | No | No |
| Leave | After transfer | Yes | Yes |

The backend is authoritative. UI controls are derived from a fresh group-details query and a stale client cannot bypass controller checks.

## REST contracts

All routes require the HttpOnly-cookie session and existing CSRF proof for state changes. Inputs use strict Zod schemas and errors retain the standard `{ error: { code, message, requestId, details? } }` contract.

| Method and route | Purpose |
|---|---|
| `POST /api/chat/group` | Create a named group; creator becomes owner |
| `GET /api/chat/group/:groupId` | Fetch authorized group membership/details |
| `PATCH /api/chat/group/:groupId` | Rename |
| `POST /api/chat/group/:groupId/members` | Add one or more existing users |
| `DELETE /api/chat/group/:groupId/members/:userId` | Remove a permitted member |
| `POST /api/chat/group/:groupId/leave` | Leave; owner receives `409` until transfer |
| `POST /api/chat/group/:groupId/ownership` | Transfer to an existing member |
| `PATCH /api/chat/group/:groupId/members/:userId/role` | Set `admin` or `member` |

Group size is configured by `GROUP_MAX_MEMBERS` (default 100, validated range 2–500). Creation requires the creator plus at least one distinct existing user. Duplicate creation/member inputs are rejected; retrying add/remove/role/transfer operations converges on the requested state without duplicate membership.

Chat-list responses intentionally omit membership roles and audit history. Authorized group details contain member names, email addresses, pictures, roles, and join times because those fields are required by the settings UI.

## Realtime contracts

REST commits are the source of truth. After commit, the server emits through Redis-backed private user rooms:

- `group changed`: `{ type, chatId, chat }` for current/added members. Types include `created`, `renamed`, `members_added`, `member_removed`, `member_left`, `role_changed`, and `ownership_transferred`.
- `group removed`: `{ type, chatId }` for removed/departed users.

On removal/leave, Socket.IO `socketsLeave` evicts every socket in `user:<id>` from `chat:<id>` across adapter instances. Message and emoji fan-out uses the committed `Chat.users` projection and private user rooms, preventing a stale room from receiving an event during eviction. Every join, message notification, and emoji blast still re-checks database membership.

The client inserts/updates the group in the `chats` cache for `group changed`. `group removed` removes chat, group-details, and message caches and closes the selected conversation. Newly added users therefore see the group without a manual refresh and can fetch history.

## History and lifecycle policy

New members may read the group’s existing message history. This is deliberate and visible in the API authorization model: current membership grants access to all retained messages. Removed or departed users immediately lose history, send, join, notification, and emoji access.

No group deletion endpoint exists. Deletion, retention, legal hold, ownerless-group handling, and moderation need a separate product/policy decision before implementation.

## Migration and deployment

Startup runs `backfillLegacyGroupMemberships()` after connecting and creating indexes. For each legacy group without memberships it:

1. uses `groupAdmin` as owner when that user is still in `users`, otherwise the first existing member;
2. assigns every other user `member`;
3. writes only when memberships are still absent, making concurrent instance startup safe.

No historical audit events are fabricated for activity that predates the migration. Back up MongoDB before the first production rollout, deploy while MongoDB is a replica set, and confirm the `groups.memberships.backfilled` structured log count. Set `GROUP_MAX_MEMBERS` consistently on every backend instance. Rolling back application code after backfill is safe because `users` and `groupAdmin` remain synchronized.

## Verification evidence

Run from the relevant application directory:

```bash
npm run lint
npm run typecheck
npm test
npm run test:integration
npm run build

# server, with disposable real Redis
TEST_REDIS_URL=redis://127.0.0.1:6379 npm run test:distributed

# client
npm run test:e2e
```

Phase 2B coverage proves schema invariants, role boundaries, add/remove, ownership transfer, owner leave prevention, ordinary leave, immediate REST/socket denial, two-instance Redis notifications/eviction, and the browser create/message/promote/remove/transfer/leave journey. CI is located at `.github/workflows/ci.yml` and runs the replica-set, browser, and real-Redis jobs.

## Deferred decisions

- Group deletion, retention, moderation, reporting, bans, and ownership recovery
- Presence and typing
- Delivery/read receipts
- Attachments and notifications
- Message edits/deletes, durable reactions, threads, and search
- End-to-end encryption
