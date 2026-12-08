import type { NextRequest } from "next/server";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { PRIVATE_ROOT } from "@/lib/documents/private-root";
import { TUTOR_APPLICATION_TITLE } from "@/lib/tutor-applications";
import { ingestLead } from "@/lib/leads/ingest";
import { clientIp } from "@/lib/client-ip";
import { tooManyApplications, uploadProblem } from "@/lib/application-intake";

export const dynamic = "force-dynamic";

/**
 * Tutor applications from the "Join as tutor" CTA.
 *
 * These reuse the JobApplication table rather than adding a model: it already has
 * every field a tutor application needs (name, contact, experience, resume + photo
 * upload with mime/size, consent, free-form answersJson) and an admin screen that
 * lists and filters them. Rows are written with jobId null and a fixed
 * jobTitleSnapshot so they are distinguishable from real job postings.
 *
 * The tutor-specific answers (subjects, curricula, boards, qualification, teaching
 * mode, city) go into answersJson, which the admin view already renders.
 */

// The form is anonymous: every rule says what is wrong, and every list is bounded.
const tutorSchema = z.object({
  firstName: z.string({ message: "First name is required" }).min(1, "First name is required").max(120, "First name is too long"),
  lastName: z.string({ message: "Last name is required" }).min(1, "Last name is required").max(120, "Last name is too long"),
  email: z.string({ message: "A valid email is required" }).email("A valid email is required").max(240, "Email is too long"),
  phone: z.string({ message: "Mobile number is required" }).min(6, "Mobile number is required").max(40, "Mobile number is too long"),
  currentLocation: z.string({ message: "City is required" }).min(1, "City is required").max(160, "City is too long"),
  country: z.string({ message: "Country is required" }).min(1, "Country is required").max(120, "Country is too long"),
  state: z.string({ message: "State or province is required" }).min(1, "State or province is required").max(160, "State or province is too long"),
  addressLine: z.string().max(400, "Address is too long").optional().nullable(),
  postalCode: z.string().max(24, "Postal code is too long").optional().nullable(),
  feesRange: z.string().max(120, "Fees range is too long").optional().nullable(),
  experienceYears: z.number({ message: "Years of experience must be a number" }).int("Years of experience must be a whole number").min(0, "Years of experience cannot be negative").max(60, "Years of experience looks too high").nullable(),
  linkedInUrl: z.string().max(300, "LinkedIn URL is too long").optional().nullable(),
  portfolioUrl: z.string().max(300, "Portfolio URL is too long").optional().nullable(),
  consentAccepted: z.boolean().refine(Boolean, "Please accept the consent statement"),
  curricula: z.array(z.string().max(60, "That curriculum name is too long")).min(1, "Select at least one curriculum").max(20, "Select at most 20 curricula"),
  subjects: z.string({ message: "List at least one subject" }).min(1, "List at least one subject").max(600, "Subjects list is too long"),
  highestQualification: z.string({ message: "Highest qualification is required" }).min(1, "Highest qualification is required").max(240, "Highest qualification is too long"),
  university: z.string().max(240, "University is too long").optional().nullable(),
  teachingModes: z.array(z.string().max(60, "That teaching mode is too long")).min(1, "Select at least one teaching mode").max(10, "Select at most 10 teaching modes"),
  availability: z.string().max(400, "Availability is too long").optional().nullable(),
  about: z.string().max(2000, "About you is too long").optional().nullable(),
});

function stringValue(formData: FormData, key: string) {
  const value = formData.get(key);
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function sanitizeFilename(filename: string) {
  return filename.replace(/[^a-zA-Z0-9._-]/g, "-").replace(/-+/g, "-").slice(-160) || "upload";
}

async function saveUpload(file: File, folder: "resumes" | "photos") {
  // Outside public/. Anything under public/ is served statically by Next with
  // no authentication, so a tutor applicant's resume was readable by anyone
  // with the URL — the uuid in the filename is obscurity, not access control.
  // These are now reachable only through /admin/api/documents/<key>, which
  // requires an admin session and records a view before releasing the bytes.
  const uploadDir = path.join(PRIVATE_ROOT, "tutor-applications", folder);
  await mkdir(uploadDir, { recursive: true });

  const filename = `${Date.now()}-${crypto.randomUUID()}-${sanitizeFilename(file.name)}`;
  await writeFile(path.join(uploadDir, filename), Buffer.from(await file.arrayBuffer()));

  return {
    // A URL path and a storage key, so forward slashes regardless of platform.
    url: `/admin/api/documents/tutor-applications/${folder}/${filename}`,
    filename: file.name,
    mimeType: file.type || null,
    sizeBytes: file.size,
  };
}

export async function POST(request: NextRequest) {
  // Before the body is read: it is buffered whole and every file lands on disk.
  if (await tooManyApplications(clientIp(request.headers))) {
    return Response.json({ error: "Too many applications from this connection. Please try again later." }, { status: 429 });
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return Response.json({ error: "Invalid request body" }, { status: 400 });
  }

  // Honeypot: bots fill hidden fields. Pretend success so they do not retry.
  if (stringValue(formData, "company")) return Response.json({ ok: true });

  const rawExperience = stringValue(formData, "experienceYears");
  const parsed = tutorSchema.safeParse({
    firstName: stringValue(formData, "firstName"),
    lastName: stringValue(formData, "lastName"),
    email: stringValue(formData, "email"),
    phone: stringValue(formData, "phone"),
    currentLocation: stringValue(formData, "currentLocation"),
    country: stringValue(formData, "country"),
    state: stringValue(formData, "state"),
    addressLine: stringValue(formData, "addressLine"),
    postalCode: stringValue(formData, "postalCode"),
    feesRange: stringValue(formData, "feesRange"),
    experienceYears: rawExperience ? Number(rawExperience) : null,
    linkedInUrl: stringValue(formData, "linkedInUrl"),
    portfolioUrl: stringValue(formData, "portfolioUrl"),
    consentAccepted: formData.get("consentAccepted") === "true",
    curricula: formData.getAll("curricula").filter((v): v is string => typeof v === "string"),
    subjects: stringValue(formData, "subjects"),
    highestQualification: stringValue(formData, "highestQualification"),
    university: stringValue(formData, "university"),
    teachingModes: formData.getAll("teachingModes").filter((v): v is string => typeof v === "string"),
    availability: stringValue(formData, "availability"),
    about: stringValue(formData, "about"),
  });

  if (!parsed.success) {
    return Response.json({ error: parsed.error.issues[0]?.message ?? "Invalid application" }, { status: 400 });
  }

  // Resume is optional here — a strong applicant should not be blocked by not
  // having a CV to hand, and the team can request one on follow-up.
  const rawResume = formData.get("resume");
  const rawPhoto = formData.get("photo");
  const resume = rawResume instanceof File && rawResume.size ? rawResume : null;
  const photo = rawPhoto instanceof File && rawPhoto.size ? rawPhoto : null;
  // Both checked before either is written.
  const uploadError = (resume && uploadProblem(resume, "resumes")) ?? (photo && uploadProblem(photo, "photos"));
  if (uploadError) return Response.json({ error: uploadError }, { status: 400 });

  try {
    const resumeData = resume ? await saveUpload(resume, "resumes") : null;
    const photoData = photo ? await saveUpload(photo, "photos") : null;

    const {
      feesRange,
      country,
      state,
      addressLine,
      postalCode,
      curricula,
      subjects,
      highestQualification,
      university,
      teachingModes,
      availability,
      about,
      ...candidate
    } = parsed.data;

    const item = await prisma.jobApplication.create({
      data: {
        ...candidate,
        jobId: null,
        jobTitleSnapshot: TUTOR_APPLICATION_TITLE,
        resumeUrl: resumeData?.url ?? null,
        resumeFilename: resumeData?.filename ?? null,
        resumeMimeType: resumeData?.mimeType ?? null,
        resumeSizeBytes: resumeData?.sizeBytes ?? null,
        photoUrl: photoData?.url ?? null,
        photoFilename: photoData?.filename ?? null,
        photoMimeType: photoData?.mimeType ?? null,
        photoSizeBytes: photoData?.sizeBytes ?? null,
        coverLetter: about ?? null,
        answersJson: {
          feesRange,
          country,
          state,
          city: parsed.data.currentLocation,
          addressLine,
          postalCode,
          curricula,
          subjects,
          highestQualification,
          university,
          teachingModes,
          availability,
        },
      },
    });

    /**
     * Onto the demand desk.
     *
     * Awaited, not detached: a serverless invocation can be frozen the moment
     * the response returns, so a floating promise is an application that is
     * sometimes never routed. `ingestLead` never throws — the application row
     * above is already saved, and a routing problem must not read to the
     * applicant as a failed submission.
     *
     * `city` carries the applicant's stated location so a city routing rule
     * can reach tutor applications as well as enquiries.
     */
    await ingestLead({
      sourceType: "JobApplication",
      sourceId: item.id,
      source: "/join-as-tutor/",
      subject: TUTOR_APPLICATION_TITLE,
      city: parsed.data.currentLocation ?? null,
    });

    return Response.json({ item: { id: item.id } });
  } catch (err) {
    // Never the raw message: a Prisma error names tables and echoes the input.
    console.error("[tutor-applications] could not save", err);
    return Response.json({ error: "Could not save your application. Please try again." }, { status: 500 });
  }
}
