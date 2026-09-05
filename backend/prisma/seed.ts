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
