/**
 * A student account you can sign in with, and enough around it to see every
 * state of the new student dashboard.
 *
 *   npx tsx --env-file=.env scripts/dev-sandbox-student.ts            # dry run - print the plan, touch nothing
 *   npx tsx --env-file=.env scripts/dev-sandbox-student.ts --write    # apply it
 *   npx tsx --env-file=.env scripts/dev-sandbox-student.ts --remove --write   # delete everything it made
 *
 * ## Why this script exists
 *
 * `(dashboard)/layout.tsx` redirects to `/login` without a session, so there
 * is no way to "just look at" the student dashboard. And an empty account
 * renders six empty states, which is the one view of this work that proves
 * nothing — the whole point of studentplan.md §4.3 is the next-class card, and
 * you cannot see a next-class card without a next class.
 *
 * ## What it makes
 *
 * Shaped to exercise the state machines rather than to look plausible:
 *
 *   - a class **inside the T-10m join window**, so Join is live and not greyed
 *   - a confirmed class **tomorrow**, so the countdown and "Opens 4:20" render
 *   - a **requested** class, so the orange "not confirmed" spine renders
 *   - a **completed** class, so Past and the rate prompt render
 *   - a **cancelled** class, so the danger spine renders
 *   - a demo request with **no booking**, so "Confirm your demo time" appears
 *     in the work column
 *   - a **package, an invoice and a payment**, so /student/payments is not
 *     three empty panels
 *   - a profile with **one field deliberately blank**, so profile strength is
 *     under 100% and the nudge has something to name
 *
 * ## Why it is dry-run by default
 *
 * `DATABASE_URL` points at **production**. Everything below is additive and
 * clearly labelled, `--remove` takes it all back out, and the accounts are on
 * an `.local` domain that cannot receive mail — but the decision to write to
 * the live database is the owner's, not this script's.
 *
 * ## What keeps this off the public site
 *
 * The tutor it books against is created `status: "paused"` and
 * `approved: false`, which is the existing "hidden from search, from
 * find-a-tutor and from the sitemap" state. If `dev-sandbox-tutor.ts` has
 * already made that tutor, this reuses it rather than making a second.
 */
import { PrismaClient } from "@prisma/client";
import { hashPassword } from "@ibgram/authentication";

const prisma = new PrismaClient();

const WRITE = process.argv.includes("--write");
const REMOVE = process.argv.includes("--remove");

/** From .env or --password=, never from source: the repository is public. */
const PASSWORD =
  process.argv.find((arg) => arg.startsWith("--password="))?.slice(11) ?? process.env.SANDBOX_STUDENT_PASSWORD ?? "";

if (!PASSWORD && !REMOVE) {
  console.error("Set SANDBOX_STUDENT_PASSWORD in .env (or pass --password=...). It is not kept in the repo, which is public.");
  process.exit(1);
}

const STUDENT_EMAIL = "sandbox.student@ibgram.local";
const TUTOR_EMAIL = "sandbox.tutor@ibgram.local";
const TUTOR_SLUG = "sandbox-tutor-not-published";

/** Everything this script creates is reachable from one of these. */
const SANDBOX_EMAILS = [STUDENT_EMAIL, TUTOR_EMAIL];

const MIN = 60_000;

type Planned = {
  label: string;
  subject: string;
  startsIn: number;
  status: "requested" | "confirmed" | "completed" | "cancelled";
  meet: boolean;
};

function plannedClasses(): Planned[] {
  return [
    {
      label: "inside the T-10m join window — Join is live",
      subject: "Mathematics AA HL",
      startsIn: 6,
      status: "confirmed",
      meet: true,
    },
    {
      label: "tomorrow — the countdown and 'Opens' hint",
      subject: "Physics HL",
      startsIn: 60 * 26,
      status: "confirmed",
      meet: true,
    },
    {
      label: "next week, not yet accepted — orange spine",
      subject: "Chemistry SL",
      startsIn: 60 * 24 * 6,
      status: "requested",
      meet: false,
    },
    {
      label: "yesterday, finished — Past, and the rate prompt",
      subject: "Mathematics AA HL",
      startsIn: -60 * 26,
      status: "completed",
      meet: false,
    },
    {
      label: "last week, cancelled — danger spine",
      subject: "Physics HL",
      startsIn: -60 * 24 * 8,
      status: "cancelled",
      meet: false,
    },
  ];
}

async function remove(): Promise<void> {
  const users = await prisma.user.findMany({
    where: { email: { in: SANDBOX_EMAILS } },
    select: { id: true, email: true },
  });

  if (users.length === 0) {
    console.log("Nothing to remove — no sandbox accounts found.");
    return;
  }

  const ids = users.map((user) => user.id);

  /**
   * Money first, and explicitly.
   *
   * `Payment`, `Invoice` and `TuitionPackage` all use `onDelete: SetNull` on
   * their student link — a financial record outlives the person it belonged
   * to, by design. That is right for a real student and wrong for a sandbox:
   * deleting the user alone would leave three orphaned rows in the books with
   * no owner and no way to find them again.
   */
  const invoices = await prisma.invoice.deleteMany({ where: { studentId: { in: ids } } });
  const packages = await prisma.tuitionPackage.deleteMany({ where: { studentId: { in: ids } } });
  const payments = await prisma.payment.deleteMany({ where: { studentId: { in: ids } } });

  // Bookings, requests and the profile cascade with the user; counted first so
  // the log says what actually went.
  const bookings = await prisma.demoBooking.count({ where: { studentId: { in: ids } } });
  const requests = await prisma.demoRequest.count({ where: { studentId: { in: ids } } });

  await prisma.tutor.deleteMany({ where: { slug: TUTOR_SLUG } });
  const { count } = await prisma.user.deleteMany({ where: { id: { in: ids } } });

  console.log(
    `Removed ${count} account(s), ${bookings} booking(s), ${requests} request(s), ` +
      `${packages.count} package(s), ${invoices.count} invoice(s), ${payments.count} payment(s).`,
  );
}

async function main(): Promise<void> {
  if (REMOVE) {
    if (!WRITE) {
      console.log("\n--remove is a write. Re-run with:  --remove --write\n");
      return;
    }
    await remove();
    return;
  }

  const now = new Date();
  const classes = plannedClasses();

  if (!WRITE) {
    console.log("\nDRY RUN — nothing has been written.\n");
    console.log("It would create:\n");
    console.log(`  student   ${STUDENT_EMAIL}   password: ${PASSWORD}`);
    console.log(`  tutor     ${TUTOR_EMAIL}     (paused, unapproved — not on the public site)`);
    console.log("  profile   IB DP Year 1, Delhi, 3 subjects, GOALS LEFT BLANK on purpose\n");
    console.log("  classes:");
    for (const row of classes) {
      const at = new Date(now.getTime() + row.startsIn * MIN);
      console.log(
        `    ${at.toISOString().slice(0, 16).replace("T", " ")}  ` +
          `${row.subject.padEnd(20)} ${row.status.padEnd(10)} (${row.label})`,
      );
    }
    console.log("\n  one demo request with NO booking  — the 'Confirm your demo time' row");
    console.log("  one package (8 of 20 used), one paid invoice, one payment\n");
    console.log("It writes to the database in DATABASE_URL, which is PRODUCTION.");
    console.log("Everything is additive and `--remove --write` takes it back out.\n");
    console.log("Re-run with --write to apply.\n");
    return;
  }

  const passwordHash = await hashPassword(PASSWORD);

  const student = await prisma.user.upsert({
    where: { email: STUDENT_EMAIL },
    // The password IS reset on re-run, unlike the tutor sandbox's students:
    // the whole purpose of this account is that you can sign in to it, and an
    // account you cannot get into is not a sandbox.
    update: { passwordHash, status: "active", accountType: "student" },
    create: {
      email: STUDENT_EMAIL,
      username: "sandbox-student",
      passwordHash,
      firstName: "Aarav",
      lastName: "Sandbox",
      status: "active",
      accountType: "student",
    },
  });

  const tutorUser = await prisma.user.upsert({
    where: { email: TUTOR_EMAIL },
    update: { status: "active" },
    create: {
      email: TUTOR_EMAIL,
      username: "sandbox-tutor",
      passwordHash,
      firstName: "Priya",
      lastName: "Menon",
      status: "active",
      accountType: "tutor",
      headline: "IB Physics and Mathematics",
    },
  });

  const tutor = await prisma.tutor.upsert({
    where: { slug: TUTOR_SLUG },
    update: { userId: tutorUser.id },
    create: {
      slug: TUTOR_SLUG,
      userId: tutorUser.id,
      displayName: "Priya Menon",
      email: TUTOR_EMAIL,
      headline: "IB Physics and Mathematics",
      status: "paused",
      approved: false,
      verified: false,
      experienceYears: 9,
      hourlyRate: 2500,
      currency: "INR",
    },
  });

  /**
   * `goals` is left blank deliberately.
   *
   * Profile strength is one of the four things on Home, and at 100% it renders
   * its success state and the work column loses its profile row. One blank
   * field is what makes both the 80% meter and the "Add your goals" nudge
   * visible in the same screenshot.
   */
  await prisma.studentProfile.upsert({
    where: { userId: student.id },
    update: {},
    create: {
      userId: student.id,
      phone: "+91 90000 00000",
      parentName: "Sandbox Parent",
      curriculum: "IB",
      grade: "IB DP Year 1 (Grade 11)",
      school: "Sandbox International School",
      subjects: ["Mathematics AA HL", "Physics HL", "Chemistry SL"],
      city: "Delhi",
      learningModes: ["online"],
      goals: null,
      status: "matched",
    },
  });

  // Replaced rather than added to, so re-running does not pile up classes.
  await prisma.demoBooking.deleteMany({ where: { studentId: student.id } });
  await prisma.demoRequest.deleteMany({ where: { studentId: student.id } });

  for (const row of classes) {
    const scheduledAt = new Date(now.getTime() + row.startsIn * MIN);
    await prisma.demoBooking.create({
      data: {
        // NOTE: DemoBooking.tutorId is a USER id, not a Tutor id. DemoRequest's
        // is a Tutor id. They are different columns pointing at different
        // tables and swapping them fails at the foreign key, loudly.
        studentId: student.id,
        tutorId: tutorUser.id,
        subject: row.subject,
        scheduledAt,
        status: row.status,
        meetLink: row.meet ? "https://meet.google.com/sandbox-demo-room" : null,
        notes: row.label,
        ...(row.status === "cancelled"
          ? { cancelledAt: scheduledAt, cancelReason: "Sandbox: cancelled to show the danger state" }
          : {}),
      },
    });
  }

  /**
   * One real class the two sandbox accounts SHARE, for the two-browser Studio
   * test. The demo bookings above have no TeachingSession, so neither side
   * could open a Studio room from them. Started 2 minutes ago, not about to:
   * the register refuses a mark before a class begins, and the Studio e2e
   * marks this one; it stays joinable to its end and lists before the tutor
   * sandbox's +8 class. Runs two hours so there is time to test; replaced on re-run,
   * so re-running the seed is how you get a fresh one. Removed with the
   * sandbox tutor, whose classes cascade.
   */
  await prisma.teachingSession.deleteMany({ where: { tutorId: tutor.id, studentId: student.id, status: "scheduled" } });
  const shared = await prisma.teachingSession.create({
    data: {
      tutorId: tutor.id,
      studentId: student.id,
      subject: "Mathematics AA HL",
      scheduledAt: new Date(now.getTime() - 2 * MIN),
      durationMinutes: 120,
      mode: "online",
      status: "scheduled",
    },
  });
  // A spare, a minute later, so it lists second. The Studio e2e marks the
  // first one delivered, which closes it, and the specs that run after that
  // need a class this student is still in.
  await prisma.teachingSession.create({
    data: {
      tutorId: tutor.id,
      studentId: student.id,
      subject: "Mathematics AA HL",
      scheduledAt: new Date(now.getTime() - 1 * MIN),
      durationMinutes: 120,
      mode: "online",
      status: "scheduled",
    },
  });

  // The one with no booking — this is what puts "Confirm your demo time with
  // Priya Menon" at the top of the work column.
  await prisma.demoRequest.create({
    data: {
      studentId: student.id,
      tutorId: tutor.id,
      subject: "Chemistry SL",
      preferredAt: new Date(now.getTime() + 60 * 48 * MIN),
      notes: "Sandbox: no booking yet, so it needs the student",
      status: "new",
    },
  });

  /**
   * The money. Wrapped rather than awaited bare: Phase 5's migration may not
   * have run on this environment, and a missing table here must not undo the
   * classes that were just written. P2021 is "table does not exist", matched
   * by code and never by message.
   */
  let moneyNote = "package, invoice and payment written";
  try {
    // Replaced, like the classes: a re-run used to add a second payment,
    // invoice and package to the books each time.
    await prisma.invoice.deleteMany({ where: { studentId: student.id } });
    await prisma.tuitionPackage.deleteMany({ where: { studentId: student.id } });
    await prisma.payment.deleteMany({ where: { studentId: student.id } });
    const payment = await prisma.payment.create({
      data: {
        orderId: `order_sandbox_${Date.now()}`,
        status: "paid",
        amount: "20000",
        currency: "INR",
        customerName: "Aarav Sandbox",
        customerEmail: STUDENT_EMAIL,
        customerPhone: "+91 90000 00000",
        studentId: student.id,
        tutorId: tutor.id,
        tutorName: "Priya Menon",
        note: "Sandbox: 20-session Mathematics package",
        paymentMethod: "upi",
        paidAt: new Date(now.getTime() - 60 * 24 * 20 * MIN),
      },
    });

    const pack = await prisma.tuitionPackage.create({
      data: {
        studentId: student.id,
        tutorId: tutor.id,
        subject: "Mathematics AA HL",
        curriculum: "IB",
        sessionsTotal: 20,
        sessionsUsed: 12,
        ratePerSession: "1000",
        currency: "INR",
        status: "active",
        expiresAt: new Date(now.getTime() + 60 * 24 * 90 * MIN),
        paymentId: payment.id,
      },
    });

    await prisma.invoice.create({
      data: {
        number: `SANDBOX-${Date.now()}`,
        kind: "package",
        studentId: student.id,
        tutorId: tutor.id,
        packageId: pack.id,
        paymentId: payment.id,
        amount: "20000",
        tax: "0",
        currency: "INR",
        status: "paid",
        issuedAt: new Date(now.getTime() - 60 * 24 * 20 * MIN),
        paidAt: new Date(now.getTime() - 60 * 24 * 20 * MIN),
      },
    });
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code !== "P2021" && code !== "P2022") throw error;
    moneyNote = "SKIPPED — the Phase 5 money tables are not migrated on this database";
  }

  console.log("\nSandbox student ready.\n");
  console.log(`  Sign in at  http://localhost:3000/login`);
  console.log(`  Email       ${STUDENT_EMAIL}`);
  console.log(`  Password    ${PASSWORD}\n`);
  console.log(`  ${classes.length} classes, 1 unbooked demo request, ${moneyNote}.`);
  console.log(`  Shared live class (tutor + student, 2 hours): http://localhost:3000/studio/${shared.id}/`);
  console.log(`  The tutor it books against is paused and unapproved — it is not on the public site.\n`);
  console.log(`  Remove it all with:  npx tsx --env-file=.env scripts/dev-sandbox-student.ts --remove --write\n`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
