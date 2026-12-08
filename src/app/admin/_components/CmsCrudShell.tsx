"use client";

import { startTransition, useCallback, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Check, AlertTriangle, Save, X, Trash2 } from "lucide-react";

import { ReasonDialog, type ReasonDialogProps } from "../_ui/ReasonDialog";

type ToastState = { tone: "ok" | "err"; message: string } | null;

/**
 * What `useCrudForm` hands to `CrudToast`: the toast, and the delete dialog,
 * which rides along so no caller has to render a second element.
 */
type CrudStatus = { note: ToastState; dialog: ReasonDialogProps };

export function CrudToast({ toast: { note, dialog } }: { toast: CrudStatus }) {
  const cls =
    note?.tone === "ok"
      ? "border-[var(--ac-green-600)] bg-[var(--ac-ok-50)] text-[var(--ac-ok)]"
      : "border-[var(--ac-danger)] bg-[var(--ac-danger-50)] text-[var(--ac-danger)]";
  return (
    <>
      <ReasonDialog {...dialog} />
      {note && (
        <div className={`flex items-center gap-2 rounded-md border px-4 py-2 text-sm font-bold ${cls}`}>
          {note.tone === "ok" ? <Check className="size-4" /> : <AlertTriangle className="size-4" />}
          {note.message}
        </div>
      )}
    </>
  );
}

export function useCrudForm<TItem>(
  endpoint: string,
  router: ReturnType<typeof useRouter>,
  /** The SEO rule routes take `?id=` on the collection rather than `/[id]`. */
  { idInQuery = false }: { idInQuery?: boolean } = {},
) {
  const [toast, setToast] = useState<ToastState>(null);
  const [busy, setBusy] = useState(false);

  const showToast = useCallback((message: string, tone: "ok" | "err" = "ok") => {
    setToast({ tone, message });
    setTimeout(() => setToast(null), 3000);
  }, []);

  const submit = useCallback(
    async (event: FormEvent<HTMLFormElement>, opts?: { method?: "POST" | "PATCH"; id?: string; transform?: (data: Record<string, unknown>) => Record<string, unknown> }) => {
      event.preventDefault();
      setBusy(true);
      const fd = new FormData(event.currentTarget);
      const json: Record<string, unknown> = {};
      for (const [key, value] of fd.entries()) {
        if (value === "") continue;
        if (typeof value === "string") {
          if (value === "true" || value === "false") json[key] = value === "true";
          else if (/^-?\d+$/.test(value)) json[key] = Number(value);
          else json[key] = value;
        }
      }
      const payload = opts?.transform ? opts.transform(json) : json;
      const method = opts?.method ?? "POST";
      const url = opts?.id ? `${endpoint}/${opts.id}` : endpoint;
      try {
        const res = await fetch(url, {
          method,
          cache: "no-store",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!res.ok) {
          const msg = (await res.json().catch(() => null))?.error ?? `${method} failed (${res.status})`;
          throw new Error(msg);
        }
        const body = (await res.json().catch(() => null)) as { item?: TItem } | null;
        showToast(opts?.id ? "Saved" : "Created");
        startTransition(() => router.refresh());
        return body?.item ?? null;
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Failed", "err");
        return null;
      } finally {
        setBusy(false);
      }
    },
    [endpoint, router, showToast],
  );

  // The server refuses a delete without a reason and writes it on the audit row.
  const [doomed, setDoomed] = useState<{ id: string; label: string } | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const remove = useCallback((id: string, label: string) => {
    setDeleteError(null);
    setDoomed({ id, label });
  }, []);

  const confirmDelete = async (reason: string) => {
    if (!doomed) return;
    setBusy(true);
    setDeleteError(null);
    try {
      const { id } = doomed;
      const res = await fetch(idInQuery ? `${endpoint}?id=${encodeURIComponent(id)}` : `${endpoint}/${id}`, {
        method: "DELETE",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? `Delete failed (${res.status})`);
      setDoomed(null);
      showToast("Deleted");
      startTransition(() => router.refresh());
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : "Failed");
    } finally {
      setBusy(false);
    }
  };

  const status: CrudStatus = {
    note: toast,
    dialog: {
      open: doomed !== null,
      title: `Delete "${doomed?.label ?? ""}"?`,
      detail: "This cannot be undone.",
      confirmLabel: "Delete",
      busy,
      error: deleteError,
      onCancel: () => setDoomed(null),
      onConfirm: confirmDelete,
    },
  };

  return { toast: status, busy, submit, remove } as const;
}

export function FormSaveButton({ busy, label = "Save" }: { busy: boolean; label?: string }) {
  return (
    <button
      type="submit"
      disabled={busy}
      className="inline-flex h-10 items-center justify-center gap-2 rounded-md bg-[var(--ac-ok-50)] px-4 text-sm font-black text-[var(--ac-ok)] hover:bg-[var(--ac-ok-50)] disabled:opacity-50"
    >
      <Save className="size-4" aria-hidden /> {busy ? "Saving…" : label}
    </button>
  );
}

export function CancelButton({ onClick, label = "Cancel" }: { onClick: () => void; label?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex h-10 items-center gap-2 rounded-md border border-[var(--ac-line)] bg-[var(--ac-surface)] px-3 text-sm font-bold text-[var(--ac-ink-2)] hover:bg-[var(--ac-azure-50)]"
    >
      <X className="size-4" aria-hidden /> {label}
    </button>
  );
}

export function DeleteIconButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex items-center justify-center rounded-md border border-[var(--ac-danger)] bg-[var(--ac-danger-50)] p-2 text-[var(--ac-danger)] hover:bg-[var(--ac-danger-50)]"
      aria-label="Delete"
    >
      <Trash2 className="size-3.5" aria-hidden />
    </button>
  );
}

export function FieldLabel({ children }: { children: React.ReactNode }) {
  return <span className="block text-xs font-black uppercase tracking-[0.18em] text-[var(--ac-ink-2)]">{children}</span>;
}

export function TextInput({ name, defaultValue, placeholder, type = "text", required }: { name: string; defaultValue?: string | number | null; placeholder?: string; type?: string; required?: boolean }) {
  return (
    <input
      name={name}
      defaultValue={defaultValue ?? ""}
      placeholder={placeholder}
      type={type}
      required={required}
      className="mt-1 h-10 w-full rounded-md border border-[var(--ac-line)] bg-[var(--ac-surface)] px-3 text-sm text-[var(--ac-ink)] focus:border-[var(--ac-green-600)] focus:outline-none"
    />
  );
}

export function TextArea({ name, defaultValue, rows = 4, placeholder, required }: { name: string; defaultValue?: string | null; rows?: number; placeholder?: string; required?: boolean }) {
  return (
    <textarea
      name={name}
      defaultValue={defaultValue ?? ""}
      rows={rows}
      placeholder={placeholder}
      required={required}
      className="mt-1 w-full rounded-md border border-[var(--ac-line)] bg-[var(--ac-surface)] p-3 text-sm text-[var(--ac-ink)] focus:border-[var(--ac-green-600)] focus:outline-none"
    />
  );
}

export function SelectInput({ name, defaultValue, options }: { name: string; defaultValue?: string; options: Array<{ value: string; label: string }> }) {
  return (
    <select
      name={name}
      defaultValue={defaultValue ?? options[0]?.value}
      className="mt-1 h-10 w-full rounded-md border border-[var(--ac-line)] bg-[var(--ac-surface)] px-3 text-sm text-[var(--ac-ink)] focus:border-[var(--ac-green-600)] focus:outline-none"
    >
      {options.map((opt) => (
        <option key={opt.value} value={opt.value} className="bg-[var(--ac-surface-2)] text-[var(--ac-ink)]">
          {opt.label}
        </option>
      ))}
    </select>
  );
}

export function CheckboxField({ name, defaultChecked, label }: { name: string; defaultChecked?: boolean; label: string }) {
  return (
    <label className="inline-flex items-center gap-2 text-sm font-semibold text-[var(--ac-ink-2)]">
      <input type="checkbox" name={name} value="true" defaultChecked={defaultChecked} className="size-4 rounded border-[var(--ac-line)] bg-[var(--ac-surface)] text-[var(--ac-ok)] focus:ring-[var(--ac-azure-500)]" />
      {label}
    </label>
  );
}
