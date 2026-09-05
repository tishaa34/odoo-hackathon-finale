# DealFlow360

B2B sales operations platform: quotation to cash, with real discount governance.

The backend owns every commercial number. A client supplies only what a seller
genuinely chooses — product, quantity, requested discount — and the backend
derives prices, taxes, margins, discount ceilings, risk scores and approval
requirements from database configuration. Values sent by a client for anything
derived are ignored and recomputed.

## Repository layout

The API, database schema, migrations, seed data, tests, and Docker Compose
configuration live in `backend/`. A frontend can be added as a sibling
`frontend/` directory without changing backend paths or package scripts.

Run all commands below from this `backend/` directory:

```bash
cd backend
```

---

## Contents

1. [Quick start](#quick-start)
2. [Environment variables](#environment-variables)
3. [Database, migrations and seed](#database-migrations-and-seed)
4. [Running and testing](#running-and-testing)
5. [Demo credentials](#demo-credentials)
6. [Architecture](#architecture)
7. [Database schema](#database-schema)
8. [API reference](#api-reference)
9. [Business logic explained](#business-logic-explained)
   - [Price resolution](#price-resolution)
   - [Effective discount ceiling](#effective-discount-ceiling)
   - [Blended discount risk](#blended-discount-risk)
   - [Approval routing](#approval-routing)
   - [Warehouse allocation](#warehouse-allocation)
   - [Hybrid billing and proration](#hybrid-billing-and-proration)
   - [Deal health and anomaly detection](#deal-health-and-anomaly-detection)
10. [Role-based permissions](#role-based-permissions)
11. [Customer portal isolation](#customer-portal-isolation)
12. [Error contract](#error-contract)
13. [Known limitations](#known-limitations)

---

## Quick start

```bash
# 1. Start PostgreSQL (Docker)
docker compose up -d

# 2. Install dependencies
npm install

# 3. Configure the environment
cp .env.example .env
#    Then set JWT_SECRET to a value of at least 32 characters:
#    openssl rand -base64 48

# 4. Apply migrations and load the demo dataset
npm run db:setup

# 5. Run the API
npm run dev
```

The API listens on `http://localhost:4000`.
Interactive documentation: **http://localhost:4000/docs**
Health check: `GET /health`

---

## Environment variables

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `NODE_ENV` | no | `development` | `development` \| `test` \| `production` |
| `PORT` | no | `4000` | HTTP port |
| `LOG_LEVEL` | no | `info` | `fatal`…`trace`, or `silent` |
| `DATABASE_URL` | **yes** | — | PostgreSQL connection string |
| `JWT_SECRET` | **yes** | — | Signing key; **must be ≥ 32 characters** |
| `JWT_EXPIRES_IN` | no | `8h` | Staff session lifetime |
| `BCRYPT_ROUNDS` | no | `12` | Password hashing cost (10–15) |
| `PORTAL_TOKEN_TTL_MINUTES` | no | `60` | Customer portal token lifetime |
| `AUTH_RATE_LIMIT_WINDOW_MS` | no | `900000` | Auth rate-limit window |
| `AUTH_RATE_LIMIT_MAX` | no | `10` | Auth attempts per window |
| `CORS_ORIGINS` | no | `http://localhost:3000,http://localhost:5173` | Comma-separated allowed origins |

The process validates its environment at startup and **refuses to boot** on an
invalid configuration rather than failing later at request time.

---

## Database, migrations and seed

PostgreSQL 16. `docker-compose.yml` provisions it on port **5433** so it cannot
collide with a local Postgres on 5432.

```bash
npm run migrate:dev        # create + apply a migration in development
npm run migrate:deploy     # apply pending migrations (CI / production)
npm run db:seed            # load the demo dataset (idempotent — safe to re-run)
npm run db:setup           # migrate:deploy + db:seed
npx prisma migrate status  # check for drift
npx prisma studio          # browse the data
```

A clean database is fully reproducible from `migrations + seed`. There are three
migrations:

| Migration | Contents |
| --- | --- |
| `20260905053509_init` | All 50 tables, 93 CHECK constraints, partial unique indexes, audit immutability trigger |
| `20260905060000_document_number_sequences` | Postgres sequences for quotation, order, invoice and credit-note numbers |
| `20260905062000_allow_proration_credits` | Permits signed amounts on proration billing rows while keeping ordinary periods non-negative |

### Seeded dataset

- **Tiers** — Bronze 5%, Silver 10%, Gold 15%
- **Categories** — Hardware 15%, Services **10%**, Subscriptions 12%
- **Products** — laptop, monitor, router, setup service, support service, cloud subscription
- **Variants** — storage and pack-size variants with price adjustments
- **Price lists** — Default, Bronze (×0.98), Silver (×0.95), Gold (×0.92), plus a 10+ quantity break on the Gold list
- **Warehouses** — Main (weight 10), East (18), West (25)
- **Stock** — deliberately arranged so single-warehouse, multi-warehouse split and backorder outcomes are all reachable
- **Subscription plans** — Monthly, Quarterly, Yearly
- **Approval rules** — risk 0 → none; 0.01–25 → manager; 25.01+ → manager then finance
- **Customers** — Acme (Gold), Beta (Silver), Cirrus (Bronze), Delta (Gold)
- **Upsell rules and promotions** with per-rule minimum margin thresholds

Services being capped at **10%** while Gold is **15%** is deliberate: it makes
the `MIN(tier, category)` rule observable in the demo data, not just in tests.

---

## Running and testing

```bash
npm run dev          # watch mode
npm run build        # compile to dist/
npm start            # run the compiled build
npm run typecheck    # tsc --noEmit
npm test             # full suite (176 tests)
npm run test:watch
```

Tests run against a dedicated Postgres **schema** (`dealflow_test`) in the same
database, rebuilt from migrations and reseeded on every run. They never touch
development data and always start from an identical fixture set.

| Suite | Covers |
| --- | --- |
| `tests/unit/risk.test.ts` | Risk components, clamping, zero-denominator behaviour, monotonicity |
| `tests/unit/allocation.test.ts` | Warehouse minimisation, cost tie-breaks, backorders, determinism |
| `tests/integration/discount-governance.test.ts` | Effective ceiling in both directions; who may change it |
| `tests/integration/pricing.test.ts` | Full resolution chain, quantity breaks, price list integrity |
| `tests/integration/quotation-calculation.test.ts` | Arithmetic, client-value rejection, input validation |
| `tests/integration/approval-workflow.test.ts` | Routing, escalation, rejection, return, invalidation |
| `tests/integration/inventory-fulfillment.test.ts` | Concurrent reservation safety, split, override, backorder |
| `tests/integration/billing.test.ts` | Hybrid billing, schedules, proration, payments, credit notes |
| `tests/integration/portal-security.test.ts` | Token handling, cross-audience isolation, data leakage |
| `tests/integration/rbac-audit.test.ts` | Authentication hardening, role boundaries, audit immutability |
| `tests/integration/end-to-end-flow.test.ts` | The complete 28-step demo flow |

---

## Demo credentials

All seeded users share the password **`DealFlow2026!`**

| Email | Role | Use in the demo |
| --- | --- | --- |
| `admin@dealflow360.test` | ADMIN | Configuration, users, governance |
| `manager@dealflow360.test` | SALES_MANAGER | Manager-level approvals, governance |
| `rep@dealflow360.test` | SALES_REP | Builds quotations (owns Acme and Beta) |
| `rep2@dealflow360.test` | SALES_REP | Second rep, for ownership-scope demos |
| `finance@dealflow360.test` | FINANCE | Finance approvals, billing, payments |
| `ops@dealflow360.test` | OPERATIONS | Warehouses, inventory, fulfillment |

Customers sign in through the portal only, using a one-time token an internal
user issues for them:

```bash
# 1. As a staff user, issue a token
POST /api/v1/auth/portal-tokens   { "customerId": "<uuid>" }

# 2. As the customer, exchange it for a session (the token is then consumed)
POST /api/v1/portal/auth          { "email": "procurement@acme.test", "token": "<raw token>" }
```

---

## Architecture

Node.js + TypeScript, Express, Prisma, PostgreSQL, Zod, JWT, bcrypt, Pino, Vitest.

```
src/
  config/          environment validation, logger, tunable business constants
  database/        Prisma client and transaction types
  common/
    errors/        AppError and the machine-readable error code catalogue
    guards/        internal auth guard, portal guard, permission checks
    middleware/    validation, error handling, rate limiting, request context
    utils/         Decimal money maths, tokens, permissions, document numbers
    validators/    shared Zod primitives (percent, money, currency, UUID…)
  modules/
    auth/ users/ customers/ products/ price-lists/ discount-governance/
    quotations/ approvals/ orders/ inventory/ warehouses/ fulfillment/
    subscriptions/ billing/ invoices/ payments/ negotiations/ portal/
    upsell-crosssell/ deal-health/ anomaly-detection/ reporting/ audit/
  docs/            hand-written OpenAPI document
  routes/          route registry
```

Each module separates **controller** (HTTP and authorisation), **service**
(business logic) and **schema** (Zod validation). Controllers contain no
business logic; every rule lives in a service that can be called from another
service or a test without going through HTTP.

**Three layers of enforcement**, deliberately redundant:

1. **Zod** validates and coerces every request, and replaces the request
   segment with the parsed result, so handlers never see unvalidated input.
2. **Services** enforce business rules and run multi-step changes in
   transactions.
3. **PostgreSQL** enforces the invariants that must never be violated — 93
   CHECK constraints, partial unique indexes, and an append-only trigger on
   `audit_logs`. Even direct SQL cannot break them.

---

## Database schema

50 tables. Every table has a UUID primary key, `created_at` and `updated_at`
(except append-only `audit_logs`, which has only `created_at`).

### Relationship overview

```
roles ──< role_permissions >── permissions
  │
  └──< users >── sales_teams
         │  │
         │  └──< quotations >──< quotation_lines >── products ── product_categories
         │         │    │              │                 │              │
         │         │    │              │                 │              └── category_discount_ceilings
         │         │    │              │                 ├──< product_variants >──< product_variant_values
         │         │    │              │                 │                              │
         │         │    │              │                 │        product_attribute_values ── product_attributes
         │         │    │              │                 ├──< price_list_items >── price_lists ── customer_tiers
         │         │    │              │                 ├──< inventory_stock >── warehouses
         │         │    │              │                 ├──< replenishment_rules
         │         │    │              │                 ├──< promotions
         │         │    │              │                 └──< upsell_cross_sell_rules
         │         │    │              │
         │         │    │              └──< order_lines
         │         │    │
         │         │    ├──< approval_requests >──< approval_actions
         │         │    ├──< negotiation_requests >──< negotiation_comments
         │         │    ├──< quotation_suggestions
         │         │    ├──< anomaly_alerts
         │         │    ├──── deal_health_records (1:1)
         │         │    └──< fulfillment_orders >──< fulfillment_allocations
         │         │                     │
         │         │                     └──< backorders
         │         │
         │         └──── orders (1:1) >──< invoices >──< invoice_lines
         │                   │                │  │
         │                   │                │  ├──< payments
         │                   │                │  └──< credit_notes
         │                   │                │
         │                   └──< subscriptions >──< billing_schedules
         │                              │
         │                     subscription_plans ──< product_subscription_plans
         │
customers ── customer_tiers ──── tier_discount_ceilings
    │
    └──< portal_access_tokens

approval_rules ──< approval_chain_steps ── roles
system_config    (standalone: tunable coefficients)
audit_logs       (append-only; references users)
```

### Complete table list

**Identity and access (5)** — `roles`, `permissions`, `role_permissions`, `users`, `sales_teams`

**Customers (3)** — `customers`, `customer_tiers`, `portal_access_tokens`

**Catalog (6)** — `product_categories`, `products`, `product_attributes`, `product_attribute_values`, `product_variants`, `product_variant_values`

**Pricing (2)** — `price_lists`, `price_list_items`

**Governance (4)** — `tier_discount_ceilings`, `category_discount_ceilings`, `approval_rules`, `approval_chain_steps`

**Selling (5)** — `quotations`, `quotation_lines`, `approval_requests`, `approval_actions`, `quotation_suggestions`

**Operations (6)** — `warehouses`, `inventory_stock`, `replenishment_rules`, `fulfillment_orders`, `fulfillment_allocations`, `backorders`

**Orders (2)** — `orders`, `order_lines`

**Recurring revenue (4)** — `subscription_plans`, `product_subscription_plans`, `subscriptions`, `billing_schedules`

**Finance (4)** — `invoices`, `invoice_lines`, `payments`, `credit_notes`

**Growth (3)** — `upsell_cross_sell_rules`, `promotions`, plus `quotation_suggestions` (listed above)

**Customer engagement (2)** — `negotiation_requests`, `negotiation_comments`

**Insight (2)** — `deal_health_records`, `anomaly_alerts`

**Platform (2)** — `audit_logs`, `system_config`

### Notable constraints

- Every percentage column is constrained to `0..100`; every money column to `>= 0`
- `inventory_stock.quantity_reserved <= quantity_on_hand` — the anti-overselling invariant
- `invoices.amount_paid <= total`
- `price_list_items` must reference **exactly one** of product or variant (`num_nonnulls(...) = 1`)
- Partial unique indexes prevent duplicate price list and inventory rows where a nullable variant column would otherwise defeat `UNIQUE`
- At most **one PENDING approval request** per quotation, enforced by a partial unique index
- `audit_logs` rejects `UPDATE` and `DELETE` via a trigger
- Currency columns must match `^[A-Z]{3}$`

---

## API reference

Base path `/api/v1`. Full interactive documentation at **`/docs`**.

Success: `{ "success": true, "data": …, "meta": … }`
Failure: `{ "success": false, "error": { "code", "message", "details" } }`

Monetary values are serialised as fixed-precision **strings**, never floats, so
the frontend receives exact values.

### Authentication
```
POST   /auth/signup                      always creates a SALES_REP
POST   /auth/login
POST   /auth/logout
GET    /auth/me                          identity + effective permissions
POST   /auth/portal-tokens               issue a one-time customer portal token
```

### Users and teams
```
GET    /users                            POST /users            PATCH /users/:id
GET    /users/roles/catalogue            the RBAC matrix
GET    /sales-teams                      POST /sales-teams
```

### Customers
```
GET    /customers        POST /customers        GET /customers/:id     PATCH /customers/:id
GET    /customer-tiers   POST /customer-tiers   PATCH /customer-tiers/:id
```

### Catalog
```
GET    /categories       POST /categories       PATCH /categories/:id
GET    /products         POST /products         GET  /products/:id
PATCH  /products/:id     DELETE /products/:id   (deactivates if referenced)
GET    /products/:id/variants                   POST /products/:id/variants
PATCH  /variants/:id
GET    /product-attributes                      POST /product-attributes
```

### Price lists
```
GET    /price-lists      POST /price-lists      GET /price-lists/:id   PATCH /price-lists/:id
POST   /price-lists/:id/items                   PATCH /price-list-items/:id
GET    /price-lists/resolve                     preview the resolved price and its source
```

### Discount governance *(never exposed to customers)*
```
GET    /discount-tiers                          POST /discount-tiers    PATCH /discount-tiers/:id
GET    /discount-tiers/category-ceilings        POST /discount-tiers/category-ceilings
GET    /discount-tiers/effective                MIN(tier, category) and which governs
GET    /approval-rules   POST /approval-rules   PATCH /approval-rules/:id
```

### Quotations
```
GET    /quotations       POST /quotations       GET /quotations/:id    PATCH /quotations/:id
GET    /quotations/:id/risk                     full risk breakdown
POST   /quotations/:id/lines
PATCH  /quotation-lines/:id                     DELETE /quotation-lines/:id
POST   /quotations/:id/submit                   POST /quotations/:id/send
POST   /quotations/:id/confirm                  creates order + invoice + subscriptions + allocation
GET    /quotations/:id/suggestions
POST   /quotations/:id/suggestions/:productId/accept
POST   /quotations/:id/suggestions/:productId/dismiss
```

### Approvals
```
GET    /approvals          ?mine=true for the actionable queue
GET    /approvals/:id
POST   /approvals/:id/approve      /reject      /return
```

### Orders and fulfillment
```
GET    /orders           GET /orders/:id
GET    /orders/:id/fulfillment
POST   /orders/:id/allocate                     run the allocation algorithm
POST   /orders/:id/override-allocation          manual split
POST   /orders/:id/consolidate-backorder
POST   /orders/:id/ship
GET    /warehouses       POST /warehouses       PATCH /warehouses/:id
GET    /warehouses/:id/inventory                POST /warehouses/:id/inventory
POST   /warehouses/:id/inventory/adjust         delta-based, concurrency safe
GET    /warehouses/replenishment
```

### Subscriptions and billing
```
GET    /subscriptions    GET /subscriptions/:id
POST   /subscriptions/:id/change                mid-cycle change with proration
POST   /subscriptions/:id/cancel
GET    /orders/:id/billing-schedule
POST   /billing/run                             idempotent
POST   /billing/mark-overdue
```

### Invoices and payments
```
GET    /invoices         GET /invoices/:id
POST   /invoices/:id/payments                   GET /invoices/:id/payments
POST   /invoices/:id/credit-notes
```

### Negotiations *(internal)*
```
GET    /negotiations
POST   /negotiations/:id/resolve                ACCEPT (with optional counter) or REJECT
POST   /negotiations/:id/comments
```

### Insight
```
GET    /deal-health      GET /deal-health/:quotationId   POST /deal-health/refresh
GET    /anomalies        POST /anomalies/scan    POST /anomalies/scan/:id
POST   /anomalies/:id/resolve
GET    /reports/sales    /reports/quotations     /reports/products    /reports/discounts
GET    /reports/dashboard
```

All reports accept the same filters: `dateFrom`, `dateTo`, `salesTeamId`,
`salesRepId`, `customerId`, `productId`, `categoryId`, `status`,
`approvalRequired`.

### Customer portal *(separate token audience)*
```
POST   /portal/auth
GET    /portal/me
GET    /portal/quotations                       GET /portal/quotations/:id
POST   /portal/quotations/:id/negotiations
POST   /portal/negotiations/:id/comments
POST   /portal/quotations/:id/confirm
GET    /portal/invoices                         GET /portal/invoices/:id
```

### Audit
```
GET    /audit-logs                              read-only; no write endpoint exists
```

---

## Business logic explained

### Price resolution

`src/modules/price-lists/pricing.service.ts`

Evaluated strictly in order; the first tier that yields a price wins.

1. **Tier price list** — active, in the quotation currency, valid on the
   effective date, bound to the customer's tier. Within a list, a row matching
   the exact **variant** beats a row matching the **product**.
2. **Default price list** — the same lookup against lists with no tier binding.
3. **Variant price** — `product.base_price + variant.price_adjustment`.
4. **Product base price**.

**Quantity breaks.** A row applies when
`minimum_quantity <= quantity AND (maximum_quantity IS NULL OR quantity <= maximum_quantity)`.
When several rows in a list qualify, the one with the **highest**
`minimum_quantity` wins, so the deepest applicable break is used. Ties between
lists of equal specificity break by most recent `valid_from`, then by code, so
the result is reproducible.

**Cost never follows price.** Cost is always
`product.cost_price + variant.cost_price_adjustment`, so a negotiated selling
price cannot make margin look better than it is.

Every resolution returns its `source`, so pricing is never a black box.

### Effective discount ceiling

`src/modules/discount-governance/discount-governance.service.ts`

```
effective ceiling = MIN(customer tier ceiling, product category ceiling)
```

Using the tier ceiling alone would be wrong. A Gold customer (15%) buying a
Services item capped at 10% is governed by **10%** — the category protects the
thinner margin regardless of who is buying. Conversely a generous category
cannot loosen a restrictive tier: Bronze (5%) buying Subscriptions (12%) is
governed by **5%**.

Resolution of each side:
- **Tier** — the `tier_discount_ceilings` row, else the tier's `default_discount_ceiling`.
- **Category** — the `category_discount_ceilings` row, else no category restriction at all.

Both values come from the database. Nothing is hardcoded.

### Blended discount risk

`src/modules/quotations/risk.service.ts`

Per line:

```
excess_i = max(0, discount_percent_i − effective_ceiling_i)     [percentage points]
weight_i = line_net_value_i / quotation_net_value               [0..1]
```

Three named components:

| Component | Formula | Why it exists |
| --- | --- | --- |
| **A. weightedExcess** | `Σ (excess_i × weight_i)` | Value-weighted average breach: how much of the money is being discounted beyond policy |
| **B. peakExcess** | `max(excess_i)` | Keeps a severe breach on a small line visible on a large quotation |
| **C. breadthRatio** | `(violating lines / total lines) × 100` | Makes many individually minor violations accumulate |

```
raw   = A × weightedExcessFactor      (default 2.5)
      + B × peakExcessFactor          (default 1.0)
      + C × breadthFactor             (default 0.2)

score = clamp(raw, 0, 100)
```

The three factors live in `system_config`
(`risk.weighted_excess_factor`, `risk.peak_excess_factor`,
`risk.breadth_factor`) and are returned in the breakdown, so any score can be
explained and reproduced. `GET /quotations/:id/risk` returns the full
derivation.

**Worked example** (the reference scenario). Gold customer; Hardware at 12%
against a 15% ceiling; Services at 18% against a 10% ceiling:

```
A = 8 × (410 / 2522) = 1.30
B = 8
C = 50            (1 of 2 lines in breach)
score = 2.5(1.30) + 1.0(8) + 0.2(50) = 21.25   →  manager approval required
```

**Why three components rather than one average.** A single weighted average
would bury a 40-point breach on a small line inside a large quotation, and
would treat four lines each 2 points over as negligible. The peak component
fixes the first; the breadth component fixes the second. Four lines at 2 points
over score 27 — into the finance band — while one such line among four scores
far less. That is the "blended" behaviour the brief calls for.

Risk is recalculated whenever a product, quantity, price, discount, customer,
tier, category or negotiated term changes.

### Approval routing

`src/modules/approvals/approval-routing.service.ts`

Routing is configuration. `approval_rules` maps a risk band to a required
level; `approval_chain_steps` defines who signs off, in order.

A rule matches when
`min_risk_score <= risk AND (max_risk_score IS NULL OR risk <= max_risk_score)`.
When several match, the **highest required level wins** — overlapping bands can
only tighten the outcome, never loosen it. Ties at the same level break by rule
priority.

Seeded bands: `0` → none · `0.01–25` → manager · `25.01+` → manager **then**
finance.

**Invalidation after approval.** A change that **raises** risk on an approved
quotation invalidates the approval and re-enters the workflow. A change that
leaves risk equal or lower **keeps** it — tightening terms must not penalise
the seller. A revision that brings a pending quotation back inside policy
withdraws the pending request and returns the quotation to draft. Every one of
these transitions is written to the audit trail with its reason.

A quotation never has two live approval requests; a partial unique index
enforces it at the database level.

### Warehouse allocation

`src/modules/fulfillment/allocation.service.ts`

A greedy set-cover, **not** an even split. Each round:

1. Score every warehouse that can contribute to the remaining demand:
   lines it can fully complete, units it can supply, its shipping cost weight.
2. Pick the best by: **most lines completed** → **most units covered** →
   **lowest shipping weight** → warehouse code (deterministic tie-break).
3. Take everything useful from it, subtract from remaining demand, repeat.

Whatever remains becomes a **backorder** — the algorithm never silently drops a
shortfall.

```
estimatedShipmentCount = distinct warehouses used
estimatedShippingCost  = Σ shipping_cost_weight of each warehouse used
```

One shipment per warehouse, which is precisely why minimising warehouses is the
objective. Splitting evenly would maximise the most expensive dimension.

**Reservation safety.** Three layers stop two orders reserving the same last
unit:

1. A **conditional UPDATE** that increments `quantity_reserved` only while the
   row still satisfies `quantity_on_hand − quantity_reserved >= requested`. A
   lost race matches zero rows and fails cleanly.
2. The surrounding **transaction**, so a failure anywhere rolls back every
   partial reservation.
3. The **CHECK constraint**, which no code path or manual SQL can evade.

A manual override releases the previous holds and reserves the new split in one
transaction, so an unsatisfiable override leaves the original allocation intact.
Consolidation re-runs the same algorithm when stock arrives and merges into
existing allocation rows rather than fragmenting the order further.

### Hybrid billing and proration

`src/modules/orders/order.service.ts`, `subscriptions/`, `invoices/`, `billing/`

One order can mix one-time goods and recurring subscriptions. The two paths are
deliberately separate:

- **ONE_TIME** lines become invoice lines and are invoiced immediately.
- **RECURRING** lines become subscriptions with a year of billing periods laid
  out in advance, invoiced by the billing run.

Merging them would either invoice a year of subscription up front or delay the
hardware invoice until the first billing cycle. Both are wrong.

Periods are contiguous and half-open: period *N* ends exactly where *N+1*
begins, so no day is billed twice or skipped. Month-end rollover is handled —
31 Jan + 1 month is 28/29 Feb, not 3 March.

**Proration.** A mid-cycle change splits the current period at the effective
date:

```
unusedRatio = remainingDays / totalDaysInPeriod
credit      = old period value × unusedRatio      (negative row)
charge      = new period value × unusedRatio      (positive row)
```

Both are written as separate `billing_schedules` rows flagged `is_proration`,
covering only `[effectiveDate, periodEnd)`. **Historical rows are never
edited** — financial history is append-only, so the trail always shows what was
charged, what was credited and why. Only uninvoiced future periods are
regenerated at the new terms; `INVOICED` and `PAID` periods are untouched.
Cancellation **voids** future periods rather than deleting them.

**Payments** create the payment, update the balance and move the invoice status
in a single transaction. Overpayment is rejected. **Credit notes** never modify
the invoice: the invoice records what was billed, the credit note what was
given back.

The **billing run** is idempotent — only `PENDING` schedules due on or before
the run date are picked up, and each is marked `INVOICED` inside the transaction
that creates its invoice.

### Deal health and anomaly detection

**Deal health** combines four measured components, each normalised to 0..100
and weighted by configurable factors: the quotation's own blended discount
risk, its approval state, real fulfillment shortfall, and days since the last
genuine activity. Last activity is the most recent real *event*, not the row's
`updated_at`, so a background recalculation does not read as customer
engagement. **A higher score means more risk**; the status bands are configured
thresholds.

**Anomaly detection** derives baselines from actual data. The discount detector
computes the mean and standard deviation of the value-weighted average discount
across the rep's **own prior quotations**, and flags a quotation only when it
exceeds `mean + k × stddev`. A rep with too little history has no trustworthy
baseline, so an absolute review threshold is used instead — and the alert says
so. Both the detected value and the baseline are stored, so every alert can be
justified. Alerts that no longer hold are auto-resolved; repeat detections
refresh the existing alert rather than duplicating it.

Other detectors: stalled deals, delivery slippage from open backorders, and
margin erosion.

---

## Role-based permissions

Permissions are stored in `role_permissions` and attached to roles at login.
`GET /auth/me` returns the caller's effective list; `GET /users/roles/catalogue`
returns the whole matrix.

| Role | Can | Deliberately cannot |
| --- | --- | --- |
| **ADMIN** | Everything | — |
| **SALES_MANAGER** | Manager approvals, discount governance, approval rules, catalog, pricing, all quotations, reports, audit | Act on a finance approval step; record payments |
| **SALES_REP** | Own quotations and customers, **read** governance, catalog and pricing, negotiate | **Write** discount governance or approval rules; approve anything; read other reps' quotations; write products or pricing; record payments |
| **FINANCE** | Finance approvals, billing runs, invoicing, payments, credit notes, subscription changes, all quotations, audit | Act on a manager approval step; edit quotations |
| **OPERATIONS** | Warehouses, inventory, fulfillment, allocation overrides | Pricing, governance, approvals, billing |
| **CUSTOMER** | **Nothing internal** — an empty permission set | Every internal endpoint |

Two restrictions are load-bearing:

- **A rep cannot write governance.** A rep who could raise their own ceiling
  would make the whole approval pipeline decorative.
- **A CUSTOMER role holds no permissions at all.** That is the second line of
  defence behind the separate portal token audience.

---

## Customer portal isolation

The portal is isolated by construction, not by convention:

1. **Separate JWT audience.** An internal token is rejected by the portal guard;
   a portal token is rejected by every internal route. Verified against all 17
   internal route groups in the test suite.
2. **Separate router and guard.** `authenticatePortal` clears any internal auth
   context; the portal chain shares no middleware with the internal surface.
3. **No permissions.** The CUSTOMER role is seeded with an empty set.
4. **Query-level scoping.** Every handler filters on the session's own
   `customerId`. Another customer's quotation returns **404, not 403**, so the
   record's existence is not disclosed.
5. **Single-use hashed tokens.** Only a SHA-256 hash is stored; the raw value is
   returned once, to the internal user who issued it, and is consumed on use.
6. **A positive allow-list projection.** Fields are copied in explicitly, so a
   column added to the model later cannot leak by default.

**Withheld from customers, always:** effective discount ceiling, discount
excess, blended risk score, approval requirement and level, approval history,
cost prices, and margin — at both header and line level.

Internal workflow states are mapped to a neutral vocabulary so a quotation
under re-approval stays visible without exposing the governance behind it:

| Internal | Customer sees |
| --- | --- |
| `SENT`, `APPROVED` | `OPEN` |
| `PENDING_APPROVAL`, `RETURNED_FOR_REVISION` | `UNDER_REVIEW` |
| `UNDER_NEGOTIATION` | `UNDER_NEGOTIATION` |
| `CONFIRMED` | `CONFIRMED` |
| `DRAFT`, `REJECTED`, `CANCELLED` | not visible at all |

A customer can request different terms, but a negotiation is a **request**: it
changes nothing until an internal user accepts it, and that acceptance runs the
same recalculation as any other edit. If the agreed terms exceed policy the
quotation re-enters approval, and the customer cannot confirm until it clears.

---

## Error contract

```json
{
  "success": false,
  "error": {
    "code": "DISCOUNT_EXCEEDS_CEILING",
    "message": "Discount exceeds the allowed ceiling for this product category.",
    "details": {}
  }
}
```

Switch on `code`, never on message text. Stack traces are never returned in
production.

| Status | Meaning |
| --- | --- |
| `400` | Malformed request or invalid reference |
| `401` | Not authenticated, or token of the wrong audience |
| `403` | Authenticated but not permitted |
| `404` | Not found, or not visible to this caller |
| `409` | Conflict: duplicate, invalid state transition, insufficient stock, overpayment |
| `422` | Validation failed, including database CHECK violations |
| `429` | Rate limited |
| `500` | Unexpected failure |

Domain codes include `DISCOUNT_EXCEEDS_CEILING`, `APPROVAL_REQUIRED`,
`APPROVAL_ALREADY_RESOLVED`, `INVALID_STATE_TRANSITION`, `INSUFFICIENT_STOCK`,
`OVER_ALLOCATION`, `OVERPAYMENT_NOT_ALLOWED`, `INVOICE_NOT_PAYABLE`,
`PORTAL_TOKEN_INVALID`, `SUBSCRIPTION_NOT_MODIFIABLE`, `EMPTY_QUOTATION`,
`NO_PRICE_AVAILABLE`.

---

## Known limitations

Honest scope boundaries, not defects:

1. **No frontend.** The repository contained only a README when this backend was
   built, so there was no existing UI to integrate with. Response shapes are
   designed for the screens in the brief — every value a screen needs is
   returned pre-computed — but no frontend code exists here.
2. **Logout is not server-side revocation.** JWTs remain valid until they
   expire; logout records the event and the client discards its token.
   Deactivating a user *does* take effect immediately, because the user is
   re-read from the database on every request. True revocation would need a
   token denylist or short-lived tokens with refresh.
3. **The billing run is triggered manually** via `POST /billing/run`. It is
   idempotent and safe to call from cron, but no scheduler is bundled. The same
   applies to `/anomalies/scan`, `/deal-health/refresh` and
   `/billing/mark-overdue`.
4. **Single currency per quotation.** Multi-currency price lists are supported,
   but there is no FX conversion; a quotation resolves prices only in its own
   currency and falls through to the base price if no list matches it.
5. **Tax is a flat per-product rate.** There is no jurisdiction-based tax engine,
   compound tax, or exemption handling.
6. **Partial shipment tracking is coarse.** `shipped_quantity` is tracked per
   allocation, but there are no carrier records, tracking numbers or delivery
   confirmations.
7. **Anomaly baselines are per-rep only.** Team- and product-level baselines
   would catch patterns a single rep's history cannot.
8. **No email or notification delivery.** Portal access tokens are returned to
   the internal user to distribute; approval requests do not notify approvers.
9. **Reports aggregate in application code.** Correct and well-tested, but on a
   very large dataset some would be better as SQL aggregates or materialised
   views.
10. **Payments are recorded, not processed.** There is no payment gateway
    integration; `POST /invoices/:id/payments` records a payment that happened
    elsewhere.
