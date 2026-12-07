/**
 * A tutor account you can sign in with, and a week of classes to look at.
 *
 *   npx tsx --env-file=.env scripts/dev-sandbox-tutor.ts            # dry run - print the plan, touch nothing
 *   npx tsx --env-file=.env scripts/dev-sandbox-tutor.ts --write    # apply it
 *   npx tsx --env-file=.env scripts/dev-sandbox-tutor.ts --remove   # delete everything it made
 *
 * ## Why this script exists at all
 *
 * The teacher dashboard is almost entirely driven by `TeachingSession` rows,
 * and there are none - so every screen renders its empty state and none of the
 * work is visible. Signing in is also not optional: `(dashboard)/layout.tsx`
 * redirects to `/login` without a session, so there is no way to "just look at
 * the page".
 *
 * ## Why it is dry-run by default
 *
 * `DATABASE_URL` points at **production**. Everything below is additive and
 * clearly labelled, and `--remove` takes it all back out, but the decision to
 * write to the live database is the owner's, not this script's. So it prints
 * the plan and stops unless you pass `--write`.
 *
 * ## What keeps this off the public site
 *
 * The tutor is created with `status: "paused"`, which is the existing
 * "hidden from search and from new requests" state, and `approved: false`. A
 * paused tutor is not in the sitemap, not in find-a-tutor, and has no public
 * page. The `.local` email domain cannot receive mail, so nothing is ever sent
 * to it.
 */
import { PrismaClient } from "@prisma/client";
import { hashPassword } from "@ibgram/authentication";

const prisma = new PrismaClient();

const WRITE = process.argv.includes("--write");
const REMOVE = process.argv.includes("--remove");

/** From .env or --password=, never from source: the repository is public. */
const PASSWORD =
  process.argv.find((a) => a.startsWith("--password="))?.slice(11) ?? process.env.SANDBOX_TUTOR_PASSWORD ?? "";

if (!PASSWORD && !REMOVE) {
  console.error("Set SANDBOX_TUTOR_PASSWORD in .env (or pass --password=...). It is not kept in the repo, which is public.");
  process.exit(1);
}

const TUTOR_EMAIL = "sandbox.tutor@ibgram.local";
const TUTOR_SLUG = "sandbox-tutor-not-published";
const STUDENTS = [
  { email: "sandbox.aarav@ibgram.local", first: "Aarav", last: "Mehta", subject: "Physics HL" },
  { email: "sandbox.diya@ibgram.local", first: "Diya", last: "Sharma", subject: "Chemistry SL" },
  { email: "sandbox.kabir@ibgram.local", first: "Kabir", last: "Rao", subject: "IGCSE Maths" },
];

/** Every row this script creates carries one of these, so `--remove` is exact. */
const SANDBOX_EMAILS = [TUTOR_EMAIL, ...STUDENTS.map((s) => s.email)];

/**
 * The classes, relative to now.
 *
 * Shaped to exercise the whole today-column state machine in one screen rather
 * than to look plausible: a finished class whose note is written, a finished
 * one whose note is not, a class inside the T-10m join window, and a group
 * class later. If all four are not present the column's most interesting
 * branches never render.
 */
function plannedSessions(now: Date) {
  const at = (minutes: number) => new Date(now.getTime() + minutes * 60_000);
  return [
    { label: "earlier today, note written", studentIndex: 0, startsIn: -330, duration: 60, status: "completed", note: true },
    { label: "earlier today, note still to write", studentIndex: 1, startsIn: -150, duration: 60, status: "completed", note: false },
    { label: "inside the join window", studentIndex: 0, startsIn: 8, duration: 60, status: "scheduled", note: false },
    { label: "later today", studentIndex: 2, startsIn: 240, duration: 90, status: "scheduled", note: false },
    { label: "tomorrow", studentIndex: 1, startsIn: 60 * 26, duration: 60, status: "scheduled", note: false },
    { label: "later this week", studentIndex: 2, startsIn: 60 * 72, duration: 60, status: "scheduled", note: false },
    { label: "last week, completed", studentIndex: 0, startsIn: -60 * 24 * 6, duration: 60, status: "completed", note: true },
    { label: "last week, completed", studentIndex: 1, startsIn: -60 * 24 * 5, duration: 60, status: "completed", note: true },
  ].map((s) => ({ ...s, scheduledAt: at(s.startsIn) }));
}

async function remove() {
  const users = await prisma.user.findMany({
    where: { email: { in: SANDBOX_EMAILS } },
    select: { id: true, email: true, tutorProfile: { select: { id: true } } },
  });
  if (users.length === 0) {
    console.log("Nothing to remove - no sandbox accounts found.");
    return;
  }

  const tutorIds = users.flatMap((u) => (u.tutorProfile ? [u.tutorProfile.id] : []));
  if (tutorIds.length > 0) {
    // Sessions cascade their notes and attendance; the tutor row cascades with
    // the user. Deleting sessions explicitly keeps the count honest in the log.
    const { count } = await prisma.teachingSession.deleteMany({ where: { tutorId: { in: tutorIds } } });
    console.log(`Deleted ${count} teaching session(s).`);
  }
  const { count } = await prisma.user.deleteMany({ where: { email: { in: SANDBOX_EMAILS } } });
  console.log(`Deleted ${count} sandbox account(s): ${users.map((u) => u.email).join(", ")}`);
}

async function main() {
  if (REMOVE) {
    if (!WRITE) {
      console.log("Dry run. This would delete the sandbox tutor, the three sandbox students and their classes.");
      console.log("Re-run with --remove --write to actually delete them.\n");
      return;
    }
    await remove();
    return;
  }

  const now = new Date();
  const sessions = plannedSessions(now);

  if (!WRITE) {
    console.log("DRY RUN - nothing has been written.\n");
    console.log("It would create (or update, if they already exist):\n");
    console.log(`  1 tutor account   ${TUTOR_EMAIL}  password: ${PASSWORD}`);
    console.log(`                    Tutor row slug "${TUTOR_SLUG}", status "paused" (hidden from the public site)`);
    console.log(`  3 student accounts ${STUDENTS.map((s) => s.email).join(", ")}`);
    console.log(`  ${sessions.length} teaching sessions:\n`);
    for (const s of sessions) {
      console.log(
        `      ${s.scheduledAt.toISOString().slice(0, 16).replace("T", " ")}  ` +
          `${STUDENTS[s.studentIndex]!.first.padEnd(6)} ${STUDENTS[s.studentIndex]!.subject.padEnd(14)} ` +
          `${String(s.duration).padStart(3)}m  ${s.status.padEnd(9)} ${s.note ? "+ lesson note" : ""}  (${s.label})`,
      );
    }
    console.log("\nIt writes to the database in DATABASE_URL, which is PRODUCTION.");
    console.log("Everything is additive and `--remove --write` takes it back out.\n");
    console.log("Re-run with --write to apply.\n");
    return;
  }

  const passwordHash = await hashPassword(PASSWORD);

  const tutorUser = await prisma.user.upsert({
    where: { email: TUTOR_EMAIL },
    update: { passwordHash, status: "active" },
    create: {
      email: TUTOR_EMAIL,
      username: "sandbox-tutor",
      passwordHash,
      firstName: "Sandbox",
      lastName: "Tutor",
      status: "active",
      accountType: "tutor",
      headline: "IB Physics and Chemistry",
    },
  });

  const tutor = await prisma.tutor.upsert({
    where: { slug: TUTOR_SLUG },
    update: { userId: tutorUser.id },
    create: {
      slug: TUTOR_SLUG,
      userId: tutorUser.id,
      displayName: "Sandbox Tutor",
      email: TUTOR_EMAIL,
      headline: "IB Physics and Chemistry",
      // Paused, not active: hidden from search, from find-a-tutor and from the
      // sitemap, which is what keeps a test account off the live site.
      status: "paused",
      approved: false,
      verified: false,
      experienceYears: 8,
      hourlyRate: 2500,
      currency: "INR",
    },
  });

  const studentUsers = [];
  for (const s of STUDENTS) {
    studentUsers.push(
      await prisma.user.upsert({
        where: { email: s.email },
        update: { status: "active" },
        create: {
          email: s.email,
          username: s.email.split("@")[0]!,
          passwordHash,
          firstName: s.first,
          lastName: s.last,
          status: "active",
          accountType: "student",
        },
      }),
    );
  }

  // Replaced rather than added to, so re-running does not pile up a hundred
  // classes on the same day.
  await prisma.teachingSession.deleteMany({ where: { tutorId: tutor.id } });

  let created = 0;
  for (const s of sessions) {
    const student = studentUsers[s.studentIndex]!;
    const ended = s.status === "completed" ? new Date(s.scheduledAt.getTime() + s.duration * 60_000) : null;

    const session = await prisma.teachingSession.create({
      data: {
        tutorId: tutor.id,
        studentId: student.id,
        subject: STUDENTS[s.studentIndex]!.subject,
        scheduledAt: s.scheduledAt,
        durationMinutes: s.duration,
        mode: "online",
        status: s.status,
        startedAt: s.status === "completed" ? s.scheduledAt : null,
        endedAt: ended,
      },
    });
    created += 1;

    if (s.status === "completed") {
      await prisma.attendance.create({
        data: {
          sessionId: session.id,
          userId: student.id,
          role: "student",
          status: "present",
          markedById: tutorUser.id,
        },
      });
    }

    if (s.note) {
      await prisma.lessonNote.create({
        data: {
          sessionId: session.id,
          tutorId: tutor.id,
          topicsCovered: "Projectile motion - horizontal launch, then the components of velocity at impact.",
          homework: "Finish Q4-Q9 from the worksheet. Due before the next class.",
          studentRating: 4,
          privateNote: "Confident with the algebra, still resolving vectors the wrong way round under time pressure.",
          sharedWithParent: true,
        },
      });
    }
  }

  console.log("\nDone.\n");
  console.log(`  Sign in at   http://localhost:3000/login`);
  console.log(`  Email        ${TUTOR_EMAIL}`);
  console.log(`  Password     ${PASSWORD}`);
  console.log(`\n  Then open    http://localhost:3000/tutor/`);
  console.log(`  ${created} classes created, 3 student accounts, 1 paused tutor profile.`);
  console.log(`\n  Remove it all with:  npx tsx --env-file=.env scripts/dev-sandbox-tutor.ts --remove --write\n`);
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
