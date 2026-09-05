import { dec, money, type Decimal } from '../../common/utils/money';

/**
 * WAREHOUSE ALLOCATION ALGORITHM
 * ==============================
 *
 * Goal: fulfil an order from as few warehouses as possible, preferring cheap
 * ones, without ever promising stock that is not there.
 *
 * The naive approach — splitting each line evenly across warehouses — is
 * explicitly wrong: it maximises the number of shipments, which is the most
 * expensive possible outcome. This is a greedy set-cover instead.
 *
 * Each round:
 *   1. Score every warehouse that can contribute to the REMAINING demand:
 *        linesFullySatisfied — how many outstanding lines it can complete
 *        totalUnitsCovered   — how many units in total it can supply
 *        shippingCostWeight  — its relative cost
 *   2. Pick the best warehouse, ordered by
 *        most lines fully satisfied  (fewer shipments)
 *        then most units covered     (fewer shipments)
 *        then lowest shipping weight (cheaper)
 *        then warehouse code         (deterministic tie-break)
 *   3. Take everything useful from that warehouse, subtract it from the
 *      remaining demand, and repeat.
 *
 * The loop ends when demand is met or no warehouse can contribute. Whatever
 * is still outstanding becomes a backorder — the algorithm never silently
 * drops a shortfall.
 *
 * Cost model:
 *   estimatedShipmentCount = number of distinct warehouses used
 *   estimatedShippingCost  = Σ shippingCostWeight of each warehouse used
 * One shipment per warehouse, which is why minimising warehouses is the
 * primary objective.
 *
 * The function is pure — it takes demand and a stock snapshot and returns a
 * plan. Reserving that plan is a separate, transactional step, which keeps the
 * algorithm directly unit testable.
 */
export interface DemandItem {
  key: string;
  productId: string;
  productVariantId: string | null;
  quantity: number;
}

export interface StockSnapshotRow {
  warehouseId: string;
  warehouseCode: string;
  shippingCostWeight: Decimal | number | string;
  productId: string;
  productVariantId: string | null;
  availableStock: number;
}

export interface AllocationLine {
  warehouseId: string;
  productId: string;
  productVariantId: string | null;
  quantity: number;
}

export interface ShortfallLine {
  productId: string;
  productVariantId: string | null;
  quantity: number;
}

export interface AllocationPlan {
  allocations: AllocationLine[];
  shortfalls: ShortfallLine[];
  warehouseIds: string[];
  estimatedShipmentCount: number;
  estimatedShippingCost: Decimal;
  fullyAllocated: boolean;
}

function demandKey(productId: string, productVariantId: string | null) {
  return `${productId}::${productVariantId ?? 'BASE'}`;
}

export function planAllocation(demand: DemandItem[], stock: StockSnapshotRow[]): AllocationPlan {
  // Remaining demand per product/variant.
  const remaining = new Map<string, DemandItem>();
  for (const item of demand) {
    const key = demandKey(item.productId, item.productVariantId);
    const existing = remaining.get(key);
    if (existing) existing.quantity += item.quantity;
    else remaining.set(key, { ...item, key });
  }

  // Mutable stock snapshot: warehouse -> demandKey -> available units.
  const byWarehouse = new Map<
    string,
    { warehouseId: string; warehouseCode: string; shippingCostWeight: Decimal; stock: Map<string, number> }
  >();

  for (const row of stock) {
    if (row.availableStock <= 0) continue;
    const entry = byWarehouse.get(row.warehouseId) ?? {
      warehouseId: row.warehouseId,
      warehouseCode: row.warehouseCode,
      shippingCostWeight: dec(row.shippingCostWeight),
      stock: new Map<string, number>(),
    };
    const key = demandKey(row.productId, row.productVariantId);
    entry.stock.set(key, (entry.stock.get(key) ?? 0) + row.availableStock);
    byWarehouse.set(row.warehouseId, entry);
  }

  const allocations: AllocationLine[] = [];
  const usedWarehouses: string[] = [];

  // Greedy rounds. Bounded by the warehouse count, so it always terminates.
  for (let round = 0; round < byWarehouse.size; round += 1) {
    const outstanding = [...remaining.values()].filter((d) => d.quantity > 0);
    if (outstanding.length === 0) break;

    let best: {
      warehouseId: string;
      warehouseCode: string;
      shippingCostWeight: Decimal;
      linesFullySatisfied: number;
      totalUnitsCovered: number;
    } | null = null;

    for (const warehouse of byWarehouse.values()) {
      if (usedWarehouses.includes(warehouse.warehouseId)) continue;

      let linesFullySatisfied = 0;
      let totalUnitsCovered = 0;

      for (const item of outstanding) {
        const available = warehouse.stock.get(item.key) ?? 0;
        if (available <= 0) continue;
        const covered = Math.min(available, item.quantity);
        totalUnitsCovered += covered;
        if (covered === item.quantity) linesFullySatisfied += 1;
      }

      if (totalUnitsCovered === 0) continue;

      const candidate = {
        warehouseId: warehouse.warehouseId,
        warehouseCode: warehouse.warehouseCode,
        shippingCostWeight: warehouse.shippingCostWeight,
        linesFullySatisfied,
        totalUnitsCovered,
      };

      if (best === null || isBetter(candidate, best)) best = candidate;
    }

    if (best === null) break;

    const warehouse = byWarehouse.get(best.warehouseId)!;
    let usedThisWarehouse = false;

    for (const item of outstanding) {
      const available = warehouse.stock.get(item.key) ?? 0;
      if (available <= 0) continue;

      const take = Math.min(available, item.quantity);
      if (take <= 0) continue;

      allocations.push({
        warehouseId: warehouse.warehouseId,
        productId: item.productId,
        productVariantId: item.productVariantId,
        quantity: take,
      });

      warehouse.stock.set(item.key, available - take);
      item.quantity -= take;
      usedThisWarehouse = true;
    }

    if (usedThisWarehouse) usedWarehouses.push(warehouse.warehouseId);
  }

  const shortfalls: ShortfallLine[] = [...remaining.values()]
    .filter((d) => d.quantity > 0)
    .map((d) => ({ productId: d.productId, productVariantId: d.productVariantId, quantity: d.quantity }));

  const estimatedShippingCost = usedWarehouses.reduce<Decimal>(
    (acc, id) => acc.plus(byWarehouse.get(id)!.shippingCostWeight),
    dec(0),
  );

  return {
    allocations,
    shortfalls,
    warehouseIds: usedWarehouses,
    estimatedShipmentCount: usedWarehouses.length,
    estimatedShippingCost: money(estimatedShippingCost),
    fullyAllocated: shortfalls.length === 0,
  };
}

function isBetter(
  a: { linesFullySatisfied: number; totalUnitsCovered: number; shippingCostWeight: Decimal; warehouseCode: string },
  b: { linesFullySatisfied: number; totalUnitsCovered: number; shippingCostWeight: Decimal; warehouseCode: string },
): boolean {
  if (a.linesFullySatisfied !== b.linesFullySatisfied) return a.linesFullySatisfied > b.linesFullySatisfied;
  if (a.totalUnitsCovered !== b.totalUnitsCovered) return a.totalUnitsCovered > b.totalUnitsCovered;
  if (!a.shippingCostWeight.equals(b.shippingCostWeight)) return a.shippingCostWeight.lessThan(b.shippingCostWeight);
  return a.warehouseCode.localeCompare(b.warehouseCode) < 0;
}

/** Recomputes shipment count and cost after a manual override. */
export function summariseAllocations(
  allocations: Array<{ warehouseId: string; allocatedQuantity: number }>,
  warehouseWeights: Map<string, Decimal | number | string>,
): { estimatedShipmentCount: number; estimatedShippingCost: Decimal } {
  const used = [...new Set(allocations.filter((a) => a.allocatedQuantity > 0).map((a) => a.warehouseId))];
  const cost = used.reduce<Decimal>((acc, id) => acc.plus(dec(warehouseWeights.get(id) ?? 0)), dec(0));
  return { estimatedShipmentCount: used.length, estimatedShippingCost: money(cost) };
}
