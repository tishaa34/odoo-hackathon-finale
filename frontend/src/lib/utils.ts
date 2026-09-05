import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import { format, isValid } from "date-fns";
export const cn = (...values: ClassValue[]) => twMerge(clsx(values));
export const money = (
  value: string | number | null | undefined,
  currency = "USD",
) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency }).format(
    Number(value ?? 0),
  );
export const date = (value?: string | null) =>
  value && isValid(new Date(value))
    ? format(new Date(value), "MMM d, yyyy")
    : "—";
export const label = (value?: string | null) =>
  value
    ? value
        .toLowerCase()
        .replaceAll("_", " ")
        .replace(/\b\w/g, (c) => c.toUpperCase())
    : "—";
