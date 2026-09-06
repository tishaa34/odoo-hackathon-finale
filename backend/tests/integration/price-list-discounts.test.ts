import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { API, app, auth, login, prisma, SEED_EMAILS } from '../setup/helpers';
import { resolvePrice } from '../../src/modules/price-lists/pricing.service';

describe('price-list percentage discounts', () => {
  let token: string;
  let tierId: string;
  let productId: string;
  let variantId: string;
  let listId: string;
  let itemId: string;
  beforeAll(async () => {
    token = await login(SEED_EMAILS.admin);
    const tier = await prisma.customerTier.create({ data: {
      name: 'Discount test tier', code: `DISC-${Date.now()}`, defaultDiscountCeiling: 99,
    } });
    tierId = tier.id;
    const category = await prisma.productCategory.findFirstOrThrow();
    const product = await prisma.product.create({ data: {
      name: 'Discount test product', sku: `DISC-${Date.now()}`, categoryId: category.id,
      currency: 'USD', basePrice: 1200, costPrice: 500, taxRate: 8, productType: 'ONE_TIME',
    } });
    productId = product.id;
    variantId = (await prisma.productVariant.create({ data: {
      productId, sku: `${product.sku}-V`, name: 'Larger variant', priceAdjustment: 300,
    } })).id;
  });
  const resolve = (quantity = 1, productVariantId?: string) => resolvePrice({
    productId, productVariantId, customerTierId: tierId, quantity, currency: 'USD',
  });
  it('creates an all-products discount and applies it without product rows', async () => {
    const older = await prisma.priceList.create({ data: {
      name: 'Older product list', code: `OLD-${Date.now()}`, customerTierId: tierId,
      currency: 'USD', validFrom: new Date('2025-01-01'),
      items: { create: { productId, price: 1140 } },
    } });
    const res = await request(app()).post(`${API}/price-lists`).set(auth(token)).send({
      name: 'All products discount', code: `ALL-${Date.now()}`, customerTierId: tierId,
      currency: 'USD', validFrom: '2026-01-01', allProductsDiscountPercent: 10,
    });
    expect(res.status, res.text).toBe(201);
    listId = res.body.data.id;
    expect(res.body.data.allProductsDiscountPercent).toBe('10');
    expect((await resolve()).unitPrice.toFixed(2)).toBe('1080.00');
    expect((await resolve(1, variantId)).unitPrice.toFixed(2)).toBe('1350.00');
    await prisma.priceList.update({ where: { id: older.id }, data: { isActive: false } });
  });
  it('covers products added after the list was created', async () => {
    const source = await prisma.product.findUniqueOrThrow({ where: { id: productId } });
    const product = await prisma.product.create({ data: {
      name: 'Later product', sku: `LATER-${Date.now()}`, categoryId: source.categoryId,
      basePrice: 200, costPrice: 100, taxRate: 0, productType: 'ONE_TIME', currency: 'USD',
    } });
    const result = await resolvePrice({ productId: product.id, customerTierId: tierId, quantity: 1, currency: 'USD' });
    expect(result.unitPrice.toFixed(2)).toBe('180.00');
  });
  it('uses an individual discount instead of stacking the all-products discount', async () => {
    const res = await request(app()).post(`${API}/price-lists/${listId}/items`).set(auth(token))
      .send({ productId, discountPercent: 25, minimumQuantity: 2, maximumQuantity: 5 });
    expect(res.status, res.text).toBe(201);
    itemId = res.body.data.id;
    expect((await resolve()).unitPrice.toFixed(2)).toBe('1080.00');
    expect((await resolve(2)).unitPrice.toFixed(2)).toBe('900.00');
    expect((await resolve(6)).unitPrice.toFixed(2)).toBe('1080.00');
    expect((await resolve(2, variantId)).unitPrice.toFixed(2)).toBe('1125.00');
  });
  it('edits the list and a product discount, including the 0 and 99 boundaries', async () => {
    const edited = await request(app()).patch(`${API}/price-lists/${listId}`).set(auth(token))
      .send({ name: 'Updated list', allProductsDiscountPercent: 0 });
    expect(edited.status).toBe(200);
    expect((await resolve()).unitPrice.toFixed(2)).toBe('1200.00');
    const rule = await request(app()).patch(`${API}/price-list-items/${itemId}`).set(auth(token))
      .send({ discountPercent: 99 });
    expect(rule.status).toBe(200);
    // 1200 at the deepest discount the system allows leaves 1% of the price.
    expect((await resolve(2)).unitPrice.toFixed(2)).toBe('12.00');
    const detail = await request(app()).get(`${API}/price-lists/${listId}`).set(auth(token));
    expect(detail.body.data.name).toBe('Updated list');
    expect(detail.body.data.items[0].discountPercent).toBe('99');
  });
  it.each([-1, 99.01, 100, 101])('rejects %s percent on create and update', async (discount) => {
    const headers = auth(token);
    const results = await Promise.all([
      request(app()).post(`${API}/price-lists`).set(headers).send({ name: 'Invalid', code: 'INVALID', currency: 'USD', validFrom: '2026-01-01', allProductsDiscountPercent: discount }),
      request(app()).patch(`${API}/price-lists/${listId}`).set(headers).send({ allProductsDiscountPercent: discount }),
      request(app()).post(`${API}/price-lists/${listId}/items`).set(headers).send({ productId, discountPercent: discount }),
      request(app()).patch(`${API}/price-list-items/${itemId}`).set(headers).send({ discountPercent: discount }),
    ]);
    for (const result of results) expect(result.status, result.text).toBe(422);
  });
  it('replaces a legacy fixed-price rule when edited to a discount', async () => {
    const legacy = await prisma.priceListItem.create({ data: {
      priceListId: listId, productVariantId: variantId, minimumQuantity: 1, price: 1000,
    } });
    expect((await resolve(1, variantId)).unitPrice.toFixed(2)).toBe('1000.00');
    const res = await request(app()).patch(`${API}/price-list-items/${legacy.id}`).set(auth(token))
      .send({ discountPercent: 20 });
    expect(res.status, res.text).toBe(200);
    expect((await resolve(1, variantId)).unitPrice.toFixed(2)).toBe('1200.00');
  });
  /**
   * A fixed price authored against the PRODUCT prices its standard build. The
   * dearer configurations still cost more to supply, so their uplift has to
   * survive the price list — otherwise the big variant sells at the small
   * variant's price while carrying the big variant's cost, and the margin
   * disappears without anything on screen saying so.
   */
  it('adds the variant uplift to a fixed product price, but not to a fixed variant price', async () => {
    const list = await prisma.priceList.create({ data: {
      name: 'Fixed price list', code: `FIX-${Date.now()}`, customerTierId: tierId,
      currency: 'USD', validFrom: new Date('2026-02-01'),
      items: { create: { productId, price: 1000 } },
    } });

    // Base build takes the fixed price; the +300 variant takes it plus 300.
    expect((await resolve(1)).unitPrice.toFixed(2)).toBe('1000.00');
    expect((await resolve(1, variantId)).unitPrice.toFixed(2)).toBe('1300.00');

    // Cost follows the variant either way, so the margin stays truthful.
    expect((await resolve(1, variantId)).costPrice.toFixed(2)).toBe('500.00');

    // A row naming the variant is already a price for that exact build, so it
    // is taken as authored rather than having the uplift added twice.
    await prisma.priceListItem.create({
      data: { priceListId: list.id, productVariantId: variantId, price: 1250, minimumQuantity: 1 },
    });
    expect((await resolve(1, variantId)).unitPrice.toFixed(2)).toBe('1250.00');

    await prisma.priceList.update({ where: { id: list.id }, data: { isActive: false } });
  });
  it('can turn off the all-products discount and retains individual rules', async () => {
    const res = await request(app()).patch(`${API}/price-lists/${listId}`).set(auth(token))
      .send({ allProductsDiscountPercent: null });
    expect(res.status).toBe(200);
    expect((await resolve()).source).toBe('PRODUCT_BASE_PRICE');
    // The 99% product rule from the previous test survives: 1200 less 99% is
    // 12.00, which no fallback path could produce by accident.
    expect((await resolve(2)).unitPrice.toFixed(2)).toBe('12.00');
  });
});
