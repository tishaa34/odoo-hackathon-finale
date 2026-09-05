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

    // Catalogue prices are tax inclusive, so the quoted 1104 is kept as the
    // gross price and unitPrice is that figure with the 8% tax divided out.
    expect(quotation.lines[0].grossUnitPrice).toBe('1104');
    expect(quotation.lines[0].unitPrice).toBe('1022.22');
  });

  it('returns exactly the catalogue price once tax is added back on', async () => {
    // The property that makes tax-inclusive pricing worth having: a product
    // advertised at its list price bills at that list price, never list + tax.
    const quotation = await createQuotation(repToken, goldCustomerId, [{ productId: laptopId, quantity: 1 }]);
    const line = quotation.lines[0];

    expect(line.lineSubtotal).toBe('1022.22');
    expect(line.taxAmount).toBe('81.78');
    expect(line.lineTotal).toBe('1104');
    expect(quotation.grandTotal).toBe('1104');
  });

  it('computes discount, tax, totals and margin server-side', async () => {
    const quotation = await createQuotation(repToken, goldCustomerId, [
      { productId: laptopId, quantity: 2, discountPercent: 10 },
    ]);
    const line = quotation.lines[0];

    // 1104 gross / 1.08 = 1022.222...; x2 = 2044.44
    // discount 10% = 204.44; net = 1840.00
    expect(line.discountAmount).toBe('204.44');
    expect(line.lineSubtotal).toBe('1840');
    expect(line.netUnitPrice).toBe('920');

    // tax 8% of 1840.00 = 147.20
    expect(line.taxAmount).toBe('147.2');
    expect(line.lineTotal).toBe('1987.2');

    // margin = 1840.00 - (880 cost x 2) = 80.00
    expect(line.marginAmount).toBe('80');

    // Header totals equal the sum of the line values shown to the customer.
    expect(quotation.subtotal).toBe('2044.44');
    expect(quotation.totalDiscount).toBe('204.44');
    expect(quotation.taxTotal).toBe('147.2');
    expect(quotation.grandTotal).toBe('1987.2');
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
    expect(res.body.data.lines[0].unitPrice).toBe('1022.22');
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

    expect(quotation.blendedRiskScore).toBe('21.33');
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

  it('never reports NaN or Infinity margin on a zero-revenue line', async () => {
    // A discount can no longer reach 100%, so the zero-revenue case is now
    // reached the only way that remains: a product given away at no charge.
    // The guard being tested is the same one — margin divides by revenue.
    const category = await prisma.productCategory.findFirstOrThrow();
    const freebie = await prisma.product.create({
      data: {
        name: 'Zero-priced bundle item',
        sku: `FREE-${Date.now()}`,
        categoryId: category.id,
        currency: 'USD',
        basePrice: 0,
        costPrice: 0,
        taxRate: 0,
        productType: 'ONE_TIME',
      },
    });

    const quotation = await createQuotation(repToken, goldCustomerId, [
      { productId: freebie.id, quantity: 1, discountPercent: 0 },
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

    expect(small.lines[0].grossUnitPrice).toBe('1104');
    expect(large.lines[0].grossUnitPrice).toBe('1020');
    expect(small.lines[0].unitPrice).toBe('1022.22');
    expect(large.lines[0].unitPrice).toBe('944.44');
  });

  it('classifies a recurring product as a subscription line and assigns a plan', async () => {
    const cloudId = (await findProduct(SKUS.cloud)).id;
    const quotation = await createQuotation(repToken, goldCustomerId, [{ productId: cloudId, quantity: 5 }]);

    expect(quotation.lines[0].billingType).toBe('RECURRING');
    expect(quotation.lines[0].subscriptionPlan).not.toBeNull();
  });

  describe('input validation', () => {
    const invalidCases: Array<[string, Record<string, unknown>]> = [
      ['a three-digit discount', { quantity: 1, discountPercent: 101 }],
      // 99 is the ceiling: a discount is two digits, and 100% is a giveaway.
      ['a discount of exactly 100', { quantity: 1, discountPercent: 100 }],
      ['a discount just above the cap', { quantity: 1, discountPercent: 99.01 }],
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
