import { z } from "zod";
import { prisma } from "../../lib/prisma";
import { AppError } from "../../middleware/error.middleware";

const profileInput = z.object({
  phone: z.string().trim().min(7, "Enter a valid phone number.").max(20),
  parentName: z.string().trim().max(120).default(""),
  curriculum: z.enum(["IB", "IGCSE"], { message: "Choose IB or IGCSE." }),
  grade: z.string().trim().min(1, "Choose your grade or year.").max(60),
  // `YYYY-MM-DD` or blank; the shape only. Whether the date exists, and whether
  // it is plausible, is `parseBirthDate`'s job below — a regex cannot tell that
  // 2026-02-30 is not a day.
  dateOfBirth: z
    .string()
    .trim()
    .regex(/^(\d{4}-\d{2}-\d{2})?$/, "Enter your date of birth as a date, or leave it blank.")
    .default(""),
  school: z.string().trim().max(160).default(""),
  subjects: z.array(z.string().trim().min(1).max(80)).min(1, "Add at least one subject you need help with.").max(15),
  city: z.string().trim().min(2, "Enter your city.").max(80),
  learningModes: z.array(z.enum(["online", "home", "hybrid"])).min(1, "Pick at least one learning mode."),
  goals: z.string().trim().max(2000).default(""),
});

export type StudentProfileView = {
  profile: (z.infer<typeof profileInput> & { status: string }) | null;
};

/**
 * `YYYY-MM-DD` -> UTC midnight, `null` for blank, `"invalid"` for a date that
 * cannot be one.
 *
 * UTC midnight because the column is `@db.Date`: storing the local midnight of
 * a browser in Mumbai would write the previous day, and the day is what decides
 * whether an account is a minor.
 *
 * The three rejections each stop a typo from granting something. A rolled-over
 * date ("2026-02-30" becomes 2 March) would silently store a day nobody chose.
 * A future date would make an age negative. A year before 1900 is a slipped
 * digit, and the direction it slips in is the one that turns a child into an
 * adult. `minorConsentGate` is only ever as honest as this column, so a value
 * we cannot trust is refused here rather than stored and relied on later.
 */
function parseBirthDate(value: string): Date | null | "invalid" {
  if (!value) return null;
  const at = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(at.getTime())) return "invalid";
  if (at.toISOString().slice(0, 10) !== value) return "invalid";
  if (at.getTime() > Date.now()) return "invalid";
  if (at.getUTCFullYear() < 1900) return "invalid";
  return at;
}

export async function getMyStudentProfile(userId: string): Promise<StudentProfileView> {
  const row = await prisma.studentProfile.findUnique({ where: { userId } });
  if (!row) return { profile: null };
  return {
    profile: {
      phone: row.phone,
      parentName: row.parentName ?? "",
      curriculum: row.curriculum === "IGCSE" ? "IGCSE" : "IB",
      grade: row.grade,
      // Back out as the date part only, which is what the `<input type="date">`
      // on the profile form reads and writes.
      dateOfBirth: row.dateOfBirth ? row.dateOfBirth.toISOString().slice(0, 10) : "",
      school: row.school ?? "",
      subjects: row.subjects,
      city: row.city,
      learningModes: row.learningModes.filter((m): m is "online" | "home" | "hybrid" => ["online", "home", "hybrid"].includes(m)),
      goals: row.goals ?? "",
      status: row.status,
    },
  };
}

export async function upsertMyStudentProfile(userId: string, body: unknown): Promise<StudentProfileView> {
  const parsed = profileInput.safeParse(body);
  if (!parsed.success) {
    throw new AppError(400, "INVALID_PROFILE", parsed.error.issues[0]?.message ?? "Please check the profile fields.");
  }

  const user = await prisma.user.findFirst({ where: { id: userId, deletedAt: null }, select: { accountType: true } });
  if (!user) throw new AppError(404, "USER_NOT_FOUND", "Account not found.");
  if (user.accountType !== "student") {
    throw new AppError(403, "NOT_A_STUDENT", "Only student accounts can create a student profile.");
  }

  const dateOfBirth = parseBirthDate(parsed.data.dateOfBirth);
  if (dateOfBirth === "invalid") {
    throw new AppError(400, "INVALID_PROFILE", "That date of birth is not a date we can use. Check the day and year.");
  }

  const subjects = [...new Set(parsed.data.subjects)];
  const data = {
    ...parsed.data,
    subjects,
    dateOfBirth,
    parentName: parsed.data.parentName || null,
    school: parsed.data.school || null,
    goals: parsed.data.goals || null,
  };

  // Mirror subjects on the User so other dashboard views can use them.
  await prisma.$transaction([
    prisma.user.update({ where: { id: userId }, data: { subjects } }),
    prisma.studentProfile.upsert({ where: { userId }, create: { ...data, userId }, update: data }),
  ]);

  return getMyStudentProfile(userId);
}
