import Link from "next/link";
import { prisma } from "@/lib/db";

import { AdminShell } from "../_components/AdminShell";
import { AdminEmptyState, AdminPageHeader } from "../_components/AdminPrimitives";
import { can, isMissingTableError, requireCapability } from "../_lib/access";
import {
  CONSENT_KINDS,
  FAMILY_ROLES,
  type ConsentView,
  type FamilyView,
  consentLabel,
  listConsents,
  listFamilies,
  loadFamily,
  roleLabel,
} from "../_lib/families";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { buildHref, offsetFor, parsePage } from "../_ui/ledger-state";
import { MetricRail, Section as Block } from "../_ui/page-shell";
import { Timestamp } from "../_ui/marks";
import { ReasonActionButton } from "../_ui/ReasonActionButton";
import { revokeParentInviteAction } from "./actions";
import { FamilyDetail, NewFamilyButton } from "./FamiliesClient";
import { activeViewIdFrom } from "../_lib/saved-views";
import { getSurface } from "../_lib/surfaces";
import { FilterChips } from "../_ui/FilterChips";
import { FilterButton } from "../_ui/FilterSheet";
import {
  FILTER_PARAM,
  parseFilters,
  serialiseFilters,
  toPrismaWhere,
  validateFilters,
  type FilterClause,
} from "../_ui/ledger-filters";
import { SurfaceViewTabs } from "../_ui/SurfaceViewTabs";

export const dynamic = "force-dynamic";
export const metadata = { title: "Families | IB Gram Admin" };

const BASE_PATH = "/admin/families";
const FAMILY_FIELDS = getSurface("families")?.filterFields ?? [];

/**
 * The role and consent vocabularies, labelled here and passed down.
 *
 * `_lib/families.ts` opens with `import "server-only"`, so the client half of
 * this screen cannot import the lists it has to offer. Passing them as props
 * beats a second copy in the client file, which would be free to drift from
 * the one the server actually validates against — and a select offering a value
 * the server rejects is a dead option nobody can diagnose.
 */
const ROLE_OPTIONS = FAMILY_ROLES.map((role) => ({ value: role, label: roleLabel(role) }));
const CONSENT_OPTIONS = CONSENT_KINDS.map((kind) => ({ value: kind, label: consentLabel(kind) }));

/**
 * Next signals control flow by THROWING an error that carries a `digest` —
 * `notFound()` throws `NEXT_HTTP_ERROR_FALLBACK;404`, `redirect()` throws its
 * own. The loaders below are gated on `people.view`, so a denial raises one of
 * these inside a `try`, and a catch that turned it into "could not load" would
 * render a page to somebody the gate had just refused.
 *
 * Today the page gate above holds the same capability, so this cannot fire. It
 * is here because the version of this bug that DID fire — a digest check
 * matched on `message === "NEXT_NOT_FOUND"` — is already recorded in
 * `account-actions.ts`, and a swallowed 404 is invisible until it matters.
 */
function rethrowIfFrameworkError(caught: unknown): void {
  if (typeof caught !== "object" || caught === null) return;
  if (typeof (caught as { digest?: unknown }).digest === "string") throw caught;
}

/**
 * Families: households, their dated membership, and their consent record.
 *
 * `people.view` reads this screen; `families.manage` is what every control
 * needs, and the controls are not rendered at all without it — a disabled
 * button that would be refused anyway only invites somebody to find the
 * endpoint.
 *
 * `?family=<id>` is what opens the editor, so the open household is part of the
 * page's URL state like everything else and a pasted link reopens it. The
 * member and consent queries for it run only when it is open, rather than N
 * queries for every row on the page.
 */

function memberNames(family: FamilyView, role: "student" | "parent"): string {
  const matching = family.current.filter((member) =>
    role === "student" ? member.role === "student" : member.role !== "student",
  );
  if (matching.length === 0) return "—";
  // Three, then a count: a household with six children should not stretch the
  // row to twice the height of every other one.
  const shown = matching.slice(0, 3).map((member) => member.label);
  return matching.length > 3 ? `${shown.join(", ")} +${matching.length - 3}` : shown.join(", ");
}

function buildColumns(query: Record<string, string | string[] | undefined>): Array<LedgerColumn<FamilyView>> {
  return [
    { key: "name", header: "Family", primary: true, cell: (row) => row.name },
    {
      key: "parents",
      header: "Parents and guardians",
      cell: (row) => memberNames(row, "parent"),
    },
    { key: "students", header: "Students", cell: (row) => memberNames(row, "student") },
    {
      key: "payer",
      header: "Who pays",
      cell: (row) =>
        row.payer ? (
          <>
            {row.payer.label}
            <span className="ml-1.5 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
              {roleLabel(row.payer.role)}
            </span>
          </>
        ) : (
          <span style={{ color: "var(--ac-warn)" }}>Nobody set</span>
        ),
    },
    {
      key: "size",
      header: "Members",
      hideOnMobile: true,
      align: "right",
      cell: (row) =>
        row.former.length > 0 ? `${row.current.length} (+${row.former.length} left)` : row.current.length,
    },
    {
      key: "createdAt",
      header: "Created",
      hideOnMobile: true,
      cell: (row) => <Timestamp value={row.createdAt} />,
    },
    {
      key: "open",
      header: "",
      width: "7rem",
      cell: (row) => (
        <Link
          href={buildHref(BASE_PATH, query, { family: row.id })}
          className="text-[length:var(--ac-text-xs)] font-semibold"
          style={{ color: "var(--ac-navy-500)" }}
        >
          Manage
        </Link>
      ),
    },
  ];
}

async function loadInvites(familyId: string) {
  try {
    return await prisma.parentInvite.findMany({
      where: { familyId },
      orderBy: { createdAt: "desc" },
      take: 20,
      select: { id: true, to: true, channel: true, expiresAt: true, acceptedAt: true, revokedAt: true, createdAt: true },
    });
  } catch {
    return [];
  }
}

export default async function AdminFamiliesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const viewer = await requireCapability("people.view");
  const query = await searchParams;

  const search = typeof query.q === "string" ? query.q.trim() : "";
  const openId = typeof query.family === "string" ? query.family.trim() : "";
  const page = parsePage(query);
  // A saved view's (or the filter sheet's) clauses, validated against the families surface.
  const clauses = validateFilters(parseFilters(query[FILTER_PARAM]), FAMILY_FIELDS, viewer.capabilities);
  // "Save current view" keeps the name search too, as the surface's own name clause.
  const viewClauses: FilterClause[] =
    search && !clauses.some((clause) => clause.key === "name")
      ? [...clauses, { key: "name", op: "contains", value: search }]
      : clauses;

  let rows: FamilyView[] = [];
  let total = 0;
  let loadError: string | null = null;
  let open: FamilyView | null = null;
  let consents: ConsentView[] = [];
  let openError: string | null = null;

  try {
    const result = await listFamilies({
      search: search || null,
      skip: offsetFor(page),
      take: page.pageSize,
      where: clauses.length > 0 ? toPrismaWhere(clauses, FAMILY_FIELDS) : undefined,
    });
    rows = result.rows;
    total = result.total;
  } catch (error) {
    rethrowIfFrameworkError(error);
    loadError = isMissingTableError(error)
      ? "Families are not set up on this environment yet — the Phase 3 database migration has not been run."
      : error instanceof Error
        ? error.message
        : "Could not load families.";
  }

  if (openId && !loadError) {
    try {
      // Loaded separately, and allowed to fail on its own: an unreadable
      // household must not take the list of all of them down with it.
      const [family, records] = await Promise.all([loadFamily(openId), listConsents(openId)]);
      open = family;
      consents = records;
      if (!family) openError = "That family no longer exists. It may have been renamed or removed.";
    } catch (error) {
      rethrowIfFrameworkError(error);
      openError = error instanceof Error ? error.message : "Could not open that family.";
    }
  }

  const mayManage = await can("families.manage");
  // Parent invites for the open household, sent from a student's account page
  // or by staff. Tolerant of an environment without the table.
  const invites = open && !openError ? await loadInvites(open.id) : [];
  const now = new Date();
  const withoutPayer = rows.filter((row) => !row.payer).length;

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="People"
        title="Families"
        description="A household lets one parent see and pay for several children. Membership is dated rather than deleted, so a payment made while somebody was in the family stays explainable."
        actions={mayManage ? <NewFamilyButton /> : undefined}
      />

      <MetricRail
        metrics={[
          { label: search ? "Matching families" : "Families", value: total },
          { label: "On this page", value: rows.length },
          { label: "With no payer set", value: withoutPayer },
        ]}
      />

      {loadError ? (
        <AdminEmptyState title="Families unavailable" detail={loadError} />
      ) : (
        <Ledger
          caption="Families"
          columns={buildColumns(query)}
          rows={rows}
          getRowKey={(row) => row.id}
          getRowLabel={(row) => row.name}
          getRowHref={(row) => buildHref(BASE_PATH, query, { family: row.id })}
          getRowState={(row) => (row.payer ? "idle" : "attention")}
          basePath={BASE_PATH}
          query={query}
          total={total}
          pageState={page}
          toolbar={
            <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <SurfaceViewTabs
                surface="families"
                surfacePath={BASE_PATH}
                allLabel="All families"
                activeViewId={activeViewIdFrom(query)}
                filters={serialiseFilters(viewClauses)}
                sort={[]}
              />
              <FilterButton fields={FAMILY_FIELDS} clauses={clauses} basePath={BASE_PATH} query={query} />
            </div>
            {/* A plain GET form: search is URL state, so the result is a
               pasteable link and it works with JavaScript disabled. */}
            <form method="get" action={BASE_PATH} className="flex flex-wrap items-center gap-2">
              {/* A GET form sends only its own fields: carry the filter and view across a search. */}
              {clauses.length > 0 && <input type="hidden" name={FILTER_PARAM} value={serialiseFilters(clauses) ?? ""} />}
              {typeof query.view === "string" && query.view && <input type="hidden" name="view" value={query.view} />}
              <label className="sr-only" htmlFor="family-search">
                Search families by name
              </label>
              <input
                id="family-search"
                name="q"
                defaultValue={search}
                placeholder="Search by family name"
                className="h-9 w-64 rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-sm)]"
                style={{
                  borderColor: "var(--ac-line-strong)",
                  background: "var(--ac-surface)",
                  color: "var(--ac-ink)",
                }}
              />
              <button
                type="submit"
                className="h-9 rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-xs)] font-semibold"
                style={{
                  borderColor: "var(--ac-line-strong)",
                  background: "var(--ac-surface)",
                  color: "var(--ac-ink-2)",
                }}
              >
                Search
              </button>
              {search && (
                <Link
                  href={buildHref(BASE_PATH, query, { q: null, family: null, page: null })}
                  className="text-[length:var(--ac-text-xs)] font-semibold"
                  style={{ color: "var(--ac-navy-500)" }}
                >
                  Clear
                </Link>
              )}
            </form>
            </div>
          }
          banner={<FilterChips clauses={clauses} fields={FAMILY_FIELDS} basePath={BASE_PATH} query={query} />}
          empty={{
            title: search ? "No family matches that name" : clauses.length > 0 ? "No family matches this filter" : "No families yet",
            detail: search
              ? "Clear the search to see every household."
              : clauses.length > 0
                ? "Clear a filter above to see every household."
                : "Create one to link a parent to their children, so one login can see and pay for both.",
          }}
        />
      )}

      {openId && (
        <Block label={open ? open.name : "Family"}>
          {openError || !open ? (
            <AdminEmptyState title="Could not open that family" detail={openError ?? undefined} />
          ) : (
            <FamilyDetail
              family={open}
              consents={consents}
              mayManage={mayManage}
              closeHref={buildHref(BASE_PATH, query, { family: null })}
              roleOptions={ROLE_OPTIONS}
              consentOptions={CONSENT_OPTIONS}
            />
          )}
        </Block>
      )}

      {open && invites.length > 0 && (
        <Block label="Parent invites">
          <ul className="flex flex-col gap-2 text-[length:var(--ac-text-sm)]">
            {invites.map((invite) => {
              const live = !invite.acceptedAt && !invite.revokedAt && invite.expiresAt.getTime() > now.getTime();
              const state = invite.acceptedAt
                ? "Accepted"
                : invite.revokedAt
                  ? "Withdrawn"
                  : live
                    ? "Waiting"
                    : "Expired";
              return (
                <li key={invite.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="font-semibold" style={{ wordBreak: "break-all" }}>{invite.to}</span>
                  <span style={{ color: "var(--ac-ink-3)" }}>
                    {invite.channel} · sent <Timestamp value={invite.createdAt} /> · {state}
                  </span>
                  {live && mayManage ? (
                    <ReasonActionButton
                      label="Withdraw…"
                      title={`Withdraw the invite to ${invite.to}`}
                      detail="The link in their email stops working. Nothing else changes."
                      confirmLabel="Withdraw invite"
                      tone="danger"
                      fields={{ inviteId: invite.id }}
                      action={revokeParentInviteAction}
                    />
                  ) : null}
                </li>
              );
            })}
          </ul>
        </Block>
      )}
    </AdminShell>
  );
}
