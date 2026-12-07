/**
 * One owner for `document.body.style.overflow`.
 *
 * The command palette and the mobile nav sheet each saved and restored the
 * value independently. Opening the sheet, then the palette, then pressing
 * Escape once closed both in a single React commit: the sheet's cleanup set
 * `""`, then the palette's cleanup restored its stale saved `"hidden"` — and
 * the admin page could not scroll again until a reload.
 *
 * A counter fixes it: the original value is captured when the count goes 0 → 1
 * and restored only when it returns to 0, whatever order the cleanups run in.
 */
let depth = 0;
let previousOverflow: string | null = null;

export function lockBodyScroll(): () => void {
  if (typeof document === "undefined") return () => {};

  if (depth === 0) {
    previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
  }
  depth += 1;

  let released = false;
  return () => {
    // Guard against a double-release: React can run a cleanup twice in
    // StrictMode, and a stray extra decrement would unlock while an overlay
    // is still open.
    if (released) return;
    released = true;
    depth = Math.max(0, depth - 1);
    if (depth === 0) {
      document.body.style.overflow = previousOverflow ?? "";
      previousOverflow = null;
    }
  };
}

/** Exported for tests. */
export function scrollLockDepth(): number {
  return depth;
}
