import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs, settled } from "../../test/browser";
import { sentVsLive } from "../../test/sent-vs-live";
import type {} from "../../test/v2-cell-actions.client";
import type { CellsLook, CellsScene } from "../../test/v2-cell-actions.fixture";
import { cellPages, type OpenOptions, row } from "../../test/v2-cell-actions.page";
import { accentStyle } from "./accent";

// How actions look in their cells (#7368): each fills its part of the row to the pixel, answers the pointer in the
// app's colour, keeps 4.5:1 in every state and moves nothing. Areas and colours are read off a picture.

// many small steps per test: a busy machine may take longer for them
setDefaultTimeout(30_000);

let pages: Awaited<ReturnType<typeof cellPages>>;
beforeAll(async () => {
  pages = await cellPages();
}, launchHookMs);
afterAll(async () => pages?.close());

const within = async (look: Partial<CellsLook>, run: (page: Page) => Promise<void>, options: OpenOptions = {}) => {
  const { page, errors, live } = await pages.open({ scene: "states", ...look }, options);
  try {
    await live();
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

type Rgb = readonly [number, number, number];
type Line = { x: number; y: number; length: number; down?: boolean };
/** The colours of lines of device pixels, all of one picture. */
const paint = async (page: Page, lines: readonly Line[]): Promise<Rgb[][]> => {
  const png = (await page.screenshot()).toString("base64");
  return page.evaluate(
    async ({ png, lines }) => {
      const picture = new Image();
      picture.src = `data:image/png;base64,${png}`;
      await picture.decode();
      const canvas = document.createElement("canvas");
      canvas.width = picture.width;
      canvas.height = picture.height;
      const pixels = canvas.getContext("2d", { willReadFrequently: true })!;
      pixels.drawImage(picture, 0, 0);
      return lines.map(({ x, y, length, down }) => {
        const { data } = pixels.getImageData(x, y, down ? 1 : length, down ? length : 1);
        return Array.from({ length }, (_, at) => [data[at * 4]!, data[at * 4 + 1]!, data[at * 4 + 2]!] as const);
      });
    },
    { png, lines },
  );
};
const same = (a: Rgb, b: Rgb) => a.every((value, at) => value === b[at]);

// 40, 44 and 52 px are the heights rows have; 110 % is the browser's zoom, which gives a page so many pixels
for (const [height, scale, beside] of [
  [40, 1],
  [44, 1.1],
  [52, 1.5],
  [40, 1.5],
  [52, 1],
  [44, 2],
  // two lines that stand beside each other
  [40, 1, "beside"],
] as const)
  test(
    `what a press reaches is what the pointer tints, in rows of ${height} px${beside ? " with two texts in a line" : ""} at ${Math.round(scale * 100)} % of the pixels`,
    () =>
      within(
        beside ? { scene: "heights", row: 52, beside: true } : { scene: "heights", row: height },
        async (page) => {
          // the pointer's answer is there at once, so one picture per place is enough; the hint would stand in the pictures
          await page.addStyleTag({ content: "* { transition: none !important; } .k2-ui .k2-tip { display: none !important; }" });
          const target = row(page, "Walnut table");
          await page.mouse.move(200, 200);
          await settled(page);
          const box = (await target.boundingBox())!;
          expect(box.height).toBe(height);
          const parts = target.locator(".k2-act, td[data-row-menu] > button");
          const places = await parts.evaluateAll((all) => all.map((part) => part.getBoundingClientRect().toJSON() as DOMRect));
          expect(places).toHaveLength(7);
          // through the row above its words, and down through each part beside them
          const across: Line = { x: Math.floor(box.x * scale), y: Math.floor((box.y + 4) * scale), length: Math.floor(box.width * scale) };
          const downs = places.map(({ left }): Line => {
            const [x, y] = [Math.round((left + 4) * scale), Math.floor((box.y - 6) * scale)];
            return { x, y, length: Math.ceil((height + 12) * scale), down: true };
          });
          await page.mouse.move(box.x + 20, box.y + 20);
          await settled(page);
          const [rest, ...plain] = await paint(page, [across, ...downs]);
          const runs = (reached: boolean[]) => [reached.indexOf(true), reached.lastIndexOf(true), reached.filter(Boolean).length];
          for (const [index, place] of places.entries()) {
            const lines = [across, downs[index]!];
            await page.mouse.move(place.left + place.width / 2, place.top + place.height / 2);
            const seen = await paint(page, lines);
            const tinted = [rest!, plain[index]!].map((before, line) =>
              runs(before.map((colour, step) => !same(colour, seen[line]![step]!))),
            );
            // settled: the picture just taken waited for the frame with the pointer in its place.
            const reached = await parts.nth(index).evaluate(
              (element, { lines, scale }) =>
                lines.map((line) =>
                  Array.from({ length: line.length }, (_, step) => {
                    const x = (line.x + (line.down ? 0 : step)) / scale;
                    const y = (line.y + (line.down ? step : 0)) / scale;
                    const found = document.elementFromPoint(x, y);
                    return found !== null && element.contains(found);
                  }),
                ),
              { lines, scale },
            );
            // The browser rounds twice, for every element: it finds what stands at a place in whole CSS pixels, and it may paint
            // a scrolled layer half a device pixel aside. At 100 % both areas are the same. Elsewhere an edge may lie one device
            // pixel beside the painted one, and two at 150 %, where Chromium does both: a plain box in the place of "Reject",
            // from 1459.5 to 1653, is painted from 1460 to 1653 and found from 1459 on. What a pointer meets does not differ:
            // the next test allows nothing.
            const spare = scale === 1 ? 0 : scale === 1.5 ? 2 : 1;
            for (const [line, [from, to, count]] of reached.map(runs).entries()) {
              const [first, last, seen] = tinted[line]!;
              const off = Math.max(Math.abs(first! - from!), Math.abs(last! - to!));
              expect({ index, line, off: off <= spare ? 0 : off, whole: seen === last! - first! + 1 && count === to! - from! + 1 }).toEqual(
                {
                  index,
                  line,
                  off: 0,
                  whole: true,
                },
              );
            }
            // as high as the row, which only keeps its own line
            expect(tinted[1]![2]!).toBeGreaterThanOrEqual(Math.floor((height - 1) * scale) - 1);
          }
        },
        { scale, height: 420 },
      ),
    60_000,
  );

for (const scale of [1, 1.1, 1.25, 1.5, 2])
  test(`at ${Math.round(scale * 100)} % of the pixels a press beside an edge goes to the part that is tinted, never to its neighbour`, () =>
    within(
      { scene: "heights", row: 52 },
      async (page) => {
        await page.addStyleTag({ content: "* { transition: none !important; }" });
        const target = row(page, "Walnut table");
        const box = (await target.boundingBox())!;
        const parts = target.locator(".k2-act, td[data-row-menu] > button");
        const places = await parts.evaluateAll((all) => all.map((part) => part.getBoundingClientRect().toJSON() as DOMRect));
        expect(places).toHaveLength(7);
        await page.mouse.move(box.x + 20, box.y + 20);
        await settled(page);
        // a press only says where it lands: nothing runs, so each one meets the same row
        await parts.evaluateAll((all) => {
          const state = window as unknown as { landed: number; tinted: () => number[] };
          const colours = all.map((part) => getComputedStyle(part).backgroundColor);
          state.tinted = () => all.flatMap((part, index) => (getComputedStyle(part).backgroundColor === colours[index] ? [] : [index]));
          for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"])
            window.addEventListener(
              type,
              (event) => {
                if (type === "pointerdown") state.landed = all.findIndex((part) => part.contains(event.target as Node));
                event.preventDefault();
                event.stopImmediatePropagation();
              },
              true,
            );
        });
        // two device pixels to each side of every edge
        const pixels = new Set(
          places.flatMap(({ left, right }) =>
            [left, right].flatMap((edge) => [-2, -1, 0, 1, 2].map((step) => Math.round(edge * scale) + step)),
          ),
        );
        const met = new Set<number>();
        for (const pixel of pixels) {
          await page.mouse.move(pixel / scale, box.y + 4);
          await settled(page);
          const tinted = await page.evaluate(() => (window as unknown as { tinted: () => number[] }).tinted());
          await page.mouse.down();
          await page.mouse.up();
          const landed = await page.evaluate(() => (window as unknown as { landed: number }).landed);
          expect({ pixel, tinted }).toEqual({ pixel, tinted: landed === -1 ? [] : [landed] });
          met.add(landed);
        }
        expect([...met].sort((a, b) => a - b)).toEqual([-1, 0, 1, 2, 3, 4, 5, 6]);
      },
      { scale, height: 420 },
    ));

test("every pixel between the first and the last part of a cell belongs to one of them", () =>
  within({ scene: "work" }, async (page) => {
    const gaps = await row(page, "Oak shelf")
      .locator("td[data-actions]")
      .evaluateAll((cells) =>
        cells.map((cell) => {
          const { left, right, top } = cell.getBoundingClientRect();
          const missed: number[] = [];
          // the first pixel is the line between two columns
          for (let x = Math.ceil(left) + 1; x < right; x += 1)
            if (!document.elementFromPoint(x, top + 10)?.closest(".k2-act")) missed.push(x - left);
          return missed;
        }),
      );
    expect(gaps).toEqual([[], [], []]);
  }));

const rgb = (hex: string): Rgb => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)) as unknown as Rgb;
const mix = (ink: Rgb, share: number, ground: Rgb): Rgb =>
  ground.map((base, at) => Math.round(base + ((ink[at]! - base) * share) / 100)) as unknown as Rgb;
const near = (label: string, found: Rgb, wanted: Rgb) =>
  expect({ label, found: found.every((value, at) => Math.abs(value - wanted[at]!) <= 2) ? wanted : found }).toEqual({
    label,
    found: wanted,
  });

for (const theme of ["light", "dark"] as const)
  test(`${theme}: an action is clear at rest, 14 % of the app's colour under the pointer and 24 % pressed; a switch that is on 7 %`, () =>
    within(
      { scene: "states" },
      async (page) => {
        const app = rgb("#8e1b6f");
        const bad = rgb(theme === "light" ? "#b91c1c" : "#fca5a5");
        const white = rgb(theme === "light" ? "#ffffff" : "#11151b");
        const hover = rgb(theme === "light" ? "#f2f3f5" : "#20242a");
        const target = row(page, "Oak shelf");
        const corner = async (part: ReturnType<Page["locator"]>) => {
          await settled(page);
          const box = (await part.boundingBox())!;
          return (await paint(page, [{ x: Math.round(box.x + 3), y: Math.round(box.y + 3), length: 1 }]))[0]![0]!;
        };
        const word = (index: number) => target.locator("td[data-actions]").first().locator(".k2-act").nth(index);
        near("at rest", await corner(word(0)), white);
        const bookmark = row(page, "Walnut table").locator("[aria-pressed=true]");
        near("a switch that is on", await corner(bookmark), mix(app, 7, white));
        for (const [name, part, ink] of [
          ["Approve", word(0), app],
          ["Reject", word(1), bad],
          ["the dots", target.locator("td[data-row-menu] > button"), app],
        ] as const) {
          const box = (await part.boundingBox())!;
          await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
          near(`${name} under the pointer`, await corner(part), mix(ink, 14, hover));
          await page.mouse.down();
          near(`${name} pressed`, await corner(part), mix(ink, 24, hover));
          // let go beside the table, so nothing runs
          await page.mouse.move(1439, 519);
          await page.mouse.up();
        }
        // while its menu is open the "…" keeps its tint, and so does the row
        await target.locator("td[data-row-menu] > button").click();
        await page.getByRole("menu").waitFor();
        await page.mouse.move(400, 519);
        near("the dots with their menu open", await corner(target.locator("td[data-row-menu] > button")), mix(app, 14, hover));
      },
      { theme, app: "#8e1b6f" },
    ));

test("the focus shows the same area with a blue ring of 2 px inside", () =>
  within({ scene: "states" }, async (page) => {
    await row(page, "Oak shelf").locator(".k2-row-open").focus();
    await page.keyboard.press("Tab");
    await settled(page);
    const part = row(page, "Oak shelf").locator(".k2-act").first();
    const box = (await part.boundingBox())!;
    const [line = []] = await paint(page, [{ x: box.x, y: box.y + 6, length: 6 }]);
    near("ring", line[0]!, rgb("#2563eb"));
    near("ring", line[1]!, rgb("#2563eb"));
    near("ground", line[3]!, mix(rgb("#0f766e"), 14, rgb("#ffffff")));
  }));

// Paler colours than any application of this repository has: with them the tint of the open row is at its lightest. They
// come with the ink that the platform works out for each colour.
const pale = "#fef08a #a7f3d0 #fde047 #d9f99d #ffffff".split(" ").map((colour) => ({ colour, style: accentStyle(colour) }));
// every colour an application of this repository has, and the pale ones of its examples
const apps =
  "#4f46e5 #1d4ed8 #0f766e #eab308 #c2410c #be185d #a16207 #8e1b6f #7e22ce #7c3aed #57534e #4d7c0f #4338ca #334155 #2563eb #1e40af #0369a1 #0284c7 #008f4c #0d9488 #60a5fa #6366f1 #84cc16 #8a4b12 #8b5cf6 #a855f7 #e2a565 #f59e0b #fb923c #14b8a6".split(
    " ",
  );
/** The words and symbols of the actions in the table that stay under 4.5:1 on their own ground, for every colour. */
const weak = (page: Page, theme: "light" | "dark", within = "") =>
  // settled: the test turns transitions off, and a computed style is there without a frame.
  page.evaluate(
    ({ colours, within }) => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const pixel = canvas.getContext("2d", { willReadFrequently: true })!;
      const known = new Map<string, number>();
      const light = (...layers: string[]) => {
        const before = known.get(layers.join());
        if (before !== undefined) return before;
        pixel.clearRect(0, 0, 1, 1);
        for (const layer of layers) {
          pixel.fillStyle = layer;
          pixel.fillRect(0, 0, 1, 1);
        }
        const [r, g, b] = [...pixel.getImageData(0, 0, 1, 1).data].map((value) => {
          const part = value / 255;
          return part <= 0.03928 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
        });
        const value = 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
        known.set(layers.join(), value);
        return value;
      };
      const inks = [
        ...document.querySelectorAll<HTMLElement>(
          `${within} .k2-act > *, ${within} .k2-act[data-plain], ${within} td[data-row-menu] > .k2-dots > *`,
        ),
      ];
      const found: string[] = [];
      for (const [colour, own] of colours) {
        document.body.style.setProperty("--k2-app", colour);
        document.body.style.setProperty("--k2-app-ink", own);
        for (const ink of inks) {
          const ground = light(
            getComputedStyle(ink.closest("td")!).backgroundColor,
            getComputedStyle(ink.closest("button, a")!).backgroundColor,
          );
          const [high, low] = [light(getComputedStyle(ink).color), ground].sort((a, b) => b - a);
          const ratio = (high! + 0.05) / (low! + 0.05);
          if (ratio < 4.5) found.push(`${colour} ${ink.closest("[aria-label]")?.getAttribute("aria-label")} ${ratio.toFixed(2)}`);
        }
      }
      return { inks: inks.length, found };
    },
    {
      colours: [
        ...apps.map((colour) => [colour, ""] as const),
        ...pale.map(({ colour, style }) => [colour, style?.[`--k2-accent-ink-${theme}`] ?? ""] as const),
        // in dark they are readable without it as well
        ...(theme === "dark" ? pale.map(({ colour }) => [colour, ""] as const) : []),
      ],
      within,
    },
  );

for (const [theme, relative] of [
  ["light", true],
  ["dark", true],
  ["light", false],
  ["dark", false],
] as const)
  test(
    `${theme}: words and symbols keep 4.5:1 with every app colour, at rest, under the pointer and pressed, ${relative ? "with" : "without"} relative colours`,
    () =>
      within(
        { scene: "states" },
        async (page) => {
          await page.addStyleTag({ content: "* { transition: none !important; }" });
          const check = async (label: string, within?: string) => {
            const { inks, found } = await weak(page, theme, within);
            expect(inks).toBeGreaterThan(within ? 2 : 40);
            expect({ label, found }).toEqual({ label, found: [] });
          };
          await check("at rest, with a chosen and the open row");
          // each kind of action on a plain, the chosen and the open row, and what each state adds to them
          const kinds = ["Approve", "Reject", "Bookmark", "Delete", "the dots"];
          for (const [name, wanted] of [
            ["Oak shelf", kinds],
            ["Cedar box", kinds],
            ["Elm desk", kinds],
            ["Walnut table", ["Bookmark"]],
            ["Ash bench", ["Approved, 14:20. Undo", "the dots"]],
            ["Maple chair", ["Not approved: The order has no address. Try again"]],
          ] as const) {
            await settled(page);
            for (const action of wanted) {
              const target = row(page, name);
              const box = (await (action === "the dots"
                ? target.locator("td[data-row-menu] > button")
                : target.getByRole("button", { name: `${action}: ${name}`, exact: true }).first()
              ).boundingBox())!;
              await page.mouse.move(box.x + box.width / 2, box.y + 8);
              await check(`${name} under the pointer`, "tr:hover");
              await page.mouse.down();
              await check(`${name} pressed`, "tr:hover");
              await page.mouse.move(1439, 519);
              await page.mouse.up();
            }
          }
        },
        { theme, relative },
      ),
    120_000,
  );

/** The box of every cell that shows. */
const boxes = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("table tr > :is(th, td)")].map((cell) => {
      const { x, y, width, height } = cell.getBoundingClientRect();
      return [x, y, width, height].map((value) => Math.round(value * 100) / 100).join(" ");
    }),
  );

test("a symbol has 44 px and its column 1 px more for the line, also as the last column; no state moves a cell", () =>
  within({ scene: "work", delay: 50 }, async (page) => {
    const cells = row(page, "Oak shelf").locator("td[data-actions]");
    const widths = await cells.evaluateAll((all) => all.map((cell) => cell.getBoundingClientRect().width));
    expect(widths).toEqual([260, 160, 44 * 3 + 1]);
    const parts = await cells
      .last()
      .locator(".k2-act")
      .evaluateAll((all) => all.map((part) => part.getBoundingClientRect().width));
    expect(parts).toEqual([44, 44, 44]);
    const before = await boxes(page);
    await cells.first().locator(".k2-act").first().click();
    // settled: the moment right after the press is the subject, before the answer is there.
    expect(await boxes(page)).toEqual(before);
    await cells.first().getByRole("button", { name: "Approved, 14:20. Undo: Oak shelf" }).waitFor();
    expect(await boxes(page)).toEqual(before);
  }));

test("an action says its words in a hint only while they do not fit on it", () =>
  within({ scene: "work" }, async (page) => {
    const actions = row(page, "Oak shelf").locator("td[data-actions]").first().locator(".k2-act");
    // as wide as its words, less what is missing: the browser cuts them as soon as they reach into the padding at the end
    const room = (nth: number, missing: number) =>
      actions.nth(nth).evaluate((part, missing) => {
        part.style.width = "max-content";
        part.style.width = `${Math.ceil(part.getBoundingClientRect().width) - missing}px`;
      }, missing);
    await room(0, 0);
    await room(1, 4);
    await actions.nth(1).hover();
    await page.locator(".k2-tip:visible").getByText("Reject", { exact: true }).waitFor();
    // beside an open hint the next one opens at once, so a hint for the words in full would stand here now
    await actions.first().hover();
    await page.locator(".k2-tip").waitFor({ state: "hidden" });
  }));

// The room that no column asks for goes to a column of text, also when all of those are fixed: actions keep their width.
for (const [fixed, wanted] of [
  ["first", { Decision: 260, Tools: 133, menu: 44 }],
  ["last", { Tools: 133, menu: 44 }],
] as const)
  test(`actions keep their width beside columns of text that are fixed, with the text ${fixed}`, () =>
    within({ scene: "work", fixed }, async (page) => {
      await settled(page);
      const { widths, table, list } = await page.evaluate(() => ({
        widths: Object.fromEntries(
          [...document.querySelectorAll<HTMLElement>("thead th, thead td")].map((head) => [
            head.innerText.trim() || "menu",
            Math.round(head.getBoundingClientRect().width),
          ]),
        ),
        table: document.querySelector(".k2-table")!.getBoundingClientRect().width,
        list: document.querySelector(".k2-table-scroll")!.clientWidth,
      }));
      expect(widths).toMatchObject(wanted);
      expect(table).toBe(list);
      expect(widths.Order! + widths.Customer!).toBeGreaterThan(420);
    }));

const forms: [CellsScene, "en" | "de"][] = [
  ...(["work", "states", "tree", "personal", "loading", "empty", "long"] as const).map((scene): [CellsScene, "en"] => [scene, "en"]),
  ["states", "de"],
  ["personal", "de"],
];
for (const [scene, locale] of forms)
  test(`${locale}, ${scene}: the live page is the server's page and looks the same`, async () => {
    for (const width of [1440, 390]) {
      const { page, errors, live } = await pages.open({ scene, locale, count: scene === "long" ? 200 : undefined }, { width });
      try {
        await page.evaluate(() => Reflect.set(window, "__k2Sent", document.getElementById("root")!.cloneNode(true)));
        const sent = await page.screenshot();
        await live();
        // what the row menu, as every context menu, marks its area with once it is live
        await page.evaluate(() => {
          for (const area of document.querySelectorAll<HTMLElement>('[data-slot="menu-context-trigger"]')) {
            area.style.removeProperty("--hold-delay");
            for (const name of ["data-slot", "data-k2-context", ...(area.style.length ? [] : ["style"])]) area.removeAttribute(name);
          }
        });
        // a long list keeps only the rows around those in sight once it is live, which the pictures compare
        if (scene !== "long") expect({ scene, width, differs: await page.evaluate(sentVsLive) }).toEqual({ scene, width, differs: [] });
        expect({ scene, width, same: sent.equals(await page.screenshot()) }).toEqual({ scene, width, same: true });
        // the phone shows the rows as before, without the column
        if (width === 390) expect(await page.locator(".k2-act:visible").count()).toBe(0);
        else if (scene === "states")
          expect(await page.locator(".k2-act[data-state=failed]").first().getAttribute("aria-label")).toBe(
            `Not approved: The order has no address. ${locale === "de" ? "Erneut versuchen" : "Try again"}: Maple chair`,
          );
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }
  }, 60_000);

test('the "…" always shows on a row with a menu', async () => {
  await within({ scene: "work" }, async (page) => {
    const shown = await page
      .locator("tbody > tr")
      .evaluateAll((rows) =>
        rows.map((row) => row.querySelector("td[data-row-menu] > button")?.checkVisibility({ opacityProperty: true }) ?? false),
      );
    expect(shown).toEqual([true, true, true, true, true, false, true, true]);
    // a row without a menu opens there as anywhere
    await row(page, "Birch frame").locator("td[data-row-menu]").click();
    expect(await page.evaluate(() => window.__cellActions.log)).toEqual(["open o6"]);
  });
});

test("a column of symbols has a name for assistive technology, and loading rows and trees keep their columns", async () => {
  await within({ scene: "work" }, async (page) => {
    expect(await page.getByRole("columnheader").allInnerTexts()).toHaveLength(5);
    const head = page.getByRole("columnheader", { name: "Tools", exact: true });
    expect(
      await head
        .locator("span")
        .first()
        .evaluate((name) => name.getBoundingClientRect().width),
    ).toBeLessThanOrEqual(1);
  });
  await within({ scene: "loading" }, async (page) => {
    expect(await page.locator("tbody td[data-actions]").count()).toBe(0);
    expect(await page.locator("tbody > tr").first().locator("td").count()).toBe(6);
  });
  await within({ scene: "tree" }, async (page) => {
    // the arrow stands with the name, and an action in a child row acts on the child
    expect(await row(page, "Ash bench").getAttribute("aria-level")).toBe("2");
    await row(page, "Ash bench").getByRole("button", { name: "Approve: Ash bench" }).click();
    expect(await page.evaluate(() => window.__cellActions.log)).toEqual(["approve o3"]);
  });
});

test("a person who hides the name keeps a row that opens by its next text", () =>
  within({ scene: "personal", initial: { hidden: ["order", "customer"] } }, async (page) => {
    // only actions are left: the first of them never opens the row
    await page.locator("tbody td[data-actions]").first().locator(".k2-act").first().click();
    expect(await page.evaluate(() => window.__cellActions.log)).toEqual(["approve o1"]);
  }));

test("the turning symbol leaves the words of the rows below as they are", () =>
  within(
    { scene: "work", delay: 20_000 },
    async (page) => {
      const box = (await row(page, "Oak shelf").boundingBox())!;
      const clip = { x: box.x, y: box.y + box.height, width: box.width, height: box.height * 5 };
      const before = await page.screenshot({ clip, animations: "allow" });
      await row(page, "Oak shelf").getByRole("button", { name: "Approve: Oak shelf" }).click();
      await page.locator(".k2-act[data-state=running]").waitFor();
      await page.mouse.move(1439, 519);
      await settled(page);
      expect((await page.screenshot({ clip, animations: "allow" })).equals(before)).toBe(true);
    },
    { motion: true },
  ));
