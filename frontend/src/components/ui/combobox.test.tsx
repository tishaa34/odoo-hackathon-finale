import { useState } from "react";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect } from "vitest";
import { Combobox } from "./combobox";

interface Row {
  id: string;
  company: string;
  contact: string;
  email: string;
}

const CUSTOMERS: Row[] = [
  { id: "1", company: "Acme Corporation", contact: "Dev Gupta", email: "buying@acme.test" },
  { id: "2", company: "Beta Industries", contact: "Elena Moreau", email: "ops@beta.test" },
  { id: "3", company: "Cirrus Logistics", contact: "Hana Tanaka", email: "finance@cirrus.test" },
  { id: "4", company: "Delta Health Group", contact: "Omar Ibrahim", email: "buying@delta.test" },
];

function Harness() {
  const [value, setValue] = useState("");
  return (
    <>
      <Combobox
        ariaLabel="Customer"
        items={CUSTOMERS}
        value={value}
        onChange={setValue}
        getKey={(c) => c.id}
        getLabel={(c) => c.company}
        getHint={(c) => c.email}
        getSearchText={(c) => `${c.company} ${c.contact} ${c.email}`}
        placeholder="Select a customer"
        searchPlaceholder="Search by company, contact or email…"
        emptyText="No customer matches that search"
      />
      <output>{value || "none"}</output>
    </>
  );
}

const openList = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole("combobox", { name: "Customer" }));
  return screen.getByRole("listbox");
};

describe("searchable select", () => {
  it("shows every option until the search narrows it", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const list = await openList(user);
    expect(within(list).getAllByRole("option")).toHaveLength(4);

    await user.type(screen.getByPlaceholderText(/search by company/i), "cirr");
    expect(within(list).getAllByRole("option")).toHaveLength(1);
    expect(within(list).getByRole("option")).toHaveTextContent("Cirrus Logistics");
  });

  it("finds a customer by contact name and by email, not just the label", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const list = await openList(user);
    const search = screen.getByPlaceholderText(/search by company/i);

    // The label is the company, so neither of these appears in it.
    await user.type(search, "Omar");
    expect(within(list).getByRole("option")).toHaveTextContent("Delta Health Group");

    await user.clear(search);
    await user.type(search, "ops@beta");
    expect(within(list).getByRole("option")).toHaveTextContent("Beta Industries");
  });

  it("requires every term to match, so extra words narrow rather than widen", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const list = await openList(user);

    await user.type(screen.getByPlaceholderText(/search by company/i), "acme dev");
    expect(within(list).getAllByRole("option")).toHaveLength(1);
    expect(within(list).getByRole("option")).toHaveTextContent("Acme Corporation");
  });

  it("says so when nothing matches, rather than showing an empty box", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await openList(user);

    await user.type(screen.getByPlaceholderText(/search by company/i), "zzzz");
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    expect(screen.getByText("No customer matches that search")).toBeVisible();
  });

  it("reports the chosen id and closes", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await openList(user);

    await user.click(screen.getByRole("option", { name: /Beta Industries/ }));
    // The caller receives the id, not the label it was chosen by.
    expect(screen.getByRole("status")).toHaveTextContent("2");
    expect(screen.getByRole("combobox", { name: "Customer" })).toHaveTextContent(
      "Beta Industries",
    );
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("can be driven from the keyboard", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await openList(user);

    // First match is highlighted; one step down selects the second.
    await user.keyboard("{ArrowDown}{Enter}");
    expect(screen.getByRole("combobox", { name: "Customer" })).toHaveTextContent(
      "Beta Industries",
    );
  });

  it("keeps the filter out of the way once reopened", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await openList(user);
    await user.type(screen.getByPlaceholderText(/search by company/i), "delta");
    await user.click(screen.getByRole("option", { name: /Delta Health/ }));

    // Reopening with the previous search still applied would hide every other
    // customer and read as data loss.
    const list = await openList(user);
    expect(within(list).getAllByRole("option")).toHaveLength(4);
  });
});
