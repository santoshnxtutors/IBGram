import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Link2Off, Users } from "lucide-react";

import { JoinButton, SwitchAccountButton } from "@/components/resources/JoinButton";
import { LicenceShell } from "@/components/resources/LicenceShell";
import { Panel } from "@/components/resources/suite/parts";
import { getServerUser } from "@/lib/auth/server";
import { seatInvite } from "@/lib/resources/licenses";
import { loginPath } from "@/lib/return-to";

/**
 * A learner's private join link from their teacher, school or group. It names
 * the course and who sent it; joining needs the account whose email was
 * invited. Nothing of the course itself is shown here.
 */

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Join a course", robots: { index: false, follow: false } };

export default async function JoinPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const user = await getServerUser();
  if (!user) redirect(loginPath(`/join/${token}/`));
  const invite = await seatInvite(token).catch(() => null);

  if (!invite) {
    return (
      <LicenceShell>
        <Panel className="mx-auto mt-6 max-w-lg p-8 text-center">
          <Link2Off aria-hidden className="mx-auto size-8 text-[#a32020]" />
          <h1 className="mt-3 text-xl font-extrabold">This join link does not work</h1>
          <p className="mt-1 text-[#41506b]">It may have been withdrawn or mistyped. Ask whoever sent it for a new one.</p>
        </Panel>
      </LicenceShell>
    );
  }
  if (invite.status === "active" && invite.userId === user.id) redirect(`/student/resources/${invite.product.slug}/`);

  const matches = user.email.trim().toLowerCase() === invite.email;
  return (
    <LicenceShell>
      <Panel className="mx-auto mt-6 w-full max-w-lg p-8">
        <span className="grid size-11 place-items-center rounded-xl bg-[#edf2fb] text-[#1c47a8]">
          <Users aria-hidden className="size-5" />
        </span>
        <p className="mt-4 font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-[#5b6b86]">You&rsquo;re invited</p>
        <h1 className="mt-1 text-[1.6rem] font-extrabold tracking-[-0.03em]">{invite.product.title.split(":")[0]}</h1>
        <p className="mt-1 text-[#41506b]">
          {invite.teacher ? `${invite.teacher} has` : "Your teacher has"} given you a login on <b>{invite.name}</b>. It is yours alone, with your own progress and mocks.
        </p>
        {invite.expired ? (
          <p className="mt-5 rounded-lg bg-[#fbf0e6] px-3 py-2 text-[13px] font-semibold text-[#7a3a06]">This join link has expired. Ask {invite.teacher ?? "your teacher"} to press Resend; a new link will arrive by email.</p>
        ) : invite.status === "active" ? (
          <p className="mt-5 rounded-lg bg-[#fdecec] px-3 py-2 text-[13px] font-semibold text-[#a32020]">This login has already been taken.</p>
        ) : matches ? (
          <JoinButton token={token} />
        ) : (
          <div className="mt-5 rounded-xl bg-[#fbf0e6] px-4 py-3 text-[14px] text-[#7a3a06]">
            <p className="font-bold">This invitation is for {invite.masked}.</p>
            <p className="mt-0.5">You are signed in with a different email. Sign out and sign in (or sign up) with the invited email to join.</p>
            <SwitchAccountButton token={token} />
          </div>
        )}
      </Panel>
    </LicenceShell>
  );
}
