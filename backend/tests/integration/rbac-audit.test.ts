import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { API, app, auth, createQuotation, CUSTOMERS, findCustomer, findProduct, login, prisma, SEED_EMAILS, SKUS } from '../setup/helpers';
import { ROLE_PERMISSIONS } from '../../src/common/utils/permissions';

describe('authentication and RBAC', () => {
  let repToken: string;
  let rep2Token: string;
  let managerToken: string;
  let adminToken: string;
  let opsToken: string;
  let goldCustomerId: string;
  let laptopId: string;

  beforeAll(async () => {
    [repToken, rep2Token, managerToken, adminToken, opsToken] = await Promise.all([
      login(SEED_EMAILS.rep),
      login(SEED_EMAILS.rep2),
      login(SEED_EMAILS.manager),
      login(SEED_EMAILS.admin),
      login(SEED_EMAILS.ops),
    ]);
    goldCustomerId = (await findCustomer(CUSTOMERS.gold)).id;
    laptopId = (await findProduct(SKUS.laptop)).id;
  });

  describe('authentication', () => {
    it('rejects a wrong password with the same error as an unknown account', async () => {
      const wrongPassword = await request(app())
        .post(`${API}/auth/login`)
        .send({ email: SEED_EMAILS.rep, password: 'NotTheRightOne1' });

      const unknownAccount = await request(app())
        .post(`${API}/auth/login`)
        .send({ email: 'nobody@dealflow360.test', password: 'NotTheRightOne1' });

      // Identical responses, so the endpoint cannot be used to enumerate users.
      expect(wrongPassword.status).toBe(401);
      expect(unknownAccount.status).toBe(401);
      expect(wrongPassword.body.error.code).toBe(unknownAccount.body.error.code);
      expect(wrongPassword.body.error.message).toBe(unknownAccount.body.error.message);
    });

    it('never returns a password hash', async () => {
      const res = await request(app()).post(`${API}/auth/login`).send({
        email: SEED_EMAILS.rep,
        password: 'DealFlow2026!',
      });

      const payload = JSON.stringify(res.body);
      expect(payload).not.toContain('passwordHash');
      expect(payload).not.toContain('password_hash');
      expect(payload).not.toContain('$2a$');
      expect(payload).not.toContain('$2b$');
    });

    it('stores passwords only as bcrypt hashes', async () => {
      const user = await prisma.user.findUniqueOrThrow({ where: { email: SEED_EMAILS.rep } });
      expect(user.passwordHash).toMatch(/^\$2[aby]\$/);
      expect(user.passwordHash).not.toContain('DealFlow2026!');
    });

    it('rejects requests with no token, a malformed token, or a forged token', async () => {
      const cases = [undefined, 'Bearer not-a-jwt', 'Bearer aaa.bbb.ccc', 'NotBearer xyz'];

      for (const header of cases) {
        const req = request(app()).get(`${API}/auth/me`);
        if (header) req.set('Authorization', header);
        const res = await req;
        expect(res.status).toBe(401);
      }
    });

    it('enforces the password policy on signup', async () => {
      for (const password of ['short', 'alllowercase123', 'ALLUPPERCASE123', 'NoDigitsAtAll']) {
        const res = await request(app())
          .post(`${API}/auth/signup`)
          .send({ name: 'Test User', email: `t${Date.now()}${Math.random()}@x.test`, password });

        expect(res.status).toBe(422);
      }
    });

    it('always creates a SALES_REP on signup, even if another role is requested', async () => {
      const email = `escalation-${Date.now()}@dealflow360.test`;
      const res = await request(app())
        .post(`${API}/auth/signup`)
        .send({ name: 'Escalation Attempt', email, password: 'ValidPass123', role: 'ADMIN', roleId: 'anything' });

      expect(res.status).toBe(201);
      expect(res.body.data.user.role).toBe('SALES_REP');

      const created = await prisma.user.findUniqueOrThrow({ where: { email }, include: { role: true } });
      expect(created.role.name).toBe('SALES_REP');
    });

    it('refuses a deactivated account immediately, without waiting for the token to expire', async () => {
      const email = `deactivated-${Date.now()}@dealflow360.test`;
      const signup = await request(app())
        .post(`${API}/auth/signup`)
        .send({ name: 'Soon Disabled', email, password: 'ValidPass123' });

      const token = signup.body.data.token.accessToken;
      expect((await request(app()).get(`${API}/auth/me`).set(auth(token))).status).toBe(200);

      await prisma.user.update({ where: { email }, data: { isActive: false } });

      // The token is still cryptographically valid, but the user is re-read
      // from the database on every request.
      expect((await request(app()).get(`${API}/auth/me`).set(auth(token))).status).toBe(401);
    });

    it('reports the caller’s effective permissions', async () => {
      const res = await request(app()).get(`${API}/auth/me`).set(auth(repToken));

      expect(res.status).toBe(200);
      expect(res.body.data.permissions).toEqual(expect.arrayContaining(['quotation:write', 'discount_governance:read']));
      expect(res.body.data.permissions).not.toContain('discount_governance:write');
    });
  });

  describe('role boundaries', () => {
    it('gives a CUSTOMER role no internal permissions at all', () => {
      expect(ROLE_PERMISSIONS.CUSTOMER).toEqual([]);
    });

    it('does not let a sales rep write governance or approval rules', async () => {
      const governance = await request(app())
        .post(`${API}/discount-tiers/category-ceilings`)
        .set(auth(repToken))
        .send({ categoryId: (await prisma.productCategory.findFirstOrThrow()).id, maxDiscountPercent: 99 });
      expect(governance.status).toBe(403);

      const rules = await request(app())
        .post(`${API}/approval-rules`)
        .set(auth(repToken))
        .send({ name: 'Rep rule', minRiskScore: 0, requiredLevel: 'NONE', chain: [] });
      expect(rules.status).toBe(403);
    });

    it('does not let a sales rep create or edit products', async () => {
      const res = await request(app())
        .post(`${API}/products`)
        .set(auth(repToken))
        .send({
          name: 'Unauthorised Product',
          sku: `X-${Date.now()}`,
          categoryId: (await prisma.productCategory.findFirstOrThrow()).id,
          basePrice: 10,
          costPrice: 5,
          taxRate: 5,
          productType: 'ONE_TIME',
        });

      expect(res.status).toBe(403);
    });

    it('does not let operations touch pricing', async () => {
      const res = await request(app())
        .post(`${API}/price-lists`)
        .set(auth(opsToken))
        .send({ name: 'Ops list', code: `OPS${Date.now()}`, currency: 'USD', validFrom: new Date().toISOString() });

      expect(res.status).toBe(403);
    });

    it('scopes a rep to their own quotations', async () => {
      const mine = await createQuotation(repToken, goldCustomerId, [{ productId: laptopId, quantity: 1 }]);

      // The owning rep can read it.
      expect((await request(app()).get(`${API}/quotations/${mine.id}`).set(auth(repToken))).status).toBe(200);

      // Another rep cannot.
      const other = await request(app()).get(`${API}/quotations/${mine.id}`).set(auth(rep2Token));
      expect(other.status).toBe(403);

      // A manager holds quotation:read_all, but this quotation is still a
      // DRAFT, and drafts are the rep's own unfinished work.
      expect((await request(app()).get(`${API}/quotations/${mine.id}`).set(auth(managerToken))).status).toBe(404);
    });

    it('hides drafts from every role except the rep who owns them and admin', async () => {
      const draft = await createQuotation(repToken, goldCustomerId, [{ productId: laptopId, quantity: 1 }]);

      // The author sees it, and so does admin.
      expect((await request(app()).get(`${API}/quotations/${draft.id}`).set(auth(repToken))).status).toBe(200);
      expect((await request(app()).get(`${API}/quotations/${draft.id}`).set(auth(adminToken))).status).toBe(200);

      // A manager and operations, both holding quotation:read_all, do not.
      // 404 rather than 403: the existence of the draft is not disclosed.
      expect((await request(app()).get(`${API}/quotations/${draft.id}`).set(auth(managerToken))).status).toBe(404);
      expect((await request(app()).get(`${API}/quotations/${draft.id}`).set(auth(opsToken))).status).toBe(404);

      // It is absent from the manager's list too, including when they filter
      // for drafts explicitly.
      const listed = await request(app()).get(`${API}/quotations?pageSize=200`).set(auth(managerToken));
      expect(listed.body.data.some((q: { id: string }) => q.id === draft.id)).toBe(false);

      const filtered = await request(app()).get(`${API}/quotations?status=DRAFT&pageSize=200`).set(auth(managerToken));
      expect(filtered.status).toBe(200);
      expect(filtered.body.data).toHaveLength(0);
    });

    it('makes a sales manager read-only on quotations', async () => {
      // The manager approves; the manager does not rewrite the terms they are
      // about to approve.
      const res = await request(app())
        .post(`${API}/quotations`)
        .set(auth(managerToken))
        .send({ customerId: goldCustomerId, currency: 'USD', lines: [{ productId: laptopId, quantity: 1 }] });

      expect(res.status).toBe(403);
      expect(res.body.error.details.missingPermissions).toContain('quotation:write');
    });

    it('prevents a rep from editing another rep’s quotation', async () => {
      const mine = await createQuotation(repToken, goldCustomerId, [{ productId: laptopId, quantity: 1 }]);

      const res = await request(app())
        .patch(`${API}/quotation-lines/${mine.lines[0].id}`)
        .set(auth(rep2Token))
        .send({ discountPercent: 50 });

      expect(res.status).toBe(403);
    });

    it('lets an admin do what a rep cannot', async () => {
      const res = await request(app())
        .post(`${API}/discount-tiers/category-ceilings`)
        .set(auth(adminToken))
        .send({ categoryId: (await prisma.productCategory.findFirstOrThrow({ where: { name: 'Hardware' } })).id, maxDiscountPercent: 15 });

      expect(res.status).toBe(201);
    });
  });
});

describe('audit trail', () => {
  let repToken: string;
  let managerToken: string;
  let financeToken: string;
  let goldCustomerId: string;
  let serviceId: string;

  beforeAll(async () => {
    [repToken, managerToken, financeToken] = await Promise.all([
      login(SEED_EMAILS.rep),
      login(SEED_EMAILS.manager),
      login(SEED_EMAILS.finance),
    ]);
    goldCustomerId = (await findCustomer(CUSTOMERS.gold)).id;
    serviceId = (await findProduct(SKUS.setupService)).id;
  });

  it('is append-only: updates and deletes are refused by the database', async () => {
    const entry = await prisma.auditLog.findFirstOrThrow();

    await expect(
      prisma.auditLog.update({ where: { id: entry.id }, data: { action: 'TAMPERED' } }),
    ).rejects.toThrow();

    await expect(prisma.auditLog.delete({ where: { id: entry.id } })).rejects.toThrow();

    // The record is untouched.
    const after = await prisma.auditLog.findUniqueOrThrow({ where: { id: entry.id } });
    expect(after.action).toBe(entry.action);
  });

  it('records the whole lifecycle of a deal, with reasons', async () => {
    const quotation = await createQuotation(repToken, goldCustomerId, [
      { productId: serviceId, quantity: 2, discountPercent: 35 },
    ]);

    await request(app()).post(`${API}/quotations/${quotation.id}/submit`).set(auth(repToken)).send({});

    const managerStep = await prisma.approvalRequest.findFirstOrThrow({
      where: { quotationId: quotation.id, status: 'PENDING' },
    });
    await request(app())
      .post(`${API}/approvals/${managerStep.id}/approve`)
      .set(auth(managerToken))
      .send({ reason: 'Approved for a strategic account.' });

    const financeStep = await prisma.approvalRequest.findFirstOrThrow({
      where: { quotationId: quotation.id, status: 'PENDING' },
    });
    await request(app())
      .post(`${API}/approvals/${financeStep.id}/approve`)
      .set(auth(financeToken))
      .send({ reason: 'Finance signed off.' });

    const trail = await prisma.auditLog.findMany({
      where: {
        OR: [
          { entityType: 'QUOTATION', entityId: quotation.id },
          { entityType: 'QUOTATION_LINE' },
          { entityType: 'APPROVAL_REQUEST', entityId: { in: [managerStep.id, financeStep.id] } },
        ],
      },
      orderBy: { createdAt: 'asc' },
    });

    const actions = trail.map((t) => t.action);
    expect(actions).toContain('CREATE');
    expect(actions).toContain('APPROVAL_REQUESTED');
    expect(actions).toContain('APPROVE');
    expect(actions).toContain('QUOTATION_APPROVED');

    const approval = trail.find((t) => t.action === 'APPROVE' && t.entityId === managerStep.id);
    expect(approval!.reason).toBe('Approved for a strategic account.');
    expect(approval!.userId).not.toBeNull();
  });

  it('records who changed a discount, and from what to what', async () => {
    const quotation = await createQuotation(repToken, goldCustomerId, [
      { productId: serviceId, quantity: 1, discountPercent: 5 },
    ]);

    await request(app())
      .patch(`${API}/quotation-lines/${quotation.lines[0].id}`)
      .set(auth(repToken))
      .send({ discountPercent: 22 });

    const entry = await prisma.auditLog.findFirstOrThrow({
      where: { entityType: 'QUOTATION_LINE', entityId: quotation.lines[0].id, action: 'DISCOUNT_CHANGE' },
      orderBy: { createdAt: 'desc' },
    });

    expect((entry.oldValues as { discountPercent: string }).discountPercent).toBe('5');
    expect((entry.newValues as { discountPercent: number }).discountPercent).toBe(22);
    expect(entry.userId).not.toBeNull();
  });

  it('records payments with the resulting invoice balance', async () => {
    const laptopId = (await findProduct(SKUS.laptop)).id;
    const quotation = await createQuotation(repToken, goldCustomerId, [{ productId: laptopId, quantity: 1 }]);
    await request(app()).post(`${API}/quotations/${quotation.id}/submit`).set(auth(repToken)).send({});
    const confirmed = await request(app()).post(`${API}/quotations/${quotation.id}/confirm`).set(auth(repToken));

    const invoiceId = confirmed.body.data.invoiceId;
    await request(app())
      .post(`${API}/invoices/${invoiceId}/payments`)
      .set(auth(financeToken))
      .send({ amount: 50, paymentMethod: 'BANK_TRANSFER', reference: 'AUDIT-1' });

    const entry = await prisma.auditLog.findFirstOrThrow({
      where: { entityType: 'PAYMENT', action: 'PAYMENT_RECORDED' },
      orderBy: { createdAt: 'desc' },
    });

    expect(entry.oldValues).not.toBeNull();
    expect(entry.newValues).not.toBeNull();
    expect((entry.newValues as { status: string }).status).toBe('PARTIALLY_PAID');
  });

  it('is readable only with audit:read', async () => {
    expect((await request(app()).get(`${API}/audit-logs`).set(auth(repToken))).status).toBe(403);
    expect((await request(app()).get(`${API}/audit-logs`).set(auth(managerToken))).status).toBe(200);
  });

  it('exposes no endpoint that can write or delete an audit entry', async () => {
    for (const method of ['post', 'patch', 'put', 'delete'] as const) {
      const res = await request(app())[method](`${API}/audit-logs`).set(auth(managerToken)).send({});
      expect(res.status).toBe(404);
    }
  });
});
