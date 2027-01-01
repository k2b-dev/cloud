/**
 * After a refused step: scrolls to what says why, so a button pressed far from it never fails unseen. `at` names it;
 * without, it is the first error of the open dialog or else of the page. Nothing moves when it is in view already.
 */
export const revealError = (at?: () => HTMLElement | undefined) =>
  requestAnimationFrame(() => {
    const open = [...document.querySelectorAll('[role="dialog"], dialog[open]')].at(-1);
    const root = open ?? document.querySelector('[data-k2-part="Workspace"]');
    const error = at ? at() : root?.querySelector<HTMLElement>('[role="alert"]:not([data-k2-news])');
    const shown = error?.closest<HTMLElement>('[data-k2-part="Field"]') ?? error;
    if (!shown) return;
    // a pane that scrolls further fades out at its lower edge, and words in the fade are hard to read; only that pane
    // has the length of its fade
    let fade = 0;
    for (let around: Element | null = shown; around && !fade; around = around.parentElement)
      fade = Number.parseFloat(getComputedStyle(around).getPropertyValue("--k2-fade")) || 0;
    if (fade) shown.style.scrollMarginBottom = `${fade}px`;
    shown.scrollIntoView({ block: "nearest" });
  });

/**
 * Brings the first field into view that says one of these words, on a page where other fields and notices may speak too.
 * A form may hide the field, or have none for it. Then `unseen` runs, which says the words where the whole form speaks,
 * so no refused step ends in silence.
 */
export const revealField = (words: readonly (string | undefined)[], unseen: () => void) =>
  revealError(() => {
    const field = [...document.querySelectorAll<HTMLElement>('[data-k2-part="Field"] [role="alert"]')].find(
      (alert) => words.includes(alert.textContent?.trim()) && alert.checkVisibility(),
    );
    if (!field) unseen();
    return field;
  });
