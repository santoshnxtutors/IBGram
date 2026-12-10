import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../../lib/prisma";
import { AppError } from "../../middleware/error.middleware";
import { slugify } from "../../utils/slug";

/**
 * The hourly rate and its currency — the same rule as `src/lib/money/rate.ts`
 * on the app side, pinned by the same test cases (the shared package is
 * backend-only, so the two cannot import one module).
 *
 * Both used to be wrong here in ways that changed what a family is charged:
 *
 *   - the rate was validated as `z.number()` and read back with
 *     `Number(tutor.hourlyRate)` — a float, for the column every checkout price
 *     is multiplied from;
 *   - the currency was `z.enum(["INR", "USD"])` on the way in, and on the way
 *     OUT anything other than "USD" was turned into "INR". A tutor priced in
 *     AED by an operator saw INR in their own profile, and saving it silently
 *     overwrote AED with INR.
 *
 * Now the rate travels as the exact decimal string the database stores, and
 * the currency as whatever ISO code the tutor actually has.
 */
const RATE_PATTERN = /^\d{1,6}(\.\d{1,2})?$/;
const RATE_MAX = 100_000;
const RATE_SHAPE = "Enter the rate as a number, with at most two decimals \u2014 for example 2500 or 2500.50.";

export function parseRate(input: unknown): { ok: true; value: string | null } | { ok: false; error: string } {
  if (input === null || input === undefined) return { ok: true, value: null };
  let text: string;
  if (typeof input === "number") {
    // Older clients send a number; convert it to the string it should have been.
    if (!Number.isFinite(input) || input < 0) return { ok: false, error: RATE_SHAPE };
    text = input.toFixed(2);
  } else if (typeof input === "string") {
    text = input.trim();
  } else {
    return { ok: false, error: RATE_SHAPE };
  }
  if (text === "") return { ok: true, value: null };
  if (!RATE_PATTERN.test(text)) return { ok: false, error: RATE_SHAPE };
  // Zero fits the pattern, but a tutor at 0 cannot be booked; blank is how "no rate" is said.
  if (Number(text) <= 0) return { ok: false, error: "A rate has to be more than zero. Leave it blank if you have no rate yet." };
  // A comparison only — six digits and two decimals compare exactly.
  if (Number(text) > RATE_MAX) return { ok: false, error: "That is above the 100,000 ceiling for an hourly rate." };
  return { ok: true, value: text };
}

export function parseCurrency(input: unknown): { ok: true; value: string } | { ok: false; error: string } {
  const text = typeof input === "string" ? input.trim().toUpperCase() : "";
  return /^[A-Z]{3}$/.test(text) ? { ok: true, value: text } : { ok: false, error: "Choose a currency." };
}

/**
 * The platform band a tutor's own rate must sit in (teacherplan Decision 4:
 * "tutor proposes within a platform band, ops can override"). Held in INR and
 * compared through the latest `FxRate`, so one band covers every currency.
 *
 * ponytail: constants, because no setting exists yet; move them to a Setting
 * row when ops need to change the band without a deploy.
 */
export const RATE_BAND_INR = { min: 300, max: 25_000 } as const;

/**
 * Why this rate is outside the band, or null when it is inside.
 *
 * `inrPerUnit` is rupees per one unit of `currency` (1 for INR, `FxRate.rate`
 * otherwise). No rate means no check is possible, and that refuses rather than
 * waves the number through: picking an unpriced currency must not be a way
 * round the band.
 */
export function rateBandProblem(rate: string, currency: string, inrPerUnit: number | null): string | null {
  if (!inrPerUnit || !Number.isFinite(inrPerUnit) || inrPerUnit <= 0) {
    return `We cannot check a rate in ${currency} yet. Set it in INR or a major currency, or leave it blank and the IBGram team will set it.`;
  }
  const inr = Number(rate) * inrPerUnit;
  if (inr >= RATE_BAND_INR.min && inr <= RATE_BAND_INR.max) return null;
  const low = Math.ceil(RATE_BAND_INR.min / inrPerUnit).toLocaleString("en-IN");
  const high = Math.floor(RATE_BAND_INR.max / inrPerUnit).toLocaleString("en-IN");
  return `Hourly rates on IBGram run from ${low} to ${high} ${currency}. Message the IBGram team if yours needs to sit outside that.`;
}

/** Same rate, null included. Decimal and string compared as numbers. */
function sameRate(stored: { toString(): string } | null, next: string | null): boolean {
  if (stored === null || next === null) return stored === null && next === null;
  return Number(stored.toString()) === Number(next);
}


const MODES = ["online", "home", "hybrid"] as const;
const PROGRAMMES = ["PYP", "MYP", "DP"] as const;
// Photos uploaded through /api/tutor/photo (Next.js) are the only self-service avatar source.
const OWN_PHOTO = /^\/api\/media\/tutor-photos\/[A-Za-z0-9._-]+$/;

const names = (max = 20) => z.array(z.string().trim().min(1).max(80)).max(max).default([]);
const text = (max: number) => z.string().trim().max(max).default("");

const profileInput = z
  .object({
    displayName: z.string().trim().min(2, "Enter your full name.").max(120),
    // WhatsApp number as "+<country code> <digits>" (private: admin-only, never on public pages).
    phone: z.string().trim().regex(/^\+\d{1,4} \d{6,14}$/, "Enter your WhatsApp number with its country code."),
    // Private contact email for the IB Gram team (defaults to the login email); never shown publicly.
    email: z.email("Enter a valid contact email.").max(160),
    headline: text(200),
    // One qualification per line; each line becomes its own card on the public profile.
    education: text(2000),
    successRate: text(40),
    avatarUrl: z.string().regex(OWN_PHOTO, "Upload your photo with the photo button.").nullable().default(null),
    tags: names(12),
    languages: names(10),
    ibSubjects: names(),
    igcseSubjects: names(),
    /**
     * The level beside each subject, keyed "IB:Physics" / "IGCSE:Biology".
     * A subject missing from the map keeps whatever level it has, so an older
     * client that never sends this cannot wipe the levels onboarding set.
     */
    subjectLevels: z
      .record(z.string().max(120, "That subject name is too long."), z.string().trim().max(40, "Keep each level under 40 characters."))
      .default({}),
    ibProgrammes: z.array(z.enum(PROGRAMMES)).default([]),
    experienceYears: z.number().int().min(0).max(60).nullable().default(null),
    hourlyRate: z.unknown().transform((value, ctx) => {
      const parsed = parseRate(value);
      if (!parsed.ok) {
        ctx.addIssue({ code: "custom", message: parsed.error });
        return z.NEVER;
      }
      return parsed.value;
    }),
    // Missing keeps the tutor's current currency (or INR for a new profile) —
    // an older client that never sends it must not reset an operator's choice.
    currency: z.unknown().transform((value, ctx) => {
      if (value === undefined || value === null || value === "") return null;
      const parsed = parseCurrency(value);
      if (!parsed.ok) {
        ctx.addIssue({ code: "custom", message: parsed.error });
        return z.NEVER;
      }
      return parsed.value;
    }),
    responseTime: text(60),
    availabilityText: text(300),
    methodology: text(4000),
    // Public profile link: ibgram.com/tutor-profile/<slug>/. Empty keeps the current one (or derives it from the name).
    slug: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^([a-z0-9]+(-[a-z0-9]+)*)?$/, "Profile link can use letters, numbers and single hyphens only.")
      .max(80)
      .default(""),
    country: z.string().regex(/^[a-z]{2}$/, "Choose your country."),
    countryName: z.string().trim().min(2).max(60).regex(/^[\p{L} .'()&-]+$/u, "Choose your country."),
    state: z.string().trim().min(2, "Enter your state or region.").max(80),
    city: z.string().trim().min(2, "Enter your city.").max(80),
    areas: names(),
    sectors: names(),
    societies: names(),
    travelNotes: text(1000),
    teachingModes: z.array(z.enum(MODES)).min(1, "Pick at least one teaching mode."),
    countriesCovered: z.array(z.string().regex(/^([a-z]{2}|all)$/)).max(60).default([]),
    qualifications: z
      .array(z.object({ title: z.string().trim().min(1).max(120), description: z.string().trim().max(600).default("") }))
      .max(10)
      .default([]),
    faqs: z
      .array(z.object({ question: z.string().trim().min(1).max(300), answer: z.string().trim().min(1).max(2000) }))
      .max(12)
      .default([]),
    bio: text(600),
    about: text(5000),
  })
  .refine((v) => v.ibSubjects.length + v.igcseSubjects.length > 0, {
    message: "Add at least one IB or IGCSE subject.",
    path: ["ibSubjects"],
  });

type ProfileInput = z.infer<typeof profileInput>;

export type TutorProfileView = {
  status: "none" | "pending" | "approved" | "rejected";
  profile: (Omit<ProfileInput, "avatarUrl"> & { slug: string; avatarUrl: string | null }) | null;
};

const uniq = (values: Array<string | null | undefined>) => [...new Set(values.filter((v): v is string => Boolean(v)))];

function metadataOf(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

const stringList = (value: unknown) => (Array.isArray(value) ? value.map(String) : []);

/* -------------------------------------------------------------------------- */
/* Saving merges: rows the form did not show are never dropped                */
/* -------------------------------------------------------------------------- */

type StoredSubject = { id: string; subjectName: string; curriculum: string; level: string | null; priority: number };
type WantedSubject = { subjectName: string; curriculum: "IB" | "IGCSE"; priority: number };

const subjectKey = (curriculum: string, name: string) => `${curriculum}|${name.trim().toLowerCase()}`;

/** The level shown beside a subject: every distinct level on its rows ("HL, SL"). */
export function shownLevel(rows: ReadonlyArray<{ level: string | null }>): string {
  return uniq(rows.map((row) => row.level?.trim())).join(", ");
}

/**
 * Subjects, merged.
 *
 * Saving used to delete every TutorSubject row and recreate them WITHOUT a
 * level — so one save by the tutor wiped the levels onboarding wrote and the
 * public profile shows. A subject still listed now keeps its rows untouched
 * (bar its order) unless the level the tutor submitted differs from the one
 * they were shown; then that subject alone is rewritten with the new level.
 */
export function planSubjects(
  current: readonly StoredSubject[],
  wanted: readonly WantedSubject[],
  levels: Readonly<Record<string, string>>,
) {
  const groups = new Map<string, StoredSubject[]>();
  for (const row of current) {
    const key = subjectKey(row.curriculum, row.subjectName);
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }

  const seen = new Set<string>();
  const drop: string[] = [];
  const reorder: Array<{ id: string; priority: number }> = [];
  const create: Array<WantedSubject & { level: string | null }> = [];

  for (const want of wanted) {
    const key = subjectKey(want.curriculum, want.subjectName);
    if (seen.has(key)) continue;
    seen.add(key);

    const rows = groups.get(key) ?? [];
    const asked = levels[`${want.curriculum}:${want.subjectName}`]?.trim();
    if (rows.length > 0 && (asked === undefined || asked === shownLevel(rows))) {
      for (const row of rows) if (row.priority !== want.priority) reorder.push({ id: row.id, priority: want.priority });
      continue;
    }
    drop.push(...rows.map((row) => row.id));
    create.push({ ...want, level: asked || null });
  }

  for (const [key, rows] of groups) if (!seen.has(key)) drop.push(...rows.map((row) => row.id));
  return { drop, reorder, create };
}

type StoredPlace = {
  id: string;
  citySlug: string;
  areaSlug: string | null;
  sectorSlug: string | null;
  societySlug: string | null;
  isPrimary: boolean;
};
type WantedPlace = {
  citySlug: string;
  areaSlug?: string | null;
  sectorSlug?: string | null;
  societySlug?: string | null;
  priority: number;
};

const placeKeyOf = (row: { citySlug: string; areaSlug?: string | null; sectorSlug?: string | null; societySlug?: string | null }) =>
  [row.citySlug, row.areaSlug ?? "", row.sectorSlug ?? "", row.societySlug ?? ""].join("|");

/**
 * Locations, merged, within the one city the form shows.
 *
 * Only rows in `scope` (the city the form showed, and the one submitted) are
 * the form's to drop. A place still listed keeps its row — its id, the
 * operator's primary flag, nearby school, radius — and only the editor's own
 * fields are updated. Rows in other cities are not touched. If the primary
 * row was dropped (the tutor moved city), the first place submitted takes it,
 * so a tutor who had a primary city still has exactly one.
 */
export function planLocations<W extends WantedPlace>(
  current: readonly StoredPlace[],
  wanted: readonly W[],
  scope: ReadonlySet<string>,
) {
  const inScope = current.filter((row) => scope.has(row.citySlug));
  const byKey = new Map(inScope.map((row) => [placeKeyOf(row), row]));
  const used = new Set<string>();
  const keep: Array<{ id: string; want: W; promote: boolean }> = [];
  const create: Array<W & { isPrimary: boolean }> = [];

  for (const want of wanted) {
    const match = byKey.get(placeKeyOf(want));
    if (match && !used.has(match.id)) {
      used.add(match.id);
      keep.push({ id: match.id, want, promote: false });
    } else {
      create.push({ ...want, isPrimary: false });
    }
  }

  const drop = inScope.filter((row) => !used.has(row.id)).map((row) => row.id);
  const lostPrimary =
    current.some((row) => row.isPrimary) && !current.some((row) => row.isPrimary && !drop.includes(row.id));
  if (lostPrimary && wanted.length > 0) {
    const first = keep.find((entry) => entry.want === wanted[0]);
    if (first) first.promote = true;
    else if (create[0]) create[0].isPrimary = true;
  }
  return { drop, keep, create };
}

function deriveStatus(tutor: { status: string; approved: boolean } | null): TutorProfileView["status"] {
  if (!tutor) return "none";
  if (tutor.status === "archived") return "rejected";
  return tutor.approved && tutor.status === "active" ? "approved" : "pending";
}

// The site's canonical city names; common alternatives map onto them so no duplicate city is created.
const CITY_ALIASES: Record<string, string> = { gurgaon: "gurugram" };

/**
 * Find the tutor's City row (by name or slug, within the country), creating the
 * Country / State / City when missing so every self-signup tutor gets a real
 * location. City rows only feed tutor matching and admin, never public pages.
 */
async function resolveCity(tx: Prisma.TransactionClient, input: { country: string; countryName: string; state: string; city: string }) {
  const code = input.country.toUpperCase();
  const countrySlug = slugify(input.countryName);
  const country =
    (await tx.country.findFirst({ where: { OR: [{ code }, { slug: countrySlug }] }, select: { id: true } })) ??
    (await tx.country.create({ data: { code, name: input.countryName, slug: countrySlug }, select: { id: true } }));

  const citySlug = CITY_ALIASES[slugify(input.city)] ?? slugify(input.city);
  if (!citySlug || !slugify(input.state)) {
    throw new AppError(400, "INVALID_LOCATION", "Write your city and state in English letters.");
  }
  const found = await tx.city.findFirst({
    where: { countryId: country.id, OR: [{ slug: citySlug }, { name: { equals: input.city, mode: "insensitive" } }] },
    select: { id: true, name: true, slug: true },
  });
  if (found) return found;

  const stateSlug = slugify(input.state);
  const state =
    (await tx.state.findFirst({
      where: { countryId: country.id, OR: [{ slug: stateSlug }, { name: { equals: input.state, mode: "insensitive" } }] },
      select: { id: true },
    })) ?? (await tx.state.create({ data: { countryId: country.id, name: input.state, slug: stateSlug }, select: { id: true } }));

  return tx.city.create({
    data: { countryId: country.id, stateId: state.id, name: input.city.replace(/\s+/g, " "), slug: citySlug },
    select: { id: true, name: true, slug: true },
  });
}

async function uniqueTutorSlug(tx: Prisma.TransactionClient, base: string): Promise<string> {
  const root = slugify(base) || "tutor";
  let slug = root;
  for (let i = 2; await tx.tutor.findUnique({ where: { slug }, select: { id: true } }); i++) slug = `${root}-${i}`;
  return slug;
}

export async function getMyTutorProfile(userId: string): Promise<TutorProfileView> {
  const tutor = await prisma.tutor.findFirst({
    where: { userId, deletedAt: null },
    include: {
      profile: true,
      subjects: { orderBy: { priority: "asc" } },
      curriculums: true,
      // The primary row first: it is the city the form shows and edits.
      locations: {
        orderBy: [{ isPrimary: "desc" }, { priority: "asc" }],
        include: { city: { include: { state: true, country: true } } },
      },
    },
  });
  if (!tutor) return { status: "none", profile: null };

  const metadata = metadataOf(tutor.profile?.metadata);
  const loc = tutor.locations[0];
  // One city's places. Rows an operator added in other cities are not shown,
  // and a save leaves them alone (planLocations).
  const places = tutor.locations.filter((row) => row.citySlug === loc?.citySlug);
  const subjectLevels: Record<string, string> = {};
  for (const subject of tutor.subjects) {
    const key = `${subject.curriculum}:${subject.subjectName}`;
    if (key in subjectLevels) continue;
    const level = shownLevel(
      tutor.subjects.filter((row) => subjectKey(row.curriculum, row.subjectName) === subjectKey(subject.curriculum, subject.subjectName)),
    );
    if (level) subjectLevels[key] = level;
  }
  const savedModes = stringList(metadata.teachingModes).map((m) => m.toLowerCase());
  const modes = savedModes.length
    ? MODES.filter((m) => savedModes.some((s) => s.includes(m)))
    : loc
      ? MODES.filter((m) => loc[`${m}TutoringAvailable` as const])
      : [];
  const faqs = Array.isArray(tutor.faqs) ? (tutor.faqs as Array<{ question?: unknown; answer?: unknown }>) : [];
  const qualifications = Array.isArray(metadata.qualifications)
    ? (metadata.qualifications as Array<{ title?: unknown; description?: unknown }>)
    : [];

  return {
    status: deriveStatus(tutor),
    profile: {
      slug: tutor.slug,
      displayName: tutor.displayName,
      phone: tutor.phone ?? "",
      email: tutor.email ?? "",
      headline: tutor.headline ?? "",
      education: tutor.profile?.education ?? "",
      avatarUrl: tutor.avatarUrl,
      tags: tutor.profile?.tags ?? [],
      languages: tutor.profile?.languages ?? [],
      // Unique: one subject taught at two levels is two rows, one name.
      ibSubjects: uniq(tutor.subjects.filter((s) => s.curriculum === "IB").map((s) => s.subjectName)),
      igcseSubjects: uniq(tutor.subjects.filter((s) => s.curriculum === "IGCSE").map((s) => s.subjectName)),
      subjectLevels,
      ibProgrammes: uniq(tutor.curriculums.filter((c) => c.curriculum === "IB").map((c) => c.programme)).filter(
        (p): p is (typeof PROGRAMMES)[number] => (PROGRAMMES as readonly string[]).includes(p),
      ),
      experienceYears: tutor.experienceYears,
      // `.toString()` once, here: the exact stored decimal, never a float.
      hourlyRate: tutor.hourlyRate === null ? null : tutor.hourlyRate.toString(),
      // As stored. This used to turn every currency but USD into INR, so a
      // tutor's own save overwrote the currency an operator had set.
      currency: tutor.currency || "INR",
      responseTime: tutor.profile?.responseTime ?? "",
      successRate: tutor.profile?.successRate ?? "",
      availabilityText: tutor.profile?.availabilityText ?? "",
      methodology: tutor.profile?.methodology ?? "",
      country: loc?.city.country.code.toLowerCase() ?? "in",
      countryName: loc?.city.country.name ?? "India",
      state: loc?.city.state.name ?? "",
      city: loc?.cityName ?? (typeof metadata.signupCity === "string" ? metadata.signupCity : ""),
      areas: uniq(places.map((l) => l.areaName)),
      sectors: uniq(places.map((l) => l.sectorName)),
      societies: uniq(places.map((l) => l.societyName)),
      travelNotes: loc?.notes ?? "",
      teachingModes: modes,
      countriesCovered: stringList(metadata.countriesCovered),
      qualifications: qualifications.map((q) => ({ title: String(q.title ?? ""), description: String(q.description ?? "") })),
      faqs: faqs.map((f) => ({ question: String(f.question ?? ""), answer: String(f.answer ?? "") })),
      bio: tutor.bio ?? "",
      about: tutor.about ?? "",
    },
  };
}

export async function upsertMyTutorProfile(userId: string, body: unknown): Promise<TutorProfileView> {
  const parsed = profileInput.safeParse(body);
  if (!parsed.success) {
    throw new AppError(400, "INVALID_PROFILE", parsed.error.issues[0]?.message ?? "Please check the profile fields.");
  }
  const input = parsed.data;

  const user = await prisma.user.findFirst({
    where: { id: userId, deletedAt: null },
    select: { email: true, accountType: true, avatarUrl: true },
  });
  if (!user) throw new AppError(404, "USER_NOT_FOUND", "Account not found.");
  if (user.accountType !== "tutor") {
    throw new AppError(403, "NOT_A_TUTOR", "Only tutor accounts can create a tutor profile.");
  }

  const ibSubjects = uniq(input.ibSubjects);
  const igcseSubjects = uniq(input.igcseSubjects);
  const countriesCovered = input.countriesCovered.includes("all") ? ["all"] : uniq(input.countriesCovered);

  await prisma.$transaction(
    async (tx) => {
      const existing = await tx.tutor.findUnique({ where: { userId }, include: { profile: { select: { metadata: true } } } });
      const currency = input.currency ?? existing?.currency ?? "INR";
      const wantedSlug = input.slug && input.slug !== existing?.slug ? input.slug : null;

      // Once approved, the public link and the currency families are quoted in
      // are fixed: links are already shared and indexed, and a currency swap
      // re-prices every package. Ops change them from the admin editor.
      if (existing?.approved) {
        if (currency !== existing.currency) {
          throw new AppError(403, "CURRENCY_LOCKED", `Your currency is fixed at ${existing.currency} now your profile is approved. Message the IBGram team to change it.`);
        }
        if (wantedSlug) {
          throw new AppError(403, "SLUG_LOCKED", "Your profile link is fixed now your profile is approved — families and search engines already use it. Message the IBGram team to change it.");
        }
      }

      // Checked only when the tutor changes it, so a rate ops set outside the
      // band survives the tutor saving the rest of the profile.
      const rateChanged = !existing || !sameRate(existing.hourlyRate, input.hourlyRate) || currency !== existing.currency;
      if (rateChanged && input.hourlyRate !== null) {
        const fx =
          currency === "INR"
            ? null
            : await tx.fxRate.findFirst({ where: { currency }, orderBy: { asOf: "desc" }, select: { rate: true } });
        const problem = rateBandProblem(input.hourlyRate, currency, currency === "INR" ? 1 : fx ? Number(fx.rate) : null);
        if (problem) throw new AppError(400, "RATE_OUT_OF_BAND", problem);
      }

      const city = await resolveCity(tx, input);
      await tx.user.update({
        where: { id: userId },
        data: { subjects: [...ibSubjects, ...igcseSubjects], headline: input.headline || null, bio: input.bio || null },
      });

      const core = {
        displayName: input.displayName,
        phone: input.phone,
        email: input.email,
        headline: input.headline || null,
        bio: input.bio || null,
        about: input.about || null,
        experienceYears: input.experienceYears,
        hourlyRate: input.hourlyRate,
        currency,
        faqs: input.faqs,
      };

      // An uploaded photo wins; otherwise keep the current one, or fall back to the Google picture.
      const avatarUrl = input.avatarUrl ?? existing?.avatarUrl ?? user.avatarUrl;

      if (wantedSlug) {
        if (wantedSlug.length < 3) throw new AppError(400, "INVALID_SLUG", "Profile link must be at least 3 characters.");
        const taken = await tx.tutor.findUnique({ where: { slug: wantedSlug }, select: { id: true } });
        if (taken) throw new AppError(409, "SLUG_TAKEN", `The profile link "${wantedSlug}" is already taken. Try another.`);
      }

      // Edits keep the current approval state; only brand-new profiles wait for an admin.
      const tutor = existing
        ? await tx.tutor.update({ where: { id: existing.id }, data: { ...core, avatarUrl, ...(wantedSlug ? { slug: wantedSlug } : {}) } })
        : await tx.tutor.create({
            data: {
              ...core,
              avatarUrl,
              slug: wantedSlug ?? (await uniqueTutorSlug(tx, input.displayName)),
              userId,
              status: "draft",
              approved: false,
              verified: false,
            },
          });

      // Money: every rate a tutor sets for themselves is on the record, with
      // what it replaced, so ops can see who priced what and when.
      if (existing && rateChanged) {
        await tx.auditLog.create({
          data: {
            actorId: userId,
            action: "tutor.rate_changed",
            entityType: "Tutor",
            entityId: tutor.id,
            beforeJson: { hourlyRate: existing.hourlyRate?.toString() ?? null, currency: existing.currency },
            afterJson: { hourlyRate: input.hourlyRate, currency, by: "tutor" },
          },
        });
      }

      // metadata is shared with admin-only keys (visibility placements), so merge.
      const metadata = {
        ...metadataOf(existing?.profile?.metadata),
        teachingModes: input.teachingModes,
        countriesCovered,
        qualifications: input.qualifications,
        signupCity: input.city,
      };
      const profileData = {
        education: input.education || null,
        methodology: input.methodology || null,
        responseTime: input.responseTime || null,
        successRate: input.successRate || null,
        availabilityText: input.availabilityText || null,
        languages: uniq(input.languages),
        tags: uniq(input.tags),
        metadata,
      };
      await tx.tutorProfile.upsert({
        where: { tutorId: tutor.id },
        create: { tutorId: tutor.id, ...profileData },
        update: profileData,
      });

      // Subjects: merged (planSubjects) — a save no longer wipes their levels.
      {
        const wanted = [
          ...ibSubjects.map((subjectName, priority) => ({ subjectName, curriculum: "IB" as const, priority })),
          ...igcseSubjects.map((subjectName, priority) => ({ subjectName, curriculum: "IGCSE" as const, priority })),
        ].filter((row) => slugify(row.subjectName));
        const current = existing
          ? await tx.tutorSubject.findMany({
              where: { tutorId: tutor.id },
              select: { id: true, subjectName: true, curriculum: true, level: true, priority: true },
            })
          : [];
        const plan = planSubjects(current, wanted, input.subjectLevels);
        if (plan.drop.length) await tx.tutorSubject.deleteMany({ where: { id: { in: plan.drop } } });
        for (const row of plan.reorder) await tx.tutorSubject.update({ where: { id: row.id }, data: { priority: row.priority } });
        if (plan.create.length) {
          await tx.tutorSubject.createMany({
            data: plan.create.map((row) => ({ ...row, tutorId: tutor.id, subjectSlug: slugify(row.subjectName) })),
            skipDuplicates: true,
          });
        }
      }

      // Curricula: only the rows this form represents (IB, IGCSE, the three
      // IB programmes) are its to add or drop, and a kept row keeps its
      // primary flag. A new row is primary only when nothing kept is.
      {
        const shownProgramme = (programme: string | null) =>
          programme === null || (PROGRAMMES as readonly string[]).includes(programme);
        const wanted = [
          ...(ibSubjects.length ? [{ curriculum: "IB" as const, programme: null as string | null }] : []),
          ...(igcseSubjects.length ? [{ curriculum: "IGCSE" as const, programme: null as string | null }] : []),
          ...(ibSubjects.length ? input.ibProgrammes.map((programme) => ({ curriculum: "IB" as const, programme: programme as string | null })) : []),
        ];
        const keyOf = (row: { curriculum: string; programme: string | null }) => `${row.curriculum}|${row.programme ?? ""}`;
        const current = existing
          ? await tx.tutorCurriculum.findMany({
              where: { tutorId: tutor.id },
              select: { id: true, curriculum: true, programme: true, isPrimary: true },
            })
          : [];
        const wantedKeys = new Set(wanted.map(keyOf));
        const drop = current
          .filter((row) => row.curriculum !== "BOTH" && shownProgramme(row.programme) && !wantedKeys.has(keyOf(row)))
          .map((row) => row.id);
        if (drop.length) await tx.tutorCurriculum.deleteMany({ where: { id: { in: drop } } });

        const have = new Set(current.map(keyOf));
        const primaryKept = current.some((row) => row.isPrimary && !drop.includes(row.id));
        const primaryCurriculum = ibSubjects.length ? "IB" : "IGCSE";
        const fresh = wanted
          .filter((row) => !have.has(keyOf(row)))
          .map((row) => ({
            ...row,
            tutorId: tutor.id,
            isPrimary: !primaryKept && row.curriculum === primaryCurriculum && row.programme === null,
          }));
        if (fresh.length) await tx.tutorCurriculum.createMany({ data: fresh, skipDuplicates: true });
      }

      // Locations: merged within the city the form shows (planLocations).
      // Same row shape the admin editor writes: one row per area / sector / society.
      {
        const base = {
          cityId: city.id,
          cityName: city.name,
          citySlug: city.slug,
          onlineTutoringAvailable: input.teachingModes.includes("online"),
          homeTutoringAvailable: input.teachingModes.includes("home"),
          hybridTutoringAvailable: input.teachingModes.includes("hybrid"),
          notes: input.travelNotes || null,
        };
        type Place = typeof base & {
          priority: number;
          areaName?: string;
          areaSlug?: string;
          sectorName?: string;
          sectorSlug?: string;
          societyName?: string;
          societySlug?: string;
        };
        let priority = 0;
        const rows: Place[] = [
          ...uniq(input.areas).map((areaName) => ({ ...base, areaName, areaSlug: slugify(areaName), priority: priority++ })),
          ...uniq(input.sectors).map((sectorName) => ({ ...base, sectorName, sectorSlug: slugify(sectorName), priority: priority++ })),
          ...uniq(input.societies).map((societyName) => ({ ...base, societyName, societySlug: slugify(societyName), priority: priority++ })),
        ];
        const wanted: Place[] = rows.length ? rows : [{ ...base, priority: 0 }];

        const current = existing
          ? await tx.tutorLocation.findMany({
              where: { tutorId: tutor.id },
              orderBy: [{ isPrimary: "desc" }, { priority: "asc" }],
              select: { id: true, citySlug: true, areaSlug: true, sectorSlug: true, societySlug: true, isPrimary: true },
            })
          : [];
        const scope = new Set([city.slug, ...(current[0] ? [current[0].citySlug] : [])]);
        const plan = planLocations(current, wanted, scope);

        // Dropped first: the one-primary-per-tutor index must never see two.
        if (plan.drop.length) await tx.tutorLocation.deleteMany({ where: { id: { in: plan.drop } } });
        for (const entry of plan.keep) {
          await tx.tutorLocation.update({
            where: { id: entry.id },
            data: { ...entry.want, ...(entry.promote ? { isPrimary: true } : {}) },
          });
        }
        if (plan.create.length) {
          await tx.tutorLocation.createMany({
            data: plan.create.map((row) => ({ ...row, tutorId: tutor.id, isActive: true })),
          });
        }
      }
    },
    { timeout: 20_000 },
  );

  return getMyTutorProfile(userId);
}
