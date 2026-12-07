/**
 * The resources library a tutor owns — teacherplan.md §7 Phase T3.
 *
 * > *"Resources — a library the tutor owns, attachable to any session or
 * > student."*
 *
 * Pure rules only. The DB reads live in
 * `src/app/(dashboard)/tutor/_lib/t3-resources-data.ts` behind the
 * not-migrated gate.
 */

/** "file" or "link". A resource is one or the other, never both. */
export type ResourceKind = "file" | "link";

export const RESOURCE_KINDS: readonly ResourceKind[] = ["file", "link"] as const;

export function isResourceKind(value: unknown): value is ResourceKind {
  return typeof value === "string" && (RESOURCE_KINDS as readonly string[]).includes(value);
}

export type TutorResource = {
  id: string;
  title: string;
  description: string | null;
  kind: ResourceKind;
  assetId: string | null;
  url: string | null;
  subject: string | null;
  createdAt: Date;
};

/** What a resource is attached to. Exactly one of the two. */
export type ResourceTarget =
  | { kind: "session"; sessionId: string }
  | { kind: "student"; studentId: string };

/**
 * The natural key for an attachment, so a double submit is refused by the
 * database rather than by an `if`.
 *
 * ## Why the nulls are collapsed to empty strings
 *
 * `ResourceLink` cannot use a composite unique over
 * `(resourceId, sessionId, studentId)`: **Postgres treats NULLs in a unique
 * index as DISTINCT.** A resource attached to a student has a null
 * `sessionId`, so two identical attachments would both be allowed and the
 * constraint would quietly do nothing — the failure mode that looks tested
 * because the session case passes.
 *
 * Collapsing to a single non-null column makes it one real UNIQUE, evaluated
 * under the row lock. Same device as `TeachingHoliday.key`, for the same
 * reason, and the two should stay the same shape.
 *
 * The separator is a character that cannot appear in a cuid, so
 * `("ab", "")` and `("a", "b")` cannot collide.
 */
export function resourceLinkKey(resourceId: string, target: ResourceTarget): string {
  const sessionId = target.kind === "session" ? target.sessionId : "";
  const studentId = target.kind === "student" ? target.studentId : "";
  return `${resourceId}\u0000${sessionId}\u0000${studentId}`;
}

export const MAX_RESOURCE_TITLE = 140;
export const MAX_RESOURCE_DESCRIPTION = 1_000;

/**
 * Schemes a resource link may use.
 *
 * An allow-list, not a block-list. `javascript:` is the obvious one, but
 * `data:` is the one that gets missed — a `data:text/html` URL rendered as a
 * link is a stored XSS that runs in the viewer's session, and a tutor's
 * resource list is shown to students.
 */
const ALLOWED_SCHEMES = new Set(["http:", "https:"]);

/**
 * Is this a link we are willing to render and follow?
 *
 * Returns the normalised URL, or null. Never throws — `new URL` throws on
 * anything unparseable and this is called from a render path.
 */
export function safeResourceUrl(raw: string | null | undefined): string | null {
  const text = (raw ?? "").trim();
  if (!text) return null;

  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    // A bare "example.com/worksheet.pdf" is what people actually paste.
    try {
      parsed = new URL(`https://${text}`);
    } catch {
      return null;
    }
  }

  if (!ALLOWED_SCHEMES.has(parsed.protocol)) return null;
  return parsed.toString();
}

export type ResourceDraft = {
  title: string;
  description: string | null;
  kind: ResourceKind;
  assetId: string | null;
  url: string | null;
  subject: string | null;
};

/**
 * Validate a resource before it is saved, in the tutor's words.
 *
 * The kind/column agreement is checked rather than inferred: a row with
 * `kind: "link"` and no url renders as a dead entry in the library, and the
 * tutor has no way to tell what went wrong. Catching it here means the message
 * says which field is missing.
 */
export function validateResource(draft: Partial<ResourceDraft>): string[] {
  const problems: string[] = [];

  const title = (draft.title ?? "").trim();
  if (!title) problems.push("Give it a title you will recognise later.");
  else if (title.length > MAX_RESOURCE_TITLE)
    problems.push(`The title is ${title.length} characters — keep it under ${MAX_RESOURCE_TITLE}.`);

  if ((draft.description ?? "").length > MAX_RESOURCE_DESCRIPTION)
    problems.push(`The description is longer than ${MAX_RESOURCE_DESCRIPTION} characters.`);

  if (!isResourceKind(draft.kind)) {
    problems.push("Choose whether this is a file or a link.");
    return problems;
  }

  if (draft.kind === "file" && !draft.assetId) problems.push("Choose a file to upload.");
  if (draft.kind === "link") {
    if (!(draft.url ?? "").trim()) problems.push("Paste the link.");
    else if (!safeResourceUrl(draft.url)) problems.push("That link does not look like a web address starting http:// or https://.");
  }

  return problems;
}

/**
 * Group a tutor's library for the picker.
 *
 * Subject first because that is how a tutor thinks about their own material,
 * then newest first within each group. Resources with no subject collect under
 * one heading at the end rather than being hidden — an untagged worksheet is
 * still a worksheet, and dropping it from the list makes the library look
 * lossy.
 */
export function groupBySubject(
  resources: readonly TutorResource[],
): Array<{ subject: string; items: TutorResource[] }> {
  const groups = new Map<string, TutorResource[]>();

  for (const resource of resources) {
    const key = (resource.subject ?? "").trim() || "Not filed under a subject";
    const bucket = groups.get(key);
    if (bucket) bucket.push(resource);
    else groups.set(key, [resource]);
  }

  const sorted = [...groups.entries()]
    .map(([subject, items]) => ({
      subject,
      items: [...items].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()),
    }))
    .sort((a, b) => a.subject.localeCompare(b.subject));

  // The catch-all goes last wherever its name happens to sort.
  const unfiled = sorted.findIndex((g) => g.subject === "Not filed under a subject");
  if (unfiled >= 0) sorted.push(...sorted.splice(unfiled, 1));

  return sorted;
}
