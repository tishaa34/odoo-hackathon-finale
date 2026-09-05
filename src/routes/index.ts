import type { Express } from 'express';
import { authRouter } from '../modules/auth/auth.controller';
import { auditRouter } from '../modules/audit/audit.controller';

/**
 * Route registry.
 *
 * Internal (staff) routes live under /api/v1 and require an internal token.
 * Customer routes live under /api/v1/portal and require a portal token; they
 * are registered by the portal module and share no middleware with the
 * internal surface.
 */
export function registerRoutes(app: Express) {
  const base = '/api/v1';

  app.use(`${base}/auth`, authRouter);
  app.use(`${base}/audit-logs`, auditRouter);
}
