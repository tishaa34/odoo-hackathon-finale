import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Check, ChevronsUpDown, Search } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * A select you can type into.
 *
 * A native <select> is the right control for a handful of options and the
 * wrong one for hundreds: finding a customer in a book of sixty means scrolling
 * a list ordered by nothing the reader knows. This keeps the shape of a select
 * — one value, chosen from a list — and adds the search that makes a long list
 * usable.
 *
 * Filtering matches every searchable field, not just the label, so a customer
 * can be found by their contact name or email as readily as by company.
 */
export function Combobox<T>({
  items,
  value,
  onChange,
  getKey,
  getLabel,
  getHint,
  getSearchText,
  placeholder = "Select…",
  searchPlaceholder = "Type to search…",
  emptyText = "Nothing matches that search",
  disabled = false,
  id,
  ariaLabel,
}: {
  items: T[];
  value: string;
  onChange: (value: string) => void;
  getKey: (item: T) => string;
  getLabel: (item: T) => string;
  /** Secondary line under the label — an email, a tier, a SKU. */
  getHint?: (item: T) => string | undefined;
  /** Everything the search should look at. Defaults to label plus hint. */
  getSearchText?: (item: T) => string;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  disabled?: boolean;
  id?: string;
  ariaLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [active, setActive] = useState(0);
  const container = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const listbox = useRef<HTMLUListElement>(null);
  const generatedId = useId();
  const listId = `${id ?? generatedId}-listbox`;

  const selected = items.find((item) => getKey(item) === value);

  const matches = useMemo(() => {
    const needle = search.trim().toLowerCase();
    if (!needle) return items;
    // Every whitespace-separated term must appear somewhere, so "acme gold"
    // narrows rather than widening to everything matching either word.
    const terms = needle.split(/\s+/);
    return items.filter((item) => {
      const haystack = (
        getSearchText?.(item) ?? `${getLabel(item)} ${getHint?.(item) ?? ""}`
      ).toLowerCase();
      return terms.every((term) => haystack.includes(term));
    });
  }, [items, search, getSearchText, getLabel, getHint]);

  // A filtered list is a different list; keeping the old index would leave the
  // highlight on whatever happens to sit at that position now.
  useEffect(() => setActive(0), [search]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (!container.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [open]);

  useEffect(() => {
    if (open) searchInput.current?.focus();
    else setSearch("");
  }, [open]);

  // Keep the highlighted row in view when it is moved by the keyboard.
  // Scrolling is a nicety, and not every environment implements it — jsdom
  // does not — so a missing method must not take the whole list down with it.
  useEffect(() => {
    if (!open) return;
    const row = listbox.current?.querySelector('[data-active="true"]');
    if (row instanceof HTMLElement && typeof row.scrollIntoView === "function") {
      row.scrollIntoView({ block: "nearest" });
    }
  }, [active, open]);

  const commit = (item: T) => {
    onChange(getKey(item));
    setOpen(false);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      setOpen(false);
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
      if (matches.length === 0) return;
      const step = e.key === "ArrowDown" ? 1 : -1;
      setActive((i) => (i + step + matches.length) % matches.length);
      return;
    }
    if (e.key === "Enter" && open) {
      // Only swallow Enter when it is choosing something; otherwise the
      // surrounding form should still submit on it.
      const item = matches[active];
      if (item) {
        e.preventDefault();
        commit(item);
      }
    }
  };

  return (
    <div className="combobox" ref={container} onKeyDown={onKeyDown}>
      <button
        type="button"
        id={id}
        className="combobox-trigger"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-haspopup="listbox"
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
      >
        <span className={cn(!selected && "muted")}>
          {selected ? getLabel(selected) : placeholder}
        </span>
        <ChevronsUpDown size={15} />
      </button>
      {open && (
        <div className="combobox-panel">
          <label className="combobox-search">
            <Search size={15} />
            <input
              ref={searchInput}
              value={search}
              placeholder={searchPlaceholder}
              aria-label={searchPlaceholder}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          <ul className="combobox-list" role="listbox" id={listId} ref={listbox}>
            {matches.map((item, index) => {
              const key = getKey(item);
              const hint = getHint?.(item);
              return (
                <li key={key}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={key === value}
                    data-active={index === active}
                    className="combobox-option"
                    onMouseEnter={() => setActive(index)}
                    onClick={() => commit(item)}
                  >
                    <span>
                      {getLabel(item)}
                      {hint && <small className="block muted">{hint}</small>}
                    </span>
                    {key === value && <Check size={15} />}
                  </button>
                </li>
              );
            })}
            {matches.length === 0 && (
              <li className="combobox-empty">{emptyText}</li>
            )}
          </ul>
        </div>
      )}
    </div>
  );
}
