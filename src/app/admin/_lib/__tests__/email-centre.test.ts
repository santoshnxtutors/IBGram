import { describe, expect, it } from "vitest";

import { BUILT_IN_TEMPLATES as SENDER_TEMPLATES } from "@/lib/notifications/templates";
import { EVENTS, eventDefinition } from "@/lib/notifications/types";

import {
  DEFAULT_FILTERS,
  MESSAGE_STATUSES,
  NOT_DELIVERED,
  STATUS_MEANING,
  STATUS_SPINE,
  STATUS_TONE,
  emailLogHref,
  looksLikeAddress,
  normaliseAddress,
  readEmailLogFilters,
  statusesFor,
  stripHtml,
} from "../email-centre";
import {
  BUILT_IN_TEMPLATES,
  draftProblem,
  readVariables,
  renderDraft,
  substitute,
  unknownPlaceholders,
  type TemplateDraft,
} from "../email-template-catalogue";
import {
  GRID_AUDIENCES,
  cellFor,
  describeCell,
  matrixGroups,
  matrixSummary,
  ruleIndex,
  rulePatchProblem,
  type MatrixRule,
} from "../notification-matrix";

/**
 * The pure half of the Phase 7 email surfaces.
 *
 * Everything asserted here is a decision the pages cannot be read to verify:
 * which statuses the log defaults to, whether a filter survives a round trip
 * through the query string, whether a grid cell for an audience an event does
 * not have is editable, and whether a template that would send an empty body
 * can be saved.
 */

/* -------------------------------------------------------------------------- */
/* The log's vocabulary                                                       */
/* -------------------------------------------------------------------------- */

describe("message statuses", () => {
  it("gives every status a meaning, a tone and a spine", () => {
    for (const status of MESSAGE_STATUSES) {
      expect(STATUS_MEANING[status], status).toBeTruthy();
      expect(STATUS_TONE[status], status).toBeTruthy();
      expect(STATUS_SPINE[status], status).toBeTruthy();
    }
  });

  it("explains the two statuses nobody guesses", () => {
    // These are the whole reason the page exists: WE decided not to send, and
    // a reader who takes them for a sender bug goes looking for one.
    expect(STATUS_MEANING.throttled).toMatch(/held it back/i);
    expect(STATUS_MEANING.suppressed).toMatch(/refused/i);
  });

  it("defaults to the rows that did not arrive, and never hides them", () => {
    expect(DEFAULT_FILTERS.status).toBe("stuck");
    for (const status of ["failed", "bounced", "complained", "suppressed", "throttled"] as const) {
      expect(NOT_DELIVERED, status).toContain(status);
    }
    // A delivered message is not an explanation for a complaint.
    expect(NOT_DELIVERED).not.toContain("sent");
    expect(NOT_DELIVERED).not.toContain("dry-run");
  });
});

describe("readEmailLogFilters", () => {
  it("falls back to the default rather than passing junk to Prisma", () => {
    const filters = readEmailLogFilters({ status: "../etc", channel: "sms", template: "DROP TABLE" });
    expect(filters).toEqual({ status: "stuck", channel: "all", template: "", q: "" });
  });

  it("keeps a recognised filter", () => {
    expect(readEmailLogFilters({ status: "bounced", channel: "email", template: "payment.receipt" })).toEqual({
      status: "bounced",
      channel: "email",
      template: "payment.receipt",
      q: "",
    });
  });

  it("accepts all and stuck as statuses in their own right", () => {
    expect(readEmailLogFilters({ status: "all" }).status).toBe("all");
    expect(readEmailLogFilters({ status: "stuck" }).status).toBe("stuck");
  });

  it("takes the first value of a repeated param, not an array", () => {
    expect(readEmailLogFilters({ q: ["a", "b"] }).q).toBe("");
    expect(readEmailLogFilters({ q: " someone@example.com " }).q).toBe("someone@example.com");
  });

  it("caps a search term", () => {
    expect(readEmailLogFilters({ q: "x".repeat(400) }).q).toHaveLength(120);
  });
});

describe("statusesFor", () => {
  it("drops the clause entirely for all", () => {
    expect(statusesFor({ ...DEFAULT_FILTERS, status: "all" })).toBeNull();
  });

  it("expands stuck to the undelivered set", () => {
    expect(statusesFor(DEFAULT_FILTERS)).toEqual(NOT_DELIVERED);
  });

  it("is one status otherwise", () => {
    expect(statusesFor({ ...DEFAULT_FILTERS, status: "sent" })).toEqual(["sent"]);
  });
});

describe("emailLogHref", () => {
  it("omits the defaults so a plain link is clean", () => {
    expect(emailLogHref(DEFAULT_FILTERS, {})).toBe("/admin/email-log");
  });

  it("changes one filter and keeps the others", () => {
    const current = { ...DEFAULT_FILTERS, channel: "email" as const, q: "school.edu" };
    expect(emailLogHref(current, { status: "bounced" })).toBe(
      "/admin/email-log?status=bounced&channel=email&q=school.edu",
    );
  });

  it("survives a round trip through readEmailLogFilters", () => {
    const current = { status: "throttled" as const, channel: "email" as const, template: "demo.scheduled", q: "a@b.com" };
    const href = emailLogHref(DEFAULT_FILTERS, current);
    const params = Object.fromEntries(new URL(href, "https://x.test").searchParams);
    expect(readEmailLogFilters(params)).toEqual(current);
  });
});

describe("addresses", () => {
  it("folds case and whitespace, because one inbox has one spelling", () => {
    expect(normaliseAddress("  A@B.Com ")).toBe("a@b.com");
  });

  it("accepts a real address and refuses a typo", () => {
    expect(looksLikeAddress("someone@example.co.in")).toBe(true);
    expect(looksLikeAddress("someone@example")).toBe(false);
    expect(looksLikeAddress("someone at example.com")).toBe(false);
    expect(looksLikeAddress("")).toBe(false);
  });
});

describe("stripHtml", () => {
  it("produces a text part a mail client can show", () => {
    expect(stripHtml("<p>Hi Priya,</p><p>Your demo is <strong>confirmed</strong>.</p>")).toBe(
      "Hi Priya,\nYour demo is confirmed.",
    );
  });

  it("drops script bodies rather than inlining them", () => {
    expect(stripHtml("<p>ok</p><script>alert(1)</script>")).toBe("ok");
  });

  it("unescapes the entities an email body actually carries", () => {
    expect(stripHtml("Fees &amp; charges &lt;3")).toBe("Fees & charges <3");
  });
});

/* -------------------------------------------------------------------------- */
/* Templates                                                                  */
/* -------------------------------------------------------------------------- */

describe("the built-in catalogue", () => {
  it("has unique keys, and covers every key a live rule can name", () => {
    const keys = BUILT_IN_TEMPLATES.map((template) => template.key);
    expect(new Set(keys).size).toBe(keys.length);

    /**
     * Nine, not eight: `tutor.profile-reminder.2` is the same body as the
     * first nudge with `reminderNumber: 2`, but it is a key in its own right —
     * `src/lib/automation/actions.ts` registers it and the seeded starter rule
     * "Tutor profile reminder (7 days)" names it in the live database.
     *
     * A bare count is a weak assertion anyway: it fails when somebody adds a
     * template, which is not a bug, and passes when somebody swaps one key for
     * another, which is. So the real check is the one below it — every key an
     * automation rule can ask for must be present, because `renderTemplate`
     * returns null for a key it does not have, and null sends nothing at all.
     */
    for (const required of [
      "tutor.credentials",
      "student.credentials",
      "demo.scheduled",
      "message.new",
      "chat.unlocked",
      "tutor.profile-reminder",
      "tutor.profile-reminder.2",
      "payment.receipt",
      "automation.generic",
    ]) {
      expect(keys, `no built-in template for "${required}"`).toContain(required);
    }
  });

  it("gives every variable an example, because the examples get rendered and sent", () => {
    for (const template of BUILT_IN_TEMPLATES) {
      for (const variable of template.variables) {
        expect(variable.example, `${template.key}.${variable.name}`).toBeTruthy();
      }
    }
  });

  it("marks the mail that must survive the kill switch", () => {
    const transactional = BUILT_IN_TEMPLATES.filter((template) => template.transactional).map((t) => t.key);
    expect(transactional).toContain("payment.receipt");
    expect(transactional).toContain("tutor.credentials");
    // A nudge is not transactional, or the switch stops nothing worth stopping.
    expect(transactional).not.toContain("tutor.profile-reminder");
    expect(transactional).not.toContain("message.new");
  });

  /**
   * The guard that earns this whole file.
   *
   * This list said `tutor.profile_reminder` while the sender, three live
   * automation rules and the seeded starter rules said
   * `tutor.profile-reminder`. A row saved under the admin's spelling would
   * have been edited, enabled, previewed, tested — and never used, because
   * nothing looks a template up under that name. It would have looked exactly
   * like a template editor that worked.
   *
   * The two lists cannot be one: `templates.ts` reaches Prisma and nodemailer,
   * and this catalogue is in the client bundle for the picker. So they are a
   * copy and this assertion.
   */
  it("agrees with the sender about every key", () => {
    const mine = BUILT_IN_TEMPLATES.map((template) => template.key).sort();
    const theirs = SENDER_TEMPLATES.map((template) => template.key).sort();
    expect(mine).toEqual(theirs);
  });

  it("agrees with the sender about every variable name", () => {
    // Names, not labels: `renderTemplate` fills an unknown placeholder with an
    // empty string, so a variable this list invents is a picker button that
    // silently deletes a sentence from a customer's email.
    for (const template of BUILT_IN_TEMPLATES) {
      const theirs = SENDER_TEMPLATES.find((candidate) => candidate.key === template.key);
      expect(theirs, template.key).toBeDefined();
      expect(template.variables.map((variable) => variable.name).sort(), template.key).toEqual(
        theirs!.variables.map((variable) => variable.name).sort(),
      );
    }
  });

  it("declares the demo time as a timestamp the sender can parse", () => {
    // `demoScheduledEmail` takes a real Date and formats it itself. Prose here
    // would render "Invalid Date" in the preview and in the email.
    const variable = BUILT_IN_TEMPLATES.find((template) => template.key === "demo.scheduled")!.variables.find(
      (candidate) => candidate.name === "scheduledAt",
    );
    expect(variable).toBeDefined();
    expect(Number.isNaN(new Date(variable!.example).getTime())).toBe(false);
  });
});

describe("readVariables", () => {
  it("drops anything it cannot use rather than rendering {{undefined}}", () => {
    expect(
      readVariables([
        { name: "firstName", label: "First name", example: "Priya" },
        { name: "", label: "nameless" },
        { label: "no name at all" },
        "a string",
        null,
        { name: "9lives" },
        { name: "firstName", label: "a duplicate" },
      ]),
    ).toEqual([{ name: "firstName", label: "First name", example: "Priya" }]);
  });

  it("reads a non-array column as no variables", () => {
    expect(readVariables(null)).toEqual([]);
    expect(readVariables({ firstName: "Priya" })).toEqual([]);
  });

  it("falls back to the name as the label, and an empty example", () => {
    expect(readVariables([{ name: "amount" }])).toEqual([{ name: "amount", label: "amount", example: "" }]);
  });
});

describe("substitute", () => {
  it("fills what it knows", () => {
    expect(substitute("Hi {{name}}, you owe {{amount}}.", { name: "Priya", amount: "₹500" })).toBe(
      "Hi Priya, you owe ₹500.",
    );
  });

  it("blanks an unknown placeholder, exactly as a real send does", () => {
    // `fill` in templates.ts renders an unknown name as "". The preview has to
    // agree with it: showing the literal `{{firstName}}` would read better and
    // be a lie about what the customer receives.
    expect(substitute("Hi {{firstName}},", {})).toBe("Hi ,");
  });

  it("tolerates spacing inside the braces", () => {
    expect(substitute("{{ name }}", { name: "Priya" })).toBe("Priya");
  });

  it("names the placeholders that are used but not declared", () => {
    expect(unknownPlaceholders("Hi {{name}}, ref {{orderId}}", [{ name: "name", label: "n", example: "x" }])).toEqual(
      ["orderId"],
    );
  });
});

const GOOD_DRAFT: TemplateDraft = {
  key: "payment.receipt",
  subject: "Receipt for {{orderId}}",
  bodyHtml: "<p>Hi {{customerName}}, we received {{amount}}.</p>",
  bodyText: "Hi {{customerName}}, we received {{amount}}.",
  variables: [
    { name: "orderId", label: "Order", example: "order_DEMO1" },
    { name: "customerName", label: "Who paid", example: "Arjun Example" },
    { name: "amount", label: "Amount", example: "₹12,000.00" },
  ],
};

describe("draftProblem", () => {
  it("accepts a complete draft", () => {
    expect(draftProblem(GOOD_DRAFT)).toBeNull();
  });

  it("refuses a key no sender would recognise", () => {
    expect(draftProblem({ ...GOOD_DRAFT, key: "Payment Receipt" })).toMatch(/key/i);
    expect(draftProblem({ ...GOOD_DRAFT, key: "" })).toMatch(/key/i);
  });

  it("refuses an empty subject or body", () => {
    expect(draftProblem({ ...GOOD_DRAFT, subject: "x" })).toMatch(/subject/i);
    expect(draftProblem({ ...GOOD_DRAFT, bodyHtml: "" })).toMatch(/HTML body/i);
  });

  it("refuses a missing text part, which is a spam score and not a nicety", () => {
    expect(draftProblem({ ...GOOD_DRAFT, bodyText: "   " })).toMatch(/text part/i);
  });
});

describe("renderDraft", () => {
  it("renders the preview and the test email from the same values", () => {
    const rendered = renderDraft(GOOD_DRAFT);
    expect(rendered.subject).toBe("Receipt for order_DEMO1");
    expect(rendered.html).toContain("Arjun Example");
    expect(rendered.html).toContain("₹12,000.00");
    expect(rendered.text).toBe("Hi Arjun Example, we received ₹12,000.00.");
  });
});

/* -------------------------------------------------------------------------- */
/* The notification grid                                                      */
/* -------------------------------------------------------------------------- */

function rule(over: Partial<MatrixRule> = {}): MatrixRule {
  return {
    id: "r1",
    eventType: "demo.confirmed",
    audience: "student",
    audienceRef: "",
    channels: ["email"],
    templateKey: null,
    throttleMinutes: 0,
    dryRun: false,
    enabled: true,
    ...over,
  };
}

describe("matrixGroups", () => {
  it("lays out every event exactly once, in the contract's group order", () => {
    const groups = matrixGroups();
    const types = groups.flatMap((group) => group.events.map((event) => event.type));
    expect(types).toHaveLength(EVENTS.length);
    expect(new Set(types).size).toBe(EVENTS.length);
    // Drawn from the catalogue, not from the rules that happen to exist — so
    // an empty database still renders the whole matrix.
    expect(groups.length).toBeGreaterThan(5);
  });
});

describe("cellFor", () => {
  const payoutFailed = eventDefinition("payout.failed")!;
  const demoConfirmed = eventDefinition("demo.confirmed")!;

  it("marks a cell the event has no audience for as inapplicable", () => {
    // "payout.failed" is tutor and staff only. A parent cell must be a dash,
    // not an empty editable cell inviting an undeliverable rule.
    const cell = cellFor(payoutFailed, "parent", ruleIndex([]));
    expect(cell.applicable).toBe(false);
    expect(cell.rule).toBeNull();
    expect(describeCell(cell)).toBe("—");
  });

  it("marks an applicable cell with no rule as not set, which is editable", () => {
    const cell = cellFor(demoConfirmed, "parent", ruleIndex([]));
    expect(cell.applicable).toBe(true);
    expect(describeCell(cell)).toBe("not set");
  });

  it("still surfaces a rule for an audience the event has since lost", () => {
    // Hiding it would hide a rule that is still being evaluated.
    const stale = rule({ eventType: "payout.failed", audience: "parent" });
    const cell = cellFor(payoutFailed, "parent", ruleIndex([stale]));
    expect(cell.applicable).toBe(false);
    expect(cell.rule).not.toBeNull();
    expect(describeCell(cell)).toBe("Email");
  });

  it("distinguishes off, no channels, dry run and live", () => {
    const index = (over: Partial<MatrixRule>) => ruleIndex([rule(over)]);
    const read = (over: Partial<MatrixRule>) =>
      describeCell(cellFor(demoConfirmed, "student", index(over)));

    expect(read({ enabled: false })).toBe("off");
    expect(read({ channels: [] })).toBe("no channels");
    expect(read({ dryRun: true })).toBe("Email (dry run)");
    expect(read({ channels: ["inapp", "email", "digest"] })).toBe("In-app + Email + Digest");
    // An unrecognised channel is dropped, never rendered.
    expect(read({ channels: ["email", "carrier-pigeon"] })).toBe("Email");
  });

  it("covers all four grid columns", () => {
    expect(GRID_AUDIENCES).toEqual(["student", "tutor", "parent", "staff"]);
  });
});

describe("ruleIndex", () => {
  it("ignores a rule narrowed to a staff level or one person", () => {
    // A column cell means the whole audience; folding a narrowed rule in would
    // show its channels as though they applied to everybody.
    const index = ruleIndex([rule({ audience: "staff", audienceRef: "lead" })]);
    expect(index.size).toBe(0);
  });
});

describe("matrixSummary", () => {
  it("counts live, rehearsing and emailing rules separately", () => {
    const summary = matrixSummary([
      rule({ id: "a" }),
      rule({ id: "b", dryRun: true }),
      rule({ id: "c", enabled: false }),
      rule({ id: "d", channels: ["inapp"] }),
    ]);
    expect(summary).toMatchObject({ configured: 4, live: 2, dryRun: 1, emailing: 2, inapplicable: 0 });
  });

  it("counts a rule nothing can deliver", () => {
    const summary = matrixSummary([
      rule({ id: "x", eventType: "nothing.like.this" }),
      rule({ id: "y", eventType: "payout.failed", audience: "parent" }),
    ]);
    expect(summary.inapplicable).toBe(2);
  });
});

describe("rulePatchProblem", () => {
  const base = { eventType: "demo.confirmed", audience: "student", channels: ["email"], throttleMinutes: 0, templateKey: "" };

  it("accepts a cell the catalogue allows", () => {
    expect(rulePatchProblem(base)).toBeNull();
  });

  it("refuses an event that is not in the catalogue", () => {
    expect(rulePatchProblem({ ...base, eventType: "demo.konfirmed" })).toMatch(/catalogue/i);
  });

  it("refuses an audience the event does not have", () => {
    expect(rulePatchProblem({ ...base, eventType: "payout.failed", audience: "parent" })).toMatch(
      /never be delivered/i,
    );
  });

  it("refuses a channel the contract does not know", () => {
    expect(rulePatchProblem({ ...base, channels: ["sms"] })).toMatch(/channels/i);
  });

  it("refuses an impossible throttle", () => {
    expect(rulePatchProblem({ ...base, throttleMinutes: -1 })).toMatch(/throttle/i);
    expect(rulePatchProblem({ ...base, throttleMinutes: 1.5 })).toMatch(/throttle/i);
    expect(rulePatchProblem({ ...base, throttleMinutes: 99_999 })).toMatch(/throttle/i);
  });

  it("refuses a template key no row could match, and allows an empty one", () => {
    expect(rulePatchProblem({ ...base, templateKey: "Payment Receipt" })).toMatch(/template key/i);
    expect(rulePatchProblem({ ...base, templateKey: "" })).toBeNull();
  });

  it("allows an empty channel set, which is how the matrix stores a deliberate blank", () => {
    expect(rulePatchProblem({ ...base, channels: [] })).toBeNull();
  });

  it("allows digest-only for staff, whose digest carries events, and refuses it for anyone else", () => {
    // Staff digest rows are emailed by sweepStaffDigest; a family's digest
    // summarises their week and would carry nothing about this event.
    expect(rulePatchProblem({ ...base, eventType: "demo.cancelled", audience: "staff", channels: ["digest"] })).toBeNull();
    expect(rulePatchProblem({ ...base, channels: ["digest"] })).toMatch(/notify nobody/i);
    expect(rulePatchProblem({ ...base, channels: ["digest", "email"] })).toBeNull();
  });
});
