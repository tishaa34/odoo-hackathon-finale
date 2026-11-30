# DealFlow360

A self-governing B2B sales operations platform. A quotation carries its own
discount policy: every line is checked against the stricter of the customer's
tier ceiling and the product category's ceiling, and the resulting blended risk
decides — on the server — whether the deal needs a sales manager, finance, or
nobody at all. From there the same record drives fulfillment, subscriptions,
invoicing, and the customer's own negotiation portal.

- **Frontend** — React 19, TypeScript, Vite, TanStack Query, Zustand ([`frontend/`](frontend))
- **Backend** — Express, Prisma, PostgreSQL, JWT ([`backend/`](backend))

---

## Quick start

The only prerequisite is Docker.

```bash
git clone https://github.com/tishaa34/odoo-hackathon-finale.git
cd odoo-hackathon-finale
docker compose up --build
```

That starts PostgreSQL, applies the migrations, seeds the demo dataset, and
serves the app. First run takes a few minutes while the images build.

| Service            | URL                        |
| ------------------ | -------------------------- |
| Workspace          | http://localhost:5173      |
| API                | http://localhost:4000      |
| API docs (Swagger) | http://localhost:4000/docs |
| PostgreSQL         | `localhost:5433`           |

Stop with `docker compose down`, or `docker compose down -v` to also discard the
database and start from a clean seed.

### Demo sign-ins

Every seeded user shares the password **`DealFlow2026!`**.

| Role          | Email                      | Sees                                    |
| ------------- | -------------------------- | --------------------------------------- |
| Sales Rep     | `rep@dealflow360.test`     | Quotations, own deals, fulfillment      |
| Sales Manager | `manager@dealflow360.test` | Approvals, deal health, discount policy |
| Finance       | `finance@dealflow360.test` | Approvals, invoices, subscriptions      |
| Operations    | `ops@dealflow360.test`     | Fulfillment, warehouses, inventory      |
| Admin         | `admin@dealflow360.test`   | Everything, including configuration     |

Customers do not have passwords. A rep issues a one-time token from a
quotation's **Customer portal** panel; the customer then signs in at
`/login` under **Customer portal** with their email and that token
(Acme's is `procurement@acme.test`).

---

## The demo walkthrough

The seed is built so this runs end to end. Acme Corporation is a Gold customer
(15% tier ceiling); Hardware allows 15% and Services only 10%.

1. Sign in as the **rep** and start a quotation for Acme Corporation.
2. Add **ProBook 14 Laptop** ×12 at a 12% discount — within the hardware ceiling.
3. Add **Onboarding & Setup Service** at 18% — the services ceiling is 10%, so
   the line immediately shows **OVER +8 PTS** and the quote's risk explains why.
4. Submit. The server, not the browser, decides the quote needs a sales manager.
5. Sign in as the **manager**, open the approval, read the flagged lines, approve.
6. Back as the rep: mark the quote as sent and issue a portal token.
7. As the **customer**, counter with a larger discount on the laptop line.
8. Accepting that counter pushes the quote _back_ into approval, because the new
   terms breach the hardware ceiling. The manager approves again.
9. Confirm the quote — the order, invoice, subscription, and warehouse
   allocation are all created together.
10. As **operations**, review the warehouse split and ship it.
11. As **finance**, record the payment; the invoice becomes Paid and Deal Health
    reflects the finished deal.

This exact path is covered by the end-to-end suite (see below), so it is
verified rather than merely documented.

---

## Demo data

The database seed loads the catalogue, customers, tiers, ceilings and
warehouses, but no deals. To populate the pipeline with quotations spread
across every stage:

```bash
docker compose exec backend node scripts/demo-quotations.mjs
```

Or, with Node installed locally: `cd backend && npm run demo:quotations`.

It builds eight quotations through the API, so pricing, risk scores, approval
routing, orders, invoices and subscriptions are all produced by the real
business logic rather than written straight to the database:

| Quotation | Status | Shows |
| --- | --- | --- |
| 1 | Draft | Everything inside policy — risk 0 |
| 2 | Draft | A services line 6 points over its ceiling |
| 3 | Pending approval | The walkthrough quote: laptop 12%, service 18%, risk 18.68 |
| 4 | Pending approval | Bronze customer, risk 95.51 — manager *then* finance |
| 5 | Approved | Cleared and waiting to be sent |
| 6 | Under negotiation | Customer has countered at 22% |
| 7 | Confirmed | Order, subscription, and a paid invoice |
| 8 | Confirmed | Order and an invoice still outstanding |

That leaves two deals awaiting approval, one negotiation in flight, two
confirmed orders, an active subscription each, and one paid plus one unpaid
invoice — enough for every screen to have something real on it.

Re-running adds another eight rather than replacing them. For a single clean
set, reset first with `docker compose down -v && docker compose up -d`.

### A full book, for a presentation

Eight quotations prove the workflow but leave the pipeline, the reports and the
deal-health screens looking sparse. For a demo that needs a business with
history behind it:

```bash
docker compose exec backend node scripts/demo-dataset.mjs
```

Or locally: `cd backend && npm run demo:dataset`.

It grows the customer book to sixty accounts across the three tiers, adds four
more sales reps so the per-rep reports mean something, tops up warehouse stock,
and builds **400 quotations** — around a minute, all through the API. A typical
run leaves roughly:

| Area | What lands |
| --- | --- |
| Pipeline | ~110 confirmed, ~80 drafts, ~60 awaiting approval, ~43 approved, ~35 sent, ~32 in negotiation, ~20 returned, ~20 rejected |
| Fulfilment | ~113 orders across Confirmed, Partially fulfilled and Fulfilled, with real backorders |
| Billing | ~94 invoices spanning Issued, Partially paid, Paid and Overdue; ~74 subscriptions |
| Insight | Every deal scored, and anomalies raised across all five detectors |

The book is spread over the preceding nine months and weighted towards recent
deals, so the reporting date filter has something to filter and deal health has
deals that have genuinely gone quiet. Quotations are written in five currencies
when a rate provider is reachable, and in USD alone when it is not.

The run is deterministic: the same `SEED` produces the same book, so a demo can
be rehearsed. Useful knobs:

| Variable | Default | Purpose |
| --- | --- | --- |
| `COUNT` | `400` | How many quotations to build. |
| `CUSTOMERS` | `60` | Size to grow the customer book to. |
| `CONCURRENCY` | `4` | Parallel builds. |
| `SPREAD_DAYS` | `270` | How far back the oldest quotation is dated. |
| `SEED` | `20260906` | Change for a different but equally reproducible book. |
| `SKIP_BACKDATE` | unset | Set to `1` to leave every timestamp at "now". |

Like the smaller script, re-running adds to the book rather than replacing it,
and the reps and customers it needs are only created if they are missing.

---

## Configuration

`docker compose up` works with no configuration. To change anything, copy
`.env.example` to `.env` beside `docker-compose.yml`:

| Variable                                              | Default                                 | Purpose                                                                                 |
| ----------------------------------------------------- | --------------------------------------- | --------------------------------------------------------------------------------------- |
| `FRONTEND_PORT`                                       | `5173`                                  | Host port for the workspace.                                                            |
| `BACKEND_PORT`                                        | `4000`                                  | Host port for the API.                                                                  |
| `POSTGRES_PORT`                                       | `5433`                                  | Host port for PostgreSQL.                                                               |
| `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` | `dealflow` / `dealflow` / `dealflow360` | Database credentials.                                                                   |
| `JWT_SECRET`                                          | development value                       | **Set this before any real deployment.** Minimum 32 characters.                         |
| `SEED_ON_START`                                       | `true`                                  | Loads the demo dataset on start. Seeding is idempotent.                                 |
| `AUTH_RATE_LIMIT_MAX`                                 | `1000`                                   | Relaxed for demos and the test suite; the service itself defaults to 10 per 15 minutes. |
| `LOG_LEVEL`                                           | `info`                                  | Backend log verbosity.                                                                  |

The compose defaults are meant for a local demo: the JWT secret is a known
development value and the auth rate limit is loosened so you can switch roles
freely. Both need tightening before this is exposed to anyone else.

The root `.env` configures **the stack**. The backend's own settings for running
it directly, outside Docker, live in [`backend/.env.example`](backend/.env.example)
and belong in `backend/.env`. Keep them apart: Compose loads the root `.env`
automatically, so a backend key placed there (`DATABASE_URL`, `CORS_ORIGINS`,
`AUTH_RATE_LIMIT_MAX`) silently overrides what the containers are given.

---

## Deploying for free

[`render.yaml`](render.yaml) is a Render Blueprint that deploys the whole app
at no cost: the API as a free Render web service, the workspace as a Render
static site, and the database on [Neon](https://neon.com)'s free plan, which
doesn't expire. Render's own free Postgres isn't used because it is deleted
30 days after creation.

1. **Database.** Create a Neon project (Postgres 16) and copy its connection
   string with **connection pooling turned off**. Prisma needs a direct
   connection to apply migrations.
2. **Blueprint.** In the Render Dashboard choose **New → Blueprint**, pick this
   repository, and paste the Neon string when asked for `DATABASE_URL`.
   `JWT_SECRET` is generated for you.
3. **Check the URLs.** The Blueprint expects the services at
   `https://dealflow360-api.onrender.com` and
   `https://dealflow360-app.onrender.com`. If Render added a suffix because a
   name was taken, set the API's `CORS_ORIGINS` to the real app URL and the
   app's `VITE_API_BASE_URL` to `<real API URL>/api/v1`, then redeploy both.

On first start the API applies migrations and loads the demo data, so the
sign-ins above work straight away. Set `SEED_ON_START` to `false` before real
users sign in.

The free API sleeps after 15 minutes without traffic, and the first request
after that takes about a minute while it wakes. Open the app a minute before a
demo.

---

## Running without Docker

Requires Node 20+ and a PostgreSQL 16 instance.

```bash
# 1. Database only
cd backend && docker compose up -d

# 2. Backend
cp .env.example .env             # adjust DATABASE_URL if needed
npm install
npx prisma generate
npm run db:setup                 # migrations + seed
npm run dev                      # http://127.0.0.1:4000

# 3. Frontend
cd ../frontend
npm install
npm run dev                      # http://127.0.0.1:5173, proxies /api to :4000
```

---

## Tests

```bash
# Backend
cd backend && npm test

# Frontend unit and component tests
cd frontend && npm test

# End-to-end (needs the stack running; see frontend/README.md)
cd frontend && npm run test:e2e
```

The Playwright suite drives the real stack through the walkthrough above, plus
route-level role restrictions. If Playwright's bundled Chromium will not
install, point it at a local browser:

```bash
PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH="/path/to/chrome" npm run test:e2e
```

Run it against a backend on port 4000 with the frontend container stopped, since
both want port 5173.

---

## Layout

```
.
├── docker-compose.yml      Full stack: database, API, workspace
├── backend/                Express + Prisma API, migrations, demo seed
│   ├── prisma/seed/        Tiers, ceilings, catalogue, customers, warehouses
│   └── src/modules/        Quotations, approvals, fulfillment, billing, portal
└── frontend/               React workspace and customer portal
    ├── e2e/                Playwright walkthrough and access-control specs
    └── src/features/       One module per area of the workspace
```

Each package has its own README with more detail:
[`backend/README.md`](backend/README.md), [`frontend/README.md`](frontend/README.md).

---

## Troubleshooting

**Ports already in use.** Set `FRONTEND_PORT`, `BACKEND_PORT` or
`POSTGRES_PORT` in `.env`. Note that `backend/docker-compose.yml` also publishes
PostgreSQL on 5433 — do not run both compose files at once.

**Backend restarts on boot.** It waits for PostgreSQL to report healthy, then
runs migrations. Watch progress with `docker compose logs -f backend`.

**Stale or broken data.** `docker compose down -v && docker compose up --build`
drops the volume and reseeds.

**Signed out unexpectedly.** Sessions live in `sessionStorage` and are
revalidated against the API on load; a token the server rejects ends the session
with an expiry message.
