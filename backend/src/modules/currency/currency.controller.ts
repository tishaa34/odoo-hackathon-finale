import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../common/middleware/async-handler';
import { validateQuery } from '../../common/middleware/validate';
import { authenticate, requirePermission } from '../../common/guards/auth.guard';
import { Permission } from '../../common/utils/permissions';
import { currencySchema } from '../../common/validators/common.schema';
import { sendSuccess } from '../../common/utils/response';
import { serialize } from '../../common/utils/serialize';
import * as service from './exchange-rate.service';

/**
 * Exchange rates are reference data every internal role needs in order to read
 * a figure in their own currency, so reading is open to config:read — which
 * every internal role holds. Nothing here writes commercial data.
 */
export const exchangeRateRouter = Router();

exchangeRateRouter.use(authenticate);
exchangeRateRouter.get('/currencies', requirePermission(Permission.CONFIG_READ), (_req, res) =>
  sendSuccess(res, service.SUPPORTED_CURRENCIES),
);

exchangeRateRouter.get(
  '/',
  requirePermission(Permission.CONFIG_READ),
  validateQuery(
    z.object({
      base: currencySchema.default(service.BASE_CURRENCY),
      /** Forces a provider read rather than serving the cache. */
      refresh: z.coerce.boolean().default(false),
    }),
  ),
  asyncHandler(async (req, res) => {
    const q = req.query as unknown as { base: string; refresh: boolean };
    const snapshot = await service.getRates(q.base, q.refresh);
    return sendSuccess(res, serialize({ ...snapshot, supported: service.SUPPORTED_CURRENCIES }));
  }),
);

/**
 * Converts one amount. The response carries the rate used and the date the
 * provider published it, so a converted figure is never presented as a bare
 * number the reader has to take on trust.
 */
exchangeRateRouter.get(
  '/convert',
  requirePermission(Permission.CONFIG_READ),
  validateQuery(
    z.object({
      from: currencySchema,
      to: currencySchema,
      // Query parameters arrive as strings, so this coerces. A bare z.number()
      // rejects "1" and makes every conversion look like a validation error.
      amount: z.coerce
        .number()
        .refine((n) => Number.isFinite(n), 'Amount must be a finite number.')
        .min(0, 'Amount must not be negative.')
        .default(1),
    }),
  ),
  asyncHandler(async (req, res) => {
    const q = req.query as unknown as { from: string; to: string; amount: number };
    return sendSuccess(res, serialize(await service.convert(q.from, q.to, q.amount)));
  }),
);
