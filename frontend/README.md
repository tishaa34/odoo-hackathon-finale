# DealFlow360 — Frontend

React 19 + TypeScript + Vite workspace for the DealFlow360 sales operations
platform. The backend in [`../backend`](../backend) is authoritative for pricing,
discount governance, approval routing, fulfillment, billing, and permissions;
this app renders that state and provides immediate feedback while a user works.

## Setup

```bash
npm install
cp .env.example .env    # VITE_API_BASE_URL defaults to /api/v1
npm run dev             # http://127.0.0.1:5173
```

`vite.config.ts` proxies `/api` to `http://127.0.0.1:4000`, so the default
configuration works with the backend running locally on its default port.

## Checks

```bash
npm run typecheck
npm run lint
npm test          # Vitest unit and component tests
npm run build
```

## Docker

`docker-compose.yml` builds the production bundle and serves it from nginx, which
also proxies `/api` to the backend so the browser stays same-origin and the
bundle carries no absolute backend URL. `node_modules`, `dist`, `.env` files and
test artefacts are kept out of the build context by `.dockerignore`; the image
installs its own dependencies from the lockfile.

```bash
cd backend && docker compose up -d      # Postgres
cd ../backend && npm run db:setup && npm run dev
cd ../frontend && docker compose up --build   # http://localhost:5173
```

| Variable            | Default                            | Purpose                                                                                        |
| ------------------- | ---------------------------------- | ---------------------------------------------------------------------------------------------- |
| `FRONTEND_PORT`     | `5173`                             | Host port the site is published on.                                                            |
| `API_UPSTREAM`      | `http://host.docker.internal:4000` | Where nginx forwards `/api`. Use `http://backend:4000` when the API runs as a compose service. |
| `VITE_API_BASE_URL` | `/api/v1`                          | Baked into the bundle at build time.                                                           |

## End-to-end tests

The Playwright suite in [`e2e/`](e2e) drives the real stack, so it needs the
backend running against a freshly seeded database:

```bash
cd ../backend && npm run db:setup && npm run dev
cd ../frontend && npm run test:e2e
```

`test:e2e` starts the Vite dev server itself. If Playwright's bundled Chromium
is not installed, point the suite at a local browser instead:

```bash
PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH="/path/to/chrome" npm run test:e2e
```

`deal-lifecycle.spec.ts` walks the full demo: a quotation that breaches the
services discount ceiling, its approval chain, portal negotiation, the
re-approval the breach triggers, fulfillment, and payment.
`access-control.spec.ts` checks that role restrictions hold at the route level,
not only in the navigation.

## Layout

| Path                      | Contents                                                                                                                    |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `src/features/`           | One module per workspace area (quotations, approvals, fulfillment, billing, portal, products, configuration, intelligence). |
| `src/services/`           | Typed API modules; components never call Axios directly.                                                                    |
| `src/lib/calculations.ts` | Shared quotation, margin, risk, and allocation maths used for immediate feedback.                                           |
| `src/components/`         | Application shell, data table, and the shared UI state primitives.                                                          |
| `src/stores/`             | Session and quote-builder state; server state belongs to TanStack Query.                                                    |

Sessions are held in `sessionStorage` and revalidated against `/auth/me` on
load, so permissions are always re-read from the service rather than trusted
from a stored copy.
