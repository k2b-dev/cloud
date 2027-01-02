/**
 * A note's look: a symbol (an emoji or a Tabler sign) and a cover (a colour, a gradient or an image of the notebook's
 * attachments) above its title. Shared by the server, which validates and stores it, and the browser, which draws it.
 *
 * Stored encoding of the symbol: `emoji:<one emoji>` or `ti:<Tabler name>`. A cover is a kind and a value: a palette
 * key for `color` and `gradient`, an attachment's public ID for `image`.
 */

export type NoteCoverKind = "color" | "gradient" | "image";
export type NoteCover = { kind: NoteCoverKind; value: string };
export type NoteLook = { icon: string | null; cover: NoteCover | null };
/** The note one level up, as the way there shows it: its public ID, its name and its symbol. */
export type NoteAbove = { id: string; title: string; icon: string | null };

export type NoteSymbol = { kind: "emoji"; emoji: string } | { kind: "sign"; name: string };

/** The longest stored symbol: an emoji sequence (a family with skin tones) stays far below it. */
export const NOTE_ICON_MAX_LENGTH = 64;

/** The covers of the picker's colours, in the mockup's order: the app's tone first, then gradients and one grey. */
export const COVER_SWATCHES: readonly NoteCover[] = [
  { kind: "gradient", value: "app" },
  { kind: "gradient", value: "sky" },
  { kind: "gradient", value: "green" },
  { kind: "gradient", value: "rose" },
  { kind: "color", value: "gray" },
  { kind: "gradient", value: "violet" },
  { kind: "gradient", value: "amber" },
  { kind: "gradient", value: "night" },
];

const ATTACHMENT_ID = /^[0-9A-Za-z]{6}$/;
const TABLER_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const PICTOGRAPHIC = /\p{Extended_Pictographic}|\p{Regional_Indicator}|⃣/u;

export const emojiIcon = (emoji: string) => `emoji:${emoji}`;
export const signIcon = (name: string) => `ti:${name}`;

/** Exactly one emoji as a person sees it: one grapheme that is a pictograph, a flag or a keycap. */
export const isSingleEmoji = (value: string): boolean => {
  if (!value || value.length > NOTE_ICON_MAX_LENGTH - 6 || !PICTOGRAPHIC.test(value)) return false;
  const segments = [...new Intl.Segmenter("en", { granularity: "grapheme" }).segment(value)];
  return segments.length === 1;
};

/** The symbol a stored value names, or none for a value of no known form. */
export const parseNoteIcon = (icon: string | null | undefined): NoteSymbol | null => {
  if (!icon) return null;
  if (icon.startsWith("emoji:")) {
    const emoji = icon.slice("emoji:".length);
    return emoji ? { kind: "emoji", emoji } : null;
  }
  if (icon.startsWith("ti:")) {
    const name = icon.slice("ti:".length);
    return TABLER_NAME.test(name) ? { kind: "sign", name } : null;
  }
  return null;
};

/** Whether a cover names a known colour or gradient, or has the form of an attachment's public ID. */
export const isNoteCover = (cover: NoteCover): boolean =>
  cover.kind === "image"
    ? ATTACHMENT_ID.test(cover.value)
    : COVER_SWATCHES.some((swatch) => swatch.kind === cover.kind && swatch.value === cover.value);

/** A cover read from its two columns: both set, or none. */
export const coverOf = (kind: string | null | undefined, value: string | null | undefined): NoteCover | null =>
  (kind === "color" || kind === "gradient" || kind === "image") && value ? { kind, value } : null;

/** The Tabler class of a note's row sign: its own sign, else the fallback (an emoji draws as text, not as a class). */
export const noteSignClass = (icon: string | null | undefined, fallback: string): string => {
  const symbol = parseNoteIcon(icon);
  return symbol?.kind === "sign" ? `ti ti-${symbol.name}` : fallback;
};

/** The note's emoji, when its symbol is one. */
export const noteEmoji = (icon: string | null | undefined): string | null => {
  const symbol = parseNoteIcon(icon);
  return symbol?.kind === "emoji" ? symbol.emoji : null;
};
