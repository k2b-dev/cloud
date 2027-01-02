import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type { UnsavedRoomPage } from "../../test/v2-unsaved-bar-room.client";

// The page goes on behind the bar of unsaved changes (#7501), on every kind of page that shows it
// (test/v2-unsaved-bar-room.client.tsx), with a mouse at 1440 px and a finger at 390 px, in Chromium and WebKit:
// nothing moves when the bar comes or goes, at any place of the scroll and in every frame; the field somebody writes in
// stands above the bar in every frame, and of a text longer than the window the line with the caret.

const css = [
  readFileSync(resolve(import.meta.dir, "v2.css"), "utf8"),
  readFileSync(resolve(import.meta.dir, "../styles/text-editor.css"), "utf8"),
].join("\n");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";
/** `CLOUD_UNSAVED_ROOM_SHOTS=<dir>` also saves pictures of the long card, in the middle and at the end. */
const shots = process.env.CLOUD_UNSAVED_ROOM_SHOTS;

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-unsaved-bar-room.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

type Watch = { start: () => Promise<void>; stop: () => string[] };
declare global {
  interface Window {
    /** What moved, frame by frame, since it started. */
    __still: Watch;
    /** Where the bar covered the field or the line somebody writes in, frame by frame, since it started. */
    __covered: Watch;
  }
}

/** Both watches measure at the end of each frame, after every script of the page and right before it is painted. */
const watches = () => {
  const frames = (measure: () => void) => {
    const probe = document.createElement("i");
    probe.style.cssText = "position:fixed;visibility:hidden;width:1px;height:1px";
    document.body.append(probe);
    let running = true;
    const observer = new ResizeObserver(measure);
    observer.observe(probe);
    const turn = () => {
      probe.style.height = probe.style.height === "1px" ? "2px" : "1px";
      if (running) requestAnimationFrame(turn);
    };
    requestAnimationFrame(turn);
    return () => {
      running = false;
      observer.disconnect();
      probe.remove();
    };
  };
  const watch = (begin: () => () => string | undefined): Watch => {
    let end = () => {};
    let found: string[] = [];
    return {
      // resolves with the first frame, so what is done then is seen from its first frame on
      start: () => {
        found = [];
        const measure = begin();
        let frame = -1;
        const { promise, resolve } = Promise.withResolvers<void>();
        end = frames(() => {
          frame += 1;
          if (frame === 0) return resolve();
          const wrong = measure();
          if (wrong && found.length < 5) found.push(`frame ${frame}: ${wrong}`);
        });
        return promise;
      },
      stop: () => {
        end();
        return found;
      },
    };
  };
  const name = (element: Element) => `${element.tagName.toLowerCase()}.${element.className} "${element.textContent?.slice(0, 20)}"`;
  window.__still = watch(() => {
    const round = (value: number) => Math.round(value * 2) / 2;
    // a frame that is as long as what it holds may get longer at its end; what it holds stays
    const frame = ".k2-ws-main, .k2-split, .k2-pane, .k2-scroll";
    const at = (element: Element) => {
      const box = element.getBoundingClientRect();
      return [box.left, box.top, box.width, element.matches(frame) ? 0 : box.height].map(round).join(" ");
    };
    // on the phone a column that follows the pane of the bar moves down by the bar's height, as under a longer page
    const follows = innerWidth < 1024 && window.__unsavedRoom === "list" ? ", .k2-seam, .k2-seam ~ *" : "";
    const before = [...document.querySelectorAll("#root *")]
      // (what is 1 px wide is a text for screen readers)
      .filter(
        (element) =>
          !element.closest(`.k2-unsaved, .k2-fab, .k2-touch-action, .k2-tray${follows}`) && element.getBoundingClientRect().width > 1,
      )
      .map((element) => [element, at(element)] as const);
    return () => {
      for (const [element, place] of before)
        if (element.isConnected && at(element) !== place) return `${name(element)} from ${place} to ${at(element)}`;
      return undefined;
    };
  });
  window.__covered = watch(() => () => {
    const active = document.activeElement;
    const bar = document.querySelector(".k2-unsaved")?.getBoundingClientRect();
    if (!bar || !(active instanceof HTMLElement) || active.closest(".k2-unsaved, [popover]")) return undefined;
    const says = (what: string, box: { top: number; bottom: number }) =>
      box.bottom > bar.top + 0.5
        ? `${what} at ${Math.round(box.top)} to ${Math.round(box.bottom)}, bar at ${Math.round(bar.top)}`
        : undefined;
    const box = active.getBoundingClientRect();
    if (box.height < 400)
      return active.matches(".k2-field *")
        ? says(name(active), (active.closest(".k2-field") ?? active).getBoundingClientRect())
        : undefined;
    if (active instanceof HTMLTextAreaElement) {
      // the line of the caret, counted by the browser in a field of the same width with the text before it
      const copy = active.cloneNode() as HTMLTextAreaElement;
      copy.removeAttribute("id");
      const style = getComputedStyle(active);
      copy.rows = 1;
      copy.style.cssText = `position:fixed;left:0;top:0;visibility:hidden;box-sizing:border-box;height:0;min-height:0;overflow:hidden;border:0;padding:${style.padding};font:${style.font};line-height:${style.lineHeight};white-space:${style.whiteSpace};width:${active.clientWidth}px`;
      copy.value = active.value.slice(0, active.selectionEnd);
      document.body.append(copy);
      const bottom = copy.scrollHeight - Number.parseFloat(style.paddingBottom);
      copy.remove();
      const top = box.top + active.clientTop - active.scrollTop;
      return says("the caret", { top: top + bottom - Number.parseFloat(style.lineHeight), bottom: top + bottom });
    }
    const caret = document.querySelector(".cm-cursor-primary")?.getBoundingClientRect();
    return caret && caret.height > 0 ? says("the caret", caret) : undefined;
  });
};

type Scene = { width: number; page: UnsavedRoomPage; safe?: number; dark?: boolean };
const open = async ({ width, page: scene, safe = 0, dark }: Scene, run: (page: Page) => Promise<void>) => {
  const phone = width < 1024;
  const context = await browser.newContext({
    viewport: { width, height: phone ? 780 : 800 },
    isMobile: phone,
    hasTouch: phone,
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const errors = pageErrors(page);
  try {
    const sheet = css.replaceAll("env(safe-area-inset-bottom, 0px)", `${safe}px`);
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${sheet}</style><style>${testCss}</style></head><body class="k2-ui"${dark ? ' data-theme="dark"' : ""}><div id="root"></div></body></html>`,
    );
    await page.evaluate((name) => Object.assign(window, { __unsavedRoom: name }), scene);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await page.evaluate(watches);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

type At = "top" | "middle" | "end";
/** Scrolls everything that scrolls; the frame after it, so the page has seen it. */
const scrollTo = async (page: Page, at: At) => {
  await page.evaluate((at) => {
    for (const element of document.querySelectorAll<HTMLElement>("#root, #root *"))
      if (element.scrollHeight > element.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(element).overflowY))
        element.scrollTop = { top: 0, middle: (element.scrollHeight - element.clientHeight) / 2, end: element.scrollHeight }[at];
  }, at);
  await settled(page);
};
const count = (page: Page, changes: number) => page.evaluate((changes) => window.__unsavedCount(changes), changes);
const watching = async (page: Page, which: "__still" | "__covered", act: () => Promise<unknown>) => {
  await page.evaluate((which) => window[which].start(), which);
  await act();
  await settled(page);
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  return page.evaluate((which) => window[which].stop(), which);
};

const pages = [
  "sections",
  "card",
  "detail",
  "columns",
  "list",
  "nested",
  "drawn",
  "settings",
  "fill",
  "map",
  "table",
  "search",
  "short",
  "foot",
  "fab",
  "touch",
  "plain",
  "grows",
  "code",
  "editor",
  "pad",
] as const satisfies readonly UnsavedRoomPage[];

for (const width of [1440, 390])
  for (const name of pages)
    test(`${width} px, ${name}: nothing moves when the bar comes or goes, at the top, in the middle and at the end`, async () => {
      await open({ width, page: name }, async (page) => {
        const wrong: string[] = [];
        for (const at of ["top", "middle", "end"] as const) {
          await scrollTo(page, at);
          wrong.push(...(await watching(page, "__still", () => count(page, 1))).map((one) => `${at}, comes: ${one}`));
          // the end with the bar is further down
          await scrollTo(page, at);
          wrong.push(...(await watching(page, "__still", () => count(page, 0))).map((one) => `${at}, goes: ${one}`));
          await scrollTo(page, "top");
        }
        // what the bar's room left in sight went as the page was scrolled away from it
        expect(await page.locator("[data-k2-unsaved-rest]").count()).toBe(0);
        expect(wrong).toEqual([]);
      });
    }, 30_000);

/** The innermost part around the page's content, or the field with the focus, that is scrolled and moves by `by`, as with a wheel. */
const scrollBack = async (page: Page, by: number) => {
  await page.evaluate((by) => {
    const active = document.activeElement;
    const at =
      active && active !== document.body
        ? // (a code field scrolls in itself; what counts is the page around it)
          (active.closest(".k2-field")?.parentElement ?? active)
        : (document.querySelector("[data-port], [data-map], .k2-canvas > *, .k2-pane .k2-field, .k2-table-scroll, .k2-table-phone") ??
          document.body);
    for (let node: Element | null = at; node; node = node.parentElement)
      if (node.scrollTop > 0 && /auto|scroll/.test(getComputedStyle(node).overflowY)) {
        node.scrollBy({ top: -by, behavior: "instant" });
        return;
      }
    throw new Error("nothing is scrolled");
  }, by);
  await settled(page);
};
/** What stands behind the bar at the bottom edge of its column, and where a drawing that fills the pane stands. */
const behindBar = (page: Page) =>
  page.evaluate(() => {
    const bar = document.querySelector<HTMLElement>(".k2-unsaved")!;
    const column = bar.closest(".k2-scroll")!;
    const box = bar.getBoundingClientRect();
    const bottom = Math.min(column.getBoundingClientRect().bottom, innerHeight);
    const at = document
      .elementsFromPoint(box.left + box.width / 2, bottom - 2)
      .find((element) => column.contains(element) && !bar.contains(element));
    const drawing = document.querySelector(".k2-canvas[data-fill]")?.getBoundingClientRect();
    return {
      page: at !== undefined && at !== column,
      drawing: drawing && [drawing.top, drawing.bottom].map(Math.round),
    };
  });

for (const width of [1440, 390])
  for (const name of pages)
    test(`${width} px, ${name}: from the end back up the page reaches the bottom of its column again, behind the bar`, async () => {
      await open({ width, page: name }, async (page) => {
        await count(page, 1);
        await scrollTo(page, "top");
        const before = await behindBar(page);
        // a short form ends above the bar
        expect({ name, page: before.page }).toEqual({ name, page: true });
        const again = async (what: string) => {
          // further than the room at the end, which with a dock is as high as both
          await scrollBack(page, 240);
          expect({ what, ...(await behindBar(page)) }).toEqual({ what, ...before });
        };
        if (name === "short") return;
        await scrollTo(page, "end");
        // where the drawing scrolls by itself it stays where it is, at the end too
        if (name !== "map") expect((await behindBar(page)).drawing).toEqual(before.drawing);
        if (name === "settings") {
          // the list of changes slides over the drawing to its place between the last field and the bar, and goes again
          const [last, changes, bar] = await Promise.all(
            [page.locator(".k2-field").last(), page.locator(".k2-disc"), page.locator(".k2-unsaved")].map((one) => one.boundingBox()),
          );
          expect(last!.y + last!.height).toBeLessThanOrEqual(changes!.y);
          expect(changes!.y + changes!.height).toBeLessThanOrEqual(bar!.y);
        }
        await again("after the end");
        if (!["fill", "pad", "editor", "code", "grows", "plain"].includes(name)) return;
        const text = name === "editor" || name === "pad" ? page.locator(".cm-content") : page.locator("textarea");
        await text.focus();
        await page.keyboard.press("ControlOrMeta+End");
        await page.keyboard.type("Ende");
        await settled(page);
        await again("after writing at the end");
      });
    }, 30_000);

const forms = ["sections", "detail", "columns", "list", "nested", "drawn", "settings", "foot", "fab", "touch"] as const;
for (const width of [1440, 390])
  for (const name of forms)
    test(`${width} px, ${name}: the field with the focus stands above the bar, by key, press and the first change`, async () => {
      await open({ width, page: name }, async (page) => {
        const wrong: string[] = [];
        const found = async (what: string, act: () => Promise<unknown>) => {
          wrong.push(...(await watching(page, "__covered", act)).map((one) => `${what}: ${one}`));
          // and not over the window, once the page rests: WebKit gives a field the focus a frame before it scrolls there
          const bottom = await page.evaluate(() => document.activeElement?.closest(".k2-field")?.getBoundingClientRect().bottom ?? 1);
          if (bottom <= 0) wrong.push(`${what}: ${Math.round(-bottom)} px over the window`);
        };
        const fields = page.locator(".k2-field input:visible");
        const last = page.getByRole("textbox", { name: "Letztes Feld" });
        // the first change brings the bar over the field: each one that stands at the bottom of the window
        for (const place of [0, 30, 60]) {
          await scrollTo(page, "top");
          const target = await page.evaluate((place) => {
            const inputs = [...document.querySelectorAll<HTMLInputElement>(".k2-field input")];
            const low = inputs
              .filter((input) => input.getBoundingClientRect().bottom < innerHeight - place && input.type === "text")
              .at(-1)!;
            low.focus({ preventScroll: true });
            return inputs.indexOf(low);
          }, place);
          expect(target).toBeGreaterThan(0);
          await found(`first change, ${place}`, () => page.keyboard.type("x"));
          await count(page, 0);
          await settled(page);
        }
        // Tab goes through the whole form and back, the bar shown
        await count(page, 1);
        await scrollTo(page, "top");
        await fields.first().focus();
        const presses = (await fields.count()) + 4;
        await found("Tab", async () => {
          for (let press = 0; press < presses; press++) await page.keyboard.press("Tab");
        });
        await scrollTo(page, "end");
        await last.focus();
        await found("Shift+Tab", async () => {
          for (let press = 0; press < presses; press++) await page.keyboard.press("Shift+Tab");
        });
        // a press on what shows of a field under the bar's upper edge (Chromium gives a tap less than 16 px above the bar
        // to the bar)
        for (const share of [width < 1024 ? 0.5 : 0.25, 0.75]) {
          await scrollTo(page, "top");
          await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
          const spot = await page.evaluate((share) => {
            const bar = document.querySelector(".k2-unsaved")!.getBoundingClientRect();
            const scroller = [...document.querySelectorAll<HTMLElement>("#root *")].findLast(
              (element) =>
                element.contains(document.querySelector(".k2-field")) &&
                element.scrollHeight > element.clientHeight + 1 &&
                /auto|scroll/.test(getComputedStyle(element).overflowY),
            )!;
            const input = [...document.querySelectorAll<HTMLInputElement>(".k2-field input")]
              .filter((input) => input.type === "text")
              .find((input) => input.getBoundingClientRect().top > bar.top)!;
            // so much of the field stands under the bar's upper edge
            const box = input.getBoundingClientRect();
            scroller.scrollTop += box.top - bar.top + box.height * share;
            const now = input.getBoundingClientRect();
            return { x: now.left + 8, y: now.top + 3 };
          }, share);
          await settled(page);
          await (width < 1024 ? page.touchscreen.tap(spot.x, spot.y) : page.mouse.click(spot.x, spot.y));
          // (a tap becomes a click only after the touch, so the focus may come later than the call returns)
          await page.waitForFunction(() => document.activeElement?.tagName === "INPUT");
          await settled(page);
          await found(`press, ${share}`, () => page.keyboard.type("x"));
        }
        // the browser's own jump to a field that is not valid, from no field: one with the focus may have been scrolled away
        for (const at of ["top", "middle"] as const) {
          await scrollTo(page, at);
          await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
          await found(`invalid, ${at}`, () =>
            last.evaluate((input: HTMLInputElement) => {
              input.setCustomValidity("Fehlt noch.");
              input.reportValidity();
            }),
          );
          expect(await last.evaluate((input) => document.activeElement === input)).toBe(true);
        }
        await last.evaluate((input: HTMLInputElement) => input.setCustomValidity(""));
        // at the end the last field stands above the bar, and a failure makes the bar higher over it
        await scrollTo(page, "end");
        const low = (await page.locator(".k2-field").last().boundingBox())!;
        expect(low.y + low.height).toBeLessThanOrEqual((await page.locator(".k2-unsaved").boundingBox())!.y);
        await last.focus();
        await page.evaluate(() =>
          window.__unsavedFail("Der Server nimmt gerade keine Änderungen an. Bitte versuche es in einem Moment noch einmal."),
        );
        await page.locator('.k2-unsaved [data-variant="primary"]').evaluate((button: HTMLButtonElement) => button.click());
        await page.locator(".k2-unsaved[data-failed]").waitFor();
        await settled(page);
        await found("failed", () => page.keyboard.type("x"));
        expect(wrong).toEqual([]);
      });
    }, 60_000);

// A long table scrolls by itself, or with the page: under a search, and as rows on the phone. Whichever it is, its end keeps the
// room, also when the window gets narrower or wider while the bar stands there.
for (const width of [1440, 390])
  for (const name of ["table", "search"] as const)
    test(`${width} px, ${name}: scrolled to the end, the last row stands above the bar, also at the other width`, async () => {
      await open({ width, page: name }, async (page) => {
        await count(page, 1);
        for (const now of [width, width === 1440 ? 390 : 1440]) {
          await page.setViewportSize({ width: now, height: 780 });
          await settled(page);
          // (a windowed list learns the height of its rows on the way, so its end can move once)
          await scrollTo(page, "end");
          await scrollTo(page, "end");
          const last = (await page.getByText("Artikel 200", { exact: true }).filter({ visible: true }).boundingBox())!;
          const bar = (await page.locator(".k2-unsaved").boundingBox())!;
          expect({ now, above: last.y + last.height <= bar.y, near: bar.y - last.y < 120 }).toEqual({ now, above: true, near: true });
        }
      });
    }, 30_000);

for (const width of [1440, 390])
  test(`${width} px: a list and a calendar open at a field above the bar`, async () => {
    await open({ width, page: "sections" }, async (page) => {
      const wrong: string[] = [];
      for (const label of ["Ton", "Fällig"]) {
        await count(page, 1);
        await page.evaluate((label) => {
          const field = [...document.querySelectorAll(".k2-field")].find((field) => field.textContent?.includes(label))!;
          const column = document.querySelector<HTMLElement>(".k2-pane > .k2-scroll")!;
          const control = field.querySelector<HTMLElement>(".k2-input, button, input")!.getBoundingClientRect();
          column.scrollTop += control.top + 20 - document.querySelector(".k2-unsaved")!.getBoundingClientRect().top;
        }, label);
        await settled(page);
        const field = page.locator(".k2-field", { hasText: label }).first();
        const button = label === "Ton" ? field.locator("button, [role=combobox]").first() : field.getByRole("button").last();
        const box = (await button.boundingBox())!;
        const bar = (await page.locator(".k2-unsaved").boundingBox())!;
        expect(box.y).toBeLessThan(bar.y);
        await (width < 1024 ? page.touchscreen.tap(box.x + 10, box.y + 5) : page.mouse.click(box.x + 10, box.y + 5));
        const list = page.locator("[popover]:popover-open").first();
        await list.waitFor();
        await settled(page);
        const now = await page.evaluate((label) => {
          const field = [...document.querySelectorAll(".k2-field")]
            .find((field) => field.textContent?.includes(label))!
            .getBoundingClientRect();
          const control = [...document.querySelectorAll(".k2-field")]
            .find((field) => field.textContent?.includes(label))!
            .querySelector(".k2-input, button")!
            .getBoundingClientRect();
          const open = document.querySelector("[popover]:popover-open")!.getBoundingClientRect();
          const bar = document.querySelector(".k2-unsaved")!.getBoundingClientRect();
          return {
            field: field.bottom <= bar.top + 0.5,
            // at the control, above or below it
            gap: Math.round(Math.max(open.top - control.bottom, control.top - open.bottom)),
          };
        }, label);
        if (!now.field || (width >= 1024 && now.gap > 12)) wrong.push(`${label}: ${JSON.stringify(now)}`);
        await page.keyboard.press("Escape");
        await count(page, 0);
        await settled(page);
      }
      expect(wrong).toEqual([]);
    });
  }, 30_000);

for (const width of [1440, 390])
  for (const name of ["fill", "plain", "grows", "code", "editor", "pad"] as const)
    test(`${width} px, ${name}: in a text longer than the window the line with the caret stays above the bar`, async () => {
      await open({ width, page: name }, async (page) => {
        const wrong: string[] = [];
        const found = async (what: string, act: () => Promise<unknown>) =>
          void wrong.push(...(await watching(page, "__covered", act)).map((one) => `${what}: ${one}`));
        // the caret goes where the bar will come
        const text = name === "editor" || name === "pad" ? page.locator(".cm-content") : page.locator("textarea");
        const box = (await text.boundingBox())!;
        const at = { x: box.x + 60, y: (page.viewportSize()?.height ?? 0) - 30 };
        await (width < 1024 ? page.touchscreen.tap(at.x, at.y) : page.mouse.click(at.x, at.y));
        await settled(page);
        await found("first change", () => page.keyboard.type("x"));
        await page.locator(".k2-unsaved").waitFor();
        const press = (key: string, times: number) => async () => {
          for (let index = 0; index < times; index++) await page.keyboard.press(key);
        };
        await found("ArrowDown", press("ArrowDown", 12));
        await found("Enter", press("Enter", 6));
        await found("typing", () => page.keyboard.type("noch ein Satz, der lang genug ist, dass er auf dem Telefon umbricht"));
        // ten lines, copied where the caret is
        await press("Shift+ArrowUp", 10)();
        await page.keyboard.press("ControlOrMeta+c");
        await page.keyboard.press("ArrowRight");
        await settled(page);
        await found("paste", press("ControlOrMeta+v", 2));
        await found("Backspace", press("Backspace", 10));
        await found("the end of the text", () => page.keyboard.press("ControlOrMeta+End"));
        await found("ArrowUp", press("ArrowUp", 5));
        await found("ArrowDown at the end", press("ArrowDown", 8));
        await found("typing at the end", () => page.keyboard.type("Ende"));
        expect(wrong).toEqual([]);
      });
    }, 60_000);

// Once somebody has scrolled away from the field they last wrote in, the page is theirs: it stays there until they
// write again or go to a field, whatever else happens to the pointer, the window or the bar.
for (const width of [1440, 390])
  for (const name of [
    "sections",
    "detail",
    "columns",
    "list",
    "nested",
    "drawn",
    "settings",
    "touch",
    "fill",
    "plain",
    "grows",
    "code",
    "editor",
    "pad",
  ] as const)
    test(`${width} px, ${name}: the page stays where somebody has scrolled it, until they write again`, async () => {
      await open({ width, page: name }, async (page) => {
        const text = ["fill", "plain", "grows", "code"].includes(name)
          ? page.locator("textarea")
          : ["editor", "pad"].includes(name)
            ? page.locator(".cm-content")
            : undefined;
        await scrollTo(page, text ? "top" : "middle");
        if (text) {
          const box = (await text.boundingBox())!;
          const at = { x: box.x + 60, y: (page.viewportSize()?.height ?? 0) - 130 };
          await (width < 1024 ? page.touchscreen.tap(at.x, at.y) : page.mouse.click(at.x, at.y));
          for (let line = 0; line < 14; line++) await page.keyboard.press("ArrowDown");
        } else {
          // settled: `scrollTo` has waited, and the tap above belongs to the other branch
          await page.evaluate(() =>
            [...document.querySelectorAll<HTMLInputElement>(".k2-field input")]
              .filter((input) => input.type === "text" && input.getBoundingClientRect().bottom < innerHeight - 100)
              .at(-1)!
              .focus({ preventScroll: true }),
          );
        }
        await page.keyboard.type("x");
        await page.locator(".k2-unsaved").waitFor();
        await count(page, 9);
        await settled(page);
        const places = () =>
          page.evaluate(() =>
            [document.scrollingElement!, ...document.querySelectorAll("#root *")]
              .filter((element) => element.scrollTop > 0 && !element.matches("input"))
              .map((element) => `${element.className} ${Math.round(element.scrollTop)}`),
          );
        /** The person's scroll until the field is 40 px under the bar, with what the pointer does around it; it ends with the pointer up. */
        const scrollAway = (how: "wheel" | "scrollbar" | "finger") =>
          page.evaluate(async (how) => {
            const active = document.activeElement!;
            const bar = document.querySelector(".k2-unsaved")!.getBoundingClientRect();
            const low = (document.querySelector(".cm-cursor-primary") ?? active.closest(".k2-field") ?? active).getBoundingClientRect();
            // of a text field longer than the window only the browser knows the caret: it stands right above the bar
            const by = low.height < 400 ? Math.max(120, bar.top - low.bottom + 40) : 120;
            let scroller = active;
            while (!(scroller.scrollTop > 0 && /auto|scroll/.test(getComputedStyle(scroller).overflowY)))
              if (scroller.parentElement) scroller = scroller.parentElement;
              else throw new Error("nothing is scrolled");
            const tell = (type: string, on: Element) =>
              on.dispatchEvent(new (type.startsWith("pointer") ? PointerEvent : MouseEvent)(type, { bubbles: true, cancelable: true }));
            const frame = () => new Promise((done) => requestAnimationFrame(done));
            // a scrollbar belongs to what it scrolls; a finger may start on the field itself
            const on = how === "finger" ? active : scroller;
            if (how !== "wheel") tell("pointerdown", on);
            if (how === "finger") {
              await frame();
              tell("pointercancel", on);
            }
            for (let step = 0; step < 4; step++) {
              scroller.scrollBy({ top: -by / 4, behavior: "instant" });
              await frame();
            }
            if (how === "scrollbar") {
              tell("pointerup", on);
              tell("mouseup", on);
            }
            await frame();
            await frame();
            await frame();
          }, how);
        const wrong: string[] = [];
        for (const how of ["wheel", "scrollbar", "finger"] as const) {
          const start = await places();
          await scrollAway(how);
          const there = await places();
          if (there.join() === start.join()) wrong.push(`${how}: did not scroll`);
          const stays = async (what: string, act: () => Promise<unknown>) => {
            await act();
            await settled(page);
            await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
            const now = await places();
            if (now.join() !== there.join()) wrong.push(`${how}, ${what}: from ${there.join()} to ${now.join()}`);
          };
          const moved = await page.evaluate(() => {
            const active = document.activeElement!;
            const bar = document.querySelector(".k2-unsaved")!.getBoundingClientRect();
            const box = (document.querySelector(".cm-cursor-primary") ?? active.closest(".k2-field") ?? active).getBoundingClientRect();
            return box.bottom > bar.top;
          });
          if (!moved) wrong.push(`${how}: the field did not go under the bar`);
          await stays("10 changes", () => count(page, 10));
          await stays("120 changes", () => count(page, 120));
          await stays("9 changes", () => count(page, 9));
          const { width: wide, height } = page.viewportSize()!;
          await stays("a lower window", () => page.setViewportSize({ width: wide, height: height - 2 }));
          // (a long text wraps elsewhere then, and WebKit scrolls a part of the way to the field by itself)
          if (!text && browserName === "chromium")
            await stays("a narrower window", () => page.setViewportSize({ width: wide - 20, height }));
          await stays("the window as before", () => page.setViewportSize({ width: wide, height }));
          await stays("a click on the page", () =>
            page.evaluate(() => {
              for (const type of ["pointerdown", "pointerup", "mouseup"])
                document.querySelector(".k2-ws-main")!.dispatchEvent(new MouseEvent(type, { bubbles: true }));
            }),
          );
          // and comes back with the next letter
          await page.keyboard.type("x");
          await settled(page);
          wrong.push(...(await watching(page, "__covered", async () => {})).map((one) => `${how}, written: ${one}`));
        }
        expect(wrong).toEqual([]);
      });
    }, 60_000);

test("390 px: with a safe area and with the keyboard up the field stays above the bar, and the last one stands above it at the end", async () => {
  await open({ width: 390, page: "sections", safe: 34 }, async (page) => {
    await count(page, 1);
    await scrollTo(page, "end");
    const bar = (await page.locator(".k2-unsaved").boundingBox())!;
    const last = (await page.locator(".k2-field").last().boundingBox())!;
    expect(780 - (bar.y + bar.height)).toBe(16 + 34);
    expect(Math.round(bar.y - (last.y + last.height))).toBeGreaterThanOrEqual(12);
    await page.getByRole("textbox", { name: "Letztes Feld" }).focus();
    expect(
      await watching(page, "__covered", async () => {
        await page.setViewportSize({ width: 390, height: 420 });
        await settled(page);
        await page.keyboard.type("x");
      }),
    ).toEqual([]);
  });
}, 30_000);

test("Save at the end of the page leaves the page and the empty room in place, and the room goes as somebody scrolls up", async () => {
  await open({ width: 1440, page: "sections" }, async (page) => {
    await page.getByRole("textbox", { name: "Feld 1", exact: true }).fill("x");
    const column = page.locator(".k2-pane > .k2-scroll");
    const height = () => column.evaluate((element) => element.scrollHeight);
    await count(page, 0);
    await settled(page);
    const without = await height();
    await count(page, 1);
    await scrollTo(page, "end");
    const save = page.locator(".k2-unsaved").getByRole("button", { name: "Speichern" });
    expect(await watching(page, "__still", () => save.click())).toEqual([]);
    expect(await page.locator(".k2-unsaved").count()).toBe(0);
    expect(await height()).toBeGreaterThan(without);
    await page.mouse.move(400, 300);
    await page.mouse.wheel(0, -30);
    await settled(page);
    await page.mouse.wheel(0, -300);
    await settled(page);
    expect(await height()).toBe(without);
  });
}, 30_000);

// An app's own drawing may stand on a ground of its own, which ends with the page: the room under it goes on in that
// colour, or a bare strip would stand behind the bar at the end.
for (const width of [1440, 390])
  for (const name of ["card", "list"] as const)
    test(`${width} px, ${name}: the ground of the page goes on behind the bar at the end too, in both themes`, async () => {
      await open({ width, page: name }, async (page) => {
        await count(page, 1);
        // the place without the bar's soft shadow
        await page.addStyleTag({ content: ".k2-unsaved { opacity: 0; }" });
        for (const theme of ["light", "dark"]) {
          await page.evaluate((theme) => {
            document.body.dataset.theme = theme;
          }, theme);
          for (const at of ["middle", "end"] as const) {
            await scrollTo(page, at);
            const place = await page.evaluate(() => {
              const pane = document.querySelector("[data-ground]")!.closest(".k2-pane")!.getBoundingClientRect();
              const bar = document.querySelector(".k2-unsaved")!.getBoundingClientRect();
              return { x: pane.left + 6, y: bar.top - 40, height: Math.min(pane.bottom, innerHeight) - 4 - bar.top + 40 };
            });
            const picture = (await page.screenshot({ clip: { ...place, width: 1 } })).toString("base64");
            const colours = await page.evaluate(async (picture) => {
              const image = new Image();
              image.src = `data:image/png;base64,${picture}`;
              await image.decode();
              const canvas = document.createElement("canvas");
              canvas.width = image.width;
              canvas.height = image.height;
              const context = canvas.getContext("2d")!;
              context.drawImage(image, 0, 0);
              const data = context.getImageData(0, 0, 1, image.height).data;
              return [...new Set(Array.from({ length: image.height }, (_, y) => [...data.slice(y * 4, y * 4 + 3)].join(" ")))];
            }, picture);
            expect({ theme, at, colours: colours.length }).toEqual({ theme, at, colours: 1 });
          }
        }
      });
    }, 30_000);

if (shots)
  for (const width of [1440, 390])
    for (const dark of [false, true])
      test(`pictures of the long card, ${width} px${dark ? ", dark" : ""}`, async () => {
        await open({ width, page: "card", dark }, async (page) => {
          await count(page, 1);
          for (const at of ["middle", "end"] as const) {
            await scrollTo(page, at);
            await page.screenshot({ path: `${shots}/card-${width}-${at}${dark ? "-dark" : ""}-${browserName}.png` });
          }
        });
      }, 30_000);
