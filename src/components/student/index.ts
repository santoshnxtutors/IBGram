/**
 * The student dashboard component set (studentplan.md §6).
 *
 * Import from `@/components/student`. S0 ships the structure, the marks, the
 * objects and the states — and nothing else, because a component with no
 * caller is a component with no requirements. Later phases add beside these:
 * `NeedsYouList` and `WeekStrip` (S1), `MonthCalendar` and `AttendanceGrid`
 * (S2), `TutorFilters` and `ShortlistBar` (S3), `SupportThread` (S4),
 * `PayNowSheet` and `RefundRow` (S5), `FamilyPanel` and `ConsentList` (S6).
 */

// Structure
export { PageTitle, Section, Panel, SplitColumns, studentButton, ParentBand } from "./chrome";
export { MetricRail, StatChips, type Metric, type StatChip } from "./stats";
export { Shelf, type ShelfSubject } from "./shelf";
export { JumpBar, type JumpLink } from "./jump-bar";
export {
  Sheet,
  useSheetExit,
  SHEET_DIALOG,
  SHEET_CARD,
  SHEET_CARD_STYLE,
  SHEET_OUT_MS,
  SHEET_DIALOG_LEAVING,
  SHEET_CARD_LEAVING,
} from "./sheet";
export { WorkColumn, WORK_CAP, type WorkItem } from "./work-column";
export {
  StudentShell,
  StudentSideRail,
  StudentBottomTabs,
  STUDENT_NAV,
  STUDENT_TABS,
  isStudentActive,
  type StudentDestination,
} from "./shell";

// Marks (shared with the console and the tutor surface; see marks.tsx)
export {
  Spine,
  BandStrip,
  AttainmentBand,
  TrackMeter,
  StatusDot,
  Money,
  Ref,
  Timestamp,
  Delta,
  PersonChip,
  PersonFace,
  TutorChip,
  Countdown,
  formatMoney,
  formatRelative,
  type SpineState,
  type DotTone,
} from "./marks";

// Objects
export {
  NextClassCard,
  NoNextClass,
  nextClassState,
  classEndsAt,
  dayGap,
  dayLabel,
  clockLabel,
  zoneLabel,
  JOIN_WINDOW_MS,
  COUNTDOWN_WINDOW_MS,
  DEFAULT_CLASS_MINS,
  type NextClass,
  type NextClassState,
} from "./next-class-card";
export {
  ClassRow,
  HomeworkRow,
  InvoiceRow,
  PackageCard,
  ProposalCard,
  ReviewPrompt,
  type ClassRowStatus,
  type InvoiceStatus,
} from "./objects";

// States
export { Skeleton, EmptyInvite, InlineError, NotMigrated, Toast, type ToastTone } from "./states";
