-- Counter-offers on customer negotiations.
--
-- A negotiation thread previously had exactly two outcomes: accept or reject.
-- Real deals are settled by countering, so the thread now alternates between
-- the customer's ask and the internal counter until one side accepts.

ALTER TYPE "NegotiationStatus" ADD VALUE IF NOT EXISTS 'COUNTERED' BEFORE 'ACCEPTED';

CREATE TYPE "NegotiationParty" AS ENUM ('CUSTOMER', 'INTERNAL');

ALTER TABLE "negotiation_requests"
  ADD COLUMN "counter_discount_percent" DECIMAL(5, 2),
  ADD COLUMN "counter_quantity" INTEGER,
  ADD COLUMN "counter_message" TEXT,
  ADD COLUMN "countered_at" TIMESTAMP(3),
  ADD COLUMN "countered_by" UUID,
  ADD COLUMN "last_actor" "NegotiationParty" NOT NULL DEFAULT 'CUSTOMER',
  ADD COLUMN "round_count" INTEGER NOT NULL DEFAULT 1;

ALTER TABLE "negotiation_requests"
  ADD CONSTRAINT "negotiation_requests_countered_by_fkey"
  FOREIGN KEY ("countered_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "negotiation_requests"
  ADD CONSTRAINT "negotiation_requests_counter_discount_range"
  CHECK ("counter_discount_percent" IS NULL OR ("counter_discount_percent" >= 0 AND "counter_discount_percent" <= 100));

ALTER TABLE "negotiation_requests"
  ADD CONSTRAINT "negotiation_requests_counter_quantity_positive"
  CHECK ("counter_quantity" IS NULL OR "counter_quantity" > 0);
