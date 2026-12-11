import { PersonAvatar } from "@/components/tutors/PersonAvatar";
import { cn } from "@/lib/utils";

/**
 * The account holder's face: their photo, or their initials on a quiet well.
 *
 * The photo goes through `PersonAvatar`, which handles a broken image URL.
 * Without one, initials in navy rather than that component's gradient
 * fallback: the student surface has one accent and no gradients. Shared by
 * Account and Profile.
 */
export function Avatar({ src, name, className }: { src?: string | null; name: string; className: string }) {
  if (src) return <PersonAvatar src={src} name={name} className={className} />;

  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");

  return (
    <span
      aria-hidden
      className={cn("grid shrink-0 place-items-center rounded-full font-bold", className)}
      style={{ background: "var(--ac-surface-2)", color: "var(--ac-navy-700)" }}
    >
      {initials || "?"}
    </span>
  );
}
