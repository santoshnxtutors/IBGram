/**
 * Closing something above a button while that button is being pressed moves the button away, and the
 * press is lost: the browser clicks what the finger was on at the start and at the end. So what closes
 * when a field is left waits here until the press is over.
 */

let pressed = false;
if (typeof window !== "undefined") {
  window.addEventListener("pointerdown", () => (pressed = true), true);
  for (const end of ["pointerup", "pointercancel"]) window.addEventListener(end, () => (pressed = false), true);
}

/** Runs once any press under way has become a click. Returns how to call it off. */
export function afterPress(run: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  // A touch sends its click in the same go as the blur, so even without a press it waits a turn.
  const soon = () => {
    stop();
    timer = setTimeout(run);
  };
  const stop = () => {
    window.removeEventListener("pointerup", soon);
    window.removeEventListener("pointercancel", soon);
  };
  if (pressed) {
    window.addEventListener("pointerup", soon);
    window.addEventListener("pointercancel", soon);
  } else soon();
  return () => {
    stop();
    clearTimeout(timer);
  };
}
