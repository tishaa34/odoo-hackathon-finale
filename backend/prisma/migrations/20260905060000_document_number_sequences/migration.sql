-- Document numbering.
--
-- Quotation, order, invoice and credit note numbers must be unique and gapless
-- enough to be auditable. Deriving them from COUNT(*) would race under
-- concurrency and produce duplicates; Postgres sequences are atomic and are
-- not rolled back by a failed transaction, so two concurrent inserts can never
-- claim the same number.

CREATE SEQUENCE IF NOT EXISTS "quotation_number_seq" START WITH 1 INCREMENT BY 1;
CREATE SEQUENCE IF NOT EXISTS "order_number_seq" START WITH 1 INCREMENT BY 1;
CREATE SEQUENCE IF NOT EXISTS "invoice_number_seq" START WITH 1 INCREMENT BY 1;
CREATE SEQUENCE IF NOT EXISTS "credit_note_number_seq" START WITH 1 INCREMENT BY 1;
