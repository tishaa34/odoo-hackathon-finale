import { useState, type ReactNode } from "react";
import {
  AlertCircle,
  ArrowUpRight,
  Check,
  FileDown,
  FileSpreadsheet,
  Inbox,
  LoaderCircle,
} from "lucide-react";
import { toast } from "sonner";
import type { UseQueryResult } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { errorMessage } from "@/lib/api";
import { exportPdf, exportXls, type ExportDocument } from "@/lib/export";
import { cn, label } from "@/lib/utils";
import type { Shipment } from "@/types";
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
  // INACTIVE is matched before ACTIVE, and ACTIVE is anchored on a word
  // boundary, so "INACTIVE" reads as a warning rather than borrowing the
  // green that its "ACTIVE" substring would otherwise earn it.
  const tone = /REJECT|HIGH|CRITICAL|OVERDUE|OVER LIMIT|OVER \+/.test(value)
    ? "danger"
    : /INACTIVE|PENDING|NEGOTIATION|RETURN|MEDIUM|PAUSED|AT_RISK|REVIEW/.test(
          value,
        )
      ? "warning"
      : /APPROVED|CONFIRMED|PAID$|\bACTIVE\b|LOW|HEALTHY|FULFILLED|^OK$/.test(
            value,
          )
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

/**
 * What a change request actually covers.
 *
 * A request either re-prices one line or re-prices the entire quotation, and
 * the two are answered very differently. Previously the scope had to be
 * inferred from whether a product name was printed where the heading went, so
 * it is now stated in words on both the internal thread and the customer's
 * own copy of it.
 */
export function NegotiationScope({
  productName,
}: {
  productName?: string | null;
}) {
  return (
    <p className="negotiation-scope">
      <strong>
        {productName
          ? "Requested change for a single product"
          : "Requested change for the whole quotation"}
      </strong>
      {productName && <span className="muted"> · {productName}</span>}
    </p>
  );
}

/**
 * How far an order has physically travelled. Derived by the backend from the
 * allocations themselves, so a part-shipped order says so everywhere it
 * appears rather than each screen guessing from an order status column.
 */
export const SHIPMENT_LABEL: Record<string, string> = {
  NOT_SHIPPED: "Not shipped",
  PARTIALLY_SHIPPED: "Partially shipped",
  FULLY_SHIPPED: "Fully shipped",
};

const SHIPMENT_TONE: Record<string, string> = {
  NOT_SHIPPED: "neutral",
  PARTIALLY_SHIPPED: "warning",
  FULLY_SHIPPED: "success",
};

/**
 * Written directly rather than through <Badge>, whose tone comes from pattern
 * matching the label it displays. "Not shipped" and "Partially shipped" would
 * both fall through to neutral there, which is exactly the distinction this
 * is for.
 */
export function ShipmentBadge({ shipment }: { shipment?: Shipment }) {
  if (!shipment) return <span className="muted">—</span>;
  return (
    <div>
      <span className={`badge badge-${SHIPMENT_TONE[shipment.state]}`}>
        <span className="badge-dot" />
        {SHIPMENT_LABEL[shipment.state]}
      </span>
      {shipment.unitsAllocated > 0 && (
        <small className="block muted">
          {shipment.unitsShipped}/{shipment.unitsAllocated} units shipped
          {shipment.unitsBackordered > 0 &&
            ` · ${shipment.unitsBackordered} backordered`}
        </small>
      )}
    </div>
  );
}

/**
 * The PDF / XLS pair. The document is built lazily on click so an export
 * always reflects the filters in force at that moment, not at render time.
 */
export function ExportActions({
  document,
  size = "default",
}: {
  document: () => ExportDocument;
  size?: "default" | "sm";
}) {
  return (
    <div className="actions">
      <Button
        variant="outline"
        size={size}
        onClick={() => {
          // Rendered into a hidden same-origin iframe, so there is nothing for
          // a pop-up blocker to stop. A failure here means the page itself is
          // in a bad state, which is worth saying rather than swallowing.
          if (!exportPdf(document()))
            toast.error("The document could not be prepared. Reload the page and try again.");
        }}
      >
        <FileDown size={16} />
        Export PDF
      </Button>
      <Button
        variant="outline"
        size={size}
        onClick={() => {
          exportXls(document());
          toast.success("Spreadsheet downloaded");
        }}
      >
        <FileSpreadsheet size={16} />
        Export XLS
      </Button>
    </div>
  );
}
