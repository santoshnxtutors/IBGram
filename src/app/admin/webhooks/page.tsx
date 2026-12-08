import Link from "next/link";

import { AdminShell } from "../_components/AdminShell";
import { AdminEmptyState, AdminPageHeader } from "../_components/AdminPrimitives";
import { PROVIDERS, isIntegrationKey, providerDef, type IntegrationKey } from "@/lib/integrations/providers";

import { requireCapability } from "../_lib/access";
import {
  DELIVERY_PAGE_SIZE,
  loadDeliveries,
  type DeliveryFilter,
  type DeliveryRow,
} from "../_lib/integrations-admin";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { StatusDot, Timestamp } from "../_ui/marks";
import { MetricRail, Panel, Section } from "../_ui/page-shell";
import { ReplayButton } from "./ReplayButton";

export const dynamic = "force-dynamic";
export const metadata = { title: "Webhook inbox | IB Gram Admin" };

/**
 * The webhook inbox.
 *
 * A dropped Razorpay webhook is a payment that silently never recorded, and
 * until this existed there was no way to see one: the Razorpay route answers
 * 401 to a bad signature and kept no record, so a webhook secret rotated on one
 * side and not the other looked exactly like Razorpay never calling. You found
 * out from the customer.
 *
 * So every delivery is a row — including the ones that were refused. "We
 * received it and rejected it" is a different fact from "we never received it",
 * and the `signatureOk` column is the one that tells them apart.
 *
 * The raw body is stored but is NOT rendered here, only its size. A webhook
 * payload carries a customer's name, email and amount; putting it on a page
 * would undo the masking rules every other surface in this console follows.
 */

const STATUS_TONE: Record<string, { tone: "ok" | "warn" | "danger" | "idle" | "info"; label: string }> = {
  received: { tone: "ok", label: "Handled" },
  ok: { tone: "ok", label: "OK" },
  // Refused at the door. Nothing was acted on, and nothing will be.
  rejected: { tone: "warn", label: "Signature refused" },
  // Verified, then the handler threw. This is the one that costs money.
  failed: { tone: "danger", label: "Failed" },
};

const COLUMNS: Array<LedgerColumn<DeliveryRow>> = [
  {
    key: "source",
    header: "Provider",
    width: "9rem",
    primary: true,
    cell: (row) => `${row.sourceName} ${row.direction === "in" ? "→" : "←"}`,
  },
  { key: "kind", header: "Event", width: "12rem", cell: (row) => row.kind },
  {
    key: "status",
    header: "Outcome",
    width: "10rem",
    cell: (row) => {
      const mark = STATUS_TONE[row.status] ?? { tone: "idle" as const, label: row.status };
      return <StatusDot tone={mark.tone} label={mark.label} />;
    },
  },
  {
    key: "signature",
    header: "Signature",
    width: "8rem",
    cell: (row) =>
      row.signatureOk === true ? (
        <StatusDot tone="ok" label="Verified" />
      ) : row.signatureOk === false ? (
        <StatusDot tone="danger" label="Failed" />
      ) : (
        <span style={{ color: "var(--ac-ink-3)" }}>n/a</span>
      ),
  },
  {
    key: "received",
    header: "Received",
    width: "10rem",
    cell: (row) => <Timestamp value={row.createdAt} />,
  },
  {
    key: "replays",
    header: "Replays",
    width: "6rem",
    align: "right",
    cell: (row) => (row.replayCount === 0 ? "—" : row.replayCount),
  },
  {
    key: "body",
    header: "Body",
    width: "7rem",
    align: "right",
    hideOnMobile: true,
    cell: (row) => (row.bodyBytes === 0 ? "not stored" : `${row.bodyBytes} B`),
  },
  {
    key: "detail",
    header: "Why / replay",
    width: "20rem",
    cell: (row) =>
      row.direction === "out" ? (
        <span style={{ color: "var(--ac-ink-3)" }}>{row.error ?? "Connection test passed."}</span>
      ) : (
        <span style={{ display: "grid", gap: "4px", minWidth: 0 }}>
          {row.error && (
            <span style={{ color: "var(--ac-danger)", overflowWrap: "anywhere" }}>{row.error}</span>
          )}
          <ReplayButton
            id={row.id}
            refusal={row.replayRefusal}
            label={`this ${row.sourceName} ${row.kind} delivery`}
          />
        </span>
      ),
  },
];

const FILTERS: Array<{ value: DeliveryFilter; label: string }> = [
  { value: "all", label: "Everything" },
  { value: "failed", label: "Failure queue" },
  { value: "rejected", label: "Signature refused" },
  { value: "in", label: "Inbound" },
  { value: "out", label: "Outbound" },
];

function filterOf(value: string | string[] | undefined): DeliveryFilter {
  const raw = Array.isArray(value) ? value[0] : value;
  return FILTERS.some((entry) => entry.value === raw) ? (raw as DeliveryFilter) : "all";
}

/** `?source=` scopes the inbox to one provider: its event log. Unknown values mean every provider. */
function sourceOf(value: string | string[] | undefined): IntegrationKey | null {
  const raw = Array.isArray(value) ? value[0] : value;
  return raw && isIntegrationKey(raw) ? raw : null;
}

function inboxHref(filter: DeliveryFilter, source: IntegrationKey | null): string {
  const params = new URLSearchParams();
  if (filter !== "all") params.set("filter", filter);
  if (source) params.set("source", source);
  const query = params.toString();
  return query ? `/admin/webhooks/?${query}` : "/admin/webhooks/";
}

export default async function WebhooksPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  // First statement, before anything is read. `loadDeliveries` holds the same
  // gate; this one is here because it is what makes the protection visible in
  // the page itself — and `getStaffContext` is memoised per request, so the
  // second call is free.
  await requireCapability("integrations.manage");

  const query = (await searchParams) ?? {};
  const filter = filterOf(query.filter);
  const source = sourceOf(query.source);
  const sourceName = source ? (providerDef(source)?.name ?? source) : null;
  const { rows, counts, capped, loadError } = await loadDeliveries(filter, source);

  if (loadError) {
    return (
      <AdminShell>
        <AdminPageHeader
          eyebrow="System"
          title="Webhook inbox"
          description="Every inbound webhook, stored raw with its signature-verification result."
        />
        <AdminEmptyState title="The webhook inbox is not set up on this environment yet" detail={loadError} />
      </AdminShell>
    );
  }

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="System"
        title="Webhook inbox"
        description="Every delivery Razorpay and SES have made to this system, kept with the body that was signed and the verdict on that signature. A refused delivery is a row here, because “we received it and rejected it” is not the same fact as “we never received it”."
      />

      {/* Said before anybody reaches a Replay button, on every visit — a
          replay control that reads like "refresh" is how a payment gets
          handled twice. Accurate to `razorpayReplayPlan`: the payment write
          is a guarded compare-and-swap. */}
      <p className="mb-4 max-w-3xl text-[length:var(--ac-text-sm)] leading-6" style={{ color: "var(--ac-ink-2)" }}>
        <strong style={{ color: "var(--ac-ink)" }}>What Replay does:</strong> it runs a stored delivery through its
        handler again. For a payment it re-reads the order from Razorpay and writes its real status — the write is
        guarded, so a payment already recorded as paid is never recorded twice. A delivery that failed its signature
        check is never replayed.
      </p>

      <MetricRail
        metrics={[
          { label: "Deliveries in", value: counts.inbound },
          { label: "Failure queue", value: counts.failed === 0 ? "none" : counts.failed },
          { label: "Signature refused", value: counts.rejected === 0 ? "none" : counts.rejected },
          { label: "Replayed", value: counts.replayed === 0 ? "none" : counts.replayed },
        ]}
      />

      {counts.failed > 0 && (
        <Panel>
          <p style={{ color: "var(--ac-danger)", fontWeight: 600, margin: 0 }}>
            {counts.failed === 1 ? "One delivery" : `${counts.failed} deliveries`} verified correctly and then failed
            to process. For Razorpay that means a payment may not have been recorded. Replay is safe — the payment
            write is a compare-and-swap, so a payment already recorded cannot be recorded twice, and the replay says
            so before it runs.
          </p>
        </Panel>
      )}

      {counts.rejected > 0 && (
        <Panel>
          <p style={{ color: "var(--ac-warn)", fontWeight: 600, margin: 0 }}>
            {counts.rejected === 1 ? "One delivery was" : `${counts.rejected} deliveries were`} refused at the door
            because the signature did not verify. That is almost always a shared secret changed on one side only.
            These are deliberately NOT replayable: a payload that cannot be proved to have come from the provider
            must never be run because somebody pressed a button.
          </p>
        </Panel>
      )}

      <Section label={sourceName ? `${sourceName} event log` : "Deliveries"}>
        {sourceName && (
          <p style={{ margin: "0 0 8px", fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)" }}>
            Showing {sourceName} only, counts included.{" "}
            <Link href={inboxHref(filter, null)} style={{ color: "var(--ac-navy-700)", fontWeight: 600 }}>
              Show every provider
            </Link>
          </p>
        )}
        <Ledger
          caption={sourceName ? `${sourceName} deliveries` : "Webhook deliveries"}
          columns={COLUMNS}
          rows={rows}
          toolbar={
            // Plain anchors and a GET form, not a client filter: each view is a
            // URL you can paste into an incident thread, and it works with
            // JavaScript off.
            <div className="flex flex-wrap items-center gap-1.5">
              <form method="get" action="/admin/webhooks/" className="flex items-center gap-1.5">
                {filter !== "all" && <input type="hidden" name="filter" value={filter} />}
                <label htmlFor="webhooks-source" className="text-[length:var(--ac-text-xs)] font-semibold" style={{ color: "var(--ac-ink-2)" }}>
                  Provider
                </label>
                <select
                  id="webhooks-source"
                  name="source"
                  defaultValue={source ?? ""}
                  className="rounded-[var(--ac-radius-sm)] border px-2 py-1 text-[length:var(--ac-text-xs)]"
                  style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink)" }}
                >
                  <option value="">Every provider</option>
                  {PROVIDERS.map((provider) => (
                    <option key={provider.key} value={provider.key}>
                      {provider.name}
                    </option>
                  ))}
                </select>
                <button
                  type="submit"
                  className="rounded-[var(--ac-radius-sm)] border px-2.5 py-1 text-[length:var(--ac-text-xs)] font-semibold"
                  style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink-2)" }}
                >
                  Show
                </button>
              </form>
              {FILTERS.map((entry) => (
                <Link
                  key={entry.value}
                  href={inboxHref(entry.value, source)}
                  className="rounded-[var(--ac-radius-sm)] border px-2.5 py-1.5 text-[length:var(--ac-text-xs)] font-semibold transition-colors"
                  style={
                    filter === entry.value
                      ? {
                          borderColor: "var(--ac-azure-500)",
                          background: "var(--ac-azure-50)",
                          color: "var(--ac-navy-700)",
                        }
                      : {
                          borderColor: "var(--ac-line-strong)",
                          background: "var(--ac-surface)",
                          color: "var(--ac-ink-2)",
                        }
                  }
                >
                  {entry.label}
                </Link>
              ))}
            </div>
          }
          getRowKey={(row) => row.id}
          getRowState={(row) =>
            row.status === "failed" ? "danger" : row.status === "rejected" ? "attention" : "done"
          }
          empty={{
            title: "No deliveries recorded yet",
            detail:
              "Nothing has called this system's webhook endpoints since the inbox was switched on. If a payment has settled since then and is not here, the endpoint URL in the Razorpay dashboard is the first thing to check.",
          }}
        />
        {capped && (
          <p style={{ marginTop: "8px", fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)" }}>
            Showing the most recent {DELIVERY_PAGE_SIZE} of {counts.total} matching deliveries. Older ones are still
            stored — narrow with a filter above to reach them.
          </p>
        )}
      </Section>
    </AdminShell>
  );
}
