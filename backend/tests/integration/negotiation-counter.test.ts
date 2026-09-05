import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import {
  API,
  app,
  auth,
  createQuotation,
  CUSTOMERS,
  findCustomer,
  findProduct,
  login,
  prisma,
  SEED_EMAILS,
  SKUS,
} from '../setup/helpers';

/**
 * COUNTER-OFFERS
 * ==============
 *
 * A negotiation used to have exactly two outcomes: the internal side accepted
 * the customer's ask or rejected it. Real deals are settled by haggling, so
 * the thread now alternates until one side accepts.
 *
 * The properties that matter, and that these tests pin down:
 *
 *   - a counter changes NOTHING on the quotation. If it did, an internal user
 *     could move the customer's price without the customer agreeing.
 *   - the exchange survives more than one round in each direction.
 *   - whoever accepts, the terms go through the same recalculation, so
 *     governance cannot be bypassed by having the customer accept instead.
 *   - a live counter blocks confirmation, so nobody buys under terms that are
 *     still being argued about.
 */
describe('negotiation counter-offers', () => {
  let repToken: string;
  let managerToken: string;
  let goldCustomerId: string;
  let goldCustomerEmail: string;
  let laptopId: string;

  beforeAll(async () => {
    repToken = await login(SEED_EMAILS.rep);
    managerToken = await login(SEED_EMAILS.manager);
    const customer = await findCustomer(CUSTOMERS.gold);
    goldCustomerId = customer.id;
    goldCustomerEmail = customer.email;
    laptopId = (await findProduct(SKUS.laptop)).id;
  });

  /** A quotation the customer can actually see and negotiate on. */
  async function sentQuotation(discountPercent = 2) {
    const quotation = await createQuotation(repToken, goldCustomerId, [
      { productId: laptopId, quantity: 2, discountPercent },
    ]);
    await request(app()).post(`${API}/quotations/${quotation.id}/submit`).set(auth(repToken)).send({});

    // A quotation that needed approval is approved through the chain so the
    // test is about negotiation, not about the approval workflow.
    for (;;) {
      const pending = await prisma.approvalRequest.findFirst({
        where: { quotationId: quotation.id, status: 'PENDING' },
      });
      if (!pending) break;
      const token = pending.approvalLevel === 'FINANCE' ? await login(SEED_EMAILS.finance) : managerToken;
      await request(app()).post(`${API}/approvals/${pending.id}/approve`).set(auth(token)).send({});
    }

    await request(app()).post(`${API}/quotations/${quotation.id}/send`).set(auth(repToken)).send({});
    return request(app())
      .get(`${API}/quotations/${quotation.id}`)
      .set(auth(repToken))
      .then((r) => r.body.data);
  }

  /** Exchanges a one-time token for a portal session, as the customer does. */
  async function portalSession() {
    const minted = await request(app())
      .post(`${API}/auth/portal-tokens`)
      .set(auth(repToken))
      .send({ customerId: goldCustomerId });

    const session = await request(app())
      .post(`${API}/portal/auth`)
      .send({ email: goldCustomerEmail, token: minted.body.data.accessToken });

    return session.body.data.token.accessToken as string;
  }

  async function openNegotiation(quotationId: string, lineId: string, portalToken: string, discount = 25) {
    const res = await request(app())
      .post(`${API}/portal/quotations/${quotationId}/negotiations`)
      .set(auth(portalToken))
      .send({ quotationLineId: lineId, requestedDiscountPercent: discount, message: 'We need a better price.' });

    expect(res.status).toBe(201);
    return res.body.data;
  }

  it('leaves the quotation untouched when the internal side counters', async () => {
    const quotation = await sentQuotation();
    const portalToken = await portalSession();
    const negotiation = await openNegotiation(quotation.id, quotation.lines[0].id, portalToken);

    const before = await prisma.quotationLine.findUniqueOrThrow({ where: { id: quotation.lines[0].id } });

    const res = await request(app())
      .post(`${API}/negotiations/${negotiation.id}/resolve`)
      .set(auth(managerToken))
      .send({ action: 'COUNTER', counterDiscountPercent: 10, counterMessage: 'We can do 10%.' });

    expect(res.status).toBe(200);
    expect(res.body.data.negotiation.status).toBe('COUNTERED');
    expect(res.body.data.applied).toBe(false);
    expect(res.body.data.recalculation).toBeNull();

    // The offer is recorded, and nothing about the deal has moved.
    const after = await prisma.quotationLine.findUniqueOrThrow({ where: { id: quotation.lines[0].id } });
    expect(after.discountPercent.toString()).toBe(before.discountPercent.toString());
    expect(after.lineTotal.toString()).toBe(before.lineTotal.toString());
  });

  it('runs for as many rounds as the two sides need', async () => {
    const quotation = await sentQuotation();
    const portalToken = await portalSession();
    const negotiation = await openNegotiation(quotation.id, quotation.lines[0].id, portalToken);

    // Internal counters, customer counters back, internal counters again.
    await request(app())
      .post(`${API}/negotiations/${negotiation.id}/resolve`)
      .set(auth(managerToken))
      .send({ action: 'COUNTER', counterDiscountPercent: 10 });

    const back = await request(app())
      .post(`${API}/portal/negotiations/${negotiation.id}/respond`)
      .set(auth(portalToken))
      .send({ action: 'COUNTER', requestedDiscountPercent: 18, message: 'Meet us at 18%.' });

    expect(back.status).toBe(200);
    // The ball is back with us, so the thread reads as OPEN again.
    expect(back.body.data.status).toBe('OPEN');

    const second = await request(app())
      .post(`${API}/negotiations/${negotiation.id}/resolve`)
      .set(auth(managerToken))
      .send({ action: 'COUNTER', counterDiscountPercent: 14 });

    expect(second.status).toBe(200);
    expect(second.body.data.negotiation.roundCount).toBe(4);
    expect(Number(second.body.data.negotiation.counterDiscountPercent)).toBe(14);
  });

  it('applies the countered terms — not the original ask — when the customer accepts', async () => {
    const quotation = await sentQuotation();
    const portalToken = await portalSession();
    const negotiation = await openNegotiation(quotation.id, quotation.lines[0].id, portalToken, 25);

    await request(app())
      .post(`${API}/negotiations/${negotiation.id}/resolve`)
      .set(auth(managerToken))
      .send({ action: 'COUNTER', counterDiscountPercent: 14 });

    const accepted = await request(app())
      .post(`${API}/portal/negotiations/${negotiation.id}/respond`)
      .set(auth(portalToken))
      .send({ action: 'ACCEPT' });

    expect(accepted.status).toBe(200);
    expect(accepted.body.data.applied).toBe(true);

    // 14, the countered figure — not the 25 the customer asked for.
    const line = await prisma.quotationLine.findUniqueOrThrow({ where: { id: quotation.lines[0].id } });
    expect(Number(line.discountPercent)).toBe(14);

    // The acceptance ran through the calculator, so tax and totals are current.
    const after = await prisma.quotation.findUniqueOrThrow({ where: { id: quotation.id } });
    expect(Number(after.grandTotal)).toBeGreaterThan(0);
    expect(Number(after.totalDiscount)).toBeGreaterThan(0);
  });

  it('applies the counter when the internal side accepts its own offer', async () => {
    const quotation = await sentQuotation();
    const portalToken = await portalSession();
    const negotiation = await openNegotiation(quotation.id, quotation.lines[0].id, portalToken, 30);

    await request(app())
      .post(`${API}/negotiations/${negotiation.id}/resolve`)
      .set(auth(managerToken))
      .send({ action: 'COUNTER', counterDiscountPercent: 9 });

    const accepted = await request(app())
      .post(`${API}/negotiations/${negotiation.id}/resolve`)
      .set(auth(managerToken))
      .send({ action: 'ACCEPT' });

    expect(accepted.status).toBe(200);
    expect(accepted.body.data.applied).toBe(true);

    const line = await prisma.quotationLine.findUniqueOrThrow({ where: { id: quotation.lines[0].id } });
    expect(Number(line.discountPercent)).toBe(9);
  });

  it('cannot be countered once it has been resolved', async () => {
    const quotation = await sentQuotation();
    const portalToken = await portalSession();
    const negotiation = await openNegotiation(quotation.id, quotation.lines[0].id, portalToken);

    await request(app())
      .post(`${API}/negotiations/${negotiation.id}/resolve`)
      .set(auth(managerToken))
      .send({ action: 'REJECT', reason: 'Below our floor.' });

    const res = await request(app())
      .post(`${API}/negotiations/${negotiation.id}/resolve`)
      .set(auth(managerToken))
      .send({ action: 'COUNTER', counterDiscountPercent: 5 });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INVALID_STATE_TRANSITION');
  });

  it('refuses a counter that states neither a discount nor a quantity', async () => {
    const quotation = await sentQuotation();
    const portalToken = await portalSession();
    const negotiation = await openNegotiation(quotation.id, quotation.lines[0].id, portalToken);

    const res = await request(app())
      .post(`${API}/negotiations/${negotiation.id}/resolve`)
      .set(auth(managerToken))
      .send({ action: 'COUNTER', counterMessage: 'Sorry, no.' });

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('lets a customer respond only to their own thread, and only while it is countered', async () => {
    const quotation = await sentQuotation();
    const portalToken = await portalSession();
    const negotiation = await openNegotiation(quotation.id, quotation.lines[0].id, portalToken);

    // Nothing has been countered yet, so there is nothing to answer.
    const early = await request(app())
      .post(`${API}/portal/negotiations/${negotiation.id}/respond`)
      .set(auth(portalToken))
      .send({ action: 'ACCEPT' });

    expect(early.status).toBe(409);

    // Another customer's session cannot reach the thread at all; 404 rather
    // than 403, so its existence is not disclosed.
    const other = await findCustomer(CUSTOMERS.silver);
    const minted = await request(app())
      .post(`${API}/auth/portal-tokens`)
      .set(auth(repToken))
      .send({ customerId: other.id });
    const otherSession = await request(app())
      .post(`${API}/portal/auth`)
      .send({ email: other.email, token: minted.body.data.accessToken });

    await request(app())
      .post(`${API}/negotiations/${negotiation.id}/resolve`)
      .set(auth(managerToken))
      .send({ action: 'COUNTER', counterDiscountPercent: 8 });

    const stranger = await request(app())
      .post(`${API}/portal/negotiations/${negotiation.id}/respond`)
      .set(auth(otherSession.body.data.token.accessToken))
      .send({ action: 'ACCEPT' });

    expect(stranger.status).toBe(404);
  });

  it('blocks customer confirmation while a counter-offer is still on the table', async () => {
    const quotation = await sentQuotation();
    const portalToken = await portalSession();
    const negotiation = await openNegotiation(quotation.id, quotation.lines[0].id, portalToken);

    await request(app())
      .post(`${API}/negotiations/${negotiation.id}/resolve`)
      .set(auth(managerToken))
      .send({ action: 'COUNTER', counterDiscountPercent: 6 });

    // Put the quotation back into a confirmable status so the refusal can only
    // be coming from the live negotiation itself.
    await prisma.quotation.update({ where: { id: quotation.id }, data: { status: 'SENT' } });

    const res = await request(app())
      .post(`${API}/portal/quotations/${quotation.id}/confirm`)
      .set(auth(portalToken))
      .send({});

    expect(res.status).toBe(409);
    expect(res.body.error.details.openNegotiations).toBeGreaterThan(0);
  });

  it('shows the customer the counter-offer without leaking who made it', async () => {
    const quotation = await sentQuotation();
    const portalToken = await portalSession();
    const negotiation = await openNegotiation(quotation.id, quotation.lines[0].id, portalToken);

    await request(app())
      .post(`${API}/negotiations/${negotiation.id}/resolve`)
      .set(auth(managerToken))
      .send({ action: 'COUNTER', counterDiscountPercent: 11, counterMessage: 'Best we can do.' });

    const view = await request(app())
      .get(`${API}/portal/quotations/${quotation.id}`)
      .set(auth(portalToken));

    const thread = view.body.data.negotiations.find((n: { id: string }) => n.id === negotiation.id);
    expect(Number(thread.counterDiscountPercent)).toBe(11);
    expect(thread.counterMessage).toBe('Best we can do.');
    expect(thread.status).toBe('COUNTERED');

    // Internal identity and governance stay internal.
    expect(thread.counteredBy).toBeUndefined();
    expect(view.body.data.blendedRiskScore).toBeUndefined();
    expect(view.body.data.lines[0].effectiveDiscountCeiling).toBeUndefined();
  });
});
