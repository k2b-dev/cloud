import { expect, test } from "bun:test";
import type { Page } from "playwright";
import { settled } from "../../test/browser";
import { withPage } from "../../test/virtual-list.browser-harness";
import { heights } from "./tokens";

// A next page that fails shows its message and Retry at the list's end. In a pane of 320 px (Notebooks' version
// history beside its document) the German words wrap to several lines beside Retry, and the end grows with them: the
// whole message and its button stay in view at the end of the scroll, nothing stands past the end's box, and the end
// stays no taller than the three loading rows it replaces (#6131). Where the words fit one line, the end keeps the status
// height. The scene is test/v2-virtual.fixture.tsx.

/** Every scroller on the page scrolled to its end. */
const toEnd = async (page: Page) => {
  await page.evaluate(() => {
    for (const element of document.querySelectorAll<HTMLElement>("*"))
      if (/^(auto|scroll)$/.test(getComputedStyle(element).overflowY)) element.scrollTop = element.scrollHeight;
  });
  await settled(page);
};

/** The end that shows (a list's end, a phone table's, or a table's row of more) and its height. */
const endHeight = (page: Page) =>
  page.evaluate(() => {
    const end = [...document.querySelectorAll<HTMLElement>(".k2-virtual-end, tr[data-more]")].find(
      (each) => each.getClientRects().length > 0,
    );
    return Math.round(end?.getBoundingClientRect().height ?? 0);
  });

/** Where the failure stands in its end and in the scroller's view. */
const failure = (page: Page) =>
  page.evaluate(() => {
    const state = [...document.querySelectorAll<HTMLElement>('[data-k2-part="Failed"]')].find((each) => each.getClientRects().length > 0);
    if (!state) return undefined;
    const end = state.closest<HTMLElement>(".k2-virtual-end, tr[data-more]");
    let view: HTMLElement | null = state.parentElement;
    while (view && !/^(auto|scroll)$/.test(getComputedStyle(view).overflowY)) view = view.parentElement;
    const box = state.getBoundingClientRect();
    const text = state.querySelector(".k2-state-text")?.getBoundingClientRect();
    const retry = state.querySelector("button")?.getBoundingClientRect();
    const room = end?.getBoundingClientRect();
    const seen = view?.getBoundingClientRect();
    if (!text || !retry || !room || !seen) return undefined;
    const within = (inner: DOMRect, outer: DOMRect) => inner.top >= outer.top - 0.5 && inner.bottom <= outer.bottom + 0.5;
    // the text's last line is the text there, not something drawn over it
    const last = document.elementFromPoint(text.left + 4, text.bottom - 4);
    return {
      lines: Math.round(text.height / Number.parseFloat(getComputedStyle(state.querySelector(".k2-state-text")!).lineHeight)),
      height: Math.round(box.height),
      textInState: within(text, box),
      retryInState: within(retry, box),
      stateInEnd: within(box, room),
      inView: within(box, seen),
      lastLineShown: last !== null && state.contains(last),
    };
  });

for (const mode of ["list", "table"] as const)
  test(`${mode} in a pane of 320 px: a failed next page shows its whole message and Retry at the end`, async () => {
    await withPage({ mode, initial: 30, total: 80, paging: true, locale: "de" }, async (page) => {
      await page.addStyleTag({ content: "#root { right: auto; width: 320px; }" });
      await settled(page);
      await toEnd(page);
      await page.waitForFunction(() => window.__virtual.calls === 1);
      const loading = await endHeight(page);
      await page.evaluate(() => {
        window.__virtual.fail = true;
        window.__virtual.release();
      });
      await page.getByRole("button", { name: "Erneut versuchen" }).locator("visible=true").waitFor();
      await toEnd(page);
      const shown = await failure(page);
      expect([mode, shown]).toEqual([
        mode,
        {
          lines: shown?.lines ?? 0,
          height: shown?.height ?? 0,
          textInState: true,
          retryInState: true,
          stateInEnd: true,
          inView: true,
          lastLineShown: true,
        },
      ]);
      // the words wrap here, so the end grows past the status height, and still no taller than the loading rows were
      expect([mode, (shown?.lines ?? 0) > 1, (shown?.height ?? 0) > heights.status, (await endHeight(page)) <= loading]).toEqual([
        mode,
        true,
        true,
        true,
      ]);
    });
  }, 30_000);

test("list at 1440: where the words fit one line, the failed end keeps the status height", async () => {
  await withPage({ mode: "list", initial: 30, total: 80, paging: true, locale: "de" }, async (page) => {
    await toEnd(page);
    await page.waitForFunction(() => window.__virtual.calls === 1);
    await page.evaluate(() => {
      window.__virtual.fail = true;
      window.__virtual.release();
    });
    await page.getByRole("button", { name: "Erneut versuchen" }).waitFor();
    await toEnd(page);
    expect([(await failure(page))?.lines, await endHeight(page)]).toEqual([1, heights.status]);
  });
}, 30_000);
