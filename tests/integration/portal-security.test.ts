import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import {
  API, app, auth, createQuotation, CUSTOMERS, findCustomer, findProduct,
  login, prisma, SEED_EMAILS, SKUS,
} from '../setup/helpers';
import { hashToken } from '../../src/common/utils/tokens';

/**
 * Customer portal isolation. These are the tests that matter most: a leak here
 * hands a customer our cost base, our margin and our negotiating position.
 */
describe('customer portal isolation', () => {
  let repToken: string;
  let goldCustomerId: string;
  let silverCustomerId: string;
  let portalToken: string;
  let goldQuotationId: string;
  let silverQuotationId: string;
  let laptopId: string;
  let serviceId: string;

  beforeAll(async () => {
    repToken = await login(SEED_EMAILS.rep);
    goldCustomerId = (await findCustomer(CUSTOMERS.gold)).id;
    silverCustomerId = (await findCustomer(CUSTOMERS.silver)).id;
    laptopId = (await findProduct(SKUS.laptop)).id;
    serviceId = (await findProduct(SKUS.setupService)).id;

    // A quotation for each customer, both approved and sent.
    for (const [customerId, target] of [
      [goldCustomerId, 'gold'],
      [silverCustomerId, 'silver'],
    ] as const) {
      const q = await createQuotation(repToken, customerId, [
        { productId: laptopId, quantity: 2, discountPercent: 5 },
      ]);
      await request(app()).post(`${API}/quotations/${q.id}/submit`).set(auth(repToken)).send({});
      await request(app()).post(`${API}/quotations/${q.id}/send`).set(auth(repToken));
      if (target === 'gold') goldQuotationId = q.id;
      else silverQuotationId = q.id;
    }

    portalToken = await openPortalSession(goldCustomerId, CUSTOMERS.gold);
  });

  /** Issues a one-time token internally and exchanges it for a portal session. */
  async function openPortalSession(customerId: string, email: string): Promise<string> {
    const issued = await request(app())
      .post(`${API}/auth/portal-tokens`)
      .set(auth(repToken))
      .send({ customerId });
    expect(issued.status).toBe(201);

    const session = await request(app())
      .post(`${API}/portal/auth`)
      .send({ email, token: issued.body.data.accessToken });
    expect(session.status).toBe(200);

    return session.body.data.token.accessToken;
  }

  describe('token handling', () => {
    it('stores only a hash of the portal access token', async () => {
      const issued = await request(app())
        .post(`${API}/auth/portal-tokens`)
        .set(auth(repToken))
        .send({ customerId: goldCustomerId });

      const raw: string = issued.body.data.accessToken;

      // The raw value must appear nowhere in the table.
      expect(await prisma.portalAccessToken.findFirst({ where: { tokenHash: raw } })).toBeNull();
      // Its hash must.
      expect(await prisma.portalAccessToken.findFirst({ where: { tokenHash: hashToken(raw) } })).not.toBeNull();
    });

    it('consumes the access token so it cannot be replayed', async () => {
      const issued = await request(app())
        .post(`${API}/auth/portal-tokens`)
        .set(auth(repToken))
        .send({ customerId: goldCustomerId });

      const body = { email: CUSTOMERS.gold, token: issued.body.data.accessToken };

      expect((await request(app()).post(`${API}/portal/auth`).send(body)).status).toBe(200);

      const replay = await request(app()).post(`${API}/portal/auth`).send(body);
      expect(replay.status).toBe(401);
      expect(replay.body.error.code).toBe('PORTAL_TOKEN_INVALID');
    });

    it('rejects a token presented with the wrong email', async () => {
      const issued = await request(app())
        .post(`${API}/auth/portal-tokens`)
        .set(auth(repToken))
        .send({ customerId: goldCustomerId });

      const res = await request(app())
        .post(`${API}/portal/auth`)
        .send({ email: CUSTOMERS.silver, token: issued.body.data.accessToken });

      expect(res.status).toBe(401);
    });

    it('does not let a customer mint their own access token', async () => {
      const res = await request(app())
        .post(`${API}/auth/portal-tokens`)
        .set(auth(portalToken))
        .send({ customerId: goldCustomerId });

      expect(res.status).toBe(401);
    });
  });

  describe('cross-audience isolation', () => {
    const internalRoutes = [
      '/quotations',
      '/products',
      '/customers',
      '/discount-tiers',
      '/discount-tiers/category-ceilings',
      '/approval-rules',
      '/approvals',
      '/orders',
      '/invoices',
      '/warehouses',
      '/subscriptions',
      '/reports/sales',
      '/reports/discounts',
      '/deal-health',
      '/anomalies',
      '/audit-logs',
      '/negotiations',
    ];

    it.each(internalRoutes)('refuses a portal token on %s', async (route) => {
      const res = await request(app()).get(`${API}${route}`).set(auth(portalToken));
      expect(res.status).toBe(401);
      expect(res.body.success).toBe(false);
    });

    it('refuses an internal token on the portal', async () => {
      const res = await request(app()).get(`${API}/portal/quotations`).set(auth(repToken));
      expect(res.status).toBe(401);
    });

    it('refuses an unauthenticated portal request', async () => {
      const res = await request(app()).get(`${API}/portal/quotations`);
      expect(res.status).toBe(401);
    });
  });

  describe('data scoping', () => {
    it('returns only the session customer’s quotations', async () => {
      const res = await request(app()).get(`${API}/portal/quotations`).set(auth(portalToken));

      expect(res.status).toBe(200);
      const ids = res.body.data.map((q: { id: string }) => q.id);
      expect(ids).toContain(goldQuotationId);
      expect(ids).not.toContain(silverQuotationId);
    });

    it('returns 404, not 403, for another customer’s quotation', async () => {
      // A 403 would confirm the record exists. A 404 discloses nothing.
      const res = await request(app()).get(`${API}/portal/quotations/${silverQuotationId}`).set(auth(portalToken));

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
    });

    it('cannot negotiate on another customer’s quotation', async () => {
      const res = await request(app())
        .post(`${API}/portal/quotations/${silverQuotationId}/negotiations`)
        .set(auth(portalToken))
        .send({ requestedDiscountPercent: 50, message: 'Attempting to reach another account.' });

      expect(res.status).toBe(404);
    });

    it('cannot confirm another customer’s quotation', async () => {
      const res = await request(app())
        .post(`${API}/portal/quotations/${silverQuotationId}/confirm`)
        .set(auth(portalToken));

      expect(res.status).toBe(404);
    });

    it('returns only the session customer’s invoices', async () => {
      const res = await request(app()).get(`${API}/portal/invoices`).set(auth(portalToken));
      expect(res.status).toBe(200);

      for (const invoice of res.body.data) {
        const record = await prisma.invoice.findUniqueOrThrow({ where: { id: invoice.id } });
        expect(record.customerId).toBe(goldCustomerId);
      }
    });
  });

  describe('governance confidentiality', () => {
    it('never exposes ceilings, excess, risk, approval state, cost or margin', async () => {
      // A quotation that definitely breaches its ceiling, so there is something to leak.
      const quotation = await createQuotation(repToken, goldCustomerId, [
        { productId: serviceId, quantity: 2, discountPercent: 40 },
      ]);
      await request(app()).post(`${API}/quotations/${quotation.id}/submit`).set(auth(repToken)).send({});

      const internal = await prisma.quotation.findUniqueOrThrow({ where: { id: quotation.id } });
      expect(Number(internal.blendedRiskScore)).toBeGreaterThan(0);

      const res = await request(app()).get(`${API}/portal/quotations/${quotation.id}`).set(auth(portalToken));
      expect(res.status).toBe(200);

      const forbiddenTopLevel = [
        'blendedRiskScore',
        'approvalRequired',
        'currentApprovalLevel',
        'marginAmount',
        'marginPercent',
        'salesRepId',
        'approvalRequests',
      ];
      for (const field of forbiddenTopLevel) {
        expect(res.body.data[field]).toBeUndefined();
      }

      const forbiddenOnLine = [
        'effectiveDiscountCeiling',
        'discountExcessPercent',
        'costPrice',
        'marginAmount',
        'marginPercent',
      ];
      for (const field of forbiddenOnLine) {
        expect(res.body.data.lines[0][field]).toBeUndefined();
      }

      // Belt and braces: the serialised payload must not mention them at all.
      const payload = JSON.stringify(res.body);
      for (const field of [...forbiddenTopLevel, ...forbiddenOnLine]) {
        expect(payload).not.toContain(field);
      }
    });

    it('reports a neutral status instead of the internal approval state', async () => {
      const quotation = await createQuotation(repToken, goldCustomerId, [
        { productId: serviceId, quantity: 2, discountPercent: 45 },
      ]);
      await request(app()).post(`${API}/quotations/${quotation.id}/submit`).set(auth(repToken)).send({});

      expect((await prisma.quotation.findUniqueOrThrow({ where: { id: quotation.id } })).status).toBe('PENDING_APPROVAL');

      const res = await request(app()).get(`${API}/portal/quotations/${quotation.id}`).set(auth(portalToken));
      expect(res.body.data.status).toBe('UNDER_REVIEW');
      expect(res.body.data.status).not.toBe('PENDING_APPROVAL');
    });

    it('still shows the customer prices, discounts and totals', async () => {
      const res = await request(app()).get(`${API}/portal/quotations/${goldQuotationId}`).set(auth(portalToken));

      expect(res.body.data.grandTotal).toBeDefined();
      expect(res.body.data.lines[0].unitPrice).toBeDefined();
      expect(res.body.data.lines[0].discountPercent).toBeDefined();
      expect(res.body.data.lines[0].lineTotal).toBeDefined();
    });
  });

  describe('negotiation cannot bypass governance', () => {
    it('sends a quotation back into approval when accepted terms exceed policy', async () => {
      const quotation = await createQuotation(repToken, goldCustomerId, [
        { productId: laptopId, quantity: 3, discountPercent: 5 },
      ]);
      await request(app()).post(`${API}/quotations/${quotation.id}/submit`).set(auth(repToken)).send({});
      await request(app()).post(`${API}/quotations/${quotation.id}/send`).set(auth(repToken));

      const view = await request(app()).get(`${API}/portal/quotations/${quotation.id}`).set(auth(portalToken));
      const lineId = view.body.data.lines[0].id;

      const negotiation = await request(app())
        .post(`${API}/portal/quotations/${quotation.id}/negotiations`)
        .set(auth(portalToken))
        .send({ quotationLineId: lineId, requestedDiscountPercent: 45, message: 'We need a deeper discount.' });
      expect(negotiation.status).toBe(201);

      // The request alone changes no commercial term.
      const untouched = await prisma.quotationLine.findUniqueOrThrow({ where: { id: lineId } });
      expect(Number(untouched.discountPercent)).toBe(5);

      const resolved = await request(app())
        .post(`${API}/negotiations/${negotiation.body.data.id}/resolve`)
        .set(auth(repToken))
        .send({ action: 'ACCEPT', reason: 'Volume commitment agreed.' });

      expect(resolved.status).toBe(200);
      expect(resolved.body.data.recalculation.approvalInvalidated).toBe(true);
      expect(resolved.body.data.recalculation.statusChangedTo).toBe('PENDING_APPROVAL');

      // And the customer cannot confirm their way past it.
      const confirm = await request(app())
        .post(`${API}/portal/quotations/${quotation.id}/confirm`)
        .set(auth(portalToken));

      expect(confirm.status).toBe(409);
      expect(confirm.body.error.code).toBe('APPROVAL_REQUIRED');
      // The message must not reveal the approval machinery behind it.
      expect(confirm.body.error.message).not.toMatch(/risk|ceiling|margin/i);
    });

    it('applies a counter-offer rather than the requested discount when countered', async () => {
      const quotation = await createQuotation(repToken, goldCustomerId, [
        { productId: laptopId, quantity: 2, discountPercent: 5 },
      ]);
      await request(app()).post(`${API}/quotations/${quotation.id}/submit`).set(auth(repToken)).send({});
      await request(app()).post(`${API}/quotations/${quotation.id}/send`).set(auth(repToken));

      const view = await request(app()).get(`${API}/portal/quotations/${quotation.id}`).set(auth(portalToken));
      const lineId = view.body.data.lines[0].id;

      const negotiation = await request(app())
        .post(`${API}/portal/quotations/${quotation.id}/negotiations`)
        .set(auth(portalToken))
        .send({ quotationLineId: lineId, requestedDiscountPercent: 40 });

      await request(app())
        .post(`${API}/negotiations/${negotiation.body.data.id}/resolve`)
        .set(auth(repToken))
        .send({ action: 'ACCEPT', counterDiscountPercent: 12, reason: 'Meeting in the middle.' });

      const line = await prisma.quotationLine.findUniqueOrThrow({ where: { id: lineId } });
      expect(Number(line.discountPercent)).toBe(12);
    });

    it('leaves terms unchanged when a negotiation is rejected', async () => {
      const quotation = await createQuotation(repToken, goldCustomerId, [
        { productId: laptopId, quantity: 2, discountPercent: 5 },
      ]);
      await request(app()).post(`${API}/quotations/${quotation.id}/submit`).set(auth(repToken)).send({});
      await request(app()).post(`${API}/quotations/${quotation.id}/send`).set(auth(repToken));

      const view = await request(app()).get(`${API}/portal/quotations/${quotation.id}`).set(auth(portalToken));
      const lineId = view.body.data.lines[0].id;

      const negotiation = await request(app())
        .post(`${API}/portal/quotations/${quotation.id}/negotiations`)
        .set(auth(portalToken))
        .send({ quotationLineId: lineId, requestedDiscountPercent: 60 });

      const res = await request(app())
        .post(`${API}/negotiations/${negotiation.body.data.id}/resolve`)
        .set(auth(repToken))
        .send({ action: 'REJECT', reason: 'Below our margin floor.' });

      expect(res.body.data.applied).toBe(false);
      const line = await prisma.quotationLine.findUniqueOrThrow({ where: { id: lineId } });
      expect(Number(line.discountPercent)).toBe(5);
    });
  });
});
