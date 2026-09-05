import { InvoiceStatus, PaymentStatus, type PaymentMethod } from '@prisma/client';
import { prisma } from '../../database/prisma';
import { AppError, ErrorCode } from '../../common/errors/app-error';
import { logger } from '../../config/logger';
import { dec, money } from '../../common/utils/money';
import { AuditEntity, recordAudit } from '../audit/audit.service';

export interface RecordPaymentInput {
  amount: number;
  paymentMethod: PaymentMethod;
  reference?: string;
  paidAt?: Date;
}

/**
 * PAYMENT RECORDING
 * =================
 *
 * Creating the payment, updating the invoice balance and moving the invoice
 * status are a single atomic unit. A payment that recorded without updating
 * the balance — or a balance updated without a payment behind it — would
 * corrupt the ledger, so all three happen in one transaction or none do.
 *
 * Overpayment is rejected: the payment may not exceed the outstanding amount.
 * The invoice's amount_paid <= total CHECK constraint is the database-level
 * backstop for the same rule.
 */
export async function recordPayment(
  invoiceId: string,
  input: RecordPaymentInput,
  actorId: string,
  ip: string | null,
) {
  return prisma.$transaction(async (tx) => {
    const invoice = await tx.invoice.findUnique({ where: { id: invoiceId } });
    if (!invoice) throw AppError.notFound('Invoice', invoiceId);

    if (invoice.status === InvoiceStatus.VOID) {
      throw AppError.conflict(ErrorCode.INVOICE_NOT_PAYABLE, 'A void invoice cannot be paid.');
    }
    if (invoice.status === InvoiceStatus.DRAFT) {
      throw AppError.conflict(ErrorCode.INVOICE_NOT_PAYABLE, 'A draft invoice must be issued before it can be paid.');
    }
    if (invoice.status === InvoiceStatus.PAID) {
      throw AppError.conflict(ErrorCode.INVOICE_NOT_PAYABLE, 'This invoice is already paid in full.');
    }

    const amount = money(input.amount);
    if (amount.lessThanOrEqualTo(0)) {
      throw AppError.validation('The payment amount must be greater than 0.');
    }

    const amountDue = dec(invoice.amountDue);
    if (amount.greaterThan(amountDue)) {
      throw AppError.conflict(ErrorCode.OVERPAYMENT_NOT_ALLOWED, 'The payment exceeds the outstanding balance of this invoice.', {
        amountDue: amountDue.toFixed(2),
        attempted: amount.toFixed(2),
      });
    }

    const payment = await tx.payment.create({
      data: {
        invoiceId,
        amount,
        paymentMethod: input.paymentMethod,
        reference: input.reference ?? null,
        status: PaymentStatus.COMPLETED,
        paidAt: input.paidAt ?? new Date(),
      },
    });

    const newAmountPaid = money(dec(invoice.amountPaid).plus(amount));
    const newAmountDue = money(dec(invoice.total).minus(newAmountPaid));
    const fullyPaid = newAmountDue.lessThanOrEqualTo(0);

    const updatedInvoice = await tx.invoice.update({
      where: { id: invoiceId },
      data: {
        amountPaid: newAmountPaid,
        amountDue: newAmountDue,
        status: fullyPaid ? InvoiceStatus.PAID : InvoiceStatus.PARTIALLY_PAID,
        paidAt: fullyPaid ? (input.paidAt ?? new Date()) : null,
      },
    });

    // Paying a recurring invoice settles the billing schedules behind it.
    if (fullyPaid) {
      await tx.billingSchedule.updateMany({
        where: { invoiceId },
        data: { status: 'PAID' },
      });
    }

    await recordAudit(
      {
        userId: actorId,
        entityType: AuditEntity.PAYMENT,
        entityId: payment.id,
        action: 'PAYMENT_RECORDED',
        oldValues: { amountPaid: invoice.amountPaid, amountDue: invoice.amountDue, status: invoice.status },
        newValues: {
          amountPaid: updatedInvoice.amountPaid,
          amountDue: updatedInvoice.amountDue,
          status: updatedInvoice.status,
          paymentAmount: amount,
          method: input.paymentMethod,
        },
        ipAddress: ip,
      },
      tx,
    );

    logger.info(
      { invoiceId, paymentId: payment.id, amount: amount.toFixed(2), status: updatedInvoice.status },
      'payment recorded',
    );

    return { payment, invoice: updatedInvoice };
  });
}

export async function listPayments(invoiceId: string) {
  const invoice = await prisma.invoice.findUnique({ where: { id: invoiceId } });
  if (!invoice) throw AppError.notFound('Invoice', invoiceId);
  return prisma.payment.findMany({ where: { invoiceId }, orderBy: { paidAt: 'desc' } });
}
