import { scanMarkdownInfoBlock } from "@k2b/ui";
import type { DataColor } from "@k2b/ui/v2";

/**
 * The look of the boxes (callouts) of one kind in one notebook. The text of a note holds only the kind, as in
 * `> [!recipe]`; how its boxes look belongs to the notebook, so every note of it follows, also a locked one.
 */
export type CalloutLook = {
  /** The word in one spelling: small, composed letters. It identifies the look in its notebook. */
  kind: string;
  /** The word as it was written when the look was first saved. */
  word: string;
  /** A Tabler sign name without `ti-`. */
  icon: string;
  /** A name of Cloud's palette, or a colour code `#rrggbb` in small letters: what a person chose, never a calculated one. */
  color: string;
  /** The second colour and the direction of a gradient; either both or neither. */
  colorTo: string | null;
  /** Degrees as in CSS: 0 points up, 90 to the right. */
  angle: number | null;
  /** Whether a box without a title shows its word. */
  showName: boolean;
};

/** The fields of a look that a change may name; an absent one stays. */
export type CalloutLookChange = Partial<Omit<CalloutLook, "kind" | "word">>;

export const CALLOUT_LOOK_LIMIT = 100;

/**
 * The word of a box, or null for a text that makes no box. The grammar of the boxes decides: a word is one that
 * `> [!word]` reads as a whole. Spaces at the edges do not count.
 */
export const calloutWord = (given: string): string | null => {
  const word = given.normalize("NFC").trim();
  return scanMarkdownInfoBlock(`> [!${word}]`)?.word === word ? word : null;
};

/** Upper and lower case make no difference, as where a box is drawn. */
export const calloutKind = (word: string): string => word.normalize("NFC").toLowerCase();

type Default = { icon: string; color: DataColor; showName: boolean };

/** What `@k2b/ui` draws for each word without a saved look (callout-looks.test.ts compares them). */
const DEFAULTS: ReadonlyMap<string, Default> = new Map<string, Default>([
  ["note", { icon: "note", color: "zinc", showName: false }],
  ["info", { icon: "info-circle", color: "blue", showName: false }],
  ["success", { icon: "circle-check", color: "emerald", showName: false }],
  ["warning", { icon: "alert-triangle", color: "amber", showName: false }],
  ["danger", { icon: "alert-octagon", color: "red", showName: false }],
  ["tip", { icon: "bulb", color: "emerald", showName: true }],
  ["important", { icon: "message-exclamation", color: "violet", showName: true }],
  ["caution", { icon: "alert-octagon", color: "red", showName: true }],
]);
const OTHER: Default = { icon: "bookmark", color: "zinc", showName: true };

/** The look of a kind that the notebook has not changed. */
export const defaultCalloutLook = (word: string): CalloutLook => {
  const kind = calloutKind(word);
  return { kind, word, ...(DEFAULTS.get(kind) ?? OTHER), colorTo: null, angle: null };
};

/** Whether two looks of one kind show the same. */
export const sameCalloutLook = (a: CalloutLook, b: CalloutLook): boolean =>
  a.icon === b.icon && a.color === b.color && a.colorTo === b.colorTo && a.angle === b.angle && a.showName === b.showName;
