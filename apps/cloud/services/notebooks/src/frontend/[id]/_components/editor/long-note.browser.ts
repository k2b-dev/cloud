/** Opens a made-up note in the browser fixture and waits until every block of it is drawn. */
import type { Browser, BrowserContextOptions, Page } from "playwright";

/** Diagrams and previews arrive one after the other; the note is drawn when nothing in it changes any more. */
const drawn = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const quiet = () => {
          observer.disconnect();
          resolve();
        };
        let timer = setTimeout(quiet, 1000);
        const observer = new MutationObserver(() => {
          clearTimeout(timer);
          timer = setTimeout(quiet, 1000);
        });
        observer.observe(document.querySelector(".cm-content")!, { subtree: true, childList: true, characterData: true, attributes: true });
      }),
  );

export const openNote = async (
  browser: Browser,
  server: URL,
  note: string,
  /** The text at the top of the page area. */
  at: string,
  viewport: { width: number; height: number },
  {
    bare = false,
    drawings,
    wait = false,
    device,
  }: { bare?: boolean; drawings?: Record<string, string>; wait?: boolean; device?: BrowserContextOptions } = {},
) => {
  const page = await browser.newPage({ ...device, viewport });
  await page.addInitScript(
    ([drawings, wait]) => {
      window.noteDrawings = drawings;
      window.notePreviewsWait = wait;
    },
    [drawings, wait] as const,
  );
  await page.addInitScript((text) => {
    window.noteText = text;
  }, note);
  await page.goto(new URL(bare ? "/?bare" : "/", server).href);
  if (bare) {
    await page.waitForFunction(() => window.bareEditor);
    return page;
  }
  await page.waitForFunction(() => window.noteHarness?.ready());
  await page.evaluate((text) => window.noteHarness.showText(text), at);
  await drawn(page);
  return page;
};
