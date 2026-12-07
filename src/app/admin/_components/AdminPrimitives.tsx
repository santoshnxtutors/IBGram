/**
 * Admin list/detail primitives, on the IBGram Console design system.
 *
 * Every export keeps the signature it had under the old dark theme, so all 58
 * admin pages pick up the new look without a single page edit. Colours come
 * from tokens.css; nothing here hardcodes a hex value.
 *
 * New surfaces should prefer the pieces in ../_ui (MetricRail, WorkColumn,
 * Spine, BandStrip, TrackMeter) over AdminMetricCard and AdminDataTable.
 */
import type { ReactNode } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  Archive,
  BadgeCheck,
  CheckCircle2,
  CircleDot,
  Database,
  FileText,
  Globe2,
  Link2,
  Loader2,
  Lock,
  MapPin,
  Search,
  Sparkles,
  Users,
  XCircle,
} from "lucide-react";

import { cn } from "@/lib/utils";
import type { AdminIndexFlag, AdminStatus } from "../_types/admin";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { TrackMeter } from "../_ui/marks";

export function AdminPageHeader({
  eyebrow,
  title,
  description,
  actions,
}: {
  eyebrow?: string;
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="mb-5 flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
      <div className="min-w-0">
        {eyebrow && <p className="ac-section">{eyebrow}</p>}
        <h1 className="ac-title mt-1">{title}</h1>
        {description && (
          <p className="mt-1.5 max-w-3xl text-[length:var(--ac-text-base)] leading-6" style={{ color: "var(--ac-ink-2)" }}>
            {description}
          </p>
        )}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function AdminCard({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <section
      className={cn("rounded-[var(--ac-radius)] border p-4", className)}
      style={{ background: "var(--ac-surface)", borderColor: "var(--ac-line)" }}
    >
      {children}
    </section>
  );
}

const METRIC_TONES = {
  emerald: { fg: "var(--ac-green-600)", bg: "var(--ac-green-50)" },
  amber: { fg: "var(--ac-warn)", bg: "var(--ac-warn-50)" },
  sky: { fg: "var(--ac-azure-600)", bg: "var(--ac-azure-50)" },
  rose: { fg: "var(--ac-danger)", bg: "var(--ac-danger-50)" },
  slate: { fg: "var(--ac-ink-2)", bg: "var(--ac-surface-2)" },
} as const;

/**
 * A stat tile. Pass `href` and the whole card becomes a link — that is how the
 * list screens let you click "Awaiting review" to filter down to those rows.
 * `active` marks the filter that is currently applied.
 */
export function AdminMetricCard({
  label,
  value,
  detail,
  tone = "emerald",
  icon,
  href,
  active,
}: {
  label: string;
  value: string | number;
  detail?: string;
  tone?: keyof typeof METRIC_TONES;
  icon?: ReactNode;
  href?: string;
  active?: boolean;
}) {
  const palette = METRIC_TONES[tone];

  const body = (
    <>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="ac-section truncate">{label}</p>
          <p className="ac-num mt-1.5 text-[length:var(--ac-text-metric)] font-semibold leading-tight" style={{ color: "var(--ac-ink)" }}>
            {value}
          </p>
        </div>
        <span
          aria-hidden
          className="grid size-8 shrink-0 place-items-center rounded-[var(--ac-radius-sm)]"
          style={{ background: palette.bg, color: palette.fg }}
        >
          {icon ?? <CircleDot className="size-4" />}
        </span>
      </div>
      {detail && (
        <p className="mt-2 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-2)" }}>
          {detail}
        </p>
      )}
      {href && (
        <p className="ac-section mt-2" style={{ color: "var(--ac-navy-500)" }}>
          {active ? "Filtered — click to clear" : "View these"}
        </p>
      )}
    </>
  );

  if (!href) return <AdminCard>{body}</AdminCard>;

  return (
    <Link
      href={href}
      className="block rounded-[var(--ac-radius)] border p-4 transition-colors"
      style={{
        background: active ? "var(--ac-azure-50)" : "var(--ac-surface)",
        borderColor: active ? "var(--ac-azure-500)" : "var(--ac-line)",
      }}
    >
      {body}
    </Link>
  );
}

/**
 * The legacy list table, now a thin adapter over the Ledger engine.
 *
 * Keeping this signature means all 20 existing call sites inherit the sticky
 * header, the frozen first column and the sub-768px card restack without a
 * single page edit. New surfaces should use <Ledger> directly, which adds
 * sorting, pagination and per-row state.
 */
export function AdminDataTable({
  columns,
  rows,
  empty,
}: {
  columns: string[];
  rows: Array<Array<ReactNode>>;
  empty?: string;
}) {
  const ledgerColumns: Array<LedgerColumn<Array<ReactNode>>> = columns.map((header, index) => ({
    key: `${index}-${header}`,
    header,
    // The first column is the card heading on mobile; the rest get labels.
    primary: index === 0,
    cell: (row) => row[index] ?? null,
  }));

  return (
    <Ledger
      caption={columns.join(", ")}
      columns={ledgerColumns}
      rows={rows}
      empty={{ title: empty ?? "No records found" }}
    />
  );
}

export function AdminStatusBadge({ status, indexFlag }: { status?: AdminStatus; indexFlag?: AdminIndexFlag }) {
  const label = status ?? indexFlag ?? "unknown";
  const palette =
    label === "published" || label === "index"
      ? { fg: "var(--ac-ok)", bg: "var(--ac-ok-50)", border: "var(--ac-green-600)" }
      : label === "review" || label === "draft"
        ? { fg: "var(--ac-warn)", bg: "var(--ac-warn-50)", border: "var(--ac-orange-500)" }
        : { fg: "var(--ac-ink-2)", bg: "var(--ac-surface-2)", border: "var(--ac-line-strong)" };

  return (
    <span
      className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-[var(--ac-radius-sm)] border px-2 py-0.5 text-[length:var(--ac-text-xs)] font-semibold"
      style={{ color: palette.fg, background: palette.bg, borderColor: palette.border }}
    >
      <span aria-hidden className="size-[5px] rounded-full" style={{ background: palette.fg }} />
      {label}
    </span>
  );
}

export function AdminScoreBadge({ score }: { score: number }) {
  const colour = score >= 80 ? "var(--ac-ok)" : score >= 65 ? "var(--ac-warn)" : "var(--ac-danger)";
  return (
    <span className="ac-num font-semibold" style={{ color: colour }}>
      {score}
    </span>
  );
}

export function AdminSearchInput({
  placeholder = "Search",
  name = "q",
  defaultValue,
}: {
  placeholder?: string;
  name?: string;
  defaultValue?: string;
}) {
  return (
    <label className="relative block">
      <span className="sr-only">{placeholder}</span>
      <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2" style={{ color: "var(--ac-ink-3)" }} />
      <input
        name={name}
        type="search"
        defaultValue={defaultValue}
        className="h-9 w-full rounded-[var(--ac-radius-sm)] border pl-9 pr-3 text-[length:var(--ac-text-sm)] outline-none"
        style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink)" }}
        placeholder={placeholder}
      />
    </label>
  );
}

/** One filter chip in the bar; `href` keeps the current search term. */
export type AdminFilterOption = { label: string; href: string; active?: boolean; count?: number };

/**
 * Search + filters for the admin list screens. A plain GET form, so it works
 * without client JavaScript and every result stays shareable as a URL.
 */
export function AdminFilterBar({
  children,
  action,
  query,
  placeholder = "Search pages, tutors, locations, keywords",
  filters,
  hidden,
}: {
  children?: ReactNode;
  action?: string;
  query?: string;
  placeholder?: string;
  filters?: AdminFilterOption[];
  /** Extra params to carry through the search submit (so filters survive a new search). */
  hidden?: Record<string, string | undefined>;
}) {
  const bar = (
    <div className="grid gap-3 md:grid-cols-[1fr_auto]">
      <AdminSearchInput placeholder={placeholder} defaultValue={query} />
      <div className="flex flex-wrap items-center gap-2">
        {filters?.map((f) => (
          <Link
            key={f.label}
            href={f.href}
            className="rounded-[var(--ac-radius-sm)] border px-2.5 py-1.5 text-[length:var(--ac-text-xs)] font-semibold transition-colors"
            style={
              f.active
                ? { borderColor: "var(--ac-azure-500)", background: "var(--ac-azure-50)", color: "var(--ac-navy-700)" }
                : { borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink-2)" }
            }
          >
            {f.label}
            {typeof f.count === "number" && (
              <span className="ac-num ml-1.5" style={{ color: "var(--ac-ink-3)" }}>
                {f.count}
              </span>
            )}
          </Link>
        ))}
        {children}
      </div>
    </div>
  );

  const shell = "mb-4 rounded-[var(--ac-radius)] border p-3";
  const shellStyle = { background: "var(--ac-surface-2)", borderColor: "var(--ac-line)" };

  if (!action) {
    return (
      <div className={shell} style={shellStyle}>
        {bar}
      </div>
    );
  }

  return (
    <form action={action} method="get" className={shell} style={shellStyle}>
      {Object.entries(hidden ?? {}).map(([key, value]) =>
        value ? <input key={key} type="hidden" name={key} value={value} /> : null,
      )}
      {bar}
      <button type="submit" className="sr-only">
        Search
      </button>
    </form>
  );
}

/** Build a filter-chip href that keeps the other active params (and the search term). */
export function adminFilterHref(
  basePath: string,
  current: Record<string, string | undefined>,
  param: string,
  value: string,
): string {
  const next = new URLSearchParams();
  for (const [key, val] of Object.entries(current)) {
    if (val && key !== param) next.set(key, val);
  }
  // Clicking the active chip clears it.
  if (current[param] !== value) next.set(param, value);
  const qs = next.toString();
  return qs ? `${basePath}?${qs}` : basePath;
}

export function AdminTabs({ items }: { items: string[] }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {items.map((item, index) => (
        <button
          key={item}
          type="button"
          className="rounded-[var(--ac-radius-sm)] border px-3 py-1.5 text-[length:var(--ac-text-sm)] font-semibold"
          style={
            index === 0
              ? { borderColor: "var(--ac-azure-500)", background: "var(--ac-azure-50)", color: "var(--ac-navy-700)" }
              : { borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink-2)" }
          }
        >
          {item}
        </button>
      ))}
    </div>
  );
}

export function AdminModal({ title, children }: { title: string; children: ReactNode }) {
  return (
    <AdminCard>
      <p className="ac-section" style={{ color: "var(--ac-warn)" }}>
        Modal pattern
      </p>
      <h3 className="mt-1.5 text-[length:var(--ac-text-lg)] font-semibold" style={{ color: "var(--ac-ink)" }}>
        {title}
      </h3>
      <div className="mt-2 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
        {children}
      </div>
    </AdminCard>
  );
}

export function AdminDrawer({ title, children }: { title: string; children: ReactNode }) {
  return (
    <AdminCard>
      <p className="ac-section" style={{ color: "var(--ac-azure-600)" }}>
        Drawer pattern
      </p>
      <h3 className="mt-1.5 text-[length:var(--ac-text-lg)] font-semibold" style={{ color: "var(--ac-ink)" }}>
        {title}
      </h3>
      <div className="mt-2">{children}</div>
    </AdminCard>
  );
}

export function AdminToast({ children }: { children: ReactNode }) {
  return (
    <div
      className="rounded-[var(--ac-radius)] border p-3 text-[length:var(--ac-text-sm)] font-medium"
      style={{ borderColor: "var(--ac-green-600)", background: "var(--ac-ok-50)", color: "var(--ac-ok)" }}
    >
      {children}
    </div>
  );
}

export function AdminConfirmDialog({ action = "Confirm action" }: { action?: string }) {
  return (
    <div
      className="flex items-start gap-2 rounded-[var(--ac-radius)] border p-3 text-[length:var(--ac-text-sm)]"
      style={{ borderColor: "var(--ac-danger)", background: "var(--ac-danger-50)", color: "var(--ac-danger)" }}
    >
      <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span>{action} requires a second confirmation in the connected mutation flow.</span>
    </div>
  );
}

export function AdminEmptyState({ title, detail }: { title: string; detail?: string }) {
  return (
    <div
      className="rounded-[var(--ac-radius)] border border-dashed p-8 text-center"
      style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)" }}
    >
      <Archive aria-hidden className="mx-auto size-7" style={{ color: "var(--ac-ink-3)" }} />
      <h3 className="mt-2.5 text-[length:var(--ac-text-lg)] font-semibold" style={{ color: "var(--ac-ink)" }}>
        {title}
      </h3>
      {detail && (
        <p className="mt-1.5 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
          {detail}
        </p>
      )}
    </div>
  );
}

export function AdminLoadingState({ label = "Loading admin data" }: { label?: string }) {
  return (
    <div
      className="flex items-center gap-2 rounded-[var(--ac-radius)] border p-4 text-[length:var(--ac-text-sm)] font-medium"
      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)", color: "var(--ac-ink-2)" }}
    >
      <Loader2 aria-hidden className="size-4 animate-spin" style={{ color: "var(--ac-azure-500)" }} />
      {label}
    </div>
  );
}

export function AdminJsonViewer({ value }: { value: unknown }) {
  return (
    <pre
      className="ac-data ac-scroll max-h-[420px] overflow-auto rounded-[var(--ac-radius)] border p-4 leading-5"
      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)", color: "var(--ac-ink)" }}
    >
      {JSON.stringify(value, null, 2)}
    </pre>
  );
}

export function AdminSeoScoreCard({ score, warnings }: { score: number; warnings?: string[] }) {
  return (
    <AdminCard>
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0 flex-1">
          <p className="ac-section">SEO score</p>
          <p className="ac-num mt-1.5 text-[length:var(--ac-text-metric)] font-semibold" style={{ color: "var(--ac-ink)" }}>
            {score}
          </p>
          <TrackMeter
            className="mt-2"
            value={score}
            tone={score >= 80 ? "ok" : score >= 65 ? "warn" : "danger"}
          />
        </div>
        <AdminQualityScoreRing score={score} />
      </div>
      {!!warnings?.length && (
        <p className="mt-3 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-warn)" }}>
          {warnings[0]}
        </p>
      )}
    </AdminCard>
  );
}

export function AdminQualityScoreRing({ score }: { score: number }) {
  const clamped = Math.max(0, Math.min(100, score));
  const angle = clamped * 3.6;
  const colour = clamped >= 80 ? "var(--ac-green-600)" : clamped >= 65 ? "var(--ac-orange-500)" : "var(--ac-danger)";
  return (
    <div
      className="grid size-16 shrink-0 place-items-center rounded-full"
      style={{ background: `conic-gradient(${colour} ${angle}deg, var(--ac-line) 0deg)` }}
      role="img"
      aria-label={`Score ${clamped} out of 100`}
    >
      <div
        className="ac-num grid size-12 place-items-center rounded-full text-[length:var(--ac-text-base)] font-semibold"
        style={{ background: "var(--ac-surface)", color: "var(--ac-ink)" }}
      >
        {clamped}
      </div>
    </div>
  );
}

export function AdminQualityChecklist({ errors, warnings }: { errors: string[]; warnings: string[] }) {
  const rows = [
    ...errors.map((item) => ({ item, kind: "error" as const })),
    ...warnings.map((item) => ({ item, kind: "warning" as const })),
  ];

  if (!rows.length) {
    return (
      <div
        className="flex items-center gap-2 rounded-[var(--ac-radius)] border p-3 text-[length:var(--ac-text-sm)] font-medium"
        style={{ borderColor: "var(--ac-green-600)", background: "var(--ac-ok-50)", color: "var(--ac-ok)" }}
      >
        <CheckCircle2 aria-hidden className="size-4" />
        Publish checklist passed.
      </div>
    );
  }

  return (
    <div className="space-y-2">
      {rows.map(({ item, kind }) => (
        <div
          key={`${kind}-${item}`}
          className="flex items-start gap-2 rounded-[var(--ac-radius)] border p-3 text-[length:var(--ac-text-sm)]"
          style={{
            borderColor: kind === "error" ? "var(--ac-danger)" : "var(--ac-orange-500)",
            background: kind === "error" ? "var(--ac-danger-50)" : "var(--ac-warn-50)",
            color: kind === "error" ? "var(--ac-danger)" : "var(--ac-warn)",
          }}
        >
          {kind === "error" ? (
            <XCircle aria-hidden className="mt-0.5 size-4 shrink-0" />
          ) : (
            <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
          )}
          <span>{item}</span>
        </div>
      ))}
    </div>
  );
}

export function AdminButtonLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link
      href={href}
      className="inline-flex h-9 items-center justify-center gap-2 rounded-[var(--ac-radius-sm)] px-3 text-[length:var(--ac-text-sm)] font-semibold transition-colors"
      style={{ background: "var(--ac-navy-500)", color: "var(--ac-ink-on-fill)" }}
    >
      {children}
    </Link>
  );
}

export function AdminSecondaryButton({ children }: { children: ReactNode }) {
  return (
    <button
      type="button"
      className="inline-flex h-9 items-center justify-center gap-2 rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-sm)] font-semibold transition-colors"
      style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink)" }}
    >
      {children}
    </button>
  );
}

export function AdminPill({ children }: { children: ReactNode }) {
  return (
    <span
      className="inline-flex items-center gap-1 rounded-[var(--ac-radius-sm)] border px-2 py-1 text-[length:var(--ac-text-xs)] font-semibold"
      style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface-2)", color: "var(--ac-ink-2)" }}
    >
      {children}
    </span>
  );
}

export const AdminIcons = {
  AlertTriangle,
  BadgeCheck,
  Database,
  FileText,
  Globe2,
  Link2,
  Lock,
  MapPin,
  Sparkles,
  Users,
};
