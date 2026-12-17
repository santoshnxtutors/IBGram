"use client";

import Image from "next/image";
import Link from "next/link";
import { JoinAsTutorButton } from "./JoinAsTutorButton";
import { Globe, Mail, MapPin, MessageCircle, Phone } from "lucide-react";
import { usePathname } from "next/navigation";
import { CONTACT } from "@/lib/contact";

/**
 * Every link here is prefetch={false}, like the header's. A visible <Link>
 * prefetches its target, and this footer is on every public page with ~80
 * links: a visitor who scrolled to it fetched 160-320 route payloads they
 * mostly never opened. A click still navigates client-side.
 */
export function Footer({ countries = [] }: { countries?: ReadonlyArray<{ slug: string; name: string; flagCode: string }> }) {
  const pathname = usePathname();
  const isIgcsePage = pathname?.startsWith("/igcse");

  if (pathname === "/login" || pathname === "/signup") {
    return null;
  }

  return (
    <footer className="w-full surface-navy border-t border-border mt-12 md:mt-20 pt-12 md:pt-16 pb-8 relative overflow-hidden">
      {/* 🟢 Glow / Orange Glow Mix */}
      <div className="absolute top-[-20%] left-[-10%] w-[60vw] h-[600px] bg-primary/10 rounded-full blur-[120px] pointer-events-none" />
      <div className="absolute bottom-[-20%] right-[-10%] w-[60vw] h-[600px] bg-secondary/10 rounded-full blur-[120px] pointer-events-none" />

      <div className="container mx-auto px-4 md:px-6 relative z-10">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-x-8 gap-y-10 md:gap-y-12 mb-6">

          {/* Brand Column */}
          <div className="col-span-2 md:col-span-1">
            <Link prefetch={false} href="/" className="mb-6 inline-flex items-center gap-1">
              {/* alt="" because the brand name sits right beside it inside the same link. */}
              <Image src="/images/logo.png" alt="" width={40} height={40} className="size-10 rounded-lg" />
              <span className="text-2xl font-bold tracking-tight text-foreground"><span className="text-primary">IB</span> Gram</span>
            </Link>
            <p className="text-sm text-muted-foreground font-medium mb-6 leading-relaxed max-w-sm">
              {isIgcsePage
                ? "IGCSE tutoring support for Cambridge and Pearson Edexcel students, with tutor options reviewed by subject, schedule and learning mode."
                : "IB and IGCSE tutor matching for families who need syllabus-aware support, practical study tools and clear next steps."}
            </p>

            {/* Contact block */}
            <ul className="mb-6 space-y-2.5 text-sm font-medium text-muted-foreground">
              <li>
                <a
                  href={`tel:${CONTACT.phoneTel}`}
                  className="inline-flex items-center gap-2 hover:text-primary transition-colors"
                >
                  <Phone className="size-4 shrink-0 text-primary" aria-hidden />
                  {CONTACT.phoneDisplay}
                </a>
              </li>
              <li>
                <a
                  href={CONTACT.whatsappUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-2 hover:text-primary transition-colors"
                >
                  <MessageCircle className="size-4 shrink-0 text-primary" aria-hidden />
                  Chat on WhatsApp
                </a>
              </li>
              <li>
                <a
                  href={`mailto:${CONTACT.email}`}
                  className="inline-flex items-center gap-2 hover:text-primary transition-colors"
                >
                  <Mail className="size-4 shrink-0 text-primary" aria-hidden />
                  {CONTACT.email}
                </a>
              </li>
              <li>
                <a
                  href={CONTACT.mapUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-start gap-2 hover:text-primary transition-colors"
                >
                  <MapPin className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
                  <span className="leading-relaxed">
                    {CONTACT.addressLine1}, {CONTACT.addressLine2}, {CONTACT.addressCity},{" "}
                    {CONTACT.addressState} {CONTACT.addressPostal}
                  </span>
                </a>
              </li>
            </ul>

          </div>

          {/* Links Column 1: Custom for IGCSE */}
          <div>
            <p className="font-bold text-foreground mb-6 drop-shadow-sm">{isIgcsePage ? "IGCSE Curriculum" : "Programmes"}</p>
            <ul className="space-y-4 text-sm font-medium text-muted-foreground">
              {isIgcsePage ? (
                <>
                  <li><Link prefetch={false} href="/igcse/#subjects" className="hover:text-primary transition-colors">Cambridge Subjects</Link></li>
                  <li><Link prefetch={false} href="/igcse/#subjects" className="hover:text-primary transition-colors">Edexcel Specifications</Link></li>
                  <li><Link prefetch={false} href="/igcse/#igcse-tutors" className="hover:text-primary transition-colors">IGCSE Tutors</Link></li>
                  <li><Link prefetch={false} href="/igcse/#assessment" className="hover:text-primary transition-colors">Assessment Guide</Link></li>
                </>
              ) : (
                <>
                  <li><Link prefetch={false} href="/programmes/pyp" className="hover:text-primary transition-colors">Primary Years (PYP)</Link></li>
                  <li><Link prefetch={false} href="/programmes/myp" className="hover:text-primary transition-colors">Middle Years (MYP)</Link></li>
                  <li><Link prefetch={false} href="/programmes/dp" className="hover:text-primary transition-colors">Diploma (DP)</Link></li>
                  <li><Link prefetch={false} href="/programmes/cp" className="hover:text-primary transition-colors">Career-related (CP)</Link></li>
                  <li><Link prefetch={false} href="/igcse" className="hover:text-primary transition-colors italic">Cambridge IGCSE</Link></li>
                </>
              )}
            </ul>
          </div>

          {/* Links Column 2: Platform */}
          <div>
            <p className="font-bold text-foreground mb-6 drop-shadow-sm">Platform</p>
            <ul className="space-y-4 text-sm font-medium text-muted-foreground">
              <li><Link prefetch={false} href="/about-us" className="hover:text-primary transition-colors">About Us</Link></li>
              <li><Link prefetch={false} href="/igcse/" className="hover:text-primary transition-colors">IGCSE</Link></li>
              {/* The /gurgaon/ hub is the only page linking the ~700 Gurgaon landing pages; without a
                  sitewide link the whole tree is orphaned and Google leaves it "Discovered - not indexed". */}
              <li><Link prefetch={false} href="/gurgaon/" className="hover:text-primary transition-colors">Tutors in Gurgaon</Link></li>
              <li><Link prefetch={false} href="/mumbai/" className="hover:text-primary transition-colors">Tutors in Mumbai</Link></li>
              <li><Link prefetch={false} href="/india/" className="hover:text-primary transition-colors">Tutors in India</Link></li>
              <li><Link prefetch={false} href="/admissions/" className="hover:text-primary transition-colors">Admissions &amp; Test Prep</Link></li>
              <li><Link prefetch={false} href="/blog" className="hover:text-primary transition-colors">Blogs</Link></li>
              <li><Link prefetch={false} href="/resources/" className="hover:text-primary transition-colors">Mock papers and practice tests</Link></li>
              <li><Link prefetch={false} href="/payment/" className="hover:text-primary transition-colors">Payment</Link></li>
            </ul>
          </div>  

          {/* Support Column */}
          <div>
            <p className="font-bold text-foreground mb-6 drop-shadow-sm">Support</p>
            <ul className="space-y-4 text-sm font-medium text-muted-foreground">
              <li><Link prefetch={false} href="/contact-us" className="hover:text-primary transition-colors">Contact Us</Link></li>
              <li><Link prefetch={false} href="/#faq" className="hover:text-primary transition-colors">FAQs</Link></li>
              <li><Link prefetch={false} href="/#how-it-works" className="hover:text-primary transition-colors">How {isIgcsePage ? "IGCSE Prep" : "IB Gram"} Works</Link></li>
              <li><Link prefetch={false} href="/jobs" className="hover:text-primary transition-colors">Jobs</Link></li>
              <li><JoinAsTutorButton variant="link" className="text-left hover:text-primary transition-colors" /></li>
              {/* /teacher-pro/ is in the sitemap but nothing linked to it, so it had no way to be found. */}
              <li><Link prefetch={false} href="/teacher-pro/" className="hover:text-primary transition-colors">Teacher Pro</Link></li>
              <li><Link prefetch={false} href="/tutor-policy/" className="hover:text-primary transition-colors">Tutor Policy</Link></li>
              <li><Link prefetch={false} href="/privacy-policy/" className="hover:text-primary transition-colors">Privacy Policy</Link></li>
              <li><Link prefetch={false} href="/terms-and-conditions/" className="hover:text-primary transition-colors">Terms &amp; Conditions</Link></li>
            </ul>
          </div>

        </div>

        {countries.length > 0 && (
          <div className="border-t border-border pt-8 pb-6">
            <div>
              <span className="inline-flex items-center gap-2 text-[11px] font-black uppercase tracking-[0.22em] text-primary">
                <Globe className="size-4" aria-hidden />
                Global Tutoring
              </span>
              <h2 className="mt-2 text-xl font-black text-foreground">Find IB &amp; IGCSE Tutors by Country</h2>
            </div>
            {/* Fixed columns, not flex-wrap: equal-width cells keep the rows aligned instead of ragged. */}
            <ul className="mt-4 grid grid-cols-5 gap-x-2 gap-y-1 sm:grid-cols-6 md:grid-cols-8 md:gap-x-4 lg:grid-cols-10">
              {countries.map((country) => (
                <li key={country.slug}>
                  <Link
                    href={`/${country.slug}/`}
                    prefetch={false}
                    className="flex items-center gap-1 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:text-primary md:gap-1.5 md:text-xs"
                  >
                    {/* 32x24 PNGs from scripts/flags/build-footer-flags.mjs: the SVGs drew whole
                        coats of arms into this 16px chip (mx.svg alone is 156 KB). Lazy, and
                        unoptimized so they are plain static files, not image-optimizer work. */}
                    <Image
                      src={`/images/Countryflag/32x24/${country.flagCode}.png`}
                      alt=""
                      width={16}
                      height={12}
                      loading="lazy"
                      unoptimized
                      className="h-3 w-4 shrink-0 rounded-[2px] object-cover"
                    />
                    <span className="truncate">{country.name}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="border-t border-border pt-4 flex flex-col md:flex-row items-center justify-between gap-4 text-sm font-semibold text-muted-foreground">
          <p>©(2018-2026) IB Gram. All rights reserved.</p>
          <div className="flex flex-row flex-wrap items-center justify-center gap-x-2 gap-y-1 text-center text-[11px] md:gap-x-4 md:text-sm">
            <Link prefetch={false} href="/privacy-policy/" className="whitespace-nowrap hover:text-primary transition-colors">Privacy Policy</Link>
            <span>|</span>
            <Link prefetch={false} href="/terms-and-conditions/" className="whitespace-nowrap hover:text-primary transition-colors">Terms &amp; Conditions</Link>
            <span>|</span>
            <Link prefetch={false} href="/tutor-policy/" className="whitespace-nowrap hover:text-primary transition-colors">Tutor Policy</Link>
            <span>|</span>
            <span className="whitespace-nowrap">Independent tutoring platform</span>
          </div>
        </div>
      </div>
    </footer>
  );
}
