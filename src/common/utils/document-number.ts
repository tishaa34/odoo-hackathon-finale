import type { TxClient } from '../../database/prisma';

/**
 * Human-readable document numbers backed by Postgres sequences.
 *
 * Sequences are atomic and are not rolled back with a failed transaction, so
 * concurrent inserts can never claim the same number. Numbers may therefore
 * contain gaps, which is the correct trade-off: a duplicate invoice number is
 * a serious problem, a missing one is not.
 */
export const DocumentSequence = {
  QUOTATION: { sequence: 'quotation_number_seq', prefix: 'QUO' },
  ORDER: { sequence: 'order_number_seq', prefix: 'ORD' },
  INVOICE: { sequence: 'invoice_number_seq', prefix: 'INV' },
  CREDIT_NOTE: { sequence: 'credit_note_number_seq', prefix: 'CRN' },
} as const;

export type DocumentSequenceKey = keyof typeof DocumentSequence;

export async function nextDocumentNumber(tx: TxClient, key: DocumentSequenceKey): Promise<string> {
  const { sequence, prefix } = DocumentSequence[key];

  // The sequence name comes from this module's own constant table, never from
  // user input, so it cannot be used for injection.
  const rows = await tx.$queryRawUnsafe<Array<{ nextval: bigint }>>(`SELECT nextval('${sequence}') AS nextval`);
  const value = Number(rows[0]!.nextval);

  return `${prefix}-${new Date().getFullYear()}-${String(value).padStart(6, '0')}`;
}
