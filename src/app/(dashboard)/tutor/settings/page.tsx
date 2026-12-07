import { AccountSettings } from "@/components/dashboard/AccountSettings";
import { PageTitle, Section } from "@/components/tutor";
import { loadBankDetails } from "../_lib/t1-actions";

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
  const { account, migrated } = await loadBankDetails();

  return (
    <div className="flex flex-col gap-7">
      <PageTitle
        title="Settings"
        lede="Whether students can find you, where your payouts go, and how you sign in."
      />

      <Section label="Your visibility">
        <Visibility />
      </Section>

      <Section label="Bank details">
        <BankDetails account={account} migrated={migrated} />
      </Section>

      <Section label="Account">
        <AccountSettings />
      </Section>
    </div>
  );
}
