import { StatusDot } from "../../_ui/marks";
import { levelLabel, type StaffLevelName } from "../../_lib/capabilities";

/** "L2 · Manager", as a badge. Shared by the people list and the org chart. */
export function LevelBadge({ level }: { level: StaffLevelName }) {
  return (
    <span
      className="inline-flex items-center whitespace-nowrap rounded-[var(--ac-radius-sm)] px-1.5 py-0.5 text-[length:var(--ac-text-xs)] font-semibold"
      style={{ background: "var(--ac-navy-50)", color: "var(--ac-navy-700)" }}
    >
      {levelLabel(level)}
    </span>
  );
}

/** Active, paused or offboarded: the dot always ships with its word. */
export function StaffStatus({ status }: { status: string }) {
  return <StatusDot tone={status === "active" ? "ok" : status === "paused" ? "warn" : "danger"} label={status} />;
}
