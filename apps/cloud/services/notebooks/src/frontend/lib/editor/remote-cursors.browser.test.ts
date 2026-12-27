import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { REMOTE_CARET_IDLE_CLASS, REMOTE_CARET_LABEL_IDLE_MS } from "@k2b/editor/collab";
import type { Browser, Page } from "playwright";
import { launchBrowser, marksOnceOver, recordMarks } from "../../../../../../../../packages/ui/test/browser";
import { solidTestPlugin } from "../../../../../../../../packages/ui/test/solid-test-plugin";
// Fading, hover, and reduced motion are computed styles, so this runs the editor theme in a real browser.
import type {} from "./remote-cursors.browser-harness";

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;

beforeAll(async () => {
  const build = await Bun.build({
    entrypoints: [new URL("./remote-cursors.browser-harness.ts", import.meta.url).pathname],
    target: "browser",
    conditions: ["browser"],
    format: "iife",
    plugins: [solidTestPlugin()],
  });
  if (!build.success) throw new AggregateError(build.logs, "Could not bundle the editor harness.");
  const bundle = await build.outputs[0]!.text();
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      if (new URL(req.url).pathname === "/harness.js") {
        return new Response(bundle, { headers: { "content-type": "application/javascript" } });
      }
      return new Response(
        `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0"><div id="root"></div><script src="/harness.js"></script></body></html>`,
        {
          headers: { "content-type": "text/html" },
        },
      );
    },
  });
  browser = await launchBrowser();
}, 30_000);

afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});

const open = async (reducedMotion: "reduce" | "no-preference" = "no-preference") => {
  const page = await browser.newPage({ viewport: { width: 480, height: 240 }, reducedMotion });
  await page.goto(server.url.href);
  await page.waitForSelector(".cm-remoteCaret");
  return page;
};

const label = (page: Page) =>
  page.$eval(".cm-remoteCaret", (caret) => {
    const info = caret.querySelector(".cm-remoteCaretLabel")!;
    const style = getComputedStyle(info);
    const box = caret.getBoundingClientRect();
    return { opacity: style.opacity, transitionDuration: style.transitionDuration, caret: [box.left, box.top, box.width, box.height] };
  });

/** The caret while its name shows: it ends by itself, so it is recorded from before the move. */
const shownName = { selector: `.cm-remoteCaret:not(.${REMOTE_CARET_IDLE_CLASS})`, name: "class" };

/** Moves the other person's caret and reads its name in the same step: the name goes again by itself. */
const moved = (page: Page, index: number) =>
  page.evaluate(
    async ({ index, idleClass }) => {
      await window.remoteCursorHarness.moveTo(index);
      const caret = document.querySelector(".cm-remoteCaret")!;
      const style = getComputedStyle(caret.querySelector(".cm-remoteCaretLabel")!);
      const box = caret.getBoundingClientRect();
      return {
        idle: caret.classList.contains(idleClass),
        opacity: style.opacity,
        transitionDuration: style.transitionDuration,
        dotPointerEvents: getComputedStyle(caret.querySelector(".cm-remoteCaretDot")!).pointerEvents,
        caret: [box.left, box.top, box.width, box.height],
      };
    },
    { index, idleClass: REMOTE_CARET_IDLE_CLASS },
  );

// An invisible dot must not take presses meant for the text under it.
const dotPointerEvents = (page: Page) => page.$eval(".cm-remoteCaretDot", (dot) => getComputedStyle(dot).pointerEvents);

const waitForIdle = (page: Page) =>
  page.waitForSelector(`.cm-remoteCaret.${REMOTE_CARET_IDLE_CLASS}`, { timeout: REMOTE_CARET_LABEL_IDLE_MS + 2_000 });

describe("remote caret labels", () => {
  test("an idle name fades without moving the caret, and shows at once on hover and on movement", async () => {
    const page = await open();
    try {
      // Start the activity window now rather than at page load, so a slow launch cannot make the caret idle first.
      await page.evaluate(recordMarks, shownName);
      // settled: the moment right after the move is the subject
      const active = await moved(page, 31);
      expect(active.idle).toBe(false);
      expect(active.opacity).toBe("1");
      expect(active.transitionDuration).toBe("0s");
      expect(active.dotPointerEvents).toBe("none");

      // The name stays for a while, then the caret is idle.
      expect(await marksOnceOver(page, { lasting: 2_000 })).toHaveLength(1);
      expect(await dotPointerEvents(page)).toBe("auto");
      await page.waitForFunction(() => getComputedStyle(document.querySelector(".cm-remoteCaretLabel")!).opacity === "0");
      const idle = await label(page);
      expect(idle.transitionDuration).toBe("0.3s");
      expect(idle.caret).toEqual(active.caret);

      // Point at the dot like a person does. WebKit can hit-test the dot's center to the caret around it,
      // which Playwright's hover() rejects, while :hover on that caret is what shows the name.
      const dot = (await page.locator(".cm-remoteCaretDot").boundingBox())!;
      await page.mouse.move(dot.x + dot.width / 2, dot.y + dot.height / 2);
      expect((await label(page)).opacity).toBe("1");
      await page.mouse.move(400, 200);

      await page.evaluate(recordMarks, shownName);
      // settled: the moment right after the move is the subject
      const again = await moved(page, 12);
      expect(again.idle).toBe(false);
      expect(again.opacity).toBe("1");
      expect(await marksOnceOver(page, { lasting: 2_000 })).toHaveLength(1);
    } finally {
      await page.close();
    }
  }, 30_000);

  test("with reduced motion an idle name hides without a fade", async () => {
    const page = await open("reduce");
    try {
      await waitForIdle(page);
      const idle = await label(page);
      expect(idle.opacity).toBe("0");
      expect(idle.transitionDuration).toBe("0s");
    } finally {
      await page.close();
    }
  }, 30_000);
});
