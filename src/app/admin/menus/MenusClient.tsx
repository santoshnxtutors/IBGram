"use client";

import { useState, type FormEvent } from "react";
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
  CheckboxField,
} from "../_components/CmsCrudShell";

type Item = { id: string; label: string; href: string; sortOrder: number; isActive: boolean };
type Menu = { id: string; menuKey: string; label: string; position: string; items: Item[] };

export function MenusClient({ menus }: { menus: Menu[] }) {
  const router = useRouter();
  const { toast, remove } = useCrudForm<Item>("/admin/api/menus", router);
  const itemCrud = useCrudForm<Item>("/admin/api/menus", router);
  const [editingItem, setEditingItem] = useState<{ menuKey: string; item: Item } | null>(null);
  const [addingTo, setAddingTo] = useState<string | null>(null);

  const submitNewItem = async (event: FormEvent<HTMLFormElement>, menuKey: string) => {
    event.preventDefault();
    const fd = new FormData(event.currentTarget);
    const payload = {
      kind: "item",
      menuKey,
      label: (fd.get("label") as string) ?? "",
      href: (fd.get("href") as string) ?? "",
      sortOrder: Number(fd.get("sortOrder") ?? 0),
      isActive: fd.get("isActive") === "true",
    };
    const res = await fetch("/admin/api/menus", {
      method: "POST",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (res.ok) {
      setAddingTo(null);
      router.refresh();
    }
  };

  return (
    <div className="space-y-6">
      <CrudToast toast={toast} />

      {menus.length === 0 && (
        <div className="rounded-lg border border-dashed border-[var(--ac-line)] p-12 text-center text-sm font-bold text-[var(--ac-ink-3)]">
          No menus seeded yet. Run <code>npm run db:seed-cms</code> to create the header and footer menus.
        </div>
      )}

      {menus.map((menu) => (
        <section key={menu.id} className="rounded-lg border border-[var(--ac-line)] bg-[var(--ac-surface)] p-5">
          <header className="mb-4 flex items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-black uppercase tracking-[0.18em] text-[var(--ac-ok)]">{menu.position}</h3>
              <p className="mt-1 text-base font-black text-[var(--ac-ink)]">{menu.label}</p>
              <p className="text-xs font-bold text-[var(--ac-ink-3)]">{menu.menuKey} · {menu.items.length} items</p>
            </div>
            <button
              onClick={() => setAddingTo(menu.menuKey)}
              className="inline-flex h-9 items-center gap-2 rounded-md bg-[var(--ac-ok-50)] px-3 text-xs font-black text-[var(--ac-ok)] hover:bg-[var(--ac-ok-50)]"
            >
              <Plus className="size-3.5" aria-hidden /> Add item
            </button>
          </header>

          {addingTo === menu.menuKey && (
            <form onSubmit={(e) => submitNewItem(e, menu.menuKey)} className="mb-4 rounded-md border border-[var(--ac-line)] bg-[var(--ac-surface)] p-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                <label className="sm:col-span-2">
                  <FieldLabel>Label *</FieldLabel>
                  <TextInput name="label" required />
                </label>
                <label className="sm:col-span-2">
                  <FieldLabel>Href *</FieldLabel>
                  <TextInput name="href" placeholder="/tutors/" required />
                </label>
                <label>
                  <FieldLabel>Sort order</FieldLabel>
                  <TextInput name="sortOrder" defaultValue={0} type="number" />
                </label>
                <div className="flex items-end">
                  <CheckboxField name="isActive" defaultChecked label="Active" />
                </div>
              </div>
              <div className="mt-3 flex gap-2">
                <FormSaveButton busy={false} label="Add" />
                <CancelButton onClick={() => setAddingTo(null)} />
              </div>
            </form>
          )}

          <ul className="divide-y divide-[var(--ac-line)] rounded-md border border-[var(--ac-line)]">
            {menu.items.length === 0 && (
              <li className="p-3 text-center text-xs font-bold text-[var(--ac-ink-3)]">No items in this menu.</li>
            )}
            {menu.items.map((item) => (
              <li key={item.id} className="grid grid-cols-12 items-center gap-3 p-3">
                {editingItem?.item.id === item.id ? (
                  <form
                    onSubmit={(e) =>
                      itemCrud.submit(e, { method: "PATCH", id: item.id }).then((res) => {
                        if (res) setEditingItem(null);
                      })
                    }
                    className="col-span-12 grid grid-cols-1 gap-2 sm:grid-cols-4"
                  >
                    <TextInput name="label" defaultValue={item.label} />
                    <TextInput name="href" defaultValue={item.href} />
                    <TextInput name="sortOrder" defaultValue={item.sortOrder} type="number" />
                    <div className="flex gap-2">
                      <FormSaveButton busy={itemCrud.busy} />
                      <CancelButton onClick={() => setEditingItem(null)} />
                    </div>
                  </form>
                ) : (
                  <>
                    <span className="col-span-1 text-xs font-black text-[var(--ac-ink-3)]">#{item.sortOrder}</span>
                    <span className="col-span-4 text-sm font-bold text-[var(--ac-ink)]">{item.label}</span>
                    <code className="col-span-5 truncate text-xs text-[var(--ac-ink-2)]">{item.href}</code>
                    <div className="col-span-2 flex justify-end gap-2">
                      <button
                        onClick={() => setEditingItem({ menuKey: menu.menuKey, item })}
                        className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[var(--ac-line)] bg-[var(--ac-surface)] px-2 text-[11px] font-bold text-[var(--ac-ink)] hover:bg-[var(--ac-azure-50)]"
                      >
                        <Edit3 className="size-3" aria-hidden /> Edit
                      </button>
                      <DeleteIconButton onClick={() => remove(item.id, item.label)} />
                    </div>
                  </>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
