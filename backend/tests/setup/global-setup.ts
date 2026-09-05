import { execSync } from 'node:child_process';
import { PrismaClient } from '@prisma/client';
import 'dotenv/config';

/**
 * Tests run against a dedicated Postgres SCHEMA (dealflow_test) inside the
 * development database, never the application schema. A separate schema needs
 * no extra provisioning and still cannot touch development data.
 *
 * The schema is dropped and rebuilt from migrations once per run so every
 * suite starts from an identical, known fixture set. Only this test-owned
 * schema is ever dropped; `prisma migrate deploy` is then used to build it,
 * which applies migrations without touching anything else.
 */
const TEST_SCHEMA = 'dealflow_test';

function testDatabaseUrl(): string {
  const base = process.env.DATABASE_URL;
  if (!base) throw new Error('DATABASE_URL must be set to run the test suite.');

  const url = new URL(base);
  url.searchParams.set('schema', TEST_SCHEMA);
  return url.toString();
}

export default async function globalSetup() {
  const databaseUrl = testDatabaseUrl();
  process.env.DATABASE_URL = databaseUrl;

  // Recreate the test schema through a direct connection, so the destructive
  // step is scoped to the schema this suite owns.
  const admin = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
  try {
    await admin.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${TEST_SCHEMA}" CASCADE`);
    await admin.$executeRawUnsafe(`CREATE SCHEMA "${TEST_SCHEMA}"`);
  } finally {
    await admin.$disconnect();
  }

  const env = { ...process.env, DATABASE_URL: databaseUrl, NODE_ENV: 'test' };

  execSync('npx prisma migrate deploy', { env, stdio: 'pipe' });
  execSync('npx tsx prisma/seed.ts', { env, stdio: 'pipe' });

  // Vitest workers are separate processes; point them at the same schema.
  return () => {
    process.env.DATABASE_URL = databaseUrl;
  };
}
