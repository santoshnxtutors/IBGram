"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Edit3, Plus } from "lucide-react";
import {
  CrudToast,
  useCrudForm,
  FormSaveButton,
  CancelButton,
  DeleteIconButton,
  FieldLabel,
  TextInput,
  TextArea,
  SelectInput,
  CheckboxField,
} from "../_components/CmsCrudShell";
import { MediaPicker } from "../_components/MediaPicker";

type Item = {
  id: string;
  studentName: string;
  subject: string | null;
  focus: string | null;
  outcome: string | null;
  nextStep: string | null;
  longStory: string | null;
  accentClass: string | null;
  imageAssetId: string | null;
  status: string;
  featured: boolean;
  sortOrder: number;
  updatedAt: string;
};

const STATUS_OPTIONS = [
  { value: "published", label: "Published" },
  { value: "draft", label: "Draft" },
  { value: "review", label: "Review" },
  { value: "archived", label: "Archived" },
];

const ACCENT_OPTIONS = [
  { value: "", label: "Default (primary)" },
  { value: "text-primary border-primary/20 bg-primary/10", label: "Primary green" },
  { value: "text-secondary border-secondary/20 bg-secondary/10", label: "Secondary orange" },
];

export function SuccessStoriesClient({ items }: { items: Item[] }) {
  const router = useRouter();
  const { toast, busy, submit, remove } = useCrudForm<Item>("/admin/api/success-stories", router);
  const [editing, setEditing] = useState<Item | null>(null);
  const [creating, setCreating] = useState(false);
  // Image is managed by the MediaPicker (not a form field). `imageTouched` tracks
  // whether the user changed it this session so an untouched edit leaves the saved
  // value alone instead of overwriting it.
  const [imageAssetId, setImageAssetId] = useState<string | null>(null);
  const [imageTouched, setImageTouched] = useState(false);

  const resetImage = () => {
    setImageAssetId(null);
    setImageTouched(false);
  };

  // A legacy value that is actually a URL (not an Asset id) can't be resolved by
  // the picker's id lookup — show it as a fallback preview instead.
  const storedImage = editing?.imageAssetId ?? null;
  const storedIsUrl = !!storedImage && (storedImage.startsWith("http") || storedImage.startsWith("/"));

  return (
    <div className="space-y-5">
      <CrudToast toast={toast} />

      {!creating && !editing && (
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs font-bold text-[var(--ac-ink-3)]">{items.length} success stories</p>
          <button
            onClick={() => {
              resetImage();
              setCreating(true);
            }}
            className="inline-flex h-10 items-center gap-2 rounded-md bg-[var(--ac-ok-50)] px-4 text-sm font-black text-[var(--ac-ok)] hover:bg-[var(--ac-ok-50)]"
          >
            <Plus className="size-4" aria-hidden /> New success story
          </button>
        </div>
      )}

      {(creating || editing) && (
        <form
          onSubmit={(e) =>
            submit(e, {
              ...(editing ? { method: "PATCH" as const, id: editing.id } : { method: "POST" as const }),
              transform: (data) => ({
                ...data,
                // Only send the image when the user changed it; otherwise leave the
                // existing DB value untouched (PATCH) or default to null (create).
                ...(imageTouched ? { imageAssetId } : creating ? { imageAssetId: imageAssetId } : {}),
              }),
            }).then((res) => {
              if (res) {
                setEditing(null);
                setCreating(false);
                resetImage();
              }
            })
          }
          className="rounded-lg border border-[var(--ac-line)] bg-[var(--ac-surface)] p-5"
        >
          <h3 className="mb-4 text-sm font-black uppercase tracking-[0.18em] text-[var(--ac-ink-2)]">
            {editing ? `Edit "${editing.studentName}"` : "New success story"}
          </h3>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <label className="sm:col-span-2">
              <FieldLabel>Title / Student name *</FieldLabel>
              <TextInput name="studentName" defaultValue={editing?.studentName} placeholder="IB Math AA HL success story" required />
            </label>
            <label>
              <FieldLabel>Subject</FieldLabel>
              <TextInput name="subject" defaultValue={editing?.subject ?? ""} placeholder="IB DP Mathematics" />
            </label>
            <label>
              <FieldLabel>Focus / Badge</FieldLabel>
              <TextInput name="focus" defaultValue={editing?.focus ?? ""} placeholder="Student story" />
            </label>
            <label className="sm:col-span-2">
              <FieldLabel>Outcome (main paragraph)</FieldLabel>
              <TextArea name="outcome" defaultValue={editing?.outcome ?? ""} rows={4} placeholder="A student moved from scattered revision to a weekly plan…" />
            </label>
            <label className="sm:col-span-2">
              <FieldLabel>Next step / call-out</FieldLabel>
              <TextInput name="nextStep" defaultValue={editing?.nextStep ?? ""} placeholder="Revision structure, exam practice and progress check-ins" />
            </label>
            <label>
              <FieldLabel>Accent style</FieldLabel>
              <SelectInput name="accentClass" defaultValue={editing?.accentClass ?? ""} options={ACCENT_OPTIONS} />
            </label>
            <label>
              <FieldLabel>Status</FieldLabel>
              <SelectInput name="status" defaultValue={editing?.status ?? "published"} options={STATUS_OPTIONS} />
            </label>
            <label>
              <FieldLabel>Sort order</FieldLabel>
              <TextInput name="sortOrder" defaultValue={editing?.sortOrder ?? 0} type="number" />
            </label>
            <div className="sm:col-span-2">
              <MediaPicker
                label="Student photo (optional)"
                value={imageTouched ? imageAssetId : storedIsUrl ? null : storedImage}
                currentUrl={!imageTouched && storedIsUrl ? storedImage : null}
                onChange={(id) => {
                  setImageAssetId(id);
                  setImageTouched(true);
                }}
                folder="success-stories"
              />
            </div>
            <label className="sm:col-span-2">
              <FieldLabel>Long story (optional, for future detail page)</FieldLabel>
              <TextArea name="longStory" defaultValue={editing?.longStory ?? ""} rows={4} />
            </label>
            <div className="flex flex-wrap items-center gap-4 sm:col-span-2">
              <CheckboxField name="featured" defaultChecked={editing?.featured} label="Featured" />
            </div>
          </div>
          <div className="mt-5 flex flex-wrap gap-3">
            <FormSaveButton busy={busy} label={editing ? "Save changes" : "Create"} />
            <CancelButton
              onClick={() => {
                setEditing(null);
                setCreating(false);
                resetImage();
              }}
            />
          </div>
        </form>
      )}

      {items.length === 0 ? (
        <div className="rounded-lg border border-dashed border-[var(--ac-line)] p-12 text-center text-sm font-bold text-[var(--ac-ink-3)]">
          No success stories yet. Create one above.
        </div>
      ) : (
        <ul className="divide-y divide-[var(--ac-line)] rounded-lg border border-[var(--ac-line)]">
          {items.map((item) => (
            <li key={item.id} className="grid grid-cols-12 items-start gap-3 p-4">
              <div className="col-span-12 md:col-span-8">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-black text-[var(--ac-ink)]">{item.studentName}</span>
                  {item.subject && <span className="text-xs font-semibold text-[var(--ac-ink-3)]">· {item.subject}</span>}
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-black uppercase tracking-[0.15em] ${
                      item.status === "published" ? "bg-[var(--ac-ok-50)] text-[var(--ac-ok)]" : "bg-[var(--ac-warn-50)] text-[var(--ac-warn)]"
                    }`}
                  >
                    {item.status}
                  </span>
                  {item.featured && <span className="rounded bg-[var(--ac-azure-50)] px-1.5 py-0.5 text-[10px] font-black uppercase tracking-[0.15em] text-[var(--ac-azure-600)]">Featured</span>}
                </div>
                {item.outcome && <p className="mt-2 line-clamp-2 text-sm font-medium leading-relaxed text-[var(--ac-ink-2)]">{item.outcome}</p>}
              </div>
              <div className="col-span-12 flex justify-end gap-2 md:col-span-4">
                <button
                  onClick={() => {
                    resetImage();
                    setEditing(item);
                    setCreating(false);
                  }}
                  className="inline-flex h-9 items-center gap-2 rounded-md border border-[var(--ac-line)] bg-[var(--ac-surface)] px-3 text-xs font-bold text-[var(--ac-ink)] hover:bg-[var(--ac-azure-50)]"
                >
                  <Edit3 className="size-3.5" aria-hidden /> Edit
                </button>
                <DeleteIconButton onClick={() => remove(item.id, item.studentName)} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
