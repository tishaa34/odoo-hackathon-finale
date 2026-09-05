ALTER TABLE "price_lists"
  ADD COLUMN "all_products_discount_percent" DECIMAL(5,2),
  ADD CONSTRAINT "price_lists_discount_range" CHECK ("all_products_discount_percent" BETWEEN 0 AND 100);

-- Preserve existing fixed-price rows; new discount rules use the catalogue
-- price at resolution time instead of storing a precomputed selling price.
ALTER TABLE "price_list_items"
  ADD COLUMN "discount_percent" DECIMAL(5,2),
  ALTER COLUMN "price" SET DEFAULT 0,
  ADD CONSTRAINT "price_list_items_discount_range" CHECK ("discount_percent" BETWEEN 0 AND 100);
