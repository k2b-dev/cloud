import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-lookup-dialog.client";

// A Lookup directly in a Dialog stands on the dialog's text edge, as its title and its buttons do (Mail's "Verknüpfen",
// Accounts' "Mitglieder hinzufügen"): the search field's box and the words of "Gewählt", "Treffer", the rows and the
// hint. In a popover or a filter it keeps the popover's geometry. While the person types, the dialog keeps its place and
// height, and the hint about the limit shows only when a search filled it.
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-lookup-dialog.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const open = async (width: number, hash: string) => {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  await page.route("https://lookup.test/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    }),
  );
  await page.goto(`https://lookup.test/#${hash}`);
  await page.addScriptTag({ content: client });
  await page.waitForFunction(() => window.__k2Mounted === true);
  return { page, errors };
};

/** Where the dialog stands and how tall it is, once the list shows these options. */
const frameWith = async (page: Page, options: string[]) => {
  await page
    .waitForFunction(
      (names) =>
        JSON.stringify([...document.querySelectorAll('[role="option"]')].map((option) => option.textContent?.trim())) ===
        JSON.stringify(names),
      options,
    )
    .catch(async (error: unknown) => {
      throw new Error(
        `the list shows ${JSON.stringify(await page.getByRole("option").allTextContents())}, not ${JSON.stringify(options)}`,
        { cause: error },
      );
    });
  await settled(page);
  return frame(page);
};
const frame = (page: Page) =>
  page.getByRole("dialog").evaluate((element) => {
    const box = element.getBoundingClientRect();
    return { top: Math.round(box.top), height: Math.round(box.height) };
  });
const hint = (page: Page) => page.locator(".k2-lookup-hint");

for (const width of [1440, 390])
  test(`at ${width} a lookup in a dialog stands on the edge of the dialog's title and buttons`, async () => {
    // three of four people fill the limit, so the hint shows
    const { page, errors } = await open(width, "limit=3");
    try {
      const dialog = page.getByRole("dialog", { name: "Mitglieder hinzufügen" });
      await dialog.getByRole("option", { name: "Ben Schulz" }).waitFor();
      await settled(page);
      const edges = await dialog.evaluate((element) => {
        const frame = element.getBoundingClientRect();
        const box = (selector: string) => element.querySelector(selector)!.getBoundingClientRect();
        // where the words of a part start: its box and its padding
        const words = (selector: string) => {
          const part = element.querySelector(selector)!;
          return part.getBoundingClientRect().left + Number.parseFloat(getComputedStyle(part).paddingLeft);
        };
        const left = (x: number) => Math.round(x - frame.left - element.clientLeft);
        const right = (x: number) => Math.round(frame.right - element.clientLeft - x);
        return {
          title: left(box(".k2-dialog-title").left),
          search: left(box(".k2-lookup-search").left),
          heads: [...element.querySelectorAll(".k2-opt-head")].map((head) =>
            left(head.getBoundingClientRect().left + Number.parseFloat(getComputedStyle(head).paddingLeft)),
          ),
          row: left(words(".k2-opt")),
          hint: left(words(".k2-lookup-hint")),
          searchEnd: right(box(".k2-lookup-search").right),
          buttonsEnd: right(box('[data-slot="foot"] .k2-btn[data-variant="primary"]').right),
        };
      });
      const edge = width < 1024 ? 16 : 20;
      expect(edges).toEqual({
        title: edge,
        search: edge,
        heads: [edge, edge],
        row: edge,
        hint: edge,
        searchEnd: edges.buttonsEnd,
        buttonsEnd: edges.buttonsEnd,
      });
      expect(edges.buttonsEnd).toBe(edge);
      expect(await dialog.getByRole("searchbox", { name: "Personen suchen" }).getAttribute("placeholder")).toBe("Name oder Adresse");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

for (const width of [390, 1440]) {
  test(`at ${width} a search under the limit shows no hint, and the dialog keeps its place while the list narrows`, async () => {
    const { page, errors } = await open(width, "people=4");
    try {
      const first = await frameWith(page, ["Ada Renz", "Ben Schulz", "Clara Vogt", "Dana Ilić"]);
      // four people under a limit of eight: every match shows, and nothing says there may be more
      expect(await hint(page).count()).toBe(0);
      const field = page.getByRole("searchbox", { name: "Personen suchen" });
      await field.fill("ben");
      expect(await frameWith(page, ["Ada Renz", "Ben Schulz"])).toEqual(first);
      await field.fill("zzz");
      await page.locator('[data-k2-part="Empty"]').waitFor();
      await settled(page);
      expect(await frame(page)).toEqual(first);
      await field.fill("");
      expect(await frameWith(page, ["Ada Renz", "Ben Schulz", "Clara Vogt", "Dana Ilić"])).toEqual(first);
      expect(await hint(page).count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  test(`at ${width} the hint shows while a search fills the limit and leaves with a narrower one, in the same height`, async () => {
    const { page, errors } = await open(width, "people=12");
    try {
      const eight = ["Ada Renz", "Ben Schulz", "Clara Vogt", "Dana Ilić", "Emil Brandt", "Frida Haas", "Gero Lindner", "Hanna Pohl"];
      const first = await frameWith(page, eight);
      expect(await hint(page).textContent()).toBe("Zeigt bis zu 8 Treffer. Genauer suchen zeigt andere.");
      await page.getByRole("searchbox", { name: "Personen suchen" }).fill("ra");
      expect(await frameWith(page, ["Ada Renz", "Clara Vogt", "Emil Brandt", "Ida Kranz", "Kira Sommer"])).toEqual(first);
      expect(await hint(page).count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
}

test("choosing the last match never announces that the same search found nothing", async () => {
  const { page, errors } = await open(820, "people=12&touch&single");
  try {
    const field = page.getByRole("searchbox");
    await field.fill("Clara");
    await page.getByRole("option", { name: "Clara Vogt" }).waitFor();
    await page.getByRole("option", { name: "Ben Schulz" }).waitFor({ state: "detached" });
    await page.getByRole("option", { name: "Clara Vogt" }).click();
    await page.getByRole("option", { name: "Clara Vogt", selected: true }).waitFor();
    await settled(page);
    expect(await page.locator(".k2-lookup").textContent()).not.toContain("Keine Treffer");
    expect(await page.locator('[data-k2-part="Empty"]').count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

test("in a short touch dialog the last match and the selection remain in reach together", async () => {
  const { page, errors } = await open(390, "people=12&limit=12&touch");
  try {
    const option = (name: string) => page.getByRole("option", { name });
    const box = page.getByRole("searchbox");
    const choice = page.getByRole("button", { name: "Auswahl (2)" });
    await option("Lea Martens").waitFor();
    await page.setViewportSize({ width: 320, height: 395 });
    await settled(page);
    const before = await box.boundingBox();
    await option("Lea Martens").click();
    await choice.waitFor();
    await settled(page);
    expect((await box.boundingBox())!.y).toBeCloseTo(before!.y, 0);
    expect((await option("Lea Martens").boundingBox())!.height).toBeGreaterThanOrEqual(48);
    const save = await page.getByRole("button", { name: "Hinzufügen" }).boundingBox();
    expect(save!.y + save!.height).toBeLessThanOrEqual(395);
    await box.fill("zzz");
    await page.locator('[data-k2-part="Empty"]').waitFor();
    await choice.click();
    await option("Lea Martens").waitFor();
    expect(await page.getByRole("option").allTextContents()).toEqual(["Ada Renz", "Lea Martens"]);
    await option("Lea Martens").click();
    await option("Ada Renz").click();
    await settled(page);
    expect(await box.evaluate((e) => document.activeElement === e)).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

// A chosen row goes to the top and its neighbour takes its place (review of #7152).
for (const [mode, twice] of [
  ["people=12&limit=12", ["Ada Renz", "Dana Ilić"]],
  ["people=12&limit=12&single", ["Dana Ilić"]],
] as const)
  test(`a double click in a lookup takes the row once, and not the one that comes to its place (${mode})`, async () => {
    const { page, errors } = await open(1440, mode);
    try {
      const chosen = () => page.locator('[role="option"][aria-selected="true"]').allTextContents();
      for (const gap of [0, 150, 300]) {
        const row = page.getByRole("option", { name: "Dana Ilić" });
        await row.waitFor();
        await settled(page);
        const { x, y, width, height } = (await row.boundingBox())!;
        const press = () => page.mouse.click(x + width / 2, y + height / 2);
        await press();
        if (gap) await page.waitForTimeout(gap);
        await press();
        await settled(page);
        expect({ gap, chosen: (await chosen()).map((name) => name.trim()) }).toEqual({ gap, chosen: [...twice] });
        // back to how it began, with one press that comes later
        await page.waitForTimeout(550);
        await page.getByRole("option", { name: mode.endsWith("single") ? "Ada Renz" : "Dana Ilić" }).click();
        await page.waitForTimeout(550);
      }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);
