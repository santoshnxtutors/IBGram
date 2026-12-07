import { AdminShell } from "../_components/AdminShell";
import { AdminEmptyState, AdminPageHeader } from "../_components/AdminPrimitives";
import { requireCapability } from "../_lib/access";
import {
  DEGREE_CHECKS,
  DESK_VIEW_REASON,
  STRENGTH_TAGS,
  degreeCheckLabel,
  documentHref,
  kindLabel,
  loadDossier,
  loadQueue,
  parseStatusFilter,
  previewKind,
  statusLabel,
  strengthTagLabel,
  type Dossier,
  type Queue,
} from "../_lib/verification";
import { MetricRail } from "../_ui/page-shell";
import { VerificationDesk, type DeskDocument, type DeskDossier, type DeskRow } from "./VerificationDesk";

export const dynamic = "force-dynamic";
export const metadata = { title: "Verification desk | IB Gram Admin" };

const BASE_PATH = "/admin/verification";

/**
 * The verification desk.
 *
 * Everything the client component renders is prepared here: labels, byte
 * sizes, the document URL, whether a row may still be decided. The vocabularies
 * and the URL builder live in a `server-only` module, so the alternative was a
 * second copy of each allow-list inside the browser bundle — which is the kind
 * of duplication that drifts and then disagrees about what a status means.
 */

/** Defined outside the component: a render must never do arithmetic twice. */
function sizeLabel(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "unknown size";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function rowHref(params: { status: string | null; tutorId: string; docId: string }): string {
  const search = new URLSearchParams();
  // Always written, including the "all" marker. Omitting it would make the link
  // look like a fresh visit, which defaults back to the pending queue — so
  // clicking a decided row from the history view would silently refilter.
  search.set("status", params.status ?? "all");
  search.set("tutor", params.tutorId);
  search.set("doc", params.docId);
  return `${BASE_PATH}?${search.toString()}`;
}

function toDeskDocument(card: Dossier["documents"][number]): DeskDocument {
  return {
    id: card.id,
    kindLabel: kindLabel(card.kind),
    status: card.status,
    statusLabel: statusLabel(card.status),
    filename: card.filename,
    sizeLabel: sizeLabel(card.sizeBytes),
    viewCount: card.viewCount,
    createdAt: card.createdAt,
    decidedAt: card.decidedAt,
    decidedBy: card.detail?.decidedBy ?? null,
    decisionNote: card.decisionNote,
    // The reason is written onto the DocumentView row the moment the browser
    // fetches the bytes, so the log says where the look came from.
    documentHref: documentHref(card.storageKey, DESK_VIEW_REASON),
    preview: previewKind(card.storageKey),
    recordedTags: (card.detail?.strengthTags ?? []).map(strengthTagLabel),
    recordedDegreeCheck: card.detail?.degreeCheck ? degreeCheckLabel(card.detail.degreeCheck) : null,
    decidable: card.status === "pending",
  };
}

export default async function AdminVerificationPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireCapability("tutors.verify");
  const query = await searchParams;

  // Every one of these arrives from the URL, so each is validated or used only
  // as an equality match against a row this page already loaded.
  //
  // A fresh visit opens on the pending queue rather than on everything. That is
  // not only the work a reviewer came for: the queue is capped, and an
  // unfiltered "newest first" page of 200 can push the oldest *pending*
  // documents — the ones that have waited longest — off the end where nobody
  // sees them. `?status=all` is the explicit way to read the whole history.
  const status = query.status === undefined ? "pending" : parseStatusFilter(query.status);
  const openTutorId = typeof query.tutor === "string" ? query.tutor : null;
  const focusId = typeof query.doc === "string" ? query.doc : null;

  let queue: Queue | null = null;
  let dossier: Dossier | null = null;
  let loadError: string | null = null;

  try {
    [queue, dossier] = await Promise.all([
      loadQueue({ status }),
      openTutorId ? loadDossier(openTutorId) : Promise.resolve(null),
    ]);
  } catch (error) {
    loadError = error instanceof Error ? error.message : "Could not load the verification queue.";
  }

  const header = (
    <AdminPageHeader
      eyebrow="Trust"
      title="Verification desk"
      description="Tutor ID and degree documents, read side by side. Documents are served only through an authenticated route and every look is recorded against your name, so nothing here is reachable from a pasted link."
    />
  );

  if (loadError || !queue) {
    return (
      <AdminShell>
        {header}
        <AdminEmptyState
          title="Database not reachable"
          detail={loadError ?? "Could not load the verification queue."}
        />
      </AdminShell>
    );
  }

  if (!queue.migrated) {
    return (
      <AdminShell>
        {header}
        <AdminEmptyState
          title="Not migrated here yet"
          detail="The verification tables do not exist in this database. The desk will fill up on its own once the Phase 3 migration has been applied — no documents are lost in the meantime."
        />
      </AdminShell>
    );
  }

  const rows: DeskRow[] = queue.rows.map((row) => ({
    id: row.id,
    tutorId: row.tutorId,
    tutorName: row.tutorName,
    kindLabel: kindLabel(row.kind),
    status: row.status,
    statusLabel: statusLabel(row.status),
    createdAt: row.createdAt,
    href: rowHref({ status, tutorId: row.tutorId, docId: row.id }),
  }));

  const deskDossier: DeskDossier | null = dossier
    ? {
        tutorName: dossier.tutorName,
        tutorSlug: dossier.tutorSlug,
        tutorVerified: dossier.tutorVerified,
        documents: dossier.documents.map(toDeskDocument),
      }
    : null;

  return (
    <AdminShell>
      {header}

      <MetricRail
        metrics={[
          {
            label: "All documents",
            value: queue.total,
            href: `${BASE_PATH}?status=all`,
            active: status === null,
          },
          {
            label: "Waiting",
            value: queue.counts.pending,
            href: `${BASE_PATH}?status=pending`,
            active: status === "pending",
          },
          {
            label: "More needed",
            value: queue.counts["more-needed"],
            href: `${BASE_PATH}?status=more-needed`,
            active: status === "more-needed",
          },
          {
            label: "Rejected",
            value: queue.counts.rejected,
            href: `${BASE_PATH}?status=rejected`,
            active: status === "rejected",
          },
          {
            label: "Approved",
            value: queue.counts.approved,
            href: `${BASE_PATH}?status=approved`,
            active: status === "approved",
          },
        ]}
      />

      {openTutorId && !deskDossier && (
        <p
          role="status"
          className="mb-3 rounded-[var(--ac-radius-sm)] border px-3 py-2 font-semibold"
          style={{
            borderColor: "var(--ac-line)",
            background: "var(--ac-warn-50)",
            color: "var(--ac-warn)",
            fontSize: "var(--ac-text-xs)",
          }}
        >
          That tutor has no documents on file any more — the record may have been deleted since the queue was drawn.
        </p>
      )}

      <VerificationDesk
        rows={rows}
        dossier={deskDossier}
        focusId={focusId}
        openTutorId={openTutorId}
        truncated={queue.truncated}
        strengthTags={STRENGTH_TAGS}
        degreeChecks={DEGREE_CHECKS}
      />
    </AdminShell>
  );
}
