import type { StaffContext } from "../_lib/access";
import { ViewAsButton } from "./ViewAsButton";

/**
 * The View-as control for a record page, or nothing for someone who may not
 * use it. Takes the page's own staff context rather than loading one, so it is
 * a plain component: record pages are rendered with renderToString in tests,
 * which cannot render an async one. The start route checks all of it again.
 */
export function ViewAs({
  ctx,
  userId,
  label,
  returnTo,
}: {
  ctx: Pick<StaffContext, "level" | "capabilities"> | null;
  userId: string;
  label: string;
  returnTo: string;
}) {
  if (!ctx || (ctx.level !== "owner" && ctx.level !== "lead") || !ctx.capabilities.has("impersonate")) return null;
  // startImpersonation refuses anyone who cannot see money: the student or tutor
  // screens show fees, so the button is not offered either.
  if (!ctx.capabilities.has("money.view")) return null;
  return (
    <ViewAsButton
      targetUserId={userId}
      targetLabel={label}
      returnTo={returnTo}
      mayWrite={ctx.capabilities.has("impersonate.write")}
    />
  );
}
