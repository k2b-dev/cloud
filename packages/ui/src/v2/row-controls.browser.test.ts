import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-row-controls.client";

// Phone rows that a press anywhere chooses (`Table select mode="row"`, test/v2-row-controls.client.tsx) with controls of
// their own: a press on a button, a menu, a box or a link is that control's, with an area of 40 px, and a press on
// every other place of the row, also between two controls and on a value at its end, chooses the row.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-row-controls.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (
  { query = "", touch = true, height = 1200 }: { query?: string; touch?: boolean; height?: number },
  run: (page: Page) => Promise<void>,
) => {
  const page = await browser.newPage({ viewport: { width: 390, height }, hasTouch: touch });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.route("http://row-controls.test/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
      }),
    );
    await page.goto(`http://row-controls.test/${query}`);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** What was pressed and what is chosen now. */
const state = (page: Page) => page.evaluate(() => ({ pressed: [...window.__k2RowPressed], chosen: [...window.__k2RowsChosen!()] }));
const press = async (page: Page, touch: boolean, x: number, y: number) => {
  await (touch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
  await settled(page);
};
const rowOf = (page: Page, title: string) => page.locator(".k2-row", { has: page.locator(".k2-row-title", { hasText: title }) }).first();

/** Each control of the rows: its row, its name, its box and whether a press on it does something. */
const controls = [
  ["Galerie Spree", "link", "Galerie Spree"],
  ["Lena Weber", "link", "Rechnung 12"],
  ["Haus am Park", "link", "Haus am Park"],
  ["Haus am Park", "link", "Rechnung 13"],
  ["Jonas Roth", "button", "Anrufen"],
  ["Mira Adler", "button", "Mira anrufen"],
  ["Mira Adler", "button", "Mira schreiben"],
  ["Kommode", "link", "Platz 4"],
  ["Kommode", "button", "Sperre zeigen"],
  ["Bank", "button", "Offen"],
  ["Galerie Spree", "button", "Öffnen"],
  ["Schreibtisch", "link", "Werkstatt Nord"],
  ["Schreibtisch", "button", "Erinnern"],
] as const;

for (const [form, options] of [
  ["a finger", { touch: true }],
  ["a finger in a workspace for touch", { touch: true, query: "?touch" }],
  ["a mouse", { touch: false }],
  ["a finger, in groups", { touch: true, query: "?groups" }],
  ["a finger, in a long list", { touch: true, query: "?long" }],
] as const)
  test(`${form}: a press on a control is the control's, and the words of the row still choose it`, async () => {
    await withPage(options, async (page) => {
      for (const [title, role, name] of controls) {
        // below a long list the row of three lines is out of sight
        if (title === "Schreibtisch" && options.touch && "query" in options && options.query === "?long") continue;
        const row = rowOf(page, title);
        const control = row.getByRole(role, { name, exact: true });
        const box = (await control.boundingBox())!;
        const before = await state(page);
        await press(page, options.touch, box.x + box.width / 2, box.y + box.height / 2);
        const after = await state(page);
        expect([name, after]).toEqual([name, { pressed: [...before.pressed, name], chosen: before.chosen }]);
      }
      // the words of a row without controls, and a row's own words beside a link
      const row = rowOf(page, "Falk & Söhne");
      const words = (await row.locator(".k2-row-l2").boundingBox())!;
      const before = await state(page);
      await press(page, options.touch, words.x + 20, words.y + words.height / 2);
      const chosen = await state(page);
      expect(chosen.pressed).toEqual(before.pressed);
      expect(chosen.chosen.length).toBe(before.chosen.length + 1);
      // a control in a chosen row keeps its press, and the row stays chosen
      const time = (await rowOf(page, "Lena Weber").locator(".k2-row-time").boundingBox())!;
      await press(page, options.touch, time.x + time.width / 2, time.y + time.height / 2);
      const both = await state(page);
      expect(both.chosen.length).toBe(before.chosen.length + 2);
      const link = (await rowOf(page, "Lena Weber").getByRole("link").boundingBox())!;
      await press(page, options.touch, link.x + link.width / 2, link.y + link.height / 2);
      expect(await state(page)).toEqual({ pressed: [...both.pressed, "Rechnung 12"], chosen: both.chosen });
    });
  }, 40_000);

test("a menu and a box in a row take their own presses, and an open menu above rows does too", async () => {
  await withPage({}, async (page) => {
    for (const [title, menu, name] of [
      ["Ole Brandt", "Mehr zu Ole", "Drucken"],
      ["Kommode", "Mehr zur Kommode", "Umlagern"],
    ] as const) {
      await rowOf(page, title).getByRole("button", { name: menu }).tap();
      const entry = page.getByRole("menuitem", { name });
      await entry.waitFor();
      await settled(page);
      await entry.tap();
      await entry.waitFor({ state: "hidden" });
    }
    const box = rowOf(page, "Vase").getByRole("checkbox", { name: "Geprüft" });
    const place = (await box.boundingBox())!;
    await page.touchscreen.tap(place.x + place.width / 2, place.y + place.height / 2);
    expect(await box.isChecked()).toBe(true);
    expect(await state(page)).toEqual({ pressed: ["Drucken", "Umlagern", "Geprüft"], chosen: [] });
  });
}, 20_000);

test("a press on a button that is off does nothing: it neither presses nor chooses the row", async () => {
  await withPage({}, async (page) => {
    for (const [title, name] of [
      ["Spiegel", "Löschen"],
      ["Lampe", "Freigeben"],
    ] as const) {
      const box = (await rowOf(page, title).getByRole("button", { name }).boundingBox())!;
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
      expect([name, await state(page)]).toEqual([name, { pressed: [], chosen: [] }]);
    }
  });
}, 20_000);

test("a press that starts on a control and ends beside it does nothing, and the keyboard keeps both", async () => {
  await withPage({ touch: false }, async (page) => {
    const link = rowOf(page, "Jonas Roth").getByRole("button", { name: "Anrufen" });
    const box = (await link.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x - 160, box.y + box.height / 2);
    await page.mouse.up();
    expect(await state(page)).toEqual({ pressed: [], chosen: [] });
    await rowOf(page, "Jonas Roth").locator(".k2-mark-input").focus();
    await page.keyboard.press("Space");
    expect((await state(page)).chosen).toEqual(["mark"]);
    await link.focus();
    await page.keyboard.press("Enter");
    expect(await state(page)).toEqual({ pressed: ["Anrufen"], chosen: ["mark"] });
  });
}, 20_000);

test("words at the end of a row choose it, and a second press takes that back", async () => {
  await withPage({}, async (page) => {
    const words = (await page.locator("#end-words").boundingBox())!;
    const tap = () => page.touchscreen.tap(words.x + words.width / 2, words.y + words.height / 2);
    await tap();
    expect(await state(page)).toEqual({ pressed: [], chosen: ["three"] });
    await tap();
    expect(await state(page)).toEqual({ pressed: [], chosen: [] });
  });
}, 20_000);

/** What takes a press at each point of a row, on a grid of 2 px: a control by its name, or the row's box ("row"). */
const areas = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>(".k2-table-phone .k2-row, [aria-label='Drei Zeilen'] > .k2-row")].slice(0, 13).map((row) => {
      const name = (control: Element) => control.getAttribute("aria-label") ?? control.textContent?.trim() ?? "";
      const own = [...row.querySelectorAll<HTMLElement>("a, button, label")].filter((part) => part.getClientRects().length > 0);
      const box = row.getBoundingClientRect();
      const taken = new Map<string, { left: number; right: number; top: number; bottom: number }>();
      let choosing = 0;
      let lost = 0;
      let all = 0;
      for (let y = box.top + 1; y < box.bottom - 1; y += 2)
        for (let x = box.left + 1; x < box.right - 1; x += 2) {
          all += 1;
          const hit = document.elementFromPoint(x, y);
          const control = own.find((part) => part.contains(hit));
          if (control) {
            const now = taken.get(name(control)) ?? { left: x, right: x, top: y, bottom: y };
            taken.set(name(control), {
              left: Math.min(now.left, x),
              right: Math.max(now.right, x),
              top: Math.min(now.top, y),
              bottom: Math.max(now.bottom, y),
            });
          } else if (hit?.matches(".k2-row-lead .k2-mark-input")) choosing += 1;
          else lost += 1;
        }
      return {
        title: row.querySelector(".k2-row-title")!.textContent!,
        choosing: choosing / all,
        lost: lost / all,
        controls: own.map((part) => {
          const area = taken.get(name(part));
          const seen = part.getBoundingClientRect();
          return {
            name: name(part),
            width: area ? area.right - area.left + 2 : 0,
            height: area ? area.bottom - area.top + 2 : 0,
            // how far the area reaches past what is seen of the control
            past: area ? Math.max(seen.left - area.left, area.right - seen.right) : 0,
          };
        }),
      };
    }),
  );

for (const [form, query] of [
  ["", ""],
  [", in a long list", "?long"],
] as const)
  test(`each control has an area of 40 px that leaves the rest of the row to choosing${form}`, async () => {
    await withPage({ query }, async (page) => {
      const rows = await areas(page);
      expect(rows.length).toBe(13);
      // two links right above each other share the height of the row, and a button between two controls keeps its own width
      const least: Record<string, readonly [number, number]> = {
        "Haus am Park": [39, 22],
        "Rechnung 13": [39, 22],
        "Sperre zeigen": [27, 39],
      };
      const small = rows.flatMap((row) =>
        row.controls
          .filter((control) => {
            const [width, height] = least[control.name] ?? [39, 39];
            return control.width < width || control.height < height || control.past > 13;
          })
          .map((control) => `${row.title}/${control.name}: ${control.width} × ${control.height}, ${control.past} past its side`),
      );
      expect(small).toEqual([]);
      // the rest of the row chooses it, and only the edges between two areas belong to nothing
      expect(rows.filter((row) => row.lost > 0.02 || row.choosing < 0.4)).toEqual([]);
    });
  }, 20_000);

test("a long link in a cut line ends with its line", async () => {
  await withPage({}, async (page) => {
    const lines = await page.locator("[aria-label='Lange Zeilen'] a").evaluateAll((links) =>
      links.map((link) => {
        const row = link.closest(".k2-row")!.getBoundingClientRect();
        return [link.scrollWidth > link.clientWidth, link.getBoundingClientRect().right <= row.right];
      }),
    );
    expect(lines).toEqual(Array.from({ length: 4 }, () => [true, true]));
  });
}, 20_000);
