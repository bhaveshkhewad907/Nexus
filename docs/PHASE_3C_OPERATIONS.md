# Nexus Phase 3C — Operations and Release Safety

All objectives below are **initial targets**, not measured production achievements. Nexus has no production SLO history or validated scale result yet.

## Telemetry architecture

```mermaid
flowchart LR
  Browser -->|X-Request-ID + cookie session| API
  API -->|structured JSON logs| Logs[Render log drain]
  API -->|Bearer-protected Prometheus text| Collector[OpenTelemetry Collector / Prometheus]
  API --> Mongo[(MongoDB Atlas)]
  API --> Redis[(Redis)]
  API -->|correlationId| Attachment[(Attachment)]
  API -->|correlationId| Notification[(Notification)]
  Redis --> MediaWorker[Media worker]
  Redis --> PushWorker[Notification worker]
  MediaWorker -->|safe outcome logs| Logs
  PushWorker -->|safe outcome logs| Logs
  Collector --> Dashboard[Vendor-neutral dashboards and alerts]
```

The API accepts only syntactically safe `X-Request-ID` values or generates a UUID. It also validates or creates W3C `traceparent` trace context and returns a fresh server span ID. The request ID is stored as a non-public `correlationId` on attachment and notification work. Worker logs include the correlation ID, internal record ID, attempt count, and fixed outcome—not request bodies or user data. Prometheus exposition is compatible with a Prometheus receiver in the OpenTelemetry Collector; full OTLP span export is not enabled in this phase.

### Privacy boundary

Telemetry must never contain message text, filenames, email addresses, user IDs, tokens, cookies, signed URLs, object keys, push endpoints/keys, checksums, MIME metadata, or arbitrary query/header values. HTTP paths normalize Mongo IDs, UUIDs, and numeric IDs. Metric labels use bounded enums and stable error codes. Collector and log-drain access is operationally privileged.

## Metrics and logs

`METRICS_ENABLED=false` is the safe default. When enabled, `GET /internal/metrics` returns 404 unless `Authorization: Bearer <METRICS_TOKEN>` matches a 32+ character secret. Do not expose that secret to browsers. Prefer a private collector or Render egress-restricted scraper; rotate the token after staff/access changes.

| Signal | Source | Primary use |
|---|---|---|
| `nexus_http_requests_total` | API | request rate, status ratio |
| `nexus_http_request_duration_ms` | API | p50/p95/p99 latency |
| `nexus_http_errors_total` | API | stable error-code anomalies |
| `nexus_socket_connections_total` / `nexus_socket_disconnections_total` | API | connection and reconnect health |
| `nexus_socket_active_connections` | API instance | capacity and leak detection |
| `nexus_socket_event_duration_ms` | API | room/message/typing event latency |
| `nexus_socket_authorization_failures_total` | API | revoked/invalid access attempts |
| `nexus_rate_limit_rejections_total` | API | abuse and limiter availability |
| `nexus_dependency_health` | readiness | MongoDB, Redis, R2, ClamAV, worker health |
| `nexus_queue_depth` / `nexus_queue_oldest_ready_age_ms` | Redis queue | backlog and worker stalls |
| `nexus_queue_retries_total` / `nexus_queue_dead_letters_total` | workers | provider/scanner instability |
| `nexus_attachment_lifecycle_total` | media worker | ready/rejected/failed outcomes |
| `nexus_notification_delivery_total` | push worker | delivered/suppressed/dead outcomes |
| `nexus_session_events_total` / `nexus_csrf_rejections_total` | auth boundary | session attacks and client defects |

Worker outcome counters are also emitted as privacy-safe structured events. Queue depth/age and worker heartbeat are read from shared Redis by the API, so the protected endpoint remains useful across separate worker processes.

## Initial SLO targets and alert recommendations

Use a rolling 30-day SLO window and shorter alert windows. Exclude `/live`, `/ready`, and authenticated metrics scraping from user-request latency.

| Indicator | Initial target | Suggested alert | Response |
|---|---|---|---|
| API successful availability | 99.9% of eligible requests are non-5xx | burn rate >14.4× for 5m or >6× for 1h | inspect deploy, Mongo/Redis, roll back if correlated |
| API latency | p95 <500ms, p99 <1.5s | p95 >750ms for 10m or p99 >2.5s for 10m | identify route/dependency saturation |
| Readiness | 99.95% ready checks | 2 consecutive failures or >1% over 5m | stop rollout; inspect dependency fields |
| Socket connection success | ≥99.5% excluding deliberate auth rejects | failure ratio >2% for 5m | inspect CORS, Redis adapter, auth, deployment |
| Unexpected reconnect rate | <5% of successful connections per 10m | >10% for 10m | inspect instance churn/network/ping timeouts |
| Redis/Mongo health | connected whenever feature enabled | any unavailable for 2 checks | page on-call; fail closed where security depends on Redis |
| Media/notification heartbeat | refreshed within 30s | missing >30s | restart worker; verify Redis and provider/scanner |
| Queue oldest age | media <60s; notifications <30s | 2× target for 5m | scale/restart worker and inspect downstream |
| Dead letters | zero steady-state growth | increase ≥1 or nonzero >15m | inspect safe outcome codes; remediate then replay |
| Attachment scan failures | <1% excluding malicious rejections | >2% over 15m with ≥20 scans | inspect ClamAV/R2; pause attachment rollout |
| Notification terminal failures | <2% of eligible attempts | >5% over 15m with ≥50 attempts | inspect VAPID/provider/subscription invalidation |
| Auth/CSRF/rate-limit anomalies | baseline-dependent | 3× 7-day same-hour baseline | investigate client regression or abuse; do not auto-block solely from alert |

Suppression is expected for preferences, active conversations, revoked membership, and absent subscriptions. Dashboard it separately from provider failures.

## Dashboard layout

1. Golden signals: request rate, error ratio, p95/p99, active sockets.
2. Dependencies: readiness plus MongoDB, Redis, R2, ClamAV, and worker heartbeat.
3. Queues: ready/processing/dead depth, oldest age, retries, processing failures.
4. Security: refresh reuse/revocation, CSRF rejects, HTTP/socket rate limiting, socket authorization rejects.
5. Media and notifications: lifecycle and delivery outcomes separated into expected suppression, invalid input, retryable, terminal.
6. Release comparison: current deploy marker against previous version for errors and latency.

## Staging smoke gate

The smoke command requires two dedicated accounts and refuses any environment except `local` or `staging`. It checks `/live`, `/ready`, CSRF/session login, direct-chat creation, transactional message persistence, authenticated Socket.IO, and recipient fan-out. Configure A/B URLs to different instances to exercise Redis-backed cross-instance delivery.

```bash
cd server
SMOKE_ENVIRONMENT=staging \
SMOKE_ALLOW_WRITES=DEDICATED_ACCOUNTS_ONLY \
SMOKE_API_ORIGIN_A=https://staging-a.example.com \
SMOKE_API_ORIGIN_B=https://staging-b.example.com \
SMOKE_ACCOUNT_A_EMAIL=... SMOKE_ACCOUNT_A_PASSWORD=... \
SMOKE_ACCOUNT_B_EMAIL=... SMOKE_ACCOUNT_B_PASSWORD=... \
npm run smoke:staging
```

The manual `Staging release smoke gate` GitHub workflow uses the protected `staging` environment and repository secrets. Require reviewer approval before granting it deployment credentials.

## Release and rollback checklist

### Before deployment

- CI, dependency audits, production builds, integration tests, and browser tests pass.
- Atlas backup/PITR is healthy and the most recent restore drill is within policy.
- R2 versioning/lifecycle policy is verified; Redis `noeviction` remains configured.
- New indexes were tested against staging-sized data. Record the previous Render deploy IDs and Vercel deployment.
- Confirm worker and API environment variables refer to the same MongoDB, Redis, storage, VAPID, and retention configuration.

### Deploy

1. Deploy workers while old API remains compatible.
2. Deploy API; require `/ready` and dependency health.
3. Deploy frontend only after its API contract is live.
4. Run the staging smoke gate, then canary/limited production release.
5. Watch golden signals, queue age, heartbeats, security counters, and lifecycle outcomes for at least one normal traffic interval.

### Rollback

- **API:** select the previous Render deploy; ensure old code understands current additive schemas. Do not roll back secrets automatically.
- **Workers:** roll back media/notification workers independently. Messages remain durable while workers are stopped; watch queue age.
- **Frontend:** promote the prior Vercel deployment, then validate login and chat against the current API.
- **Indexes/schema:** treat current changes as additive. Do not drop indexes during incident response. For a harmful new index, disable the new code first, take/verify a backup, then remove only through an approved maintenance plan.
- **Redis:** restore the previous configuration, not historical queue data. MongoDB remains the durable source; workers reconcile pending records.
- **Database data:** never perform an in-place destructive restore as rollback. Restore Atlas to a separate cluster/time, validate, then use an approved cutover plan.

## Backup and recovery

### MongoDB Atlas

- Enable continuous cloud backup and point-in-time recovery for the production cluster.
- Define retention based on business/legal needs; a starting proposal is 7 daily, 4 weekly, and 3 monthly recovery points plus PITR.
- Alert on backup failure. Quarterly, restore into an isolated project/cluster and verify counts, indexes, chat membership, messages, attachment references, notification records, and application login/read-only journeys.
- Encrypt backups and restrict restore privileges through MFA and least privilege.

### R2/object storage

- Enable object versioning where available and require a private bucket.
- Use lifecycle rules that preserve versions long enough to cover the database recovery window while expiring abandoned multipart uploads.
- A database restore and object restore must use a compatible timestamp. Validate referenced objects without logging names, signed URLs, or object keys.

### Redis

Redis contains coordination, rate-limit, presence, active-chat leases, and queue state. It is not the durable truth for messages, attachments, or notifications. `noeviction` is required; persistence improves restart recovery but does not replace MongoDB backups. After Redis loss, restart Redis, restart workers, confirm heartbeats, let MongoDB reconciliation repopulate pending work, and monitor queue age/dead letters.

### Safe local restore drill

Use only disposable infrastructure and a redacted/non-production dump:

1. `docker compose up -d mongo mongo-init minio minio-init redis clamav`.
2. Create a uniquely named database such as `nexus_restore_verify_<timestamp>`.
3. Run `mongorestore --uri mongodb://localhost:27017/<unique-name>?replicaSet=rs0 --drop <dump-directory>` only after verifying the database name begins with `nexus_restore_verify_`.
4. Mirror an isolated R2 export into the local `nexus-private` MinIO bucket; never point restore tooling at production credentials.
5. Start API/workers using the disposable database and MinIO values. Verify indexes, representative direct/group history, membership revocation, attachment readiness/download authorization, and pending notification reconciliation.
6. Record duration, recovery point, missing objects, validation evidence, and operator. Destroy only the verified disposable database/volumes.

See [INCIDENT_RESPONSE_RUNBOOK.md](./INCIDENT_RESPONSE_RUNBOOK.md) and [LOAD_TESTING.md](./LOAD_TESTING.md).
