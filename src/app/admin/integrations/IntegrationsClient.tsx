"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import {
  saveIntegrationAction,
  setIntegrationStatusAction,
  testIntegrationAction,
  type IntegrationActionResult,
} from "./actions";

/**
 * One provider, and the three things you do to it: fill it in, test it, rotate
 * it.
 *
 * Every secret input is write-only. It renders empty whatever is stored, and a
 * field left blank on submit means "I did not touch this" — never "clear
 * this", which has its own explicit checkbox. The form cannot show what is
 * saved because the server never sends it: `SecretState.hint` is as close as
 * it gets, and that is four characters and a length.
 *
 * `providers.ts` carries no `server-only`, which is what lets this file import
 * the field types. Nothing here imports `integrations-admin.ts`; the actions
 * module is a `"use server"` RPC boundary and is safe.
 */

export type ClientSecret = {
  key: string;
  label: string;
  required: boolean;
  help?: string;
  hint: string;
  present: boolean;
};

export type ClientIntegration = {
  key: string;
  name: string;
  blurb: string;
  probeDescription: string;
  envNames: string[];
  /** Something in the running app reads this row ahead of `envNames`. */
  readAtRuntime: boolean;
  /** Who still reads `envNames` from `.env` regardless, so they must stay set. Null when nobody does. */
  envStillNeededBy: string | null;
  exists: boolean;
  status: "live" | "disabled" | "error";
  config: Record<string, string>;
  configFields: Array<{ key: string; label: string; placeholder?: string; required?: boolean; help?: string }>;
  secrets: ClientSecret[];
  gaps: string[];
  lastCheckAt: string | null;
  lastCheckOk: boolean | null;
  lastError: string | null;
  rotatedAt: string | null;
  secretsUnreadable: string | null;
};

const FIELD: React.CSSProperties = {
  minHeight: "40px",
  borderRadius: "var(--ac-radius-sm)",
  border: "1px solid var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink)",
  padding: "9px 10px",
  fontSize: "var(--ac-text-sm)",
  width: "100%",
  // 360px floor: a long value must wrap the box, never widen the page.
  maxWidth: "100%",
  boxSizing: "border-box",
};

const LABEL: React.CSSProperties = {
  display: "block",
  fontSize: "var(--ac-text-xs)",
  fontWeight: 600,
  color: "var(--ac-ink-2)",
  marginBottom: "4px",
};

const BUTTON: React.CSSProperties = {
  minHeight: "40px",
  padding: "0 14px",
  borderRadius: "var(--ac-radius-sm)",
  background: "var(--ac-navy-500)",
  color: "var(--ac-ink-on-fill)",
  fontSize: "var(--ac-text-sm)",
  fontWeight: 600,
  border: "none",
  cursor: "pointer",
};

const GHOST: React.CSSProperties = {
  ...BUTTON,
  background: "var(--ac-surface)",
  color: "var(--ac-ink)",
  border: "1px solid var(--ac-line-strong)",
};

function Note({ tone, children }: { tone: "ok" | "warn" | "danger" | "muted"; children: React.ReactNode }) {
  const colour =
    tone === "ok"
      ? "var(--ac-ok)"
      : tone === "warn"
        ? "var(--ac-warn)"
        : tone === "danger"
          ? "var(--ac-danger)"
          : "var(--ac-ink-3)";
  return (
    <p style={{ fontSize: "var(--ac-text-sm)", color: colour, margin: "8px 0 0", overflowWrap: "anywhere" }}>
      {children}
    </p>
  );
}

export function IntegrationsClient({
  integrations,
  readOnly,
}: {
  integrations: ClientIntegration[];
  readOnly: string | null;
}) {
  const [open, setOpen] = useState<string | null>(null);

  return (
    <div style={{ display: "grid", gap: "12px" }}>
      {integrations.map((integration) => (
        <ProviderPanel
          key={integration.key}
          integration={integration}
          open={open === integration.key}
          onToggle={() => setOpen(open === integration.key ? null : integration.key)}
          readOnly={readOnly}
        />
      ))}
    </div>
  );
}

function healthLabel(integration: ClientIntegration): { text: string; tone: "ok" | "warn" | "danger" | "muted" } {
  if (!integration.exists) return { text: "Not set up", tone: "muted" };
  if (integration.lastCheckOk === true) return { text: "Healthy", tone: "ok" };
  if (integration.lastCheckOk === false) return { text: "Failing", tone: "danger" };
  return { text: "Never tested", tone: "warn" };
}

function ProviderPanel({
  integration,
  open,
  onToggle,
  readOnly,
}: {
  integration: ClientIntegration;
  open: boolean;
  onToggle: () => void;
  readOnly: string | null;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<IntegrationActionResult | null>(null);
  const health = healthLabel(integration);

  const submit = (action: (form: FormData) => Promise<IntegrationActionResult>, form: FormData) => {
    setResult(null);
    startTransition(async () => {
      const outcome = await action(form);
      setResult(outcome);
      if (outcome.ok) router.refresh();
    });
  };

  return (
    <section
      style={{
        border: "1px solid var(--ac-line)",
        borderRadius: "var(--ac-radius)",
        background: "var(--ac-surface)",
        overflow: "hidden",
      }}
    >
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        style={{
          width: "100%",
          display: "flex",
          flexWrap: "wrap",
          gap: "8px 12px",
          alignItems: "baseline",
          justifyContent: "space-between",
          padding: "14px",
          background: "transparent",
          border: "none",
          cursor: "pointer",
          textAlign: "left",
        }}
      >
        <span style={{ minWidth: 0 }}>
          <span style={{ display: "block", fontWeight: 600, color: "var(--ac-ink)", fontSize: "var(--ac-text-base)" }}>
            {integration.name}
          </span>
          <span style={{ display: "block", fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)", marginTop: "2px" }}>
            {integration.blurb}
          </span>
        </span>
        <span
          style={{
            fontSize: "var(--ac-text-xs)",
            fontWeight: 600,
            whiteSpace: "nowrap",
            color:
              health.tone === "ok"
                ? "var(--ac-ok)"
                : health.tone === "danger"
                  ? "var(--ac-danger)"
                  : health.tone === "warn"
                    ? "var(--ac-warn)"
                    : "var(--ac-ink-3)",
          }}
        >
          {health.text}
          {integration.status === "disabled" && integration.exists ? " · switched off" : ""}
        </span>
      </button>

      {open && (
        <div style={{ borderTop: "1px solid var(--ac-line)", padding: "14px", display: "grid", gap: "14px" }}>
          {integration.lastError && (
            <Note tone="danger">Last test failed: {integration.lastError}</Note>
          )}
          {integration.secretsUnreadable && (
            <Note tone="danger">
              The stored secrets could not be decrypted with this server&apos;s current key, so they cannot be used or
              tested. Re-enter them. ({integration.secretsUnreadable})
            </Note>
          )}
          {integration.gaps.length > 0 && (
            <Note tone="warn">
              Still empty: {integration.gaps.join(", ")}. The connection test will not run until {integration.gaps.length === 1 ? "it is" : "they are"} filled.
            </Note>
          )}
          {integration.envNames.length > 0 &&
            (integration.readAtRuntime && integration.envStillNeededBy ? (
              <Note tone="warn">
                The app reads this row ahead of {integration.envNames.join(", ")} in <code>.env</code>, but keep those
                variables set: {integration.envStillNeededBy}.
              </Note>
            ) : integration.readAtRuntime ? (
              <Note tone="muted">
                Replaces in <code>.env</code>: {integration.envNames.join(", ")}. Once this row is complete and switched
                on, the app uses it and <code>.env</code> is only the fallback; switched off, the app goes back to{" "}
                <code>.env</code>.
              </Note>
            ) : (
              <Note tone="warn">
                The app still reads {integration.envNames.join(", ")} from <code>.env</code>. Nothing reads this row
                yet, so it is a stored, tested copy: removing those variables would break {integration.name}.
              </Note>
            ))}

          {readOnly ? (
            <Note tone="danger">{readOnly}</Note>
          ) : (
            <form
              action={(form) => {
                form.set("key", integration.key);
                submit(saveIntegrationAction, form);
              }}
              style={{ display: "grid", gap: "12px" }}
            >
              {integration.configFields.map((field) => (
                <div key={field.key}>
                  <label style={LABEL} htmlFor={`${integration.key}-${field.key}`}>
                    {field.label}
                    {field.required ? " *" : ""}
                  </label>
                  <input
                    id={`${integration.key}-${field.key}`}
                    name={`config.${field.key}`}
                    defaultValue={integration.config[field.key] ?? ""}
                    placeholder={field.placeholder}
                    style={FIELD}
                  />
                  {field.help && <Note tone="muted">{field.help}</Note>}
                </div>
              ))}

              {integration.secrets.map((secret) => (
                <div key={secret.key}>
                  <label style={LABEL} htmlFor={`${integration.key}-secret-${secret.key}`}>
                    {secret.label}
                    {secret.required ? " *" : ""} — <span style={{ fontWeight: 400 }}>{secret.hint}</span>
                  </label>
                  {secret.key === "serviceAccountJson" ? (
                    <textarea
                      id={`${integration.key}-secret-${secret.key}`}
                      name={`secret.${secret.key}`}
                      rows={4}
                      placeholder={secret.present ? "Leave blank to keep what is stored" : "Paste the JSON file"}
                      style={{ ...FIELD, fontFamily: "var(--ac-font-mono, monospace)", resize: "vertical" }}
                    />
                  ) : (
                    <input
                      id={`${integration.key}-secret-${secret.key}`}
                      name={`secret.${secret.key}`}
                      type="password"
                      autoComplete="new-password"
                      placeholder={secret.present ? "Leave blank to keep what is stored" : "Not set"}
                      style={FIELD}
                    />
                  )}
                  {secret.help && <Note tone="muted">{secret.help}</Note>}
                  {secret.present && (
                    <label
                      style={{
                        display: "flex",
                        gap: "6px",
                        alignItems: "center",
                        marginTop: "6px",
                        fontSize: "var(--ac-text-xs)",
                        color: "var(--ac-ink-3)",
                      }}
                    >
                      <input type="checkbox" name="clear" value={secret.key} />
                      Delete the stored value instead
                    </label>
                  )}
                </div>
              ))}

              <div>
                <label style={LABEL} htmlFor={`${integration.key}-reason`}>
                  Why (8 characters minimum, recorded on the audit row) *
                </label>
                <input
                  id={`${integration.key}-reason`}
                  name="reason"
                  required
                  minLength={8}
                  placeholder="Rotated after the September key leak"
                  style={FIELD}
                />
              </div>

              <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
                <button type="submit" style={BUTTON} disabled={pending}>
                  {pending ? "Saving…" : "Save"}
                </button>
                <button
                  type="submit"
                  style={GHOST}
                  disabled={pending}
                  name="rotation"
                  value="true"
                  title="Records this as a rotation and stamps the date, so the old credential can be revoked with a record of when the new one went in."
                >
                  Save as rotation
                </button>
              </div>
            </form>
          )}

          <div style={{ borderTop: "1px solid var(--ac-line)", paddingTop: "12px", display: "grid", gap: "8px" }}>
            <Note tone="muted">{integration.probeDescription}</Note>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
              <form
                action={(form) => {
                  form.set("key", integration.key);
                  submit(testIntegrationAction, form);
                }}
              >
                <button type="submit" style={GHOST} disabled={pending || !integration.exists}>
                  {pending ? "Testing…" : "Test connection"}
                </button>
              </form>

              {integration.exists && !readOnly && (
                <form
                  action={(form) => {
                    form.set("key", integration.key);
                    form.set("status", integration.status === "live" ? "disabled" : "live");
                    form.set(
                      "reason",
                      window.prompt(
                        integration.status === "live"
                          ? `Why is ${integration.name} being switched off? (8 characters minimum)`
                          : `Why is ${integration.name} being switched on? (8 characters minimum)`,
                      ) ?? "",
                    );
                    submit(setIntegrationStatusAction, form);
                  }}
                >
                  <button type="submit" style={GHOST} disabled={pending}>
                    {integration.status === "live" ? "Switch off" : "Switch on"}
                  </button>
                </form>
              )}

              <Link
                href={`/admin/webhooks/?source=${integration.key}`}
                style={{ ...GHOST, display: "inline-flex", alignItems: "center", textDecoration: "none" }}
              >
                Event log
              </Link>
            </div>

            {integration.lastCheckAt && (
              <Note tone="muted">Last tested {new Date(integration.lastCheckAt).toLocaleString()}.</Note>
            )}
            {integration.rotatedAt && (
              <Note tone="muted">Last rotated {new Date(integration.rotatedAt).toLocaleString()}.</Note>
            )}
          </div>

          {result && <Note tone={result.ok ? "ok" : "danger"}>{result.ok ? result.message : result.error}</Note>}
        </div>
      )}
    </section>
  );
}
