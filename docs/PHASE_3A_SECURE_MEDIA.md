# Nexus Phase 3A — Secure Media and File Attachments

## Outcome

Phase 3A adds private JPEG, PNG, WebP, and PDF attachments without proxying file bytes through Express. The API remains the authorization and lifecycle authority; MongoDB remains durable truth; Redis coordinates scanning work; S3-compatible storage holds opaque objects; and ClamAV makes the final clean/rejected decision. Attachments are not end-to-end encrypted.

## Trust boundaries and data flow

```mermaid
flowchart LR
  B[Authenticated browser] -->|intent / complete / status / download| A[Express API]
  B -->|presigned PUT / GET| S[(Private S3-compatible storage)]
  A -->|attachment records, membership, transactions| M[(MongoDB replica set)]
  A -->|scheduled scan jobs| R[(Redis)]
  W[Media worker] -->|claim, lease, retry| R
  W -->|private object stream / delete| S
  W -->|ClamAV INSTREAM| C[ClamAV]
  W -->|conditional lifecycle updates| M
```

1. An authenticated chat member submits file name, MIME type, byte size, SHA-256 digest, chat ID, and a client-generated idempotency ID.
2. The API validates the allowlist and limits, verifies live chat membership, reserves user/chat pending-byte quota transactionally, creates an `Attachment`, and returns a five-minute presigned PUT URL.
3. The browser uploads directly to the private bucket using the exact signed content type, length, checksum, and opaque intent metadata.
4. Completion is idempotent. The API performs `HEAD` and compares storage facts with its record before enqueuing the attachment.
5. A separate Redis-backed worker streams the object from storage to ClamAV, computes its checksum and size again, and identifies file type from magic bytes. It fails closed.
6. Only `ready` records owned by the sender, bound to the same chat, and not previously consumed may be included in a message. Consumption, message creation, latest-message update, and quota release share one MongoDB transaction.
7. A current chat member receives a 60-second presigned GET URL. Unconsumed files remain uploader-only. Removing a member immediately blocks future URL issuance; an already issued URL remains usable only until its short expiry.

The API never accepts a client-selected storage key, scan result, verified MIME type, or completion assertion. Object keys and provider credentials never appear in message payloads or logs.

## Lifecycle and recovery

`initiated → uploaded → scanning → ready | rejected | failed`

Active, unconsumed records can become `expired`; a user may make an unused record `cancelled`. Scanner outages retry with exponential delay up to `MEDIA_SCAN_MAX_ATTEMPTS`; exhausted scans become `failed`, are deleted, and release quota. Infected, mismatched, unknown, oversized, and checksum-invalid objects are rejected and deleted.

The Redis queue uses scheduled and processing sorted sets with leases. A crashed worker's lease is requeued. Cleanup expires abandoned records and re-enqueues stranded uploaded/scanning records. Transitions are idempotent or conditional.

## API and limits

All routes require the existing HttpOnly session and CSRF protection on mutations.

| Route | Purpose |
|---|---|
| `POST /api/media/intents` | Validate, reserve quota, and issue a presigned upload |
| `POST /api/media/:attachmentId/complete` | Verify stored object and enqueue scanning |
| `GET /api/media/:attachmentId` | Return safe lifecycle metadata |
| `GET /api/media/:attachmentId/download` | Authorize and issue a short download URL |
| `DELETE /api/media/:attachmentId` | Cancel/delete an uploader-owned unused attachment |

Intent and completion routes have independent distributed limits in addition to the global API limit. Defaults are 10 MB per file, four files and 20 MB per message, 50 MB pending per user, and 200 MB pending per chat. Server configuration is authoritative.

## Storage, scanner, and readiness

Local development uses private MinIO and ClamAV from `compose.yaml`. Production uses a private Cloudflare R2 bucket and network-restricted ClamAV. R2 CORS must allow the exact frontend origin, `PUT`/`GET`, and the `Content-Type` request header. The checksum and opaque intent metadata are bound into the presigned request by the storage SDK. Public bucket access must remain disabled.

### Cloudflare R2 and Render deployment

1. Create a dedicated private R2 bucket. Do not enable an `r2.dev` public URL or custom public domain.
2. Create an R2 API token scoped only to object read/write for that bucket. Put the access key and secret only in Render secret environment variables.
3. Configure bucket CORS with the deployed frontend origin (no wildcard), methods `PUT` and `GET`, and allowed header `Content-Type`. Keep the local MinIO CORS origin separate.
4. Set both the API service and worker to the same `S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com`, `S3_REGION=auto`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, and `S3_SECRET_ACCESS_KEY`. Set `S3_FORCE_PATH_STYLE=false` for R2.
5. Provision a TLS Redis service and set the same `REDIS_URL` on the API and worker. Provision a network-private ClamAV service reachable only by the worker, then set `CLAMAV_HOST` and `CLAMAV_PORT` on the worker.
6. Deploy the API and media worker from `render.yaml`. Keep `MEDIA_ENABLED=false` until MongoDB, Redis, R2, and ClamAV health checks succeed; then enable it on both services and confirm `/ready` is 200.
7. Apply a bucket lifecycle rule for unfinished/orphan objects as a secondary safety net. Retention of consumed attachments is a product decision; do not expire them until the application has a matching message-retention policy.

```bash
docker compose up -d mongo mongo-init redis minio minio-init clamav
cd server
npm run dev
npm run dev:media-worker
```

Set `MEDIA_ENABLED=true` only after all dependencies are reachable. `/ready` reports storage and scanner-worker status and returns 503 when either required media dependency is unavailable. `/live` remains available for diagnosis.

Logs use attachment IDs, state/outcome codes, byte counts, and attempt counts. They exclude file names, bucket/key values, signed URLs, content, credentials, cookies, and checksums. Alert on readiness failure, repeated worker polling failures, scan exhaustion, quota spikes, and cleanup errors.

Operational costs are driven primarily by stored bytes, R2 operations/egress policy, Redis, the always-on media worker, and ClamAV memory/CPU. The scanner is the largest new compute dependency and must be capacity-tested before increasing file-size or concurrency limits.

## Verification

`npm run test:media` is gated by `TEST_MEDIA=1` and uses a real MongoDB replica set, Redis, MinIO, and ClamAV. It covers clean upload/scan/message/download, direct and group authorization, revocation, cross-chat reuse, idempotent completion, validation and quota failures, expiry/cleanup, EICAR rejection, and scanner-outage fail-closed retries. The presigning test asserts the configured 60-second expiry contract; it does not sleep through a live 60-second URL expiration. Never point test variables at shared or production infrastructure.

The Chromium media flow covers PNG and PDF upload, visible scanning, attachment-only send, recipient download, outsider denial, and invalid-file retry. The composer also implements selection/drop, type and size feedback, hashing, direct-upload progress, removal, send gating, and safe image/PDF actions. Existing direct/group messaging and realtime awareness continue through the same durable message path; the existing two-instance suite remains the distributed-fanout proof.

## Deliberately excluded

Thumbnails/transcoding, resumable multipart uploads, push notifications, message edit/delete, attachment search, and end-to-end encryption are future work and are not claimed here.
