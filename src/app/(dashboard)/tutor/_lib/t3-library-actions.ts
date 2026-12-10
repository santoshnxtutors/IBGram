"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { prisma } from "@/lib/db";
import { type LessonTemplate, validateTemplate } from "@/lib/tutor/templates";
import {
  type TutorResource,
  isResourceKind,
  resourceLinkKey,
  safeResourceUrl,
  validateResource,
} from "@/lib/tutor/resources";
import { withinLimit } from "@/lib/tutor/subscription";

import { countResources, countTemplates, loadEntitlement } from "./subscription-data";
import { MIGRATION_PENDING, isNotMigrated, tutorScope } from "./t3-data";
import {
  type AttachTargets,
  loadAttachTargets,
  loadSessionResources,
  loadTemplatesForClass,
} from "./t3-library-data";

/**
 * Writes for the tutor's own library — teacherplan.md §7 Phase T3.
 *
 * `"use server"` means this file may export **async functions and nothing
 * else** — no types, no constants. The shared types live in
 * `t3-library-data.ts`.
 *
 * ## Every action re-reads who is calling
 *
 * A `"use server"` module is a public POST endpoint; its arguments are
 * whatever the caller sent. No action here takes a `tutorId`, because a tutor
 * id from the client is not evidence of anything. `tutorScope()` resolves it
 * from the session on every call, and every `where` carries it — so a template
 * belonging to another tutor is **not found**, rather than found and refused.
 *
 * ## Why zod messages are written out in full
 *
 * The bundled zod reports "Invalid input" for any rule without an explicit
 * message, for every field, which is useless to the person reading the form.
 * Every rule below carries its own sentence.
 *
 * ## The free plan's limits apply to CREATING, and to nothing else
 *
 * Free keeps 3 lesson plans and 20 resources. That ceiling is checked in
 * `saveTemplateAction` and `saveResourceAction` on the **create** branch only.
 *
 * A tutor who lapses, cancels, or is simply over the limit because they were
 * once on Pro keeps every row they have: readable, editable, attachable,
 * retirable. Nothing is deleted, nothing is hidden, and fixing a typo in work
 * they already own is never refused. The only thing the ceiling stops is the
 * *next* one. Billing must never be able to reach into a tutor's own saved
 * work — see `src/lib/tutor/__tests__/gates.test.ts`, which fails if the
 * check ever moves above the edit branch.
 *
 * ## Two reads live here too
 *
 * `attachTargetsAction` and `classLibraryAction` return data rather than
 * change it. The pickers that need them are client components opened on
 * demand, and a server action is the only door a client component has to a
 * `server-only` loader. Each adds the session check and nothing else: the
 * loaders in `t3-library-data.ts` already scope every row to the tutor.
 */

type Result = { ok: true; message: string } | { ok: false; error: string };

const NOT_SWITCHED_ON =
  "The library is not switched on in this environment yet — database/migrations/teacher/004-lesson-templates-and-resources.sql has not been applied.";

function describe(caught: unknown): string {
  if (isNotMigrated(caught)) return NOT_SWITCHED_ON;
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

function refresh(): void {
  for (const path of ["/tutor/library", "/tutor/notes", "/tutor/students"]) revalidatePath(path);
}

const idSchema = z.string({ message: "Which record?" }).trim().min(1, "Which record?");

const templateSchema = z.object({
  id: z.string({ message: "Which plan?" }).trim().optional(),
  name: z
    .string({ message: "Give the plan a name you will recognise in a hurry." })
    .trim()
    .min(1, "Give the plan a name you will recognise in a hurry.")
    .max(80, "Keep the name under 80 characters."),
  subject: z.string({ message: "Which subject?" }).trim().max(80, "Keep the subject under 80 characters.").optional(),
  topics: z
    .string({ message: "Write what the lesson covers. That is the part you reuse." })
    .trim()
    .min(1, "Write what the lesson covers. That is the part you reuse.")
    .max(4000, "Keep what it covers under 4000 characters."),
  homework: z.string({ message: "What is the homework?" }).trim().max(4000, "Keep the homework under 4000 characters.").optional(),
  notes: z.string({ message: "What are your notes?" }).trim().max(4000, "Keep your notes under 4000 characters.").optional(),
  durationMinutes: z
    .string({ message: "How long is it built for?" })
    .trim()
    .optional()
    .transform((value) => (value ? Number(value) : null))
    .refine(
      (value) => value === null || (Number.isInteger(value) && value >= 5 && value <= 480),
      "Length should be a whole number of minutes between 5 and 480.",
    ),
});

/** Save a new plan, or update one the tutor owns. */
export async function saveTemplateAction(form: FormData): Promise<Result> {
  const scope = await tutorScope();
  if (!scope) return { ok: false, error: "Sign in as a tutor to save a plan." };

  const parsed = templateSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues.map((issue) => issue.message).join(" ") };
  }
  const input = parsed.data;

  // The same rules the client applied, applied again here. A client-side
  // check is a convenience; this is the one that holds.
  const problems = validateTemplate({
    name: input.name,
    topics: input.topics,
    homework: input.homework ?? null,
    notes: input.notes ?? null,
    durationMinutes: input.durationMinutes,
  });
  if (problems.length > 0) return { ok: false, error: problems.join(" ") };

  const data = {
    name: input.name,
    subject: input.subject || null,
    topics: input.topics,
    homework: input.homework || null,
    notes: input.notes || null,
    durationMinutes: input.durationMinutes,
  };

  try {
    if (input.id) {
      /**
       * `updateMany` with the tutor in the `where`, not `update` by id.
       *
       * `update` throws P2025 when the row does not match, and that distinction
       * — "no such plan" versus "not your plan" — is exactly what a caller
       * probing ids wants. `updateMany` returns a count, so both answers look
       * identical from outside.
       */
      const { count } = await prisma.lessonTemplate.updateMany({
        where: { id: input.id, tutorId: scope.tutorId },
        data,
      });
      if (count === 0) return { ok: false, error: "That plan is not in your library." };
      refresh();
      return { ok: true, message: `"${input.name}" saved.` };
    }

    /**
     * Everything below here is the CREATE branch — the edit above returns in
     * both of its cases, so a tutor fixing a typo never reaches the ceiling.
     *
     * `countTemplates` counts active rows only, so a tutor who retires a plan
     * has made room for another — which is what a limit on a library ought to
     * mean.
     *
     * The message comes from `withinLimit`, which names the number and the
     * price. "Limit reached" tells somebody they are stuck without telling them
     * what would unstick them.
     */
    const room = withinLimit(await loadEntitlement(scope), "templates", await countTemplates(scope));
    if (!room.allowed) return { ok: false, error: room.message };

    await prisma.lessonTemplate.create({ data: { ...data, tutorId: scope.tutorId } });
    refresh();
    return { ok: true, message: `"${input.name}" saved to your plans.` };
  } catch (caught) {
    // The unique is (tutorId, name) — the database refuses a duplicate rather
    // than the form, so two tabs cannot both create "Projectiles intro".
    if ((caught as { code?: string })?.code === "P2002") {
      return { ok: false, error: `You already have a plan called "${input.name}". Rename one of them.` };
    }
    return { ok: false, error: describe(caught) };
  }
}

/**
 * Retire a plan.
 *
 * Deactivated, never deleted — the same rule as a retired availability slot.
 * Deleting it would orphan the lesson notes that record having taught from it.
 */
export async function retireTemplateAction(form: FormData): Promise<Result> {
  const scope = await tutorScope();
  if (!scope) return { ok: false, error: "Sign in as a tutor." };

  const id = idSchema.safeParse(form.get("id"));
  if (!id.success) return { ok: false, error: "Which plan?" };

  try {
    const { count } = await prisma.lessonTemplate.updateMany({
      where: { id: id.data, tutorId: scope.tutorId },
      data: { isActive: false },
    });
    if (count === 0) return { ok: false, error: "That plan is not in your library." };
    refresh();
    return { ok: true, message: "Plan retired. It is out of the picker but your past notes still reference it." };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * Record that a plan was taught from.
 *
 * Drives the picker's order — what a tutor actually teaches, first. The
 * increment is unconditional because a tutor applying a plan and then deleting
 * the text still reached for it, which is the signal the ordering wants.
 */
export async function noteTemplateUsedAction(form: FormData): Promise<Result> {
  const scope = await tutorScope();
  if (!scope) return { ok: false, error: "Sign in as a tutor." };

  const id = idSchema.safeParse(form.get("id"));
  if (!id.success) return { ok: false, error: "Which plan?" };

  try {
    await prisma.lessonTemplate.updateMany({
      where: { id: id.data, tutorId: scope.tutorId },
      data: { usageCount: { increment: 1 }, lastUsedAt: new Date() },
    });
    // Silent on a miss: this is bookkeeping fired alongside a real action, and
    // failing the tutor's save because the counter did not move would be
    // letting the least important write decide the outcome.
    return { ok: true, message: "" };
  } catch (caught) {
    if (isNotMigrated(caught)) return { ok: true, message: "" };
    return { ok: false, error: describe(caught) };
  }
}

const resourceSchema = z.object({
  id: z.string({ message: "Which resource?" }).trim().optional(),
  title: z
    .string({ message: "Give it a title you will recognise later." })
    .trim()
    .min(1, "Give it a title you will recognise later.")
    .max(140, "Keep the title under 140 characters."),
  description: z
    .string({ message: "What is it?" })
    .trim()
    .max(1000, "Keep the description under 1000 characters.")
    .optional(),
  kind: z.string({ message: "Choose whether this is a file or a link." }).trim(),
  assetId: z.string({ message: "Which file?" }).trim().optional(),
  url: z.string({ message: "Paste the link." }).trim().optional(),
  subject: z.string({ message: "Which subject?" }).trim().max(80, "Keep the subject under 80 characters.").optional(),
});

/** Add a file or a link to the tutor's own library. */
export async function saveResourceAction(form: FormData): Promise<Result> {
  const scope = await tutorScope();
  if (!scope) return { ok: false, error: "Sign in as a tutor to save a resource." };

  const parsed = resourceSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues.map((issue) => issue.message).join(" ") };
  }
  const input = parsed.data;

  if (!isResourceKind(input.kind)) return { ok: false, error: "Choose whether this is a file or a link." };

  const problems = validateResource({
    title: input.title,
    description: input.description ?? null,
    kind: input.kind,
    assetId: input.assetId ?? null,
    url: input.url ?? null,
    subject: input.subject ?? null,
  });
  if (problems.length > 0) return { ok: false, error: problems.join(" ") };

  /**
   * Normalised through the allow-list before it is stored, not only before it
   * is rendered. Storing the raw string and sanitising on the way out means
   * every future reader has to remember to; storing only safe values means a
   * reader that forgets is still safe.
   */
  const url = input.kind === "link" ? safeResourceUrl(input.url) : null;
  if (input.kind === "link" && !url) {
    return { ok: false, error: "That link does not look like a web address starting http:// or https://." };
  }

  const assetId = input.kind === "file" ? (input.assetId ?? null) : null;

  try {
    // The id arrives from the form, so it proves nothing: the file must be one
    // this tutor uploaded, or one staff attached to their profile. Otherwise a
    // tutor could put any asset on the platform in front of their students.
    if (assetId) {
      const owned = await prisma.asset.findFirst({
        where: {
          id: assetId,
          OR: [{ createdById: scope.userId }, { tutorAssets: { some: { tutorId: scope.tutorId } } }],
        },
        select: { id: true },
      });
      if (!owned) return { ok: false, error: "That file is not one of yours. Upload it with the file button." };
    }
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }

  const data = {
    title: input.title,
    description: input.description || null,
    kind: input.kind,
    assetId,
    url,
    subject: input.subject || null,
  };

  try {
    if (input.id) {
      const { count } = await prisma.tutorResource.updateMany({
        where: { id: input.id, tutorId: scope.tutorId },
        data,
      });
      if (count === 0) return { ok: false, error: "That resource is not in your library." };
      refresh();
      // As above: an edit to the tutor's own row is never behind the plan.
      return { ok: true, message: `"${input.title}" saved.` };
    }

    // Same shape as the plans above, for the same reason: create only, and
    // the ceiling stops the next one rather than touching any row the tutor
    // already has.
    const room = withinLimit(await loadEntitlement(scope), "resources", await countResources(scope));
    if (!room.allowed) return { ok: false, error: room.message };

    await prisma.tutorResource.create({ data: { ...data, tutorId: scope.tutorId } });
    refresh();
    return { ok: true, message: `"${input.title}" added to your library.` };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/** Retire a resource. Its attachments go with it; the past notes do not. */
export async function retireResourceAction(form: FormData): Promise<Result> {
  const scope = await tutorScope();
  if (!scope) return { ok: false, error: "Sign in as a tutor." };

  const id = idSchema.safeParse(form.get("id"));
  if (!id.success) return { ok: false, error: "Which resource?" };

  try {
    const { count } = await prisma.tutorResource.updateMany({
      where: { id: id.data, tutorId: scope.tutorId },
      data: { isActive: false },
    });
    if (count === 0) return { ok: false, error: "That resource is not in your library." };
    refresh();
    return { ok: true, message: "Removed from your library." };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * Attach a resource to one class, or to one student.
 *
 * Both sides are scoped: the resource must be the tutor's, AND the class must
 * be on their calendar. Checking only the resource would let a tutor staple
 * their own worksheet onto somebody else's lesson.
 */
export async function attachResourceAction(form: FormData): Promise<Result> {
  const scope = await tutorScope();
  if (!scope) return { ok: false, error: "Sign in as a tutor." };

  const resourceId = idSchema.safeParse(form.get("resourceId"));
  if (!resourceId.success) return { ok: false, error: "Which resource?" };

  const sessionId = (form.get("sessionId") as string | null)?.trim() || null;
  const studentId = (form.get("studentId") as string | null)?.trim() || null;

  if (Boolean(sessionId) === Boolean(studentId)) {
    return { ok: false, error: "Attach it to a class or to a student — one or the other." };
  }

  try {
    const owned = await prisma.tutorResource.findFirst({
      where: { id: resourceId.data, tutorId: scope.tutorId, isActive: true },
      select: { id: true, title: true },
    });
    if (!owned) return { ok: false, error: "That resource is not in your library." };

    if (sessionId) {
      const session = await prisma.teachingSession.findFirst({
        where: { id: sessionId, tutorId: scope.tutorId },
        select: { id: true },
      });
      if (!session) return { ok: false, error: "That class is not on your calendar." };
    } else if (studentId) {
      // The tutor must actually teach this student. Without it, any user id
      // could be attached to, which is a way to probe which ids exist.
      const taught = await prisma.teachingSession.findFirst({
        where: { tutorId: scope.tutorId, studentId },
        select: { id: true },
      });
      if (!taught) return { ok: false, error: "That student is not one of yours." };
    }

    const target = sessionId
      ? ({ kind: "session", sessionId } as const)
      : ({ kind: "student", studentId: studentId! } as const);

    /**
     * `upsert` on the collapsed key, so a double tap is one row.
     *
     * The guard is the database constraint, not an if-then-insert: two
     * concurrent submits both pass an `if`, and only one passes a UNIQUE
     * evaluated under the row lock.
     */
    await prisma.resourceLink.upsert({
      where: { key: resourceLinkKey(resourceId.data, target) },
      create: {
        resourceId: resourceId.data,
        sessionId,
        studentId,
        key: resourceLinkKey(resourceId.data, target),
        createdById: scope.userId,
      },
      update: {},
    });

    refresh();
    return { ok: true, message: `"${owned.title}" attached.` };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/** Take a resource back off a class or a student. The resource itself stays. */
export async function detachResourceAction(form: FormData): Promise<Result> {
  const scope = await tutorScope();
  if (!scope) return { ok: false, error: "Sign in as a tutor." };

  const resourceId = idSchema.safeParse(form.get("resourceId"));
  if (!resourceId.success) return { ok: false, error: "Which resource?" };

  const sessionId = (form.get("sessionId") as string | null)?.trim() || null;
  const studentId = (form.get("studentId") as string | null)?.trim() || null;
  if (Boolean(sessionId) === Boolean(studentId)) {
    return { ok: false, error: "Detach it from a class or from a student — one or the other." };
  }

  const target = sessionId
    ? ({ kind: "session", sessionId } as const)
    : ({ kind: "student", studentId: studentId! } as const);

  try {
    // Scoped through the resource's owner, so a link id alone is not enough.
    const { count } = await prisma.resourceLink.deleteMany({
      where: {
        key: resourceLinkKey(resourceId.data, target),
        resource: { tutorId: scope.tutorId },
      },
    });
    if (count === 0) return { ok: false, error: "That was not attached." };
    refresh();
    return { ok: true, message: "Detached." };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * What a resource can be attached to, for the picker on a library row.
 *
 * Asked for when the tutor opens the picker rather than with the page: most
 * visits to the library attach nothing, and the roster is not a cheap read.
 */
export async function attachTargetsAction(): Promise<
  { ok: true; targets: AttachTargets } | { ok: false; error: string }
> {
  const scope = await tutorScope();
  if (!scope) return { ok: false, error: "Sign in as a tutor." };

  try {
    const targets = await loadAttachTargets(scope, new Date());
    if (targets === MIGRATION_PENDING) {
      return { ok: false, error: "Your classes are not switched on in this environment yet, so there is nothing to attach to." };
    }
    return { ok: true, targets };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * The library as it bears on one class — the plans worth offering for it, and
 * what is already attached to it — for that class's note form.
 *
 * The subject is read off the class row, not taken from the caller. It decides
 * which plans lead the list, and the row is the one place it cannot be stale.
 */
export async function classLibraryAction(sessionId: string): Promise<
  { ok: true; templates: LessonTemplate[]; resources: TutorResource[] } | { ok: false; error: string }
> {
  const scope = await tutorScope();
  if (!scope) return { ok: false, error: "Sign in as a tutor." };

  const id = idSchema.safeParse(sessionId);
  if (!id.success) return { ok: false, error: "Which class?" };

  try {
    const session = await prisma.teachingSession.findFirst({
      where: { id: id.data, tutorId: scope.tutorId },
      select: { subject: true },
    });
    if (!session) return { ok: false, error: "That class is not on your calendar." };

    const [templates, resources] = await Promise.all([
      loadTemplatesForClass(scope, session.subject),
      loadSessionResources(scope, id.data),
    ]);
    if (templates === MIGRATION_PENDING || resources === MIGRATION_PENDING) {
      return { ok: false, error: NOT_SWITCHED_ON };
    }
    return { ok: true, templates, resources };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}
