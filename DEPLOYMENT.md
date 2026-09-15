# Project Nexus deployment

## Production topology

- Vercel project rooted at `client/`
- Render `nexus-api` web service rooted at `server/`, scaled to two or more instances after validation
- Render `nexus-coordination` Key Value service in the same region and private network
- MongoDB Atlas replica-set cluster
- `nexus-media-worker`, a private Cloudflare R2 bucket, and network-restricted ClamAV
- `nexus-notification-worker` with VAPID credentials and the shared Redis service

The root `render.yaml` builds with `npm run build`, starts with `npm start`, injects the Key Value private `connectionString` as `REDIS_URL`, checks `GET /ready`, and provides a 15-second graceful-shutdown window. Redis uses `noeviction`: an exhausted store fails commands instead of silently evicting active limiter state.

## Render procedure

1. Back up Atlas. Confirm the cluster supports transactions and allow Render outbound access.
2. Create or sync the repository Blueprint from `render.yaml`. Keep the API and Key Value service in one region.
3. Supply `MONGO_URI` and `CLIENT_URLS=https://<vercel-host>` when prompted. Render generates `JWT_SECRET`; do not replace it during normal deploys.
4. Confirm `REDIS_URL` resolves from `nexus-coordination.connectionString`. Do not paste or log the URL.
5. Deploy one API instance first. Require `GET /live` = 200 and `GET /ready` = 200 with `database: connected` and `redis: connected`.
6. Run registration, login, refresh, two-browser direct messaging, reconnect, pagination, emoji, and logout smoke checks.
7. In the Render service **Scaling** page, set manual instances to 2. Render may assign a reconnect to any instance; repeat the two-browser and reconnect checks.
8. Configure external monitoring against `/live` and `/ready`. Alert on readiness 503 and Redis reconnect/error events.

9. Configure a private Prometheus/OpenTelemetry Collector scrape of `/internal/metrics` with `Authorization: Bearer <METRICS_TOKEN>`. The Blueprint generates the token and enables metrics for the API; retrieve it only through Render secret management. Never put it in Vercel or client code.
10. Configure the protected GitHub `staging` environment and its dedicated smoke-account secrets, then run **Staging release smoke gate**. Configure A/B origins for separate instances when verifying Redis-backed fan-out.

Required server variables are `NODE_ENV=production`, `MONGO_URI`, `REDIS_URL`, `JWT_SECRET`, `CLIENT_URLS`, `PORT`, `TRUST_PROXY=1`, `MEDIA_ENABLED=true`, `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, and `CLAMAV_HOST`. Operational monitoring additionally uses `METRICS_ENABLED=true`, a random 32+ character `METRICS_TOKEN`, and `OTEL_SERVICE_NAME`. API and worker must share MongoDB, Redis, bucket settings, and limits. Keep the R2 bucket private, configure browser CORS only for the exact Vercel origin, and never expose storage or monitoring credentials through `NEXT_PUBLIC_*` variables. See `server/.env.example`, `docs/PHASE_3A_SECURE_MEDIA.md`, and `docs/PHASE_3C_OPERATIONS.md`.

Deploy the media worker before enabling media on API instances. Require `/ready` to show `mediaStorage: connected` and `mediaScanner: connected`; scanner status comes from a short Redis worker heartbeat. Worker or ClamAV failure therefore stops new media traffic safely. A rollback must preserve Redis and object storage so expired job leases can be recovered by the prior worker version.

Generate one VAPID pair with `npx web-push generate-vapid-keys`. Store the public key, private key, and monitored `VAPID_SUBJECT` only in Render; never expose the private key to Vercel. Configure matching values and `PUSH_ENABLED=true` on `nexus-api` and `nexus-notification-worker`, which must share MongoDB and Redis. Deploy the notification worker first and require `/ready` to show `notificationWorker: connected`. Monitor pending queue age, retry volume, invalid subscriptions, and dead-letter growth. See `docs/PHASE_3B_NOTIFICATIONS.md` for replay and privacy policy.

## Load balancer and WebSockets

Nexus explicitly uses WebSocket-only Socket.IO transport. It does not use HTTP long-polling and therefore does not require sticky sessions for the polling handshake. Render can assign every new/reconnected WebSocket to a different instance. Rooms and fan-out live in the Redis adapter; session and membership truth remains in MongoDB. The frontend rejoins the selected authorized chat after every connection and leaves obsolete rooms when selection changes.

Use `wss://` through the Render HTTPS endpoint. A custom parent domain (`app.example.com`, `api.example.com`) remains strongly preferred for reliable cross-origin cookie behavior.

## Vercel

Next.js on Vercel needs no `vercel.json`. Import the repository with Root Directory `client` and set:

- `NEXT_PUBLIC_API_URL=https://<render-host>/api`
- `NEXT_PUBLIC_SOCKET_URL=https://<render-host>`

Redeploy after changing either build-time value. Add each production/preview Vercel origin to `CLIENT_URLS` exactly, with HTTPS and no path or trailing slash.

## Rollback

1. In Render, immediately return manual scaling to one instance if cross-instance symptoms appear.
2. Roll back the API to the last known-good Phase 2A deploy from Render's Events page; do not roll back to Phase 1 while more than one instance is active.
3. Keep Redis provisioned and `REDIS_URL` unchanged during an application rollback.
4. If Redis is impaired, leave the API unready/fail-closed, restore or replace Key Value, update the service reference if necessary, and redeploy. Do not bypass Redis with memory limits in production.
5. Revalidate `/ready`, auth, cross-instance message/emoji delivery, and reconnect before restoring scale.

Database restores are not application rollbacks. Restore Atlas PITR to an isolated cluster, verify it with compatible R2 object versions, and require an approved cutover. Do not drop indexes or overwrite production during incident triage. Roll media and notification workers back independently while monitoring heartbeat and queue age. Promote the previous Vercel deployment after confirming it remains API-compatible. The complete checklist is in `docs/PHASE_3C_OPERATIONS.md`.

## Backups, smoke, and load evidence

Enable Atlas continuous backup/PITR and R2 versioning/lifecycle controls, then perform documented isolated restore drills. Redis is coordination state and never substitutes for MongoDB/R2 recovery. Use `npm run smoke:staging` only with two dedicated local/staging accounts and the explicit write confirmation. Use `ops/load/nexus.js` only outside production; its environment guard blocks accidental production execution. No performance result is claimed until a recorded staging run is completed.

## CI

GitHub Actions runs client/server lint, typecheck, unit tests, production audits, builds, MongoDB integration, browser E2E, and a dedicated real-Redis two-instance suite. The distributed test shuts down its disposable Redis service to prove safe failure and must never target persistent infrastructure.

Current Render behavior and Blueprint fields are documented by [Render Blueprints](https://render.com/docs/blueprint-spec), [Render WebSockets](https://render.com/docs/websocket), and [Render scaling](https://render.com/docs/scaling).
