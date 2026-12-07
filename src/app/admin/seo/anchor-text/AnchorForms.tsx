"use client";

import { useState, useTransition } from "react";

import {
  createAnchorVariantAction,
  deleteAnchorVariantAction,
  toggleAnchorVariantAction,
  updateAnchorVariantAction,
} from "./actions";
import { MAX_ANCHOR_LENGTH, targetPathProblem, type SeoActionResult } from "./shared";

/**
 * Add, edit, toggle and delete an anchor variant.
 *
 * `./shared` carries no `server-only`, so importing its values here is safe;
 * `./actions` is a `"use server"` module, which is an RPC boundary and also
 * safe. A value import from a `server-only` module in a client file 500s every
 * page in the route group, which has happened in this console twice.
 *
 * The target-path check below runs the SAME function the action does, so the
 * form never promises something the server refuses.
 */

type Variant = {
  id: string;
  anchorText: string;
  targetPath: string;
  keywordClusterId: string;
  weight: number;
  isActive: boolean;
  liveCount: number;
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

const QUIET_BUTTON: React.CSSProperties = {
  ...BUTTON,
  background: "var(--ac-surface)",
  color: "var(--ac-navy-500)",
  border: "1px solid var(--ac-line-strong)",
};

const DANGER_BUTTON: React.CSSProperties = { ...BUTTON, background: "var(--ac-danger)" };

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

function ClusterSelect({
  id,
  defaultValue,
  clusters,
}: {
  id: string;
  defaultValue: string;
  clusters: Array<{ id: string; name: string }>;
}) {
  return (
    <select id={id} name="keywordClusterId" defaultValue={defaultValue} style={FIELD}>
      <option value="">Unassigned</option>
      {clusters.map((cluster) => (
        <option key={cluster.id} value={cluster.id}>
          {cluster.name}
        </option>
      ))}
    </select>
  );
}

export function AnchorForms({
  clusters,
  variants,
}: {
  clusters: Array<{ id: string; name: string }>;
  variants: Variant[];
}) {
  const [createResult, setCreateResult] = useState<SeoActionResult | null>(null);
  const [editResult, setEditResult] = useState<SeoActionResult | null>(null);
  const [toggleResult, setToggleResult] = useState<SeoActionResult | null>(null);
  const [deleteResult, setDeleteResult] = useState<SeoActionResult | null>(null);
  const [pending, startTransition] = useTransition();

  const [targetPath, setTargetPath] = useState("");
  const [editing, setEditing] = useState("");

  const selected = variants.find((variant) => variant.id === editing) ?? null;
  const pathProblem = targetPathProblem(targetPath);

  return (
    <>
      <Card
        title="Add a variant"
        hint="One phrasing, one destination. Leave the path blank to let the cluster decide where it points."
      >
        <form
          action={(formData) => {
            startTransition(async () => {
              const result = await createAnchorVariantAction(formData);
              setCreateResult(result);
              if (result.ok) setTargetPath("");
            });
          }}
        >
          <input type="hidden" name="id" value="" />
          <div style={GRID}>
            <div>
              <label style={LABEL} htmlFor="anchor-text">
                Anchor text
              </label>
              <input
                id="anchor-text"
                name="anchorText"
                style={FIELD}
                maxLength={MAX_ANCHOR_LENGTH}
                placeholder="IB Maths tutors in Gurgaon"
                required
              />
              <p style={HINT}>What the link says. Up to {MAX_ANCHOR_LENGTH} characters.</p>
            </div>
            <div>
              <label style={LABEL} htmlFor="anchor-path">
                Target path
              </label>
              <input
                id="anchor-path"
                name="targetPath"
                value={targetPath}
                onChange={(event) => setTargetPath(event.target.value)}
                style={{ ...FIELD, borderColor: pathProblem ? "var(--ac-danger)" : "var(--ac-line-strong)" }}
                placeholder="/gurgaon/ib-maths-tutor/"
              />
              <p style={{ ...HINT, color: pathProblem ? "var(--ac-danger)" : "var(--ac-ink-3)" }}>
                {pathProblem ?? "A path on this site, starting with /. Blank is allowed."}
              </p>
            </div>
            <div>
              <label style={LABEL} htmlFor="anchor-cluster">
                Cluster
              </label>
              <ClusterSelect id="anchor-cluster" defaultValue="" clusters={clusters} />
              <p style={HINT}>
                {clusters.length === 0 ? "No clusters yet — add one on Keyword clusters first." : "Optional."}
              </p>
            </div>
            <div>
              <label style={LABEL} htmlFor="anchor-weight">
                Weight
              </label>
              <input id="anchor-weight" name="weight" type="number" min={0} max={1000} step={1} defaultValue={1} style={FIELD} />
              <p style={HINT}>Relative to the other variants aimed at the same destination.</p>
            </div>
          </div>

          <label style={{ display: "flex", gap: "8px", alignItems: "center", marginTop: "12px", fontSize: "var(--ac-text-sm)", color: "var(--ac-ink)" }}>
            <input type="checkbox" name="isActive" defaultChecked />
            In the rotation straight away
          </label>

          <button type="submit" style={{ ...BUTTON, marginTop: "14px" }} disabled={pending || pathProblem !== null}>
            {pending ? "Saving…" : "Add variant"}
          </button>
          <Notice result={createResult} />
        </form>
      </Card>

      <Card title="Edit a variant" hint="Change the weight to change its share. Turn one off instead of deleting it.">
        {variants.length === 0 ? (
          <p style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)" }}>
            Nothing is declared yet. Add a variant above first.
          </p>
        ) : (
          <>
            <div style={{ maxWidth: "30rem" }}>
              <label style={LABEL} htmlFor="variant-pick">
                Variant
              </label>
              <select
                id="variant-pick"
                value={editing}
                onChange={(event) => {
                  setEditing(event.target.value);
                  setEditResult(null);
                  setToggleResult(null);
                  setDeleteResult(null);
                }}
                style={FIELD}
              >
                <option value="">Choose a variant…</option>
                {variants.map((variant) => (
                  <option key={variant.id} value={variant.id}>
                    {variant.anchorText}
                    {variant.targetPath ? ` → ${variant.targetPath}` : ""}
                    {variant.isActive ? "" : " (off)"}
                  </option>
                ))}
              </select>
            </div>

            {selected && (
              <>
                {/* `key` forces a fresh form per selection: defaultValue is read
                    once per mount, so without it the second variant you pick
                    shows the first one's text. */}
                <form
                  key={selected.id}
                  style={{ marginTop: "14px" }}
                  action={(formData) => {
                    startTransition(async () => setEditResult(await updateAnchorVariantAction(formData)));
                  }}
                >
                  <input type="hidden" name="id" value={selected.id} />
                  <div style={GRID}>
                    <div>
                      <label style={LABEL} htmlFor="edit-anchor-text">
                        Anchor text
                      </label>
                      <input
                        id="edit-anchor-text"
                        name="anchorText"
                        defaultValue={selected.anchorText}
                        maxLength={MAX_ANCHOR_LENGTH}
                        style={FIELD}
                        required
                      />
                      <p style={HINT}>
                        {selected.liveCount > 0
                          ? `${selected.liveCount} live link${selected.liveCount === 1 ? "" : "s"} already say this. Renaming it here does not rewrite them.`
                          : "Nothing on the site uses this phrasing yet."}
                      </p>
                    </div>
                    <div>
                      <label style={LABEL} htmlFor="edit-anchor-path">
                        Target path
                      </label>
                      <input id="edit-anchor-path" name="targetPath" defaultValue={selected.targetPath} style={FIELD} />
                    </div>
                    <div>
                      <label style={LABEL} htmlFor="edit-anchor-cluster">
                        Cluster
                      </label>
                      <ClusterSelect
                        id="edit-anchor-cluster"
                        defaultValue={selected.keywordClusterId}
                        clusters={clusters}
                      />
                    </div>
                    <div>
                      <label style={LABEL} htmlFor="edit-anchor-weight">
                        Weight
                      </label>
                      <input
                        id="edit-anchor-weight"
                        name="weight"
                        type="number"
                        min={0}
                        max={1000}
                        step={1}
                        defaultValue={selected.weight}
                        style={FIELD}
                      />
                    </div>
                  </div>

                  <label style={{ display: "flex", gap: "8px", alignItems: "center", marginTop: "12px", fontSize: "var(--ac-text-sm)", color: "var(--ac-ink)" }}>
                    <input type="checkbox" name="isActive" defaultChecked={selected.isActive} />
                    In the rotation
                  </label>

                  <button type="submit" style={{ ...BUTTON, marginTop: "14px" }} disabled={pending}>
                    {pending ? "Saving…" : "Save variant"}
                  </button>
                  <Notice result={editResult} />
                </form>

                <form
                  key={`toggle-${selected.id}`}
                  style={{ marginTop: "16px" }}
                  action={(formData) => {
                    startTransition(async () => setToggleResult(await toggleAnchorVariantAction(formData)));
                  }}
                >
                  <input type="hidden" name="id" value={selected.id} />
                  <input type="hidden" name="next" value={selected.isActive ? "false" : "true"} />
                  <button type="submit" style={QUIET_BUTTON} disabled={pending}>
                    {selected.isActive ? "Take out of rotation" : "Put back in rotation"}
                  </button>
                  <Notice result={toggleResult} />
                </form>

                <form
                  key={`delete-${selected.id}`}
                  style={{ marginTop: "20px", borderTop: "1px solid var(--ac-line)", paddingTop: "14px" }}
                  action={(formData) => {
                    startTransition(async () => {
                      const result = await deleteAnchorVariantAction(formData);
                      setDeleteResult(result);
                      if (result.ok) setEditing("");
                    });
                  }}
                >
                  <input type="hidden" name="id" value={selected.id} />
                  <label style={LABEL} htmlFor="delete-anchor-reason">
                    Delete this variant
                  </label>
                  <p style={{ ...HINT, marginTop: 0, marginBottom: "8px" }}>
                    Everything else aimed at the same destination is reweighted. Taking it out of the rotation is
                    the reversible option.
                  </p>
                  <input
                    id="delete-anchor-reason"
                    name="reason"
                    style={FIELD}
                    placeholder="Why — at least 8 characters, recorded on the audit row"
                    minLength={8}
                    required
                  />
                  <button type="submit" style={{ ...DANGER_BUTTON, marginTop: "10px" }} disabled={pending}>
                    {pending ? "Deleting…" : "Delete variant"}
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
