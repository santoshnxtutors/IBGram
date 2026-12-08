import Link from "next/link";

import { prisma } from "@/lib/db";

import { AdminShell } from "../_components/AdminShell";
import { AdminEmptyState, AdminPageHeader } from "../_components/AdminPrimitives";
import { isMissingTableError, requireCapability } from "../_lib/access";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { StatusDot, Timestamp } from "../_ui/marks";
import { MetricRail, Panel, Section } from "../_ui/page-shell";
import { RepliesClient } from "./RepliesClient";

export const dynamic = "force-dynamic";
export const metadata = { title: "Canned replies | IB Gram Admin" };

/**
 * The saved replies an operator picks from instead of retyping an answer.
 *
 * Ordered by use, descending. That is not a sort somebody chose — it is the
 * point of the page. A picker holding forty replies in alphabetical order makes
 * the four that answer most questions as hard to find as the one written for a
 * situation that happened once, and the usage count is the only honest signal
 * of which is which.
 *
 * The inbox's reply box (/admin/conversations/<id>) inserts these and
 * increments `usageCount` when the reply is sent. Until the first one is, the
 * page says so, rather than presenting an empty column as though replies were
 * going unused.
 */

const BASE_PATH = "/admin/replies";

type ReplyRow = {
  id: string;
  title: string;
  body: string;
  tags: string[];
  usageCount: number;
  lastUsedAt: Date | null;
  enabled: boolean;
};

/** The first line, at menu length. The editor below shows the whole thing. */
function snippet(body: string): string {
  const flat = body.replace(/\s+/g, " ").trim();
  return flat.length > 110 ? `${flat.slice(0, 109)}…` : flat;
}

function TagPills({ tags }: { tags: string[] }) {
  if (tags.length === 0) {
    return <span style={{ color: "var(--ac-ink-3)" }}>untagged</span>;
  }
  return (
    <span style={{ display: "flex", flexWrap: "wrap", gap: "4px" }}>
      {tags.map((tag) => (
        <span
          key={tag}
          style={{
            border: "1px solid var(--ac-line)",
            borderRadius: "var(--ac-radius-sm)",
            padding: "0 6px",
            fontSize: "var(--ac-text-xs)",
            color: "var(--ac-ink-2)",
            whiteSpace: "nowrap",
          }}
        >
          {tag}
        </span>
      ))}
    </span>
  );
}

const COLUMNS: Array<LedgerColumn<ReplyRow>> = [
  { key: "title", header: "Reply", width: "16rem", primary: true, cell: (row) => row.title },
  { key: "body", header: "Opens with", width: "22rem", cell: (row) => snippet(row.body) },
  { key: "tags", header: "Tags", width: "14rem", cell: (row) => <TagPills tags={row.tags} /> },
  {
    key: "usageCount",
    header: "Used",
    width: "6rem",
    align: "right",
    cell: (row) => row.usageCount,
  },
  {
    key: "lastUsedAt",
    header: "Last used",
    width: "9rem",
    cell: (row) => <Timestamp value={row.lastUsedAt} />,
  },
  {
    key: "enabled",
    header: "In picker",
    width: "7rem",
    cell: (row) =>
      row.enabled ? <StatusDot tone="ok" label="Yes" /> : <StatusDot tone="idle" label="Hidden" />,
  },
];

export default async function RepliesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // automation.manage: a canned reply is a sentence the business sends in its
  // own name, so editing one is the same class of power as editing a rule.
  await requireCapability("automation.manage");

  const query = await searchParams;
  const rawTag = Array.isArray(query.tag) ? query.tag[0] : query.tag;
  const activeTag = typeof rawTag === "string" && rawTag.trim() ? rawTag.trim().toLowerCase() : null;

  let all: ReplyRow[] = [];
  let loadError: string | null = null;

  try {
    all = (await prisma.cannedReply.findMany({
      where: { surface: "threads" },
      // Most-used first, then the ones never used yet, alphabetically — so a
      // brand-new reply lands in a predictable place rather than wherever the
      // database felt like putting it.
      orderBy: [{ usageCount: "desc" }, { title: "asc" }],
      select: {
        id: true,
        title: true,
        body: true,
        tags: true,
        usageCount: true,
        lastUsedAt: true,
        enabled: true,
      },
    })) as ReplyRow[];
  } catch (error) {
    loadError = isMissingTableError(error)
      ? "Canned replies are not set up on this environment yet — the Phase 6 migration has not been run."
      : error instanceof Error
        ? error.message
        : "Could not load canned replies.";
  }

  // ponytail: the tag chips need every tag and the table needs a subset, so one
  // query is fetched whole and filtered here. A picker holds tens of replies,
  // not thousands; push the filter into the `where` if that stops being true.
  const rows = activeTag ? all.filter((row) => row.tags.includes(activeTag)) : all;

  const tagCounts = new Map<string, number>();
  for (const row of all) {
    for (const tag of row.tags) tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
  }
  const tags = [...tagCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

  const live = all.filter((row) => row.enabled).length;
  const used = all.filter((row) => row.usageCount > 0).length;

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Automation"
        title="Canned replies"
        description="Saved answers an operator inserts instead of retyping. Ordered by how often each one is actually used, so the replies that carry the work sit at the top."
      />

      <MetricRail
        metrics={[
          { label: "Replies", value: all.length },
          { label: "In the picker", value: live },
          { label: "Tags", value: tags.length },
          { label: "Ever used", value: used },
        ]}
      />

      {loadError ? (
        <AdminEmptyState title="Canned replies unavailable" detail={loadError} />
      ) : (
        <>
          {all.length > 0 && used === 0 && (
            <Panel>
              {/* Otherwise every count reads as zero and the page looks like
                  it is failing to record use, rather than waiting for the
                  surface that does the recording. */}
              <p style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)" }}>
                Nothing has been used yet. A reply is counted each time somebody inserts it from the
                reply box on a conversation in the inbox and sends it.
              </p>
            </Panel>
          )}

          {tags.length > 0 && (
            <Section label="Filter by tag">
              <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
                <TagLink href={BASE_PATH} label={`All ${all.length}`} active={!activeTag} />
                {tags.map(([tag, count]) => (
                  <TagLink
                    key={tag}
                    href={`${BASE_PATH}?tag=${encodeURIComponent(tag)}`}
                    label={`${tag} ${count}`}
                    active={activeTag === tag}
                  />
                ))}
              </div>
            </Section>
          )}

          <Section label={activeTag ? `Tagged "${activeTag}"` : "Every reply, most used first"}>
            <Ledger
              caption="Canned replies"
              columns={COLUMNS}
              rows={rows}
              getRowKey={(row) => row.id}
              getRowState={(row) => (row.enabled ? "active" : "idle")}
              empty={{
                title: activeTag ? `No reply is tagged "${activeTag}"` : "No canned replies yet",
                detail: activeTag
                  ? "Clear the tag filter to see the rest."
                  : "Write the three answers you send most often. Each one saved here is an answer nobody has to type twice.",
              }}
            />
          </Section>

          {/* `all`, not the filtered rows: the editor must still reach a reply
              whose tag is not the one currently selected, or filtering the
              table would quietly take replies out of reach of being fixed. */}
          <RepliesClient
            replies={all.map((row) => ({
              id: row.id,
              title: row.title,
              body: row.body,
              tags: row.tags,
              enabled: row.enabled,
            }))}
            knownTags={tags.map(([tag]) => tag)}
          />
        </>
      )}
    </AdminShell>
  );
}

function TagLink({ href, label, active }: { href: string; label: string; active: boolean }) {
  return (
    <Link
      href={href}
      style={{
        border: "1px solid var(--ac-line-strong)",
        borderRadius: "var(--ac-radius-sm)",
        padding: "4px 10px",
        fontSize: "var(--ac-text-sm)",
        fontWeight: active ? 700 : 500,
        color: active ? "var(--ac-ink-on-fill)" : "var(--ac-ink-2)",
        background: active ? "var(--ac-navy-500)" : "var(--ac-surface)",
      }}
    >
      {label}
    </Link>
  );
}
