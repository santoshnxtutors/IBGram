/**
 * The two anonymous application forms, /api/tutor-applications and
 * /api/jobs/<slug>/applications, share these rules. Both write uploads to
 * storage/private on the disk Postgres lives on, so a file nobody checked, or
 * a loop of submissions, can fill that disk and take the database down.
 * The job form used to have no size or type check at all.
 */

import { sharedLimit } from "@/lib/rate-limit-shared";

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

const ALLOWED_TYPES = {
  resumes: new Set([
    "application/pdf",
    "application/msword",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ]),
  photos: new Set(["image/jpeg", "image/png", "image/webp"]),
};

/** Why an upload is refused, or null. Check every file before writing any, so a refused photo cannot orphan a resume on disk. */
export function uploadProblem(file: File, kind: keyof typeof ALLOWED_TYPES): string | null {
  if (file.size > MAX_UPLOAD_BYTES) return "File is larger than 5MB";
  if (!ALLOWED_TYPES[kind].has(file.type)) {
    return kind === "resumes" ? "Resume must be a PDF or Word document" : "Photo must be a JPG, PNG or WebP image";
  }
  return null;
}

/** Five submissions an hour per address, across both forms and every Next.js process. A real applicant sends one. */
export const tooManyApplications = sharedLimit("application", 5, 60 * 60_000);
