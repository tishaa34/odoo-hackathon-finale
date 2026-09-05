import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../common/middleware/async-handler';
import { validateBody, validateParams, validateQuery } from '../../common/middleware/validate';
import { authenticate, requireAuth, requirePermission } from '../../common/guards/auth.guard';
import { Permission } from '../../common/utils/permissions';
import { clientIp } from '../../common/middleware/request-context';
import { idParamSchema, paginationSchema } from '../../common/validators/common.schema';
import { pageMeta, sendCreated, sendSuccess } from '../../common/utils/response';
import { serialize } from '../../common/utils/serialize';
import * as service from './product.service';
import {
  createAttributeSchema,
  createCategorySchema,
  createProductSchema,
  createVariantSchema,
  listProductsSchema,
  updateCategorySchema,
  updateProductSchema,
  updateVariantSchema,
  type CreateCategoryInput,
  type CreateProductInput,
  type CreateVariantInput,
  type ListProductsInput,
  type UpdateCategoryInput,
  type UpdateProductInput,
  type UpdateVariantInput,
} from './product.schema';

export const productRouter = Router();
export const categoryRouter = Router();
export const variantRouter = Router();
export const attributeRouter = Router();

for (const r of [productRouter, categoryRouter, variantRouter, attributeRouter]) r.use(authenticate);

// --- Categories -----------------------------------------------------

categoryRouter.get(
  '/',
  requirePermission(Permission.PRODUCT_READ),
  validateQuery(paginationSchema.extend({ isActive: z.coerce.boolean().optional() })),
  asyncHandler(async (req, res) => {
    const q = req.query as unknown as { page: number; pageSize: number; isActive?: boolean };
    const { items, total } = await service.listCategories(q);
    return sendSuccess(res, serialize(items), 200, pageMeta(q.page, q.pageSize, total));
  }),
);

categoryRouter.post(
  '/',
  requirePermission(Permission.PRODUCT_WRITE),
  validateBody(createCategorySchema),
  asyncHandler(async (req, res) =>
    sendCreated(res, serialize(await service.createCategory(req.body as CreateCategoryInput, requireAuth(req).userId, clientIp(req)))),
  ),
);

categoryRouter.patch(
  '/:id',
  requirePermission(Permission.PRODUCT_WRITE),
  validateParams(idParamSchema),
  validateBody(updateCategorySchema),
  asyncHandler(async (req, res) =>
    sendSuccess(res, serialize(await service.updateCategory(req.params.id, req.body as UpdateCategoryInput, requireAuth(req).userId, clientIp(req)))),
  ),
);

// --- Attributes -----------------------------------------------------

attributeRouter.get(
  '/',
  requirePermission(Permission.PRODUCT_READ),
  asyncHandler(async (_req, res) => sendSuccess(res, serialize(await service.listAttributes()))),
);

attributeRouter.post(
  '/',
  requirePermission(Permission.PRODUCT_WRITE),
  validateBody(createAttributeSchema),
  asyncHandler(async (req, res) =>
    sendCreated(res, serialize(await service.createAttribute(req.body as { name: string; code: string; values: string[] }, requireAuth(req).userId, clientIp(req)))),
  ),
);

// --- Products -------------------------------------------------------

productRouter.get(
  '/',
  requirePermission(Permission.PRODUCT_READ),
  validateQuery(listProductsSchema),
  asyncHandler(async (req, res) => {
    const q = req.query as unknown as ListProductsInput;
    const { items, total } = await service.listProducts(q);
    return sendSuccess(res, serialize(items), 200, pageMeta(q.page, q.pageSize, total));
  }),
);

productRouter.post(
  '/',
  requirePermission(Permission.PRODUCT_WRITE),
  validateBody(createProductSchema),
  asyncHandler(async (req, res) =>
    sendCreated(res, serialize(await service.createProduct(req.body as CreateProductInput, requireAuth(req).userId, clientIp(req)))),
  ),
);

productRouter.get(
  '/:id',
  requirePermission(Permission.PRODUCT_READ),
  validateParams(idParamSchema),
  asyncHandler(async (req, res) => sendSuccess(res, serialize(await service.getProduct(req.params.id)))),
);

productRouter.patch(
  '/:id',
  requirePermission(Permission.PRODUCT_WRITE),
  validateParams(idParamSchema),
  validateBody(updateProductSchema),
  asyncHandler(async (req, res) =>
    sendSuccess(res, serialize(await service.updateProduct(req.params.id, req.body as UpdateProductInput, requireAuth(req).userId, clientIp(req)))),
  ),
);

productRouter.delete(
  '/:id',
  requirePermission(Permission.PRODUCT_WRITE),
  validateParams(idParamSchema),
  asyncHandler(async (req, res) =>
    sendSuccess(res, serialize(await service.deleteProduct(req.params.id, requireAuth(req).userId, clientIp(req)))),
  ),
);

// --- Variants (nested under a product, plus a flat update route) ------

productRouter.get(
  '/:id/variants',
  requirePermission(Permission.PRODUCT_READ),
  validateParams(idParamSchema),
  asyncHandler(async (req, res) => sendSuccess(res, serialize(await service.listVariants(req.params.id)))),
);

productRouter.post(
  '/:id/variants',
  requirePermission(Permission.PRODUCT_WRITE),
  validateParams(idParamSchema),
  validateBody(createVariantSchema),
  asyncHandler(async (req, res) =>
    sendCreated(res, serialize(await service.createVariant(req.params.id, req.body as CreateVariantInput, requireAuth(req).userId, clientIp(req)))),
  ),
);

variantRouter.patch(
  '/:id',
  requirePermission(Permission.PRODUCT_WRITE),
  validateParams(idParamSchema),
  validateBody(updateVariantSchema),
  asyncHandler(async (req, res) =>
    sendSuccess(res, serialize(await service.updateVariant(req.params.id, req.body as UpdateVariantInput, requireAuth(req).userId, clientIp(req)))),
  ),
);
