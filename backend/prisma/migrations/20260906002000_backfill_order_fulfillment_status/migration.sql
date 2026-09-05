-- Repairs order statuses left behind by a missing status refresh.
--
-- refreshOrderStatus existed but was never called, so an order stayed
-- CONFIRMED however much of it had shipped. Everything reading that column —
-- the invoice lifecycle above all — reported those orders as unshipped.
--
-- The code now refreshes the status on every allocation, override,
-- consolidation and shipment. This recomputes the same value once for rows
-- already written under the old behaviour. Orders with no fulfillment record
-- are left alone: they have not entered fulfillment and CONFIRMED is correct.

UPDATE "orders" o
SET "status" = derived.status
FROM (
  SELECT
    f."order_id",
    CASE
      WHEN BOOL_AND(a."shipped_quantity" >= a."allocated_quantity")
           AND COUNT(a.id) > 0
           AND NOT COALESCE(BOOL_OR(b.id IS NOT NULL), FALSE)
        THEN 'FULFILLED'
      WHEN COALESCE(BOOL_OR(a."shipped_quantity" > 0), FALSE)
           OR COALESCE(BOOL_OR(b.id IS NOT NULL), FALSE)
        THEN 'PARTIALLY_FULFILLED'
      ELSE 'CONFIRMED'
    END::"OrderStatus" AS status
  FROM "fulfillment_orders" f
  LEFT JOIN "fulfillment_allocations" a ON a."fulfillment_order_id" = f.id
  LEFT JOIN "backorders" b
    ON b."fulfillment_order_id" = f.id AND b."status" = 'OPEN'
  GROUP BY f."order_id"
) AS derived
WHERE o.id = derived."order_id"
  AND o."status" <> derived.status
  -- A cancelled order is cancelled regardless of what shipped.
  AND o."status" <> 'CANCELLED';
