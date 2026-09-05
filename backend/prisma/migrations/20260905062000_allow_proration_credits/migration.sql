-- Proration credits are legitimately negative.
--
-- A mid-cycle change writes two rows: a CREDIT for the unused remainder of the
-- period at the old terms, and a CHARGE for that same remainder at the new
-- terms. The credit is negative by design, and its tax component is negative
-- with it.
--
-- The original constraint forbade negative tax on every row, which blocked
-- that legitimate case. It is replaced with one that still guarantees ordinary
-- billing periods can never carry a negative amount, while permitting
-- proration rows to be signed.

ALTER TABLE "billing_schedules"
  DROP CONSTRAINT IF EXISTS "billing_schedules_tax_non_negative";

ALTER TABLE "billing_schedules"
  ADD CONSTRAINT "billing_schedules_amounts_signed_only_for_proration"
  CHECK (
    "is_proration"
    OR ("tax_amount" >= 0 AND "subtotal" >= 0 AND "total" >= 0)
  );

-- A proration row must still be internally consistent: its components have to
-- agree in sign, so a positive charge cannot carry a negative tax or vice versa.
ALTER TABLE "billing_schedules"
  ADD CONSTRAINT "billing_schedules_proration_components_agree"
  CHECK (
    NOT "is_proration"
    OR (("subtotal" >= 0 AND "tax_amount" >= 0 AND "total" >= 0)
        OR ("subtotal" <= 0 AND "tax_amount" <= 0 AND "total" <= 0))
  );
