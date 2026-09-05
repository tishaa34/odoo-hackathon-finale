/**
 * Builds a demonstrable pipeline on top of the seeded catalogue.
 *
 * Everything is created through the API rather than written to the database, so
 * pricing, discount ceilings, blended risk, approval routing, orders, invoices
 * and subscriptions are all produced by the real business logic. Re-running is
 * safe: it adds a fresh set of quotations, it does not edit existing ones.
 *
 *   node scripts/demo-quotations.mjs
 *   API_URL=http://localhost:4000/api/v1 node scripts/demo-quotations.mjs
 */

const API = (process.env.API_URL ?? 'http://127.0.0.1:4000/api/v1').replace(/\/$/, '');
const PASSWORD = process.env.DEMO_PASSWORD ?? 'DealFlow2026!';

const USERS = {
  // Lookups run as admin because a rep only sees the customers they own.
  admin: 'admin@dealflow360.test',
  rep: 'rep@dealflow360.test',
  rep2: 'rep2@dealflow360.test',
  manager: 'manager@dealflow360.test',
  finance: 'finance@dealflow360.test',
};

class ApiError extends Error {
  constructor(method, path, status, body) {
    super(`${method} ${path} -> ${status}: ${body?.error?.message ?? JSON.stringify(body)}`);
    this.status = status;
  }
}

async function call(method, path, { token, body } = {}) {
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
  return payload.data;
}

const get = (path, token) => call('GET', path, { token });
const post = (path, token, body) => call('POST', path, { token, body });

async function signIn(email) {
  const { token } = await post('/auth/login', undefined, { email, password: PASSWORD });
  return token.accessToken;
}

/** Reads every page so lookups do not silently miss records. */
async function all(path, token) {
  const rows = [];
  for (let page = 1; ; page += 1) {
    const separator = path.includes('?') ? '&' : '?';
    const res = await fetch(`${API}${path}${separator}page=${page}&pageSize=100`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const payload = await res.json();
    if (!res.ok) throw new ApiError('GET', path, res.status, payload);
    rows.push(...payload.data);
    if (!payload.meta || page >= payload.meta.totalPages) return rows;
  }
}

const byName = (rows, name, label) => {
  const found = rows.find((r) => r.name === name || r.companyName === name);
  if (!found) {
    throw new Error(`${label} "${name}" is not in the seeded data. Run the database seed first.`);
  }
  return found;
};

/** Approves through whichever chain the workflow asked for. */
async function clearApprovals(quotationId, tokens) {
  const stages = [
    ['sales manager', tokens.manager],
    ['finance', tokens.finance],
  ];
  for (const [role, token] of stages) {
    const pending = (await all(`/approvals?quotationId=${quotationId}&status=PENDING`, token))[0];
    if (!pending) continue;
    await post(`/approvals/${pending.id}/approve`, token, {
      reason: `Reviewed and accepted by ${role} for the demo dataset.`,
    });
  }
}

async function main() {
  process.stdout.write(`Connecting to ${API}... `);
  const tokens = Object.fromEntries(
    await Promise.all(
      Object.entries(USERS).map(async ([key, email]) => [key, await signIn(email)]),
    ),
  );
  console.log('ok\n');

  const [customers, products] = await Promise.all([
    all('/customers', tokens.admin),
    all('/products', tokens.admin),
  ]);

  const customer = (name) => byName(customers, name, 'Customer').id;
  const product = (name) => byName(products, name, 'Product').id;

  const ACME = customer('Acme Corporation');
  const BETA = customer('Beta Industries Ltd');
  const CIRRUS = customer('Cirrus Logistics GmbH');
  const DELTA = customer('Delta Health Group');

  const LAPTOP = product('ProBook 14 Laptop');
  const MONITOR = product('UltraWide 34" Monitor');
  const ROUTER = product('Edge Router X200');
  const SETUP = product('Onboarding & Setup Service');
  const SUPPORT = product('Premium Support Service');
  const CLOUD = product('Cloud Workspace Subscription');

  const validUntil = new Date(Date.now() + 30 * 86_400_000).toISOString();

  /**
   * Each entry states the story it tells on screen. `stage` is the furthest
   * point the workflow should be driven to.
   */
  const scenarios = [
    {
      label: 'Draft, entirely within policy',
      stage: 'draft',
      rep: 'rep',
      customerId: ACME,
      lines: [
        { productId: LAPTOP, quantity: 8, discountPercent: 10 },
        { productId: MONITOR, quantity: 8, discountPercent: 8 },
      ],
    },
    {
      label: 'Draft breaching the services ceiling',
      stage: 'draft',
      rep: 'rep',
      customerId: BETA,
      lines: [
        { productId: ROUTER, quantity: 4, discountPercent: 9 },
        { productId: SETUP, quantity: 2, discountPercent: 16 },
      ],
    },
    {
      label: 'Awaiting sales manager approval',
      stage: 'submitted',
      rep: 'rep',
      customerId: ACME,
      lines: [
        { productId: LAPTOP, quantity: 12, discountPercent: 12 },
        { productId: SETUP, quantity: 1, discountPercent: 18 },
      ],
    },
    {
      label: 'High risk, sales manager then finance',
      stage: 'submitted',
      rep: 'rep2',
      customerId: CIRRUS,
      lines: [
        { productId: LAPTOP, quantity: 6, discountPercent: 25 },
        { productId: SETUP, quantity: 2, discountPercent: 30 },
        { productId: SUPPORT, quantity: 3, discountPercent: 22 },
      ],
    },
    {
      label: 'Approved and waiting to be sent',
      stage: 'approved',
      rep: 'rep2',
      customerId: DELTA,
      lines: [
        { productId: MONITOR, quantity: 10, discountPercent: 12 },
        { productId: SETUP, quantity: 1, discountPercent: 14 },
      ],
    },
    {
      label: 'With the customer, who has asked for more',
      stage: 'negotiating',
      rep: 'rep',
      customerId: ACME,
      counter: {
        discountPercent: 22,
        message: 'We can commit this quarter at a deeper discount on the laptops.',
      },
      lines: [
        { productId: LAPTOP, quantity: 15, discountPercent: 13 },
        { productId: SUPPORT, quantity: 6, discountPercent: 9 },
      ],
    },
    {
      label: 'Confirmed, invoiced and paid',
      stage: 'paid',
      rep: 'rep',
      customerId: ACME,
      lines: [
        { productId: LAPTOP, quantity: 10, discountPercent: 11 },
        { productId: CLOUD, quantity: 25, discountPercent: 8 },
      ],
    },
    {
      label: 'Confirmed, invoice still outstanding',
      stage: 'confirmed',
      rep: 'rep2',
      customerId: DELTA,
      lines: [
        { productId: ROUTER, quantity: 5, discountPercent: 10 },
        { productId: SUPPORT, quantity: 4, discountPercent: 8 },
      ],
    },
  ];

  let built = 0;

  for (const s of scenarios) {
    const token = tokens[s.rep];
    const quote = await post('/quotations', token, {
      customerId: s.customerId,
      currency: 'USD',
      validUntil,
      lines: s.lines,
    });

    const reach = async () => {
      if (s.stage === 'draft') return;

      await post(`/quotations/${quote.id}/submit`, token, {});
      if (s.stage === 'submitted') return;

      await clearApprovals(quote.id, tokens);
      if (s.stage === 'approved') return;

      await post(`/quotations/${quote.id}/send`, token, {});

      if (s.stage === 'negotiating') {
        // The counter-offer is raised as the customer, through the portal.
        const portal = await post('/auth/portal-tokens', token, { customerId: s.customerId });
        const email = customers.find((c) => c.id === s.customerId).email;
        const session = await post('/portal/auth', undefined, {
          email,
          token: portal.accessToken,
        });
        const portalToken = session.token.accessToken;
        const visible = await all('/portal/quotations', portalToken);
        const mine = visible.find((q) => q.id === quote.id);
        await post(`/portal/quotations/${quote.id}/negotiations`, portalToken, {
          quotationLineId: mine?.lines?.[0]?.id,
          requestedDiscountPercent: s.counter.discountPercent,
          message: s.counter.message,
        });
        return;
      }

      const confirmed = await post(`/quotations/${quote.id}/confirm`, token, {});
      if (s.stage === 'confirmed') return;

      // Settle the invoice in full so the dashboard shows a completed deal.
      const invoices = await all('/invoices', tokens.finance);
      const outstanding = invoices.filter(
        (i) => i.orderId === confirmed.order.id && Number(i.amountDue) > 0,
      );
      for (const invoice of outstanding) {
        await post(`/invoices/${invoice.id}/payments`, tokens.finance, {
          amount: Number(invoice.amountDue),
          paymentMethod: 'BANK_TRANSFER',
          reference: `DEMO-${invoice.invoiceNumber}`,
        });
      }
    };

    try {
      await reach();
      // Read back as admin, not as the manager. A draft is unfinished work and
      // is deliberately invisible to every role but its author's and admin, so
      // a manager read would 404 on the two draft scenarios and report a
      // failure for quotations that were in fact created correctly.
      const final = await get(`/quotations/${quote.id}`, tokens.admin);
      built += 1;
      console.log(`  ${final.quotationNumber}  ${final.status.padEnd(22)}${s.label}`);
    } catch (err) {
      console.error(`  ${quote.quotationNumber}  FAILED                ${s.label}`);
      console.error(`      ${err.message}`);
    }
  }

  // The seed scores deal health and scans for anomalies before this script
  // runs, so at that point there is no pipeline to look at and both tables
  // are empty. Re-running them here is what puts figures on the deal health
  // dashboard; without it a fresh install shows nothing under stalled deals,
  // discount anomalies or delivery slippage.
  process.stdout.write('  scoring deal health and scanning for anomalies... ');
  const scored = await post('/deal-health/refresh', tokens.admin, {});
  const alerts = await post('/anomalies/scan', tokens.admin, {});
  console.log(
    `${scored.refreshed} deals scored, ${alerts.alertsRaised} alerts raised ` +
      `across ${alerts.quotationsScanned} quotations`,
  );

  console.log(`\n${built}/${scenarios.length} quotations ready.`);
}

main().catch((err) => {
  console.error(`\nCould not build the demo pipeline: ${err.message}`);
  console.error('Is the API running, and has the database been seeded?');
  process.exit(1);
});
