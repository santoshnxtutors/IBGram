/**
 * Account — privacy (studentplan.md Phase S6, closing gap G10: "No privacy
 * surface. No data download, no consent record. DPDP exposure.").
 *
 * All three blocks render a list that `src/lib/student/privacy.ts` returns.
 * None of them re-words it. That module's whole design is that the page a
 * student reads and the job that runs later work from one object — "a page
 * that promises one set of files and a worker that writes another is how a
 * data-protection complaint starts" — and copy retyped here would be exactly
 * that drift.
 *
 * Server components. No clock is read below; `now` was fixed by the page.
 */
import Link from "next/link";

import { NotMigrated, Panel, StatusDot, Timestamp, studentButton } from "@/components/student";
import { recordParentConsent } from "@/lib/student/consent-actions";
import {
  MINOR_CONSENT_STATEMENT,
  STAFF_REVIEW_NOTICE,
  type ConsentKind,
  type ConsentState,
  type DataExportManifest,
  type DeletionItem,
  type DeletionPlan,
} from "@/lib/student/privacy";

/* ------------------------------------------------------------- the download */

/**
 * What a copy of your data contains, section by section, with the counts we
 * could take.
 *
 * A count of `null` means we did not count it, not that it is empty, so the
 * row says nothing about size rather than printing a zero. `included: false`
 * only ever comes from a real, counted zero.
 */
export function ExportManifest({ manifest }: { manifest: DataExportManifest }) {
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Panel className="px-4 py-1">
        <ul className="divide-y" style={{ borderColor: "var(--ac-line)" }}>
          {manifest.sections.map((section) => (
            <li key={section.key} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-3">
              <p className="min-w-0 flex-1 truncate font-semibold" style={{ color: "var(--ac-ink)" }}>
                {section.label}
              </p>
              <span className="shrink-0 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
                {section.count === null ? (
                  "included"
                ) : section.count === 0 ? (
                  "nothing recorded yet"
                ) : (
                  <span className="ac-num tabular-nums">
                    {section.count} {section.count === 1 ? "record" : "records"}
                  </span>
                )}
              </span>
            </li>
          ))}
        </ul>
      </Panel>

      <Panel className="px-4 py-1">
        <ul className="divide-y" style={{ borderColor: "var(--ac-line)" }}>
          <li className="py-3">
            <p className="ac-section">NOT IN THE DOWNLOAD</p>
          </li>
          {manifest.excluded.map((item) => (
            <li key={item.key} className="py-3">
              <p className="min-w-0 font-semibold" style={{ color: "var(--ac-ink)" }}>
                {item.label}
              </p>
              <p className="mt-0.5 min-w-0 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
                {item.reason}
              </p>
            </li>
          ))}
        </ul>
      </Panel>

      <div className="flex flex-wrap items-center gap-2">
        <Link href="/student/messages" {...studentButton("primary")}>
          Ask for my data
        </Link>
        <Link href="/privacy-policy" {...studentButton("ghost")}>
          Privacy policy
        </Link>
      </div>
      <p className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
        There is no one-click download yet. Ask us and we build the archive above by hand, which is why it takes a
        few days rather than a few seconds.
      </p>
    </div>
  );
}

/* ------------------------------------------------------------- the deletion */

const DISPOSITION: Record<
  DeletionItem["disposition"],
  { heading: string; lede: string; tone: "danger" | "info" | "idle"; dot: string }
> = {
  erased: {
    heading: "GONE COMPLETELY",
    lede: "Deleted outright. Not archived, not recoverable.",
    tone: "danger",
    dot: "Erased",
  },
  anonymised: {
    heading: "KEPT WITH YOUR NAME REMOVED",
    lede: "The record stays, the link to you is cut.",
    tone: "info",
    dot: "Unlinked",
  },
  retained: {
    heading: "KEPT IN FULL",
    lede: "Kept, including the name it was issued to, for the reason given.",
    tone: "idle",
    dot: "Kept",
  },
};

const ORDER: readonly DeletionItem["disposition"][] = ["erased", "anonymised", "retained"];

/**
 * What deleting your account does, item by item, before you confirm.
 *
 * `deletionPlan` returns the same list for every account on purpose: a student
 * with no invoices still needs to read that invoices would be kept, because
 * that is the fact that might change their mind.
 *
 * The 30-day window the plan carries is NOT rendered. `deletionPlan` returns
 * `erasesAt` and `cancellableUntil` as the window §S6 asks for, but
 * `/api/account/delete` calls `prisma.user.delete()` in one transaction — the
 * deletion is immediate and there is nothing to cancel. Printing a date a
 * student could rely on to change their mind would be the worst kind of wrong
 * number on this page, so the window is stated as missing instead.
 */
export function DeletionPlanList({ plan }: { plan: DeletionPlan }) {
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Panel className="px-4 py-4">
        <p className="font-semibold" style={{ color: "var(--ac-warn)" }}>
          Deleting is immediate, and it cannot be undone
        </p>
        <p className="mt-1 max-w-[62ch]" style={{ color: "var(--ac-ink-2)" }}>
          The {plan.windowDays}-day window to change your mind is not built yet. When you confirm below, the
          erasing happens straight away. Download a copy of your data first if you want one.
        </p>
      </Panel>

      {ORDER.map((disposition) => {
        const items = plan.items.filter((item) => item.disposition === disposition);
        if (items.length === 0) return null;
        const group = DISPOSITION[disposition];

        return (
          <Panel key={disposition} className="px-4 py-1">
            <ul className="divide-y" style={{ borderColor: "var(--ac-line)" }}>
              <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-3">
                <p className="ac-section min-w-0">{group.heading}</p>
                {/* A word with the dot, never colour alone (§4.1). */}
                <span className="shrink-0 text-[length:var(--ac-text-sm)]">
                  <StatusDot tone={group.tone} label={group.dot} />
                </span>
              </li>
              {items.map((item) => (
                <li key={item.key} className="py-3">
                  <p className="min-w-0 font-semibold" style={{ color: "var(--ac-ink)" }}>
                    {item.label}
                  </p>
                  {item.disposition !== "erased" && (
                    <p className="mt-0.5 min-w-0 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
                      {item.reason}
                    </p>
                  )}
                </li>
              ))}
              <li className="py-3 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
                {group.lede}
              </li>
            </ul>
          </Panel>
        );
      })}
    </div>
  );
}

/* -------------------------------------------------------------- the consents */

const CONSENT_LABEL: Record<ConsentKind, { title: string; asks: string }> = {
  "data-processing": {
    title: "Holding and using your records",
    asks: "Keeping your profile, classes and attendance so we can teach you and show you this dashboard.",
  },
  "parent-for-minor": {
    title: "A parent agreeing on your behalf",
    asks: "Required before a booking completes if you are under 18. A parent or guardian gives it.",
  },
  recording: {
    title: "Recording your classes",
    asks: "Keeping the recording of a class so you can watch it again. You can say no and still attend.",
  },
  marketing: {
    title: "Emails and messages about other things we offer",
    asks: "Never needed for your classes. Saying no changes nothing about your teaching.",
  },
};

const CONSENT_STATE: Record<
  ConsentState["consents"][number]["state"],
  { tone: "ok" | "warn" | "idle" | "danger"; label: string }
> = {
  granted: { tone: "ok", label: "You agreed" },
  withdrawn: { tone: "idle", label: "You withdrew it" },
  refused: { tone: "idle", label: "You said no" },
  missing: { tone: "warn", label: "Never asked" },
};

/**
 * What you have agreed to, what you have not, and the exact words you were
 * shown at the time.
 *
 * The stored `statement` is rendered rather than today's copy, because consent
 * to text nobody kept is not consent anybody can demonstrate later — which is
 * why `ConsentRecord` carries the column at all.
 */
export function ConsentList({ state, migrated }: { state: ConsentState; migrated: boolean }) {
  if (!migrated) return <NotMigrated what="Your consent records" />;

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Panel className="px-4 py-1">
        <ul className="divide-y" style={{ borderColor: "var(--ac-line)" }}>
          {state.consents.map((consent) => {
            const copy = CONSENT_LABEL[consent.kind];
            const mark = CONSENT_STATE[consent.state];
            return (
              <li key={consent.kind} className="py-3">
                <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
                  <p className="min-w-0 flex-1 font-semibold" style={{ color: "var(--ac-ink)" }}>
                    {copy.title}
                  </p>
                  <span className="shrink-0 text-[length:var(--ac-text-sm)]">
                    <StatusDot tone={mark.tone} label={mark.label} />
                  </span>
                </div>
                <p className="mt-0.5 min-w-0 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
                  {consent.statement ?? copy.asks}
                </p>
                {(consent.grantedAt !== null || consent.withdrawnAt !== null) && (
                  <p className="mt-1 min-w-0 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
                    {consent.withdrawnAt !== null ? (
                      <>
                        Withdrawn <Timestamp value={consent.withdrawnAt} />
                      </>
                    ) : (
                      <>
                        Agreed <Timestamp value={consent.grantedAt} />
                      </>
                    )}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      </Panel>

      <MinorConsentForm state={state} />

      {state.unrecognised.length > 0 && (
        <Panel className="px-4 py-4">
          <p className="font-semibold" style={{ color: "var(--ac-ink)" }}>
            Something else is on record
          </p>
          <p className="mt-1 max-w-[62ch]" style={{ color: "var(--ac-ink-2)" }}>
            We are holding {state.unrecognised.length === 1 ? "a consent" : "consents"} this page no longer
            recognises: {state.unrecognised.join(", ")}. It is in your data download, and support can explain
            what you were asked.
          </p>
        </Panel>
      )}

      <Panel className="px-4 py-4">
        <p className="ac-section">STAFF READING A CONVERSATION</p>
        <p className="mt-1.5 max-w-[62ch]" style={{ color: "var(--ac-ink-2)" }}>
          {STAFF_REVIEW_NOTICE}
        </p>
      </Panel>

      <p className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
        The parent or guardian agreement can be given above. Changing any of the others, or withdrawing one, is
        recorded by our office so that the exact wording you were shown is kept with it — message us and we will
        do it.
      </p>
    </div>
  );
}

/**
 * The one consent a family can give here, because it is the one that blocks
 * something: §S6 requires it before a booking completes for an under-18
 * account, and `minorConsentGate` refuses the booking until it is on record.
 *
 * Shown only when it is not already granted. A granted one has nothing to ask,
 * and a withdrawn or refused one is shown again on purpose — a parent who
 * changed their mind can agree, and the earlier answer stays on the record
 * because `ConsentRecord` rows are appended and never edited.
 *
 * The sentence rendered here is `MINOR_CONSENT_STATEMENT`, and the action
 * stores that same constant. Nothing retypes it: `ConsentRecord.statement`
 * only has value if it holds the words that were actually on screen.
 *
 * A plain form posting to a server action — no client component, no local
 * state. The confirmation is the list above changing to "You agreed" with the
 * date, which is both the feedback and the record.
 */
function MinorConsentForm({ state }: { state: ConsentState }) {
  const parental = state.consents.find((c) => c.kind === "parent-for-minor");
  if (!parental || parental.state === "granted") return null;

  return (
    <Panel className="px-4 py-4">
      <p className="ac-section">A PARENT OR GUARDIAN AGREEING</p>
      <p className="mt-1.5 max-w-[62ch]" style={{ color: "var(--ac-ink-2)" }}>
        {parental.state === "withdrawn"
          ? "This agreement was withdrawn. Bookings on an under-18 account need it, so a parent can give it again below."
          : parental.state === "refused"
            ? "This was answered no. Bookings on an under-18 account need it, so a parent can change that answer below."
            : "Only needed if the student is under 18. A parent or guardian should read this and tick the box themselves."}
      </p>

      <form action={recordParentConsent} className="mt-3.5 flex min-w-0 flex-col gap-3">
        <label
          htmlFor="parent-consent-agreed"
          className="flex min-w-0 cursor-pointer items-start gap-3 rounded-[var(--ac-radius-sm)] border p-3"
          style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)" }}
        >
          <input
            id="parent-consent-agreed"
            name="agreed"
            type="checkbox"
            value="yes"
            required
            className="mt-0.5 size-5 shrink-0"
          />
          <span className="min-w-0 flex-1" style={{ color: "var(--ac-ink)" }}>
            {MINOR_CONSENT_STATEMENT}
          </span>
        </label>
        <div>
          <button type="submit" {...studentButton("primary", "w-full sm:w-auto sm:px-7")}>
            Record this agreement
          </button>
        </div>
      </form>

      <p className="mt-2.5 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
        We keep the wording above, the date, and the device it came from, so the agreement can be shown later.
      </p>
    </Panel>
  );
}
