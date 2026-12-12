"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowUp, Save } from "lucide-react";

import { AC_MENU, SearchSelect } from "@/components/ui/search-select";

import { Ref } from "../_ui/marks";

export type TutorOption = {
  id: string;
  name: string;
  slug: string;
};

export type PageOption = {
  label: string;
  path: string;
};

/** Only what priming the three slots needs. The page keeps the rest. */
export type SlotPlacement = {
  tutorId: string;
  pagePath: string;
  sortOrder: number;
};

/**
 * Mirrors `normalizeTutorVisibilityPath` in @/lib/cms/tutor-visibility, which is
 * `server-only` and cannot be imported here. The custom-path box is free text,
 * so the path has to be normalised as it is typed — otherwise "/igcse" and
 * "/igcse/" look like two different pages in the slot preview and the server
 * then merges them on save.
 */
function normalizePath(value: string) {
  const trimmed = value.trim();
  if (!trimmed || trimmed === "/") return "/";
  const withoutOrigin = trimmed.replace(/^https?:\/\/[^/]+/i, "");
  const withLeadingSlash = withoutOrigin.startsWith("/") ? withoutOrigin : `/${withoutOrigin}`;
  const clean = withLeadingSlash.split(/[?#]/)[0] || "/";
  return clean.endsWith("/") ? clean : `${clean}/`;
}

/** The (up to) three tutors a page has saved, in their stored order. */
function slotsFor(placements: SlotPlacement[], path: string) {
  return placements
    .filter((placement) => placement.pagePath === path)
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .slice(0, 3)
    .map((placement) => placement.tutorId);
}

const FIELD_CLASS = "h-9 w-full min-w-0 rounded-[var(--ac-radius-sm)] border px-2";
const FIELD_STYLE = {
  borderColor: "var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink)",
  fontSize: "var(--ac-text-sm)",
} as const;

/**
 * The picker.
 *
 * Data arrives as props from the server page rather than from a fetch on mount:
 * the page already reads every tutor to build the ledger below, so loading the
 * same rows a second time in the browser bought nothing but a spinner. Saving
 * still goes through POST /admin/api/tutor-visibility — that route owns the
 * audit entry and the cache revalidation — and `router.refresh()` re-renders the
 * server page so the ledger and the metric rail agree with what was just saved.
 */
export function TutorVisibilityClient({
  pageOptions,
  tutors,
  placements,
}: {
  pageOptions: PageOption[];
  tutors: TutorOption[];
  placements: SlotPlacement[];
}) {
  const router = useRouter();
  const [pagePath, setPagePath] = useState(pageOptions[0]?.path ?? "/");
  const [customPath, setCustomPath] = useState("");
  const activePagePath = normalizePath(customPath || pagePath);
  const activePageLabel = pageOptions.find((option) => option.path === activePagePath)?.label || activePagePath;

  const [selectedIds, setSelectedIds] = useState<string[]>(() => slotsFor(placements, activePagePath));
  // One piece of state, not two: the text and whether it failed are the same
  // fact, and keeping them apart let a stale "Saved" sit next to a red tone.
  const [message, setMessage] = useState<{ text: string; failed: boolean } | null>(null);
  const [saving, setSaving] = useState(false);

  // Switching page resets the three slots to whatever that page has saved.
  // `placements` gets a new identity on every server render, so a save followed
  // by router.refresh() re-primes the slots from the stored order. Adjusted
  // during render (React's pattern for state derived from a changed input), not
  // in an effect, so the stale slots never paint for a frame.
  const [primedFor, setPrimedFor] = useState({ path: activePagePath, placements });
  if (primedFor.path !== activePagePath || primedFor.placements !== placements) {
    setPrimedFor({ path: activePagePath, placements });
    setSelectedIds(slotsFor(placements, activePagePath));
  }

  const tutorOptions = [
    ...tutors.map((tutor) => ({ value: tutor.id, label: tutor.name, hint: tutor.slug })),
    { value: "", label: "No tutor selected", pinned: true },
  ];

  const updateSlot = (index: number, tutorId: string) => {
    setSelectedIds((prev) => {
      const next = [...prev];
      if (!tutorId) {
        next.splice(index, 1);
        return next;
      }
      const withoutDuplicate = next.filter((id) => id !== tutorId);
      withoutDuplicate[index] = tutorId;
      return withoutDuplicate.filter(Boolean).slice(0, 3);
    });
  };

  const moveSlot = (index: number, direction: -1 | 1) => {
    setSelectedIds((prev) => {
      const next = [...prev];
      const target = index + direction;
      if (target < 0 || target >= next.length) return prev;
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  };

  const save = async () => {
    setSaving(true);
    setMessage({ text: "Saving…", failed: false });
    try {
      const response = await fetch("/admin/api/tutor-visibility", {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          pagePath: activePagePath,
          pageLabel: activePageLabel,
          assignments: selectedIds.map((tutorId, index) => ({ tutorId, sortOrder: index + 1, isActive: true })),
        }),
      });
      const json = await response.json();
      if (!response.ok) throw new Error(json.error || "Could not save tutor visibility.");
      router.refresh();
      setMessage({ text: `Saved ${json.saved} tutor${json.saved === 1 ? "" : "s"} for ${json.pagePath}`, failed: false });
    } catch (error) {
      setMessage({
        text: error instanceof Error ? error.message : "Could not save tutor visibility.",
        failed: true,
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="grid gap-4">
      <div className="grid gap-3 md:grid-cols-2">
        <label className="block">
          <span className="ac-section">Page</span>
          <select
            value={pagePath}
            onChange={(event) => {
              setCustomPath("");
              setPagePath(event.target.value);
            }}
            className={`mt-1.5 ${FIELD_CLASS}`}
            style={FIELD_STYLE}
          >
            {pageOptions.map((option) => (
              <option key={option.path} value={option.path}>
                {option.label} ({option.path})
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="ac-section">Custom page path</span>
          <input
            value={customPath}
            onChange={(event) => setCustomPath(event.target.value)}
            placeholder="/courses/ib/mathematics/"
            className={`mt-1.5 ${FIELD_CLASS}`}
            style={FIELD_STYLE}
          />
        </label>
      </div>

      <p className="flex flex-wrap items-center gap-2" style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)" }}>
        <span>Editing</span>
        <span style={{ color: "var(--ac-ink)", fontWeight: 600 }}>{activePageLabel}</span>
        <Ref value={activePagePath} />
      </p>

      <ul
        className="overflow-hidden rounded-[var(--ac-radius-sm)] border"
        style={{ borderColor: "var(--ac-line)" }}
      >
        {[0, 1, 2].map((index) => (
          <li
            key={index}
            className="flex items-center gap-2 border-t px-3 py-2 first:border-t-0"
            style={{ borderColor: "var(--ac-line)" }}
          >
            <span className="ac-num w-7 shrink-0 font-semibold" style={{ color: "var(--ac-ink-3)" }}>
              #{index + 1}
            </span>
            {/* min-w-0 flex-1: SearchSelect wraps its trigger in a div, which
                is the flex item here and has to take the row's free width. */}
            <div className="min-w-0 flex-1">
              <SearchSelect
                label={`Tutor in slot ${index + 1}`}
                value={selectedIds[index] ?? ""}
                onChange={(tutorId) => updateSlot(index, tutorId)}
                options={tutorOptions}
                placeholder="No tutor selected"
                searchPlaceholder={`Search ${tutors.length} tutors by name or slug`}
                className={FIELD_CLASS}
                style={{ ...FIELD_STYLE, background: "var(--ac-surface-2)" }}
                menuClassName={AC_MENU}
              />
            </div>
            <button
              type="button"
              onClick={() => moveSlot(index, -1)}
              className="grid size-9 shrink-0 place-items-center rounded-[var(--ac-radius-sm)] border"
              style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink-2)" }}
              aria-label={`Move slot ${index + 1} up`}
            >
              <ArrowUp className="size-4" />
            </button>
            <button
              type="button"
              onClick={() => moveSlot(index, 1)}
              className="grid size-9 shrink-0 place-items-center rounded-[var(--ac-radius-sm)] border"
              style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink-2)" }}
              aria-label={`Move slot ${index + 1} down`}
            >
              <ArrowDown className="size-4" />
            </button>
          </li>
        ))}
      </ul>

      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* role="status" so the save result is announced; a screen reader got
            nothing from the old silently-swapped paragraph. */}
        <p
          role="status"
          style={{
            fontSize: "var(--ac-text-sm)",
            color: message?.failed ? "var(--ac-danger)" : "var(--ac-ink-2)",
          }}
        >
          {message?.text ?? "Pick up to three tutors, in the order they should appear."}
        </p>
        <button
          type="button"
          onClick={save}
          disabled={saving}
          className="inline-flex h-9 items-center gap-2 rounded-[var(--ac-radius-sm)] px-3 font-semibold disabled:opacity-40"
          style={{
            background: "var(--ac-navy-500)",
            color: "var(--ac-ink-on-fill)",
            fontSize: "var(--ac-text-xs)",
          }}
        >
          <Save className="size-4" />
          Save visibility
        </button>
      </div>
    </div>
  );
}
