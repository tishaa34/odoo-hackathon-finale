import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { API, app, auth, login, prisma, SEED_EMAILS } from '../setup/helpers';
import { consolidate, convert, getRates } from '../../src/modules/currency/exchange-rate.service';

/**
 * FOREIGN EXCHANGE
 * ================
 *
 * The behaviour worth defending is a negative one: this module must never
 * produce a rate it did not get from a provider. A hardcoded fallback would be
 * far worse than an outage, because an outage is visible and a plausible
 * constant silently misstates every converted total until somebody notices.
 *
 * The provider is stubbed here rather than called, so the suite neither
 * depends on someone else's uptime nor asserts against a rate that moves
 * daily. What is asserted is the arithmetic, the caching, the staleness
 * reporting, and the refusals.
 */
describe('currency conversion', () => {
  let adminToken: string;
  let repToken: string;

  const PROVIDER_RATES = { EUR: 0.9, GBP: 0.8, INR: 80, JPY: 150 };

  /**
   * Stands in for the rate provider, so no test depends on the network.
   *
   * A NEW Response per call, deliberately: a Response body can only be read
   * once, so a single shared instance makes the second caller fail with
   * "body already read" rather than with anything meaningful.
   */
  function stubProvider(rates: Record<string, number> = PROVIDER_RATES, date = '2026-09-04') {
    return vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(
        new Response(JSON.stringify({ amount: 1, base: 'USD', date, rates }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );
  }

  beforeAll(async () => {
    [adminToken, repToken] = await Promise.all([login(SEED_EMAILS.admin), login(SEED_EMAILS.rep)]);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await prisma.exchangeRate.deleteMany();
  });

  it('stores what the provider published, including its reference date', async () => {
    stubProvider();
    const snapshot = await getRates('USD', true);

    expect(snapshot.stale).toBe(false);
    expect(snapshot.asOf?.toISOString().slice(0, 10)).toBe('2026-09-04');
    expect(Number(snapshot.rates.find((r) => r.quoteCurrency === 'INR')!.rate)).toBe(80);

    // Persisted, so a later read does not need the provider again.
    const stored = await prisma.exchangeRate.findMany({ where: { baseCurrency: 'USD' } });
    expect(stored.length).toBe(Object.keys(PROVIDER_RATES).length);
  });

  it('serves the cache without calling the provider again', async () => {
    const spy = stubProvider();
    await getRates('USD', true);
    expect(spy).toHaveBeenCalledTimes(1);

    // Well inside the TTL, so this must not reach the network.
    await getRates('USD');
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('coalesces concurrent refreshes into a single provider call', async () => {
    const spy = stubProvider();

    // The dashboard consolidates three figures in parallel, each of which
    // needs rates. Without coalescing that is three requests to the provider
    // for one page load, and three racing writes of the same rows.
    const snapshots = await Promise.all([getRates('USD'), getRates('USD'), getRates('USD')]);

    expect(spy).toHaveBeenCalledTimes(1);
    expect(snapshots.every((snapshot) => !snapshot.stale)).toBe(true);
  });

  it('converts, crosses through the base, and is exact on identity', async () => {
    stubProvider();

    const direct = await convert('USD', 'INR', 250);
    expect(Number(direct.converted)).toBe(20000);
    expect(Number(direct.rate)).toBe(80);

    // EUR->INR has no stored row: it is crossed as (USD->INR) / (USD->EUR).
    const crossed = await convert('EUR', 'INR', 100);
    expect(Number(crossed.converted)).toBeCloseTo((100 * 80) / 0.9, 2);

    // The inverse direction is the reciprocal, not a second stored rate.
    const inverse = await convert('INR', 'USD', 8000);
    expect(Number(inverse.converted)).toBe(100);

    const identity = await convert('INR', 'INR', 42.5);
    expect(Number(identity.rate)).toBe(1);
    expect(Number(identity.converted)).toBe(42.5);
  });

  it('rounds once, at the end, rather than rounding the rate first', async () => {
    stubProvider({ INR: 83.333333 });

    // Rounding the rate to 83.33 and multiplying would give 833,300.00; the
    // correct answer keeps the rate whole until the final rounding.
    const result = await convert('USD', 'INR', 10000);
    expect(Number(result.converted)).toBe(833333.33);
  });

  it('refuses to convert a currency nobody has published a rate for', async () => {
    stubProvider();
    await getRates('USD', true);

    await expect(convert('USD', 'ZWL', 100)).rejects.toMatchObject({
      statusCode: 400,
      code: 'INVALID_REFERENCE',
    });
  });

  it('fails rather than inventing a rate when nothing is cached and the provider is down', async () => {
    // This is the whole point of the module: no fallback constant exists.
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network unreachable'));

    await expect(getRates('USD', true)).rejects.toMatchObject({
      statusCode: 503,
      code: 'SERVICE_UNAVAILABLE',
    });
  });

  it('serves a real stale rate when the provider is down, and says that it is stale', async () => {
    stubProvider();
    await getRates('USD', true);

    // Age the cache past the TTL, then take the provider away.
    await prisma.exchangeRate.updateMany({
      data: { fetchedAt: new Date(Date.now() - 90 * 24 * 60 * 60 * 1000) },
    });
    vi.restoreAllMocks();
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network unreachable'));

    const snapshot = await getRates('USD');

    // Yesterday's published rate is a fact and is still served — but labelled.
    expect(snapshot.stale).toBe(true);
    expect(snapshot.refreshError).toContain('network unreachable');
    expect(Number(snapshot.rates.find((r) => r.quoteCurrency === 'INR')!.rate)).toBe(80);
  });

  it('ignores a rate the provider returns as zero or negative', async () => {
    stubProvider({ INR: 80, EUR: 0, GBP: -1 });
    const snapshot = await getRates('USD', true);

    const currencies = snapshot.rates.map((r) => r.quoteCurrency);
    expect(currencies).toContain('INR');
    expect(currencies).not.toContain('EUR');
    expect(currencies).not.toContain('GBP');
  });

  describe('consolidating mixed currencies', () => {
    it('converts each currency before adding, rather than summing raw amounts', async () => {
      stubProvider();
      await getRates('USD', true);

      const result = await consolidate(
        [
          { currency: 'USD', amount: 100 },
          { currency: 'EUR', amount: 90 },
          { currency: 'INR', amount: 8000 },
        ],
        'USD',
      );

      // 100 USD + (90 EUR = 100 USD) + (8000 INR = 100 USD) = 300 USD.
      // Naive addition would have produced 8190 of nothing in particular.
      expect(Number(result.total)).toBe(300);
      expect(result.unconvertible).toEqual([]);
      expect(result.breakdown).toHaveLength(3);
    });

    it('excludes and names a currency it cannot convert, instead of adding it at 1:1', async () => {
      stubProvider();
      await getRates('USD', true);

      const result = await consolidate(
        [
          { currency: 'USD', amount: 100 },
          { currency: 'ZWL', amount: 999999 },
        ],
        'USD',
      );

      expect(Number(result.total)).toBe(100);
      expect(result.unconvertible).toEqual(['ZWL']);
    });
  });

  describe('routes', () => {
    it('exposes rates and conversion to any internal role', async () => {
      stubProvider();

      const rates = await request(app()).get(`${API}/exchange-rates`).set(auth(repToken));
      expect(rates.status).toBe(200);
      expect(rates.body.data.supported).toContain('INR');

      const converted = await request(app())
        .get(`${API}/exchange-rates/convert?from=USD&to=INR&amount=2500`)
        .set(auth(repToken));

      expect(converted.status).toBe(200);
      expect(Number(converted.body.data.converted)).toBe(200000);
      // The rate and its publication date travel with the answer, so a
      // converted figure is never a bare number to be taken on trust.
      expect(converted.body.data.asOf).toBeTruthy();
      expect(converted.body.data.provider).toBeTruthy();
    });

    it('coerces the amount from the query string', async () => {
      stubProvider();
      // Regression: a non-coercing schema rejected every request, because a
      // query parameter is always a string.
      const res = await request(app())
        .get(`${API}/exchange-rates/convert?from=USD&to=INR&amount=1`)
        .set(auth(adminToken));

      expect(res.status).toBe(200);
      expect(Number(res.body.data.converted)).toBe(80);
    });

    it('rejects a malformed currency code', async () => {
      const res = await request(app())
        .get(`${API}/exchange-rates/convert?from=DOLLARS&to=INR&amount=1`)
        .set(auth(adminToken));

      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('consolidates the dashboard into the requested currency', async () => {
      stubProvider();

      const usd = await request(app())
        .get(`${API}/reports/dashboard?displayCurrency=USD`)
        .set(auth(adminToken));
      const inr = await request(app())
        .get(`${API}/reports/dashboard?displayCurrency=INR`)
        .set(auth(adminToken));

      expect(usd.status).toBe(200);
      expect(inr.status).toBe(200);
      expect(usd.body.data.conversion.converted).toBe(true);
      expect(inr.body.data.conversion.currency).toBe('INR');

      // The seeded pipeline is priced in USD, so the INR figure is the USD one
      // at the published rate — not the same number relabelled.
      expect(Number(inr.body.data.pipeline.value)).toBeCloseTo(
        Number(usd.body.data.pipeline.value) * 80,
        0,
      );
    });

    it('reports unconverted sums rather than guessing when no rate exists', async () => {
      vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network unreachable'));

      const res = await request(app())
        .get(`${API}/reports/dashboard?displayCurrency=INR`)
        .set(auth(adminToken));

      // The dashboard still loads — it just refuses to pretend it converted.
      expect(res.status).toBe(200);
      expect(res.body.data.conversion.converted).toBe(false);
      expect(res.body.data.conversion.reason).toBeTruthy();
    });
  });
});
