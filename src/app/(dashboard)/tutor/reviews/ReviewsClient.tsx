"use client";

import { useState, useTransition } from "react";
import { Flag, MessageSquareReply, Send } from "lucide-react";

import { ReviewShare } from "@/components/dashboard/ReviewShare";
import {
  EmptyInvite,
  InlineError,
  MetricRail,
  Panel,
  Rating,
  Section,
  Spine,
  StatusDot,
  tutorButton,
  type Metric,
} from "@/components/tutor";

import { disputeReview, replyToMyReview, requestReviewForClass } from "../_lib/t5-actions";

type Row = {
  id: string;
  authorName: string;
  authorRole: string | null;
  location: string | null;
  rating: number;
  quote: string;
  status: string;
  rejectionReason: string | null;
  replyBody: string | null;
  createdAt: string;
};

type Askable = { id: string; subject: string; studentName: string; scheduledAt: string };

const FILTERS = [
  { key: "all", label: "All" },
  { key: "published", label: "Published" },
  { key: "pending", label: "Pending" },
] as const;

const day = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });

export function ReviewsClient({
  slug,
  displayName,
  rows,
  askable,
}: {
  slug: string;
  displayName: string;
  rows: Row[];
  askable: Askable[];
}) {
  const [filter, setFilter] = useState<(typeof FILTERS)[number]["key"]>("all");
  const [open, setOpen] = useState<{ id: string; mode: "reply" | "dispute" } | null>(null);
  const [text, setText] = useState("");
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();

  const published = rows.filter((row) => row.status === "published");
  const pendingRows = rows.filter((row) => row.status === "review" || row.status === "draft");

  // Not memoised: one pass over at most a hundred rows, and the React
  // Compiler refuses to preserve a useMemo it cannot prove — an unpreserved
  // memo is slower than no memo plus a lint error.
  const shown =
    filter === "all" ? rows : filter === "published" ? published : pendingRows;

  const average = published.length
    ? Math.round((published.reduce((sum, row) => sum + row.rating, 0) / published.length) * 10) / 10
    : null;

  const metrics: Metric[] = [
    { id: "rating", label: "Average rating", value: average ?? "—", hint: "out of 5, published only" },
    { id: "published", label: "Published", value: published.length, hint: "live on your profile" },
    {
      id: "pending",
      label: "Being checked",
      value: pendingRows.length,
      hint: pendingRows.length ? "our team is reading these" : "nothing waiting",
      tone: pendingRows.length ? "attention" : "default",
    },
    { id: "replied", label: "You replied to", value: rows.filter((row) => row.replyBody).length },
  ];

  const submit = () => {
    if (!open) return;
    setResult(null);
    const { id, mode } = open;
    start(async () => {
      const form = new FormData();
      form.set("reviewId", id);
      if (mode === "reply") form.set("body", text);
      else form.set("reason", text);
      const answer = mode === "reply" ? await replyToMyReview(form) : await disputeReview(form);
      setResult(answer.ok ? { ok: true, text: answer.message } : { ok: false, text: answer.error });
      if (answer.ok) {
        setOpen(null);
        setText("");
      }
    });
  };

  const ask = (sessionId: string) => {
    setResult(null);
    start(async () => {
      const form = new FormData();
      form.set("sessionId", sessionId);
      const answer = await requestReviewForClass(form);
      setResult(answer.ok ? { ok: true, text: answer.message } : { ok: false, text: answer.error });
    });
  };

  return (
    <div className="flex flex-col gap-7">
      <MetricRail metrics={metrics} />

      <Section label="Collect reviews">
        <ReviewShare slug={slug} displayName={displayName} />
      </Section>

      {result && !result.ok && <InlineError>{result.text}</InlineError>}
      {result?.ok && (
        <p role="status" className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ok)" }}>
          {result.text}
        </p>
      )}

      <Section label={`Ask for a review · ${askable.length} classes`}>
        {askable.length === 0 ? (
          <EmptyInvite title="Nothing to ask about right now">
            Every completed class either has a review already or has an invitation outstanding. Finish another class and
            it appears here.
          </EmptyInvite>
        ) : (
          <Panel>
            <ul>
              {askable.map((item, index) => (
                <li
                  key={item.id}
                  className={`flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 ${index > 0 ? "border-t" : ""}`}
                  style={index > 0 ? { borderColor: "var(--ac-line)" } : undefined}
                >
                  <span className="min-w-0 flex-1 basis-[55%]">
                    <span className="block truncate font-semibold" style={{ color: "var(--ac-ink)" }}>
                      {item.studentName}
                    </span>
                    <span className="block text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                      {item.subject} · {day(item.scheduledAt)}
                    </span>
                  </span>
                  <button type="button" disabled={pending} onClick={() => ask(item.id)} {...tutorButton("primary")}>
                    <Send className="size-4" /> Ask for a review
                  </button>
                </li>
              ))}
            </ul>
          </Panel>
        )}
        <p className="mt-2 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
          Asking records an invitation. It does not email the family on the spot — invitations go out on the platform&rsquo;s
          guarded mail run, so nobody can be nagged by a fast finger here.
        </p>
      </Section>

      <Section
        label={`Everything collected · ${rows.length}`}
        action={
          <div
            role="radiogroup"
            aria-label="Filter reviews"
            className="inline-flex overflow-hidden rounded-[var(--ac-radius-sm)] border"
            style={{ borderColor: "var(--ac-line-strong)" }}
          >
            {FILTERS.map((item) => (
              <button
                key={item.key}
                type="button"
                role="radio"
                aria-checked={filter === item.key}
                onClick={() => setFilter(item.key)}
                className="min-h-9 px-3 text-[length:var(--ac-text-sm)] font-semibold"
                style={
                  filter === item.key
                    ? { background: "var(--ac-navy-500)", color: "var(--ac-ink-on-fill)" }
                    : { background: "var(--ac-surface)", color: "var(--ac-ink-2)" }
                }
              >
                {item.label}
              </button>
            ))}
          </div>
        }
      >
        {shown.length === 0 ? (
          <EmptyInvite title={filter === "all" ? "No reviews yet" : "Nothing in this filter"}>
            {filter === "all"
              ? "Send your review link after a session that went well. Two lines from a happy student is all it takes."
              : "Switch the filter above to see your other reviews."}
          </EmptyInvite>
        ) : (
          <Panel>
            <ul>
              {shown.map((row, index) => (
                <li key={row.id} className={index > 0 ? "border-t" : ""} style={index > 0 ? { borderColor: "var(--ac-line)" } : undefined}>
                  <Spine state={row.status === "published" ? "done" : row.rejectionReason ? "danger" : "attention"}>
                    <div className="px-4 py-3.5">
                      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1.5">
                        <span className="min-w-0">
                          <span className="block truncate font-semibold" style={{ color: "var(--ac-ink)" }}>
                            {row.authorName}
                          </span>
                          <span className="block truncate text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                            {[row.authorRole, row.location].filter(Boolean).join(" · ") || "Student"} · {day(row.createdAt)}
                          </span>
                        </span>
                        <span className="flex shrink-0 items-center gap-3 text-[length:var(--ac-text-xs)]">
                          <Rating value={row.rating} />
                          <StatusDot
                            tone={row.status === "published" ? "ok" : row.rejectionReason ? "danger" : "warn"}
                            label={row.status === "review" ? "being checked" : row.status}
                          />
                        </span>
                      </div>

                      <p className="mt-2" style={{ color: "var(--ac-ink-2)" }}>
                        {row.quote}
                      </p>

                      {row.rejectionReason && (
                        <p className="mt-2 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-danger)" }}>
                          Not published: {row.rejectionReason}
                        </p>
                      )}

                      {row.replyBody ? (
                        <p
                          className="mt-3 border-l-2 pl-3 text-[length:var(--ac-text-sm)]"
                          style={{ borderColor: "var(--ac-line-strong)", color: "var(--ac-ink-2)" }}
                        >
                          <span className="font-semibold">Your reply: </span>
                          {row.replyBody}
                        </p>
                      ) : (
                        <div className="mt-3 flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setOpen(open?.id === row.id && open.mode === "reply" ? null : { id: row.id, mode: "reply" });
                              setText("");
                            }}
                            {...tutorButton("ghost")}
                          >
                            <MessageSquareReply className="size-4" /> Reply
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setOpen(open?.id === row.id && open.mode === "dispute" ? null : { id: row.id, mode: "dispute" });
                              setText("");
                            }}
                            {...tutorButton("ghost")}
                          >
                            <Flag className="size-4" /> This is not fair
                          </button>
                        </div>
                      )}

                      {open?.id === row.id && (
                        <div className="mt-3">
                          <label htmlFor={`review-${row.id}`} className="ac-section block">
                            {open.mode === "reply" ? "Your reply" : "What is wrong with it"}
                          </label>
                          <textarea
                            id={`review-${row.id}`}
                            rows={3}
                            value={text}
                            disabled={pending}
                            onChange={(event) => setText(event.target.value)}
                            placeholder={
                              open.mode === "reply"
                                ? "Thank you — glad the past-paper work helped."
                                : "This review names a class I never taught, and the student id does not match anyone on my roster."
                            }
                            className="mt-1 w-full rounded-[var(--ac-radius-sm)] border px-3 py-2"
                            style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink)" }}
                          />
                          <div className="mt-2 flex flex-wrap items-center gap-3">
                            <button type="button" disabled={pending} onClick={submit} {...tutorButton("primary")}>
                              {pending ? "Saving…" : open.mode === "reply" ? "Post reply" : "Raise with operations"}
                            </button>
                            <span className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                              {open.mode === "reply"
                                ? "A reply cannot be edited here afterwards — operations can change it if you need."
                                : "This opens a thread with operations in your messages, with the review attached."}
                            </span>
                          </div>
                        </div>
                      )}
                    </div>
                  </Spine>
                </li>
              ))}
            </ul>
          </Panel>
        )}
      </Section>
    </div>
  );
}
