/**
 * Account — parent and family (studentplan.md Phase S6).
 *
 * studentplan.md §6 lists `FamilyPanel` and `ConsentList` as the two objects
 * S6 adds to `src/components/student/`. They live here instead, in the route's
 * own `_components/`, because nothing outside this page has a second caller
 * for them yet and a component with one caller does not need to be in a shared
 * set. Everything they are built from — `Panel`, `Section`, `StatusDot`,
 * `TutorChip`, `EmptyInvite`, `NotMigrated`, `studentButton` — does come from
 * `@/components/student`.
 *
 * Server components, with one exception: the invite form and the withdraw
 * button are the only things on this section somebody types into or presses, so
 * they are the only things that ship to a browser. They live in
 * `invite-parent.tsx`. Nothing here polls, and `now` arrives as a prop so no
 * clock is read below.
 */
import Link from "next/link";

import { NotMigrated, Panel, StatusDot, TutorChip, studentButton } from "@/components/student";
import type { ChildOption, ParentDenyReason, ParentScope, ParentScopeKey } from "@/lib/student/family";
import type { Household, HouseholdMember, ParentInviteSummary } from "@/lib/student/account-loader";
import { VIEW_SCOPES, canOpen } from "@/lib/student/payments";

import { InviteParentForm, ParentControls, PendingInvites } from "./invite-parent";

/**
 * The §4.6 child switcher, as links rather than a `<select>` and an effect.
 *
 * `?child=` is read by the page's loader, so the switcher needs no state, no
 * JavaScript and no client bundle — and the browser's back button then means
 * what it says. Each link is a 44px target per §4.6.
 */
export function ChildSwitcher({ options, current }: { options: readonly ChildOption[]; current: string | null }) {
  if (options.length < 2) return null;

  return (
    <nav aria-label="Switch child" className="flex min-w-0 flex-wrap gap-1.5">
      {options.map((child) => {
        const active = child.studentId === current;
        return (
          <Link
            key={`${child.familyId}:${child.studentId}`}
            href={`/student/account?child=${encodeURIComponent(child.studentId)}`}
            aria-current={active ? "page" : undefined}
            {...studentButton(active ? "primary" : "ghost", "max-w-[14rem] px-3")}
          >
            <span className="min-w-0 truncate">{child.name ?? "Unnamed account"}</span>
          </Link>
        );
      })}
    </nav>
  );
}

/** Plain English for every scope. The key is a database value; this is what a
 *  parent reads. */
const SCOPE_LABEL: Record<ParentScopeKey, string> = {
  classes: "Their timetable and classes",
  attendance: "Whether they turned up",
  money: "Invoices, packages and payments",
  chat: "Their messages with tutors",
};

/**
 * Why a scope is refused, in the parent's words.
 *
 * Every reason `parentScope` can return is spelled out, so a denial never
 * renders as a bare "no". The two that matter most are the honest ones:
 * `not-permitted` is the student's choice and says so, and
 * `membership-unreadable` admits we could not read the dates rather than
 * implying a decision was made.
 */
const DENY_REASON: Record<ParentDenyReason, string> = {
  "student-not-in-family": "They are not in a household yet.",
  "not-a-family-member": "You are not in this household.",
  "not-a-parent": "Your place in this household is not a parent or guardian.",
  "is-the-student": "This is your own account, not a child's.",
  "membership-ended": "You have left this household.",
  "membership-not-started": "Your place in this household starts later.",
  "membership-unreadable": "We could not read the dates on your place in this household.",
  "not-permitted": "Not shared with you. Only they can turn this on.",
};

const ROLE_LABEL: Record<string, string> = {
  parent: "Parent",
  guardian: "Guardian",
  student: "Student",
};

const STATE: Record<HouseholdMember["state"], { tone: "ok" | "idle" | "warn"; label: string }> = {
  active: { tone: "ok", label: "In the household" },
  ended: { tone: "idle", label: "Has left" },
  "not-started": { tone: "warn", label: "Starts later" },
  unreadable: { tone: "warn", label: "Dates unreadable" },
};

/** One hairline-separated row per person. No grid, no card inside the card.
 *  `familyId` is passed only when the viewer manages this household's parents
 *  (`parentAccess`) and the row is a linked parent — the one case with controls. */
function MemberRow({ member, familyId }: { member: HouseholdMember; familyId?: string }) {
  const state = STATE[member.state];
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 py-3">
      <div className="min-w-0 flex-1">
        <TutorChip
          name={member.name ?? "Unnamed account"}
          subject={`${ROLE_LABEL[member.role] ?? member.role}${member.isPrimary ? " · pays the invoices" : ""}${
            member.isYou ? " · you" : ""
          }`}
          photoUrl={member.avatarUrl}
        />
      </div>
      <span className="shrink-0 text-[length:var(--ac-text-sm)]">
        <StatusDot tone={state.tone} label={state.label} />
      </span>
      {familyId && (
        <ParentControls
          familyId={familyId}
          parentId={member.userId}
          name={member.name ?? "this parent"}
          grants={member.grants}
        />
      )}
    </li>
  );
}

const isParentRole = (role: string) => role === "parent" || role === "guardian";

const isLinkedParent = (member: HouseholdMember) =>
  !member.isYou && isParentRole(member.role) && member.state === "active";

/**
 * What the viewer may do about this household's parents from here: "manage"
 * only as its one active student. A parent's grant and their place are one row
 * for the whole household, so with another student in it (or due to join it) a
 * change made here would decide for that student too. That is "ask-us": the
 * account actions refuse inviting, changing and removing, and so does
 * accepting a link.
 */
function parentAccess(household: Household): "manage" | "ask-us" | null {
  const { members } = household;
  if (!members.some((me) => me.isYou && me.role === "student" && me.state === "active")) return null;
  return members.some((other) => !other.isYou && other.role === "student" && other.state !== "ended")
    ? "ask-us"
    : "manage";
}

/**
 * What this parent may see about the child they switched to.
 *
 * Every scope is listed, granted or not, with its reason. A list of only the
 * grants would leave a parent guessing whether chat is off because the student
 * turned it off or because the page forgot to show it — and §S6's own test is
 * "a parent sees exactly what was permitted and nothing more", which is a
 * statement a parent should be able to read.
 */
function ScopeList({ scope, childName }: { scope: ParentScope; childName: string | null }) {
  return (
    <ul className="divide-y divide-[var(--ac-line)]">
      {scope.verdicts.map((verdict) => (
        <li key={verdict.scope} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 py-3">
          <div className="min-w-0 flex-1">
            <p className="min-w-0 font-semibold" style={{ color: "var(--ac-ink)" }}>
              {SCOPE_LABEL[verdict.scope]}
            </p>
            {!verdict.allowed && (
              <p className="mt-0.5 min-w-0 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
                {DENY_REASON[verdict.reason]}
              </p>
            )}
            {verdict.allowed && verdict.basis === "always" && (
              <p className="mt-0.5 min-w-0 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
                Always shared with a parent — you settle the invoices and answer for the absences.
              </p>
            )}
          </div>
          {/* A word beside the dot, never colour alone (§4.1). */}
          <span className="shrink-0 text-[length:var(--ac-text-sm)]">
            {verdict.allowed ? (
              <StatusDot tone="ok" label="You can see this" />
            ) : (
              <StatusDot tone="idle" label="Hidden" />
            )}
          </span>
        </li>
      ))}
      <li className="py-3 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
        Scoped to {childName ?? "this child"} only. Nothing about another child in another household is on this
        page.
      </li>
    </ul>
  );
}

/**
 * Where each thing this parent can see actually is.
 *
 * Offered from the scopes the target page asks `childView` for, so a parent is
 * never sent to a page that would refuse them. The classes page is also where
 * a tutor's shared lesson notes are: each past class carries what was covered
 * and what was set, once the tutor shares it.
 */
function ChildPages({ studentId, scope }: { studentId: string; scope: ParentScope }) {
  const child = encodeURIComponent(studentId);
  const classes = canOpen(scope, VIEW_SCOPES.classes);
  const money = canOpen(scope, VIEW_SCOPES.money);
  if (!classes && !money) return null;

  return (
    <div className="flex flex-wrap gap-2 border-t py-3" style={{ borderColor: "var(--ac-line)" }}>
      {classes && (
        <Link href={`/student/schedule/?child=${child}`} {...studentButton("ghost")}>
          Their classes and lesson notes
        </Link>
      )}
      {money && (
        <Link href={`/student/payments/?child=${child}`} {...studentButton("ghost")}>
          Their invoices and payments
        </Link>
      )}
    </div>
  );
}

/**
 * The household, the scope, and the honest states.
 *
 * Three different "there is nothing here", kept apart because they ask for
 * three different things from the reader:
 *
 *   - **Unmigrated** — the tables are not there. Nothing is lost.
 *   - **Refused** — a child was asked for and is not yours. It names no child,
 *     because naming one would answer the question the refusal exists to
 *     refuse.
 *   - **No household** — real, common, and the one that has an invitation
 *     attached rather than an apology.
 */
export function FamilyPanel({
  migrated,
  invitesMigrated,
  households,
  invites,
  options,
  viewingAs,
  scope,
  refusedChild,
  now,
}: {
  migrated: boolean;
  invitesMigrated: boolean;
  households: readonly Household[];
  invites: readonly ParentInviteSummary[];
  options: readonly ChildOption[];
  viewingAs: { studentId: string; childName: string | null; familyName: string } | null;
  scope: ParentScope | null;
  refusedChild: boolean;
  /** Epoch milliseconds, the page's one instant. Not a clock read here, so
   *  "expires in 3 days" and a membership's state agree on when "now" is. */
  now: number;
}) {
  if (!migrated) return <NotMigrated what="Parent and family" />;

  if (refusedChild) {
    return (
      <Panel className="p-5">
        <p className="font-semibold" style={{ color: "var(--ac-ink)" }}>
          That is not one of your children
        </p>
        <p className="mt-1 max-w-[58ch]" style={{ color: "var(--ac-ink-2)" }}>
          You are only ever shown a child who is in a household you are a parent or guardian of, while that place
          is current. Nothing about any other account is on this page.
        </p>
        <div className="mt-3.5">
          <Link href="/student/account" {...studentButton("ghost")}>
            Back to your account
          </Link>
        </div>
      </Panel>
    );
  }

  if (households.length === 0) {
    return (
      <div className="flex min-w-0 flex-col gap-4">
        <Panel className="p-5">
          <p className="font-semibold" style={{ color: "var(--ac-ink)" }}>
            No parent is linked to your account
          </p>
          <p className="mt-1 max-w-[58ch]" style={{ color: "var(--ac-ink-2)" }}>
            A linked parent sees your timetable, whether you turned up, and the invoices — never your messages with
            a tutor unless you say so. Send them a link and they accept it themselves.
          </p>
          <div className="mt-4">
            {invitesMigrated ? (
              <InviteParentForm hasHousehold={false} />
            ) : (
              <NotMigrated what="Inviting a parent" />
            )}
          </div>
          <div className="mt-3.5">
            <Link href="/privacy-policy" {...studentButton("ghost")}>
              What they would see
            </Link>
          </div>
        </Panel>

        {invitesMigrated && <PendingInvites invites={invites} now={now} />}
      </div>
    );
  }

  // The rule `householdFor` in the account actions applies: only the student
  // invites. Someone in a household only as a parent is refused there, so the
  // form is not offered to them here.
  const mine = households.flatMap((household) => household.members).filter((m) => m.isYou && m.state !== "ended");
  const canInvite = mine.length === 0 || mine.some((member) => member.role === "student");
  // `sendParentInvite` refuses a household with another student in it too. Its
  // pending invites stay listed, so one sent before can still be withdrawn.
  const sharedHousehold = households.some((household) => parentAccess(household) === "ask-us");

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {households.map((household) => {
        const access = parentAccess(household);
        return (
          <Panel key={household.familyId} className="px-4 py-1 sm:px-5">
            <ul className="divide-y divide-[var(--ac-line)]">
              <li className="py-3.5">
                <h3 className="font-bold" style={{ color: "var(--ac-navy-900)" }}>
                  {household.familyName || "Your household"}
                </h3>
              </li>
              {household.members.map((member) => (
                <MemberRow
                  key={`${household.familyId}:${member.userId}`}
                  member={member}
                  familyId={access === "manage" && isLinkedParent(member) ? household.familyId : undefined}
                />
              ))}
              {access === "ask-us" && (
                <li className="py-3 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
                  Any parent here is linked to every student in this household, so only we can add or remove a
                  parent, or change what one sees. Message us.
                </li>
              )}
            </ul>
          </Panel>
        );
      })}

      {options.length > 0 && !viewingAs && (
        <Panel className="p-5">
          <p className="font-semibold" style={{ color: "var(--ac-ink)" }}>
            You are a parent in this household
          </p>
          <p className="mt-1 max-w-[58ch]" style={{ color: "var(--ac-ink-2)" }}>
            Choose a child to see exactly what is shared with you about them.
          </p>
          <div className="mt-3.5 flex flex-wrap gap-2">
            {options.map((child) => (
              <Link
                key={`${child.familyId}:${child.studentId}`}
                href={`/student/account?child=${encodeURIComponent(child.studentId)}`}
                {...studentButton("ghost", "max-w-[16rem]")}
              >
                <span className="min-w-0 truncate">{child.name ?? "Unnamed account"}</span>
              </Link>
            ))}
          </div>
        </Panel>
      )}

      {viewingAs && scope && (
        <Panel className="px-4 py-1 sm:px-5">
          <ScopeList scope={scope} childName={viewingAs.childName} />
          <ChildPages studentId={viewingAs.studentId} scope={scope} />
        </Panel>
      )}

      {!canInvite ? null : invitesMigrated ? (
        <>
          <PendingInvites invites={invites} now={now} />

          {/* A native `<details>`, so a household that is already set up is not
              led by a form nobody is looking for — and the control costs
              nothing until it is opened. */}
          {!sharedHousehold && (
            <Panel className="p-5">
              <details className="group min-w-0">
                <summary
                  className="inline-flex min-h-11 cursor-pointer list-none items-center gap-1.5 font-semibold"
                  style={{ color: "var(--ac-ink)" }}
                >
                  <span className="group-open:hidden">Invite another parent</span>
                  <span className="hidden group-open:inline">Close</span>
                </summary>
                <div className="mt-3 border-t pt-3" style={{ borderColor: "var(--ac-line)" }}>
                  <InviteParentForm hasHousehold />
                </div>
              </details>
            </Panel>
          )}
        </>
      ) : (
        <NotMigrated what="Inviting a parent" />
      )}

      {households.some(
        (household) => parentAccess(household) === "manage" && household.members.some(isLinkedParent),
      ) && (
        <p className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
          You can change what a linked parent sees, or remove them, from their row above. It takes effect the next
          time they open a page.
        </p>
      )}
    </div>
  );
}
