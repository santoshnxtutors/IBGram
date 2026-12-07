import Link from "next/link";

import { prisma } from "@/lib/db";
/**
 * The one import that couples this surface to the notification sender.
 *
 * `renderTemplate(key, variables)` is the production renderer: it resolves the
 * stored row when one is enabled and falls back to the built-in function in
 * `src/lib/emails.ts` when one is not. The page calls it to show what customers
 * receive TODAY beside what the draft would send, and its result is narrowed
 * rather than trusted, so a change to its return shape degrades to "the
 * built-in could not be previewed" instead of taking the page down.
 */
import { renderTemplate } from "@/lib/notifications/templates";

import { AdminShell } from "../_components/AdminShell";
import { AdminEmptyState, AdminPageHeader } from "../_components/AdminPrimitives";
import { isMissingTableError, requireCapability } from "../_lib/access";
import {
  BUILT_IN_TEMPLATES,
  builtInTemplate,
  exampleValues,
  readVariables,
  type Rendered,
  type TemplateVariable,
} from "../_lib/email-template-catalogue";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { StatusDot, Timestamp } from "../_ui/marks";
import { MetricRail, Panel } from "../_ui/page-shell";
import { TemplateEditor, type VersionSummary } from "./TemplateEditor";

export const dynamic = "force-dynamic";
export const metadata = { title: "Email templates | IB Gram Admin" };

/**
 * The eight built-in emails, as editable rows.
 *
 * The distinction the whole page turns on is "using the database row" versus
 * "using the built-in". `EmailTemplate.enabled` defaults to false on purpose:
 * creating a row must not change what customers receive, because somebody
 * drafting new wording for a payment receipt would otherwise be editing live
 * transactional mail one keystroke at a time. So a row can exist, have four
 * versions of history, and still be sending nothing — and if that state is not
 * obvious on this page, the editor is a trap.
 */

type TemplateRow = {
  id: string;
  key: string;
  subject: string;
  bodyHtml: string;
  bodyText: string;
  variables: unknown;
  enabled: boolean;
  updatedAt: Date;
  _count: { versions: number };
};

/** A key the console knows about, whether or not it has a row. */
type Listed = {
  key: string;
  label: string;
  what: string;
  row: TemplateRow | null;
  /** True when this key has a row but no built-in — nothing renders it. */
  orphan: boolean;
};

function readRendered(value: unknown): Rendered | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const subject = typeof record.subject === "string" ? record.subject : "";
  const html = typeof record.html === "string" ? record.html : "";
  const text = typeof record.text === "string" ? record.text : "";
  if (!subject && !html && !text) return null;
  return { subject, html, text };
}

/**
 * What the built-in produces with the example values.
 *
 * Never throws: an unknown key, a renderer that rejects a variable set, or a
 * module that has changed shape all read as "no preview". This panel is a
 * reference, and a reference must not be able to break the editor beside it.
 */
async function builtInPreview(key: string, variables: TemplateVariable[]): Promise<Rendered | null> {
  try {
    return readRendered(await renderTemplate(key, exampleValues(variables)));
  } catch {
    return null;
  }
}

/**
 * Turn rendered wording back into a template.
 *
 * Seeding a new draft with the built-in's OUTPUT would bake "Priya Example"
 * into a template that goes to real people, so each example string is put back
 * as its `{{placeholder}}` first. Only examples of six characters or more are
 * substituted: an example of "2" would rewrite every digit 2 in the body.
 *
 * ponytail: a plain string replace, so an example that happens to appear
 * elsewhere in the body is also replaced. Visible in the preview immediately,
 * and the operator edits the field. A real template extractor is not worth it
 * for a one-time seed.
 */
function parameterise(text: string, variables: TemplateVariable[]): string {
  let out = text;
  for (const variable of variables) {
    if (variable.example.length < 6) continue;
    out = out.split(variable.example).join(`{{${variable.name}}}`);
  }
  return out;
}

const COLUMNS: Array<LedgerColumn<Listed>> = [
  {
    key: "label",
    header: "Template",
    width: "16rem",
    primary: true,
    cell: (entry) => (
      <Link href={`/admin/email-templates?key=${encodeURIComponent(entry.key)}`} style={{ fontWeight: 600 }}>
        {entry.label}
      </Link>
    ),
  },
  {
    key: "key",
    header: "Key",
    width: "13rem",
    cell: (entry) => (
      <code className="ac-data" style={{ color: "var(--ac-ink-2)" }}>
        {entry.key}
      </code>
    ),
  },
  {
    key: "source",
    header: "What customers get",
    width: "14rem",
    cell: (entry) => {
      if (entry.orphan) {
        return <StatusDot tone="danger" label="Nothing renders this key" />;
      }
      if (!entry.row) return <StatusDot tone="idle" label="The built-in" />;
      return entry.row.enabled ? (
        <StatusDot tone="ok" label="The database row" />
      ) : (
        <StatusDot tone="warn" label="The built-in (row is a draft)" />
      );
    },
  },
  { key: "what", header: "Sent when", width: "22rem", cell: (entry) => entry.what },
  {
    key: "versions",
    header: "Versions",
    width: "6rem",
    align: "right",
    cell: (entry) => entry.row?._count.versions ?? 0,
  },
  {
    key: "updatedAt",
    header: "Edited",
    width: "8rem",
    cell: (entry) => <Timestamp value={entry.row?.updatedAt ?? null} />,
  },
];

export default async function EmailTemplatesPage({
  searchParams,
}: {
  searchParams: Promise<{ key?: string | string[] }>;
}) {
  await requireCapability("settings.manage");

  const params = await searchParams;
  const requested = typeof params.key === "string" ? params.key.trim().toLowerCase() : "";

  let rows: TemplateRow[] = [];
  let versions: VersionSummary[] = [];
  let loadError: string | null = null;

  try {
    rows = (await prisma.emailTemplate.findMany({
      orderBy: { key: "asc" },
      select: {
        id: true,
        key: true,
        subject: true,
        bodyHtml: true,
        bodyText: true,
        variables: true,
        enabled: true,
        updatedAt: true,
        _count: { select: { versions: true } },
      },
    })) as TemplateRow[];
  } catch (error) {
    loadError = isMissingTableError(error)
      ? "Email templates are not set up on this environment yet — the Phase 7 migration has not been run. Every email is still rendered by its built-in function, so nothing is broken; there is just nothing to edit."
      : error instanceof Error
        ? error.message
        : "Could not load the email templates.";
  }

  const byKey = new Map(rows.map((row) => [row.key, row]));

  // The built-in catalogue first, in its own order, then any stored row whose
  // key is not in it. An orphan row is listed rather than hidden: it is edited,
  // possibly enabled, and renders nothing.
  const listed: Listed[] = [
    ...BUILT_IN_TEMPLATES.map((template) => ({
      key: template.key,
      label: template.label,
      what: template.what,
      row: byKey.get(template.key) ?? null,
      orphan: false,
    })),
    ...rows
      .filter((row) => !builtInTemplate(row.key))
      .map((row) => ({
        key: row.key,
        label: row.key,
        what: "No built-in function answers this key, so a rule naming it sends nothing.",
        row,
        orphan: true,
      })),
  ];

  const selectedKey = listed.some((entry) => entry.key === requested) ? requested : "";
  const selected = selectedKey ? listed.find((entry) => entry.key === selectedKey)! : null;
  const builtIn = selected ? builtInTemplate(selected.key) : null;

  // Variables: the row's declared list when there is one, the catalogue's
  // otherwise. A row with an empty list keeps it empty — that is a statement
  // about the template, not a gap to fill in behind the operator's back.
  const variables: TemplateVariable[] = selected?.row
    ? readVariables(selected.row.variables)
    : (builtIn?.variables ?? []);

  const preview = selected && !loadError ? await builtInPreview(selected.key, variables) : null;

  if (selected?.row && !loadError) {
    try {
      versions = (await prisma.emailTemplateVersion.findMany({
        where: { templateId: selected.row.id },
        orderBy: { version: "desc" },
        take: 20,
        select: {
          id: true,
          version: true,
          subject: true,
          bodyHtml: true,
          bodyText: true,
          savedAt: true,
          // Named columns: `savedBy: true` would carry the User row, and that
          // row holds a passwordHash.
          savedBy: { select: { username: true, firstName: true, lastName: true } },
        },
      })).map((version) => ({
        id: version.id,
        version: version.version,
        subject: version.subject,
        bodyHtml: version.bodyHtml,
        bodyText: version.bodyText,
        savedAt: version.savedAt,
        savedBy:
          [version.savedBy?.firstName, version.savedBy?.lastName].filter(Boolean).join(" ").trim() ||
          version.savedBy?.username ||
          "unknown",
      }));
    } catch (error) {
      if (!isMissingTableError(error)) throw error;
    }
  }

  const live = rows.filter((row) => row.enabled).length;
  const drafts = rows.length - live;

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Conversations"
        title="Email templates"
        description="The platform's emails as editable rows. A row you save does nothing until you switch it on — which is deliberate: drafting the wording of a payment receipt must not change the receipt somebody gets while you are mid-sentence."
      />

      <MetricRail
        metrics={[
          { label: "Built-in templates", value: BUILT_IN_TEMPLATES.length },
          { label: "Stored rows", value: rows.length },
          { label: "Live", value: live },
          { label: "Drafts", value: drafts },
        ]}
      />

      {loadError ? (
        <AdminEmptyState title="Template editor unavailable" detail={loadError} />
      ) : (
        <>
          <Ledger
            caption="Email templates: what it is, the key a rule names, whether customers get the stored row or the built-in, when it is sent, and its history"
            columns={COLUMNS}
            rows={listed}
            getRowKey={(entry) => entry.key}
            getRowState={(entry) =>
              entry.orphan ? "danger" : !entry.row ? "idle" : entry.row.enabled ? "active" : "attention"
            }
            empty={{ title: "No templates", detail: "The built-in catalogue is empty, which should not happen." }}
          />

          {!selected && (
            <Panel className="mt-6">
              <p style={{ color: "var(--ac-ink-2)" }}>
                Pick a template above to edit it. Nothing you do in the editor reaches a customer until you
                switch the row on, and the test email can only be sent to your own address.
              </p>
            </Panel>
          )}

          {selected && (
            <TemplateEditor
              templateKey={selected.key}
              label={selected.label}
              what={selected.what}
              transactional={builtIn?.transactional ?? false}
              enabled={selected.row?.enabled ?? false}
              hasRow={Boolean(selected.row)}
              initial={{
                subject: selected.row?.subject ?? (preview ? parameterise(preview.subject, variables) : ""),
                bodyHtml: selected.row?.bodyHtml ?? (preview ? parameterise(preview.html, variables) : ""),
                bodyText: selected.row?.bodyText ?? (preview ? parameterise(preview.text, variables) : ""),
                variables,
              }}
              builtIn={preview}
              versions={versions}
            />
          )}
        </>
      )}
    </AdminShell>
  );
}
