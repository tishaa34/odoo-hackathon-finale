import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import {
  API,
  app,
  auth,
  createQuotation,
  CUSTOMERS,
  findCustomer,
  findProduct,
  login,
  SEED_EMAILS,
  setStock,
  SKUS,
} from '../setup/helpers';

/**
 * DOCUMENT TRACEABILITY AND SHIPMENT PROGRESS
 * ===========================================
 *
 * Two things a commercial record has to be able to answer, and previously
 * could not:
 *
 *   "which quotation is this invoice for?" — the invoice read only carried the
 *   order's id and number, so the deal behind the money was unreachable.
 *
 *   "has this actually shipped?" — the shipping step was compared against an
 *   order status the query never selected, which meant `undefined`, which
 *   meant every invoice claimed nothing had shipped no matter what had left
 *   the warehouse.
 *
 * Shipment progress is therefore derived from the allocations themselves and
 * travels with orders and invoices alike, so both agree.
 */
describe('document traceability', () => {
  let repToken: string;
  let financeToken: string;
  let opsToken: string;
  let customerId: string;
  let laptopId: string;

  beforeAll(async () => {
    [repToken, financeToken, opsToken] = await Promise.all([
      login(SEED_EMAILS.rep),
      login(SEED_EMAILS.finance),
      login(SEED_EMAILS.ops),
    ]);
    customerId = (await findCustomer(CUSTOMERS.gold)).id;
    laptopId = (await findProduct(SKUS.laptop)).id;
  });

  /** A confirmed order with its stock in one place, so shipping is decisive. */
  async function confirmedOrder(quantity: number) {
    await setStock('MAIN', SKUS.laptop, quantity + 20);
    const quotation = await createQuotation(repToken, customerId, [
      { productId: laptopId, quantity, discountPercent: 0 },
    ]);
    await request(app()).post(`${API}/quotations/${quotation.id}/submit`).set(auth(repToken)).send({});
    const confirmed = await request(app()).post(`${API}/quotations/${quotation.id}/confirm`).set(auth(repToken));
    expect(confirmed.status).toBe(201);
    return { quotation, result: confirmed.body.data };
  }

  it('carries the quotation through the order and onto the invoice', async () => {
    const { quotation, result } = await confirmedOrder(2);

    const order = await request(app()).get(`${API}/orders/${result.order.id}`).set(auth(repToken));
    expect(order.body.data.quotation.quotationNumber).toBe(quotation.quotationNumber);

    const invoice = await request(app()).get(`${API}/invoices/${result.invoiceId}`).set(auth(financeToken));
    expect(invoice.status).toBe(200);
    expect(invoice.body.data.order.orderNumber).toBe(result.order.orderNumber);
    expect(invoice.body.data.order.quotation.id).toBe(quotation.id);
    expect(invoice.body.data.order.quotation.quotationNumber).toBe(quotation.quotationNumber);
  });

  it('carries the quotation reference through the list views too', async () => {
    const { quotation, result } = await confirmedOrder(1);

    const orders = await request(app()).get(`${API}/orders?pageSize=100`).set(auth(opsToken));
    const listedOrder = orders.body.data.find((o: { id: string }) => o.id === result.order.id);
    expect(listedOrder.quotation.quotationNumber).toBe(quotation.quotationNumber);

    const invoices = await request(app()).get(`${API}/invoices?pageSize=100`).set(auth(financeToken));
    const listedInvoice = invoices.body.data.find((i: { id: string }) => i.id === result.invoiceId);
    expect(listedInvoice.order.quotation.quotationNumber).toBe(quotation.quotationNumber);
  });

  it('reports a confirmed but unshipped order as not shipped', async () => {
    const { result } = await confirmedOrder(3);

    const order = await request(app()).get(`${API}/orders/${result.order.id}`).set(auth(opsToken));
    expect(order.body.data.shipment.state).toBe('NOT_SHIPPED');
    expect(order.body.data.shipment.unitsShipped).toBe(0);
    expect(order.body.data.shipment.unitsAllocated).toBeGreaterThan(0);

    const invoice = await request(app()).get(`${API}/invoices/${result.invoiceId}`).set(auth(financeToken));
    expect(invoice.body.data.shipment.state).toBe('NOT_SHIPPED');
  });

  it('reports a shipped order as fully shipped, on the invoice as well as the order', async () => {
    const { result } = await confirmedOrder(3);

    const shipped = await request(app())
      .post(`${API}/orders/${result.order.id}/ship`)
      .set(auth(opsToken))
      .send({});
    expect(shipped.status).toBe(200);

    const order = await request(app()).get(`${API}/orders/${result.order.id}`).set(auth(opsToken));
    expect(order.body.data.shipment.state).toBe('FULLY_SHIPPED');
    expect(order.body.data.shipment.unitsShipped).toBe(order.body.data.shipment.unitsAllocated);

    // This is the assertion the invoice lifecycle previously got wrong: with
    // the order status absent from the query it always read as unshipped.
    const invoice = await request(app()).get(`${API}/invoices/${result.invoiceId}`).set(auth(financeToken));
    expect(invoice.body.data.shipment.state).toBe('FULLY_SHIPPED');
    expect(invoice.body.data.order.status).toBe('FULFILLED');
  });

  it('reports partial shipment when stock covers only part of the order', async () => {
    // Only part of the demand can be allocated, so the rest is backordered and
    // shipping what was reserved leaves the order genuinely part-shipped.
    await setStock('MAIN', SKUS.laptop, 2);
    await setStock('EAST', SKUS.laptop, 0);
    await setStock('WEST', SKUS.laptop, 0);

    const quotation = await createQuotation(repToken, customerId, [
      { productId: laptopId, quantity: 6, discountPercent: 0 },
    ]);
    await request(app()).post(`${API}/quotations/${quotation.id}/submit`).set(auth(repToken)).send({});
    const confirmed = await request(app()).post(`${API}/quotations/${quotation.id}/confirm`).set(auth(repToken));
    const orderId = confirmed.body.data.order.id;

    await request(app()).post(`${API}/orders/${orderId}/ship`).set(auth(opsToken)).send({});

    const order = await request(app()).get(`${API}/orders/${orderId}`).set(auth(opsToken));
    expect(order.body.data.shipment.state).toBe('PARTIALLY_SHIPPED');
    expect(order.body.data.shipment.unitsBackordered).toBeGreaterThan(0);

    const invoice = await request(app()).get(`${API}/invoices/${confirmed.body.data.invoiceId}`).set(auth(financeToken));
    expect(invoice.body.data.shipment.state).toBe('PARTIALLY_SHIPPED');

    // Leave the fixture as the other suites expect to find it.
    await setStock('MAIN', SKUS.laptop, 40);
  });
});
