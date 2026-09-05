import type { NextFunction, Request, Response } from 'express';
import { prisma } from '../../database/prisma';
import { AppError } from '../errors/app-error';
import { TokenAudience, bearerToken, verifyToken, type PortalTokenPayload } from '../utils/tokens';

/**
 * Authenticates a customer portal request.
 *
 * Portal sessions are entirely separate from internal sessions: a different
 * token audience, a different guard and a different router. A portal session
 * carries no permissions and can only ever reach /portal routes, each of which
 * additionally scopes its query to req.portal.customerId.
 */
export async function authenticatePortal(req: Request, _res: Response, next: NextFunction) {
  try {
    const token = bearerToken(req.headers.authorization);
    if (!token) throw AppError.unauthenticated('A portal bearer token is required.');

    const payload = verifyToken<PortalTokenPayload>(token, TokenAudience.PORTAL);

    const customer = await prisma.customer.findUnique({ where: { id: payload.sub } });
    if (!customer || !customer.isActive) {
      throw AppError.unauthenticated('This customer account is no longer active.');
    }

    req.portal = { customerId: customer.id, email: customer.email };
    // Defensive: a portal request must never carry an internal auth context.
    delete req.auth;

    return next();
  } catch (err) {
    return next(err);
  }
}

export function requirePortal(req: Request): Express.PortalContext {
  if (!req.portal) throw AppError.unauthenticated('Portal authentication is required.');
  return req.portal;
}
