import { beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import {
  API,
  app,
  auth,
  CUSTOMERS,
  findCustomer,
  findProduct,
  login,
  prisma,
  SEED_EMAILS,
  SKUS,
} from '../setup/helpers';
import { PriceSource, resolvePrice } from '../../src/modules/price-lists/pricing.service';

/**
 * Price resolution order is a documented contract, so each tier of the
 * fallback chain is tested in isolation.
 */
describe('price resolution', () => {
  let goldTierId: string;
  let bronzeTierId: string;
  let laptopId: string;
  let adminToken: string;

  beforeAll(async () => {
    adminToken = await login(SEED_EMAILS.admin);
    goldTierId = (await prisma.customerTier.findUniqueOrThrow({ where: { code: 'GOLD' } })).id;
    bronzeTierId = (await prisma.customerTier.findUniqueOrThrow({ where: { code: 'BRONZE' } })).id;
    laptopId = (await findProduct(SKUS.laptop)).id;
  });

  it('prefers the customer tier price list above everything else', async () => {
    const result = await resolvePrice({
      productId: laptopId,
      customerTierId: goldTierId,
      quantity: 1,
      currency: 'USD',
    });

    expect(result.source).toBe(PriceSource.TIER_PRICE_LIST);
    expect(result.unitPrice.toFixed(2)).toBe('1104.00'); // 1200 base x 0.92
    expect(result.priceListId).not.toBeNull();
  });

  it('gives different tiers different prices for the same product', async () => {
    const gold = await resolvePrice({
      productId: laptopId,
      customerTierId: goldTierId,
      quantity: 1,
      currency: 'USD',
    });
    const bronze = await resolvePrice({
      productId: laptopId,
      customerTierId: bronzeTierId,
      quantity: 1,
      currency: 'USD',
    });

    expect(gold.unitPrice.lessThan(bronze.unitPrice)).toBe(true);
  });

  it('falls back to the default price list when the tier has no entry', async () => {
    const tier = await prisma.customerTier.create({
      data: { name: `Unlisted ${Date.now()}`, code: `UNL${Date.now()}`, defaultDiscountCeiling: 5 },
    });

    const result = await resolvePrice({
      productId: laptopId,
      customerTierId: tier.id,
      quantity: 1,
      currency: 'USD',
    });

    expect(result.source).toBe(PriceSource.DEFAULT_PRICE_LIST);
    expect(result.unitPrice.toFixed(2)).toBe('1200.00');
  });

  it('falls back to base + variant adjustment when no price list applies', async () => {
    const product = await prisma.product.create({
      data: {
        name: `Unpriced Product ${Date.now()}`,
        sku: `UNPRICED-${Date.now()}`,
        categoryId: (await prisma.productCategory.findFirstOrThrow({ where: { name: 'Hardware' } }))
          .id,
        basePrice: 500,
        costPrice: 300,
        taxRate: 8,
        productType: 'ONE_TIME',
      },
    });

    const bare = await resolvePrice({
      productId: product.id,
      customerTierId: goldTierId,
      quantity: 1,
      currency: 'USD',
    });
    expect(bare.source).toBe(PriceSource.PRODUCT_BASE_PRICE);
    expect(bare.unitPrice.toFixed(2)).toBe('500.00');

    const variant = await prisma.productVariant.create({
      data: {
        productId: product.id,
        sku: `${product.sku}-XL`,
        name: 'XL',
        priceAdjustment: 75,
        costPriceAdjustment: 40,
      },
    });

    const withVariant = await resolvePrice({
      productId: product.id,
      productVariantId: variant.id,
      customerTierId: goldTierId,
      quantity: 1,
      currency: 'USD',
    });

    expect(withVariant.source).toBe(PriceSource.VARIANT_PRICE);
    expect(withVariant.unitPrice.toFixed(2)).toBe('575.00');
    // Cost follows the catalog, never the selling price.
    expect(withVariant.costPrice.toFixed(2)).toBe('340.00');
  });

  it('applies the deepest qualifying quantity break', async () => {
    const below = await resolvePrice({
      productId: laptopId,
      customerTierId: goldTierId,
      quantity: 9,
      currency: 'USD',
    });
    const at = await resolvePrice({
      productId: laptopId,
      customerTierId: goldTierId,
      quantity: 10,
      currency: 'USD',
    });
    const above = await resolvePrice({
      productId: laptopId,
      customerTierId: goldTierId,
      quantity: 50,
      currency: 'USD',
    });

    expect(below.unitPrice.toFixed(2)).toBe('1104.00');
    expect(at.unitPrice.toFixed(2)).toBe('1020.00');
    expect(above.unitPrice.toFixed(2)).toBe('1020.00');
  });

  it('ignores a price list in a different currency', async () => {
    const provider = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response(
          JSON.stringify({
            base: 'USD',
            date: new Date().toISOString().slice(0, 10),
            rates: { EUR: 0.9 },
          }),
          { status: 200 },
        ),
      );
    try {
      const result = await resolvePrice({
        productId: laptopId,
        customerTierId: goldTierId,
        quantity: 1,
        currency: 'EUR',
      });
      // No EUR list exists, so convert the USD catalog price.
      expect(result.source).toBe(PriceSource.PRODUCT_BASE_PRICE);
      expect(Number(result.unitPrice)).toBe(1080);
    } finally {
      provider.mockRestore();
      await prisma.exchangeRate.deleteMany();
    }
  });

  it('ignores an expired price list', async () => {
    const gold = await prisma.priceList.findUniqueOrThrow({ where: { code: 'GOLD' } });
    await prisma.priceList.update({ where: { id: gold.id }, data: { isActive: false } });

    const result = await resolvePrice({
      productId: laptopId,
      customerTierId: goldTierId,
      quantity: 1,
      currency: 'USD',
    });
    expect(result.source).toBe(PriceSource.DEFAULT_PRICE_LIST);

    await prisma.priceList.update({ where: { id: gold.id }, data: { isActive: true } });
  });

  it('exposes the resolution through an endpoint so the UI never computes it', async () => {
    const customer = await findCustomer(CUSTOMERS.gold);
    const res = await request(app())
      .get(`${API}/price-lists/resolve`)
      .query({ productId: laptopId, customerId: customer.id, quantity: 10, currency: 'USD' })
      .set(auth(adminToken));

    expect(res.status).toBe(200);
    expect(res.body.data.unitPrice).toBe('1020');
    expect(res.body.data.source).toBe('TIER_PRICE_LIST');
  });

  describe('price list integrity', () => {
    it('rejects an item that targets neither a product nor a variant', async () => {
      const list = await prisma.priceList.findUniqueOrThrow({ where: { code: 'DEFAULT' } });

      const res = await request(app())
        .post(`${API}/price-lists/${list.id}/items`)
        .set(auth(adminToken))
        .send({ price: 100, minimumQuantity: 1 });

      expect(res.status).toBe(422);
    });

    it('rejects an item that targets both a product and a variant', async () => {
      const list = await prisma.priceList.findUniqueOrThrow({ where: { code: 'DEFAULT' } });
      const variant = await prisma.productVariant.findFirstOrThrow();

      const res = await request(app())
        .post(`${API}/price-lists/${list.id}/items`)
        .set(auth(adminToken))
        .send({
          productId: laptopId,
          productVariantId: variant.id,
          price: 100,
          minimumQuantity: 1,
        });

      expect(res.status).toBe(422);
    });

    it('rejects a duplicate product at the same quantity break', async () => {
      const list = await prisma.priceList.findUniqueOrThrow({ where: { code: 'DEFAULT' } });

      const res = await request(app())
        .post(`${API}/price-lists/${list.id}/items`)
        .set(auth(adminToken))
        .send({ productId: laptopId, price: 999, minimumQuantity: 1 });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('DUPLICATE_RESOURCE');
    });

    it('rejects a maximum quantity below the minimum', async () => {
      const list = await prisma.priceList.findUniqueOrThrow({ where: { code: 'DEFAULT' } });

      const res = await request(app())
        .post(`${API}/price-lists/${list.id}/items`)
        .set(auth(adminToken))
        .send({ productId: laptopId, price: 100, minimumQuantity: 10, maximumQuantity: 5 });

      expect(res.status).toBe(422);
    });

    it('rejects a negative price', async () => {
      const list = await prisma.priceList.findUniqueOrThrow({ where: { code: 'DEFAULT' } });

      const res = await request(app())
        .post(`${API}/price-lists/${list.id}/items`)
        .set(auth(adminToken))
        .send({ productId: laptopId, price: -1, minimumQuantity: 1 });

      expect(res.status).toBe(422);
    });

    it('rejects validFrom after validTo', async () => {
      const res = await request(app())
        .post(`${API}/price-lists`)
        .set(auth(adminToken))
        .send({
          name: 'Backwards list',
          code: `BACK${Date.now()}`,
          currency: 'USD',
          validFrom: '2027-01-01',
          validTo: '2026-01-01',
        });

      expect(res.status).toBe(422);
    });

    it('refuses a duplicate price list row at the database level', async () => {
      const list = await prisma.priceList.findUniqueOrThrow({ where: { code: 'DEFAULT' } });

      await expect(
        prisma.priceListItem.create({
          data: { priceListId: list.id, productId: laptopId, price: 111, minimumQuantity: 1 },
        }),
      ).rejects.toThrow();
    });
  });

  describe('variant pricing rules', () => {
    it('refuses a variant adjustment that would make the price negative', async () => {
      const res = await request(app())
        .post(`${API}/products/${laptopId}/variants`)
        .set(auth(adminToken))
        .send({ sku: `NEG-${Date.now()}`, name: 'Negative variant', priceAdjustment: -5000 });

      expect(res.status).toBe(422);
    });

    it('refuses a base price drop that would make an existing variant negative', async () => {
      // A product whose variant is priced BELOW the base price: dropping the
      // base far enough would take that variant negative.
      const product = await prisma.product.create({
        data: {
          name: `Discounted Variant Product ${Date.now()}`,
          sku: `DVP-${Date.now()}`,
          categoryId: (
            await prisma.productCategory.findFirstOrThrow({ where: { name: 'Hardware' } })
          ).id,
          basePrice: 1000,
          costPrice: 600,
          taxRate: 8,
          productType: 'ONE_TIME',
        },
      });

      await prisma.productVariant.create({
        data: {
          productId: product.id,
          sku: `${product.sku}-SM`,
          name: 'Small',
          priceAdjustment: -400,
        },
      });

      // 300 base with a -400 adjustment would price the variant at -100.
      const rejected = await request(app())
        .patch(`${API}/products/${product.id}`)
        .set(auth(adminToken))
        .send({ basePrice: 300 });

      expect(rejected.status).toBe(422);
      expect(rejected.body.error.details.variantSku).toBe(`${product.sku}-SM`);

      // A drop that keeps the variant non-negative is allowed.
      const allowed = await request(app())
        .patch(`${API}/products/${product.id}`)
        .set(auth(adminToken))
        .send({ basePrice: 450 });

      expect(allowed.status).toBe(200);
    });
  });
});
