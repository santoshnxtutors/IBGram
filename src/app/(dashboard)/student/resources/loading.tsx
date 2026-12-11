import StudentResourcesPage from "./page";

/**
 * Resources has no data to wait for, so its loading state IS the page.
 *
 * Without this file the nearest boundary was `student/loading.tsx`, so opening
 * Resources flashed Home's title and skeleton first. With it, the prefetched
 * boundary is the finished page and the switch shows nothing in between.
 */
export default function Loading() {
  return <StudentResourcesPage />;
}
