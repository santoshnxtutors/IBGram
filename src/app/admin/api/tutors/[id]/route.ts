import type { NextRequest } from "next/server";
import { z } from "zod";
import { parseCurrency, parseRate } from "@/lib/money/rate";
import { normaliseCountryCodes } from "@/lib/countries";
import { Prisma } from "@prisma/client";
import { getAffectedPathsForTutor } from "@/lib/cache/affected-paths";
import { applyRevalidationTargets, jsonNoStore } from "@/lib/cache/revalidation";
import { resolveCityForTutor, unknownCityMessage } from "@/lib/cms/resolve-city";
import { markPrimaryRow, pickPrimaryLocation, placeKey } from "@/lib/tutors/admin-tutor-location-fields";
import { requireAdminRequest } from "../../../_lib/admin-auth";
import { isResponse, requireCapabilityForApi } from "../../../_lib/access";
import { mutateAs, writeAuditRow } from "../../../_lib/audit";
import { refuseOutOfScope } from "../../../_lib/record-scope";
import { storedProfileVerdict } from "@/lib/tutor/publish-gate";

export const dynamic = "force-dynamic";

/** Thrown inside the transaction so a refused publish writes nothing at all. */
class NotPublishableError extends Error {}

/** The same words as the create route's; a route file may export only its handlers. */
const RATE_REFUSAL =
  "Only staff with finance access can set a tutor's rate or its currency. Save the other fields without them, or ask a Super Admin (L0) for finance access.";

function normaliseSlug(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-");
}

const patchSchema = z.object({
  // Accept anything — we'll slugify before storing. Empty slugs are rejected.
  slug: z
    .string()
    .min(1, "Slug cannot be empty")
    .max(180)
    .transform(normaliseSlug)
    .refine((s) => s.length > 0, { message: "Slug must contain at least one letter or digit" })
    .optional(),
  displayName: z.string().min(1).max(200).optional(),
  /**
   * The editor could not set either of these, so a tutor added by an operator
   * had no email and no phone number — and `Tutor.email` is what the admin
   * tutor list, the export and every "contact the tutor" surface read. An
   * empty string clears the column rather than storing "".
   */
  email: z
    .union([z.literal(""), z.string().trim().toLowerCase().email("Enter a valid email address.").max(240)])
    .optional()
    .nullable(),
  phone: z.string().trim().max(40, "Phone number is too long.").optional().nullable(),
  headline: z.string().max(300).optional().nullable(),
  bio: z.string().max(8000).optional().nullable(),
  about: z.string().max(20000).optional().nullable(),
  primaryCitySlug: z.string().max(120).optional().nullable(),
  curriculums: z.array(z.string()).optional(),
  ibProgrammes: z.array(z.string()).optional(),
  ibSubjects: z.array(z.string()).optional(),
  igcseSubjects: z.array(z.string()).optional(),
  teachingModes: z.array(z.string()).optional(),
  countriesCovered: z.array(z.string()).optional(),
  areas: z.array(z.string()).optional(),
  sectors: z.array(z.string()).optional(),
  societies: z.array(z.string()).optional(),
  travelNotes: z.string().max(2000).optional().nullable(),
  status: z.enum(["draft", "active", "paused", "archived"]).optional(),
  // No `verified`: the public badge is derived from approved documents under
  // tutors.verify (verification.ts decide()), never set through tutors.edit.
  // zod strips the key the editor form still sends.
  approved: z.boolean().optional(),
  avatarUrl: z.string().max(1000).optional().nullable(),
  avatarAssetId: z.string().max(60).optional().nullable(),
  // Extended fields surfaced on tutor card / profile
  tags: z.array(z.string()).optional(),
  languages: z.array(z.string()).optional(),
  rating: z.number().min(0).max(5).optional().nullable(),
  reviewCount: z.number().int().min(0).optional().nullable(),
  experienceYears: z.number().int().min(0).max(80).optional().nullable(),
  /**
   * The rate as the exact decimal string it is stored as. This was
   * `z.number()`, and the admin rate panel sends a string ("2500") — so every
   * save from that panel was rejected and no rate could be set there, which is
   * the one field the whole checkout is priced from. `undefined` still means
   * "leave it alone": this route is a partial update.
   */
  hourlyRate: z
    .unknown()
    .optional()
    .transform((value, ctx) => {
      if (value === undefined) return undefined;
      const parsed = parseRate(value);
      if (!parsed.ok) {
        ctx.addIssue({ code: "custom", message: parsed.error });
        return z.NEVER;
      }
      return parsed.value;
    }),
  // Any ISO code; see parseCurrency. Null or empty means "leave it alone".
  currency: z
    .unknown()
    .optional()
    .transform((value, ctx) => {
      if (value === undefined || value === null || value === "") return undefined;
      const parsed = parseCurrency(value);
      if (!parsed.ok) {
        ctx.addIssue({ code: "custom", message: parsed.error });
        return z.NEVER;
      }
      return parsed.value;
    }),
  education: z.string().max(500).optional().nullable(),
  successRate: z.string().max(40).optional().nullable(),
  responseTime: z.string().max(60).optional().nullable(),
  availabilityText: z.string().max(500).optional().nullable(),
  methodology: z.string().max(4000).optional().nullable(),
  // Per-tutor FAQs shown on the public tutor profile.
  faqs: z.array(z.object({ question: z.string().min(1), answer: z.string().min(1) })).optional(),
  // Per-tutor "Qualifications & Background" cards (title + editable description).
  qualifications: z.array(z.object({ title: z.string().min(1), description: z.string().max(600).default("") })).optional(),
  subjectLevels: z.record(z.string(), z.string()).optional(),
  showInDirectory: z.boolean().optional(),
});

function uniqueClean(values: string[] | undefined): string[] {
  return [...new Set((values ?? []).map((value) => value.trim()).filter(Boolean))];
}

function buildLocationRows(
  tutorId: string,
  city: { id: string; name: string; slug: string },
  areas: string[] | undefined,
  sectors: string[] | undefined,
  societies: string[] | undefined,
  modes: string[] | undefined,
  notes: string | null | undefined,
) {
  // Substring match so free-text modes like "online(usa/canada/australia)"
  // still register as online for the matching engine.
  const modeText = (modes ?? []).join(" ").toLowerCase();
  const base = {
    tutorId,
    cityId: city.id,
    cityName: city.name,
    citySlug: city.slug,
    homeTutoringAvailable: modeText.includes("home"),
    onlineTutoringAvailable: modeText.includes("online") || !modeText.trim(),
    hybridTutoringAvailable: modeText.includes("hybrid"),
    notes: notes ?? null,
    isActive: true,
  };
  let priority = 0;
  const rows = [
    ...uniqueClean(areas).map((areaName) => ({
      ...base,
      areaName,
      areaSlug: normaliseSlug(areaName),
      priority: priority++,
    })),
    ...uniqueClean(sectors).map((sectorName) => ({
      ...base,
      sectorName,
      sectorSlug: normaliseSlug(sectorName),
      priority: priority++,
    })),
    ...uniqueClean(societies).map((societyName) => ({
      ...base,
      societyName,
      societySlug: normaliseSlug(societyName),
      priority: priority++,
    })),
  ];

  return rows.length ? rows : [{ ...base, priority: 0 }];
}

function isTransientDbError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const msg = err.message.toLowerCase();
  return (
    msg.includes("too many database connections") ||
    msg.includes("remaining connection slots") ||
    msg.includes("timed out fetching a new connection") ||
    msg.includes("connection terminated") ||
    msg.includes("can't reach database server") ||
    msg.includes("server has closed the connection") ||
    msg.includes("unable to start a transaction") ||
    msg.includes("p1001") ||
    msg.includes("p1002") ||
    msg.includes("p2024") ||
    msg.includes("p2028") ||
    msg.includes("p2037")
  );
}

async function withRetry<T>(operation: () => Promise<T>, attempts = 4, baseMs = 400): Promise<T> {
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await operation();
    } catch (err) {
      lastErr = err;
      if (!isTransientDbError(err) || attempt === attempts - 1) {
        throw err;
      }
      const backoff = baseMs * Math.pow(2, attempt) + Math.floor(Math.random() * 200);
      await new Promise((resolve) => setTimeout(resolve, backoff));
    }
  }
  throw lastErr;
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;

  const ctx = await requireCapabilityForApi("tutors.edit");
  if (isResponse(ctx)) return ctx;

  const { id } = await params;
  const hidden = await refuseOutOfScope(ctx, "tutor", id);
  if (hidden) return hidden;
  let body: unknown = await request.json().catch(() => ({}));
  /**
   * The rate and its currency are finance (money.rates). From anyone else a
   * value is refused out loud — never compared with the stored one, which
   * would make this route an oracle for it — and a null or blank, which would
   * clear the rate, is dropped, so their save leaves it exactly as it was.
   */
  if (!ctx.capabilities.has("money.rates") && body && typeof body === "object") {
    const { hourlyRate, currency, ...rest } = body as Record<string, unknown>;
    const named = (value: unknown) => value !== undefined && value !== null && value !== "";
    if (named(hourlyRate) || named(currency)) return jsonNoStore({ error: RATE_REFUSAL }, { status: 403 });
    body = rest;
  }
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return jsonNoStore(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }
  const data = parsed.data;

  try {
    // Single $transaction = single connection for ALL queries (lookup +
    // update + profile upsert + subject replace + curriculum replace +
    // location replace + final read). withRetry handles transient
    // "too many connections" rejections with exponential backoff.
    const result = await withRetry(() =>
      // mutateAs owns the transaction now, so the audit row and the change
      // commit together. The 20s budget this call always used is forwarded
      // explicitly — it rewrites location rows and re-reads the profile, which
      // does not reliably fit Prisma's 5s default. withRetry still absorbs the
      // transient pool errors on top.
      mutateAs(ctx, {
        transaction: { timeout: 20_000, maxWait: 20_000 },
        action: "tutor.update",
        entityType: "Tutor",
        entityId: id,
        metadata: { fields: Object.keys(data) },
        run: async (tx) => {
          // 1. Lookup by cuid or slug
          const existing = await tx.tutor.findFirst({
            where: { OR: [{ id }, { slug: id }] },
            include: { profile: { select: { metadata: true } } },
          });
          if (!existing) {
            return { notFound: true as const };
          }

          // 2a. Reject slug change if it collides with another tutor
          if (data.slug && data.slug !== existing.slug) {
            const collision = await tx.tutor.findFirst({
              where: { slug: data.slug, NOT: { id: existing.id } },
              select: { id: true },
            });
            if (collision) {
              return { notFound: false as const, id: existing.id, slugConflict: data.slug };
            }
          }

          // 2. Update core Tutor row (incl. slug + avatarUrl + rating + reviews + experience + rate)
          await tx.tutor.update({
            where: { id: existing.id },
            data: {
              ...(data.slug !== undefined ? { slug: data.slug } : {}),
              ...(data.displayName !== undefined ? { displayName: data.displayName } : {}),
              ...(data.email !== undefined ? { email: data.email || null } : {}),
              ...(data.phone !== undefined ? { phone: data.phone || null } : {}),
              ...(data.headline !== undefined ? { headline: data.headline } : {}),
              ...(data.bio !== undefined ? { bio: data.bio } : {}),
              ...(data.about !== undefined ? { about: data.about } : {}),
              ...(data.status !== undefined ? { status: data.status } : {}),
              ...(data.approved !== undefined ? { approved: data.approved } : {}),
              ...(data.avatarUrl !== undefined ? { avatarUrl: data.avatarUrl } : {}),
              ...(data.rating !== undefined ? { rating: data.rating } : {}),
              ...(data.reviewCount !== undefined ? { reviewCount: data.reviewCount ?? 0 } : {}),
              ...(data.experienceYears !== undefined ? { experienceYears: data.experienceYears } : {}),
              ...(data.hourlyRate !== undefined ? { hourlyRate: data.hourlyRate } : {}),
              ...(data.currency !== undefined && data.currency
                ? { currency: data.currency.toUpperCase() }
                : {}),
              ...(data.faqs !== undefined ? { faqs: data.faqs } : {}),
              ...(data.showInDirectory !== undefined ? { showInDirectory: data.showInDirectory } : {}),
            },
          });

          // A status change gets its own row under the tutor's id, whatever
          // key the URL used: /api/tutor/visibility reads these to tell a
          // team pause from the tutor's own, and "tutor.update" under a slug
          // was invisible to it — the editor's Unpublish was one click from
          // undone by the tutor.
          if (data.status !== undefined && data.status !== existing.status) {
            await writeAuditRow(tx, ctx, {
              action: data.status === "paused" ? "tutor.pause" : data.status === "active" ? "tutor.resume" : "tutor.status",
              entityType: "Tutor",
              entityId: existing.id,
              before: { status: existing.status },
              after: { status: data.status },
              metadata: { via: "tutor editor" },
            });
          }

          // A profile becomes public only complete enough to be: the same
          // threshold the tutor's editor shows, checked on the rows about to
          // commit. Thrown, not returned, so a refusal writes nothing — and
          // run before every return below, early ones included.
          const publishGate = async () => {
            const wasPublic = existing.status === "active" && existing.approved;
            if (wasPublic || (data.status ?? existing.status) !== "active" || !(data.approved ?? existing.approved)) return;
            const verdict = await storedProfileVerdict(tx, existing.id);
            if (!verdict?.canPublish) {
              throw new NotPublishableError(
                `Not published: ${verdict?.summary ?? "the profile could not be read."} The tutor fills these in on their profile page.`,
              );
            }
          };

          // 2c. Upsert TutorProfile with tags / languages / education / methodology / etc.
          // metadata is a SHARED JSON bucket: qualifications, verbatim teachingModes,
          // countriesCovered and the tutor-visibility placements written elsewhere.
          // Merge onto whatever is already stored — rebuilding the object from just the
          // submitted keys silently dropped `visibilityPlacements` on every tutor save.
          const metadataChanged =
            data.qualifications !== undefined ||
            data.teachingModes !== undefined ||
            data.countriesCovered !== undefined;
          const currentMetadata =
            existing.profile?.metadata &&
            typeof existing.profile.metadata === "object" &&
            !Array.isArray(existing.profile.metadata)
              ? (existing.profile.metadata as Record<string, unknown>)
              : {};
          const nextMetadata: Prisma.InputJsonValue | undefined = metadataChanged
            ? ({
                ...currentMetadata,
                ...(data.qualifications !== undefined ? { qualifications: data.qualifications } : {}),
                ...(data.teachingModes !== undefined ? { teachingModes: data.teachingModes } : {}),
                ...(data.countriesCovered !== undefined
                  ? { countriesCovered: normaliseCountryCodes(data.countriesCovered) }
                  : {}),
              } as Prisma.InputJsonValue)
            : undefined;

          if (
            data.tags !== undefined ||
            data.languages !== undefined ||
            data.education !== undefined ||
            data.methodology !== undefined ||
            data.successRate !== undefined ||
            data.responseTime !== undefined ||
            data.availabilityText !== undefined ||
            metadataChanged
          ) {
            await tx.tutorProfile.upsert({
              where: { tutorId: existing.id },
              create: {
                tutorId: existing.id,
                ...(data.tags ? { tags: data.tags } : {}),
                ...(data.languages ? { languages: data.languages } : {}),
                ...(data.education !== undefined ? { education: data.education } : {}),
                ...(data.methodology !== undefined ? { methodology: data.methodology } : {}),
                ...(data.successRate !== undefined ? { successRate: data.successRate } : {}),
                ...(data.responseTime !== undefined ? { responseTime: data.responseTime } : {}),
                ...(data.availabilityText !== undefined ? { availabilityText: data.availabilityText } : {}),
                ...(nextMetadata ? { metadata: nextMetadata as Prisma.InputJsonValue } : {}),
              },
              update: {
                ...(data.tags !== undefined ? { tags: data.tags } : {}),
                ...(data.languages !== undefined ? { languages: data.languages } : {}),
                ...(data.education !== undefined ? { education: data.education } : {}),
                ...(data.methodology !== undefined ? { methodology: data.methodology } : {}),
                ...(data.successRate !== undefined ? { successRate: data.successRate } : {}),
                ...(data.responseTime !== undefined ? { responseTime: data.responseTime } : {}),
                ...(data.availabilityText !== undefined ? { availabilityText: data.availabilityText } : {}),
                ...(nextMetadata ? { metadata: nextMetadata as Prisma.InputJsonValue } : {}),
              },
            });
          }

          // 2b. Link avatar Asset row to this tutor via TutorAsset(role='avatar').
          // Only mutate the TutorAsset link when a NEW assetId is provided OR
          // when the user explicitly cleared the avatar (avatarUrl was set to null).
          // This preserves the existing link when admin re-saves without re-picking.
          if (data.avatarAssetId) {
            await tx.tutorAsset.deleteMany({
              where: { tutorId: existing.id, role: "avatar" },
            });
            const asset = await tx.asset.findUnique({ where: { id: data.avatarAssetId } });
            if (asset) {
              await tx.tutorAsset.create({
                data: {
                  tutorId: existing.id,
                  assetId: data.avatarAssetId,
                  role: "avatar",
                  sortOrder: 0,
                },
              });
            }
          } else if (data.avatarUrl === null) {
            // User clicked Remove — clear the link.
            await tx.tutorAsset.deleteMany({
              where: { tutorId: existing.id, role: "avatar" },
            });
          }

          // 3. (Removed) TutorProfile does not carry a `bio` column — bio lives
          // on the Tutor model only and was updated in step 2 above. Other
          // TutorProfile fields (education, methodology, successRate,
          // responseTime, availabilityText, languages, tags) can be added here
          // once they're exposed as form inputs.

          // 4. TutorSubject rows: merged, not replaced. The editor shows names
          // only, so a subject still listed keeps its rows and the LEVEL on
          // them (onboarding and the tutor's own editor set it, the public
          // profile shows it). Delete-and-recreate wiped every level on save.
          if (data.ibSubjects || data.igcseSubjects || data.subjectLevels) {
            const keyOf = (curriculum: string, name: string) => `${curriculum}|${name.trim().toLowerCase()}`;
            const levelOf = (curriculum: string, name: string) =>
              data.subjectLevels?.[`${curriculum}:${name}`]?.trim() || null;
            const wanted = [
              ...uniqueClean(data.ibSubjects).map((subjectName, priority) => ({ subjectName, curriculum: "IB" as const, priority })),
              ...uniqueClean(data.igcseSubjects).map((subjectName, priority) => ({ subjectName, curriculum: "IGCSE" as const, priority })),
            ];
            const want = new Map(wanted.map((row) => [keyOf(row.curriculum, row.subjectName), row]));
            const current = await tx.tutorSubject.findMany({
              where: { tutorId: existing.id },
              select: { id: true, subjectName: true, curriculum: true, priority: true, level: true },
            });

            const stale = current.filter((row) => !want.has(keyOf(row.curriculum, row.subjectName))).map((row) => row.id);
            if (stale.length > 0) await tx.tutorSubject.deleteMany({ where: { id: { in: stale } } });
            for (const row of current) {
              const next = want.get(keyOf(row.curriculum, row.subjectName));
              if (!next) continue;
              const newLevel = data.subjectLevels ? levelOf(row.curriculum, row.subjectName) : undefined;
              const updates: Record<string, unknown> = {};
              if (next.priority !== row.priority) updates.priority = next.priority;
              if (newLevel !== undefined && newLevel !== (row.level ?? null)) updates.level = newLevel;
              if (Object.keys(updates).length > 0) {
                await tx.tutorSubject.update({ where: { id: row.id }, data: updates });
              }
            }

            const have = new Set(current.map((row) => keyOf(row.curriculum, row.subjectName)));
            const fresh = wanted
              .filter((row) => !have.has(keyOf(row.curriculum, row.subjectName)))
              .map((row) => ({
                ...row,
                tutorId: existing.id,
                subjectSlug: row.subjectName.toLowerCase().replace(/\s+/g, "-"),
                level: levelOf(row.curriculum, row.subjectName),
              }));
            if (fresh.length > 0) {
              await tx.tutorSubject.createMany({ data: fresh, skipDuplicates: true });
            }
          }

          // 5. Replace TutorCurriculum rows
          if (data.curriculums || data.ibProgrammes) {
            await tx.tutorCurriculum.deleteMany({ where: { tutorId: existing.id } });
            const curriculumRows: Array<{
              tutorId: string;
              curriculum: "IB" | "IGCSE";
              programme?: string;
              isPrimary: boolean;
            }> = [];
            const seen = new Set<string>();
            for (const curriculumName of data.curriculums ?? []) {
              const c = curriculumName.trim().toUpperCase();
              if ((c === "IB" || c === "IGCSE") && !seen.has(c)) {
                curriculumRows.push({
                  tutorId: existing.id,
                  curriculum: c as "IB" | "IGCSE",
                  isPrimary: seen.size === 0,
                });
                seen.add(c);
              }
            }
            for (const programme of data.ibProgrammes ?? []) {
              const trimmed = programme.trim().toUpperCase();
              const key = `IB:${trimmed}`;
              if (!trimmed || seen.has(key)) continue;
              curriculumRows.push({
                tutorId: existing.id,
                curriculum: "IB",
                programme: trimmed,
                isPrimary: false,
              });
              seen.add(key);
            }
            if (curriculumRows.length > 0) {
              await tx.tutorCurriculum.createMany({ data: curriculumRows, skipDuplicates: true });
            }
          }

          // 6. Replace TutorLocation primary row (if any location field changed)
          if (
            data.primaryCitySlug !== undefined ||
            data.areas !== undefined ||
            data.sectors !== undefined ||
            data.societies !== undefined ||
            data.teachingModes !== undefined ||
            data.travelNotes !== undefined
          ) {
            /**
             * The city the tutor already has, and which row of theirs IS it.
             *
             * Read before the delete, because this block rewrites every
             * location row from the editor's text fields and the row ids do
             * not survive that. Two separate bugs lived here:
             *
             *  - A blank "Primary city" field posts `null`, and
             *    `resolveCityForTutor(null)` falls back to `gurugram`. So any
             *    save that did not retype the city moved the tutor to
             *    Gurgaon. That is the owner's "by default city is Gurgaon".
             *  - Nothing set `isPrimary`, so the city read back was
             *    `locations[0]` out of rows that all have `priority: 0` — a
             *    tie — and the operator's choice was discarded on every save.
             *    That is the owner's "from admin it is not changing".
             */
            const currentRows = await tx.tutorLocation.findMany({
              where: { tutorId: existing.id },
              select: { id: true, isPrimary: true, priority: true, citySlug: true, areaSlug: true, sectorSlug: true, societySlug: true },
            });
            const currentPrimary = pickPrimaryLocation(currentRows);
            const requestedCity = data.primaryCitySlug?.trim() || null;
            const cityInput = requestedCity ?? currentPrimary?.citySlug ?? null;
            if (!cityInput) {
              await publishGate();
              return {
                notFound: false as const,
                id: existing.id,
                unknownCity:
                  "This tutor has no city yet, and the primary city field was left blank. " +
                  "Type the city they teach in — it is what every local page and every price is built around.",
              };
            }

            // An unresolvable city used to skip this whole block silently, so every location
            // field was discarded while the response still said ok. Now it aborts the save and
            // the transaction rolls back, so nothing partial is written.
            const city = await resolveCityForTutor(tx, cityInput);
            if (!city) {
              await publishGate();
              return {
                notFound: false as const,
                id: existing.id,
                unknownCity: await unknownCityMessage(tx, cityInput),
              };
            }
            await tx.tutorLocation.deleteMany({ where: { tutorId: existing.id } });
            const locationRows = markPrimaryRow(
              buildLocationRows(
                existing.id,
                city,
                data.areas,
                data.sectors,
                data.societies,
                data.teachingModes,
                data.travelNotes,
              ),
              // Only carry the old choice forward when the city itself has not
              // been changed — a tutor who has moved to Mumbai cannot stay
              // primary in a Gurgaon sector.
              currentPrimary && currentPrimary.citySlug === city.slug ? placeKey(currentPrimary) : null,
            );
            await tx.tutorLocation.createMany({ data: locationRows });
          }

          await publishGate();
          return { notFound: false as const, id: existing.id, slug: data.slug ?? existing.slug };
        },
      }),
    );

    if (result.notFound) {
      return jsonNoStore({ error: `Tutor not found for id or slug "${id}"` }, { status: 404 });
    }
    if ("unknownCity" in result && result.unknownCity) {
      return jsonNoStore({ error: result.unknownCity }, { status: 400 });
    }
    if ("slugConflict" in result && result.slugConflict) {
      return jsonNoStore(
        { error: `Slug "${result.slugConflict}" is already used by another tutor. Pick a different slug.` },
        { status: 409 },
      );
    }

    const revalidated = applyRevalidationTargets(
      getAffectedPathsForTutor({
        ...data,
        id: result.id,
        slug: result.slug ?? data.slug ?? id,
      }),
    );
    return jsonNoStore({ ok: true, id: result.id, slug: result.slug, revalidated });
  } catch (err) {
    if (err instanceof NotPublishableError) return jsonNoStore({ error: err.message }, { status: 409 });
    const message = err instanceof Error ? err.message : String(err);
    const transient = isTransientDbError(err);
    return jsonNoStore(
      {
        error: transient
          ? "Database is out of connection slots (after retry). Try again in a few seconds or switch to a local/pooled Postgres."
          : `Save failed: ${message.slice(0, 500)}`,
        transient,
      },
      { status: transient ? 503 : 500 },
    );
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;

  const ctx = await requireCapabilityForApi("tutors.edit");
  if (isResponse(ctx)) return ctx;

  const { id } = await params;
  const hidden = await refuseOutOfScope(ctx, "tutor", id);
  if (hidden) return hidden;
  try {
    const result = await withRetry(() =>
      mutateAs(ctx, {
        action: "tutor.delete",
        entityType: "Tutor",
        entityId: id,
        run: async (tx) => {
          const existing = await tx.tutor.findFirst({
            where: { OR: [{ id }, { slug: id }] },
          });
          if (!existing) return { notFound: true as const };
          await tx.tutor.update({
            where: { id: existing.id },
            data: { deletedAt: new Date(), status: "archived" },
          });
          return { notFound: false as const };
        },
      }),
    );
    if (result.notFound) {
      return jsonNoStore({ error: `Tutor not found for id or slug "${id}"` }, { status: 404 });
    }
    const revalidated = applyRevalidationTargets(getAffectedPathsForTutor({ id, slug: id }));
    return jsonNoStore({ ok: true, revalidated });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return jsonNoStore({ error: `Delete failed: ${message.slice(0, 500)}` }, { status: 503 });
  }
}
