import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-unsaved-bar.client";
import { measureV2Layout } from "./testing";

// The floating bar of a settings form's unsaved changes (look rule 12) on test/v2-unsaved-bar.client.tsx, a long
// form in one pane, at 1440 and 390 px, in Chromium and WebKit: it comes with the first change and goes when the form
// is back at its stored values, nothing moves when it comes, it covers no last row, Verwerfen and Escape go back, a
// failed save keeps it with the reason, and leaving the page with changes asks first.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
/** `CLOUD_UNSAVED_BAR_SHOTS=<dir>` also saves light pictures of the bar, at the end of the column and while it scrolls. */
const shots = process.env.CLOUD_UNSAVED_BAR_SHOTS;
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
let canvasClient: string;
beforeAll(async () => {
  [client, canvasClient, browser] = await Promise.all([
    bundleV2Entry("v2-unsaved-bar.client.tsx", "dom"),
    bundleV2Entry("v2-unsaved-canvas.client.tsx", "dom"),
    launchBrowser(),
  ]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const open = async (width: number, run: (page: Page) => Promise<void>, script?: string) => {
  const phone = width < 1024;
  const context = await browser.newContext({ viewport: { width, height: 800 }, isMobile: phone, hasTouch: phone });
  const page = await context.newPage();
  page.setDefaultTimeout(4000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: script ?? client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

const bar = (page: Page) => page.getByRole("region", { name: "Ungespeicherte Änderungen" });
const field = (page: Page, name: string) => page.getByRole("textbox", { name, exact: true });
/** The boxes of the form's fields, to tell whether anything moved. */
const fields = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll(".k2-field")].map((element) => {
      const box = element.getBoundingClientRect();
      return [Math.round(box.left), Math.round(box.top), Math.round(box.width), Math.round(box.height)];
    }),
  );

for (const width of [1440, 390]) {
  test(`${width} px: the first change brings the bar without moving anything, and changing it back takes it away`, async () => {
    await open(width, async (page) => {
      expect(await bar(page).count()).toBe(0);
      const before = await fields(page);
      await field(page, "Name").fill("Mira S.");
      await settled(page);
      await bar(page).waitFor();
      // the one look of the floating bars (floating-bars.browser.test.ts): their surface (the app's colour made dark enough
      // for white), white for words and dot, the count in bold
      const look = await page.evaluate(() => {
        const unsaved = document.querySelector(".k2-unsaved")!;
        const dot = unsaved.querySelector(".k2-dot");
        const probe = document.createElement("i");
        probe.style.color = "var(--k2-bar-bg)";
        unsaved.append(probe);
        const surface = getComputedStyle(probe).color;
        probe.remove();
        return {
          text: unsaved.querySelector(".k2-unsaved-text")?.textContent,
          bold: unsaved.querySelector(".k2-unsaved-text > b")?.textContent,
          background: getComputedStyle(unsaved).backgroundColor === surface,
          ink: getComputedStyle(unsaved).color,
          dot: dot ? getComputedStyle(dot).backgroundColor === getComputedStyle(unsaved).color : null,
        };
      });
      expect(look).toEqual({
        text: "1 Änderung nicht gespeichert",
        bold: "1 Änderung",
        background: true,
        ink: "rgb(255, 255, 255)",
        dot: true,
      });
      // the count is never cut; "nicht gespeichert" stands beside it where it fits (not beside both buttons at 390)
      expect(
        await page.evaluate(() => {
          const text = document.querySelector(".k2-unsaved-text")!.getBoundingClientRect();
          const count = document.querySelector(".k2-unsaved-text > b")!.getBoundingClientRect();
          const more = document.querySelector(".k2-unsaved-more")!.getBoundingClientRect();
          const inside = (box: DOMRect) => box.top >= text.top - 0.5 && box.bottom <= text.bottom + 0.5 && box.right <= text.right + 0.5;
          return { count: inside(count), more: inside(more) };
        }),
      ).toEqual({ count: true, more: width >= 600 });
      expect(await fields(page)).toEqual(before);
      const layout = await measureV2Layout(page, { root: "[data-k2-workspace]" });
      expect(layout.problems).toEqual([]);
      await field(page, "Name").fill("Mira Solberg");
      await settled(page);
      expect(await bar(page).count()).toBe(0);
    });
  }, 30_000);

  test(`${width} px: the bar stands at the bottom of the pane, in the middle or across it, and covers no last row`, async () => {
    await open(width, async (page) => {
      await field(page, "Name").fill("Mira S.");
      await settled(page);
      await bar(page).waitFor();
      const geometry = async () =>
        page.evaluate(() => {
          const pane = document.querySelector(".k2-pane")!.getBoundingClientRect();
          const column = document.querySelector(".k2-pane > .k2-scroll")!.getBoundingClientRect();
          const unsaved = document.querySelector(".k2-unsaved")!.getBoundingClientRect();
          const fieldsNow = [...document.querySelectorAll(".k2-field")];
          const last = fieldsNow[fieldsNow.length - 1]!.getBoundingClientRect();
          return { pane, column, unsaved, last };
        });
      let { pane, column, unsaved } = await geometry();
      // at the bottom of the pane, in a room of its own: the column ends 12 px above it, so it covers nothing
      expect(Math.round(pane.bottom - unsaved.bottom)).toBe(width < 600 ? 16 : 22);
      expect(Math.round(unsaved.top - column.bottom)).toBeGreaterThanOrEqual(12);
      if (width < 600) {
        expect(Math.round(unsaved.left - pane.left)).toBe(12);
        expect(Math.round(pane.right - unsaved.right)).toBe(12);
      } else expect(Math.abs(unsaved.left + unsaved.width / 2 - (pane.left + pane.width / 2))).toBeLessThanOrEqual(1);
      if (shots) await page.screenshot({ path: `${shots}/unsaved-bar-${width}-scrolling.png` });
      // scrolled to the end, the last field stands above it
      await page.evaluate(() => {
        const scroll = document.querySelector(".k2-pane > .k2-scroll")!;
        scroll.scrollTop = scroll.scrollHeight;
      });
      await settled(page);
      let last: DOMRect;
      ({ pane, column, unsaved, last } = await geometry());
      expect(last.bottom).toBeLessThanOrEqual(column.bottom);
      expect(column.bottom).toBeLessThanOrEqual(unsaved.top);
      expect(Math.round(pane.bottom - unsaved.bottom)).toBe(width < 600 ? 16 : 22);
      if (shots) await page.screenshot({ path: `${shots}/unsaved-bar-${width}-end.png` });
    });
  }, 30_000);
}

// On the narrowest phones (#5498) the count did not fit beside both buttons and was cut ("1 Änderu" at 320 px). Below
// 380 px of its pane the bar breaks into two lines: the count whole across it, the buttons whole under it at its end,
// and the column keeps that taller room free, so the bar still covers no last row.
for (const [width, changes] of [
  [320, 1],
  [360, 11],
  [390, 11],
] as const)
  test(`${width} px: ${changes === 1 ? "1 Änderung" : `${changes} Änderungen`} stands whole, both buttons too, and the bar covers no last row`, async () => {
    await open(width, async (page) => {
      await field(page, "Name").fill("Mira S.");
      for (let index = 1; index < changes; index++) await field(page, `Hinweis ${index}`).fill(`Neu ${index}`);
      await settled(page);
      await bar(page).waitFor();
      const found = await page.evaluate(() => {
        const unsaved = document.querySelector<HTMLElement>(".k2-unsaved")!;
        const count = unsaved.querySelector<HTMLElement>(".k2-unsaved-text > b")!;
        const text = unsaved.querySelector<HTMLElement>(".k2-unsaved-text")!;
        const buttons = [...unsaved.querySelectorAll<HTMLElement>(".k2-btn")];
        const box = (element: Element) => element.getBoundingClientRect();
        return {
          count: count.textContent,
          // whole: the count's words within the place its line gives it
          countWhole: count.scrollWidth <= text.clientWidth && box(count).right <= box(text).right + 0.5,
          buttonsWhole: buttons.map((button) => button.scrollWidth <= button.clientWidth),
          // the lines by the middles of the count and the buttons (they differ in height)
          lines: new Set([text, ...buttons].map((element) => Math.round(box(element).top + box(element).height / 2))).size,
          buttonsAtEnd: Math.round(box(unsaved).right - 8 - box(buttons[buttons.length - 1]!).right),
          pane: box(document.querySelector(".k2-pane")!),
          column: box(document.querySelector(".k2-pane > .k2-scroll")!),
          unsaved: box(unsaved),
        };
      });
      expect(found.count).toBe(changes === 1 ? "1 Änderung" : `${changes} Änderungen`);
      expect(found.countWhole).toBe(true);
      expect(found.buttonsWhole).toEqual([true, true]);
      // two lines below 380 px, one line at 390
      expect(found.lines).toBe(width < 380 ? 2 : 1);
      expect(found.buttonsAtEnd).toBe(0);
      expect(Math.round(found.pane.bottom - found.unsaved.bottom)).toBe(16);
      expect(Math.round(found.unsaved.top - found.column.bottom)).toBeGreaterThanOrEqual(12);
      expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
      if (shots) await page.screenshot({ path: `${shots}/unsaved-bar-${width}-${changes}.png` });
    });
  }, 30_000);

// Grids' record draws its form in a Canvas (design QA round 35): the bar stood over the last field, "E-Rechnung", until
// the pane was scrolled to its end. Now the column ends above the bar's room: whatever is in sight is never under the
// bar, and scrolled to the end the last field stands whole above it, at 1440 and 390 px.
for (const width of [1440, 390])
  test(`${width} px: in a pane that draws its form in a Canvas the bar covers no field, and the last one is reachable above it`, async () => {
    await open(
      width,
      async (page) => {
        await field(page, "Angabe 1").fill("x");
        await settled(page);
        await bar(page).waitFor();
        const read = () =>
          page.evaluate(() => {
            const column = document.querySelector(".k2-pane > .k2-scroll")!.getBoundingClientRect();
            const unsaved = document.querySelector(".k2-unsaved")!.getBoundingClientRect();
            // what of a field is in sight (the column clips the rest) and lies under the bar
            const covered = [...document.querySelectorAll(".k2-field")].filter((element) => {
              const box = element.getBoundingClientRect();
              const top = Math.max(box.top, column.top);
              const bottom = Math.min(box.bottom, column.bottom);
              return bottom > top && bottom > unsaved.top && top < unsaved.bottom;
            }).length;
            const all = document.querySelectorAll<HTMLElement>(".k2-field");
            const last = all[all.length - 1]!;
            return { covered, column: column.bottom, bar: unsaved.top, last: last.getBoundingClientRect().bottom };
          });
        let found = await read();
        expect(found.covered).toBe(0);
        expect(found.column).toBeLessThanOrEqual(found.bar);
        // the last field: the keyboard reaches it, and what is in sight of it is never under the bar (how far an engine
        // scrolls a field it focuses is the engine's)
        await field(page, "E-Rechnung").focus();
        await settled(page);
        expect(await page.evaluate(() => document.activeElement?.closest(".k2-field")?.textContent)).toContain("E-Rechnung");
        found = await read();
        expect(found.covered).toBe(0);
        // scrolled to the end, the whole last field stands above the bar
        await page.evaluate(() => {
          const scroll = document.querySelector(".k2-pane > .k2-scroll")!;
          scroll.scrollTop = scroll.scrollHeight;
        });
        await settled(page);
        found = await read();
        expect(found.covered).toBe(0);
        expect(found.last).toBeLessThanOrEqual(found.column);
        expect((await measureV2Layout(page)).problems).toEqual([]);
      },
      canvasClient,
    );
  }, 30_000);

test("Verwerfen and Escape go back to the stored values; Escape asks first when more than one change would go", async () => {
  await open(1440, async (page) => {
    await field(page, "Name").fill("Mira S.");
    await field(page, "Hinweis 1").fill("Montags keine Außentermine");
    await settled(page);
    expect(await bar(page).innerText()).toContain("2 Änderungen");
    await bar(page).getByRole("button", { name: "Verwerfen" }).click();
    await settled(page);
    expect(await bar(page).count()).toBe(0);
    expect(await field(page, "Name").inputValue()).toBe("Mira Solberg");
    expect(await field(page, "Hinweis 1").inputValue()).toBe("");

    // one change: Escape in the field goes back at once
    await field(page, "Name").fill("Mira S.");
    await settled(page);
    await page.keyboard.press("Escape");
    await settled(page);
    expect(await bar(page).count()).toBe(0);
    expect(await field(page, "Name").inputValue()).toBe("Mira Solberg");

    // two changes: Escape asks; "Abbrechen" keeps them, "Verwerfen" lets them go
    await field(page, "Name").fill("Mira S.");
    await field(page, "Hinweis 2").fill("Kurz antworten");
    await settled(page);
    await page.keyboard.press("Escape");
    const question = page.getByRole("alertdialog", { name: "2 Änderungen verwerfen?" });
    await question.waitFor();
    await question.getByRole("button", { name: "Abbrechen" }).click();
    await settled(page);
    expect(await bar(page).innerText()).toContain("2 Änderungen");
    await page.keyboard.press("Escape");
    await question.waitFor();
    await question.getByRole("button", { name: "Verwerfen" }).click();
    await settled(page);
    expect(await bar(page).count()).toBe(0);
    expect(await field(page, "Hinweis 2").inputValue()).toBe("");
  });
}, 30_000);

test("Speichern stores the values; a failed save keeps the bar with the reason, and Erneut versuchen saves", async () => {
  await open(1440, async (page) => {
    await field(page, "Name").fill("Mira S.");
    await settled(page);
    await page.evaluate(() => {
      window.__saveFails = true;
    });
    await bar(page).getByRole("button", { name: "Speichern" }).click();
    const failure = bar(page).getByRole("alert");
    await failure.waitFor();
    expect(await failure.innerText()).toBe("Nicht gespeichert: Verbindung unterbrochen.");
    expect(await bar(page).locator(".k2-dot").getAttribute("data-status")).toBe("bad");
    expect(await field(page, "Name").inputValue()).toBe("Mira S.");
    expect(await page.evaluate(() => window.__saves)).toEqual([]);

    await page.evaluate(() => {
      window.__saveFails = false;
    });
    await bar(page).getByRole("button", { name: "Erneut versuchen" }).click();
    await bar(page).waitFor({ state: "detached" });
    const saves = await page.evaluate(() => window.__saves as Record<string, unknown>[]);
    expect(saves.map((value) => value.name)).toEqual(["Mira S."]);
    // the saved value is the stored one now: the old name is a change
    await field(page, "Name").fill("Mira Solberg");
    await settled(page);
    expect(await bar(page).innerText()).toContain("1 Änderung");
  });
}, 30_000);

test("the reason of a failed save goes with it: a later save and the next change do not show it", async () => {
  await open(1440, async (page) => {
    const save = (name: string) => bar(page).getByRole("button", { name });
    const slow = (fails: boolean) =>
      page.evaluate((value) => {
        window.__saveFails = value;
        window.__saveMs = 400;
      }, fails);
    // typed back while the save that fails runs: nothing is open, so the reason has no place any more
    await slow(true);
    await field(page, "Name").fill("Mira S.");
    await save("Speichern").click();
    await field(page, "Name").fill("Mira Solberg");
    await bar(page).waitFor({ state: "detached" });
    await field(page, "Name").fill("Mira S.");
    await save("Speichern").waitFor();
    expect(await bar(page).getByRole("alert").count()).toBe(0);

    // a retry that succeeds while somebody types on: the new change is open, not failed
    await save("Speichern").click();
    await bar(page).getByRole("alert").waitFor();
    await slow(false);
    await save("Erneut versuchen").click();
    await field(page, "Name").fill("Mira");
    await save("Speichern").waitFor();
    expect(await bar(page).getByRole("alert").count()).toBe(0);
    expect(await field(page, "Name").inputValue()).toBe("Mira");
    expect(await page.evaluate(() => window.__saves?.length)).toBe(1);
  });
}, 30_000);

/** The boxes of Verwerfen and the save button, rounded to whole pixels. */
type Box = { left: number; top: number; right: number; bottom: number };
const buttonBoxes = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll(".k2-unsaved > .k2-btn")].map((button) => {
      const box = button.getBoundingClientRect();
      return { left: Math.round(box.left), top: Math.round(box.top), right: Math.round(box.right), bottom: Math.round(box.bottom) };
    }),
  );
const covers = (outer: Box, inner: Box) =>
  outer.left <= inner.left && outer.right >= inner.right && outer.top <= inner.top && outer.bottom >= inner.bottom;
const meets = (one: Box, other: Box) =>
  one.left < other.right && other.left < one.right && one.top < other.bottom && other.top < one.bottom;

// #6199: the reason of a failure is longer than the count it replaces. The bar keeps the room the count gave it (the
// reason is cut, whole in the alert), so the pointer that pressed Speichern stays on the button, now Erneut versuchen,
// and Verwerfen never comes under it; a retry that fails again moves neither button, also while it runs.
for (const width of [1440, 390])
  test(`${width} px: a failed save keeps the pointer on its button, and a failed retry moves neither button`, async () => {
    await open(width, async (page) => {
      await field(page, "Name").fill("Mira S.");
      await settled(page);
      await bar(page).waitFor();
      const [, save] = await buttonBoxes(page);
      await page.evaluate(() => {
        window.__saveFails = true;
      });
      await bar(page).getByRole("button", { name: "Speichern" }).click();
      await bar(page).getByRole("alert").waitFor();
      await settled(page);
      const failed = await buttonBoxes(page);
      // pictures with a ring where the pointer pressed, before the checks, so they show a broken bar too
      const ring = (box: Box) =>
        page.evaluate(
          ({ x, y }) => {
            document.querySelector("#k2-press")?.remove();
            const mark = document.createElement("i");
            mark.id = "k2-press";
            mark.style.cssText = `position:fixed;left:${x - 9}px;top:${y - 9}px;width:14px;height:14px;border:2px solid #e11d48;border-radius:50%;z-index:2147483647;pointer-events:none`;
            document.body.append(mark);
          },
          { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 },
        );
      if (shots) {
        await ring(save!);
        await page.screenshot({ path: `${shots}/unsaved-bar-${width}-failed.png` });
      }
      expect(covers(failed[1]!, save!)).toBe(true);
      expect(meets(failed[0]!, save!)).toBe(false);
      expect(await bar(page).getByRole("alert").innerText()).toBe("Nicht gespeichert: Verbindung unterbrochen.");

      // every frame of the retry, until it has failed again
      await page.evaluate(() => {
        const frames: NonNullable<typeof window.__unsavedFrames> = [];
        window.__unsavedFrames = frames;
        const record = () => {
          frames.push(
            [...document.querySelectorAll(".k2-unsaved > .k2-btn")].map((button) => {
              const box = button.getBoundingClientRect();
              return { left: Math.round(box.left), top: Math.round(box.top), right: Math.round(box.right), bottom: Math.round(box.bottom) };
            }),
          );
          if (frames.length < 60) requestAnimationFrame(record);
        };
        requestAnimationFrame(record);
      });
      if (shots) {
        await page.evaluate(() => {
          window.__saveMs = 1500;
        });
        await ring(failed[1]!);
      }
      await bar(page).getByRole("button", { name: "Erneut versuchen" }).click();
      if (shots) {
        await page.waitForTimeout(300);
        await page.screenshot({ path: `${shots}/unsaved-bar-${width}-retrying.png` });
      }
      await page.waitForFunction(() => (window.__unsavedFrames?.length ?? 0) >= 60);
      await settled(page);
      expect(await bar(page).getByRole("alert").innerText()).toBe("Nicht gespeichert: Verbindung unterbrochen.");
      const frames = await page.evaluate(() => window.__unsavedFrames ?? []);
      for (const frame of frames) expect(frame).toEqual(failed);
      expect(await buttonBoxes(page)).toEqual(failed);
      expect(await field(page, "Name").inputValue()).toBe("Mira S.");
    });
  }, 30_000);

// The reason is cut in the count's room. A press or a tap on it shows it whole, without a hint a finger cannot reach:
// a panel above the bar, on the phone a sheet. Neither button moves, and Escape gives the focus back.
for (const width of [1440, 390])
  test(`${width} px: a press on the cut reason shows it whole, and neither button moves`, async () => {
    await open(width, async (page) => {
      await field(page, "Name").fill("Mira S.");
      await settled(page);
      await page.evaluate(() => {
        window.__saveFails = true;
      });
      await bar(page).getByRole("button", { name: "Speichern" }).click();
      await bar(page).getByRole("alert").waitFor();
      await settled(page);
      if (shots) await page.screenshot({ path: `${shots}/unsaved-reason-${width}-failed.png` });
      const failed = await buttonBoxes(page);
      const reason = bar(page).getByRole("button", { name: "Nicht gespeichert: Verbindung unterbrochen." });
      // cut in its place: the words are wider than the room they have
      expect(await reason.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
      expect(await bar(page).locator(".k2-unsaved-text").getAttribute("title")).toBeNull();
      if (width < 1024) await reason.tap();
      else await reason.click();
      const panel = page.locator(".k2-pop");
      await panel.waitFor();
      await settled(page);
      if (shots) await page.screenshot({ path: `${shots}/unsaved-reason-${width}-open.png` });
      expect(await panel.innerText()).toBe("Nicht gespeichert: Verbindung unterbrochen.");
      expect(await panel.getAttribute("data-presentation")).toBe(width < 1024 ? "sheet" : "popover");
      // the whole words stand in the window
      const box = (await panel.boundingBox())!;
      expect(box.x >= 0 && box.x + box.width <= width).toBe(true);
      // on the text edge of the panel (16 px); the sheet keeps 24 px above and below its words and covers the whole
      // bar, so no sliver of it shows above the sheet
      const frame = await page.evaluate(() => {
        const element = document.querySelector<HTMLElement>(".k2-pop")!;
        const pop = element.getBoundingClientRect();
        const text = document.querySelector(".k2-pop .k2-text")!;
        // the words themselves, inside the text's own edge; the line box for above and below
        const range = document.createRange();
        range.selectNodeContents(text);
        const words = range.getBoundingClientRect();
        const line = text.getBoundingClientRect();
        const unsaved = document.querySelector(".k2-unsaved")!.getBoundingClientRect();
        return {
          edge: Math.round(words.left - pop.left - element.clientLeft),
          above: Math.round(line.top - pop.top - element.clientTop),
          below: Math.round(pop.bottom - line.bottom - element.clientTop),
          coversBar: pop.top <= unsaved.top,
        };
      });
      expect(frame.edge).toBe(16);
      if (width < 1024) expect(frame).toEqual({ edge: 16, above: 24, below: 24, coversBar: true });
      expect(await buttonBoxes(page)).toEqual(failed);
      await page.keyboard.press("Escape");
      await panel.waitFor({ state: "detached" });
      await settled(page);
      expect(await reason.evaluate((element) => element === document.activeElement)).toBe(true);
      expect(await buttonBoxes(page)).toEqual(failed);
      expect(await field(page, "Name").inputValue()).toBe("Mira S.");
    });
  }, 30_000);

test("a save that steps back (a preview closed) keeps the bar and the changes, with no failure", async () => {
  await open(1440, async (page) => {
    await field(page, "Name").fill("Mira S.");
    await settled(page);
    await page.evaluate(() => {
      window.__saveStepsBack = true;
    });
    await bar(page).getByRole("button", { name: "Speichern" }).click();
    await settled(page);
    await page.waitForTimeout(120);
    expect(await bar(page).getByRole("alert").count()).toBe(0);
    expect(await bar(page).innerText()).toContain("1 Änderung");
    expect(await bar(page).getByRole("button", { name: "Speichern" }).isEnabled()).toBe(true);
    expect(await field(page, "Name").inputValue()).toBe("Mira S.");
    expect(await page.evaluate(() => window.__saves)).toEqual([]);
  });
}, 30_000);

test("the keyboard reaches Verwerfen and Speichern after the form, and the focus goes back when the bar goes", async () => {
  await open(1440, async (page) => {
    await field(page, "Hinweis 10").fill("Zuletzt");
    await settled(page);
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe("Verwerfen");
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe("Speichern");
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Enter");
    await settled(page);
    expect(await bar(page).count()).toBe(0);
    expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.id)).not.toBeNull();
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);
  });
}, 30_000);

test("leaving the page with changes asks first; without changes it does not", async () => {
  await open(1440, async (page) => {
    const leaving = () =>
      page.evaluate(() => {
        const event = new Event("beforeunload", { cancelable: true });
        window.dispatchEvent(event);
        return event.defaultPrevented;
      });
    expect(await leaving()).toBe(false);
    await field(page, "Name").fill("Mira S.");
    await settled(page);
    expect(await leaving()).toBe(true);
  });
}, 30_000);
