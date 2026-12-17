/**
 * The one rule for the classroom's bare-key shortcuts.
 *
 * Five panels listen for single keys, and each had its own copy of "not while
 * typing". None of them knew about the whiteboard, whose tools are single keys
 * too: pressing `A` for the arrow let in whoever was at the door, `S` opened
 * the screen-share picker, and `R` mid-stroke showed the class a poll's answers.
 */

/** Excalidraw's own tool keys. `m`, `c`, `n` and `w` are not among them, so those work everywhere. */
const BOARD_KEYS = new Set("vrdoalpxtefhkqisg1234567890");

/** Somebody types here, so the keys they press are the field's. */
export function isField(target: EventTarget | null): target is HTMLElement {
  return target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
}

/**
 * The key somebody pressed for the ROOM, lower-cased, or null when it was meant
 * for something else: a field they are typing in, the board they are drawing
 * on, a browser shortcut, or a panel that already answered it.
 *
 * Read from what is focused rather than from a flag, because a flag drifts out
 * of step with what is actually focused. A student's board is view-only and
 * takes no tool keys, so it keeps none from them.
 */
export function roomKey(event: KeyboardEvent): string | null {
  if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return null;
  const key = event.key.toLowerCase();
  const target = event.target;
  if (isField(target)) return null;
  if (!(target instanceof HTMLElement)) return key;
  // The board's own buttons too: a tool key pressed after the pen box or a page tab is meant for the board, never "admit".
  const drawing = ".excalidraw:not(.excalidraw--view-mode)";
  if (BOARD_KEYS.has(key) && (target.closest(drawing) || target.closest(".studio-board-frame")?.querySelector(drawing)))
    return null;
  return key;
}
