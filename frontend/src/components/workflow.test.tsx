import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi } from "vitest";
import { DiscountStatus, RiskBadge, Timeline, ConfirmAction } from "./shared";
import { hasPermission } from "@/stores/auth";
import type { User } from "@/types";
describe("commercial review UI", () => {
  it("shows the exact category discount breach immediately", () => {
    const { rerender } = render(<DiscountStatus applied={12} allowed={15} />);
    expect(screen.getByText("Ok")).toBeInTheDocument();
    rerender(<DiscountStatus applied={18} allowed={10} />);
    expect(screen.getByText("Over +8 Pts")).toBeInTheDocument();
    expect(screen.getByText("18% applied / 10% allowed")).toBeInTheDocument();
  });
  it("communicates risk with text, not only color", () => {
    render(<RiskBadge level="HIGH" />);
    expect(screen.getByText("High Risk")).toBeVisible();
  });
  it("renders only the supplied approval stages", () => {
    render(
      <Timeline
        steps={[
          { title: "Submitted", complete: true },
          { title: "Sales Manager", complete: false, current: true },
        ]}
      />,
    );
    expect(screen.getByText("In progress")).toBeVisible();
    expect(screen.queryByText("Finance")).not.toBeInTheDocument();
  });
  it("requires a reason and waits for confirmation", async () => {
    const user = userEvent.setup();
    const act = vi.fn().mockResolvedValue(undefined);
    render(
      <ConfirmAction
        title="Reject"
        description="Reject this quote"
        pending={false}
        reasonRequired
        onConfirm={act}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Reject" }));
    const buttons = screen.getAllByRole("button", { name: "Reject" });
    expect(buttons.at(-1)).toBeDisabled();
    await user.type(screen.getByRole("textbox"), "Terms outside policy");
    await user.click(screen.getAllByRole("button", { name: "Reject" }).at(-1)!);
    expect(act).toHaveBeenCalledWith("Terms outside policy");
  });
});
describe("permissions", () => {
  const user: User = {
    id: "rep",
    name: "Rep",
    email: "rep@example.test",
    role: "SALES_REP",
    permissions: ["quotation:read", "quotation:write"],
  };
  it("requires explicit grants even for an admin role", () => {
    expect(hasPermission(user, "quotation:write")).toBe(true);
    expect(hasPermission(user, "config:write")).toBe(false);
    expect(hasPermission({ ...user, role: "ADMIN" }, "config:write")).toBe(
      false,
    );
  });
  it("never allows customers onto the internal surface", () => {
    expect(hasPermission({ ...user, role: "CUSTOMER" }, "quotation:read")).toBe(
      false,
    );
    expect(hasPermission(null)).toBe(false);
  });
});
