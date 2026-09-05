import { PrismaClient, Prisma } from '@prisma/client';
import { env } from '../config/env';
import { logger } from '../config/logger';

export const prisma = new PrismaClient({
  log: env.isProduction
    ? [{ emit: 'event', level: 'error' }]
    : [{ emit: 'event', level: 'error' }, { emit: 'event', level: 'warn' }],
});

prisma.$on('error' as never, (e: Prisma.LogEvent) => logger.error({ prisma: e }, 'prisma error'));
prisma.$on('warn' as never, (e: Prisma.LogEvent) => logger.warn({ prisma: e }, 'prisma warning'));

/**
 * Transaction client type. Services accept this so that any operation can be
 * composed into a larger transaction by its caller.
 */
export type TxClient = Prisma.TransactionClient | PrismaClient;

export { Prisma };
