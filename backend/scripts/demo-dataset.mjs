/**
 * BULK DEMO DATASET
 * =================
 *
 * Builds a large, believable pipeline on top of the seeded catalogue — around
 * 400 quotations spread across every stage of the lifecycle, with a healthy
 * proportion driven all the way through to confirmed orders, shipped stock and
 * settled invoices.
 *
 * Everything commercial is created through the API, not written to the
 * database, so pricing, discount ceilings, blended risk, approval routing,
 * orders, invoices, subscriptions and stock allocation are all produced by the
 * real business logic. What the screens show is what the system computed.
 *
 * Two things are written with SQL instead, and only these two:
 *
 *   1. TIMESTAMPS. The API stamps every row with "now". Four hundred deals all
 *      created within the same two minutes reads as fake, makes the reporting
 *      date filter undemonstrable, and leaves deal health with nothing to say
 *      because nothing has aged. A closing pass backdates created/updated/
 *      sent/confirmed times so the book spans months. It is raw SQL because
 *      `updated_at` is a Prisma `@updatedAt` column: the client overwrites any
 *      value handed to it, so the only way to set one is to go around it.
 *
 *   2. CUSTOMER CHANGE REQUESTS. Raising one is a portal action, and portal
 *      sign-in is rate limited to a handful of attempts per quarter hour —
 *      correctly, since it accepts credentials. Signing in as dozens of
 *      different customers would trip that limit within seconds, so
 *      negotiation rows are written in exactly the shape the negotiation
 *      service writes them: the request, the quotation moved to
 *      UNDER_NEGOTIATION, and an audit entry with no staff user on it because
 *      the actor is the customer.
 *
 * Neither pass invents a commercial figure. No amount, status, total, margin
 * or risk score is written by this script.
 *
 * Re-running is safe. It adds a fresh set of quotations rather than editing
 * existing ones, and the reps and customers it needs are created only if they
 * are not already there.
 *
 *   node scripts/demo-dataset.mjs
 *   COUNT=150 node scripts/demo-dataset.mjs
 *   API_URL=http://localhost:4000/api/v1 node scripts/demo-dataset.mjs
 *
 * Environment:
 *   API_URL        API base, default http://127.0.0.1:4000/api/v1
 *   COUNT          quotations to build, default 400
 *   CUSTOMERS      size to grow the customer book to, default 60
 *   DEMO_PASSWORD  password for the seeded users, default DealFlow2026!
 *   CONCURRENCY    parallel quotation builds, default 4
 *   SPREAD_DAYS    how far back the oldest quotation is dated, default 270
 *   SEED           PRNG seed, default 20260906 — same seed, same dataset
 *   SKIP_BACKDATE  set to 1 to leave every timestamp at "now"
 */

import { PrismaClient } from '@prisma/client';

const API = (process.env.API_URL ?? 'http://127.0.0.1:4000/api/v1').replace(/\/$/, '');
const PASSWORD = process.env.DEMO_PASSWORD ?? 'DealFlow2026!';
const COUNT = Number(process.env.COUNT ?? 400);
const CUSTOMER_TARGET = Number(process.env.CUSTOMERS ?? 60);
const CONCURRENCY = Number(process.env.CONCURRENCY ?? 4);
const SPREAD_DAYS = Number(process.env.SPREAD_DAYS ?? 270);
const SKIP_BACKDATE = process.env.SKIP_BACKDATE === '1';

const DAY = 86_400_000;
const HOUR = 3_600_000;

// ------------------------------------------------------------------
// Deterministic randomness
// ------------------------------------------------------------------

/**
 * A seeded generator rather than Math.random, so the same seed produces the
 * same book every time. A demo you can rehearse against is worth more than a
 * different one on every run, and a failure is reproducible.
 */
function makeRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const random = makeRandom(Number(process.env.SEED ?? 20260906));
const pick = (rows) => rows[Math.floor(random() * rows.length)];
const between = (min, max) => min + Math.floor(random() * (max - min + 1));
const chance = (probability) => random() < probability;

/** Shuffles a copy, so the build order does not mirror the plan order. */
function shuffled(rows) {
  const copy = [...rows];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

// ------------------------------------------------------------------
// HTTP
// ------------------------------------------------------------------

class ApiError extends Error {
  constructor(method, path, status, body) {
    super(`${method} ${path} -> ${status}: ${body?.error?.message ?? JSON.stringify(body)}`);
    this.status = status;
    this.code = body?.error?.code;
  }
}

/** Returns the whole envelope, so callers that need `meta` can read it. */
async function envelope(method, path, { token, body } = {}) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  const payload = text ? JSON.parse(text) : {};
  if (!res.ok) throw new ApiError(method, path, res.status, payload);
  return payload;
}

const get = async (path, token) => (await envelope('GET', path, { token })).data;
const post = async (path, token, body) => (await envelope('POST', path, { token, body })).data;

/** Reads every page, so a lookup never silently misses a record. */
async function all(path, token) {
  const rows = [];
  for (let page = 1; ; page += 1) {
    const separator = path.includes('?') ? '&' : '?';
    const payload = await envelope('GET', `${path}${separator}page=${page}&pageSize=100`, { token });
    rows.push(...payload.data);
    if (!payload.meta || page >= payload.meta.totalPages) return rows;
  }
}

/**
 * Warehouse inventory answers with { warehouse, items } rather than a bare
 * array, so its pages are unwrapped separately from the generic reader.
 */
async function allInventory(warehouseId, token) {
  const rows = [];
  for (let page = 1; ; page += 1) {
    const payload = await envelope('GET', `/warehouses/${warehouseId}/inventory?page=${page}&pageSize=100`, {
      token,
    });
    rows.push(...(payload.data.items ?? []));
    if (!payload.meta || page >= payload.meta.totalPages) return rows;
  }
}

async function signIn(email) {
  const { token } = await post('/auth/login', undefined, { email, password: PASSWORD });
  return token.accessToken;
}

/** Runs `fn` over `items` with at most `limit` in flight at once. */
async function mapPool(items, limit, fn) {
  let cursor = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    for (;;) {
      const index = cursor++;
      if (index >= items.length) return;
      await fn(items[index], index);
    }
  });
  await Promise.all(workers);
}

// ------------------------------------------------------------------
// Reference data the generated book is built from
// ------------------------------------------------------------------

const EXTRA_REPS = [
  { name: 'Nadia Farouk', email: 'rep3@dealflow360.test', team: 'Enterprise Sales' },
  { name: 'Tomas Lindqvist', email: 'rep4@dealflow360.test', team: 'Mid-Market Sales' },
  { name: 'Grace Mwangi', email: 'rep5@dealflow360.test', team: 'Enterprise Sales' },
  { name: 'Hugo Bernard', email: 'rep6@dealflow360.test', team: 'Mid-Market Sales' },
];

/**
 * Company names are assembled rather than listed, so the book can grow without
 * a hand-written roster and still read like real accounts rather than
 * "Customer 37".
 */
const COMPANY_FIRST = [
  'Northwind', 'Aurora', 'Kestrel', 'Blue Harbor', 'Vantage', 'Redwood', 'Solstice',
  'Ironclad', 'Meridian', 'Copperline', 'Halcyon', 'Bright Anvil', 'Silverpine',
  'Trailhead', 'Lakeshore', 'Granite', 'Summit Ridge', 'Verdant', 'Compass Rose',
  'Fairweather', 'Quarry', 'Longbow', 'Tidewater', 'Cobalt', 'Wexford', 'Ardent',
  'Foundry', 'Beacon Hill', 'Marlowe', 'Sandpiper',
];

const COMPANY_LAST = [
  'Manufacturing', 'Logistics', 'Health Group', 'Systems', 'Analytics', 'Retail Group',
  'Energy', 'Financial', 'Media', 'Robotics', 'Foods', 'Textiles', 'Aviation',
  'Diagnostics', 'Interiors', 'Marine', 'Rail', 'Pharma', 'Networks', 'Studios',
];

const CONTACT_FIRST = [
  'Amara', 'Dev', 'Elena', 'Farid', 'Hana', 'Ines', 'Jonas', 'Kaito', 'Lucia', 'Mateo',
  'Nina', 'Omar', 'Petra', 'Rafael', 'Sofia', 'Theo', 'Uma', 'Viktor', 'Wren', 'Yusuf',
];

const CONTACT_LAST = [
  'Adeyemi', 'Bianchi', 'Castellanos', 'Dubois', 'Eriksson', 'Fitzgerald', 'Gupta',
  'Halvorsen', 'Ibrahim', 'Jansen', 'Kowalski', 'Lindgren', 'Moreau', 'Nakamura',
  'Okonkwo', 'Petrov', 'Quintero', 'Rasmussen', 'Sandoval', 'Tanaka',
];

const CITIES = [
  ['12 Kingsway', 'Springfield'], ['400 Harbour Road', 'Eastport'], ['9 Range Street', 'Westford'],
  ['77 Mill Lane', 'Ashford'], ['210 Foundry Way', 'Northgate'], ['5 Cathedral Close', 'Wells'],
  ['31 Riverside Drive', 'Brookvale'], ['144 Orchard Street', 'Marlow'],
];

/** Reads the catalogue and the governance ceilings once. */
async function loadReference(tokens) {
  const [products, tiers, categoryCeilings] = await Promise.all([
    all('/products', tokens.admin),
    get('/discount-tiers', tokens.admin),
    get('/discount-tiers/category-ceilings', tokens.admin),
  ]);

  const active = products.filter((p) => p.isActive);
  if (active.length === 0) throw new Error('No active products. Run the database seed first.');

  return {
    products: active,
    tierCeiling: new Map(tiers.map((t) => [t.customerTierId, Number(t.maxDiscountPercent)])),
    categoryCeiling: new Map(categoryCeilings.map((c) => [c.categoryId, Number(c.maxDiscountPercent)])),
  };
}

// ------------------------------------------------------------------
// People and accounts
// ------------------------------------------------------------------

/**
 * Six reps rather than two. A pipeline of this size split between two people
 * makes the per-rep report a two-bar chart and every leaderboard trivial.
 */
async function ensureSalesReps(tokens) {
  const [existing, teams] = await Promise.all([
    all('/users?role=SALES_REP', tokens.admin),
    all('/sales-teams', tokens.admin),
  ]);
  const byEmail = new Set(existing.map((u) => u.email));
  const teamId = (name) => teams.find((t) => t.name === name)?.id ?? null;

  let created = 0;
  for (const rep of EXTRA_REPS) {
    if (byEmail.has(rep.email)) continue;
    await post('/users', tokens.admin, {
      name: rep.name,
      email: rep.email,
      password: PASSWORD,
      role: 'SALES_REP',
      salesTeamId: teamId(rep.team),
    });
    created += 1;
  }

  const reps = await all('/users?role=SALES_REP', tokens.admin);
  return { reps: reps.filter((r) => r.isActive !== false), created };
}

/**
 * Grows the customer book to `target` accounts, spread across the three tiers
 * and shared out between the reps. Tier matters commercially: it decides the
 * price list a quotation resolves against and the ceiling that governs it, so
 * a realistic spread is what makes the governance screens worth looking at.
 */
async function ensureCustomers(tokens, reps, target) {
  const [existing, tiers] = await Promise.all([
    all('/customers', tokens.admin),
    all('/customer-tiers', tokens.admin),
  ]);
  const tierByCode = new Map(tiers.map((t) => [t.code, t]));
  if (tiers.length === 0) throw new Error('No customer tiers found. Run the database seed first.');
  const fallbackTier = tiers[0];

  const taken = new Set(existing.map((c) => c.email));
  let created = 0;

  for (let i = existing.length; i < target; i += 1) {
    const company = `${pick(COMPANY_FIRST)} ${pick(COMPANY_LAST)}`;
    const contact = `${pick(CONTACT_FIRST)} ${pick(CONTACT_LAST)}`;
    const slug = company.toLowerCase().replace(/[^a-z]+/g, '-').replace(/^-|-$/g, '');
    const email = `buying+${slug}-${i}@demo-accounts.test`;
    if (taken.has(email)) continue;
    taken.add(email);

    // Gold is the smallest tier and Bronze the largest, which is the shape a
    // real book has: a few strategic accounts and a long tail.
    const code = chance(0.18) ? 'GOLD' : chance(0.45) ? 'SILVER' : 'BRONZE';
    const [street, city] = pick(CITIES);
    const address = `${street}, ${city}`;

    await post('/customers', tokens.admin, {
      name: contact,
      email,
      companyName: company,
      phone: `+1-555-${between(1000, 9999)}`,
      customerTierId: (tierByCode.get(code) ?? fallbackTier).id,
      assignedSalesRepId: pick(reps).id,
      billingAddress: address,
      shippingAddress: address,
      // A small share are dormant, so the customer screen has something to
      // filter and the inactive badge appears somewhere real.
      isActive: !chance(0.06),
    });
    created += 1;
  }

  const customers = await all('/customers', tokens.admin);
  return { customers: customers.filter((c) => c.isActive !== false), created };
}

/**
 * Tops up the warehouses.
 *
 * The seed keeps stock deliberately thin so a single demo order can show a
 * split shipment and a backorder. At this volume that same thinness would
 * backorder almost everything, so hardware is restocked to a level that
 * absorbs the confirmed orders — except the router, which is left scarce on
 * purpose. The backorder story is worth keeping.
 */
async function topUpInventory(tokens, products) {
  const warehouses = await all('/warehouses', tokens.admin);
  const wanted = { 'HW-LAPTOP-001': 4000, 'HW-MON-001': 3000, 'HW-NET-001': 220 };
  let adjusted = 0;

  for (const warehouse of warehouses) {
    const inventory = await allInventory(warehouse.id, tokens.ops);
    // Stock is held per configuration, so the base row and each variant row
    // are counted separately — as allocation counts them.
    const onHand = new Map(
      inventory.map((i) => [`${i.productId}::${i.productVariantId ?? 'BASE'}`, Number(i.quantityOnHand)]),
    );

    for (const [sku, level] of Object.entries(wanted)) {
      const product = products.find((p) => p.sku === sku);
      if (!product) continue;

      // The base configuration, plus every variant in its own right. A
      // quotation line for the 512GB laptop draws only on 512GB stock, so
      // leaving the variants empty would backorder every one of them.
      const targets = [
        { variantId: null, level },
        ...(product.variants ?? []).map((v) => ({ variantId: v.id, level: Math.round(level / 3) })),
      ];

      for (const target of targets) {
        const delta = target.level - (onHand.get(`${product.id}::${target.variantId ?? 'BASE'}`) ?? 0);
        if (delta <= 0) continue;
        await post(`/warehouses/${warehouse.id}/inventory/adjust`, tokens.ops, {
          productId: product.id,
          productVariantId: target.variantId,
          delta,
          reason: 'Demo dataset stock replenishment.',
        });
        adjusted += 1;
      }
    }
  }

  return adjusted;
}

// ------------------------------------------------------------------
// The plan
// ------------------------------------------------------------------

/**
 * Where the book should end up.
 *
 * Weights are shares of the total, not counts, so COUNT can be changed without
 * touching them. The shape is deliberately weighted towards closed business: a
 * demo needs orders to fulfil, invoices to settle and subscriptions to bill,
 * and all three only exist downstream of a confirmed deal.
 *
 * `band` decides how the discounts are set relative to the governing ceiling,
 * which is what actually determines whether the quotation needs no approval, a
 * manager, or a manager and then finance.
 */
const STAGES = [
  { stage: 'draft', weight: 14, band: 'within' },
  { stage: 'draft', weight: 4, band: 'manager' },
  { stage: 'submitted', weight: 11, band: 'manager' },
  { stage: 'submitted', weight: 4, band: 'finance' },
  { stage: 'returned', weight: 5, band: 'finance' },
  { stage: 'rejected', weight: 5, band: 'finance' },
  { stage: 'approved', weight: 11, band: 'within' },
  { stage: 'sent', weight: 9, band: 'within' },
  { stage: 'negotiating', weight: 8, band: 'manager' },
  { stage: 'confirmed', weight: 8, band: 'within' },
  { stage: 'invoiced', weight: 8, band: 'within' },
  { stage: 'part-paid', weight: 5, band: 'manager' },
  { stage: 'paid', weight: 8, band: 'within' },
];

/**
 * Line templates, so a quotation reads as a real order rather than a random
 * basket: hardware refreshes buy monitors alongside laptops, and a services
 * engagement carries support.
 */
const BASKETS = [
  { name: 'Laptop refresh', skus: ['HW-LAPTOP-001', 'HW-MON-001'], quantity: [4, 40] },
  { name: 'Workstation bundle', skus: ['HW-LAPTOP-001', 'HW-MON-001', 'SV-SETUP-001'], quantity: [2, 24] },
  { name: 'Network upgrade', skus: ['HW-NET-001', 'SV-SETUP-001'], quantity: [2, 12] },
  { name: 'Cloud rollout', skus: ['SB-CLOUD-001', 'SV-SUPPORT-001'], quantity: [10, 180] },
  { name: 'Managed service', skus: ['SV-SUPPORT-001', 'SV-SETUP-001'], quantity: [3, 30] },
  { name: 'Display estate', skus: ['HW-MON-001'], quantity: [6, 60] },
  { name: 'Full stack', skus: ['HW-LAPTOP-001', 'HW-MON-001', 'SB-CLOUD-001', 'SV-SUPPORT-001'], quantity: [5, 45] },
];

/** Expands the weighted stage table into exactly `count` specs. */
function planStages(count) {
  const total = STAGES.reduce((sum, s) => sum + s.weight, 0);
  const plan = [];
  for (const entry of STAGES) {
    for (let i = 0; i < Math.round((entry.weight / total) * count); i += 1) plan.push(entry);
  }
  // Rounding rarely lands exactly on the target; the remainder is topped up
  // with drafts and any overshoot trimmed from the end.
  while (plan.length < count) plan.push(STAGES[0]);
  return shuffled(plan.slice(0, count));
}

/**
 * Turns a stage into a concrete quotation.
 *
 * The discount on each line is set relative to the ceiling that will actually
 * govern it — MIN(tier ceiling, category ceiling) — so a "within policy"
 * quotation is genuinely within policy and a "finance" one genuinely routes to
 * finance, whatever those ceilings happen to be configured as. Hard-coding
 * percentages here would silently stop working the moment someone edits a
 * ceiling on the governance screen.
 */
function composeQuotation(entry, customer, reference) {
  const basket = pick(BASKETS);
  const tierCeiling = reference.tierCeiling.get(customer.customerTierId) ?? 5;
  const lines = [];

  for (const sku of basket.skus) {
    // Not every basket line appears on every quotation, so two deals from the
    // same template still differ.
    if (lines.length > 0 && chance(0.25)) continue;
    const product = reference.products.find((p) => p.sku === sku);
    if (!product) continue;

    const ceiling = Math.min(tierCeiling, reference.categoryCeiling.get(product.categoryId) ?? tierCeiling);
    const discount =
      entry.band === 'within'
        ? Math.max(0, ceiling - between(0, 3))
        : entry.band === 'manager'
          ? ceiling + between(2, 6)
          : ceiling + between(14, 28);

    // Where a product ships in several configurations, most deals take one
    // rather than the standard build. It also leaves the upsell panel with
    // real upgrades to offer, since those are derived from what a line is
    // currently sitting on.
    const variants = product.variants ?? [];
    const variantId = variants.length > 0 && chance(0.65) ? pick(variants).id : null;

    lines.push({
      productId: product.id,
      ...(variantId ? { productVariantId: variantId } : {}),
      quantity: between(basket.quantity[0], basket.quantity[1]),
      // The API caps a discount at 99. Nothing here should reach it, but a
      // generous ceiling plus a wide band must not produce an invalid request.
      discountPercent: Math.min(99, discount),
    });
  }

  if (lines.length === 0) {
    lines.push({ productId: pick(reference.products).id, quantity: between(1, 10), discountPercent: 0 });
  }

  return lines;
}

// ------------------------------------------------------------------
// Driving one quotation to its stage
// ------------------------------------------------------------------

/** Walks whichever approval chain the workflow asked for. */
async function clearApprovals(quotationId, tokens, verdict) {
  for (const [role, token] of [
    ['sales manager', tokens.manager],
    ['finance', tokens.finance],
  ]) {
    const pending = (await all(`/approvals?quotationId=${quotationId}&status=PENDING`, token))[0];
    if (!pending) continue;

    if (verdict === 'approve') {
      await post(`/approvals/${pending.id}/approve`, token, {
        reason: `Reviewed by the ${role} and accepted against the agreed commercial terms.`,
      });
      continue;
    }

    // A rejection or a return ends the walk: the quotation leaves the queue.
    await post(`/approvals/${pending.id}/${verdict === 'reject' ? 'reject' : 'return'}`, token, {
      reason:
        verdict === 'reject'
          ? 'The discount cannot be justified at this margin. Declined.'
          : 'Please rework the discount to within the governing ceiling and resubmit.',
    });
    return;
  }
}

/**
 * Confirms the quotation, then takes the resulting order and invoice as far as
 * the stage asks. Allocation happens on confirmation; shipping and payment are
 * driven here.
 */
async function settle(stage, quotationId, repToken, tokens) {
  const confirmed = await post(`/quotations/${quotationId}/confirm`, repToken, {});
  const orderId = confirmed.order.id;
  if (stage === 'confirmed') return orderId;

  // Ship whatever allocation managed to reserve. A backordered line stays
  // outstanding, which is the picture the fulfilment screen exists to show.
  if (stage === 'paid' || stage === 'invoiced') {
    try {
      await post(`/orders/${orderId}/ship`, tokens.ops, {});
    } catch (err) {
      // Nothing allocated — an entirely backordered order. Not a failure.
      if (err.status !== 409 && err.status !== 422) throw err;
    }
  }

  // "invoiced" leaves the invoice open on purpose, so the finance screens have
  // receivables rather than a book that is entirely settled.
  if (stage === 'invoiced') return orderId;

  for (const invoice of await all(`/invoices?orderId=${orderId}`, tokens.finance)) {
    const due = Number(invoice.amountDue);
    if (due <= 0) continue;
    const amount = stage === 'part-paid' ? Math.round(due * (0.3 + random() * 0.4) * 100) / 100 : due;
    if (amount <= 0) continue;

    await post(`/invoices/${invoice.id}/payments`, tokens.finance, {
      amount,
      paymentMethod: pick(['BANK_TRANSFER', 'CREDIT_CARD', 'ACH', 'CHEQUE']),
      reference: `DEMO-${invoice.invoiceNumber}`,
    });
  }

  return orderId;
}

const NEGOTIATION_MESSAGES = [
  'We can commit this quarter if the discount improves.',
  'Budget approval needs a better number on the hardware lines.',
  'Happy with the scope. The price is the last thing to settle.',
  'A competing quote came in lower. Can you match it?',
  'We would increase the volume for a deeper discount.',
  'Finance has asked us to bring this under the approved threshold.',
];

/**
 * Builds one quotation and drives it to its target stage. Returns what the
 * closing passes need to know about it.
 */
async function buildOne(spec, tokens) {
  const repToken = tokens.reps.get(spec.customer.assignedSalesRepId) ?? tokens.admin;

  const quote = await post('/quotations', repToken, {
    customerId: spec.customer.id,
    currency: spec.currency,
    validUntil: new Date(spec.createdAt.getTime() + between(21, 60) * DAY).toISOString(),
    lines: spec.lines,
  });

  const record = {
    id: quote.id,
    number: quote.quotationNumber,
    customerId: spec.customer.id,
    stage: spec.stage,
    createdAt: spec.createdAt,
    orderId: null,
    negotiate: null,
  };

  if (spec.stage === 'draft') return record;

  await post(`/quotations/${quote.id}/submit`, repToken, {});
  if (spec.stage === 'submitted') return record;

  if (spec.stage === 'returned' || spec.stage === 'rejected') {
    await clearApprovals(quote.id, tokens, spec.stage === 'rejected' ? 'reject' : 'return');
    return record;
  }

  await clearApprovals(quote.id, tokens, 'approve');
  if (spec.stage === 'approved') return record;

  await post(`/quotations/${quote.id}/send`, repToken, {});
  if (spec.stage === 'sent') return record;

  if (spec.stage === 'negotiating') {
    // Raised in the closing pass; see the note at the top of the file on why
    // this one thing does not go through the portal API.
    const full = await get(`/quotations/${quote.id}`, tokens.admin);
    const line = full.lines[0];
    record.negotiate = {
      // Most asks are about one line; the rest are about the whole quotation,
      // so both scopes appear on the negotiation screens.
      lineId: chance(0.7) ? (line?.id ?? null) : null,
      requestedDiscountPercent: Math.min(99, Math.round(Number(line?.discountPercent ?? 10)) + between(4, 12)),
      message: pick(NEGOTIATION_MESSAGES),
    };
    return record;
  }

  record.orderId = await settle(spec.stage, quote.id, repToken, tokens);
  return record;
}

// ------------------------------------------------------------------
// Closing passes
// ------------------------------------------------------------------

/**
 * Raises the customer change requests.
 *
 * Mirrors negotiation.service.createNegotiation: the request row, the
 * quotation moved to UNDER_NEGOTIATION, and an audit entry carrying no staff
 * user, because the actor is the customer rather than anyone internal.
 */
async function writeNegotiations(prisma, records) {
  const wanted = records.filter((r) => r.negotiate);

  for (const record of wanted) {
    const askedAt = new Date(record.createdAt.getTime() + between(2, 9) * DAY);

    const request = await prisma.negotiationRequest.create({
      data: {
        quotationId: record.id,
        customerId: record.customerId,
        quotationLineId: record.negotiate.lineId,
        requestedDiscountPercent: record.negotiate.requestedDiscountPercent,
        message: record.negotiate.message,
        status: 'OPEN',
        lastActor: 'CUSTOMER',
        createdAt: askedAt,
      },
    });

    await prisma.quotation.update({ where: { id: record.id }, data: { status: 'UNDER_NEGOTIATION' } });

    await prisma.auditLog.create({
      data: {
        userId: null,
        entityType: 'NEGOTIATION_REQUEST',
        entityId: request.id,
        action: 'CUSTOMER_NEGOTIATION_OPENED',
        newValues: {
          quotationId: record.id,
          customerId: record.customerId,
          requestedDiscountPercent: record.negotiate.requestedDiscountPercent,
          requestedQuantity: null,
        },
        reason: record.negotiate.message,
        createdAt: askedAt,
      },
    });
  }

  return wanted.length;
}

const SETTLED_STAGES = ['confirmed', 'invoiced', 'part-paid', 'paid'];
const SENT_STAGES = ['sent', 'negotiating', ...SETTLED_STAGES];

/**
 * Spreads the book back over time.
 *
 * Only timestamps are touched — no amount, status or relationship is altered.
 * Each quotation keeps its own internally consistent order: it was created,
 * then updated, and everything downstream of it happened after it.
 *
 * Raw SQL rather than the Prisma client, because `updated_at` is an
 * `@updatedAt` column: the client stamps it with the current time on every
 * write and would discard the value being set here. `updated_at` is the one
 * that matters most — deal health and the stalled-deal detector both measure
 * their age from it.
 */
async function backdate(prisma, records) {
  let moved = 0;

  for (const record of records) {
    const created = record.createdAt;
    // A closed deal has had more happen to it, so it has travelled further
    // from its creation date than a draft nobody has touched since.
    const settled = SETTLED_STAGES.includes(record.stage);
    const updated = new Date(
      Math.min(Date.now(), created.getTime() + between(settled ? 4 : 0, settled ? 25 : 14) * DAY),
    );
    const sentAt = SENT_STAGES.includes(record.stage)
      ? new Date(created.getTime() + between(1, 6) * DAY)
      : null;

    await prisma.$executeRaw`
      UPDATE quotations
         SET created_at = ${created},
             updated_at = ${updated},
             sent_at = COALESCE(${sentAt}::timestamptz, sent_at),
             confirmed_at = CASE WHEN ${settled} THEN ${updated}::timestamptz ELSE confirmed_at END
       WHERE id = ${record.id}::uuid`;

    await prisma.$executeRaw`
      UPDATE quotation_lines
         SET created_at = ${created}, updated_at = ${updated}
       WHERE quotation_id = ${record.id}::uuid`;

    if (record.orderId) {
      await prisma.$executeRaw`
        UPDATE orders SET created_at = ${updated}, updated_at = ${updated}
         WHERE id = ${record.orderId}::uuid`;

      // The invoice keeps its 30-day term relative to its new issue date, so
      // an old unpaid invoice becomes genuinely overdue rather than merely
      // looking old.
      await prisma.$executeRaw`
        UPDATE invoices
           SET created_at = ${updated},
               updated_at = ${updated},
               issued_at = COALESCE(issued_at, ${updated}::timestamptz),
               due_date = ${updated}::timestamptz + interval '30 days'
         WHERE order_id = ${record.orderId}::uuid`;

      await prisma.$executeRaw`
        UPDATE payments p
           SET paid_at = ${new Date(updated.getTime() + between(1, 21) * DAY)},
               created_at = ${updated},
               updated_at = ${updated}
          FROM invoices i
         WHERE p.invoice_id = i.id AND i.order_id = ${record.orderId}::uuid`;

      await prisma.$executeRaw`
        UPDATE subscriptions SET created_at = ${updated}, updated_at = ${updated}
         WHERE order_id = ${record.orderId}::uuid`;
    }

    moved += 1;
  }

  return moved;
}

// ------------------------------------------------------------------
// Main
// ------------------------------------------------------------------

async function main() {
  const started = Date.now();
  console.log(`DealFlow360 demo dataset — target ${COUNT} quotations\n`);
  process.stdout.write(`  connecting to ${API}... `);

  // Only four sign-ins here, and they run one at a time: the login route is
  // rate limited by design, and this script must not be what trips it.
  const tokens = {};
  for (const [key, email] of Object.entries({
    admin: 'admin@dealflow360.test',
    manager: 'manager@dealflow360.test',
    finance: 'finance@dealflow360.test',
    ops: 'ops@dealflow360.test',
  })) {
    tokens[key] = await signIn(email);
  }
  console.log('ok');

  process.stdout.write('  reference data... ');
  const reference = await loadReference(tokens);
  console.log(`${reference.products.length} active products`);

  process.stdout.write('  sales representatives... ');
  const { reps, created: newReps } = await ensureSalesReps(tokens);
  console.log(`${reps.length} total (${newReps} created)`);

  process.stdout.write('  customer book... ');
  const { customers, created: newCustomers } = await ensureCustomers(tokens, reps, CUSTOMER_TARGET);
  console.log(`${customers.length} active (${newCustomers} created)`);
  if (customers.length === 0) throw new Error('No active customers to quote against.');

  // Reps act as themselves, so ownership — and therefore who can see what — is
  // real rather than everything being raised by an administrator.
  tokens.reps = new Map();
  for (const rep of reps) {
    try {
      tokens.reps.set(rep.id, await signIn(rep.email));
    } catch {
      // A rep seeded outside this script may not share the demo password.
      // Their quotations are raised by admin instead, which still attributes
      // them correctly through the customer's assigned rep.
    }
  }

  process.stdout.write('  warehouse stock... ');
  console.log(`${await topUpInventory(tokens, reference.products)} stock lines topped up`);

  // Non-USD quotations need a published exchange rate. If the rate provider is
  // unreachable — an offline demo machine — the whole book stays in USD rather
  // than failing four hundred times over.
  let currencies = ['USD'];
  try {
    await get('/exchange-rates?base=USD', tokens.admin);
    currencies = ['USD', 'USD', 'USD', 'USD', 'EUR', 'GBP', 'INR', 'AUD'];
    console.log('  exchange rates available — building a multi-currency book');
  } catch {
    console.log('  no exchange rates available — building a USD-only book');
  }

  const specs = planStages(COUNT).map((entry) => {
    const customer = pick(customers);
    return {
      stage: entry.stage,
      customer,
      lines: composeQuotation(entry, customer, reference),
      currency: pick(currencies),
      // Recent deals outnumber old ones, which is what an active book looks
      // like: squaring the random draw weights the dates towards today.
      createdAt: new Date(Date.now() - Math.floor(random() ** 2 * SPREAD_DAYS) * DAY - between(0, 23) * HOUR),
    };
  });

  console.log(`\n  building ${specs.length} quotations at concurrency ${CONCURRENCY}...`);

  const records = [];
  const failures = [];
  let done = 0;

  await mapPool(specs, CONCURRENCY, async (spec) => {
    try {
      records.push(await buildOne(spec, tokens));
    } catch (err) {
      failures.push({ stage: spec.stage, message: err.message });
    }
    done += 1;
    if (done % 20 === 0 || done === specs.length) {
      process.stdout.write(`\r    ${done}/${specs.length} built, ${failures.length} failed   `);
    }
  });
  console.log('');

  const prisma = new PrismaClient();
  try {
    process.stdout.write('  customer change requests... ');
    console.log(`${await writeNegotiations(prisma, records)} raised`);

    if (SKIP_BACKDATE) {
      console.log('  backdating skipped (SKIP_BACKDATE=1)');
    } else {
      process.stdout.write(`  spreading the book over ${SPREAD_DAYS} days... `);
      console.log(`${await backdate(prisma, records)} quotations dated`);
    }
  } finally {
    await prisma.$disconnect();
  }

  // Now that invoices carry real issue dates, the ones that have run past
  // their term can be flagged. Idempotent, so it is safe on a re-run.
  process.stdout.write('  flagging overdue invoices... ');
  const overdue = await post('/billing/mark-overdue', tokens.finance, {});
  console.log(`${overdue.updated} marked overdue`);

  // Deal health and anomaly detection both measure how long a deal has sat
  // still, so they only mean anything once the dates above are in place.
  process.stdout.write('  scoring deal health and scanning for anomalies... ');
  const scored = await post('/deal-health/refresh', tokens.admin, {});
  const alerts = await post('/anomalies/scan', tokens.admin, {});
  console.log(`${scored.refreshed} scored, ${alerts.alertsRaised} alerts raised`);

  const report = await get('/reports/sales?displayCurrency=USD', tokens.admin).catch(() => null);
  if (report?.byStatus?.length) {
    console.log('\nPipeline now holds:');
    for (const row of [...report.byStatus].sort((a, b) => b.count - a.count)) {
      console.log(`  ${String(row.count).padStart(5)}  ${row.status}`);
    }
  }

  if (failures.length) {
    console.log(`\n${failures.length} quotations could not be built. First few reasons:`);
    for (const f of failures.slice(0, 5)) console.log(`  ${f.stage}: ${f.message}`);
  }

  console.log(
    `\n${records.length}/${specs.length} quotations ready in ${Math.round((Date.now() - started) / 1000)}s.`,
  );
}

main().catch((err) => {
  console.error(`\nCould not build the demo dataset: ${err.message}`);
  console.error('Is the API running, and has the database been seeded?');
  process.exit(1);
});
