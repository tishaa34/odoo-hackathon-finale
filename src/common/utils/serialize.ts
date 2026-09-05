import { Prisma } from '@prisma/client';

/**
 * Prisma returns Decimal instances, which JSON.stringify would render as an
 * object. Responses convert them to fixed-precision strings so the frontend
 * receives exact values and never has to reconstruct them from floats.
 */
export function serialize<T>(value: T): unknown {
  if (value === null || value === undefined) return value;
  if (value instanceof Prisma.Decimal) return value.toFixed();
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(serialize);
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = serialize(v);
    }
    return out;
  }
  return value;
}
