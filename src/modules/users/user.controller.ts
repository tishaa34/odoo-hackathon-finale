import { Router } from 'express';
import { asyncHandler } from '../../common/middleware/async-handler';
import { validateBody, validateParams, validateQuery } from '../../common/middleware/validate';
import { authenticate, requireAuth, requirePermission } from '../../common/guards/auth.guard';
import { Permission } from '../../common/utils/permissions';
import { clientIp } from '../../common/middleware/request-context';
import { idParamSchema } from '../../common/validators/common.schema';
import { pageMeta, sendCreated, sendSuccess } from '../../common/utils/response';
import { serialize } from '../../common/utils/serialize';
import * as service from './user.service';
import {
  createSalesTeamSchema,
  createUserSchema,
  listUsersSchema,
  updateUserSchema,
  type CreateSalesTeamInput,
  type CreateUserInput,
  type ListUsersInput,
  type UpdateUserInput,
} from './user.schema';

export const userRouter = Router();
export const salesTeamRouter = Router();

userRouter.use(authenticate);
salesTeamRouter.use(authenticate);

userRouter.get(
  '/',
  requirePermission(Permission.USER_READ),
  validateQuery(listUsersSchema),
  asyncHandler(async (req, res) => {
    const q = req.query as unknown as ListUsersInput;
    const { items, total } = await service.listUsers(q);
    return sendSuccess(res, serialize(items), 200, pageMeta(q.page, q.pageSize, total));
  }),
);

/**
 * Unlike /auth/signup, this accepts a role, so it is restricted to user:write
 * (ADMIN only). This is the only path by which an elevated account is created.
 */
userRouter.post(
  '/',
  requirePermission(Permission.USER_WRITE),
  validateBody(createUserSchema),
  asyncHandler(async (req, res) =>
    sendCreated(res, serialize(await service.createUser(req.body as CreateUserInput, requireAuth(req).userId, clientIp(req)))),
  ),
);

userRouter.patch(
  '/:id',
  requirePermission(Permission.USER_WRITE),
  validateParams(idParamSchema),
  validateBody(updateUserSchema),
  asyncHandler(async (req, res) =>
    sendSuccess(res, serialize(await service.updateUser(req.params.id, req.body as UpdateUserInput, requireAuth(req).userId, clientIp(req)))),
  ),
);

/** The role catalogue with its permission grants, for the admin screen. */
userRouter.get(
  '/roles/catalogue',
  requirePermission(Permission.USER_READ),
  asyncHandler(async (_req, res) => sendSuccess(res, serialize(await service.listRoles()))),
);

salesTeamRouter.get(
  '/',
  requirePermission(Permission.USER_READ),
  asyncHandler(async (_req, res) => sendSuccess(res, serialize(await service.listSalesTeams()))),
);

salesTeamRouter.post(
  '/',
  requirePermission(Permission.USER_WRITE),
  validateBody(createSalesTeamSchema),
  asyncHandler(async (req, res) =>
    sendCreated(res, serialize(await service.createSalesTeam(req.body as CreateSalesTeamInput, requireAuth(req).userId, clientIp(req)))),
  ),
);
