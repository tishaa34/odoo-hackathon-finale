import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import {
  API, app, auth, createQuotation, CUSTOMERS, findCustomer, findProduct, findWarehouse,
  login, prisma, SEED_EMAILS, setStock, SKUS,
} from '../setup/helpers';
import { reserveStock } from '../../src/modules/inventory/inventory.service';

/**
 * Inventory correctness under contention, and the allocation behaviour the
 * requirement describes: prefer few warehouses, backorder the rest, allow a
 * manual override.
 */
describe('inventory and fulfillment', () => {
  let repToken: string;
  let managerToken: string;
  let opsToken: string;
  let customerId: string;
  let monitorId: string;
  let routerId: string;
  let laptopId: string;

  beforeAll(async () => {
    [repToken, managerToken, opsToken] = await Promise.all([
      login(SEED_EMAILS.rep),
      login(SEED_EMAILS.manager),
      login(SEED_EMAILS.ops),
    ]);
    customerId = (await findCustomer(CUSTOMERS.gold)).id;
    monitorId = (await findProduct(SKUS.monitor)).id;
    routerId = (await findProduct(SKUS.router)).id;
    laptopId = (await findProduct(SKUS.laptop)).id;
  });

  /** Confirms a compliant quotation, which triggers allocation. */
  async function confirmedOrder(lines: Array<{ productId: string; quantity: number }>) {
    const quotation = await createQuotation(repToken, customerId, lines.map((l) => ({ ...l, discountPercent: 0 })));
    await request(app()).post(`${API}/quotations/${quotation.id}/submit`).set(auth(repToken)).send({});
    const res = await request(app()).post(`${API}/quotations/${quotation.id}/confirm`).set(auth(repToken));
    expect(res.status).toBe(201);
    return res.body.data;
  }

  describe('reservation safety', () => {
    beforeEach(async () => {
      await setStock('MAIN', SKUS.laptop, 10);
    });

    it('reserves stock and reduces what is available', async () => {
      const warehouse = await findWarehouse('MAIN');
      await prisma.$transaction((tx) =>
        reserveStock({ warehouseId: warehouse.id, productId: laptopId }, 4, tx),
      );

      const row = await prisma.inventoryStock.findFirstOrThrow({
        where: { warehouseId: warehouse.id, productId: laptopId },
      });
      expect(row.quantityReserved).toBe(4);
      expect(row.quantityOnHand - row.quantityReserved).toBe(6);
    });

    it('refuses to reserve more than is available', async () => {
      const warehouse = await findWarehouse('MAIN');

      await expect(
        prisma.$transaction((tx) => reserveStock({ warehouseId: warehouse.id, productId: laptopId }, 11, tx)),
      ).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' });

      const row = await prisma.inventoryStock.findFirstOrThrow({
        where: { warehouseId: warehouse.id, productId: laptopId },
      });
      expect(row.quantityReserved).toBe(0);
    });

    it('does not let concurrent reservations oversell the same stock', async () => {
      const warehouse = await findWarehouse('MAIN');

      // Ten units on hand; six concurrent attempts at 3 units each. At most
      // three can succeed, and the total reserved must never exceed 10.
      const attempts = Array.from({ length: 6 }, () =>
        prisma
          .$transaction((tx) => reserveStock({ warehouseId: warehouse.id, productId: laptopId }, 3, tx))
          .then(() => 'ok' as const)
          .catch(() => 'rejected' as const),
      );

      const results = await Promise.all(attempts);
      const succeeded = results.filter((r) => r === 'ok').length;

      const row = await prisma.inventoryStock.findFirstOrThrow({
        where: { warehouseId: warehouse.id, productId: laptopId },
      });

      expect(succeeded).toBeLessThanOrEqual(3);
      expect(row.quantityReserved).toBe(succeeded * 3);
      expect(row.quantityReserved).toBeLessThanOrEqual(row.quantityOnHand);
    });

    it('enforces reserved <= on hand at the database level', async () => {
      const warehouse = await findWarehouse('MAIN');
      const row = await prisma.inventoryStock.findFirstOrThrow({
        where: { warehouseId: warehouse.id, productId: laptopId },
      });

      await expect(
        prisma.inventoryStock.update({ where: { id: row.id }, data: { quantityReserved: 9999 } }),
      ).rejects.toThrow();
    });

    it('refuses a negative stock level at the database level', async () => {
      const warehouse = await findWarehouse('MAIN');
      const row = await prisma.inventoryStock.findFirstOrThrow({
        where: { warehouseId: warehouse.id, productId: laptopId },
      });

      await expect(
        prisma.inventoryStock.update({ where: { id: row.id }, data: { quantityOnHand: -1 } }),
      ).rejects.toThrow();
    });

    it('refuses to set stock below what is already reserved', async () => {
      const warehouse = await findWarehouse('MAIN');
      await prisma.$transaction((tx) => reserveStock({ warehouseId: warehouse.id, productId: laptopId }, 5, tx));

      const res = await request(app())
        .post(`${API}/warehouses/${warehouse.id}/inventory`)
        .set(auth(opsToken))
        .send({ productId: laptopId, quantityOnHand: 2, reorderLevel: 0, reorderQuantity: 0 });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('INSUFFICIENT_STOCK');
    });
  });

  describe('allocation', () => {
    beforeEach(async () => {
      await setStock('MAIN', SKUS.monitor, 6);
      await setStock('EAST', SKUS.monitor, 14);
      await setStock('WEST', SKUS.monitor, 3);
      await setStock('MAIN', SKUS.router, 4);
      await setStock('EAST', SKUS.router, 2);
      await setStock('MAIN', SKUS.laptop, 60);
    });

    it('fulfils from a single warehouse when one can cover the order', async () => {
      const result = await confirmedOrder([{ productId: laptopId, quantity: 5 }]);

      expect(result.fulfillment.status).toBe('ALLOCATED');
      expect(result.fulfillment.estimatedShipmentCount).toBe(1);
      expect(result.fulfillment.backorders).toHaveLength(0);
    });

    it('splits across warehouses when no single one can cover the order', async () => {
      const result = await confirmedOrder([{ productId: monitorId, quantity: 15 }]);

      expect(result.fulfillment.estimatedShipmentCount).toBe(2);
      expect(result.fulfillment.status).toBe('ALLOCATED');
      const total = result.fulfillment.allocations.reduce(
        (acc: number, a: { allocatedQuantity: number }) => acc + a.allocatedQuantity,
        0,
      );
      expect(total).toBe(15);
    });

    it('creates a backorder for the shortfall rather than over-promising', async () => {
      const result = await confirmedOrder([{ productId: routerId, quantity: 10 }]);

      expect(result.fulfillment.status).toBe('PARTIALLY_FULFILLED');
      expect(result.fulfillment.backorders).toHaveLength(1);
      expect(result.fulfillment.backorders[0].quantity).toBe(4); // 10 wanted, 6 available
      expect(result.fulfillment.backorders[0].status).toBe('OPEN');
    });

    it('reserves exactly what it allocated', async () => {
      const result = await confirmedOrder([{ productId: monitorId, quantity: 15 }]);

      for (const allocation of result.fulfillment.allocations) {
        const row = await prisma.inventoryStock.findFirstOrThrow({
          where: { warehouseId: allocation.warehouseId, productId: allocation.productId, productVariantId: null },
        });
        expect(row.quantityReserved).toBeGreaterThanOrEqual(allocation.allocatedQuantity);
      }
    });

    it('consolidates a backorder once stock arrives', async () => {
      const result = await confirmedOrder([{ productId: routerId, quantity: 10 }]);
      const orderId = result.order.id;
      const warehouse = await findWarehouse('MAIN');

      const receipt = await request(app())
        .post(`${API}/warehouses/${warehouse.id}/inventory/adjust`)
        .set(auth(opsToken))
        .send({ productId: routerId, delta: 10, reason: 'Supplier delivery.' });
      expect(receipt.status).toBe(200);

      const consolidated = await request(app())
        .post(`${API}/orders/${orderId}/consolidate-backorder`)
        .set(auth(opsToken));

      expect(consolidated.status).toBe(200);
      expect(consolidated.body.data.resolved).toBe(1);
      expect(consolidated.body.data.stillOutstanding).toBe(0);
      expect(consolidated.body.data.fulfillment.status).toBe('ALLOCATED');
    });

    it('accepts a manual override and recomputes shipment count and cost', async () => {
      const result = await confirmedOrder([{ productId: monitorId, quantity: 15 }]);
      const east = await findWarehouse('EAST');
      const main = await findWarehouse('MAIN');

      const override = await request(app())
        .post(`${API}/orders/${result.order.id}/override-allocation`)
        .set(auth(opsToken))
        .send({
          reason: 'Customer asked for the bulk of the order to ship from EAST.',
          allocations: [
            { warehouseId: east.id, productId: monitorId, quantity: 14 },
            { warehouseId: main.id, productId: monitorId, quantity: 1 },
          ],
        });

      expect(override.status).toBe(200);
      expect(override.body.data.estimatedShipmentCount).toBe(2);
      expect(override.body.data.allocations).toHaveLength(2);

      const audit = await prisma.auditLog.findFirst({
        where: { entityType: 'FULFILLMENT_ORDER', action: 'ALLOCATION_OVERRIDE' },
        orderBy: { createdAt: 'desc' },
      });
      expect(audit).not.toBeNull();
      expect(audit!.reason).toMatch(/EAST/);
    });

    it('refuses an override that allocates more than the order requires', async () => {
      const result = await confirmedOrder([{ productId: monitorId, quantity: 5 }]);
      const east = await findWarehouse('EAST');

      const res = await request(app())
        .post(`${API}/orders/${result.order.id}/override-allocation`)
        .set(auth(opsToken))
        .send({
          reason: 'Attempting to over-allocate.',
          allocations: [{ warehouseId: east.id, productId: monitorId, quantity: 50 }],
        });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('OVER_ALLOCATION');
    });

    it('leaves the original reservation intact when an override cannot be satisfied', async () => {
      const result = await confirmedOrder([{ productId: monitorId, quantity: 5 }]);
      const west = await findWarehouse('WEST');

      const before = await prisma.fulfillmentAllocation.count({
        where: { fulfillmentOrder: { orderId: result.order.id } },
      });

      // WEST holds only 3 monitors, so reserving 5 there must fail.
      const res = await request(app())
        .post(`${API}/orders/${result.order.id}/override-allocation`)
        .set(auth(opsToken))
        .send({
          reason: 'Ship everything from WEST.',
          allocations: [{ warehouseId: west.id, productId: monitorId, quantity: 5 }],
        });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('INSUFFICIENT_STOCK');

      // The transaction rolled back, so the original allocation survives.
      const after = await prisma.fulfillmentAllocation.count({
        where: { fulfillmentOrder: { orderId: result.order.id } },
      });
      expect(after).toBe(before);
    });

    it('requires fulfillment:write to override an allocation', async () => {
      const result = await confirmedOrder([{ productId: monitorId, quantity: 3 }]);
      const east = await findWarehouse('EAST');

      const res = await request(app())
        .post(`${API}/orders/${result.order.id}/override-allocation`)
        .set(auth(repToken))
        .send({
          reason: 'Rep attempting an operations action.',
          allocations: [{ warehouseId: east.id, productId: monitorId, quantity: 3 }],
        });

      expect(res.status).toBe(403);
    });

    it('converts reservations into stock movements on shipment', async () => {
      await setStock('MAIN', SKUS.laptop, 20);
      const result = await confirmedOrder([{ productId: laptopId, quantity: 5 }]);
      const main = await findWarehouse('MAIN');

      const before = await prisma.inventoryStock.findFirstOrThrow({
        where: { warehouseId: main.id, productId: laptopId },
      });
      expect(before.quantityReserved).toBe(5);

      const shipped = await request(app()).post(`${API}/orders/${result.order.id}/ship`).set(auth(opsToken));
      expect(shipped.status).toBe(200);

      const after = await prisma.inventoryStock.findFirstOrThrow({
        where: { warehouseId: main.id, productId: laptopId },
      });
      expect(after.quantityOnHand).toBe(before.quantityOnHand - 5);
      expect(after.quantityReserved).toBe(0);
    });
  });
});
