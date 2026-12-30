import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, Locator, Page } from "playwright";
import { launchBrowser } from "../../../../../../../../../packages/ui/test/browser";
import {
  CHANGED,
  CHANGES,
  expectDocument,
  holdDocument,
  names,
  OTHERS,
  openPage,
  recordCopies,
  writable,
} from "./early-press-moments.browser-fixture";
import { openEarly, settle, startNoteServer } from "./note-preview.browser-fixture";

let browser: Browser;
let server: Awaited<ReturnType<typeof startNoteServer>>;
beforeAll(async () => {
  server = await startNoteServer();
  browser = await launchBrowser();
}, 120_000);
afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});

/** The two halves of one press. A finger's mouse events and its click come right after it has left. */
const HALVES: Record<string, (page: Page, element: Locator) => Promise<{ down: () => Promise<unknown>; up: () => Promise<unknown> }>> = {
  "a mouse": async (page, element) => {
    await element.hover();
    return { down: () => page.mouse.down(), up: () => page.mouse.up() };
  },
  "a finger": async (page, element) => {
    // settled: the callers have waited for the frames after the last change.
    const box = (await element.boundingBox())!;
    const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const send = (...types: string[]) =>
      page.evaluate(
        ({ types, x, y }) => {
          for (const type of types) {
            const init = { bubbles: true, cancelable: true, clientX: x, clientY: y, detail: 1, pointerType: "touch", isPrimary: true };
            document.elementFromPoint(x, y)!.dispatchEvent(new PointerEvent(type, init));
          }
        },
        { types, ...at },
      );
    return { down: () => send("pointerdown"), up: () => send("pointerup", "mousedown", "mouseup", "click") };
  },
  "the space key": async (page, element) => {
    await element.focus();
    return { down: () => page.keyboard.down("Space"), up: () => page.keyboard.up("Space") };
  },
};
/** What happens between the two halves. */
const ACROSS = ["the early view is drawn anew", "the editor comes", "the document opens"] as const;
for (const across of ACROSS)
  for (const by of Object.keys(HALVES))
    for (const [what, pressed] of [
      ["what changes the text", names],
      ["what leaves it as it is", Object.keys(OTHERS)],
    ] as const)
      test(`one press is one action when ${across} in the middle of it: ${what}, ${by}`, async () => {
        const found: string[] = [];
        // No key reaches a comment in the text, also not in the finished editor.
        const reached = by === "the space key" ? pressed.filter((name) => !name.includes("a comment")) : pressed;
        for (const name of reached) {
          const context = await openPage(browser, 1440);
          const page = await context.newPage();
          page.setDefaultTimeout(10_000);
          let open = () => {};
          try {
            await recordCopies(page);
            open = await holdDocument(page);
            const { preview, release, takeOver } = await openEarly(page, "press&page&comments&anew=wait");
            const drawnAnew = async () => {
              const old = await preview.elementHandle();
              release();
              await page.waitForFunction((old) => !old?.isConnected, old);
            };
            const startEditor = () => page.evaluate(() => window.dispatchEvent(new Event("start-editor")));
            if (across !== "the early view is drawn anew") await drawnAnew();
            if (across === "the document opens") {
              await startEditor();
              await takeOver();
            }
            await settle(page);
            const view = across === "the document opens" ? page.locator(".cm-content") : preview;
            const { down, up } = await HALVES[by]!(page, (CHANGES[name] ?? OTHERS[name])!.element(view));
            await down();
            if (across === "the early view is drawn anew") await drawnAnew();
            else if (across === "the editor comes") await startEditor();
            else {
              open();
              await writable(page);
            }
            await settle(page);
            await up();
            // Longer than a late click may take. The page's own timers run in order, also on a busy machine.
            await page.evaluate(() => new Promise((resolve) => setTimeout(() => setTimeout(resolve, 400))));
            if (across === "the early view is drawn anew") await startEditor();
            await takeOver();
            open();
            await writable(page);
            await settle(page);
            if (await page.getByText(CHANGED).count()) found.push(`${name}: a message`);
            await (CHANGES[name] ? expectDocument(page, [name]) : OTHERS[name]!.done(page)).catch((error: Error) =>
              found.push(`${name}: ${error.message}`),
            );
          } finally {
            open();
            await context.close();
          }
        }
        expect(found).toEqual([]);
      }, 60_000);
