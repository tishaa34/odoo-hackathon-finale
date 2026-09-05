import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { API, app, auth, createQuotation, CUSTOMERS, findCustomer, findProduct, login, prisma, SEED_EMAILS, SKUS } from '../setup/helpers';

/**
 * Approval routing, escalation, invalidation and the role boundaries that
 * make the whole thing meaningful.
 */
describe('approval workflow', () => {
  let repToken: string;
  let managerToken: string;
  let financeToken: string;
  let goldCustomerId: string;
  let laptopId: string;
  let serviceId: string;

  beforeAll(async () => {
    [repToken, managerToken, financeToken] = await Promise.all([
      login(SEED_EMAILS.rep),
      login(SEED_EMAILS.manager),
      login(SEED_EMAILS.finance),
    ]);
    goldCustomerId = (await findCustomer(CUSTOMERS.gold)).id;
    laptopId = (await findProduct(SKUS.laptop)).id;
    serviceId = (await findProduct(SKUS.setupService)).id;
  });

  async function submit(quotationId: string) {
    return request(app()).post(`${API}/quotations/${quotationId}/submit`).set(auth(repToken)).send({});
  }

  async function pendingRequestFor(quotationId: string) {
    return prisma.approvalRequest.findFirstOrThrow({
      where: { quotationId, status: 'PENDING' },
      orderBy: { requestedAt: 'desc' },
    });
  }

  it('auto-approves a compliant quotation without creating an approval request', async () => {
    const quotation = await createQuotation(repToken, goldCustomerId, [
      { productId: laptopId, quantity: 1, discountPercent: 10 },
    ]);

    const res = await submit(quotation.id);

    expect(res.status).toBe(200);
    expect(res.body.data.approvalRequired).toBe(false);
    expect(res.body.data.quotation.status).toBe('APPROVED');
    expect(await prisma.approvalRequest.count({ where: { quotationId: quotation.id } })).toBe(0);
  });

  it('routes a moderate breach to the sales manager', async () => {
    const quotation = await createQuotation(repToken, goldCustomerId, [
      { productId: laptopId, quantity: 2, discountPercent: 12 },
      { productId: serviceId, quantity: 1, discountPercent: 18 },
    ]);

    const res = await submit(quotation.id);

    expect(res.body.data.approvalRequired).toBe(true);
    expect(res.body.data.quotation.status).toBe('PENDING_APPROVAL');
    expect(res.body.data.quotation.currentApprovalLevel).toBe('SALES_MANAGER');
    expect(res.body.data.approval.ruleName).toMatch(/sales manager/i);
  });

  it('routes a severe breach through manager THEN finance', async () => {
    const quotation = await createQuotation(repToken, goldCustomerId, [
      { productId: serviceId, quantity: 4, discountPercent: 60 },
    ]);

    await submit(quotation.id);
    const first = await pendingRequestFor(quotation.id);
    expect(first.approvalLevel).toBe('SALES_MANAGER');

    const managerRes = await request(app())
      .post(`${API}/approvals/${first.id}/approve`)
      .set(auth(managerToken))
      .send({ reason: 'Strategic exception.' });

    expect(managerRes.status).toBe(200);
    expect(managerRes.body.data.completed).toBe(false);
    expect(managerRes.body.data.nextLevel).toBe('FINANCE');

    const second = await pendingRequestFor(quotation.id);
    expect(second.approvalLevel).toBe('FINANCE');

    const financeRes = await request(app())
      .post(`${API}/approvals/${second.id}/approve`)
      .set(auth(financeToken))
      .send({ reason: 'Reviewed.' });

    expect(financeRes.body.data.completed).toBe(true);

    const final = await prisma.quotation.findUniqueOrThrow({ where: { id: quotation.id } });
    expect(final.status).toBe('APPROVED');
    expect(final.currentApprovalLevel).toBe('NONE');
  });

  it('prevents a rep from approving anything', async () => {
    const quotation = await createQuotation(repToken, goldCustomerId, [
      { productId: serviceId, quantity: 1, discountPercent: 30 },
    ]);
    await submit(quotation.id);
    const pending = await pendingRequestFor(quotation.id);

    const res = await request(app()).post(`${API}/approvals/${pending.id}/approve`).set(auth(repToken)).send({});

    expect(res.status).toBe(403);
    expect((await prisma.approvalRequest.findUniqueOrThrow({ where: { id: pending.id } })).status).toBe('PENDING');
  });

  it('prevents a manager from acting on a finance step', async () => {
    const quotation = await createQuotation(repToken, goldCustomerId, [
      { productId: serviceId, quantity: 4, discountPercent: 60 },
    ]);
    await submit(quotation.id);

    const first = await pendingRequestFor(quotation.id);
    await request(app()).post(`${API}/approvals/${first.id}/approve`).set(auth(managerToken)).send({});

    const financeStep = await pendingRequestFor(quotation.id);
    const res = await request(app()).post(`${API}/approvals/${financeStep.id}/approve`).set(auth(managerToken)).send({});

    expect(res.status).toBe(403);
    expect(res.body.error.details.requiredLevel).toBe('FINANCE');
  });

  it('rejects a quotation and records the reason', async () => {
    const quotation = await createQuotation(repToken, goldCustomerId, [
      { productId: serviceId, quantity: 1, discountPercent: 40 },
    ]);
    await submit(quotation.id);
    const pending = await pendingRequestFor(quotation.id);

    const res = await request(app())
      .post(`${API}/approvals/${pending.id}/reject`)
      .set(auth(managerToken))
      .send({ reason: 'Margin unacceptable for this account.' });

    expect(res.status).toBe(200);
    expect((await prisma.quotation.findUniqueOrThrow({ where: { id: quotation.id } })).status).toBe('REJECTED');

    const action = await prisma.approvalAction.findFirstOrThrow({ where: { approvalRequestId: pending.id } });
    expect(action.action).toBe('REJECT');
    expect(action.reason).toBe('Margin unacceptable for this account.');
  });

  it('requires a reason to reject', async () => {
    const quotation = await createQuotation(repToken, goldCustomerId, [
      { productId: serviceId, quantity: 1, discountPercent: 40 },
    ]);
    await submit(quotation.id);
    const pending = await pendingRequestFor(quotation.id);

    const res = await request(app()).post(`${API}/approvals/${pending.id}/reject`).set(auth(managerToken)).send({});
    expect(res.status).toBe(422);
  });

  it('returns a quotation for revision', async () => {
    const quotation = await createQuotation(repToken, goldCustomerId, [
      { productId: serviceId, quantity: 1, discountPercent: 35 },
    ]);
    await submit(quotation.id);
    const pending = await pendingRequestFor(quotation.id);

    const res = await request(app())
      .post(`${API}/approvals/${pending.id}/return`)
      .set(auth(managerToken))
      .send({ reason: 'Please re-scope the services element.' });

    expect(res.status).toBe(200);
    expect((await prisma.quotation.findUniqueOrThrow({ where: { id: quotation.id } })).status).toBe('RETURNED_FOR_REVISION');
  });

  it('refuses to act twice on the same request', async () => {
    const quotation = await createQuotation(repToken, goldCustomerId, [
      { productId: serviceId, quantity: 1, discountPercent: 30 },
    ]);
    await submit(quotation.id);
    const pending = await pendingRequestFor(quotation.id);

    await request(app()).post(`${API}/approvals/${pending.id}/approve`).set(auth(managerToken)).send({});
    const second = await request(app()).post(`${API}/approvals/${pending.id}/approve`).set(auth(managerToken)).send({});

    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('APPROVAL_ALREADY_RESOLVED');
  });

  describe('approval invalidation after approval', () => {
    it('invalidates and re-enters approval when a change RAISES risk', async () => {
      const quotation = await createQuotation(repToken, goldCustomerId, [
        { productId: laptopId, quantity: 2, discountPercent: 12 },
        { productId: serviceId, quantity: 1, discountPercent: 18 },
      ]);
      await submit(quotation.id);
      const pending = await pendingRequestFor(quotation.id);
      await request(app()).post(`${API}/approvals/${pending.id}/approve`).set(auth(managerToken)).send({});

      expect((await prisma.quotation.findUniqueOrThrow({ where: { id: quotation.id } })).status).toBe('APPROVED');

      const serviceLine = quotation.lines.find((l: { product: { sku: string } }) => l.product.sku === SKUS.setupService);
      const res = await request(app())
        .patch(`${API}/quotation-lines/${serviceLine.id}`)
        .set(auth(repToken))
        .send({ discountPercent: 45 });

      expect(res.body.data.approvalInvalidated).toBe(true);
      expect(res.body.data.quotation.status).toBe('PENDING_APPROVAL');

      const audit = await prisma.auditLog.findFirst({
        where: { entityType: 'QUOTATION', entityId: quotation.id, action: 'APPROVAL_INVALIDATED' },
      });
      expect(audit).not.toBeNull();
    });

    it('KEEPS the approval when a change lowers risk', async () => {
      // 11% against the 10% services ceiling is 1 point over, which scores
      // inside the manager-only band, so a single approval completes it.
      const quotation = await createQuotation(repToken, goldCustomerId, [
        { productId: serviceId, quantity: 1, discountPercent: 11 },
      ]);
      await submit(quotation.id);
      const pending = await pendingRequestFor(quotation.id);
      await request(app()).post(`${API}/approvals/${pending.id}/approve`).set(auth(managerToken)).send({});

      expect((await prisma.quotation.findUniqueOrThrow({ where: { id: quotation.id } })).status).toBe('APPROVED');

      const res = await request(app())
        .patch(`${API}/quotation-lines/${quotation.lines[0].id}`)
        .set(auth(repToken))
        .send({ discountPercent: 8 });

      // Tightening terms must not punish the seller with a fresh approval cycle.
      expect(res.body.data.approvalInvalidated).toBe(false);
      expect(res.body.data.quotation.status).toBe('APPROVED');
    });

    it('withdraws a pending request when a revision brings risk back inside policy', async () => {
      const quotation = await createQuotation(repToken, goldCustomerId, [
        { productId: serviceId, quantity: 1, discountPercent: 30 },
      ]);
      await submit(quotation.id);
      expect(await prisma.approvalRequest.count({ where: { quotationId: quotation.id, status: 'PENDING' } })).toBe(1);

      const res = await request(app())
        .patch(`${API}/quotation-lines/${quotation.lines[0].id}`)
        .set(auth(repToken))
        .send({ discountPercent: 5 });

      expect(res.body.data.quotation.status).toBe('DRAFT');
      expect(res.body.data.quotation.approvalRequired).toBe(false);
      expect(await prisma.approvalRequest.count({ where: { quotationId: quotation.id, status: 'PENDING' } })).toBe(0);
    });

    it('never leaves two pending requests on one quotation', async () => {
      const quotation = await createQuotation(repToken, goldCustomerId, [
        { productId: serviceId, quantity: 1, discountPercent: 30 },
      ]);
      await submit(quotation.id);
      await submit(quotation.id).catch(() => undefined);

      const line = quotation.lines[0];
      await request(app()).patch(`${API}/quotation-lines/${line.id}`).set(auth(repToken)).send({ discountPercent: 55 });
      await request(app()).patch(`${API}/quotation-lines/${line.id}`).set(auth(repToken)).send({ discountPercent: 70 });

      const pending = await prisma.approvalRequest.count({ where: { quotationId: quotation.id, status: 'PENDING' } });
      expect(pending).toBeLessThanOrEqual(1);
    });
  });

  it('refuses to submit an empty quotation', async () => {
    const quotation = await createQuotation(repToken, goldCustomerId, []);
    const res = await submit(quotation.id);

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('EMPTY_QUOTATION');
  });

  it('refuses to confirm a quotation that is awaiting approval', async () => {
    const quotation = await createQuotation(repToken, goldCustomerId, [
      { productId: serviceId, quantity: 1, discountPercent: 30 },
    ]);
    await submit(quotation.id);

    const res = await request(app()).post(`${API}/quotations/${quotation.id}/confirm`).set(auth(repToken));

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('APPROVAL_REQUIRED');
  });
});
