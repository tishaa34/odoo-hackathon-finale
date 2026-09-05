import { PrismaClient, RoleName } from '@prisma/client';
import { ROLE_PERMISSIONS, ALL_PERMISSIONS } from '../../src/common/utils/permissions';
import { hashPassword } from '../../src/common/utils/password';

const ROLE_DESCRIPTIONS: Record<RoleName, string> = {
  ADMIN: 'Full administrative access to configuration and all business data.',
  SALES_MANAGER: 'Owns a sales team, configures discount governance and approves at manager level.',
  SALES_REP: 'Builds quotations and manages assigned customers. Cannot alter discount governance.',
  FINANCE: 'Finance-level approvals, billing runs, invoicing and payments.',
  OPERATIONS: 'Warehouse, inventory and fulfillment operations.',
  CUSTOMER: 'Portal-only identity. Holds no internal permissions.',
};

export async function seedRbac(prisma: PrismaClient) {
  // Permissions
  for (const name of ALL_PERMISSIONS) {
    await prisma.permission.upsert({
      where: { name },
      update: {},
      create: { name, description: `Grants ${name.replace(':', ' ')}.` },
    });
  }

  // Roles
  for (const name of Object.values(RoleName)) {
    await prisma.role.upsert({
      where: { name },
      update: { description: ROLE_DESCRIPTIONS[name] },
      create: { name, description: ROLE_DESCRIPTIONS[name] },
    });
  }

  // Role → permission grants
  const permissions = await prisma.permission.findMany();
  const permissionByName = new Map(permissions.map((p) => [p.name, p.id]));

  for (const [roleName, granted] of Object.entries(ROLE_PERMISSIONS)) {
    const role = await prisma.role.findUnique({ where: { name: roleName as RoleName } });
    if (!role) continue;

    await prisma.rolePermission.deleteMany({ where: { roleId: role.id } });
    if (granted.length === 0) continue;

    await prisma.rolePermission.createMany({
      data: granted.map((p) => ({ roleId: role.id, permissionId: permissionByName.get(p)! })),
      skipDuplicates: true,
    });
  }

  return { roles: await prisma.role.findMany() };
}

export interface SeedUser {
  name: string;
  email: string;
  role: RoleName;
  team?: string;
}

/**
 * Demo users. The shared password is development-only and is documented in the
 * README so the demo flow is reproducible.
 */
export const DEMO_PASSWORD = 'DealFlow2026!';

export const SEED_USERS: SeedUser[] = [
  { name: 'Avery Stone', email: 'admin@dealflow360.test', role: RoleName.ADMIN },
  { name: 'Morgan Reed', email: 'manager@dealflow360.test', role: RoleName.SALES_MANAGER, team: 'Enterprise Sales' },
  { name: 'Priya Nair', email: 'rep@dealflow360.test', role: RoleName.SALES_REP, team: 'Enterprise Sales' },
  { name: 'Jordan Blake', email: 'rep2@dealflow360.test', role: RoleName.SALES_REP, team: 'Mid-Market Sales' },
  { name: 'Sam Okafor', email: 'finance@dealflow360.test', role: RoleName.FINANCE },
  { name: 'Riley Chen', email: 'ops@dealflow360.test', role: RoleName.OPERATIONS },
];

export async function seedUsersAndTeams(prisma: PrismaClient) {
  const roles = await prisma.role.findMany();
  const roleByName = new Map(roles.map((r) => [r.name, r.id]));
  const passwordHash = await hashPassword(DEMO_PASSWORD);

  // Teams are created first without a manager, then linked once users exist.
  for (const name of ['Enterprise Sales', 'Mid-Market Sales']) {
    await prisma.salesTeam.upsert({
      where: { name },
      update: {},
      create: { name, description: `${name} team.` },
    });
  }

  const teams = await prisma.salesTeam.findMany();
  const teamByName = new Map(teams.map((t) => [t.name, t.id]));

  for (const u of SEED_USERS) {
    await prisma.user.upsert({
      where: { email: u.email },
      update: { name: u.name, roleId: roleByName.get(u.role)!, salesTeamId: u.team ? teamByName.get(u.team)! : null },
      create: {
        name: u.name,
        email: u.email,
        passwordHash,
        roleId: roleByName.get(u.role)!,
        salesTeamId: u.team ? teamByName.get(u.team)! : null,
      },
    });
  }

  const manager = await prisma.user.findUnique({ where: { email: 'manager@dealflow360.test' } });
  await prisma.salesTeam.update({
    where: { name: 'Enterprise Sales' },
    data: { managerId: manager!.id },
  });
  await prisma.salesTeam.update({
    where: { name: 'Mid-Market Sales' },
    data: { managerId: manager!.id },
  });

  return { manager };
}
