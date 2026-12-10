import Link from "next/link";
import { redirect } from "next/navigation";

import { NotMigrated, PageTitle, Panel, ParentBand, Section, studentButton } from "@/components/student";
import { AccountSettings } from "@/components/dashboard/AccountSettings";
import { NotWhileViewing } from "@/components/dashboard/ViewingAs";
import { PersonAvatar } from "@/components/tutors/PersonAvatar";
import { getServerUser } from "@/lib/auth/server";
import { prisma } from "@/lib/db";
import { loginPath } from "@/lib/return-to";
import { deletionDateLabel, loadAccountExtras } from "@/lib/student/account-extras";
import { loadStudentAccount, loadStudentDevices } from "@/lib/student/account-loader";
import type { ContactWindow } from "@/lib/student/contact-window";
import { isMissingSchema } from "@/lib/student/payments";

import { ContactWindowForm } from "./_components/contact-window";
import { ChildSwitcher, FamilyPanel } from "./_components/family-panel";
import { DeletionForm } from "./_components/deletion-panel";
import { LanguageForm } from "./_components/language-form";
import { ChildConsentForm, ConsentList, DeletionPlanList, ExportManifest } from "./_components/privacy-panel";
import { ProfileStrength } from "./_components/ProfileStrength";
import { SecurityPanel } from "./_components/security-panel";

/**
 * Account (studentplan.md §5, Phase S6 — "Account, family, privacy").
 *
 * The sixth destination: "profile · parent & family · notifications · privacy
 * · security". S0 shipped the parts that were real then — who you are, how
 * complete your profile is, your password, and deleting your account. S6 adds
 * the household, what a linked parent may see about each child, what a data
 * download contains, what a deletion keeps and why, and what you have agreed
 * to.
 *
 * ## Why this became a server component
 *
 * Because the family and consent rows are read with the viewer's own id on the
 * server and never through a client fetch. There is no student-facing family
 * API, and the right way to not build one is to not need one — a parent-scope
 * decision taken in a browser is a parent-scope decision an attacker can edit.
 * Only what is typed into or pressed ships to the browser — `ProfileStrength`,
 * the parent invite, and the contact window — and each file says why.
 *
 * ## Where parent scoping is decided
 *
 * Not here. `?child=` goes to `loadStudentAccount`, which hands it to
 * `parentScope` and returns nothing at all for a child who is not this
 * viewer's — no name, no household, no avatar. This file renders the verdict;
 * it never computes one, and it has no branch that could widen one. The links
 * on to a child's classes (with their shared lesson notes) and payments are
 * offered from the same verdict, and each of those pages asks the rules again.
 *
 * ## What is deliberately not duplicated
 *
 * Notification preferences are Phase S4's and live with Messages, so this page
 * links to them. The password and delete-account forms are the shared
 * `AccountSettings`; a second copy of "delete my account" is the last thing
 * this repo needs. The privacy surfaces are always keyed to the VIEWER — a
 * parent cannot download a child's archive or delete a child's account from
 * here.
 *
 * `/student/settings` redirects here: one Account destination, not two doors
 * onto the same account with different names.
 */
export const dynamic = "force-dynamic";

/**
 * The viewer's own calling window, and whether they have a profile to keep it
 * on. Always the viewer's: a parent who switched to a child sets their own.
 */
async function contactWindowOf(
  userId: string,
): Promise<{ migrated: boolean; hasProfile: boolean; saved: ContactWindow | null }> {
  try {
    const row = await prisma.studentProfile.findUnique({
      where: { userId },
      select: { contactFrom: true, contactUntil: true, contactTimezone: true },
    });
    return {
      migrated: true,
      hasProfile: row !== null,
      saved:
        row?.contactFrom && row.contactUntil && row.contactTimezone
          ? { from: row.contactFrom, until: row.contactUntil, timeZone: row.contactTimezone }
          : null,
    };
  } catch (error) {
    if (isMissingSchema(error)) return { migrated: false, hasProfile: false, saved: null };
    throw error;
  }
}

export default async function StudentAccountPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const asked = Array.isArray(params.child) ? params.child[0] : params.child;

  const user = await getServerUser();
  if (!user) {
    // Back to the same child after signing in. A parent who opened a child's
    // page from a link would otherwise land on their own account and have to
    // find the child again.
    redirect(loginPath(asked ? `/student/account/?child=${encodeURIComponent(asked)}` : "/student/account/"));
  }

  /**
   * One instant for the whole page, passed down.
   *
   * Membership dates, invite deadlines and consent withdrawals are all
   * compared against it, and a second `new Date()` further down could put a
   * membership on one side of a boundary in one block and the other side in
   * the next. Nothing below this line reads a clock.
   */
  const now = new Date();
  const [account, contact, devices, extras] = await Promise.all([
    loadStudentAccount(user.id, asked ?? null, now),
    contactWindowOf(user.id),
    loadStudentDevices(user.id, now),
    loadAccountExtras(user.id),
  ]);

  const fullName = [user.firstName, user.lastName].filter(Boolean).join(" ");

  return (
    <div className="flex min-w-0 flex-col gap-7">
      {/* Whose data is on screen, before anything else on it. Renders nothing
          when the viewer is the student. */}
      <ParentBand
        childName={account.viewingAs?.childName ?? (account.viewingAs ? "your child" : null)}
        switcher={
          account.children.length > 1 ? (
            <ChildSwitcher options={account.children} current={account.viewingAs?.studentId ?? null} />
          ) : undefined
        }
      />

      <PageTitle title="Account" lede="Who you are, who can see your record, and what we hold about you." />

      <Section
        label="You"
        action={
          <Link href="/student/profile" {...studentButton("ghost")}>
            Edit profile
          </Link>
        }
      >
        <Panel className="p-4">
          <div className="flex flex-wrap items-center gap-4">
            <PersonAvatar
              src={user.avatarUrl}
              name={fullName || user.email || "Student"}
              className="size-14 shrink-0 text-xl"
            />
            <div className="min-w-0 flex-1">
              <p className="min-w-0 truncate font-semibold" style={{ color: "var(--ac-ink)" }}>
                {fullName || "Your name is not set"}
              </p>
              <p className="min-w-0 truncate text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
                {user.email}
              </p>
            </div>
          </div>
          <NotWhileViewing what="Profile strength">
            <ProfileStrength />
          </NotWhileViewing>
        </Panel>
      </Section>

      <Section label="Parent and family">
        <FamilyPanel
          migrated={account.migrated}
          invitesMigrated={account.invitesMigrated}
          households={account.households}
          invites={account.invites}
          options={account.children}
          viewingAs={account.viewingAs}
          scope={account.scope}
          refusedChild={account.refusedChild}
          now={now.getTime()}
        />
        {account.viewingAs && (
          <div className="mt-4">
            <ChildConsentForm
              childId={account.viewingAs.studentId}
              childName={account.viewingAs.childName}
              status={account.childConsent}
            />
          </div>
        )}
      </Section>

      <Section label="Alerts and reminders">
        <Panel className="px-4 py-4">
          <p className="max-w-[62ch]" style={{ color: "var(--ac-ink-2)" }}>
            How we reach you about classes, homework and payments is set with your messages, beside the threads
            the alerts are about.
          </p>
          <div className="mt-3.5">
            <Link href="/student/messages" {...studentButton("ghost")}>
              Messages and alerts
            </Link>
          </div>
        </Panel>
      </Section>

      <Section label="Language">
        <LanguageForm migrated={extras.migrated} current={extras.preferredLanguage} />
      </Section>

      <Section label="When we may call">
        {contact.migrated ? (
          <ContactWindowForm saved={contact.saved} hasProfile={contact.hasProfile} />
        ) : (
          <NotMigrated what="Calling preferences" />
        )}
      </Section>

      <Section label="A copy of your data">
        <ExportManifest manifest={account.dataExport} />
      </Section>

      <Section label="What you have agreed to">
        <ConsentList state={account.consents} migrated={account.consentsMigrated} />
      </Section>

      {/* The plan sits directly above the form that acts on it. A student who
          reads what is kept only after confirming has not been told. */}
      <Section label="Before you delete your account">
        <div className="flex min-w-0 flex-col gap-4">
          <DeletionPlanList plan={account.deletion} scheduled={extras.migrated} />
          <DeletionForm
            migrated={extras.migrated}
            scheduledLabel={extras.deletionScheduledFor ? deletionDateLabel(extras.deletionScheduledFor, extras.timeZone) : null}
          />
        </div>
      </Section>

      {/* The new-device alert links here. Always the viewer's own devices. */}
      <div id="security" className="scroll-mt-20">
        <Section label="Sign-in and security">
          <div className="flex flex-col gap-5">
            {devices ? (
              <SecurityPanel
                devices={devices.map((device) => ({ ...device, createdAt: device.createdAt.toISOString() }))}
              />
            ) : (
              <NotMigrated what="Your signed-in devices" />
            )}
            {/* Deleting is the 30-day form above; this keeps the password card. */}
            <NotWhileViewing what="Password settings">
              <AccountSettings showDelete={false} />
            </NotWhileViewing>
          </div>
        </Section>
      </div>
    </div>
  );
}
