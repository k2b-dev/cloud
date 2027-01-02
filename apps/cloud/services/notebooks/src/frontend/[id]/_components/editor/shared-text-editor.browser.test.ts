/**
 * Notebook on the shared @k2b/ui TextEditor (Gate 5 regression): direct cell editing
 * with formulas, cell keys, toolbar and menu, F3 A server actions, paste, undo next to
 * another person, captions, and the Notebook paths that existed before the grid.
 * Builds shared UI entry points from source so a stale dist cannot mask a regression.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Browser, type BrowserContextOptions, type Page, devices as playwrightDevices } from "playwright";
import { expect as playwrightExpect } from "playwright/test";
import { browserName, hoverInPlace, launchBrowser, pageErrors, settled } from "../../../../../../../../../packages/ui/test/browser";
import { startNotebookEditorFixture } from "./shared-text-editor.browser-fixture";

let browser: Browser;
let server: Awaited<ReturnType<typeof startNotebookEditorFixture>>;
beforeAll(async () => {
  server = await startNotebookEditorFixture();
  browser = await launchBrowser();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  server?.stop();
});

const { defaultBrowserType: _, ...phone } = playwrightDevices[browserName === "webkit" ? "iPhone 15" : "Pixel 7"];
const desktop: BrowserContextOptions = { viewport: { width: 1280, height: 860 } };

const open = async (options: { doc?: string; device?: BrowserContextOptions } = {}) => {
  const context = await browser.newContext(options.device ?? desktop);
  const page = await context.newPage();
  const errors = pageErrors(page);
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  const url = new URL(server.url.href);
  if (options.doc) url.searchParams.set("doc", options.doc);
  await page.goto(url.href);
  await page.waitForFunction(() => window.noteHarness?.ready());
  return {
    page,
    errors,
    close: async () => {
      await context.close();
      expect(errors).toEqual([]);
    },
  };
};

const cell = (page: Page, row: number, column: number) => page.locator(`.k2b-ste-cell[data-r="${row}"][data-c="${column}"]`);
const wideTableDoc = (() => {
  const headers = Array.from({ length: 8 }, (_, index) => `Column ${index + 1}`).join(" | ");
  return `| ${headers} |\n| ${Array.from({ length: 8 }, () => "---").join(" | ")} |\n| ${headers} |\n\nAfter`;
})();
const toolbarButton = (page: Page, name: string) => page.locator(".notebooks-editor-toolbar").getByRole("button", { name, exact: true });
// Rarer marks stand in the pill's "⋮" (cloud-dev/notebooks-editor-pill v1).
const moreAction = async (page: Page, name: string) => {
  await toolbarButton(page, "Insert").click();
  await page.getByRole("menuitem", { name: new RegExp(`^${name}`) }).click();
};
const text = (page: Page) => page.evaluate(() => window.noteHarness.text());
const waitForText = async (page: Page, expected: string) => {
  try {
    await page.waitForFunction((value) => window.noteHarness.text().includes(value), expected, { timeout: 1_000 });
  } catch (cause) {
    throw new Error(`Expected document to contain ${JSON.stringify(expected)}; received ${JSON.stringify(await text(page))}`, { cause });
  }
};
/** The one input field of the table; it stands over the chosen cell and has the focus. */
const field = (page: Page) => page.locator(".k2b-ste-field");
const activeCell = (page: Page) =>
  page.evaluate(() => {
    const active = document.activeElement;
    const wrap = active?.matches(".k2b-ste-field") ? active.closest<HTMLElement>(".k2b-ste-table") : null;
    return wrap ? `${wrap.dataset.activeR},${wrap.dataset.activeC}` : null;
  });
/** A closing sheet can detach before the dialog's next-frame focus return. Wait for the cell, not the sheet's picture. */
const waitForCellFocus = (page: Page, row: number, column: number) =>
  page.locator(`.k2b-ste-table[data-active-r="${row}"][data-active-c="${column}"] .k2b-ste-field:focus`).waitFor({ state: "attached" });
const notice = (page: Page) => page.locator(".k2b-ste-notice");
const checkAlignmentGlyphs = async (page: Page) => {
  const glyphs = await page.locator(".k2b-ste-align-choice:visible > i:not(.k2b-dropdown__check)").evaluateAll((icons) =>
    icons.map((icon) => {
      const style = getComputedStyle(icon);
      const content = getComputedStyle(icon, "::before").content;
      return (
        style.display !== "none" &&
        style.visibility !== "hidden" &&
        icon.getBoundingClientRect().width > 0 &&
        content !== "none" &&
        content !== "normal" &&
        content !== '""'
      );
    }),
  );
  expect(glyphs).toEqual([true, true, true]);
};

describe("Notebook on the shared text editor", () => {
  const tagDoc = [
    "Intro",
    "",
    "#alone",
    "",
    "#blue #green text #blue #orange",
    "",
    "| Product | Tags |",
    "| --- | --- |",
    "| Oak | `code #blue` #blue #green |",
    "",
    ":::info Workshop",
    "Keep **this** #blue #green",
    "And #alone",
    ":::",
    "",
    "End `code #blue #green`",
    "",
    "```",
    "#blue #green",
    "```",
  ].join("\n");

  test("tag actions distinguish groups, single tags, code, cells and notices", async () => {
    const { page, close } = await open({ doc: tagDoc });
    try {
      expect(await page.locator(".cm-tag-pill").count()).toBe(10);
      expect(await page.locator(".cm-tag-add").count()).toBe(4);
      expect(await page.locator(".cm-tag-remove").count()).toBe(10);
      expect(await page.locator(".cm-tag-pill").first().getAttribute("href")).toBe("/app/notebooks/Book01/tags/alone");
      const style = await page
        .locator(".cm-tag-pill")
        .first()
        .evaluate((el) => ({
          height: el.getBoundingClientRect().height,
          font: getComputedStyle(el).fontSize,
          fill: getComputedStyle(el).backgroundColor,
        }));
      expect(style.height).toBe(20);
      expect(style.font).toBe("12px");
      expect(style.fill).not.toBe("rgba(0, 0, 0, 0)");
      await page.evaluate(() => window.noteHarness.setReadOnly(true));
      await page.waitForFunction(() => document.querySelector(".k2b-ste-table")?.getAttribute("data-readonly") === "1");
      expect(await page.locator(".cm-tag-remove:visible, .cm-tag-add:visible").count()).toBe(0);
      expect(await page.locator(".cm-tag-pill").count()).toBe(10);
      await page.evaluate(() => window.noteHarness.setRich(false));
      await page.locator(".cm-tag-pill").first().waitFor({ state: "detached" });
      expect(await text(page)).toBe(tagDoc);
    } finally {
      await close();
    }
  });

  for (const by of ["typed", "written by another person"] as const)
    test(`a tag with a slash that is ${by} becomes one pill, and its x removes all of it`, async () => {
      const { page, close } = await open({ doc: "# Costs\n\nWrite here\n\nLast line" });
      try {
        const words = " #project/alpha for the kickoff";
        if (by === "typed") {
          await page.evaluate(() => window.noteHarness.placeCaret("Write here", "Write here".length));
          await page.keyboard.type(words);
        } else
          await page.evaluate((words) => {
            for (let at = 0; at < words.length; at++) window.noteHarness.peerType(`Write here${words.slice(0, at)}`, words[at]!);
          }, words);
        await page.locator(".cm-line", { hasText: "Last line" }).click();
        const pill = page.locator(".cm-tag-pill");
        await playwrightExpect(pill).toHaveText(["#project/alpha"]);
        expect(await pill.getAttribute("href")).toBe("/app/notebooks/Book01/tags/project%2Falpha");
        await page.locator(".nb-inline-tag").hover();
        await page.locator(".cm-tag-remove").click();
        expect(await text(page)).toBe("# Costs\n\nWrite here for the kickoff\n\nLast line");
      } finally {
        await close();
      }
    });

  // A valid definition of a link lets the tag below begin an HTML block, and the table in it is only text. An edit in one
  // line so decides about a table two lines below, which the edited line does not show. An edit of the person keeps a table
  // with an empty line above it, so the one that takes the table away comes from another person.
  for (const [change, link, tag, by, words, before, after] of [
    ["an edit that makes a link definition invalid", "[site]: https://example.com", '<a id="costs">', "person", " our site", 0, 1],
    ["an edit of another person that makes a link definition valid", "[a", "<br>", "peer", "]: /x", 1, 0],
  ] as const)
    test(`${change} above an HTML line changes the table below at once`, async () => {
      const { page, close } = await open({
        doc: `# Note\n\n${link}\n${tag}\n| A | B |\n| - | - |\n| 1 | 2 |\n\nLast line`,
      });
      try {
        const tables = page.locator(".k2b-ste-table");
        await playwrightExpect(page.locator(".cm-line", { hasText: "Last line" })).toBeVisible();
        await playwrightExpect(tables).toHaveCount(before);
        if (by === "person") {
          await page.evaluate((link) => window.noteHarness.placeCaret(link, link.length), link);
          await page.keyboard.type(words);
        } else await page.evaluate(([link, words]) => window.noteHarness.peerType(link, words), [link, words] as const);
        await playwrightExpect(tables).toHaveCount(after);
        await page.locator(".cm-line", { hasText: "Last line" }).click();
        await page.keyboard.type(" more");
        await playwrightExpect(tables).toHaveCount(after);
      } finally {
        await close();
      }
    });

  test("tag actions on touch pick an existing tag, never apply a stale choice and honor lost write access", async () => {
    const doc = "Start\n\n#green #blue\n\nEnd";
    const { page, close } = await open({ doc, device: { ...phone, viewport: { width: 390, height: 844 }, colorScheme: "dark" } });
    try {
      page.setDefaultTimeout(4000);
      await page.route("**/api/notebooks/*/tags*", (route) => route.fulfill({ json: [{ tag: "oak", count: 1 }] }));
      const plus = page.locator(".cm-tag-add");
      const field = page.getByRole("textbox", { name: "Find or create a tag" });
      await plus.tap();
      await field.fill("#green");
      expect(await page.getByRole("status").filter({ hasText: "Already in this group." }).count()).toBe(1);
      await field.fill("");
      await page.getByRole("list", { name: "Find or create a tag" }).getByRole("button", { name: "oak" }).tap();
      expect(await text(page)).toBe(doc.replace("#blue", "#blue #oak"));
      await page.evaluate(() => window.noteHarness.undo());
      await plus.tap();
      await field.fill("stale");
      await page.evaluate(() => window.noteHarness.peerType("Start", " (peer)"));
      await field.waitFor({ state: "detached" });
      expect(await text(page)).toBe(doc.replace("Start", "Start (peer)"));
      await plus.tap();
      await field.fill("blocked");
      await page.evaluate(() => window.noteHarness.setReadOnly(true));
      await field.waitFor({ state: "detached" });
      expect(await text(page)).toBe(doc.replace("Start", "Start (peer)"));
    } finally {
      await close();
    }
  }, 30_000);

  test("tag actions retry failed suggestions and leave the note unchanged until selection", async () => {
    const { page, close } = await open({ doc: "Start\n\n#green #blue" });
    try {
      page.setDefaultTimeout(4000);
      let requests = 0;
      await page.route("**/api/notebooks/*/tags*", (route) =>
        route.fulfill({ json: ++requests === 1 ? {} : [{ tag: "cedar", count: 2 }] }),
      );
      await page.locator(".cm-tag-add").click();
      await page.locator(".nb-tag-picker").getByRole("button", { name: "Retry" }).click();
      expect(await text(page)).toBe("Start\n\n#green #blue");
      await page.getByRole("list", { name: "Find or create a tag" }).getByRole("button", { name: "cedar" }).click();
      expect(await text(page)).toBe("Start\n\n#green #blue #cedar");
      expect(requests).toBe(2);
    } finally {
      await close();
    }
  }, 30_000);

  test("tag actions follow edits that join and split groups while typing", async () => {
    const { page, close } = await open({ doc: "Start\n\n#oak   #wood\n\nEnd" });
    try {
      const plus = page.locator(".cm-tag-add");
      await page.evaluate(() => window.noteHarness.placeCaret("#wood", 5));
      expect(await plus.count()).toBe(1);
      await page.evaluate(() => window.noteHarness.placeCaret("#oak", 5));
      await page.keyboard.type("and");
      expect(await plus.count()).toBe(0);
      await page.keyboard.press("Backspace");
      await page.keyboard.press("Backspace");
      await page.keyboard.press("Backspace");
      expect(await plus.count()).toBe(1);
      await page.keyboard.press("Enter");
      expect(await plus.count()).toBe(0);
      expect(await text(page)).toContain("#oak \n#wood");
    } finally {
      await close();
    }
  });

  for (const [where, selector, group] of [
    ["paragraph", ".cm-line", "#blue #orange"],
    ["cell", ".k2b-ste-cell", "#blue #green |"],
    ["notice", ".cm-notice-card-widget", "#blue #green\nAnd"],
  ] as const) {
    test("tag actions in a " + where + " change only the chosen occurrence and undo in one step", async () => {
      const { page, close } = await open({ doc: tagDoc });
      try {
        page.setDefaultTimeout(3000);
        await page.route("**/api/notebooks/*/tags*", (route) => route.fulfill({ json: [{ tag: "oak", count: 1 }] }));
        await page.evaluate(() => window.noteHarness.peerType("Intro", " with a peer"));
        const before = tagDoc.replace("Intro", "Intro with a peer");
        await waitForText(page, "with a peer");
        const area = page.locator(selector);
        await area.getByRole("button", { name: "Remove #blue here" }).last().click();
        expect(await text(page)).toBe(before.replace(group, group.slice(6)));
        await page.evaluate(() => window.noteHarness.undo());
        expect(await text(page)).toBe(before);
        const plus = area.locator(".cm-tag-add").last();
        await plus.click();
        const field = page.getByRole("textbox", { name: "Find or create a tag" });
        await field.fill("oak");
        await field.press("Escape");
        expect(await text(page)).toBe(before);
        await plus.click();
        await field.fill("wood/oak");
        await field.press("Enter");
        expect(await text(page)).toBe(before.replace(group, group.replace(/(green|orange)/, "$1 #wood/oak")));
        await page.evaluate(() => window.noteHarness.undo());
        expect(await text(page)).toBe(before);
      } finally {
        await close();
      }
    });
  }

  test("edits a formula table directly and keeps evaluated results, captions and unchanged source", async () => {
    const { page, errors, close } = await open();
    try {
      expect(await cell(page, 1, 2).textContent()).toContain("100");
      // One anchor label above the table, without @; the source line stays in the text.
      expect(await page.locator(".md-block-handle").count()).toBe(1);
      expect(await page.locator(".md-block-handle").textContent()).toBe("costs");

      const before = await text(page);
      await cell(page, 1, 1).click();
      expect(await activeCell(page)).toBe("1,1");
      await page.keyboard.type("4");
      await waitForText(page, "| Design | 4 |");
      expect(await text(page)).toBe(before.replace("| Design | 2 |", "| Design | 4 |"));
      // The dependent formula cell refreshes while its source stays the formula.
      await page.waitForFunction(() => document.querySelector('.k2b-ste-cell[data-r="1"][data-c="2"]')?.textContent?.includes("200"));
      expect(await text(page)).toContain("=Hours*50");

      // The open formula cell shows its source; leaving it shows the result again.
      await cell(page, 1, 2).click();
      await page.keyboard.press("F2");
      expect(await field(page).textContent()).toBe("=Hours*50");
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => document.querySelector('.k2b-ste-cell[data-r="1"][data-c="2"]')?.textContent?.includes("200"));
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  test("Tab and Shift+Tab move, and Tab in the last cell appends a row; appending works offline and is one undo step", async () => {
    const { page, close } = await open();
    try {
      await page.evaluate(() => window.noteHarness.setOnline(false));
      await cell(page, 1, 0).click();
      await page.keyboard.press("Tab");
      expect(await activeCell(page)).toBe("1,1");
      await page.keyboard.press("Shift+Tab");
      expect(await activeCell(page)).toBe("1,0");
      await cell(page, 2, 2).click();
      await page.keyboard.press("Tab");
      await page.waitForFunction(() => document.querySelectorAll(".k2b-ste-table tr").length === 4);
      expect(await activeCell(page)).toBe("3,0");
      await page.keyboard.type("Test");
      await waitForText(page, "| Test  |");
      await page.keyboard.press("Enter");
      // Enter in the last row finishes the cell and adds nothing; Tab in the last cell adds the row.
      expect(await activeCell(page)).toBe("3,0");
      await page.keyboard.press("End");
      await page.keyboard.press("Tab");
      await page.waitForFunction(() => document.querySelectorAll(".k2b-ste-table tr").length === 5);
      expect(await activeCell(page)).toBe("4,0");
      await page.keyboard.press("ControlOrMeta+z");
      await page.waitForFunction(() => document.querySelectorAll(".k2b-ste-table tr").length === 4);
      expect(await text(page)).toContain("| Test  |");
    } finally {
      await close();
    }
  });

  test("participant colour is interpreted only as a colour", async () => {
    const { page, close } = await open();
    const requests: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("presence.invalid")) requests.push(request.url());
    });
    try {
      await page.evaluate(() => window.noteHarness.peerCursor("Design", 'url("https://presence.invalid/image")'));
      const marked = page.locator('.k2b-ste-table [data-peer="Paul"]');
      await marked.waitFor();
      expect(await marked.evaluate((element) => getComputedStyle(element, "::after").backgroundImage)).toBe("none");
      expect(requests).toEqual([]);
    } finally {
      await close();
    }
  });

  test("search opened from a cell marks matching cells and keeps the document unchanged", async () => {
    const { page, close } = await open();
    try {
      const before = await text(page);
      await cell(page, 1, 0).click();
      await page.keyboard.press("ControlOrMeta+f");
      const search = page.locator('.cm-search input[name="search"]');
      await search.pressSequentially("Design");
      await page.waitForFunction(() =>
        document.querySelector('.k2b-ste-cell[data-r="1"][data-c="0"]')?.parentElement?.classList.contains("cm-searchMatch"),
      );
      await page.locator('.cm-search button[name="close"]').click();
      await page.waitForFunction(() => !document.querySelector(".k2b-ste-table .cm-searchMatch"));
      expect(await text(page)).toBe(before);
    } finally {
      await close();
    }
  });

  test("Notebook inline shortcuts and highlighting keep working inside cells", async () => {
    const { page, close } = await open();
    try {
      await cell(page, 1, 0).click();
      await page.keyboard.press("ControlOrMeta+Shift+h");
      await waitForText(page, "| ==Design== |");
      expect(await activeCell(page)).toBe("1,0");
      await toolbarButton(page, "Highlight").click();
      await waitForText(page, "| Design |");
      await page.keyboard.press("ControlOrMeta+e");
      await waitForText(page, "| `Design` |");
      await page.keyboard.press("ControlOrMeta+e");
      await waitForText(page, "| Design |");
      await page.keyboard.press("ControlOrMeta+Shift+s");
      await waitForText(page, "| ~~Design~~ |");
      expect(await activeCell(page)).toBe("1,0");
    } finally {
      await close();
    }
  });

  test("a selection keeps its colors in the text, a cell and the source of a table, without a rule for all below the focus", async () => {
    const { page, close } = await open();
    try {
      const color = (selector: string) =>
        page.evaluate((selector) => {
          const probe = document.body.appendChild(document.createElement("div"));
          probe.style.backgroundColor = "Highlight";
          const highlight = getComputedStyle(probe).backgroundColor;
          probe.remove();
          const { backgroundColor } = getComputedStyle(document.querySelector(selector)!, "::selection");
          return backgroundColor === highlight ? "Highlight" : backgroundColor;
        }, selector);
      await cell(page, 1, 0).click();
      await settled(page);
      expect(await color(".k2b-ste-field:focus")).toBe("Highlight");
      expect(await color(".cm-line")).toBe("rgba(0, 0, 0, 0)");
      await page.keyboard.press("Shift+F10");
      await page.getByRole("menuitem", { name: "Edit as Markdown", exact: true }).click();
      await page.locator(".k2b-ste-table-source .cm-focused").waitFor();
      await settled(page);
      expect(await color(".k2b-ste-table-source .cm-line")).toBe("Highlight");
      // Such a rule makes the browser style the whole note again whenever the focus leaves the text.
      const wide = await page.evaluate(() =>
        [...document.querySelectorAll("style")].flatMap((style) => style.textContent!.match(/^.*:focus ::selection.*$/gm) ?? []),
      );
      expect(wide).toEqual([]);
    } finally {
      await close();
    }
  });

  test("leaving a table cell for the style menu keeps keyboard focus and access to Undo", async () => {
    const { page, close } = await open();
    try {
      await cell(page, 1, 0).click();
      await toolbarButton(page, "Edit table").waitFor();
      const style = toolbarButton(page, "Text style: Normal text");
      await style.focus();
      await settled(page);
      expect(await style.evaluate((button) => button === document.activeElement)).toBe(true);
      await page.keyboard.press("Enter");
      await page.getByRole("menuitem", { name: /^Undo/ }).waitFor({ timeout: 2000 });
    } finally {
      await close();
    }
  });

  test("the Notebook toolbar formats the focused cell, keeps block formats out and opens the shared cell menu", async () => {
    const { page, close } = await open();
    try {
      await cell(page, 1, 0).click();
      await toolbarButton(page, "Bold").click();
      await waitForText(page, "| **Design** |");
      expect(await activeCell(page)).toBe("1,0");
      expect(await toolbarButton(page, "Bullet list").getAttribute("aria-disabled")).toBe("true");
      // A cell takes no checklist: the shared table menu stands in its place.
      await toolbarButton(page, "Edit table").waitFor();
      expect(await toolbarButton(page, "Checklist").count()).toBe(0);
      await toolbarButton(page, "Edit table").click();
      for (const item of [
        "Insert row above",
        "Insert row below",
        "Insert column left",
        "Insert column right",
        "Delete row",
        "Delete column",
      ])
        expect(await page.getByRole("menuitem", { name: new RegExp(`^${item}(?:\\s*Enter)?$`) }).isVisible()).toBe(true);
      await settled(page);
      await checkAlignmentGlyphs(page);
      const menuWidth = await page.locator(".k2b-ste-table-menu:visible").evaluate((element) => ({
        actual: element.getBoundingClientRect().width,
        expected: 18 * Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
      }));
      expect(Math.abs(menuWidth.actual - menuWidth.expected)).toBeLessThan(1);
      await page.keyboard.press("Escape");
      // Closing restores focus after the menu's history step, not within the key press.
      await waitForCellFocus(page, 1, 0);
      expect(await activeCell(page)).toBe("1,0");
      // Outside the table the checklist is back.
      await page.evaluate(() => window.noteHarness.placeCaret("After the table.", 0));
      await toolbarButton(page, "Checklist").waitFor();
    } finally {
      await close();
    }
  });

  test("table plus controls append and focus their new row and column", async () => {
    const { page, close } = await open();
    try {
      await cell(page, 1, 0).click();
      await page.locator(".k2b-ste-addRow").click();
      await page.waitForFunction(() => document.querySelectorAll(".k2b-ste-table tr").length === 4);
      expect((await activeCell(page))?.split(",")[0]).toBe("3");
      expect(await page.evaluate(() => window.noteHarness.posts())).toBe(0);
      await page.locator(".k2b-ste-addColumn").click();
      await page.waitForFunction(() => document.querySelector('.k2b-ste-cell[data-r="3"][data-c="3"]'));
      expect(await activeCell(page)).toBe("3,3");
      expect(await page.evaluate(() => window.noteHarness.posts())).toBe(1);
      expect(await text(page)).toContain("| Design | 2 | =Hours*50 |");
      expect(await text(page)).toContain("After the table.");
    } finally {
      await close();
    }
  });

  test("a column action runs on the server, arrives through the stream and is one undo step", async () => {
    const { page, close } = await open();
    try {
      const before = await text(page);
      await cell(page, 1, 1).click();
      await toolbarButton(page, "Edit table").click();
      await page.getByRole("menuitem", { name: "Insert column right", exact: true }).click();
      await page.waitForFunction(() => document.querySelectorAll('.k2b-ste-cell[data-r="0"][data-c="3"]').length === 1);
      expect(await page.evaluate(() => window.noteHarness.posts())).toBe(1);
      expect(await text(page)).toContain("| --- | ---: | --- | ---: |");
      // Formulas still evaluate against their columns by name.
      expect(await cell(page, 1, 3).textContent()).toContain("100");
      await page.evaluate(() => window.noteHarness.undo());
      await page.waitForFunction((value) => window.noteHarness.text() === value, before);
    } finally {
      await close();
    }
  });

  test("offline, unsent or pending state blocks server actions; only appending a row stays available", async () => {
    const { page, close } = await open();
    try {
      await page.evaluate(() => window.noteHarness.setOnline(false));
      await cell(page, 2, 1).click();
      await toolbarButton(page, "Edit table").click();
      // The menu follows the connection state reactively; wait for it instead of reading once.
      await page.getByRole("menuitem", { name: "Insert column right", exact: true }).and(page.locator('[aria-disabled="true"]')).waitFor();
      expect(await page.getByRole("menuitem", { name: "Delete row" }).getAttribute("aria-disabled")).toBe("true");
      expect(await page.getByRole("menuitem", { name: /^Insert row below(?:\s*Enter)?$/ }).getAttribute("aria-disabled")).not.toBe("true");
      expect(
        await page
          .getByRole("menu", { name: "Edit table" })
          .getByText("Reconnect to insert, move, delete, align or change the header. You can still type and append a row.", { exact: true })
          .isVisible(),
      ).toBe(true);
      await page.keyboard.press("Escape");
      // Reconnecting re-enables the menu without another document change.
      await page.evaluate(() => window.noteHarness.setOnline(true));
      await toolbarButton(page, "Edit table").click();
      await page
        .getByRole("menuitem", { name: "Insert column right", exact: true })
        .and(page.locator(':not([aria-disabled="true"])'))
        .waitFor();
      expect(await page.evaluate(() => window.noteHarness.posts())).toBe(0);
    } finally {
      await close();
    }
  });

  test("a rejection shows the server's reason; an unknown outcome waits visibly and is never resent", async () => {
    const { page, close } = await open();
    try {
      const before = await text(page);
      await page.evaluate(() => window.noteHarness.setServer("reject"));
      await cell(page, 1, 1).click();
      await toolbarButton(page, "Edit table").click();
      await page.getByRole("menuitem", { name: "Delete column" }).click();
      await notice(page).getByText("The table changed. Check it and try again.").waitFor();
      expect(await text(page)).toBe(before);
      await notice(page).getByRole("button", { name: "Dismiss" }).click();

      await page.evaluate(() => window.noteHarness.setServer("unknown"));
      await cell(page, 1, 1).click();
      await toolbarButton(page, "Edit table").click();
      try {
        await page.getByRole("menuitem", { name: "Insert column left", exact: true }).click({ timeout: 1_000 });
      } catch (cause) {
        throw new Error(
          `Missing column action after rejection: ${JSON.stringify(
            await page.evaluate(() => ({
              active: document.activeElement?.outerHTML,
              triggers: [...document.querySelectorAll(".k2b-ste-table-tool, .k2b-ste-cell-menu")].map((node) => node.outerHTML),
              menus: [...document.querySelectorAll(".k2b-ste-table-menu")].map((node) => ({
                open: node.matches(":popover-open"),
                html: node.outerHTML,
              })),
              posts: window.noteHarness.posts(),
              doc: window.noteHarness.text(),
            })),
          )}`,
          { cause },
        );
      }
      await page.getByText("Table change not confirmed yet").waitFor();
      await cell(page, 1, 1).click();
      await toolbarButton(page, "Edit table").click();
      expect(await page.getByRole("menuitem", { name: "Insert column left", exact: true }).getAttribute("aria-disabled")).toBe("true");
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Stop waiting" }).click();
      await page.getByText("Table change not confirmed yet").waitFor({ state: "detached" });
      expect(await page.evaluate(() => window.noteHarness.posts())).toBe(2);
      expect(await text(page)).toBe(before);
    } finally {
      await close();
    }
  });

  test("an accepted action whose saving failed still arrives through the stream and says so", async () => {
    const { page, close } = await open();
    try {
      await page.evaluate(() => window.noteHarness.setServer("accepted-failure"));
      await cell(page, 1, 1).click();
      await toolbarButton(page, "Edit table").click();
      await page.getByRole("menuitemradio", { name: "Right", exact: true }).click();
      await notice(page).getByText("Saved later.").waitFor();
      expect(await page.evaluate(() => window.noteHarness.posts())).toBe(1);
    } finally {
      await close();
    }
  });

  test("spreadsheet cells fill the grid without losing formulas in other columns", async () => {
    const { page, close } = await open();
    try {
      await cell(page, 1, 0).click();
      await page.evaluate(() => {
        const data = new DataTransfer();
        data.setData("text/plain", "Paper\t5\nInk\t6");
        document.activeElement?.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
      });
      await waitForText(page, "| Paper | 5 |");
      expect(await text(page)).toContain("| Ink | 6 |");
      expect(await text(page)).toContain("=Hours*50");
    } finally {
      await close();
    }
  });

  test("clipboard images upload once and images without a file get the hint", async () => {
    const { page, close } = await open({ doc: "After the table." });
    try {
      await page.evaluate(() => window.noteHarness.placeCaret("After the table.", 0));
      await page.evaluate(() => {
        const data = new DataTransfer();
        data.items.add(new File([new Uint8Array([137, 80, 78, 71])], "shot.png", { type: "image/png" }));
        document.activeElement?.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
      });
      expect(await page.evaluate(() => window.noteHarness.uploads())).toEqual(["shot.png"]);
      expect(await notice(page).count()).toBe(0);

      await page.evaluate(() => {
        const data = new DataTransfer();
        data.setData("text/html", '<p>Logo <img src="https://example.invalid/logo.png"></p>');
        data.setData("text/plain", "Logo");
        document.activeElement?.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
      });
      await notice(page).getByText("Add images as attachments").waitFor();
      expect(await page.evaluate(() => window.noteHarness.uploads())).toEqual(["shot.png"]);
    } finally {
      await close();
    }
  });

  // Preserve the existing Notebook plain-text paste behavior inside code.
  test("code copied from an editor keeps its lines and indentation", async () => {
    const { page, close } = await open({ doc: "```python\n\n```" });
    try {
      await page.evaluate(() => window.noteHarness.setRich(false));
      await page.evaluate(() => window.noteHarness.placeCaret("```python\n", "```python\n".length));
      await page.evaluate(() => {
        const data = new DataTransfer();
        data.setData(
          "text/html",
          '<div style="white-space: pre;"><div><span>def</span><span> f():</span></div><div><span>    return 1</span></div></div>',
        );
        data.setData("text/plain", "def f():\n    return 1");
        document.activeElement?.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
      });
      // HTML paste can first load its parser; assert the completed document,
      // including the unchanged fence and indentation, after the real input lands.
      await waitForText(page, "def f():\n    return 1");
      expect(await text(page)).toBe("```python\ndef f():\n    return 1\n```");
    } finally {
      await close();
    }
  });

  const addressDoc = [
    "| Item | Price | Count | Sum |",
    "| --- | --- | --- | --- |",
    "| Oak | 3 | 2 | =B2*C2 |",
    "| Ash | 5 | 4 | =B3*C3 |",
    "| All | | | =SUM(D2:D3) |",
  ].join("\n");
  const menuAction = async (page: Page, row: number, column: number, name: string) => {
    await cell(page, row, column).click();
    await toolbarButton(page, "Edit table").click();
    await page.getByRole("menuitem", { name, exact: true }).click();
  };

  test("addresses follow their cells through every action, next to another person, and undo leads back to the start", async () => {
    const { page, close } = await open({ doc: addressDoc });
    try {
      expect(await cell(page, 3, 3).textContent()).toContain("26");
      // Type at once after the click, and act at once after typing.
      await cell(page, 2, 2).click();
      await page.keyboard.type("10");
      await page.evaluate(() => window.noteHarness.peerType("| Oak", " board"));
      await menuAction(page, 2, 1, "Insert column left");
      await waitForText(page, "=SUM(E2:E3)");
      expect(await text(page)).toContain("=C2*D2");
      expect(await cell(page, 3, 4).textContent()).toContain("56");
      await menuAction(page, 1, 2, "Delete column");
      await waitForText(page, "=SUM(D2:D3)");
      expect(await text(page)).toContain("| Oak board |   | 2 | =#REF!*C2 |");
      await menuAction(page, 2, 0, "Insert row above");
      await waitForText(page, "=SUM(D2:D4)");
      expect(await text(page)).toContain("=#REF!*C4");
      for (let steps = 0; steps < 4; steps++) await page.evaluate(() => window.noteHarness.undo());
      await page.waitForFunction((value) => window.noteHarness.text() === value, addressDoc.replace("Oak", "Oak board"));
      expect(await cell(page, 3, 3).textContent()).toContain("26");
    } finally {
      await close();
    }
  });

  const titleDoc = "| Item | Price | Count | Sum |\n| --- | --- | --- | --- |\n| Oak | 3 | 4 | =Price*Count |";

  test("one undo after a pause takes back a title and its formulas, and moving a header keeps formulas on their column", async () => {
    const { page, close } = await open({ doc: titleDoc });
    try {
      const renamed = "| Item | Cost | Count | Sum |\n| --- | --- | --- | --- |\n| Oak | 3 | 4 | =Cost*Count |";
      await cell(page, 0, 1).click();
      await page.keyboard.type("Cost");
      // Longer than the pause that starts a new step while typing.
      await page.waitForTimeout(900);
      await cell(page, 1, 0).click();
      await waitForText(page, renamed);
      await page.keyboard.press("ControlOrMeta+z");
      await page.waitForFunction((value) => window.noteHarness.text() === value, titleDoc);

      await cell(page, 0, 1).click();
      await page.keyboard.press("Alt+ArrowRight");
      await waitForText(page, "| Item | Count | Price | Sum |");
      await cell(page, 1, 0).click();
      await page.evaluate(() => window.noteHarness.settle());
      expect(await text(page)).toContain("| Oak | 4 | 3 | =Price*Count |");
      await page.evaluate(() => window.noteHarness.undo());
      await page.waitForFunction((value) => window.noteHarness.text() === value, titleDoc);

      // At once after typing: the server gets the title before it moves the column.
      await cell(page, 0, 1).click();
      await page.keyboard.type("Cost");
      await page.keyboard.press("Alt+ArrowRight");
      await waitForText(page, "| Item | Count | Cost | Sum |");
      await cell(page, 1, 0).click();
      await page.evaluate(() => window.noteHarness.settle());
      expect(await text(page)).toContain("| Oak | 4 | 3 | =Cost*Count |");
      expect(await cell(page, 1, 3).textContent()).toContain("12");
      await page.evaluate(() => window.noteHarness.undo());
      expect(await text(page)).toBe(renamed);
      // The move wrote the cells anew, and the title is still taken back.
      await page.evaluate(() => window.noteHarness.undo());
      expect(await text(page)).toBe(titleDoc);
    } finally {
      await close();
    }
  });

  test("undo leads back over a deleted row and a new column, and over a typed price, a moved row and a new title", async () => {
    const header = "| Item | Price | Count | Sum |\n| --- | --- | --- | --- |\n";
    const doc = `${header}| Oak | 3 | 2 | =B2*C2 |\n| Ash | 5 | 4 | =B3*C3 |\n| All |  |  | =SUM(D2:D3) |`;
    const { page, close } = await open({ doc });
    const undoTo = async (expected: string) => {
      await page.keyboard.press("ControlOrMeta+z");
      await waitForText(page, expected);
      await page.evaluate(() => window.noteHarness.settle());
    };
    try {
      await menuAction(page, 1, 0, "Delete row");
      await waitForText(page, "| All |  |  | =SUM(D2:D2) |");
      const deleted = await text(page);
      await menuAction(page, 1, 1, "Insert column left");
      await waitForText(page, "=SUM(E2:E2)");
      await page.evaluate(() => window.noteHarness.settle());
      await cell(page, 1, 0).click();
      await undoTo(deleted);
      await undoTo(doc);
      expect(await cell(page, 3, 3).textContent()).toContain("26");

      await cell(page, 2, 1).click();
      await page.keyboard.type("6");
      await page.keyboard.press("Alt+ArrowUp");
      await waitForText(page, `${header}| Ash | 6 | 4 | =B2*C2 |`);
      await page.evaluate(() => window.noteHarness.settle());
      const moved = await text(page);
      await cell(page, 0, 1).click();
      await page.keyboard.type("Net price");
      await cell(page, 1, 0).click();
      await waitForText(page, "| Net price |");
      await undoTo(moved);
      await undoTo("| Ash | 6 | 4 | =B3*C3 |");
      await undoTo(doc);
      expect(await text(page)).toBe(doc);
    } finally {
      await close();
    }
  });

  test("a title follows its column while another person changes the table, and only the person who changed it renames", async () => {
    const { page, close } = await open({ doc: titleDoc });
    try {
      await cell(page, 0, 1).click();
      await page.keyboard.type("Co");
      await page.evaluate(() => window.noteHarness.peerTable("colLeft", 0));
      await waitForText(page, "| Item | Co | Count | Sum |");
      await page.keyboard.type("st");
      await page.keyboard.press("Tab");
      await waitForText(page, "| Oak | 3 | 4 | =Cost*Count |");
      await playwrightExpect(cell(page, 1, 4)).toContainText("12");
      await page.evaluate(() => window.noteHarness.undo());
      expect(await text(page)).toBe(
        "|   | Item | Price | Count | Sum |\n| --- | --- | --- | --- | --- |\n|   | Oak | 3 | 4 | =Price*Count |",
      );

      // Only looking at the title while the other person types in it changes no formula.
      await cell(page, 0, 2).click();
      await page.evaluate(() => window.noteHarness.peerReplace("| Price |", "| Net |"));
      await playwrightExpect(cell(page, 0, 2)).toHaveText("Net");
      await cell(page, 1, 1).click();
      await page.evaluate(() => window.noteHarness.settle());
      expect(await text(page)).toContain("| Net | Count | Sum |");
      expect(await text(page)).toContain("=Price*Count");
    } finally {
      await close();
    }
  });

  test("a renamed column keeps its formulas, and a new function completes in the cell", async () => {
    const { page, close } = await open();
    try {
      await cell(page, 0, 1).click();
      await page.keyboard.type("Hours spent");
      await cell(page, 2, 0).click();
      await waitForText(page, "=`Hours spent`*50");
      expect(await cell(page, 1, 2).textContent()).toContain("100");
      await cell(page, 1, 2).click();
      await page.keyboard.type("=PRODU");
      await page.getByRole("option", { name: /^PRODUCT.*PRODUCT\(D2:D5\)/ }).waitFor();
      await page.waitForTimeout(100);
      await page.keyboard.press("Enter");
      await waitForText(page, "=PRODUCT(");
      await page.keyboard.type("B2:B2");
      await page.keyboard.press("Tab");
      await waitForText(page, "=PRODUCT(B2:B2)");
      await playwrightExpect(cell(page, 1, 2)).toContainText("2");
    } finally {
      await close();
    }
  });

  test("undo removes only my own cell text, never another person's", async () => {
    const { page, close } = await open();
    try {
      await cell(page, 1, 0).click();
      await page.keyboard.press("F2");
      await page.keyboard.type("X");
      await waitForText(page, "| DesignX |");
      await page.evaluate(() => window.noteHarness.peerType("| Build", "PEER"));
      await waitForText(page, "| BuildPEER |");
      await page.keyboard.press("ControlOrMeta+z");
      await waitForText(page, "| Design |");
      expect(await text(page)).toContain("| BuildPEER |");
      expect(await cell(page, 2, 0).textContent()).toContain("BuildPEER");
    } finally {
      await close();
    }
  });

  test("another person's caret marks their cell with their name and color", async () => {
    const { page, close } = await open();
    try {
      await page.evaluate(() => window.noteHarness.peerCursor("Build"));
      await page.waitForFunction(() => document.querySelector('td[data-peer="Paul"] .k2b-ste-cell[data-r="2"][data-c="0"]') !== null);
      await page.evaluate(() => window.noteHarness.peerType("| Design", "!"));
      await page.waitForFunction(() => document.querySelector('td[data-peer="Paul"] .k2b-ste-cell[data-r="2"][data-c="0"]') !== null);
    } finally {
      await close();
    }
  });

  test("Markdown shows raw tables with formula results and line numbers; switching back restores the grid", async () => {
    const { page, close } = await open();
    try {
      await page.evaluate(() => window.noteHarness.setRich(false));
      await page.waitForFunction(() => !document.querySelector(".k2b-ste-table"));
      expect(await page.locator(".cm-lineNumbers").count()).toBe(1);
      expect(await page.locator(".cm-formula-preview").first().textContent()).toContain("100");
      await page.evaluate(() => window.noteHarness.setRich(true));
      await page.locator(".k2b-ste-table").waitFor();
      expect(await page.locator(".cm-formula-preview").count()).toBe(0);
    } finally {
      await close();
    }
  });

  // Below the edge too: the edge line can be a grid that changes height with the view.
  for (const [device, below] of [
    [desktop, 0],
    [phone, 0],
    [phone, 180],
  ] as const) {
    test(`switching views keeps the selected paragraph in a long note at ${device.viewport?.width}px, ${below}px below the edge`, async () => {
      const doc = Array.from(
        { length: 60 },
        (_, index) =>
          `# Section ${index}\n\n| A | B |\n| --- | --- |\n| one | two |\n\nParagraph ${index} with selected words and **formatting**.\n`,
      ).join("\n");
      const { page, close } = await open({ doc, device });
      try {
        await page.evaluate(() => window.noteHarness.placeCaret("Paragraph 40 with selected words", 18, 14));
        const paragraph = page.locator(".cm-line").filter({ hasText: "Paragraph 40 with" }).first();
        await paragraph.scrollIntoViewIfNeeded();
        await paragraph.evaluate((line, below) => {
          const port = line.closest(".k2b-scroll-area")!;
          port.scrollTop += line.getBoundingClientRect().top - port.getBoundingClientRect().top - below;
        }, below);
        await page.evaluate(() => window.noteHarness.settle());
        const before = await paragraph.evaluate((line) => ({
          top: line.getBoundingClientRect().top,
          height: line.getBoundingClientRect().height,
          selection: document.getSelection()?.toString(),
          scroll: line.closest(".k2b-scroll-area")!.scrollTop,
        }));
        expect(before.scroll).toBeGreaterThan(0);
        expect(before.selection).toBe("selected words");
        for (const rich of [false, true]) {
          await page.evaluate((rich) => window.noteHarness.setRich(rich), rich);
          await page.evaluate(() => window.noteHarness.settle());
          await settled(page);
          const after = await paragraph.evaluate((line) => {
            const port = line.closest(".k2b-scroll-area")!;
            const edge = port.getBoundingClientRect().top;
            const at = document.elementFromPoint(line.getBoundingClientRect().left + 2, edge + 1);
            return {
              top: line.getBoundingClientRect().top,
              height: line.getBoundingClientRect().height,
              selection: document.getSelection()?.toString(),
              scroll: port.scrollTop,
              edge,
              atEdge: `${at?.className ?? ""}: ${(at?.textContent ?? "").slice(0, 40)}`,
            };
          });
          expect(await text(page)).toBe(doc);
          expect(after.selection).toBe(before.selection);
          // Font metrics differ between presentations; the same text must stay
          // at the viewport edge, within one line rather than a screen away.
          // The record names the pass and layout when it does not.
          expect({ rich, shift: Math.abs(after.top - before.top) < before.height, before, after }).toMatchObject({ rich, shift: true });
        }
      } finally {
        await close();
      }
    });
  }

  test("inserting a table continues in its first header cell; formula and column completions stay in the cell", async () => {
    const { page, close } = await open({ doc: "Intro" });
    try {
      await page.evaluate(() => window.noteHarness.placeCaret("Intro", 5));
      await page.evaluate(() => window.noteHarness.insertTable(2, 2));
      await waitForCellFocus(page, 0, 0);
      expect(await field(page).getAttribute("data-state")).toBe("chosen");
      await page.keyboard.type("Hours");
      await waitForText(page, "| Hours |");
      await page.keyboard.press("Tab");
      await page.keyboard.press("Tab");
      await page.keyboard.press("Tab");
      await page.keyboard.type("=SU");
      const sum = page.getByRole("option", { name: /^SUM\s*\(column\)/ });
      await sum.waitFor();
      expect(await sum.locator(".cm-slash-icon").getAttribute("aria-hidden")).toBe("true");
      await page.waitForTimeout(100);
      for (let index = 0; index < (await page.getByRole("option").count()) && (await sum.getAttribute("aria-selected")) !== "true"; index++)
        await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      await waitForText(page, "=SUM(");
      expect(await activeCell(page)).toBe("1,1");
      expect(await page.evaluate(() => document.getSelection()?.toString())).toBe("Column");
      await page.keyboard.type("Ho");
      await page.getByRole("option", { name: /Hours/ }).waitFor();
      await page.waitForTimeout(100);
      await page.keyboard.press("Enter");
      await waitForText(page, "=SUM(Hours)");
      expect(await page.locator(".k2b-ste-notice").count()).toBe(0);
    } finally {
      await close();
    }
  });

  test("old prose paths keep working: shortcuts, toolbar marks and undo outside tables", async () => {
    const { page, close } = await open();
    try {
      await page.evaluate(() => window.noteHarness.placeCaret("After the table.", 0));
      await page.keyboard.press("Shift+End");
      await page.keyboard.press("ControlOrMeta+b");
      await waitForText(page, "**After the table.**");
      await page.keyboard.press("ControlOrMeta+z");
      await page.waitForFunction(() => !window.noteHarness.text().includes("**After"));
      await page.evaluate(() => window.noteHarness.placeCaret("After the table.", 0));
      await page.keyboard.press("Shift+End");
      await toolbarButton(page, "Strikethrough").click();
      await waitForText(page, "~~After the table.~~");
    } finally {
      await close();
    }
  });

  test("typing changes no element outside the text, also while table actions come and go", async () => {
    const { page, close } = await open();
    try {
      await page.waitForFunction(() => document.querySelectorAll(".k2b-ste-table-menu .k2b-dropdown__item").length > 0);
      await page.evaluate(() => window.noteHarness.placeCaret("After the table.", "After the table.".length));
      const changes = await page.evaluateHandle(() => {
        const found: string[] = [];
        new MutationObserver((records) => {
          for (const { target, addedNodes, removedNodes } of records) {
            if (!(target instanceof Element) || target.closest(".cm-content")) continue;
            for (const node of [...addedNodes, ...removedNodes])
              if (node instanceof Element) found.push(`${target.className} > ${node.tagName.toLowerCase()}.${node.className}`);
          }
        }).observe(document.body, { childList: true, subtree: true });
        return found;
      });
      // A Notebook re-checks its table actions on every edit, and unsent text makes them unavailable for a moment.
      // Each element inserted while typing restyles the whole page through the shared `:has()` rules.
      for (const [index, key] of [..."typing"].entries()) {
        await page.evaluate((online) => window.noteHarness.setOnline(online), index % 2 === 1);
        await page.keyboard.type(key);
      }
      await page.evaluate(() => window.noteHarness.setOnline(true));
      await waitForText(page, "After the table.typing");
      await settled(page);
      expect(await changes.jsonValue()).toEqual([]);
    } finally {
      await close();
    }
  });

  test("read-only keeps the rendered table and formula results without editable cells", async () => {
    const { page, close } = await open();
    try {
      await page.evaluate(() => window.noteHarness.setReadOnly(true));
      await page.waitForFunction(() => document.querySelector(".k2b-ste-table")?.getAttribute("data-readonly") === "1");
      expect(await field(page).getAttribute("contenteditable")).toBe("false");
      expect(await page.locator('.k2b-ste-cell[contenteditable]:not([contenteditable="false"])').count()).toBe(0);
      expect(await cell(page, 1, 2).textContent()).toContain("100");
    } finally {
      await close();
    }
  });

  test("phone context-menu event opens the shared sheet after cell focus", async () => {
    const { page, errors, close } = await open({ device: { viewport: { width: 390, height: 844 } } });
    try {
      await cell(page, 1, 0).dispatchEvent("contextmenu", { button: 2, bubbles: true });
      try {
        await page.locator(".k2b-gesture-menu__sheet-menu").waitFor({ timeout: 1_000 });
      } catch (cause) {
        throw new Error(
          `No phone sheet: errors=${JSON.stringify(errors)}; triggers=${await page.locator(".k2b-ste-table-tool, .k2b-ste-cell-menu").evaluateAll((nodes) => nodes.map((node) => node.outerHTML).join("\n"))}; dialogs=${await page.locator("dialog").evaluateAll((nodes) => nodes.map((node) => node.outerHTML).join("\n"))}`,
          { cause },
        );
      }
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  test("on a phone the toolbar's table button opens the cell menu as a sheet", async () => {
    const { page, close } = await open({ device: { ...phone, viewport: { width: 390, height: 844 } } });
    try {
      await cell(page, 1, 1).tap();
      await toolbarButton(page, "Edit table").tap();
      await page
        .locator(".k2b-gesture-menu__sheet-menu")
        .getByRole("menuitem", { name: /^Below(?:\s*Enter)?$/ })
        .waitFor();
      expect(
        await page.locator(".k2b-gesture-menu__sheet-menu").getByRole("menuitem", { name: "Insert right", exact: true }).isVisible(),
      ).toBe(true);
    } finally {
      await close();
    }
  });
  test("Enter goes down after typing and adds no row; the table keeps one tab stop", async () => {
    const { page, close } = await open();
    try {
      const before = await text(page);
      await cell(page, 1, 1).click();
      // The first Enter opens the cell, the second one finishes it.
      await page.keyboard.press("Enter");
      expect(await activeCell(page)).toBe("1,1");
      await page.keyboard.press("Enter");
      expect(await activeCell(page)).toBe("2,1");
      await page.keyboard.press("Enter");
      await page.keyboard.press("Enter");
      expect(await activeCell(page)).toBe("2,1");
      expect(await text(page)).toBe(before);
      // Down in the last row goes into the text below.
      await page.keyboard.press("ArrowDown");
      expect(await activeCell(page)).toBeNull();
      await cell(page, 1, 0).click();
      await page.keyboard.press("Tab");
      await page.keyboard.type("7");
      await waitForText(page, "| Design | 7 |");
      expect(await page.locator('.k2b-ste-table > .k2b-ste-field[tabindex="0"], .k2b-ste-table .k2b-ste-cell[tabindex="0"]').count()).toBe(
        1,
      );
    } finally {
      await close();
    }
  });

  test("approved WAVE1 active formula keeps a live result without moving following prose", async () => {
    const { page, errors, close } = await open();
    try {
      const prose = page.getByText("After the table.", { exact: true });
      const top = await prose.evaluate((element) => element.getBoundingClientRect().top);
      await cell(page, 1, 2).click();
      await page.keyboard.press("F2");
      const result = page.locator(".cm-notebook-active-result");
      await result.waitFor();
      // Without an open formula there is nothing to preview.
      await page.keyboard.press("Escape");
      await result.waitFor({ state: "detached" });
      await page.keyboard.press("Enter");
      await result.waitFor();
      expect(await result.textContent()).toContain("100");
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.type("=Hours*75");
      await page.waitForFunction(() => document.querySelector(".cm-notebook-active-result")?.textContent?.includes("150"));
      expect(await prose.evaluate((element) => element.getBoundingClientRect().top)).toBe(top);
      expect(await activeCell(page)).toBe("1,2");
      // An error is one flat chip right below the cell, with the message and suggestion, described to the cell.
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.type("=SUMM(Hours)");
      await page.waitForFunction(() => document.querySelector(".cm-notebook-active-result[data-error]")?.textContent?.includes("SUMM"));
      const chip = await page.evaluate(() => {
        const result = document.querySelector<HTMLElement>(".cm-notebook-active-result")!;
        const field = document.activeElement as HTMLElement;
        const style = getComputedStyle(result);
        return {
          text: result.textContent,
          described: !!field.getAttribute("aria-describedby")?.split(" ").includes(result.id),
          below: result.getBoundingClientRect().top >= field.getBoundingClientRect().bottom - 1,
          open: result.matches(":popover-open"),
          flat: style.boxShadow === "none" && style.borderTopWidth === "0px",
          wraps: style.whiteSpace === "normal",
        };
      });
      expect(chip).toEqual({
        text: expect.stringContaining("Suggestion: SUM"),
        described: true,
        below: true,
        open: true,
        flat: true,
        wraps: true,
      });
      expect(await prose.evaluate((element) => element.getBoundingClientRect().top)).toBe(top);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  test("right-click shows the whole menu and each grip its row's or column's part, including local Markdown", async () => {
    const { page, errors, close } = await open();
    try {
      await page.evaluate(() => {
        const events: { type: string; buttons: number; target: string | null }[] = [];
        Reflect.set(window, "nativeMenuEvents", events);
        for (const type of ["pointerdown", "pointerup", "mousedown", "mouseup", "contextmenu", "beforetoggle", "toggle"])
          document.addEventListener(
            type,
            (event) => {
              if (event.target instanceof HTMLElement)
                events.push({ type, buttons: event instanceof MouseEvent ? event.buttons : 0, target: event.target.className });
            },
            true,
          );
      });
      await cell(page, 1, 0).click({ button: "right" });
      const entries = page.locator('[role="menu"]:visible [role^="menuitem"]');
      try {
        await entries.first().waitFor({ timeout: 1_000 });
      } catch (cause) {
        throw new Error(
          `Native context menu disappeared: ${JSON.stringify(await page.evaluate(() => Reflect.get(window, "nativeMenuEvents")))}`,
          {
            cause,
          },
        );
      }
      const labels = await entries.allTextContents();
      expect(labels.some((label) => label.includes("Edit as Markdown"))).toBe(true);
      await settled(page);
      const menuWidth = await page.locator('[role="menu"]:visible').evaluate((element) => element.getBoundingClientRect().width);
      const rem = await page.evaluate(() => Number.parseFloat(getComputedStyle(document.documentElement).fontSize));
      expect(menuWidth).toBe(18 * rem);
      const menuGeometry = await page.locator('[role="menu"]:visible').evaluate((menu) => {
        const sections = [...menu.querySelectorAll(".k2b-dropdown__section")];
        const pairs = sections.flatMap((section) => {
          const rows = [...section.querySelectorAll(":scope > .k2b-dropdown__item")];
          return rows.slice(1).map((row, index) => row.getBoundingClientRect().top - rows[index]!.getBoundingClientRect().bottom);
        });
        const first = menu.querySelector<HTMLElement>(".k2b-dropdown__item")!;
        return { gaps: pairs, height: first.getBoundingClientRect().height, font: getComputedStyle(first).fontSize };
      });
      expect(menuGeometry.gaps.length).toBeGreaterThan(0);
      expect(menuGeometry.gaps.every((gap) => Math.abs(gap) < 0.5)).toBe(true);
      expect(menuGeometry.height).toBe(32);
      expect(menuGeometry.font).toBe("13.5px");
      await page.keyboard.press("Escape");
      // Approved F2: a row grip offers row and table actions, a column grip column, alignment and table actions.
      await hoverInPlace(cell(page, 1, 0));
      await page.locator(".k2b-ste-rowMenu").nth(1).click();
      await entries.first().waitFor();
      const row = await entries.allTextContents();
      expect(row.every((label) => labels.includes(label))).toBe(true);
      expect(row.some((label) => label.includes("Insert row above"))).toBe(true);
      expect(row.some((label) => label.includes("Edit as Markdown"))).toBe(true);
      expect(row.some((label) => /column/i.test(label))).toBe(false);
      expect(await page.locator('[role="menu"]:visible').evaluate((element) => element.getBoundingClientRect().width)).toBe(menuWidth);
      await page.keyboard.press("Escape");
      await cell(page, 1, 0).hover();
      await page.locator(".k2b-ste-columnMenu").first().click();
      await entries.first().waitFor();
      const column = await entries.allTextContents();
      expect(column.every((label) => labels.includes(label))).toBe(true);
      expect(column.some((label) => label.includes("Insert column left"))).toBe(true);
      expect(column.some((label) => label.includes("Edit as Markdown"))).toBe(true);
      expect(column.some((label) => /\brow\b/i.test(label) && !/Header row/.test(label))).toBe(false);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  test("approved WAVE1 local Markdown keeps layout and recovers an invalid draft", async () => {
    const { page, errors, close } = await open();
    try {
      await cell(page, 1, 0).click();
      const before = await text(page);
      await settled(page);
      const proseTop = await page.getByText("After the table.", { exact: true }).evaluate((element) => element.getBoundingClientRect().top);
      await page.keyboard.press("Shift+F10");
      await page.getByRole("menuitem", { name: "Edit as Markdown", exact: true }).click();
      const source = page.locator(".k2b-ste-table-source .cm-content");
      await source.waitFor();
      await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      expect(await page.getByText("After the table.", { exact: true }).evaluate((element) => element.getBoundingClientRect().top)).toBe(
        proseTop,
      );
      await source.fill("broken draft");
      await page.getByRole("button", { name: "Show as table", exact: true }).click();
      await page.locator(".k2b-ste-source-error").waitFor();
      expect(await text(page)).toBe(before);
      expect(await source.textContent()).toBe("broken draft");
      await page.getByRole("button", { name: "Discard changes", exact: true }).click();
      expect(await page.locator(".k2b-ste-table-source").count()).toBe(0);
      expect(await text(page)).toBe(before);
      expect(await activeCell(page)).toBe("1,0");
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  test("approved WAVE1 local Markdown commits cell edits through the ordinary binding", async () => {
    const { page, errors, close } = await open();
    try {
      await cell(page, 1, 0).click();
      await page.keyboard.press("Shift+F10");
      await page.getByRole("menuitem", { name: "Edit as Markdown", exact: true }).click();
      const source = page.locator(".k2b-ste-table-source .cm-content");
      // Cell edits commit through the ordinary binding; no structural bypass.
      await source.evaluate((element) => {
        const selection = document.getSelection()!;
        const range = document.createRange();
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const at = node.textContent?.indexOf("Design") ?? -1;
          if (at < 0) continue;
          range.setStart(node, at);
          range.setEnd(node, at + 6);
          selection.removeAllRanges();
          selection.addRange(range);
          break;
        }
      });
      await page.keyboard.type("Planning");
      await page.getByRole("button", { name: "Show as table", exact: true }).click();
      await waitForText(page, "| Planning |");
      expect(await page.locator(".k2b-ste-table-source").count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  // Below 1024 px every window is the phone: also at 834 px the touch table menu is the phone's sheet.
  test("a phone of 834 px opens the table menu as a sheet with every alignment target at least 44 pixels", async () => {
    const { page, close } = await open({ device: { ...phone, viewport: { width: 834, height: 1194 } } });
    try {
      await cell(page, 1, 0).tap();
      await toolbarButton(page, "Edit table").tap();
      const menu = page.locator(".k2b-bottom-sheet-frame:has(.k2b-ste-align-choice)");
      await menu.waitFor();
      await settled(page);
      expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(true);
      const targets = await menu
        .locator(".k2b-ste-align-choice")
        .evaluateAll((items) =>
          items.map((item) => ({ width: item.getBoundingClientRect().width, height: item.getBoundingClientRect().height })),
        );
      expect(targets).toHaveLength(3);
      expect(targets.every(({ width, height }) => width >= 44 && height >= 44)).toBe(true);
      await menu.getByRole("menuitemradio", { name: "Center", exact: true }).tap();
      await page.waitForFunction(() => window.noteHarness.text().includes(":---:"));
    } finally {
      await close();
    }
  });

  test("phone table menu keeps Done reachable beside a long column name", async () => {
    const name = "Long material description with dimensions, quantities and delivery details";
    const doc = `| ${name} | Count |\n| --- | --- |\n| Paper | 4 |\n\nAfter`;
    const { page, close } = await open({ doc, device: { ...phone, viewport: { width: 390, height: 844 } } });
    try {
      await cell(page, 1, 0).tap();
      await toolbarButton(page, "Edit table").tap();
      const heading = page.locator(".k2b-ste-table-sheet-heading");
      await heading.waitFor();
      await settled(page);
      const title = heading.locator(":scope > span");
      const titleBounds = (await title.boundingBox())!;
      const done = heading.getByRole("button", { name: "Done", exact: true });
      const doneBounds = (await done.boundingBox())!;
      expect(titleBounds.x + titleBounds.width).toBeLessThanOrEqual(doneBounds.x);
      expect(doneBounds.x + doneBounds.width).toBeLessThanOrEqual(390);
      expect(doneBounds.height).toBeGreaterThanOrEqual(44);
      const appearance = await done.evaluate((button) => {
        const probe = document.createElement("span");
        probe.style.color = "var(--k2b-action)";
        button.parentElement!.append(probe);
        const expectedColor = getComputedStyle(probe).color;
        probe.remove();
        const style = getComputedStyle(button);
        return { color: style.color, expectedColor, fontSize: style.fontSize };
      });
      expect(appearance.color).toBe(appearance.expectedColor);
      expect(appearance.fontSize).toBe("14.5px");
      expect(await title.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
      expect(await title.getAttribute("title")).toContain(name);
      await done.tap();
      await heading.waitFor({ state: "detached" });
      await waitForCellFocus(page, 1, 0);
      expect(await activeCell(page)).toBe("1,0");
      expect(await text(page)).toBe(doc);
    } finally {
      await close();
    }
  });

  test("approved WAVE1 wide tables freeze their first column without shifting content on activation", async () => {
    // This case measures geometry. The phone Done-reachability case and BottomSheet motion tests cover normal motion.
    const { page, close } = await open({
      doc: wideTableDoc,
      device: { ...phone, viewport: { width: 390, height: 844 }, reducedMotion: "reduce" },
    });
    try {
      const wrap = page.locator(".k2b-ste-table");
      await settled(page);
      const top = await page.getByText("After", { exact: true }).evaluate((element) => element.getBoundingClientRect().top);
      await cell(page, 1, 0).tap();
      await page.getByRole("button", { name: "+ Row", exact: true }).waitFor();
      expect(await page.getByRole("button", { name: "+ Row", exact: true }).isVisible()).toBe(true);
      // Include the layout and the frame scheduled from it before checking that activation kept the prose stationary.
      await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      expect(await page.getByText("After", { exact: true }).evaluate((element) => element.getBoundingClientRect().top)).toBe(top);
      const start = await cell(page, 1, 0).evaluate((element) => element.getBoundingClientRect().left);
      await wrap.evaluate((element) => {
        element.scrollLeft = 260;
      });
      await page.waitForFunction(() => document.querySelector(".k2b-ste-table")?.scrollLeft === 260);
      expect(Math.abs((await cell(page, 1, 0).evaluate((element) => element.getBoundingClientRect().left)) - start)).toBeLessThan(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    } finally {
      await close();
    }
  });

  test("approved WAVE1 phone table menus reserve space and retain touch-sized actions", async () => {
    // Reduced motion isolates reserved space and touch targets; the phone Done-reachability case covers normal sheet motion.
    const { page, close } = await open({
      doc: wideTableDoc,
      device: { ...phone, viewport: { width: 390, height: 844 }, reducedMotion: "reduce" },
    });
    try {
      await settled(page);
      await cell(page, 1, 0).tap();
      await toolbarButton(page, "Edit table").tap();
      const item = page.locator(".k2b-gesture-menu__sheet-menu").getByRole("menuitem", { name: /^Below(?:\s*Enter)?$/ });
      await item.waitFor();
      // Wait for this sheet's geometry before reading its bounds.
      await page.waitForFunction(() => {
        const sheet = document.querySelector(".k2b-bottom-sheet-frame:has(.k2b-ste-align-choice)");
        return (
          sheet &&
          sheet
            .getAnimations({ subtree: true })
            .filter(
              (animation) => animation.timeline === document.timeline && Number.isFinite(animation.effect?.getComputedTiming().endTime),
            )
            .every((animation) => animation.playState !== "running")
        );
      });
      expect((await item.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await checkAlignmentGlyphs(page);
      const frame = page.locator(".k2b-bottom-sheet-frame:has(.k2b-ste-align-choice)");
      const bounds = await frame.boundingBox();
      expect(bounds).not.toBeNull();
      expect(bounds!.height).toBeLessThanOrEqual((await page.evaluate(() => innerHeight)) * 0.62 + 1);
      const targets = await page
        .locator(".k2b-gesture-menu__sheet-menu [role^=menuitem]")
        .evaluateAll((items) => items.map((element) => element.getBoundingClientRect().height >= 44));
      expect(targets.length).toBeGreaterThan(0);
      expect(targets.every(Boolean)).toBe(true);
      const activeBounds = await cell(page, 1, 0).boundingBox();
      expect(activeBounds!.y + activeBounds!.height).toBeLessThanOrEqual(bounds!.y + 1);
      const done = frame.getByRole("button", { name: "Done", exact: true });
      expect((await done.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await done.tap();
      await frame.waitFor({ state: "detached" });
      await waitForCellFocus(page, 1, 0);
      expect(await text(page)).toBe(wideTableDoc);
      expect(await activeCell(page)).toBe("1,0");
    } finally {
      await close();
    }
  });

  for (const outcome of ["apply", "reject", "unknown"] as const) {
    test(`structural Markdown ${outcome} preserves drafts until a confirmed server outcome`, async () => {
      const initial = "| Item |\n| --- |\n| Paper |";
      const replacement = "| Item | Price |\n| --- | ---: |\n| Paper | 4 |";
      const { page, errors, close } = await open({ doc: initial });
      try {
        if (outcome !== "apply") await page.evaluate((mode) => window.noteHarness.setServer(mode), outcome);
        await cell(page, 1, 0).click();
        await page.keyboard.press("Shift+F10");
        await page.getByRole("menuitem", { name: "Edit as Markdown", exact: true }).click();
        const draft = page.locator(".k2b-ste-table-source .cm-content");
        await draft.fill(replacement);
        await page.getByRole("button", { name: "Show as table", exact: true }).click();
        if (outcome === "apply") {
          await draft.waitFor({ state: "detached" });
          expect(await text(page)).toBe(replacement);
          expect(await cell(page, 1, 1).textContent()).toBe("4");
          // fill leaves the draft caret in its last cell; receipt follows it.
          expect(await activeCell(page)).toBe("1,1");
          await page.keyboard.press("ControlOrMeta+z");
          await page.waitForFunction((value) => window.noteHarness.text() === value, initial);
          // The column is gone again. No other cell takes its place by itself, and an arrow key goes on in the row.
          expect(await activeCell(page)).toBe("undefined,undefined");
          await page.keyboard.press("ArrowLeft");
          expect(await activeCell(page)).toBe("1,0");
          expect(await cell(page, 0, 0).textContent()).toBe("Item");
          expect(await cell(page, 1, 0).textContent()).toBe("Paper");
        } else {
          if (outcome === "unknown") {
            await page.getByRole("button", { name: "Stop waiting", exact: true }).click();
          }
          await page.locator(".k2b-ste-source-error:not([hidden])").waitFor();
          expect(await draft.textContent()).toContain("Price");
          expect(await draft.getAttribute("contenteditable")).toBe("true");
          expect(await text(page)).toBe(initial);
        }
        expect(errors).toEqual([]);
      } finally {
        await close();
      }
    }, 15_000);
  }

  test("approved WAVE1 interrupted Markdown stays copyable across island disposal until explicitly discarded", async () => {
    const { page, errors, close } = await open();
    try {
      await cell(page, 1, 0).click();
      await page.keyboard.press("Shift+F10");
      await page.getByRole("menuitem", { name: "Edit as Markdown", exact: true }).click();
      await page.locator(".k2b-ste-table-source .cm-content").fill("unfinished local draft");
      await page.evaluate(() => {
        window.dispatchEvent(new Event("ssr:island-dispose"));
        window.noteHarness.dispose();
      });
      const recovery = page.locator(".k2b-ste-recovery");
      await recovery.waitFor();
      expect(await recovery.inputValue()).toBe("unfinished local draft");
      await page.keyboard.press("Escape");
      expect(await recovery.isVisible()).toBe(true);
      await page.evaluate(() => window.dispatchEvent(new Event("ssr:island-dispose")));
      await recovery.waitFor();
      expect(await recovery.inputValue()).toBe("unfinished local draft");
      await page.getByRole("button", { name: "Discard preserved input", exact: true }).click();
      await recovery.waitFor({ state: "detached" });
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  for (const [deviceName, device] of [
    ["desktop", desktop],
    ["phone", { ...phone, viewport: { width: 390, height: 844 } }],
  ] as const) {
    test(`approved WAVE1 shared table picker has its grid or size sheet on ${deviceName}`, async () => {
      const { page, errors, close } = await open({ doc: "Intro", device });
      try {
        await page.evaluate(() => window.noteHarness.placeCaret("Intro", 5));
        await moreAction(page, "Table");
        if (device === desktop) {
          const picker = page.locator(".k2b-ste-size-popover:popover-open");
          await picker.waitFor();
          await picker.getByRole("button", { name: "Insert 2 × 4", exact: true }).click();
          await page.waitForFunction(() => document.querySelectorAll(".k2b-ste-table tr").length === 3);
          expect(await page.locator(".k2b-ste-table th").count()).toBe(4);
        } else {
          await page.getByRole("button", { name: "Insert 3 × 3", exact: true }).click();
          await page.waitForFunction(() => document.querySelectorAll(".k2b-ste-table tr").length === 4);
          expect(await page.locator(".k2b-ste-table th").count()).toBe(3);
        }
        expect(await activeCell(page)).toBe("0,0");
        expect(await field(page).getAttribute("data-state")).toBe("chosen");
        expect(errors).toEqual([]);
      } finally {
        await close();
      }
    });
  }

  for (const entry of ["slash", "slash-de", "more"] as const) {
    for (const [deviceName, device] of [
      ["desktop", desktop],
      ["phone", { ...phone, viewport: { width: 390, height: 844 } }],
    ] as const) {
      test(`approved WAVE1 ${entry} opens the shared size picker on ${deviceName}`, async () => {
        const { page, errors, close } = await open({ doc: "Intro", device });
        try {
          await page.evaluate(() => window.noteHarness.placeCaret("Intro", 5));
          if (entry !== "more") {
            await page.keyboard.press("Enter");
            await page.keyboard.type(entry === "slash-de" ? "/tabelle" : "/table");
            // Pick the actual suggestion. CodeMirror deliberately ignores Enter
            // for 75 ms after opening; a synthetic immediate key would insert a
            // newline before a person could read the suggestion.
            const suggestion = page.locator(".cm-tooltip-autocomplete [role=option]").first();
            try {
              // The tooltip can still show the unfiltered "/" list while the
              // typed query is applied; wait for the filtered first option.
              await page.waitForFunction(
                () => document.querySelector(".cm-tooltip-autocomplete [role=option]")?.textContent?.includes("Table"),
                undefined,
                { timeout: 1_000 },
              );
              expect(await suggestion.textContent()).toContain("Table");
            } catch (cause) {
              throw new Error(
                `Missing ${entry} suggestion on ${deviceName}: doc=${JSON.stringify(await text(page))}; active=${await page.evaluate(() => document.activeElement?.outerHTML)}; errors=${JSON.stringify(errors)}`,
                { cause },
              );
            }
            if (deviceName === "desktop") {
              const visibleSuggestion = suggestion.filter({ visible: true });
              await settled(page);
              await visibleSuggestion.scrollIntoViewIfNeeded();
              // A trial click checks visibility, stability and hit testing without releasing the pointer for us.
              await visibleSuggestion.click({ trial: true });
              // settled: The trial locator click has just verified that this visible target is stable and receives pointer events.
              const box = await visibleSuggestion.boundingBox();
              if (!box) throw new Error("The visible slash suggestion has no pointer target");
              const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
              await page.mouse.move(point.x, point.y);
              const hitAtPoint = () => page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.outerHTML ?? null, point);
              // settled: Sample the actual pointer target immediately before the press to diagnose a missed target.
              const hitBeforePress = await hitAtPoint();
              try {
                await page.mouse.down();
                // Acceptance removes the trigger on mousedown. The size popover must wait for release,
                // otherwise WebKit dismisses it with the same press that opened it.
                await playwrightExpect.poll(() => text(page), { timeout: 1_000 }).toBe("Intro\n");
                await playwrightExpect.poll(() => page.locator(".k2b-ste-size-popover:popover-open").count(), { timeout: 1_000 }).toBe(0);
              } catch (cause) {
                // settled: A failure snapshot must describe the target at the missed press, even if its layout is changing.
                const hitAfterPress = await hitAtPoint();
                throw new Error(
                  `Slash press ${entry} failed: box=${JSON.stringify(box)}; point=${JSON.stringify(point)}; hitBefore=${hitBeforePress}; hitAfter=${hitAfterPress}; doc=${JSON.stringify(await text(page))}`,
                  { cause },
                );
              } finally {
                await page.mouse.up();
              }
            } else await suggestion.filter({ visible: true }).click();
          } else {
            await toolbarButton(page, "Insert").click();
            await page.getByRole("menuitem", { name: "Table", exact: true }).click();
          }
          const picker =
            device === desktop
              ? page.locator(".k2b-ste-size-popover:popover-open")
              : page.getByRole("dialog", { name: "Insert table", exact: true });
          try {
            await picker.filter({ visible: true }).waitFor({ timeout: 1_000 });
          } catch (cause) {
            throw new Error(
              `Picker ${entry} did not open; doc=${JSON.stringify(await text(page))}; errors=${JSON.stringify(errors)}; options=${JSON.stringify(await page.locator(".cm-tooltip-autocomplete").allTextContents())}`,
              { cause },
            );
          }
          await picker.getByRole("button", { name: "Insert 3 × 3", exact: true }).click();
          await cell(page, 0, 0).waitFor();
          expect(await text(page)).not.toMatch(/\/(table|tabelle)/);
          expect(await activeCell(page)).toBe("0,0");
          expect(await field(page).getAttribute("data-state")).toBe("chosen");
          expect(errors).toEqual([]);
        } finally {
          await close();
        }
      });
    }
  }

  for (const [deviceName, device] of [
    ["desktop", desktop],
    ["phone", { ...phone, viewport: { width: 390, height: 844 } }],
  ] as const) {
    test(`the first Enter followed immediately by typing preserves its newline on ${deviceName}`, async () => {
      const { page, close } = await open({ doc: "Intro", device });
      try {
        await page.evaluate(() => window.noteHarness.placeCaret("Intro", 5));
        // No wait or injected edit between the native keys: a late focus-only
        // update must not cancel Android's pending Enter and join these lines.
        await page.keyboard.press("Enter");
        await page.keyboard.type("Kept");
        await waitForText(page, "Intro\nKept");
        expect(await text(page)).toBe("Intro\nKept");
        expect(await page.evaluate(() => window.noteHarness.editorText())).toBe("Intro\nKept");
        expect(await page.locator(".cm-content").evaluate((element) => document.activeElement === element)).toBe(true);
      } finally {
        await close();
      }
    });
  }

  test("phone Enter keeps the Notebook list keymap before immediate typing", async () => {
    const { page, close } = await open({ doc: "- First", device: { ...phone, viewport: { width: 390, height: 844 } } });
    try {
      await page.evaluate(() => window.noteHarness.placeCaret("First", 5));
      await page.keyboard.press("Enter");
      await page.keyboard.type("Next");
      await waitForText(page, "- First\n- Next");
      expect(await text(page)).toBe("- First\n- Next");
      expect(await page.evaluate(() => window.noteHarness.editorText())).toBe("- First\n- Next");
    } finally {
      await close();
    }
  });

  test("keyboard-picked slash commands open the same size picker", async () => {
    const { page, close } = await open({ doc: "Intro" });
    try {
      await page.evaluate(() => window.noteHarness.placeCaret("Intro", 5));
      await page.keyboard.press("Enter");
      await page.keyboard.type("/table");
      const suggestion = page.getByRole("option").first();
      await suggestion.waitFor();
      // The normal completion interaction delay also applies to keyboard use.
      await page.waitForTimeout(100);
      await page.keyboard.press("Enter");
      const picker = page.locator(".k2b-ste-size-popover:popover-open");
      await picker.waitFor();
      await page.keyboard.press("Enter");
      await cell(page, 0, 0).waitFor();
      expect(await activeCell(page)).toBe("0,0");
      expect(await text(page)).not.toContain("/table");
    } finally {
      await close();
    }
  });

  test("approved WAVE1 phone picker cannot insert after the note becomes read-only", async () => {
    const { page, close } = await open({ doc: "Intro", device: { ...phone, viewport: { width: 390, height: 844 } } });
    try {
      await page.evaluate(() => window.noteHarness.placeCaret("Intro", 5));
      await moreAction(page, "Table");
      await page.getByRole("button", { name: "Insert 3 × 3", exact: true }).waitFor();
      await page.evaluate(() => window.noteHarness.setReadOnly(true));
      await page.getByRole("button", { name: "Insert 3 × 3", exact: true }).click();
      expect(await text(page)).toBe("Intro");
      expect(await page.locator(".k2b-ste-table").count()).toBe(0);
    } finally {
      await close();
    }
  });
});

test("the caret at a hidden heading marker matches the first letter", async () => {
  const { page, close } = await open({ doc: "# Einladungen\n\n## **Messe**\n\nText" });
  try {
    const height = async (label: string, offset: number) => {
      await page.evaluate(({ label, offset }) => window.noteHarness.placeCaret(label, offset), { label, offset });
      await page.evaluate(() => window.noteHarness.settle());
      return page.locator(".cm-cursor-primary").evaluate((el) => el.getBoundingClientRect().height);
    };
    const body = await height("Text", 1);
    for (const [label, offset] of [
      ["# Einladungen", 2],
      ["## **Messe**", 5],
    ] as const) {
      const prefix = await height(label, 0);
      expect(prefix).toBeGreaterThan(body);
      expect(prefix).toBe(await height(label, offset + 1));
    }
  } finally {
    await close();
  }
}, 30_000);

test("toolbar menu shortcuts sit next to single-line actions", async () => {
  const { page, close } = await open({ doc: "Messe" });
  try {
    await toolbarButton(page, "Insert").click();
    await settled(page);
    const geometry = await page.getByRole("menuitem").evaluateAll((items) =>
      items.map((item) => {
        const left = item.querySelector(".k2-mi-meta");
        const label = item.querySelector(".k2-mi-label")!;
        const a = left?.getBoundingClientRect(),
          b = label.getBoundingClientRect();
        return {
          ordered: !a || b.right <= a.left,
          hasKeys: !!a,
          delta: a ? Math.abs(a.top + a.height / 2 - b.top - b.height / 2) : 0,
          lines: b.height / parseFloat(getComputedStyle(label).lineHeight),
          overflow: item.scrollWidth - item.clientWidth,
        };
      }),
    );
    expect(geometry.filter((row) => row.hasKeys).length).toBeGreaterThan(1);
    for (const row of geometry) {
      expect(row.ordered).toBe(true);
      expect(row.delta).toBeLessThan(2);
      expect(row.lines).toBeLessThan(1.1);
      expect(row.overflow).toBeLessThanOrEqual(1);
    }
  } finally {
    await close();
  }
}, 30_000);

const uploaded = { mimeType: "", sizeBytes: 900, notebookId: "Book01", createdBy: null, createdAt: "2026-01-01T00:00:00Z" };
const attachments = [
  { ...uploaded, id: "Pic001", kind: "image", filename: "photo.png" },
  { ...uploaded, id: "File01", kind: "file", filename: "plan.pdf" },
];
for (const [kind, markdown] of [
  ["picture", "![photo.png](attach://Pic001)"],
  ["file", "[plan.pdf](attach://File01)"],
  ["link", "[https://example.org/page](https://example.org/page)"],
] as const)
  for (const [place, before, after, gap] of [
    ["in the text", "First\n\n", "\n\nLast", ""],
    ["between a list and a table", "- item\n", "\n| A | B |\n| - | - |\n| 1 | 2 |", "\n"],
  ] as const)
    test(`a ${kind} chosen in the dialog ${place} is drawn at once, typing goes on behind it, and one undo removes it`, async () => {
      const { page, close } = await open({ doc: before + after });
      try {
        await page.route("**/api/notebooks/Book01/attachments", (route) => route.fulfill({ json: attachments }));
        const content = page.locator(".cm-content");
        const editorText = () => page.evaluate(() => window.noteHarness.editorText());
        // The person writes in the text before the dialog opens.
        await content.getByText(before.includes("item") ? "item" : "First").click();
        await page.evaluate((at) => window.noteHarness.caret(at), before.length);
        if (kind === "link") {
          await page.keyboard.press("ControlOrMeta+k");
          await page.locator("input[type=url]").fill("https://example.org/page");
          await page.keyboard.press("Enter");
        } else {
          await moreAction(page, "Attach file or image");
          await page.getByRole("button", { name: kind === "picture" ? "photo.png" : "plan.pdf" }).click();
        }
        await playwrightExpect.poll(editorText).toBe(before + markdown + gap + after);
        await playwrightExpect(content).toBeFocused();
        await playwrightExpect(content).not.toContainText("](");
        await playwrightExpect(content.locator('img[alt="photo.png"]')).toHaveCount(kind === "picture" ? 1 : 0);
        await playwrightExpect(page.locator(".k2b-ste-cell")).toHaveCount(gap ? 4 : 0);
        await page.evaluate(() => window.noteHarness.undoStep());
        await page.keyboard.type("x");
        // A drawn picture takes its whole line, so the letter goes into the empty line below it.
        const typed = kind === "picture" ? `\nx${gap ? gap + after : after.slice(1)}` : `x${gap}${after}`;
        await playwrightExpect.poll(editorText).toBe(before + markdown + typed);
        await page.keyboard.press("ControlOrMeta+z");
        await playwrightExpect.poll(editorText).toBe(before + markdown + gap + after);
        await page.keyboard.press("ControlOrMeta+z");
        await playwrightExpect.poll(editorText).toBe(before + after);
      } finally {
        await close();
      }
    }, 30_000);

test("slash suggestions recover after a miss and tags open from the bar's Insert menu", async () => {
  const { page, close } = await open({ doc: "Messe #intern\n\nPlan" });
  try {
    await page.route("**/api/notebooks/Book01/tags*", (route) => route.fulfill({ json: [{ tag: "messe", count: 2 }] }));
    await page.evaluate(() => window.noteHarness.placeCaret("Plan", 4));
    await page.keyboard.press("Enter");
    await page.keyboard.type("/");
    const list = page.locator(".cm-tooltip-autocomplete > ul");
    await list.waitFor();
    expect(await list.evaluate((el) => el.getBoundingClientRect().height)).toBeGreaterThan(200);
    expect(
      await list
        .locator('[role="option"]')
        .first()
        .evaluate((el) => el.getBoundingClientRect().height),
    ).toBeGreaterThanOrEqual(32);
    // A clipped menu still reports its full height. Check the actual hit target
    // near the bottom, well below the last line of this short note.
    await page.evaluate(() => window.noteHarness.settle());
    expect(
      await list.evaluate((el) => {
        const box = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(box.left + box.width / 2, box.bottom - 20));
      }),
    ).toBe(true);
    await page.keyboard.type("zzzzzz");
    await list.waitFor({ state: "detached" });
    for (let i = 0; i < 6; i++) await page.keyboard.press("Backspace");
    await list.waitFor({ timeout: 3000 });
    await page.keyboard.type("table");
    await list.getByText("Table", { exact: true }).first().waitFor();
    await page.keyboard.press("Escape");
    await list.waitFor({ state: "detached" });
    await page.evaluate(() => window.noteHarness.addTag());
    for (const tag of ["messe", "intern"]) await list.getByText(tag, { exact: true }).first().waitFor({ timeout: 3000 });
    await page.keyboard.type("mes");
    await list.getByText("messe", { exact: true }).first().click();
    await waitForText(page, "#messe ");
    expect(await text(page)).not.toContain("##messe");
  } finally {
    await close();
  }
}, 30_000);

for (const [name, doc, at, keys, expected] of [
  ["paragraph", "First\nline\n\nSecond", "Second", "Alt+ArrowUp", "Second\n\nFirst\nline"],
  [
    "section",
    "# One\n\nBody\n\n## Child\n\nLeaf\n\n# Two\n\nNext",
    "One",
    "Alt+ArrowDown",
    "# Two\n\nNext\n\n# One\n\nBody\n\n## Child\n\nLeaf",
  ],
  [
    "task",
    "- [ ] Ship\n  - Label\n- [x] Pay",
    "Ship",
    "ControlOrMeta+Shift+KeyD",
    "- [ ] Ship\n  - Label\n- [ ] Ship\n  - Label\n- [x] Pay",
  ],
  ["ordered item", "1. First\n2. Last", "First", "ControlOrMeta+Shift+KeyD", "1. First\n2. First\n3. Last"],
  ["paragraph copy", "First\nline\n\nSecond", "First", "ControlOrMeta+Shift+KeyD", "First\nline\n\nFirst\nline\n\nSecond"],
] as const)
  test("writing blocks with one undo: " + name, async () => {
    const { page, close } = await open({ doc });
    try {
      await page.evaluate((word) => window.noteHarness.placeCaret(word, word.length), at);
      await page.keyboard.press(keys);
      await settled(page);
      expect(await text(page)).toBe(expected);
      await page.keyboard.press("ControlOrMeta+z");
      await settled(page);
      expect(await text(page)).toBe(doc);
    } finally {
      await close();
    }
  });

for (const width of [320, 1280])
  test("local heading folds hide a subtree without editing the shared document at " + width, async () => {
    const doc = "# Plan\n\nBudget\n\n## Team\n\nPeople\n\n# Dates\n\nFriday";
    const { page, close } = await open({ doc, device: { viewport: { width, height: 740 }, hasTouch: width === 320 } });
    try {
      const fold = page.getByRole("button", { name: "Collapse section" }).first();
      const heading = page.locator(".note-section-heading").first();
      const bounds = (await fold.boundingBox())!;
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      const box = (await heading.boundingBox())!;
      expect(Math.abs(bounds.y + bounds.height / 2 - box.y - box.height / 2)).toBeLessThan(1);
      const opacity = () => fold.evaluate((button) => getComputedStyle(button).opacity);
      const mouse = await page.evaluate(() => matchMedia("(hover: hover) and (pointer: fine)").matches);
      if (mouse) {
        expect(await opacity()).toBe("0");
        await heading.hover();
        await settled(page);
        expect(Number(await opacity())).toBeGreaterThan(0);
        await fold.hover();
        await settled(page);
        expect(await opacity()).toBe("1");
        expect(await fold.evaluate((button) => getComputedStyle(button).backgroundColor)).toBe("rgba(0, 0, 0, 0)");
        await page.mouse.move(0, 0);
        await fold.press("Tab");
        await page.keyboard.press("Shift+Tab");
        await settled(page);
        expect(await opacity()).toBe("1");
      } else expect(Number(await opacity())).toBeGreaterThan(0);
      await fold.click({ timeout: 3000 });
      await settled(page);
      expect(await page.locator(".cm-content").textContent()).not.toContain("People");
      expect(await page.locator(".cm-content").textContent()).toContain("Friday");
      expect(await text(page)).toBe(doc);
      await page.getByRole("button", { name: "Expand section" }).press("Enter");
      await settled(page);
      expect(await page.locator(".cm-content").textContent()).toContain("People");
      expect(await text(page)).toBe(doc);
    } finally {
      await close();
    }
  });

for (const width of [320, 1280])
  test("linked note preview follows the selection and typing stays after the link at " + width, async () => {
    const { page, errors, close } = await open({
      doc: "[Plan](note://Note02#aufbau)\n\nNext",
      device: { viewport: { width, height: 750 } },
    });
    try {
      await page.route("**/Book01/titles*", (route) =>
        route.fulfill({
          json: {
            data: [
              { id: "Note01", title: "Standort" },
              { id: "Note02", title: "Standplanung" },
            ],
            hasMore: false,
          },
        }),
      );
      await page.route("**/notes/Note02/excerpt*", (route) =>
        route.fulfill({
          json: {
            title: "Standplanung",
            section: route.request().url().includes("anchor=heading-aufbau") ? "Aufbau" : null,
            text: "Halle 5",
          },
        }),
      );
      await page.evaluate(() => window.noteHarness.placeCaret("Next", 4));
      await page.keyboard.type("[[Sta");
      const list = page.locator(".cm-tooltip-autocomplete");
      await list.getByText("Standort", { exact: true }).first().waitFor({ timeout: 4000 });
      await page.keyboard.press("ArrowDown");
      const preview = list.locator(".notebook-link-preview");
      await preview.getByText("Halle 5").waitFor({ timeout: 4000 });
      expect(await preview.evaluate((el) => el.getBoundingClientRect().right <= innerWidth)).toBe(true);
      await page.keyboard.press("Enter");
      await page.keyboard.insertText("weiter");
      await settled(page);
      expect(await text(page)).toBe("[Plan](note://Note02#aufbau)\n\nNext[Standplanung](note://Note02) weiter");
      await page.locator("[data-note-href]").first().hover({ timeout: 3000 });
      const floating = page.locator(".notebook-link-preview--floating");
      await floating.getByText("Aufbau").waitFor({ timeout: 3000 });
      await page.keyboard.press("Escape");
      expect(await floating.count()).toBe(0);
      await page.evaluate(() => window.noteHarness.placeCaret("Plan", 2));
      await settled(page);
      await page.keyboard.press("F2");
      await floating.getByText("Aufbau").waitFor({ timeout: 3000 });
      await page.keyboard.press("ArrowRight");
      expect(await floating.count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 30000);
