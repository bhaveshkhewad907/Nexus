# Nexus local development

This workflow runs Nexus entirely against local Docker services. It does not use Render, Vercel, Atlas, managed Redis, R2, production VAPID keys, or production monitoring credentials.

## Prerequisites

- Node.js 22 and npm
- Docker Desktop with Linux containers enabled
- PowerShell 7 or another terminal capable of running the equivalent commands
- Ports 3000, 5000, 6379, 9000, 9001, 27017, and 3310 available

The repository contains two applications, not a root npm workspace. Install and run `server/` and `client/` independently.

## First-time setup

From the repository root:

```powershell
cd server
npm ci
npm run setup:local
cd ../client
npm ci
cd ..
docker compose up -d
docker compose ps
```

`setup:local` creates ignored `server/.env` and `client/.env.local` files. It generates a local-only JWT secret and VAPID key pair without printing them. It configures localhost origins, the MongoDB replica set, Redis, MinIO, ClamAV, both workers, non-secure localhost cookies, and disabled metrics.

If either local environment file already exists, the command stops rather than overwriting it. After confirming that no needed local configuration will be lost, replace both files with isolated development values using:

```powershell
cd server
npm run setup:local:replace
```

Never copy production credentials into these files. Both files and generated key material are ignored by Git.

`docker compose up -d` is idempotent. `mongo-init` initializes `rs0` only when needed and waits until it is writable. `minio-init` creates the private bucket only when missing. Named volumes preserve local MongoDB, Redis, MinIO, and ClamAV data between ordinary stops.

## Start the application

Use four terminal windows after Docker reports the dependencies healthy.

Terminal 1 — API:

```powershell
cd server
npm run dev
```

Terminal 2 — media scanner worker:

```powershell
cd server
npm run dev:media-worker
```

Terminal 3 — notification worker:

```powershell
cd server
npm run dev:notification-worker
```

Terminal 4 — Next.js client:

```powershell
cd client
npm run dev
```

Open:

- Nexus: <http://localhost:3000>
- API liveness: <http://localhost:5000/live>
- API readiness: <http://localhost:5000/ready>
- MinIO API: <http://localhost:9000>
- MinIO console: <http://localhost:9001>
- MongoDB: `127.0.0.1:27017`, replica set `rs0`
- Redis: `127.0.0.1:6379`
- ClamAV: `127.0.0.1:3310`

## Expected readiness behavior

`/live` returns HTTP 200 once the API process is listening. `/ready` is intentionally stricter:

- MongoDB and Redis must be connected.
- With local media enabled, MinIO must be reachable and the media-worker heartbeat must be current.
- With local push enabled, the notification-worker heartbeat must be current.
- Readiness can return HTTP 503 for up to roughly 10 seconds while workers start or refresh their heartbeat. This is expected; do not bypass the checks.

If media is not needed, set `MEDIA_ENABLED=false` locally and do not start the media worker. Attachment endpoints then remain unavailable by design. If browser push is not needed, set `PUSH_ENABLED=false` and do not start the notification worker; the durable in-app notification inbox remains available. Metrics remain disabled locally unless a private scraper and a fresh token are explicitly configured.

## Local verification

```powershell
Invoke-RestMethod http://localhost:5000/live
Invoke-RestMethod http://localhost:5000/ready
Invoke-WebRequest http://localhost:3000 -UseBasicParsing
```

Register two development-only accounts in the browser. Confirm login survives a page refresh, a direct chat can be created, and a message appears in the second browser session without refreshing. The browser uses cookie credentials and CSRF bootstrap; no token should appear in local storage.

For automated checks:

```powershell
cd server
npm run lint
npm run typecheck
npm run build
npm run test:unit
cd ../client
npm run lint
npm run typecheck
npm run test
npm run build
```

## Stop safely

Stop the four foreground npm processes with `Ctrl+C`, then:

```powershell
docker compose stop
```

`docker compose down` removes containers and the local bridge network but retains named volumes. Do not use `docker compose down -v` unless you deliberately intend to destroy all local Nexus data.

## Troubleshooting

### Origin or CORS rejection

Keep `CLIENT_URLS=http://localhost:3000`, `NEXT_PUBLIC_API_URL=http://localhost:5000/api`, and `NEXT_PUBLIC_SOCKET_URL=http://localhost:5000`. Do not mix `localhost` and `127.0.0.1` for the browser origin because cookies and CORS use exact origins. Restart Next.js after changing any `NEXT_PUBLIC_*` value.

### Cookies or CSRF fail on localhost

Confirm `NODE_ENV=development` and `TRUST_PROXY=0`. Development cookies are `SameSite=Lax` and not `Secure`, which is correct for same-site localhost HTTP. Clear old Nexus cookies if switching between localhost and another hostname. Never apply these cookie settings to production.

### MongoDB replica set is unavailable

Run `docker compose ps -a` and inspect `docker compose logs mongo mongo-init`. The init container must exit successfully. Re-running `docker compose up -d mongo mongo-init` is safe and does not delete data. The local URI must include `replicaSet=rs0`; transactions will fail against standalone MongoDB.

### Redis is unavailable

Run `docker compose logs redis` and `docker compose exec redis redis-cli ping`. Nexus intentionally fails startup/readiness where distributed authorization, limiting, presence, or queues require Redis. Do not switch to an in-memory substitute to hide an outage.

### MinIO bucket or credentials fail

Run `docker compose logs minio minio-init`. The init container creates the private `nexus-private` bucket idempotently. The server environment and Compose development credentials must match. Never make the bucket public.

### ClamAV is unavailable

The first signature download can take several minutes. Check `docker compose ps` and `docker compose logs clamav`. Until ClamAV and the media worker are healthy, attachment readiness remains unavailable and uploads fail closed; messaging without attachments remains intact.

### Worker heartbeat is missing

Start the matching worker and wait for the API's next health refresh. Verify that the API and workers loaded the same `server/.env` and therefore share MongoDB, Redis, storage, and VAPID configuration. A worker process started outside `server/` may not locate that file.

## Production mapping

Local values are intentionally disposable. During a later deployment, map them as follows without changing the local files:

| Local dependency/value | Production replacement |
|---|---|
| Next.js localhost client | Vercel HTTPS origin |
| Local API/socket URL | Render API HTTPS/WSS origin |
| Local MongoDB replica set | MongoDB Atlas replica set URI and backup policy |
| Local Redis | Private managed TLS Redis with `noeviction` |
| MinIO endpoint/bucket | Private Cloudflare R2 endpoint and bucket |
| Local ClamAV container | Reachable production scanner service |
| Generated local VAPID keys | One protected production VAPID key pair and monitored subject |
| Generated local JWT secret | Strong provider-managed secret shared only where required |
| `TRUST_PROXY=0` | Exact Render proxy trust setting |
| Disabled local metrics | Protected collector token, log drain, dashboards, and alerts |

Production values belong in provider secret stores and Vercel/Render configuration, never in committed files or copied local `.env` files. Follow [DEPLOYMENT.md](../DEPLOYMENT.md) and the Phase 3 operations documents for rollout and recovery controls.
