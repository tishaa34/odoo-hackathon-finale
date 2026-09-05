import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { API, app, auth, login, prisma, SEED_EMAILS } from '../setup/helpers';
import {
  createPriceConversionContext,
  resolvePrice,
} from '../../src/modules/price-lists/pricing.service';

describe('product currency pricing', () => {
  let token: string;
  let categoryId: string;
  let customerId: string;
  const productIds: string[] = [];
  const rates = { EUR: 0.9, GBP: 0.8, INR: 80, JPY: 150 };
  beforeAll(async () => {
    token = await login(SEED_EMAILS.admin);
    categoryId = (await prisma.productCategory.findFirstOrThrow({ where: { name: 'Hardware' } }))
      .id;
    customerId = (await prisma.customer.findFirstOrThrow()).id;
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await prisma.quotation.deleteMany({
      where: { lines: { some: { productId: { in: productIds } } } },
    });
    productIds.length = 0;
    await prisma.exchangeRate.deleteMany();
  });
  function provider() {
    return vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(
        async () =>
          new Response(
            JSON.stringify({ base: 'USD', date: new Date().toISOString().slice(0, 10), rates }),
            { status: 200 },
          ),
      );
  }
  async function product(currency = 'USD') {
    const result = await request(app())
      .post(`${API}/products`)
      .set(auth(token))
      .send({
        name: 'Currency test product',
        sku: `FX-${crypto.randomUUID()}`,
        categoryId,
        basePrice: 100,
        costPrice: 60,
        taxRate: 0,
        productType: 'ONE_TIME',
        currency,
      });
    expect(result.status, result.text).toBe(201);
    productIds.push(result.body.data.id);
    return result.body.data as {
      id: string;
      currency: string;
      basePrice: string;
      costPrice: string;
    };
  }
  it('persists catalog currency and converts USD to EUR without changing the catalog', async () => {
    provider();
    const p = await product();
    const quote = await request(app())
      .post(`${API}/quotations`)
      .set(auth(token))
      .send({
        customerId,
        currency: 'EUR',
        lines: [{ productId: p.id, quantity: 2, discountPercent: 10 }],
      });
    expect(quote.status, quote.text).toBe(201);
    expect(Number(quote.body.data.lines[0].grossUnitPrice)).toBe(90);
    expect(Number(quote.body.data.lines[0].costPrice)).toBe(54);
    expect(Number(quote.body.data.grandTotal)).toBe(162);
    const unchanged = await prisma.product.findUniqueOrThrow({ where: { id: p.id } });
    expect(unchanged.currency).toBe('USD');
    expect(Number(unchanged.basePrice)).toBe(100);
    const edited = await request(app())
      .patch(`${API}/quotations/${quote.body.data.id}`)
      .set(auth(token))
      .send({ currency: 'INR' });
    expect(edited.status, edited.text).toBe(200);
    expect(Number(edited.body.data.quotation.lines[0].grossUnitPrice)).toBe(8000);
    expect(Number(edited.body.data.quotation.grandTotal)).toBe(14400);
  });
  it('cross-converts original EUR prices to INR using full precision', async () => {
    provider();
    const p = await product('EUR');
    const result = await resolvePrice({ productId: p.id, quantity: 1, currency: 'INR' });
    expect(result.unitPrice.toFixed(2)).toBe('8888.89');
    expect(result.costPrice.toFixed(2)).toBe('5333.33');
  });
  it('keeps explicit target-currency price lists and converts cost once', async () => {
    provider();
    const p = await product();
    const list = await prisma.priceList.create({
      data: {
        name: 'EUR pricing',
        code: `FX-${crypto.randomUUID()}`,
        currency: 'EUR',
        validFrom: new Date(0),
      },
    });
    await prisma.priceListItem.create({
      data: { priceListId: list.id, productId: p.id, price: 75, minimumQuantity: 1 },
    });
    const result = await resolvePrice({ productId: p.id, quantity: 1, currency: 'EUR' });
    expect(Number(result.unitPrice)).toBe(75);
    expect(Number(result.costPrice)).toBe(54);
    expect(result.source).toBe('DEFAULT_PRICE_LIST');
  });
  it('shares one snapshot across lines and converts variant adjustments', async () => {
    const fetch = provider();
    const p = await product();
    const v = await prisma.productVariant.create({
      data: {
        productId: p.id,
        name: 'Large',
        sku: `FX-V-${crypto.randomUUID()}`,
        priceAdjustment: 25,
        costPriceAdjustment: 10,
      },
    });
    const conversionContext = createPriceConversionContext();
    const first = await resolvePrice({
      productId: p.id,
      productVariantId: v.id,
      quantity: 1,
      currency: 'EUR',
      conversionContext,
    });
    await prisma.exchangeRate.updateMany({ where: { quoteCurrency: 'EUR' }, data: { rate: 0.5 } });
    const second = await resolvePrice({
      productId: p.id,
      quantity: 1,
      currency: 'EUR',
      conversionContext,
    });
    expect(Number(first.unitPrice)).toBe(112.5);
    expect(Number(first.costPrice)).toBe(63);
    expect(Number(second.unitPrice)).toBe(90);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('does not need rates for same-currency pricing, and refuses absent foreign rates', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Provider offline'));
    const p = await product('GBP');
    expect(
      Number((await resolvePrice({ productId: p.id, quantity: 1, currency: 'GBP' })).unitPrice),
    ).toBe(100);
    expect(fetch).not.toHaveBeenCalled();
    await expect(resolvePrice({ productId: p.id, quantity: 1, currency: 'EUR' })).rejects.toThrow(
      'No exchange rates',
    );
  });
  it('refuses stale or inconsistent rates instead of saving misleading prices', async () => {
    provider();
    const p = await product();
    await resolvePrice({ productId: p.id, quantity: 1, currency: 'EUR' });
    await prisma.exchangeRate.updateMany({
      where: { quoteCurrency: 'EUR' },
      data: { asOf: new Date('2000-01-01') },
    });
    await expect(createPriceConversionContext()('EUR', 'INR')).rejects.toThrow(
      'consistent exchange-rate snapshot',
    );
    await prisma.exchangeRate.updateMany({
      data: { asOf: new Date(), fetchedAt: new Date(0) },
    });
    vi.mocked(globalThis.fetch).mockRejectedValue(new Error('Provider offline'));
    await expect(resolvePrice({ productId: p.id, quantity: 1, currency: 'EUR' })).rejects.toThrow(
      'could not be refreshed',
    );
  });
  it('does not reprice a saved quotation when inspecting risk after rates change', async () => {
    provider();
    const p = await product();
    const quote = await request(app())
      .post(`${API}/quotations`)
      .set(auth(token))
      .send({
        customerId,
        currency: 'EUR',
        lines: [{ productId: p.id, quantity: 1, discountPercent: 0 }],
      });
    expect(quote.status, quote.text).toBe(201);
    await prisma.exchangeRate.updateMany({ where: { quoteCurrency: 'EUR' }, data: { rate: 0.5 } });
    const review = await request(app())
      .get(`${API}/quotations/${quote.body.data.id}/risk`)
      .set(auth(token));
    expect(review.status, review.text).toBe(200);
    expect(Number(review.body.data.totals.grandTotal)).toBe(90);
    expect(
      Number(
        (await prisma.quotation.findUniqueOrThrow({ where: { id: quote.body.data.id } }))
          .grandTotal,
      ),
    ).toBe(90);
  });
});
