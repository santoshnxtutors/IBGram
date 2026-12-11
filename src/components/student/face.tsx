"use client";

/**
 * A face: the photo when it loads, the initials when it does not.
 *
 * A tutor's photo URL can outlive its file — a deleted upload, a Google
 * profile photo that refuses a hotlink — and the browser then draws its
 * broken-image glyph inside the circle. `onError` swaps in the initials, and
 * the ref catches a photo that failed before hydration attached the handler.
 * `no-referrer` for the same reason `PersonAvatar` sends it: Google-hosted
 * photos refuse requests that carry one.
 */
import { useCallback, useState } from "react";

export function Face({
  photoUrl,
  initials,
  size,
  onDark = false,
}: {
  photoUrl?: string | null;
  initials: string;
  size: number;
  onDark?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  const check = useCallback((node: HTMLImageElement | null) => {
    if (node && node.complete && node.naturalWidth === 0) setFailed(true);
  }, []);
  const box = { width: size, height: size };

  if (photoUrl && !failed) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        ref={check}
        src={photoUrl}
        alt=""
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className="shrink-0 rounded-full object-cover"
        style={box}
      />
    );
  }

  return (
    <span
      aria-hidden
      className="grid shrink-0 place-items-center rounded-full font-bold"
      style={{
        ...box,
        fontSize: size >= 44 ? 16 : 13,
        background: onDark ? "rgba(255, 255, 255, 0.14)" : "var(--ac-surface-2)",
        color: onDark ? "var(--st-hero-ink)" : "var(--ac-navy-700)",
      }}
    >
      {initials || "?"}
    </span>
  );
}
