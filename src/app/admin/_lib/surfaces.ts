import type { FilterField } from "../_ui/ledger-filters";
import type { Capability } from "./capabilities";
import { SESSION_STATUSES, SESSION_STATUS_LABELS } from "./sessions-shared";

/**
 * What each table surface publishes: the fields it can be filtered by, the
 * columns it can be sorted by, and the columns an export may contain.
 *
 * This is the allow-list the whole ledger is built on. `toPrismaWhere` will
 * only compile a clause whose key appears here, and `parseMultiSort` will only
 * accept a sort key listed here — so the query string, which comes from the
 * browser, can never name a column the surface did not publish. Adding a field
 * here is the deliberate act of exposing it.
 *
 * Deliberately NOT derived from the Prisma schema by reflection: a generated
 * allow-list would silently start exposing every new column somebody adds to a
 * model, including the next `passwordHash`.
 */

export type SurfaceDefinition = {
  /** Stable id used in SavedView.surface, ExportRequest.surface and audit rows. */
  key: string;
  label: string;
  /** Prisma model name, for the inspector and bulk runner. */
  entityType: string;
  filterFields: FilterField[];
  /** Columns a URL may sort by. */
  sortableKeys: string[];
  /**
   * Columns worth banding the table by. A SUBSET of sortableKeys, because
   * grouping is implemented as ordering — and deliberately narrower still:
   * grouping by a name or a timestamp yields one band per row, which is a
   * worse table rather than a summarised one.
   */
  groupableKeys: string[];
  /**
   * Columns an export may contain, with their header text. `capability` marks a
   * money column, for the export to leave out when the viewer lacks it.
   */
  exportColumns: Array<{ key: string; header: string; pii?: boolean; capability?: Capability }>;
  /** Capability needed to see this surface at all. */
  viewCapability: string;
};

const LEAD_STATUS = [
  { value: "new", label: "New" },
  { value: "reviewing", label: "Reviewing" },
  { value: "contacted", label: "Contacted" },
  { value: "closed", label: "Closed" },
  { value: "spam", label: "Spam" },
];

const TUTOR_STATUS = [
  { value: "draft", label: "Draft" },
  { value: "active", label: "Active" },
  { value: "paused", label: "Paused" },
  { value: "archived", label: "Archived" },
];

const STUDENT_STATUS = [
  { value: "new", label: "New" },
  { value: "contacted", label: "Contacted" },
  { value: "matched", label: "Matched" },
  { value: "closed", label: "Closed" },
];

const STUDENT_CURRICULUM = [
  { value: "IB", label: "IB" },
  { value: "IGCSE", label: "IGCSE" },
];

const LEAD_STAGE = [
  { value: "new", label: "New" },
  { value: "contacted", label: "Contacted" },
  { value: "qualified", label: "Qualified" },
  { value: "demo", label: "Demo booked" },
  { value: "won", label: "Won" },
  { value: "lost", label: "Lost" },
];

const LEAD_SOURCE_TYPE = [
  { value: "ContactLead", label: "Contact form" },
  { value: "DemoRequest", label: "Demo request" },
  { value: "Tutor", label: "Tutor application" },
  { value: "JobApplication", label: "Job application" },
];

export const SURFACES: Record<string, SurfaceDefinition> = {
  demand: {
    key: "demand",
    label: "Demand desk",
    /**
     * The worked queue, not the raw intake table.
     *
     * `Lead` carries the owner, the stage and the SLA clock for rows that live
     * in four different intake tables. /admin/leads still shows ContactLead
     * itself, which is the right place to read a message; this is the right
     * place to work one.
     */
    entityType: "Lead",
    viewCapability: "leads.view",
    filterFields: [
      { key: "stage", label: "Stage", type: "enum", options: LEAD_STAGE },
      { key: "sourceType", label: "Arrived as", type: "enum", options: LEAD_SOURCE_TYPE },
      { key: "source", label: "Source page", type: "text", nullable: true },
      { key: "subject", label: "Subject", type: "text", nullable: true },
      { key: "curriculum", label: "Curriculum", type: "text", nullable: true },
      { key: "city", label: "City", type: "text", nullable: true },
      { key: "language", label: "Language", type: "text", nullable: true },
      { key: "value", label: "Value", type: "number", nullable: true, capability: "money.view" },
      { key: "outcome", label: "Outcome", type: "text", nullable: true },
      // Nested through the relation, which is what `path` is for.
      { key: "owner", label: "Owner", type: "text", path: "owner.user.username" },
      { key: "slaDueAt", label: "Due", type: "date", nullable: true },
      { key: "slaBreachedAt", label: "Breached", type: "date", nullable: true },
      { key: "firstResponseAt", label: "First reply", type: "date", nullable: true },
      { key: "createdAt", label: "Arrived", type: "date" },
    ],
    sortableKeys: ["stage", "sourceType", "city", "value", "slaDueAt", "createdAt", "updatedAt"],
    groupableKeys: ["stage", "sourceType", "city"],
    exportColumns: [
      { key: "sourceType", header: "Arrived as" },
      { key: "stage", header: "Stage" },
      { key: "owner", header: "Owner" },
      { key: "subject", header: "Subject" },
      { key: "city", header: "City" },
      { key: "value", header: "Value", capability: "money.view" },
      { key: "slaDueAt", header: "Due" },
      { key: "createdAt", header: "Arrived" },
    ],
  },

  leads: {
    key: "leads",
    label: "Leads & messages",
    entityType: "ContactLead",
    viewCapability: "leads.view",
    filterFields: [
      { key: "name", label: "Name", type: "text", pii: true },
      { key: "email", label: "Email", type: "text", pii: true },
      { key: "phone", label: "Phone", type: "text", pii: true, nullable: true },
      /**
       * How one lead is addressed, since this surface has no detail page.
       *
       * The command palette links a result here, and before this field existed
       * the only way to name a row was `email is <address>` -- which put the
       * real address in the URL, the browser history and the DOM of every
       * operator who could search, while the same address was masked two lines
       * above. An opaque id is not personal data, so it is deliberately not
       * `pii`; the export gate reads `exportColumns`, which still marks the
       * name, address and number, so filtering by id does not downgrade an
       * export of them.
       *
       * `is` only. `contains` over a uuid finds nothing anybody meant, and
       * `empty` would compile to `{ id: null }` against a NOT NULL primary key,
       * which Prisma rejects at runtime rather than returning no rows.
       */
      { key: "id", label: "Lead ID", type: "text", operators: ["is"] },
      { key: "status", label: "Status", type: "enum", options: LEAD_STATUS },
      { key: "inquiryType", label: "Enquiry type", type: "text", nullable: true },
      { key: "sourcePage", label: "Source page", type: "text", nullable: true },
      { key: "createdAt", label: "Received", type: "date" },
    ],
    sortableKeys: ["name", "email", "status", "inquiryType", "sourcePage", "createdAt", "updatedAt"],
    groupableKeys: ["status", "inquiryType", "sourcePage"],
    exportColumns: [
      { key: "name", header: "Name", pii: true },
      { key: "email", header: "Email", pii: true },
      { key: "phone", header: "Phone", pii: true },
      { key: "status", header: "Status" },
      { key: "inquiryType", header: "Enquiry type" },
      { key: "sourcePage", header: "Source page" },
      { key: "createdAt", header: "Received" },
    ],
  },

  tutors: {
    key: "tutors",
    label: "Tutors",
    entityType: "Tutor",
    viewCapability: "people.view",
    filterFields: [
      { key: "displayName", label: "Name", type: "text", pii: true },
      { key: "email", label: "Email", type: "text", pii: true, nullable: true },
      { key: "phone", label: "Phone", type: "text", pii: true, nullable: true },
      { key: "status", label: "Status", type: "enum", options: TUTOR_STATUS },
      { key: "verified", label: "Verified", type: "boolean" },
      { key: "approved", label: "Approved", type: "boolean" },
      { key: "experienceYears", label: "Years of experience", type: "number", nullable: true },
      { key: "rating", label: "Rating", type: "number", nullable: true },
      { key: "reviewCount", label: "Reviews", type: "number" },
      { key: "hourlyRate", label: "Hourly rate", type: "number", nullable: true, capability: "money.rates" },
      { key: "createdAt", label: "Joined", type: "date" },
      // The "No login" queue. Presence only: the id itself means nothing to an operator.
      { key: "userId", label: "Login", type: "text", nullable: true, operators: ["empty", "notEmpty"] },

      /**
       * Relation-path fields, restoring the subject/city/area search the old
       * tutors page had before it moved onto the ledger.
       *
       * `toPrismaWhere` nests a dotted path, so "subjects.some.subjectName"
       * compiles to `{subjects:{some:{subjectName:{contains,mode:"insensitive"}}}}`.
       * `some` is the right quantifier: a tutor matches if ANY of their
       * subjects or locations matches, which is what someone typing "Physics"
       * into a filter means.
       *
       * Deliberately absent from sortableKeys — ordering by a to-many relation
       * is not something Prisma can express as a column, and a sort arrow that
       * never changed the order would be worse than none.
       */
      { key: "subject", label: "Subject", type: "text", path: "subjects.some.subjectName" },
      {
        key: "curriculum",
        label: "Curriculum",
        type: "enum",
        path: "curriculums.some.curriculum",
        options: [
          { value: "IB", label: "IB" },
          { value: "IGCSE", label: "IGCSE" },
          { value: "BOTH", label: "IB and IGCSE" },
        ],
      },
      { key: "city", label: "City", type: "text", path: "locations.some.cityName" },
      { key: "area", label: "Area", type: "text", path: "locations.some.areaName", nullable: true },
      { key: "school", label: "Nearby school", type: "text", path: "locations.some.nearbySchoolName", nullable: true },
    ],
    sortableKeys: [
      "displayName",
      "status",
      "verified",
      "approved",
      "rating",
      "reviewCount",
      "experienceYears",
      "hourlyRate",
      "createdAt",
    ],
    groupableKeys: ["status", "verified", "approved"],
    exportColumns: [
      { key: "displayName", header: "Name", pii: true },
      { key: "email", header: "Email", pii: true },
      { key: "phone", header: "Phone", pii: true },
      { key: "status", header: "Status" },
      { key: "verified", header: "Verified" },
      { key: "rating", header: "Rating" },
      { key: "reviewCount", header: "Reviews" },
      { key: "experienceYears", header: "Years" },
      { key: "createdAt", header: "Joined" },
    ],
  },

  students: {
    key: "students",
    label: "Students",
    /**
     * StudentProfile rather than User: a student is somebody who told us what
     * they are studying, and the bare User rows include tutors, parents and
     * staff.
     */
    entityType: "StudentProfile",
    viewCapability: "people.view",
    filterFields: [
      // `firstName` rather than a display name: there is no such column to
      // filter on, and a computed one cannot be pushed into SQL.
      { key: "name", label: "First name", type: "text", path: "user.firstName", pii: true, nullable: true },
      { key: "email", label: "Email", type: "text", path: "user.email", pii: true },
      { key: "phone", label: "Phone", type: "text", pii: true },
      { key: "parentName", label: "Parent's name", type: "text", pii: true, nullable: true },
      { key: "status", label: "Status", type: "enum", options: STUDENT_STATUS },
      { key: "curriculum", label: "Curriculum", type: "enum", options: STUDENT_CURRICULUM },
      { key: "grade", label: "Grade", type: "text" },
      { key: "school", label: "School", type: "text", nullable: true },
      { key: "city", label: "City", type: "text" },
      /**
       * `subjects` is a Postgres text[], so the only operator that compiles is
       * an exact `has`. Narrowed to `is` deliberately: "contains" here would
       * build `{subjects:{has:{contains:…}}}`, which Prisma rejects — a filter
       * that looks available and then 500s is worse than one that is honestly
       * exact.
       */
      { key: "subject", label: "Subject (exact)", type: "text", path: "subjects.has", operators: ["is"] },
      { key: "createdAt", label: "Signed up", type: "date" },
    ],
    /**
     * `name` and `email` are absent: they live on the related User row and
     * `toPrismaOrderBy` builds a flat `{ column: direction }`, so a nested sort
     * key would produce an arrow that never changes the order — worse than none.
     */
    sortableKeys: ["status", "curriculum", "grade", "school", "city", "createdAt", "updatedAt"],
    groupableKeys: ["status", "curriculum", "city"],
    exportColumns: [
      { key: "name", header: "Student", pii: true },
      { key: "email", header: "Email", pii: true },
      { key: "phone", header: "Phone", pii: true },
      { key: "parentName", header: "Parent's name", pii: true },
      { key: "curriculum", header: "Curriculum" },
      { key: "grade", header: "Grade" },
      { key: "school", header: "School" },
      { key: "city", header: "City" },
      { key: "status", header: "Status" },
      { key: "createdAt", header: "Signed up" },
    ],
  },

  people: {
    key: "people",
    label: "People & access",
    entityType: "StaffMember",
    viewCapability: "people.view",
    filterFields: [
      { key: "level", label: "Level", type: "enum", options: [
        { value: "owner", label: "Owner" },
        { value: "lead", label: "Lead" },
        { value: "manager", label: "Manager" },
        { value: "operator", label: "Operator" },
        { value: "viewer", label: "Viewer" },
      ] },
      { key: "status", label: "Status", type: "enum", options: [
        { value: "active", label: "Active" },
        { value: "paused", label: "Paused" },
        { value: "offboarded", label: "Offboarded" },
      ] },
      { key: "jobTitle", label: "Job title", type: "text", nullable: true },
      // Nested through the relation, which is what `path` is for.
      { key: "username", label: "Username", type: "text", path: "user.username" },
      { key: "email", label: "Email", type: "text", path: "user.email", pii: true },
      { key: "lastSeenAt", label: "Last seen", type: "date", nullable: true },
      { key: "createdAt", label: "Added", type: "date" },
    ],
    sortableKeys: ["level", "status", "lastSeenAt", "createdAt"],
    groupableKeys: ["level", "status"],
    exportColumns: [
      { key: "username", header: "Username" },
      { key: "email", header: "Email", pii: true },
      { key: "level", header: "Level" },
      { key: "jobTitle", header: "Job title" },
      { key: "status", header: "Status" },
      { key: "lastSeenAt", header: "Last seen" },
    ],
  },

  /**
   * The sessions ledger's saved views. `listSessions` ANDs these clauses onto
   * the filter bar's own; the bar's state is saved as these same clauses.
   * Sort keys are `SESSION_SORT_KEYS`; nothing groups or exports yet.
   */
  sessions: {
    key: "sessions",
    label: "Sessions",
    entityType: "TeachingSession",
    viewCapability: "sessions.manage",
    filterFields: [
      {
        key: "status",
        label: "Status",
        type: "enum",
        options: SESSION_STATUSES.map((status) => ({ value: status, label: SESSION_STATUS_LABELS[status] })),
      },
      { key: "subject", label: "Subject", type: "text" },
      { key: "mode", label: "Mode", type: "enum", options: [
        { value: "online", label: "Online" },
        { value: "in-person", label: "In person" },
      ] },
      { key: "tutorId", label: "Tutor", type: "text", operators: ["is"] },
      { key: "studentId", label: "Student", type: "text", operators: ["is"], nullable: true },
      { key: "scheduledAt", label: "Scheduled", type: "date" },
      { key: "durationMinutes", label: "Minutes", type: "number" },
    ],
    sortableKeys: ["scheduledAt", "subject", "status", "durationMinutes"],
    groupableKeys: [],
    exportColumns: [],
  },

  /**
   * The payments ledger's saved views, compiled into `listPayments`' where.
   * Status is here too, so "Failed this week" is a view; the page's paid-only
   * default steps aside when a view names a status itself.
   */
  payments: {
    key: "payments",
    label: "Payments",
    entityType: "Payment",
    viewCapability: "money.view",
    filterFields: [
      { key: "status", label: "Status", type: "enum", options: [
        { value: "paid", label: "Paid" },
        { value: "pending", label: "Pending" },
        { value: "failed", label: "Failed" },
      ] },
      { key: "currency", label: "Currency", type: "text", operators: ["is", "not"] },
      { key: "amount", label: "Amount", type: "number", capability: "money.view" },
      { key: "paymentMethod", label: "Method", type: "text", nullable: true },
      { key: "customerName", label: "Paid by", type: "text", pii: true },
      { key: "customerEmail", label: "Payer email", type: "text", pii: true },
      { key: "tutorName", label: "Tutor", type: "text", nullable: true },
      { key: "paidAt", label: "Paid on", type: "date", nullable: true },
      { key: "createdAt", label: "Created", type: "date" },
    ],
    sortableKeys: [],
    groupableKeys: [],
    exportColumns: [],
  },

  /**
   * The families ledger's saved views. `primaryContactId` is kept in step with
   * the member flags in the same transaction, so "no payer" is a column test.
   */
  families: {
    key: "families",
    label: "Families",
    entityType: "Family",
    viewCapability: "people.view",
    filterFields: [
      { key: "name", label: "Family name", type: "text" },
      { key: "primaryContactId", label: "Payer", type: "text", nullable: true, operators: ["empty", "notEmpty"] },
      { key: "createdAt", label: "Created", type: "date" },
      { key: "updatedAt", label: "Last changed", type: "date" },
    ],
    sortableKeys: [],
    groupableKeys: [],
    exportColumns: [],
  },
};

/**
 * Look up a surface by the id a URL or a SavedView row supplied.
 *
 * `Object.hasOwn`, not a plain index: `SURFACES["__proto__"]` returns
 * Object.prototype, which is truthy, and a caller testing `if (surface)` would
 * then carry on with the prototype object as if it were a definition. The same
 * mistake was already caught once in the reveal allow-list.
 */
export function getSurface(key: string | undefined | null): SurfaceDefinition | null {
  if (!key || !Object.hasOwn(SURFACES, key)) return null;
  return SURFACES[key] ?? null;
}

export const SURFACE_KEYS = Object.keys(SURFACES);

/**
 * The sort keys this viewer may use. Ordering by a column gives it away as
 * surely as filtering on it, so a key naming a field behind a capability they
 * do not hold goes too.
 */
export function heldSortKeys(surface: SurfaceDefinition, held: ReadonlySet<string>): string[] {
  const withheld = new Set(
    surface.filterFields.filter((field) => field.capability && !held.has(field.capability)).map((field) => field.key),
  );
  return surface.sortableKeys.filter((key) => !withheld.has(key));
}
