import 'dotenv/config';

// The worker process must target the test schema before Prisma connects.
if (!process.env.DATABASE_URL?.includes('schema=dealflow_test')) {
  const url = new URL(process.env.DATABASE_URL!);
  url.searchParams.set('schema', 'dealflow_test');
  process.env.DATABASE_URL = url.toString();
}

import request from 'supertest';
import type { Express } from 'express';
import { createApp } from '../../src/app';
import { prisma } from '../../src/database/prisma';
import { DEMO_PASSWORD } from '../../prisma/seed/rbac.seed';

export { prisma };

let cachedApp: Express | null = null;

export function app(): Express {
  cachedApp ??= createApp();
  return cachedApp;
}

export const API = '/api/v1';

export const SEED_EMAILS = {
  admin: 'admin@dealflow360.test',
  manager: 'manager@dealflow360.test',
  rep: 'rep@dealflow360.test',
  rep2: 'rep2@dealflow360.test',
  finance: 'finance@dealflow360.test',
  ops: 'ops@dealflow360.test',
} as const;

/** Signs in a seeded user and returns their bearer token. */
export async function login(email: string, password: string = DEMO_PASSWORD): Promise<string> {
  const res = await request(app()).post(`${API}/auth/login`).send({ email, password });
  if (res.status !== 200) {
    throw new Error(`Login failed for ${email}: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body.data.token.accessToken;
}

export function auth(token: string) {
  return { Authorization: `Bearer ${token}` } as const;
}

/** Convenience lookups against the seeded fixture data. */
export async function findProduct(sku: string) {
  return prisma.product.findUniqueOrThrow({ where: { sku } });
}

export async function findCustomer(email: string) {
  return prisma.customer.findUniqueOrThrow({ where: { email }, include: { customerTier: true } });
}

export async function findWarehouse(code: string) {
  return prisma.warehouse.findUniqueOrThrow({ where: { code } });
}

export const CUSTOMERS = {
  gold: 'procurement@acme.test',
  silver: 'buying@beta-industries.test',
  bronze: 'ops@cirrus-logistics.test',
} as const;

export const SKUS = {
  laptop: 'HW-LAPTOP-001',
  monitor: 'HW-MON-001',
  router: 'HW-NET-001',
  setupService: 'SV-SETUP-001',
  supportService: 'SV-SUPPORT-001',
  cloud: 'SB-CLOUD-001',
} as const;

/**
 * Creates a quotation directly through the API, which is how the application
 * itself creates them — tests exercise the real path, not a shortcut.
 */
export async function createQuotation(
  token: string,
  customerId: string,
  lines: Array<{ productId: string; quantity: number; discountPercent?: number }>,
) {
  const res = await request(app())
    .post(`${API}/quotations`)
    .set(auth(token))
    .send({ customerId, currency: 'USD', lines });

  if (res.status !== 201) {
    throw new Error(`Quotation creation failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body.data;
}

/** Restores a warehouse's stock so inventory tests do not leak into each other. */
export async function setStock(warehouseCode: string, sku: string, quantityOnHand: number) {
  const warehouse = await findWarehouse(warehouseCode);
  const product = await findProduct(sku);

  const existing = await prisma.inventoryStock.findFirst({
    where: { warehouseId: warehouse.id, productId: product.id, productVariantId: null },
  });

  if (existing) {
    await prisma.inventoryStock.update({
      where: { id: existing.id },
      data: { quantityOnHand, quantityReserved: 0 },
    });
    return existing.id;
  }

  const created = await prisma.inventoryStock.create({
    data: { warehouseId: warehouse.id, productId: product.id, quantityOnHand },
  });
  return created.id;
}
