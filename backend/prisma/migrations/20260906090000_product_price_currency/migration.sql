ALTER TABLE "products" ADD COLUMN "currency" CHAR(3) NOT NULL DEFAULT 'USD';
ALTER TABLE "products" ADD CONSTRAINT "products_currency_format" CHECK ("currency" ~ '^[A-Z]{3}$');
