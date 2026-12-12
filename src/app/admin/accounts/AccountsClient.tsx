"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";

import { AC_MENU, SearchSelect } from "@/components/ui/search-select";

import { ReasonDialog } from "../_ui/ReasonDialog";

/**
 * A person for the pairing dropdowns.
 *
 * `detail` is whatever the SERVER decided this viewer may see of the login
 * email — the real address for an owner or lead, `maskEmail(...)` for everybody
 * else. An <option> cannot hold a RevealField, so the masked string is the
 * whole answer here; the option's value is the user id either way, which is why
 * masking it costs the pairing flow nothing.
 */
export type Person = { id: string; name: string; detail: string };

// No focus ring here: tokens.css already applies `--ac-focus` to every input,
// select and button under `.admin-ui`, and a second ring fights with it.
const field = "h-9 w-full rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-sm)]";
const fieldStyle = {
  borderColor: "var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink)",
} as const;

/**
 * A native <select> draws its dropdown with the OS popup background, but the
 * options still inherit `color` from the control. An inherited light-on-light
 * pair once made every option invisible — the list looked empty when it was
 * full — so options carry their own explicit colours rather than inheriting.
 */
const optionStyle = { background: "var(--ac-surface)", color: "var(--ac-ink)" } as const;
const label = "ac-section mb-1 block";
const hint = "mt-1 text-[length:var(--ac-text-xs)] text-[var(--ac-ink-3)]";
const primary = "inline-flex h-9 items-center justify-center gap-2 rounded-[var(--ac-radius-sm)] px-4 text-[length:var(--ac-text-sm)] font-semibold transition-colors disabled:opacity-50";
const primaryStyle = { background: "var(--ac-navy-500)", color: "var(--ac-ink-on-fill)" } as const;

/**
 * 14 characters, mixed case + digits + a symbol — comfortably past the policy.
 *
 * `crypto.getRandomValues`, never Math.random: this string IS a credential, and
 * the server's own `suggestPassword()` uses node's `randomInt` for the same
 * reason. Not a hydration risk either way — this is only ever called from the
 * "New" button's onClick and from the post-create reset, never in a useState
 * initialiser, which takes the server-generated `suggestedPassword`.
 *
 * The shuffle is Fisher-Yates rather than `sort(() => random() - 0.5)`, which
 * is not a shuffle: it leaves the four pool characters near the positions they
 * started in, so the symbol was predictably in the last third.
 */
function randomIndex(limit: number): number {
  // Rejection-sampled, so the modulo does not bias the low indices.
  const ceiling = Math.floor(0xffffffff / limit) * limit;
  const buffer = new Uint32Array(1);
  do {
    crypto.getRandomValues(buffer);
  } while (buffer[0]! >= ceiling);
  return buffer[0]! % limit;
}

function generatePassword(): string {
  const pools = ["ABCDEFGHJKLMNPQRSTUVWXYZ", "abcdefghijkmnpqrstuvwxyz", "23456789", "!@#$%&*?"];
  const all = pools.join("");
  const pick = (set: string) => set[randomIndex(set.length)]!;
  // One character from each pool guarantees the mix; the rest is free.
  const chars = [...pools.map(pick), ...Array.from({ length: 10 }, () => pick(all))];
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = randomIndex(i + 1);
    [chars[i], chars[j]] = [chars[j]!, chars[i]!];
  }
  return chars.join("");
}

/** A plain surface. Elevation is a hairline, never a shadow. */
function Panel({ title, detail, children }: { title: string; detail?: string; children: React.ReactNode }) {
  return (
    <section
      className="rounded-[var(--ac-radius)] border p-4"
      style={{ background: "var(--ac-surface)", borderColor: "var(--ac-line)" }}
    >
      <h2 className="text-[length:var(--ac-text-lg)] font-semibold" style={{ color: "var(--ac-ink)" }}>
        {title}
      </h2>
      {detail && (
        <p className="mt-1 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
          {detail}
        </p>
      )}
      <div className="mt-4">{children}</div>
    </section>
  );
}

/** Create a permanent student or tutor login, and pair people into a chat. */
export function AccountsClient({
  students,
  tutors,
  mayCreate,
  mayPair,
  suggestedPassword,
}: {
  students: Person[];
  tutors: Person[];
  /**
   * What this viewer may do here, decided on the server by the capability each
   * endpoint enforces: creating a login is `access.manage`, pairing is
   * `students.edit`. A form the server is certain to refuse is not drawn.
   */
  mayCreate: boolean;
  mayPair: boolean;
  /**
   * Generated on the server. Seeding this from generatePassword() during the
   * first client render produced a different password than the server had put
   * in the HTML, which React reports as a hydration mismatch on the input.
   */
  suggestedPassword: string;
}) {
  const router = useRouter();
  const [role, setRole] = useState<"student" | "tutor">("student");
  const [form, setForm] = useState({
    firstName: "", lastName: "", email: "", phone: "", password: suggestedPassword,
    city: "", curriculum: "IB", grade: "", school: "", subjects: "", headline: "", pairWithUserId: "",
  });
  const [sendEmail, setSendEmail] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ email: string; password: string; emailed: boolean; paired: boolean } | null>(null);
  const [confirming, setConfirming] = useState(false);

  const set = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm((f) => ({ ...f, [key]: e.target.value }));

  const counterparts = useMemo(() => (role === "student" ? tutors : students), [role, students, tutors]);

  // Creating a login holds `access.manage`, which is reason-gated: the server
  // answers 422 without a written reason, so the form opens the confirmation
  // first and the POST happens once there is a reason to send.
  function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setDone(null);
    setConfirming(true);
  }

  async function createAccount(reason: string) {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/admin/api/accounts/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...form, role, sendEmail, reason }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error ?? "Could not create the account.");
      setDone({ email: form.email, password: form.password, emailed: Boolean(body.emailed), paired: Boolean(body.pairedConversationId) });
      setForm({
        firstName: "", lastName: "", email: "", phone: "", password: generatePassword(),
        city: "", curriculum: "IB", grade: "", school: "", subjects: "", headline: "", pairWithUserId: "",
      });
      router.refresh();
      setConfirming(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not create the account.");
    } finally {
      setBusy(false);
    }
  }

  return (
    // `#add` is the target of the Add button in the page header, so the form is
    // one click from the top of a page whose table can run 50 rows deep.
    <div id="add" className="mt-6 space-y-4">
      {mayCreate && (
        <Panel
          title="Add a student or tutor"
          detail="Creates a permanent login, emails them their details, and can pair them into a chat they can use straight away."
        >
          <div className="mb-5 flex flex-wrap gap-2">
            {(["student", "tutor"] as const).map((choice) => (
              <button
                key={choice}
                type="button"
                onClick={() => setRole(choice)}
                aria-pressed={role === choice}
                className="rounded-[var(--ac-radius-sm)] border px-3 py-1.5 text-[length:var(--ac-text-sm)] font-semibold transition-colors"
                style={
                  role === choice
                    ? { borderColor: "var(--ac-azure-500)", background: "var(--ac-azure-50)", color: "var(--ac-navy-700)" }
                    : { borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink-2)" }
                }
              >
                Add {choice}
              </button>
            ))}
          </div>

          <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className={label} htmlFor="account-first-name">First name *</label>
              <input id="account-first-name" className={field} style={fieldStyle} value={form.firstName} onChange={set("firstName")} required placeholder="Aarav" />
            </div>
            <div>
              <label className={label} htmlFor="account-last-name">Last name</label>
              <input id="account-last-name" className={field} style={fieldStyle} value={form.lastName} onChange={set("lastName")} placeholder="Sharma" />
            </div>
            <div>
              <label className={label} htmlFor="account-email">Login email *</label>
              <input id="account-email" className={field} style={fieldStyle} type="email" value={form.email} onChange={set("email")} required placeholder="name@email.com" />
            </div>
            <div>
              <label className={label} htmlFor="account-phone">Phone{role === "student" ? " (adds a student profile)" : ""}</label>
              <input id="account-phone" className={field} style={fieldStyle} value={form.phone} onChange={set("phone")} placeholder="+91 98765 43210" />
            </div>

            <div className="sm:col-span-2">
              <label className={label} htmlFor="account-password">Password *</label>
              <div className="flex gap-2">
                <input id="account-password" className={field} style={fieldStyle} value={form.password} onChange={set("password")} required minLength={10} />
                <button
                  type="button"
                  onClick={() => setForm((f) => ({ ...f, password: generatePassword() }))}
                  className="h-9 shrink-0 rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-sm)] font-semibold transition-colors"
                  style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink)" }}
                >
                  New
                </button>
              </div>
              <p className={hint}>At least 10 characters. They can change it from Settings after signing in.</p>
            </div>

            {role === "student" ? (
              <>
                <div>
                  <label className={label} htmlFor="account-city">City</label>
                  <input id="account-city" className={field} style={fieldStyle} value={form.city} onChange={set("city")} placeholder="Gurugram" />
                </div>
                <div>
                  <label className={label} htmlFor="account-curriculum">Curriculum</label>
                  <select id="account-curriculum" className={field} style={fieldStyle} value={form.curriculum} onChange={set("curriculum")}>
                    <option style={optionStyle} value="IB">IB</option>
                    <option style={optionStyle} value="IGCSE">IGCSE</option>
                    <option style={optionStyle} value="Other">Other</option>
                  </select>
                </div>
                <div>
                  <label className={label} htmlFor="account-grade">Grade / year</label>
                  <input id="account-grade" className={field} style={fieldStyle} value={form.grade} onChange={set("grade")} placeholder="IB DP Year 1" />
                </div>
                <div>
                  <label className={label} htmlFor="account-school">School</label>
                  <input id="account-school" className={field} style={fieldStyle} value={form.school} onChange={set("school")} placeholder="Pathways World School" />
                </div>
                <div className="sm:col-span-2">
                  <label className={label} htmlFor="account-subjects">Subjects (comma separated)</label>
                  <input id="account-subjects" className={field} style={fieldStyle} value={form.subjects} onChange={set("subjects")} placeholder="Maths AA HL, Physics HL" />
                </div>
              </>
            ) : (
              <div className="sm:col-span-2">
                <label className={label} htmlFor="account-headline">Headline</label>
                <input id="account-headline" className={field} style={fieldStyle} value={form.headline} onChange={set("headline")} placeholder="IB DP Maths & Physics tutor, 8 years" />
                <p className={hint}>
                  A draft tutor profile is created too — finish it under Tutor Signups and publish when it is ready.
                </p>
              </div>
            )}

            <div className="sm:col-span-2">
              <label className={label} htmlFor="account-pair">
                Pair permanently with a {role === "student" ? "tutor" : "student"} (optional)
              </label>
              <SearchSelect
                id="account-pair"
                label={`Pair permanently with a ${role === "student" ? "tutor" : "student"}`}
                value={form.pairWithUserId}
                onChange={(next) => setForm((f) => ({ ...f, pairWithUserId: next }))}
                options={[
                  ...counterparts.map((person) => ({ value: person.id, label: person.name, hint: person.detail })),
                  { value: "", label: "No pairing", pinned: true },
                ]}
                placeholder="No pairing"
                searchPlaceholder={`Search ${counterparts.length} ${role === "student" ? "tutors" : "students"} by name or email`}
                className={field}
                style={fieldStyle}
                menuClassName={AC_MENU}
              />
              <p className={hint}>Opens a permanent chat between the two, exactly like a paid booking does.</p>
            </div>

            <label className="flex items-center gap-2 text-[length:var(--ac-text-sm)] sm:col-span-2" style={{ color: "var(--ac-ink-2)" }}>
              <input type="checkbox" checked={sendEmail} onChange={(e) => setSendEmail(e.target.checked)} className="size-4 accent-[var(--ac-navy-500)]" />
              Email them their login details
            </label>

            {error && (
              <p
                role="alert"
                className="rounded-[var(--ac-radius-sm)] border px-3 py-2 text-[length:var(--ac-text-sm)] font-semibold sm:col-span-2"
                style={{ borderColor: "var(--ac-danger)", background: "var(--ac-danger-50)", color: "var(--ac-danger)" }}
              >
                {error}
              </p>
            )}

            {done && (
              <div
                className="rounded-[var(--ac-radius-sm)] border px-3 py-2 text-[length:var(--ac-text-sm)] sm:col-span-2"
                style={{ borderColor: "var(--ac-green-600)", background: "var(--ac-ok-50)", color: "var(--ac-ok)" }}
              >
                <p className="font-semibold">Account created for {done.email}.</p>
                {/* The one place a password is printed: this operator just chose
                    it, and it is the only copy if the email did not go out. */}
                <p className="ac-data mt-1 text-[length:var(--ac-text-xs)]">Password: {done.password}</p>
                <p className="mt-1 text-[length:var(--ac-text-xs)]">
                  {done.emailed ? "Login details emailed." : "Email was not sent (SMTP is not configured) — share the password yourself."}
                  {done.paired ? " Permanent chat opened." : ""}
                </p>
              </div>
            )}

            <div className="sm:col-span-2">
              <button type="submit" disabled={busy} className={primary} style={primaryStyle}>
                {busy ? "Creating…" : `Create ${role} account`}
              </button>
            </div>
          </form>
        </Panel>
      )}

      {mayPair && <PairExisting students={students} tutors={tutors} />}

      <ReasonDialog
        open={mayCreate && confirming}
        title={`Create a ${role} login for ${[form.firstName, form.lastName].filter(Boolean).join(" ") || form.email || "this person"}`}
        detail={`They will be able to sign in immediately.${sendEmail ? " Their password is emailed to them." : " Their password is not emailed — you will need to pass it on."}`}
        confirmLabel="Create account"
        tone="normal"
        error={error}
        busy={busy}
        onCancel={() => setConfirming(false)}
        onConfirm={createAccount}
      />
    </div>
  );
}

/** Pair two accounts that already exist into a permanent chat. */
function PairExisting({ students, tutors }: { students: Person[]; tutors: Person[] }) {
  const [studentId, setStudentId] = useState("");
  const [tutorId, setTutorId] = useState("");
  const [notify, setNotify] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch("/admin/api/accounts/link/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ studentId, tutorId, notify }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error ?? "Could not pair them.");
      setMessage({ ok: true, text: "Paired — their chat is open permanently and both sides have been told." });
    } catch (caught) {
      setMessage({ ok: false, text: caught instanceof Error ? caught.message : "Could not pair them." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel
      title="Open a chat without assigning"
      detail="Opens a permanent chat between a student and a tutor and nothing else — no subject, no sessions, no rate, no end date. For a real arrangement use Assign a tutor at the top of this page; this is for the cases where two people only need to talk."
    >
      <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className={label} htmlFor="pair-student">Student</label>
          <SearchSelect
            id="pair-student"
            label="Student"
            value={studentId}
            onChange={setStudentId}
            options={students.map((person) => ({ value: person.id, label: person.name, hint: person.detail }))}
            placeholder="Choose a student"
            searchPlaceholder={`Search ${students.length} students by name or email`}
            className={field}
            style={fieldStyle}
            menuClassName={AC_MENU}
          />
        </div>
        <div>
          <label className={label} htmlFor="pair-tutor">Tutor</label>
          <SearchSelect
            id="pair-tutor"
            label="Tutor"
            value={tutorId}
            onChange={setTutorId}
            options={tutors.map((person) => ({ value: person.id, label: person.name, hint: person.detail }))}
            placeholder="Choose a tutor"
            searchPlaceholder={`Search ${tutors.length} tutors by name or email`}
            className={field}
            style={fieldStyle}
            menuClassName={AC_MENU}
          />
        </div>

        <label className="flex items-center gap-2 text-[length:var(--ac-text-sm)] sm:col-span-2" style={{ color: "var(--ac-ink-2)" }}>
          <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} className="size-4 accent-[var(--ac-navy-500)]" />
          Email both of them that the chat is open
        </label>

        {message && (
          <p
            role={message.ok ? undefined : "alert"}
            className="rounded-[var(--ac-radius-sm)] border px-3 py-2 text-[length:var(--ac-text-sm)] font-semibold sm:col-span-2"
            style={
              message.ok
                ? { borderColor: "var(--ac-green-600)", background: "var(--ac-ok-50)", color: "var(--ac-ok)" }
                : { borderColor: "var(--ac-danger)", background: "var(--ac-danger-50)", color: "var(--ac-danger)" }
            }
          >
            {message.text}
          </p>
        )}

        <div className="sm:col-span-2">
          <button type="submit" disabled={busy || !studentId || !tutorId} className={primary} style={primaryStyle}>
            {busy ? "Pairing…" : "Open their permanent chat"}
          </button>
        </div>
      </form>
    </Panel>
  );
}
