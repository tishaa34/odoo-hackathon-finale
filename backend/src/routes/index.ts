import type { Express } from 'express';
import { authRouter } from '../modules/auth/auth.controller';
import { auditRouter } from '../modules/audit/audit.controller';
import { customerRouter, customerTierRouter } from '../modules/customers/customer.controller';
import { salesTeamRouter, userRouter } from '../modules/users/user.controller';
import {
  attributeRouter,
  categoryRouter,
  productRouter,
  variantRouter,
} from '../modules/products/product.controller';
import { priceListItemRouter, priceListRouter } from '../modules/price-lists/price-list.controller';
import { discountGovernanceRouter } from '../modules/discount-governance/discount-governance.controller';
import { approvalRouter, approvalRuleRouter } from '../modules/approvals/approval.controller';
import { quotationLineRouter, quotationRouter } from '../modules/quotations/quotation.controller';
import { orderRouter } from '../modules/orders/order.controller';
import { warehouseRouter } from '../modules/warehouses/warehouse.controller';
import { subscriptionRouter } from '../modules/subscriptions/subscription.controller';
import { subscriptionPlanRouter } from '../modules/subscriptions/subscription-plan.controller';
import { upsellRuleRouter } from '../modules/upsell-crosssell/upsell-rule.controller';
import { billingRouter, invoiceRouter } from '../modules/invoices/invoice.controller';
import { negotiationRouter } from '../modules/negotiations/negotiation.controller';
import { portalRouter } from '../modules/portal/portal.controller';
import { anomalyRouter, dealHealthRouter, reportRouter } from '../modules/reporting/reporting.controller';
import { exchangeRateRouter } from '../modules/currency/currency.controller';

/**
 * Route registry.
 *
 * Internal (staff) routes live under /api/v1 and require an internal token.
 * Customer routes live under /api/v1/portal and require a portal token; they
 * are registered separately and share no middleware with the internal surface.
 */
export function registerRoutes(app: Express) {
  const base = '/api/v1';

  // Identity
  app.use(`${base}/auth`, authRouter);

  app.use(`${base}/users`, userRouter);
  app.use(`${base}/sales-teams`, salesTeamRouter);

  // Master data
  app.use(`${base}/customers`, customerRouter);
  app.use(`${base}/customer-tiers`, customerTierRouter);
  app.use(`${base}/categories`, categoryRouter);
  app.use(`${base}/products`, productRouter);
  app.use(`${base}/variants`, variantRouter);
  app.use(`${base}/product-attributes`, attributeRouter);
  app.use(`${base}/price-lists`, priceListRouter);
  app.use(`${base}/price-list-items`, priceListItemRouter);

  // Governance
  app.use(`${base}/discount-tiers`, discountGovernanceRouter);
  app.use(`${base}/approval-rules`, approvalRuleRouter);

  // Selling
  app.use(`${base}/quotations`, quotationRouter);
  app.use(`${base}/quotation-lines`, quotationLineRouter);
  app.use(`${base}/approvals`, approvalRouter);
  app.use(`${base}/orders`, orderRouter);

  // Operations
  app.use(`${base}/warehouses`, warehouseRouter);

  // Merchandising configuration
  app.use(`${base}/upsell-rules`, upsellRuleRouter);

  // Billing
  app.use(`${base}/subscription-plans`, subscriptionPlanRouter);
  app.use(`${base}/subscriptions`, subscriptionRouter);
  app.use(`${base}/invoices`, invoiceRouter);
  app.use(`${base}/billing`, billingRouter);

  app.use(`${base}/negotiations`, negotiationRouter);

  // Reference data
  app.use(`${base}/exchange-rates`, exchangeRateRouter);

  // Insight
  app.use(`${base}/deal-health`, dealHealthRouter);
  app.use(`${base}/anomalies`, anomalyRouter);
  app.use(`${base}/reports`, reportRouter);

  // Customer portal. Mounted last and completely separate: its own guard, its
  // own token audience, and no internal middleware in its chain.
  app.use(`${base}/portal`, portalRouter);

  // Compliance
  app.use(`${base}/audit-logs`, auditRouter);
}
