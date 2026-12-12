"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition, type ReactNode } from "react";

import { AC_MENU, SearchSelect } from "@/components/ui/search-select";
import { PRIORITIES, WORK_OUTCOMES, WORK_TYPES } from "@/lib/work/queue";

import {
  answerProblemAction,
  bulkOutcomeAction,
  createWorkItemAction,
  handOverWorkAction,
  moveAllWorkAction,
  needHelpAction,
  returnDueWorkAction,
  setMyRoutingAction,
  setNotesAction,
  setOutcomeAction,
  undoOutcomeAction,
  type WorkActionResult,
} from "../_lib/work-actions";

/**
 * The controls on the work screens.
 *
 * Every one of them runs a server action that returns `{ ok }` or `{ error }`
 * and shows the answer in place. None of them throws, so a refusal — "that
 * person is not active", "too late to undo" — arrives as a sentence next to
 * the button instead of as an opaque digest in the console.
 *
 * All buttons inside the bulk form are `type="button"`, deliberately: the
 * selection form wraps the whole table, and a stray submit button in a row
 * would fire a bulk outcome over the entire page when somebody meant to close
 * one item.
 */

const CONTROL: React.CSSProperties = {
  height: "26px",
  borderRadius: "var(--ac-radius-sm)",
  border: "1px solid var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink-2)",
  fontSize: "var(--ac-text-xs)",
  fontWeight: 600,
  padding: "0 8px",
  cursor: "pointer",
};

const PRIMARY: React.CSSProperties = {
  ...CONTROL,
  height: "30px",
  border: "1px solid var(--ac-navy-500)",
  background: "var(--ac-navy-500)",
  color: "var(--ac-ink-on-fill)",
};

const FIELD: React.CSSProperties = {
  height: "30px",
  borderRadius: "var(--ac-radius-sm)",
  border: "1px solid var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink)",
  fontSize: "var(--ac-text-sm)",
  padding: "0 8px",
};

/** Staff as picker options. A searchable picker, not a <select>: the staff list is long. */
const picks = (people: Array<{ id: string; label: string }>) =>
  people.map((person) => ({ value: person.id, label: person.label }));

function Result({ result }: { result: WorkActionResult | null }) {
  if (!result) return null;
  return (
    <span
      role="status"
      style={{
        fontSize: "var(--ac-text-xs)",
        fontWeight: 600,
        color: result.ok ? "var(--ac-ok)" : "var(--ac-danger)",
      }}
    >
      {result.ok ? result.message : result.error}
    </span>
  );
}

/** One place that builds a FormData and keeps the last answer. */
function useAction() {
  const [result, setResult] = useState<WorkActionResult | null>(null);
  const [pending, startTransition] = useTransition();

  function run(
    action: (form: FormData) => Promise<WorkActionResult>,
    entries: Record<string, string>,
  ) {
    const form = new FormData();
    for (const [key, value] of Object.entries(entries)) form.append(key, value);
    startTransition(async () => setResult(await action(form)));
  }

  return { result, setResult, pending, startTransition, run };
}

/**
 * The per-row controls: one tap to an outcome, an undo while the window is
 * open, a hand raised, a hand-over, notes.
 *
 * `undoable` is decided on the server from `completedAt`, not held in state
 * here. A countdown in the client would disagree with the server the moment
 * the tab was backgrounded, and the server is the one that refuses.
 */
export function WorkRowActions({
  id,
  status,
  needsHelp,
  undoable,
  notes,
  assignees,
  comments = null,
  commentCount = 0,
}: {
  id: string;
  status: string;
  needsHelp: boolean;
  undoable: boolean;
  notes: string | null;
  assignees: Array<{ id: string; label: string }>;
  /**
   * The item's comments, drawn on the server (times in the console's zone), or
   * null when there is nowhere to keep them yet — then no control is offered.
   */
  comments?: ReactNode | null;
  commentCount?: number;
}) {
  const { result, setResult, pending, startTransition, run } = useAction();
  const router = useRouter();
  const [panel, setPanel] = useState<"none" | "notes" | "help" | "comments">("none");
  const [draft, setDraft] = useState(notes ?? "");
  const [question, setQuestion] = useState("");
  const [comment, setComment] = useState("");
  const [proof, setProof] = useState<File | null>(null);
  // Bumped to remount the file input, which is the only way to empty one.
  const [proofInput, setProofInput] = useState(0);

  /**
   * Posted to a route, not a server action: proof is usually a phone photo and
   * a server action refuses a body over 1 MB. No `<form>` either — the bulk
   * form already wraps this row, and forms cannot nest.
   */
  function postComment() {
    const data = new FormData();
    data.append("workItemId", id);
    data.append("body", comment);
    if (proof) data.append("file", proof);
    startTransition(async () => {
      let answer: WorkActionResult;
      try {
        const response = await fetch("/admin/api/work/comments/", { method: "POST", body: data });
        const json = (await response.json().catch(() => null)) as { ok?: boolean; message?: string; error?: string } | null;
        answer =
          response.ok && json?.ok
            ? { ok: true, message: json.message ?? "Saved." }
            : { ok: false, error: json?.error ?? "The comment could not be saved." };
      } catch {
        answer = { ok: false, error: "The comment could not be sent. Check the connection and try again." };
      }
      setResult(answer);
      if (answer.ok) {
        setComment("");
        setProof(null);
        setProofInput((key) => key + 1);
        router.refresh();
      }
    });
  }

  const closed = status !== "open";

  return (
    <span style={{ display: "inline-flex", flexWrap: "wrap", alignItems: "center", gap: "6px" }}>
      {!closed &&
        WORK_OUTCOMES.map((outcome) => (
          <button
            key={outcome.value}
            type="button"
            style={CONTROL}
            disabled={pending}
            onClick={() => run(setOutcomeAction, { id, outcome: outcome.value })}
          >
            {outcome.label}
          </button>
        ))}

      {closed && undoable && (
        <button
          type="button"
          style={{ ...CONTROL, borderColor: "var(--ac-orange-500)", color: "var(--ac-warn)" }}
          disabled={pending}
          onClick={() => run(undoOutcomeAction, { id })}
          title="Two minutes from when it was recorded, then it is final"
        >
          Undo
        </button>
      )}

      {!closed && !needsHelp && (
        <button type="button" style={CONTROL} disabled={pending} onClick={() => setPanel(panel === "help" ? "none" : "help")}>
          Need help
        </button>
      )}

      {!closed && assignees.length > 0 && (
        <SearchSelect
          label="Hand this to"
          disabled={pending}
          className="w-full"
          style={CONTROL}
          menuClassName={AC_MENU}
          options={picks(assignees)}
          placeholder="Hand to…"
          searchPlaceholder={`Search ${assignees.length} people by name`}
          onChange={(assigneeId) => {
            if (!assigneeId) return;
            run(handOverWorkAction, { id, assigneeId });
          }}
        />
      )}

      <button type="button" style={CONTROL} disabled={pending} onClick={() => setPanel(panel === "notes" ? "none" : "notes")}>
        Notes
      </button>

      {panel === "notes" && (
        <span style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
          <textarea
            aria-label="Notes"
            rows={2}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            style={{ ...FIELD, height: "auto", minWidth: "14rem" }}
          />
          <button type="button" style={CONTROL} disabled={pending} onClick={() => run(setNotesAction, { id, notes: draft })}>
            Save
          </button>
        </span>
      )}

      {comments !== null && (
        <button
          type="button"
          style={CONTROL}
          disabled={pending}
          aria-expanded={panel === "comments"}
          onClick={() => setPanel(panel === "comments" ? "none" : "comments")}
        >
          {commentCount > 0 ? `Comments (${commentCount})` : "Comment or proof"}
        </button>
      )}

      {panel === "comments" && comments !== null && (
        <span style={{ display: "grid", gap: "6px", width: "100%", maxWidth: "28rem" }}>
          {comments}
          <textarea
            aria-label="Comment"
            rows={2}
            value={comment}
            maxLength={2000}
            placeholder="What happened? Proof is optional."
            onChange={(event) => setComment(event.target.value)}
            style={{ ...FIELD, height: "auto", minWidth: "14rem" }}
          />
          <label style={{ display: "grid", gap: "2px", fontSize: "var(--ac-text-xs)", fontWeight: 600, color: "var(--ac-ink-2)" }}>
            Proof (photo or PDF, up to 10 MB)
            <input
              key={proofInput}
              type="file"
              accept="image/jpeg,image/png,image/webp,application/pdf"
              onChange={(event) => setProof(event.target.files?.[0] ?? null)}
              style={{ fontSize: "var(--ac-text-xs)" }}
            />
          </label>
          <span>
            <button
              type="button"
              style={CONTROL}
              disabled={pending || (!comment.trim() && !proof)}
              onClick={postComment}
            >
              {pending ? "Posting…" : "Post"}
            </button>
          </span>
        </span>
      )}

      {panel === "help" && (
        <span style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
          <input
            aria-label="What is the problem?"
            value={question}
            placeholder="What are you stuck on?"
            onChange={(event) => setQuestion(event.target.value)}
            style={{ ...FIELD, minWidth: "14rem" }}
          />
          <button type="button" style={CONTROL} disabled={pending} onClick={() => run(needHelpAction, { id, question })}>
            Raise
          </button>
        </span>
      )}

      <Result result={result} />
    </span>
  );
}

/**
 * Bulk outcomes.
 *
 * A plain `<form>` wrapping the table, with a checkbox per row named `ids`.
 * No selection provider and no client-side list of ticked ids: the browser
 * already tracks which boxes are checked, and `FormData` already collects
 * them. The message it reports is the count the DATABASE changed, which is the
 * one thing an operator needs and the one thing a client-side tally cannot
 * know.
 */
export function BulkOutcomeForm({ children }: { children: ReactNode }) {
  const { result, setResult, pending, startTransition } = useAction();

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        startTransition(async () => setResult(await bulkOutcomeAction(form)));
      }}
    >
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: "8px",
          padding: "10px 12px",
          borderBottom: "1px solid var(--ac-line)",
          background: "var(--ac-surface-2)",
        }}
      >
        <span style={{ fontSize: "var(--ac-text-sm)", fontWeight: 600, color: "var(--ac-ink-2)" }}>
          Tick rows, then:
        </span>
        {WORK_OUTCOMES.map((outcome) => (
          <button key={outcome.value} type="submit" name="outcome" value={outcome.value} style={CONTROL} disabled={pending}>
            {outcome.label}
          </button>
        ))}
        <Result result={result} />
      </div>
      {children}
    </form>
  );
}

/** The checkbox in each row. Only meaningful inside `BulkOutcomeForm`. */
export function BulkCheckbox({ id, label }: { id: string; label: string }) {
  return (
    <input
      type="checkbox"
      name="ids"
      value={id}
      aria-label={`Select ${label}`}
      style={{ width: "16px", height: "16px", accentColor: "var(--ac-navy-500)" }}
    />
  );
}

/** Raising work. Nothing else in the console creates WorkItem rows yet. */
export function AddWorkForm({ assignees }: { assignees: Array<{ id: string; label: string }> }) {
  const { result, setResult, pending, startTransition } = useAction();
  const [open, setOpen] = useState(false);
  // Held here because `form.reset()` cannot clear the picker's hidden input.
  const [assigneeId, setAssigneeId] = useState("");

  if (!open) {
    return (
      <div style={{ display: "flex", alignItems: "center", gap: "10px", marginBottom: "16px" }}>
        <button type="button" style={PRIMARY} onClick={() => setOpen(true)}>
          Add work
        </button>
        <Result result={result} />
      </div>
    );
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        const element = event.currentTarget;
        const form = new FormData(element);
        startTransition(async () => {
          const next = await createWorkItemAction(form);
          setResult(next);
          // Cleared only on success, so a refused submission keeps what was
          // typed instead of making the operator type it again.
          if (next.ok) {
            element.reset();
            setAssigneeId("");
          }
        });
      }}
      style={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "flex-end",
        gap: "8px",
        marginBottom: "16px",
        padding: "12px",
        borderRadius: "var(--ac-radius)",
        border: "1px solid var(--ac-line)",
        background: "var(--ac-surface)",
      }}
    >
      <label style={{ display: "grid", gap: "4px" }}>
        <span className="ac-section">What</span>
        <input name="title" required placeholder="Call Priya about Friday" style={{ ...FIELD, minWidth: "16rem" }} />
      </label>

      <label style={{ display: "grid", gap: "4px" }}>
        <span className="ac-section">Kind</span>
        <select name="type" defaultValue="call" style={FIELD}>
          {WORK_TYPES.map((type) => (
            <option key={type.value} value={type.value}>
              {type.label}
            </option>
          ))}
        </select>
      </label>

      <label style={{ display: "grid", gap: "4px" }}>
        <span className="ac-section">Due</span>
        {/* Native picker. A date library here would be three hundred kilobytes
            to reproduce what the browser already does, in every locale. */}
        <input type="datetime-local" name="dueAt" style={FIELD} />
      </label>

      <label style={{ display: "grid", gap: "4px" }}>
        <span className="ac-section">Priority</span>
        <select name="priority" defaultValue="2" style={FIELD}>
          {PRIORITIES.map((priority) => (
            <option key={priority.value} value={priority.value}>
              {priority.label}
            </option>
          ))}
        </select>
      </label>

      {assignees.length > 0 && (
        <div style={{ display: "grid", gap: "4px" }}>
          <span className="ac-section">Who</span>
          <SearchSelect
            name="assigneeId"
            label="Who"
            value={assigneeId}
            onChange={setAssigneeId}
            className="w-full"
            style={FIELD}
            menuClassName={AC_MENU}
            options={[{ value: "", label: "Me", pinned: true }, ...picks(assignees)]}
            placeholder="Me"
            searchPlaceholder={`Search ${assignees.length} people by name`}
          />
        </div>
      )}

      <button type="submit" style={PRIMARY} disabled={pending}>
        Add
      </button>
      <button type="button" style={{ ...CONTROL, height: "30px" }} onClick={() => setOpen(false)}>
        Cancel
      </button>
      <Result result={result} />
    </form>
  );
}

/**
 * Answering a problem: reply, take, assign, close.
 *
 * All four go through one action. "Close" submits with no assignee and the
 * reply the lead typed — the action refuses an empty close, because a problem
 * dismissed in silence tells the person who raised it nothing.
 */
export function ProblemAnswer({
  id,
  assignees,
}: {
  id: string;
  assignees: Array<{ id: string; label: string }>;
}) {
  const { result, pending, run } = useAction();
  const [reply, setReply] = useState("");

  return (
    <span style={{ display: "inline-flex", flexWrap: "wrap", alignItems: "center", gap: "6px" }}>
      <input
        aria-label="Your answer"
        value={reply}
        placeholder="What should they do?"
        onChange={(event) => setReply(event.target.value)}
        style={{ ...FIELD, height: "26px", minWidth: "12rem" }}
      />
      <button type="button" style={CONTROL} disabled={pending} onClick={() => run(answerProblemAction, { id, reply })}>
        Reply
      </button>
      <button type="button" style={CONTROL} disabled={pending} onClick={() => run(answerProblemAction, { id, reply, take: "1" })}>
        Take
      </button>
      {assignees.length > 0 && (
        <SearchSelect
          label="Assign this problem to"
          disabled={pending}
          className="w-full"
          style={CONTROL}
          menuClassName={AC_MENU}
          options={picks(assignees)}
          placeholder="Assign to…"
          searchPlaceholder={`Search ${assignees.length} people by name`}
          onChange={(assigneeId) => {
            if (!assigneeId) return;
            run(answerProblemAction, { id, reply, assigneeId });
          }}
        />
      )}
      <Result result={result} />
    </span>
  );
}

/**
 * "Move all work to…" with its seven-day return date, and the reverse.
 *
 * The return date is stated on the button rather than buried in a tooltip,
 * because it is the difference between cover and a transfer and the person
 * clicking needs to know which one they are doing.
 */
export function CoverControls({
  people,
  dueBack,
  canReturnAll,
}: {
  people: Array<{ id: string; label: string; openLeads: number; openWork: number }>;
  dueBack: number;
  /** The early return sweeps every queue, so only someone who sees all records gets the button. */
  canReturnAll: boolean;
}) {
  const { result, setResult, pending, startTransition } = useAction();

  return (
    <div
      style={{
        display: "grid",
        gap: "12px",
        marginBottom: "20px",
        padding: "14px",
        borderRadius: "var(--ac-radius)",
        border: "1px solid var(--ac-line)",
        background: "var(--ac-surface)",
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          startTransition(async () => setResult(await moveAllWorkAction(form)));
        }}
        style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-end", gap: "8px" }}
      >
        {/* Not `required`: the pickers post hidden inputs, so the action's
            "Whose queue?" / "Choose a person." is what catches an empty one. */}
        <div style={{ display: "grid", gap: "4px" }}>
          <span className="ac-section">Move everything from</span>
          <SearchSelect
            name="fromStaffId"
            label="Move everything from"
            className="w-full"
            style={FIELD}
            menuClassName={AC_MENU}
            options={people.map((person) => ({
              value: person.id,
              label: person.label,
              hint: `${person.openLeads} leads, ${person.openWork} items`,
            }))}
            placeholder="Choose a person…"
            searchPlaceholder={`Search ${people.length} people by name`}
          />
        </div>

        <div style={{ display: "grid", gap: "4px" }}>
          <span className="ac-section">To</span>
          <SearchSelect
            name="toStaffId"
            label="To"
            className="w-full"
            style={FIELD}
            menuClassName={AC_MENU}
            options={picks(people)}
            placeholder="Choose a person…"
            searchPlaceholder={`Search ${people.length} people by name`}
          />
        </div>

        <button type="submit" style={PRIMARY} disabled={pending}>
          Cover for 7 days
        </button>
      </form>

      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "10px" }}>
        {canReturnAll && (
          <button
            type="button"
            style={{ ...CONTROL, height: "30px" }}
            disabled={pending}
            onClick={() => startTransition(async () => setResult(await returnDueWorkAction()))}
          >
            Return everything past its date
          </button>
        )}
        <span style={{ fontSize: "var(--ac-text-sm)", color: dueBack > 0 ? "var(--ac-warn)" : "var(--ac-ink-3)" }}>
          {dueBack > 0 ? `${dueBack} past their return date` : "Nothing is overdue for return"}
          {!canReturnAll && " · returned on schedule"}
        </span>
        <Result result={result} />
      </div>
    </div>
  );
}

/** Read in a click handler, never during render. */
const endOfToday = (): string => new Date(new Date().setHours(23, 59, 0, 0)).toISOString();

/**
 * Your own routing switches: whether new leads may be routed to you.
 *
 * `status` is drawn on the server (times in the console's zone); this only
 * holds the buttons. "On duty today" ends at 23:59 on the operator's own clock,
 * worked out in the click handler rather than during render.
 */
export function DutyControls({
  onDuty,
  hasWindow,
  paused,
  children,
}: {
  /** A duty window is set and still open. */
  onDuty: boolean;
  /** A duty window is set at all, open or ended. */
  hasWindow: boolean;
  paused: boolean;
  /** The current state, in words. */
  children: ReactNode;
}) {
  const { result, pending, run } = useAction();

  return (
    <div
      style={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: "8px",
        marginBottom: "16px",
        padding: "10px 12px",
        borderRadius: "var(--ac-radius)",
        border: "1px solid var(--ac-line)",
        background: "var(--ac-surface)",
      }}
    >
      <span style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)" }}>{children}</span>
      {onDuty ? (
        <button type="button" style={{ ...CONTROL, height: "30px" }} disabled={pending} onClick={() => run(setMyRoutingAction, { mode: "off" })}>
          Go off duty
        </button>
      ) : (
        <button
          type="button"
          style={{ ...CONTROL, height: "30px" }}
          disabled={pending}
          onClick={() => run(setMyRoutingAction, { mode: "on-today", until: endOfToday() })}
        >
          On duty today
        </button>
      )}
      {hasWindow && (
        <button type="button" style={{ ...CONTROL, height: "30px" }} disabled={pending} onClick={() => run(setMyRoutingAction, { mode: "always" })}>
          Always available
        </button>
      )}
      <button
        type="button"
        style={{ ...CONTROL, height: "30px" }}
        disabled={pending}
        onClick={() => run(setMyRoutingAction, { mode: paused ? "resume" : "pause" })}
      >
        {paused ? "Resume my queue" : "Pause my queue"}
      </button>
      <Result result={result} />
    </div>
  );
}
