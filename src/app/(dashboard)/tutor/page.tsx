import { TutorToday, type TodayLoad } from "./TutorToday";
import { loadPayStrip } from "./_lib/t1-actions";
import { loadStandingPanel } from "./_lib/t5-actions";
import { loadTodayClasses } from "./_lib/t3-actions";
import { loadTodayWork } from "./_lib/t3-today";

/**
 * Today (teacherplan.md §4.3–§4.5): metric rail → pay strip → today's column →
 * standing panel. The five stat tiles and the section-card grid are gone, not
 * restyled.
 *
 * ## Where the column's classes come from
 *
 * `loadTodayClasses()` — real `TeachingSession` rows, resolved in the tutor's
 * own timezone on the server. This page used to build the column out of
 * `DemoBooking` rows alone, which meant the hero surface of the dashboard
 * showed demos and not the classes the tutor actually teaches. Demo requests
 * still have a home — `/tutor/work` is the queue with the clock on it — and the
 * count of those waiting stays on the rail here.
 *
 * ## Why the loaders run here
 *
 * They were three server actions called from the client, and Next runs one
 * client's actions one at a time: three POSTs in a row, each repeating the auth
 * round trip, so the panels filled in one after another. Here they run
 * together, in the one request that renders the page.
 *
 * Only `default`, `metadata` and `dynamic` may be exported from a page file —
 * the client half lives beside it in `TutorToday.tsx`.
 */
export const dynamic = "force-dynamic";

/**
 * Coming back to this page within 30 seconds reuses the copy the browser already
 * has instead of waiting on the server again. Anything the tutor changes runs a
 * server action that calls revalidatePath, which drops the copy.
 */
export const unstable_dynamicStaleTime = 30;

/**
 * An empty load, not a fabricated one: the column renders its own "nothing
 * today" state when the classes could not be read.
 */
const NO_CLASSES: TodayLoad = {
  tutor: true,
  pending: false,
  zone: null,
  today: null,
  classes: [],
  weekCount: 0,
  studentCount: 0,
};

export default async function TutorTodayPage() {
  // A failed panel must not take the tutor's home page down. Each renders its
  // own "we cannot tell you" state for null.
  const [pay, standingLive, classes, work] = await Promise.all([
    loadPayStrip().then(
      (result) => result.strip,
      () => null,
    ),
    loadStandingPanel().catch(() => null),
    loadTodayClasses().catch(() => NO_CLASSES),
    // The open requests an empty day turns into, and what is waiting on the tutor.
    loadTodayWork().catch(() => null),
  ]);

  return <TutorToday pay={pay} standingLive={standingLive} classes={classes} work={work} />;
}
