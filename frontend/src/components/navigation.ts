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
  Tags,
  Settings2,
  Warehouse,
  ListChecks,
  Sparkles,
} from "lucide-react";
export const navigation = [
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
