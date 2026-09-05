import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { API, app, auth, createQuotation, CUSTOMERS, findCustomer, findProduct, login, prisma, SEED_EMAILS, SKUS } from '../setup/helpers';

/**
 * The calculator is the single source of every commercial number. These tests
 * assert both that the arithmetic is right and that the backend refuses to
 * take derived values from the client.
 */
describe('quotation calculation', () => {
  let repToken: string;
  let goldCustomerId: string;
  let laptopId: string;
  let setupServiceId: string;

  beforeAll(async () => {
    repToken = await login(SEED_EMAILS.rep);
    goldCustomerId = (await findCustomer(CUSTOMERS.gold)).id;
    laptopId = (await findProduct(SKUS.laptop)).id;
    setupServiceId = (await findProduct(SKUS.setupService)).id;
  });

  it('resolves the tier price list rather than the catalog base price', async () => {
    // Gold list price is 92% of the 1200 base price.
    const quotation = await createQuotation(repToken, goldCustomerId, [{ productId: laptopId, quantity: 1 }]);

    expect(quotation.lines[0].unitPrice).toBe('1104');
  });

  it('computes discount, tax, totals and margin server-side', async () => {
    const quotation = await createQuotation(repToken, goldCustomerId, [
      { productId: laptopId, quantity: 2, discountPercent: 10 },
    ]);
    const line = quotation.lines[0];

    // gross 2 x 1104 = 2208; discount 10% = 220.80; net = 1987.20
    expect(line.discountAmount).toBe('220.8');
    expect(line.lineSubtotal).toBe('1987.2');
    expect(line.netUnitPrice).toBe('993.6');

    // tax 8% of 1987.20 = 158.98 (half-up)
    expect(line.taxAmount).toBe('158.98');
    expect(line.lineTotal).toBe('2146.18');

    // margin = 1987.20 - (880 cost x 2) = 227.20
    expect(line.marginAmount).toBe('227.2');

    // Header totals equal the sum of the line values shown to the customer.
    expect(quotation.subtotal).toBe('2208');
    expect(quotation.totalDiscount).toBe('220.8');
    expect(quotation.taxTotal).toBe('158.98');
    expect(quotation.grandTotal).toBe('2146.18');
  });

  it('ignores prices, totals and margins submitted by the client', async () => {
    const res = await request(app())
      .post(`${API}/quotations`)
      .set(auth(repToken))
      .send({
        customerId: goldCustomerId,
        currency: 'USD',
        // Hostile client: tries to dictate its own commercial values.
        subtotal: 1,
        grandTotal: 1,
        marginPercent: 99,
        blendedRiskScore: 0,
        approvalRequired: false,
        lines: [{ productId: laptopId, quantity: 1, discountPercent: 10, unitPrice: 1, lineTotal: 1, costPrice: 0 }],
      });

    expect(res.status).toBe(201);
    // Everything is recomputed from the catalog; none of the injected values stuck.
    expect(res.body.data.lines[0].unitPrice).toBe('1104');
    expect(res.body.data.grandTotal).not.toBe('1');
    expect(res.body.data.lines[0].costPrice).toBe('880');
  });

  it('stores the effective ceiling and discount excess on each line', async () => {
    const quotation = await createQuotation(repToken, goldCustomerId, [
      { productId: laptopId, quantity: 1, discountPercent: 12 },
      { productId: setupServiceId, quantity: 1, discountPercent: 18 },
    ]);

    const hardware = quotation.lines.find((l: { product: { sku: string } }) => l.product.sku === SKUS.laptop);
    const services = quotation.lines.find((l: { product: { sku: string } }) => l.product.sku === SKUS.setupService);

    // Hardware: MIN(15 tier, 15 category) = 15; 12% is compliant.
    expect(hardware.effectiveDiscountCeiling).toBe('15');
    expect(hardware.discountExcessPercent).toBe('0');

    // Services: MIN(15 tier, 10 category) = 10; 18% is 8 points over.
    expect(services.effectiveDiscountCeiling).toBe('10');
    expect(services.discountExcessPercent).toBe('8');
  });

  it('produces the documented risk score for the reference scenario', async () => {
    const quotation = await createQuotation(repToken, goldCustomerId, [
      { productId: laptopId, quantity: 2, discountPercent: 12 },
      { productId: setupServiceId, quantity: 1, discountPercent: 18 },
    ]);

    expect(quotation.blendedRiskScore).toBe('21.25');
    expect(quotation.approvalRequired).toBe(true);
  });

  it('recalculates when a discount changes', async () => {
    const quotation = await createQuotation(repToken, goldCustomerId, [
      { productId: laptopId, quantity: 1, discountPercent: 5 },
    ]);
    expect(quotation.blendedRiskScore).toBe('0');

    const res = await request(app())
      .patch(`${API}/quotation-lines/${quotation.lines[0].id}`)
      .set(auth(repToken))
      .send({ discountPercent: 40 });

    expect(res.status).toBe(200);
    expect(Number(res.body.data.quotation.blendedRiskScore)).toBeGreaterThan(0);
    expect(res.body.data.quotation.approvalRequired).toBe(true);
  });

  it('recalculates margin immediately when a line is added', async () => {
    const quotation = await createQuotation(repToken, goldCustomerId, [
      { productId: laptopId, quantity: 1, discountPercent: 0 },
    ]);
    const marginBefore = Number(quotation.marginPercent);

    const res = await request(app())
      .post(`${API}/quotations/${quotation.id}/lines`)
      .set(auth(repToken))
      .send({ productId: setupServiceId, quantity: 1, discountPercent: 0 });

    expect(res.status).toBe(201);
    expect(Number(res.body.data.quotation.marginPercent)).not.toBe(marginBefore);
  });

  it('never reports NaN or Infinity margin on a fully discounted line', async () => {
    const quotation = await createQuotation(repToken, goldCustomerId, [
      { productId: laptopId, quantity: 1, discountPercent: 100 },
    ]);

    const line = quotation.lines[0];
    expect(line.lineSubtotal).toBe('0');
    // A zero-revenue line has no meaningful margin percentage; it reports 0.
    expect(line.marginPercent).toBe('0');
    expect(Number.isFinite(Number(line.marginPercent))).toBe(true);
    expect(Number.isFinite(Number(quotation.marginPercent))).toBe(true);
  });

  it('applies a quantity break when the quantity qualifies', async () => {
    // The Gold list prices 10+ laptops at 1020 instead of 1104.
    const small = await createQuotation(repToken, goldCustomerId, [{ productId: laptopId, quantity: 9 }]);
    const large = await createQuotation(repToken, goldCustomerId, [{ productId: laptopId, quantity: 10 }]);

    expect(small.lines[0].unitPrice).toBe('1104');
    expect(large.lines[0].unitPrice).toBe('1020');
  });

  it('classifies a recurring product as a subscription line and assigns a plan', async () => {
    const cloudId = (await findProduct(SKUS.cloud)).id;
    const quotation = await createQuotation(repToken, goldCustomerId, [{ productId: cloudId, quantity: 5 }]);

    expect(quotation.lines[0].billingType).toBe('RECURRING');
    expect(quotation.lines[0].subscriptionPlan).not.toBeNull();
  });

  describe('input validation', () => {
    const invalidCases: Array<[string, Record<string, unknown>]> = [
      ['a discount above 100', { quantity: 1, discountPercent: 101 }],
      ['a negative discount', { quantity: 1, discountPercent: -1 }],
      ['a zero quantity', { quantity: 0, discountPercent: 0 }],
      ['a negative quantity', { quantity: -5, discountPercent: 0 }],
      ['a fractional quantity', { quantity: 1.5, discountPercent: 0 }],
    ];

    it.each(invalidCases)('rejects %s', async (_label, line) => {
      const res = await request(app())
        .post(`${API}/quotations`)
        .set(auth(repToken))
        .send({ customerId: goldCustomerId, currency: 'USD', lines: [{ productId: laptopId, ...line }] });

      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('rejects the JSON literals NaN and Infinity as a client error, not a crash', async () => {
      // These are not valid JSON, so they fail in the body parser. The point
      // is that they produce a clean 400 rather than a 500 or, worse, a
      // non-finite number reaching the arithmetic.
      for (const value of ['NaN', 'Infinity', '-Infinity']) {
        const res = await request(app())
          .post(`${API}/quotations`)
          .set(auth(repToken))
          .type('json')
          .send(`{"customerId":"${goldCustomerId}","currency":"USD","lines":[{"productId":"${laptopId}","quantity":1,"discountPercent":${value}}]}`);

        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('VALIDATION_ERROR');
        expect(res.body.success).toBe(false);
      }
    });

    it('rejects a numerically out-of-range discount that parses as valid JSON', async () => {
      // 1e400 parses as JSON but becomes Infinity in JavaScript.
      const res = await request(app())
        .post(`${API}/quotations`)
        .set(auth(repToken))
        .type('json')
        .send(`{"customerId":"${goldCustomerId}","currency":"USD","lines":[{"productId":"${laptopId}","quantity":1,"discountPercent":1e400}]}`);

      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('rejects an invalid currency code', async () => {
      const res = await request(app())
        .post(`${API}/quotations`)
        .set(auth(repToken))
        .send({ customerId: goldCustomerId, currency: 'DOLLARS', lines: [] });

      expect(res.status).toBe(422);
    });

    it('rejects a non-UUID customer id', async () => {
      const res = await request(app())
        .post(`${API}/quotations`)
        .set(auth(repToken))
        .send({ customerId: 'not-a-uuid', currency: 'USD', lines: [] });

      expect(res.status).toBe(422);
    });

    it('rejects an unknown product with a reference error, not a crash', async () => {
      const res = await request(app())
        .post(`${API}/quotations`)
        .set(auth(repToken))
        .send({
          customerId: goldCustomerId,
          currency: 'USD',
          lines: [{ productId: '00000000-0000-4000-8000-000000000000', quantity: 1 }],
        });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_REFERENCE');
    });

    it('refuses a negative product price at the database level', async () => {
      await expect(
        prisma.product.update({ where: { id: laptopId }, data: { basePrice: -100 } }),
      ).rejects.toThrow();
    });

    it('refuses a tax rate above 100 at the database level', async () => {
      await expect(
        prisma.product.update({ where: { id: laptopId }, data: { taxRate: 120 } }),
      ).rejects.toThrow();
    });
  });
});
