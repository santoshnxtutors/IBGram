"use client";

import { useId, useMemo, useState, startTransition } from "react";
import { useRouter } from "next/navigation";

import { quoteAllPlans } from "@/lib/booking/plans";
import { CURRENCIES } from "@/lib/payment-options";
import { Panel } from "../../_ui/page-shell";
import { Money, StatusDot, Timestamp } from "../../_ui/marks";
import { ReasonDialog } from "../../_ui/ReasonDialog";
import type { TutorEditorExtras } from "../_lib/tutor-editor-extras";

/**
 * The three things the tutor editor could not do.
 *
 * They are panels beside the profile form rather than fields inside it because
 * each one is a different kind of write: creating a login is an access change
 * that needs a typed reason, moving the primary city is a two-statement
 * transaction, and the rate changes what every parent is quoted. A single
 * "Save" over all of that cannot report which part failed.
 *
 * `import type` for the loader's types — that module opens with `server-only`,
 * and a value import from here would 500 the whole admin route group.
 */

/* -------------------------------------------------------------------------- */
/* Shared pieces                                                              */
/* -------------------------------------------------------------------------- */

const INPUT_CLASS = "min-h-[44px] w-full rounded-[var(--ac-radius-sm)] border px-3 py-2";

const INPUT_STYLE = {
  borderColor: "var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink)",
  fontSize: "var(--ac-text-sm)",
} as const;

const LABEL_STYLE = {
  color: "var(--ac-ink-2)",
  fontSize: "var(--ac-text-xs)",
} as const;

function PanelHead({ title, detail }: { title: string; detail: string }) {
  return (
    <div className="mb-3">
      <h2 className="ac-section" style={{ color: "var(--ac-ink-3)" }}>
        {title}
      </h2>
      <p className="mt-1" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)", lineHeight: 1.5 }}>
        {detail}
      </p>
    </div>
  );
}

/**
 * A notice that carries a word as well as a colour.
 *
 * `--ac-warn` / `--ac-ok`, never the `-500` fill tokens: those are fills and
 * fail contrast as text.
 */
function Notice({ tone, children }: { tone: "warn" | "ok" | "danger" | "info"; children: React.ReactNode }) {
  const colour =
    tone === "warn"
      ? { fg: "var(--ac-warn)", bg: "var(--ac-warn-50)" }
      : tone === "ok"
        ? { fg: "var(--ac-ok)", bg: "var(--ac-ok-50)" }
        : tone === "danger"
          ? { fg: "var(--ac-danger)", bg: "var(--ac-danger-50)" }
          : { fg: "var(--ac-ink-2)", bg: "var(--ac-surface-2)" };
  const word = tone === "warn" ? "Warning" : tone === "ok" ? "Done" : tone === "danger" ? "Problem" : "Note";
  return (
    <p
      className="mt-3 rounded-[var(--ac-radius-sm)] px-3 py-2"
      style={{ background: colour.bg, color: colour.fg, fontSize: "var(--ac-text-xs)", lineHeight: 1.5 }}
    >
      <strong>{word}: </strong>
      {children}
    </p>
  );
}

function PrimaryButton({
  children,
  onClick,
  disabled,
  type = "button",
}: {
  children: React.ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  type?: "button" | "submit";
}) {
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className="min-h-[44px] rounded-[var(--ac-radius-sm)] px-4 font-semibold disabled:opacity-50"
      style={{ background: "var(--ac-navy-500)", color: "var(--ac-surface)", fontSize: "var(--ac-text-xs)" }}
    >
      {children}
    </button>
  );
}

function SecondaryButton({
  children,
  onClick,
  disabled,
}: {
  children: React.ReactNode;
  onClick?: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="min-h-[44px] rounded-[var(--ac-radius-sm)] border px-4 font-semibold disabled:opacity-50"
      style={{
        borderColor: "var(--ac-line-strong)",
        background: "var(--ac-surface)",
        color: "var(--ac-ink-2)",
        fontSize: "var(--ac-text-xs)",
      }}
    >
      {children}
    </button>
  );
}

function Fact({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div
      className="flex items-baseline justify-between gap-3 border-t py-1.5 first:border-t-0"
      style={{ borderColor: "var(--ac-line)", fontSize: "var(--ac-text-xs)" }}
    >
      <span className="shrink-0" style={{ color: "var(--ac-ink-3)" }}>
        {label}
      </span>
      <span className="min-w-0 truncate text-right font-semibold" style={{ color: "var(--ac-ink)" }}>
        {value}
      </span>
    </div>
  );
}

/** The error text a failed admin fetch should show, never a bare status code. */
async function errorFrom(response: Response, fallback: string): Promise<string> {
  const text = await response.text().catch(() => "");
  try {
    const body = text ? (JSON.parse(text) as { error?: string }) : null;
    if (body?.error) return body.error;
  } catch {
    /* not JSON — fall through to the status line */
  }
  return `${fallback} (${response.status})`;
}

/**
 * Keep the profile form's own field in step with a panel that writes the same
 * column.
 *
 * The form above is uncontrolled: it reads its inputs with `FormData` on
 * submit. So without this, setting the rate here and then pressing the form's
 * "Save to database" would post the value the page was rendered with and
 * silently undo the change.
 */
function mirrorToProfileForm(name: string, value: string): void {
  const field = document.querySelector<HTMLInputElement>(`form input[name="${name}"]`);
  if (field && field.value !== value) field.value = value;
}

/* -------------------------------------------------------------------------- */
/* (c) Fees                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * The rate, and what it costs a parent.
 *
 * `Tutor.hourlyRate` is the only price input the public site has: every figure
 * on a tutor's profile and in checkout comes from `quotePlan()` over this
 * number. An operator typing it had no way to see the consequence, and a tutor
 * left without one cannot be sold at all — `quoteAllPlans` returns nothing
 * rather than quoting zero or a platform average, and this panel says so where
 * the field is.
 *
 * The four plans are quoted by the pricing contract itself, in the browser.
 * `plans.ts` and `checkout.ts` are pure and have no `server-only`, exactly so
 * the number an operator reads here and the number the gateway is handed are
 * produced by one call.
 */
export function TutorFeesPanel({
  tutorKey,
  rate,
  currency,
  nowIso,
}: {
  tutorKey: string;
  rate: string | null;
  currency: string;
  /** Passed in: a presentational component must not read the clock itself. */
  nowIso: string;
}) {
  const router = useRouter();
  const rateId = useId();
  const currencyId = useId();
  const [draftRate, setDraftRate] = useState(rate ?? "");
  const [draftCurrency, setDraftCurrency] = useState(currency || "INR");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ tone: "ok" | "danger"; text: string } | null>(null);

  const startsAt = useMemo(() => new Date(nowIso), [nowIso]);

  const preview = useMemo(() => {
    const trimmed = draftRate.trim();
    if (!trimmed) return { kind: "missing" } as const;
    try {
      const plans = quoteAllPlans({ hourlyRate: trimmed, currency: draftCurrency }, startsAt);
      if (plans.length === 0) return { kind: "missing" } as const;
      return { kind: "ok", plans } as const;
    } catch (error) {
      return {
        kind: "error",
        message: error instanceof Error ? error.message : "That rate cannot be quoted.",
      } as const;
    }
  }, [draftRate, draftCurrency, startsAt]);

  const save = async () => {
    setBusy(true);
    setNote(null);
    try {
      const response = await fetch(`/admin/api/tutors/${encodeURIComponent(tutorKey)}/`, {
        method: "PATCH",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        // The rate travels as the exact string that was typed. Routing a rupee
        // figure through a float is how a price stops matching the invoice.
        body: JSON.stringify({ hourlyRate: draftRate.trim() || null, currency: draftCurrency }),
      });
      if (!response.ok) throw new Error(await errorFrom(response, "Could not save the rate"));
      setNote({
        tone: "ok",
        text: draftRate.trim()
          ? "Rate saved. Every plan on the public profile is quoted from it."
          : "Rate cleared. This tutor can no longer be booked.",
      });
      startTransition(() => router.refresh());
    } catch (error) {
      setNote({ tone: "danger", text: error instanceof Error ? error.message : "Could not save the rate." });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel className="mb-4">
      <PanelHead
        title="Fees — what a parent pays"
        detail="One number drives every price on this tutor's public profile and in checkout. The four plans below are quoted by the same code the website uses, so this is exactly what a parent would be charged."
      />

      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_140px]">
        <div className="min-w-0">
          <label htmlFor={rateId} className="mb-1 block font-semibold" style={LABEL_STYLE}>
            Hourly rate — the price of one lesson
          </label>
          <input
            id={rateId}
            type="text"
            inputMode="decimal"
            value={draftRate}
            placeholder="e.g. 1500"
            aria-describedby={`${rateId}-help`}
            onChange={(event) => {
              setDraftRate(event.target.value);
              mirrorToProfileForm("hourlyRate", event.target.value);
            }}
            className={INPUT_CLASS}
            style={INPUT_STYLE}
          />
          <p id={`${rateId}-help`} className="mt-1" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
            Per lesson, in whole currency units. Leave empty if the rate has not been agreed yet.
          </p>
        </div>

        <div className="min-w-0">
          <label htmlFor={currencyId} className="mb-1 block font-semibold" style={LABEL_STYLE}>
            Currency
          </label>
          <select
            id={currencyId}
            value={draftCurrency}
            onChange={(event) => {
              setDraftCurrency(event.target.value);
              mirrorToProfileForm("currency", event.target.value);
            }}
            className={INPUT_CLASS}
            style={INPUT_STYLE}
          >
            {CURRENCIES.map((code) => (
              <option key={code} value={code}>
                {code}
              </option>
            ))}
          </select>
        </div>
      </div>

      {preview.kind === "missing" && (
        <Notice tone="warn">
          With no rate, this tutor <strong>cannot be booked</strong>. The public profile shows no price and
          checkout refuses to quote them — it will not invent a platform average. Set a rate before publishing.
        </Notice>
      )}

      {preview.kind === "error" && <Notice tone="danger">{preview.message}</Notice>}

      {preview.kind === "ok" && (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full border-collapse" style={{ fontSize: "var(--ac-text-xs)" }}>
            <caption className="mb-2 text-left" style={{ color: "var(--ac-ink-3)" }}>
              What a parent would pay at this rate
            </caption>
            <thead>
              <tr style={{ color: "var(--ac-ink-3)" }}>
                <th scope="col" className="py-1.5 pr-3 text-left font-semibold">
                  Plan
                </th>
                <th scope="col" className="py-1.5 pr-3 text-right font-semibold">
                  Total
                </th>
                <th scope="col" className="py-1.5 pr-3 text-right font-semibold">
                  Per lesson
                </th>
                <th scope="col" className="py-1.5 pr-3 text-right font-semibold">
                  Saving
                </th>
                <th scope="col" className="py-1.5 text-right font-semibold">
                  Valid until
                </th>
              </tr>
            </thead>
            <tbody>
              {preview.plans.map(({ plan, quote, perSession, expiresAt }) => (
                <tr key={plan.id} className="border-t" style={{ borderColor: "var(--ac-line)" }}>
                  <th scope="row" className="min-w-0 py-2 pr-3 text-left font-semibold" style={{ color: "var(--ac-ink)" }}>
                    <span className="block truncate">{plan.name}</span>
                    <span className="block truncate font-normal" style={{ color: "var(--ac-ink-3)" }}>
                      {plan.sessions} lessons
                    </span>
                  </th>
                  <td className="py-2 pr-3 text-right">
                    <Money amount={quote.total} currency={quote.currency} />
                  </td>
                  <td className="py-2 pr-3 text-right">
                    <Money amount={perSession} currency={quote.currency} />
                  </td>
                  <td className="py-2 pr-3 text-right">
                    {quote.discount === "0.00" || Number(quote.discount) === 0 ? (
                      <span style={{ color: "var(--ac-ink-3)" }}>None</span>
                    ) : (
                      <Money amount={quote.discount} currency={quote.currency} />
                    )}
                  </td>
                  <td className="py-2 text-right" style={{ color: "var(--ac-ink-2)" }}>
                    <Timestamp value={expiresAt} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
            The free demo is not listed: it is not sold and never reaches a payment gateway.
          </p>
        </div>
      )}

      {note && <Notice tone={note.tone}>{note.text}</Notice>}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <PrimaryButton onClick={save} disabled={busy}>
          {busy ? "Saving the rate" : "Save rate"}
        </PrimaryButton>
        <span className="min-w-0" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
          Saved now:{" "}
          {rate ? <Money amount={rate} currency={currency} /> : <span>no rate set</span>}
        </span>
      </div>
    </Panel>
  );
}

/* -------------------------------------------------------------------------- */
/* (b) Primary city                                                           */
/* -------------------------------------------------------------------------- */

/**
 * Which of this tutor's locations IS their city.
 *
 * The reported bug: "by default city is Gurgaon and from admin it is not
 * changing". Nothing ever set `TutorLocation.isPrimary`, so the city shown was
 * the first row out of a set where every row has `priority: 0` — a tie
 * Postgres breaks however it likes. Picking a row here writes the flag inside
 * a transaction that clears the old one first, which is also the only order a
 * single-primary index accepts.
 */
export function TutorPrimaryCityPanel({
  tutorKey,
  locations,
  locationsReady,
}: {
  tutorKey: string;
  locations: TutorEditorExtras["locations"];
  locationsReady: boolean;
}) {
  const router = useRouter();
  const groupName = useId();
  const current = locations.find((row) => row.isPrimary) ?? null;
  const [chosen, setChosen] = useState(current?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ tone: "ok" | "danger"; text: string } | null>(null);

  const save = async () => {
    if (!chosen) return;
    setBusy(true);
    setNote(null);
    try {
      const response = await fetch(`/admin/api/tutors/${encodeURIComponent(tutorKey)}/primary-location/`, {
        method: "PATCH",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ locationId: chosen }),
      });
      if (!response.ok) throw new Error(await errorFrom(response, "Could not change the primary city"));
      const body = (await response.json()) as { place?: string };
      setNote({
        tone: "ok",
        text: `Primary city set to ${body.place ?? "the chosen location"}. The public profile and local pages were refreshed.`,
      });
      startTransition(() => router.refresh());
    } catch (error) {
      setNote({
        tone: "danger",
        text: error instanceof Error ? error.message : "Could not change the primary city.",
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel className="mb-4">
      <PanelHead
        title="Primary city"
        detail="The one location that IS this tutor's city. It is what the public profile shows, what the local pages match on, and what a parent filters by. The service areas themselves are edited in the form above."
      />

      {!locationsReady ? (
        <Notice tone="danger">
          This database does not have the primary-city column yet, so the choice cannot be read or saved. The
          service areas below the form are unaffected.
        </Notice>
      ) : locations.length === 0 ? (
        <Notice tone="warn">
          This tutor has no service areas yet, so there is no city to choose. Fill in <strong>Primary city</strong>{" "}
          in the form above and save — that creates the first location row.
        </Notice>
      ) : (
        <>
          <fieldset className="min-w-0">
            <legend className="sr-only">Choose the primary city for this tutor</legend>
            {locations.map((row) => (
              <label
                key={row.id}
                className="flex min-h-[44px] cursor-pointer items-center gap-3 border-t py-2 first:border-t-0"
                style={{ borderColor: "var(--ac-line)" }}
              >
                <input
                  type="radio"
                  name={groupName}
                  value={row.id}
                  checked={chosen === row.id}
                  onChange={() => setChosen(row.id)}
                  className="size-4 shrink-0"
                />
                <span className="min-w-0 flex-1 truncate font-semibold" style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink)" }}>
                  {row.place}
                </span>
                {row.isPrimary && <StatusDot tone="ok" label="Primary now" />}
                {!row.isActive && <StatusDot tone="idle" label="Inactive" />}
              </label>
            ))}
          </fieldset>

          {!current && (
            <Notice tone="warn">
              No location is flagged as the primary one, so the city on the public profile is whichever row the
              database happens to return first — it can differ between two page loads. Pick one and save.
            </Notice>
          )}

          {note && <Notice tone={note.tone}>{note.text}</Notice>}

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <PrimaryButton onClick={save} disabled={busy || !chosen || chosen === current?.id}>
              {busy ? "Saving the city" : "Make this the primary city"}
            </PrimaryButton>
            <span className="min-w-0 truncate" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
              {current ? `Primary now: ${current.place}` : "Nothing chosen yet"}
            </span>
          </div>
        </>
      )}
    </Panel>
  );
}

/* -------------------------------------------------------------------------- */
/* (a) Login                                                                  */
/* -------------------------------------------------------------------------- */

/** A password an operator does not have to invent. Generated on click, never on render. */
export function suggestPassword(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  const bytes = new Uint8Array(14);
  crypto.getRandomValues(bytes);
  // Generated in the click handler, not in `useState`: a random default
  // computed during render differs between the server and the client and
  // throws a hydration mismatch.
  return `${Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join("")}#7`;
}

/**
 * The account the tutor signs in with.
 *
 * A `Tutor` row is a public profile; a `User` row is a login. Creating a tutor
 * made only the first, so a tutor could be published, booked and paid and
 * still not be able to open the tutor dashboard — the whole teacher module.
 * This is the required last step of adding a tutor.
 *
 * An existing login is never duplicated: `Tutor.userId` is unique, a second
 * account would split the tutor's sessions, students and payouts in half, and
 * the stored password hash cannot be read back — so the honest offer for
 * "they lost their password" is a reset that emails a new one.
 */
export function TutorLoginPanel({
  tutorKey,
  tutorName,
  login,
}: {
  tutorKey: string;
  tutorName: string;
  login: TutorEditorExtras["login"];
}) {
  const router = useRouter();
  const emailId = useId();
  const phoneId = useId();
  const passwordId = useId();
  const [email, setEmail] = useState(login.profileEmail ?? "");
  const [phone, setPhone] = useState(login.profilePhone ?? "");
  const [password, setPassword] = useState("");
  const [dialog, setDialog] = useState<"create" | "reset" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const linked = Boolean(login.userId);

  const submit = async (reason: string) => {
    setBusy(true);
    setError(null);
    try {
      const creating = dialog === "create";
      const response = await fetch(`/admin/api/tutors/${encodeURIComponent(tutorKey)}/login/`, {
        method: creating ? "POST" : "PATCH",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(creating ? { email, phone, password, reason } : { password, reason }),
      });
      if (!response.ok) throw new Error(await errorFrom(response, creating ? "Could not create the login" : "Could not reset the password"));
      const body = (await response.json()) as { emailed?: boolean; email?: string };
      setDialog(null);
      setPassword("");
      setDone(
        `${creating ? "Login created" : "Password reset"} for ${body.email ?? email}. ` +
          (body.emailed
            ? "The credentials were emailed to them."
            : "The credentials email did NOT go out — send the password to them another way."),
      );
      startTransition(() => router.refresh());
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "That did not work.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel className="mb-4">
      <PanelHead
        title={linked ? "Login — this tutor can sign in" : "Login — required to finish"}
        detail="A tutor profile is not an account. Without a login this tutor cannot open the tutor dashboard, see their students, mark a lesson taught or read a message. Creating it emails them the password."
      />

      {linked ? (
        <>
          <div className="mb-3">
            <Fact label="Signs in with" value={login.loginEmail ?? "—"} />
            <Fact label="Username" value={login.username ?? "—"} />
            <Fact
              label="Account"
              value={
                <StatusDot
                  tone={login.accountStatus === "active" ? "ok" : "warn"}
                  label={login.accountStatus ?? "unknown"}
                />
              }
            />
            <Fact
              label="Last signed in"
              value={
                login.lastLoginAt ? (
                  <Timestamp value={login.lastLoginAt} />
                ) : (
                  <span style={{ color: "var(--ac-ink-3)" }}>Never — they have not used it yet</span>
                )
              }
            />
            <Fact label="Profile contact email" value={login.profileEmail ?? "—"} />
            <Fact label="Profile phone" value={login.profilePhone ?? "—"} />
          </div>

          {login.loginEmail && login.profileEmail && login.loginEmail !== login.profileEmail && (
            <Notice tone="info">
              The profile shows <strong>{login.profileEmail}</strong> but the tutor signs in with{" "}
              <strong>{login.loginEmail}</strong>. Both are real; the sign-in address is the one they type.
            </Notice>
          )}

          <div className="min-w-0">
            <label htmlFor={passwordId} className="mb-1 block font-semibold" style={LABEL_STYLE}>
              Set a new password
            </label>
            <div className="flex flex-wrap gap-2">
              <input
                id={passwordId}
                type="text"
                value={password}
                autoComplete="off"
                placeholder="At least 10 characters"
                onChange={(event) => setPassword(event.target.value)}
                className={`${INPUT_CLASS} min-w-0 flex-1`}
                style={INPUT_STYLE}
              />
              <SecondaryButton onClick={() => setPassword(suggestPassword())}>Suggest one</SecondaryButton>
            </div>
            <p className="mt-1" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
              The stored password cannot be read back, so it cannot be re-sent. Resetting it is the only honest
              way to get them in — the new one is emailed and every open session is signed out.
            </p>
          </div>

          {done && <Notice tone="ok">{done}</Notice>}
          {error && !dialog && <Notice tone="danger">{error}</Notice>}

          <div className="mt-3">
            <SecondaryButton onClick={() => setDialog("reset")} disabled={busy || password.trim().length < 10}>
              Reset password and email it
            </SecondaryButton>
          </div>
        </>
      ) : (
        <>
          <Notice tone="warn">
            This tutor has <strong>no login</strong>. They cannot sign in, so none of the teacher module works for
            them. Finish it here.
          </Notice>

          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <div className="min-w-0">
              <label htmlFor={emailId} className="mb-1 block font-semibold" style={LABEL_STYLE}>
                Email — this is what they sign in with
              </label>
              <input
                id={emailId}
                type="email"
                value={email}
                autoComplete="off"
                placeholder="tutor@example.com"
                onChange={(event) => setEmail(event.target.value)}
                className={INPUT_CLASS}
                style={INPUT_STYLE}
              />
            </div>

            <div className="min-w-0">
              <label htmlFor={phoneId} className="mb-1 block font-semibold" style={LABEL_STYLE}>
                Phone
              </label>
              <input
                id={phoneId}
                type="tel"
                value={phone}
                autoComplete="off"
                placeholder="+91 98765 43210"
                onChange={(event) => setPhone(event.target.value)}
                className={INPUT_CLASS}
                style={INPUT_STYLE}
              />
            </div>

            <div className="min-w-0 sm:col-span-2">
              <label htmlFor={`${passwordId}-new`} className="mb-1 block font-semibold" style={LABEL_STYLE}>
                First password
              </label>
              <div className="flex flex-wrap gap-2">
                <input
                  id={`${passwordId}-new`}
                  type="text"
                  value={password}
                  autoComplete="off"
                  placeholder="At least 10 characters"
                  onChange={(event) => setPassword(event.target.value)}
                  className={`${INPUT_CLASS} min-w-0 flex-1`}
                  style={INPUT_STYLE}
                />
                <SecondaryButton onClick={() => setPassword(suggestPassword())}>Suggest one</SecondaryButton>
              </div>
              <p className="mt-1" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                Emailed to them with the sign-in address. They can change it once they are in.
              </p>
            </div>
          </div>

          {done && <Notice tone="ok">{done}</Notice>}
          {error && !dialog && <Notice tone="danger">{error}</Notice>}

          <div className="mt-3">
            <PrimaryButton
              onClick={() => setDialog("create")}
              disabled={busy || !email.trim() || password.trim().length < 10}
            >
              Create the login
            </PrimaryButton>
          </div>
          <p className="mt-2" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
            Creating a login does not publish the profile. Publishing stays a separate decision, with its own
            button.
          </p>
        </>
      )}

      <ReasonDialog
        open={dialog !== null}
        title={
          dialog === "reset"
            ? `Reset ${tutorName}'s password`
            : `Create a login for ${tutorName}`
        }
        detail={
          dialog === "reset"
            ? "The new password is emailed to them and every open session is signed out. The old password stops working immediately."
            : "A tutor account is created and linked to this profile. The password is emailed to the address above. The profile's publish status is not changed."
        }
        confirmLabel={dialog === "reset" ? "Reset and email" : "Create the login"}
        tone="normal"
        busy={busy}
        error={error}
        onCancel={() => {
          setDialog(null);
          setError(null);
        }}
        onConfirm={submit}
      />
    </Panel>
  );
}
