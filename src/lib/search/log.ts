"use server";

import { getServerUser } from "@/lib/auth/server";
import { prisma } from "@/lib/db";

import { MAX_TERM_LENGTH, isLoggableTerm, normaliseTerm } from "./gaps";

/**
 * Recording a search, from the page where one happens.
 *
 * Deliberately swallow-all, exactly like `src/lib/leads/ingest.ts` and for the
 * same reason: the student is trying to find a tutor. By the time this runs the
 * list is already on screen, so nothing here may surface — not an exception,
 * not a rejected promise the caller has to handle, not a wait. An analytics
 * row that fails to write is a gap in a backlog somebody can live with; a
 * search box that errors is a customer who thinks we are broken.
 *
 * The caller must not await it. The return type is `void` rather than a result
 * object precisely so there is nothing to check and nothing to render.
 */
export async function logSearch(input: {
  term: string;
  resultCount: number;
  city?: string | null;
  curriculum?: string | null;
  sourcePage?: string | null;
}): Promise<void> {
  try {
    // Capped before anything else touches it. `term` is free text from a
    // browser and reaches a column with no length limit of its own.
    const term = typeof input.term === "string" ? input.term.slice(0, MAX_TERM_LENGTH) : "";
    const normalised = normaliseTerm(term);
    // An empty term is not a search. Logging it would create a group keyed on
    // "" that tops the backlog on volume and means nothing.
    if (!isLoggableTerm(normalised)) return;

    /**
     * The session decides who searched, and whether we record at all.
     *
     * A server action is a public POST endpoint — the argument object is
     * whatever the caller sent, so a `userId` passed in would be a claim, not
     * a fact. Reading it from the session makes attribution honest, and the
     * same call doubles as the flood guard: the tutor list is behind the
     * dashboard's login redirect, so a real searcher always has a session and
     * an unauthenticated POST writes nothing.
     *
     * ponytail: no per-user rate ceiling beyond the caller's debounce. A
     * signed-in student could still spam rows; if that ever shows up in the
     * table, the ceiling belongs in Phase 6's rules engine, not here.
     */
    const user = await getServerUser();
    if (!user?.id) return;

    await prisma.searchLog.create({
      data: {
        term: term.trim(),
        normalised,
        // Clamped, not trusted: the count arrives from the client and a
        // negative or fractional value would make "returned nothing" wrong.
        resultCount: Math.max(0, Math.trunc(Number(input.resultCount) || 0)),
        city: facet(input.city),
        curriculum: facet(input.curriculum),
        sourcePage: facet(input.sourcePage),
        userId: user.id,
      },
    });

    /**
     * No `AuditLog` row, unlike every admin mutation.
     *
     * This IS a log, written by the person it describes, on their own search —
     * auditing it would double the write volume of a path that runs on every
     * search and fill the audit spine with noise that hides the mutations
     * worth reading. Nothing here changes a record anybody owns.
     */
  } catch {
    // Swallowed on purpose — see the module comment. There is no caller that
    // could do anything useful with the failure.
  }
}

/** A non-empty trimmed facet, capped. Blank and whitespace are "not recorded". */
function facet(value: string | null | undefined): string | null {
  const trimmed = typeof value === "string" ? value.trim().slice(0, MAX_TERM_LENGTH) : "";
  return trimmed.length > 0 ? trimmed : null;
}
