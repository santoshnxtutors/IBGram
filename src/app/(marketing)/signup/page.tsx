import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthFlow } from "@/components/auth/AuthFlow";
import { getServerUser } from "@/lib/auth/server";
import { dashboardPathForUser } from "@/lib/auth/types";
import { getSafeReturnTo } from "@/lib/return-to";

export const metadata: Metadata = {
  title: "Sign Up",
  robots: {
    index: false,
    follow: false,
  },
};

// ?role=tutor (from /join-as-tutor) or ?role=student skips the role picker.
export default async function SignupPage({
  searchParams,
}: {
  searchParams: Promise<{ role?: string; returnTo?: string | string[] }>;
}) {
  const { role, returnTo } = await searchParams;
  // Already signed in: honour ?returnTo, else straight to the dashboard.
  const user = await getServerUser();
  if (user) redirect(getSafeReturnTo(Array.isArray(returnTo) ? returnTo[0] : returnTo) ?? dashboardPathForUser(user));
  return <AuthFlow initialAuthType="signup" initialRole={role === "tutor" || role === "student" ? role : undefined} />;
}
