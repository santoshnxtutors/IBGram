"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { CAPABILITIES, CAPABILITY_LABELS, CAPABILITY_MODULES, type Capability } from "../../_lib/capabilities";
import type { ActionResult } from "../../_lib/staff-actions";
import { Field, FieldGroup, INPUT_CLASS, INPUT_STYLE } from "../../_ui/forms";
import { ReasonDialog } from "../../_ui/ReasonDialog";

type Action = (form: FormData) => Promise<ActionResult>;

type Pending = {
  title: string;
  detail: string;
  confirmLabel: string;
  tone: "danger" | "normal";
  run: (reason: string) => Promise<ActionResult>;
};

/** Said before every save: a role change is a change to everyone holding it. */
function holdersSentence(count: number): string {
  if (count === 0) return "Nobody holds this role yet, so saving changes nobody's access.";
  return `${count === 1 ? "1 person holds" : `${count} people hold`} this role; their access changes on their next click.`;
}

/**
 * Create or re-shape a role: name, description, and the permissions it gives,
 * grouped by module with finance set apart.
 *
 * Only a Super Admin (L0) is shown this; `roles.ts` refuses anyone else on the
 * server too. Save, archive and restore all go through one reason dialog, so
 * each lands on the audit trail with a sentence explaining it.
 */
export function RoleEditor(props: {
  name?: string;
  description?: string;
  capabilities: readonly string[];
  save: Action;
  /** The role being edited; absent when creating one. */
  role?: { id: string; memberCount: number; archived: boolean; archive: Action; restore: Action };
}) {
  const { role } = props;
  const router = useRouter();
  const [name, setName] = useState(props.name ?? "");
  const [description, setDescription] = useState(props.description ?? "");
  const [ticked, setTicked] = useState(() => new Set(props.capabilities));
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Canonical order, so "changed" compares like with like.
  const chosen = CAPABILITIES.filter((capability) => ticked.has(capability));
  const changed =
    !role ||
    name.trim() !== (props.name ?? "") ||
    description.trim() !== (props.description ?? "") ||
    chosen.join() !== CAPABILITIES.filter((capability) => props.capabilities.includes(capability)).join();
  const canSave = changed && name.trim().length > 0 && chosen.length > 0;

  const saveLabel = role ? "Save role" : "Create role";
  const finance = CAPABILITY_MODULES.find((group) => group.id === "finance");
  const groups = CAPABILITY_MODULES.filter((group) => group !== finance);

  function toggle(capability: string, on: boolean) {
    setTicked((current) => {
      const next = new Set(current);
      if (on) next.add(capability);
      else next.delete(capability);
      return next;
    });
  }

  function form(reason: string, withFields: boolean): FormData {
    const data = new FormData();
    if (role) data.set("roleId", role.id);
    if (withFields) {
      data.set("name", name.trim());
      data.set("description", description.trim());
      for (const capability of chosen) data.append("capability", capability);
    }
    data.set("reason", reason);
    return data;
  }

  function ask(next: Pending) {
    setNotice(null);
    setError(null);
    setPending(next);
  }

  async function confirm(reason: string) {
    if (!pending) return;
    setBusy(true);
    setError(null);
    try {
      const result = await pending.run(reason);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setPending(null);
      if (!role) {
        // Open the new role's own page; the list is the fallback if the id did not come back.
        router.push(result.roleId ? `/admin/system/roles/${result.roleId}` : "/admin/system/roles");
        return;
      }
      setNotice(result.message ?? "Saved.");
      router.refresh();
    } catch {
      setError("That did not save. Try again, or check the server log.");
    } finally {
      setBusy(false);
    }
  }

  const boxes = (capabilities: readonly Capability[]) => (
    <div className="grid gap-x-4 gap-y-1.5 sm:grid-cols-2">
      {capabilities.map((capability) => (
        <label
          key={capability}
          className="flex items-start gap-2"
          style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink)" }}
        >
          <input
            type="checkbox"
            name="capability"
            value={capability}
            checked={ticked.has(capability)}
            onChange={(event) => toggle(capability, event.target.checked)}
            className="mt-1"
          />
          {CAPABILITY_LABELS[capability]}
        </label>
      ))}
    </div>
  );

  return (
    <div className="space-y-4">
      {notice && (
        <p
          role="status"
          className="rounded-[var(--ac-radius-sm)] px-3 py-2 font-semibold"
          style={{ background: "var(--ac-ok-50)", color: "var(--ac-ok)", fontSize: "var(--ac-text-xs)" }}
        >
          {notice}
        </p>
      )}

      <section className={panel} style={panelStyle}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Role name">
            {(control) => (
              <input
                {...control}
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={60}
                className={INPUT_CLASS}
                style={INPUT_STYLE}
              />
            )}
          </Field>
          <Field label="Description" hint="What someone holding it does, in a sentence.">
            {(control) => (
              <textarea
                {...control}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                maxLength={300}
                rows={2}
                className={INPUT_CLASS}
                style={INPUT_STYLE}
              />
            )}
          </Field>
        </div>

        <div className="grid gap-3 lg:grid-cols-2">
          {groups.map((group) => (
            <FieldGroup key={group.id} legend={group.label}>
              {boxes(group.capabilities)}
            </FieldGroup>
          ))}
        </div>

        {finance && (
          <div
            className="rounded-[var(--ac-radius)] border-t-4 p-2"
            style={{ borderColor: "var(--ac-warn)", background: "var(--ac-warn-50)" }}
          >
            <FieldGroup
              legend={finance.label}
              hint="Payments, payouts, refunds, rates and approvals. Only a Super Admin (L0) can give these, and nobody below L0 can pass them on."
            >
              {boxes(finance.capabilities)}
            </FieldGroup>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={!canSave}
            onClick={() =>
              ask({
                title: role ? `Save changes to ${props.name}` : `Create the ${name.trim()} role`,
                detail: role
                  ? holdersSentence(role.memberCount)
                  : "Nobody holds it yet. Give it to people from their page under People.",
                confirmLabel: saveLabel,
                tone: "normal",
                run: (reason) => props.save(form(reason, true)),
              })
            }
            className={primaryButton}
          >
            {saveLabel}
          </button>
          <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}>
            {chosen.length === 1 ? "1 permission ticked." : `${chosen.length} permissions ticked.`}
            {role && ` ${holdersSentence(role.memberCount)}`}
          </p>
        </div>
      </section>

      {role && (
        <section className={panel} style={panelStyle}>
          <h2 className="font-semibold" style={{ fontSize: "var(--ac-text-base)", color: "var(--ac-ink)" }}>
            {role.archived ? "Archived" : "Archive"}
          </h2>
          {role.archived ? (
            <>
              <p style={hintStyle}>Nobody can be given this role until it is restored.</p>
              <button
                type="button"
                onClick={() =>
                  ask({
                    title: `Restore ${props.name}`,
                    detail: "It can be given to people again.",
                    confirmLabel: "Restore role",
                    tone: "normal",
                    run: (reason) => role.restore(form(reason, false)),
                  })
                }
                className={primaryButton}
              >
                Restore role
              </button>
            </>
          ) : role.memberCount > 0 ? (
            // archiveRole refuses while anyone holds it; say so instead of offering a button that fails.
            <p style={hintStyle}>
              To archive this role, first give the {role.memberCount === 1 ? "person" : `${role.memberCount} people`}{" "}
              holding it another role.
            </p>
          ) : (
            <>
              <p style={hintStyle}>
                Nobody holds it, so archiving changes nobody&apos;s access. An archived role cannot be given to anyone
                until it is restored.
              </p>
              <button
                type="button"
                onClick={() =>
                  ask({
                    title: `Archive ${props.name}`,
                    detail: "It stops being offered anywhere a role is picked. Its history stays on the audit trail.",
                    confirmLabel: "Archive role",
                    tone: "danger",
                    run: (reason) => role.archive(form(reason, false)),
                  })
                }
                className={dangerButton}
              >
                Archive role
              </button>
            </>
          )}
        </section>
      )}

      <ReasonDialog
        open={pending !== null}
        title={pending?.title ?? ""}
        detail={pending?.detail}
        confirmLabel={pending?.confirmLabel ?? "Confirm"}
        tone={pending?.tone ?? "normal"}
        error={error}
        busy={busy}
        onCancel={() => {
          setPending(null);
          setError(null);
        }}
        onConfirm={confirm}
      />
    </div>
  );
}

const panel = "space-y-4 rounded-[var(--ac-radius)] border p-4";
const panelStyle = { borderColor: "var(--ac-line)", background: "var(--ac-surface)" } as const;
const hintStyle = { fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)" } as const;
const primaryButton =
  "rounded-[var(--ac-radius-sm)] bg-[var(--ac-navy-500)] px-4 py-2 text-[length:var(--ac-text-xs)] font-bold text-white disabled:opacity-40";
const dangerButton =
  "rounded-[var(--ac-radius-sm)] border border-[var(--ac-danger)] px-3 py-2 text-[length:var(--ac-text-xs)] font-bold text-[var(--ac-danger)] hover:bg-[var(--ac-danger-50)]";
