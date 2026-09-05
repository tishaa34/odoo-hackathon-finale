-- Tax-inclusive catalogue pricing.
--
-- Catalogue and price-list prices are the price the customer is quoted, tax
-- included. quotation_lines.unit_price now holds that figure with tax removed
-- so that line_subtotal + tax_amount returns to the catalogue price, and the
-- original gross figure is kept alongside it for display.

ALTER TABLE "quotation_lines"
  ADD COLUMN "gross_unit_price" DECIMAL(14, 2) NOT NULL DEFAULT 0;

ALTER TABLE "quotation_lines"
  ADD CONSTRAINT "quotation_lines_gross_unit_price_non_negative"
  CHECK ("gross_unit_price" >= 0);

-- Reinterprets rows written under the old, tax-exclusive reading.
--
-- unit_price already holds the price the customer was quoted, so that figure
-- IS the gross; the net is it with tax divided out:
--
--     net = price x 100 / (100 + tax%)
--
-- A line quoted at 1200 with 8% tax becomes gross 1200.00, unit 1111.11, and
-- adding the 8% back returns exactly 1200.00.
--
-- Adding tax ON TOP of the stored price instead would invent a gross of
-- 1296.00 that matches no catalogue or price-list entry, and would inflate
-- every historical line by its own tax rate.
UPDATE "quotation_lines"
SET "gross_unit_price" = "unit_price",
    "unit_price"       = ROUND("unit_price" * 100 / (100 + "tax_rate"), 2);
