import { describe, expect, it } from 'vitest';
import { planAllocation, summariseAllocations, type DemandItem, type StockSnapshotRow } from '../../src/modules/fulfillment/allocation.service';
import { dec } from '../../src/common/utils/money';

function demand(productId: string, quantity: number): DemandItem {
  return { key: `${productId}::BASE`, productId, productVariantId: null, quantity };
}

function stock(warehouseId: string, code: string, weight: number, productId: string, available: number): StockSnapshotRow {
  return {
    warehouseId,
    warehouseCode: code,
    shippingCostWeight: weight,
    productId,
    productVariantId: null,
    availableStock: available,
  };
}

describe('warehouse allocation', () => {
  it('fulfils from a single warehouse when one can cover everything', () => {
    const plan = planAllocation(
      [demand('laptop', 5)],
      [stock('w1', 'MAIN', 10, 'laptop', 60), stock('w2', 'EAST', 18, 'laptop', 12)],
    );

    expect(plan.fullyAllocated).toBe(true);
    expect(plan.estimatedShipmentCount).toBe(1);
    expect(plan.allocations).toHaveLength(1);
    expect(plan.allocations[0]!.quantity).toBe(5);
    expect(plan.shortfalls).toHaveLength(0);
  });

  it('prefers the cheaper warehouse when both can cover the demand alone', () => {
    const plan = planAllocation(
      [demand('laptop', 5)],
      [stock('expensive', 'WEST', 25, 'laptop', 50), stock('cheap', 'MAIN', 10, 'laptop', 50)],
    );

    expect(plan.warehouseIds).toEqual(['cheap']);
    expect(plan.estimatedShippingCost.toFixed(2)).toBe('10.00');
  });

  it('splits across warehouses only when no single one suffices', () => {
    const plan = planAllocation(
      [demand('monitor', 15)],
      [stock('w1', 'MAIN', 10, 'monitor', 6), stock('w2', 'EAST', 18, 'monitor', 14)],
    );

    expect(plan.fullyAllocated).toBe(true);
    expect(plan.estimatedShipmentCount).toBe(2);
    // The deepest source is used first, so the split is 14 + 1, not 6 + 9.
    const quantities = plan.allocations.map((a) => a.quantity).sort((a, b) => b - a);
    expect(quantities).toEqual([14, 1]);
  });

  it('does not split evenly across warehouses', () => {
    // Three warehouses could each supply 4 units, but one covers all 10.
    const plan = planAllocation(
      [demand('laptop', 10)],
      [
        stock('w1', 'MAIN', 10, 'laptop', 10),
        stock('w2', 'EAST', 18, 'laptop', 10),
        stock('w3', 'WEST', 25, 'laptop', 10),
      ],
    );

    expect(plan.estimatedShipmentCount).toBe(1);
    expect(plan.allocations).toHaveLength(1);
  });

  it('backorders the shortfall instead of over-promising', () => {
    const plan = planAllocation(
      [demand('router', 8)],
      [stock('w1', 'MAIN', 10, 'router', 4), stock('w2', 'EAST', 18, 'router', 2)],
    );

    expect(plan.fullyAllocated).toBe(false);
    expect(plan.allocations.reduce((a, b) => a + b.quantity, 0)).toBe(6);
    expect(plan.shortfalls).toHaveLength(1);
    expect(plan.shortfalls[0]!.quantity).toBe(2);
  });

  it('backorders everything when there is no stock at all', () => {
    const plan = planAllocation([demand('router', 5)], []);

    expect(plan.allocations).toHaveLength(0);
    expect(plan.shortfalls[0]!.quantity).toBe(5);
    expect(plan.estimatedShipmentCount).toBe(0);
    expect(plan.estimatedShippingCost.toFixed(2)).toBe('0.00');
  });

  it('minimises warehouses across multiple products', () => {
    // MAIN alone covers both products; the alternative needs two warehouses.
    const plan = planAllocation(
      [demand('a', 3), demand('b', 3)],
      [
        stock('main', 'MAIN', 10, 'a', 10),
        stock('main', 'MAIN', 10, 'b', 10),
        stock('east', 'EAST', 5, 'a', 10),
      ],
    );

    expect(plan.estimatedShipmentCount).toBe(1);
    expect(plan.warehouseIds).toEqual(['main']);
  });

  it('ignores warehouses with no available stock', () => {
    const plan = planAllocation(
      [demand('laptop', 3)],
      [stock('empty', 'EMPTY', 1, 'laptop', 0), stock('stocked', 'MAIN', 30, 'laptop', 5)],
    );

    expect(plan.warehouseIds).toEqual(['stocked']);
  });

  it('is deterministic for identical inputs', () => {
    const build = () =>
      planAllocation(
        [demand('a', 5), demand('b', 5)],
        [
          stock('w1', 'AAA', 10, 'a', 5),
          stock('w2', 'BBB', 10, 'b', 5),
          stock('w3', 'CCC', 10, 'a', 5),
        ],
      );

    expect(JSON.stringify(build().warehouseIds)).toBe(JSON.stringify(build().warehouseIds));
  });

  it('charges shipping once per warehouse, not once per line', () => {
    const summary = summariseAllocations(
      [
        { warehouseId: 'w1', allocatedQuantity: 5 },
        { warehouseId: 'w1', allocatedQuantity: 3 },
        { warehouseId: 'w2', allocatedQuantity: 2 },
      ],
      new Map([
        ['w1', dec(10)],
        ['w2', dec(18)],
      ]),
    );

    expect(summary.estimatedShipmentCount).toBe(2);
    expect(summary.estimatedShippingCost.toFixed(2)).toBe('28.00');
  });
});
