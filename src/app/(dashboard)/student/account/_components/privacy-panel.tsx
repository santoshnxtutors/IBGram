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

import { AskParentForConsent } from "./ask-parent";
import { DownloadMyData } from "./download-data";
import {
  MINOR_CONSENT_STATEMENT,
  STAFF_REVIEW_NOTICE,
  type ConsentKind,
  type ConsentState,
  type ConsentStatus,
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
        <DownloadMyData />
        <Link href="/privacy-policy" {...studentButton("ghost")}>
          Privacy policy
        </Link>
      </div>
      <p className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
        The download is your own account&rsquo;s data, even when you are viewing a child. For anything listed as not
        in the download, ask us in Messages.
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
 * `scheduled` is true once phase14's deletion window is live: deleting then
 * waits `plan.windowDays` days and can be cancelled. Before that, there is no
 * self-service delete on this page, and the window is not promised.
 */
export function DeletionPlanList({ plan, scheduled = false }: { plan: DeletionPlan; scheduled?: boolean }) {
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Panel className="px-4 py-4">
        <p className="font-semibold" style={{ color: "var(--ac-warn)" }}>
          {scheduled ? `You have ${plan.windowDays} days to change your mind` : "Deleting cannot be undone"}
        </p>
        <p className="mt-1 max-w-[62ch]" style={{ color: "var(--ac-ink-2)" }}>
          {scheduled
            ? `When you confirm below, your account is erased ${plan.windowDays} days later. Until then you can sign in and cancel, and nothing is lost. Download a copy of your data first if you want one.`
            : "Once an account is erased it is gone. Download a copy of your data first if you want one."}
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
  // Not "you withdrew it": only our office records a withdrawal, and for the
  // parental agreement it is on the guardian's word, not the student's.
  withdrawn: { tone: "idle", label: "Withdrawn" },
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
        The parent or guardian agreement is given by a linked parent from their own login. Changing any of the
        others, or withdrawing one, is recorded by our office so that the exact wording you were shown is kept with
        it — message us and we will do it.
      </p>
    </div>
  );
}

/**
 * The parent-or-guardian agreement, from the student's side: they can only ASK.
 *
 * A grant has to come from a linked parent's own login (`recordParentConsent`
 * checks the family), so a student ticking a box here would be the student
 * agreeing on their own behalf — exactly what the gate exists to stop. Shown
 * only while it is not granted.
 */
function MinorConsentForm({ state }: { state: ConsentState }) {
  const parental = state.consents.find((c) => c.kind === "parent-for-minor");
  if (!parental || parental.state === "granted") return null;

  return (
    <Panel className="px-4 py-4">
      <p className="ac-section">A PARENT OR GUARDIAN AGREEING</p>
      <p className="mt-1.5 max-w-[62ch]" style={{ color: "var(--ac-ink-2)" }}>
        {parental.state === "withdrawn"
          ? "This agreement was withdrawn. Paid bookings on an under-18 account need it, so ask a linked parent to give it again."
          : parental.state === "refused"
            ? "This was answered no. Paid bookings on an under-18 account need it; only a parent can change that answer."
            : "Only needed if you are under 18. A parent or guardian linked to your account gives it from their own login — we send them the request."}
      </p>
      <AskParentForConsent />
    </Panel>
  );
}

/**
 * A linked parent giving the agreement for the child they are viewing.
 *
 * Posts the child's id; `recordParentConsent` re-checks that this viewer is an
 * active parent or guardian of that child before writing anything, and writes
 * it on the CHILD's record with this parent as the grantor.
 */
export function ChildConsentForm({
  childId,
  childName,
  status,
}: {
  childId: string;
  childName: string | null;
  status: ConsentStatus | null;
}) {
  const who = childName ?? "this student";
  if (status?.state === "granted") {
    return (
      <Panel className="px-4 py-4">
        <p className="ac-section">YOUR AGREEMENT FOR {who.toUpperCase()}</p>
        <p className="mt-1.5 max-w-[62ch]" style={{ color: "var(--ac-ink-2)" }}>
          On record{status.grantedAt !== null && (
            <>
              {" "}
              since <Timestamp value={status.grantedAt} />
            </>
          )}
          . To withdraw it, message us and it is recorded with the date.
        </p>
      </Panel>
    );
  }

  return (
    <Panel className="px-4 py-4">
      <p className="ac-section">AGREE FOR {who.toUpperCase()}</p>
      <p className="mt-1.5 max-w-[62ch]" style={{ color: "var(--ac-ink-2)" }}>
        Needed before a paid booking completes if {who} is under 18. Only you can give it — it is recorded on their
        account with your name.
      </p>
      <form action={recordParentConsent} className="mt-3.5 flex min-w-0 flex-col gap-3">
        <input type="hidden" name="child" value={childId} />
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
