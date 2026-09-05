import { Component, lazy, Suspense, type ReactNode } from "react";
import { Navigate, Outlet, Route, Routes, Link } from "react-router-dom";
import { hasPermission, useAuth } from "@/stores/auth";
import { useRestoreSession } from "@/hooks/session";
import { Layout } from "@/components/layout";
import { Empty, Loading, Panel } from "@/components/shared";
import { Button } from "@/components/ui/button";
const Auth = lazy(() => import("@/features/auth/auth-page"));
const Dashboard = lazy(() => import("@/features/dashboard/dashboard-page"));
const Quotations = lazy(() => import("@/features/quotations/quotation-list"));
const Builder = lazy(() => import("@/features/quotations/quotation-builder"));
const Approvals = lazy(() => import("@/features/approvals/approvals-page"));
const Fulfillment = lazy(
  () => import("@/features/fulfillment/fulfillment-page"),
);
const Subscriptions = lazy(
  () => import("@/features/billing/subscriptions-page"),
);
const Invoices = lazy(() => import("@/features/billing/invoices-page"));
const Portal = lazy(() => import("@/features/portal/portal-page"));
const Intelligence = lazy(
  () => import("@/features/intelligence/intelligence-page"),
);
const Products = lazy(() => import("@/features/products/products-page"));
const Customers = lazy(() => import("@/features/customers/customers-page"));
const Configuration = lazy(
  () => import("@/features/configuration/configuration-page"),
);
function Guard({
  permission,
  portal = false,
}: {
  permission?: string;
  portal?: boolean;
}) {
  const user = useAuth((s) => s.user);
  if (!user) return <Navigate to="/login" replace />;
  if (portal) return user.role === "CUSTOMER" ? <Outlet /> : <Forbidden />;
  if (user.role === "CUSTOMER") return <Forbidden />;
  return hasPermission(user, permission) ? <Outlet /> : <Forbidden />;
}
function Forbidden() {
  const user = useAuth((s) => s.user);
  return (
    <div className="standalone">
      <Panel>
        <Empty
          title="403 · Access restricted"
          description="Your role does not have access to this page."
        />
        <div className="padded">
          <Button asChild>
            <Link to={user?.role === "CUSTOMER" ? "/portal" : "/dashboard"}>
              Return to your workspace
            </Link>
          </Button>
        </div>
      </Panel>
    </div>
  );
}
function Home() {
  const user = useAuth((s) => s.user);
  return (
    <Navigate
      replace
      to={
        !user ? "/login" : user.role === "CUSTOMER" ? "/portal" : "/dashboard"
      }
    />
  );
}
class ErrorBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? (
      <div className="standalone">
        <Panel>
          <Empty
            title="This view could not be displayed"
            description="Reload the workspace to try again."
          />
          <div className="padded">
            <Button onClick={() => window.location.reload()}>
              Reload workspace
            </Button>
          </div>
        </Panel>
      </div>
    ) : (
      this.props.children
    );
  }
}
export default function App() {
  const restored = useRestoreSession();
  if (!restored) return <Loading />;
  return (
    <ErrorBoundary>
      <Suspense fallback={<Loading />}>
        <Routes>
          <Route path="/" element={<Home />} />
          {["login", "signup", "forgot-password"].map((p) => (
            <Route key={p} path={`/${p}`} element={<Auth />} />
          ))}
          <Route element={<Guard portal />}>
            <Route path="/portal" element={<Portal />} />
            <Route path="/portal/quotations/:id" element={<Portal />} />
          </Route>
          <Route element={<Guard />}>
            <Route element={<Layout />}>
              <Route element={<Guard permission="report:read" />}>
                <Route path="/dashboard" element={<Dashboard />} />
                <Route path="/reports" element={<Intelligence />} />
              </Route>
              <Route element={<Guard permission="quotation:read" />}>
                <Route path="/quotations" element={<Quotations />} />
                <Route path="/quotations/:id" element={<Builder />} />
              </Route>
              <Route element={<Guard permission="quotation:write" />}>
                <Route path="/quotations/new" element={<Builder />} />
              </Route>
              <Route element={<Guard permission="approval:read" />}>
                <Route path="/approvals" element={<Approvals />} />
                <Route path="/approvals/:id" element={<Approvals />} />
              </Route>
              <Route element={<Guard permission="fulfillment:read" />}>
                <Route path="/fulfillment" element={<Fulfillment />} />
                <Route path="/fulfillment/:id" element={<Fulfillment />} />
              </Route>
              <Route element={<Guard permission="subscription:read" />}>
                <Route path="/subscriptions" element={<Subscriptions />} />
                <Route path="/subscriptions/:id" element={<Subscriptions />} />
              </Route>
              <Route element={<Guard permission="invoice:read" />}>
                <Route path="/invoices" element={<Invoices />} />
                <Route path="/invoices/:id" element={<Invoices />} />
              </Route>
              <Route element={<Guard permission="deal_health:read" />}>
                <Route path="/deal-health" element={<Intelligence />} />
              </Route>
              <Route element={<Guard permission="customer:read" />}>
                <Route path="/customers" element={<Customers />} />
                <Route path="/customers/:id" element={<Customers />} />
              </Route>
              {/* A static segment outranks /customers/:id, so "new" reaches
                  the create form rather than a lookup for that id. */}
              <Route element={<Guard permission="customer:write" />}>
                <Route path="/customers/new" element={<Customers />} />
              </Route>
              <Route element={<Guard permission="product:read" />}>
                <Route path="/products" element={<Products />} />
                <Route path="/products/:id" element={<Products />} />
              </Route>
              <Route element={<Guard permission="product:write" />}>
                <Route path="/products/new" element={<Products />} />
              </Route>
              <Route element={<Guard permission="price_list:write" />}>
                <Route path="/price-lists" element={<Configuration />} />
              </Route>
              <Route element={<Guard permission="discount_governance:write" />}>
                <Route
                  path="/configuration/discounts"
                  element={<Configuration />}
                />
              </Route>
              <Route element={<Guard permission="warehouse:write" />}>
                <Route
                  path="/configuration/warehouses"
                  element={<Configuration />}
                />
              </Route>
              <Route element={<Guard permission="config:write" />}>
                <Route
                  path="/configuration/subscription-plans"
                  element={<Configuration />}
                />
                <Route
                  path="/configuration/upsell"
                  element={<Configuration />}
                />
              </Route>
            </Route>
          </Route>
          <Route
            path="*"
            element={
              <div className="standalone">
                <Empty
                  title="404 · Page not found"
                  description="This page may have moved or the link is incorrect."
                />
                <Button asChild>
                  <Link to="/">Go to workspace</Link>
                </Button>
              </div>
            }
          />
        </Routes>
      </Suspense>
    </ErrorBoundary>
  );
}
