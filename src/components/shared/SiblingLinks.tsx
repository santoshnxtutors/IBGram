import Link from "next/link";

/**
 * Crawlable links to a page's siblings, for page sets that have no related block of their own
 * (tutor profiles, tutor reach pages). Fed from `ringNeighbours`, so every page in the set is the
 * target of as many links as each page shows. An empty list renders nothing, which is what a
 * database-backed list comes back as when the read fails.
 */
export function SiblingLinks({
  heading,
  links,
  className = "",
}: {
  heading: string;
  links: Array<{ href: string; label: string }>;
  className?: string;
}) {
  if (links.length === 0) return null;

  return (
    <nav aria-label={heading} className={`border-t border-border pt-8 ${className}`}>
      <h2 className="mb-4 text-[11px] font-black uppercase tracking-[0.18em] text-muted-foreground">{heading}</h2>
      <ul className="grid gap-x-8 gap-y-1 sm:grid-cols-2">
        {links.map((link) => (
          <li key={link.href} className="min-w-0">
            <Link
              href={link.href}
              prefetch={false}
              title={link.label}
              className="block min-h-11 truncate py-2.5 text-sm font-medium text-muted-foreground transition-colors hover:text-primary"
            >
              {link.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
