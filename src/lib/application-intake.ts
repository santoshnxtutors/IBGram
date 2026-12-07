/**
 * The two anonymous application forms, /api/tutor-applications and
 * /api/jobs/<slug>/applications, share these rules. Both write uploads to
 * storage/private on the disk Postgres lives on, so a file nobody checked, or
 * a loop of submissions, can fill that disk and take the database down.
 * The job form used to have no size or type check at all.
 */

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

// ponytail: in-memory per-IP limit shared by both forms, fine for the single PM2 instance; move to Redis if the app is scaled out.
const attempts = new Map<string, { count: number; resetAt: number }>();

/** Five submissions an hour per address, across both forms. A real applicant sends one. */
export function tooManyApplications(ip: string): boolean {
  const now = Date.now();
  const entry = attempts.get(ip);
  if (!entry || entry.resetAt < now) {
    if (attempts.size > 5000) attempts.clear();
    attempts.set(ip, { count: 1, resetAt: now + 60 * 60_000 });
    return false;
  }
  return ++entry.count > 5;
}
