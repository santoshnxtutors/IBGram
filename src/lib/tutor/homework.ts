/**
 * Homework as a tracked object — the rules its writers and readers share
 * (teacherplan T3 "homework with a due date and attachments" and "Homework
 * review"; studentplan S2 "due date, attachments, Mark done; overdue carries
 * an orange spine").
 *
 * Pure: no Prisma, no directive. The upload route, the tutor's and the
 * student's actions, and the file picker in the browser all import it, so the
 * file a picker refuses is exactly the file the server refuses.
 *
 * `LessonNote.homework` stays the words — what was said in the lesson, what
 * the doubt lines are matched against, what an operations correction edits.
 * A `Homework` row is what makes those words trackable: a deadline, files,
 * and one submission per student with the tutor's mark on it.
 */

/** One stored file, as `Homework.attachments` and `HomeworkSubmission.attachments` hold it. */
export type HomeworkFile = { url: string; name: string; mime: string; size: number };

/** Tracked homework as the student's Classes page reads it. */
export type MyHomework = {
  id: string;
  /** The `TeachingSession` it was set in — `StudentClass.id`. */
  sessionId: string;
  /** Null is "no deadline", a choice the tutor made, and never overdue. */
  dueAt: Date | null;
  files: HomeworkFile[];
  submission: {
    body: string | null;
    files: HomeworkFile[];
    submittedAt: Date;
    mark: string | null;
    feedback: string | null;
    /** Null until marked, and null again once the student hands in a new version. */
    reviewedAt: Date | null;
  } | null;
};

export const HOMEWORK_FILES_MAX = 5;
export const HOMEWORK_FILE_MAX_BYTES = 20 * 1024 * 1024;

/**
 * An allow-list, not the chat's block-list. Homework is a worksheet, a photo
 * of a worked answer or a document, and every one of those is on this list;
 * a block-list is one forgotten extension away from a page the browser runs
 * on our own origin.
 */
const ALLOWED = /\.(pdf|jpe?g|png|webp|gif|heic|heif|docx?|pptx?|xlsx?|txt|csv)$/i;

/** The same list, for the `accept` attribute of a file input. */
export const HOMEWORK_FILE_ACCEPT =
  ".pdf,.jpg,.jpeg,.png,.webp,.gif,.heic,.heif,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.txt,.csv";

/** Why a picked file cannot be attached, in a sentence — or null when it can. */
export function fileProblem(file: { name: string; size: number }): string | null {
  if (!ALLOWED.test(file.name)) {
    return `"${file.name}" is not a type homework takes. Attach a PDF, a photo, or a Word, PowerPoint or Excel file.`;
  }
  if (file.size <= 0) return `"${file.name}" is empty.`;
  if (file.size > HOMEWORK_FILE_MAX_BYTES) {
    return `"${file.name}" is over 20 MB. A photo of each page is usually much smaller.`;
  }
  return null;
}

/**
 * Where a file is stored, by whose it is. Ids reach these only from the
 * database, never straight from a form.
 */
export const homeworkFolder = {
  set: (sessionId: string) => `homework/set/${sessionId}`,
  handedIn: (homeworkId: string, studentId: string) => `homework/in/${homeworkId}/${studentId}`,
};

/**
 * Did `storeUpload` put this file where this homework keeps its files?
 *
 * A disk file must be in the homework's own folder, so a student cannot hand
 * in another student's upload by editing the hidden field. A Cloudinary file
 * is held to our account rather than the folder: depending on the account's
 * folder mode Cloudinary may leave the folder out of the URL, and a check on
 * it would refuse every upload in production. Either way, nothing outside our
 * own storage — and no `javascript:` — can be saved as a file.
 */
function storedIn(url: string, folder: string, cloudName: string | undefined): boolean {
  const local = `/api/media/${folder}/`;
  if (url.startsWith(local)) return /^[A-Za-z0-9._-]+$/.test(url.slice(local.length));
  if (!cloudName) return false;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") return false;
    // The shared host carries the account as the first segment; a private CDN carries it in the host.
    if (parsed.hostname === "res.cloudinary.com") return parsed.pathname.startsWith(`/${cloudName}/`);
    return parsed.hostname === `${cloudName}-res.cloudinary.com`;
  } catch {
    return false;
  }
}

/**
 * Stored attachments, read back for display.
 *
 * Lenient where `parseFiles` is strict: a malformed entry is dropped rather
 * than failing the whole list, and only a link our own pages would serve
 * survives, so a hand-edited row can never render `javascript:` as a link.
 */
export function readFiles(value: unknown): HomeworkFile[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry): HomeworkFile[] => {
    if (!entry || typeof entry !== "object") return [];
    const { url, name, mime, size } = entry as Record<string, unknown>;
    if (typeof url !== "string" || !(url.startsWith("/api/media/") || url.startsWith("https://"))) return [];
    if (typeof name !== "string" || !name.trim()) return [];
    if (typeof size !== "number" || !Number.isFinite(size) || size < 0) return [];
    return [{ url, name: name.slice(0, 200), mime: typeof mime === "string" ? mime : "", size }];
  });
}

/**
 * A form's attachment list, checked before it is written.
 *
 * The list arrives as JSON in a hidden field, so every entry is a claim: each
 * must have been stored by the upload route, for this homework. Server-only
 * in practice — the browser has no Cloudinary account name to check against.
 */
export function parseFiles(
  raw: string,
  folder: string,
  cloudName: string | undefined = process.env.CLOUDINARY_CLOUD_NAME?.trim() || undefined,
): { files: HomeworkFile[] } | { error: string } {
  const unreadable = { error: "The attached files could not be read. Remove them and attach them again." };
  let value: unknown;
  try {
    value = JSON.parse(raw.trim() || "[]");
  } catch {
    return unreadable;
  }
  if (!Array.isArray(value)) return unreadable;
  if (value.length > HOMEWORK_FILES_MAX) return { error: `Attach at most ${HOMEWORK_FILES_MAX} files.` };

  const files = readFiles(value);
  if (files.length !== value.length || files.some((file) => !storedIn(file.url, folder, cloudName))) {
    return { error: "One of the files was not uploaded for this homework. Remove it and attach it again." };
  }
  return { files };
}
