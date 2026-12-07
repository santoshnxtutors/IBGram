import { z } from "zod";

import { DEFAULT_BUSINESS_HOURS, type BusinessHours } from "@/lib/leads/sla";
import { DEFAULT_POLICY, type CancellationPolicy } from "@/lib/sessions/cancellation";

/**
 * What the business may change without a deploy, and what it may not.
 *
 * Pure: no `server-only`, no database, like `capabilities.ts` next door, so
 * the page, the server action and a test can all share one definition of what
 * a setting is. `store.ts` is the half that reads the database.
 *
 * It is still not safe for a `"use client"` module to value-import, because the
 * defaults are taken from `@/lib/sessions/cancellation`, which reaches
 * `@/lib/money/decimal` and therefore `@prisma/client`. The settings form gets
 * its values as props instead. That import is deliberate: a retyped copy of
 * `DEFAULT_POLICY` here would drift from the original the first time somebody
 * edited one of them, and the whole guarantee is that an unconfigured
 * environment behaves EXACTLY as the deploy before this surface existed.
 *
 * ## The rule this exists to break
 *
 * `quoteCancellation` takes a policy argument and every caller passed
 * `DEFAULT_POLICY` — a constant in the source. Moving the late-cancellation fee
 * from 50% to 40% was therefore a commit, a review and a deploy: a money
 * decision gated on an engineer being awake. The same was true of the hours the
 * lead SLA clock counts against.
 *
 * ## What is deliberately NOT here
 *
 * **Commission rates.** `/admin/system/commission` already edits them, with a
 * scope ladder (global → city → subject → tutor), effective dates and a dry-run
 * preview. A second "default commission" field here would be a second source of
 * truth for a number that decides what a tutor is paid, and the two would
 * eventually disagree. The settings surface links there instead.
 *
 * **Per-stage SLA minutes.** Same reason: `/admin/system/routing` owns the
 * `SlaPolicy` rows. The hardcoded part was the *business hours* those minutes
 * are counted in, and that is here.
 *
 * **The email kill switch.** `/admin/system/notifications` owns it, and it is
 * already a `SiteSetting` row written the same way these are.
 */

/* -------------------------------------------------------------------------- */
/* Keys                                                                       */
/* -------------------------------------------------------------------------- */

/**
 * One `SiteSetting` row per group, keyed like `notifications.email.halted`.
 *
 * A row per group rather than a row per field: a group is what a person edits
 * and what gets one audit row, and splitting `freeHours` from `lateFeePercent`
 * would let a half-applied save quote a 24-hour window at a fee nobody chose.
 */
export const SETTINGS_KEYS = {
  site: "settings.site",
  seo: "settings.seo",
  businessHours: "settings.business_hours",
  cancellation: "settings.cancellation",
  maintenance: "settings.maintenance",
  retention: "settings.retention",
} as const;

export type SettingsGroup = keyof typeof SETTINGS_KEYS;

/** Groups whose value changes what somebody is charged or paid. */
export const MONEY_GROUPS: ReadonlySet<SettingsGroup> = new Set<SettingsGroup>(["cancellation"]);

export function isMoneyGroup(group: SettingsGroup): boolean {
  return MONEY_GROUPS.has(group);
}

/* -------------------------------------------------------------------------- */
/* Schemas                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Every rule carries its own message.
 *
 * The bundled zod renders "Invalid input" for any rule left without one, and a
 * form that says "Invalid input" next to seven fields tells the operator
 * nothing about which one it means.
 */

const trimmed = (max: number, label: string) =>
  z
    .string({ message: `${label} is text.` })
    .trim()
    .max(max, { message: `${label} is at most ${max} characters.` });

export const siteSchema = z.object({
  name: trimmed(80, "The site name").min(1, { message: "The site name cannot be empty." }),
  domain: z
    .string({ message: "The production domain is text." })
    .trim()
    .url({ message: "The production domain is a full URL, e.g. https://www.ibgram.com." })
    .max(200, { message: "The production domain is at most 200 characters." }),
  contactEmail: z
    .string({ message: "The contact email is text." })
    .trim()
    .email({ message: "The contact email needs an @ and a domain." })
    .max(200, { message: "The contact email is at most 200 characters." }),
  supportPhone: trimmed(40, "The support phone"),
  /** Shown to families on the public site; free text, no format assumed. */
  supportHours: trimmed(120, "The support hours line"),
});

export type SiteSettings = z.infer<typeof siteSchema>;

export const seoSchema = z.object({
  robots: z.enum(["index", "noindex"], {
    message: "The default robots behaviour is either index or noindex.",
  }),
  titleSuffix: trimmed(60, "The title suffix"),
  ogImage: trimmed(300, "The default OG image path").min(1, {
    message: "The default OG image path cannot be empty.",
  }),
  defaultDescription: trimmed(320, "The default meta description"),
});

export type SeoSettings = z.infer<typeof seoSchema>;

const hour = (label: string) =>
  z
    .number({ message: `${label} is a number.` })
    .int({ message: `${label} is a whole hour, not a fraction.` })
    .min(0, { message: `${label} is between 0 and 23.` })
    .max(23, { message: `${label} is between 0 and 23.` });

export const businessHoursSchema = z
  .object({
    startHour: hour("The opening hour"),
    endHour: hour("The closing hour"),
    workingDays: z
      .array(
        z
          .number({ message: "A working day is a number." })
          .int({ message: "A working day is a whole number, 0 for Sunday to 6 for Saturday." })
          .min(0, { message: "A working day is between 0 (Sunday) and 6 (Saturday)." })
          .max(6, { message: "A working day is between 0 (Sunday) and 6 (Saturday)." }),
        { message: "Working days are a list." },
      )
      .min(1, { message: "Pick at least one working day, or the SLA clock never runs." }),
  })
  .refine((value) => value.endHour > value.startHour, {
    message: "The closing hour must be later than the opening hour.",
    path: ["endHour"],
  });

export const cancellationSchema = z.object({
  freeHours: z
    .number({ message: "The free-cancellation notice period is a number." })
    .min(0, { message: "The notice period is between 0 and 720 hours (30 days)." })
    .max(720, { message: "The notice period is between 0 and 720 hours (30 days)." }),
  lateFeePercent: z
    .number({ message: "The late-cancellation fee is a number." })
    .min(0, { message: "The late-cancellation fee is a percentage between 0 and 100." })
    .max(100, { message: "The late-cancellation fee is a percentage between 0 and 100." }),
  noShowFeePercent: z
    .number({ message: "The no-show fee is a number." })
    .min(0, { message: "The no-show fee is a percentage between 0 and 100." })
    .max(100, { message: "The no-show fee is a percentage between 0 and 100." }),
  consumesSession: z.boolean({
    message: "Whether a late cancellation uses the session is a yes or a no.",
  }),
});

export const maintenanceSchema = z.object({
  on: z.boolean({ message: "Maintenance mode is on or off." }),
  /** Shown to signed-in families and tutors while it is on. */
  message: trimmed(400, "The maintenance message"),
  /**
   * Optional ISO instant. Not an auto-off — it is what the notice tells people,
   * and a promise the page can display without somebody having to answer
   * "how long?" by email.
   */
  until: z
    .string({ message: "The expected-back time is text." })
    .trim()
    .max(40, { message: "The expected-back time is at most 40 characters." }),
});

export type MaintenanceSettings = z.infer<typeof maintenanceSchema>;

/**
 * The retention classes each name a real table — AuditLog, AccessLog,
 * ActivityLog, RevealLog, ExportLog and Lead — so the policy cannot describe
 * data that does not exist. A class with no table would be a promise nobody
 * could ever keep.
 */
const retentionDays = z
  .number({ message: "A retention period is a number of days." })
  .int({ message: "A retention period is a whole number of days." })
  .min(0, { message: "Use 0 for “keep forever”, or a number of days up to 3650 (10 years)." })
  .max(3650, { message: "Use 0 for “keep forever”, or a number of days up to 3650 (10 years)." });

export const retentionSchema = z.object({
  auditLog: retentionDays,
  accessLog: retentionDays,
  activityLog: retentionDays,
  revealLog: retentionDays,
  exportLog: retentionDays,
  lostLeads: retentionDays,
});

export type RetentionSettings = z.infer<typeof retentionSchema>;

/* -------------------------------------------------------------------------- */
/* Defaults                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * What an unconfigured environment behaves as.
 *
 * The cancellation and business-hours entries are the SAME constants the code
 * used before this surface existed, imported rather than retyped. That is the
 * guarantee the phase asks for: a database with no settings row, or one whose
 * `SiteSetting` table has not been migrated, behaves exactly as the deploy did
 * yesterday. A retyped copy here would drift from the original the first time
 * somebody edited one of them.
 */
export const SETTINGS_DEFAULTS = {
  site: {
    name: "IB Gram",
    domain: "https://www.ibgram.com",
    contactEmail: "support@ibgram.com",
    supportPhone: "",
    supportHours: "Monday to Saturday, 9am to 7pm IST",
  } satisfies SiteSettings,
  seo: {
    robots: "index",
    titleSuffix: "IB Gram",
    ogImage: "/images/ib-gram-city-og.png",
    defaultDescription: "",
  } satisfies SeoSettings,
  businessHours: {
    startHour: DEFAULT_BUSINESS_HOURS.startHour,
    endHour: DEFAULT_BUSINESS_HOURS.endHour,
    workingDays: [...DEFAULT_BUSINESS_HOURS.workingDays],
  },
  cancellation: { ...DEFAULT_POLICY } satisfies CancellationPolicy,
  maintenance: { on: false, message: "", until: "" } satisfies MaintenanceSettings,
  retention: {
    auditLog: 2555,
    accessLog: 365,
    activityLog: 180,
    revealLog: 2555,
    exportLog: 1095,
    lostLeads: 1095,
  } satisfies RetentionSettings,
} as const;

/** The shape stored under each key, after parsing. */
export type SettingsValues = {
  site: SiteSettings;
  seo: SeoSettings;
  businessHours: BusinessHours;
  cancellation: CancellationPolicy;
  maintenance: MaintenanceSettings;
  retention: RetentionSettings;
};

const SCHEMAS = {
  site: siteSchema,
  seo: seoSchema,
  businessHours: businessHoursSchema,
  cancellation: cancellationSchema,
  maintenance: maintenanceSchema,
  retention: retentionSchema,
} as const;

/**
 * Parse a stored value, falling back to the default.
 *
 * Never throws. A row written by an older build — or by hand, in psql — must
 * not take the site down, and "a settings row we cannot read" and "no settings
 * row" are the same situation from the caller's point of view: use the shipped
 * default. The admin surface is what reports the problem, because that is where
 * somebody can fix it.
 */
export function parseGroup<G extends SettingsGroup>(
  group: G,
  raw: unknown,
): { value: SettingsValues[G]; ok: boolean } {
  const fallback = SETTINGS_DEFAULTS[group] as unknown as SettingsValues[G];
  if (raw === null || raw === undefined) return { value: fallback, ok: true };
  const parsed = SCHEMAS[group].safeParse(raw);
  if (!parsed.success) return { value: fallback, ok: false };
  return { value: parsed.data as unknown as SettingsValues[G], ok: true };
}

/** The first problem with a candidate value, or null. For the save path. */
export function groupProblem<G extends SettingsGroup>(group: G, candidate: unknown): string | null {
  const parsed = SCHEMAS[group].safeParse(candidate);
  if (parsed.success) return null;
  return parsed.error.issues[0]?.message ?? "That value is not valid.";
}

/** Validate and narrow, for the save path. Throws nothing; returns null on bad input. */
export function parseStrict<G extends SettingsGroup>(
  group: G,
  candidate: unknown,
): SettingsValues[G] | null {
  const parsed = SCHEMAS[group].safeParse(candidate);
  return parsed.success ? (parsed.data as unknown as SettingsValues[G]) : null;
}
