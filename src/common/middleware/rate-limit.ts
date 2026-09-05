import rateLimit from 'express-rate-limit';
import { env } from '../../config/env';
import { ErrorCode } from '../errors/app-error';

/**
 * Rate limiting for credential-accepting endpoints, to blunt brute force and
 * credential stuffing. Disabled under NODE_ENV=test so the suite is not
 * throttled by its own fixtures.
 */
export const authRateLimiter = rateLimit({
  windowMs: env.AUTH_RATE_LIMIT_WINDOW_MS,
  max: env.AUTH_RATE_LIMIT_MAX,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => env.isTest,
  message: {
    success: false,
    error: {
      code: ErrorCode.RATE_LIMITED,
      message: 'Too many attempts. Please try again later.',
      details: {},
    },
  },
});
