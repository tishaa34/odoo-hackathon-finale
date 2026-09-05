import { useState } from "react";
import {
  Link,
  NavLink,
  Outlet,
  useLocation,
  useNavigate,
} from "react-router-dom";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import {
  Bell,
  ChevronDown,
  ChevronsLeft,
  Command,
  LogOut,
  Menu,
  Search,
  ShieldCheck,
} from "lucide-react";
import { hasPermission, useAuth } from "@/stores/auth";
import { queryClient } from "@/lib/api";
import { authApi } from "@/services";
import { label } from "@/lib/utils";
import { Button } from "./ui/button";
import { Dialog } from "./ui/dialog";
import { navigation } from "./navigation";
export function Brand() {
  return (
    <Link to="/" className="brand">
      <span className="brand-mark">
        <Command size={22} />
      </span>
      <span>
        DealFlow<span className="brand-number">360</span>
      </span>
    </Link>
  );
}
export function Layout() {
  const user = useAuth((s) => s.user);
  const [mobile, setMobile] = useState(false);
  const [compact, setCompact] = useState(false);
  const [search, setSearch] = useState("");
  const navigate = useNavigate();
  const location = useLocation();
  const current = navigation
    .flatMap((g) => g.items)
    .find((i) => location.pathname.startsWith(i.path));
  const logout = async () => {
    try {
      await authApi.logout();
    } finally {
      useAuth.getState().clear();
      queryClient.clear();
      navigate("/login");
    }
  };
  const nav = (
    <>
      <div className="sidebar-brand">
        <Brand />
      </div>
      <div className="workspace-label">
        <span className="workspace-icon">D</span>
        <div>
          Sales workspace<small>DealFlow360</small>
        </div>
      </div>
      <nav aria-label="Main navigation">
        {navigation.map((g) => {
          const items = g.items.filter(
            (i) =>
              hasPermission(user, i.permission) &&
              !i.hideForRoles?.includes(user?.role ?? ""),
          );
          return items.length ? (
            <div className="nav-group" key={g.group}>
              <p>{g.group}</p>
              {items.map((item) => (
                <NavLink
                  key={item.path}
                  to={item.path}
                  onClick={() => setMobile(false)}
                  title={item.title}
                  className={({ isActive }) =>
                    `nav-item ${isActive ? "active" : ""}`
                  }
                >
                  <item.icon size={18} />
                  <span>{item.title}</span>
                </NavLink>
              ))}
            </div>
          ) : null;
        })}
      </nav>
      <div className="sidebar-bottom">
        <ShieldCheck size={18} />
        <span>
          Governed. Connected.<small>Every deal, under control.</small>
        </span>
      </div>
    </>
  );
  return (
    <div className={`app-shell ${compact ? "compact" : ""}`}>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <aside className="sidebar">
        {nav}
        <Button
          variant="ghost"
          className="collapse-button"
          aria-label="Toggle compact sidebar"
          onClick={() => setCompact(!compact)}
        >
          <ChevronsLeft size={17} />
          <span>Collapse sidebar</span>
        </Button>
      </aside>
      <Dialog open={mobile} onOpenChange={setMobile} title="Navigation" drawer>
        {nav}
      </Dialog>
      <div className="workspace">
        <header className="topbar">
          <div className="actions">
            <Button
              variant="ghost"
              size="icon"
              className="mobile-menu"
              aria-label="Open navigation"
              onClick={() => setMobile(true)}
            >
              <Menu size={21} />
            </Button>
            <span className="breadcrumb">
              Workspace <span>/</span>{" "}
              <strong>{current?.title ?? "Overview"}</strong>
            </span>
          </div>
          <div className="header-tools">
            <form
              className="global-search"
              onSubmit={(e) => {
                e.preventDefault();
                navigate(`/quotations?search=${encodeURIComponent(search)}`);
              }}
            >
              <Search size={16} />
              <input
                placeholder="Search quotations…"
                aria-label="Global quotation search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              <kbd>↵</kbd>
            </form>
            {hasPermission(user, "deal_health:read") && (
              <Button asChild variant="ghost" size="icon">
                <Link to="/deal-health" aria-label="View deal alerts">
                  <Bell size={19} />
                </Link>
              </Button>
            )}
            <div className="header-divider" />
            <DropdownMenu.Root>
              <DropdownMenu.Trigger className="profile-trigger">
                <span className="avatar">
                  {user?.name
                    .split(" ")
                    .map((v) => v[0])
                    .slice(0, 2)
                    .join("")}
                </span>
                <span className="profile-name">
                  {user?.name}
                  <small>{label(user?.role)}</small>
                </span>
                <ChevronDown size={15} />
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content className="dropdown" align="end">
                  <DropdownMenu.Label>{user?.email}</DropdownMenu.Label>
                  <DropdownMenu.Separator />
                  <DropdownMenu.Item onSelect={() => void logout()}>
                    <LogOut size={16} />
                    Log out
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          </div>
        </header>
        <main id="main" className="main-content" tabIndex={-1}>
          <Outlet />
        </main>
        <footer className="app-footer">
          DealFlow360 <span>Sales operations, working together.</span>
        </footer>
      </div>
    </div>
  );
}
