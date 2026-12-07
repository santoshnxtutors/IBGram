import type { NextRequest } from "next/server";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { PRIVATE_ROOT } from "@/lib/documents/private-root";
import { ingestLead } from "@/lib/leads/ingest";
import { clientIp } from "@/lib/client-ip";
import { tooManyApplications, uploadProblem } from "@/lib/application-intake";

export const dynamic = "force-dynamic";

const applicationSchema = z.object({
  firstName: z.string().min(1).max(120),
  lastName: z.string().min(1).max(120),
  email: z.string().email().max(240),
  phone: z.string().optional().nullable(),
  currentLocation: z.string().optional().nullable(),
  currentRole: z.string().optional().nullable(),
  experienceYears: z.number().int().optional().nullable(),
  noticePeriod: z.string().optional().nullable(),
  expectedCompensation: z.string().optional().nullable(),
  linkedInUrl: z.string().optional().nullable(),
  portfolioUrl: z.string().optional().nullable(),
  availability: z.string().optional().nullable(),
  consentAccepted: z.boolean().refine(Boolean, "Consent is required"),
});

function stringValue(formData: FormData, key: string) {
  const value = formData.get(key);
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function sanitizeFilename(filename: string) {
  return filename.replace(/[^a-zA-Z0-9._-]/g, "-").replace(/-+/g, "-").slice(-160) || "upload";
}

/**
 * A job application's resume and photo are PRIVATE.
 *
 * They used to be written into `public/uploads/job-applications/...` and
 * returned as `/uploads/...`. Anything under `public/` is served statically by
 * Next with no authentication, so every candidate's resume was readable by
 * anyone who had — or guessed — the URL. The filename contains a timestamp and
 * a uuid, which is obscurity, not access control.
 *
 * They now land outside `public/` and are reachable only through
 * `/admin/api/documents/<key>`, which requires an admin session, checks a
 * capability, and records a view before releasing the bytes.
 *
 * A candidate's PHOTO is private too, unlike a tutor's public avatar: it was
 * supplied to apply for a job, not to be published.
 */
async function saveUpload(file: File, folder: "resumes" | "photos") {
  const relativeDir = path.join("job-applications", folder);
  const uploadDir = path.join(PRIVATE_ROOT, relativeDir);
  await mkdir(uploadDir, { recursive: true });

  const filename = `${Date.now()}-${crypto.randomUUID()}-${sanitizeFilename(file.name)}`;
  await writeFile(path.join(uploadDir, filename), Buffer.from(await file.arrayBuffer()));

  // Forward slashes: this is a URL path and a storage key, not a filesystem
  // path, and the key is validated segment-by-segment on the way back in.
  const key = `job-applications/${folder}/${filename}`;

  return {
    url: `/admin/api/documents/${key}`,
    filename: file.name,
    mimeType: file.type || null,
    sizeBytes: file.size,
  };
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  // Before anything is read: the body is buffered whole and every file lands on disk.
  if (tooManyApplications(clientIp(request.headers))) {
    return Response.json({ error: "Too many applications from this connection. Please try again later." }, { status: 429 });
  }

  const { slug } = await params;
  const job = await prisma.job.findFirst({
    where: {
      slug,
      status: "published",
      OR: [{ closesAt: null }, { closesAt: { gte: new Date() } }],
    },
    select: { id: true, title: true, slug: true },
  });

  if (!job) return Response.json({ error: "This job is not accepting applications" }, { status: 404 });

  const formData = await request.formData();
  const resume = formData.get("resume");
  if (!(resume instanceof File) || !resume.size) return Response.json({ error: "Resume is required" }, { status: 400 });
  const rawPhoto = formData.get("photo");
  const photo = rawPhoto instanceof File && rawPhoto.size ? rawPhoto : null;
  // Both checked before either is written.
  const uploadError = uploadProblem(resume, "resumes") ?? (photo && uploadProblem(photo, "photos"));
  if (uploadError) return Response.json({ error: uploadError }, { status: 400 });

  const rawExperience = stringValue(formData, "experienceYears");
  const parsed = applicationSchema.safeParse({
    firstName: stringValue(formData, "firstName"),
    lastName: stringValue(formData, "lastName"),
    email: stringValue(formData, "email"),
    phone: stringValue(formData, "phone"),
    currentLocation: stringValue(formData, "currentLocation"),
    currentRole: stringValue(formData, "currentRole"),
    experienceYears: rawExperience ? Number(rawExperience) : null,
    noticePeriod: stringValue(formData, "noticePeriod"),
    expectedCompensation: stringValue(formData, "expectedCompensation"),
    linkedInUrl: stringValue(formData, "linkedInUrl"),
    portfolioUrl: stringValue(formData, "portfolioUrl"),
    availability: stringValue(formData, "availability"),
    consentAccepted: formData.get("consentAccepted") === "true",
  });

  if (!parsed.success) {
    return Response.json({ error: parsed.error.issues[0]?.message ?? "Invalid application" }, { status: 400 });
  }

  try {
    const resumeData = await saveUpload(resume, "resumes");
    const photoData = photo ? await saveUpload(photo, "photos") : null;
    const { availability, ...candidate } = parsed.data;
    const item = await prisma.jobApplication.create({
      data: {
        ...candidate,
        jobId: job.id,
        jobTitleSnapshot: job.title,
        resumeUrl: resumeData.url,
        resumeFilename: resumeData.filename,
        resumeMimeType: resumeData.mimeType,
        resumeSizeBytes: resumeData.sizeBytes,
        photoUrl: photoData?.url ?? null,
        photoFilename: photoData?.filename ?? null,
        photoMimeType: photoData?.mimeType ?? null,
        photoSizeBytes: photoData?.sizeBytes ?? null,
        answersJson: { availability },
      },
    });
    revalidatePath(`/jobs/${job.slug}/`);
    /**
     * Onto the demand desk.
     *
     * Awaited, not detached: a serverless invocation can be frozen the moment
     * the response returns, so a floating promise is an application that is
     * sometimes never routed. `ingestLead` never throws — the application row
     * above is already saved, and a routing problem must not read to the
     * applicant as a failed submission.
     */
    await ingestLead({
      sourceType: "JobApplication",
      sourceId: item.id,
      source: `/jobs/${job.slug}/`,
      subject: job.title,
    });

    return Response.json({ item: { id: item.id } });
  } catch (err) {
    return Response.json({ error: err instanceof Error ? err.message : "Could not save application" }, { status: 400 });
  }
}
