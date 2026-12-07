import { normalisePath } from "./orphans";

/**
 * Pages wearing the same clothes.
 *
 * Pure. Groups pages by the normalised value of a metadata field and returns
 * the values more than one page claims.
 *
 * ## Why normalise before comparing
 *
 * Two titles that differ only in case, in spacing, or in a trailing pipe are
 * the same title to Google and to a person reading a SERP. Comparing the raw
 * strings reports zero duplicates on a site whose templates emit
 * `IB Tutor in Dubai | IB Gram` and `IB tutor in Dubai  | IB Gram`, which is
 * exactly the site this runs against.
 *
 * ## Why a blank is not a duplicate
 *
 * Forty pages with no meta description are forty pages with a MISSING
 * description, which is a different defect with a different fix, already
 * counted elsewhere. Folding them into "duplicates" produces one enormous
 * group that buries every real one.
 *
 * ## Why groups carry their content set
 *
 * The same reason the orphan report groups by first path segment: "every page
 * under /uae/ shares one H1" names a template, and a template is one fix.
 */

export type DuplicateField = "title" | "description" | "h1";

export type DuplicatePage = {
  path: string;
  title?: string | null;
  description?: string | null;
  h1?: string | null;
};

export type DuplicateGroup = {
  field: DuplicateField;
  /** The normalised value the pages share. */
  value: string;
  /** How many pages share it, in full — `paths` below may be capped. */
  count: number;
  /** Up to `pathsPerGroup` of them. */
  paths: string[];
  /** True when `paths` is shorter than `count`. */
  pathsCapped: boolean;
  /** First path segment of each page, deduped. One set means one template. */
  sets: string[];
};

export type DuplicateReport = {
  /** Largest groups first. Capped — read `total`. */
  groups: DuplicateGroup[];
  total: number;
  shown: number;
  capped: boolean;
  byField: Record<DuplicateField, number>;
  /** How many pages are inside at least one duplicate group. */
  affectedPages: number;
  pages: number;
  /** Pages with nothing in that field at all. Not duplicates — a separate defect. */
  blankByField: Record<DuplicateField, number>;
  verdict: string;
};

const ALL_FIELDS: DuplicateField[] = ["title", "description", "h1"];

/**
 * Case, whitespace and trailing separators removed.
 *
 * Deliberately NOT stemming, stripping stop words or hashing shingles: this
 * answers "are these literally the same string" and says so. Near-duplicate
 * CONTENT is a different question with a different threshold, and conflating
 * them gives a number nobody can act on.
 */
export function normaliseValue(value: string | null | undefined): string {
  if (!value || typeof value !== "string") return "";
  return value
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[\s|\-–—:·,.]+$/u, "")
    .trim()
    .toLowerCase();
}

function setOf(path: string): string {
  return path.split("/")[1] || "(root)";
}

export function findDuplicates(input: {
  pages: readonly DuplicatePage[];
  /** Which fields to compare. Defaults to all three. */
  fields?: readonly DuplicateField[];
  /** Cap the reported groups. Counts are always complete. */
  limit?: number;
  /** Cap the paths listed inside one group. */
  pathsPerGroup?: number;
}): DuplicateReport {
  const limit = input.limit ?? 100;
  const pathsPerGroup = input.pathsPerGroup ?? 10;
  const fields = input.fields ?? ALL_FIELDS;

  const buckets = new Map<string, Map<string, Set<string>>>();
  const blankByField: Record<DuplicateField, number> = { title: 0, description: 0, h1: 0 };
  for (const field of fields) buckets.set(field, new Map());

  const seenPaths = new Set<string>();

  for (const page of input.pages) {
    const path = normalisePath(page.path);
    if (!path) continue;
    seenPaths.add(path);

    for (const field of fields) {
      const value = normaliseValue(page[field]);
      if (!value) {
        blankByField[field] += 1;
        continue;
      }
      const byValue = buckets.get(field)!;
      const paths = byValue.get(value) ?? new Set<string>();
      paths.add(path);
      byValue.set(value, paths);
    }
  }

  const groups: DuplicateGroup[] = [];
  const affected = new Set<string>();

  for (const field of fields) {
    for (const [value, paths] of buckets.get(field)!) {
      if (paths.size < 2) continue;
      const sorted = [...paths].sort();
      for (const path of sorted) affected.add(path);
      groups.push({
        field,
        value,
        count: sorted.length,
        paths: sorted.slice(0, pathsPerGroup),
        pathsCapped: sorted.length > pathsPerGroup,
        sets: [...new Set(sorted.map(setOf))].sort(),
      });
    }
  }

  groups.sort((a, b) => b.count - a.count || a.field.localeCompare(b.field) || a.value.localeCompare(b.value));

  const byField: Record<DuplicateField, number> = { title: 0, description: 0, h1: 0 };
  for (const group of groups) byField[group.field] += 1;

  return {
    groups: groups.slice(0, limit),
    total: groups.length,
    shown: Math.min(groups.length, limit),
    capped: groups.length > limit,
    byField,
    affectedPages: affected.size,
    pages: seenPaths.size,
    blankByField,
    verdict: verdictFor({ pages: seenPaths.size, groups: groups.length, affected: affected.size, worst: groups[0] }),
  };
}

function verdictFor(input: {
  pages: number;
  groups: number;
  affected: number;
  worst: DuplicateGroup | undefined;
}): string {
  if (input.pages === 0) return "No pages were supplied, so nothing was compared.";
  if (input.groups === 0) return `All ${input.pages} pages carry a distinct title, description and H1.`;
  const share = Math.round((input.affected / input.pages) * 100);
  const worst = input.worst;
  const lead = `${input.affected} of ${input.pages} pages (${share}%) share a title, description or H1 with another page.`;
  if (!worst) return lead;
  const where = worst.sets.length === 1 ? ` all under /${worst.sets[0]}/` : "";
  return `${lead} The worst is one ${worst.field} on ${worst.count} pages${where} — that is a template, not ${worst.count} mistakes.`;
}
