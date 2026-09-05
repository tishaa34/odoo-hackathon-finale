import type { NextFunction, Request, Response } from 'express';
import { RoleName } from '@prisma/client';
import { prisma } from '../../database/prisma';
import { AppError, ErrorCode } from '../errors/app-error';
import { TokenAudience, bearerToken, verifyToken, type InternalTokenPayload } from '../utils/tokens';
import type { PermissionValue } from '../utils/permissions';

/**
 * Authenticates an internal (staff) request.
 *
 * The user is re-read from the database on every request rather than trusted
 * from the token, so deactivating a user or changing their role takes effect
 * immediately instead of when their token happens to expire.
 */
export async function authenticate(req: Request, _res: Response, next: NextFunction) {
  try {
    const token = bearerToken(req.headers.authorization);
    if (!token) throw AppError.unauthenticated('A bearer token is required.');

    const payload = verifyToken<InternalTokenPayload>(token, TokenAudience.INTERNAL);

    const user = await prisma.user.findUnique({
      where: { id: payload.sub },
      include: { role: { include: { rolePermissions: { include: { permission: true } } } } },
    });

    if (!user || !user.isActive) {
      throw AppError.unauthenticated('This account is no longer active.');
    }

    // A CUSTOMER record must never obtain an internal session, regardless of
    // how the token was minted.
    if (user.role.name === RoleName.CUSTOMER) {
      throw AppError.forbidden('Customer accounts cannot access internal APIs.');
    }

    req.auth = {
      userId: user.id,
      email: user.email,
      role: user.role.name,
      salesTeamId: user.salesTeamId,
      permissions: user.role.rolePermissions.map((rp) => rp.permission.name),
    };

    return next();
  } catch (err) {
    return next(err);
  }
}

export function requireAuth(req: Request): Express.AuthContext {
  if (!req.auth) throw AppError.unauthenticated();
  return req.auth;
}

/** Authorises by role. */
export function requireRole(...roles: RoleName[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const auth = req.auth;
    if (!auth) return next(AppError.unauthenticated());
    if (!roles.includes(auth.role)) {
      return next(
        AppError.forbidden('Your role is not permitted to perform this action.', {
          requiredRoles: roles,
          actualRole: auth.role,
        }),
      );
    }
    return next();
  };
}

/** Authorises by permission. Preferred over role checks for fine-grained rules. */
export function requirePermission(...permissions: PermissionValue[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const auth = req.auth;
    if (!auth) return next(AppError.unauthenticated());
    const missing = permissions.filter((p) => !auth.permissions.includes(p));
    if (missing.length > 0) {
      return next(
        new AppError(403, ErrorCode.FORBIDDEN, 'You do not have permission to perform this action.', {
          missingPermissions: missing,
        }),
      );
    }
    return next();
  };
}
