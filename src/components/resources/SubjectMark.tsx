import { Atom, BookOpen, Dna, FlaskConical, Sigma, type LucideIcon } from "lucide-react";

import { cn } from "@/lib/utils";

/** Each subject keeps one mark and one colour wherever its course appears. Every ink is 5:1 or better on its tint. */
const SUBJECTS: Record<string, { icon: LucideIcon; ink: string; tint: string }> = {
  Mathematics: { icon: Sigma, ink: "#1c47a8", tint: "#eaf1ff" },
  Biology: { icon: Dna, ink: "#14683a", tint: "#e6f6ec" },
  Chemistry: { icon: FlaskConical, ink: "#74389c", tint: "#f5ecfb" },
  Physics: { icon: Atom, ink: "#0b6173", tint: "#e2f4f7" },
};
const OTHER_SUBJECT = { icon: BookOpen, ink: "#1c47a8", tint: "#eaf1ff" };

export function SubjectMark({ item, large = false, className }: { item: { subject: string | null }; large?: boolean; className?: string }) {
  const { icon: Icon, ink, tint } = SUBJECTS[item.subject ?? ""] ?? OTHER_SUBJECT;
  return (
    <span
      aria-hidden
      className={cn("grid shrink-0 place-items-center rounded-[var(--ac-radius-sm,0.625rem)]", large ? "size-13" : "size-11", className)}
      style={{ background: tint, color: ink }}
    >
      <Icon className={large ? "size-6" : "size-5"} />
    </span>
  );
}
