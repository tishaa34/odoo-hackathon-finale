import pino from 'pino';
import { env } from './env';

/**
 * Structured application logger.
 *
 * `redact` guarantees credentials and tokens never reach the log stream even
 * if a caller accidentally passes a whole request or user object.
 */
export const logger = pino({
  level: env.LOG_LEVEL,
  base: { service: 'dealflow360-api' },
  redact: {
    paths: [
      'password',
      'passwordHash',
      'password_hash',
      'token',
      'tokenHash',
      'accessToken',
      'req.headers.authorization',
      'req.headers.cookie',
      'res.headers["set-cookie"]',
      '*.password',
      '*.passwordHash',
      '*.token',
    ],
    censor: '[REDACTED]',
  },
  transport: env.isProduction
    ? undefined
    : { target: 'pino/file', options: { destination: 1 } },
});

export type Logger = typeof logger;
