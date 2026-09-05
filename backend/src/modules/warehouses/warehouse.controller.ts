import { Router } from 'express';
import { asyncHandler } from '../../common/middleware/async-handler';
import { validateBody, validateParams, validateQuery } from '../../common/middleware/validate';
import { authenticate, requireAuth, requirePermission } from '../../common/guards/auth.guard';
import { Permission } from '../../common/utils/permissions';
import { clientIp } from '../../common/middleware/request-context';
import { idParamSchema, paginationSchema } from '../../common/validators/common.schema';
import { pageMeta, sendCreated, sendSuccess } from '../../common/utils/response';
import { serialize } from '../../common/utils/serialize';
import * as service from './warehouse.service';
import {
  adjustInventorySchema,
  createWarehouseSchema,
  listWarehousesSchema,
  updateWarehouseSchema,
  upsertInventorySchema,
  type AdjustInventoryInput,
  type CreateWarehouseInput,
  type UpdateWarehouseInput,
  type UpsertInventoryInput,
} from './warehouse.schema';

export const warehouseRouter = Router();

warehouseRouter.use(authenticate);

warehouseRouter.get(
  '/',
  requirePermission(Permission.WAREHOUSE_READ),
  validateQuery(listWarehousesSchema),
  asyncHandler(async (req, res) => {
    const q = req.query as unknown as { page: number; pageSize: number; isActive?: boolean };
    const { items, total } = await service.listWarehouses(q);
    return sendSuccess(res, serialize(items), 200, pageMeta(q.page, q.pageSize, total));
  }),
);

/** Replenishment suggestions, registered before /:id so it is not read as an id. */
warehouseRouter.get(
  '/replenishment',
  requirePermission(Permission.INVENTORY_READ),
  asyncHandler(async (_req, res) => sendSuccess(res, serialize(await service.replenishmentSuggestions()))),
);

warehouseRouter.post(
  '/',
  requirePermission(Permission.WAREHOUSE_WRITE),
  validateBody(createWarehouseSchema),
  asyncHandler(async (req, res) =>
    sendCreated(res, serialize(await service.createWarehouse(req.body as CreateWarehouseInput, requireAuth(req).userId, clientIp(req)))),
  ),
);

warehouseRouter.patch(
  '/:id',
  requirePermission(Permission.WAREHOUSE_WRITE),
  validateParams(idParamSchema),
  validateBody(updateWarehouseSchema),
  asyncHandler(async (req, res) =>
    sendSuccess(res, serialize(await service.updateWarehouse(req.params.id, req.body as UpdateWarehouseInput, requireAuth(req).userId, clientIp(req)))),
  ),
);

warehouseRouter.get(
  '/:id/inventory',
  requirePermission(Permission.INVENTORY_READ),
  validateParams(idParamSchema),
  validateQuery(paginationSchema),
  asyncHandler(async (req, res) => {
    const q = req.query as unknown as { page: number; pageSize: number };
    const { items, total, warehouse } = await service.listInventory(req.params.id, q);
    return sendSuccess(res, serialize({ warehouse, items }), 200, pageMeta(q.page, q.pageSize, total));
  }),
);

warehouseRouter.post(
  '/:id/inventory',
  requirePermission(Permission.INVENTORY_WRITE),
  validateParams(idParamSchema),
  validateBody(upsertInventorySchema),
  asyncHandler(async (req, res) =>
    sendCreated(res, serialize(await service.upsertInventory(req.params.id, req.body as UpsertInventoryInput, requireAuth(req).userId, clientIp(req)))),
  ),
);

/** Delta-based receipt or reduction, safe under concurrency. */
warehouseRouter.post(
  '/:id/inventory/adjust',
  requirePermission(Permission.INVENTORY_WRITE),
  validateParams(idParamSchema),
  validateBody(adjustInventorySchema),
  asyncHandler(async (req, res) =>
    sendSuccess(res, serialize(await service.adjustInventory(req.params.id, req.body as AdjustInventoryInput, requireAuth(req).userId, clientIp(req)))),
  ),
);
