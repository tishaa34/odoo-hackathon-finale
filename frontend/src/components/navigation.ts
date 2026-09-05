import {
  LayoutDashboard,
  FileText,
  ShieldCheck,
  Truck,
  RefreshCw,
  Receipt,
  HeartPulse,
  ChartNoAxesCombined,
  Package,
  Contact,
  Tags,
  Settings2,
  Warehouse,
  ListChecks,
  Sparkles,
} from "lucide-react";
/**
 * A sidebar entry is shown when the user holds `permission` AND their role is
 * not listed in `hideForRoles`.
 *
 * The two are separate on purpose. Permission answers "may they?", which the
 * API also enforces; hideForRoles answers "is this their job?", which only the
 * UI can answer. An admin may act on any approval, but the approval queue is
 * not an admin's daily work, so putting it in their sidebar buries the screens
 * that are — and a rep whose quotation is in approval is told so on the
 * quotation itself.
 */
export interface NavigationItem {
  title: string;
  path: string;
  permission: string;
  icon: typeof LayoutDashboard;
  hideForRoles?: string[];
}
export const navigation: { group: string; items: NavigationItem[] }[] = [
  {
    group: "Sales",
    items: [
      {
        title: "Dashboard",
        path: "/dashboard",
        permission: "report:read",
        icon: LayoutDashboard,
      },
      {
        title: "Quotations",
        path: "/quotations",
        permission: "quotation:read",
        icon: FileText,
      },
      {
        title: "Approvals",
        path: "/approvals",
        permission: "approval:read",
        icon: ShieldCheck,
        // The queue belongs to the roles that decide on it. A rep holds no
        // approval permission at all; an admin holds every permission, so
        // only this keeps the entry out of their sidebar.
        hideForRoles: ["ADMIN", "SALES_REP"],
      },
    ],
  },
  {
    group: "Operations",
    items: [
      {
        title: "Fulfillment",
        path: "/fulfillment",
        permission: "fulfillment:read",
        icon: Truck,
      },
      {
        title: "Subscriptions",
        path: "/subscriptions",
        permission: "subscription:read",
        icon: RefreshCw,
      },
      {
        title: "Invoices",
        path: "/invoices",
        permission: "invoice:read",
        icon: Receipt,
      },
    ],
  },
  {
    group: "Intelligence",
    items: [
      {
        title: "Deal Health",
        path: "/deal-health",
        permission: "deal_health:read",
        icon: HeartPulse,
      },
      {
        title: "Reports",
        path: "/reports",
        permission: "report:read",
        icon: ChartNoAxesCombined,
      },
    ],
  },
  {
    group: "Administration",
    items: [
      {
        title: "Customers",
        path: "/customers",
        permission: "customer:write",
        icon: Contact,
        // Every internal role can read the customer book, but signing an
        // account up is the job of the person who owns the relationship —
        // the admin who administers the tenant and the rep who won the deal.
        // Managers, finance and operations reach a customer through the
        // quotation they are working on instead.
        hideForRoles: ["SALES_MANAGER", "FINANCE", "OPERATIONS"],
      },
      {
        title: "Products",
        path: "/products",
        permission: "product:read",
        icon: Package,
      },
      {
        title: "Price Lists",
        path: "/price-lists",
        permission: "price_list:write",
        icon: Tags,
      },
      {
        title: "Discount & Approval",
        path: "/configuration/discounts",
        permission: "discount_governance:write",
        icon: Settings2,
      },
      {
        title: "Warehouses",
        path: "/configuration/warehouses",
        permission: "warehouse:write",
        icon: Warehouse,
      },
      {
        title: "Subscription Plans",
        path: "/configuration/subscription-plans",
        permission: "config:write",
        icon: ListChecks,
      },
      {
        title: "Upsell / Cross-sell",
        path: "/configuration/upsell",
        permission: "config:write",
        icon: Sparkles,
      },
    ],
  },
];
