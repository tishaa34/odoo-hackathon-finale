import { PrismaClient } from '@prisma/client';
import { seedRbac, seedUsersAndTeams, DEMO_PASSWORD } from './seed/rbac.seed';
import {
  seedApprovalRules,
  seedAttributesAndVariants,
  seedCategories,
  seedCustomers,
  seedPriceLists,
  seedProducts,
  seedSubscriptionPlans,
  seedSystemConfig,
  seedUpsellRules,
  seedTiers,
} from './seed/catalog.seed';
import { seedWarehousesAndInventory } from './seed/inventory.seed';
import { refreshAllOpenDeals } from '../src/modules/deal-health/deal-health.service';
import { scanAllOpenQuotations } from '../src/modules/anomaly-detection/anomaly.service';

const prisma = new PrismaClient();

async function main() {
  console.log('Seeding DealFlow360...');

  const steps: Array<[string, () => Promise<unknown>]> = [
    ['system configuration', () => seedSystemConfig(prisma)],
    ['roles and permissions', () => seedRbac(prisma)],
    ['sales teams and users', () => seedUsersAndTeams(prisma)],
    ['customer tiers and ceilings', () => seedTiers(prisma)],
    ['product categories and ceilings', () => seedCategories(prisma)],
    ['approval rules', () => seedApprovalRules(prisma)],
    ['products', () => seedProducts(prisma)],
    ['attributes and variants', () => seedAttributesAndVariants(prisma)],
    ['price lists', () => seedPriceLists(prisma)],
    ['subscription plans', () => seedSubscriptionPlans(prisma)],
    ['customers', () => seedCustomers(prisma)],
    ['warehouses and inventory', () => seedWarehousesAndInventory(prisma)],
    ['upsell rules and promotions', () => seedUpsellRules(prisma)],
    // Insight is derived from whatever pipeline exists, so it runs last and is
    // safe on an empty database: both calls simply do nothing when there are
    // no quotations yet.
    ['deal health', () => refreshAllOpenDeals()],
    // No actor: the seed is the system, not a user. The audit trail records
    // these alerts as system-detected rather than attributing them to someone.
    ['anomaly detection', () => scanAllOpenQuotations(null, null)],
  ];

  for (const [label, run] of steps) {
    process.stdout.write(`  ${label}... `);
    await run();
    console.log('done');
  }

  console.log(`\nSeed complete. Demo password for all seeded users: ${DEMO_PASSWORD}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
