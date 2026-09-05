import { PrismaClient } from '@prisma/client';

/**
 * Warehouse and inventory seed.
 *
 * Stock levels are chosen so the allocation algorithm's three distinct
 * outcomes are all reachable from the demo data:
 *
 *   - SINGLE WAREHOUSE: Main holds plenty of laptops, so a small laptop order
 *     is fulfilled from one warehouse and costs one shipment.
 *   - MULTI-WAREHOUSE SPLIT: monitors are deliberately thin at Main (6) and
 *     held at East (14), so an order for 15 must draw on both.
 *   - BACKORDER: routers exist only in small numbers everywhere, so a larger
 *     router order cannot be met in full and raises a backorder.
 */
export async function seedWarehousesAndInventory(prisma: PrismaClient) {
  const warehouses = [
    { name: 'Main Warehouse', code: 'MAIN', address: '400 Industrial Park, Springfield', shippingCostWeight: 10 },
    { name: 'East Depot', code: 'EAST', address: '17 Harbour Road, Eastport', shippingCostWeight: 18 },
    { name: 'West Hub', code: 'WEST', address: '92 Range Street, Westford', shippingCostWeight: 25 },
  ];

  for (const w of warehouses) {
    await prisma.warehouse.upsert({
      where: { code: w.code },
      update: { name: w.name, shippingCostWeight: w.shippingCostWeight, address: w.address },
      create: w,
    });
  }

  const all = await prisma.warehouse.findMany();
  const wid = (code: string) => all.find((w) => w.code === code)!.id;

  const products = await prisma.product.findMany();
  const pid = (sku: string) => products.find((p) => p.sku === sku)!.id;

  const stock = [
    // Laptops: comfortably available at Main -> single warehouse fulfillment.
    { warehouse: 'MAIN', sku: 'HW-LAPTOP-001', onHand: 60, reorderLevel: 10, reorderQuantity: 40 },
    { warehouse: 'EAST', sku: 'HW-LAPTOP-001', onHand: 12, reorderLevel: 5, reorderQuantity: 20 },

    // Monitors: thin at Main, deeper at East -> forces a two-warehouse split.
    { warehouse: 'MAIN', sku: 'HW-MON-001', onHand: 6, reorderLevel: 8, reorderQuantity: 30 },
    { warehouse: 'EAST', sku: 'HW-MON-001', onHand: 14, reorderLevel: 6, reorderQuantity: 30 },
    { warehouse: 'WEST', sku: 'HW-MON-001', onHand: 3, reorderLevel: 4, reorderQuantity: 20 },

    // Routers: scarce everywhere -> a larger order backorders the remainder.
    { warehouse: 'MAIN', sku: 'HW-NET-001', onHand: 4, reorderLevel: 6, reorderQuantity: 25 },
    { warehouse: 'EAST', sku: 'HW-NET-001', onHand: 2, reorderLevel: 4, reorderQuantity: 15 },
  ];

  for (const s of stock) {
    const existing = await prisma.inventoryStock.findFirst({
      where: { warehouseId: wid(s.warehouse), productId: pid(s.sku), productVariantId: null },
    });

    if (existing) {
      // Never reduce below what is already reserved by a live order.
      await prisma.inventoryStock.update({
        where: { id: existing.id },
        data: {
          quantityOnHand: Math.max(s.onHand, existing.quantityReserved),
          reorderLevel: s.reorderLevel,
          reorderQuantity: s.reorderQuantity,
        },
      });
    } else {
      await prisma.inventoryStock.create({
        data: {
          warehouseId: wid(s.warehouse),
          productId: pid(s.sku),
          quantityOnHand: s.onHand,
          reorderLevel: s.reorderLevel,
          reorderQuantity: s.reorderQuantity,
        },
      });
    }

    // Prisma cannot match a null column through a compound unique, so the
    // nullable-variant case is looked up explicitly.
    const rule = await prisma.replenishmentRule.findFirst({
      where: { warehouseId: wid(s.warehouse), productId: pid(s.sku), productVariantId: null },
    });

    if (rule) {
      await prisma.replenishmentRule.update({
        where: { id: rule.id },
        data: { reorderLevel: s.reorderLevel, reorderQuantity: s.reorderQuantity },
      });
    } else {
      await prisma.replenishmentRule.create({
        data: {
          warehouseId: wid(s.warehouse),
          productId: pid(s.sku),
          reorderLevel: s.reorderLevel,
          reorderQuantity: s.reorderQuantity,
          preferredSupplier: 'Northwind Distribution',
        },
      });
    }
  }
}
