"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { AC_MENU, SearchSelect } from "@/components/ui/search-select";

import {
  checkImportAction,
  commitImportAction,
  grantAccessAction,
  revokeAccessAction,
  updateProductAction,
  type ProductPatch,
} from "./actions";
import { Message, button, input } from "./ui";

export type AdminProduct = ProductPatch & { slug: string; kind: string; title: string; questions: number };
export type AdminGrant = {
  id: string;
  email: string;
  scope: string;
  source: string;
  until: string;
  revoked: boolean;
  note: string | null;
  at: string;
};

function Card({ title, children, note }: { title: string; children: React.ReactNode; note?: string }) {
  return (
    <section className="rounded-[var(--ac-radius)] border p-4 sm:p-5" style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}>
      <h2 className="text-base font-bold" style={{ color: "var(--ac-ink)" }}>
        {title}
      </h2>
      {note && (
        <p className="mt-1 text-sm" style={{ color: "var(--ac-ink-3)" }}>
          {note}
        </p>
      )}
      <div className="mt-4">{children}</div>
    </section>
  );
}

function ProductRow({ product, canPublish }: { product: AdminProduct; canPublish: boolean }) {
  const router = useRouter();
  const [draft, setDraft] = useState<ProductPatch>({
    id: product.id,
    status: product.status,
    priceUsd: product.priceUsd,
    accessDays: product.accessDays,
    position: product.position,
  });
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const dirty =
    draft.status !== product.status ||
    draft.priceUsd !== product.priceUsd ||
    draft.accessDays !== product.accessDays ||
    draft.position !== product.position;
  const num = (key: keyof ProductPatch) => (event: React.ChangeEvent<HTMLInputElement>) =>
    setDraft((d) => ({ ...d, [key]: Number(event.target.value) }));

  return (
    <tr className="border-t align-top" style={{ borderColor: "var(--ac-line)" }}>
      <td className="py-2.5 pr-3">
        <a href={`/resources/${product.slug}/`} target="_blank" rel="noreferrer" className="font-semibold hover:underline" style={{ color: "var(--ac-ink)" }}>
          {product.title.split(":")[0]}
        </a>
        <p className="text-xs" style={{ color: "var(--ac-ink-3)" }}>
          {product.kind} · {product.questions} questions · {product.slug}
        </p>
        {message && <Message tone={message.tone}>{message.text}</Message>}
      </td>
      <td className="py-2.5 pr-3">
        <select
          aria-label={`Status of ${product.title}`}
          value={draft.status}
          disabled={!canPublish}
          onChange={(event) => setDraft((d) => ({ ...d, status: event.target.value as ProductPatch["status"] }))}
          className={input}
          style={{ borderColor: "var(--ac-line-strong)" }}
        >
          <option value="draft">Draft</option>
          <option value="published">Published</option>
        </select>
      </td>
      <td className="py-2.5 pr-3">
        <input aria-label="Price in US dollars" type="number" min={0.5} step={0.01} value={draft.priceUsd} onChange={num("priceUsd")} className={`${input} w-24`} style={{ borderColor: "var(--ac-line-strong)" }} />
      </td>
      <td className="py-2.5 pr-3">
        <input aria-label="Access days" type="number" min={1} step={1} value={draft.accessDays} onChange={num("accessDays")} className={`${input} w-20`} style={{ borderColor: "var(--ac-line-strong)" }} />
      </td>
      <td className="py-2.5 pr-3">
        <input aria-label="Position on the shelf" type="number" step={1} value={draft.position} onChange={num("position")} className={`${input} w-16`} style={{ borderColor: "var(--ac-line-strong)" }} />
      </td>
      <td className="py-2.5">
        <button
          type="button"
          disabled={!dirty || pending}
          onClick={() =>
            start(async () => {
              const res = await updateProductAction(draft).catch(() => null);
              if (res?.ok) {
                setMessage({ tone: "ok", text: "Saved. Public pages refreshed." });
                router.refresh();
              } else setMessage({ tone: "error", text: res && !res.ok ? res.error : "Could not reach the server." });
            })
          }
          className={button}
          style={{ background: "var(--ac-navy-500)", color: "var(--ac-ink-on-fill)" }}
        >
          {pending ? "Saving…" : "Save"}
        </button>
      </td>
    </tr>
  );
}

function ImportPanel({ canPublish }: { canPublish: boolean }) {
  const router = useRouter();
  const [json, setJson] = useState("");
  const [name, setName] = useState<string | null>(null);
  const [check, setCheck] = useState<Awaited<ReturnType<typeof checkImportAction>> | null>(null);
  const [result, setResult] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [pending, start] = useTransition();
  const ready = check?.ok && check.errors.length === 0;

  return (
    <Card
      title="Import"
      note="One JSON file per resource (format ibgram-resources/1). Check runs every rule without writing; Import writes it and refreshes the site. Questions dropped from a file are retired if anyone has a mark on them, else removed."
    >
      <input
        type="file"
        accept="application/json,.json"
        aria-label="Choose a resource JSON file"
        onChange={async (event) => {
          const file = event.target.files?.[0];
          setCheck(null);
          setResult(null);
          if (!file) return;
          setName(file.name);
          setJson(await file.text());
        }}
        className="block text-sm"
      />
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          disabled={!json || pending}
          onClick={() => start(async () => setCheck(await checkImportAction(json).catch(() => ({ ok: false as const, error: "Could not reach the server." }))))}
          className={button}
          style={{ border: "1px solid var(--ac-line-strong)", color: "var(--ac-ink)" }}
        >
          Check {name ?? "file"}
        </button>
        <button
          type="button"
          disabled={!ready || !canPublish || pending}
          title={canPublish ? undefined : "Needs the content.publish permission"}
          onClick={() =>
            start(async () => {
              const res = await commitImportAction(json).catch(() => null);
              if (res?.ok) {
                setResult({ tone: "ok", text: res.summary });
                router.refresh();
              } else setResult({ tone: "error", text: res && !res.ok ? res.error : "Could not reach the server." });
            })
          }
          className={button}
          style={{ background: "var(--ac-navy-500)", color: "var(--ac-ink-on-fill)" }}
        >
          {pending ? "Working…" : "Import"}
        </button>
      </div>
      {check && !check.ok && <Message tone="error">{check.error}</Message>}
      {check?.ok && (
        <div className="mt-3 text-sm" style={{ color: "var(--ac-ink-2)" }}>
          <p>
            <strong style={{ color: "var(--ac-ink)" }}>{check.slug ?? "(no slug)"}</strong>: {check.questions} questions, {check.marks} marks,{" "}
            {check.errors.length} errors, {check.warnings.length} warnings.
          </p>
          {check.errors.length > 0 && <Message tone="error">{check.errors.slice(0, 40).join("\n")}</Message>}
          {check.warnings.length > 0 && (
            <p className="mt-2 whitespace-pre-wrap rounded-[var(--ac-radius-sm)] px-3 py-2" style={{ background: "var(--ac-warn-50)", color: "var(--ac-warn)" }}>
              {check.warnings.slice(0, 40).join("\n")}
            </p>
          )}
        </div>
      )}
      {result && <Message tone={result.tone}>{result.text}</Message>}
    </Card>
  );
}

function AccessPanel({ products, grants }: { products: AdminProduct[]; grants: AdminGrant[] }) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [scope, setScope] = useState("");
  const [days, setDays] = useState(365);
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [pending, start] = useTransition();
  const options = [
    { value: "all", label: "Everything (all-access)", pinned: true },
    ...products.filter((p) => p.kind !== "pass").map((p) => ({ value: `product:${p.slug}`, label: p.title.split(":")[0], hint: p.kind })),
  ];

  async function revoke(id: string) {
    const why = window.prompt("Why is this access being revoked? (at least 8 characters)");
    if (!why) return;
    const res = await revokeAccessAction({ id, reason: why }).catch(() => null);
    setMessage(res?.ok ? { tone: "ok", text: "Access revoked." } : { tone: "error", text: res && !res.ok ? res.error : "Could not reach the server." });
    if (res?.ok) router.refresh();
  }

  return (
    <Card title="Access by hand" note="For a comp, a scholarship or a payment that settled outside Razorpay. Every grant and revoke is audited with its reason.">
      <div className="grid gap-3 md:grid-cols-[1.2fr_1.2fr_0.5fr_1.4fr_auto] md:items-end">
        <label className="block text-sm font-semibold" style={{ color: "var(--ac-ink-2)" }}>
          Student email
          <input value={email} onChange={(e) => setEmail(e.target.value)} type="email" className={`${input} mt-1 w-full`} style={{ borderColor: "var(--ac-line-strong)" }} />
        </label>
        <div className="text-sm font-semibold" style={{ color: "var(--ac-ink-2)" }}>
          Resource
          <SearchSelect
            label="Resource to grant"
            value={scope}
            onChange={setScope}
            options={options}
            placeholder="Choose a resource"
            searchPlaceholder="Search resources"
            menuClassName={AC_MENU}
            className={`${input} mt-1 flex w-full items-center justify-between gap-2 text-left`}
            style={{ borderColor: "var(--ac-line-strong)" }}
          />
        </div>
        <label className="block text-sm font-semibold" style={{ color: "var(--ac-ink-2)" }}>
          Days
          <input value={days} onChange={(e) => setDays(Number(e.target.value))} type="number" min={1} max={3650} className={`${input} mt-1 w-full`} style={{ borderColor: "var(--ac-line-strong)" }} />
        </label>
        <label className="block text-sm font-semibold" style={{ color: "var(--ac-ink-2)" }}>
          Reason
          <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. scholarship, ticket 1234" className={`${input} mt-1 w-full`} style={{ borderColor: "var(--ac-line-strong)" }} />
        </label>
        <button
          type="button"
          disabled={pending || !email || !scope || reason.trim().length < 8}
          onClick={() =>
            start(async () => {
              const res = await grantAccessAction({ email, scope, days, reason }).catch(() => null);
              if (res?.ok) {
                setMessage({ tone: "ok", text: `Granted to ${email}.` });
                setEmail("");
                setReason("");
                router.refresh();
              } else setMessage({ tone: "error", text: res && !res.ok ? res.error : "Could not reach the server." });
            })
          }
          className={button}
          style={{ background: "var(--ac-navy-500)", color: "var(--ac-ink-on-fill)" }}
        >
          Grant
        </button>
      </div>
      {message && <Message tone={message.tone}>{message.text}</Message>}

      <div className="mt-5 overflow-x-auto">
        <table className="w-full min-w-[44rem] text-left text-sm">
          <thead>
            <tr className="text-xs uppercase tracking-[0.06em]" style={{ color: "var(--ac-ink-3)" }}>
              <th className="py-2 pr-3 font-semibold">Granted</th>
              <th className="py-2 pr-3 font-semibold">Student</th>
              <th className="py-2 pr-3 font-semibold">Scope</th>
              <th className="py-2 pr-3 font-semibold">How</th>
              <th className="py-2 pr-3 font-semibold">Until</th>
              <th className="py-2 font-semibold" />
            </tr>
          </thead>
          <tbody>
            {grants.map((g) => (
              <tr key={g.id} className="border-t" style={{ borderColor: "var(--ac-line)", color: g.revoked ? "var(--ac-ink-3)" : "var(--ac-ink)" }}>
                <td className="py-2 pr-3 whitespace-nowrap">{g.at}</td>
                <td className="py-2 pr-3">{g.email}</td>
                <td className="py-2 pr-3 font-mono text-xs">{g.scope}</td>
                <td className="py-2 pr-3" title={g.note ?? undefined}>
                  {g.source}
                </td>
                <td className="py-2 pr-3 whitespace-nowrap">{g.revoked ? "Revoked" : g.until}</td>
                <td className="py-2 text-right">
                  {!g.revoked && (
                    <button type="button" onClick={() => void revoke(g.id)} className="text-sm font-semibold underline" style={{ color: "var(--ac-danger)" }}>
                      Revoke
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {grants.length === 0 && (
              <tr>
                <td colSpan={6} className="py-3" style={{ color: "var(--ac-ink-3)" }}>
                  No access granted yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

export function ResourcesAdminClient({
  products,
  grants,
  canPublish,
  canEditAccess,
}: {
  products: AdminProduct[];
  grants: AdminGrant[];
  canPublish: boolean;
  canEditAccess: boolean;
}) {
  return (
    <div className="flex flex-col gap-4">
      <Card title="The shelf" note={canPublish ? "Set one price in US dollars. Every other currency, rupees included, is converted from it at the day's rate." : "You can edit prices; publishing needs content.publish."}>
        {products.length === 0 ? (
          <p className="text-sm" style={{ color: "var(--ac-ink-3)" }}>
            Nothing imported yet. Use Import below.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[52rem] text-left text-sm">
              <thead>
                <tr className="text-xs uppercase tracking-[0.06em]" style={{ color: "var(--ac-ink-3)" }}>
                  <th className="py-2 pr-3 font-semibold">Resource</th>
                  <th className="py-2 pr-3 font-semibold">Status</th>
                  <th className="py-2 pr-3 font-semibold">USD</th>
                  <th className="py-2 pr-3 font-semibold">Days</th>
                  <th className="py-2 pr-3 font-semibold">Order</th>
                  <th className="py-2 font-semibold" />
                </tr>
              </thead>
              <tbody>
                {products.map((p) => (
                  <ProductRow key={p.id} product={p} canPublish={canPublish} />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <ImportPanel canPublish={canPublish} />
      {canEditAccess && <AccessPanel products={products} grants={grants} />}
    </div>
  );
}
