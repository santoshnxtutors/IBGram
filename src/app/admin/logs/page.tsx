import { redirect } from "next/navigation";

import { requireCapability } from "../_lib/access";

export const dynamic = "force-dynamic";
export const metadata = { title: "Logs | IB Gram Admin" };

/**
 * The door itself.
 *
 * `/admin/logs` is where a half-remembered URL and an old bookmark land, so it
 * resolves rather than 404s — but only for somebody who may be here. The gate
 * runs BEFORE the redirect on purpose: redirecting first would tell a person
 * without `logs.view` that there is an overview to be refused at, which is
 * exactly what deny-by-404 exists to avoid.
 *
 * It redirects instead of rendering the overview so that no navigation href is
 * a prefix of another one — two rail items highlighting at once is a bug this
 * console has shipped before.
 */
export default async function LogsIndexPage() {
  await requireCapability("logs.view");
  redirect("/admin/logs/overview/");
}
