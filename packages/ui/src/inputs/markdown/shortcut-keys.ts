const isMac = (): boolean => typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform);

export type EditorShortcut = "bold" | "italic" | "code" | "link" | "h1" | "h2" | "h3" | "ordered" | "bullet";

/** Keyed by `event.key.toLowerCase()`. A `Map` (not an object literal) so a
 *  key that collides with an `Object.prototype` member — `constructor`,
 *  `__proto__`, `valueOf`, … — resolves to "no shortcut" instead of picking
 *  up an inherited value and throwing inside the keydown handler. */
const INLINE_KEYS = new Map<string, EditorShortcut>([
  ["b", "bold"],
  ["i", "italic"],
  ["e", "code"],
  ["k", "link"],
]);

/** Keyed by `event.code` (layout-independent physical key), so Shift+1 maps
 *  to H1 on QWERTY, AZERTY and German layouts alike. Same `Map` rationale. */
const BLOCK_KEYS = new Map<string, EditorShortcut>([
  ["Digit1", "h1"],
  ["Digit2", "h2"],
  ["Digit3", "h3"],
  ["Digit7", "ordered"],
  ["Digit8", "bullet"],
]);

/**
 * The formatting that this key press asks the Markdown editor for. The keys stand apart from what they do, so a field
 * whose editor still loads knows them too and keeps the browser from using them, such as Ctrl+K for its address bar.
 */
export const editorShortcut = (event: KeyboardEvent): EditorShortcut | undefined => {
  if (event.isComposing || event.altKey) return undefined;
  if (!(isMac() ? event.metaKey : event.ctrlKey)) return undefined;
  return event.shiftKey ? BLOCK_KEYS.get(event.code) : INLINE_KEYS.get(event.key.toLowerCase());
};
