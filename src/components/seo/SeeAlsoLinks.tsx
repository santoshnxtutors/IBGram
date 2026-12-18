import Link from "next/link";
import type { SeeAlsoLink } from "@/lib/seo/search-targets";

/**
 * The pages a search family belongs to, linked under the hero with the exact phrase people
 * type. Google rotated up to 115 of our pages through one query ("ib tutor in gurgaon") because
 * nothing said which one was the main page; these links say it, without removing or
 * canonicalising anything.
 */
export function SeeAlsoLinks({ links, className = "" }: { links: SeeAlsoLink[]; className?: string }) {
  if (links.length === 0) return null;
  return (
    <nav aria-label="Main pages for this search" className={`flex flex-wrap items-center gap-2 text-sm ${className}`}>
      <span className="font-semibold text-muted-foreground">See also:</span>
      {links.map((link) => (
        <Link
          key={link.href}
          href={link.href}
          prefetch={false}
          className="rounded-full border border-border bg-card px-3 py-1 font-semibold text-foreground/85 transition-colors hover:border-primary/50 hover:text-primary"
        >
          {link.label}
        </Link>
      ))}
    </nav>
  );
}
