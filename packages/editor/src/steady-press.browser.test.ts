import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, settled } from "../../ui/test/browser";
import { buildChunked } from "../test/field-chunks";
import type {} from "./steady-press.browser-fixture";

// What a press of the mouse selects depends on where a real engine draws the text. Two people write in one text
// (steady-press.browser-fixture.tsx): Ada holds the mouse button down when what Grace writes arrives.

const ORIGIN = "http://press.test";
const css = [
  resolve(import.meta.dir, "../../ui/dist/styles.css"),
  resolve(import.meta.dir, "../../ui/src/v2/v2.css"),
  resolve(import.meta.dir, "../../ui/src/styles/text-editor.css"),
]
  .map((path) => readFileSync(path, "utf8"))
  .join("\n");

const doc = [
  "The first line of the text.",
  "",
  "A plain line that everybody reads, with some more words behind it.",
  "",
  "- Apples from the garden",
  "- Cherries from the market",
  "",
  "- [ ] Order the new lamps",
  "- [ ] Return the broken chair",
  "",
  "| Name | Place |",
  "| --- | --- |",
  "| Harbour | North |",
  "| Station | South |",
  "",
  "The last line of the text.",
].join("\n");

let browser: Browser;
let files: Map<string, string>;
beforeAll(async () => {
  files = (await buildChunked([resolve(import.meta.dir, "steady-press.browser-fixture.tsx")])).files;
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

type Mode = "formatted" | "source";
const open = async (mode: Mode, text = doc, picture?: Promise<void>) => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1200 } });
  page.setDefaultTimeout(5000);
  await page.route(`${ORIGIN}/**`, async (route) => {
    const name = new URL(route.request().url()).pathname.slice(1);
    if (name === "") {
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${css}</style><style>html, body, figure { margin: 0; }</style></head><body class="k2-ui k2b-ui"><div id="root"></div><script type="module" src="/steady-press.browser-fixture.js"></script></body></html>`,
      });
    }
    if (name === "picture.svg") {
      await picture;
      return route.fulfill({
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="120"><rect width="200" height="120" fill="gray"/></svg>',
      });
    }
    const code = files.get(name);
    return code === undefined ? route.fulfill({ status: 404, body: "" }) : route.fulfill({ contentType: "text/javascript", body: code });
  });
  await page.goto(`${ORIGIN}/#${new URLSearchParams({ mode, doc: text })}`);
  await page.waitForFunction(() => window.twoPeople?.ready());
  await settled(page);
  return page;
};

const text = (page: Page) => page.evaluate(() => window.twoPeople.text());
const selected = (page: Page) => page.evaluate(() => window.twoPeople.selected());
const point = (page: Page, place: string, offset = 0) =>
  page.evaluate(({ place, offset }) => window.twoPeople.point(place, offset), { place, offset });
const graceWrites = async (page: Page, before: string, insert: string) => {
  await page.evaluate(({ before, insert }) => window.twoPeople.graceWrites(before, insert), { before, insert });
  await settled(page);
};
const press = async (page: Page, place: string, offset = 0) => {
  const at = await point(page, place, offset);
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  return at;
};
const click = async (page: Page, place: string) => {
  await press(page, place);
  await page.mouse.up();
};
/** One click chooses a cell, and Enter opens it for its letters. */
const openCell = async (page: Page, place: string) => {
  await click(page, place);
  await page.keyboard.press("Enter");
};
const written = (before: string, insert: string, into = doc) => into.replace(before, () => insert + before);

/** Every kind of text that Ada presses in, and what Grace writes meanwhile. */
const presses: { kind: string; into: string; changes: Record<string, [before: string, insert: string]> }[] = [
  {
    kind: "a line of text",
    into: "body reads",
    changes: {
      above: ["The first", "Something new.\n\n"],
      "earlier in the line": ["A plain", "Listen: "],
      "one narrow letter earlier in the line": ["A plain", "i"],
      "at the place": ["body reads", "thing and every"],
      below: ["The last", "Something new.\n\n"],
    },
  },
  {
    kind: "a list",
    into: "ries from",
    changes: {
      above: ["- Apples", "- Pears from the cellar\n"],
      "earlier in the entry": ["Cherries", "Red "],
      below: ["- [ ] Order", "Later:\n\n"],
    },
  },
  {
    kind: "a task",
    into: "turn the broken",
    changes: {
      above: ["- [ ] Order", "- [ ] Sweep the floor\n"],
      "earlier in the task": ["Return", "Then "],
      below: ["The last", "Something new.\n\n"],
    },
  },
  {
    kind: "a table",
    into: "tion",
    changes: {
      "in a row above": ["| Harbour", "| Airport | West |\n"],
      "earlier in the cell": ["Station", "Old "],
      below: ["The last", "Something new.\n\n"],
    },
  },
  {
    kind: "the text below a table",
    into: "ast line of",
    changes: { "in a row above": ["| Harbour", "| Airport | West |\n"], above: ["The first", "Something new.\n\n"] },
  },
];

for (const mode of ["formatted", "source"] as const)
  describe(`the button is down (${mode})`, () => {
    for (const { kind, into, changes } of presses)
      for (const [where, [before, insert]] of Object.entries(changes))
        test(`a click in ${kind} stays a click when Grace writes ${where}`, async () => {
          const page = await open(mode);
          try {
            // One click chooses a cell of the table; the press after it goes into its text.
            if (kind === "a table" && mode === "formatted") await click(page, into);
            const at = await press(page, into);
            await graceWrites(page, before, insert);
            await page.mouse.move(at.x + 1, at.y);
            await page.mouse.move(at.x + 2, at.y + 1);
            await page.mouse.up();
            await page.keyboard.type("Hallo");
            // The pressed place comes before what Grace writes there.
            const expected = before === into ? written(into, `Hallo${insert}`) : written(into, "Hallo", written(before, insert));
            expect(await text(page)).toBe(expected);
          } finally {
            await page.close();
          }
        }, 15_000);
  });

describe("beyond a click", () => {
  const line = "plain line that everybody reads";
  const above: [string, string] = ["The first", "Something new.\n\n"];
  const withPage = async (run: (page: Page) => Promise<void>, ...options: Parameters<typeof open>) => {
    const page = await open(...options);
    try {
      await run(page);
    } finally {
      await page.close();
    }
  };

  test(
    "Undo right after such a click takes back only what Ada wrote",
    () =>
      withPage(async (page) => {
        const at = await press(page, "body reads");
        await graceWrites(page, ...above);
        await page.mouse.move(at.x + 2, at.y);
        await page.mouse.up();
        await page.keyboard.type("Hallo");
        await page.keyboard.press("ControlOrMeta+z");
        expect(await text(page)).toBe(written(...above));
      }, "formatted"),
    15_000,
  );

  test(
    "a drag over one letter selects that letter, in both directions",
    () =>
      withPage(async (page) => {
        for (const [from, to] of [
          ["body reads", "ody reads"],
          ["ody reads", "body reads"],
        ] as const) {
          const start = await press(page, from);
          const end = await point(page, to);
          const steps = Math.round(Math.abs(end.x - start.x));
          await page.mouse.move(end.x, end.y, { steps });
          await page.mouse.up();
          expect(await selected(page)).toEqual(["b"]);
        }
      }, "formatted"),
    15_000,
  );

  test(
    "a drag that is under way keeps its selection until the pointer goes on, and then follows it",
    () =>
      withPage(async (page) => {
        await press(page, line);
        const on = await point(page, "that everybody");
        await page.mouse.move(on.x, on.y, { steps: 6 });
        expect(await selected(page)).toEqual(["plain line "]);
        await graceWrites(page, ...above);
        expect(await selected(page)).toEqual(["plain line "]);
        await page.mouse.move(on.x + 2, on.y + 1);
        expect(await selected(page)).toEqual(["plain line "]);
        const end = await point(page, " reads");
        await page.mouse.move(end.x, end.y, { steps: 6 });
        await page.mouse.up();
        expect(await selected(page)).toEqual(["plain line that everybody"]);
        await page.keyboard.type("Hallo");
        expect(await text(page)).toBe(written(...above).replace("plain line that everybody", "Hallo"));
      }, "formatted"),
    15_000,
  );

  test(
    "a drag that begins after the text moved selects from the pressed place to the letter below the pointer",
    () =>
      withPage(async (page) => {
        const at = await press(page, line);
        await graceWrites(page, ...above);
        await page.mouse.move(at.x + 2, at.y);
        expect(await selected(page)).toEqual([""]);
        const end = await point(page, " reads");
        await page.mouse.move(end.x, end.y, { steps: 6 });
        await page.mouse.up();
        expect(await selected(page)).toEqual(["plain line that everybody"]);
      }, "formatted"),
    15_000,
  );

  test(
    "a double click keeps its word",
    () =>
      withPage(async (page) => {
        const at = await point(page, "body reads");
        await page.mouse.click(at.x, at.y);
        await page.mouse.down({ clickCount: 2 });
        expect(await selected(page)).toEqual(["everybody"]);
        await graceWrites(page, ...above);
        await page.mouse.move(at.x + 2, at.y);
        await page.mouse.up({ clickCount: 2 });
        await page.keyboard.type("Hallo");
        expect(await text(page)).toBe(written(...above).replace("everybody", "Hallo"));
      }, "formatted"),
    15_000,
  );

  test(
    "a second caret stays a caret",
    () =>
      withPage(async (page) => {
        const first = await point(page, "garden");
        await page.mouse.click(first.x, first.y);
        const key = await page.evaluate(() => window.twoPeople.secondCaretKey());
        await page.keyboard.down(key);
        const at = await press(page, "body reads");
        await graceWrites(page, ...above);
        await page.mouse.move(at.x + 2, at.y);
        await page.mouse.up();
        await page.keyboard.up(key);
        expect(await selected(page)).toEqual(["", ""]);
        await page.keyboard.type("Hallo");
        expect(await text(page)).toBe(
          written(...above)
            .replace("garden", "Hallogarden")
            .replace("body reads", "Hallobody reads"),
        );
      }, "source"),
    15_000,
  );

  test(
    "a click into selected text places the caret there, also when the pointer never moves",
    () =>
      withPage(async (page) => {
        await page.evaluate((line) => window.twoPeople.select(line), line);
        await press(page, "that everybody");
        await graceWrites(page, ...above);
        await page.mouse.up();
        await page.keyboard.type("Hallo");
        expect(await text(page)).toBe(written(...above).replace("that everybody", "Hallothat everybody"));
      }, "formatted"),
    15_000,
  );

  test("a picture above that gets its height does not select either", async () => {
    const picture = Promise.withResolvers<void>();
    const note = `![Picture](${ORIGIN}/picture.svg)\n\n${doc}`;
    await withPage(
      async (page) => {
        const at = await press(page, "body reads");
        picture.resolve();
        await page.waitForFunction((y) => window.twoPeople.point("body reads", 0).y > y + 50, at.y);
        await page.mouse.move(at.x + 2, at.y);
        await page.mouse.up();
        await page.keyboard.type("Hallo");
        expect(await text(page)).toBe(written("body reads", "Hallo", note));
      },
      "formatted",
      note,
      picture.promise,
    );
  }, 15_000);

  test(
    "a scroll is no move of the text: the next pixel of a drag selects what is below the pointer",
    () =>
      withPage(
        async (page) => {
          await press(page, "Line 5 ");
          const on = await point(page, "Line 10 ");
          await page.mouse.move(on.x, on.y, { steps: 6 });
          const lines = async () => (await selected(page))[0]!.split("\n").length;
          expect(await lines()).toBe(6);
          await page.mouse.wheel(0, 200);
          await page.waitForFunction(() => window.scrollY >= 200);
          await settled(page);
          await page.mouse.move(on.x + 1, on.y);
          expect(await lines()).toBeGreaterThan(10);
          await page.mouse.up();
        },
        "source",
        Array.from({ length: 120 }, (_, line) => `Line ${line} of a long text.`).join("\n"),
      ),
    15_000,
  );

  test(
    "in an open cell, a slow drag selects letter by letter",
    () =>
      withPage(async (page) => {
        await openCell(page, "Station");
        const at = await press(page, "Station");
        for (const letters of [1, 2, 3]) {
          const end = await point(page, "Station", letters);
          for (let x = at.x; x <= end.x + 1; x += 1) await page.mouse.move(x, at.y);
          expect(await page.evaluate(() => window.twoPeople.selectedInPage())).toBe("Station".slice(0, letters));
        }
        await page.mouse.up();
      }, "formatted"),
    15_000,
  );

  test(
    "in an open cell, a drag that is under way keeps its letters until the pointer goes on",
    () =>
      withPage(async (page) => {
        const letters = () => page.evaluate(() => window.twoPeople.selectedInPage());
        await openCell(page, "Station");
        await press(page, "Station");
        const on = await point(page, "Station", 3);
        await page.mouse.move(on.x, on.y, { steps: 6 });
        expect(await letters()).toBe("Sta");
        await graceWrites(page, ...above);
        await page.mouse.move(on.x + 2, on.y + 1);
        expect(await letters()).toBe("Sta");
        const end = await point(page, "Station", 5);
        await page.mouse.move(end.x, end.y, { steps: 6 });
        await page.mouse.up();
        expect(await letters()).toBe("Stati");
      }, "formatted"),
    15_000,
  );

  test(
    "in an open cell, a drag that begins after the text moved selects from the pressed place",
    () =>
      withPage(async (page) => {
        await openCell(page, "Station");
        const at = await press(page, "Station", 2);
        await graceWrites(page, ...above);
        await page.mouse.move(at.x + 2, at.y);
        const end = await point(page, "Station", 5);
        await page.mouse.move(end.x, end.y, { steps: 6 });
        await page.mouse.up();
        expect(await page.evaluate(() => window.twoPeople.selectedInPage())).toBe("ati");
      }, "formatted"),
    15_000,
  );

  test(
    "a click into the open source of a table stays a click",
    () =>
      withPage(async (page) => {
        await page.evaluate(() => window.twoPeople.openTableSource());
        await page.locator(".k2b-ste-table-source .cm-line").first().waitFor();
        await settled(page);
        const at = await press(page, "tion | South");
        await graceWrites(page, ...above);
        await page.mouse.move(at.x + 2, at.y);
        await page.mouse.up();
        await page.keyboard.type("Hallo");
        expect(await page.evaluate(() => window.twoPeople.tableSource())).toBe(
          "| Name | Place |\n| --- | --- |\n| Harbour | North |\n| StaHallotion | South |",
        );
      }, "formatted"),
    15_000,
  );
});
