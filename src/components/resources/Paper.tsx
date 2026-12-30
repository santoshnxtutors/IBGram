import Image from "next/image";
import type { ReactNode } from "react";

import { CONTACT } from "@/lib/contact";

/**
 * The IBGram paper: the sheet every resource is printed on, on screen and on
 * paper. The logo and title across the top, a faint diagonal "ibgram" over
 * the page, and the site, the edition and the contact line along the foot, as
 * on the printed IBGram booklets. Presentational: safe in a server or client
 * component. Print (Ctrl+P) gives the sheet alone; see resources.css.
 */
export function Paper({
  title,
  subtitle,
  licensee,
  children,
  className,
}: {
  /** Top right, navy: "Logarithms", "IB Maths AA SL · Paper 1". */
  title: ReactNode;
  /** Under it, orange: "Mock paper · Student edition". */
  subtitle?: ReactNode;
  /** "Licensed to …" in the foot, when a signed-in buyer is reading. */
  licensee?: string | null;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={`rs-paper ${className ?? ""}`}>
      <header className="rs-paper-head">
        <Image src="/images/ibgram-mark.png" alt="IBGram" width={96} height={54} className="h-auto w-[84px] sm:w-[96px]" />
        <div className="min-w-0 text-right">
          <p className="rs-paper-title">{title}</p>
          {subtitle && <p className="rs-paper-sub">{subtitle}</p>}
        </div>
      </header>
      <div className="rs-paper-body">{children}</div>
      <footer className="rs-paper-foot">
        <span>www.ibgram.com</span>
        <span className="hidden truncate sm:block">{licensee ? `Licensed to ${licensee}` : "IBGram Resources"}</span>
        <span>WhatsApp / Call {CONTACT.phoneDisplay}</span>
      </footer>
    </div>
  );
}

/** A light band heading, the small brown word above the title: "Overview / Coverage map and syllabus". */
export function PaperBand({ eyebrow, title, id }: { eyebrow?: ReactNode; title: ReactNode; id?: string }) {
  return (
    <div className="rs-band" id={id}>
      {eyebrow && <p className="rs-band-eyebrow">{eyebrow}</p>}
      <h2 className="rs-band-title">{title}</h2>
    </div>
  );
}

/** The apricot-edged note: "Syllabus alignment", "Exam tip". */
export function PaperNote({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <aside className="rs-note">
      <p className="rs-note-title">{title}</p>
      <div className="rs-note-body">{children}</div>
    </aside>
  );
}
