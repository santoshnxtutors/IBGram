"use client";

import { startTransition, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Check, AlertTriangle, Loader2 } from "lucide-react";
import type { AdminLocationRecord, AdminTutorRecord } from "../_types/admin";
import { MediaPicker } from "./MediaPicker";
import { ALL_COUNTRIES, COUNTRIES, countryFlagSrc } from "@/lib/countries";
import { SearchSelect, type Option } from "@/components/ui/search-select";
import { CURRENCIES } from "@/lib/payment-options";
import { suggestPassword } from "../tutors/_components/TutorEditorPanels";

function csvToArray(value: FormDataEntryValue | null): string[] {
  if (typeof value !== "string") return [];
  return value
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

// FAQs are edited as plain text. TWO formats are accepted:
//   1. Blocks separated by a blank line — first line = question, rest = answer:
//        How many years of experience?
//        14+ years across CBSE, ICSE, IB and IGCSE.
//
//        Does he teach online?
//        Yes, home, online and hybrid are all available.
//   2. Single line "Question :: Answer".
function textToFaqs(value: FormDataEntryValue | null): Array<{ question: string; answer: string }> {
  if (typeof value !== "string") return [];
  const text = value.replace(/\r\n/g, "\n").trim();
  if (!text) return [];

  const faqs: Array<{ question: string; answer: string }> = [];
  // Split into blocks on blank line(s).
  const blocks = text.split(/\n\s*\n/);
  for (const block of blocks) {
    const lines = block.split("\n").map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) continue;

    // "Question :: Answer" on a single line.
    const firstColon = lines[0].indexOf("::");
    if (lines.length === 1 && firstColon !== -1) {
      const question = lines[0].slice(0, firstColon).trim();
      const answer = lines[0].slice(firstColon + 2).trim();
      if (question && answer) faqs.push({ question, answer });
      continue;
    }

    // First line = question, remaining lines = answer.
    if (lines.length >= 2) {
      const question = lines[0];
      const answer = lines.slice(1).join(" ").trim();
      if (question && answer) faqs.push({ question, answer });
    }
  }
  return faqs;
}

function faqsToText(faqs: Array<{ question: string; answer: string }> | undefined): string {
  if (!faqs?.length) return "";
  // Round-trip in the readable block format (question, answer, blank line).
  return faqs.map((f) => `${f.question}\n${f.answer}`).join("\n\n");
}

// Multi-line text fields (education background): drop CRLF and blank lines so
// the stored value is a clean "\n"-separated list the profile can split.
function linesToText(value: FormDataEntryValue | null): string | null {
  if (typeof value !== "string") return null;
  const lines = value
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  return lines.length ? lines.join("\n") : null;
}

// "Qualifications & Background" cards: title on the first line, its description
// on the next line(s), a BLANK line between each. A title with no description
// line renders as a title-only card. Same block format as the FAQ editor.
function textToQualifications(value: FormDataEntryValue | null): Array<{ title: string; description: string }> {
  if (typeof value !== "string") return [];
  const text = value.replace(/\r\n/g, "\n").trim();
  if (!text) return [];

  const items: Array<{ title: string; description: string }> = [];
  for (const block of text.split(/\n\s*\n/)) {
    const lines = block.split("\n").map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) continue;

    // "Title :: Description" on a single line.
    const sep = lines[0].indexOf("::");
    if (lines.length === 1 && sep !== -1) {
      const title = lines[0].slice(0, sep).trim();
      const description = lines[0].slice(sep + 2).trim();
      if (title) items.push({ title, description });
      continue;
    }

    // First line = title, remaining lines = description (description optional).
    const title = lines[0];
    const description = lines.slice(1).join(" ").trim();
    if (title) items.push({ title, description });
  }
  return items;
}

/**
 * Countries a tutor covers. Writes a hidden comma-separated input so the
 * existing FormData-based submit path picks it up like any other field.
 * "All countries" is exclusive — selecting it clears the individual picks.
 */
function CountriesField({ defaultValue }: { defaultValue?: string[] }) {
  const initial = defaultValue?.length ? defaultValue : [];
  const [selected, setSelected] = useState<string[]>(initial);
  const [query, setQuery] = useState("");

  const all = selected.includes(ALL_COUNTRIES);
  const visible = query.trim()
    ? COUNTRIES.filter((c) => c.name.toLowerCase().includes(query.trim().toLowerCase()))
    : COUNTRIES;

  const toggle = (code: string) => {
    setSelected((prev) =>
      prev.includes(code) ? prev.filter((c) => c !== code) : [...prev.filter((c) => c !== ALL_COUNTRIES), code],
    );
  };

  return (
    <div className="md:col-span-2">
      <input type="hidden" name="countriesCovered" value={selected.join(", ")} />

      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-black uppercase tracking-[0.16em] text-[var(--ac-ink-2)]">
          Countries covered (shown on the tutor card)
        </span>
        <span className="text-xs font-bold text-[var(--ac-ink-3)]">
          {all ? "All countries" : `${selected.length} selected`}
        </span>
      </div>

      <div className="rounded-lg border border-[var(--ac-line)] bg-[var(--ac-surface-2)] p-3">
        <label className="mb-3 flex items-center gap-2 rounded-md border border-[var(--ac-green-600)] bg-[var(--ac-ok-50)] px-3 py-2 text-sm font-bold text-[var(--ac-ok)]">
          <input
            type="checkbox"
            className="size-4"
            checked={all}
            onChange={(e) => setSelected(e.target.checked ? [ALL_COUNTRIES] : [])}
          />
          All countries (worldwide online)
        </label>

        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search countries..."
          disabled={all}
          className="mb-3 w-full rounded-md border border-[var(--ac-line)] bg-[var(--ac-surface-2)] px-3 py-2 text-sm text-[var(--ac-ink)] outline-none placeholder:text-[var(--ac-ink-3)] focus:border-[var(--ac-green-600)] disabled:opacity-40"
        />

        <div
          className={`grid max-h-56 grid-cols-2 gap-1 overflow-y-auto md:grid-cols-3 lg:grid-cols-4 ${
            all ? "pointer-events-none opacity-40" : ""
          }`}
        >
          {visible.map((country) => (
            <label
              key={country.code}
              className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm font-semibold text-[var(--ac-ink-2)] hover:bg-[var(--ac-azure-50)]"
            >
              <input
                type="checkbox"
                className="size-3.5 shrink-0"
                checked={selected.includes(country.code)}
                onChange={() => toggle(country.code)}
              />
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={countryFlagSrc(country.code)}
                alt=""
                width={16}
                height={16}
                className="size-4 shrink-0 rounded-full object-cover"
              />
              <span className="truncate">{country.name}</span>
            </label>
          ))}
          {visible.length === 0 ? (
            <p className="col-span-full px-2 py-3 text-sm font-semibold text-[var(--ac-ink-3)]">
              No country matches &ldquo;{query}&rdquo;.
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function qualificationsToText(items: Array<{ title: string; description: string }> | undefined): string {
  if (!items?.length) return "";
  return items.map((q) => (q.description ? `${q.title}\n${q.description}` : q.title)).join("\n\n");
}

/**
 * The inputs the tutor PATCH rebuilds every TutorLocation row from.
 *
 * Any one of them in the body deletes all of a tutor's locations and recreates
 * them in the one city typed here. So a save that edited none of them (a bio
 * fix) must not send them, or it moves a tutor whose city was just changed in
 * the Primary city panel back to whatever this form loaded.
 */
const LOCATION_FIELDS = ["primaryCitySlug", "areas", "sectors", "societies", "teachingModes", "travelNotes"] as const;

/**
 * The currencies a tutor can be priced in.
 *
 * `CURRENCIES` is the same list the public checkout offers, so an operator
 * cannot set a tutor to something the buyer's side has no way to quote.
 * Labelled with the full name, because "SAR" and "SGD" are one keystroke
 * apart and mean very different amounts of money.
 */
const ADMIN_CURRENCY_OPTIONS: Option[] = CURRENCIES.map((code) => {
  let label = code;
  try {
    const full = new Intl.DisplayNames(["en"], { type: "currency" }).of(code);
    if (full && full !== code) label = `${code} - ${full}`;
  } catch {
    // Intl throws on a code it does not know; the bare code is fine.
  }
  return { value: code, label };
});

export function AdminTutorEditor({
  tutor,
  rates = false,
}: {
  tutor?: AdminTutorRecord;
  /**
   * Whether this viewer holds `money.rates`. The rate and its currency are
   * finance: without it neither field is drawn and neither key is sent, so a
   * save can neither set nor clear them.
   */
  rates?: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ tone: "ok" | "err"; message: string } | null>(null);
  const [avatarAssetId, setAvatarAssetId] = useState<string | null>(null);
  const [avatarUrl, setAvatarUrl] = useState<string | null>(tutor?.image ?? null);
  const [savedLookupKey, setSavedLookupKey] = useState(tutor?.slug || tutor?.id || "");
  const [currency, setCurrency] = useState(tutor?.currency ?? "INR");
  const [subjectLevels, setSubjectLevels] = useState<Record<string, string>>(tutor?.subjectLevels ?? {});
  const [ibSubjectList, setIbSubjectList] = useState<string[]>(tutor?.ibSubjects ?? []);
  const [igcseSubjectList, setIgcseSubjectList] = useState<string[]>(tutor?.igcseSubjects ?? []);

  const showToast = (message: string, tone: "ok" | "err" = "ok") => {
    setToast({ tone, message });
    setTimeout(() => setToast(null), 4000);
  };

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!tutor && !event.currentTarget) {
      showToast("Cannot save — no tutor loaded.", "err");
      return;
    }
    setBusy(true);
    const form = event.currentTarget;
    const fd = new FormData(form);
    // These inputs are uncontrolled, so defaultValue is what the page rendered.
    const locationEdited =
      !tutor ||
      LOCATION_FIELDS.some((name) => {
        const field = form.elements.namedItem(name);
        return (
          (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) &&
          field.value !== field.defaultValue
        );
      });
    const parseNumberOrNull = (key: string): number | null => {
      const raw = fd.get(key);
      if (typeof raw !== "string" || raw.trim() === "") return null;
      const n = Number(raw);
      return Number.isFinite(n) ? n : null;
    };
    const payload = {
      slug: (fd.get("slug") as string) || undefined,
      displayName: (fd.get("displayName") as string) || undefined,
      headline: (fd.get("headline") as string) || null,
      bio: (fd.get("bio") as string) || null,
      about: (fd.get("about") as string) || null,
      curriculums: csvToArray(fd.get("curriculums")),
      ibProgrammes: csvToArray(fd.get("ibProgrammes")),
      ibSubjects: csvToArray(fd.get("ibSubjects")),
      igcseSubjects: csvToArray(fd.get("igcseSubjects")),
      subjectLevels,
      countriesCovered: csvToArray(fd.get("countriesCovered")),
      ...(locationEdited
        ? {
            teachingModes: csvToArray(fd.get("teachingModes")),
            primaryCitySlug: (fd.get("primaryCitySlug") as string) || null,
            areas: csvToArray(fd.get("areas")),
            sectors: csvToArray(fd.get("sectors")),
            societies: csvToArray(fd.get("societies")),
            travelNotes: (fd.get("travelNotes") as string) || null,
          }
        : {}),
      // Creating a tutor creates their login in the same request.
      ...(tutor
        ? {}
        : {
            loginEmail: ((fd.get("loginEmail") as string) || "").trim(),
            loginPhone: ((fd.get("loginPhone") as string) || "").trim(),
            loginPassword: (fd.get("loginPassword") as string) || "",
          }),
      tags: csvToArray(fd.get("tags")),
      languages: csvToArray(fd.get("languages")),
      rating: parseNumberOrNull("rating"),
      experienceYears: parseNumberOrNull("experienceYears"),
      ...(rates
        ? { hourlyRate: parseNumberOrNull("hourlyRate"), currency: (fd.get("currency") as string) || null }
        : {}),
      // One qualification per line; textareas post CRLF, so normalise before saving.
      education: linesToText(fd.get("education")),
      successRate: (fd.get("successRate") as string) || null,
      responseTime: (fd.get("responseTime") as string) || null,
      availabilityText: (fd.get("availabilityText") as string) || null,
      methodology: (fd.get("methodology") as string) || null,
      faqs: textToFaqs(fd.get("faqsText")),
      qualifications: textToQualifications(fd.get("qualificationsText")),
      approved: fd.get("approved") === "true",
      showInDirectory: fd.get("showInDirectory") === "true",
      avatarUrl,
      avatarAssetId,
    };
    // Use the slug, not the legacy numeric id — the Prisma Tutor row uses the
    // slug (e.g. "dr-sarah-m-1"), while AdminTutorRecord.id is the static
    // numeric id ("1"). The API route accepts either.
    const lookupKey = tutor ? savedLookupKey || tutor.slug || tutor.id : "";
    const saveUrl = tutor ? `/admin/api/tutors/${encodeURIComponent(lookupKey)}/` : "/admin/api/tutors/";
    const saveMethod = tutor ? "PATCH" : "POST";
    // Trailing slash to match the project's trailingSlash:true config so we
    // don't trigger a 308 redirect that some browsers drop the PATCH body on.
    try {
      const res = await fetch(saveUrl, {
        method: saveMethod,
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      let bodyText = "";
      let bodyJson: { error?: string } | null = null;
      try {
        bodyText = await res.text();
        bodyJson = bodyText ? (JSON.parse(bodyText) as { error?: string }) : null;
      } catch {
        bodyJson = null;
      }
      if (!res.ok) {
        const msg = bodyJson?.error ?? `Save failed (${res.status}) — ${bodyText.slice(0, 200)}`;
        throw new Error(msg);
      }
      showToast("Saved to database.");
      const savedSlug = (bodyJson as { slug?: string } | null)?.slug ?? payload.slug;
      const savedId = (bodyJson as { id?: string } | null)?.id;
      if (savedSlug || savedId) {
        setSavedLookupKey(savedSlug || savedId || lookupKey);
      }
      const login = (bodyJson as { login?: { email?: string; emailed?: boolean } } | null)?.login;
      if (login?.emailed === false) {
        showToast(`Saved with a login for ${login.email}, but the password email did NOT go out. Send it to them another way.`, "err");
      } else if (login) {
        showToast(`Saved, and a login was created for ${login.email}.`);
      }

      if (!tutor && savedSlug) {
        router.push(`/admin/tutors/${encodeURIComponent(savedSlug)}/edit`);
      }
    } catch (err) {
      const msg =
        err instanceof TypeError && err.message.includes("fetch")
          ? "Network error reaching /admin/api/tutors. Restart `npm run dev` and retry."
          : err instanceof Error
            ? err.message
            : "Save failed";
      showToast(msg, "err");
      console.error("[AdminTutorEditor] save failed:", err);
    } finally {
      setBusy(false);
    }
  };

  const setStatusOnly = async (
    body: { status: "draft" | "active" | "paused" | "archived"; approved?: boolean },
    successMessage: string,
  ) => {
    if (!tutor) return;
    setBusy(true);
    const lookupKey = savedLookupKey || tutor.slug || tutor.id;
    try {
      const res = await fetch(`/admin/api/tutors/${encodeURIComponent(lookupKey)}/`, {
        method: "PATCH",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const msg = (await res.json().catch(() => null))?.error ?? `Status change failed (${res.status})`;
        throw new Error(msg);
      }
      showToast(successMessage);
      startTransition(() => router.refresh());
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed", "err");
    } finally {
      setBusy(false);
    }
  };

  const handlePublish = () =>
    setStatusOnly({ status: "active", approved: true }, "Published — visible on the public site.");
  const handleUnpublish = () => setStatusOnly({ status: "paused" }, "Unpublished (paused).");
  const handleDraft = () => setStatusOnly({ status: "draft" }, "Marked as draft.");

  return (
    <form
      className="grid gap-4 rounded-lg border border-[var(--ac-line)] bg-[var(--ac-surface)] p-4 md:grid-cols-2"
      onSubmit={onSubmit}
    >
      <h2 className="md:col-span-2 text-xl font-black text-[var(--ac-ink)]">
        {tutor ? `Edit ${tutor.name}` : "New tutor"}
      </h2>

      {toast && (
        <div
          className={`md:col-span-2 flex items-center gap-2 rounded-md border px-4 py-2 text-sm font-bold ${
            toast.tone === "ok"
              ? "border-[var(--ac-green-600)] bg-[var(--ac-ok-50)] text-[var(--ac-ok)]"
              : "border-[var(--ac-danger)] bg-[var(--ac-danger-50)] text-[var(--ac-danger)]"
          }`}
        >
          {toast.tone === "ok" ? <Check className="size-4" /> : <AlertTriangle className="size-4" />}
          {toast.message}
        </div>
      )}

      <div className="md:col-span-2">
        <MediaPicker
          label="Profile photo / avatar"
          value={avatarAssetId}
          currentUrl={avatarUrl}
          onChange={(id, url) => {
            setAvatarAssetId(id);
            setAvatarUrl(url ?? null);
          }}
          folder="tutors"
        />
        {avatarUrl && (
          <p className="mt-2 text-[10px] font-mono text-[var(--ac-ink-3)]">
            Saved URL: <code className="text-[var(--ac-ink-2)]">{avatarUrl}</code>
          </p>
        )}
      </div>
      <Field name="displayName" label="Name" defaultValue={tutor?.name} />
      <Field name="slug" label="Slug (URL-safe id, must be unique)" defaultValue={tutor?.slug} />
      <Field name="headline" label="Headline" defaultValue={tutor?.headline} />
      <Textarea
        name="bio"
        label="Professional Biography (SHORT — shown on the tutor card / quick-view)"
        defaultValue={tutor?.bio}
      />
      <Textarea
        name="about"
        label="About (LONG — shown in the 'About' section on the full profile page; leave blank to reuse the short bio)"
        defaultValue={tutor?.about}
      />

      <Field name="tags" label="Tags (comma-separated — e.g. Examiner, Oxford Alumni)" defaultValue={(tutor?.tags ?? []).join(", ")} />
      <Field name="languages" label="Languages (comma-separated)" defaultValue={(tutor?.languages ?? []).join(", ")} />
      <Field name="rating" label="Rating (0.0–5.0)" type="number" defaultValue={String(tutor?.rating ?? "")} />
      <Field name="experienceYears" label="Experience (years)" type="number" defaultValue={tutor?.experienceYears != null ? String(tutor.experienceYears) : ""} />
      {rates && (
        <Field name="hourlyRate" label="Hourly rate (number, e.g. 85)" type="number" defaultValue={tutor?.hourlyRate != null ? String(tutor.hourlyRate) : ""} />
      )}
      {/**
        * The currency a tutor is PRICED in — searchable, not typed.
        *
        * It was a free-text box labelled "(INR / USD)", which is two problems
        * at once. A typo ("inr", "Rs", "USD ") is stored verbatim and every
        * price derived from it then goes through `Intl.NumberFormat`, which
        * throws a RangeError on anything that is not a 3-letter ISO code —
        * so one bad character takes down the tutor's public page and the
        * checkout. And the label implied two options when 165 have a stored
        * exchange rate.
        *
        * The same control the payment page uses. It writes a hidden input, so
        * the surrounding form submits exactly as before.
        */}
      {rates && (
        <div>
          <span
            className="mb-1 block text-xs font-black uppercase tracking-wider"
            style={{ color: "var(--ac-ink-3)" }}
          >
            Currency the tutor is priced in
          </span>
          <SearchSelect
            name="currency"
            label="Currency"
            value={currency}
            onChange={setCurrency}
            options={ADMIN_CURRENCY_OPTIONS}
            searchPlaceholder="Search currency"
            className="h-10 w-full rounded-md border px-3 text-sm font-semibold [background:var(--ac-surface)] [border-color:var(--ac-line-strong)] [color:var(--ac-ink)]"
          />
          <p className="mt-1" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
            Every price a parent sees is quoted in this, and converted from it when they pick their own.
          </p>
        </div>
      )}
      <Textarea
        name="education"
        label="Education background (one qualification per line — e.g. B.Tech Computer Science, Amity University). Each line shows as its own card at the top of the public profile."
        defaultValue={tutor?.education ?? ""}
      />
      <Field name="successRate" label="Success rate (e.g. 99%)" defaultValue={tutor?.successRate ?? ""} />
      <Field name="responseTime" label="Response time (e.g. < 5 mins)" defaultValue={tutor?.responseTime ?? ""} />
      <Field name="availabilityText" label="Availability text (e.g. Mon–Sat 4–9pm)" defaultValue={tutor?.availabilityText ?? ""} />
      <Textarea name="methodology" label="Teaching methodology" defaultValue={tutor?.methodology ?? ""} />
      <Textarea
        name="faqsText"
        label="Teacher FAQs (shown on the public profile) — write the question on one line, the answer on the next, and leave a BLANK line between each FAQ"
        defaultValue={faqsToText(tutor?.faqs)}
      />
      <Textarea
        name="qualificationsText"
        label="Qualifications & Background (shown on the public profile) — write the qualification title on one line, its description on the next, and leave a BLANK line between each. Description is optional. Each tutor can have its own."
        defaultValue={qualificationsToText(tutor?.qualifications)}
      />

      <label className="flex items-center gap-2 text-sm font-bold text-[var(--ac-ink-2)]">
        <input type="checkbox" name="approved" value="true" defaultChecked={tutor?.profileStatus === "active"} className="size-4" />
        Approved (required for public visibility)
      </label>
      <label className="flex items-center gap-2 text-sm font-bold text-[var(--ac-ink-2)]">
        <input type="checkbox" name="showInDirectory" value="true" defaultChecked={tutor?.showInDirectory !== false} className="size-4" />
        Show in tutor directory (uncheck for anonymous tutors — profile stays accessible via direct link)
      </label>
      <Field name="curriculums" label="Curriculums (comma-separated)" defaultValue={tutor?.curriculums ?? "IB"} />
      <Field name="ibProgrammes" label="IB programmes" defaultValue={tutor?.ibProgrammes.join(", ")} />
      <div className="md:col-span-2 grid gap-3">
        <Field
          name="ibSubjects"
          label="IB subjects"
          defaultValue={tutor?.ibSubjects.join(", ")}
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => setIbSubjectList(csvToArray(e.target.value))}
        />
        {ibSubjectList.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {ibSubjectList.map((name) => {
              const key = `IB:${name}`;
              return (
                <label key={key} className="flex items-center gap-1 text-xs text-[var(--ac-ink-2)]">
                  <span className="font-semibold">{name}</span>
                  <select
                    value={subjectLevels[key] ?? ""}
                    onChange={(e) => setSubjectLevels((prev) => ({ ...prev, [key]: e.target.value }))}
                    className="h-7 rounded border border-[var(--ac-line)] bg-[var(--ac-surface)] px-1 text-xs"
                  >
                    <option value="">No level</option>
                    <option value="HL">HL</option>
                    <option value="SL">SL</option>
                    <option value="HL and SL">HL and SL</option>
                    <option value="MYP">MYP</option>
                    <option value="PYP">PYP</option>
                    <option value="Core">Core</option>
                  </select>
                </label>
              );
            })}
          </div>
        )}
        <Field
          name="igcseSubjects"
          label="IGCSE subjects"
          defaultValue={tutor?.igcseSubjects.join(", ")}
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => setIgcseSubjectList(csvToArray(e.target.value))}
        />
        {igcseSubjectList.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {igcseSubjectList.map((name) => {
              const key = `IGCSE:${name}`;
              return (
                <label key={key} className="flex items-center gap-1 text-xs text-[var(--ac-ink-2)]">
                  <span className="font-semibold">{name}</span>
                  <select
                    value={subjectLevels[key] ?? ""}
                    onChange={(e) => setSubjectLevels((prev) => ({ ...prev, [key]: e.target.value }))}
                    className="h-7 rounded border border-[var(--ac-line)] bg-[var(--ac-surface)] px-1 text-xs"
                  >
                    <option value="">No level</option>
                    <option value="Core">Core</option>
                    <option value="Extended">Extended</option>
                    <option value="Core and Extended">Core and Extended</option>
                    <option value="AS Level">AS Level</option>
                    <option value="A Level">A Level</option>
                  </select>
                </label>
              );
            })}
          </div>
        )}
      </div>
      <Field name="teachingModes" label="Teaching modes (home, online, hybrid)" defaultValue={tutor?.teachingModes.join(", ")} />
      <CountriesField defaultValue={tutor?.countriesCovered} />
      <Field name="primaryCitySlug" label="Primary city" defaultValue={tutor?.primaryCity} />
      <Field name="areas" label="Areas" defaultValue={tutor?.availableAreas.join(", ")} />
      <Field name="sectors" label="Sectors" defaultValue={tutor?.availableSectors.join(", ")} />
      <Field name="societies" label="Societies" defaultValue={tutor?.availableSocieties.join(", ")} />
      <Textarea name="travelNotes" label="Travel notes" defaultValue={tutor?.travelNotes} />

      {/**
        * The login, last and required: creating a tutor creates the account
        * they sign in with, in the same request. A `Tutor` row with no `User`
        * is a public profile that cannot open the tutor dashboard, see a
        * student or read a message.
        *
        * Only on CREATE. An existing tutor's login is changed in its own
        * panel, which can reset a password but cannot read the old one back.
        */}
      {!tutor && (
        <div
          className="mt-2 rounded-[var(--ac-radius)] border p-4 md:col-span-2"
          style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface-2)" }}
        >
          <h3 className="ac-section" style={{ color: "var(--ac-ink-3)" }}>
            Their login
          </h3>
          <p className="mt-1" style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)" }}>
            Created with the profile and emailed to them. Required: without it the tutor cannot sign in.
          </p>

          <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <Field name="loginEmail" label="Login email" type="email" required />
            <Field name="loginPhone" label="Mobile number" type="tel" />
            <div>
              <Field name="loginPassword" label="First password (at least 10 characters)" required />
              <button
                type="button"
                onClick={(event) => {
                  const field = event.currentTarget.form?.elements.namedItem("loginPassword");
                  if (field instanceof HTMLInputElement) field.value = suggestPassword();
                }}
                className="mt-1.5 h-8 rounded-lg border border-[var(--ac-line)] bg-[var(--ac-surface)] px-3 text-xs font-black text-[var(--ac-ink)] hover:bg-[var(--ac-azure-50)]"
              >
                Suggest one
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="md:col-span-2 flex flex-wrap items-center gap-2">
        <div className="mr-auto flex items-center gap-2 text-xs font-black uppercase tracking-[0.16em] text-[var(--ac-ink-3)]">
          Status:
          <span
            className={`rounded-full px-2 py-0.5 text-[10px] font-black tracking-[0.15em] ${
              tutor?.profileStatus === "active"
                ? "bg-[var(--ac-ok-50)] text-[var(--ac-ok)]"
                : tutor?.profileStatus === "paused"
                  ? "bg-[var(--ac-warn-50)] text-[var(--ac-warn)]"
                  : "bg-[var(--ac-surface-2)] text-[var(--ac-ink-2)]"
            }`}
          >
            {(tutor?.profileStatus ?? "draft").toUpperCase()}
          </span>
        </div>
        {toast && (
          <span className={`text-xs font-bold ${toast.tone === "ok" ? "text-[var(--ac-ok)]" : "text-[var(--ac-danger)]"}`}>
            {toast.message}
          </span>
        )}
        <button
          type="submit"
          disabled={busy}
          className="inline-flex h-10 items-center gap-2 rounded-lg bg-[var(--ac-navy-500)] px-4 text-sm font-black text-white hover:bg-[var(--ac-navy-500)] disabled:opacity-50"
        >
          {busy ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />}
          {busy ? "Saving…" : "Save to database"}
        </button>
        <button
          type="button"
          onClick={handlePublish}
          disabled={busy}
          title="Set status=active, approved=true — tutor goes live on the public site"
          className="h-10 rounded-lg bg-[var(--ac-azure-600)] px-4 text-sm font-black text-white hover:bg-[var(--ac-azure-600)] disabled:opacity-50"
        >
          Publish
        </button>
        <button
          type="button"
          onClick={handleUnpublish}
          disabled={busy}
          title="Set status=paused — hidden from public site but kept in DB"
          className="h-10 rounded-lg border border-[var(--ac-line)] bg-[var(--ac-surface)] px-4 text-sm font-black text-[var(--ac-ink)] hover:bg-[var(--ac-azure-50)] disabled:opacity-50"
        >
          Unpublish
        </button>
        <button
          type="button"
          onClick={handleDraft}
          disabled={busy}
          className="h-10 rounded-lg border border-[var(--ac-line)] bg-[var(--ac-surface)] px-4 text-sm font-black text-[var(--ac-ink)] hover:bg-[var(--ac-azure-50)] disabled:opacity-50"
        >
          Mark as draft
        </button>
      </div>
    </form>
  );
}

export function AdminLocationEditor({ location }: { location?: AdminLocationRecord }) {
  return (
    <FormShell title={location ? `Edit ${location.name}` : "New location"}>
      <Field label="Name" defaultValue={location?.name} />
      <Field label="Slug" defaultValue={location?.slug} />
      <Field label="Type" defaultValue={location?.type ?? "city"} />
      <Field label="Parent city" defaultValue={location?.parentCity} />
      <Field label="Parent area" defaultValue={location?.parentArea} />
      <Field label="Parent sector" defaultValue={location?.parentSector} />
      <Textarea label="Local description" defaultValue={location?.localDescription} />
      <Field label="Premium score" defaultValue={String(location?.premiumScore ?? 70)} />
      <Field label="Demand score" defaultValue={String(location?.demandScore ?? 70)} />
      <Textarea label="SEO notes" defaultValue={location?.seoNotes} />
    </FormShell>
  );
}

export function AdminAssetManager() {
  return (
    <FormShell title="Asset manager">
      <Field label="Upload image" type="file" />
      <Field label="Alt text" />
      <Field label="Asset category" defaultValue="SEO pages" />
      <p className="rounded-lg border border-[var(--ac-orange-500)] bg-[var(--ac-warn-50)] p-3 text-sm font-semibold text-[var(--ac-warn)]">Local upload UI is ready. Connect S3, Cloudinary or another storage adapter before production uploads.</p>
    </FormShell>
  );
}

export function AdminSettingsForm() {
  return (
    <FormShell title="Site settings">
      <Field label="Site name" defaultValue="IB Gram" />
      <Field label="Production domain" defaultValue="https://ibgram.com" />
      <Field label="Default OG image" defaultValue="/images/ib-gram-city-og.png" />
      <Field label="Organization name" defaultValue="IB Gram" />
      <Field label="Contact email" defaultValue="support@ibgram.com" />
      <Field label="Default robots behavior" defaultValue="index" />
      <Field label="AI generation default tone" defaultValue="premium, helpful, parent-facing" />
      <p className="rounded-lg border border-[var(--ac-green-600)] bg-[var(--ac-ok-50)] p-3 text-sm font-semibold text-[var(--ac-ok)]">Auth secrets are read from server-only environment variables and are never sent to this form.</p>
    </FormShell>
  );
}

function FormShell({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <form className="grid gap-4 rounded-lg border border-[var(--ac-line)] bg-[var(--ac-surface)] p-4 md:grid-cols-2" onSubmit={(event) => event.preventDefault()}>
      <h2 className="md:col-span-2 text-xl font-black text-[var(--ac-ink)]">{title}</h2>
      {children}
      <div className="md:col-span-2 flex flex-wrap gap-2">
        <button className="h-10 rounded-lg bg-[var(--ac-navy-500)] px-3 text-sm font-black text-white">Save preview</button>
        <button className="h-10 rounded-lg border border-[var(--ac-line)] bg-[var(--ac-surface)] px-3 text-sm font-black text-[var(--ac-ink)]">Send for review</button>
      </div>
    </form>
  );
}

function Field({
  label,
  defaultValue,
  type = "text",
  name,
  required,
  onChange,
}: {
  label: string;
  defaultValue?: string;
  type?: string;
  name?: string;
  required?: boolean;
  onChange?: (e: React.ChangeEvent<HTMLInputElement>) => void;
}) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-xs font-black uppercase tracking-[0.16em] text-[var(--ac-ink-3)]">{label}</span>
      <input name={name} type={type} defaultValue={defaultValue} required={required} onChange={onChange} className="h-10 w-full rounded-lg border border-[var(--ac-line)] bg-[var(--ac-surface-2)] px-3 text-sm font-semibold text-[var(--ac-ink)] outline-none focus:ring-2 focus:ring-[var(--ac-azure-500)]" />
    </label>
  );
}

function Textarea({ label, defaultValue, name }: { label: string; defaultValue?: string; name?: string }) {
  return (
    <label className="block md:col-span-2">
      <span className="mb-1.5 block text-xs font-black uppercase tracking-[0.16em] text-[var(--ac-ink-3)]">{label}</span>
      <textarea name={name} defaultValue={defaultValue} className="min-h-24 w-full rounded-lg border border-[var(--ac-line)] bg-[var(--ac-surface-2)] px-3 py-2 text-sm font-semibold text-[var(--ac-ink)] outline-none focus:ring-2 focus:ring-[var(--ac-azure-500)]" />
    </label>
  );
}
