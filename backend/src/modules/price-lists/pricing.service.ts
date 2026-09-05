import { prisma, type TxClient } from '../../database/prisma';
import { AppError, ErrorCode } from '../../common/errors/app-error';
import { dec, type Decimal } from '../../common/utils/money';
import { crossRate, getRates, type RateSnapshot } from '../currency/exchange-rate.service';

/** One lazy snapshot shared by every line in a quotation calculation. */
export function createPriceConversionContext() {
  let snapshot: Promise<RateSnapshot> | undefined;
  return async (from: string, to: string): Promise<Decimal> => {
    if (from === to) return dec(1);
    snapshot ??= getRates();
    const rates = await snapshot;
    const required = [from, to].filter((currency) => currency !== rates.base);
    const pairs = required.map((currency) => rates.rates.find((r) => r.quoteCurrency === currency));
    if (pairs.some((pair) => !pair || pair.asOf.getTime() !== rates.asOf?.getTime())) {
      throw AppError.validation(
        'A consistent exchange-rate snapshot is not available for this currency pair. Please try again after rates refresh.',
      );
    }
    if (rates.stale) {
      throw AppError.validation(
        'Exchange rates could not be refreshed. Quotation pricing is paused until current rates are available.',
      );
    }
    return crossRate(rates, from, to);
  };
}

/**
 * PRICE RESOLUTION STRATEGY
 * =========================
 *
 * Resolution is deterministic and is evaluated strictly in this order. The
 * first tier that yields a price wins; later tiers are never consulted.
 *
 *   1. TIER PRICE LIST   — an active price list bound to the customer's tier,
 *                          valid on the effective date, in the quotation
 *                          currency. Within that list a row matching the exact
 *                          VARIANT beats a row matching the PRODUCT, because
 *                          the variant is the more specific target.
 *   2. DEFAULT PRICE LIST— the same lookup against price lists with no tier
 *                          binding (customer_tier_id IS NULL).
 *   3. VARIANT PRICE     — product.base_price + variant.price_adjustment.
 *   4. PRODUCT PRICE     — product.base_price.
 *
 * Quantity breaks: a price list row applies only when
 *   minimum_quantity <= quantity AND (maximum_quantity IS NULL OR quantity <= maximum_quantity).
 * When several rows in the same list qualify, the one with the highest
 * minimum_quantity wins, so the deepest applicable break is used.
 *
 * Ties between price lists of equal specificity are broken by the most
 * recently effective valid_from, then by price list code, so the result is
 * stable and reproducible for a given dataset.
 *
 * The resolved price is always returned with its `source`, which the frontend
 * displays and the audit trail records — pricing is never a black box.
 */
export const PriceSource = {
  TIER_PRICE_LIST: 'TIER_PRICE_LIST',
  DEFAULT_PRICE_LIST: 'DEFAULT_PRICE_LIST',
  VARIANT_PRICE: 'VARIANT_PRICE',
  PRODUCT_BASE_PRICE: 'PRODUCT_BASE_PRICE',
} as const;

export type PriceSourceValue = (typeof PriceSource)[keyof typeof PriceSource];

export interface PriceResolutionRequest {
  productId: string;
  productVariantId?: string | null;
  customerTierId?: string | null;
  quantity: number;
  currency: string;
  asOf?: Date;
  conversionContext?: ReturnType<typeof createPriceConversionContext>;
}

export interface PriceResolution {
  unitPrice: Decimal;
  costPrice: Decimal;
  taxRate: Decimal;
  categoryId: string;
  source: PriceSourceValue;
  priceListId: string | null;
  priceListItemId: string | null;
}

interface CandidateRow {
  id: string;
  priceListId: string;
  price: Decimal;
  minimumQuantity: number;
  productVariantId: string | null;
  priceListValidFrom: Date;
  priceListCode: string;
}

/** Orders qualifying rows: variant-specific first, then deepest quantity break. */
function pickBest(rows: CandidateRow[], variantId: string | null): CandidateRow | null {
  const variantRows = variantId ? rows.filter((r) => r.productVariantId === variantId) : [];
  const productRows = rows.filter((r) => r.productVariantId === null);
  const pool = variantRows.length > 0 ? variantRows : productRows;
  if (pool.length === 0) return null;

  return [...pool].sort((a, b) => {
    if (b.minimumQuantity !== a.minimumQuantity) return b.minimumQuantity - a.minimumQuantity;
    const byDate = b.priceListValidFrom.getTime() - a.priceListValidFrom.getTime();
    if (byDate !== 0) return byDate;
    return a.priceListCode.localeCompare(b.priceListCode);
  })[0]!;
}

async function findPriceListRows(
  tx: TxClient,
  req: PriceResolutionRequest,
  tierScope: 'TIER' | 'DEFAULT',
  asOf: Date,
): Promise<CandidateRow[]> {
  const items = await tx.priceListItem.findMany({
    where: {
      OR: [
        { productId: req.productId },
        ...(req.productVariantId ? [{ productVariantId: req.productVariantId }] : []),
      ],
      minimumQuantity: { lte: req.quantity },
      AND: [{ OR: [{ maximumQuantity: null }, { maximumQuantity: { gte: req.quantity } }] }],
      priceList: {
        isActive: true,
        currency: req.currency,
        validFrom: { lte: asOf },
        OR: [{ validTo: null }, { validTo: { gte: asOf } }],
        ...(tierScope === 'TIER'
          ? { customerTierId: req.customerTierId ?? '00000000-0000-0000-0000-000000000000' }
          : { customerTierId: null }),
      },
    },
    include: { priceList: { select: { id: true, code: true, validFrom: true } } },
  });

  return items.map((i) => ({
    id: i.id,
    priceListId: i.priceListId,
    price: i.price,
    minimumQuantity: i.minimumQuantity,
    productVariantId: i.productVariantId,
    priceListValidFrom: i.priceList.validFrom,
    priceListCode: i.priceList.code,
  }));
}

/**
 * Resolves the unit price, cost price and tax rate for a product/variant.
 * This is the single entry point used by quotations, so pricing behaves
 * identically no matter which flow reached it.
 */
export async function resolvePrice(
  req: PriceResolutionRequest,
  tx: TxClient = prisma,
): Promise<PriceResolution> {
  if (!Number.isInteger(req.quantity) || req.quantity <= 0) {
    throw AppError.validation('Quantity must be a whole number greater than 0.');
  }

  const product = await tx.product.findUnique({ where: { id: req.productId } });
  if (!product)
    throw AppError.badRequest(ErrorCode.INVALID_REFERENCE, 'The specified product does not exist.');
  if (!product.isActive) {
    throw AppError.badRequest(ErrorCode.INVALID_REFERENCE, 'The specified product is inactive.');
  }

  let variant = null;
  if (req.productVariantId) {
    variant = await tx.productVariant.findUnique({ where: { id: req.productVariantId } });
    if (!variant)
      throw AppError.badRequest(
        ErrorCode.INVALID_REFERENCE,
        'The specified product variant does not exist.',
      );
    if (variant.productId !== product.id) {
      throw AppError.validation('The specified variant does not belong to the specified product.');
    }
    if (!variant.isActive) {
      throw AppError.badRequest(
        ErrorCode.INVALID_REFERENCE,
        'The specified product variant is inactive.',
      );
    }
  }

  const asOf = req.asOf ?? new Date();

  // Cost always follows the catalog: a negotiated selling price never changes
  // what the item costs us, so margin stays truthful.
  const conversion = req.conversionContext ?? createPriceConversionContext();
  const rate = await conversion(product.currency, req.currency);
  const costPrice = dec(product.costPrice)
    .plus(variant ? dec(variant.costPriceAdjustment) : 0)
    .times(rate);

  const common = {
    costPrice,
    taxRate: dec(product.taxRate),
    categoryId: product.categoryId,
  };

  // 1. Tier price list
  if (req.customerTierId) {
    const best = pickBest(
      await findPriceListRows(tx, req, 'TIER', asOf),
      req.productVariantId ?? null,
    );
    if (best) {
      return {
        ...common,
        unitPrice: dec(best.price),
        source: PriceSource.TIER_PRICE_LIST,
        priceListId: best.priceListId,
        priceListItemId: best.id,
      };
    }
  }

  // 2. Default price list
  const fallback = pickBest(
    await findPriceListRows(tx, req, 'DEFAULT', asOf),
    req.productVariantId ?? null,
  );
  if (fallback) {
    return {
      ...common,
      unitPrice: dec(fallback.price),
      source: PriceSource.DEFAULT_PRICE_LIST,
      priceListId: fallback.priceListId,
      priceListItemId: fallback.id,
    };
  }

  // 3. Variant price
  if (variant) {
    const unitPrice = dec(product.basePrice).plus(dec(variant.priceAdjustment)).times(rate);
    if (unitPrice.lessThan(0)) {
      throw AppError.badRequest(
        ErrorCode.NO_PRICE_AVAILABLE,
        'The resolved variant price is negative.',
      );
    }
    return {
      ...common,
      unitPrice,
      source: PriceSource.VARIANT_PRICE,
      priceListId: null,
      priceListItemId: null,
    };
  }

  // 4. Product base price
  return {
    ...common,
    unitPrice: dec(product.basePrice).times(rate),
    source: PriceSource.PRODUCT_BASE_PRICE,
    priceListId: null,
    priceListItemId: null,
  };
}
