import { useState, type ReactNode } from "react";
import {
  AlertCircle,
  ArrowUpRight,
  Check,
  Inbox,
  LoaderCircle,
} from "lucide-react";
import type { UseQueryResult } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { errorMessage } from "@/lib/api";
import { cn, label } from "@/lib/utils";
import { Button } from "./ui/button";
import { Dialog } from "./ui/dialog";
export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description: string;
  actions?: ReactNode;
}) {
  return (
    <div className="page-heading">
      <div>
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
      <div className="actions">{actions}</div>
    </div>
  );
}
export function Panel({
  title,
  subtitle,
  actions,
  children,
  className,
}: {
  title?: string;
  subtitle?: string;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("panel", className)}>
      {title && (
        <div className="panel-heading">
          <div>
            <h2>{title}</h2>
            {subtitle && <p className="muted">{subtitle}</p>}
          </div>
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}
export function Badge({ value }: { value: string }) {
  const tone = /REJECT|HIGH|CRITICAL|OVERDUE|OVER LIMIT|OVER \+/.test(value)
    ? "danger"
    : /PENDING|NEGOTIATION|RETURN|MEDIUM|PAUSED|AT_RISK|REVIEW/.test(value)
      ? "warning"
      : /APPROVED|CONFIRMED|PAID$|ACTIVE|LOW|HEALTHY|FULFILLED|^OK$/.test(value)
        ? "success"
        : "neutral";
  return (
    <span className={`badge badge-${tone}`}>
      <span className="badge-dot" />
      {label(value)}
    </span>
  );
}
export function DiscountStatus({
  applied,
  allowed,
}: {
  applied: number;
  allowed: number;
}) {
  const excess = Math.round((applied - allowed) * 100) / 100;
  return (
    <div aria-live="polite">
      <Badge value={excess > 0 ? `OVER +${excess} pts` : "OK"} />
      <small className="block muted">
        {applied}% applied / {allowed}% allowed
      </small>
    </div>
  );
}
export function RiskBadge({ level }: { level: string }) {
  return <Badge value={`${level} RISK`} />;
}
export function Loading() {
  return (
    <div role="status" aria-label="Loading" className="loading">
      <div className="skeleton skeleton-title" />
      <div className="stats">
        {[1, 2, 3].map((i) => (
          <div key={i} className="skeleton skeleton-card" />
        ))}
      </div>
      <div className="skeleton skeleton-table" />
      <span className="sr-only">Loading data…</span>
    </div>
  );
}
export function Empty({
  title = "No records yet",
  description = "Records will appear here as your team moves deals forward.",
}: {
  title?: string;
  description?: string;
}) {
  return (
    <div className="empty">
      <Inbox size={30} />
      <h3>{title}</h3>
      <p>{description}</p>
    </div>
  );
}
export function ErrorState({
  error,
  retry,
}: {
  error: unknown;
  retry?: () => void;
}) {
  return (
    <div className="empty" role="alert">
      <AlertCircle size={28} />
      <h3>Unable to load this view</h3>
      <p>{errorMessage(error)}</p>
      {retry && (
        <Button variant="outline" onClick={retry}>
          Try again
        </Button>
      )}
    </div>
  );
}
export function QueryState<T>({
  query,
  children,
}: {
  query: UseQueryResult<T, Error>;
  children: (data: T) => ReactNode;
}) {
  if (query.isPending) return <Loading />;
  if (query.isError)
    return (
      <ErrorState error={query.error} retry={() => void query.refetch()} />
    );
  return children(query.data);
}
export function Stat({
  title,
  value,
  note,
  to,
  icon,
}: {
  title: string;
  value: ReactNode;
  note: string;
  to?: string;
  icon?: ReactNode;
}) {
  const body = (
    <>
      <div className="stat-top">
        <span>{title}</span>
        <span className="stat-icon">{icon}</span>
      </div>
      <strong>{value}</strong>
      <div className="stat-note">
        {note}
        {to && <ArrowUpRight size={16} />}
      </div>
    </>
  );
  return to ? (
    <Link className="stat" to={to}>
      {body}
    </Link>
  ) : (
    <div className="stat">{body}</div>
  );
}
export function Notice({
  children,
  tone = "info",
}: {
  children: ReactNode;
  tone?: "info" | "warning";
}) {
  return (
    <div className={`notice notice-${tone}`}>
      <AlertCircle size={18} />
      <div>{children}</div>
    </div>
  );
}
export function ConfirmAction({
  title,
  description,
  onConfirm,
  pending,
  reasonRequired = false,
  variant = "outline",
  children,
  disabled = false,
}: {
  title: string;
  description: string;
  onConfirm: (reason: string) => Promise<unknown>;
  pending: boolean;
  reasonRequired?: boolean;
  variant?: "default" | "outline" | "destructive";
  children?: ReactNode;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  return (
    <>
      <Button
        variant={variant}
        disabled={disabled || pending}
        onClick={() => setOpen(true)}
      >
        {children ?? title}
      </Button>
      <Dialog
        open={open}
        onOpenChange={(v) => {
          if (!pending) setOpen(v);
        }}
        title={title}
        description={description}
      >
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              await onConfirm(reason);
              setOpen(false);
              setReason("");
            } catch {
              /* Mutation feedback is shown by the action hook. */
            }
          }}
        >
          <label className="field">
            {reasonRequired ? "Reason (required)" : "Note (optional)"}
            <textarea
              required={reasonRequired}
              minLength={reasonRequired ? 1 : undefined}
              maxLength={500}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          <div className="dialog-actions">
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => setOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={pending || (reasonRequired && !reason.trim())}
            >
              {pending ? <LoaderCircle className="spin" size={16} /> : null}
              {pending ? "Saving…" : title}
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
export function Timeline({
  steps,
}: {
  steps: { title: string; complete: boolean; current?: boolean }[];
}) {
  return (
    <ol className="timeline">
      {steps.map((s, i) => (
        <li
          key={`${s.title}-${i}`}
          className={s.complete ? "complete" : s.current ? "current" : ""}
        >
          <span>{s.complete ? <Check size={16} /> : i + 1}</span>
          <div>
            {s.title}
            <small>
              {s.complete ? "Complete" : s.current ? "In progress" : "Upcoming"}
            </small>
          </div>
        </li>
      ))}
    </ol>
  );
}
