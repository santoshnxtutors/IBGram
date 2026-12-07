"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

/**
 * The four teaching surfaces, as one strip under the page title.
 *
 * They live under the "Classes" tab rather than as four more bottom tabs:
 * `TUTOR_TABS` is the first five of `TUTOR_NAV` by design, and a six-tab bar
 * at 360px gives every destination a 60px target. One tap to Classes and one
 * tap along this strip is two taps to any of them, with the targets a thumb
 * can actually hit.
 *
 * Horizontally scrollable below 480px with the scrollbar hidden — four items
 * at a 44px height do not fit a 360px screen, and shrinking the labels to make
 * them fit is how a control becomes unhittable.
 */
const TEACHING: Array<{ href: string; label: string }> = [
  { href: "/tutor/schedule", label: "Timetable" },
  { href: "/tutor/attendance", label: "Attendance" },
  { href: "/tutor/notes", label: "Lesson notes" },
  // Submissions waiting for a mark. Reachable before only from the note desk.
  { href: "/tutor/homework", label: "Homework" },
  { href: "/tutor/availability", label: "Availability" },
  // T3's plans and resources. Fifth rather than a sixth bottom tab for the
  // reason in the comment above: the strip scrolls, the tab bar cannot.
  { href: "/tutor/library", label: "My library" },
];

export function TeachingNav() {
  const pathname = usePathname() ?? "";

  return (
    <nav aria-label="Teaching" className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      <ul className="flex min-w-max gap-1">
        {TEACHING.map((item) => {
          const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
          return (
            <li key={item.href}>
              <Link
                href={item.href}
                aria-current={active ? "page" : undefined}
                className="inline-flex min-h-11 items-center rounded-[var(--ac-radius-sm)] border px-3.5 text-[length:var(--ac-text-sm)] font-semibold transition-colors"
                style={
                  active
                    ? { background: "var(--ac-navy-50)", borderColor: "var(--ac-navy-500)", color: "var(--ac-navy-700)" }
                    : { background: "var(--ac-surface)", borderColor: "var(--ac-line)", color: "var(--ac-ink-2)" }
                }
              >
                {item.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
