import 'dotenv/config';
import { z } from 'zod';

/**
 * Environment validation. The process refuses to start with an invalid or
 * incomplete configuration rather than failing later at request time.
 */
const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),

  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  JWT_EXPIRES_IN: z.string().default('8h'),
  BCRYPT_ROUNDS: z.coerce.number().int().min(10).max(15).default(12),

  PORTAL_TOKEN_TTL_MINUTES: z.coerce.number().int().positive().default(60),

  AUTH_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(15 * 60 * 1000),
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(10),

  CORS_ORIGINS: z.string().default('http://localhost:3000,http://localhost:5173'),

  /**
   * Foreign exchange. Frankfurter serves European Central Bank reference rates
   * and needs no API key, which keeps a working default in the box. Point this
   * at any endpoint that answers ?base=&symbols= with { date, rates }.
   */
  EXCHANGE_RATE_API_URL: z.string().url().default('https://api.frankfurter.dev/v1/latest'),
  /**
   * How long a fetched rate is served before a refresh is attempted. The ECB
   * publishes once per working day, so refetching more often than hourly buys
   * nothing and only adds a dependency on someone else's uptime.
   */
  EXCHANGE_RATE_TTL_MINUTES: z.coerce.number().int().positive().default(360),
  /** A slow provider must not hold a dashboard request open. */
  EXCHANGE_RATE_TIMEOUT_MS: z.coerce.number().int().positive().default(6000),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
  console.error(`Invalid environment configuration:\n${issues}`);
  process.exit(1);
}

export const env = {
  ...parsed.data,
  corsOrigins: parsed.data.CORS_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean),
  isProduction: parsed.data.NODE_ENV === 'production',
  isTest: parsed.data.NODE_ENV === 'test',
};

export type Env = typeof env;
