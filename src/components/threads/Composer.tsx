"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2, Lock, Mic, Paperclip, Send, Smile, Square, X } from "lucide-react";

import { tutorButton } from "@/components/tutor";
import { SEND_REFUSAL_MESSAGES, type SendRefusal } from "@/lib/threads/types";

import { quoteText, type ThreadMessage } from "./types";

const EMOJI = "😀 😂 🙂 😍 🤩 🥳 👍 🙏 👏 💪 🔥 ✨ ✅ ❌ ⏰ 📚 📝 ✏️ 📎 📷 🎓 💡 ❤️ 🎉".split(" ");

const ROUND =
  "grid size-11 shrink-0 place-items-center rounded-full bg-[var(--ac-navy-500)] text-[var(--ac-ink-on-fill)] transition-colors hover:bg-[var(--ac-navy-700)] disabled:cursor-not-allowed disabled:opacity-55";
const TOOL = "grid size-9 shrink-0 place-items-center rounded-full transition-colors hover:bg-[var(--ac-surface-2)]";

/**
 * The composer, replaced by a reason.
 *
 * `sendRefusal()` in the server contract returns *why* a viewer cannot post,
 * and this is where that pays off: an observer, a closed thread and a
 * broadcast each read differently, and a bar that greys out with no
 * explanation generates a support ticket every time. The reason strings are
 * the contract's own, so the UI cannot drift from the rule that produced them.
 */
export function ComposerDisabled({ refusal }: { refusal: SendRefusal | null }) {
  return (
    <div className="flex items-center gap-2 border-t border-[var(--ac-line)] bg-[var(--ac-surface-2)] p-4 text-sm text-[var(--ac-ink-2)]">
      <Lock className="size-4 shrink-0" />
      <span className="min-w-0">{refusal ? SEND_REFUSAL_MESSAGES[refusal] : "You cannot post in this conversation."}</span>
    </div>
  );
}

export type ComposerProps = {
  error: string | null;
  replyTo: ThreadMessage | null;
  onCancelReply: () => void;
  onText: (text: string) => Promise<void>;
  onFile: (file: File) => Promise<void>;
  onTyping: () => void;
  onDismissError: () => void;
};

/** Text box with emoji, attachments, voice notes and the reply preview. */
export function Composer({
  error,
  replyTo,
  onCancelReply,
  onText,
  onFile,
  onTyping,
  onDismissError,
}: ComposerProps) {
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [emoji, setEmoji] = useState(false);
  const [recorder, setRecorder] = useState<MediaRecorder | null>(null);
  const [seconds, setSeconds] = useState(0);
  /** Set when the recording is cancelled, so onstop throws the audio away. */
  const discardRef = useRef(false);
  const typingAtRef = useRef(0);
  const fileRef = useRef<HTMLInputElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);

  // Auto-grow the textarea up to ~5 lines, like every messenger does.
  useEffect(() => {
    const el = textRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  }, [draft]);

  // Focus the box when a reply is started, so you can type straight away.
  useEffect(() => {
    if (replyTo) textRef.current?.focus();
  }, [replyTo]);

  useEffect(() => {
    if (!recorder) return;
    const timer = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(timer);
  }, [recorder]);

  const send = async () => {
    const text = draft.trim();
    if (!text || busy) return;
    setBusy(true);
    setDraft("");
    await onText(text);
    setBusy(false);
  };

  const pick = async (files: FileList | File[] | null | undefined) => {
    const list = files ? Array.from(files) : [];
    if (list.length === 0) return;
    setBusy(true);
    for (const file of list) await onFile(file);
    setBusy(false);
  };

  const startRecording = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      // Chrome/Firefox give webm, Safari gives mp4 — ask for whichever is supported.
      const mime = MediaRecorder.isTypeSupported("audio/webm") ? "audio/webm" : "audio/mp4";
      const rec = new MediaRecorder(stream, { mimeType: mime });
      const chunks: BlobPart[] = [];
      rec.ondataavailable = (e) => e.data.size > 0 && chunks.push(e.data);
      rec.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        if (discardRef.current) return;
        const ext = mime === "audio/webm" ? "weba" : "m4a";
        const blob = new Blob(chunks, { type: mime });
        if (blob.size > 0) await pick([new File([blob], `voice-note-${Date.now()}.${ext}`, { type: mime })]);
      };
      discardRef.current = false;
      rec.start();
      setSeconds(0);
      setRecorder(rec);
    } catch {
      alert("Microphone access was blocked, so a voice note cannot be recorded.");
    }
  };

  const stopRecording = (keep: boolean) => {
    if (!recorder) return;
    discardRef.current = !keep;
    recorder.stop();
    setRecorder(null);
  };

  return (
    <div className="border-t border-[var(--ac-line)] p-2.5">
      {error && (
        <p
          role="alert"
          className="mb-2 flex items-center justify-between gap-2 rounded-[var(--ac-radius-sm)] border border-[var(--ac-danger)] bg-[var(--ac-danger-50)] px-3 py-1.5 text-xs font-semibold text-[var(--ac-danger)]"
        >
          <span className="min-w-0">{error}</span>
          <button type="button" onClick={onDismissError} aria-label="Dismiss" className="shrink-0">
            <X className="size-3.5" />
          </button>
        </p>
      )}

      {replyTo && (
        <div className="mb-2 flex items-start gap-2 rounded-[var(--ac-radius-sm)] border-l-2 border-[var(--ac-navy-500)] bg-[var(--ac-surface-2)] px-3 py-2">
          <div className="min-w-0 flex-1 text-xs">
            <p className="font-semibold text-[var(--ac-navy-500)]">Replying to {replyTo.mine ? "yourself" : "them"}</p>
            <p className="line-clamp-2 text-[var(--ac-ink-2)]">
              {quoteText({ id: replyTo.id, body: replyTo.body, kind: replyTo.kind, mine: replyTo.mine, deletedAt: replyTo.deletedAt })}
            </p>
          </div>
          <button type="button" onClick={onCancelReply} aria-label="Cancel reply" className="shrink-0 text-[var(--ac-ink-3)]">
            <X className="size-4" />
          </button>
        </div>
      )}

      {emoji && (
        <div className="mb-2 flex flex-wrap gap-1 rounded-[var(--ac-radius)] border border-[var(--ac-line)] bg-[var(--ac-surface)] p-2">
          {EMOJI.map((e) => (
            <button
              key={e}
              type="button"
              className="rounded-[var(--ac-radius-sm)] px-1.5 py-1 text-lg hover:bg-[var(--ac-surface-2)]"
              onClick={() => {
                setDraft((d) => d + e);
                textRef.current?.focus();
              }}
            >
              {e}
            </button>
          ))}
        </div>
      )}

      {recorder ? (
        <div className="flex items-center gap-3 rounded-[var(--ac-radius)] border border-[var(--ac-line-strong)] bg-[var(--ac-surface)] px-3 py-2.5">
          <span className="size-2.5 shrink-0 animate-pulse rounded-full bg-[var(--ac-danger)]" />
          <span className="min-w-0 flex-1 text-sm font-semibold tabular-nums text-[var(--ac-ink)]">
            Recording… {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
          </span>
          <button type="button" {...tutorButton("ghost", "shrink-0")} onClick={() => stopRecording(false)}>
            Cancel
          </button>
          <button type="button" {...tutorButton("primary", "shrink-0")} onClick={() => stopRecording(true)}>
            <Square className="size-3.5" /> Send
          </button>
        </div>
      ) : (
        <div className="flex items-end gap-2">
          {/* One pill holds the actions and the box, so the composer reads as a single control. */}
          <div className="flex min-w-0 flex-1 items-end gap-1 rounded-[1.4rem] border border-[var(--ac-line-strong)] bg-[var(--ac-surface)] px-1.5 py-1 transition-colors focus-within:border-[var(--ac-navy-500)]">
            <button
              type="button"
              onClick={() => setEmoji((v) => !v)}
              title="Emoji"
              aria-label="Emoji"
              aria-pressed={emoji}
              className={`${TOOL} ${emoji ? "text-[var(--ac-navy-500)]" : "text-[var(--ac-ink-3)]"}`}
            >
              <Smile className="size-5" />
            </button>
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              title="Attach files"
              aria-label="Attach files"
              className={`${TOOL} text-[var(--ac-ink-3)]`}
            >
              <Paperclip className="size-5" />
            </button>
            <input ref={fileRef} type="file" multiple className="hidden" onChange={(e) => { pick(e.target.files); e.target.value = ""; }} />

            <textarea
              ref={textRef}
              value={draft}
              onChange={(e) => {
                setDraft(e.target.value);
                // Tell the other side at most once every 3s, not once per keystroke.
                if (Date.now() - typingAtRef.current > 3000) {
                  typingAtRef.current = Date.now();
                  onTyping();
                }
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  send();
                }
              }}
              onPaste={(e) => {
                if (e.clipboardData.files.length > 0) {
                  e.preventDefault();
                  pick(e.clipboardData.files);
                }
              }}
              rows={1}
              placeholder="Write a message…"
              aria-label="Message"
              className="max-h-[120px] min-h-[36px] min-w-0 flex-1 resize-none bg-transparent px-1 py-2 text-sm text-[var(--ac-ink)] outline-none placeholder:text-[var(--ac-ink-3)]"
            />
          </div>

          {draft.trim() ? (
            <button type="button" onClick={send} disabled={busy} className={ROUND} title="Send" aria-label="Send">
              {busy ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
            </button>
          ) : (
            <button
              type="button"
              onClick={startRecording}
              disabled={busy}
              className={ROUND}
              title="Record a voice note"
              aria-label="Record a voice note"
            >
              {busy ? <Loader2 className="size-4 animate-spin" /> : <Mic className="size-4" />}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
