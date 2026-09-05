import React from "react";
import ReactDOM from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter } from "react-router-dom";
import { Toaster } from "sonner";
import { queryClient } from "@/lib/api";
import App from "./app";
import "./styles.css";

/**
 * NUMBER FIELDS ARE TYPED, NOT STEPPED
 * ====================================
 *
 * The spinner arrows are hidden in CSS; these two listeners close the other
 * routes to the same accidental edit. Up/Down on a focused number input steps
 * its value, and so does the scroll wheel over one — which means scrolling a
 * long quotation past a focused quantity field silently rewrites it.
 *
 * Registered once on the document in the capture phase, so every numeric
 * field in the app is covered without each one wiring up its own handler.
 * Explicit typing, paste and programmatic changes are untouched.
 */
document.addEventListener(
  "keydown",
  (event) => {
    const target = event.target as HTMLElement | null;
    if (
      (event.key === "ArrowUp" || event.key === "ArrowDown") &&
      target instanceof HTMLInputElement &&
      target.type === "number"
    )
      event.preventDefault();
  },
  true,
);
document.addEventListener(
  "wheel",
  (event) => {
    const target = event.target as HTMLElement | null;
    if (
      target instanceof HTMLInputElement &&
      target.type === "number" &&
      document.activeElement === target
    )
      target.blur();
  },
  { capture: true, passive: true },
);

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
      <Toaster richColors position="bottom-right" closeButton />
    </QueryClientProvider>
  </React.StrictMode>,
);
