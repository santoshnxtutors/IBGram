/**
 * The tutor dashboard component set (teacherplan.md §6).
 *
 * Import from `@/components/tutor`. Later phases add Objects beside these —
 * `AttendanceControl`, `LessonNoteEditor`, `AvailabilityGrid`, `RequestCard`,
 * `ProposalRow`, `SessionLedgerRow`, `PayoutCard`, `VerificationChecklist`,
 * `StudentRosterRow` — each owned by the phase that first needs it. T0 ships
 * only the structure, the marks and the states, because a component with no
 * caller is a component with no requirements.
 */

// Structure
export { PageTitle, Section, Panel, SplitColumns, tutorButton, tutorField, Field } from "./chrome";
export { MetricRail, PayStrip, type Metric } from "./rails";
export { TodayColumn, ClassRow, classAction, classEnd, JOIN_WINDOW_MS, DEFAULT_DURATION_MINS } from "./today-column";
export type { TodayClass, ClassAction } from "./today-column";
export { StandingPanel, type StandingMeasure } from "./standing-panel";
export { DayRibbon, ribbonSummary } from "./day-ribbon";
export { SubNav, type SubNavItem } from "./sub-nav";
export { GroupNav } from "./group-nav";
export { HideAmounts } from "./hide-amounts";
export { GROUPS, FOOTER_LINKS, onPath, groupOf, type NavGroup, type NavLink } from "./nav";
export {
  TutorShell,
  SideRail,
  BottomTabs,
  TUTOR_NAV,
  TUTOR_TABS,
  isActive,
  type TutorDestination,
} from "./shell";

// Marks (shared with the console; see marks.tsx)
export {
  Spine,
  BandStrip,
  TrackMeter,
  StatusDot,
  Money,
  Ref,
  Timestamp,
  Delta,
  Sparkline,
  PersonChip,
  Countdown,
  Rating,
  formatMoney,
  formatRelative,
  type SpineState,
  type DotTone,
} from "./marks";

// States
export { Skeleton, EmptyInvite, InlineError, NotMigrated } from "./states";
