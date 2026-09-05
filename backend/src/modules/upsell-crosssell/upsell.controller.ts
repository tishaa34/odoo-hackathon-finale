import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../common/middleware/async-handler';
import { validateBody, validateParams } from '../../common/middleware/validate';
import { authenticate, requireAuth, requirePermission } from '../../common/guards/auth.guard';
import { Permission } from '../../common/utils/permissions';
import { clientIp } from '../../common/middleware/request-context';
import { positiveIntSchema, uuidSchema } from '../../common/validators/common.schema';
import { sendSuccess } from '../../common/utils/response';
import { serialize } from '../../common/utils/serialize';
import * as service from './upsell.service';

/**
 * Suggestion routes are mounted on the quotation router so they read as
 * /quotations/:id/suggestions.
 */
export const suggestionRouter = Router({ mergeParams: true });

suggestionRouter.use(authenticate);

const suggestionParams = z.object({ id: uuidSchema, productId: uuidSchema });

suggestionRouter.get(
  '/',
  requirePermission(Permission.QUOTATION_READ),
  validateParams(z.object({ id: uuidSchema })),
  asyncHandler(async (req, res) =>
    sendSuccess(res, serialize(await service.getSuggestions(req.params.id, requireAuth(req)))),
  ),
);

suggestionRouter.post(
  '/:productId/accept',
  requirePermission(Permission.QUOTATION_WRITE),
  validateParams(suggestionParams),
  validateBody(
    z.object({ quantity: positiveIntSchema.default(1), productVariantId: uuidSchema.nullish() }),
  ),
  asyncHandler(async (req, res) => {
    const body = req.body as { quantity: number; productVariantId?: string | null };
    return sendSuccess(
      res,
      serialize(
        await service.acceptSuggestion(
          req.params.id,
          req.params.productId,
          body.quantity,
          body.productVariantId ?? null,
          requireAuth(req),
          clientIp(req),
        ),
      ),
    );
  }),
);

suggestionRouter.post(
  '/:productId/dismiss',
  requirePermission(Permission.QUOTATION_WRITE),
  validateParams(suggestionParams),
  asyncHandler(async (req, res) =>
    sendSuccess(res, serialize(await service.dismissSuggestion(req.params.id, req.params.productId, requireAuth(req), clientIp(req)))),
  ),
);
