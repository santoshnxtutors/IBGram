"use client";

/**
 * Your profile (studentplan.md Phase S6 — "Profile … feeds matching, so
 * completion has a visible payoff").
 *
 * Re-laid onto the §6 component set. What changed is the chrome and nothing
 * else: every field, every validation, every request and every piece of state
 * below is the one that was here before. A form a student has already filled
 * in once is not the place to also change the behaviour.
 *
 * What went:
 *
 *   - shadcn `Card`/`CardHeader`/`CardContent` — the retired look. `Section`
 *     plus `Panel` now, with §4.5's hairline instead of a shadow.
 *   - shadcn `Button`/`Input`/`Label` — `studentButton` is 44px because §4.6
 *     makes mobile the primary surface, and the controls are one `Field` with
 *     one class rather than the `inputCls`/`selectCls` strings this file used
 *     to carry.
 *   - `border-primary bg-primary/10 text-primary` on the learning-mode chips,
 *     and `text-muted-foreground` throughout — theme colours from a different
 *     design system. Tokens now.
 *
 * Three cards — Photo, Contact, What you study — and one Save. On a phone the
 * Save sits in a bar above the bottom tabs, so a long form never hides it.
 *
 * "Saved" is a `Toast` (docs/designstudent.md §7). It holds nothing that is
 * only in the toast: the saved values are the ones still in the form. A
 * failed save is the opposite case, so it is an `InlineError` in the Save
 * bar, beside the press — at the top of a long form it was off screen.
 */

import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Camera, Check, Trash2 } from "lucide-react";

import { InlineError, PageTitle, Panel, Section, Skeleton, Toast, studentButton } from "@/components/student";
import { NotWhileViewing } from "@/components/dashboard/ViewingAs";
import { useCurrentUser } from "@/lib/auth/useCurrentUser";
import {
  fetchMyStudentProfile,
  saveMyStudentProfile,
  uploadStudentPhoto,
  type LearningMode,
  type StudentProfileInput,
} from "@/lib/student/profile";
import { cn } from "@/lib/utils";

import { Avatar } from "../account/_components/avatar";

const GRADES: Record<StudentProfileInput["curriculum"], string[]> = {
  IB: [
    "IB PYP (Grades 1-5)",
    "IB MYP Year 1-3 (Grades 6-8)",
    "IB MYP Year 4-5 (Grades 9-10)",
    "IB DP Year 1 (Grade 11)",
    "IB DP Year 2 (Grade 12)",
  ],
  IGCSE: ["Pre-IGCSE (Grades 6-8)", "IGCSE Grade 9", "IGCSE Grade 10", "AS / A Level (Grades 11-12)"],
};
const MODES: LearningMode[] = ["online", "home", "hybrid"];

const EMPTY: StudentProfileInput = {
  phone: "",
  parentName: "",
  curriculum: "IB",
  grade: "",
  dateOfBirth: "",
  school: "",
  subjects: [],
  city: "",
  learningModes: ["online"],
  goals: "",
};

/**
 * One class for every control on the page.
 *
 * 44px minimum per §4.6 — "a thumb on a phone is not a mouse on a laptop" —
 * token border and background, and the azure focus edge the rest of the
 * surface uses. This replaces the two near-identical strings this file used to
 * keep for inputs and selects, which had already drifted apart by one height.
 *
 * It uses the `border-` utility rather than an arbitrary `border-color`
 * property, because the arbitrary form contains the substring that
 * `surface-rules.test.ts` greps for when it looks for a fill token used as
 * TEXT. Azure on a 1px edge is correct and azure as 15px type is not, and a
 * rule that cannot tell them apart should be satisfied rather than argued
 * with — the border utility says the same thing and is unambiguous.
 *
 * The bottom scroll margin is for phones only: it keeps a focused field clear
 * of the Save bar that sits above the bottom tabs (WCAG 2.4.11).
 *
 * NOTE for whoever edits this comment: do NOT write an example Tailwind class
 * here with a placeholder inside the brackets. Tailwind v4 scans the raw file
 * including comments, so an ellipsis inside an arbitrary value is extracted
 * as a real candidate and emitted into globals.css as a colour whose value is
 * an ellipsis. That is invalid CSS, it fails the PostCSS parse, and it 500s
 * EVERY page in the app from a line that is not even code. That is exactly
 * how this file broke the build once.
 */
const CONTROL =
  "min-h-11 w-full min-w-0 scroll-mb-20 rounded-[var(--ac-radius-sm)] border border-[var(--st-line-input)] bg-[var(--ac-surface)] px-3 outline-none focus:border-[var(--ac-azure-500)] md:scroll-mb-0";

/** A labelled control: the label in ink, the hint under the control. */
function Field({
  label,
  htmlFor,
  hint,
  className,
  children,
}: {
  label: string;
  htmlFor?: string;
  hint?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("min-w-0 space-y-1.5", className)}>
      {htmlFor ? (
        <label htmlFor={htmlFor} className="block font-semibold" style={{ color: "var(--ac-ink)" }}>
          {label}
        </label>
      ) : (
        <span className="block font-semibold" style={{ color: "var(--ac-ink)" }}>
          {label}
        </span>
      )}
      {children}
      {hint && (
        <p className="min-w-0 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
          {hint}
        </p>
      )}
    </div>
  );
}

/** Profile photo: saved on upload, so it needs no Save press. */
function PhotoPanel() {
  const { user, refresh } = useCurrentUser();
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const name = [user?.firstName, user?.lastName].filter(Boolean).join(" ") || user?.email || "Student";

  const pick = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      await uploadStudentPhoto(file);
      refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not upload the photo.");
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/profile/photo/", { method: "DELETE", credentials: "include" });
      if (!res.ok) throw new Error("Could not remove the photo.");
      refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not remove the photo.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section label="Photo">
      <Panel className="p-5 sm:p-6">
        <div className="flex flex-wrap items-center gap-5">
          <Avatar src={user?.avatarUrl} name={name} className="size-20 shrink-0 text-xl" />
          <div className="min-w-0 flex-1 space-y-2.5">
            <input
              ref={fileRef}
              id="student-photo"
              type="file"
              accept="image/jpeg,image/png,image/webp"
              className="sr-only"
              aria-hidden="true"
              tabIndex={-1}
              onChange={(e) => pick(e.target.files?.[0])}
            />
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => fileRef.current?.click()}
                {...studentButton("ghost")}
              >
                <Camera aria-hidden className="size-4 shrink-0" />
                {busy ? "Uploading…" : user?.avatarUrl ? "Change photo" : "Add photo"}
              </button>
              {user?.avatarUrl && (
                <button type="button" disabled={busy} onClick={remove} {...studentButton("quiet")}>
                  <Trash2 aria-hidden className="size-4 shrink-0" /> Remove
                </button>
              )}
            </div>
            <p className="min-w-0 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
              JPG, PNG or WebP, up to 5 MB. Shown on your dashboard and to the tutors you book — never on a
              public page.
            </p>
            {error && <InlineError>{error}</InlineError>}
          </div>
        </div>
      </Panel>
    </Section>
  );
}

export default function StudentProfilePage() {
  return (
    <NotWhileViewing what="The profile form">
      <StudentProfileForm />
    </NotWhileViewing>
  );
}

function StudentProfileForm() {
  const router = useRouter();
  const { user } = useCurrentUser();
  const [form, setForm] = useState<StudentProfileInput>(EMPTY);
  const [subjects, setSubjects] = useState("");
  const [isNew, setIsNew] = useState(true);
  const [loading, setLoading] = useState(true);
  // The read failed. No form then: saving a blank one would overwrite the real profile.
  const [loadFailed, setLoadFailed] = useState(false);
  // Bumped by Try again; the effect re-runs the read.
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  // The toast's words after a save, and the cue for "Browse tutors" beside Save.
  const [saved, setSaved] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (user && user.accountType === "tutor") router.replace("/tutor/profile");
  }, [user, router]);

  // "Add your phone" on Account links to /student/profile#phone. The form is
  // not on the page until it has loaded, so the browser's own jump finds
  // nothing; this does it once the fields exist.
  useEffect(() => {
    if (loading) return;
    const id = window.location.hash.slice(1);
    if (id) document.getElementById(id)?.focus();
  }, [loading]);

  useEffect(() => {
    let live = true;
    fetchMyStudentProfile()
      .then(({ profile }) => {
        if (!live) return;
        if (profile) {
          setForm(profile);
          setSubjects(profile.subjects.join(", "));
          setIsNew(false);
        }
        setLoading(false);
      })
      .catch(() => {
        if (!live) return;
        setLoadFailed(true);
        setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [attempt]);

  const retry = () => {
    setLoadFailed(false);
    setLoading(true);
    setAttempt((n) => n + 1);
  };

  const set = <K extends keyof StudentProfileInput>(key: K, value: StudentProfileInput[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaved(null);
    const subjectList = subjects
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (!subjectList.length) return setError("Add at least one subject you need help with.");
    if (!form.learningModes.length) return setError("Pick at least one learning mode.");
    setSaving(true);
    try {
      await saveMyStudentProfile({ ...form, subjects: subjectList });
      // The first save is the one the team acts on; later ones are edits.
      setSaved(isNew ? "Saved. Our team will contact you to match a tutor." : "Profile saved.");
      setIsNew(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save your profile.");
    } finally {
      setSaving(false);
    }
  };

  const title = (
    <PageTitle
      title="Your profile"
      lede="What you study, where you are, and what you're aiming for. Tutors matched to you see this."
      actions={
        <Link href="/student/account" {...studentButton("ghost")}>
          Account settings
        </Link>
      }
    />
  );

  if (loading) {
    return (
      <div className="flex min-w-0 max-w-[920px] flex-col gap-7">
        {title}
        <Skeleton lines={3} height={160} label="Loading your profile" />
      </div>
    );
  }

  if (loadFailed) {
    return (
      <div className="flex min-w-0 max-w-[920px] flex-col gap-7">
        {title}
        <InlineError onRetry={retry}>Couldn’t load your profile. Check your connection and try again.</InlineError>
      </div>
    );
  }

  return (
    <div className="flex min-w-0 max-w-[920px] flex-col gap-7">
      {title}

      <PhotoPanel />

      <form onSubmit={submit} className="flex min-w-0 flex-col gap-7">
        <Section label="Contact">
          <Panel className="grid gap-5 p-5 sm:grid-cols-2 sm:p-6">
            <Field label="Phone / WhatsApp *" htmlFor="phone">
              <input
                id="phone"
                type="tel"
                value={form.phone}
                onChange={(e) => set("phone", e.target.value)}
                placeholder="+91 98xxxxxxxx"
                className={CONTROL}
                required
                minLength={7}
              />
            </Field>
            <Field label="Parent / guardian name" htmlFor="parentName">
              <input
                id="parentName"
                value={form.parentName}
                onChange={(e) => set("parentName", e.target.value)}
                className={CONTROL}
              />
            </Field>
            {/* Native date control on purpose: the platform one already knows
                the viewer's locale, their calendar and how a phone keyboard
                should behave, and a picker library would know none of it. The
                value is `YYYY-MM-DD` either way, which is what the column
                takes. */}
            <Field
              label="Date of birth"
              htmlFor="dateOfBirth"
              hint="We only use it to tell whether a parent has to agree to a booking on your behalf. Under 18 means they do."
            >
              <input
                id="dateOfBirth"
                type="date"
                value={form.dateOfBirth}
                onChange={(e) => set("dateOfBirth", e.target.value)}
                className={CONTROL}
              />
            </Field>
            <Field label="City *" htmlFor="city">
              <input
                id="city"
                value={form.city}
                onChange={(e) => set("city", e.target.value)}
                placeholder="Gurugram"
                className={CONTROL}
                required
                minLength={2}
              />
            </Field>
            <Field label="School" htmlFor="school">
              <input
                id="school"
                value={form.school}
                onChange={(e) => set("school", e.target.value)}
                className={CONTROL}
              />
            </Field>
          </Panel>
        </Section>

        <Section label="What you study">
          <Panel className="grid gap-5 p-5 sm:grid-cols-2 sm:p-6">
            <Field label="Curriculum *" htmlFor="curriculum">
              <select
                id="curriculum"
                value={form.curriculum}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    curriculum: e.target.value as StudentProfileInput["curriculum"],
                    grade: "",
                  }))
                }
                className={CONTROL}
              >
                <option value="IB">IB</option>
                <option value="IGCSE">IGCSE / Cambridge</option>
              </select>
            </Field>
            <Field label="Grade / year *" htmlFor="grade">
              <select
                id="grade"
                value={form.grade}
                onChange={(e) => set("grade", e.target.value)}
                className={CONTROL}
                required
              >
                <option value="">Choose…</option>
                {[...new Set([...GRADES[form.curriculum], ...(form.grade ? [form.grade] : [])])].map((g) => (
                  <option key={g} value={g}>
                    {g}
                  </option>
                ))}
              </select>
            </Field>
            <Field
              label="Subjects you need help with *"
              htmlFor="subjects"
              hint="Comma separated."
              className="sm:col-span-2"
            >
              <input
                id="subjects"
                value={subjects}
                onChange={(e) => setSubjects(e.target.value)}
                placeholder="Mathematics AA HL, Physics"
                className={CONTROL}
              />
            </Field>
            <Field label="How do you want to learn? *" className="sm:col-span-2">
              <div className="flex flex-wrap gap-2">
                {MODES.map((mode) => {
                  const on = form.learningModes.includes(mode);
                  return (
                    <label
                      key={mode}
                      className="inline-flex min-h-11 cursor-pointer items-center rounded-full border px-4 font-semibold capitalize transition-colors has-[:focus-visible]:[box-shadow:var(--ac-focus)]"
                      style={
                        on
                          ? {
                              borderColor: "var(--ac-navy-500)",
                              background: "var(--ac-navy-50)",
                              color: "var(--ac-navy-700)",
                            }
                          : {
                              borderColor: "var(--ac-line-strong)",
                              background: "var(--ac-surface)",
                              color: "var(--ac-ink-2)",
                            }
                      }
                    >
                      <input
                        type="checkbox"
                        className="sr-only"
                        checked={on}
                        onChange={() =>
                          set(
                            "learningModes",
                            on ? form.learningModes.filter((m) => m !== mode) : [...form.learningModes, mode],
                          )
                        }
                      />
                      {/* A tick, so the chosen chip is not identified by its
                          fill alone (§4.1). The ring is the chip's, because
                          the checkbox it wraps is visually hidden. */}
                      {on && <Check aria-hidden className="mr-1.5 size-4 shrink-0" />}
                      {mode}
                    </label>
                  );
                })}
              </div>
            </Field>
            <Field label="Goals or anything we should know" htmlFor="goals" className="sm:col-span-2">
              <textarea
                id="goals"
                value={form.goals}
                onChange={(e) => set("goals", e.target.value)}
                maxLength={2000}
                className={cn(CONTROL, "min-h-[110px] resize-none py-3")}
                placeholder="e.g. Aiming for a 7 in Maths AA HL, mocks in March, struggling with calculus."
              />
            </Field>
          </Panel>
        </Section>

        {/* On a phone the Save stays in reach, in a bar above the bottom tabs;
            at the end of the form it settles into place, below the last field. */}
        <div className="sticky bottom-[calc(var(--student-tabs-h)+env(safe-area-inset-bottom))] z-10 -mx-4 flex flex-wrap gap-3 border-t border-[var(--ac-line)] bg-[var(--ac-surface)] px-4 py-3 md:static md:mx-0 md:border-0 md:bg-transparent md:p-0">
          {error && <InlineError className="basis-full">{error}</InlineError>}
          <button type="submit" disabled={saving} {...studentButton("primary", "flex-1 sm:flex-none sm:px-8")}>
            {saving ? "Saving…" : isNew ? "Save profile" : "Save changes"}
          </button>
          {/* The next step once the profile is in, as the old banner had it. */}
          {saved && (
            <Link href="/student/tutors/" {...studentButton("ghost", "flex-1 sm:flex-none")}>
              Browse tutors
            </Link>
          )}
        </div>
      </form>

      {saved && <Toast message={saved} />}
    </div>
  );
}
