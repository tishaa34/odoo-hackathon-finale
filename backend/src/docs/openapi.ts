import { env } from '../config/env';

/**
 * OpenAPI description of the DealFlow360 API.
 *
 * Written by hand rather than generated, so it can explain the BUSINESS
 * contract — which values the backend derives, which it refuses to accept from
 * a client, and what the customer portal deliberately withholds. Served at
 * /docs, with the raw document at /docs/openapi.json.
 */
const errorResponse = {
  type: 'object',
  properties: {
    success: { type: 'boolean', example: false },
    error: {
      type: 'object',
      properties: {
        code: { type: 'string', example: 'DISCOUNT_EXCEEDS_CEILING' },
        message: { type: 'string' },
        details: { type: 'object', additionalProperties: true },
      },
    },
  },
} as const;

function ok(description: string, dataSchema: object = { type: 'object' }) {
  return {
    description,
    content: {
      'application/json': {
        schema: {
          type: 'object',
          properties: { success: { type: 'boolean', example: true }, data: dataSchema },
        },
      },
    },
  };
}

const errors = {
  400: { description: 'Bad request', content: { 'application/json': { schema: errorResponse } } },
  401: { description: 'Not authenticated', content: { 'application/json': { schema: errorResponse } } },
  403: { description: 'Not permitted', content: { 'application/json': { schema: errorResponse } } },
  404: { description: 'Not found', content: { 'application/json': { schema: errorResponse } } },
  409: { description: 'Conflict or invalid state transition', content: { 'application/json': { schema: errorResponse } } },
  422: { description: 'Validation failed', content: { 'application/json': { schema: errorResponse } } },
} as const;

const pagination = [
  { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
  { name: 'pageSize', in: 'query', schema: { type: 'integer', default: 25, maximum: 200 } },
];

const idPath = [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }];

/** Builds a standard CRUD-ish path group to keep the document readable. */
function path(summary: string, description: string, extra: Record<string, unknown> = {}) {
  return { summary, description, responses: { 200: ok(summary), ...errors }, ...extra };
}

export const openapiDocument = {
  openapi: '3.0.3',
  info: {
    title: 'DealFlow360 API',
    version: '1.0.0',
    description: `
B2B sales operations platform: quotation to cash, with discount governance.

**What the backend owns.** Prices, discounts, taxes, margins, discount
ceilings, blended risk scores and approval requirements are all derived
server-side. A client supplies only what a seller genuinely chooses — product,
quantity and requested discount — and any commercial value it sends is ignored
and recomputed.

**Two separate surfaces.** Internal routes live under \`/api/v1\` and require a
staff token. Customer routes live under \`/api/v1/portal\` and require a portal
token with a different JWT audience. Neither token works on the other surface.
The portal projection withholds discount ceilings, discount excess, blended
risk, approval state, cost prices and margin.

**Response envelope.** Success is \`{ success: true, data, meta? }\`. Failure is
\`{ success: false, error: { code, message, details } }\`. Clients should switch
on \`error.code\`, never on message text. Monetary values are serialised as
fixed-precision strings, never floats.
    `.trim(),
  },
  servers: [{ url: `http://localhost:${env.PORT}/api/v1`, description: 'Local development' }],
  tags: [
    { name: 'Authentication', description: 'Staff sessions and customer portal token issuance.' },
    { name: 'Users & Teams', description: 'Administrative user management. Creating an elevated role requires user:write.' },
    { name: 'Customers', description: 'Customers and their commercial tier.' },
    { name: 'Catalog', description: 'Categories, products, attributes and variants.' },
    { name: 'Price Lists', description: 'Tiered pricing and the deterministic resolution engine.' },
    { name: 'Discount Governance', description: 'Tier and category ceilings, and the approval rules they feed. Never exposed to customers.' },
    { name: 'Quotations', description: 'The commercial core. Every value is backend-derived.' },
    { name: 'Approvals', description: 'Risk-driven approval routing and decisions.' },
    { name: 'Orders & Fulfillment', description: 'Order confirmation, warehouse allocation and backorders.' },
    { name: 'Subscriptions & Billing', description: 'Recurring billing, schedules, proration and the billing run.' },
    { name: 'Invoices & Payments', description: 'Invoicing, payment recording and credit notes.' },
    { name: 'Negotiations', description: 'Internal handling of customer negotiation requests.' },
    { name: 'Insight', description: 'Deal health, anomaly detection and reporting.' },
    { name: 'Customer Portal', description: 'Isolated customer surface. Separate token audience, no internal permissions.' },
    { name: 'Audit', description: 'Append-only trail. Read-only by design; no write endpoint exists.' },
  ],
  components: {
    securitySchemes: {
      bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT', description: 'Staff token from POST /auth/login.' },
      portalAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT', description: 'Customer token from POST /portal/auth.' },
    },
    schemas: {
      Error: errorResponse,
      QuotationLineInput: {
        type: 'object',
        required: ['productId', 'quantity'],
        description:
          'The only commercial inputs accepted. Price, tax, margin, ceiling, excess and totals are all derived by the backend and are ignored if sent.',
        properties: {
          productId: { type: 'string', format: 'uuid' },
          productVariantId: { type: 'string', format: 'uuid', nullable: true },
          quantity: { type: 'integer', minimum: 1 },
          discountPercent: { type: 'number', minimum: 0, maximum: 100, default: 0 },
          description: { type: 'string' },
          subscriptionPlanId: { type: 'string', format: 'uuid', nullable: true },
        },
      },
      RiskBreakdown: {
        type: 'object',
        description:
          'Explains a blended risk score. weightedExcess is the value-weighted average breach, peakExcess the worst single line, breadthRatio the share of lines in breach. Each is multiplied by a factor stored in system_config.',
        properties: {
          blendedRiskScore: { type: 'string', example: '21.25' },
          components: {
            type: 'object',
            properties: {
              weightedExcess: { type: 'string' },
              peakExcess: { type: 'string' },
              breadthRatio: { type: 'string' },
            },
          },
          factors: { type: 'object' },
          violationCount: { type: 'integer' },
          lineCount: { type: 'integer' },
        },
      },
    },
  },
  security: [{ bearerAuth: [] }],
  paths: {
    '/auth/signup': {
      post: {
        tags: ['Authentication'],
        summary: 'Register a new account',
        description:
          'Always creates a SALES_REP. The role is deliberately NOT read from the body — accepting it would allow anyone to mint an administrator. Elevated accounts are created through POST /users.',
        security: [],
        responses: { 201: ok('Account created'), ...errors },
      },
    },
    '/auth/login': {
      post: {
        tags: ['Authentication'],
        summary: 'Sign in',
        description:
          'Rate limited. An unknown account and a wrong password return an identical response, so the endpoint cannot be used to enumerate users.',
        security: [],
        responses: { 200: ok('Session issued'), ...errors },
      },
    },
    '/auth/logout': { post: { tags: ['Authentication'], ...path('Sign out', 'Records the event; the client discards its token.') } },
    '/auth/me': {
      get: { tags: ['Authentication'], ...path('Current user', 'Identity plus the caller’s effective permission list.') },
    },
    '/auth/portal-tokens': {
      post: {
        tags: ['Authentication'],
        summary: 'Issue a customer portal token',
        description:
          'Internal only. Returns a single-use raw token exactly once; only its SHA-256 hash is stored, so a database disclosure cannot be replayed.',
        responses: { 201: ok('Token issued'), ...errors },
      },
    },

    '/users': {
      get: { tags: ['Users & Teams'], ...path('List users', 'Never returns password hashes.'), parameters: pagination },
      post: {
        tags: ['Users & Teams'],
        summary: 'Create a user with a specific role',
        description: 'Requires user:write (ADMIN). This is the only path that can create an elevated account.',
        responses: { 201: ok('User created'), ...errors },
      },
    },
    '/users/{id}': { patch: { tags: ['Users & Teams'], ...path('Update a user', 'An administrator cannot deactivate their own account.'), parameters: idPath } },
    '/users/roles/catalogue': { get: { tags: ['Users & Teams'], ...path('Roles and their permissions', 'The RBAC matrix, for the admin screen.') } },
    '/sales-teams': {
      get: { tags: ['Users & Teams'], ...path('List sales teams', 'Teams with their manager and membership counts.') },
      post: { tags: ['Users & Teams'], summary: 'Create a sales team', responses: { 201: ok('Team created'), ...errors } },
    },

    '/customers': {
      get: {
        tags: ['Customers'],
        ...path('List customers', 'A SALES_REP sees only the customers assigned to them; the scope is applied in the query.'),
        parameters: pagination,
      },
      post: { tags: ['Customers'], summary: 'Create a customer', responses: { 201: ok('Customer created'), ...errors } },
    },
    '/customers/{id}': {
      get: { tags: ['Customers'], ...path('Get a customer', 'Includes tier and lifetime counts.'), parameters: idPath },
      patch: {
        tags: ['Customers'],
        ...path(
          'Update a customer',
          'Changing the tier recalculates every open quotation for this customer, because the tier drives their discount ceiling.',
        ),
        parameters: idPath,
      },
    },
    '/customer-tiers': {
      get: { tags: ['Customers'], ...path('List tiers', 'Tiers with their governing ceilings.'), parameters: pagination },
      post: { tags: ['Customers'], summary: 'Create a tier', description: 'Requires discount_governance:write.', responses: { 201: ok('Tier created'), ...errors } },
    },
    '/customer-tiers/{id}': { patch: { tags: ['Customers'], ...path('Update a tier', 'Requires discount_governance:write.'), parameters: idPath } },

    '/categories': {
      get: { tags: ['Catalog'], ...path('List categories', 'Categories with their discount ceilings.'), parameters: pagination },
      post: { tags: ['Catalog'], summary: 'Create a category', responses: { 201: ok('Created'), ...errors } },
    },
    '/categories/{id}': { patch: { tags: ['Catalog'], ...path('Update a category', ''), parameters: idPath } },
    '/products': {
      get: { tags: ['Catalog'], ...path('List products', 'Margin is computed server-side and returned with each product.'), parameters: pagination },
      post: { tags: ['Catalog'], summary: 'Create a product', description: 'Prices must be >= 0 and tax 0..100, enforced by both validation and CHECK constraints.', responses: { 201: ok('Created'), ...errors } },
    },
    '/products/{id}': {
      get: { tags: ['Catalog'], ...path('Get a product', 'Includes variants with their resolved attribute values.'), parameters: idPath },
      patch: {
        tags: ['Catalog'],
        ...path('Update a product', 'A base price change that would make an existing variant negative is rejected.'),
        parameters: idPath,
      },
      delete: {
        tags: ['Catalog'],
        ...path(
          'Remove a product',
          'A product referenced by a quotation or order is DEACTIVATED rather than deleted, to preserve the commercial record. An unused product is deleted outright.',
        ),
        parameters: idPath,
      },
    },
    '/products/{id}/variants': {
      get: { tags: ['Catalog'], ...path('List variants', 'Each variant carries its effective price: base + adjustment.'), parameters: idPath },
      post: { tags: ['Catalog'], summary: 'Create a variant', description: 'An adjustment that would produce a negative price is rejected.', responses: { 201: ok('Created'), ...errors } },
    },
    '/variants/{id}': { patch: { tags: ['Catalog'], ...path('Update a variant', ''), parameters: idPath } },
    '/product-attributes': {
      get: { tags: ['Catalog'], ...path('List attributes', 'Attributes and their values, for building variants.') },
      post: { tags: ['Catalog'], summary: 'Create an attribute with values', responses: { 201: ok('Created'), ...errors } },
    },

    '/price-lists': {
      get: { tags: ['Price Lists'], ...path('List price lists', ''), parameters: pagination },
      post: { tags: ['Price Lists'], summary: 'Create a price list', description: 'validFrom must be on or before validTo.', responses: { 201: ok('Created'), ...errors } },
    },
    '/price-lists/resolve': {
      get: {
        tags: ['Price Lists'],
        summary: 'Resolve the price the engine would apply',
        description:
          'Returns the unit price, cost, tax rate AND the rule that produced it (TIER_PRICE_LIST, DEFAULT_PRICE_LIST, VARIANT_PRICE or PRODUCT_BASE_PRICE). Lets a UI preview pricing without implementing any resolution logic of its own.',
        parameters: [
          { name: 'productId', in: 'query', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'productVariantId', in: 'query', schema: { type: 'string', format: 'uuid' } },
          { name: 'customerId', in: 'query', schema: { type: 'string', format: 'uuid' } },
          { name: 'quantity', in: 'query', schema: { type: 'integer', default: 1 } },
          { name: 'currency', in: 'query', schema: { type: 'string', default: 'USD' } },
        ],
        responses: { 200: ok('Resolved price with its source'), ...errors },
      },
    },
    '/price-lists/{id}': {
      get: { tags: ['Price Lists'], ...path('Get a price list with its items', ''), parameters: idPath },
      patch: { tags: ['Price Lists'], ...path('Update a price list', ''), parameters: idPath },
    },
    '/price-lists/{id}/items': {
      post: {
        tags: ['Price Lists'],
        summary: 'Add a price list item',
        description:
          'Must target exactly one of productId or productVariantId. Duplicate targets at the same quantity break are rejected, and partial unique indexes enforce the same rule under concurrency.',
        parameters: idPath,
        responses: { 201: ok('Item added'), ...errors },
      },
    },
    '/price-list-items/{id}': { patch: { tags: ['Price Lists'], ...path('Update a price list item', ''), parameters: idPath } },

    '/discount-tiers': {
      get: { tags: ['Discount Governance'], ...path('List tier ceilings', 'Readable by reps so they can see the limit they work within.') },
      post: {
        tags: ['Discount Governance'],
        summary: 'Set a tier ceiling',
        description: 'Requires discount_governance:write. A SALES_REP does NOT hold it — a rep must not be able to raise the ceiling governing their own discounts.',
        responses: { 201: ok('Ceiling saved'), ...errors },
      },
    },
    '/discount-tiers/{id}': { patch: { tags: ['Discount Governance'], ...path('Update a tier ceiling', 'Requires discount_governance:write.'), parameters: idPath } },
    '/discount-tiers/category-ceilings': {
      get: { tags: ['Discount Governance'], ...path('List category ceilings', '') },
      post: { tags: ['Discount Governance'], summary: 'Set a category ceiling', description: 'Requires discount_governance:write.', responses: { 201: ok('Ceiling saved'), ...errors } },
    },
    '/discount-tiers/effective': {
      get: {
        tags: ['Discount Governance'],
        summary: 'Resolve the effective ceiling',
        description:
          'Returns MIN(tier ceiling, category ceiling) and states which one governs. Internal only — this is never exposed to a customer.',
        parameters: [
          { name: 'customerId', in: 'query', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'categoryId', in: 'query', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: { 200: ok('Effective ceiling'), ...errors },
      },
    },
    '/approval-rules': {
      get: { tags: ['Discount Governance'], ...path('List approval rules', 'Risk bands and their approval chains.') },
      post: { tags: ['Discount Governance'], summary: 'Create an approval rule', description: 'Requires approval_rule:write.', responses: { 201: ok('Created'), ...errors } },
    },
    '/approval-rules/{id}': { patch: { tags: ['Discount Governance'], ...path('Update an approval rule', ''), parameters: idPath } },

    '/quotations': {
      get: { tags: ['Quotations'], ...path('List quotations', 'A rep sees their own; quotation:read_all widens the scope.'), parameters: pagination },
      post: {
        tags: ['Quotations'],
        summary: 'Create a quotation',
        description:
          'Accepts customer, currency and lines. Every commercial value is derived: price resolution, discount, tax, margin, effective ceiling, discount excess, blended risk and the approval requirement.',
        requestBody: {
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['customerId'],
                properties: {
                  customerId: { type: 'string', format: 'uuid' },
                  currency: { type: 'string', default: 'USD' },
                  validUntil: { type: 'string', format: 'date-time' },
                  lines: { type: 'array', items: { $ref: '#/components/schemas/QuotationLineInput' } },
                },
              },
            },
          },
        },
        responses: { 201: ok('Quotation created with all values derived'), ...errors },
      },
    },
    '/quotations/{id}': {
      get: { tags: ['Quotations'], ...path('Get a quotation', 'Includes lines, approvals, negotiations, deal health and open anomalies.'), parameters: idPath },
      patch: { tags: ['Quotations'], ...path('Update a quotation header', 'Changing the customer re-governs every line.'), parameters: idPath },
    },
    '/quotations/{id}/risk': {
      get: {
        tags: ['Quotations'],
        summary: 'Explain the risk score',
        description: 'The full breakdown behind the stored score: per-line excess and weights, the three components, and the configured factors.',
        parameters: idPath,
        responses: { 200: ok('Risk breakdown', { $ref: '#/components/schemas/RiskBreakdown' }), ...errors },
      },
    },
    '/quotations/{id}/lines': {
      post: { tags: ['Quotations'], summary: 'Add a line', description: 'Recalculates the whole quotation, including margin and risk.', parameters: idPath, responses: { 201: ok('Line added'), ...errors } },
    },
    '/quotation-lines/{id}': {
      patch: {
        tags: ['Quotations'],
        ...path(
          'Update a line',
          'Recalculates. If the change raises risk on an already approved quotation, the approval is invalidated and the workflow re-entered; a change that lowers risk keeps the approval.',
        ),
        parameters: idPath,
      },
      delete: { tags: ['Quotations'], ...path('Remove a line', 'Recalculates the quotation.'), parameters: idPath },
    },
    '/quotations/{id}/submit': {
      post: {
        tags: ['Quotations'],
        summary: 'Submit for approval',
        description:
          'Recalculates first, so the decision is made against current data. If configuration says no approval is needed the quotation is approved outright; otherwise the configured chain opens at its first step.',
        parameters: idPath,
        responses: { 200: ok('Submitted'), ...errors },
      },
    },
    '/quotations/{id}/send': { post: { tags: ['Quotations'], ...path('Send to the customer', 'Only an approved quotation can be sent.'), parameters: idPath } },
    '/quotations/{id}/confirm': {
      post: {
        tags: ['Quotations'],
        summary: 'Confirm into an order',
        description:
          'One transaction: creates the order, copies lines at their calculated values, splits one-time from recurring (hybrid billing) and marks the quotation confirmed. Allocation runs afterwards so a stock shortage backorders rather than voiding the sale.',
        parameters: idPath,
        responses: { 201: ok('Order, invoice, subscriptions and fulfillment'), ...errors },
      },
    },
    '/quotations/{id}/suggestions': {
      get: {
        tags: ['Quotations'],
        summary: 'Upsell and cross-sell suggestions',
        description:
          'Each candidate is priced for THIS customer, so the margin used for ranking and filtering is the margin the deal would actually earn. Anything below its rule’s minimum margin is discarded.',
        parameters: idPath,
        responses: { 200: ok('Ranked suggestions'), ...errors },
      },
    },
    '/quotations/{id}/suggestions/{productId}/accept': {
      post: { tags: ['Quotations'], summary: 'Accept a suggestion', description: 'Adds the line and recalculates, so margin and risk move in the same response.', responses: { 200: ok('Accepted with recalculated margin and risk'), ...errors } },
    },
    '/quotations/{id}/suggestions/{productId}/dismiss': {
      post: { tags: ['Quotations'], summary: 'Dismiss a suggestion', responses: { 200: ok('Dismissed'), ...errors } },
    },

    '/approvals': { get: { tags: ['Approvals'], ...path('List approval requests', 'Pass mine=true for the queue this role can act on.'), parameters: pagination } },
    '/approvals/{id}': { get: { tags: ['Approvals'], ...path('Get an approval with full quotation context', ''), parameters: idPath } },
    '/approvals/{id}/approve': {
      post: {
        tags: ['Approvals'],
        summary: 'Approve a step',
        description: 'Advances to the next chain step, or completes the approval. A manager cannot act on a finance step.',
        parameters: idPath,
        responses: { 200: ok('Approved'), ...errors },
      },
    },
    '/approvals/{id}/reject': { post: { tags: ['Approvals'], ...path('Reject', 'A reason is mandatory and is written to the audit trail.'), parameters: idPath } },
    '/approvals/{id}/return': { post: { tags: ['Approvals'], ...path('Return for revision', 'A reason is mandatory.'), parameters: idPath } },

    '/orders': { get: { tags: ['Orders & Fulfillment'], ...path('List orders', ''), parameters: pagination } },
    '/orders/{id}': { get: { tags: ['Orders & Fulfillment'], ...path('Get an order', 'Includes invoices, subscriptions and fulfillment.'), parameters: idPath } },
    '/orders/{id}/fulfillment': { get: { tags: ['Orders & Fulfillment'], ...path('Get the allocation and backorders', 'Shipping cost is counted once per warehouse, not per line.'), parameters: idPath } },
    '/orders/{id}/allocate': {
      post: {
        tags: ['Orders & Fulfillment'],
        summary: 'Run the allocation algorithm',
        description:
          'Greedy set-cover: the warehouse completing the most lines wins, then the one covering the most units, then the cheapest to ship from. Minimising warehouses is the objective because cost is per shipment. Any shortfall becomes a backorder.',
        parameters: idPath,
        responses: { 200: ok('Allocation plan applied and stock reserved'), ...errors },
      },
    },
    '/orders/{id}/override-allocation': {
      post: {
        tags: ['Orders & Fulfillment'],
        summary: 'Override the allocation manually',
        description:
          'Releases the previous holds and reserves the operator’s split in one transaction, so an override that cannot be satisfied leaves the original allocation intact. Allocating more than the order requires is refused.',
        parameters: idPath,
        responses: { 200: ok('Override applied, shipment count and cost recomputed'), ...errors },
      },
    },
    '/orders/{id}/consolidate-backorder': {
      post: { tags: ['Orders & Fulfillment'], ...path('Consolidate backorders', 'Re-runs allocation for open backorders and merges into existing rows rather than fragmenting the order.'), parameters: idPath },
    },
    '/orders/{id}/ship': { post: { tags: ['Orders & Fulfillment'], ...path('Ship allocated stock', 'Converts reservations into stock movements.'), parameters: idPath } },
    '/orders/{id}/billing-schedule': { get: { tags: ['Subscriptions & Billing'], ...path('Billing schedule for an order', 'Every subscription created from this order with its future periods.'), parameters: idPath } },

    '/warehouses': {
      get: { tags: ['Orders & Fulfillment'], ...path('List warehouses', ''), parameters: pagination },
      post: { tags: ['Orders & Fulfillment'], summary: 'Create a warehouse', responses: { 201: ok('Created'), ...errors } },
    },
    '/warehouses/{id}': { patch: { tags: ['Orders & Fulfillment'], ...path('Update a warehouse', ''), parameters: idPath } },
    '/warehouses/{id}/inventory': {
      get: { tags: ['Orders & Fulfillment'], ...path('Warehouse stock', 'Available stock and reorder signals are computed server-side.'), parameters: idPath },
      post: { tags: ['Orders & Fulfillment'], summary: 'Set an absolute stock level', description: 'Refused if it would leave less on hand than is already reserved.', parameters: idPath, responses: { 201: ok('Stock set'), ...errors } },
    },
    '/warehouses/{id}/inventory/adjust': {
      post: { tags: ['Orders & Fulfillment'], ...path('Adjust stock by a delta', 'Delta-based, so two concurrent receipts cannot overwrite each other.'), parameters: idPath },
    },
    '/warehouses/replenishment': { get: { tags: ['Orders & Fulfillment'], ...path('Replenishment suggestions', 'Rows at or below their reorder level.') } },

    '/subscription-plans': {
      get: { tags: ['Subscriptions & Billing'], ...path('List subscription plans', 'Requires config:read.'), parameters: pagination },
      post: {
        tags: ['Subscriptions & Billing'],
        summary: 'Create a subscription plan',
        description: 'Administrative (config:write). A plan defines how often a recurring charge bills, for how much, and what happens on a mid-cycle change or cancellation.',
        responses: { 201: ok('Plan created'), ...errors },
      },
    },
    '/subscription-plans/{id}': {
      get: { tags: ['Subscriptions & Billing'], ...path('Get a subscription plan', ''), parameters: idPath },
      patch: {
        tags: ['Subscriptions & Billing'],
        summary: 'Update a subscription plan',
        description:
          'The billing cadence of a plan with live subscriptions cannot be changed: their period boundaries were computed from it, and moving it would re-date periods that have already been invoiced. A price change applies to new subscriptions only, because an existing subscription holds the price agreed on its quotation.',
        parameters: idPath,
        responses: { 200: ok('Plan updated'), ...errors },
      },
      delete: {
        tags: ['Subscriptions & Billing'],
        summary: 'Retire a subscription plan',
        description: 'A plan referenced by a subscription or quotation line is deactivated rather than deleted, so the historical record survives.',
        parameters: idPath,
        responses: { 200: ok('Plan deleted or deactivated'), ...errors },
      },
    },
    '/subscription-plans/{id}/products': {
      put: { tags: ['Subscriptions & Billing'], ...path('Set the products a plan is offered on', 'Replaces the whole set.'), parameters: idPath },
    },

    '/subscriptions': { get: { tags: ['Subscriptions & Billing'], ...path('List subscriptions', ''), parameters: pagination } },
    '/subscriptions/{id}': { get: { tags: ['Subscriptions & Billing'], ...path('Get a subscription with its billing schedule', ''), parameters: idPath } },
    '/subscriptions/{id}/change': {
      post: {
        tags: ['Subscriptions & Billing'],
        summary: 'Change quantity or plan mid-cycle',
        description:
          'Prorates from the actual elapsed and remaining days: a CREDIT for the unused remainder at the old terms and a CHARGE for the same remainder at the new ones, written as separate schedule rows. Invoiced history is never edited.',
        parameters: idPath,
        responses: { 200: ok('Changed with proration entries'), ...errors },
      },
    },
    '/subscriptions/{id}/cancel': {
      post: { tags: ['Subscriptions & Billing'], ...path('Cancel a subscription', 'Future uninvoiced periods are VOIDED, not deleted, so the record of what was scheduled survives.'), parameters: idPath },
    },
    '/billing/run': {
      post: {
        tags: ['Subscriptions & Billing'],
        summary: 'Run billing',
        description:
          'Invoices every schedule that has come due, grouped per customer. Idempotent: each schedule is marked INVOICED inside the transaction that creates its invoice, so a second run on the same day bills nothing.',
        responses: { 200: ok('Billing run result'), ...errors },
      },
    },
    '/billing/mark-overdue': { post: { tags: ['Subscriptions & Billing'], ...path('Flag overdue invoices', 'Idempotent maintenance task.') } },

    '/invoices': { get: { tags: ['Invoices & Payments'], ...path('List invoices', ''), parameters: pagination } },
    '/invoices/{id}': { get: { tags: ['Invoices & Payments'], ...path('Get an invoice', 'Includes lines, payments and credit notes.'), parameters: idPath } },
    '/invoices/{id}/payments': {
      get: { tags: ['Invoices & Payments'], ...path('List payments', ''), parameters: idPath },
      post: {
        tags: ['Invoices & Payments'],
        summary: 'Record a payment',
        description:
          'Creates the payment, updates the balance and moves the invoice status in one transaction. Overpayment is rejected, and the amount_paid <= total CHECK constraint is the database-level backstop.',
        parameters: idPath,
        responses: { 201: ok('Payment recorded and invoice updated'), ...errors },
      },
    },
    '/invoices/{id}/credit-notes': {
      post: { tags: ['Invoices & Payments'], summary: 'Issue a credit note', description: 'Never edits the invoice: the invoice records what was billed, the credit note what was given back.', parameters: idPath, responses: { 201: ok('Credit note issued'), ...errors } },
    },

    '/upsell-rules': {
      get: { tags: ['Catalog'], ...path('List upsell / cross-sell rules', 'Requires config:read.'), parameters: pagination },
      post: {
        tags: ['Catalog'],
        summary: 'Create a recommendation rule',
        description:
          'Administrative (config:write). A rule says: when this source product is on a quotation, consider recommending that product, ranked by an affinity score and suppressed entirely when the margin THIS deal would earn falls below the rule’s floor. A product cannot be recommended alongside itself, and one pairing may hold only one rule per type.',
        responses: { 201: ok('Rule created'), ...errors },
      },
    },
    '/upsell-rules/{id}': {
      get: { tags: ['Catalog'], ...path('Get a recommendation rule', ''), parameters: idPath },
      patch: { tags: ['Catalog'], ...path('Update a recommendation rule', ''), parameters: idPath },
      delete: {
        tags: ['Catalog'],
        summary: 'Delete a recommendation rule',
        description: 'A genuine delete: rules carry no commercial history of their own, since an accepted suggestion is recorded on the quotation.',
        parameters: idPath,
        responses: { 200: ok('Rule deleted'), ...errors },
      },
    },

    '/negotiations': { get: { tags: ['Negotiations'], ...path('List customer negotiations', ''), parameters: pagination } },
    '/negotiations/{id}/resolve': {
      post: {
        tags: ['Negotiations'],
        summary: 'Accept, reject or counter a negotiation',
        description:
          'ACCEPT applies the agreed terms and recalculates, which is what re-derives risk and can push the quotation back into approval — a customer cannot negotiate their way past governance. REJECT closes the thread on the existing terms. COUNTER puts different terms back to the customer and changes NOTHING on the quotation, so margin, risk and the approval requirement stay as they are until somebody accepts. A thread can be countered repeatedly; roundCount records how many times it has changed hands.',
        parameters: idPath,
        responses: { 200: ok('Resolved, or countered and awaiting the customer'), ...errors },
      },
    },
    '/negotiations/{id}/comments': { post: { tags: ['Negotiations'], ...path('Comment on a negotiation', ''), parameters: idPath } },

    '/exchange-rates': {
      get: {
        tags: ['Insight'],
        summary: 'Published exchange rates',
        description:
          'Rates are FETCHED from a provider and cached; nothing here ever falls back to a hardcoded constant. The response carries the provider, the date that provider published the rates, and a `stale` flag set when the cache aged out and a refresh failed. With nothing cached and no reachable provider the endpoint returns 503 rather than a guess. Pass refresh=true to force a provider read.',
        parameters: [
          { name: 'base', in: 'query', schema: { type: 'string', example: 'USD' } },
          { name: 'refresh', in: 'query', schema: { type: 'boolean' } },
        ],
        responses: { 200: ok('Rate snapshot with its publication date'), ...errors },
      },
    },
    '/exchange-rates/convert': {
      get: {
        tags: ['Insight'],
        summary: 'Convert an amount between currencies',
        description:
          'A pair with neither side as the base is crossed through it, on Decimal, so no rounded intermediate enters the result. Rounding happens once, at the end. A currency with no published rate is refused rather than converted at 1:1.',
        parameters: [
          { name: 'from', in: 'query', required: true, schema: { type: 'string', example: 'USD' } },
          { name: 'to', in: 'query', required: true, schema: { type: 'string', example: 'INR' } },
          { name: 'amount', in: 'query', schema: { type: 'number', example: 2500 } },
        ],
        responses: { 200: ok('Converted amount, with the rate and its date'), ...errors },
      },
    },

    '/deal-health': { get: { tags: ['Insight'], ...path('List deal health records', 'A HIGHER score means MORE risk.'), parameters: pagination } },
    '/deal-health/{id}': {
      get: { tags: ['Insight'], ...path('Deal health for a quotation', 'Recomputed on read, because days stalled changes with time rather than with events.'), parameters: idPath },
    },
    '/anomalies': { get: { tags: ['Insight'], ...path('List anomaly alerts', ''), parameters: pagination } },
    '/anomalies/scan': { post: { tags: ['Insight'], ...path('Scan every open quotation', 'Baselines come from each rep’s own historical discounting.') } },
    '/anomalies/scan/{id}': { post: { tags: ['Insight'], ...path('Scan one quotation', ''), parameters: idPath } },
    '/anomalies/{id}/resolve': { post: { tags: ['Insight'], ...path('Resolve an alert', 'A reason is mandatory.'), parameters: idPath } },
    '/reports/sales': { get: { tags: ['Insight'], ...path('Sales report', 'Pipeline, conversion and won margin, with per-rep aggregation.') } },
    '/reports/quotations': { get: { tags: ['Insight'], ...path('Quotation report', 'Line-level detail with approval and risk context.'), parameters: pagination } },
    '/reports/products': { get: { tags: ['Insight'], ...path('Product report', 'Units, revenue, margin and average discount per product.') } },
    '/reports/discounts': { get: { tags: ['Insight'], ...path('Discount governance report', 'Breach rate by category, tier and rep — where over-discounting is systematic.') } },
    '/reports/dashboard': {
      get: {
        tags: ['Insight'],
        summary: 'Dashboard summary',
        description:
          'Pipeline, receivables, pending approvals and open anomalies. Money is consolidated into displayCurrency by converting each currency at a published rate rather than adding differing currencies together; the response carries that rate’s date, which currencies contributed, and any that had no rate and were therefore excluded. When no rate is available at all, raw per-currency sums are returned with conversion.converted set to false rather than an invented consolidated figure.',
        parameters: [{ name: 'displayCurrency', in: 'query', schema: { type: 'string', example: 'INR' } }],
        responses: { 200: ok('Summary, with the conversion basis used'), ...errors },
      },
    },

    '/portal/auth': {
      post: {
        tags: ['Customer Portal'],
        summary: 'Exchange a one-time token for a portal session',
        description: 'The access token is consumed on use so it cannot be replayed.',
        security: [],
        responses: { 200: ok('Portal session'), ...errors },
      },
    },
    '/portal/me': { get: { tags: ['Customer Portal'], ...path('Current customer', ''), security: [{ portalAuth: [] }] } },
    '/portal/quotations': {
      get: {
        tags: ['Customer Portal'],
        summary: 'List the customer’s own quotations',
        description: 'Scoped to the session’s customer. Internal workflow states are mapped to a neutral vocabulary (PENDING_APPROVAL reads as UNDER_REVIEW).',
        security: [{ portalAuth: [] }],
        responses: { 200: ok('Quotations'), ...errors },
      },
    },
    '/portal/quotations/{id}': {
      get: {
        tags: ['Customer Portal'],
        summary: 'Get a quotation',
        description:
          'Returns prices, discounts and totals. Deliberately withholds the effective discount ceiling, discount excess, blended risk, approval state, cost prices and margin. Another customer’s quotation returns 404, not 403, so the record’s existence is not disclosed.',
        parameters: idPath,
        security: [{ portalAuth: [] }],
        responses: { 200: ok('Customer view of the quotation'), ...errors },
      },
    },
    '/portal/quotations/{id}/negotiations': {
      post: {
        tags: ['Customer Portal'],
        summary: 'Request different terms',
        description: 'A REQUEST only. It changes no commercial term until an internal user accepts it.',
        parameters: idPath,
        security: [{ portalAuth: [] }],
        responses: { 201: ok('Negotiation opened'), ...errors },
      },
    },
    '/portal/negotiations/{id}/comments': { post: { tags: ['Customer Portal'], ...path('Comment on a negotiation', ''), parameters: idPath, security: [{ portalAuth: [] }] } },
    '/portal/negotiations/{id}/respond': {
      post: {
        tags: ['Customer Portal'],
        summary: 'Answer a counter-offer',
        description:
          'ACCEPT applies the countered terms through the same governed recalculation an internal acceptance uses, so the quotation can still be pushed back into approval. COUNTER records a fresh ask and hands the thread back, which is what lets the exchange run for more than one round. Only a thread in COUNTERED accepts this call.',
        parameters: idPath,
        security: [{ portalAuth: [] }],
        responses: { 200: ok('Response recorded'), ...errors },
      },
    },
    '/portal/quotations/{id}/confirm': {
      post: {
        tags: ['Customer Portal'],
        summary: 'Confirm a quotation',
        description: 'Produces a real order, invoice, subscriptions and stock allocation. Refused while the quotation is pending approval.',
        parameters: idPath,
        security: [{ portalAuth: [] }],
        responses: { 200: ok('Confirmed with order reference'), ...errors },
      },
    },
    '/portal/invoices': { get: { tags: ['Customer Portal'], ...path('The customer’s own invoices', ''), security: [{ portalAuth: [] }] } },
    '/portal/invoices/{id}': { get: { tags: ['Customer Portal'], ...path('Get an invoice', ''), parameters: idPath, security: [{ portalAuth: [] }] } },

    '/audit-logs': {
      get: {
        tags: ['Audit'],
        summary: 'Read the audit trail',
        description:
          'Read-only by design: no endpoint can write or delete an audit entry, and a database trigger rejects UPDATE and DELETE on the table. Requires audit:read.',
        parameters: pagination,
        responses: { 200: ok('Audit entries'), ...errors },
      },
    },
  },
} as const;
