import { navigate, swapPage } from "@k2b/ssr/nav";
import { inheritPresentationMode } from "../../lib/presentation-url";

export const SOFT_NOTE_NAVIGATION_REQUEST_EVENT = "notebooks.note.softNavigationRequest";
const SELECT_INITIAL_TITLE_KEY = "notebooks.selectInitialTitle";
const TYPED_TITLE_KEY = "notebooks.typedTitle";

type SoftNavigationRequestDetail = {
  href: string;
  push: boolean;
  handled?: Promise<SoftNavigationResult>;
};

export type SoftNavigationResult = { kind: "applied"; href: string } | { kind: "superseded" } | { kind: "fallback" };

export const requestSoftNoteNavigation = async (href: string, options: { push?: boolean } = {}): Promise<SoftNavigationResult> => {
  const detail: SoftNavigationRequestDetail = { href, push: options.push ?? true };
  window.dispatchEvent(new CustomEvent(SOFT_NOTE_NAVIGATION_REQUEST_EVENT, { detail }));
  return (await detail.handled) ?? { kind: "fallback" };
};

export const navigateToNotebookNote = async (href: string, options: { selectInitialTitle?: string } = {}): Promise<void> => {
  href = inheritPresentationMode(href, window.location.href);
  if (options.selectInitialTitle) {
    sessionStorage.setItem(SELECT_INITIAL_TITLE_KEY, options.selectInitialTitle);
    // The title takes the caret only where nothing else has the focus: the button that made the note gives it up here.
    if (document.activeElement instanceof HTMLButtonElement) document.activeElement.blur();
  }
  if ((await requestSoftNoteNavigation(href)).kind !== "fallback") return;
  await swapPage(href);
};

/** Ends the hold of the note created before, which would write every letter a second time. */
let dropHeld: (() => void) | undefined;

/**
 * Keeps what a person types between the press that creates a note and the moment its title has the caret, so that nobody
 * has to wait before typing the name. Ends by itself once the caret is in a text, or when the person presses elsewhere.
 * Returns how to drop it, for a note that was not created.
 */
export const holdTypedTitle = (): (() => void) => {
  dropHeld?.();
  sessionStorage.removeItem(TYPED_TITLE_KEY);
  const typed = () => sessionStorage.getItem(TYPED_TITLE_KEY) ?? "";
  const hold = (event: KeyboardEvent) => {
    if (event.target instanceof HTMLElement && (event.target.isContentEditable || event.target.matches("input, textarea, select")))
      return drop();
    const writes = event.getModifierState("AltGraph") || !(event.ctrlKey || event.metaKey || event.altKey);
    if (!writes || (event.key.length > 1 && event.key !== "Backspace" && event.key !== "Enter")) return;
    // Space and Enter would press the button again that still has the focus.
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Backspace") sessionStorage.setItem(TYPED_TITLE_KEY, typed().slice(0, -1));
    else if (event.key !== "Enter") sessionStorage.setItem(TYPED_TITLE_KEY, typed() + event.key);
    else if (typed() && !event.repeat) sessionStorage.setItem(TYPED_TITLE_KEY, `${typed()}\n`);
  };
  const press = () => {
    if (typed()) drop();
  };
  const drop = () => {
    if (dropHeld !== drop) return;
    dropHeld = undefined;
    clearTimeout(limit);
    window.removeEventListener("keydown", hold, true);
    window.removeEventListener("pointerdown", press, true);
    sessionStorage.removeItem(TYPED_TITLE_KEY);
  };
  // A note that never opens must not keep the keys of the page.
  const limit = setTimeout(drop, 10_000);
  window.addEventListener("keydown", hold, true);
  window.addEventListener("pointerdown", press, true);
  dropHeld = drop;
  return drop;
};

/** What was typed for the title of the note that now has the caret, once. */
export const takeTypedTitle = (): string => {
  const typed = sessionStorage.getItem(TYPED_TITLE_KEY) ?? "";
  sessionStorage.removeItem(TYPED_TITLE_KEY);
  return typed;
};

export const consumeInitialTitleSelection = (noteShortId: string): boolean => {
  if (sessionStorage.getItem(SELECT_INITIAL_TITLE_KEY) !== noteShortId) return false;
  sessionStorage.removeItem(SELECT_INITIAL_TITLE_KEY);
  return true;
};

export const handleSoftNoteNavigationRequests = (
  handler: (href: string, options: { push: boolean }) => Promise<SoftNavigationResult>,
): (() => void) => {
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<SoftNavigationRequestDetail>).detail;
    if (!detail?.href) return;
    detail.handled = handler(detail.href, { push: detail.push });
  };
  window.addEventListener(SOFT_NOTE_NAVIGATION_REQUEST_EVENT, listener);
  return () => window.removeEventListener(SOFT_NOTE_NAVIGATION_REQUEST_EVENT, listener);
};

/**
 * A local action wins over a page request still loading. Keep this entry, including its scroll and state. Returns whether
 * a request was loading: after Back or Forward, the entry was another page's until now.
 */
export function stayOnNotebookPage(shownHref: string, shell = document.querySelector("[data-nav-shell]")): boolean {
  if (!shell?.hasAttribute("data-nav-pending")) return false;
  navigate(shownHref, { replace: true, scroll: "manual", viewTransition: false });
  return true;
}
