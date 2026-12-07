"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Edit3, Mail, MapPin, Phone } from "lucide-react";
import {
  CancelButton,
  CrudToast,
  DeleteIconButton,
  FieldLabel,
  FormSaveButton,
  SelectInput,
  TextArea,
  useCrudForm,
} from "../_components/CmsCrudShell";

type LeadItem = {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  inquiryType: string | null;
  message: string;
  status: string;
  sourcePage: string | null;
  adminNotes: string | null;
  createdAt: string;
};

const STATUS_OPTIONS = [
  { value: "new", label: "New" },
  { value: "reviewing", label: "Reviewing" },
  { value: "contacted", label: "Contacted" },
  { value: "closed", label: "Closed" },
  { value: "spam", label: "Spam" },
];

function statusClass(status: string) {
  if (status === "contacted") return "bg-[var(--ac-ok-50)] text-[var(--ac-ok)]";
  if (status === "closed") return "bg-[var(--ac-surface-2)] text-[var(--ac-ink-2)]";
  if (status === "spam") return "bg-[var(--ac-danger-50)] text-[var(--ac-danger)]";
  if (status === "reviewing") return "bg-[var(--ac-azure-50)] text-[var(--ac-azure-600)]";
  return "bg-[var(--ac-warn-50)] text-[var(--ac-warn)]";
}

/**
 * Enquiry forms send "Label: value" lines; the free-text contact form does not.
 * Split the two so structured enquiries render as a field list instead of a blob.
 */
function parseMessage(message: string) {
  const fields: { label: string; value: string }[] = [];
  const rest: string[] = [];
  for (const line of message.split("\n")) {
    const match = /^([A-Za-z][A-Za-z ]{1,24}):\s*(.+)$/.exec(line.trim());
    if (match && rest.length === 0) fields.push({ label: match[1], value: match[2] });
    else if (line.trim()) rest.push(line);
  }
  return { fields, rest: rest.join("\n") };
}

export function LeadsClient({ items }: { items: LeadItem[] }) {
  const router = useRouter();
  const { toast, busy, submit, remove } = useCrudForm<LeadItem>("/admin/api/leads", router);
  const [editing, setEditing] = useState<LeadItem | null>(null);

  return (
    <div className="space-y-5">
      <CrudToast toast={toast} />

      {editing && (
        <form
          onSubmit={(event) =>
            submit(event, {
              method: "PATCH",
              id: editing.id,
              transform: (data) => ({
                status: data.status,
                adminNotes: typeof data.adminNotes === "string" ? data.adminNotes : null,
              }),
            }).then((res) => {
              if (res) setEditing(null);
            })
          }
          className="rounded-lg border border-[var(--ac-line)] bg-[var(--ac-surface)] p-5"
        >
          <h3 className="mb-4 text-sm font-black uppercase tracking-[0.18em] text-[var(--ac-ink-2)]">
            Update {editing.name}
          </h3>
          <div className="grid gap-4 sm:grid-cols-2">
            <label>
              <FieldLabel>Status</FieldLabel>
              <SelectInput name="status" defaultValue={editing.status} options={STATUS_OPTIONS} />
            </label>
            <label className="sm:col-span-2">
              <FieldLabel>Admin notes</FieldLabel>
              <TextArea name="adminNotes" defaultValue={editing.adminNotes ?? ""} rows={5} />
            </label>
          </div>
          <div className="mt-5 flex flex-wrap gap-3">
            <FormSaveButton busy={busy} label="Save" />
            <CancelButton onClick={() => setEditing(null)} />
          </div>
        </form>
      )}

      {items.length === 0 ? (
        <div className="rounded-lg border border-dashed border-[var(--ac-line)] p-12 text-center text-sm font-bold text-[var(--ac-ink-3)]">
          No messages yet. Submissions from the contact form will appear here.
        </div>
      ) : (
        <ul className="space-y-4">
          {items.map((item) => (
            <li key={item.id} className="rounded-lg border border-[var(--ac-line)] bg-[var(--ac-surface)] p-4">
              <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-base font-black text-[var(--ac-ink)]">{item.name}</h3>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-black uppercase tracking-[0.15em] ${statusClass(
                        item.status,
                      )}`}
                    >
                      {item.status}
                    </span>
                    {item.inquiryType && (
                      <span className="rounded bg-[var(--ac-surface)] px-1.5 py-0.5 text-[10px] font-black uppercase tracking-[0.15em] text-[var(--ac-ink-2)]">
                        {item.inquiryType}
                      </span>
                    )}
                  </div>
                  <div className="mt-3 flex flex-wrap gap-4 text-xs font-bold text-[var(--ac-ink-2)]">
                    <a href={`mailto:${item.email}`} className="inline-flex items-center gap-1.5 hover:text-[var(--ac-ok)]">
                      <Mail className="size-3.5" /> {item.email}
                    </a>
                    {item.phone && (
                      <a href={`tel:${item.phone}`} className="inline-flex items-center gap-1.5 hover:text-[var(--ac-ok)]">
                        <Phone className="size-3.5" /> {item.phone}
                      </a>
                    )}
                    {item.sourcePage && (
                      <span className="inline-flex items-center gap-1.5">
                        <MapPin className="size-3.5" /> {item.sourcePage}
                      </span>
                    )}
                    <span>{new Date(item.createdAt).toLocaleString()}</span>
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setEditing(item)}
                    className="inline-flex h-9 items-center gap-2 rounded-md border border-[var(--ac-line)] bg-[var(--ac-surface)] px-3 text-xs font-bold text-[var(--ac-ink)] hover:bg-[var(--ac-azure-50)]"
                  >
                    <Edit3 className="size-3.5" /> Update
                  </button>
                  <DeleteIconButton onClick={() => remove(item.id, item.name)} />
                </div>
              </div>

              {(() => {
                const { fields, rest } = parseMessage(item.message);
                return (
                  <div className="mt-4 rounded-md border border-[var(--ac-line)] bg-[var(--ac-surface)] p-3 text-sm leading-6 text-[var(--ac-ink)]">
                    <p className="text-[10px] font-black uppercase tracking-[0.16em] text-[var(--ac-ink-3)]">Enquiry</p>
                    {fields.length > 0 && (
                      <dl className="mt-2 grid gap-x-6 gap-y-1 sm:grid-cols-[auto_1fr]">
                        {fields.map((f) => (
                          <div key={f.label} className="contents">
                            <dt className="text-xs font-black uppercase tracking-[0.12em] text-[var(--ac-ink-3)]">{f.label}</dt>
                            <dd className="whitespace-pre-wrap text-[var(--ac-ink)]">{f.value}</dd>
                          </div>
                        ))}
                      </dl>
                    )}
                    {rest && <p className="mt-2 whitespace-pre-wrap">{rest}</p>}
                  </div>
                );
              })()}

              {item.adminNotes && (
                <div className="mt-3 rounded-md border border-[var(--ac-green-600)] bg-[var(--ac-ok-50)] p-3 text-sm leading-6 text-[var(--ac-ok)]">
                  <p className="text-[10px] font-black uppercase tracking-[0.16em] text-[var(--ac-ok)]">Admin notes</p>
                  <p className="mt-1 whitespace-pre-wrap">{item.adminNotes}</p>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
