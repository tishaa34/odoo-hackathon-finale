import { ApprovalLevel, BillingInterval, PrismaClient, ProductType, RoleName } from '@prisma/client';
import { CONFIG_DEFAULTS } from '../../src/config/system-config.service';

/**
 * Catalog, governance and configuration seed.
 *
 * Values here are illustrative business configuration, not constants baked
 * into the code. Everything the engines read comes from these tables.
 */
export async function seedSystemConfig(prisma: PrismaClient) {
  for (const [key, { value, description }] of Object.entries(CONFIG_DEFAULTS)) {
    await prisma.systemConfig.upsert({
      where: { key },
      update: { description },
      create: { key, value, valueType: 'number', description },
    });
  }
}

export async function seedTiers(prisma: PrismaClient) {
  const tiers = [
    { name: 'Bronze', code: 'BRONZE', ceiling: 5, description: 'Entry tier. Discounts capped at 5%.' },
    { name: 'Silver', code: 'SILVER', ceiling: 10, description: 'Established customers. Discounts capped at 10%.' },
    { name: 'Gold', code: 'GOLD', ceiling: 15, description: 'Strategic accounts. Discounts capped at 15%.' },
  ];

  for (const t of tiers) {
    const tier = await prisma.customerTier.upsert({
      where: { code: t.code },
      update: { defaultDiscountCeiling: t.ceiling, description: t.description },
      create: { name: t.name, code: t.code, defaultDiscountCeiling: t.ceiling, description: t.description },
    });

    // The explicit governing ceiling row, which the engine reads.
    await prisma.tierDiscountCeiling.upsert({
      where: { customerTierId: tier.id },
      update: { maxDiscountPercent: t.ceiling },
      create: { customerTierId: tier.id, maxDiscountPercent: t.ceiling },
    });
  }
}

export async function seedCategories(prisma: PrismaClient) {
  /**
   * Category ceilings are deliberately NOT all equal to the tier ceilings.
   * Services is capped at 10%, which is stricter than the Gold tier's 15%, so
   * the effective-ceiling rule MIN(tier, category) is observable in the demo
   * data rather than only in tests.
   */
  const categories = [
    { name: 'Hardware', description: 'Physical goods shipped from a warehouse.', ceiling: 15 },
    { name: 'Services', description: 'Professional services. Thin margin, tightly governed.', ceiling: 10 },
    { name: 'Subscriptions', description: 'Recurring cloud and support subscriptions.', ceiling: 12 },
  ];

  for (const c of categories) {
    const category = await prisma.productCategory.upsert({
      where: { name: c.name },
      update: { description: c.description },
      create: { name: c.name, description: c.description },
    });

    await prisma.categoryDiscountCeiling.upsert({
      where: { categoryId: category.id },
      update: { maxDiscountPercent: c.ceiling },
      create: { categoryId: category.id, maxDiscountPercent: c.ceiling },
    });
  }
}

export async function seedApprovalRules(prisma: PrismaClient) {
  const roles = await prisma.role.findMany();
  const roleId = (name: RoleName) => roles.find((r) => r.name === name)!.id;

  /**
   * Risk bands. A score of exactly 0 means no line breached its ceiling, so
   * no approval is required. Anything above that routes to a manager, and a
   * high score additionally requires finance.
   */
  const rules: Array<{
    name: string;
    minRiskScore: number;
    maxRiskScore: number | null;
    requiredLevel: ApprovalLevel;
    priority: number;
    chain: Array<{ stepOrder: number; role: RoleName }>;
  }> = [
    {
      name: 'Within policy — no approval',
      minRiskScore: 0,
      maxRiskScore: 0,
      requiredLevel: ApprovalLevel.NONE,
      priority: 10,
      chain: [],
    },
    {
      name: 'Elevated risk — sales manager approval',
      minRiskScore: 0.01,
      maxRiskScore: 25,
      requiredLevel: ApprovalLevel.SALES_MANAGER,
      priority: 20,
      chain: [{ stepOrder: 1, role: RoleName.SALES_MANAGER }],
    },
    {
      name: 'High risk — sales manager then finance',
      minRiskScore: 25.01,
      maxRiskScore: null,
      requiredLevel: ApprovalLevel.FINANCE,
      priority: 30,
      chain: [
        { stepOrder: 1, role: RoleName.SALES_MANAGER },
        { stepOrder: 2, role: RoleName.FINANCE },
      ],
    },
  ];

  for (const r of rules) {
    const rule = await prisma.approvalRule.upsert({
      where: { name: r.name },
      update: {
        minRiskScore: r.minRiskScore,
        maxRiskScore: r.maxRiskScore,
        requiredLevel: r.requiredLevel,
        priority: r.priority,
        isActive: true,
      },
      create: {
        name: r.name,
        minRiskScore: r.minRiskScore,
        maxRiskScore: r.maxRiskScore,
        requiredLevel: r.requiredLevel,
        priority: r.priority,
      },
    });

    await prisma.approvalChainStep.deleteMany({ where: { approvalRuleId: rule.id } });
    for (const step of r.chain) {
      await prisma.approvalChainStep.create({
        data: { approvalRuleId: rule.id, stepOrder: step.stepOrder, roleId: roleId(step.role), isRequired: true },
      });
    }
  }
}

export async function seedProducts(prisma: PrismaClient) {
  const categories = await prisma.productCategory.findMany();
  const categoryId = (name: string) => categories.find((c) => c.name === name)!.id;

  const products = [
    { name: 'ProBook 14 Laptop', sku: 'HW-LAPTOP-001', category: 'Hardware', basePrice: 1200, costPrice: 880, taxRate: 8, unit: 'unit', productType: ProductType.ONE_TIME, isPromoted: false },
    { name: 'UltraWide 34" Monitor', sku: 'HW-MON-001', category: 'Hardware', basePrice: 640, costPrice: 430, taxRate: 8, unit: 'unit', productType: ProductType.ONE_TIME, isPromoted: true },
    { name: 'Edge Router X200', sku: 'HW-NET-001', category: 'Hardware', basePrice: 950, costPrice: 700, taxRate: 8, unit: 'unit', productType: ProductType.ONE_TIME, isPromoted: false },
    { name: 'Onboarding & Setup Service', sku: 'SV-SETUP-001', category: 'Services', basePrice: 500, costPrice: 380, taxRate: 5, unit: 'engagement', productType: ProductType.ONE_TIME, isPromoted: false },
    { name: 'Premium Support Service', sku: 'SV-SUPPORT-001', category: 'Services', basePrice: 300, costPrice: 200, taxRate: 5, unit: 'month', productType: ProductType.RECURRING, isPromoted: true },
    { name: 'Cloud Workspace Subscription', sku: 'SB-CLOUD-001', category: 'Subscriptions', basePrice: 45, costPrice: 22, taxRate: 5, unit: 'seat/month', productType: ProductType.RECURRING, isPromoted: true },
  ];

  for (const p of products) {
    await prisma.product.upsert({
      where: { sku: p.sku },
      update: {
        name: p.name,
        basePrice: p.basePrice,
        costPrice: p.costPrice,
        taxRate: p.taxRate,
        productType: p.productType,
        isPromoted: p.isPromoted,
        categoryId: categoryId(p.category),
      },
      create: {
        name: p.name,
        sku: p.sku,
        categoryId: categoryId(p.category),
        basePrice: p.basePrice,
        costPrice: p.costPrice,
        taxRate: p.taxRate,
        unit: p.unit,
        productType: p.productType,
        isPromoted: p.isPromoted,
        description: `${p.name} (${p.category}).`,
      },
    });
  }
}

export async function seedAttributesAndVariants(prisma: PrismaClient) {
  const attributes = [
    { name: 'Storage', code: 'STORAGE', values: ['256GB', '512GB', '1TB'] },
    { name: 'Pack Size', code: 'PACK', values: ['Single', 'Pack of 5', 'Pack of 10'] },
    { name: 'Colour', code: 'COLOUR', values: ['Graphite', 'Silver'] },
  ];

  for (const a of attributes) {
    const attribute = await prisma.productAttribute.upsert({
      where: { code: a.code },
      update: { name: a.name },
      create: { name: a.name, code: a.code },
    });
    for (const value of a.values) {
      await prisma.productAttributeValue.upsert({
        where: { attributeId_value: { attributeId: attribute.id, value } },
        update: {},
        create: { attributeId: attribute.id, value },
      });
    }
  }

  const values = await prisma.productAttributeValue.findMany({ include: { attribute: true } });
  const valueId = (code: string, value: string) =>
    values.find((v) => v.attribute.code === code && v.value === value)!.id;

  const laptop = await prisma.product.findUniqueOrThrow({ where: { sku: 'HW-LAPTOP-001' } });
  const monitor = await prisma.product.findUniqueOrThrow({ where: { sku: 'HW-MON-001' } });

  const variants = [
    { productId: laptop.id, sku: 'HW-LAPTOP-001-256', name: 'ProBook 14 — 256GB', priceAdjustment: 0, costPriceAdjustment: 0, values: [valueId('STORAGE', '256GB')] },
    { productId: laptop.id, sku: 'HW-LAPTOP-001-512', name: 'ProBook 14 — 512GB', priceAdjustment: 150, costPriceAdjustment: 95, values: [valueId('STORAGE', '512GB')] },
    { productId: laptop.id, sku: 'HW-LAPTOP-001-1TB', name: 'ProBook 14 — 1TB', priceAdjustment: 320, costPriceAdjustment: 210, values: [valueId('STORAGE', '1TB')] },
    { productId: monitor.id, sku: 'HW-MON-001-SINGLE', name: 'UltraWide 34" — Single', priceAdjustment: 0, costPriceAdjustment: 0, values: [valueId('PACK', 'Single')] },
    { productId: monitor.id, sku: 'HW-MON-001-PACK5', name: 'UltraWide 34" — Pack of 5', priceAdjustment: 2900, costPriceAdjustment: 1980, values: [valueId('PACK', 'Pack of 5')] },
  ];

  for (const v of variants) {
    const variant = await prisma.productVariant.upsert({
      where: { sku: v.sku },
      update: { name: v.name, priceAdjustment: v.priceAdjustment, costPriceAdjustment: v.costPriceAdjustment },
      create: {
        productId: v.productId,
        sku: v.sku,
        name: v.name,
        priceAdjustment: v.priceAdjustment,
        costPriceAdjustment: v.costPriceAdjustment,
      },
    });

    for (const attributeValueId of v.values) {
      await prisma.productVariantValue.upsert({
        where: { variantId_attributeValueId: { variantId: variant.id, attributeValueId } },
        update: {},
        create: { variantId: variant.id, attributeValueId },
      });
    }
  }
}

export async function seedPriceLists(prisma: PrismaClient) {
  const tiers = await prisma.customerTier.findMany();
  const tierId = (code: string) => tiers.find((t) => t.code === code)!.id;
  const validFrom = new Date('2026-01-01T00:00:00Z');

  const lists = [
    { name: 'Default List Price', code: 'DEFAULT', customerTierId: null },
    { name: 'Bronze Price List', code: 'BRONZE', customerTierId: tierId('BRONZE') },
    { name: 'Silver Price List', code: 'SILVER', customerTierId: tierId('SILVER') },
    { name: 'Gold Price List', code: 'GOLD', customerTierId: tierId('GOLD') },
  ];

  for (const l of lists) {
    await prisma.priceList.upsert({
      where: { code: l.code },
      update: { name: l.name, customerTierId: l.customerTierId, isActive: true },
      create: { name: l.name, code: l.code, customerTierId: l.customerTierId, currency: 'USD', validFrom },
    });
  }

  const products = await prisma.product.findMany();
  const priceLists = await prisma.priceList.findMany();
  const listId = (code: string) => priceLists.find((p) => p.code === code)!.id;

  /**
   * Tier price lists carry genuinely different prices, so the resolution
   * order is visible in the demo: a Gold customer gets the Gold price, and a
   * customer whose tier has no entry falls back to the default list.
   */
  const tierMultiplier: Record<string, number> = { DEFAULT: 1, BRONZE: 0.98, SILVER: 0.95, GOLD: 0.92 };

  for (const code of Object.keys(tierMultiplier)) {
    for (const product of products) {
      const price = Math.round(Number(product.basePrice) * tierMultiplier[code]! * 100) / 100;
      const existing = await prisma.priceListItem.findFirst({
        where: { priceListId: listId(code), productId: product.id, minimumQuantity: 1 },
      });
      if (existing) {
        await prisma.priceListItem.update({ where: { id: existing.id }, data: { price } });
      } else {
        await prisma.priceListItem.create({
          data: { priceListId: listId(code), productId: product.id, price, minimumQuantity: 1 },
        });
      }
    }
  }

  // A quantity break on the Gold list: 10 or more laptops attract a lower unit
  // price, which exercises the deepest-applicable-break rule.
  const laptop = products.find((p) => p.sku === 'HW-LAPTOP-001')!;
  const breakExists = await prisma.priceListItem.findFirst({
    where: { priceListId: listId('GOLD'), productId: laptop.id, minimumQuantity: 10 },
  });
  if (!breakExists) {
    await prisma.priceListItem.create({
      data: { priceListId: listId('GOLD'), productId: laptop.id, price: 1020, minimumQuantity: 10 },
    });
  }
}

export async function seedSubscriptionPlans(prisma: PrismaClient) {
  const plans = [
    { name: 'Monthly', code: 'MONTHLY', billingInterval: BillingInterval.MONTH, billingIntervalCount: 1, price: 0 },
    { name: 'Quarterly', code: 'QUARTERLY', billingInterval: BillingInterval.QUARTER, billingIntervalCount: 1, price: 0 },
    { name: 'Yearly', code: 'YEARLY', billingInterval: BillingInterval.YEAR, billingIntervalCount: 1, price: 0 },
  ];

  for (const p of plans) {
    await prisma.subscriptionPlan.upsert({
      where: { code: p.code },
      update: { name: p.name, billingInterval: p.billingInterval, billingIntervalCount: p.billingIntervalCount },
      create: {
        name: p.name,
        code: p.code,
        billingInterval: p.billingInterval,
        billingIntervalCount: p.billingIntervalCount,
        // Plan price is 0 because the recurring charge is driven by the
        // quotation's resolved product price, not a flat plan fee.
        price: p.price,
        currency: 'USD',
        prorationEnabled: true,
        partialRefundEnabled: true,
      },
    });
  }

  const recurring = await prisma.product.findMany({ where: { productType: { in: [ProductType.RECURRING, ProductType.HYBRID] } } });
  const allPlans = await prisma.subscriptionPlan.findMany();

  for (const product of recurring) {
    for (const plan of allPlans) {
      await prisma.productSubscriptionPlan.upsert({
        where: { productId_subscriptionPlanId: { productId: product.id, subscriptionPlanId: plan.id } },
        update: {},
        create: { productId: product.id, subscriptionPlanId: plan.id },
      });
    }
  }
}

export async function seedCustomers(prisma: PrismaClient) {
  const tiers = await prisma.customerTier.findMany();
  const tierId = (code: string) => tiers.find((t) => t.code === code)!.id;
  const rep = await prisma.user.findUniqueOrThrow({ where: { email: 'rep@dealflow360.test' } });
  const rep2 = await prisma.user.findUniqueOrThrow({ where: { email: 'rep2@dealflow360.test' } });

  const customers = [
    { name: 'Acme Corporation', email: 'procurement@acme.test', companyName: 'Acme Corporation', tier: 'GOLD', rep: rep.id },
    { name: 'Beta Industries', email: 'buying@beta-industries.test', companyName: 'Beta Industries Ltd', tier: 'SILVER', rep: rep.id },
    { name: 'Cirrus Logistics', email: 'ops@cirrus-logistics.test', companyName: 'Cirrus Logistics GmbH', tier: 'BRONZE', rep: rep2.id },
    { name: 'Delta Health', email: 'finance@delta-health.test', companyName: 'Delta Health Group', tier: 'GOLD', rep: rep2.id },
  ];

  for (const c of customers) {
    await prisma.customer.upsert({
      where: { email: c.email },
      update: { customerTierId: tierId(c.tier), assignedSalesRepId: c.rep },
      create: {
        name: c.name,
        email: c.email,
        companyName: c.companyName,
        customerTierId: tierId(c.tier),
        assignedSalesRepId: c.rep,
        billingAddress: '1 Commerce Way, Springfield',
        shippingAddress: '1 Commerce Way, Springfield',
        phone: '+1-555-0100',
      },
    });
  }
}

/**
 * Upsell / cross-sell affinity rules and promotions.
 *
 * Minimum margin thresholds are set deliberately: the setup service is a
 * thin-margin item, so it carries a low threshold, while hardware upsells
 * require a healthier margin before they will ever be suggested.
 */
export async function seedUpsellRules(prisma: PrismaClient) {
  const products = await prisma.product.findMany();
  const pid = (sku: string) => products.find((p) => p.sku === sku)!.id;

  const rules = [
    // Buying a laptop invites a monitor and a support subscription.
    { source: 'HW-LAPTOP-001', suggested: 'HW-MON-001', ruleType: 'CROSS_SELL' as const, score: 82, minMargin: 20 },
    { source: 'HW-LAPTOP-001', suggested: 'SB-CLOUD-001', ruleType: 'CROSS_SELL' as const, score: 74, minMargin: 30 },
    { source: 'HW-LAPTOP-001', suggested: 'SV-SETUP-001', ruleType: 'CROSS_SELL' as const, score: 61, minMargin: 10 },
    // Networking hardware pairs with professional services.
    { source: 'HW-NET-001', suggested: 'SV-SETUP-001', ruleType: 'CROSS_SELL' as const, score: 78, minMargin: 10 },
    { source: 'HW-NET-001', suggested: 'SV-SUPPORT-001', ruleType: 'UPSELL' as const, score: 66, minMargin: 25 },
    // Monitors pull through more monitors and support.
    { source: 'HW-MON-001', suggested: 'SV-SUPPORT-001', ruleType: 'CROSS_SELL' as const, score: 55, minMargin: 25 },
    // Cloud subscription upsells to premium support.
    { source: 'SB-CLOUD-001', suggested: 'SV-SUPPORT-001', ruleType: 'UPSELL' as const, score: 71, minMargin: 25 },
  ];

  for (const r of rules) {
    await prisma.upsellCrossSellRule.upsert({
      where: {
        sourceProductId_suggestedProductId_ruleType: {
          sourceProductId: pid(r.source),
          suggestedProductId: pid(r.suggested),
          ruleType: r.ruleType,
        },
      },
      update: { score: r.score, minimumMarginPercent: r.minMargin, isActive: true },
      create: {
        sourceProductId: pid(r.source),
        suggestedProductId: pid(r.suggested),
        ruleType: r.ruleType,
        score: r.score,
        minimumMarginPercent: r.minMargin,
      },
    });
  }

  const promotions = [
    { sku: 'HW-MON-001', name: 'Display Refresh Campaign', tag: 'Q3-DISPLAY', priority: 8 },
    { sku: 'SB-CLOUD-001', name: 'Cloud Seat Expansion', tag: 'CLOUD-GROWTH', priority: 10 },
    { sku: 'SV-SUPPORT-001', name: 'Support Attach Drive', tag: 'ATTACH', priority: 6 },
  ];

  for (const p of promotions) {
    const existing = await prisma.promotion.findFirst({ where: { productId: pid(p.sku), name: p.name } });
    const data = {
      productId: pid(p.sku),
      name: p.name,
      description: `${p.name} — prioritised in upsell and cross-sell suggestions.`,
      promotionTag: p.tag,
      priority: p.priority,
      validFrom: new Date('2026-01-01T00:00:00Z'),
      validTo: new Date('2027-12-31T00:00:00Z'),
      isActive: true,
    };
    if (existing) await prisma.promotion.update({ where: { id: existing.id }, data });
    else await prisma.promotion.create({ data });
  }
}
