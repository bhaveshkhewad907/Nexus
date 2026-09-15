# Nexus Incident Response Runbook

## Operating principles

Protect confidentiality and message durability before availability enhancements. Do not paste tokens, cookies, email addresses, message bodies, filenames, object keys, signed URLs, push subscriptions, or raw database documents into tickets or chat. Use request/correlation IDs and fixed error/outcome codes.

## Severity and first response

| Severity | Example | Initial response target |
|---|---|---|
| SEV-1 | confirmed data exposure, widespread auth bypass, destructive data loss | acknowledge in 10 minutes; incident commander immediately |
| SEV-2 | API unavailable, Mongo/Redis outage, sustained message failure, scanner bypass risk | acknowledge in 15 minutes |
| SEV-3 | worker backlog, degraded push/media, elevated latency without core outage | acknowledge in 1 hour |

1. Assign incident commander, operations lead, communications lead, and scribe.
2. Record start time, affected environment/version, first alert, and safe correlation IDs.
3. Freeze unrelated deploys. Preserve logs and provider status evidence.
4. Determine whether confidentiality, integrity, or availability is at risk.
5. Prefer reversible containment: disable the affected feature, stop a worker, or roll back a deploy. Never delete production data or queues during triage.

## API/readiness or MongoDB incident

1. Compare `/live` with `/ready`. A live/503 response means process health with a dependency failure.
2. Check `nexus_dependency_health`, 5xx codes, MongoDB Atlas status, connections, CPU/IO, and current deploy marker.
3. If correlated with a release, roll back the API. Additive records/indexes remain in place.
4. If Atlas is unavailable, stop writes through readiness/traffic controls; do not switch to an unverified copy.
5. For corruption/deletion, preserve the source, select a PITR time before the event, restore to a separate cluster, validate, and obtain approval for cutover.
6. Recovery: readiness stable, authenticated send/read works, index list matches expectation, no membership authorization regression.

## Redis incident

1. Confirm provider health, TLS/connectivity, memory, `noeviction`, and connection limits.
2. Expect readiness failure and security rate limiting to fail closed. Socket cross-instance fan-out, presence, and queues degrade.
3. Restore service/configuration. Do not treat a Redis snapshot as authoritative message or notification data.
4. Restart API/workers if clients did not reconnect. Verify adapters, worker heartbeats, queue reconciliation, and cross-instance smoke.
5. Watch oldest queue age, retries, and dead letters until backlog returns to normal.

## Media, R2, or ClamAV incident

1. If scanner integrity/availability is uncertain, stop the media worker or disable `MEDIA_ENABLED`; never mark unscanned content ready.
2. Check R2 availability, credentials, bucket policy, ClamAV signature freshness, heartbeat, queue age, and scan outcome ratios.
3. Keep existing authorized downloads separate from new upload/scan decisions when containment permits.
4. Recover scanner/storage, restart worker, and verify a harmless test document plus a standard EICAR test in isolated staging only.
5. Confirm infected/invalid files remain rejected and inaccessible. Never upload EICAR to production.

## Notification worker/provider incident

1. Core messages and realtime delivery remain authoritative; communicate push degradation separately.
2. Check heartbeat, ready/dead queue depth, oldest age, VAPID configuration, provider errors, and invalid-subscription rate.
3. Stop the notification worker if it is producing unsafe or excessive delivery. Message persistence remains available.
4. After remediation, restart and use `npm run notifications:replay-dead -- <bounded-limit>` from a trusted shell.
5. Verify membership and preference suppression still applies before reducing backlog.

## Authentication, CSRF, or abuse anomaly

1. Compare stable codes: invalid credentials, refresh reuse, CSRF missing/invalid, HTTP limits, Socket.IO limits, and authorization rejection.
2. Check for a frontend release/client retry loop before classifying as hostile traffic.
3. For suspected token/secret compromise, rotate affected secrets, revoke session families, and invalidate exposed credentials. Coordinate JWT rotation because it signs out active users.
4. Do not weaken CSRF, CORS, cookie, Redis fail-closed, or socket authorization controls to restore traffic.
5. Preserve privacy-safe aggregates and request IDs for investigation.

## Backend instance restart/resilience event

1. Drain/terminate one instance at a time and confirm remaining instances keep `/ready` healthy.
2. Watch disconnect/reconnect rate and active sockets per instance.
3. Confirm Redis-backed user-room delivery crosses instances and presence eventually converges.
4. If reconnect storms threaten capacity, pause rollout and restore the prior instance count/version.

## Backup/restore incident checklist

- Confirm incident timestamp and desired recovery point in UTC.
- Confirm Atlas backup and R2 version availability at compatible times.
- Restore to isolated destinations; production destinations are prohibited during verification.
- Verify document counts, indexes, user/chat/message referential consistency, group membership, attachment references/object availability, and notification state.
- Run read-only validation first, then dedicated smoke accounts.
- Obtain two-person approval for DNS/connection-string cutover.
- Preserve the former production cluster read-only until the recovery window closes.

## Communications and closure

Provide factual impact, start/end time, affected capabilities, containment, and next update. Do not claim message delivery, confidentiality, or recovery without evidence. After recovery, capture timeline, root cause, contributing controls, detection gap, corrective owner/date, and whether SLO/error-budget policy should block releases.
