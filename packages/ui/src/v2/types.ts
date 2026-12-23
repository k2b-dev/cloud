import type { LinkNavigateEvent } from "@k2b/ssr/nav";
import type { MenuEntry } from "./menu";

/**
 * Opens a link's page in place, beside the real link (`href`): the contract of `@k2b/ssr/nav`'s `Link`, which the
 * primitive renders. A plain same-origin click (the main button, no modifier key, no other target) reaches it; the
 * link has then taken the click and cancelled a pending page swap, and the handler moves history with `push` or
 * `replaceWith`, or loads the page with `fallback`. A click with a modifier key, "open in new tab" and a click before
 * the page is live stay the browser's.
 */
export type OnNavigate = (event: LinkNavigateEvent) => void | Promise<void>;

/** The width of a column that can be dragged: its minimum and its default, in CSS px. */
export type Width = { min: number; default: number };

/**
 * The width of a pane or a table column: one that can be dragged (`Width`), or `{ fixed }`, one width in CSS px
 * without a grip, for a page to read rather than to arrange (a visitor page, a wall screen).
 */
export type ColumnWidth = Width | { fixed: number };

/**
 * The width of a pane: a column's, and with `narrow` a second default for a narrow split (below 1080 px of the split),
 * between its minimum and its default, until a grip moves the pane.
 */
export type PaneWidth = (Width & { narrow?: number; wide?: "table" }) | { fixed: number };

/** The width a column stands at: its default, or its fixed width. */
export const columnPx = (width: ColumnWidth): number => ("fixed" in width ? width.fixed : width.default);

/** A width with a grip: the column can be dragged. */
export const draggable = <W extends ColumnWidth | PaneWidth>(width: W | undefined): width is Exclude<W, { fixed: number }> =>
  width !== undefined && !("fixed" in width);

/**
 * An action as data. The primitive decides whether it becomes a button, an icon button or a text button, so the
 * same action looks the same in every place (concept, API style).
 */
export type Action = {
  label: string;
  /** A Tabler icon name without the `ti-` prefix, such as `plus`. */
  icon?: string;
  href?: string;
  /** With `href`: opens the page in place on a plain click (see `OnNavigate`). */
  onNavigate?: OnNavigate;
  onClick?: () => void;
  /** A quiet summary after the label where the place shows one, such as "Bank, Person, Portal". */
  meta?: string;
  /** The action leads further, to a page with more: a chevron to the right after the label. */
  forward?: boolean;
  /** The action cannot be taken now, such as while something it needs is missing: dimmed, not pressable. */
  disabled?: boolean;
  /**
   * With `disabled`: why the action cannot be taken now, such as "Erst die Lieferung prüfen". The button then keeps
   * the focus (so the keyboard, a touch and assistive technology reach the reason): a press does nothing and shows the
   * reason as its tip, as hover and the keyboard's focus do, and assistive technology hears it as the description.
   * An action with `items` (a menu button, also the floating one) shows no reason: it is only dimmed.
   */
  reason?: string;
  /** The button's deed is running: progress keeps its dimensions, name and focus, and takes no repeat press. */
  busy?: boolean;
  /**
   * The action deletes, removes, revokes or discards something, also when a trash can bring it back: red wherever it
   * stands, as `Button danger`, and in the "…" of a bar that folded it. Ask with `Dialog.confirm` before it acts. With
   * `items` each entry of the menu says it for itself.
   */
  danger?: boolean;
  /**
   * Further choices behind the action, such as "Später" with its times: as a button it opens them as a menu, and in
   * the "…" of a bar that folded it, it is a submenu entry, also in the phone's sheet. In place of `onClick` and
   * `href`.
   */
  items?: readonly MenuEntry[];
};

/** At most two actions, such as the text buttons in the head of a section; a third does not fit by type. */
export type TwoActions = readonly [Action] | readonly [Action, Action];

/** One to four deeds. */
export type FourActions =
  | readonly [Action]
  | readonly [Action, Action]
  | readonly [Action, Action, Action]
  | readonly [Action, Action, Action, Action];

/** The colours of meaning. A tone is never decoration: it says ok, wait, wrong, AI or "yours". */
export type Status = "ok" | "warn" | "bad";

/**
 * The state a chip or a dot shows: one of the colours of meaning, or one of three that ask for nothing: `neutral` (it
 * is so, such as "Online" or "Entwurf"), `open` (not yet, or closed now: "Öffnet Sa. um 10:00"), `running`
 * (under way: "Läuft"). Each carries its word; the colour or the ring never stands alone.
 */
export type State = Status | "neutral" | "open" | "running";

/** A person or an organisation shown as a picture, or as initials on a colour. */
export type Person = {
  name: string;
  initials?: string;
  /** The colour behind the initials; without it the fixed colour of the name, the same everywhere in Cloud. */
  color?: string;
  /**
   * The address of a picture of the person. It lies over the initials in the same round place: while it loads and
   * when it fails the initials show, and nothing moves.
   */
  image?: string;
};

/**
 * Words after a name that are no name of their own: "Jr.", "Sr.", "II", "III", "IV"; "jun." and "sen." only with
 * their dot, since Jun and Sen are surnames too ("Li Jun", "Amartya Sen").
 */
const SUFFIX = /^(?:jr\.?|sr\.?|jun\.|sen\.|ii|iii|iv)$/i;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
/** The first character of a word as a person sees it: a whole emoji or a letter with its accent, never half of one. */
const first = (word: string) => graphemes.segment(word)[Symbol.iterator]().next().value?.segment ?? "";
/** The first letter or digit of a word with its accent, never half of a character; none in "🎉" or "–". */
const lead = (word: string) => {
  for (const { segment } of graphemes.segment(word)) if (/^[\p{L}\p{N}]/u.test(segment)) return segment;
  return undefined;
};

/**
 * The initials of a name: the first letters of its first and its last word ("Charles Montgomery III": "CM"). Words
 * without a letter (an emoji, a dash) are left out, so two signs always fit the circle; a name of signs alone shows
 * its first one.
 */
export const initialsOf = (person: Person): string => {
  if (person.initials) return person.initials;
  const words = person.name.split(/\s+/).filter(Boolean);
  while (words.length > 1 && SUFFIX.test(words.at(-1)!)) words.pop();
  const leads = words.map(lead).filter((letter) => letter !== undefined);
  if (leads.length === 0) return first(words[0] ?? "");
  // locale-free, so the server and every browser write the same initials
  return (leads.length > 1 ? [leads[0]!, leads.at(-1)!] : leads).map((letter) => letter.toUpperCase()).join("");
};
