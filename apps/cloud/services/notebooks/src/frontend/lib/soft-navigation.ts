import { navigate, swapPage } from "@k2b/ssr/nav";
import { inheritPresentationMode } from "../../lib/presentation-url";

export const SOFT_NOTE_NAVIGATION_REQUEST_EVENT = "notebooks.note.softNavigationRequest";
const SELECT_INITIAL_TITLE_KEY = "notebooks.selectInitialTitle";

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
  if (options.selectInitialTitle) sessionStorage.setItem(SELECT_INITIAL_TITLE_KEY, options.selectInitialTitle);
  if ((await requestSoftNoteNavigation(href)).kind !== "fallback") return;
  await swapPage(href);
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
