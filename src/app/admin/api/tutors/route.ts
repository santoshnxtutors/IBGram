import type { NextRequest } from "next/server";
import { z } from "zod";
import { hashPassword, validatePasswordPolicy } from "@ibgram/authentication";
import { normaliseCountryCodes } from "@/lib/countries";
import { prisma } from "@/lib/db";
import { sendTemplatedEmail } from "@/lib/email-templates/send";
import { uniqueUsername } from "@/lib/users";
import { getAffectedPathsForTutor } from "@/lib/cache/affected-paths";
import { applyRevalidationTargets, jsonNoStore } from "@/lib/cache/revalidation";
import { resolveCityForTutor, unknownCityMessage } from "@/lib/cms/resolve-city";
import { markPrimaryRow } from "@/lib/tutors/admin-tutor-location-fields";
import { getTutors } from "../../_lib/admin-data";
import { requireAdminRequest } from "../../_lib/admin-auth";
import { isResponse, requireCapabilityForApi } from "../../_lib/access";
import { mutateAs } from "../../_lib/audit";
import { slugifyAdmin } from "../../_lib/admin-url";

import { isUnscoped, scopeWhere, withScope } from "../../_lib/scope";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;

  const ctx = await requireCapabilityForApi("people.view");
  if (isResponse(ctx)) return ctx;

  // The rate is finance: without money.rates it is not read, and the keys are
  // absent from every record rather than null.
  const tutors = await getTutors({ rates: ctx.capabilities.has("money.rates") });
  if (isUnscoped(ctx.scopes)) return jsonNoStore({ tutors });
  const mine = new Set(
    (await prisma.tutor.findMany({ where: withScope({}, scopeWhere(ctx, "tutors")), select: { id: true } })).map((t) => t.id),
  );
  return jsonNoStore({ tutors: tutors.filter((t) => mine.has(t.id)) });
}

export async function POST(request: NextRequest) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;

  const ctx = await requireCapabilityForApi("tutors.edit");
  if (isResponse(ctx)) return ctx;

  const parsed = createTutorSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return jsonNoStore(
      { error: parsed.error.issues[0]?.message ?? "Invalid tutor payload.", issues: parsed.error.flatten().fieldErrors },
      { status: 400 },
    );
  }

  const { loginEmail, loginPhone, loginPassword, ...data } = parsed.data;
  // The rate and its currency are finance (money.rates). Refused out loud
  // rather than dropped, so nobody believes they priced a tutor they did not.
  const mayRate = ctx.capabilities.has("money.rates");
  if (!mayRate && (data.hourlyRate != null || data.currency)) {
    return jsonNoStore({ error: RATE_REFUSAL }, { status: 403 });
  }
  const slug = slugifyAdmin(data.slug || data.displayName);
  if (!slug) return jsonNoStore({ error: "Tutor slug is required." }, { status: 400 });

  const policy = validatePasswordPolicy(loginPassword);
  if (!policy.valid) return jsonNoStore({ error: policy.errors.join(" ") }, { status: 400 });

  try {
    const existing = await prisma.tutor.findUnique({ where: { slug }, select: { id: true } });
    if (existing) return jsonNoStore({ error: `Slug "${slug}" is already used by another tutor.` }, { status: 409 });

    const clash = await prisma.user.findFirst({ where: { email: loginEmail }, select: { id: true } });
    if (clash) {
      return jsonNoStore(
        { error: "Another account already uses that login email. Use a different one." },
        { status: 409 },
      );
    }

    /**
     * A blank city is refused, not defaulted.
     *
     * `resolveCityForTutor(null)` falls back to `gurugram`, so a tutor created
     * with the city field left empty silently became a Gurgaon tutor — on the
     * public profile, on every local page and in every match. The owner's
     * report of this reads "by default city is Gurgaon". A city that was never
     * typed is missing data, and the honest answer is to ask for it.
     */
    if (!data.primaryCitySlug?.trim()) {
      return jsonNoStore(
        { error: "Primary city is required. Type the city this tutor teaches in — it is what their local pages and matching are built around." },
        { status: 400 },
      );
    }
    // Resolved before the transaction so an unknown place is rejected outright instead of
    // creating a tutor with no location rows and reporting success.
    const city = await resolveCityForTutor(prisma, data.primaryCitySlug);
    if (!city) {
      return jsonNoStore({ error: await unknownCityMessage(prisma, data.primaryCitySlug) }, { status: 400 });
    }
    // Outside the transaction, as in /admin/api/tutors/[id]/login: the username
    // loop polls the database and the hash is deliberately slow.
    const username = await uniqueUsername(loginEmail, "tutor");
    const passwordHash = await hashPassword(loginPassword);
    const [firstName, ...rest] = data.displayName.trim().split(/\s+/);

    /**
     * The tutor and the login they sign in with, in one transaction, so no
     * Tutor row exists without a User. This was two requests, the second
     * optional and gated on access.manage, so a tutor could be published with
     * no way to sign in. tutors.edit is enough now, because creating a tutor
     * IS creating their login; the account is a new tutor account and can
     * never take over an existing one (the email clash above).
     */
    const tutor = await mutateAs(ctx, {
      action: "tutor.create",
      entityType: "Tutor",
      metadata: { slug, loginEmail },
      run: async (tx) => {
        const user = await tx.user.create({
          data: {
            email: loginEmail,
            username,
            passwordHash,
            firstName: firstName || data.displayName,
            lastName: rest.join(" ") || null,
            accountType: "tutor",
            status: "active",
          },
          select: { id: true },
        });

        const created = await tx.tutor.create({
          data: {
            slug,
            userId: user.id,
            displayName: data.displayName,
            email: data.email || loginEmail,
            phone: data.phone || loginPhone || null,
            headline: data.headline ?? null,
            bio: data.bio ?? null,
            about: data.about ?? null,
            status: data.approved ? "active" : data.status ?? "draft",
            approved: data.approved ?? false,
            avatarUrl: data.avatarUrl ?? null,
            rating: data.rating ?? null,
            reviewCount: data.reviewCount ?? 0,
            experienceYears: data.experienceYears ?? null,
            hourlyRate: data.hourlyRate ?? null,
            currency: (data.currency || "INR").toUpperCase(),
            faqs: data.faqs ?? [],
            showInDirectory: data.showInDirectory ?? true,
          },
        });

        await tx.tutorProfile.create({
          data: {
            tutorId: created.id,
            education: data.education ?? null,
            methodology: data.methodology ?? null,
            successRate: data.successRate ?? null,
            responseTime: data.responseTime ?? null,
            availabilityText: data.availabilityText ?? null,
            languages: data.languages ?? [],
            tags: data.tags ?? [],
            ...(data.qualifications || data.teachingModes || data.countriesCovered
              ? {
                  metadata: {
                    qualifications: data.qualifications ?? [],
                    teachingModes: data.teachingModes ?? [],
                    countriesCovered: normaliseCountryCodes(data.countriesCovered ?? []),
                  },
                }
              : {}),
          },
        });

        const subjectRows = [
          ...(data.ibSubjects ?? []).map((subjectName, priority) => ({
            tutorId: created.id,
            subjectName,
            subjectSlug: slugifyAdmin(subjectName),
            curriculum: "IB" as const,
            priority,
            level: data.subjectLevels?.[`IB:${subjectName}`]?.trim() || null,
          })),
          ...(data.igcseSubjects ?? []).map((subjectName, priority) => ({
            tutorId: created.id,
            subjectName,
            subjectSlug: slugifyAdmin(subjectName),
            curriculum: "IGCSE" as const,
            priority,
            level: data.subjectLevels?.[`IGCSE:${subjectName}`]?.trim() || null,
          })),
        ].filter((row) => row.subjectName && row.subjectSlug);
        if (subjectRows.length) await tx.tutorSubject.createMany({ data: subjectRows, skipDuplicates: true });

        const curriculumRows = buildCurriculumRows(created.id, data.curriculums, data.ibProgrammes);
        if (curriculumRows.length) await tx.tutorCurriculum.createMany({ data: curriculumRows, skipDuplicates: true });

        await tx.tutorLocation.createMany({
          // Exactly one row is the tutor's city from the moment they exist. A
          // tutor with locations and no primary is the tie that made the city
          // on their public profile change between two page loads.
          data: markPrimaryRow(
            buildLocationRows(
              created.id,
              city,
              data.areas,
              data.sectors,
              data.societies,
              data.teachingModes,
              data.travelNotes,
            ),
            null,
          ),
        });

        if (data.avatarAssetId) {
          const asset = await tx.asset.findUnique({ where: { id: data.avatarAssetId } });
          if (asset) {
            await tx.tutorAsset.create({
              data: { tutorId: created.id, assetId: data.avatarAssetId, role: "avatar", sortOrder: 0 },
            });
          }
        }

        return created;
      },
    });

    const revalidated = applyRevalidationTargets(
      getAffectedPathsForTutor({
        ...data,
        id: tutor.id,
        slug: tutor.slug,
      }),
    );
    // After the commit, and reported rather than thrown: the tutor and the
    // login exist either way, and the editor's login panel can reset and resend.
    const { ok: emailed } = await sendTemplatedEmail({
      eventType: "user.credentials",
      templateKey: "tutor.credentials",
      to: loginEmail,
      variables: { name: tutor.displayName, email: loginEmail, password: loginPassword },
    }).catch(() => ({ ok: false }));
    const { hourlyRate: _rate, currency: _currency, ...withoutRate } = tutor;
    return jsonNoStore(
      {
        ok: true,
        id: tutor.id,
        slug: tutor.slug,
        tutor: mayRate ? tutor : withoutRate,
        revalidated,
        login: { email: loginEmail, emailed },
      },
      { status: 201 },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return jsonNoStore({ error: `Create failed: ${message.slice(0, 500)}` }, { status: 500 });
  }
}

/**
 * What a tutors.edit holder without money.rates is told when a save names a
 * rate. Not exported: a route file may export only its handlers.
 */
const RATE_REFUSAL =
  "Only staff with finance access can set a tutor's rate or its currency. Save the other fields without them, or ask a Super Admin (L0) for finance access.";

const createTutorSchema = z.object({
  slug: z.string().max(180).optional(),
  displayName: z.string().trim().min(1, "Name is required.").max(200),
  // Neither was accepted before, so every operator-created tutor started with
  // no contact details at all.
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
  // No `verified`: the badge is derived under tutors.verify; a new tutor starts
  // unverified (the column default).
  approved: z.boolean().optional(),
  // Creating a tutor creates their login, so these are required.
  loginEmail: z
    .string({ message: "A login email is required: creating a tutor creates the account they sign in with." })
    .trim()
    .toLowerCase()
    .min(1, "A login email is required: creating a tutor creates the account they sign in with.")
    .email("Enter a valid login email address.")
    .max(240, "That login email is too long."),
  loginPhone: z.string().trim().max(40, "Phone number is too long.").optional().nullable(),
  loginPassword: z
    .string({ message: "A first password is required." })
    .min(10, "Password must be at least 10 characters.")
    .max(200, "Password is too long."),
  avatarUrl: z.string().max(1000).optional().nullable(),
  avatarAssetId: z.string().max(60).optional().nullable(),
  tags: z.array(z.string()).optional(),
  languages: z.array(z.string()).optional(),
  rating: z.number().min(0).max(5).optional().nullable(),
  reviewCount: z.number().int().min(0).optional().nullable(),
  experienceYears: z.number().int().min(0).max(80).optional().nullable(),
  // Not zero: a tutor at 0 cannot be booked, and the "No rate" queue counts null.
  hourlyRate: z
    .number({ message: "Enter the rate as a number." })
    .positive("A rate has to be more than zero. Leave it blank if this tutor has no rate yet.")
    .max(100000, "That is above the 100,000 ceiling for an hourly rate.")
    .optional()
    .nullable(),
  currency: z.string().max(8).optional().nullable(),
  education: z.string().max(500).optional().nullable(),
  successRate: z.string().max(40).optional().nullable(),
  responseTime: z.string().max(60).optional().nullable(),
  availabilityText: z.string().max(500).optional().nullable(),
  methodology: z.string().max(4000).optional().nullable(),
  faqs: z.array(z.object({ question: z.string().min(1), answer: z.string().min(1) })).optional(),
  qualifications: z.array(z.object({ title: z.string().min(1), description: z.string().max(600).default("") })).optional(),
  subjectLevels: z.record(z.string(), z.string()).optional(),
  showInDirectory: z.boolean().optional(),
});

function buildCurriculumRows(tutorId: string, curriculums: string[] = ["IB"], ibProgrammes: string[] = []) {
  const rows: Array<{ tutorId: string; curriculum: "IB" | "IGCSE"; programme?: string; isPrimary: boolean }> = [];
  const seen = new Set<string>();
  for (const value of curriculums.length ? curriculums : ["IB"]) {
    const curriculum = value.trim().toUpperCase();
    if ((curriculum === "IB" || curriculum === "IGCSE") && !seen.has(curriculum)) {
      rows.push({ tutorId, curriculum, isPrimary: rows.length === 0 });
      seen.add(curriculum);
    }
  }
  for (const value of ibProgrammes) {
    const programme = value.trim().toUpperCase();
    const key = `IB:${programme}`;
    if (!programme || seen.has(key)) continue;
    rows.push({ tutorId, curriculum: "IB", programme, isPrimary: false });
    seen.add(key);
  }
  return rows;
}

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
      areaSlug: slugifyAdmin(areaName),
      priority: priority++,
    })),
    ...uniqueClean(sectors).map((sectorName) => ({
      ...base,
      sectorName,
      sectorSlug: slugifyAdmin(sectorName),
      priority: priority++,
    })),
    ...uniqueClean(societies).map((societyName) => ({
      ...base,
      societyName,
      societySlug: slugifyAdmin(societyName),
      priority: priority++,
    })),
  ];

  return rows.length ? rows : [{ ...base, priority: 0 }];
}
