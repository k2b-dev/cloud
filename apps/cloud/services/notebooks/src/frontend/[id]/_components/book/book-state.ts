import type { BookPager } from "../../../../lib/book-pager";
import type { CalloutLook } from "../../../../lib/callout-looks";
import type { NoteHeadData } from "../../../../service/note-head";

export type BookSnapshot = {
  href: string;
  html: string | null;
  title: string | null;
  notebookName: string;
  selectedNoteId: string | null;
  /** Whether the notebook has pages; the navigation loads its own levels. */
  hasNotes: boolean;
  tags: Array<{ tag: string; count: number }>;
  canWrite: boolean;
  locked: boolean;
  historyIncomplete: boolean;
  cursor: string | null;
  /** What stands under the selected note's title, with its panels. */
  head: NoteHeadData | null;
  /** Open inline comments of the selected note; Book shows only their number. */
  openComments?: number;
  /** How the notebook's boxes look where that differs from the default. */
  calloutLooks?: CalloutLook[];
};

export type BookMetadata = Omit<BookSnapshot, "html">;
/** On arrival only the navigation needs the catalog. Later snapshots update all parts of the book together. */
export type BookInitial = Omit<BookMetadata, "tags">;
export const BOOK_SNAPSHOT_EVENT = "notebooks:book-snapshot";
/**
 * The open page's place in the reading order, as Book's navigation reads it from the levels it holds (`bookPager`):
 * sent again whenever the open page or those levels change, so the snapshot route needs no navigation of its own.
 */
export const BOOK_PAGER_EVENT = "notebooks:book-pager";
export type BookPagerDetail = { selectedNoteId: string | null; pager: BookPager | null };
export const BOOK_CONTENT_EVENT = "notebooks:book-content";
const BOOK_STATE_REQUEST_EVENT = "notebooks:book-state-request";
/**
 * An island that mounts after the reader already moved on (its code arrived late) asks once for what it missed: the
 * controller and the navigation send their current state again.
 */
export const requestBookState = (): void => void window.dispatchEvent(new CustomEvent(BOOK_STATE_REQUEST_EVENT));
export const answerBookState = (answer: () => void): (() => void) => {
  window.addEventListener(BOOK_STATE_REQUEST_EVENT, answer);
  return () => window.removeEventListener(BOOK_STATE_REQUEST_EVENT, answer);
};
const BOOK_NAVIGATION_REQUEST_EVENT = "notebooks:book-navigation-request";

type BookNavigationRequest = { href: string; handled: boolean };

declare global {
  interface WindowEventMap {
    "notebooks:book-navigation-request": CustomEvent<BookNavigationRequest>;
  }
}

/** Asks the reading shell to open a reading route in place; `false` when no shell took it. A shell that takes it owns the load and its failures. */
export const requestBookNavigation = (href: string): boolean => {
  const detail: BookNavigationRequest = { href, handled: false };
  window.dispatchEvent(new CustomEvent(BOOK_NAVIGATION_REQUEST_EVENT, { detail }));
  return detail.handled;
};

export const handleBookNavigationRequests = (open: (href: string) => boolean): (() => void) => {
  const listener = (event: CustomEvent<BookNavigationRequest>) => {
    if (!event.detail.handled) event.detail.handled = open(event.detail.href);
  };
  window.addEventListener(BOOK_NAVIGATION_REQUEST_EVENT, listener);
  return () => window.removeEventListener(BOOK_NAVIGATION_REQUEST_EVENT, listener);
};

/** Only the reading routes inside the current notebook can reuse this shell. */
export const bookNavigationTarget = (href: string, currentHref: string, notebookId: string): URL | null => {
  let current: URL;
  let target: URL;
  try {
    current = new URL(currentHref);
    target = new URL(href, current);
  } catch {
    return null;
  }
  if (target.origin !== current.origin || target.username || target.password) return null;
  const prefix = `/app/notebooks/${notebookId}`;
  const suffix = target.pathname.slice(prefix.length);
  if (!target.pathname.startsWith(prefix) || (suffix !== "" && suffix !== "/" && !/^\/notes\/[A-Za-z0-9]{6}$/.test(suffix))) return null;
  if (target.searchParams.has("mode") && target.searchParams.get("mode") !== "book") return null;
  target.searchParams.set("mode", "book");
  return target;
};
