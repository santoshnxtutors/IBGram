import { providerDef } from "@/lib/integrations/providers";

import { AdminShell } from "../_components/AdminShell";
import { AdminEmptyState, AdminPageHeader } from "../_components/AdminPrimitives";
import { requireCapability } from "../_lib/access";
import { loadIntegrations } from "../_lib/integrations-admin";
import { MetricRail, Panel, Section } from "../_ui/page-shell";
import { IntegrationsClient, type ClientIntegration } from "./IntegrationsClient";

export const dynamic = "force-dynamic";
export const metadata = { title: "Integrations | IB Gram Admin" };

/**
 * The integrations hub.
 *
 * There are 73 secrets in `.env` on this project and a Google Search Console
 * siteOwner key — `Iamuseragent.json` — sitting as a loose file in the repo
 * root, which means it is in git history and on every developer's laptop. This
 * page is where they go instead: encrypted at rest, write-only, with an owner
 * and an audit row per change.
 *
 * Every provider is listed whether or not anybody has configured it,
 * because the question this page exists to answer is which ones are STILL in
 * `.env` — and a hub that only lists what is already migrated cannot answer it.
 *
 * Every row carries `envNames`, so the overlap is visible: while a provider is
 * half-moved, the environment variable is still the one in use.
 */
export default async function IntegrationsPage() {
  // The gate is the first statement, before anything is read. `loadIntegrations`
  // holds the same one — the two are not redundant: the loader is also called
  // by the server actions, and this one is what `page-gates.test.ts` reads, so
  // the protection is visible in the page rather than one import away.
  // `getStaffContext` is memoised per request, so this costs no extra query.
  await requireCapability("integrations.manage");

  const { rows, keyProblem, loadError } = await loadIntegrations();

  if (loadError) {
    return (
      <AdminShell>
        <AdminPageHeader
          eyebrow="System"
          title="Integrations"
          description="Credentials for every third party this platform depends on."
        />
        <AdminEmptyState title="Integrations are not set up on this environment yet" detail={loadError} />
      </AdminShell>
    );
  }

  const configured = rows.filter((row) => row.exists);
  const healthy = configured.filter((row) => row.lastCheckOk === true);
  const failing = configured.filter((row) => row.lastCheckOk === false);
  const untested = configured.filter((row) => row.lastCheckOk === null);
  // Only a provider something reads from this store can be moved off `.env`.
  // For the rest a row is a tested copy, and "remove the variable" would take
  // the feature down — payments, for Razorpay.
  const readsRow = (key: string) => Boolean(providerDef(key)?.readAtRuntime);
  // Read from here first, but something else still takes the variables from
  // .env — so "remove the variable" would break that something.
  const envStillNeededBy = (key: string) => providerDef(key)?.envStillNeededBy ?? null;
  const stillInEnv = rows.filter(
    (row) => !row.exists && row.envNames.length > 0 && readsRow(row.key) && !envStillNeededBy(row.key),
  );
  const envOnly = rows.filter((row) => row.envNames.length > 0 && !readsRow(row.key));
  const keepEnv = rows.filter((row) => row.envNames.length > 0 && readsRow(row.key) && envStillNeededBy(row.key));

  const forClient: ClientIntegration[] = rows.map((row) => ({
    key: row.key,
    name: row.name,
    blurb: row.blurb,
    probeDescription: row.probeDescription,
    envNames: row.envNames,
    readAtRuntime: readsRow(row.key),
    envStillNeededBy: envStillNeededBy(row.key),
    exists: row.exists,
    status: row.status,
    config: row.config,
    configFields: row.configFields,
    secrets: row.secrets,
    gaps: row.gaps,
    // Dates are serialised here rather than passed as Date objects: a client
    // prop crosses the RSC boundary, and an ISO string renders the same on
    // both sides of it.
    lastCheckAt: row.lastCheckAt?.toISOString() ?? null,
    lastCheckOk: row.lastCheckOk,
    lastError: row.lastError,
    rotatedAt: row.rotatedAt?.toISOString() ?? null,
    secretsUnreadable: row.secretsUnreadable,
  }));

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="System"
        title="Integrations"
        description="Every third party this platform depends on, with its credentials encrypted at rest. A secret can be written here and never read back — not by this page, not by the API, not in an error message."
      />

      <MetricRail
        metrics={[
          { label: "Providers", value: rows.length },
          { label: "Set up here", value: configured.length },
          { label: "Healthy", value: healthy.length },
          { label: "Failing", value: failing.length === 0 ? "none" : failing.length },
          { label: "Never tested", value: untested.length === 0 ? "none" : untested.length },
        ]}
      />

      {keyProblem && (
        <Panel>
          <p style={{ color: "var(--ac-danger)", fontWeight: 600, margin: 0 }}>{keyProblem}</p>
          <p style={{ color: "var(--ac-ink-2)", marginTop: "8px", marginBottom: 0 }}>
            Until that is set, nothing on this page can be saved or tested. There is deliberately no plaintext
            fallback: writing a live payment-gateway secret into a database column in the clear would be worse than
            the feature not working.
          </p>
        </Panel>
      )}

      {failing.length > 0 && (
        <Panel>
          <p style={{ color: "var(--ac-danger)", fontWeight: 600, margin: 0 }}>
            {failing.length === 1
              ? `${failing[0].name} failed its last connection test.`
              : `${failing.length} providers failed their last connection test: ${failing.map((row) => row.name).join(", ")}.`}
          </p>
        </Panel>
      )}

      {stillInEnv.length > 0 && (
        <Panel>
          <p style={{ color: "var(--ac-ink-2)", margin: 0 }}>
            {stillInEnv.length === 1 ? "One provider is" : `${stillInEnv.length} providers are`} still reading
            credentials from <code>.env</code> and have no row here:{" "}
            {stillInEnv.map((row) => row.name).join(", ")}. Moving one is four steps — save it here, test it, switch
            it on, then remove the variable from the environment. A saved row starts switched off, and while it is
            off the app keeps using <code>.env</code>.
          </p>
        </Panel>
      )}

      {envOnly.length > 0 && (
        <Panel>
          <p style={{ color: "var(--ac-ink-2)", margin: 0 }}>
            Nothing in the app reads {envOnly.map((row) => row.name).join(", ")} from this page yet; they still run on{" "}
            <code>.env</code>. A row here for one of them is a stored, tested copy, so keep those environment
            variables.
          </p>
        </Panel>
      )}

      {keepEnv.length > 0 && (
        <Panel>
          <p style={{ color: "var(--ac-ink-2)", margin: 0 }}>
            The app reads {keepEnv.map((row) => row.name).join(" and ")} from this page first, so a rotation here
            takes effect at once — but keep their <code>.env</code> variables set: {keepEnv.map((row) => envStillNeededBy(row.key)).join("; and ")}.
          </p>
        </Panel>
      )}

      <Section label="Every provider">
        <IntegrationsClient integrations={forClient} readOnly={keyProblem} />
      </Section>
    </AdminShell>
  );
}
