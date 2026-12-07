/**
 * The seven starter automation rules.
 *
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/automation/seed-starter-rules.ts          # rehearse
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/automation/seed-starter-rules.ts --write
 *
 * ## Every rule is seeded in DRY RUN
 *
 * Not a hedge — the only responsible default. These rules act on live families
 * and live tutors, and a rule that is wrong in a way nobody anticipated is
 * wrong at machine speed across the whole table. In dry run each one records
 * what it WOULD have done in `/admin/logs/automation`, so you can read a day
 * of real decisions before any of them reach a person.
 *
 * Arming one is then a deliberate act in the console: open `/admin/rules`,
 * read its run log, and switch dry run off for that rule alone.
 *
 * ## Every rule is schedule-triggered
 *
 * `event` and `condition` triggers exist in the type system but nothing fires
 * them yet — `fireEvent` has no caller, and the tick sweeps schedules only. A
 * starter rule on an event trigger would sit in the console looking armed and
 * do nothing for ever, which is worse than not shipping it. The console marks
 * such rules "Cannot fire"; none of these seven are in that state.
 *
 * ## Safe to run twice
 *
 * Upserted on `name`. A second run re-syncs the definition and never creates a
 * duplicate — and it will NOT re-enable dry run on a rule you have already
 * armed, because that would silently disarm your decision.
 */
import { config } from "dotenv";

config();

const WRITE = process.argv.includes("--write");

type Seed = {
  name: string;
  why: string;
  trigger: Record<string, unknown>;
  conditions: Record<string, unknown>;
  actions: Array<Record<string, unknown>>;
  hourlyCeiling: number;
};

/**
 * `older-than-minutes` is the workhorse here.
 *
 * Every one of these rules is really "this record has been in this state for
 * too long", and expressing that as an age on a timestamp column rather than
 * as a date comparison means the rule keeps meaning the same thing next month.
 * A rule built on an absolute date stops matching the day after it is written.
 */
const DAY = 1440;

const SEEDS: Seed[] = [
  {
    name: "Tutor profile reminder (3 days)",
    why: "A tutor who signed up and never finished their profile is invisible to every search, so the signup was wasted on both sides.",
    trigger: { kind: "schedule", everyMinutes: 240, subject: "Tutor" },
    conditions: {
      all: [
        { field: "status", op: "eq", value: "draft" },
        { field: "createdAt", op: "older-than-minutes", value: DAY * 3 },
        { field: "createdAt", op: "newer-than-minutes", value: DAY * 7 },
      ],
    },
    actions: [{ type: "email", to: "subject", templateKey: "tutor.profile-reminder" }],
    hourlyCeiling: 50,
  },
  {
    name: "Tutor profile reminder (7 days)",
    why: "The second and last nudge. The upper bound stops it mailing somebody who signed up a year ago and never intended to finish.",
    trigger: { kind: "schedule", everyMinutes: 240, subject: "Tutor" },
    conditions: {
      all: [
        { field: "status", op: "eq", value: "draft" },
        { field: "createdAt", op: "older-than-minutes", value: DAY * 7 },
        { field: "createdAt", op: "newer-than-minutes", value: DAY * 14 },
      ],
    },
    actions: [{ type: "email", to: "subject", templateKey: "tutor.profile-reminder.2" }],
    hourlyCeiling: 50,
  },
  {
    name: "Demo reminder, 24 hours before",
    why: "The single highest-value automation here: a forgotten demo costs the family, the tutor and the business at once.",
    trigger: { kind: "schedule", everyMinutes: 30, subject: "DemoBooking" },
    conditions: {
      all: [
        { field: "status", op: "eq", value: "confirmed" },
        { field: "reminder24SentAt", op: "is-empty" },
        { field: "scheduledAt", op: "newer-than-minutes", value: -DAY },
      ],
    },
    actions: [
      { type: "email", to: "subject", templateKey: "demo.reminder" },
      // Written AFTER the send, so a failed email does not mark the reminder
      // as delivered. The field is also what stops this rule emailing the same
      // booking every thirty minutes until the demo happens.
      { type: "set-field", field: "reminder24SentAt", value: "now" },
    ],
    hourlyCeiling: 100,
  },
  {
    name: "Mark an unattended demo as no-show",
    why: "A booking left on 'confirmed' three hours after its slot is not confirmed, it is abandoned — and it stays in every 'upcoming' count until somebody notices.",
    trigger: { kind: "schedule", everyMinutes: 60, subject: "DemoBooking" },
    conditions: {
      all: [
        { field: "status", op: "eq", value: "confirmed" },
        { field: "scheduledAt", op: "older-than-minutes", value: 180 },
      ],
    },
    actions: [
      { type: "set-field", field: "status", value: "no_show" },
      {
        type: "notify",
        title: "Demo marked as no-show",
        body: "Nobody recorded an outcome three hours after the slot. Check whether it actually happened.",
        priority: "normal",
      },
    ],
    hourlyCeiling: 50,
  },
  {
    name: "Ask for a review after a completed demo",
    why: "Reviews are asked for inconsistently by hand, which is why there are so few of them.",
    trigger: { kind: "schedule", everyMinutes: 240, subject: "DemoBooking" },
    conditions: {
      all: [
        { field: "status", op: "eq", value: "completed" },
        { field: "scheduledAt", op: "older-than-minutes", value: DAY },
        { field: "scheduledAt", op: "newer-than-minutes", value: DAY * 3 },
      ],
    },
    actions: [{ type: "email", to: "subject", templateKey: "review.request" }],
    hourlyCeiling: 50,
  },
  {
    name: "Escalate a lead nobody has touched",
    why: "A new lead sitting untouched for four hours is the clearest revenue leak there is, and nothing currently says so out loud.",
    trigger: { kind: "schedule", everyMinutes: 60, subject: "Lead" },
    conditions: {
      all: [
        { field: "stage", op: "eq", value: "new" },
        { field: "createdAt", op: "older-than-minutes", value: 240 },
      ],
    },
    actions: [
      {
        type: "notify",
        title: "A new lead has gone four hours without contact",
        body: "Open the lead and either contact it or hand it to somebody who can.",
        priority: "urgent",
      },
    ],
    hourlyCeiling: 100,
  },
  {
    name: "Assign an unowned lead",
    why: "An unassigned lead belongs to nobody, and work that belongs to nobody does not get done.",
    trigger: { kind: "schedule", everyMinutes: 30, subject: "Lead" },
    conditions: {
      all: [
        { field: "stage", op: "eq", value: "new" },
        { field: "ownerId", op: "is-empty" },
        { field: "createdAt", op: "older-than-minutes", value: 30 },
      ],
    },
    actions: [{ type: "assign", strategy: "round-robin" }],
    hourlyCeiling: 100,
  },
];

async function main() {
  const { prisma } = await import("@/lib/db");

  console.log(
    WRITE
      ? "\n=== STARTER RULES - WRITING (all in dry run) ===\n"
      : "\n=== STARTER RULES - REHEARSAL (no --write) ===\n",
  );

  const existing = await prisma.automationRule.findMany({
    select: { id: true, name: true, dryRun: true, enabled: true },
  });
  const byName = new Map(existing.map((r) => [r.name, r]));

  console.log(`  rules already present   ${existing.length}`);
  console.log(`  rules in this set       ${SEEDS.length}`);
  console.log("");

  let created = 0;
  let resynced = 0;
  let armedLeftAlone = 0;

  for (const seed of SEEDS) {
    const found = byName.get(seed.name);
    const alreadyArmed = found ? !found.dryRun : false;

    const status = !found ? "new" : alreadyArmed ? "ARMED - dry run left off" : "re-synced";
    console.log(`  ${status.padEnd(26)} ${seed.name}`);
    console.log(`  ${" ".repeat(26)} ${seed.why}`);
    console.log("");

    if (!WRITE) {
      if (!found) created += 1;
      else if (alreadyArmed) armedLeftAlone += 1;
      else resynced += 1;
      continue;
    }

    await prisma.automationRule.upsert({
      where: { name: seed.name },
      create: {
        name: seed.name,
        trigger: seed.trigger as never,
        conditions: seed.conditions as never,
        actions: seed.actions as never,
        enabled: true,
        // The whole point. A starter rule arrives rehearsing, never acting.
        dryRun: true,
        hourlyCeiling: seed.hourlyCeiling,
      },
      update: {
        trigger: seed.trigger as never,
        conditions: seed.conditions as never,
        actions: seed.actions as never,
        hourlyCeiling: seed.hourlyCeiling,
        // `dryRun` is deliberately NOT in this update. Re-running the seeder
        // must never disarm a rule somebody has deliberately armed, and must
        // never arm one they deliberately left rehearsing.
      },
    });

    if (!found) created += 1;
    else if (alreadyArmed) armedLeftAlone += 1;
    else resynced += 1;
  }

  console.log(WRITE ? "=== WROTE ===" : "=== WOULD WRITE ===");
  console.log(`  created                 ${created}`);
  console.log(`  re-synced               ${resynced}`);
  if (armedLeftAlone > 0) {
    console.log(`  already armed           ${armedLeftAlone}  (definition updated, dry run untouched)`);
  }
  console.log("");

  if (WRITE) {
    console.log("  All seven are REHEARSING. None of them will email or change anything yet.\n");
    console.log("  Next:");
    console.log("    1. Make sure something is calling /api/automation/tick, or none of them run at all.");
    console.log("    2. Leave them a day, then read /admin/logs/automation.");
    console.log("    3. Arm the ones that look right, one at a time, from /admin/rules.\n");
  } else {
    console.log("  Rehearsal only. Re-run with --write to seed them.\n");
  }

  await prisma.$disconnect();
}

main().catch((error) => {
  console.error("\nFAILED:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
