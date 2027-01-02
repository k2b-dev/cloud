import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { serializeGeoDocument } from "@k2b/cloud/geo/document";
import type { Browser, Page } from "playwright";
import { launchBrowser } from "../../../../../../../../../packages/ui/test/browser";
import { fictionalMap } from "../../../../lib/map.test-fixture";
import { TOGGLE_RICH_MODE_EVENT } from "../detail/events";
import { everyKind } from "./every-kind.fixture";
import { collectErrors, serverState, startNoteServer } from "./note-preview.browser-fixture";

const lines = (from: number, to: number) =>
  Array.from(
    { length: to - from },
    (_, index) => `Line ${from + index}: the team keeps **important** thoughts for everybody in one place.`,
  ).join("\n\n");
const LONG = `# Long note\n\n${lines(1, 60)}\n\n${everyKind.replace(/^# .*\n/, "")}\n\n## Far down\n\n${lines(60, 140)}`;
/** Each kind that the editor draws later or not at all: what it cannot draw, a picture that is gone, and a map. */
const BROKEN = `# Broken

\`\`\`mermaid
graph LR
  Draft --> --> Review
\`\`\`

A formula $\\frac{1$ in a line and one of its own:

$$
\\unknown{x}
$$

:::chart
type: bar
title: Nothing
columns: [Month]
rows: 3
:::

![Gone](attach://Gone01)

${serializeGeoDocument(fictionalMap())}

The end.
`;
const NOTES = { kinds1: everyKind, short2: "# Short\n\nTwo words.\n", long03: LONG, broken: BROKEN };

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
type Part = {
  what: string;
  left: number;
  top: number;
  /** How many pixels of it show, up or down. */
  seen: number;
};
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
            parts.push({
              what: words.slice(0, 40),
              left: box.left,
              top: box.top,
              seen: Math.min(box.bottom - port.top, port.bottom - box.top),
            });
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
const open = async (width: number, options: { reducedMotion?: "reduce" } = {}, query = "head&kinds") => {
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
  // A pixel more or less of the way can also bring the edge of one more word into view.
  const missing = (parts: Part[], from: Part[]) => parts.filter((part) => part.seen > 1 && !from.some((other) => near(part, other)));
  return [
    ...missing(first.parts, last.parts).map((part) => `first: ${text(part)}`),
    ...missing(last.parts, first.parts).map((part) => `last: ${text(part)}`),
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
  const page = await open(1440, {}, "head&kinds&anew");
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

for (const width of [1440, 390])
  test(`what cannot be drawn says so in the first picture, on the first visit and on the next (${width}px)`, async () => {
    const page = await open(width);
    try {
      for (const visit of ["first", "second"]) {
        const seen = await change(page, () => go(page, "broken"), "Broken");
        expect(wrong(seen[0], seen.at(-1)), visit).toEqual([]);
        expect(seen, visit).toHaveLength(1);
        expect(await page.locator(".cm-mermaid-widget").first().textContent(), visit).toContain("Invalid Mermaid syntax");
        await change(page, () => go(page, "short2"), "Short");
      }
    } finally {
      await page.close();
    }
  }, 60_000);

/**
 * The line at the top edge of the note, and how far below the edge it begins. With `known`, the row with those words that
 * is nearest to that place: where the edge falls between two rows, a part of a pixel decides which one is the first.
 */
const placeIn = (page: Page, known?: { line: string; below: number }) =>
  page.evaluate((known) => {
    const early = document.querySelector("#notebook-note-preview .notebook-note-preview__rows");
    const root = early ?? document.querySelector(".cm-content")!;
    const port = root.closest(".k2b-scroll-area")!;
    if (port.scrollTop < 1) return { line: "the top", below: 0 };
    // A diagram shows other words while it loads.
    const words = (row: Element) =>
      row.querySelector(".cm-mermaid-widget") || row.matches(".cm-mermaid-widget") ? "a diagram" : row.textContent!;
    const placeOf = (row: Element) => ({ line: words(row).slice(0, 40), below: row.getBoundingClientRect().top - edge });
    const edge = port.getBoundingClientRect().top;
    const rows = [...root.children].flatMap((row) => (row.matches(".notebook-note-preview__later") ? [...row.children] : [row]));
    const first = placeOf(rows.find((row) => row.getBoundingClientRect().bottom > edge)!);
    if (!known) return first;
    const far = ({ below }: { below: number }) => Math.abs(below - known.below);
    const same = rows.map(placeOf).filter(({ line }) => line === known.line);
    return same.sort((a, b) => far(a) - far(b))[0] ?? first;
  }, known);
const expectPlace = async (page: Page, expected: Awaited<ReturnType<typeof placeIn>>, what: string) => {
  const place = await placeIn(page, expected);
  expect(place.line, what).toBe(expected.line);
  expect(Math.abs(place.below - expected.below), what).toBeLessThanOrEqual(1);
};
const kept = (page: Page) => page.evaluate(() => JSON.stringify(history.state?.["notebooks.reading"] ?? null));
/** Scrolls as a person does, and waits until the note has the event and, with `keeps`, until the entry has the place. */
const scrollTo = async (page: Page, top: (height: number) => number, keeps = true) => {
  const before = await kept(page);
  const height = await page.evaluate(
    () => document.querySelector(".cm-content, .notebook-note-preview__rows")!.closest(".k2b-scroll-area")!.scrollHeight,
  );
  await page.evaluate((top) => {
    document.querySelector(".cm-content, .notebook-note-preview__rows")!.closest(".k2b-scroll-area")!.scrollTop = top;
    return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, top(height));
  if (keeps) await page.waitForFunction((before) => JSON.stringify(history.state?.["notebooks.reading"] ?? null) !== before, before);
};
/** What a person does before the editor arrives. */
const meanwhile = {
  "did not scroll": async () => {},
  "scrolled a little": (page: Page) => scrollTo(page, (height) => height * 0.2, false),
  "scrolled to the top": async (page: Page) => {
    await scrollTo(page, (height) => height * 0.3, false);
    await scrollTo(page, () => 0, false);
  },
};

for (const hash of ["", "#heading-the-next-section"])
  for (const visit of ["new visit", "reload"] as const)
    for (const [act, doIt] of Object.entries(meanwhile))
      test(`the page of a note opens where the person is: ${visit}, ${hash || "no heading"}, ${act}`, async () => {
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
        const editor = async () => {
          await page.evaluate(() => window.dispatchEvent(new Event("start-editor")));
          await page.locator('.cm-content[contenteditable="true"]').waitFor();
          await recordFrames(page);
          await settled(page, "");
        };
        try {
          await page.goto(`${server.url.origin}/app/notebooks/book01/notes/note01?head&kinds&anew=wait${hash}`);
          await page.locator("#notebook-note-preview").waitFor();
          let read: Awaited<ReturnType<typeof placeIn>> | null = null;
          if (visit === "reload") {
            await editor();
            await scrollTo(page, (height) => height * 0.35);
            read = await placeIn(page);
            expect(read.line).not.toBe("the top");
            await page.reload();
            await page.locator("#notebook-note-preview").waitFor();
            await page.waitForTimeout(100);
            await expectPlace(page, read, "early view");
          }
          await doIt(page);
          if (act !== "did not scroll") read = await placeIn(page);
          await editor();
          if (read) await expectPlace(page, read, "editor");
          else if (hash) expect((await placeIn(page)).line).not.toBe("the top");
          else expect((await placeIn(page)).line).toBe("the top");
        } finally {
          await page.close();
        }
      }, 60_000);

for (const hash of ["", "#heading-far-down"])
  for (const way of ["Back", "Forward", "failed Back with Retry", "failed Back with Retry after a return to the open entry"] as const)
    for (const [act, doIt] of Object.entries(meanwhile))
      test(`a note opens where it was read: ${way}, ${hash || "no heading"}, ${act}`, async () => {
        const page = await open(1440);
        try {
          // The open note is long as well, so that the person can scroll it meanwhile.
          const [read, other] = [
            { id: "long03", title: "Long note" },
            { id: "kinds1", title: "Every kind" },
          ];
          if (way === "Forward") {
            // The note before has to be the other one. Its title is that of the first note, so another one shows in between.
            await change(page, () => go(page, "short2"), "Short");
            await change(page, () => go(page, other.id), other.title);
          }
          await change(page, () => go(page, read.id, hash), hash ? "Far down" : read.title);
          await scrollTo(page, (height) => height * 0.6);
          const place = await placeIn(page);
          expect(place.line).not.toBe("the top");
          if (way === "Forward") await change(page, () => page.evaluate(() => history.back()), other.title);
          else await change(page, () => go(page, other.id), other.title);
          // The open note has a place of its own.
          await scrollTo(page, (height) => height * 0.4);
          const move = () => page.evaluate((forward) => (forward ? history.forward() : history.back()), way === "Forward");
          if (way === "Back" || way === "Forward") {
            let release = () => {};
            serverState.routeStateHeld = new Promise((resolve) => {
              release = resolve;
            });
            await move();
            await doIt(page);
            release();
          } else {
            await page.route("**/route-state?**", (route) => route.abort("connectionreset"));
            await move();
            const retry = page.getByRole("button", { name: "Retry", exact: true });
            await retry.waitFor();
            const placeOf = (id: string) => page.evaluate((id) => history.state?.["notebooks.reading"]?.[id], id);
            const before = await placeOf(read.id);
            expect(before).toBeDefined();
            await doIt(page);
            // Longer than an entry takes to keep a place.
            await page.waitForTimeout(300);
            expect(await placeOf(read.id)).toEqual(before);
            await page.unroute("**/route-state?**");
            if (way !== "failed Back with Retry") {
              await page.evaluate(() => history.forward());
              await page.waitForTimeout(100);
            }
            await retry.click();
          }
          await page.waitForFunction((id) => location.pathname.endsWith(id), read.id);
          await settled(page, "");
          await expectPlace(page, place, way);
        } finally {
          await page.close();
        }
      }, 60_000);

test("Back and Forward between a place and a heading of one note return to where the person read", async () => {
  const page = await open(1440);
  try {
    await change(page, () => go(page, "long03"), "Long note");
    await scrollTo(page, (height) => height * 0.2);
    const before = await placeIn(page);
    await go(page, "long03", "#heading-far-down");
    await settled(page, "Far down");
    await scrollTo(page, (height) => height * 0.8);
    const after = await placeIn(page);
    await page.evaluate(() => history.back());
    await settled(page, "");
    await expectPlace(page, before, "Back");
    await page.evaluate(() => history.forward());
    await settled(page, "");
    await expectPlace(page, after, "Forward");
  } finally {
    await page.close();
  }
}, 60_000);

/** Every field of a note that holds words nobody has sent, and the dialogs whose answer goes into its text. */
const fields: Record<string, { query?: string; open: (page: Page) => Promise<unknown>; words: string | null; field: string }> = {
  "a reply": {
    open: (page) => page.locator(".cm-annotation").first().click(),
    field: ".notebook-comment__reply textarea",
    words: "An answer nobody has sent yet",
  },
  "a changed comment": {
    open: async (page) => {
      await page.locator(".cm-annotation").first().click();
      await page.locator("[data-annotation-card][data-active]").getByRole("button", { name: "More actions" }).click();
      await page.getByRole("menuitem", { name: "Edit" }).click();
    },
    field: ".notebook-comment__compose textarea",
    words: "Other words",
  },
  "a tag": { open: (page) => page.locator(".cm-tag-add").first().click(), field: ".nb-tag-picker input", words: "drei" },
  "a link": {
    open: async (page) => {
      await page.locator(".cm-line", { hasText: "Dieser Text" }).click();
      await page.keyboard.press("ControlOrMeta+k");
    },
    field: "[role=dialog] input",
    words: "https://example.test/a",
  },
  "a place on a map": {
    query: "head&given",
    // The map takes changes once it is drawn in an editor that does.
    open: async (page) => {
      for (const field of [0, 1]) {
        await page.evaluate((name) => window.dispatchEvent(new CustomEvent(name)), TOGGLE_RICH_MODE_EVENT);
        await page.locator(".notebook-map").waitFor({ state: field ? "visible" : "detached" });
      }
    },
    field: ".notebook-map__search input",
    words: "Exa",
  },
  "the choice of a file": {
    open: async (page) => {
      await page.locator(".cm-line", { hasText: "Dieser Text" }).click();
      await page.getByRole("button", { name: "Insert", exact: true }).click();
      await page.getByRole("menuitem", { name: "Attach file or image" }).click();
    },
    field: "[role=dialog]",
    words: null,
  },
};
for (const [name, { query = "head&press&comments=own", open: begin, words, field }] of Object.entries(fields))
  test(`the open note stays with ${name} begun while the next one loads`, async () => {
    serverState.given = `# Places\n\nA map.\n\n${serializeGeoDocument({ ...fictionalMap(), pins: [] })}\n`;
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      await page.goto(`${server.url.origin}/app/notebooks/book01/notes/note01?${query}`);
      await page.locator('.cm-content[contenteditable="true"]').waitFor();
      await page.waitForTimeout(300);
      let release = () => {};
      serverState.routeStateHeld = new Promise((resolve) => {
        release = resolve;
      });
      await page.locator('#navigation a[href*="short2"]').click();
      await begin(page);
      const input = page.locator(field).last();
      await input.waitFor();
      if (words) await input.fill(words);
      release();
      // Long enough for the note that was dropped to arrive.
      await page.waitForTimeout(500);
      expect(page.url()).toContain("/notes/note01");
      expect(await page.locator("[data-nav-pending]").count()).toBe(0);
      expect(await page.locator(".cm-line").first().textContent()).not.toContain("Short");
      if (words) expect(await input.inputValue()).toBe(words);
    } finally {
      await page.close();
    }
  }, 60_000);

test("a reply stays with its comment when the card closes, and leaving the note asks first", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.goto(`${server.url.origin}/app/notebooks/book01/notes/note01?head&press&comments=own`);
    await page.locator('.cm-content[contenteditable="true"]').waitFor();
    const reply = page.locator(".notebook-comment__reply textarea");
    await page.locator(".cm-annotation").first().click();
    await reply.fill("Half an answer");
    // The press closes the card before it opens the note.
    await page.locator('#navigation a[href*="short2"]').click();
    const question = page.getByRole("dialog").filter({ hasText: "Leave the note?" });
    await question.waitFor();
    await question.getByRole("button", { name: "Cancel" }).click();
    await question.waitFor({ state: "detached" });
    expect(page.url()).toContain("/notes/note01");
    await page.locator(".cm-annotation").first().click();
    expect(await reply.inputValue()).toBe("Half an answer");
    await reply.fill("");
    await page.locator('#navigation a[href*="short2"]').click();
    await page.waitForURL("**/notes/short2");
  } finally {
    await page.close();
  }
}, 60_000);
