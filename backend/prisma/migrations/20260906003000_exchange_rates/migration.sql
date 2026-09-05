-- Cached foreign-exchange rates.
--
-- The application converts money in several places; it must never guess a
-- rate. Every row records the provider it came from and the reference date
-- that provider published, so a converted figure can be traced back to a real
-- published rate.

CREATE TABLE "exchange_rates" (
    "id" UUID NOT NULL,
    "base_currency" CHAR(3) NOT NULL,
    "quote_currency" CHAR(3) NOT NULL,
    "rate" DECIMAL(20, 12) NOT NULL,
    "provider" TEXT NOT NULL,
    "as_of" TIMESTAMP(3) NOT NULL,
    "fetched_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "exchange_rates_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "exchange_rates_base_currency_quote_currency_key"
    ON "exchange_rates"("base_currency", "quote_currency");

CREATE INDEX "exchange_rates_fetched_at_idx" ON "exchange_rates"("fetched_at");

-- A non-positive rate is not a rate; it would silently zero out or invert
-- every converted total that touched it.
ALTER TABLE "exchange_rates"
    ADD CONSTRAINT "exchange_rates_rate_positive" CHECK ("rate" > 0);

-- A currency does not float against itself.
ALTER TABLE "exchange_rates"
    ADD CONSTRAINT "exchange_rates_distinct_currencies"
    CHECK ("base_currency" <> "quote_currency");
