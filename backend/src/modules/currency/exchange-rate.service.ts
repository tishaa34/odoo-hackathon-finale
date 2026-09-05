import { prisma } from '../../database/prisma';
import { AppError, ErrorCode } from '../../common/errors/app-error';
import { logger } from '../../config/logger';
import { env } from '../../config/env';
import { dec, money, type Decimal } from '../../common/utils/money';

/**
 * FOREIGN EXCHANGE
 * ================
 *
 * The one rule this module exists to enforce: a rate is FETCHED or it is
 * refused. Nothing here ever falls back to a plausible-looking constant. A
 * hardcoded "1 USD = 83 INR" is worse than an error, because an error is
 * visible and a stale constant quietly misstates every converted total on
 * every screen for as long as nobody notices.
 *
 * So there are exactly three outcomes for any conversion:
 *
 *   fresh   — a rate fetched within the TTL. Used silently.
 *   stale   — a real published rate, older than the TTL, because the provider
 *             could not be reached. Used, but flagged, with the date it was
 *             published so the caller can say how old it is.
 *   absent  — no rate has ever been fetched for this pair. The conversion
 *             fails. It does not guess.
 *
 * Rates come from the European Central Bank via Frankfurter, which needs no
 * API key. The ECB publishes once per working day, so `asOf` (the provider's
 * reference date) is deliberately distinct from `fetchedAt` (when we last
 * asked): a rate fetched a minute ago may still be Friday's.
 */

/** Currencies the workspace quotes in, plus the ones people ask about. */
export const SUPPORTED_CURRENCIES = ['USD', 'EUR', 'GBP', 'INR', 'AUD', 'CAD', 'JPY', 'SGD', 'AED', 'CHF'] as const;

export type SupportedCurrency = (typeof SUPPORTED_CURRENCIES)[number];

/** The pivot every stored rate is quoted against. */
export const BASE_CURRENCY = 'USD';

export interface RateQuote {
  quoteCurrency: string;
  rate: Decimal;
  asOf: Date;
  fetchedAt: Date;
  provider: string;
}

export interface RateSnapshot {
  base: string;
  rates: RateQuote[];
  /** The provider's reference date shared by this set of rates. */
  asOf: Date | null;
  fetchedAt: Date | null;
  provider: string | null;
  /** True when the cache is older than the TTL and a refresh did not succeed. */
  stale: boolean;
  /** Present when the last refresh attempt failed, so the UI can say why. */
  refreshError?: string;
}

interface ProviderResponse {
  base: string;
  date: string;
  rates: Record<string, number>;
}

/**
 * Reads the provider. Isolated so the rest of the module never deals with
 * transport concerns, and so a provider change is a one-function edit.
 */
async function fetchFromProvider(base: string, symbols: string[]): Promise<ProviderResponse> {
  const url = `${env.EXCHANGE_RATE_API_URL}?base=${encodeURIComponent(base)}&symbols=${symbols.join(',')}`;

  // A hung provider must not hang the request that triggered the refresh.
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), env.EXCHANGE_RATE_TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });

    if (!response.ok) {
      throw new Error(`Exchange rate provider responded ${response.status}`);
    }

    const body = (await response.json()) as ProviderResponse;

    if (!body?.rates || typeof body.rates !== 'object' || !body.date) {
      throw new Error('Exchange rate provider returned an unrecognised payload');
    }

    return body;
  } finally {
    clearTimeout(timeout);
  }
}

interface RefreshResult {
  base: string;
  provider: string;
  asOf: Date;
  fetchedAt: Date;
  currencies: string[];
}

/**
 * Refreshes in flight, keyed by base currency.
 *
 * A single page load can ask for rates several times at once — the dashboard
 * consolidates pipeline, receivables and invoiced totals in parallel, and each
 * needs the same rate set. Without this, one page view means three requests to
 * the provider and three racing upserts of identical rows. Callers arriving
 * while a refresh is running join it instead of starting another.
 */
const inFlight = new Map<string, Promise<RefreshResult>>();

/**
 * Fetches and stores the current rates. Throws when the provider cannot be
 * reached — callers decide whether to fall back to what is cached.
 */
export function refreshRates(base: string = BASE_CURRENCY): Promise<RefreshResult> {
  const running = inFlight.get(base);
  if (running) return running;

  const task = doRefresh(base).finally(() => inFlight.delete(base));
  inFlight.set(base, task);
  return task;
}

async function doRefresh(base: string): Promise<RefreshResult> {
  const symbols = SUPPORTED_CURRENCIES.filter((c) => c !== base);
  const body = await fetchFromProvider(base, [...symbols]);

  // The provider's own date, at UTC midnight: it is a reference date, not a
  // timestamp, and treating it as one would drift by a timezone.
  const asOf = new Date(`${body.date}T00:00:00.000Z`);
  const fetchedAt = new Date();
  const provider = new URL(env.EXCHANGE_RATE_API_URL).host;

  const written: string[] = [];

  for (const [quoteCurrency, rate] of Object.entries(body.rates)) {
    // A non-finite or non-positive rate is not usable; skip it rather than
    // writing something the CHECK constraint would reject anyway.
    if (!Number.isFinite(rate) || rate <= 0) {
      logger.warn({ quoteCurrency, rate }, 'exchange rate provider returned an unusable rate; skipped');
      continue;
    }

    await prisma.exchangeRate.upsert({
      where: { baseCurrency_quoteCurrency: { baseCurrency: base, quoteCurrency } },
      update: { rate, provider, asOf, fetchedAt },
      create: { baseCurrency: base, quoteCurrency, rate, provider, asOf, fetchedAt },
    });
    written.push(quoteCurrency);
  }

  if (written.length === 0) {
    throw new Error('Exchange rate provider returned no usable rates');
  }

  logger.info({ base, provider, asOf: body.date, currencies: written.length }, 'exchange rates refreshed');
  return { base, provider, asOf, fetchedAt, currencies: written };
}

/** True when nothing in the cache is younger than the configured TTL. */
function isStale(fetchedAt: Date | null): boolean {
  if (!fetchedAt) return true;
  return Date.now() - fetchedAt.getTime() > env.EXCHANGE_RATE_TTL_MINUTES * 60_000;
}

/**
 * The current rate set, refreshing first when the cache has aged out.
 *
 * A failed refresh is NOT an error while a real cached rate exists: yesterday's
 * published rate is a fact, and reporting it as stale is more useful than
 * failing the dashboard. It becomes an error only when there is nothing
 * cached at all, because at that point there is no honest answer.
 */
export async function getRates(base: string = BASE_CURRENCY, force = false): Promise<RateSnapshot> {
  const load = () =>
    prisma.exchangeRate.findMany({
      where: { baseCurrency: base },
      orderBy: { quoteCurrency: 'asc' },
    });

  let cached = await load();
  const newest = cached.reduce<Date | null>((a, r) => (!a || r.fetchedAt > a ? r.fetchedAt : a), null);

  let refreshError: string | undefined;

  if (force || isStale(newest)) {
    try {
      await refreshRates(base);
      cached = await load();
    } catch (err) {
      refreshError = err instanceof Error ? err.message : 'Exchange rate provider is unreachable';
      logger.warn({ err, base }, 'exchange rate refresh failed; serving what is cached');
    }
  }

  if (cached.length === 0) {
    throw new AppError(
      503,
      ErrorCode.SERVICE_UNAVAILABLE,
      'No exchange rates are available yet and the rate provider could not be reached. Conversion is unavailable until a rate has been published.',
      { base, provider: new URL(env.EXCHANGE_RATE_API_URL).host, reason: refreshError },
    );
  }

  const latest = cached.reduce((a, r) => (r.fetchedAt > a.fetchedAt ? r : a), cached[0]!);

  return {
    base,
    rates: cached.map((r) => ({
      quoteCurrency: r.quoteCurrency,
      rate: dec(r.rate),
      asOf: r.asOf,
      fetchedAt: r.fetchedAt,
      provider: r.provider,
    })),
    asOf: latest.asOf,
    fetchedAt: latest.fetchedAt,
    provider: latest.provider,
    stale: isStale(latest.fetchedAt),
    ...(refreshError ? { refreshError } : {}),
  };
}

/**
 * The rate to multiply a `from` amount by to get `to`.
 *
 * Every stored rate is quoted against one base, so a pair neither side of
 * which is the base is crossed through it: EUR->INR is (USD->INR) / (USD->EUR).
 * Crossing is exact here because the division happens on Decimal, not on a
 * rounded intermediate.
 */
export function crossRate(snapshot: RateSnapshot, from: string, to: string): Decimal {
  if (from === to) return dec(1);

  const rateOf = (currency: string): Decimal => {
    if (currency === snapshot.base) return dec(1);
    const found = snapshot.rates.find((r) => r.quoteCurrency === currency);
    if (!found) {
      throw AppError.badRequest(
        ErrorCode.INVALID_REFERENCE,
        `No published exchange rate is available for ${currency}.`,
        { currency, base: snapshot.base },
      );
    }
    return found.rate;
  };

  return rateOf(to).dividedBy(rateOf(from));
}

export interface Conversion {
  from: string;
  to: string;
  amount: Decimal;
  rate: Decimal;
  converted: Decimal;
  asOf: Date | null;
  provider: string | null;
  stale: boolean;
}

export async function convert(from: string, to: string, amount: number | string): Promise<Conversion> {
  const snapshot = await getRates();
  const rate = crossRate(snapshot, from, to);

  return {
    from,
    to,
    amount: dec(amount),
    rate,
    // Rounded once, at the end. Rounding the rate first and multiplying would
    // put visible error into any large total.
    converted: money(dec(amount).times(rate)),
    asOf: snapshot.asOf,
    provider: snapshot.provider,
    stale: snapshot.stale,
  };
}

/**
 * Converts a set of amounts that are each in their own currency into one
 * display currency, and reports which currencies contributed.
 *
 * This is what makes a mixed-currency total honest. Summing grandTotal across
 * quotations priced in USD, EUR and INR and calling the result a number is
 * arithmetic on incompatible units; every caller that aggregates money across
 * customers needs this instead.
 */
export async function consolidate(
  amounts: Array<{ currency: string; amount: Decimal | number | string }>,
  displayCurrency: string,
): Promise<{
  total: Decimal;
  currency: string;
  breakdown: Array<{ currency: string; amount: Decimal; converted: Decimal; rate: Decimal }>;
  asOf: Date | null;
  provider: string | null;
  stale: boolean;
  /** Currencies present in the data that could not be converted. */
  unconvertible: string[];
}> {
  const snapshot = await getRates();

  const byCurrency = new Map<string, Decimal>();
  for (const entry of amounts) {
    const current = byCurrency.get(entry.currency) ?? dec(0);
    byCurrency.set(entry.currency, current.plus(dec(entry.amount)));
  }

  const breakdown: Array<{ currency: string; amount: Decimal; converted: Decimal; rate: Decimal }> = [];
  const unconvertible: string[] = [];
  let total = dec(0);

  for (const [currency, amount] of byCurrency) {
    try {
      const rate = crossRate(snapshot, currency, displayCurrency);
      const converted = money(amount.times(rate));
      breakdown.push({ currency, amount: money(amount), converted, rate });
      total = total.plus(converted);
    } catch {
      // An unconvertible currency is excluded from the total and named, rather
      // than being added at 1:1 — which is the silent bug this guards against.
      unconvertible.push(currency);
      breakdown.push({ currency, amount: money(amount), converted: dec(0), rate: dec(0) });
    }
  }

  return {
    total: money(total),
    currency: displayCurrency,
    breakdown: breakdown.sort((a, b) => b.converted.comparedTo(a.converted)),
    asOf: snapshot.asOf,
    provider: snapshot.provider,
    stale: snapshot.stale,
    unconvertible,
  };
}
