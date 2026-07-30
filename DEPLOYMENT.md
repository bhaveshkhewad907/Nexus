# Project Nexus Deployment

## Backend on Render

The root [`render.yaml`](./render.yaml) defines the `server/` package as a
Node.js web service. Render runs `npm run build`, starts the compiled server
with `npm start`, monitors `GET /health`, and allows up to 15 seconds for the
existing graceful-shutdown handler.

When creating the Blueprint, provide:

- `MONGO_URI` — the production MongoDB connection string
- `CLIENT_URL` — the exact Vercel frontend origin, without a trailing slash

Render generates `JWT_SECRET`. `PORT`, `NODE_ENV`, `NODE_VERSION`, and
`TRUST_PROXY` are declared by the Blueprint.

## Frontend on Vercel

No `vercel.json` is required. Next.js deployment on Vercel is zero-config.
Import this repository as a Vercel project and set its **Root Directory** to
`client`.

Configure these Vercel environment variables for Production and Preview as
appropriate:

- `NEXT_PUBLIC_API_URL=https://<render-service-host>/api`
- `NEXT_PUBLIC_SOCKET_URL=https://<render-service-host>`

These are public, build-time values. Redeploy the client after changing them.
The same keys are documented in `client/.env.example` for local development.

Recommended first-deploy sequence:

1. Import the frontend with Root Directory `client` to obtain its Vercel URL.
2. Create the Render Blueprint and set `CLIENT_URL` to that exact Vercel origin.
3. Set the two Vercel backend URL variables to the Render service URL.
4. Redeploy the Vercel project and verify the Render `/health` response.

References:

- [Vercel: Next.js is zero-configuration](https://vercel.com/docs/frameworks/full-stack/nextjs)
- [Vercel: configure a monorepo Root Directory](https://vercel.com/docs/monorepos)
- [Render Blueprint specification](https://render.com/docs/blueprint-spec)

## Continuous Integration

`.github/workflows/ci.yml` runs independent client and server jobs on pushes
and pull requests targeting `main`, with an optional manual trigger. Both jobs
use Node.js 22, reproducible `npm ci` installs, and npm dependency caching.

The client job runs linting, standalone typechecking, tests, and a production
build. The server job runs linting, typechecking, all regression tests, and its
production build.
