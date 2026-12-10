import Link from "next/link";
import { FileText } from "lucide-react";

import { HEAVY_BYTES, HEAVY_WIDTH, formatBytes, usageLabel } from "@/lib/media/assets";
import { isOptimisableImage } from "@/lib/uploads";

import { AdminShell } from "../_components/AdminShell";
import { AdminEmptyState, AdminPageHeader, AdminSearchInput } from "../_components/AdminPrimitives";
import { requireCapability } from "../_lib/access";
import { MEDIA_PAGE_SIZE, loadMediaLibrary, unscannedSources, type JsonCheck, type MediaRow } from "../_lib/media-admin";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { LedgerSelectionProvider } from "../_ui/LedgerSelection";
import { Timestamp } from "../_ui/marks";
import { MetricRail, Panel, Section } from "../_ui/page-shell";
import { buildHref, parsePage } from "../_ui/ledger-state";
import { AltTextCell, DeleteAssetButton, MediaBulkBar, MediaUploader, ReoptimiseButton } from "./MediaControls";

export const dynamic = "force-dynamic";
export const metadata = { title: "Media library | IB Gram Admin" };

/**
 * Every file the site serves, on the Ledger.
 *
 * Three jobs beyond "show the files", each of which is a defect somebody has
 * to go and fix:
 *
 *   - **Alt text.** An image on a public page with none is an accessibility
 *     failure and a lost image-search signal at the same time, so it is a
 *     first-class view rather than a column you have to notice.
 *   - **Usage.** Which rows point at this file. Without it nobody can answer
 *     "is it safe to replace this?" except by clicking around the site.
 *   - **Orphans.** Files nothing points at — listed, never swept. The delete
 *     is one at a time, reason-gated and audited. The JSON files several
 *     thousand landing pages render from are searched too (a cached pass over
 *     `src`, see `json-usage.ts`); until that pass has finished, "unreferenced"
 *     says it only means the database.
 *   - **Weight and folders.** Oversized images can be re-optimised in place,
 *     and files moved between folders, one or many at a time (`actions.ts`
 *     says what each refuses and why).
 *
 * What it must never do is show a private upload. `tutor-applications/` and
 * `job-applications/` hold real CVs and identity documents; `isListableAsset`
 * keeps them out of the query and out of the rows, and the test for it is in
 * `src/lib/media/__tests__/assets.test.ts`.
 */

function previewOf(row: MediaRow) {
  if (!row.mimeType.startsWith("image/")) {
    return (
      <span
        className="inline-flex size-10 items-center justify-center rounded-[var(--ac-radius-sm)] border"
        style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)", color: "var(--ac-ink-3)" }}
      >
        <FileText aria-hidden style={{ width: 16, height: 16 }} />
      </span>
    );
  }
  return (
    // An arbitrary upload on an arbitrary provider: next/image would need
    // every host allow-listed, and a thumbnail of a file somebody uploaded a
    // minute ago is not worth a remote-pattern config change per provider.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={row.url}
      alt=""
      loading="lazy"
      width={40}
      height={40}
      className="size-10 rounded-[var(--ac-radius-sm)] border object-cover"
      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)" }}
    />
  );
}

function usageCell(row: MediaRow) {
  if (row.usageCount > 0) {
    return <span style={{ fontSize: "var(--ac-text-sm)" }}>{usageLabel(row.usage)}</span>;
  }
  if (row.referencedInText || row.referencedInJson) {
    return (
      <span style={{ color: "var(--ac-warn)", fontSize: "var(--ac-text-sm)", fontWeight: 600 }}>
        {row.referencedInText ? "In page text" : "In a page file"}
      </span>
    );
  }
  return (
    <span style={{ color: "var(--ac-ink-3)", fontSize: "var(--ac-text-sm)" }}>
      {row.referencedInJson === null ? "Not referenced in the database (JSON pages not checked)" : "Unreferenced"}
    </span>
  );
}

function reoptimiseCell(row: MediaRow) {
  if (row.weight !== "heavy") return null;
  const note = (text: string) => <span style={{ color: "var(--ac-ink-3)", fontSize: "var(--ac-text-xs)" }}>{text}</span>;
  if (row.provider !== "local") return note("On Cloudinary — can't be replaced from here");
  if (!isOptimisableImage(row.mimeType)) return note("This format is not re-encoded");
  return <ReoptimiseButton id={row.id} filename={row.filename} />;
}

function columnsFor(view: string, jsonCheck: JsonCheck): Array<LedgerColumn<MediaRow>> {
  const base: Array<LedgerColumn<MediaRow>> = [
    {
      key: "file",
      header: "File",
      width: "20rem",
      primary: true,
      cell: (row) => (
        <span className="flex min-w-0 items-center gap-2">
          {previewOf(row)}
          <span className="min-w-0">
            <a
              href={row.url}
              target="_blank"
              rel="noreferrer"
              className="block truncate font-medium"
              style={{ color: "var(--ac-ink)" }}
              title={row.filename}
            >
              {row.filename}
            </a>
            <span
              className="ac-num block truncate"
              style={{
                // The weight is the one fact in this line worth a colour: a
                // 4 MB hero image is a slow page, and nothing else in the
                // console says so.
                color: row.weight === "heavy" ? "var(--ac-warn)" : "var(--ac-ink-3)",
                fontSize: "var(--ac-text-xs)",
              }}
            >
              {row.mimeType.split("/")[1]?.toUpperCase() ?? row.mimeType} · {formatBytes(row.sizeBytes)}
              {row.width && row.height ? ` · ${row.width}×${row.height}` : ""}
            </span>
          </span>
        </span>
      ),
    },
    { key: "folder", header: "Folder", width: "9rem", cell: (row) => row.folder },
    {
      key: "altText",
      header: "Alt text",
      width: "18rem",
      cell: (row) =>
        row.alt === "not-an-image" ? (
          <span style={{ color: "var(--ac-ink-3)", fontSize: "var(--ac-text-sm)" }}>Not an image</span>
        ) : (
          <AltTextCell id={row.id} filename={row.filename} value={row.altText} required />
        ),
    },
    { key: "usage", header: "Used by", width: "14rem", cell: usageCell },
    {
      key: "createdAt",
      header: "Uploaded",
      width: "10rem",
      hideOnMobile: true,
      cell: (row) => <Timestamp value={row.createdAt} />,
    },
  ];

  if (view === "heavy") {
    return [...base, { key: "reoptimise", header: "Make smaller", width: "12rem", cell: reoptimiseCell }];
  }

  if (view !== "orphans") return base;

  return [
    ...base,
    {
      key: "delete",
      header: "Clean up",
      width: "9rem",
      cell: (row) => (
        <DeleteAssetButton
          id={row.id}
          filename={row.filename}
          unscanned={unscannedSources(jsonCheck.status === "ready")}
          referencedInText={row.referencedInText || row.referencedInJson === true}
        />
      ),
    },
  ];
}

const SECTION_LABELS: Record<string, string> = {
  all: "All files",
  "alt-missing": "Images with no alt text",
  orphans: "Unreferenced files",
  heavy: "Oversized images",
};

/** An empty table says why it is empty; a blank panel says nothing. */
const EMPTY_STATES: Record<string, { title: string; detail: string }> = {
  all: {
    title: "No files yet",
    detail:
      "Drop files into the box above. Application documents are stored separately and never appear here.",
  },
  "alt-missing": {
    title: "Every image has alt text",
    detail: "Nothing to fix. New uploads land here until somebody describes them.",
  },
  orphans: {
    title: "Nothing is unreferenced",
    detail: "Every file in the library is pointed at by at least one row. That is the state you want.",
  },
  heavy: {
    title: "No oversized images",
    detail: "Every image is within the weight and width budget, so none of them is slowing a page down.",
  },
};

export default async function MediaLibraryPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // media.manage, not content.edit: this page uploads into and deletes from the
  // shared asset store, so a stray delete here breaks pages whose author never
  // opened it.
  await requireCapability("media.manage");

  const params = await searchParams;
  const single = (key: string): string | null => {
    const value = params[key];
    const first = Array.isArray(value) ? value[0] : value;
    return first?.trim() || null;
  };

  const view = single("view") ?? "all";
  const folder = single("folder");
  const search = single("q");
  // `parsePage` reads both `page` and `per`, so the Ledger's rows-per-page
  // control changes the query rather than only the pager.
  const { page, pageSize } = parsePage(params, MEDIA_PAGE_SIZE);

  const library = await loadMediaLibrary({
    view,
    folder,
    search,
    page,
    pageSize,
    after: single("after"),
    before: single("before"),
  });
  const basePath = "/admin/media";
  const columns = columnsFor(view, library.jsonCheck);
  const json = library.jsonCheck;

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Content"
        title="Media library"
        description="Every file the site serves, what uses it, and which images are published with no alt text. Application documents are never listed here."
      />

      {library.error ? (
        <AdminEmptyState title="Media library unavailable" detail={library.error} />
      ) : (
        <>
          <MetricRail
            metrics={[
              {
                label: "Files",
                value: library.counts.all,
                href: buildHref(basePath, params, { view: null, page: null }),
                active: view === "all",
              },
              {
                label: "No alt text",
                value: library.counts.altMissing,
                href: buildHref(basePath, params, { view: "alt-missing", page: null }),
                active: view === "alt-missing",
              },
              {
                label: "Unreferenced",
                value: library.counts.orphans,
                href: buildHref(basePath, params, { view: "orphans", page: null }),
                active: view === "orphans",
              },
              {
                label: "Oversized",
                value: library.counts.heavy,
                href: buildHref(basePath, params, { view: "heavy", page: null }),
                active: view === "heavy",
              },
            ]}
          />

          <Section label="Upload">
            <MediaUploader folder={folder ?? "general"} />
          </Section>

          {library.folders.length > 0 && (
            <Section label="Folders">
              <div className="flex flex-wrap gap-1.5">
                <FolderChip href={buildHref(basePath, params, { folder: null, page: null })} label="All" active={!folder} />
                {library.folders.map((entry) => (
                  <FolderChip
                    key={entry.name}
                    href={buildHref(basePath, params, { folder: entry.name, page: null })}
                    label={`${entry.name} · ${entry.count}`}
                    active={folder === entry.name}
                  />
                ))}
              </div>
            </Section>
          )}

          {view === "orphans" && (
            <Panel className="mb-4">
              <p style={{ color: "var(--ac-ink)", fontWeight: 600, fontSize: "var(--ac-text-base)" }}>
                {json.status === "ready"
                  ? "“Unreferenced” means no row in the database, no JSON page file and no page in the site's code points at this file."
                  : "“Unreferenced” here means only that no row in the database points at this file. The JSON page files have not been checked yet."}
              </p>
              <p className="mt-1.5" style={{ color: "var(--ac-ink-2)", fontSize: "var(--ac-text-sm)" }}>
                Body text on CMS pages, blog posts and homepage sections is searched for the file&rsquo;s
                key — a match shows as &ldquo;In page text&rdquo;.{" "}
                {json.status === "ready"
                  ? `${json.files.toLocaleString("en-IN")} page files and source files were searched too — a match shows as “In a page file”. `
                  : json.status === "scanning"
                    ? "The page files are being searched now; reload in a minute to see which files they use. "
                    : `The page files could not be searched: ${json.reason} `}
                These are <strong>not</strong> searched: {unscannedSources(json.status === "ready").join("; ")}.
                Delete one at a time, and only when you know what it was for.
              </p>
              {!library.textSweepComplete && (
                <p className="mt-2" style={{ color: "var(--ac-danger)", fontWeight: 600, fontSize: "var(--ac-text-sm)" }}>
                  The body-text search hit its row limit, so this list is not trustworthy right now.
                  Nothing here has been checked against page content — do not delete from it.
                </p>
              )}
            </Panel>
          )}

          {view === "heavy" && (
            <Panel className="mb-4">
              <p style={{ color: "var(--ac-ink-2)", fontSize: "var(--ac-text-sm)" }}>
                Images over {formatBytes(HEAVY_BYTES)} or wider than{" "}
                {HEAVY_WIDTH.toLocaleString("en-IN")} pixels. New uploads over that are stored as a
                smaller WebP as they arrive. <strong>Re-optimise</strong> makes one already here smaller
                in place: at most {HEAVY_WIDTH.toLocaleString("en-IN")} pixels wide, in the same format,
                at the same address, so every page using it keeps working. The original is kept in a
                private backup folder on the server. Files on Cloudinary, and GIFs, are left as they are.
                Tick several rows to do them together.
              </p>
            </Panel>
          )}

          {view === "alt-missing" && library.counts.altMissing > 0 && (
            <Panel className="mb-4">
              <p style={{ color: "var(--ac-ink-2)", fontSize: "var(--ac-text-sm)" }}>
                Click the alt text cell to write one. Describe what the image shows and why it is on the
                page; an empty value is better than &ldquo;image&rdquo; or a repeated filename.
              </p>
            </Panel>
          )}

          {library.privateHidden > 0 && (
            <Panel className="mb-4">
              <p style={{ color: "var(--ac-ink-2)", fontSize: "var(--ac-text-sm)" }}>
                {library.privateHidden} {library.privateHidden === 1 ? "file was" : "files were"} left out
                of this page: they are tutor or job application documents, which are never listed here.
              </p>
            </Panel>
          )}

          <Section label={SECTION_LABELS[view] ?? "All files"}>
            <LedgerSelectionProvider pageIds={library.rows.map((row) => row.id)} totalMatching={library.total}>
              <Ledger
                caption="Uploaded files, newest first"
                columns={columns}
                rows={library.rows}
                selectable
                getRowLabel={(row) => row.filename}
                banner={<MediaBulkBar view={view} folders={library.folders.map((entry) => entry.name)} />}
                toolbar={
                  // A plain GET form: the search term is in the URL, so a
                  // filtered library is a link somebody can send. The hidden
                  // fields keep the view and folder a search is run inside.
                  <form method="get" action={basePath} className="flex w-full max-w-md items-center gap-2">
                    {view !== "all" && <input type="hidden" name="view" value={view} />}
                    {folder && <input type="hidden" name="folder" value={folder} />}
                    <div className="min-w-0 flex-1">
                      <AdminSearchInput placeholder="Search filename, alt text or key" defaultValue={search ?? ""} />
                    </div>
                    <button
                      type="submit"
                      className="h-9 shrink-0 rounded-[var(--ac-radius-sm)] border px-3 font-semibold"
                      style={{
                        borderColor: "var(--ac-line-strong)",
                        color: "var(--ac-navy-700)",
                        background: "var(--ac-surface)",
                        fontSize: "var(--ac-text-sm)",
                      }}
                    >
                      Search
                    </button>
                  </form>
                }
                getRowKey={(row) => row.id}
                // One spine, three facts, worst first: a published image with no
                // alt text is a live accessibility defect; an unpublished one is
                // untidy; an oversized one is a slow page waiting to happen.
                getRowState={(row) =>
                  row.alt === "missing" && row.usageCount > 0
                    ? "danger"
                    : row.alt === "missing" || row.weight === "heavy"
                      ? "attention"
                      : "idle"
                }
                basePath={basePath}
                query={params}
                total={library.total}
                pageState={library.pageState}
                empty={EMPTY_STATES[view] ?? EMPTY_STATES.all}
              />
            </LedgerSelectionProvider>
          </Section>
        </>
      )}
    </AdminShell>
  );
}

function FolderChip({ href, label, active }: { href: string; label: string; active: boolean }) {
  return (
    <Link
      href={href}
      className="rounded-[var(--ac-radius-sm)] border px-2.5 py-1 font-medium"
      style={{
        borderColor: active ? "var(--ac-navy-500)" : "var(--ac-line-strong)",
        background: active ? "var(--ac-azure-50)" : "var(--ac-surface)",
        color: active ? "var(--ac-navy-700)" : "var(--ac-ink-2)",
        fontSize: "var(--ac-text-xs)",
      }}
    >
      {label}
    </Link>
  );
}
