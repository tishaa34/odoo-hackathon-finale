import { PrismaClient } from '@prisma/client';
import { seedRbac, seedUsersAndTeams, DEMO_PASSWORD } from './seed/rbac.seed';

const prisma = new PrismaClient();

async function main() {
  console.log('Seeding DealFlow360...');

  console.log('  roles and permissions');
  await seedRbac(prisma);

  console.log('  sales teams and users');
  await seedUsersAndTeams(prisma);

  console.log(`\nSeed complete. Demo password for all seeded users: ${DEMO_PASSWORD}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
