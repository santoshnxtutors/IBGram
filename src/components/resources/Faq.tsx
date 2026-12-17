import Link from "next/link";
import { ChevronDown, Mail, MessageCircle, PenLine } from "lucide-react";

import { CONTACT } from "@/lib/contact";

/**
 * The Resources FAQ: questions on the right, and on the left, sticky on wide
 * screens, the three ways out of doubt (a real question to try, WhatsApp, and
 * email). Native <details> sharing one `name`, so one answer is open at a
 * time with no script; the first starts open so the section never reads as
 * a wall of closed rows. Server-rendered: every answer is in the HTML.
 */
export function ResourceFaq({
  id,
  title,
  lead,
  faqs,
  tryHref = "/resources/#try",
}: {
  id: string;
  title: string;
  lead: string;
  faqs: { q: string; a: string }[];
  tryHref?: string;
}) {
  const whatsapp = `https://wa.me/${CONTACT.whatsappDigits}?text=${encodeURIComponent("Hi IBGram, I have a question about IBGram Resources.")}`;
  const help = [
    { href: tryHref, icon: PenLine, label: "Try a real question", note: "Free, marked as you type" },
    { href: whatsapp, icon: MessageCircle, label: "WhatsApp us", note: CONTACT.phoneDisplay, external: true },
    { href: `mailto:${CONTACT.email}?subject=${encodeURIComponent("IBGram Resources")}`, icon: Mail, label: "Email us", note: CONTACT.email },
  ];

  return (
    <div className="no-accent-cycle grid gap-10 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] lg:gap-14">
      <div className="lg:sticky lg:top-24 lg:self-start">
        <p className="font-mono text-[12px] font-semibold uppercase tracking-[0.16em] text-primary">Questions</p>
        <h2 id={id} className="mt-2 text-[clamp(1.9rem,1.2rem+2vw,2.9rem)] font-extrabold leading-[1.05] tracking-[-0.035em] text-foreground text-balance">
          {title}
        </h2>
        <p className="mt-4 max-w-md text-[15px] leading-relaxed text-muted-foreground">{lead}</p>
        <div className="mt-7 max-w-md overflow-hidden rounded-2xl border border-border bg-card">
          <p className="border-b border-border px-5 py-3 text-[13px] font-bold text-foreground">Still deciding?</p>
          <ul className="divide-y divide-border">
            {help.map((row) => (
              <li key={row.label}>
                <Link
                  href={row.href}
                  {...(row.external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
                  className="group flex items-center gap-3.5 px-5 py-3.5 transition-colors hover:bg-background"
                >
                  <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-foreground text-background">
                    <row.icon aria-hidden className="size-4" />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-[14px] font-bold text-foreground group-hover:underline">{row.label}</span>
                    <span className="block truncate text-[12px] font-medium text-muted-foreground">{row.note}</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      </div>

      <div className="space-y-2.5">
        {faqs.map((faq, i) => (
          <details
            key={faq.q}
            name={`${id}-faq`}
            open={i === 0}
            className="rs-faq group rounded-2xl border border-border bg-card transition-[border-color,box-shadow] open:border-foreground/20 open:shadow-[0_18px_40px_-30px_rgba(15,35,80,0.5)]"
          >
            <summary className="flex cursor-pointer list-none items-center justify-between gap-4 px-5 py-4 text-[16px] font-bold leading-snug text-foreground sm:px-6 [&::-webkit-details-marker]:hidden">
              {faq.q}
              <span
                aria-hidden
                className="grid size-8 shrink-0 place-items-center rounded-full border border-border text-foreground transition-[transform,background-color,color] group-open:rotate-180 group-open:border-foreground group-open:bg-foreground group-open:text-background"
              >
                <ChevronDown className="size-4" />
              </span>
            </summary>
            <p className="rs-faq-answer max-w-[68ch] px-5 pb-5 text-[15px] leading-relaxed text-muted-foreground sm:px-6">{faq.a}</p>
          </details>
        ))}
      </div>
    </div>
  );
}
