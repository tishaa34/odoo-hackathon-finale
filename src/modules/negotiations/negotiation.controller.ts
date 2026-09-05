import { Router } from 'express';
import { asyncHandler } from '../../common/middleware/async-handler';
import { validateBody, validateParams, validateQuery } from '../../common/middleware/validate';
import { authenticate, requireAuth, requirePermission } from '../../common/guards/auth.guard';
import { Permission } from '../../common/utils/permissions';
import { clientIp } from '../../common/middleware/request-context';
import { idParamSchema } from '../../common/validators/common.schema';
import { pageMeta, sendCreated, sendSuccess } from '../../common/utils/response';
import { serialize } from '../../common/utils/serialize';
import * as service from './negotiation.service';
import {
  listNegotiationsSchema,
  negotiationCommentSchema,
  resolveNegotiationSchema,
  type ResolveNegotiationInput,
} from './negotiation.schema';

/** Internal view of customer negotiations. */
export const negotiationRouter = Router();

negotiationRouter.use(authenticate);

negotiationRouter.get(
  '/',
  requirePermission(Permission.NEGOTIATION_READ),
  validateQuery(listNegotiationsSchema),
  asyncHandler(async (req, res) => {
    const q = req.query as unknown as Parameters<typeof service.listNegotiations>[0];
    const { items, total } = await service.listNegotiations(q);
    return sendSuccess(res, serialize(items), 200, pageMeta(q.page, q.pageSize, total));
  }),
);

/**
 * Accepting applies the agreed terms and recalculates, which is what can push
 * the quotation back into approval when the new terms exceed policy.
 */
negotiationRouter.post(
  '/:id/resolve',
  requirePermission(Permission.NEGOTIATION_WRITE),
  validateParams(idParamSchema),
  validateBody(resolveNegotiationSchema),
  asyncHandler(async (req, res) =>
    sendSuccess(res, serialize(await service.resolveNegotiation(req.params.id, req.body as ResolveNegotiationInput, requireAuth(req), clientIp(req)))),
  ),
);

negotiationRouter.post(
  '/:id/comments',
  requirePermission(Permission.NEGOTIATION_WRITE),
  validateParams(idParamSchema),
  validateBody(negotiationCommentSchema),
  asyncHandler(async (req, res) =>
    sendCreated(res, serialize(await service.addComment(req.params.id, (req.body as { message: string }).message, { userId: requireAuth(req).userId }, clientIp(req)))),
  ),
);
