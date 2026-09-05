import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import {
  API, app, auth, createQuotation, CUSTOMERS, findCustomer, findProduct,
  login, prisma, SEED_EMAILS, setStock, SKUS,
} from '../setup/helpers';

/**
 * Hybrid billing, subscription scheduling, proration and the payment/invoice
 * relationship. These are the numbers a finance team would audit, so the
 * assertions are on exact values.
 */
describe('billing', () => {
  let repToken: string;
  let financeToken: string;
  let customerId: string;
  let laptopId: string;
  let cloudId: string;

  beforeAll(async () => {
    [repToken, financeToken] = await Promise.all([login(SEED_EMAILS.rep), login(SEED_EMAILS.finance)]);
    customerId = (await findCustomer(CUSTOMERS.gold)).id;
    laptopId = (await findProduct(SKUS.laptop)).id;
    cloudId = (await findProduct(SKUS.cloud)).id;
    await setStock('MAIN', SKUS.laptop, 200);
  });

  async function confirm(lines: Array<{ productId: string; quantity: number; discountPercent?: number }>) {
    const quotation = await createQuotation(repToken, customerId, lines);
    await request(app()).post(`${API}/quotations/${quotation.id}/submit`).set(auth(repToken)).send({});
    const res = await request(app()).post(`${API}/quotations/${quotation.id}/confirm`).set(auth(repToken));
    expect(res.status).toBe(201);
    return res.body.data;
  }

  describe('hybrid orders', () => {
    it('invoices one-time lines immediately and schedules recurring lines separately', async () => {
      const result = await confirm([
        { productId: laptopId, quantity: 2, discountPercent: 0 },
        { productId: cloudId, quantity: 10, discountPercent: 0 },
      ]);

      // One-time side: an invoice exists and covers only the hardware.
      expect(result.invoiceId).not.toBeNull();
      const invoice = await prisma.invoice.findUniqueOrThrow({
        where: { id: result.invoiceId },
        include: { lines: true },
      });
      expect(invoice.invoiceType).toBe('ONE_TIME');
      expect(invoice.lines).toHaveLength(1);
      expect(invoice.lines[0]!.productId).toBe(laptopId);

      // Recurring side: a subscription with its own schedule, not on the invoice.
      expect(result.subscriptionIds).toHaveLength(1);
      const subscription = await prisma.subscription.findUniqueOrThrow({
        where: { id: result.subscriptionIds[0] },
        include: { billingSchedules: { orderBy: { periodStart: 'asc' } } },
      });
      expect(subscription.productId).toBe(cloudId);
      expect(subscription.quantity).toBe(10);
      expect(subscription.billingSchedules.length).toBeGreaterThan(0);
    });

    it('does not raise an invoice for an order with only recurring lines', async () => {
      const result = await confirm([{ productId: cloudId, quantity: 4 }]);

      expect(result.invoiceId).toBeNull();
      expect(result.subscriptionIds).toHaveLength(1);
    });

    it('carries a negotiated discount into every billing cycle', async () => {
      const result = await confirm([{ productId: cloudId, quantity: 10, discountPercent: 10 }]);

      const subscription = await prisma.subscription.findUniqueOrThrow({
        where: { id: result.subscriptionIds[0] },
      });

      // Gold list price for the cloud seat is 41.40 tax inclusive; net of the
      // 5% tax that is 39.428571..., and 10% off that is 35.49.
      expect(subscription.unitPrice.toFixed(2)).toBe('35.49');
    });
  });

  describe('billing schedules', () => {
    it('lays out contiguous monthly periods a year ahead', async () => {
      const result = await confirm([{ productId: cloudId, quantity: 5 }]);
      const schedules = await prisma.billingSchedule.findMany({
        where: { subscriptionId: result.subscriptionIds[0] },
        orderBy: { periodStart: 'asc' },
      });

      expect(schedules).toHaveLength(12);

      // Each period must begin exactly where the previous one ended, so no
      // day is billed twice or skipped.
      for (let i = 1; i < schedules.length; i += 1) {
        expect(schedules[i]!.periodStart.getTime()).toBe(schedules[i - 1]!.periodEnd.getTime());
      }

      expect(schedules.every((s) => s.status === 'PENDING')).toBe(true);
      expect(schedules.every((s) => s.quantity === 5)).toBe(true);
    });

    it('computes schedule totals from the subscription price and product tax', async () => {
      const result = await confirm([{ productId: cloudId, quantity: 10 }]);
      const schedule = await prisma.billingSchedule.findFirstOrThrow({
        where: { subscriptionId: result.subscriptionIds[0] },
        orderBy: { periodStart: 'asc' },
      });

      // The 41.40 tax-inclusive seat price is 39.43 net of 5% tax, so
      // 10 seats x 39.43 = 394.30 subtotal; 5% tax = 19.72; total 414.02.
      expect(schedule.subtotal.toFixed(2)).toBe('394.30');
      expect(schedule.taxAmount.toFixed(2)).toBe('19.72');
      expect(schedule.total.toFixed(2)).toBe('414.02');
    });
  });

  describe('proration', () => {
    it('writes a credit and a charge for a mid-cycle increase, without editing history', async () => {
      const result = await confirm([{ productId: cloudId, quantity: 10 }]);
      const subscriptionId = result.subscriptionIds[0];

      const before = await prisma.billingSchedule.findMany({ where: { subscriptionId } });
      const firstPeriod = before.sort((a, b) => a.periodStart.getTime() - b.periodStart.getTime())[0]!;

      // Change halfway through the opening period.
      const midpoint = new Date((firstPeriod.periodStart.getTime() + firstPeriod.periodEnd.getTime()) / 2);

      const res = await request(app())
        .post(`${API}/subscriptions/${subscriptionId}/change`)
        .set(auth(financeToken))
        .send({ quantity: 20, effectiveDate: midpoint.toISOString(), reason: 'Team expansion.' });

      expect(res.status).toBe(200);
      expect(res.body.data.prorations).toHaveLength(2);

      const prorations = await prisma.billingSchedule.findMany({
        where: { subscriptionId, isProration: true },
        orderBy: { subtotal: 'asc' },
      });

      // One credit (negative) for the unused remainder at the old quantity,
      // one charge (positive) for the same remainder at the new quantity.
      expect(prorations).toHaveLength(2);
      expect(Number(prorations[0]!.subtotal)).toBeLessThan(0);
      expect(Number(prorations[1]!.subtotal)).toBeGreaterThan(0);
      expect(Number(prorations[1]!.subtotal)).toBeGreaterThan(Math.abs(Number(prorations[0]!.subtotal)));

      // Both cover only the remainder of the period, not the whole period.
      for (const p of prorations) {
        expect(p.periodEnd.getTime()).toBe(firstPeriod.periodEnd.getTime());
        expect(p.periodStart.getTime()).toBeGreaterThan(firstPeriod.periodStart.getTime());
      }

      // Future periods are rebuilt at the new quantity.
      const future = await prisma.billingSchedule.findMany({
        where: { subscriptionId, isProration: false, periodStart: { gte: firstPeriod.periodEnd } },
      });
      expect(future.length).toBeGreaterThan(0);
      expect(future.every((s) => s.quantity === 20)).toBe(true);
    });

    it('never deletes an already invoiced billing period', async () => {
      const result = await confirm([{ productId: cloudId, quantity: 5 }]);
      const subscriptionId = result.subscriptionIds[0];

      const first = await prisma.billingSchedule.findFirstOrThrow({
        where: { subscriptionId },
        orderBy: { periodStart: 'asc' },
      });
      await prisma.billingSchedule.update({ where: { id: first.id }, data: { status: 'INVOICED' } });

      await request(app())
        .post(`${API}/subscriptions/${subscriptionId}/change`)
        .set(auth(financeToken))
        .send({ quantity: 9, reason: 'Change after invoicing.' });

      const survivor = await prisma.billingSchedule.findUnique({ where: { id: first.id } });
      expect(survivor).not.toBeNull();
      expect(survivor!.status).toBe('INVOICED');
      expect(survivor!.quantity).toBe(5);
    });

    it('voids future periods on cancellation instead of deleting them', async () => {
      const result = await confirm([{ productId: cloudId, quantity: 3 }]);
      const subscriptionId = result.subscriptionIds[0];
      const scheduledBefore = await prisma.billingSchedule.count({ where: { subscriptionId } });

      const res = await request(app())
        .post(`${API}/subscriptions/${subscriptionId}/cancel`)
        .set(auth(financeToken))
        .send({ reason: 'Customer downsizing.', immediate: false });

      expect(res.status).toBe(200);
      expect(res.body.data.voidedSchedules).toBeGreaterThan(0);

      const scheduledAfter = await prisma.billingSchedule.count({ where: { subscriptionId } });
      expect(scheduledAfter).toBe(scheduledBefore);
      expect(await prisma.billingSchedule.count({ where: { subscriptionId, status: 'VOID' } })).toBeGreaterThan(0);

      const subscription = await prisma.subscription.findUniqueOrThrow({ where: { id: subscriptionId } });
      expect(subscription.status).toBe('CANCELLED');
    });

    it('refuses to change a cancelled subscription', async () => {
      const result = await confirm([{ productId: cloudId, quantity: 3 }]);
      const subscriptionId = result.subscriptionIds[0];

      await request(app())
        .post(`${API}/subscriptions/${subscriptionId}/cancel`)
        .set(auth(financeToken))
        .send({ reason: 'Ended.' });

      const res = await request(app())
        .post(`${API}/subscriptions/${subscriptionId}/change`)
        .set(auth(financeToken))
        .send({ quantity: 5 });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('SUBSCRIPTION_NOT_MODIFIABLE');
    });
  });

  describe('billing run', () => {
    it('invoices due schedules once and is safe to run again', async () => {
      const result = await confirm([{ productId: cloudId, quantity: 6 }]);
      const subscriptionId = result.subscriptionIds[0];

      const first = await request(app())
        .post(`${API}/billing/run`)
        .set(auth(financeToken))
        .send({ customerId, dryRun: false });

      expect(first.status).toBe(200);
      expect(first.body.data.schedulesDue).toBeGreaterThan(0);

      const invoicedCount = await prisma.billingSchedule.count({
        where: { subscriptionId, status: { in: ['INVOICED', 'PAID'] } },
      });
      expect(invoicedCount).toBeGreaterThan(0);

      // A second run on the same day must find nothing new to bill.
      const second = await request(app())
        .post(`${API}/billing/run`)
        .set(auth(financeToken))
        .send({ customerId, dryRun: false });

      expect(second.body.data.schedulesDue).toBe(0);
    });

    it('requires billing:run permission', async () => {
      const res = await request(app()).post(`${API}/billing/run`).set(auth(repToken)).send({ dryRun: true });
      expect(res.status).toBe(403);
    });
  });

  describe('payments', () => {
    it('updates the invoice balance and status atomically', async () => {
      const result = await confirm([{ productId: laptopId, quantity: 1 }]);
      const invoiceId = result.invoiceId;
      const invoice = await prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
      const total = Number(invoice.total);

      const partial = await request(app())
        .post(`${API}/invoices/${invoiceId}/payments`)
        .set(auth(financeToken))
        .send({ amount: Math.round(total * 40) / 100, paymentMethod: 'BANK_TRANSFER', reference: 'WIRE-1' });

      expect(partial.status).toBe(201);
      expect(partial.body.data.invoice.status).toBe('PARTIALLY_PAID');
      expect(Number(partial.body.data.invoice.amountDue)).toBeCloseTo(total - Math.round(total * 40) / 100, 2);

      const remaining = Number(partial.body.data.invoice.amountDue);
      const settle = await request(app())
        .post(`${API}/invoices/${invoiceId}/payments`)
        .set(auth(financeToken))
        .send({ amount: remaining, paymentMethod: 'BANK_TRANSFER', reference: 'WIRE-2' });

      expect(settle.body.data.invoice.status).toBe('PAID');
      expect(Number(settle.body.data.invoice.amountDue)).toBe(0);
      expect(Number(settle.body.data.invoice.amountPaid)).toBeCloseTo(total, 2);
      expect(settle.body.data.invoice.paidAt).not.toBeNull();
    });

    it('rejects a payment above the outstanding balance', async () => {
      const result = await confirm([{ productId: laptopId, quantity: 1 }]);

      const res = await request(app())
        .post(`${API}/invoices/${result.invoiceId}/payments`)
        .set(auth(financeToken))
        .send({ amount: 999_999, paymentMethod: 'BANK_TRANSFER' });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('OVERPAYMENT_NOT_ALLOWED');
      expect(await prisma.payment.count({ where: { invoiceId: result.invoiceId } })).toBe(0);
    });

    it('rejects a zero or negative payment', async () => {
      const result = await confirm([{ productId: laptopId, quantity: 1 }]);

      for (const amount of [0, -50]) {
        const res = await request(app())
          .post(`${API}/invoices/${result.invoiceId}/payments`)
          .set(auth(financeToken))
          .send({ amount, paymentMethod: 'CASH' });

        expect(res.status).toBe(422);
      }
    });

    it('refuses to pay an already settled invoice', async () => {
      const result = await confirm([{ productId: laptopId, quantity: 1 }]);
      const invoice = await prisma.invoice.findUniqueOrThrow({ where: { id: result.invoiceId } });

      await request(app())
        .post(`${API}/invoices/${result.invoiceId}/payments`)
        .set(auth(financeToken))
        .send({ amount: Number(invoice.total), paymentMethod: 'CASH' });

      const res = await request(app())
        .post(`${API}/invoices/${result.invoiceId}/payments`)
        .set(auth(financeToken))
        .send({ amount: 10, paymentMethod: 'CASH' });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('INVOICE_NOT_PAYABLE');
    });

    it('requires payment:write permission', async () => {
      const result = await confirm([{ productId: laptopId, quantity: 1 }]);

      const res = await request(app())
        .post(`${API}/invoices/${result.invoiceId}/payments`)
        .set(auth(repToken))
        .send({ amount: 10, paymentMethod: 'CASH' });

      expect(res.status).toBe(403);
    });

    it('enforces amount_paid <= total at the database level', async () => {
      const result = await confirm([{ productId: laptopId, quantity: 1 }]);

      await expect(
        prisma.invoice.update({ where: { id: result.invoiceId }, data: { amountPaid: 9_999_999 } }),
      ).rejects.toThrow();
    });
  });

  describe('credit notes', () => {
    it('credits an invoice without modifying it', async () => {
      const result = await confirm([{ productId: laptopId, quantity: 1 }]);
      const before = await prisma.invoice.findUniqueOrThrow({ where: { id: result.invoiceId } });

      const res = await request(app())
        .post(`${API}/invoices/${result.invoiceId}/credit-notes`)
        .set(auth(financeToken))
        .send({ amount: 100, reason: 'Goodwill adjustment.' });

      expect(res.status).toBe(201);

      const after = await prisma.invoice.findUniqueOrThrow({ where: { id: result.invoiceId } });
      expect(after.total.toFixed(2)).toBe(before.total.toFixed(2));
      expect(after.subtotal.toFixed(2)).toBe(before.subtotal.toFixed(2));
    });

    it('refuses to credit more than the invoice is worth', async () => {
      const result = await confirm([{ productId: laptopId, quantity: 1 }]);

      const res = await request(app())
        .post(`${API}/invoices/${result.invoiceId}/credit-notes`)
        .set(auth(financeToken))
        .send({ amount: 999_999, reason: 'Excessive credit.' });

      expect(res.status).toBe(422);
    });
  });
});
