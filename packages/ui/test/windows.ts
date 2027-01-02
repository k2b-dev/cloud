import type { Page } from "playwright";

/**
 * Counts the dialogs that stand above each other from now on, and answers the most there ever were at once. A question
 * (`alertdialog`) belongs to the dialog that asks it, so it does not count.
 */
export const watchWindows = async (page: Page): Promise<() => Promise<number>> => {
  await page.evaluate(() => {
    let most = 0;
    const count = () => {
      const open = [...document.querySelectorAll("[role='dialog'], dialog[open]:not([role])")].filter((dialog) => dialog.checkVisibility());
      most = Math.max(most, open.length);
    };
    count();
    new MutationObserver(count).observe(document.documentElement, { subtree: true, childList: true, attributes: true });
    Reflect.set(window, "mostWindows", () => most);
  });
  return () => page.evaluate(() => Reflect.get(window, "mostWindows")());
};
