# Nexus Load and Resilience Testing

No production throughput, concurrency, or latency benchmark is claimed. The included k6 workload is deliberately opt-in and refuses to run unless `LOAD_ENVIRONMENT` is `local` or `staging` and the dedicated-account confirmation is set.

## Prerequisites

- k6 installed on an approved load generator.
- A non-production Nexus environment with representative topology and monitoring enabled.
- Dedicated load-test users and pre-created direct/group chats. Never use real accounts or production-derived secrets/data.
- Explicit owner approval, test window, abort threshold, and a cleanup plan.

## Workload

Script: `ops/load/nexus.js`

The workload authenticates using cookie/CSRF flow, creates messages transactionally, establishes Socket.IO/Engine.IO connections, emits typing activity and persisted-message fan-out, then reconnects on later iterations. With a group `CHAT_ID`, the same path exercises group fan-out. `attachment-intent` creates bounded upload intents without uploading content. Sending messages to notification-enabled dedicated recipients adds notification queue pressure.

```bash
LOAD_ENVIRONMENT=staging \
LOAD_ALLOW_WRITES=DEDICATED_ACCOUNTS_ONLY \
TARGET_ORIGIN=https://nexus-staging.example.com \
SOCKET_ORIGIN=wss://nexus-staging.example.com \
CLIENT_ORIGIN=https://nexus-staging-client.example.com \
LOAD_ACCOUNT_EMAIL=... LOAD_ACCOUNT_PASSWORD=... \
CHAT_ID=<dedicated-chat-id> \
SCENARIO=direct-message VUS=10 DURATION=2m \
k6 run ops/load/nexus.js
```

Supported scenario selection:

| Scenario | Configuration | Evidence collected |
|---|---|---|
| Authenticated REST message creation | `SCENARIO=direct-message` | throughput, HTTP failures, persistence latency |
| Direct/group fan-out | same script with direct or group `CHAT_ID` | REST plus Socket.IO publish/authorization latency |
| Socket connect/reconnect | short `SOCKET_HOLD_MS`, multiple iterations | handshake success, reconnect/disconnect counters |
| Presence/typing | Socket path emits `typing:start` | Socket event latency and rate-limit behavior |
| Attachment intent | `SCENARIO=attachment-intent` | intent latency/rate limits/quota pressure |
| Notification pressure | direct/group recipient opted into test push | notification queue age/depth/retry outcomes |

Tune `VUS`, `DURATION`, `ITERATION_SLEEP_SECONDS`, `SOCKET_HOLD_MS`, `MAX_ERROR_RATE`, and `P95_THRESHOLD`. Start at 1 VU, establish correctness, then ramp in separate runs. The script defaults to an error-rate threshold below 5% and HTTP p95 below 1 second; these are test abort/evaluation defaults, not achieved results.

## Test progression and reporting

1. Baseline: 1 VU for 1 minute.
2. Expected load: gradual stages or separate 5/10/25 VU runs.
3. Short stress: increase until an agreed SLO or resource threshold is reached, not until uncontrolled failure.
4. Soak: expected VUs for 30–120 minutes after short tests are stable.
5. Record commit/deploy ID, topology, dataset size, configuration, test window, k6 summary/JSON, dashboard screenshots, saturation point, errors, recovery time, and cleanup.

Monitor API p95/p99, 5xx and stable codes, Mongo connections/latency, Redis memory/latency, active sockets/reconnects, queue oldest age/depth, worker heartbeat, media scan duration/outcomes, notification suppression/failure, CPU, memory, and instance restarts. Stop immediately for authorization errors, possible data leakage, sustained readiness failure, uncontrolled queue growth, scanner bypass, or impact outside the approved environment.

## Controlled resilience scenarios

Run one fault at a time in disposable/local or approved staging infrastructure. Keep a healthy control client and capture time-to-detect/time-to-recover.

### Redis loss

1. Begin low-rate message/socket traffic.
2. Stop or firewall the staging Redis instance through the provider control plane.
3. Verify readiness fails, rate limiting fails closed, cross-instance delivery degrades without unauthorized fallback, and Mongo-persisted messages remain intact where requests are accepted.
4. Restore Redis; verify adapter reconnection, worker heartbeat, pending-job reconciliation, queue recovery, and cross-instance smoke.

### Worker loss

1. Stop only the media or notification worker.
2. Verify core messaging/realtime continues; queue oldest age and heartbeat alerts fire.
3. Restart the worker and measure backlog drain. Confirm idempotency and bounded retry/dead-letter behavior.

### Scanner loss

1. Stop ClamAV while submitting isolated harmless attachment intents/uploads.
2. Verify no attachment becomes `ready`, retries are bounded, and terminal state is safe.
3. Restore ClamAV and confirm new and pending work is scanned before access.

### Backend instance restart

1. Use at least two staging API instances and low-rate Socket.IO traffic.
2. restart one instance through Render while watching reconnects and active connections.
3. Verify remaining readiness, cookie-session reconnect, Redis-backed room delivery, presence convergence, and no cross-chat event leak.

## Cleanup

Disable load-account push subscriptions, cancel unconsumed attachment intents through supported APIs, and retain only privacy-safe aggregate results. Do not bulk-delete database records with ad-hoc production commands. For disposable local environments, validate the target path/project and remove the entire isolated environment.
