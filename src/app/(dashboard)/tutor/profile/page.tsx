"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AC_MENU, SearchSelect, type Option } from "@/components/ui/search-select";
import { CURRENCIES } from "@/lib/payment-options";
import { AlertCircle, BadgeCheck, Camera, Check, CheckCircle2, Clock, ExternalLink, EyeOff, Lock, MessageCircle, Plus, Search, ShieldCheck, Trash2, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { PersonAvatar } from "@/components/tutors/PersonAvatar";
import { NotWhileViewing } from "@/components/dashboard/ViewingAs";
import { GroupNav, InlineError, PageTitle, Panel, Skeleton, tutorButton } from "@/components/tutor";
import { Field, tutorField } from "@/components/tutor/chrome";
import { Completeness } from "./Completeness";
import { SubjectLevels } from "./SubjectLevels";
import { SubjectPicker } from "@/components/tutors/SubjectPicker";
import { useCurrentUser } from "@/lib/auth/useCurrentUser";
import { ALL_COUNTRIES, COUNTRIES, DIAL_CODES, getCountryByCode, splitPhone } from "@/lib/countries";
import { IB_SUBJECT_GROUPS, IGCSE_SUBJECT_GROUPS, type SubjectGroup } from "@/lib/tutor/subject-options";
import {
  fetchMyTutorProfile,
  saveMyTutorProfile,
  uploadTutorPhoto,
  type IbProgramme,
  type TeachingMode,
  type TutorProfileInput,
  type TutorProfileStatus,
  type TutorProfileView,
} from "@/lib/tutor/profile";

const MODES: TeachingMode[] = ["online", "home", "hybrid"];
const PROGRAMMES: IbProgramme[] = ["PYP", "MYP", "DP"];
const LANGUAGE_GROUPS: SubjectGroup[] = [
  { label: "Languages", options: ["English", "Hindi", "French", "Spanish", "German", "Mandarin", "Arabic", "Portuguese", "Japanese", "Korean", "Bengali", "Punjabi", "Urdu", "Tamil", "Telugu", "Marathi", "Gujarati", "Kannada", "Malayalam"] },
];
const SPECIALTY_GROUPS: SubjectGroup[] = [
  { label: "Suggestions", options: ["IB Examiner", "IA support", "Extended Essay supervision", "TOK coaching", "Exam strategy", "Past paper practice", "HL specialist", "Concept building", "Doubt clearing", "Board exam preparation", "Olympiad preparation", "SAT / ACT"] },
];
// Location fields are free text: comma-separated, kept as strings while typing.
type ListField = "areas" | "sectors" | "societies";

const EMPTY: TutorProfileInput = {
  displayName: "",
  phone: "",
  email: "",
  headline: "",
  education: "",
  successRate: "",
  avatarUrl: null,
  tags: [],
  languages: [],
  ibSubjects: [],
  igcseSubjects: [],
  ibProgrammes: [],
  experienceYears: null,
  hourlyRate: null,
  currency: "INR",
  responseTime: "",
  availabilityText: "",
  methodology: "",
  slug: "",
  country: "in",
  countryName: "India",
  state: "",
  city: "",
  areas: [],
  sectors: [],
  societies: [],
  travelNotes: "",
  teachingModes: ["online"],
  countriesCovered: [],
  qualifications: [],
  faqs: [],
  bio: "",
  about: "",
};

// Same rule as the server: lowercase letters, numbers and single hyphens.
const toSlug = (value: string) =>
  value.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+/, "").replace(/-{2,}/g, "-").slice(0, 80);
const splitList = (value: string) => value.split(",").map((s) => s.trim()).filter(Boolean);
const toggle = <T,>(list: T[], item: T) => (list.includes(item) ? list.filter((x) => x !== item) : [...list, item]);
const textareaField = (minHeight: string) => tutorField(`h-auto resize-none py-2.5 ${minHeight}`);

/**
 * The three status washes. Each text colour is the readable one on its own
 * wash: orange is the edge and the tint, never the words.
 */
const TONE = {
  warn: { borderColor: "var(--tu-attention)", background: "var(--tu-attention-soft)", color: "var(--ac-ink)" },
  ok: { borderColor: "var(--tu-money)", background: "var(--tu-money-soft)", color: "var(--tu-money)" },
  danger: { borderColor: "var(--ac-danger)", background: "var(--ac-danger-50)", color: "var(--ac-danger)" },
} as const;

/**
 * A toggle chip. Its checkbox is visually hidden, which clips the checkbox's
 * own focus ring to nothing, so the label draws the ring instead — otherwise a
 * keyboard user tabbing through the chips sees nothing move. The tick is there
 * so a chosen chip is not told apart by its fill alone.
 */
const CHIP =
  "inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-full border px-4 text-[14px] font-semibold capitalize transition-colors has-[:focus-visible]:[box-shadow:var(--ac-focus)]";
const CHIP_ON = { borderColor: "var(--ac-navy-900)", background: "var(--ac-navy-50)", color: "var(--ac-navy-900)" };
const CHIP_OFF = { borderColor: "var(--tu-line-input)", background: "var(--ac-surface)", color: "var(--ac-ink-2)" };

/** A two-column form grid on tablet and up; one column on a phone. */
const GRID = "grid grid-cols-1 gap-4 md:grid-cols-2";

function StatusBanner({ status, slug }: { status: TutorProfileStatus; slug?: string }) {
  if (status === "none") return null;
  const map = {
    pending: { icon: Clock, tone: TONE.warn, text: "Your profile is under review. Once an admin publishes it, you will appear on the Find a Tutor page." },
    approved: { icon: BadgeCheck, tone: TONE.ok, text: "Your profile is published and live. Students can find and book demos with you." },
    rejected: { icon: AlertCircle, tone: TONE.danger, text: "Your profile was not approved. Update the details below and save to resubmit." },
  } as const;
  const { icon: Icon, tone, text } = map[status];
  return (
    <div className="flex flex-wrap items-start gap-x-3 gap-y-2 rounded-[var(--ac-radius)] border px-4 py-3 font-medium" style={tone}>
      <Icon aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0 flex-1">{text}</span>
      {status === "approved" && slug && (
        <a href={`/tutor-profile/${slug}/`} target="_blank" rel="noreferrer" className="inline-flex min-h-6 items-center gap-1 font-semibold underline underline-offset-4">
          View public profile <ExternalLink aria-hidden className="size-4" />
        </a>
      )}
    </div>
  );
}

function Chips<T extends string>({ options, value, onChange }: { options: readonly T[]; value: T[]; onChange: (next: T[]) => void }) {
  return (
    <div className="flex flex-wrap gap-2">
      {options.map((option) => {
        const on = value.includes(option);
        return (
          <label key={option} className={CHIP} style={on ? CHIP_ON : CHIP_OFF}>
            <input type="checkbox" className="sr-only" checked={on} onChange={() => onChange(toggle(value, option))} />
            {on && <Check aria-hidden className="size-4" />}
            {option}
          </label>
        );
      })}
    </div>
  );
}

/**
 * One numbered sheet of the form: a 16px heading, one plain sentence, then the
 * fields. The number is wayfinding on a nine-part form, not decoration.
 */
function Section({ step, title, description, children }: { step: number; title: string; description?: string; children: React.ReactNode }) {
  return (
    <Panel>
      <div className="border-b px-4 py-4 md:px-6" style={{ borderColor: "var(--ac-line)" }}>
        <h2 className="tu-section flex items-center gap-2.5 text-[length:var(--ac-text-lg)]">
          <span
            className="tu-fig grid size-6 shrink-0 place-items-center rounded-full text-[length:var(--ac-text-xs)] font-semibold"
            style={{ background: "var(--ac-navy-50)", color: "var(--ac-navy-900)" }}
          >
            {step}
          </span>
          {title}
        </h2>
        {description && (
          <p className="mt-1 max-w-[64ch] text-[14px]" style={{ color: "var(--ac-ink-2)" }}>
            {description}
          </p>
        )}
      </div>
      <div className="px-4 py-5 md:px-6">{children}</div>
    </Panel>
  );
}

/**
 * Every currency a tutor can price themselves in.
 *
 * The same `CURRENCIES` list the checkout offers, so a tutor cannot choose
 * something the buyer's side has no way to quote. Full names on the labels
 * because "SAR" and "SGD" are one keystroke apart and mean very different
 * amounts of money.
 */
const TUTOR_CURRENCY_OPTIONS: Option[] = CURRENCIES.map((code) => {
  let label = code;
  try {
    const full = new Intl.DisplayNames(["en"], { type: "currency" }).of(code);
    if (full && full !== code) label = `${code} - ${full}`;
  } catch {
    // Intl throws on a code it does not know; the bare code is fine.
  }
  return { value: code, label };
});

export default function TutorProfilePage() {
  return (
    <NotWhileViewing what="The profile form">
      <TutorProfileForm />
    </NotWhileViewing>
  );
}

function TutorProfileForm() {
  const router = useRouter();
  const { user } = useCurrentUser();
  const [view, setView] = useState<TutorProfileView | null>(null);
  const [form, setForm] = useState<TutorProfileInput>(EMPTY);
  const [lists, setLists] = useState<Record<ListField, string>>({ areas: "", sectors: "", societies: "" });
  const [curricula, setCurricula] = useState({ ib: true, igcse: false });
  const [experience, setExperience] = useState("");
  const [rate, setRate] = useState("");
  const [countryQuery, setCountryQuery] = useState("");
  const [citySuggestions, setCitySuggestions] = useState<Array<{ city: string; state: string }>>([]);
  // WhatsApp number = dial-code country + local digits; stored as "+<code> <digits>".
  const [waCountry, setWaCountry] = useState("in");
  const [waLocal, setWaLocal] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const set = <K extends keyof TutorProfileInput>(key: K, value: TutorProfileInput[K]) => setForm((f) => ({ ...f, [key]: value }));
  const setLevel = (key: string, level: string) =>
    setForm((f) => ({ ...f, subjectLevels: { ...(f.subjectLevels ?? {}), [key]: level } }));

  useEffect(() => {
    if (user && user.accountType !== "tutor") router.replace("/student");
  }, [user, router]);

  // Prefill name and contact email from the account for a brand-new profile.
  // Done during render, once per signed-in account, rather than in an effect:
  // the form is plain state and a hydrated profile overwrites it anyway.
  const [prefilledFor, setPrefilledFor] = useState<string | null>(null);
  if (user && !view?.profile && prefilledFor !== user.id) {
    setPrefilledFor(user.id);
    setForm((f) => ({
      ...f,
      displayName: f.displayName || [user.firstName, user.lastName].filter(Boolean).join(" "),
      email: f.email || user.email,
    }));
  }

  const hydrate = useCallback((v: TutorProfileView) => {
    setView(v);
    const p = v.profile;
    if (!p) return;
    setForm({ ...EMPTY, ...p, teachingModes: p.teachingModes.length ? p.teachingModes : ["online"] });
    setLists({ areas: p.areas.join(", "), sectors: p.sectors.join(", "), societies: p.societies.join(", ") });
    setCurricula({ ib: p.ibSubjects.length > 0 || p.ibProgrammes.length > 0, igcse: p.igcseSubjects.length > 0 });
    setExperience(p.experienceYears != null ? String(p.experienceYears) : "");
    setRate(p.hourlyRate ?? "");
    const wa = splitPhone(p.phone);
    setWaCountry(wa.country);
    setWaLocal(wa.local);
  }, []);

  // Existing cities of the chosen country, so tutors pick the site's spelling (e.g. Gurugram).
  useEffect(() => {
    let active = true;
    fetch(`/api/locations/cities/?country=${form.country}`)
      .then((r) => r.json())
      .then((body: { cities?: Array<{ city: string; state: string }> }) => active && setCitySuggestions(body.cities ?? []))
      .catch(() => active && setCitySuggestions([]));
    return () => {
      active = false;
    };
  }, [form.country]);

  useEffect(() => {
    fetchMyTutorProfile()
      .then(hydrate)
      .catch(() => setError("Could not load your profile."))
      .finally(() => setLoading(false));
  }, [hydrate]);

  const onPhoto = async (file: File | undefined) => {
    if (!file) return;
    setUploading(true);
    setError(null);
    try {
      set("avatarUrl", await uploadTutorPhoto(file));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not upload the photo.");
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const fail = (message: string) => {
    setError(message);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaved(false);
    const ibSubjects = curricula.ib ? form.ibSubjects : [];
    const igcseSubjects = curricula.igcse ? form.igcseSubjects : [];
    if (!/^\d{6,14}$/.test(waLocal)) return fail("Enter your WhatsApp number (digits only, without the country code).");
    if (!curricula.ib && !curricula.igcse) return fail("Choose IB, IGCSE or both.");
    if (!ibSubjects.length && !igcseSubjects.length) return fail("Pick at least one subject you teach.");
    if (!form.teachingModes.length) return fail("Pick at least one teaching mode.");
    setSaving(true);
    try {
      const v = await saveMyTutorProfile({
        ...form,
        areas: splitList(lists.areas),
        sectors: splitList(lists.sectors),
        societies: splitList(lists.societies),
        phone: `+${DIAL_CODES[waCountry]} ${waLocal}`,
        email: form.email.trim(),
        slug: form.slug.replace(/-+$/, ""),
        ibSubjects,
        igcseSubjects,
        // Every subject being saved, with its level ("" for none). The server
        // keeps a subject's stored rows unless this differs from what it showed.
        subjectLevels: Object.fromEntries(
          [...ibSubjects.map((name) => `IB:${name}`), ...igcseSubjects.map((name) => `IGCSE:${name}`)].map((key) => [
            key,
            form.subjectLevels?.[key]?.trim() ?? "",
          ]),
        ),
        ibProgrammes: curricula.ib ? form.ibProgrammes : [],
        // Only send a photo uploaded here; the server keeps the current one otherwise.
        avatarUrl: form.avatarUrl?.startsWith("/api/media/tutor-photos/") ? form.avatarUrl : null,
        experienceYears: experience ? Number(experience) : null,
        // Sent as the text the tutor typed; the server validates it into the
        // exact decimal it stores. Never Number(): this is money.
        hourlyRate: rate.trim() || null,
        qualifications: form.qualifications.filter((q) => q.title.trim()),
        faqs: form.faqs.filter((f) => f.question.trim() && f.answer.trim()),
      });
      hydrate(v);
      setSaved(true);
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (err) {
      fail(err instanceof Error ? err.message : "Could not save your profile.");
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <Skeleton lines={4} height={120} label="Loading your profile" />;

  const isNew = view?.status === "none";
  const profileWords = [form.displayName, form.headline, form.bio, form.about, ...form.ibSubjects, ...form.igcseSubjects]
    .join(" ")
    .split(/\s+/)
    .filter(Boolean).length;
  const allCountries = form.countriesCovered.includes(ALL_COUNTRIES);
  const listInput = (field: ListField, placeholder: string) => (
    <input id={field} value={lists[field]} onChange={(e) => setLists((l) => ({ ...l, [field]: e.target.value }))} placeholder={placeholder} {...tutorField()} />
  );
  const rowList = (key: "qualifications" | "faqs") => form[key] as Array<Record<string, string>>;
  const updateRow = (key: "qualifications" | "faqs", i: number, field: string, value: string) =>
    set(key, rowList(key).map((row, j) => (j === i ? { ...row, [field]: value } : row)) as never);
  const removeRow = (key: "qualifications" | "faqs", i: number) => set(key, rowList(key).filter((_, j) => j !== i) as never);

  return (
    <div className="flex flex-col gap-6 md:gap-8">
      <PageTitle
        title={isNew ? "Build your public profile" : "Your public profile"}
        lede={
          isNew
            ? "Complete your profile and submit it. Our team reviews new profiles before they go live on the Find a Tutor page."
            : "This is what students see. Changes to a published profile go live within a few minutes."
        }
      >
        <GroupNav group="profile" label="Profile sections" />
      </PageTitle>

      {/* Live, not on save: a tutor writing their introduction watches the
          number move rather than finding out after a reload. */}
      <Completeness
        ibSubjects={form.ibSubjects}
        igcseSubjects={form.igcseSubjects}
        subjectLevels={form.subjectLevels ?? {}}
        curricula={curricula}
        city={form.city}
        areas={lists.areas}
        sectors={lists.sectors}
        societies={lists.societies}
        modes={form.teachingModes}
        languages={form.languages}
        rate={rate}
        experience={experience}
        education={form.education}
        bio={form.bio}
        about={form.about}
        avatarUrl={form.avatarUrl}
        slug={view?.profile?.slug ?? ""}
        published={view?.status === "approved"}
      />

      {view && <StatusBanner status={view.status} slug={view.profile?.slug} />}
      {saved && (
        <div role="status" className="flex items-center gap-2 rounded-[var(--ac-radius)] border px-4 py-3 font-medium" style={TONE.ok}>
          <CheckCircle2 aria-hidden className="size-4 shrink-0" /> Saved. {view?.status === "approved" ? "Your changes are live." : "Sent for admin review."}
        </div>
      )}
      {error && <InlineError>{error}</InlineError>}

      <form onSubmit={submit} className="flex flex-col gap-6">
        <Section step={1} title="Profile photo" description="A clear, friendly headshot. Shown on your tutor card and profile page.">
          <div className="flex flex-wrap items-center gap-5">
            <PersonAvatar src={form.avatarUrl ?? user?.avatarUrl} name={form.displayName || "Tutor"} className="size-24 text-2xl" />
            <div className="flex min-w-0 flex-col items-start gap-2">
              <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" aria-hidden="true" tabIndex={-1} onChange={(e) => onPhoto(e.target.files?.[0])} />
              <button type="button" disabled={uploading} onClick={() => fileRef.current?.click()} {...tutorButton("ghost")}>
                <Camera aria-hidden className="size-4" /> {uploading ? "Uploading…" : form.avatarUrl ? "Change photo" : "Upload photo"}
              </button>
              <p className="text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
                JPG, PNG or WebP, up to 5 MB.
              </p>
            </div>
          </div>
        </Section>

        <Section step={2} title="Contact details" description="Both are required to create your profile.">
          <div className="mb-5 flex items-start gap-3 rounded-[var(--ac-radius)] p-4" style={{ background: "var(--ac-surface-2)" }}>
            <ShieldCheck aria-hidden className="mt-0.5 size-4 shrink-0" style={{ color: "var(--ac-navy-900)" }} />
            <div className="min-w-0">
              <p className="font-semibold" style={{ color: "var(--ac-ink)" }}>
                Your contact details stay private
              </p>
              <ul className="mt-1.5 flex flex-col gap-1 text-[14px]" style={{ color: "var(--ac-ink-2)" }}>
                <li className="flex gap-2"><Lock aria-hidden className="mt-0.5 size-4 shrink-0" style={{ color: "var(--ac-ink-3)" }} /> Never shown on your public profile or tutor card.</li>
                <li className="flex gap-2"><EyeOff aria-hidden className="mt-0.5 size-4 shrink-0" style={{ color: "var(--ac-ink-3)" }} /> Students and parents cannot see them.</li>
                <li className="flex gap-2"><MessageCircle aria-hidden className="mt-0.5 size-4 shrink-0" style={{ color: "var(--ac-ink-3)" }} /> Only the IB Gram team uses them, to send you students and updates.</li>
              </ul>
            </div>
          </div>
          {/* Side by side only once each half can hold the country picker and
              the number on one line. */}
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            <Field id="phone" label="WhatsApp number *">
              <div className="flex flex-col gap-2 sm:flex-row">
                <div className="sm:w-52 sm:shrink-0">
                  <SearchSelect
                    label="Country code"
                    value={waCountry}
                    onChange={setWaCountry}
                    options={COUNTRIES.map((c) => ({ value: c.code, label: `${c.name} (+${DIAL_CODES[c.code]})` }))}
                    searchPlaceholder="Search country or code"
                    {...tutorField()}
                    menuClassName={AC_MENU}
                  />
                </div>
                <input
                  id="phone"
                  type="tel"
                  inputMode="numeric"
                  value={waLocal}
                  onChange={(e) => setWaLocal(e.target.value.replace(/\D/g, "").slice(0, 14))}
                  placeholder="9876543210"
                  {...tutorField("min-w-0 sm:flex-1")}
                  required
                />
              </div>
            </Field>
            <Field id="email" label="Contact email *" hint="Defaults to your login email. Change it if you prefer another address.">
              <input id="email" type="email" value={form.email} onChange={(e) => set("email", e.target.value)} {...tutorField()} required />
            </Field>
          </div>
        </Section>

        <Section step={3} title="Basic details" description="Your name, your link, and the words a parent reads first.">
          <div className={GRID}>
            <Field id="displayName" label="Full name *">
              <input id="displayName" value={form.displayName} onChange={(e) => set("displayName", e.target.value)} {...tutorField()} required minLength={2} />
            </Field>
            <Field
              id="slug"
              label="Profile link"
              hint={isNew && !form.slug ? "Leave empty to use your name. You can change it later." : "Changing it changes your public URL; old links stop working."}
            >
              {/* No overflow clip on the group: the input sits flush with its
                  edges, so clipping would hide the input's focus ring. The
                  prefix rounds its own corners instead. */}
              <div className="flex min-w-0 items-stretch rounded-[var(--ac-radius-sm)] border border-[var(--tu-line-input)] bg-[var(--ac-surface)]">
                <span className="flex shrink-0 items-center rounded-l-[var(--ac-radius-sm)] border-r border-[var(--ac-line)] bg-[var(--ac-surface-2)] px-3 text-[14px] font-semibold text-[var(--ac-ink-3)]">
                  <span className="hidden xl:inline">ibgram.com</span>/tutor-profile/
                </span>
                <input
                  id="slug"
                  value={form.slug}
                  onChange={(e) => set("slug", toSlug(e.target.value))}
                  placeholder={toSlug(form.displayName).replace(/-+$/, "") || "your-name"}
                  className="h-11 min-w-0 flex-1 bg-transparent px-3 text-[var(--ac-ink)] max-md:text-[16px]"
                />
              </div>
            </Field>
            <Field id="headline" label="Headline" className="md:col-span-2">
              <input id="headline" value={form.headline} onChange={(e) => set("headline", e.target.value)} placeholder="e.g. IB DP Maths & Physics specialist · 10+ yrs" {...tutorField()} />
            </Field>
            <Field id="bio" label="Professional biography (short, shown on your tutor card)" className="md:col-span-2">
              <textarea id="bio" value={form.bio} onChange={(e) => set("bio", e.target.value)} maxLength={600} {...textareaField("min-h-24")} placeholder="One or two lines about how you help students." />
            </Field>
            <Field id="about" label="About (long, shown on your profile page)" className="md:col-span-2">
              <textarea id="about" value={form.about} onChange={(e) => set("about", e.target.value)} maxLength={5000} {...textareaField("min-h-36")} placeholder="Your experience, the students you help and the results they get." />
            </Field>
            {/* Same count as the sitemap gate in getPublicTutorProfileSitemapEntries (35 words). */}
            <div className="rounded-[var(--ac-radius)] border px-4 py-3 md:col-span-2" style={profileWords >= 35 ? TONE.ok : TONE.warn}>
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[14px] font-semibold">
                <span className="min-w-0">{profileWords >= 35 ? "Your profile text is long enough to appear on Google." : "Write a little more so your profile can appear on Google."}</span>
                <span className="tu-fig shrink-0">{Math.min(profileWords, 35)}/35 words</span>
              </div>
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[var(--ac-surface)]">
                <div
                  className="h-full rounded-full transition-all"
                  style={{ width: `${Math.min(100, (profileWords / 35) * 100)}%`, background: profileWords >= 35 ? "var(--tu-money-fill)" : "var(--tu-attention)" }}
                />
              </div>
            </div>
          </div>
        </Section>

        <Section step={4} title="Curriculum & subjects" description="Choose what you teach, then search and pick your subjects.">
          <div className="flex flex-col gap-5">
            <div className="flex flex-wrap gap-2">
              {([["ib", "IB"], ["igcse", "IGCSE / Cambridge"]] as const).map(([key, label]) => (
                <label key={key} className={CHIP} style={curricula[key] ? CHIP_ON : CHIP_OFF}>
                  <input type="checkbox" className="sr-only" checked={curricula[key]} onChange={(e) => setCurricula((c) => ({ ...c, [key]: e.target.checked }))} />
                  {curricula[key] && <Check aria-hidden className="size-4" />}
                  {label}
                </label>
              ))}
            </div>

            {curricula.ib && (
              <div className="flex flex-col gap-4 rounded-[var(--ac-radius)] border border-[var(--ac-line)] p-4">
                <div className="space-y-1.5">
                  <span className="ac-section block">IB programmes</span>
                  <Chips options={PROGRAMMES} value={form.ibProgrammes} onChange={(v) => set("ibProgrammes", v)} />
                </div>
                <div className="space-y-1.5">
                  <span className="ac-section block">IB subjects *</span>
                  <SubjectPicker idPrefix="ib" searchPlaceholder="Search IB subjects, e.g. Physics" groups={IB_SUBJECT_GROUPS} value={form.ibSubjects} onChange={(v) => set("ibSubjects", v)} />
                </div>
                <SubjectLevels curriculum="IB" subjects={form.ibSubjects} levels={form.subjectLevels ?? {}} onChange={setLevel} />
              </div>
            )}

            {curricula.igcse && (
              <div className="space-y-1.5 rounded-[var(--ac-radius)] border border-[var(--ac-line)] p-4">
                <span className="ac-section block">IGCSE subjects *</span>
                <SubjectPicker idPrefix="igcse" searchPlaceholder="Search IGCSE subjects, e.g. Chemistry" groups={IGCSE_SUBJECT_GROUPS} value={form.igcseSubjects} onChange={(v) => set("igcseSubjects", v)} />
                <SubjectLevels curriculum="IGCSE" subjects={form.igcseSubjects} levels={form.subjectLevels ?? {}} onChange={setLevel} />
              </div>
            )}
          </div>
        </Section>

        <Section step={5} title="Experience, fees & availability" description="What you charge and when you teach. Families compare these first.">
          <div className={GRID}>
            <Field id="exp" label="Experience (years)">
              <input id="exp" type="number" min="0" max="60" value={experience} onChange={(e) => setExperience(e.target.value)} {...tutorField()} />
            </Field>
            <Field id="rate" label="Hourly rate">
              <div className="flex gap-2">
                {/**
                  * Searchable, and every currency the platform can quote.
                  *
                  * This was a two-option dropdown — rupees or dollars. A tutor
                  * in Dubai, Singapore or London had no way to state what they
                  * actually charge in, and the admin console could already set
                  * any of the 165 currencies with a stored rate: so a tutor
                  * priced in AED by an operator could not see it here, and
                  * saving this form would have quietly reset them to rupees.
                  *
                  * The same control the public checkout and the admin editor
                  * use, so the three places a currency is chosen now offer the
                  * same set.
                  */}
                <div className="w-44 shrink-0">
                  <SearchSelect
                    name="currency"
                    label="Currency"
                    value={form.currency}
                    onChange={(next) => set("currency", next)}
                    options={TUTOR_CURRENCY_OPTIONS}
                    searchPlaceholder="Search currency"
                    // SearchSelect takes no style prop, so the house field
                    // colours ride along as classes here.
                    className={cn(tutorField().className, "border-[var(--ac-line-strong)] bg-[var(--ac-surface)] text-[var(--ac-ink)]")}
                    menuClassName="border-[var(--ac-line)] bg-[var(--ac-surface)] text-[var(--ac-ink)]"
                  />
                </div>
                <input id="rate" type="number" min="0" value={rate} onChange={(e) => setRate(e.target.value)} placeholder="1500" {...tutorField("min-w-0 flex-1")} />
              </div>
            </Field>
            <Field id="successRate" label="Success rate" hint="Only if you can back it up, e.g. 95% of students improved a grade.">
              <input id="successRate" value={form.successRate} onChange={(e) => set("successRate", e.target.value)} placeholder="e.g. 95%" maxLength={40} {...tutorField()} />
            </Field>
            <Field id="responseTime" label="Response time">
              <input id="responseTime" value={form.responseTime} onChange={(e) => set("responseTime", e.target.value)} placeholder="e.g. Within 2 hours" {...tutorField()} />
            </Field>
            <Field id="availability" label="Availability" className="md:col-span-2">
              <input id="availability" value={form.availabilityText} onChange={(e) => set("availabilityText", e.target.value)} placeholder="e.g. Mon–Sat, 4–9 pm IST" {...tutorField()} />
            </Field>
          </div>
        </Section>

        <Section step={6} title="Teaching style" description="How you teach, what you are known for, and the languages you teach in.">
          <div className="flex flex-col gap-5">
            <div className="space-y-1.5">
              <span className="ac-section block">Teaching modes *</span>
              <Chips options={MODES} value={form.teachingModes} onChange={(v) => set("teachingModes", v)} />
            </div>
            <Field id="methodology" label="Teaching methodology">
              <textarea id="methodology" value={form.methodology} onChange={(e) => set("methodology", e.target.value)} maxLength={4000} {...textareaField("min-h-28")} placeholder="How you structure lessons, practice and feedback." />
            </Field>
            <div className="space-y-1.5">
              <span className="ac-section block">Specialties (shown as badges on your card)</span>
              <SubjectPicker idPrefix="tags" searchPlaceholder="Search specialties" groups={SPECIALTY_GROUPS} value={form.tags} onChange={(v) => set("tags", v.slice(0, 12))} />
            </div>
            <div className="space-y-1.5">
              <span className="ac-section block">Languages you teach in</span>
              <SubjectPicker idPrefix="languages" searchPlaceholder="Search languages" groups={LANGUAGE_GROUPS} value={form.languages} onChange={(v) => set("languages", v.slice(0, 10))} />
            </div>
          </div>
        </Section>

        <Section step={7} title="Location & coverage" description="Where you teach in person, and the countries you cover online.">
          <div className={GRID}>
            <Field id="country" label="Country *">
              <SearchSelect
                id="country"
                label="Country"
                value={form.country}
                onChange={(code) => {
                  const c = getCountryByCode(code);
                  setForm((f) => ({ ...f, country: code, countryName: c?.name ?? code.toUpperCase(), state: "", city: "" }));
                }}
                options={COUNTRIES.map((c) => ({ value: c.code, label: c.name }))}
                searchPlaceholder={`Search ${COUNTRIES.length} countries`}
                {...tutorField()}
                menuClassName={AC_MENU}
              />
            </Field>
            <Field id="state" label="State / region *">
              <input id="state" list="state-options" value={form.state} onChange={(e) => set("state", e.target.value)} placeholder="Haryana" {...tutorField()} required minLength={2} />
              <datalist id="state-options">
                {[...new Set(citySuggestions.map((c) => c.state))].map((st) => (
                  <option key={st} value={st} />
                ))}
              </datalist>
            </Field>
            <Field id="city" label="City *" hint="Pick from the list when your city is there.">
              <input
                id="city"
                list="city-options"
                value={form.city}
                onChange={(e) => {
                  const city = e.target.value;
                  const known = citySuggestions.find((c) => c.city.toLowerCase() === city.trim().toLowerCase());
                  setForm((f) => ({ ...f, city, ...(known ? { state: known.state } : {}) }));
                }}
                placeholder="Gurugram"
                {...tutorField()}
                required
                minLength={2}
              />
              <datalist id="city-options">
                {citySuggestions.map((c) => (
                  <option key={`${c.city}-${c.state}`} value={c.city}>{c.state}</option>
                ))}
              </datalist>
            </Field>
            <Field id="areas" label="Areas (comma separated)">
              {listInput("areas", "Golf Course Road, DLF Phase 5")}
            </Field>
            <Field id="sectors" label="Sectors (comma separated)">
              {listInput("sectors", "Sector 54, Sector 57")}
            </Field>
            <Field id="societies" label="Societies (comma separated)">
              {listInput("societies", "DLF The Crest, M3M Golf Estate")}
            </Field>
            <Field id="travelNotes" label="Travel notes (home tutoring)" className="md:col-span-2">
              <input id="travelNotes" value={form.travelNotes} onChange={(e) => set("travelNotes", e.target.value)} placeholder="e.g. Travels up to 8 km from Sector 56" {...tutorField()} />
            </Field>
            <div className="flex flex-col gap-2 md:col-span-2">
              <span className="ac-section block">Countries covered (online lessons, shown on your card)</span>
              <label className="flex min-h-11 cursor-pointer items-center gap-2.5 md:min-h-9">
                <input type="checkbox" checked={allCountries} onChange={(e) => set("countriesCovered", e.target.checked ? [ALL_COUNTRIES] : [])} className="size-4 accent-[var(--ac-navy-900)]" />
                All countries (worldwide online)
              </label>
              {!allCountries && (
                <>
                  <div className="relative">
                    <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-[var(--ac-ink-3)]" />
                    {/* Native datalist: type to search, pick a match and it is added. */}
                    <input
                      aria-label="Search and add a country"
                      list="country-options"
                      value={countryQuery}
                      onChange={(e) => {
                        const match = COUNTRIES.find((c) => c.name.toLowerCase() === e.target.value.trim().toLowerCase());
                        if (match && !form.countriesCovered.includes(match.code)) {
                          set("countriesCovered", [...form.countriesCovered, match.code]);
                          setCountryQuery("");
                        } else {
                          setCountryQuery(e.target.value);
                        }
                      }}
                      placeholder="Search a country, e.g. Singapore"
                      {...tutorField("pl-9")}
                    />
                    <datalist id="country-options">
                      {COUNTRIES.filter((c) => !form.countriesCovered.includes(c.code)).map((c) => (
                        <option key={c.code} value={c.name} />
                      ))}
                    </datalist>
                  </div>
                  {form.countriesCovered.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {form.countriesCovered.map((code) => {
                        const name = getCountryByCode(code)?.name ?? code.toUpperCase();
                        return (
                          <span key={code} className="inline-flex min-h-9 items-center gap-1 rounded-full bg-[var(--ac-navy-50)] pl-3 pr-1 text-[14px] font-semibold text-[var(--ac-navy-900)]">
                            {name}
                            {/* Named, because a row of buttons all called "Remove" tells a screen reader nothing. */}
                            <button type="button" aria-label={`Remove ${name}`} onClick={() => set("countriesCovered", form.countriesCovered.filter((c) => c !== code))} className="grid size-7 place-items-center rounded-full hover:bg-[var(--ac-surface)]">
                              <X aria-hidden className="size-4" />
                            </button>
                          </span>
                        );
                      })}
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </Section>

        <Section step={8} title="Education & qualifications" description="Degrees, certificates and examiner roles. Each one shows as a card on your profile.">
          <div className="flex flex-col gap-5">
            <Field id="education" label="Education background" hint="One qualification per line. Each line shows as its own card at the top of your profile.">
              <textarea id="education" value={form.education} onChange={(e) => set("education", e.target.value)} maxLength={2000} {...textareaField("min-h-24")} placeholder={"M.Sc. Physics, Delhi University\nB.Ed., Jamia Millia Islamia"} />
            </Field>
            <div className="flex flex-col items-start gap-3">
              <p className="ac-section">Qualifications & background (cards on your profile)</p>
              {form.qualifications.map((q, i) => (
                <div key={i} className="grid w-full gap-2 rounded-[var(--ac-radius)] border border-[var(--ac-line)] p-3 sm:grid-cols-[minmax(0,1fr)_auto]">
                  <div className="flex min-w-0 flex-col gap-2">
                    <input aria-label="Qualification title" value={q.title} onChange={(e) => updateRow("qualifications", i, "title", e.target.value)} placeholder="e.g. IB Mathematics Examiner" {...tutorField()} />
                    <textarea aria-label="Qualification description" value={q.description} maxLength={600} onChange={(e) => updateRow("qualifications", i, "description", e.target.value)} placeholder="One or two lines of detail (optional)" {...textareaField("min-h-16")} />
                  </div>
                  <button type="button" aria-label="Remove qualification" onClick={() => removeRow("qualifications", i)} {...tutorButton("ghost", "self-start")}>
                    <Trash2 aria-hidden className="size-4" />
                  </button>
                </div>
              ))}
              {form.qualifications.length < 10 && (
                <button type="button" onClick={() => set("qualifications", [...form.qualifications, { title: "", description: "" }])} {...tutorButton()}>
                  <Plus aria-hidden className="size-4" /> Add qualification
                </button>
              )}
            </div>
          </div>
        </Section>

        <Section step={9} title="FAQs" description="Questions parents and students often ask you. Shown on your profile page.">
          <div className="flex flex-col items-start gap-3">
            {form.faqs.map((f, i) => (
              <div key={i} className="grid w-full gap-2 rounded-[var(--ac-radius)] border border-[var(--ac-line)] p-3 sm:grid-cols-[minmax(0,1fr)_auto]">
                <div className="flex min-w-0 flex-col gap-2">
                  <input aria-label="Question" value={f.question} onChange={(e) => updateRow("faqs", i, "question", e.target.value)} placeholder="e.g. Do you help with the Maths IA?" {...tutorField()} />
                  <textarea aria-label="Answer" value={f.answer} maxLength={2000} onChange={(e) => updateRow("faqs", i, "answer", e.target.value)} placeholder="Your answer" {...textareaField("min-h-16")} />
                </div>
                <button type="button" aria-label="Remove FAQ" onClick={() => removeRow("faqs", i)} {...tutorButton("ghost", "self-start")}>
                  <Trash2 aria-hidden className="size-4" />
                </button>
              </div>
            ))}
            {form.faqs.length === 0 && (
              <p className="text-[14px]" style={{ color: "var(--ac-ink-3)" }}>
                No questions yet. Two or three short answers save a parent a message.
              </p>
            )}
            {form.faqs.length < 12 && (
              <button type="button" onClick={() => set("faqs", [...form.faqs, { question: "", answer: "" }])} {...tutorButton()}>
                <Plus aria-hidden className="size-4" /> Add FAQ
              </button>
            )}
          </div>
        </Section>

        <div className="tu-panel flex flex-col gap-3 px-4 py-4 md:flex-row md:items-center md:justify-between md:px-6">
          <p className="text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
            Fields marked * are required.
          </p>
          <button type="submit" disabled={saving || uploading} {...tutorButton("primary", "w-full md:w-auto md:px-8")}>
            {saving ? "Saving…" : isNew ? "Create profile & submit for review" : "Save changes"}
          </button>
        </div>
      </form>
    </div>
  );
}
