/**
 * The focus belongs to a comment, not to the element that shows it: a card can become a face or move in the page while
 * somebody answers in it, and the cursor has to stay where it is.
 */
const cardsOf = (id: string) => [...document.querySelectorAll<HTMLElement>(`[data-annotation-card="${id}"]`)];
const faceOf = (id: string) => document.querySelector<HTMLElement>(`.notebook-comments-face[data-comments~="${id}"]`);
const reachable = (element: Element) => element.isConnected && getComputedStyle(element).visibility === "visible";

/** Puts the focus on a comment: on its card, or on the face while the card is closed. */
export const focusComment = (id: string) => (cardsOf(id).find(reachable) ?? faceOf(id))?.focus({ preventScroll: true });

/** Where a person is in the comments, and how to find that place again. */
export const whereFocused = () => {
  const element = document.activeElement;
  if (!(element instanceof HTMLElement)) return null;
  const id = element.closest<HTMLElement>("[data-annotation-card]")?.dataset.annotationCard ?? element.dataset.comments?.split(" ")[0];
  if (!id) return null;
  const cursor = element instanceof HTMLTextAreaElement ? ([element.selectionStart, element.selectionEnd] as const) : null;
  return { element, id, cursor };
};

/** Gives the focus back to the comment that lost it, unless the person went on to something else. */
export const keepFocus = (was: ReturnType<typeof whereFocused>) => {
  if (!was) return;
  const { element, id, cursor } = was;
  const now = document.activeElement;
  if (now === element ? reachable(element) : now && now !== document.body) return;
  if (!reachable(element)) return focusComment(id);
  element.focus({ preventScroll: true });
  if (cursor && element instanceof HTMLTextAreaElement) element.setSelectionRange(...cursor);
};
