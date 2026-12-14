import Link from "next/link";

const TABS = [
  { key: "consulting", label: "Consulting", href: "/admissions/" },
  { key: "test-prep", label: "Test prep", href: "/admissions/test-prep/" },
  { key: "success-stories", label: "Success stories", href: "/admissions/success-stories/" },
] as const;

/** Section switcher shared by the three admissions pages. Equal-width segments, so it never scrolls sideways on a phone. */
export function AdmissionsSubnav({ active }: { active: (typeof TABS)[number]["key"] }) {
  return (
    <nav aria-label="Admissions sections" className="px-4 pt-4 sm:px-6">
      <div className="no-accent-cycle mx-auto grid w-full max-w-md grid-cols-3 gap-1 rounded-2xl border border-border bg-card p-1 shadow-[0_1px_2px_rgba(11,21,48,0.05)]">
        {TABS.map((tab) => {
          const isActive = tab.key === active;
          return (
            <Link
              key={tab.key}
              href={tab.href}
              aria-current={isActive ? "page" : undefined}
              className={`flex h-10 items-center justify-center rounded-xl px-2 text-center text-[13px] font-semibold leading-tight transition-colors sm:text-sm ${
                isActive
                  ? "bg-primary text-primary-foreground shadow-[0_6px_16px_-8px_rgba(28,71,168,0.7)]"
                  : "text-foreground/65 hover:bg-accent hover:text-primary"
              }`}
            >
              {tab.label}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
