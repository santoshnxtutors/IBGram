"use client";

import { useSyncExternalStore } from "react";
import {
  Check,
  CheckCheck,
  CornerUpLeft,
  Download,
  FileText,
  Flag,
  ImagePlus,
  RotateCw,
  Trash2,
  Video,
} from "lucide-react";

import { clock, prettyBytes, quoteText, type ThreadMessage } from "./types";

const URL_RE = /(https?:\/\/[^\s<]+|www\.[^\s<]+)/gi;

const noSubscription = () => () => {};

/**
 * False while React hydrates server HTML, true from then on.
 *
 * A clock time or a day break is in the reader's own time zone, which the
 * server cannot know: rendered there it comes out in the server's zone, the
 * hydrating browser disagrees, and the page fails to hydrate. The dashboards
 * fetch their messages after mount and never meet this; the admin inbox draws
 * its transcript on the server, so times wait for the browser.
 */
export function useHydrated(): boolean {
  return useSyncExternalStore(noSubscription, () => true, () => false);
}

/**
 * Message text with links made clickable. Split by a single-capture regex puts
 * the matches at the odd indices — that, not a second `.test()`, is what marks
 * a link here (a /g regex carries `lastIndex` between calls and would lie).
 */
export function Linkified({ text, mine }: { text: string; mine: boolean }) {
  const parts = text.split(URL_RE);
  return (
    <>
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          <a
            key={i}
            href={part.startsWith("http") ? part : `https://${part}`}
            target="_blank"
            rel="noreferrer noopener"
            className={`underline underline-offset-2 ${mine ? "text-[var(--ac-ink-on-fill)]" : "text-[var(--ac-navy-500)]"}`}
          >
            {part}
          </a>
        ) : (
          <span key={i}>{part}</span>
        ),
      )}
    </>
  );
}

export type MessageBubbleProps = {
  message: ThreadMessage;
  /** True when this message follows one from the same sender a moment earlier. */
  grouped: boolean;
  /**
   * Who sent it, drawn above the body on an incoming message.
   *
   * Passed when the thread has more than two visible people in it, to staff,
   * and for an operations line in a tutoring chat: in a one-to-one chat the
   * name is already in the header and repeating it on every bubble is noise,
   * but in a support or team thread "who said this" is the whole question.
   */
  authorName?: string;
  onOpenImage: (url: string) => void;
  onReply?: (message: ThreadMessage) => void;
  onDelete?: (message: ThreadMessage) => void;
  onRetry?: (message: ThreadMessage) => void;
  /**
   * Opens the report dialog for somebody else's message. Omitted where there
   * is nobody to report to — a support thread is already a conversation with
   * operations — and for a read-only observer.
   */
  onReport?: (message: ThreadMessage) => void;
  onJumpTo: (id: string) => void;
  /** A sent photo onto the classroom board, under the photo. Only the Studio tutor's chat passes it. */
  onPutOnBoard?: (message: ThreadMessage) => void;
};

const ICON_BUTTON =
  "grid size-7 place-items-center rounded-full text-[var(--ac-ink-3)] hover:bg-[var(--ac-surface-2)]";

/**
 * One message: text, photo, file, voice note, a class card, or a system line.
 *
 * A `system` message is not somebody speaking — it is the thread narrating
 * itself ("Operations joined this conversation"). It gets a centred pill
 * rather than a bubble, because an ops join rendered as a left-aligned message
 * from an invisible sender is exactly the confusion the visible system line
 * exists to prevent. For the same reason it carries no Report action: there
 * is no person behind it to report.
 */
export function MessageBubble({
  message: m,
  grouped,
  authorName,
  onOpenImage,
  onReply,
  onDelete,
  onRetry,
  onReport,
  onJumpTo,
  onPutOnBoard,
}: MessageBubbleProps) {
  const mine = m.mine;
  const hydrated = useHydrated();

  if (m.kind === "system" && !m.deletedAt) {
    return (
      <div id={`msg-${m.id}`} className="my-3 flex justify-center">
        <span className="max-w-[90%] rounded-full bg-[var(--ac-surface-2)] px-3 py-1 text-center text-[length:var(--ac-text-micro)] font-semibold text-[var(--ac-ink-2)]">
          {m.body}
        </span>
      </div>
    );
  }

  // Navy is the house's one fill. The meta line on it is navy-50, not a
  // faded white: white at 70% on navy-500 drops below 4.5:1 at this size.
  const tone = mine
    ? "rounded-br-[2px] bg-[var(--ac-navy-500)] text-[var(--ac-ink-on-fill)]"
    : "rounded-bl-[2px] border border-[var(--ac-line)] bg-[var(--ac-surface)] text-[var(--ac-ink)]";
  const meta = mine ? "text-[var(--ac-navy-50)]" : "text-[var(--ac-ink-3)]";
  const inset = mine ? "bg-[var(--ac-navy-700)]" : "bg-[var(--ac-surface-2)]";

  if (m.deletedAt) {
    return (
      <div id={`msg-${m.id}`} className={`flex ${mine ? "justify-end" : "justify-start"} ${grouped ? "mt-0.5" : "mt-2"}`}>
        <div className="max-w-[85%] rounded-[var(--ac-radius)] border border-dashed border-[var(--ac-line-strong)] px-3 py-2 text-sm italic text-[var(--ac-ink-3)] sm:max-w-[72%]">
          This message was deleted
        </div>
      </div>
    );
  }

  const actions = (
    <div className="flex shrink-0 items-center gap-0.5 self-center opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100 max-sm:opacity-100">
      {m.failed && onRetry && (
        <button type="button" onClick={() => onRetry(m)} title="Try again" aria-label="Try again" className={ICON_BUTTON}>
          <RotateCw className="size-3.5" />
        </button>
      )}
      {onReply && !m.pending && !m.failed && (
        <button type="button" onClick={() => onReply(m)} title="Reply" aria-label="Reply" className={ICON_BUTTON}>
          <CornerUpLeft className="size-3.5" />
        </button>
      )}
      {mine && onDelete && (
        <button
          type="button"
          onClick={() => onDelete(m)}
          title="Delete"
          aria-label="Delete"
          className={`${ICON_BUTTON} hover:text-[var(--ac-danger)]`}
        >
          <Trash2 className="size-3.5" />
        </button>
      )}
      {!mine && onReport && (
        <button
          type="button"
          onClick={() => onReport(m)}
          title="Report this message"
          aria-label="Report this message"
          className={`${ICON_BUTTON} hover:text-[var(--ac-danger)]`}
        >
          <Flag className="size-3.5" />
        </button>
      )}
    </div>
  );

  return (
    <div id={`msg-${m.id}`} className={`group flex gap-1 ${mine ? "justify-end" : "justify-start"} ${grouped ? "mt-0.5" : "mt-2"}`}>
      {mine && actions}
      <div
        className={`max-w-[85%] rounded-[var(--ac-radius)] px-2.5 py-2 sm:max-w-[72%] ${tone} ${
          m.failed ? "opacity-60 ring-1 ring-[var(--ac-danger)]" : ""
        }`}
      >
        {!mine && authorName && !grouped && (
          <p className="px-1 text-[length:var(--ac-text-micro)] font-semibold text-[var(--ac-navy-500)]">{authorName}</p>
        )}

        {m.replyTo && (
          <button
            type="button"
            onClick={() => onJumpTo(m.replyTo!.id)}
            className={`mb-1.5 block w-full rounded-[var(--ac-radius-sm)] border-l-2 px-2 py-1 text-left text-xs ${inset} ${
              mine ? "border-[var(--ac-navy-50)]" : "border-[var(--ac-navy-500)]"
            }`}
          >
            <span className="block font-semibold">{m.replyTo.mine ? "You" : "Them"}</span>
            <span className="line-clamp-2 opacity-80">{quoteText(m.replyTo)}</span>
          </button>
        )}

        {m.kind === "image" && m.attachmentUrl && (
          <button type="button" onClick={() => onOpenImage(m.attachmentUrl!)} className="block">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={m.attachmentUrl}
              alt={m.attachmentName ?? "Photo"}
              className="max-h-72 w-full rounded-[var(--ac-radius-sm)] object-cover"
            />
          </button>
        )}
        {/* Not while it is still on its way: the server's copy is the one the board fetches.
            Its own surface and ink, not the bubble's inset: in the dark room the inset on
            your own bubble is a pale navy under white text. */}
        {m.kind === "image" && m.attachmentUrl && onPutOnBoard && !m.pending && !m.failed && (
          <button
            type="button"
            onClick={() => onPutOnBoard(m)}
            className="mt-1.5 flex min-h-11 w-full items-center justify-center gap-1.5 rounded-[var(--ac-radius-sm)] border border-[var(--ac-line-strong)] bg-[var(--ac-surface)] px-3 text-xs font-semibold text-[var(--ac-ink)]"
          >
            <ImagePlus className="size-4" aria-hidden />
            Put on the board
          </button>
        )}

        {m.kind === "audio" && m.attachmentUrl && (
          <audio controls preload="none" src={m.attachmentUrl} className="h-10 w-56 max-w-full sm:w-64" />
        )}

        {m.kind === "file" && m.attachmentUrl && (
          <a
            href={m.attachmentUrl}
            target="_blank"
            rel="noreferrer"
            download={m.attachmentName ?? undefined}
            className={`flex items-center gap-2.5 rounded-[var(--ac-radius-sm)] px-2 py-1.5 ${inset}`}
          >
            <FileText className="size-7 shrink-0 opacity-80" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-semibold">{m.attachmentName ?? "Attachment"}</span>
              <span className={`block text-[length:var(--ac-text-micro)] ${meta}`}>{prettyBytes(m.attachmentSize)}</span>
            </span>
            <Download className="size-4 shrink-0 opacity-70" />
          </a>
        )}

        {/**
          * A class card. The link tells us which kind.
          *
          * A path (`/studio/<id>/`) is an IB Gram classroom — everything
          * scheduled since the Studio shipped. An absolute URL is a Google
          * Meet link from before it, and those threads are still live, so the
          * card keeps rendering them rather than breaking a class somebody
          * already has in their calendar. New ones are never created.
          */}
        {m.kind === "meet" && m.meta?.link && (
          <div className={`rounded-[var(--ac-radius-sm)] px-2.5 py-2 ${inset}`}>
            <p className="flex items-center gap-2 text-sm font-semibold">
              <Video className="size-4" />
              {m.meta.link.startsWith("/")
                ? m.meta.subject
                  ? `${m.meta.subject} class`
                  : "IB Gram classroom"
                : "Google Meet class"}
            </p>
            {m.meta.startsAt && hydrated && (
              <p className={`mt-0.5 text-xs ${meta}`}>
                {new Date(m.meta.startsAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}
                {m.meta.minutes ? ` · ${m.meta.minutes} min` : ""}
              </p>
            )}
            <a
              href={m.meta.link}
              // An IB Gram classroom opens in this tab: it IS the product, and
              // a new tab orphans the chat the student came from. A Google Meet
              // link is somebody else's site and keeps the new tab.
              {...(m.meta.link.startsWith("/")
                ? {}
                : { target: "_blank", rel: "noopener noreferrer" })}
              className={`mt-2 inline-flex rounded-[var(--ac-radius-sm)] px-3 py-1.5 text-xs font-semibold ${
                mine
                  ? "bg-[var(--ac-surface)] text-[var(--ac-navy-500)]"
                  : "bg-[var(--ac-navy-500)] text-[var(--ac-ink-on-fill)]"
              }`}
            >
              {m.meta.link.startsWith("/") ? "Open the classroom" : "Join the class"}
            </a>
          </div>
        )}

        {m.body && (
          <p className="whitespace-pre-wrap break-words px-1 text-sm leading-relaxed">
            <Linkified text={m.body} mine={mine} />
          </p>
        )}

        <p className={`mt-0.5 flex items-center justify-end gap-1 px-1 text-[length:var(--ac-text-micro)] ${meta}`}>
          {m.failed ? "Not sent" : hydrated ? clock(m.createdAt) : null}
          {mine && !m.failed && (m.pending ? <Check className="size-3 opacity-50" /> : m.readAt ? <CheckCheck className="size-3" /> : <Check className="size-3" />)}
        </p>
      </div>
      {!mine && actions}
    </div>
  );
}
