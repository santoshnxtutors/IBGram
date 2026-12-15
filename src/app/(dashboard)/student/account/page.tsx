import Link from "next/link";
import { redirect } from "next/navigation";

import { JumpBar, NotMigrated, PageTitle, Panel, ParentBand, Section, studentButton } from "@/components/student";
import { AccountSettings } from "@/components/dashboard/AccountSettings";
import { TimeZoneSetting } from "@/components/dashboard/TimeZoneSetting";
import { NotWhileViewing } from "@/components/dashboard/ViewingAs";
import { getServerUser } from "@/lib/auth/server";
import { prisma } from "@/lib/db";
import { loginPath } from "@/lib/return-to";
import { deletionDateLabel, loadAccountExtras } from "@/lib/student/account-extras";
import { loadStudentAccount, loadStudentDevices } from "@/lib/student/account-loader";
import type { ContactWindow } from "@/lib/student/contact-window";
import { loadMyZone } from "@/lib/sessions/student-zones";
import { isMissingSchema } from "@/lib/student/payments";

import { Avatar } from "./_components/avatar";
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
 * Coming back to this tab within 30 seconds reuses the copy the browser already
 * has instead of waiting on the server again. Anything the student changes runs
 * a server action that calls revalidatePath, which drops the copy.
 */
export const unstable_dynamicStaleTime = 30;

/**
 * The sections, in the order people look for them (docs/designstudent.md §7):
 * who you are and how you sign in first, deleting the account last. `chip` is
 * the short form for the phone's jump bar.
 */
const SECTIONS = [
  { id: "you", label: "You", chip: "You" },
  { id: "security", label: "Sign-in and security", chip: "Sign-in" },
  { id: "family", label: "Parent and family", chip: "Family" },
  { id: "alerts", label: "Alerts and reminders", chip: "Alerts" },
  { id: "language", label: "Language", chip: "Language" },
  { id: "time-zone", label: "Time zone", chip: "Time zone" },
  { id: "calling", label: "When we may call", chip: "Calls" },
  { id: "your-data", label: "A copy of your data", chip: "Your data" },
  { id: "agreements", label: "What you have agreed to", chip: "Agreements" },
  { id: "delete-account", label: "Delete account", chip: "Delete account" },
] as const;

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
  const [account, contact, devices, extras, zone] = await Promise.all([
    loadStudentAccount(user.id, asked ?? null, now),
    contactWindowOf(user.id),
    loadStudentDevices(user.id, now),
    loadAccountExtras(user.id),
    loadMyZone(user.id),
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

      {/* Below 1024px the sections are chips that stick under the top bar;
          from 1024px they are a list that stays beside the page. */}
      <JumpBar links={SECTIONS.map(({ id, chip }) => ({ id, label: chip }))} className="lg:hidden" />

      <div className="grid min-w-0 gap-8 lg:grid-cols-[11rem_minmax(0,1fr)]">
        <nav aria-label="Account sections" className="hidden lg:sticky lg:top-8 lg:block lg:self-start">
          <ul className="flex flex-col gap-0.5">
            {SECTIONS.map((section) => (
              <li key={section.id}>
                <a
                  href={`#${section.id}`}
                  className="flex min-h-11 items-center rounded-[var(--ac-radius-sm)] px-3 text-[length:var(--ac-text-sm)] font-semibold transition-colors hover:bg-[var(--ac-surface)]"
                  style={{ color: section.id === "delete-account" ? "var(--ac-danger)" : "var(--ac-ink-2)" }}
                >
                  {section.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>

        <div className="flex min-w-0 flex-col gap-10">
          <Section
            id="you"
            label="You"
            action={
              <Link href="/student/profile" {...studentButton("ghost")}>
                Edit profile
              </Link>
            }
          >
            <Panel className="p-5 sm:p-6">
              <div className="flex min-w-0 items-center gap-4">
                <Avatar src={user.avatarUrl} name={fullName || user.email || "Student"} className="size-14 text-lg" />
                <div className="min-w-0 flex-1">
                  <p className="text-[length:var(--ac-text-lg)] font-bold" style={{ color: "var(--ac-ink)" }}>
                    {fullName || "Your name is not set"}
                  </p>
                  {/* Wraps rather than truncates: a long address is still the whole address. */}
                  <p
                    className="mt-0.5 text-[length:var(--ac-text-sm)] [overflow-wrap:anywhere]"
                    style={{ color: "var(--ac-ink-3)" }}
                  >
                    {user.email}
                  </p>
                </div>
              </div>
              <NotWhileViewing what="Profile strength">
                <ProfileStrength />
              </NotWhileViewing>
            </Panel>
          </Section>

          {/* The new-device alert links here. Always the viewer's own devices. */}
          <Section id="security" label="Sign-in and security">
            <div className="flex flex-col gap-5">
              {devices ? (
                <SecurityPanel
                  devices={devices.map((device) => ({ ...device, createdAt: device.createdAt.toISOString() }))}
                />
              ) : (
                <NotMigrated what="Your signed-in devices" />
              )}
              {/* Deleting is the 30-day form at the foot of the page; this keeps the password card. */}
              <NotWhileViewing what="Password settings">
                <AccountSettings showDelete={false} />
              </NotWhileViewing>
            </div>
          </Section>

          <Section id="family" label="Parent and family">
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

          <Section id="alerts" label="Alerts and reminders">
            <Panel className="p-5">
              <p className="max-w-[62ch]" style={{ color: "var(--ac-ink-2)" }}>
                How we reach you about classes, homework and payments is set in Messages, beside the conversations
                the alerts are about.
              </p>
              <div className="mt-4">
                <Link href="/student/messages" {...studentButton("ghost")}>
                  Messages and alerts
                </Link>
              </div>
            </Panel>
          </Section>

          <Section id="language" label="Language">
            <LanguageForm migrated={extras.migrated} current={extras.preferredLanguage} />
          </Section>

          {/* Where you are, so a tutor in another country books on your clock. */}
          <Section id="time-zone" label="Time zone">
            <NotWhileViewing what="Time zone">
              <Panel className="p-5">
                <TimeZoneSetting
                  saved={zone}
                  who="student"
                  field={{
                    className:
                      "min-h-11 w-full rounded-[var(--ac-radius-sm)] border px-3 outline-none focus:border-[var(--ac-azure-500)]",
                    style: { borderColor: "var(--st-line-input)", background: "var(--ac-surface)", color: "var(--ac-ink)" },
                  }}
                  button={studentButton("ghost")}
                />
              </Panel>
            </NotWhileViewing>
          </Section>

          <Section id="calling" label="When we may call">
            {contact.migrated ? (
              <ContactWindowForm saved={contact.saved} hasProfile={contact.hasProfile} />
            ) : (
              <NotMigrated what="Calling preferences" />
            )}
          </Section>

          <Section id="your-data" label="A copy of your data">
            <ExportManifest manifest={account.dataExport} />
          </Section>

          <Section id="agreements" label="What you have agreed to">
            <ConsentList state={account.consents} migrated={account.consentsMigrated} />
          </Section>

          {/**
           * Last, and edged in red: the one thing on this page that cannot be
           * taken back once its window closes. The plan sits directly above
           * the form that acts on it — a student who reads what is kept only
           * after confirming has not been told.
           */}
          <section
            id="delete-account"
            aria-labelledby="delete-account-heading"
            className="min-w-0 scroll-mt-28 rounded-[var(--ac-radius)] border p-5 sm:p-6"
            style={{ borderColor: "var(--ac-danger)", background: "var(--ac-surface)", boxShadow: "var(--st-shadow-1)" }}
          >
            <h2 id="delete-account-heading" className="st-h2" style={{ color: "var(--ac-danger)" }}>
              Danger zone
            </h2>
            <p className="mt-1 max-w-[62ch]" style={{ color: "var(--ac-ink-2)" }}>
              Deleting your account. Read what goes and what is kept before you confirm.
            </p>
            <div className="mt-5 flex min-w-0 flex-col gap-6">
              <DeletionPlanList plan={account.deletion} scheduled={extras.migrated} />
              <DeletionForm
                migrated={extras.migrated}
                scheduledLabel={
                  extras.deletionScheduledFor ? deletionDateLabel(extras.deletionScheduledFor, extras.timeZone) : null
                }
              />
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
