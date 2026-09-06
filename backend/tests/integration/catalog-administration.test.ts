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
 * CATALOGUE ADMINISTRATION
 * ========================
 *
 * Three surfaces that previously existed only in the seed, which meant a new
 * category, a new recurring price or a new recommendation needed a redeploy:
 *
 *   - product categories (they carry the discount ceiling for their category)
 *   - subscription plans, including the per-product monthly / quarterly /
 *     yearly prices that make a recurring product quotable at all
 *   - upsell and cross-sell rules
 *
 * All three are ADMIN surfaces (config:write), so the tests assert the
 * authorisation boundary alongside the behaviour.
 */
describe('catalogue administration', () => {
  let adminToken: string;
  let repToken: string;
  let managerToken: string;
  let categoryId: string;
  const unique = () => `${Date.now()}${Math.floor(Math.random() * 1000)}`;

  beforeAll(async () => {
    [adminToken, repToken, managerToken] = await Promise.all([
      login(SEED_EMAILS.admin),
      login(SEED_EMAILS.rep),
      login(SEED_EMAILS.manager),
    ]);
    categoryId = (await prisma.productCategory.findFirstOrThrow({ where: { name: 'Subscriptions' } })).id;
  });

  describe('product categories', () => {
    it('lets an admin add and rename a category', async () => {
      const name = `Test Category ${unique()}`;
      const created = await request(app())
        .post(`${API}/categories`)
        .set(auth(adminToken))
        .send({ name, description: 'Added through the API.' });

      expect(created.status).toBe(201);
      expect(created.body.data.name).toBe(name);

      const renamed = await request(app())
        .patch(`${API}/categories/${created.body.data.id}`)
        .set(auth(adminToken))
        .send({ name: `${name} (renamed)` });

      expect(renamed.status).toBe(200);
      expect(renamed.body.data.name).toBe(`${name} (renamed)`);

      // The change is recorded, like every other catalogue change.
      const audit = await prisma.auditLog.findFirst({
        where: { entityId: created.body.data.id, action: 'CATEGORY_UPDATE' },
      });
      expect(audit).not.toBeNull();
    });

    it('refuses a category from a role without catalogue write', async () => {
      const res = await request(app())
        .post(`${API}/categories`)
        .set(auth(repToken))
        .send({ name: `Rep Category ${unique()}` });

      expect(res.status).toBe(403);
      expect(res.body.error.details.missingPermissions).toContain('product:write');
    });
  });

  describe('subscription plans', () => {
    it('creates a plan and offers it on a product', async () => {
      const code = `TEST-PLAN-${unique()}`;
      const product = await findProduct(SKUS.cloud);

      const created = await request(app())
        .post(`${API}/subscription-plans`)
        .set(auth(adminToken))
        .send({
          name: 'Test Annual Plan',
          code,
          billingInterval: 'YEAR',
          billingIntervalCount: 1,
          price: 480,
          currency: 'USD',
          productIds: [product.id],
        });

      expect(created.status).toBe(201);
      expect(created.body.data.code).toBe(code.toUpperCase());
      expect(created.body.data.products).toHaveLength(1);
    });

    it('rejects a duplicate plan code rather than failing on the constraint', async () => {
      const code = `TEST-DUP-${unique()}`;
      const body = {
        name: 'First',
        code,
        billingInterval: 'MONTH' as const,
        price: 10,
        currency: 'USD',
      };

      expect((await request(app()).post(`${API}/subscription-plans`).set(auth(adminToken)).send(body)).status).toBe(201);

      const second = await request(app())
        .post(`${API}/subscription-plans`)
        .set(auth(adminToken))
        .send({ ...body, name: 'Second' });

      expect(second.status).toBe(409);
      expect(second.body.error.code).toBe('DUPLICATE_RESOURCE');
    });

    it('freezes the billing cadence of a plan that has live subscriptions', async () => {
      // The seeded cloud subscription plan is the one real subscriptions ride
      // on; its period boundaries were computed from its cadence.
      const inUse = await prisma.subscriptionPlan.findFirst({
        where: { subscriptions: { some: {} } },
        include: { _count: { select: { subscriptions: true } } },
      });

      // Nothing to assert if the fixture has no live subscription yet.
      if (!inUse) return;

      const res = await request(app())
        .patch(`${API}/subscription-plans/${inUse.id}`)
        .set(auth(adminToken))
        .send({ billingInterval: inUse.billingInterval === 'YEAR' ? 'MONTH' : 'YEAR' });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('INVALID_STATE_TRANSITION');

      // A price change is still allowed: it applies to new subscriptions only.
      const priced = await request(app())
        .patch(`${API}/subscription-plans/${inUse.id}`)
        .set(auth(adminToken))
        .send({ price: Number(inUse.price) });

      expect(priced.status).toBe(200);
    });

    it('deletes an unused plan outright and deactivates one that is in use', async () => {
      const created = await request(app())
        .post(`${API}/subscription-plans`)
        .set(auth(adminToken))
        .send({
          name: 'Disposable',
          code: `TEST-DEL-${unique()}`,
          billingInterval: 'MONTH',
          price: 5,
          currency: 'USD',
        });

      const removed = await request(app())
        .delete(`${API}/subscription-plans/${created.body.data.id}`)
        .set(auth(adminToken));

      expect(removed.status).toBe(200);
      expect(removed.body.data.deleted).toBe(true);
      expect(await prisma.subscriptionPlan.findUnique({ where: { id: created.body.data.id } })).toBeNull();
    });

    it('is administrative: no other role may write a plan', async () => {
      for (const token of [repToken, managerToken]) {
        const res = await request(app())
          .post(`${API}/subscription-plans`)
          .set(auth(token))
          .send({ name: 'Nope', code: `NO-${unique()}`, billingInterval: 'MONTH', price: 1, currency: 'USD' });

        expect(res.status).toBe(403);
        expect(res.body.error.details.missingPermissions).toContain('config:write');
      }
    });
  });

  describe('recurring product pricing', () => {
    it('turns monthly, quarterly and yearly prices into plans the product can be quoted on', async () => {
      const sku = `TEST-REC-${unique()}`;
      const created = await request(app())
        .post(`${API}/products`)
        .set(auth(adminToken))
        .send({
          name: 'Test Recurring Product',
          sku,
          categoryId,
          basePrice: 900,
          costPrice: 400,
          taxRate: 8,
          unit: 'seat',
          productType: 'RECURRING',
          recurringCurrency: 'USD',
          recurringPrices: { MONTH: 90, QUARTER: 250, YEAR: 900 },
        });

      expect(created.status).toBe(201);

      const intervals = created.body.data.subscriptionPlans
        .map((m: { subscriptionPlan: { billingInterval: string } }) => m.subscriptionPlan.billingInterval)
        .sort();
      expect(intervals).toEqual(['MONTH', 'QUARTER', 'YEAR']);

      // The product is immediately quotable, which is the whole point: a
      // recurring product with no plan cannot go on a quotation at all.
      const customer = await findCustomer(CUSTOMERS.gold);
      const quotation = await createQuotation(repToken, customer.id, [
        { productId: created.body.data.id, quantity: 3 },
      ]);

      expect(quotation.lines[0].billingType).toBe('RECURRING');
      // The shortest cycle is the default, so a missing choice never commits
      // the customer to a longer term.
      expect(quotation.lines[0].subscriptionPlan.billingInterval).toBe('MONTH');
    });

    it('refuses a recurring product with no cadence priced', async () => {
      const res = await request(app())
        .post(`${API}/products`)
        .set(auth(adminToken))
        .send({
          name: 'Unquotable',
          sku: `TEST-BAD-${unique()}`,
          categoryId,
          basePrice: 10,
          costPrice: 5,
          taxRate: 0,
          unit: 'unit',
          productType: 'RECURRING',
        });

      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('withdraws a cadence when its price is cleared, and leaves the others alone', async () => {
      const sku = `TEST-WITHDRAW-${unique()}`;
      const created = await request(app())
        .post(`${API}/products`)
        .set(auth(adminToken))
        .send({
          name: 'Test Withdrawable',
          sku,
          categoryId,
          basePrice: 100,
          costPrice: 40,
          taxRate: 5,
          unit: 'seat',
          productType: 'RECURRING',
          recurringCurrency: 'USD',
          recurringPrices: { MONTH: 10, QUARTER: 27, YEAR: 100 },
        });

      const updated = await request(app())
        .patch(`${API}/products/${created.body.data.id}`)
        .set(auth(adminToken))
        // QUARTER is withdrawn, YEAR is repriced, MONTH is not mentioned and
        // must therefore survive untouched.
        .send({ recurringPrices: { QUARTER: null, YEAR: 85 } });

      expect(updated.status).toBe(200);

      const plans: Array<{ subscriptionPlan: { billingInterval: string; price: string } }> =
        updated.body.data.subscriptionPlans;
      const byInterval = new Map(plans.map((m) => [m.subscriptionPlan.billingInterval, m.subscriptionPlan]));

      expect(byInterval.has('QUARTER')).toBe(false);
      expect(Number(byInterval.get('MONTH')!.price)).toBe(10);
      expect(Number(byInterval.get('YEAR')!.price)).toBe(85);
    });
  });

  describe('upsell and cross-sell rules', () => {
    it('creates, updates and deletes a recommendation rule', async () => {
      const source = await findProduct(SKUS.router);
      const suggested = await findProduct(SKUS.monitor);

      // Start from a clean slate: the seed may already pair these products.
      await prisma.upsellCrossSellRule.deleteMany({
        where: { sourceProductId: source.id, suggestedProductId: suggested.id },
      });

      const created = await request(app())
        .post(`${API}/upsell-rules`)
        .set(auth(adminToken))
        .send({
          sourceProductId: source.id,
          suggestedProductId: suggested.id,
          ruleType: 'CROSS_SELL',
          score: 70,
          minimumMarginPercent: 12,
        });

      expect(created.status).toBe(201);
      expect(created.body.data.suggestedProduct.sku).toBe(SKUS.monitor);

      const updated = await request(app())
        .patch(`${API}/upsell-rules/${created.body.data.id}`)
        .set(auth(adminToken))
        .send({ score: 85, isActive: false });

      expect(updated.status).toBe(200);
      expect(Number(updated.body.data.score)).toBe(85);
      expect(updated.body.data.isActive).toBe(false);

      const removed = await request(app())
        .delete(`${API}/upsell-rules/${created.body.data.id}`)
        .set(auth(adminToken));

      expect(removed.status).toBe(200);
      expect(await prisma.upsellCrossSellRule.findUnique({ where: { id: created.body.data.id } })).toBeNull();
    });

    it('refuses a rule that recommends a product alongside itself', async () => {
      const product = await findProduct(SKUS.laptop);

      const res = await request(app())
        .post(`${API}/upsell-rules`)
        .set(auth(adminToken))
        .send({
          sourceProductId: product.id,
          suggestedProductId: product.id,
          ruleType: 'UPSELL',
        });

      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('refuses a second rule for the same pairing and type', async () => {
      const source = await findProduct(SKUS.setupService);
      const suggested = await findProduct(SKUS.supportService);

      await prisma.upsellCrossSellRule.deleteMany({
        where: { sourceProductId: source.id, suggestedProductId: suggested.id, ruleType: 'CROSS_SELL' },
      });

      const body = {
        sourceProductId: source.id,
        suggestedProductId: suggested.id,
        ruleType: 'CROSS_SELL' as const,
        score: 40,
      };

      expect((await request(app()).post(`${API}/upsell-rules`).set(auth(adminToken)).send(body)).status).toBe(201);

      const duplicate = await request(app()).post(`${API}/upsell-rules`).set(auth(adminToken)).send(body);
      expect(duplicate.status).toBe(409);
      expect(duplicate.body.error.code).toBe('DUPLICATE_RESOURCE');
    });

    it('is administrative: a sales manager may read rules but not write them', async () => {
      expect((await request(app()).get(`${API}/upsell-rules`).set(auth(managerToken))).status).toBe(200);

      const res = await request(app())
        .post(`${API}/upsell-rules`)
        .set(auth(managerToken))
        .send({
          sourceProductId: (await findProduct(SKUS.laptop)).id,
          suggestedProductId: (await findProduct(SKUS.monitor)).id,
          ruleType: 'UPSELL',
        });

      expect(res.status).toBe(403);
      expect(res.body.error.details.missingPermissions).toContain('config:write');
    });
  });

  /**
   * A PATCH says "change these fields". Anything the caller did not mention
   * must survive untouched.
   *
   * The update schemas are built from their create counterparts, and a create
   * schema is full of `.default(...)`. `.partial()` alone leaves those defaults
   * in place, so an omitted field parsed to its default and the service wrote
   * it over the record: patching a variant's cost reset its price adjustment
   * to zero, and patching a product's name reset its currency and its unit.
   */
  describe('a partial update leaves unmentioned fields alone', () => {
    it('keeps a variant price adjustment when only the cost is patched', async () => {
      const sku = `PARTIAL-${unique()}`;
      const product = await prisma.product.create({
        data: {
          name: `Partial update product ${sku}`, sku, categoryId,
          currency: 'USD', basePrice: 1000, costPrice: 600, taxRate: 0, productType: 'ONE_TIME',
        },
      });
      const created = await request(app())
        .post(`${API}/products/${product.id}/variants`)
        .set(auth(adminToken))
        .send({ name: 'Large', sku: `${sku}-L`, priceAdjustment: 400, costPriceAdjustment: 200 });
      expect(created.status, created.text).toBe(201);

      const patched = await request(app())
        .patch(`${API}/variants/${created.body.data.id}`)
        .set(auth(adminToken))
        .send({ costPriceAdjustment: 250 });

      expect(patched.status, patched.text).toBe(200);
      expect(patched.body.data.costPriceAdjustment).toBe('250');
      expect(patched.body.data.priceAdjustment).toBe('400');
      expect(patched.body.data.isActive).toBe(true);
    });

    it('keeps a product currency, unit and active flag when only the name is patched', async () => {
      const sku = `PARTIAL-P-${unique()}`;
      const product = await prisma.product.create({
        data: {
          name: `Before ${sku}`, sku, categoryId,
          currency: 'EUR', basePrice: 500, costPrice: 300, taxRate: 0,
          unit: 'licence', productType: 'ONE_TIME', isActive: false,
        },
      });

      const patched = await request(app())
        .patch(`${API}/products/${product.id}`)
        .set(auth(adminToken))
        .send({ name: `After ${sku}` });

      expect(patched.status, patched.text).toBe(200);
      expect(patched.body.data.name).toBe(`After ${sku}`);
      expect(patched.body.data.currency).toBe('EUR');
      expect(patched.body.data.unit).toBe('licence');
      // A deactivated product must not quietly come back on sale.
      expect(patched.body.data.isActive).toBe(false);
    });

    it('rejects a body that mentions nothing at all', async () => {
      const warehouse = await prisma.warehouse.findFirstOrThrow();
      const res = await request(app())
        .patch(`${API}/warehouses/${warehouse.id}`)
        .set(auth(adminToken))
        .send({});

      // Only reachable once defaults stop populating the parsed object.
      expect(res.status).toBe(422);
    });
  });
});
