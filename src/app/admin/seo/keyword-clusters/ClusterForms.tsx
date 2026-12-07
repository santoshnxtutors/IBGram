"use client";

import { useState, useTransition } from "react";

import {
  createKeywordClusterAction,
  deleteKeywordClusterAction,
  updateKeywordClusterAction,
} from "./actions";
import { MAX_KEYWORDS_PER_CLUSTER, parseKeywordList, slugifyCluster, type SeoActionResult } from "./shared";

/**
 * Add, edit and delete a cluster.
 *
 * Imports its validation vocabulary from `./shared` — which carries no
 * `server-only` — and its verbs from `./actions`, which is a `"use server"`
 * module and therefore an RPC boundary rather than a bundled import. A value
 * import from a `server-only` module here would 500 every page in the group.
 *
 * The live slug and keyword-count previews run the SAME functions the server
 * does, so what the form promises is what gets stored. A second, friendlier
 * client-side slugifier is how a form ends up disagreeing with its database.
 */

type Option = { value: string; label: string; detail?: string };

type Cluster = {
  id: string;
  name: string;
  slug: string;
  primaryKeyword: string;
  keywords: string[];
  intent: string;
  notes: string;
  pageCount: number;
  anchorCount: number;
};

const FIELD: React.CSSProperties = {
  minHeight: "36px",
  borderRadius: "var(--ac-radius-sm)",
  border: "1px solid var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink)",
  padding: "7px 10px",
  fontSize: "var(--ac-text-sm)",
  width: "100%",
};

const LABEL: React.CSSProperties = {
  display: "block",
  fontSize: "var(--ac-text-xs)",
  fontWeight: 600,
  color: "var(--ac-ink-2)",
  marginBottom: "4px",
};

const HINT: React.CSSProperties = {
  fontSize: "var(--ac-text-xs)",
  color: "var(--ac-ink-3)",
  marginTop: "4px",
};

const BUTTON: React.CSSProperties = {
  minHeight: "36px",
  padding: "0 14px",
  borderRadius: "var(--ac-radius-sm)",
  background: "var(--ac-navy-500)",
  color: "var(--ac-ink-on-fill)",
  fontSize: "var(--ac-text-sm)",
  fontWeight: 600,
  border: "none",
  cursor: "pointer",
};

const DANGER_BUTTON: React.CSSProperties = { ...BUTTON, background: "var(--ac-danger)" };

// One column on a phone, two or three where there is room. No fixed widths, so
// nothing can push the page sideways at 360px.
const GRID: React.CSSProperties = {
  display: "grid",
  gap: "12px",
  gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 200px), 1fr))",
};

function Card({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section
      style={{
        border: "1px solid var(--ac-line)",
        borderRadius: "var(--ac-radius)",
        background: "var(--ac-surface)",
        padding: "16px",
        marginTop: "16px",
      }}
    >
      <h3 style={{ fontSize: "var(--ac-text-base)", fontWeight: 700, color: "var(--ac-ink)" }}>{title}</h3>
      {hint && <p style={HINT}>{hint}</p>}
      <div style={{ marginTop: "12px" }}>{children}</div>
    </section>
  );
}

function Notice({ result }: { result: SeoActionResult | null }) {
  if (!result) return null;
  return (
    <p
      role="status"
      style={{
        marginTop: "10px",
        fontSize: "var(--ac-text-sm)",
        fontWeight: 600,
        color: result.ok ? "var(--ac-ok)" : "var(--ac-danger)",
      }}
    >
      {result.ok ? result.message : result.error}
    </p>
  );
}

function IntentSelect({ id, defaultValue, intents }: { id: string; defaultValue: string; intents: Option[] }) {
  return (
    <select id={id} name="intent" defaultValue={defaultValue} style={FIELD}>
      <option value="">Not set</option>
      {intents.map((intent) => (
        <option key={intent.value} value={intent.value}>
          {intent.label}
        </option>
      ))}
    </select>
  );
}

export function ClusterForms({ intents, clusters }: { intents: Option[]; clusters: Cluster[] }) {
  const [createResult, setCreateResult] = useState<SeoActionResult | null>(null);
  const [editResult, setEditResult] = useState<SeoActionResult | null>(null);
  const [deleteResult, setDeleteResult] = useState<SeoActionResult | null>(null);
  const [pending, startTransition] = useTransition();

  const [name, setName] = useState("");
  const [keywords, setKeywords] = useState("");
  const [editing, setEditing] = useState("");

  const selected = clusters.find((cluster) => cluster.id === editing) ?? null;
  const previewSlug = slugifyCluster(name);
  const previewCount = parseKeywordList(keywords).length;

  return (
    <>
      <Card
        title="Add a cluster"
        hint={`One cluster per thing somebody searches for. Secondary keywords, one per line or comma separated — up to ${MAX_KEYWORDS_PER_CLUSTER}.`}
      >
        <form
          action={(formData) => {
            startTransition(async () => {
              const result = await createKeywordClusterAction(formData);
              setCreateResult(result);
              if (result.ok) {
                setName("");
                setKeywords("");
              }
            });
          }}
        >
          <input type="hidden" name="id" value="" />
          <div style={GRID}>
            <div>
              <label style={LABEL} htmlFor="cluster-name">
                Name
              </label>
              <input
                id="cluster-name"
                name="name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                style={FIELD}
                placeholder="IB Maths — Gurgaon"
                required
              />
              <p style={HINT}>
                {previewSlug ? `Slug: /${previewSlug}` : "The slug is derived from the name."}
              </p>
            </div>
            <div>
              <label style={LABEL} htmlFor="cluster-primary">
                Primary keyword
              </label>
              <input
                id="cluster-primary"
                name="primaryKeyword"
                style={FIELD}
                placeholder="IB Maths tutor in Gurgaon"
                required
              />
              <p style={HINT}>Matched against each page&rsquo;s primary keyword to count pages.</p>
            </div>
            <div>
              <label style={LABEL} htmlFor="cluster-intent">
                Intent
              </label>
              <IntentSelect id="cluster-intent" defaultValue="" intents={intents} />
              <p style={HINT}>{intents.find((intent) => intent.detail)?.detail ?? ""}</p>
            </div>
          </div>

          <div style={{ marginTop: "12px" }}>
            <label style={LABEL} htmlFor="cluster-keywords">
              Secondary keywords
            </label>
            <textarea
              id="cluster-keywords"
              name="keywords"
              value={keywords}
              onChange={(event) => setKeywords(event.target.value)}
              rows={4}
              style={{ ...FIELD, resize: "vertical" }}
              placeholder={"IB Maths AA tutor Gurgaon\nIB Maths AI tutor Gurgaon"}
            />
            <p style={HINT}>
              {previewCount === 0
                ? "One per line, or comma separated. Duplicates are dropped."
                : `${previewCount} keyword${previewCount === 1 ? "" : "s"} will be stored${previewCount >= MAX_KEYWORDS_PER_CLUSTER ? ` — the cap of ${MAX_KEYWORDS_PER_CLUSTER} is reached and anything after it is dropped` : ""}.`}
            </p>
          </div>

          <div style={{ marginTop: "12px" }}>
            <label style={LABEL} htmlFor="cluster-notes">
              Notes
            </label>
            <input id="cluster-notes" name="notes" style={FIELD} placeholder="Why this cluster exists, who owns it" />
          </div>

          <button type="submit" style={{ ...BUTTON, marginTop: "14px" }} disabled={pending}>
            {pending ? "Saving…" : "Add cluster"}
          </button>
          <Notice result={createResult} />
        </form>
      </Card>

      <Card title="Edit a cluster" hint="Pick one, change what is wrong, save. Every change is audited.">
        {clusters.length === 0 ? (
          <p style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)" }}>
            There is nothing to edit yet. Add a cluster above first.
          </p>
        ) : (
          <>
            <div style={{ maxWidth: "26rem" }}>
              <label style={LABEL} htmlFor="cluster-pick">
                Cluster
              </label>
              <select
                id="cluster-pick"
                value={editing}
                onChange={(event) => {
                  setEditing(event.target.value);
                  setEditResult(null);
                  setDeleteResult(null);
                }}
                style={FIELD}
              >
                <option value="">Choose a cluster…</option>
                {clusters.map((cluster) => (
                  <option key={cluster.id} value={cluster.id}>
                    {cluster.name} — {cluster.pageCount} page{cluster.pageCount === 1 ? "" : "s"}
                  </option>
                ))}
              </select>
            </div>

            {selected && (
              <>
                {/* `key` forces a fresh form when the selection changes:
                    defaultValue is read once per mount, so without it the
                    second cluster you pick shows the first one's text. */}
                <form
                  key={selected.id}
                  style={{ marginTop: "14px" }}
                  action={(formData) => {
                    startTransition(async () => setEditResult(await updateKeywordClusterAction(formData)));
                  }}
                >
                  <input type="hidden" name="id" value={selected.id} />
                  <div style={GRID}>
                    <div>
                      <label style={LABEL} htmlFor="edit-name">
                        Name
                      </label>
                      <input id="edit-name" name="name" defaultValue={selected.name} style={FIELD} required />
                    </div>
                    <div>
                      <label style={LABEL} htmlFor="edit-slug">
                        Slug
                      </label>
                      <input id="edit-slug" name="slug" defaultValue={selected.slug} style={FIELD} />
                      <p style={HINT}>Leave blank to re-derive it from the name.</p>
                    </div>
                    <div>
                      <label style={LABEL} htmlFor="edit-primary">
                        Primary keyword
                      </label>
                      <input
                        id="edit-primary"
                        name="primaryKeyword"
                        defaultValue={selected.primaryKeyword}
                        style={FIELD}
                        required
                      />
                    </div>
                    <div>
                      <label style={LABEL} htmlFor="edit-intent">
                        Intent
                      </label>
                      <IntentSelect id="edit-intent" defaultValue={selected.intent} intents={intents} />
                    </div>
                  </div>

                  <div style={{ marginTop: "12px" }}>
                    <label style={LABEL} htmlFor="edit-keywords">
                      Secondary keywords
                    </label>
                    <textarea
                      id="edit-keywords"
                      name="keywords"
                      defaultValue={selected.keywords.join("\n")}
                      rows={5}
                      style={{ ...FIELD, resize: "vertical" }}
                    />
                  </div>

                  <div style={{ marginTop: "12px" }}>
                    <label style={LABEL} htmlFor="edit-notes">
                      Notes
                    </label>
                    <input id="edit-notes" name="notes" defaultValue={selected.notes} style={FIELD} />
                  </div>

                  <button type="submit" style={{ ...BUTTON, marginTop: "14px" }} disabled={pending}>
                    {pending ? "Saving…" : "Save cluster"}
                  </button>
                  <Notice result={editResult} />
                </form>

                <form
                  key={`delete-${selected.id}`}
                  style={{ marginTop: "20px", borderTop: "1px solid var(--ac-line)", paddingTop: "14px" }}
                  action={(formData) => {
                    startTransition(async () => {
                      const result = await deleteKeywordClusterAction(formData);
                      setDeleteResult(result);
                      if (result.ok) setEditing("");
                    });
                  }}
                >
                  <input type="hidden" name="id" value={selected.id} />
                  <label style={LABEL} htmlFor="delete-reason">
                    Delete this cluster
                  </label>
                  <p style={{ ...HINT, marginTop: 0, marginBottom: "8px" }}>
                    {selected.anchorCount > 0
                      ? `${selected.anchorCount} anchor variant${selected.anchorCount === 1 ? "" : "s"} will stay live but lose this cluster. They do not stop being used.`
                      : "Nothing else points at it. This cannot be undone."}
                  </p>
                  <input
                    id="delete-reason"
                    name="reason"
                    style={FIELD}
                    placeholder="Why — at least 8 characters, recorded on the audit row"
                    minLength={8}
                    required
                  />
                  <button type="submit" style={{ ...DANGER_BUTTON, marginTop: "10px" }} disabled={pending}>
                    {pending ? "Deleting…" : "Delete cluster"}
                  </button>
                  <Notice result={deleteResult} />
                </form>
              </>
            )}
          </>
        )}
      </Card>
    </>
  );
}
