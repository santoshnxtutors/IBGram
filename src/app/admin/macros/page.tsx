import { emailTemplateChoices } from "@/lib/automation/actions";
import { prisma } from "@/lib/db";

import { AdminShell } from "../_components/AdminShell";
import { AdminEmptyState, AdminPageHeader } from "../_components/AdminPrimitives";
import { isMissingTableError, requireCapability } from "../_lib/access";
import {
  canAssignOn,
  describeMacro,
  emailFieldFor,
  macroScopeKindsFor,
  noteFieldFor,
  safeParseMacroActions,
  writableFieldsFor,
} from "../_lib/macro-schema";
import { MACRO_SURFACES } from "../_lib/macros";
import { SURFACES, getSurface } from "../_lib/surfaces";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { MetricRail, Panel, Section } from "../_ui/page-shell";
import { StatusDot, Timestamp } from "../_ui/marks";
import { MacrosClient, type MacroOption, type SurfaceOption } from "./MacrosClient";

export const dynamic = "force-dynamic";
export const metadata = { title: "Macros | IB Gram Admin" };

/**
 * Macros, and a place to compose one.
 *
 * The engine shipped in Phase 5: `_lib/macros.ts` creates, runs, toggles and
 * deletes them, and `_ui/MacroMenu.tsx` fires them from the leads and tutors
 * toolbars. What was missing was the other half — a macro could only be
 * brought into existence by POSTing JSON at the API, so in practice nobody
 * made one, and the menu that was built to save an operator twenty clicks a
 * day stayed empty.
 *
 * This page reads the rows directly rather than through `listMacros`, which is
 * written for the menu: it hides disabled macros and hides any macro whose
 * every action has gone stale. Both are right for a toolbar — an operator
 * should not be offered a button that would do nothing — and both are wrong
 * here, because this is the page you come to in order to FIX such a macro.
 * Staleness is surfaced as its own metric for the same reason.
 */

type MacroRow = {
  id: string;
  name: string;
  surface: string;
  /** One line per action, from the same `describeMacro` the menu uses. */
  description: string[];
  /** Actions in the Json column, versus the ones that still validate. */
  stored: number;
  live: number;
  scope: string;
  usageCount: number;
  lastUsedAt: Date | null;
  enabled: boolean;
};

function surfaceLabel(key: string): string {
  return getSurface(key)?.label ?? key;
}

/**
 * The optional territory limit, in words.
 *
 * `Macro.scopeKind` / `scopeRef` mirror `StaffScope`, and an unset pair means
 * the macro is not limited at all — which has to say so, because a blank cell
 * on the one column that decides WHICH records a macro may touch reads as a
 * missing value rather than as "everywhere".
 */
function describeScope(kind: string | null, ref: string | null): string {
  if (!kind) return "Everywhere";
  return ref ? `${kind}: ${ref}` : kind;
}

const COLUMNS: Array<LedgerColumn<MacroRow>> = [
  { key: "name", header: "Macro", width: "15rem", primary: true, cell: (row) => row.name },
  {
    key: "does",
    header: "Does",
    width: "22rem",
    cell: (row) => (
      <span>
        {row.description.join(" · ")}
        {row.live < row.stored && (
          <span style={{ color: "var(--ac-warn)", fontWeight: 600 }}>
            {row.description.length > 0 ? " · " : ""}
            {row.stored - row.live} action{row.stored - row.live === 1 ? "" : "s"} no longer valid
          </span>
        )}
      </span>
    ),
  },
  { key: "scope", header: "Scope", width: "10rem", cell: (row) => row.scope },
  {
    key: "usage",
    header: "Runs",
    width: "6rem",
    align: "right",
    cell: (row) => row.usageCount,
  },
  {
    key: "lastUsed",
    header: "Last used",
    width: "9rem",
    cell: (row) => (row.lastUsedAt ? <Timestamp value={row.lastUsedAt} /> : "never"),
  },
  {
    key: "enabled",
    header: "Live",
    width: "7rem",
    cell: (row) =>
      row.enabled ? <StatusDot tone="ok" label="On" /> : <StatusDot tone="idle" label="Off" />,
  },
];

/**
 * The surfaces a macro can be composed for, with the fields it may set.
 *
 * Derived from `writableFieldsFor`, which intersects the macro allow-list with
 * what the surface actually publishes — so this list cannot drift from the
 * validator that will judge the macro on save. The field's type and enum
 * options are carried along so the composer can offer a dropdown of real
 * values instead of a free-text box that fails validation on submit.
 */
function composerSurfaces(): SurfaceOption[] {
  return Object.values(SURFACES)
    // Only surfaces a macro can run on: a macro composed anywhere else could
    // be saved and never fired.
    .filter((surface) => Object.hasOwn(MACRO_SURFACES, surface.key))
    .map((surface) => {
      const byKey = new Map(surface.filterFields.map((field) => [field.key, field]));
      return {
        key: surface.key,
        label: surface.label,
        entityType: surface.entityType,
        noteField: noteFieldFor(surface),
        canEmail: emailFieldFor(surface) !== null,
        canAssign: canAssignOn(surface),
        scopeKinds: [...macroScopeKindsFor(surface)],
        fields: writableFieldsFor(surface).map((key) => {
          const field = byKey.get(key);
          return {
            key,
            label: field?.label ?? key,
            type: field?.type ?? "text",
            options: field?.options,
          };
        }),
      };
    });
}

export default async function MacrosPage() {
  // automation.manage matches the nav entry and the sibling automation pages.
  // Writing one still needs macros.manage with a typed reason — enforced inside
  // `_lib/macros.ts`, not here, so the API and this page cannot diverge.
  const ctx = await requireCapability("automation.manage");

  let rows: MacroRow[] = [];
  let templates: Array<{ key: string; label: string }> = [];
  let loadError: string | null = null;

  try {
    const macros = await prisma.macro.findMany({
      // Surface first: the table is banded by it, and the Ledger only draws the
      // band headers — it does not sort the rows into them.
      orderBy: [{ surface: "asc" }, { usageCount: "desc" }, { name: "asc" }],
      select: {
        id: true,
        name: true,
        surface: true,
        actions: true,
        scopeKind: true,
        scopeRef: true,
        usageCount: true,
        lastUsedAt: true,
        enabled: true,
      },
    });

    templates = await emailTemplateChoices();
    rows = macros.map((macro) => {
      const surface = getSurface(macro.surface);
      const live = surface ? safeParseMacroActions(macro.actions, surface) : [];
      return {
        id: macro.id,
        name: macro.name,
        surface: macro.surface,
        description: surface
          ? describeMacro(live, surface)
          : ["This macro's surface no longer exists."],
        stored: Array.isArray(macro.actions) ? macro.actions.length : 0,
        live: live.length,
        scope: describeScope(macro.scopeKind, macro.scopeRef),
        usageCount: macro.usageCount,
        lastUsedAt: macro.lastUsedAt,
        enabled: macro.enabled,
      };
    });
  } catch (error) {
    loadError = isMissingTableError(error)
      ? "Macros are not set up on this environment yet — the Phase 5 migration has not been run."
      : error instanceof Error
        ? error.message
        : "Could not load macros.";
  }

  const live = rows.filter((row) => row.enabled).length;
  const stale = rows.filter((row) => row.live < row.stored);
  // A macro with no valid actions left is not merely degraded: `listMacros`
  // drops it, so it has silently vanished from the toolbar it was built for.
  const inert = rows.filter((row) => row.enabled && row.live === 0);
  const surfaces = composerSurfaces();
  const options: MacroOption[] = rows.map((row) => ({
    id: row.id,
    name: row.name,
    surface: row.surface,
    surfaceLabel: surfaceLabel(row.surface),
    entityType: getSurface(row.surface)?.entityType ?? "",
    enabled: row.enabled,
  }));

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Automation"
        title="Macros"
        description="One click, several changes: fields, a note, a job, taking the lead, an email. A macro runs through the bulk engine, so every row it touches is recorded against a reason, and its field changes can be undone for seven days."
      />

      <MetricRail
        metrics={[
          { label: "Macros", value: rows.length },
          { label: "Live", value: live },
          { label: "Total runs", value: rows.reduce((sum, row) => sum + row.usageCount, 0) },
          { label: "Surfaces", value: new Set(rows.map((row) => row.surface)).size },
          { label: "Needing repair", value: stale.length === 0 ? "none" : stale.length },
        ]}
      />

      {loadError ? (
        <AdminEmptyState title="Macros unavailable" detail={loadError} />
      ) : (
        <>
          {inert.length > 0 && (
            <Panel>
              {/* The one state this page exists to make visible. These macros
                  look switched on here and are absent from the toolbar, because
                  every action they hold refers to a field the surface stopped
                  publishing. Nothing else in the console reports it. */}
              <p style={{ color: "var(--ac-danger)", fontWeight: 600 }}>
                {inert.length === 1 ? "One macro has" : `${inert.length} macros have`} no valid
                actions left and {inert.length === 1 ? "has" : "have"} disappeared from the toolbar
                menu: {inert.map((row) => row.name).join(", ")}. Compose a replacement below and
                delete the old one — editing in place is not something the engine offers.
              </p>
            </Panel>
          )}

          <Section label="Every macro, by surface">
            <Ledger
              caption="Macros"
              columns={COLUMNS}
              rows={rows}
              getRowKey={(row) => row.id}
              getRowState={(row) =>
                !row.enabled ? "idle" : row.live < row.stored ? "attention" : "active"
              }
              groupBy="surface"
              getGroupValue={(row) => row.surface}
              getGroupLabel={(value) => surfaceLabel(value)}
              empty={{
                title: "No macros yet",
                detail:
                  "A macro is the shortest path through a repetitive queue — move a lead to contacted and stamp a note, in one click. Compose the first one below.",
              }}
            />
          </Section>

          <MacrosClient
            surfaces={surfaces}
            macros={options}
            templates={templates}
            canManage={ctx.capabilities.has("macros.manage")}
          />
        </>
      )}
    </AdminShell>
  );
}
