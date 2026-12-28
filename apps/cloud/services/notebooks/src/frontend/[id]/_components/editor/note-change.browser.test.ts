import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchBrowser } from "../../../../../../../../../packages/ui/test/browser";
import { everyKind } from "./every-kind.fixture";
import { collectErrors, serverState, startNoteServer } from "./note-preview.browser-fixture";

const lines = (from: number, to: number) =>
  Array.from(
    { length: to - from },
    (_, index) => `Line ${from + index}: the team keeps **important** thoughts for everybody in one place.`,
  ).join("\n\n");
const LONG = `# Long note\n\n${lines(1, 60)}\n\n${everyKind.replace(/^# .*\n/, "")}\n\n## Far down\n\n${lines(60, 140)}`;
const NOTES = { kinds1: everyKind, short2: "# Short\n\nTwo words.\n", long03: LONG };

let browser: Browser;
let server: Awaited<ReturnType<typeof startNoteServer>>;
beforeAll(async () => {
  serverState.others = NOTES;
  server = await startNoteServer();
  browser = await launchBrowser();
}, 120_000);
afterAll(async () => {
  serverState.others = {};
  await browser?.close();
  server?.stop(true);
});
afterEach(() => {
  serverState.routeStateHeld = null;
  serverState.routeStateDown = false;
});

/** Each part of a picture is its words or its kind, and where it stands. */
type Part = { what: string; left: number; top: number };
type Frame = { title: string; parts: Part[] };
/** Writes down each picture of the note that differs from the one before: its words, signs, images and diagrams with their places. */
const recordFrames = (page: Page) =>
  page.evaluate(() => {
    const frames: Frame[] = [];
    Reflect.set(window, "noteFrames", frames);
    const probe = document.body.appendChild(document.createElement("i"));
    probe.style.cssText = "position:fixed;width:1px;height:1px;visibility:hidden";
    // The observer runs after every animation frame callback and before the paint, so it sees what the person sees.
    new ResizeObserver(() => {
      const root = document.querySelector(".cm-content");
      const port = root?.closest(".k2b-scroll-area")?.getBoundingClientRect();
      const parts: Part[] = [];
      if (root && port) {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
        const range = document.createRange();
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          let words = "";
          if (node instanceof Element) {
            if (!node.matches("img:not(.cm-widgetBuffer), .cm-mermaid-widget svg, .ti-loader")) continue;
            words = node instanceof HTMLImageElement ? `image ${node.complete && node.naturalWidth > 0}` : node.localName;
            range.selectNode(node);
          } else {
            words = node.textContent!.trim();
            if (
              !words ||
              node.parentElement!.closest("style, .katex-mathml, .k2b-ste-grip, .notebook-book-chart__actions, .cm-mermaid-widget")
            )
              continue;
            range.selectNodeContents(node);
          }
          const box = range.getBoundingClientRect();
          if (box.height && box.bottom > port.top && box.top < port.bottom)
            parts.push({ what: words.slice(0, 40), left: box.left, top: box.top });
        }
      }
      const before = frames.at(-1)?.parts;
      // Nobody sees less than a pixel, and browsers keep the place of a scrolled page in whole ones.
      const near = (a: number, b: number) => Math.abs(a - b) <= 1;
      const same =
        before?.length === parts.length &&
        parts.every(({ what, left, top }, index) => {
          const there = before[index]!;
          return there.what === what && near(there.left, left) && near(there.top, top);
        });
      if (!same) frames.push({ title: root?.querySelector(".cm-line")?.textContent ?? "", parts });
    }).observe(probe);
    const tick = () => {
      probe.style.width = probe.style.width === "1px" ? "2px" : "1px";
      requestAnimationFrame(tick);
    };
    tick();
  });
const frames = (page: Page) => page.evaluate((): Frame[] => Reflect.get(globalThis, "noteFrames"));
/** Resolves once the note is there, can be written in and has not changed for a while. */
const settled = async (page: Page, title: string) => {
  await page.locator('.cm-content[contenteditable="true"]').filter({ hasText: title }).waitFor();
  for (let quiet = 0, count = -1; quiet < 6; quiet++) {
    await page.waitForTimeout(100);
    const { length } = await frames(page);
    if (length !== count) quiet = 0;
    count = length;
  }
};
const open = async (width: number, options: { reducedMotion?: "reduce" } = {}, query = "lastChange&kinds") => {
  const page = await browser.newPage({ viewport: { width, height: width < 600 ? 844 : 900 }, ...options });
  await page.goto(`${server.url.origin}/app/notebooks/book01/notes/note01?${query}`);
  await page.locator('.cm-content[contenteditable="true"]').waitFor();
  await recordFrames(page);
  await settled(page, "Every kind");
  return page;
};
/** As a link of the sidebar does; on a phone the sidebar stands behind a menu. */
const go = (page: Page, id: string, hash = "") =>
  page.evaluate(
    ([id, hash]) => {
      const link = document.querySelector<HTMLAnchorElement>(`#navigation a[href*="/notes/${id}"]`)!;
      link.hash = hash;
      link.click();
      link.hash = "";
    },
    [id, hash] as const,
  );
/** The pictures from the last one of the note before to the final one. */
const change = async (page: Page, act: () => Promise<unknown>, title: string) => {
  const before = (await frames(page)).length;
  await act();
  await settled(page, title);
  return (await frames(page)).slice(before);
};

const has = (frame: Frame | undefined, words: string) => !!frame?.parts.some(({ what }) => what.includes(words));
/** What the first picture of a change shows otherwise than the last one. */
const wrong = (first: Frame | undefined, last: Frame | undefined) => {
  if (!first || !last) return ["no picture"];
  const near = (part: Part, other: Part) =>
    part.what === other.what && Math.abs(part.left - other.left) <= 1 && Math.abs(part.top - other.top) <= 1;
  const text = ({ what, left, top }: Part) => `${what} at ${Math.round(left)}, ${Math.round(top)}`;
  return [
    ...first.parts.filter((part) => !last.parts.some((other) => near(part, other))).map((part) => `first: ${text(part)}`),
    ...last.parts.filter((part) => !first.parts.some((other) => near(part, other))).map((part) => `last: ${text(part)}`),
  ];
};

for (const width of [1440, 390])
  test(`one picture replaces the other, whatever the notes hold (${width}px)`, async () => {
    const page = await open(width);
    const errors = collectErrors(page);
    try {
      for (const [id, title, hash] of [
        ["short2", "Short", ""],
        ["kinds1", "Every kind", ""],
        ["long03", "Long note", ""],
        ["kinds1", "Every kind", ""],
        ["long03", "Far down", "#heading-far-down"],
      ] as const) {
        const seen = await change(page, () => go(page, id, hash), title);
        expect(wrong(seen[0], seen.at(-1)), id + hash).toEqual([]);
        expect(seen, id + hash).toHaveLength(1);
        // The title or the linked heading stands at the top, below the room the bar above the text leaves.
        const top = await page
          .locator(".cm-line", { hasText: title })
          .first()
          .evaluate((line) => line.getBoundingClientRect().top - line.closest(".k2b-scroll-area")!.getBoundingClientRect().top);
        expect(top, id + hash).toBeWithin(0, 200);
        expect(has(seen[0], "image false")).toBe(false);
      }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

for (const width of [1440, 390])
  test(`Back and Forward return to where the person read (${width}px)`, async () => {
    const page = await open(width);
    try {
      await change(page, () => go(page, "long03"), "Long note");
      const scroller = page.locator(".cm-content").locator("xpath=ancestor::*[contains(@class,'k2b-scroll-area')]");
      const read = (
        await change(page, () => scroller.evaluate((element) => element.scrollTo(0, element.scrollHeight * 0.6)), "important")
      ).at(-1)!;
      expect(has(read, "Long note")).toBe(false);
      // The place is kept once the person has stopped scrolling.
      await page.waitForFunction(() => !!history.state?.["notebooks.reading"]);
      for (const round of ["first", "again"]) {
        await change(page, () => (round === "first" ? go(page, "short2") : page.evaluate(() => history.forward())), "Short");
        const back = await change(page, () => page.evaluate(() => history.back()), "important");
        expect(wrong(back[0], read), round).toEqual([]);
        expect(back, round).toHaveLength(1);
      }
      // A link opens the same note at its top.
      await change(page, () => go(page, "short2"), "Short");
      const top = await change(page, () => go(page, "long03"), "Long note");
      expect(has(top.at(-1), "Long note")).toBe(true);
    } finally {
      await page.close();
    }
  }, 60_000);

for (const width of [1440, 390])
  test(`a reload returns to where the person read (${width}px)`, async () => {
    const page = await open(width);
    try {
      const scroller = page.locator(".cm-content").locator("xpath=ancestor::*[contains(@class,'k2b-scroll-area')]");
      const top = (await frames(page)).at(-1);
      const read = (await change(page, () => scroller.evaluate((element) => element.scrollTo(0, element.scrollHeight * 0.4)), "")).at(-1);
      expect(wrong(read, top)).not.toEqual([]);
      await page.waitForFunction(() => !!history.state?.["notebooks.reading"]);
      await page.reload();
      await page.locator('.cm-content[contenteditable="true"]').waitFor();
      await recordFrames(page);
      await settled(page, "");
      expect(wrong((await frames(page)).at(-1), read)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

test("a reload returns to the same place when rows above it grow without a scroll, before it and after it", async () => {
  // The page mounts the early view, as Notebooks does, and the editor comes a little later.
  const page = await open(1440, {}, "lastChange&kinds&anew");
  try {
    // As a font that comes late does: first in the editor, once the place is kept, then in the early view of the new page.
    const grow = (row: string) => `${row} { padding-bottom: 20px !important; }`;
    const scroller = page.locator(".cm-content").locator("xpath=ancestor::*[contains(@class,'k2b-scroll-area')]");
    // An editor with the focus makes up for the new height itself.
    await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
    const top = (await change(page, () => scroller.evaluate((element) => element.scrollTo(0, element.scrollHeight * 0.4)), "")).at(-1);
    const kept = await page.waitForFunction(() => JSON.stringify(history.state?.["notebooks.reading"]));
    const before = await kept.jsonValue();
    await change(page, () => page.addStyleTag({ content: grow(".cm-content > :first-child") }), "");
    const read = (await frames(page)).at(-1);
    expect(wrong(read, top)).not.toEqual([]);
    await page.waitForFunction((before) => JSON.stringify(history.state?.["notebooks.reading"]) !== before, before, { timeout: 5000 });
    await page.addInitScript((css) => {
      const { get, set } = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop")!;
      Object.defineProperty(Element.prototype, "scrollTop", {
        configurable: true,
        get,
        set(this: Element, top: number) {
          set!.call(this, top);
          if (!top || !this.closest(".notebook-note-preview") || sessionStorage.getItem("grown")) return;
          document.head.appendChild(document.createElement("style")).textContent = css;
          sessionStorage.setItem("grown", "yes");
        },
      });
    }, grow(".notebook-note-preview__rows > :first-child"));
    await page.reload();
    await page.locator('.cm-content[contenteditable="true"]').waitFor();
    await recordFrames(page);
    await settled(page, "");
    expect(await page.evaluate(() => sessionStorage.getItem("grown"))).toBe("yes");
    expect(wrong((await frames(page)).at(-1), read)).toEqual([]);
  } finally {
    await page.close();
  }
}, 60_000);

test("of quick presses the last one wins, and no note in between shows", async () => {
  const page = await open(1440);
  try {
    const seen = await change(
      page,
      async () => {
        for (const id of ["long03", "note02", "kinds1", "long03", "short2"]) {
          await go(page, id);
          await page.waitForTimeout(15);
        }
      },
      "Short",
    );
    // Each press may arrive before the next one; what shows is always one whole note, and at the end the last one.
    const whole = new Set(seen.map(({ title }) => title));
    expect(whole.size).toBe(seen.length);
    let release = () => {};
    serverState.routeStateHeld = new Promise((resolve) => {
      release = resolve;
    });
    const held = await change(
      page,
      async () => {
        for (const id of ["long03", "note02", "kinds1"]) await go(page, id);
        await page.waitForTimeout(100);
        release();
      },
      "Every kind",
    );
    expect(held).toHaveLength(1);
    expect(page.url()).toEndWith("/notes/kinds1");
  } finally {
    await page.close();
  }
}, 60_000);

test("a note that takes long keeps the open one, with a quiet sign where the person pressed; one that breaks off offers a way back", async () => {
  const page = await open(1440);
  const sign = () =>
    page.evaluate(() =>
      document.getAnimations().flatMap(({ effect, timeline }) => {
        const target = timeline === document.timeline && effect instanceof KeyframeEffect ? effect.target : null;
        return target?.matches("#navigation a") ? [target.getAttribute("href")] : [];
      }),
    );
  try {
    let release = () => {};
    serverState.routeStateHeld = new Promise((resolve) => {
      release = resolve;
    });
    const link = page.locator('#navigation a[href*="kinds1"]');
    const other = page.locator('#navigation a[href*="short2"]');
    const box = await link.boundingBox();
    const before = (await frames(page)).length;
    await link.click();
    await page.waitForTimeout(600);
    expect(await sign()).toEqual([]);
    await page.waitForFunction(() => document.getAnimations().some((animation) => animation.timeline === document.timeline));
    expect(await sign()).toEqual(["/app/notebooks/book01/notes/kinds1"]);
    expect(await link.boundingBox()).toEqual(box);
    // The sign goes with the next press.
    await other.click();
    await page.waitForFunction(() => document.getAnimations().some((animation) => animation.timeline === document.timeline));
    expect(await sign()).toEqual(["/app/notebooks/book01/notes/short2"]);
    expect((await frames(page)).length).toBe(before);
    release();
    await settled(page, "Short");
    expect(await sign()).toEqual([]);

    await page.route("**/route-state?**", (route) => route.abort("connectionreset"));
    await link.click();
    const retry = page.getByRole("button", { name: "Retry", exact: true });
    await retry.waitFor();
    expect(page.url()).toEndWith("/notes/short2");
    expect(has((await frames(page)).at(-1), "Two words.")).toBe(true);
    await page.unroute("**/route-state?**");
    await retry.click();
    await settled(page, "Every kind");
    expect(page.url()).toEndWith("/notes/kinds1");
    expect(await retry.count()).toBe(0);
  } finally {
    await page.close();
  }
}, 60_000);

test("focus and title follow the note, and a screen reader hears its title once", async () => {
  const page = await open(1440);
  try {
    await page.evaluate(() => {
      const heard: string[] = [];
      Reflect.set(window, "heard", heard);
      new MutationObserver((changes) => {
        for (const change of changes)
          for (const node of change.addedNodes)
            if (node.parentElement?.closest("[aria-live]") && node.textContent) heard.push(node.textContent);
      }).observe(document.body, { childList: true, subtree: true });
    });
    await page.locator('#navigation a[href*="short2"]').click();
    await settled(page, "Short");
    await page.waitForFunction(() => document.activeElement?.matches(".cm-content"));
    expect(await page.title()).toContain("Short");
    await page.waitForTimeout(300);
    expect(await page.evaluate((): string[] => Reflect.get(globalThis, "heard"))).toEqual(["Short"]);
  } finally {
    await page.close();
  }
}, 60_000);

test("a comment begun while the next note loads keeps the note it belongs to", async () => {
  const page = await open(1440);
  try {
    let release = () => {};
    serverState.routeStateHeld = new Promise((resolve) => {
      release = resolve;
    });
    await page.locator('#navigation a[href*="short2"]').click();
    await page.locator(".cm-line", { hasText: "The first line of text." }).dblclick();
    await page.keyboard.press("ControlOrMeta+Alt+m");
    const comment = page.locator("textarea:visible, .notebook-comments-host [contenteditable='true']:not(.cm-content)").last();
    await comment.focus();
    await page.keyboard.type("Is this right?");
    release();
    // Long enough for the note that was dropped to arrive.
    await page.waitForTimeout(500);
    expect((await frames(page)).at(-1)!.title).toBe("Every kind");
    expect(page.url()).toContain("/notes/note01");
    expect(await page.locator("[data-nav-pending]").count()).toBe(0);
    expect(await comment.evaluate((field) => (field instanceof HTMLTextAreaElement ? field.value : field.textContent))).toBe(
      "Is this right?",
    );
  } finally {
    await page.close();
  }
}, 60_000);
