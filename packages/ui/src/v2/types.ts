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

/** The width a column stands at: its default, or its fixed width. */
export const columnPx = (width: ColumnWidth): number => ("fixed" in width ? width.fixed : width.default);

/** A width with a grip: the column can be dragged. */
export const draggable = (width: ColumnWidth | undefined): width is Width => width !== undefined && !("fixed" in width);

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
   * Further choices behind the action, such as "Später" with its times: as a button it opens them as a menu, and in
   * the "…" of a bar that folded it, it is a submenu entry, also in the phone's sheet. In place of `onClick` and
   * `href`.
   */
  items?: readonly MenuEntry[];
};

/** At most two actions, such as the text buttons in the head of a section; a third does not fit by type. */
export type TwoActions = readonly [Action] | readonly [Action, Action];

/** The colours of meaning. A tone is never decoration: it says ok, wait, wrong, AI or "yours". */
export type Status = "ok" | "warn" | "bad";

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

/** The initials of a name: the first letters of its first two words. */
/** Letters of a script that joins its letters (Arabic and others): two initials of it stand apart, each isolated. */
const JOINING = /[\p{Script=Arabic}\p{Script=Syriac}\p{Script=Nko}\p{Script=Mongolian}\p{Script=Adlam}\p{Script=Mandaic}]/u;

export const initialsOf = (person: Person): string => {
  if (person.initials !== undefined) return person.initials;
  const initials = person.name
    .split(/\s+/)
    // a word without a letter or digit ("·", "—", "&", an emoji) is no part of a name
    .flatMap((word) => word.match(/[\p{L}\p{N}]/u) ?? [])
    .slice(0, 2)
    .map((sign) => sign.toUpperCase());
  // a zero-width non-joiner keeps two joining letters from joining, so each shows its isolated form
  return initials.join(initials.some((sign) => JOINING.test(sign)) ? "\u200C" : "");
};
