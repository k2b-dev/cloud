/**
 * After a refused step: scrolls to what says why, so a button pressed far from it never fails unseen. `at` names it;
 * without, it is the first error of the open dialog or else of the page. Nothing moves when it is in view already.
 */
export const revealError = (at?: () => Element | undefined) =>
  requestAnimationFrame(() => {
    const open = [...document.querySelectorAll('[role="dialog"], dialog[open]')].at(-1);
    const root = open ?? document.querySelector('[data-k2-part="Workspace"]');
    const error = at ? at() : root?.querySelector('[role="alert"]:not([data-k2-news])');
    (error?.closest('[data-k2-part="Field"]') ?? error)?.scrollIntoView({ block: "nearest" });
  });

/** Brings the first field into view that says one of these words, on a page where other fields and notices may speak too. */
export const revealField = (words: readonly (string | undefined)[]) =>
  revealError(() =>
    [...document.querySelectorAll('[data-k2-part="Field"] [role="alert"]')].find((alert) => words.includes(alert.textContent?.trim())),
  );
