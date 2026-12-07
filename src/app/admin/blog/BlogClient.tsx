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
} from "../_components/CmsCrudShell";
import { MediaPicker } from "../_components/MediaPicker";

type Item = {
  id: string;
  slug: string;
  title: string;
  excerpt: string | null;
  country: string | null;
  city: string | null;
  body: string;
  authorName: string | null;
  status: string;
  indexFlag: string;
  publishedAt: string | null;
  tags: string[];
  metaTitle: string | null;
  metaDescription: string | null;
  metaKeywords: string[];
  readingTimeMinutes: number | null;
  featuredImageId?: string | null;
  ogImageAssetId?: string | null;
  updatedAt: string;
};

const STATUS_OPTIONS = [
  { value: "draft", label: "Draft" },
  { value: "review", label: "Review" },
  { value: "published", label: "Published" },
  { value: "archived", label: "Archived" },
];

const INDEX_OPTIONS = [
  { value: "auto", label: "Auto" },
  { value: "index", label: "Index" },
  { value: "noindex", label: "Noindex" },
];

// Controls which home page(s) the post is featured on. Stored as the special
// tags "home-ib" / "home-igcse" so no DB migration is needed.
const HOME_PLACEMENT_OPTIONS = [
  { value: "none", label: "Not featured" },
  { value: "ib", label: "IB home page" },
  { value: "igcse", label: "IGCSE home page" },
  { value: "both", label: "Both home pages" },
];

const HOME_TAG_IB = "home-ib";
const HOME_TAG_IGCSE = "home-igcse";

function placementFromTags(tags: string[] | undefined): string {
  const ib = tags?.includes(HOME_TAG_IB) ?? false;
  const ig = tags?.includes(HOME_TAG_IGCSE) ?? false;
  if (ib && ig) return "both";
  if (ib) return "ib";
  if (ig) return "igcse";
  return "none";
}

function tagsFromPlacement(placement: unknown, existingTags: string[] | undefined): string[] {
  const base = (existingTags ?? []).filter((t) => t !== HOME_TAG_IB && t !== HOME_TAG_IGCSE);
  const home =
    placement === "both"
      ? [HOME_TAG_IB, HOME_TAG_IGCSE]
      : placement === "ib"
        ? [HOME_TAG_IB]
        : placement === "igcse"
          ? [HOME_TAG_IGCSE]
          : [];
  return [...base, ...home];
}

export function BlogClient({ items }: { items: Item[] }) {
  const router = useRouter();
  const { toast, busy, submit, remove } = useCrudForm<Item>("/admin/api/blog", router);
  const [editing, setEditing] = useState<Item | null>(null);
  const [creating, setCreating] = useState(false);
  const [featuredImageId, setFeaturedImageId] = useState<string | null>(null);
  const [ogImageId, setOgImageId] = useState<string | null>(null);

  return (
    <div className="space-y-5">
      <CrudToast toast={toast} />

      {!creating && !editing && (
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs font-bold text-[var(--ac-ink-3)]">{items.length} posts</p>
          <button
            onClick={() => {
              setFeaturedImageId(null);
              setOgImageId(null);
              setCreating(true);
            }}
            className="inline-flex h-10 items-center gap-2 rounded-md bg-[var(--ac-ok-50)] px-4 text-sm font-black text-[var(--ac-ok)] hover:bg-[var(--ac-ok-50)]"
          >
            <Plus className="size-4" aria-hidden /> New post
          </button>
        </div>
      )}

      {(creating || editing) && (
        <form
          onSubmit={(e) =>
            submit(e, {
              ...(editing ? { method: "PATCH" as const, id: editing.id } : { method: "POST" as const }),
              transform: (data: Record<string, unknown>) => {
                const { homePlacement, metaKeywords, ...rest } = data;
                return {
                  ...rest,
                  excerpt: typeof rest.excerpt === "string" ? rest.excerpt : null,
                  // Blank country keeps the post at /blog/<slug>/, which is where
                  // every pre-existing post lives. Only a value moves it.
                  country: typeof rest.country === "string" && rest.country.trim() ? rest.country.trim() : null,
                  city: typeof rest.city === "string" && rest.city.trim() ? rest.city.trim() : null,
                  authorName: typeof rest.authorName === "string" ? rest.authorName : null,
                  metaTitle: typeof rest.metaTitle === "string" ? rest.metaTitle : null,
                  metaDescription: typeof rest.metaDescription === "string" ? rest.metaDescription : null,
                  readingTimeMinutes:
                    typeof rest.readingTimeMinutes === "number" ? rest.readingTimeMinutes : null,
                  tags: tagsFromPlacement(homePlacement, editing?.tags),
                  metaKeywords:
                    typeof metaKeywords === "string"
                      ? metaKeywords.split(",").map((s) => s.trim()).filter(Boolean)
                      : [],
                  featuredImageId: featuredImageId ?? editing?.featuredImageId ?? null,
                  ogImageAssetId: ogImageId ?? editing?.ogImageAssetId ?? null,
                };
              },
            }).then((res) => {
              if (res) {
                setEditing(null);
                setCreating(false);
                setFeaturedImageId(null);
                setOgImageId(null);
              }
            })
          }
          className="rounded-lg border border-[var(--ac-line)] bg-[var(--ac-surface)] p-5"
        >
          <h3 className="mb-4 text-sm font-black uppercase tracking-[0.18em] text-[var(--ac-ink-2)]">
            {editing ? `Edit "${editing.title}"` : "New blog post"}
          </h3>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <label className="sm:col-span-2">
              <FieldLabel>Title *</FieldLabel>
              <TextInput name="title" defaultValue={editing?.title} required />
            </label>
            <label>
              <FieldLabel>Slug *</FieldLabel>
              <TextInput name="slug" defaultValue={editing?.slug} placeholder="ib-math-aa-iA-checklist" required />
            </label>
            <label>
              <FieldLabel>Author name</FieldLabel>
              <TextInput name="authorName" defaultValue={editing?.authorName ?? ""} />
            </label>
            <label>
              <FieldLabel>Status</FieldLabel>
              <SelectInput name="status" defaultValue={editing?.status ?? "draft"} options={STATUS_OPTIONS} />
            </label>
            <label>
              <FieldLabel>Index flag</FieldLabel>
              <SelectInput name="indexFlag" defaultValue={editing?.indexFlag ?? "auto"} options={INDEX_OPTIONS} />
            </label>
            <label className="sm:col-span-2">
              <FieldLabel>Feature on home page</FieldLabel>
              <SelectInput
                name="homePlacement"
                defaultValue={placementFromTags(editing?.tags)}
                options={HOME_PLACEMENT_OPTIONS}
              />
            </label>
            <label>
              <FieldLabel>Country</FieldLabel>
              <TextInput
                name="country"
                defaultValue={editing?.country ?? ""}
                placeholder="uae"
              />
              <p className="mt-1 text-xs text-[var(--ac-ink-2)]">
                Lowercase, no spaces. &ldquo;uae&rdquo; publishes at /blog/uae/&lt;slug&gt;/. Leave blank for /blog/&lt;slug&gt;/.
              </p>
            </label>
            <label>
              <FieldLabel>City</FieldLabel>
              <TextInput
                name="city"
                defaultValue={editing?.city ?? ""}
                placeholder="dubai"
              />
              <p className="mt-1 text-xs text-[var(--ac-ink-2)]">Optional. Groups posts by city in admin; does not change the URL.</p>
            </label>
            <label className="sm:col-span-2">
              <FieldLabel>Excerpt</FieldLabel>
              <TextArea name="excerpt" defaultValue={editing?.excerpt ?? ""} rows={3} />
            </label>
            <label className="sm:col-span-2">
              <FieldLabel>Body *</FieldLabel>
              <TextArea name="body" defaultValue={editing?.body} rows={18} required />
            </label>
            <label>
              <FieldLabel>Meta title</FieldLabel>
              <TextInput name="metaTitle" defaultValue={editing?.metaTitle ?? ""} placeholder="SEO title for search" />
            </label>
            <label>
              <FieldLabel>Reading time (min)</FieldLabel>
              <TextInput
                name="readingTimeMinutes"
                type="number"
                defaultValue={editing?.readingTimeMinutes ?? ""}
              />
            </label>
            <label className="sm:col-span-2">
              <FieldLabel>Meta description</FieldLabel>
              <TextArea
                name="metaDescription"
                defaultValue={editing?.metaDescription ?? ""}
                rows={2}
                placeholder="Up to ~160 chars"
              />
            </label>
            <label className="sm:col-span-2">
              <FieldLabel>Meta keywords (comma-separated)</FieldLabel>
              <TextInput
                name="metaKeywords"
                defaultValue={editing?.metaKeywords?.join(", ") ?? ""}
                placeholder="IB DP maths, IB subject choice"
              />
            </label>
            <div>
              <MediaPicker
                label="Featured image"
                value={featuredImageId ?? editing?.featuredImageId ?? null}
                onChange={(id) => setFeaturedImageId(id)}
                folder="blog"
              />
            </div>
            <div>
              <MediaPicker
                label="OG image (social)"
                value={ogImageId ?? editing?.ogImageAssetId ?? null}
                onChange={(id) => setOgImageId(id)}
                folder="blog-og"
              />
            </div>
          </div>
          <div className="mt-5 flex flex-wrap gap-3">
            <FormSaveButton busy={busy} label={editing ? "Save changes" : "Create"} />
            <CancelButton
              onClick={() => {
                setEditing(null);
                setCreating(false);
              }}
            />
          </div>
        </form>
      )}

      {items.length === 0 ? (
        <div className="rounded-lg border border-dashed border-[var(--ac-line)] p-12 text-center text-sm font-bold text-[var(--ac-ink-3)]">
          No posts yet. Create one above.
        </div>
      ) : (
        <ul className="divide-y divide-[var(--ac-line)] rounded-lg border border-[var(--ac-line)]">
          {items.map((item) => (
            <li key={item.id} className="grid grid-cols-12 items-start gap-3 p-4">
              <div className="col-span-12 md:col-span-8">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-black text-[var(--ac-ink)]">{item.title}</span>
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-black uppercase tracking-[0.15em] ${
                      item.status === "published" ? "bg-[var(--ac-ok-50)] text-[var(--ac-ok)]" : "bg-[var(--ac-warn-50)] text-[var(--ac-warn)]"
                    }`}
                  >
                    {item.status}
                  </span>
                  <span className="rounded bg-[var(--ac-surface)] px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-[0.15em] text-[var(--ac-ink-2)]">/{item.slug}</span>
                </div>
                <p className="mt-2 line-clamp-2 text-sm font-medium leading-relaxed text-[var(--ac-ink-2)]">{item.excerpt ?? item.body.slice(0, 220)}</p>
                {item.publishedAt && <p className="mt-1 text-[10px] font-bold text-[var(--ac-ink-3)]">Published {item.publishedAt.slice(0, 10)}</p>}
              </div>
              <div className="col-span-12 flex justify-end gap-2 md:col-span-4">
                <button
                  onClick={() => {
                    setFeaturedImageId(null);
                    setOgImageId(null);
                    setEditing(item);
                    setCreating(false);
                  }}
                  className="inline-flex h-9 items-center gap-2 rounded-md border border-[var(--ac-line)] bg-[var(--ac-surface)] px-3 text-xs font-bold text-[var(--ac-ink)] hover:bg-[var(--ac-azure-50)]"
                >
                  <Edit3 className="size-3.5" aria-hidden /> Edit
                </button>
                <DeleteIconButton onClick={() => remove(item.id, item.title)} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
