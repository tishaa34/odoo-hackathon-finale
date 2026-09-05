import { useQuery } from "@tanstack/react-query";
import { forwardRef, type ComponentProps } from "react";
import { currencyApi } from "@/services";

export const CurrencySelect = forwardRef<
  HTMLSelectElement,
  ComponentProps<"select">
>(function CurrencySelect(props, ref) {
  const currencies = useQuery({
    queryKey: ["currencies"],
    queryFn: currencyApi.currencies,
    staleTime: Infinity,
  });
  // Keep saved values visible while reference data loads or is unavailable.
  const options = [
    ...new Set([
      String(props.value ?? props.defaultValue ?? "USD"),
      ...(currencies.data ?? ["USD", "EUR", "GBP", "INR"]),
    ]),
  ];
  return (
    <select {...props} ref={ref}>
      {options.map((c) => (
        <option key={c} value={c}>
          {c}
        </option>
      ))}
    </select>
  );
});
