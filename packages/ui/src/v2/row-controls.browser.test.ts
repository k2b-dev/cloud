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

/**
 * Each control of the rows of `?beside`: the share of what is seen of it that is its own, whether its middle is, and how
 * far its area reaches from there. Seen are the words of a link, the symbol of a button and its surface where it draws
 * one. Where two surfaces lie over each other, the upper one is seen.
 */
const shares = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("[data-case]")].flatMap((each) =>
      [...each.querySelectorAll<HTMLElement>(".k2-row")]
        .filter((row) => row.getClientRects().length > 0)
        .slice(0, 2)
        .flatMap((row) => {
          const end = row.getBoundingClientRect().bottom;
          const controls = [...row.querySelectorAll<HTMLElement>("a, button")]
            .filter((part) => part.getClientRects().length > 0)
            .map((control) => {
              const words = document.createRange();
              words.selectNodeContents(control.querySelector(".k2-icon") ?? control);
              const icon = control.querySelector(".k2-icon")?.getBoundingClientRect();
              const { backgroundColor, borderTopColor, borderTopLeftRadius } = getComputedStyle(control);
              const drawn = [backgroundColor, borderTopColor].some((color) => !/, 0\)$|^transparent$/.test(color));
              const box = control.getBoundingClientRect();
              const core = icon ?? words.getBoundingClientRect();
              const corner = Math.min(Number.parseFloat(borderTopLeftRadius) || 0, box.width / 2, box.height / 2);
              const inside = ({ left, right, top, bottom }: DOMRect, x: number, y: number) =>
                x > left && x < right && y > top && y < bottom;
              // (`edge`: how far from a round corner's line a pixel still counts, because the line runs through pixels)
              const sees = (x: number, y: number, edge = -1) => {
                if (inside(core, x, y)) return true;
                if (!drawn || !icon || !inside(box, x, y)) return false;
                const dx = Math.max(box.left + corner - x, x - (box.right - corner), 0);
                const dy = Math.max(box.top + corner - y, y - (box.bottom - corner), 0);
                return dx === 0 || dy === 0 || Math.hypot(dx, dy) < corner + edge;
              };
              return { control, box: icon ? box : core, sees };
            });
          return controls.map(({ control, box, sees }) => {
            const at = (x: number, y: number) => document.elementFromPoint(x, y);
            const own = (x: number, y: number) => control.contains(at(x, y));
            let [mine, all] = [0, 0];
            // (a button of 48 px in a touch workspace is higher than its line and may end 3 px below its row)
            for (let y = Math.ceil(box.top) + 0.5; y < Math.min(box.bottom, end - 1); y += 1)
              for (let x = Math.ceil(box.left) + 0.5; x < box.right; x += 1) {
                if (!sees(x, y)) continue;
                const hit = at(x, y);
                all += 1;
                if (control.contains(hit) || controls.some((other) => other.control.contains(hit) && other.sees(x, y, 1))) mine += 1;
              }
            const [x, y] = [box.left + box.width / 2, box.top + box.height / 2];
            // from the middle to each side, as far as a press is the control's
            const reach = (right: number, down: number) => {
              let steps = 0;
              while (steps < 400 && own(x + right * (steps + 0.5), y + down * (steps + 0.5))) steps += 1;
              return steps;
            };
            return {
              name: `${each.dataset.case}/${control.getAttribute("aria-label") ?? control.textContent}`,
              share: mine / all,
              middle: own(x, y),
              width: reach(1, 0) + reach(-1, 0),
              height: reach(0, 1) + reach(0, -1),
            };
          });
        }),
    ),
  );

for (const query of ["?beside", "?beside&touch"])
  test(`what is seen of a control is its own, and a short link alone has 40 px (${query})`, async () => {
    await withPage({ query, height: 4000 }, async (page) => {
      const all = await shares(page);
      expect(all.length).toBe(41 + 2 * 9 + 2);
      // (round corners run through pixels, which belong half to what lies below)
      expect(all.filter(({ share, middle }) => !middle || share < 0.99)).toEqual([]);
      expect(all.filter(({ name, width, height }) => name.startsWith("alone") && (width < 40 || height < 40))).toEqual([]);
    });
  }, 40_000);

/**
 * Each line of the links and word buttons of `?wraps`, at every eighth pixel of its words: whether the words are the
 * control's own, and how high its area is there without a gap.
 */
const wrapped = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("[data-case]")].flatMap((each) =>
      [...each.querySelectorAll<HTMLElement>(".k2-row :is(a, button):not([data-icon-only])")]
        .filter((link) => link.getClientRects().length > 0)
        .map((link) => {
          const words = document.createRange();
          words.selectNodeContents(link);
          const lines = [...words.getClientRects()].filter((line) => line.width > 4);
          const own = (x: number, y: number) => link.contains(document.elementFromPoint(x, y));
          const heights: number[] = [];
          let covered = 0;
          for (const line of lines)
            for (let x = line.left + 2; x < line.right - 1; x += 8) {
              // (the boxes of two lines lie 1 px over each other)
              for (let y = Math.ceil(line.top) + 1.5; y < line.bottom - 1; y += 1) if (!own(x, y)) covered += 1;
              const middle = line.top + line.height / 2;
              let [up, down] = [0, 0];
              while (up < 90 && own(x, middle - up - 0.5)) up += 1;
              while (down < 90 && own(x, middle + down + 0.5)) down += 1;
              heights.push(up + down);
            }
          return { name: `${each.dataset.case}/${link.textContent}`, lines: lines.length, covered, least: Math.min(...heights) };
        }),
    ),
  );

for (const query of ["?wraps", "?wraps&touch"])
  test(`a link that wraps has 40 px along each of its lines, and its words stay its own beside other controls (${query})`, async () => {
    await withPage({ query, height: 4000 }, async (page) => {
      const all = await wrapped(page);
      expect(all.length).toBe(41);
      // the links under "free" all take more than one line, or this measures nothing
      expect(all.filter(({ name, lines }) => name.startsWith("wraps/free") && lines < 2)).toEqual([]);
      expect(all.filter(({ covered }) => covered > 0)).toEqual([]);
      expect(all.filter(({ name, least }) => name.startsWith("wraps/free") && least < 40)).toEqual([]);
    });
  }, 40_000);

test("a tap just above and below the words of a link that wraps opens it, and the title above it chooses the row", async () => {
  await withPage({ query: "?wraps", height: 2400 }, async (page) => {
    for (const name of ["free, title", "free, line 2", "free, line 2 behind words", "free, line 2 between parts"]) {
      const row = page.locator(`[data-case="wraps/${name}"] .k2-row`);
      const lines = await row.getByRole("link").evaluate((link) => {
        const words = document.createRange();
        words.selectNodeContents(link);
        return [...words.getClientRects()]
          .filter((line) => line.width > 4)
          .map(({ right, top, bottom }) => ({ x: right - 6, top, bottom }));
      });
      const places = lines.flatMap(({ x, top, bottom }) => [
        [x, top - 4],
        [x, bottom + 2],
        [x, bottom + 6],
      ]);
      const pressed = () => page.evaluate(() => window.__k2RowPressed.length);
      const before = await pressed();
      for (const [x, y] of places) await press(page, true, x!, y!);
      expect([name, (await pressed()) - before]).toEqual([name, places.length]);
    }
    const before = await page.locator('[data-case="wraps/free, line 2 behind words"] .k2-row-title').boundingBox();
    const hit = await page.evaluate(
      ([x, y]) => document.elementFromPoint(x!, y!)?.matches(".k2-row-lead .k2-mark-input"),
      [before!.x + 8, before!.y + 4],
    );
    expect(hit).toBe(true);
  });
}, 20_000);

test("a tap on a control before a link that wraps is its own, whatever element stands around it", async () => {
  await withPage({ query: "?wraps", height: 2400 }, async (page) => {
    for (const [name, control] of [
      ["behind code", "RE-2041"],
      ["table, behind code", "RE-2041"],
      ["behind small", "RE-2041"],
      ["behind i, title", "RE-2041"],
      ["behind cite in q", "RE-2041"],
      ["behind a button in small", "Ändern"],
    ] as const) {
      const place = (await page.locator(`[data-case="wraps/${name}"] .k2-row :is(a, button)`, { hasText: control }).boundingBox())!;
      for (const x of [place.x + 3, place.x + place.width / 2]) await press(page, true, x, place.y + place.height / 2);
      expect([name, await page.evaluate(() => window.__k2RowPressed.splice(0))]).toEqual([name, [control, control]]);
    }
  });
}, 20_000);

test("a link that wraps gives way to a control that comes before it later, and takes its room back when it goes", async () => {
  await withPage({ query: "?wraps", height: 2400 }, async (page) => {
    for (const around of [[], ["code"], ["small", "i"]] as string[][]) {
      const above = await page.evaluate(async (around) => {
        const link = document.querySelector<HTMLElement>('[data-case="wraps/free, line 2 behind words"] .k2-row a')!;
        const room = async () => {
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          return Number.parseFloat(getComputedStyle(link).paddingTop);
        };
        const found = [await room()];
        // first the element around the control, then the control in it
        let place: Element = link.parentElement!;
        for (const tag of around) place = place.insertAdjacentElement("afterbegin", document.createElement(tag))!;
        found.push(await room());
        const control = document.createElement("a");
        control.href = "#new";
        control.textContent = "Neu";
        place.prepend(control);
        found.push(await room());
        control.remove();
        found.push(await room());
        place.prepend(control);
        found.push(await room());
        (around.length ? link.parentElement!.firstElementChild! : control).remove();
        found.push(await room());
        return found;
      }, around);
      const room = above[0]!;
      expect(room).toBeGreaterThanOrEqual(13);
      expect({ around, above }).toEqual({ around, above: [room, room, 0, room, 0, room] });
    }
  });
}, 20_000);

test("a focused link that wraps keeps its words in place, and its ring stands at them", async () => {
  await withPage({ query: "?wraps", touch: false, height: 2400 }, async (page) => {
    const found = await page.evaluate(() => {
      const out: { name: string; moved: number; ring: number }[] = [];
      for (const link of document.querySelectorAll<HTMLElement>("[data-case] .k2-row a")) {
        // (in a cut line the link is a box as high as the line)
        if (link.getClientRects().length === 0 || getComputedStyle(link).display !== "inline") continue;
        const words = document.createRange();
        words.selectNodeContents(link);
        const place = () => words.getBoundingClientRect();
        const before = place();
        link.focus({ focusVisible: true } as FocusOptions);
        const now = place();
        const ring = link.getBoundingClientRect();
        out.push({
          name: link.textContent!,
          moved: Math.abs(now.top - before.top) + Math.abs(now.left - before.left) + Math.abs(now.height - before.height),
          ring: ring.height - now.height,
        });
        link.blur();
      }
      return out;
    });
    expect(found.length).toBe(38);
    expect(found.filter(({ moved, ring }) => moved > 0 || ring > 2)).toEqual([]);
  });
}, 20_000);

test("the words of a cut line and its focused link keep their places", async () => {
  await withPage({ query: "?beside", touch: false, height: 4000 }, async (page) => {
    const row = page.locator('[data-case="alone, cut/line 2 of 2"] .k2-row');
    const link = row.getByRole("link");
    const place = () =>
      link.evaluate((control) => {
        const words = document.createRange();
        words.selectNodeContents(control);
        const [seen, box] = [words.getBoundingClientRect(), control.getBoundingClientRect()];
        const title = document.createRange();
        title.selectNodeContents(control.closest(".k2-row")!.querySelector(".k2-row-title")!);
        return {
          left: seen.left,
          top: seen.top,
          ring: Math.round(box.width - seen.width),
          edge: seen.left - title.getBoundingClientRect().left,
        };
      });
    const before = await place();
    await link.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await settled(page);
    const focused = await place();
    // the ring of a focused link stands at its words
    expect(focused.ring).toBe(0);
    expect([focused.left, focused.top]).toEqual([before.left, before.top]);
    expect(Math.abs(before.edge)).toBeLessThan(1);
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
