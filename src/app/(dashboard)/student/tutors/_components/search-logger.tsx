"use client";

/**
 * What was searched for, and whether we could serve it.
 *
 * The same write the previous version of this page made, kept working and kept
 * honest. It feeds the admin content-gap board, which ranks the SEO backlog by
 * volume and puts never-served terms at the top, so the quality of this row
 * matters more than the fact of it.
 *
 * Three things changed with the page becoming server-rendered, and all three
 * are improvements to the row rather than compromises:
 *
 *   1. **The term is now a submitted search, not a keystroke.** The old page
 *      filtered as you typed and had to debounce nine prefixes of "chemistry"
 *      down to one row. The debounce is kept anyway — it costs one timer and
 *      it is what stops React's development double-invoke writing twice.
 *   2. **`resultCount` is the real count.** It is computed on the server over
 *      the whole published directory, not over whatever a client fetch had
 *      arrived with. A failed fetch used to leave the count at 0 and write a
 *      served subject down as an unmet gap.
 *   3. **The facets are the ones the student ASKED for**, not the ones the
 *      results happen to have. A search that found nothing still carries its
 *      city and curriculum, and those are precisely the rows the backlog is
 *      built from.
 *
 * Fire-and-forget: not awaited, no state, failures dropped. `logSearch` is
 * swallow-all on the server for the same reason — a student looking for a
 * tutor must never wait on analytics.
 */

import { useEffect, useRef } from "react";

import { SEARCH_LOG_DELAY_MS, normaliseTerm, shouldLogSearch } from "@/lib/search/gaps";
import { logSearch } from "@/lib/search/log";

export function SearchLogger({
  term,
  resultCount,
  city,
  curriculum,
}: {
  term: string;
  /** How many tutors this student actually saw. */
  resultCount: number;
  city?: string | null;
  curriculum?: string | null;
}) {
  // A Map, not an object: a term like `__proto__` must be a key and not a
  // prototype lookup.
  const logged = useRef(new Map<string, number>());

  useEffect(() => {
    const normalised = normaliseTerm(term);
    if (!shouldLogSearch(normalised, logged.current.get(normalised), Date.now())) return;

    const timer = window.setTimeout(() => {
      // Stamped before the call, not after it, so a second effect run cannot
      // produce a second row while the first is still in flight.
      logged.current.set(normalised, Date.now());
      void logSearch({ term, resultCount, city, curriculum, sourcePage: "/student/tutors" }).catch(
        () => undefined,
      );
    }, SEARCH_LOG_DELAY_MS);

    return () => window.clearTimeout(timer);
  }, [term, resultCount, city, curriculum]);

  return null;
}
