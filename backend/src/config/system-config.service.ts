import { prisma, type TxClient } from '../database/prisma';
import { dec, type Decimal } from '../common/utils/money';
import { logger } from './logger';

/**
 * Tunable business constants.
 *
 * Every coefficient used by the risk, deal-health and anomaly engines lives in
 * the system_config table rather than being scattered through the code as a
 * magic number. The defaults below are what the seed writes; an administrator
 * can retune the platform without a redeploy.
 */
export const ConfigKey = {
  // Blended discount risk (see risk.service.ts for the formula)
  RISK_WEIGHTED_EXCESS_FACTOR: 'risk.weighted_excess_factor',
  RISK_PEAK_EXCESS_FACTOR: 'risk.peak_excess_factor',
  RISK_BREADTH_FACTOR: 'risk.breadth_factor',

  // Deal health
  HEALTH_STALLED_DAYS_AT_RISK: 'health.stalled_days_at_risk',
  HEALTH_STALLED_DAYS_CRITICAL: 'health.stalled_days_critical',
  HEALTH_AT_RISK_THRESHOLD: 'health.at_risk_threshold',
  HEALTH_CRITICAL_THRESHOLD: 'health.critical_threshold',
  HEALTH_DISCOUNT_WEIGHT: 'health.discount_weight',
  HEALTH_APPROVAL_WEIGHT: 'health.approval_weight',
  HEALTH_DELIVERY_WEIGHT: 'health.delivery_weight',
  HEALTH_STALL_WEIGHT: 'health.stall_weight',

  // Anomaly detection
  ANOMALY_DISCOUNT_STDDEV_MULTIPLIER: 'anomaly.discount_stddev_multiplier',
  ANOMALY_DISCOUNT_MIN_HISTORY: 'anomaly.discount_min_history',
  ANOMALY_DISCOUNT_ABSOLUTE_FLOOR: 'anomaly.discount_absolute_floor',
  ANOMALY_STALLED_DAYS: 'anomaly.stalled_days',
  ANOMALY_LOW_MARGIN_PERCENT: 'anomaly.low_margin_percent',

  // Upsell / cross-sell suggestion ranking
  UPSELL_RULE_SCORE_WEIGHT: 'upsell.rule_score_weight',
  UPSELL_PROMOTION_WEIGHT: 'upsell.promotion_weight',
  UPSELL_MARGIN_WEIGHT: 'upsell.margin_weight',

  // Quotation defaults
  QUOTATION_VALIDITY_DAYS: 'quotation.validity_days',
  INVOICE_PAYMENT_TERMS_DAYS: 'invoice.payment_terms_days',
} as const;

export type ConfigKeyValue = (typeof ConfigKey)[keyof typeof ConfigKey];

export const CONFIG_DEFAULTS: Record<ConfigKeyValue, { value: string; description: string }> = {
  [ConfigKey.RISK_WEIGHTED_EXCESS_FACTOR]: {
    value: '2.5',
    description: 'Multiplier on the value-weighted average discount excess across quotation lines.',
  },
  [ConfigKey.RISK_PEAK_EXCESS_FACTOR]: {
    value: '1.0',
    description: 'Multiplier on the single worst line excess, so one severe breach cannot hide behind a large quotation.',
  },
  [ConfigKey.RISK_BREADTH_FACTOR]: {
    value: '0.2',
    description: 'Multiplier on the percentage of lines in breach, so many small violations accumulate into real risk.',
  },
  [ConfigKey.HEALTH_STALLED_DAYS_AT_RISK]: { value: '7', description: 'Days without activity before a deal is considered stalling.' },
  [ConfigKey.HEALTH_STALLED_DAYS_CRITICAL]: { value: '21', description: 'Days without activity before stalling is critical.' },
  [ConfigKey.HEALTH_AT_RISK_THRESHOLD]: { value: '30', description: 'Health score at or above which a deal is AT_RISK.' },
  [ConfigKey.HEALTH_CRITICAL_THRESHOLD]: { value: '60', description: 'Health score at or above which a deal is CRITICAL.' },
  [ConfigKey.HEALTH_DISCOUNT_WEIGHT]: { value: '0.35', description: 'Weight of discount risk in the deal health score.' },
  [ConfigKey.HEALTH_APPROVAL_WEIGHT]: { value: '0.25', description: 'Weight of approval risk in the deal health score.' },
  [ConfigKey.HEALTH_DELIVERY_WEIGHT]: { value: '0.20', description: 'Weight of delivery risk in the deal health score.' },
  [ConfigKey.HEALTH_STALL_WEIGHT]: { value: '0.20', description: 'Weight of inactivity in the deal health score.' },
  [ConfigKey.ANOMALY_DISCOUNT_STDDEV_MULTIPLIER]: {
    value: '2',
    description: 'How many standard deviations above a rep’s own historical average discount counts as anomalous.',
  },
  [ConfigKey.ANOMALY_DISCOUNT_MIN_HISTORY]: {
    value: '3',
    description: 'Minimum number of historical quotations before a rep baseline is trusted.',
  },
  [ConfigKey.ANOMALY_DISCOUNT_ABSOLUTE_FLOOR]: {
    value: '25',
    description: 'Discount percentage that is always flagged, used when a rep has no reliable history yet.',
  },
  [ConfigKey.ANOMALY_STALLED_DAYS]: { value: '14', description: 'Days of inactivity before a stalled-deal alert is raised.' },
  [ConfigKey.ANOMALY_LOW_MARGIN_PERCENT]: { value: '15', description: 'Quotation margin percentage below which margin risk is flagged.' },
  [ConfigKey.UPSELL_RULE_SCORE_WEIGHT]: {
    value: '1.0',
    description: 'Weight of the co-purchase affinity score when ranking upsell and cross-sell suggestions.',
  },
  [ConfigKey.UPSELL_PROMOTION_WEIGHT]: {
    value: '0.5',
    description: 'Weight of an active promotion’s priority when ranking suggestions.',
  },
  [ConfigKey.UPSELL_MARGIN_WEIGHT]: {
    value: '0.1',
    description: 'Weight of the suggested product’s margin percentage when ranking suggestions.',
  },
  [ConfigKey.QUOTATION_VALIDITY_DAYS]: { value: '30', description: 'Default number of days a quotation remains valid.' },
  [ConfigKey.INVOICE_PAYMENT_TERMS_DAYS]: { value: '30', description: 'Default invoice payment terms in days.' },
};

/**
 * Short-lived in-process cache. Configuration is read on nearly every
 * calculation; re-reading it per line would be wasteful, and a few seconds of
 * staleness after an admin change is acceptable.
 */
const CACHE_TTL_MS = 15_000;
let cache: { values: Map<string, string>; loadedAt: number } | null = null;

export function invalidateConfigCache() {
  cache = null;
}

async function loadConfig(tx: TxClient): Promise<Map<string, string>> {
  if (cache && Date.now() - cache.loadedAt < CACHE_TTL_MS) return cache.values;

  const rows = await tx.systemConfig.findMany();
  const values = new Map(rows.map((r) => [r.key, r.value]));
  cache = { values, loadedAt: Date.now() };
  return values;
}

/** Reads a numeric setting, falling back to its documented default. */
export async function getConfigNumber(key: ConfigKeyValue, tx: TxClient = prisma): Promise<Decimal> {
  const values = await loadConfig(tx);
  const raw = values.get(key) ?? CONFIG_DEFAULTS[key].value;
  try {
    return dec(raw);
  } catch {
    logger.warn({ key, raw }, 'system config value is not numeric; using default');
    return dec(CONFIG_DEFAULTS[key].value);
  }
}

export async function getConfigNumbers(
  keys: ConfigKeyValue[],
  tx: TxClient = prisma,
): Promise<Record<string, Decimal>> {
  const values = await loadConfig(tx);
  const out: Record<string, Decimal> = {};
  for (const key of keys) {
    out[key] = dec(values.get(key) ?? CONFIG_DEFAULTS[key].value);
  }
  return out;
}

export async function listConfig() {
  const rows = await prisma.systemConfig.findMany({ orderBy: { key: 'asc' } });
  return rows;
}

export async function setConfig(key: string, value: string) {
  const saved = await prisma.systemConfig.upsert({
    where: { key },
    update: { value },
    create: { key, value, valueType: 'number', description: CONFIG_DEFAULTS[key as ConfigKeyValue]?.description },
  });
  invalidateConfigCache();
  return saved;
}
