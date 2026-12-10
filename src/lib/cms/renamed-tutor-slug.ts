/**
 * The live slug for a tutor-profile URL that no longer exists, or null.
 *
 * A tutor's slug is rebuilt from their name and subjects, so adding a subject
 * renames the URL and the old one starts answering 404, taking its links and
 * its ranking with it (Search Console: "Not found (404)"). No slug history is
 * kept, so this matches on the part that survives a rename - the tutor's name
 * at the front of the slug - and answers only when exactly one public tutor
 * fits. The longest name wins ("priya-vivek" over "priya"); a tie is a 404,
 * never a guess.
 *
 * Pure, and kept out of public-tutors.ts so it can be tested without the
 * "server-only" marker that module carries.
 */
export function matchRenamedTutorSlug(
  requested: string,
  tutors: Array<{ slug: string; displayName: string }>,
): string | null {
  const wanted = requested.trim().toLowerCase();
  let best: string | null = null;
  let bestLength = 0;
  let tied = false;

  for (const tutor of tutors) {
    const name = tutor.displayName
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
    if (!name || !tutor.slug || tutor.slug === wanted) continue;
    if (wanted !== name && !wanted.startsWith(`${name}-`)) continue;

    if (name.length > bestLength) {
      best = tutor.slug;
      bestLength = name.length;
      tied = false;
    } else if (name.length === bestLength) {
      tied = true;
    }
  }

  return tied ? null : best;
}
