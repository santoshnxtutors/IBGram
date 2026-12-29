import Link from "next/link";
import type { ReactNode } from "react";

import "@/components/student/theme.css";
import "./glass.css";

/**
 * The frame for team licence pages. They sit outside the student and tutor
 * dashboards on purpose: a licence may be bought by a tutor, a school
 * account or a parent, and each dashboard turns the other account types away.
 */
export function LicenceShell({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  return (
    <div className="student-ui min-h-screen bg-[#f4f7fb] text-[#0b1530]">
      <header className="border-b border-[#e3eaf3] bg-white">
        <div className={`mx-auto flex h-14 items-center justify-between gap-4 px-5 ${wide ? "max-w-7xl" : "max-w-5xl"}`}>
          <Link href="/licences/" className="flex items-center gap-2 font-extrabold tracking-[-0.02em]">
            <span className="grid size-7 place-items-center rounded-lg rs-glass-on text-[13px]">IB</span>
            IBGram <span className="font-semibold text-[#5b6b86]">· Team licences</span>
          </Link>
          <Link href="/dashboard/" className="text-sm font-semibold text-[#1c47a8] hover:underline">
            My dashboard
          </Link>
        </div>
      </header>
      <main className={`mx-auto flex flex-col gap-6 px-5 py-8 ${wide ? "max-w-7xl" : "max-w-5xl"}`}>{children}</main>
    </div>
  );
}
