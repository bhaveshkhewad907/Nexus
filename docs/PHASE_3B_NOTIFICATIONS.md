# Nexus Phase 3B — Durable In-App and Web Push Notifications

## Architecture and event flow

```mermaid
flowchart LR
  A[Committed message or governance action] --> N[(MongoDB Notification)]
  N --> I[Authorized in-app inbox]
  N --> R[(Redis scheduled/processing queue)]
  R --> W[Notification worker]
  W --> M{Current membership + preferences + active chat}
  M -->|eligible| P[Web Push provider]
  M -->|not eligible| S[Suppressed outcome]
  W --> D[(Redis dead-letter set)]
  API[Express + Socket.IO] -->|notification:new metadata only| UI[Bell and inbox]
```

MongoDB is notification truth; Redis is delivery coordination, never message truth. Message notifications are inserted in the same MongoDB transaction as the message and `latestMessage`. Queue publication happens only after commit. Governance records are idempotently created after their source transaction; failure is logged without changing the committed group action. Socket.IO emits only a refresh signal to private user rooms.

## Durable domain and retention

Each record contains recipient, category, actor/chat references, optional internal source-message reference, a recipient-scoped unique event key, read timestamp, delivery outcome, and expiry. API serialization removes event keys, message references, delivery internals, and expiry. Indexes support recipient/time pagination, unread counts, recovery, idempotency, and TTL cleanup.

Default retention is 90 days (`NOTIFICATION_RETENTION_DAYS`). MongoDB TTL cleanup is asynchronous. Push subscriptions with provider expiry dates also use TTL cleanup. During reconciliation the worker prunes Redis dead-letter entries older than the same retention window; operators can replay them before that point.

## Privacy and authorization

- Push payloads are fixed to `Nexus` / `New message in Nexus` plus notification and chat identifiers. Message bodies, attachment names, URLs, actors, group names, emails, and storage data are excluded.
- Inbox, unread, read, navigation, creation, and every push attempt re-check current `Chat.users` membership.
- Removal/leave suppresses pending delivery. Already cached inbox navigation fails safely after revocation.
- A Redis lease tracks sockets currently joined to a conversation. A recipient active in that chat is suppressed from web push.
- Subscription endpoint/key material is selected only inside the worker, never returned by APIs, and never logged. Endpoint ownership is enforced by a SHA-256 digest unique index.
- Browser permission is requested only by the explicit **Enable browser push** control.

## Product defaults

| Preference | Default |
|---|---|
| In-app direct messages | Enabled |
| In-app group messages | Enabled |
| Group governance | In-app only |
| Browser push globally | Disabled until opt-in |
| Direct-message push preference | Enabled |
| Group-message push preference | Disabled |

## Queue, retry, and dead letters

The Redis queue uses scheduled, leased-processing, and dead-letter sorted sets. Claims are atomic. Expired worker leases are requeued. Provider/network failures use bounded exponential retries; `404`/`410` removes the invalid device subscription immediately and records a non-retryable suppressed outcome when no valid devices remain. Terminal failures update the notification to `dead` and enter the Redis dead-letter set. The worker also reconciles MongoDB `pending` records, covering a process crash between commit and initial enqueue.

Worker failures never roll back messages, realtime fan-out, read state, or attachments. Safe logs contain notification IDs, attempt counts, and outcome codes only. After correcting the provider/configuration, deploy the current server build and run `npm run notifications:replay-dead -- 100` from a trusted Render shell or one-off job. The bounded command moves at most that many entries back to the ready queue; do not edit Redis keys manually. Replays remain membership- and preference-checked, and the worker automatically prunes dead entries older than the retention window.

## VAPID and deployment configuration

Generate one VAPID key pair in an offline/admin environment:

```bash
npx web-push generate-vapid-keys
```

Store `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and a monitored `VAPID_SUBJECT=mailto:...` as Render secrets on both API and notification worker. Never use `NEXT_PUBLIC_*` for the private key. The authenticated preference API returns only the public key. Set `PUSH_ENABLED=true` only after the worker uses the same MongoDB, TLS Redis, keys, and retention/retry configuration as the API.

Render deploys `nexus-notification-worker` with `npm run start:notification-worker`. `/ready` reports its Redis heartbeat when push is enabled. Roll out with one API instance, verify worker health and a two-browser opt-in journey, then restore horizontal scale.

Vercel remains zero-config. The static `/sw.js` must be served from the site root and production must use HTTPS. Existing `NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_SOCKET_URL` are unchanged.

## Browser permission UX

The settings dialog explains permission before the user acts. `default` permits the explicit prompt; `granted` permits subscription; `denied` shows instructions to restore permission in browser site settings. Unsupported browsers and deployments with push disabled keep the durable inbox working and clearly state that browser push is unavailable.

## Local development and tests

```powershell
docker compose up -d mongo mongo-init redis
cd server
npx web-push generate-vapid-keys
# Put the generated values in server/.env, set PUSH_ENABLED=true
npm run dev
npm run dev:notification-worker

$env:TEST_NOTIFICATIONS="1"
$env:TEST_REDIS_URL="redis://127.0.0.1:6379/14"
npm run test:notifications
cd ../client
node e2e/run-e2e.mjs e2e/notifications.spec.ts
```

Tests use a disposable MongoDB replica set and dedicated Redis database. The push provider boundary is mocked; request payloads and `404`/`410`/retry behavior are exercised without contacting a real browser-push service.

## Production rollout and monitoring

1. Back up Atlas and deploy notification indexes.
2. Provision the shared no-eviction TLS Redis and retain the existing private topology.
3. Configure matching VAPID and notification values on API and worker.
4. Deploy the worker, then enable push on the API and require `/ready` 200.
5. Verify opt-in, direct default, group opt-in, denial recovery, invalid-subscription cleanup, and revocation.
6. Alert on worker heartbeat loss, queue age/depth, repeated provider retries, dead-letter growth, subscription invalidation spikes, and API readiness.
7. Keep message persistence/realtime SLOs independent from notification delivery metrics.

## Deferred and limitations

Email notification delivery and email preferences are explicitly deferred. Also deferred: notification digests, OS-native apps, message editing/deletion, search, threads, moderation, and E2EE. Push availability depends on browser/OS policies, service-worker support, HTTPS, and the external push provider. A provider-accepted request is delivery acceptance, not proof the user saw it.
