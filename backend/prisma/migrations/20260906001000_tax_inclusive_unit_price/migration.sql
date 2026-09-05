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

-- Existing rows were priced tax-exclusively; their gross price is the
-- unit price with the line's tax rate applied back on.
UPDATE "quotation_lines"
SET "gross_unit_price" = ROUND("unit_price" * (100 + "tax_rate") / 100, 2);
