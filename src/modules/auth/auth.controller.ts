import { Router } from 'express';
import { asyncHandler } from '../../common/middleware/async-handler';
import { validateBody } from '../../common/middleware/validate';
import { authRateLimiter } from '../../common/middleware/rate-limit';
import { authenticate, requireAuth, requirePermission } from '../../common/guards/auth.guard';
import { Permission } from '../../common/utils/permissions';
import { clientIp } from '../../common/middleware/request-context';
import { sendCreated, sendSuccess } from '../../common/utils/response';
import { serialize } from '../../common/utils/serialize';
import * as authService from './auth.service';
import {
  issuePortalTokenSchema,
  loginSchema,
  portalLoginSchema,
  signupSchema,
  type LoginInput,
  type PortalLoginInput,
  type SignupInput,
} from './auth.schema';

export const authRouter = Router();

/** POST /auth/signup — self-service registration; always creates a SALES_REP. */
authRouter.post(
  '/signup',
  authRateLimiter,
  validateBody(signupSchema),
  asyncHandler(async (req, res) => {
    const result = await authService.signup(req.body as SignupInput, clientIp(req));
    return sendCreated(res, serialize(result));
  }),
);

/** POST /auth/login */
authRouter.post(
  '/login',
  authRateLimiter,
  validateBody(loginSchema),
  asyncHandler(async (req, res) => {
    const result = await authService.login(req.body as LoginInput, clientIp(req));
    return sendSuccess(res, serialize(result));
  }),
);

/** POST /auth/logout — records the event; the client discards its token. */
authRouter.post(
  '/logout',
  authenticate,
  asyncHandler(async (req, res) => {
    await authService.logout(requireAuth(req).userId, clientIp(req));
    return sendSuccess(res, { loggedOut: true });
  }),
);

/** GET /auth/me — identity plus the caller's effective permission list. */
authRouter.get(
  '/me',
  authenticate,
  asyncHandler(async (req, res) => {
    return sendSuccess(res, serialize(await authService.currentUser(requireAuth(req).userId)));
  }),
);

/**
 * POST /auth/portal-tokens — issues a one-time customer portal token.
 * Internal only: a customer cannot mint their own access.
 */
authRouter.post(
  '/portal-tokens',
  authenticate,
  requirePermission(Permission.CUSTOMER_WRITE),
  validateBody(issuePortalTokenSchema),
  asyncHandler(async (req, res) => {
    const result = await authService.issuePortalAccessToken(
      (req.body as { customerId: string }).customerId,
      requireAuth(req).userId,
      clientIp(req),
    );
    return sendCreated(res, serialize(result));
  }),
);

/**
 * Customer portal authentication. Mounted under /portal by the portal module;
 * exported here because it shares the auth service.
 */
export const portalAuthHandler = [
  authRateLimiter,
  validateBody(portalLoginSchema),
  asyncHandler(async (req: import('express').Request, res: import('express').Response) => {
    const body = req.body as PortalLoginInput;
    const result = await authService.portalLogin(body.email, body.token, clientIp(req));
    return sendSuccess(res, serialize(result));
  }),
];
