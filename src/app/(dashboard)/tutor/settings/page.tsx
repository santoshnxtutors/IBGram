import { AccountSettings } from "@/components/dashboard/AccountSettings";
import { TimeZoneSetting } from "@/components/dashboard/TimeZoneSetting";
import { NotWhileViewing } from "@/components/dashboard/ViewingAs";
import { PageTitle, Panel, Section, tutorButton, tutorField } from "@/components/tutor";
import { getServerUser } from "@/lib/auth/server";
import { loadMyZone } from "@/lib/sessions/student-zones";
import { deletionNotice } from "@/lib/tutor/account-deletion";
import { loadBankDetails } from "../_lib/t1-actions";
import { loadDeletionState } from "../_lib/deletion-data";

import { DeletionPanel } from "./AccountDeletion";

import { BankDetails } from "./BankDetails";
import { Visibility } from "./Visibility";

export const dynamic = "force-dynamic";

/**
 * Visibility first, money second, sign-in last — the order tutors come here in.
 *
 * A server component so the bank card knows on the FIRST paint whether details
 * are on file. Reading that over a fetch would flash "add your bank details"
 * at a tutor who added them months ago, which is the kind of small lie that
 * costs a support email.
 *
 * Only `default` and `dynamic` are exported from this file.
 */
export default async function TutorSettingsPage() {
  const user = await getServerUser();
  const [{ account, migrated }, deletion, zone] = await Promise.all([
    loadBankDetails(),
    loadDeletionState(),
    user ? loadMyZone(user.id) : null,
  ]);
  const notice = deletionNotice(deletion.scheduledFor, new Date());

  return (
    <div className="flex flex-col gap-6 md:gap-8">
      <PageTitle
        title="Settings"
        lede="Whether students can find you, your time zone, where your payouts go, and how you sign in."
      />

      <Section label="Your visibility">
        <NotWhileViewing what="Profile visibility">
          <Visibility />
        </NotWhileViewing>
      </Section>

      <Section label="Time zone">
        <NotWhileViewing what="Time zone">
          <Panel className="p-5">
            <TimeZoneSetting saved={zone} who="tutor" field={tutorField()} button={tutorButton("ghost")} />
          </Panel>
        </NotWhileViewing>
      </Section>

      <Section label="Bank details">
        <BankDetails account={account} migrated={migrated} />
      </Section>

      <Section label="Account">
        <NotWhileViewing what="Password settings">
          <AccountSettings showDelete={false} />
        </NotWhileViewing>
      </Section>

      <Section label="Delete account">
        {/* The anchor /tutor/policy links to. */}
        <div id="delete-account" className="scroll-mt-20">
          <DeletionPanel migrated={deletion.migrated} sentence={notice?.sentence ?? null} />
        </div>
      </Section>
    </div>
  );
}
