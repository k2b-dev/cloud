import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs, settled } from "../../test/browser";
import { sentVsLive } from "../../test/sent-vs-live";
import type {} from "../../test/v2-cell-actions.client";
import type { CellsLook, CellsScene } from "../../test/v2-cell-actions.fixture";
import { cellPages, type OpenOptions, row } from "../../test/v2-cell-actions.page";

// How actions look in their cells (#7368): each fills its part of the row to the pixel, answers the pointer in the
// app's colour, keeps 4.5:1 in every state and moves nothing. Areas and colours are read off a picture.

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
/** The colours of a line of device pixels. */
const paint = async (page: Page, { x, y, length, down }: Line): Promise<Rgb[]> => {
  const png = (await page.screenshot()).toString("base64");
  return page.evaluate(
    async ({ png, x, y, width, height }) => {
      const picture = new Image();
      picture.src = `data:image/png;base64,${png}`;
      await picture.decode();
      const canvas = document.createElement("canvas");
      canvas.width = picture.width;
      canvas.height = picture.height;
      const pixels = canvas.getContext("2d", { willReadFrequently: true })!;
      pixels.drawImage(picture, 0, 0);
      const { data } = pixels.getImageData(x, y, width, height);
      return Array.from({ length: data.length / 4 }, (_, at) => [data[at * 4]!, data[at * 4 + 1]!, data[at * 4 + 2]!] as const);
    },
    { png, x, y, width: down ? 1 : length, height: down ? length : 1 },
  );
};
const same = (a: Rgb, b: Rgb) => a.every((value, at) => value === b[at]);

// 40, 44 and 52 px are the heights rows have; 110 % is the browser's zoom, which gives a page so many pixels
for (const [height, scale] of [
  [40, 1],
  [44, 1.1],
  [52, 1.5],
  [40, 1.5],
  [52, 1],
  [44, 2],
] as const)
  test(
    `what a press reaches is what the pointer tints, in rows of ${height} px at ${scale * 100} % of the pixels`,
    () =>
      within(
        { scene: "heights", row: height },
        async (page) => {
          const target = row(page, "Walnut table");
          const box = (await target.boundingBox())!;
          expect(box.height).toBe(height);
          const parts = target.locator(".k2-act, td[data-row-menu] > button");
          expect(await parts.count()).toBe(7);
          const left = Math.floor(box.x * scale);
          // through the row above its words, and down through it beside them
          const across = { x: left, y: Math.floor((box.y + 4) * scale), length: Math.floor(box.width * scale) };
          const downAt = (x: number) => ({ x, y: Math.floor((box.y - 6) * scale), length: Math.ceil((height + 12) * scale), down: true });
          await page.mouse.move(box.x + 20, box.y + 20);
          await settled(page);
          const rest = await paint(page, across);
          for (let index = 0; index < 7; index += 1) {
            const part = parts.nth(index);
            await settled(page);
            const at = (await part.boundingBox())!;
            await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
            await settled(page);
            const hit = (line: Line) =>
              part.evaluate(
                (element, { line, scale }) =>
                  Array.from({ length: line.length }, (_, step) => {
                    const x = (line.x + (line.down ? 0 : step) + 0.5) / scale;
                    const y = (line.y + (line.down ? step : 0) + 0.5) / scale;
                    const found = document.elementFromPoint(x, y);
                    return found !== null && element.contains(found);
                  }),
                { line, scale },
              );
            const runs = (reached: boolean[]) => [reached.indexOf(true), reached.lastIndexOf(true), reached.filter(Boolean).length];
            const tinted = (await paint(page, across)).map((colour, step) => !same(colour, rest[step]!));
            expect({ index, across: runs(tinted) }).toEqual({ index, across: runs(await hit(across)) });
            const down = downAt(Math.round((at.x + 4) * scale));
            const under = await paint(page, down);
            await page.mouse.move(box.x + 20, box.y + 20);
            await settled(page);
            const plain = await paint(page, down);
            const high = runs(under.map((colour, step) => !same(colour, plain[step]!)));
            await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
            expect({ index, down: high }).toEqual({ index, down: runs(await hit(down)) });
            // as high as the row, which only keeps its own line
            expect(high[2]!).toBeGreaterThanOrEqual(Math.floor((height - 1) * scale) - 1);
          }
        },
        { scale, height: 420 },
      ),
    20_000,
  );

test("every pixel between the first and the last part of a cell belongs to one of them", () =>
  within({ scene: "work" }, async (page) => {
    const gaps = await row(page, "Oak shelf")
      .locator("td[data-actions]")
      .evaluateAll((cells) =>
        cells.map((cell) => {
          const { left, right, top } = cell.getBoundingClientRect();
          const missed: number[] = [];
          // the first pixel is the line between two columns
          for (let x = Math.ceil(left) + 1.5; x < right; x += 0.5)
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
          return (await paint(page, { x: Math.round(box.x + 3), y: Math.round(box.y + 3), length: 1 }))[0]!;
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
    const line = await paint(page, { x: box.x, y: box.y + 6, length: 6 });
    near("ring", line[0]!, rgb("#2563eb"));
    near("ring", line[1]!, rgb("#2563eb"));
    near("ground", line[3]!, mix(rgb("#0f766e"), 14, rgb("#ffffff")));
  }));

// every colour an application of this repository has, and the pale ones of its examples
const apps =
  "#4f46e5 #1d4ed8 #0f766e #eab308 #c2410c #be185d #a16207 #8e1b6f #7e22ce #7c3aed #57534e #4d7c0f #4338ca #334155 #2563eb #1e40af #0369a1 #0284c7 #008f4c #0d9488 #60a5fa #6366f1 #84cc16 #8a4b12 #8b5cf6 #a855f7 #e2a565 #f59e0b #fb923c #14b8a6".split(
    " ",
  );
/** The words and symbols of the actions in the table that stay under 4.5:1 on their own ground, for every colour. */
const weak = (page: Page, colours: readonly string[]) =>
  page.evaluate((colours) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const pixel = canvas.getContext("2d", { willReadFrequently: true })!;
    const light = (...layers: string[]) => {
      pixel.clearRect(0, 0, 1, 1);
      for (const layer of layers) {
        pixel.fillStyle = layer;
        pixel.fillRect(0, 0, 1, 1);
      }
      const [r, g, b] = [...pixel.getImageData(0, 0, 1, 1).data].map((value) => {
        const part = value / 255;
        return part <= 0.03928 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const inks = [...document.querySelectorAll<HTMLElement>(".k2-act > *, td[data-row-menu] > .k2-btn > *")];
    const found: string[] = [];
    for (const colour of colours) {
      document.body.style.setProperty("--k2-app", colour);
      for (const ink of inks) {
        const ground = light(getComputedStyle(ink.closest("td")!).backgroundColor, getComputedStyle(ink.parentElement!).backgroundColor);
        const [high, low] = [light(getComputedStyle(ink).color), ground].sort((a, b) => b - a);
        const ratio = (high! + 0.05) / (low! + 0.05);
        if (ratio < 4.5) found.push(`${colour} ${ink.closest("[aria-label]")?.getAttribute("aria-label")} ${ratio.toFixed(2)}`);
      }
    }
    return { inks: inks.length, found };
  }, colours);

for (const theme of ["light", "dark"] as const)
  test(
    `${theme}: words and symbols keep 4.5:1 with every app colour, at rest, under the pointer and pressed`,
    () =>
      within(
        { scene: "states" },
        async (page) => {
          await page.addStyleTag({ content: "* { transition: none !important; }" });
          const check = async (label: string) => {
            const { inks, found } = await weak(page, apps);
            expect(inks).toBeGreaterThan(40);
            expect({ label, found }).toEqual({ label, found: [] });
          };
          await check("at rest, with a chosen and the open row");
          // white, each state, the chosen row and the open row
          for (const name of ["Oak shelf", "Walnut table", "Ash bench", "Maple chair", "Pine door", "Cedar box", "Elm desk"]) {
            const parts = row(page, name).locator(".k2-act, td[data-row-menu] > button");
            await settled(page);
            for (const box of await parts.evaluateAll((all) => all.map((part) => part.getBoundingClientRect().toJSON() as DOMRect))) {
              await page.mouse.move(box.left + box.width / 2, box.top + 8);
              await settled(page);
              await check(`${name} under the pointer`);
              await page.mouse.down();
              await settled(page);
              await check(`${name} pressed`);
              await page.mouse.move(1439, 519);
              await page.mouse.up();
            }
          }
        },
        { theme },
      ),
    30_000,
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

const scenes: CellsScene[] = ["work", "states", "tree", "personal", "loading", "empty", "plain-menu", "long"];
for (const locale of ["en", "de"] as const)
  test(`${locale}: the live page is the server's page and looks the same in every form of the table`, async () => {
    for (const scene of scenes)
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
          expect({ scene, width, differs: await page.evaluate(sentVsLive) }).toEqual({ scene, width, differs: [] });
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
  }, 40_000);

test('the "…" always shows on a row with a menu, and a table without one has no column for it', async () => {
  await within({ scene: "work" }, async (page) => {
    const shown = await page
      .locator("tbody > tr")
      .evaluateAll((rows) =>
        rows.map((row) => row.querySelector("td[data-row-menu] > button")?.checkVisibility({ opacityProperty: true }) ?? false),
      );
    expect(shown).toEqual([true, true, true, true, true, false, true, true]);
    // a row without a menu opens there as anywhere
    await row(page, "Birch frame").locator("td[data-row-menu]").click();
    expect(await page.evaluate(() => window.__cells.log)).toEqual(["open o6"]);
  });
  await within({ scene: "plain-menu" }, async (page) => {
    expect(await page.locator("[data-row-menu]").count()).toBe(0);
    expect(await page.locator("tbody > tr").first().locator("td").count()).toBe(5);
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
    expect(await page.evaluate(() => window.__cells.log)).toEqual(["approve o3"]);
  });
});

test("a person who hides the name keeps a row that opens by its next text", () =>
  within({ scene: "personal", initial: { hidden: ["order", "customer"] } }, async (page) => {
    // only actions are left: the first of them never opens the row
    await page.locator("tbody td[data-actions]").first().locator(".k2-act").first().click();
    expect(await page.evaluate(() => window.__cells.log)).toEqual(["approve o1"]);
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
