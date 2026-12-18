import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthFlow } from "@/components/auth/AuthFlow";
import { endedBySignInElsewhere, getServerUser } from "@/lib/auth/server";
import { dashboardPathForUser } from "@/lib/auth/types";
import { getSafeReturnTo } from "@/lib/return-to";

export const metadata: Metadata = {
  title: "Login",
  robots: {
    index: false,
    follow: false,
  },
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ returnTo?: string | string[] }>;
}) {
  const { returnTo } = await searchParams;
  // Already signed in: honour ?returnTo, else straight to the dashboard.
  const user = await getServerUser();
  if (user) redirect(getSafeReturnTo(Array.isArray(returnTo) ? returnTo[0] : returnTo) ?? dashboardPathForUser(user));
  const elsewhere = await endedBySignInElsewhere();
  return (
    <AuthFlow
      initialAuthType="login"
      notice={elsewhere ? "You were signed out because your account was signed in on another device. A student account works on one device at a time." : undefined}
    />
  );
}
