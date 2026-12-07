"use client";

/**
 * Chooses between the maintenance notice and the page, by path.
 *
 * The `(dashboard)` layout is a server component and cannot read the pathname,
 * which is why the swap could not stay there once it needed to spare the
 * classroom. Same reason `DashboardFrame` exists and for the same mechanism.
 *
 * The notice arrives as a prop, already built upstream. That keeps this file
 * free of every import but `next/navigation` — a `"use client"` module in this
 * route group must never value-import anything that reaches `server-only`, and
 * the cheapest way to honour that is to import almost nothing.
 */

import type { ReactNode } from "react";
import { usePathname } from "next/navigation";

import { maintenanceApplies } from "./maintenance-scope";

export function MaintenanceGate({ notice, children }: { notice: ReactNode; children: ReactNode }) {
  const path = usePathname();

  return <>{maintenanceApplies(path) ? notice : children}</>;
}
