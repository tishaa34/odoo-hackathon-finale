import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { API, app, auth, login, prisma, SEED_EMAILS } from '../setup/helpers';
import { resolveEffectiveCeiling } from '../../src/modules/discount-governance/discount-governance.service';

/**
 * The effective ceiling is the rule the whole approval pipeline rests on, so
 * it is tested both as a service (the calculation) and through the API (who
 * is allowed to change it).
 */
describe('discount governance', () => {
  let goldTierId: string;
  let bronzeTierId: string;
  let hardwareId: string;
  let servicesId: string;
  let subscriptionsId: string;

  beforeAll(async () => {
    goldTierId = (await prisma.customerTier.findUniqueOrThrow({ where: { code: 'GOLD' } })).id;
    bronzeTierId = (await prisma.customerTier.findUniqueOrThrow({ where: { code: 'BRONZE' } })).id;
    hardwareId = (await prisma.productCategory.findUniqueOrThrow({ where: { name: 'Hardware' } })).id;
    servicesId = (await prisma.productCategory.findUniqueOrThrow({ where: { name: 'Services' } })).id;
    subscriptionsId = (await prisma.productCategory.findUniqueOrThrow({ where: { name: 'Subscriptions' } })).id;
  });

  it('uses the tier ceiling when the category is equal or looser', () => {
    // Gold 15, Hardware 15 -> 15, governed by the tier.
    return resolveEffectiveCeiling(goldTierId, hardwareId).then((result) => {
      expect(result.tierCeiling.toFixed(2)).toBe('15.00');
      expect(result.categoryCeiling!.toFixed(2)).toBe('15.00');
      expect(result.effectiveCeiling.toFixed(2)).toBe('15.00');
      expect(result.governedBy).toBe('CUSTOMER_TIER');
    });
  });

  it('uses the CATEGORY ceiling when it is stricter than the tier', async () => {
    // This is the case the requirement calls out: a Gold customer (15%) buying
    // Services (10%) is governed by 10%, not 15%.
    const result = await resolveEffectiveCeiling(goldTierId, servicesId);

    expect(result.tierCeiling.toFixed(2)).toBe('15.00');
    expect(result.categoryCeiling!.toFixed(2)).toBe('10.00');
    expect(result.effectiveCeiling.toFixed(2)).toBe('10.00');
    expect(result.governedBy).toBe('PRODUCT_CATEGORY');
  });

  it('uses the TIER ceiling when it is stricter than the category', async () => {
    // Bronze 5, Subscriptions 12 -> 5. A generous category cannot loosen a
    // restrictive tier.
    const result = await resolveEffectiveCeiling(bronzeTierId, subscriptionsId);

    expect(result.effectiveCeiling.toFixed(2)).toBe('5.00');
    expect(result.governedBy).toBe('CUSTOMER_TIER');
  });

  it('always resolves to the stricter of the two', async () => {
    const pairs = [
      [goldTierId, hardwareId],
      [goldTierId, servicesId],
      [bronzeTierId, subscriptionsId],
      [bronzeTierId, hardwareId],
    ] as const;

    for (const [tier, category] of pairs) {
      const r = await resolveEffectiveCeiling(tier, category);
      const expected = r.categoryCeiling && r.categoryCeiling.lessThan(r.tierCeiling) ? r.categoryCeiling : r.tierCeiling;
      expect(r.effectiveCeiling.toFixed(2)).toBe(expected.toFixed(2));
    }
  });

  it('falls back to the tier alone when a category has no ceiling configured', async () => {
    const category = await prisma.productCategory.create({
      data: { name: `Ungoverned ${Date.now()}`, description: 'No category ceiling configured.' },
    });

    const result = await resolveEffectiveCeiling(goldTierId, category.id);
    expect(result.categoryCeiling).toBeNull();
    expect(result.effectiveCeiling.toFixed(2)).toBe('15.00');
    expect(result.governedBy).toBe('CUSTOMER_TIER');
  });

  describe('who may change governance', () => {
    it('lets a sales rep READ the ceilings that govern them', async () => {
      const token = await login(SEED_EMAILS.rep);
      const res = await request(app()).get(`${API}/discount-tiers`).set(auth(token));

      expect(res.status).toBe(200);
      expect(Array.isArray(res.body.data)).toBe(true);
    });

    it('refuses to let a sales rep RAISE their own ceiling', async () => {
      const token = await login(SEED_EMAILS.rep);
      const res = await request(app())
        .post(`${API}/discount-tiers`)
        .set(auth(token))
        .send({ customerTierId: goldTierId, maxDiscountPercent: 90 });

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
      expect(res.body.error.details.missingPermissions).toContain('discount_governance:write');
    });

    it('allows a sales manager to change a ceiling and records it in the audit trail', async () => {
      const token = await login(SEED_EMAILS.manager);
      const res = await request(app())
        .post(`${API}/discount-tiers/category-ceilings`)
        .set(auth(token))
        .send({ categoryId: subscriptionsId, maxDiscountPercent: 11 });

      expect(res.status).toBe(201);

      const audit = await prisma.auditLog.findFirst({
        where: { entityType: 'CATEGORY_DISCOUNT_CEILING', entityId: res.body.data.id },
        orderBy: { createdAt: 'desc' },
      });
      expect(audit).not.toBeNull();
      expect(audit!.reason).toMatch(/governance/i);

      // Restore the seeded value so later suites see the documented data.
      await request(app())
        .post(`${API}/discount-tiers/category-ceilings`)
        .set(auth(token))
        .send({ categoryId: subscriptionsId, maxDiscountPercent: 12 });
    });

    it.each([100, 150])('rejects a ceiling of %s percent', async (maxDiscountPercent) => {
      // A discount ceiling is two digits: 99 is the highest it may reach.
      const token = await login(SEED_EMAILS.admin);
      const res = await request(app())
        .post(`${API}/discount-tiers`)
        .set(auth(token))
        .send({ customerTierId: goldTierId, maxDiscountPercent });

      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('accepts a ceiling at the 99 percent cap', async () => {
      const token = await login(SEED_EMAILS.admin);
      const res = await request(app())
        .post(`${API}/discount-tiers`)
        .set(auth(token))
        .send({ customerTierId: goldTierId, maxDiscountPercent: 99 });

      expect(res.status, res.text).toBe(201);

      // Restore the seeded ceiling so later suites see the documented data.
      await request(app())
        .post(`${API}/discount-tiers`)
        .set(auth(token))
        .send({ customerTierId: goldTierId, maxDiscountPercent: 15 });
    });

    it('rejects a negative ceiling', async () => {
      const token = await login(SEED_EMAILS.admin);
      const res = await request(app())
        .post(`${API}/discount-tiers`)
        .set(auth(token))
        .send({ customerTierId: goldTierId, maxDiscountPercent: -5 });

      expect(res.status).toBe(422);
    });

    it('refuses a ceiling above 100 at the DATABASE level even if validation is bypassed', async () => {
      // Proves the constraint exists, not just the Zod schema.
      await expect(
        prisma.tierDiscountCeiling.updateMany({
          where: { customerTierId: goldTierId },
          data: { maxDiscountPercent: 250 },
        }),
      ).rejects.toThrow();
    });
  });
});
