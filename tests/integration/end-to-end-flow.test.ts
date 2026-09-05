import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import {
  API, app, auth, CUSTOMERS, findCustomer, findProduct, findWarehouse,
  login, prisma, SEED_EMAILS, setStock, SKUS,
} from '../setup/helpers';

/**
 * THE COMPLETE DEMO FLOW
 * ======================
 *
 * One test walking the entire platform in order, asserting that each step
 * leaves real, persistent state behind. It is written as a single sequential
 * test because the steps genuinely depend on one another — that dependency is
 * the thing being verified.
 */
describe('end-to-end sales flow', () => {
  let repToken: string;
  let managerToken: string;
  let financeToken: string;
  let opsToken: string;
  let adminToken: string;

  beforeAll(async () => {
    [repToken, managerToken, financeToken, opsToken, adminToken] = await Promise.all([
      login(SEED_EMAILS.rep),
      login(SEED_EMAILS.manager),
      login(SEED_EMAILS.finance),
      login(SEED_EMAILS.ops),
      login(SEED_EMAILS.admin),
    ]);
  });

  it('runs login through payment with real state at every step', async () => {
    // --- 1. Login -------------------------------------------------------
    const me = await request(app()).get(`${API}/auth/me`).set(auth(repToken));
    expect(me.status).toBe(200);
    expect(me.body.data.role).toBe('SALES_REP');

    // --- 2-4. Configuration is in the database, not in code -------------
    const tiers = await request(app()).get(`${API}/customer-tiers`).set(auth(adminToken));
    expect(tiers.body.data.map((t: { code: string }) => t.code)).toEqual(
      expect.arrayContaining(['BRONZE', 'SILVER', 'GOLD']),
    );

    const warehouses = await request(app()).get(`${API}/warehouses`).set(auth(opsToken));
    expect(warehouses.body.data.length).toBeGreaterThanOrEqual(2);

    const plans = await prisma.subscriptionPlan.findMany();
    expect(plans.map((p) => p.code)).toEqual(expect.arrayContaining(['MONTHLY', 'QUARTERLY', 'YEARLY']));

    // Stock that forces a multi-warehouse split and a backorder later.
    await setStock('MAIN', SKUS.monitor, 6);
    await setStock('EAST', SKUS.monitor, 14);
    await setStock('WEST', SKUS.monitor, 0);

    const customer = await findCustomer(CUSTOMERS.gold);
    const monitor = await findProduct(SKUS.monitor);
    const service = await findProduct(SKUS.setupService);
    const cloud = await findProduct(SKUS.cloud);

    // --- 5-7. Create a quotation and apply an excessive discount --------
    const created = await request(app())
      .post(`${API}/quotations`)
      .set(auth(repToken))
      .send({
        customerId: customer.id,
        currency: 'USD',
        lines: [
          { productId: monitor.id, quantity: 15, discountPercent: 12 },
          { productId: service.id, quantity: 1, discountPercent: 18 },
        ],
      });
    expect(created.status).toBe(201);
    const quotationId = created.body.data.id;

    // --- 8. The backend detects the violation ---------------------------
    const serviceLine = created.body.data.lines.find(
      (l: { product: { sku: string } }) => l.product.sku === SKUS.setupService,
    );
    const hardwareLine = created.body.data.lines.find(
      (l: { product: { sku: string } }) => l.product.sku === SKUS.monitor,
    );

    expect(hardwareLine.effectiveDiscountCeiling).toBe('15'); // MIN(gold 15, hardware 15)
    expect(hardwareLine.discountExcessPercent).toBe('0');
    expect(serviceLine.effectiveDiscountCeiling).toBe('10'); // MIN(gold 15, services 10)
    expect(serviceLine.discountExcessPercent).toBe('8');

    // --- 9. A blended risk score is produced ----------------------------
    expect(Number(created.body.data.blendedRiskScore)).toBeGreaterThan(0);
    expect(created.body.data.approvalRequired).toBe(true);

    // --- 10. Submission opens the configured approval chain --------------
    const submitted = await request(app())
      .post(`${API}/quotations/${quotationId}/submit`)
      .set(auth(repToken))
      .send({});
    expect(submitted.body.data.quotation.status).toBe('PENDING_APPROVAL');
    expect(submitted.body.data.quotation.currentApprovalLevel).toBe('SALES_MANAGER');

    // --- 11-12. An upsell recalculates margin in the same request --------
    const suggestions = await request(app())
      .get(`${API}/quotations/${quotationId}/suggestions`)
      .set(auth(repToken));
    expect(suggestions.status).toBe(200);
    expect(suggestions.body.data.length).toBeGreaterThan(0);
    // Nothing below its configured minimum margin is ever suggested.
    for (const s of suggestions.body.data) {
      expect(Number(s.marginPercent)).toBeGreaterThanOrEqual(Number(s.minimumMarginPercent));
    }

    const marginBefore = Number(
      (await prisma.quotation.findUniqueOrThrow({ where: { id: quotationId } })).marginPercent,
    );

    const accepted = await request(app())
      .post(`${API}/quotations/${quotationId}/suggestions/${cloud.id}/accept`)
      .set(auth(repToken))
      .send({ quantity: 10 });
    expect(accepted.status).toBe(200);
    expect(Number(accepted.body.data.margin.percent)).not.toBe(marginBefore);

    // --- 13. The manager approves ----------------------------------------
    let pending = await prisma.approvalRequest.findFirstOrThrow({
      where: { quotationId, status: 'PENDING' },
    });
    const managerDecision = await request(app())
      .post(`${API}/approvals/${pending.id}/approve`)
      .set(auth(managerToken))
      .send({ reason: 'Strategic account; margin acceptable.' });
    expect(managerDecision.status).toBe(200);

    // If the added line pushed risk into the finance band, finance signs too.
    if (!managerDecision.body.data.completed) {
      pending = await prisma.approvalRequest.findFirstOrThrow({ where: { quotationId, status: 'PENDING' } });
      expect(pending.approvalLevel).toBe('FINANCE');
      const financeDecision = await request(app())
        .post(`${API}/approvals/${pending.id}/approve`)
        .set(auth(financeToken))
        .send({ reason: 'Finance review complete.' });
      expect(financeDecision.body.data.completed).toBe(true);
    }

    expect((await prisma.quotation.findUniqueOrThrow({ where: { id: quotationId } })).status).toBe('APPROVED');

    // --- 14-16. Confirmation allocates stock and creates the order -------
    await request(app()).post(`${API}/quotations/${quotationId}/send`).set(auth(repToken));

    const confirmed = await request(app()).post(`${API}/quotations/${quotationId}/confirm`).set(auth(repToken));
    expect(confirmed.status).toBe(201);

    const orderId = confirmed.body.data.order.id;
    const fulfillment = confirmed.body.data.fulfillment;

    // 15 monitors cannot come from one warehouse, so the split is real.
    expect(fulfillment.estimatedShipmentCount).toBe(2);
    expect(Number(fulfillment.estimatedShippingCost)).toBeGreaterThan(0);

    // Stock is genuinely reserved.
    const main = await findWarehouse('MAIN');
    const reserved = await prisma.inventoryStock.findFirstOrThrow({
      where: { warehouseId: main.id, productId: monitor.id },
    });
    expect(reserved.quantityReserved).toBeGreaterThan(0);
    expect(reserved.quantityReserved).toBeLessThanOrEqual(reserved.quantityOnHand);

    // --- 17-18. Hybrid billing splits one-time from recurring ------------
    expect(confirmed.body.data.invoiceId).not.toBeNull();
    const oneTimeInvoice = await prisma.invoice.findUniqueOrThrow({
      where: { id: confirmed.body.data.invoiceId },
      include: { lines: true },
    });
    expect(oneTimeInvoice.invoiceType).toBe('ONE_TIME');
    // The recurring cloud line must NOT be on the one-time invoice.
    expect(oneTimeInvoice.lines.some((l) => l.productId === cloud.id)).toBe(false);

    expect(confirmed.body.data.subscriptionIds.length).toBe(1);
    const subscription = await prisma.subscription.findUniqueOrThrow({
      where: { id: confirmed.body.data.subscriptionIds[0] },
      include: { billingSchedules: true },
    });
    expect(subscription.productId).toBe(cloud.id);
    expect(subscription.billingSchedules.length).toBeGreaterThan(0);

    // --- 19. The customer reaches a restricted portal --------------------
    const issued = await request(app())
      .post(`${API}/auth/portal-tokens`)
      .set(auth(repToken))
      .send({ customerId: customer.id });
    const portalSession = await request(app())
      .post(`${API}/portal/auth`)
      .send({ email: customer.email, token: issued.body.data.accessToken });
    const portalToken = portalSession.body.data.token.accessToken;

    // The portal token opens nothing internal.
    expect((await request(app()).get(`${API}/quotations`).set(auth(portalToken))).status).toBe(401);
    expect((await request(app()).get(`${API}/discount-tiers`).set(auth(portalToken))).status).toBe(401);

    // --- A second quotation to negotiate on ------------------------------
    const negotiable = await request(app())
      .post(`${API}/quotations`)
      .set(auth(repToken))
      .send({
        customerId: customer.id,
        currency: 'USD',
        lines: [{ productId: monitor.id, quantity: 2, discountPercent: 5 }],
      });
    const negotiableId = negotiable.body.data.id;

    await request(app()).post(`${API}/quotations/${negotiableId}/submit`).set(auth(repToken)).send({});
    await request(app()).post(`${API}/quotations/${negotiableId}/send`).set(auth(repToken));

    // The customer sees prices but no governance data.
    const customerView = await request(app())
      .get(`${API}/portal/quotations/${negotiableId}`)
      .set(auth(portalToken));
    expect(customerView.status).toBe(200);
    expect(customerView.body.data.lines[0].effectiveDiscountCeiling).toBeUndefined();
    expect(customerView.body.data.blendedRiskScore).toBeUndefined();

    // --- 20. The customer asks for a larger discount ---------------------
    const negotiation = await request(app())
      .post(`${API}/portal/quotations/${negotiableId}/negotiations`)
      .set(auth(portalToken))
      .send({
        quotationLineId: customerView.body.data.lines[0].id,
        requestedDiscountPercent: 45,
        message: 'We need a better price to sign this quarter.',
      });
    expect(negotiation.status).toBe(201);

    await request(app())
      .post(`${API}/portal/negotiations/${negotiation.body.data.id}/comments`)
      .set(auth(portalToken))
      .send({ message: 'Happy to commit to a larger volume next quarter.' });

    // --- 21-22. Accepting recalculates and re-enters approval ------------
    const resolved = await request(app())
      .post(`${API}/negotiations/${negotiation.body.data.id}/resolve`)
      .set(auth(repToken))
      .send({ action: 'ACCEPT', reason: 'Volume commitment agreed.' });

    expect(resolved.status).toBe(200);
    expect(Number(resolved.body.data.recalculation.risk.blendedRiskScore)).toBeGreaterThan(0);
    expect(resolved.body.data.recalculation.statusChangedTo).toBe('PENDING_APPROVAL');

    // The customer cannot confirm past governance.
    const blocked = await request(app())
      .post(`${API}/portal/quotations/${negotiableId}/confirm`)
      .set(auth(portalToken));
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('APPROVAL_REQUIRED');

    // --- 23. Manager, then finance where required, approve ---------------
    let step = await prisma.approvalRequest.findFirstOrThrow({
      where: { quotationId: negotiableId, status: 'PENDING' },
    });
    const managerAgain = await request(app())
      .post(`${API}/approvals/${step.id}/approve`)
      .set(auth(managerToken))
      .send({ reason: 'Renegotiated terms accepted.' });

    if (!managerAgain.body.data.completed) {
      step = await prisma.approvalRequest.findFirstOrThrow({
        where: { quotationId: negotiableId, status: 'PENDING' },
      });
      await request(app())
        .post(`${API}/approvals/${step.id}/approve`)
        .set(auth(financeToken))
        .send({ reason: 'Finance approved the exception.' });
    }

    expect((await prisma.quotation.findUniqueOrThrow({ where: { id: negotiableId } })).status).toBe('APPROVED');

    // --- 24. The customer confirms, producing a real order ---------------
    const customerConfirm = await request(app())
      .post(`${API}/portal/quotations/${negotiableId}/confirm`)
      .set(auth(portalToken));

    expect(customerConfirm.status).toBe(200);
    expect(customerConfirm.body.data.order.orderNumber).toMatch(/^ORD-/);

    // --- 25-26. Payment settles the invoice ------------------------------
    const invoiceId = customerConfirm.body.data.invoiceId;
    const invoice = await prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } });

    const payment = await request(app())
      .post(`${API}/invoices/${invoiceId}/payments`)
      .set(auth(financeToken))
      .send({ amount: Number(invoice.total), paymentMethod: 'BANK_TRANSFER', reference: 'E2E-WIRE-1' });

    expect(payment.status).toBe(201);
    expect(payment.body.data.invoice.status).toBe('PAID');
    expect(Number(payment.body.data.invoice.amountDue)).toBe(0);

    // --- 27. Deal health reflects the real state -------------------------
    const health = await request(app()).get(`${API}/deal-health/${quotationId}`).set(auth(managerToken));
    expect(health.status).toBe(200);
    expect(['HEALTHY', 'AT_RISK', 'CRITICAL']).toContain(health.body.data.healthStatus);
    expect(Number(health.body.data.healthScore)).toBeGreaterThanOrEqual(0);
    expect(Number(health.body.data.healthScore)).toBeLessThanOrEqual(100);

    // Anomaly detection benchmarks against the rep's own history.
    const scan = await request(app()).post(`${API}/anomalies/scan/${quotationId}`).set(auth(managerToken));
    expect(scan.status).toBe(200);

    // --- 28. The audit trail contains every significant action -----------
    const trail = await prisma.auditLog.findMany({
      where: {
        OR: [
          { entityType: 'QUOTATION', entityId: { in: [quotationId, negotiableId] } },
          { entityType: 'ORDER' },
          { entityType: 'INVOICE' },
          { entityType: 'PAYMENT' },
          { entityType: 'NEGOTIATION_REQUEST' },
          { entityType: 'APPROVAL_REQUEST' },
          { entityType: 'FULFILLMENT_ORDER' },
          { entityType: 'SUBSCRIPTION' },
        ],
      },
    });

    const actions = new Set(trail.map((t) => t.action));
    for (const expected of [
      'CREATE',
      'APPROVAL_REQUESTED',
      'APPROVE',
      'QUOTATION_APPROVED',
      'ORDER_CONFIRMED',
      'ALLOCATE',
      'PAYMENT_RECORDED',
      'CUSTOMER_NEGOTIATION_OPENED',
      'NEGOTIATION_ACCEPTED',
      'CUSTOMER_CONFIRMED',
    ]) {
      expect(actions).toContain(expected);
    }

    // --- Reporting sees all of it ----------------------------------------
    const report = await request(app()).get(`${API}/reports/discounts`).set(auth(managerToken));
    expect(report.status).toBe(200);
    expect(report.body.data.totals.linesInBreach).toBeGreaterThan(0);
  });
});
