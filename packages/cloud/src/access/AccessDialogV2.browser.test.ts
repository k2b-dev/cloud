import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describeV2Page } from "@k2b/ui/v2/testing";
import tailwind from "bun-plugin-tailwind";
import type { Browser, Locator, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../ui/test/browser";
import { iconFontFile, iconSheet } from "../../../ui/test/icon-font";
import { watchWindows } from "../../../ui/test/windows";

// The access dialog on v2: a person adds someone, changes a level, removes and undoes, switches General, saves in
// order after confirming a removal, and leaves with staged changes only after confirming. Invented people only.
const ui = resolve(import.meta.dir, "../../../ui");
const origin = "https://cloud.example.test";
// A test walks several steps through a real browser; the default five seconds is one step on a busy machine.
setDefaultTimeout(30_000);
const shots = process.env.CLOUD_SHARING_V2_SHOTS;
const axeSource = readFileSync(Bun.resolveSync("axe-core/axe.min.js", ui), "utf8");

const buildHarness = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "AccessDialogV2.browser-harness.tsx")],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-sharing-v2-test",
        setup(builder) {
          builder.onLoad({ filter: /\.tsx$/ }, async ({ path }) => {
            const result = await transformAsync(await Bun.file(path).text(), {
              filename: path,
              babelrc: false,
              configFile: false,
              presets: [typescript, [solid, { generate: "dom", hydratable: false }]],
            });
            return { contents: result.code, loader: "js" };
          });
        },
      },
    ],
  });
  if (!build.success) throw new AggregateError(build.logs, "Sharing v2 harness build failed");
  return build.outputs[0]!.text();
};

let browser: Browser;
let css: string;
let harness: string;
beforeAll(async () => {
  harness = await buildHarness();
  const build = await Bun.build({ entrypoints: [resolve(import.meta.dir, "../styles/global.css")], plugins: [tailwind] });
  if (!build.success) throw new AggregateError(build.logs, "Could not compile the global stylesheet.");
  const v2Css = readFileSync(fileURLToPath(import.meta.resolve("@k2b/ui/v2.css")), "utf8");
  css = ["@layer properties, theme, base, components, utilities;", await build.outputs[0]!.text(), v2Css].join("\n");
  if (shots) mkdirSync(shots, { recursive: true });
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

type View = { width: number; height: number; touch: boolean; name: string };
const views: View[] = [
  { width: 1440, height: 900, touch: false, name: "1440" },
  { width: 1024, height: 768, touch: false, name: "1024" },
  { width: 390, height: 844, touch: true, name: "390" },
];

const open = async (view: View, query = "") => {
  const context = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    deviceScaleFactor: 1,
    isMobile: view.touch,
    hasTouch: view.touch,
    reducedMotion: "reduce",
    colorScheme: query.includes("dark") ? "dark" : "light",
  });
  const tab = await context.newPage();
  tab.setDefaultTimeout(10_000);
  const errors = pageErrors(tab);
  await tab.route(`${origin}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/share")
      return route.fulfill({
        contentType: "text/html; charset=utf-8",
        body:
          `<!doctype html><html lang="${url.searchParams.has("de") ? "de" : "en"}" class="${query.includes("dark") ? "dark" : "light"}"><head><meta charset="utf-8">` +
          `<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="${origin}/tabler-icons.css">` +
          `<style>${css}</style></head><body class="k2b-ui"><script src="/harness.js"></script></body></html>`,
      });
    if (url.pathname === "/harness.js") return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: harness });
    if (url.pathname === "/tabler-icons.css") return route.fulfill({ contentType: "text/css", body: iconSheet() });
    if (url.pathname.startsWith("/icon-font/")) return route.fulfill({ path: iconFontFile(url.pathname) });
    return route.fulfill({ status: 404, json: { message: "Not found" } });
  });
  await tab.goto(`${origin}/share${query}`);
  await tab.evaluate(() => document.fonts.ready);
  // the access dialog by its name: with `?modal` the settings it opens from are a dialog too
  const dialog = tab.getByRole("dialog", { name: /^(Access to|Zugriff auf|Notebook settings)/ });
  await dialog.waitFor();
  await settled(tab);
  return { context, tab, errors, dialog };
};
const calls = (tab: Page) => tab.evaluate(() => (window as unknown as { calls: unknown[] }).calls);
const result = (tab: Page) => tab.evaluate(() => (window as unknown as { result?: boolean }).result);
const row = (dialog: ReturnType<Page["getByRole"]>, name: string) => dialog.locator('[data-k2-part="Row"]').filter({ hasText: name });
const clean = async (tab: Page) => {
  await tab.mouse.move(0, 0);
  const outline = await describeV2Page(tab, '[data-k2-part="Dialog"]');
  expect(outline.includes("Problems (") ? outline : "").toBe("");
  expect(await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  await tab.addScriptTag({ content: axeSource });
  const violations = await tab.evaluate(async () => {
    type Violation = { id: string; impact?: string | null; nodes: { target: string[] }[] };
    type Axe = { run: (context: string, options: unknown) => Promise<{ violations: Violation[] }> };
    const axe = (window as unknown as { axe: Axe }).axe;
    const result = await axe.run('[data-k2-part="Dialog"]', {
      resultTypes: ["violations"],
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
    });
    return result.violations.map(
      (violation) => `${violation.impact} ${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(", ")}`,
    );
  });
  expect(violations).toEqual([]);
};
/** The level menu of one row: its button says the level, the row says whose it is. */
const levelButton = (dialog: ReturnType<Page["getByRole"]>, name: string) =>
  row(dialog, name).getByRole("button", { name: /^(View|Edit|Manage|Ansehen|Bearbeiten|Verwalten)/ });

describe("the access dialog on v2", () => {
  for (const view of views)
    test(`${view.name} px: who has access by kind, General and nothing staged, clean`, async () => {
      const { context, tab, errors, dialog } = await open(view);
      try {
        for (const [section, name] of [
          ["People", "Mia Hoffmann"],
          ["People", "Jonas Weber"],
          ["Groups", "Logistik"],
          ["Service accounts", "Lagerbot"],
        ] as const)
          await row(dialog.getByRole("region", { name: new RegExp(`^${section}`) }), name)
            .first()
            .waitFor();
        // nothing staged: the foot closes, and its height stays when the unsaved bar takes its place
        await dialog.getByRole("button", { name: "Close" }).last().waitFor();
        expect(await dialog.getByRole("region", { name: "Unsaved changes" }).count()).toBe(0);
        await clean(tab);
        if (shots) await tab.screenshot({ path: join(shots, `01-sharing-v2-${view.name}.png`) });
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });

  test("adding at a chosen level, changing a level and removing one save in order after the removal is confirmed", async () => {
    const { context, tab, dialog } = await open(views[0]!);
    try {
      const foot = () => tab.locator('[data-k2-part="Dialog"] [data-slot="foot"]').boundingBox();
      const before = await foot();
      // the level for new entries is chosen beside the field, before adding
      await dialog.getByRole("button", { name: /^as View/ }).click();
      await tab.getByRole("menuitemradio", { name: /Edit/ }).click();
      await dialog.getByRole("searchbox").fill("noah");
      await dialog.getByRole("button", { name: /Noah Becker/ }).click();
      await row(dialog, "Noah Becker").getByText("New").waitFor();
      expect(await levelButton(dialog, "Noah Becker").textContent()).toContain("Edit");
      await levelButton(dialog, "Lea Schmitt").click();
      // every level says what it allows
      await tab.getByRole("menuitemradio", { name: /Edit/ }).getByText("Adds and changes content.").waitFor();
      await tab.getByRole("menuitemradio", { name: /Edit/ }).click();
      await levelButton(dialog, "Jonas Weber").click();
      await tab.getByRole("menuitem", { name: /Remove/ }).click();
      await row(dialog, "Jonas Weber").getByRole("button", { name: "Undo" }).waitFor();
      await dialog.getByRole("region", { name: /What changes/ }).waitFor();
      // the unsaved bar counts the changes in the foot, which keeps its height
      const bar = dialog.getByRole("region", { name: "Unsaved changes" });
      await bar.filter({ hasText: "3 changes open" }).waitFor();
      expect((await foot())?.height).toBe(before?.height);
      await bar.getByRole("button", { name: "Save" }).click();
      const question = tab.getByRole("alertdialog");
      await question.waitFor();
      await question.getByRole("button", { name: /Remove/ }).click();
      await tab.waitForFunction(() => (window as unknown as { result?: boolean }).result === true);
      const made = (await calls(tab)) as Record<string, unknown>[];
      expect(made.find((call) => "grant" in call)?.permission).toBe("write");
      expect(made.some((call) => "update" in call && call.permission === "write")).toBe(true);
      expect(made.some((call) => "revoke" in call)).toBe(true);
    } finally {
      await context.close();
    }
  });

  test("opened from a modal dialog, it takes input, asks before a removal and saves", async () => {
    const { context, tab, dialog } = await open(views[0]!, "?modal");
    try {
      // a v1 settings dialog is open and modal; the access dialog stands inside it, so nothing of it is inert
      expect(await tab.evaluate(() => document.querySelector('[data-k2-part="Dialog"]')?.closest("dialog")?.matches(":modal"))).toBe(true);
      await dialog.getByRole("searchbox").fill("noah");
      expect(await dialog.getByRole("searchbox").inputValue()).toBe("noah");
      await dialog.getByRole("button", { name: /Noah Becker/ }).click();
      await row(dialog, "Noah Becker").getByText("New").waitFor();
      await levelButton(dialog, "Jonas Weber").click();
      await tab.getByRole("menuitem", { name: /Remove/ }).click();
      await dialog.getByRole("region", { name: "Unsaved changes" }).getByRole("button", { name: "Save" }).click();
      // the question before a removal opens inside the modal too and takes the click
      const question = tab.getByRole("alertdialog");
      await question.waitFor();
      await question.getByRole("button", { name: /Remove/ }).click();
      await tab.waitForFunction(() => (window as unknown as { result?: boolean }).result === true);
      const made = (await calls(tab)) as Record<string, unknown>[];
      expect(made.some((call) => "grant" in call)).toBe(true);
      expect(made.some((call) => "revoke" in call)).toBe(true);
    } finally {
      await context.close();
    }
  });

  test("a result already listed says its level and points at its row instead of adding it again", async () => {
    const { context, tab, dialog } = await open(views[0]!);
    try {
      await dialog.getByRole("searchbox").fill("jonas");
      await dialog.getByText("already has Edit").waitFor();
      await dialog
        .getByRole("button", { name: /Jonas Weber/ })
        .first()
        .click();
      expect(await dialog.getByRole("searchbox").inputValue()).toBe("");
      expect(await row(dialog, "Jonas Weber").count()).toBe(1);
      expect(await calls(tab)).toEqual([]);
      expect(await dialog.getByRole("region", { name: "Unsaved changes" }).count()).toBe(0);
    } finally {
      await context.close();
    }
  });

  test("a service account of Code is found only by its exact handle, in the same field", async () => {
    const { context, dialog } = await open(views[0]!);
    try {
      await dialog.getByRole("searchbox").fill("code-7k2q9m4xwt");
      await dialog.getByRole("button", { name: /Code von Protokolle Vorstand/ }).click();
      // Code never manages: it starts with Edit and lands under the Code accounts
      await row(dialog.getByRole("region", { name: /^Code accounts/ }), "Code von Protokolle Vorstand")
        .getByText("New")
        .waitFor();
      await dialog.getByRole("searchbox").fill("zz");
      await dialog.getByText("Code accounts are found only by their exact handle", { exact: false }).waitFor();
    } finally {
      await context.close();
    }
  });

  test("Undo brings a removed row back, and the last manager cannot be removed and says why", async () => {
    const { context, tab, dialog } = await open(views[0]!);
    try {
      await levelButton(dialog, "Lea Schmitt").click();
      await tab.getByRole("menuitem", { name: /Remove/ }).click();
      await row(dialog, "Lea Schmitt").getByRole("button", { name: "Undo" }).click();
      await levelButton(dialog, "Lea Schmitt").waitFor();
      await levelButton(dialog, "Mia Hoffmann").click();
      const remove = tab.getByRole("menuitem", { name: /Remove/ });
      expect(await remove.isDisabled()).toBe(true);
      await remove.getByText("Only Mia Hoffmann manages. Give someone else “Manage” first.").waitFor();
      expect(await tab.getByRole("menuitemradio", { name: /^View/ }).isDisabled()).toBe(true);
    } finally {
      await context.close();
    }
  });

  for (const [view, query] of [
    [views[0]!, "?paused"],
    [views[2]!, "?paused&de"],
    [views[0]!, "?paused&embedded"],
  ] as const)
    test(`a paused entry says so at ${view.name} with ${query}`, async () => {
      const { context, tab, dialog, errors } = await open(view, query);
      try {
        if (query.includes("embedded")) await dialog.getByRole("tab", { name: "Access" }).click();
        const sentence = query.endsWith("&de")
          ? "Ruht: Dieser Eintrag gibt gerade keinen Zugriff."
          : "Paused: this entry gives no access now.";
        for (const name of ["Nachtlauf", "Gewächshaus"]) {
          const text = row(dialog, name).getByText(sentence, { exact: false });
          await text.waitFor();
          // The whole sentence can be read; nothing of it is cut off.
          expect(await text.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
        }
        expect(await dialog.getByText(sentence, { exact: false }).count()).toBe(2);
        await clean(tab);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });

  for (const view of [views[0]!, views[2]!])
    test(`a failed save keeps the changes with its reason and Try again in the bar at ${view.name}; Discard drops them`, async () => {
      const { context, tab, dialog } = await open(view, "?saveFails");
      try {
        await dialog.getByRole("searchbox").fill("noah");
        await dialog.getByRole("button", { name: /Noah Becker/ }).click();
        const bar = dialog.getByRole("region", { name: "Unsaved changes" });
        await bar.getByRole("button", { name: "Save" }).click();
        // The reason of the refusal and whom it is about.
        const reason = bar.getByText(/Not saved: Noah Becker · An app only signs in with this account.*ensureManagedServiceAccount\(\)/);
        await reason.waitFor();
        expect(await reason.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
        await bar.getByRole("button", { name: "Try again" }).waitFor();
        await bar.getByRole("button", { name: "Discard" }).click();
        expect(await row(dialog, "Noah Becker").count()).toBe(0);
        await dialog.getByRole("button", { name: "Close" }).last().waitFor();
        expect(await result(tab)).toBeUndefined();
      } finally {
        await context.close();
      }
    });

  test("leaving with staged changes asks first; keeping them leaves the dialog open", async () => {
    const { context, tab, dialog } = await open(views[2]!);
    try {
      await dialog.getByRole("switch", { name: /signed-in/i }).check({ force: true });
      await dialog.getByRole("button", { name: "Close" }).first().click();
      const question = tab.getByRole("alertdialog");
      await question.waitFor();
      await question.getByRole("button", { name: /Keep/ }).click();
      await dialog.waitFor();
      await dialog.getByRole("button", { name: "Close" }).first().click();
      await tab
        .getByRole("alertdialog")
        .getByRole("button", { name: /Discard/ })
        .click();
      await tab.waitForFunction(() => (window as unknown as { result?: boolean }).result === false);
      expect(await calls(tab)).toEqual([]);
    } finally {
      await context.close();
    }
  });

  for (const view of [views[0]!, views[2]!])
    test(`${view.name} px: inherited access stands read-only with the way to where it is changed`, async () => {
      const { context, tab, errors, dialog } = await open(view, "?inherited");
      try {
        const inherited = dialog.getByRole("region", { name: /^Inherited from Base Einkauf/ });
        await row(inherited, "Noah Becker").getByText("Edit · inherited").waitFor();
        expect(await inherited.getByRole("button").count()).toBe(0);
        expect(await inherited.getByRole("link", { name: /Open access to Base Einkauf/ }).getAttribute("href")).toBe(
          "/app/grids/bases/einkauf/settings#access",
        );
        await clean(tab);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });

  test("a long list shows eight rows per kind and every staged one, and opens the rest in place", async () => {
    const { context, tab, dialog } = await open(views[0]!, "?long");
    try {
      const people = dialog.getByRole("region", { name: /^People/ });
      expect(await people.locator('[data-k2-part="Row"]').count()).toBe(8);
      await people.getByRole("button", { name: "Show all 52" }).click();
      expect(await people.locator('[data-k2-part="Row"]').count()).toBe(52);
      await clean(tab);
    } finally {
      await context.close();
    }
  });

  test("nobody listed, and a list that fails to load, each say so in place", async () => {
    const empty = await open(views[0]!, "?empty");
    try {
      await empty.dialog.getByText("Nobody has access yet.").waitFor();
      await clean(empty.tab);
    } finally {
      await empty.context.close();
    }
    const failed = await open(views[0]!, "?loadFails");
    try {
      await failed.dialog.getByText("Access could not be loaded.").waitFor();
      expect(await failed.dialog.getByRole("searchbox").count()).toBe(0);
    } finally {
      await failed.context.close();
    }
  });

  test("public access warns and offers its link to copy", async () => {
    const { context, dialog } = await open(views[0]!, "?public");
    try {
      await dialog.getByRole("switch", { name: /Public/ }).check({ force: true });
      await dialog.getByText("https://cloud.example.org/s/lager-nord").waitFor();
      await dialog.locator('[data-k2-part="Notice"]').first().waitFor();
    } finally {
      await context.close();
    }
  });

  test("read-only shows who has access and who manages it, without controls", async () => {
    const { context, dialog } = await open(views[0]!, "?readonly");
    try {
      // one quiet line names who manages it; no notice
      await dialog.getByText(/manage it can change access: Mia Hoffmann/).waitFor();
      expect(await dialog.locator('[data-k2-part="Notice"]').count()).toBe(0);
      expect(await dialog.getByRole("searchbox").count()).toBe(0);
      expect(await dialog.getByRole("switch").count()).toBe(0);
    } finally {
      await context.close();
    }
  });

  for (const view of [views[0]!, views[2]!])
    for (const theme of ["light", "dark"])
      test(`embedded settings at ${view.name} in ${theme} retain fields and review access before saving`, async () => {
        const { context, tab, dialog, errors } = await open(view, "?embedded&" + theme);
        try {
          const name = dialog.getByRole("textbox", { name: "Name" });
          const picker = dialog.getByRole("combobox", { name: "Notebook settings sections" });
          const general = dialog.getByRole("tab", { name: "General" });
          await name.fill("New name");
          if (view.touch) await picker.selectOption("access");
          else await dialog.getByRole("tab", { name: "Access" }).click();
          await levelButton(dialog, "Jonas Weber").click();
          await tab.getByRole("menuitem", { name: /Remove/ }).click();
          if (view.touch) await picker.selectOption("general");
          else await general.click();
          expect(await name.inputValue()).toBe("New name");
          await dialog.getByRole("button", { name: "Discard" }).click();
          expect(await name.inputValue()).toBe("Lager Nord");
          await name.fill("New name");
          if (view.touch) await picker.selectOption("access");
          else {
            await general.focus();
            await general.press("ArrowDown");
          }
          await levelButton(dialog, "Jonas Weber").click();
          await tab.getByRole("menuitem", { name: /Remove/ }).click();
          if (shots) await tab.screenshot({ path: join(shots, `settings-${theme}-${view.name}.png`) });
          await clean(tab);
          await dialog.getByRole("button", { name: "Save", exact: true }).click();
          expect(await calls(tab)).toEqual([]);
          expect(await tab.getByRole("dialog").count()).toBe(1);
          expect(await tab.getByRole("alertdialog").count()).toBe(0);
          await settled(tab);
          for (const locator of [
            dialog.getByText("Remove access?", { exact: true }),
            dialog.getByRole("button", { name: "Close", exact: true }),
          ]) {
            expect(
              await locator.evaluate((el) => {
                const rect = el.getBoundingClientRect();
                return rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight;
              }),
            ).toBe(true);
          }
          if (shots) await tab.screenshot({ path: join(shots, `review-${theme}-${view.name}.png`) });
          await dialog
            .getByRole("button", { name: /Remove/ })
            .last()
            .click();
          await dialog.getByRole("button", { name: "Save", exact: true }).waitFor({ state: "detached" });
          expect(await calls(tab)).toEqual([{ name: "New name" }, { revoke: expect.any(String) }]);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      });

  test("embedded access keeps the address beside the name until the phone layout takes over", async () => {
    const { context, tab, dialog, errors } = await open(views[0]!, "?embedded");
    try {
      await dialog.getByRole("tab", { name: "Access" }).click();
      const person = row(dialog, "Jonas Weber").first();
      const address = person.getByText("jonas.weber@example.org", { exact: true });
      await address.waitFor();
      for (const width of [1440, 390, 1024]) {
        await tab.setViewportSize({ width, height: 900 });
        await settled(tab);
        const title = await person.getByText("Jonas Weber", { exact: true }).boundingBox();
        const mail = await address.boundingBox();
        expect(title).not.toBeNull();
        expect(mail).not.toBeNull();
        if (width >= 1024) {
          expect(Math.abs(mail!.y - title!.y)).toBeLessThan(5);
          expect(mail!.x).toBeGreaterThan(title!.x + title!.width);
          expect(await address.getAttribute("title")).toBe("jonas.weber@example.org");
        } else expect(mail!.y).toBeGreaterThan(title!.y + 10);
        expect(await person.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
        if (shots) await tab.screenshot({ path: join(shots, "inline-" + width + ".png") });
      }
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test("embedded settings restore the position in a long list when returning to Access", async () => {
    const { context, tab, dialog } = await open(views[2]!, "?embedded&long");
    try {
      const picker = dialog.getByRole("combobox", { name: "Notebook settings sections" });
      await picker.selectOption("access");
      await dialog.getByRole("button", { name: "Show all 52" }).click();
      const panel = dialog.getByRole("region", { name: "Access", exact: true });
      const top = await panel.evaluate((element) => {
        element.scrollTop = 500;
        return element.scrollTop;
      });
      expect(top).toBeGreaterThan(0);
      await picker.selectOption("general");
      await picker.selectOption("access");
      await settled(tab);
      expect(await panel.evaluate((element) => element.scrollTop)).toBe(top);
    } finally {
      await context.close();
    }
  });

  for (const mode of ["retry", "conflict"])
    test("embedded settings keeps a failed role change open: " + mode, async () => {
      const { context, tab, dialog, errors } = await open(views[0]!, "?embedded&" + mode);
      try {
        await dialog.getByRole("textbox", { name: "Name" }).fill("New name");
        await dialog.getByRole("tab", { name: "Access" }).click();
        await levelButton(dialog, "Jonas Weber").click();
        await tab.getByRole("menuitemradio", { name: /^View/ }).click();
        const save = dialog.getByRole("button", { name: "Save", exact: true });
        await save.click();
        await dialog
          .getByRole("alert")
          .filter({ hasText: mode === "conflict" ? "has changed since" : "offline" })
          .first()
          .waitFor();
        if (mode === "conflict") {
          expect(await calls(tab)).toEqual([]);
          await dialog.getByRole("button", { name: "Discard" }).click();
          expect(await levelButton(dialog, "Jonas Weber").innerText()).toContain("Manage");
        } else {
          await save.click();
          await dialog.getByRole("button", { name: "Close", exact: true }).last().waitFor();
          const update = { update: expect.any(String), permission: "read" };
          expect(await calls(tab)).toEqual([{ name: "New name" }, update, update]);
        }
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });

  for (const view of [views[0]!, views[2]!, { ...views[2]!, width: 320, name: "320" }])
    test("embedded settings keeps keys separate and shows group members at " + view.name, async () => {
      const { context, tab, dialog, errors } = await open(view, "?embedded&keys");
      try {
        const picker = dialog.getByRole("combobox", { name: "Notebook settings sections" });
        const changeSection = async (label: string) => {
          if (view.width < 1024) await picker.selectOption({ label });
          else await dialog.getByRole("tab", { name: label }).click();
        };
        await changeSection("Access");
        await settled(tab);
        const group = row(dialog, "Logistik");
        const lines = await group.getByText("Logistik", { exact: true }).evaluate((el) => {
          const range = document.createRange();
          range.selectNodeContents(el);
          return range.getClientRects().length;
        });
        expect(lines).toBe(1);
        const left = (name: string) => dialog.getByText(name, { exact: true }).evaluate((el) => el.getBoundingClientRect().left);
        expect(await left("Logistik")).toBe(await left("Jonas Weber"));
        await group.getByRole("button", { name: "Members" }).click();
        await dialog.getByRole("list", { name: "Members of Logistik" }).getByText("Noah Becker").waitFor();
        await changeSection("General");
        await dialog.getByRole("textbox", { name: "Name" }).fill("New name");
        await changeSection("Keys");
        const add = dialog.getByRole("button", { name: "Add", exact: true });
        expect(await add.isDisabled()).toBe(true);
        await dialog.getByRole("button", { name: "Discard" }).click();
        await add.click();
        const create = dialog.getByRole("region", { name: "Create API key" });
        await create.getByRole("textbox").fill("Nachtlauf");
        await create.getByRole("combobox", { name: "Access" }).click();
        await tab.getByRole("option", { name: "Write" }).click();
        await create.getByRole("combobox", { name: "Expires" }).click();
        await tab.getByRole("option", { name: "Never", exact: true }).click();
        if (shots) await tab.screenshot({ path: join(shots, "keys-" + view.name + ".png") });
        await create.getByRole("button", { name: "Create key" }).click();
        await dialog.getByText("k2b_Zx9-invented-token-for-the-test").waitFor();
        expect(await tab.getByRole("dialog").count()).toBe(1);
        expect(await calls(tab)).toEqual([{ createKey: "Nachtlauf", permission: "write", expires: false }]);
        expect(await (view.width < 1024 ? picker : dialog.getByRole("tab", { name: "General" })).isDisabled()).toBe(true);
        await dialog.getByRole("button", { name: "Done" }).click();
        expect(await dialog.getByText("k2b_Zx9-invented-token-for-the-test").count()).toBe(0);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });

  test("API keys: a name is required, the token shows once to copy, and revoking asks first", async () => {
    const { context, tab, dialog } = await open(views[0]!, "?keys");
    try {
      const keys = dialog.getByRole("region", { name: "API keys" });
      await keys.getByText("Lagerimport").waitFor();
      await keys.getByRole("button", { name: "Add" }).click();
      const create = tab.getByRole("region", { name: "Create API key" });
      await create.getByRole("button", { name: "Create key" }).click();
      await create.getByText(/name/i).first().waitFor();
      await create.getByRole("textbox").first().fill("Nachtlauf");
      await create.getByRole("button", { name: "Create key" }).click();
      const shown = tab.getByRole("region", { name: /API key created/i });
      await shown.getByText("k2b_Zx9-invented-token-for-the-test").waitFor();
      await shown.getByRole("button", { name: "Done" }).click();
      await keys.getByText("Nachtlauf").waitFor();
      await keys.getByRole("button", { name: "Actions for Lagerimport" }).click();
      await tab.getByRole("menuitem", { name: "Revoke" }).click();
      const revoke = dialog.getByRole("region", { name: "Revoke API key" });
      await revoke.getByRole("button", { name: "Revoke", exact: true }).click();
      await tab.waitForFunction(() => (window as unknown as { calls: { revokeKey?: string }[] }).calls.some((call) => call.revokeKey));
      expect(await keys.getByText("Lagerimport").count()).toBe(0);
      expect(((await calls(tab)) as Record<string, unknown>[]).find((call) => "createKey" in call)).toEqual({
        createKey: "Nachtlauf",
        permission: "read",
        expires: true,
      });
      await clean(tab);
    } finally {
      await context.close();
    }
  });

  test("API keys: an expiry on a picked day must lie ahead and goes with the key", async () => {
    const { context, tab, dialog } = await open(views[0]!, "?keys");
    try {
      await dialog.getByRole("region", { name: "API keys" }).getByRole("button", { name: "Add" }).click();
      const create = tab.getByRole("region", { name: "Create API key" });
      await create.getByRole("textbox").first().fill("Monatsabschluss");
      await create.getByRole("combobox").last().click();
      await tab.getByRole("option", { name: "On a date" }).click();
      const day = create.getByRole("textbox", { name: "Expires on" });
      await day.fill("2020-01-01");
      await day.press("Enter");
      await create.getByRole("button", { name: "Create key" }).click();
      await create.getByText("Pick a day in the future.").waitFor();
      await day.fill("2099-12-31");
      await day.press("Enter");
      await create.getByRole("button", { name: "Create key" }).click();
      await tab.getByRole("region", { name: /API key created/i }).waitFor();
      expect(((await calls(tab)) as Record<string, unknown>[]).find((call) => "createKey" in call)).toEqual({
        createKey: "Monatsabschluss",
        permission: "read",
        expires: true,
      });
    } finally {
      await context.close();
    }
  });

  for (const view of [views[0]!, views[2]!])
    test(`API keys at ${view.width} px: a day that is no date creates no key, whatever day stood there before`, async () => {
      const { context, tab, dialog } = await open(view, "?keys");
      try {
        await dialog.getByRole("region", { name: "API keys" }).getByRole("button", { name: "Add" }).click();
        const create = tab.getByRole("region", { name: "Create API key" });
        await create.getByRole("textbox").first().fill("Monatsabschluss");
        await create.getByRole("combobox").last().click();
        await tab.getByRole("option", { name: "On a date" }).click();
        const day = create.getByRole("textbox", { name: "Expires on" });
        const made = async () => ((await calls(tab)) as Record<string, unknown>[]).filter((call) => "createKey" in call);
        for (const before of ["2099-12-31", ""]) {
          await day.fill(before);
          await day.press("Tab");
          await day.fill("2099-11-31");
          await create.getByRole("button", { name: "Create key" }).click();
          await settled(tab);
          expect(await made()).toEqual([]);
          await create.getByText(/^Not a date/).waitFor();
          expect(await day.evaluate((input) => input === document.activeElement)).toBe(true);
        }
        if (shots) await tab.screenshot({ path: join(shots, `keys-refused-${view.name}.png`) });
        await day.fill("2099-11-30");
        await create.getByRole("button", { name: "Create key" }).click();
        await tab.getByRole("region", { name: /API key created/i }).waitFor();
        expect(await made()).toEqual([{ createKey: "Monatsabschluss", permission: "read", expires: true }]);
      } finally {
        await context.close();
      }
    });

  test("a key that cannot be revoked stays with its inline error and retry", async () => {
    const { context, tab, dialog } = await open(views[0]!, "?keys&revokeFails");
    try {
      const keys = dialog.getByRole("region", { name: /API keys/ });
      await keys.getByRole("button", { name: "Actions for Lagerimport" }).click();
      await tab.getByRole("menuitem", { name: "Revoke" }).click();
      const revoke = dialog.getByRole("region", { name: "Revoke API key" });
      await revoke.getByRole("button", { name: "Revoke", exact: true }).click();
      await tab.getByText("Not revoked").waitFor();
      await revoke.getByRole("button", { name: "Cancel" }).click();
      expect(await keys.getByText("Lagerimport").count()).toBe(1);
    } finally {
      await context.close();
    }
  });

  for (const view of [views[0]!, views[2]!])
    test(`${view.name} px: the worst case stays readable and nothing overflows`, async () => {
      const { context, tab, errors, dialog } = await open(view, "?worst");
      try {
        await row(dialog, "山田 花子").first().waitFor();
        await clean(tab);
        if (shots) await tab.screenshot({ path: join(shots, `02-sharing-v2-worst-${view.name}.png`) });
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });

  // In a notebook (German, as the review sees it): only its owner, nobody found, the handle of a code account, and
  // staged changes. Every empty state is one quiet line; the field's words fit on the phone.
  // The add field's words fit beside its level, in the size of its text. A placeholder never widens its input, so its
  // words are measured in the placeholder's font against the room inside the input.
  const expectAddWordsFit = async (dialog: Locator) => {
    const field = await dialog.getByRole("searchbox").evaluate((input: HTMLInputElement) => {
      const style = getComputedStyle(input, "::placeholder");
      const context = document.createElement("canvas").getContext("2d")!;
      context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const own = getComputedStyle(input);
      return {
        width: Math.ceil(context.measureText(input.placeholder).width),
        room: input.clientWidth - parseFloat(own.paddingLeft) - parseFloat(own.paddingRight),
        placeholder: style.fontSize,
        text: own.fontSize,
        words: input.placeholder,
      };
    });
    expect(field.width, `${field.words}: ${field.width} px in ${field.room} px`).toBeLessThanOrEqual(field.room);
    expect(field.placeholder).toBe(field.text);
    return field.words;
  };

  test("a dialog open while the window crosses the phone's width takes the add field's words of its new width", async () => {
    const { context, tab, errors, dialog } = await open(views[0]!, "?notebook&de");
    try {
      await row(dialog, "Mia Hoffmann").first().waitFor();
      expect(await expectAddWordsFit(dialog)).toBe("Person, Gruppe oder Dienstkonto");
      // the words follow the width (they wait for it), then they fit the field at that width
      const words = (expected: string) =>
        tab.waitForFunction(
          (text) => document.querySelector<HTMLInputElement>('[role="dialog"] input[type="search"]')?.placeholder === text,
          expected,
        );
      await tab.setViewportSize({ width: 390, height: 844 });
      await words("Hinzufügen …");
      await settled(tab);
      expect(await expectAddWordsFit(dialog)).toBe("Hinzufügen …");
      await tab.setViewportSize({ width: 1440, height: 900 });
      await words("Person, Gruppe oder Dienstkonto");
      await settled(tab);
      expect(await expectAddWordsFit(dialog)).toBe("Person, Gruppe oder Dienstkonto");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  for (const view of [views[0]!, views[2]!])
    test(`${view.name} px: a notebook's dialog in each state, every empty one a quiet line`, async () => {
      const { context, tab, errors, dialog } = await open(view, "?notebook&de");
      try {
        await row(dialog, "Mia Hoffmann").first().waitFor();
        expect(await dialog.getByText(/Postfach|Base/).count()).toBe(0);
        await expectAddWordsFit(dialog);
        await clean(tab);
        if (shots) await tab.screenshot({ path: join(shots, `03-notebook-${view.name}.png`) });

        // nobody is found: one quiet line, no box
        await dialog.getByRole("searchbox").fill("zz");
        await dialog.getByText("Niemand heißt „zz“.", { exact: false }).waitFor();
        expect(await dialog.locator('[data-k2-part="Empty"]').count()).toBe(1);
        expect(await dialog.locator('[data-k2-part="Empty"] .k2-ill').count()).toBe(0);
        await clean(tab);

        // found: a row that adds
        await dialog.getByRole("searchbox").fill("noah");
        await dialog.getByRole("button", { name: /Noah Becker/ }).click();

        // a code account by its handle, in the same field
        await dialog.getByRole("searchbox").fill("code-7k2q9m4xwt");
        await dialog.getByRole("button", { name: /Code von Protokolle Vorstand/ }).click();
        const services = dialog.getByRole("region", { name: /^Code-Konten/ });
        await row(services, "Code von Protokolle Vorstand").waitFor();

        // staged: marks and what changes; the search field keeps its height
        await dialog.getByRole("region", { name: /Was sich ändert/ }).waitFor();
        expect(
          (await dialog.getByRole("searchbox").evaluate((input) => input.closest(".k2-input")!.getBoundingClientRect().height)) >= 32,
        ).toBe(true);
        await clean(tab);
        if (shots) await tab.screenshot({ path: join(shots, `07-notebook-staged-${view.name}.png`), fullPage: true });
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });

  for (const view of [views[0]!, views[2]!])
    test(`${view.name} px: a notebook read without the right to change it says who manages it`, async () => {
      const { context, tab, errors, dialog } = await open(view, "?notebook&de&readonly");
      try {
        await row(dialog, "Mia Hoffmann").first().waitFor();
        await clean(tab);
        if (shots) await tab.screenshot({ path: join(shots, `08-notebook-readonly-${view.name}.png`) });
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });
});

describe("own service accounts in the access dialog", () => {
  const offer = (dialog: Locator, name = "Your service accounts") => dialog.getByRole("region", { name });
  /** The names of the rows that can be chosen, in their order. */
  const choices = (dialog: Locator) =>
    offer(dialog)
      .locator('[data-k2-slot="open"]')
      .evaluateAll((rows) => rows.map((row) => document.getElementById(row.getAttribute("aria-labelledby") ?? "")?.textContent));
  const levelsOf = async (tab: Page, dialog: Locator, name: string) => {
    await levelButton(dialog, name).click();
    const levels = await tab.getByRole("menuitemradio").allInnerTexts();
    await tab.keyboard.press("Escape");
    return levels.map((level) => level.split("\n")[0]);
  };

  test("they stand under the empty field while it has the focus, get at most Edit, and only Save gives access", async () => {
    const { context, tab, dialog, errors } = await open(views[0]!, "?own=3");
    try {
      const field = dialog.getByRole("searchbox");
      // the slot itself draws no box, its bar does
      const foot = async () => (await tab.locator('[data-k2-part="Dialog"] [data-slot="foot"] > .k2-bar').boundingBox())!.y;
      // without the focus the dialog looks as it did
      await row(dialog, "Jonas Weber").waitFor();
      expect(await offer(dialog).count()).toBe(0);
      await settled(tab);
      const before = await foot();
      await field.click();
      await offer(dialog).getByText("Gießplan").waitFor();
      expect(await choices(dialog)).toEqual(["Gießplan", "Mähroboter", "Wetterdienst", "New service account"]);
      expect(await row(dialog, "Jonas Weber").count()).toBe(0);
      await settled(tab);
      // an engine may round a height to a part of a pixel
      expect(Math.abs((await foot()) - before)).toBeLessThan(1);
      // Manage beside the field: the row says before the choice that the account gets Edit
      await dialog.getByRole("button", { name: /^as View/ }).click();
      await tab.getByRole("menuitemradio", { name: /^Manage/ }).click();
      await offer(dialog).getByText("+ as Edit").first().waitFor();
      // and a screen reader says it with the button
      const described = await offer(dialog)
        .getByRole("button", { name: /Gießplan/ })
        .evaluate((button) => document.getElementById(button.getAttribute("aria-describedby") ?? "")?.textContent);
      expect(described).toBe("+ as Edit");
      await offer(dialog)
        .getByRole("button", { name: /Gießplan/ })
        .click();
      const added = row(dialog.getByRole("region", { name: /^Service accounts/ }), "Gießplan");
      await added.getByText("New").waitFor();
      await added.getByText("Belongs to Mia Hoffmann", { exact: false }).waitFor();
      await added.getByText("You", { exact: true }).waitFor();
      expect(await levelsOf(tab, dialog, "Gießplan")).toEqual(["View", "Edit"]);
      // the account counts as listed, so it is not offered again; Escape brings the list back and keeps the dialog
      await field.click();
      await offer(dialog).getByText("Mähroboter").waitFor();
      expect(await offer(dialog).getByText("Gießplan").count()).toBe(0);
      await tab.keyboard.press("Escape");
      await added.waitFor();
      expect(await calls(tab)).toEqual([]);
      await dialog.getByRole("button", { name: "Save" }).click();
      await tab.waitForFunction(() => (window as unknown as { result?: boolean }).result === true);
      expect(await calls(tab)).toMatchObject([{ grant: { type: "service_account" }, permission: "write" }]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test("the keyboard alone reaches the field, an account and its choice", async () => {
    const { context, tab, dialog } = await open(views[0]!, "?own=3");
    try {
      // a row is opened by a button that its title names
      const focused = () =>
        tab.evaluate(() => {
          const title = document.getElementById(document.activeElement?.getAttribute("aria-labelledby") ?? "");
          return title?.textContent || document.activeElement?.getAttribute("type");
        });
      const tabTo = async (pattern: RegExp) => {
        for (let step = 0; step < 30; step += 1) {
          if (pattern.test((await focused()) ?? "")) return;
          await tab.keyboard.press("Tab");
        }
        throw new Error(`The keyboard never reaches ${pattern}`);
      };
      await tabTo(/^search$/);
      await offer(dialog).getByText("Mähroboter").waitFor();
      await tabTo(/Mähroboter/);
      await tab.keyboard.press("Enter");
      await row(dialog, "Mähroboter").getByText("New").waitFor();
      await tab.keyboard.press("Tab");
      expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
    } finally {
      await context.close();
    }
  });

  test("on a phone the same choice fits the sheet", async () => {
    const { context, tab, dialog } = await open(views[2]!, "?own=3&de");
    try {
      await dialog.getByRole("searchbox").tap();
      await offer(dialog, "Deine Dienstkonten").getByText("Gießplan").waitFor();
      await clean(tab);
      await offer(dialog, "Deine Dienstkonten")
        .getByRole("button", { name: /Gießplan/ })
        .tap();
      await row(dialog, "Gießplan").getByText("Gehört Mia Hoffmann", { exact: false }).waitFor();
      await clean(tab);
    } finally {
      await context.close();
    }
  });

  test("without an account the field says so, and accounts that do not fit are found by name", async () => {
    const none = await open(views[0]!, "?own=0");
    try {
      await none.dialog.getByRole("searchbox").click();
      await none.dialog.getByText("You have no service account that you could add here.").waitFor();
    } finally {
      await none.context.close();
    }
    const many = await open(views[0]!, "?own=12");
    try {
      await many.dialog.getByRole("searchbox").click();
      await offer(many.dialog).getByText("4 more: type a name.").waitFor();
      expect(await choices(many.dialog)).toHaveLength(9);
      await many.dialog.getByRole("searchbox").fill("Automat 9");
      const hit = row(many.dialog, "Automat 9");
      await hit.getByText("Your service account").waitFor();
      await hit.getByRole("button").click();
      await row(many.dialog.getByRole("region", { name: /^Service accounts/ }), "Automat 9")
        .getByText("New")
        .waitFor();
    } finally {
      await many.context.close();
    }
  });

  test("a slow directory shows that it loads, and one that fails can be asked again", async () => {
    const slow = await open(views[0]!, "?own=3&ownWaits");
    try {
      await slow.dialog.getByRole("searchbox").click();
      await offer(slow.dialog).waitFor();
      expect(await offer(slow.dialog).getByText("Gießplan").count()).toBe(0);
      await slow.tab.evaluate(() => (window as unknown as { answer: () => void }).answer());
      await offer(slow.dialog).getByText("Gießplan").waitFor();
    } finally {
      await slow.context.close();
    }
    const failing = await open(views[0]!, "?own=3&ownFails");
    try {
      await failing.dialog.getByRole("searchbox").click();
      await failing.dialog.getByText("Your service accounts could not be loaded.").waitFor();
      await failing.dialog.getByRole("button", { name: "Retry" }).click();
      await offer(failing.dialog).getByText("Gießplan").waitFor();
    } finally {
      await failing.context.close();
    }
  });

  test("after Retry the list stands there, and a press in the field still offers the own accounts", async () => {
    const { context, tab, dialog, errors } = await open(views[0]!, "?embedded&own=3&ownOnly&loadFailsOnce");
    try {
      await dialog.getByRole("tab", { name: "Access" }).click();
      await dialog.getByRole("button", { name: "Retry" }).click();
      await dialog.getByText("No service account yet.").waitFor();
      // the field has the focus, and the list is still there
      await tab.waitForFunction(() => document.activeElement?.matches('input[type="search"]'));
      await settled(tab);
      expect(await offer(dialog).count()).toBe(0);
      await dialog.getByRole("searchbox").click();
      await offer(dialog).getByText("Gießplan").waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test("a paused entry is added again, and a refused change stands at its row while the others are saved", async () => {
    const { context, tab, dialog } = await open(views[0]!, "?own=2&resting&refused");
    try {
      const mine = row(dialog, "Gießplan");
      await mine.getByText("Belongs to Mia Hoffmann · Paused: this entry gives no access now.", { exact: false }).waitFor();
      // only the owner can add an account again; everybody else who manages can change its level or remove it
      const other = row(dialog, "Nachtwache");
      await other.getByText("Belongs to Jonas Weber · Paused:", { exact: false }).waitFor();
      await mine.getByRole("button", { name: "Add again" }).waitFor();
      expect(await other.getByRole("button", { name: "Add again" }).count()).toBe(0);
      expect(await levelsOf(tab, dialog, "Nachtwache")).toEqual(["View", "Edit"]);
      // the account is offered under the field too, because its entry gives no access
      await dialog.getByRole("searchbox").click();
      await offer(dialog).getByText("Gießplan").waitFor();
      await offer(dialog)
        .getByRole("button", { name: /Mähroboter/ })
        .click();
      await mine.getByRole("button", { name: "Add again" }).click();
      await mine.getByText("Added again").waitFor();
      await levelButton(dialog, "Lea Schmitt").click();
      await tab.getByRole("menuitemradio", { name: /^Edit/ }).click();
      await dialog.getByRole("button", { name: "Save" }).click();

      const refused = row(dialog.getByRole("region", { name: /^Service accounts/ }), "Mähroboter");
      await refused.getByText("This service account is no longer available.").waitFor();
      expect(await mine.getByText("Paused", { exact: false }).count()).toBe(0);
      expect((await calls(tab)).length).toBe(2);
      expect(await result(tab)).toBeUndefined();
      await dialog.getByRole("button", { name: "Try again" }).click();
      await tab.waitForFunction(() => (window as unknown as { result?: boolean }).result === true);
      expect((await calls(tab)).length).toBe(3);
    } finally {
      await context.close();
    }
  });

  test("the search finds an account of the organization that has no kind, beside the person's own ones", async () => {
    const { context, dialog } = await open(views[0]!, "?own=3");
    try {
      await dialog.getByRole("searchbox").fill("nord");
      await row(dialog, "Nordtor").getByText("Service account", { exact: true }).waitFor();
    } finally {
      await context.close();
    }
  });

  test("accounts of objects stand with the others, all of them reachable, and only one that manages keeps Manage", async () => {
    const { context, tab, dialog } = await open(views[0]!, "?objects");
    try {
      const accounts = dialog.getByRole("region", { name: /^Service accounts/ });
      expect(await row(accounts, "Formular 10").count()).toBe(0);
      await accounts.getByRole("button", { name: /Show all/ }).click();
      await row(accounts, "Formular 10").getByText("Service account", { exact: true }).waitFor();
      expect(await accounts.locator('[data-k2-part="Row"]').count()).toBe(11);
      expect(await levelsOf(tab, dialog, "Formular 2")).toEqual(["View", "Edit"]);
      const manages = accounts.locator('[data-k2-part="Row"]').filter({ has: tab.getByText("Formular 1", { exact: true }) });
      await manages.getByRole("button", { name: /^Manage/ }).click();
      await tab.getByRole("menuitemradio", { name: /^Edit/ }).click();
      // a slip can be taken back until Save
      await manages.getByRole("button", { name: /^Edit/ }).click();
      await tab.getByRole("menuitemradio", { name: /^Manage/ }).click();
      expect(await dialog.getByRole("region", { name: "Unsaved changes" }).count()).toBe(0);
    } finally {
      await context.close();
    }
  });

  test("the editor in a settings dialog offers them too", async () => {
    const { context, tab, dialog } = await open(views[0]!, "?embedded&own=3");
    try {
      await dialog.getByRole("tab", { name: "Access" }).click();
      await dialog.getByRole("searchbox").click();
      await offer(dialog)
        .getByRole("button", { name: /Gießplan/ })
        .click();
      await row(dialog, "Gießplan").getByText("New").waitFor();
      // beside other entries an account keeps its owner and the menu with its level
      expect(await row(dialog, "Gießplan").innerText()).toContain("You");
      expect(await levelButton(dialog, "Gießplan").getAttribute("aria-haspopup")).toBe("menu");
      expect(await dialog.getByRole("button", { name: /^Remove / }).count()).toBe(0);
      await dialog.getByRole("button", { name: "Save", exact: true }).click();
      await dialog.getByRole("button", { name: "Close", exact: true }).last().waitFor();
      expect(await calls(tab)).toMatchObject([{ permission: "read" }]);
    } finally {
      await context.close();
    }
  });

  test("an editor for nothing but the person's own accounts offers no people, no groups, no General and no level", async () => {
    const { context, tab, dialog } = await open(views[0]!, "?embedded&own=3&ownOnly");
    try {
      await dialog.getByRole("tab", { name: "Access" }).click();
      await dialog.getByText("No service account yet.").waitFor();
      expect(await dialog.getByRole("region", { name: "General" }).count()).toBe(0);
      expect(await dialog.getByRole("button", { name: /^as / }).count()).toBe(0);
      const field = dialog.getByRole("searchbox", { name: "Add one of your service accounts" });
      await field.fill("nord");
      await dialog.getByText("You have no service account called “nord”.").waitFor();
      await field.fill("jonas");
      await dialog.getByText("You have no service account called “jonas”.").waitFor();
      await field.fill("wetter");
      await row(dialog, "Wetterdienst").getByRole("button").click();
      await row(dialog, "Wetterdienst").getByText("New").waitFor();
      await dialog.getByRole("button", { name: "Save", exact: true }).click();
      await dialog.getByRole("button", { name: "Close", exact: true }).last().waitFor();
      expect(await calls(tab)).toMatchObject([{ grant: { type: "service_account" }, permission: "read" }]);
    } finally {
      await context.close();
    }
  });

  test("an own account at the one level is added and removed with a button, also by keyboard", async () => {
    const { context, tab, dialog, errors } = await open(views[0]!, "?embedded&own=3&ownOnly&lastUsed");
    try {
      await dialog.getByRole("tab", { name: "Access" }).click();
      await dialog.getByRole("searchbox").click();
      const offered = offer(dialog).getByRole("button", { name: "Gießplan" });
      await offered.waitFor();
      expect(await row(offer(dialog), "Gießplan").innerText()).toContain("Add");
      await offered.press("Enter");
      const added = row(dialog, "Gießplan");
      const remove = added.getByRole("button", { name: "Remove Gießplan", exact: true });
      await remove.waitFor();
      expect(await added.getByRole("button").count()).toBe(1);
      await dialog.getByRole("button", { name: "Save", exact: true }).click();
      // once it is in the list, the app says what it knows of the account, and nobody is told whose it is
      await added.getByText("Never used").waitFor();
      expect(await added.innerText()).not.toContain("Belongs to");

      const focused = () => tab.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent);
      await remove.press("Enter");
      await added.getByText("Will be removed").waitFor();
      expect(await focused()).toBe("Undo");
      await tab.keyboard.press("Enter");
      await added.getByText("Will be removed").waitFor({ state: "detached" });
      expect(await focused()).toBe("Remove Gießplan");
      expect(await calls(tab)).toMatchObject([{ grant: { type: "service_account" }, permission: "read" }]);

      // a row that was not saved goes with its button: the focus goes to the next row, or to the field, and opens nothing
      const addAndRemove = async () => {
        await dialog.getByRole("searchbox").click();
        await offer(dialog).getByRole("button", { name: "Mähroboter" }).press("Enter");
        await row(dialog, "Mähroboter").getByRole("button", { name: "Remove Mähroboter", exact: true }).press("Enter");
        await row(dialog, "Mähroboter").waitFor({ state: "detached" });
      };
      await addAndRemove();
      expect(await focused()).toBe("Remove Gießplan");
      await remove.press("Enter");
      await addAndRemove();
      expect(await focused()).toBe("Undo");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });
});

describe("a new service account from the access dialog", () => {
  const title = "New service account";
  const question = (tab: Page) => tab.getByRole("alertdialog");
  const change = async (tab: Page, dialog: Locator) => {
    await levelButton(dialog, "Lea Schmitt").click();
    await tab.getByRole("menuitemradio", { name: /^Edit/ }).click();
  };
  /** Opens the form in the window of the editor. */
  const start = async (tab: Page, dialog: Locator, name = title) => {
    await dialog.getByRole("searchbox").click();
    await dialog.getByRole("button", { name }).click();
    await tab.getByRole("textbox", { name: "Name", exact: true }).waitFor();
  };
  const name = (tab: Page) => tab.getByRole("textbox", { name: "Name", exact: true });
  const create = (tab: Page) => tab.getByRole("button", { name: "Create", exact: true });
  const accounts = (tab: Page) => tab.getByRole("region", { name: /^Service accounts/ });
  const askedToDiscard = async (tab: Page, answer: string) => {
    await question(tab).getByRole("button", { name: answer }).click();
    await question(tab).waitFor({ state: "detached" });
  };

  test("with a chosen robot and a key: one window, the key stays until it is copied, and only Save gives access", async () => {
    const { context, tab, dialog, errors } = await open(views[0]!, "?own=1");
    try {
      const most = await watchWindows(tab);
      await change(tab, dialog);
      await start(tab, dialog);
      expect(await tab.getByRole("radio").filter({ visible: true }).count()).toBe(0);
      await name(tab).fill("Lagerwaage");

      // the robot: Escape leads back to the form, Save takes the choice along
      await tab.getByRole("button", { name: "Change robot" }).click();
      await tab.getByRole("dialog", { name: "Change profile picture" }).getByRole("button", { name: "Random" }).click();
      await tab.keyboard.press("Escape");
      await askedToDiscard(tab, "Keep editing");
      await tab.getByRole("button", { name: "Save", exact: true }).click();
      await create(tab).waitFor();
      expect(await name(tab).inputValue()).toBe("Lagerwaage");
      // Escape and Close ask before they drop what somebody entered
      await tab.keyboard.press("Escape");
      await askedToDiscard(tab, "Back");
      await tab.getByRole("button", { name: "Close", exact: true }).click();
      await askedToDiscard(tab, "Back");

      await create(tab).click();
      await tab.getByText("cld_invented-key-for-the-test").waitFor();
      await tab.getByText("The list has it with “View”. Only “Save” gives it access.").waitFor();
      for (const leave of [() => tab.keyboard.press("Escape"), () => tab.getByRole("button", { name: "Done" }).click()]) {
        await leave();
        await askedToDiscard(tab, "Back to the key");
      }
      await tab.evaluate(() =>
        Object.defineProperty(navigator, "clipboard", { value: { writeText: () => Promise.resolve() }, configurable: true }),
      );
      await tab.getByRole("button", { name: "Copy" }).click();
      await tab.getByRole("button", { name: "Done" }).click();

      // back in the list, with the change from before and no access yet
      await row(accounts(tab), "Lagerwaage").getByText("New").waitFor();
      expect(await levelButton(dialog, "Lea Schmitt").innerText()).toContain("Edit");
      expect(await calls(tab)).toEqual([{ create: "Lagerwaage", access: "own", withKey: true, picture: "robot" }]);
      await dialog.getByRole("button", { name: "Save" }).click();
      await tab.waitForFunction(() => (window as unknown as { result?: boolean }).result === true);
      expect((await calls(tab)).slice(1)).toContainEqual(
        expect.objectContaining({
          grant: { type: "service_account", serviceAccountId: "20000000-0000-4000-8000-000000000800" },
          permission: "read",
        }),
      );
      expect(await most()).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test("open changes are protected in every step of the form, by one question alone", async () => {
    const { context, tab, dialog } = await open(views[0]!, "?own=1");
    try {
      /** How many parts of the page would ask before a page swap: each would bring a question of its own. */
      const questions = () =>
        tab.evaluate(() => {
          type Checks = { checks: Set<{ input?: { dirty: () => boolean } }> };
          const state = Reflect.get(window, Symbol.for("@k2b/ssr/nav-veto")) as Checks | undefined;
          return [...(state?.checks ?? [])].filter(({ input }) => input?.dirty()).length;
        });
      /** Whether the browser asks before a reload, a closed tab or a way back to another document. */
      const unloadAsks = () => tab.evaluate(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
      const expectOneQuestion = async () => expect([await questions(), await unloadAsks()]).toEqual([1, true]);

      // a form with nothing in it, and nothing open behind it
      await start(tab, dialog);
      expect([await questions(), await unloadAsks()]).toEqual([0, false]);
      await tab.keyboard.press("Escape");
      await change(tab, dialog);
      await expectOneQuestion();

      await start(tab, dialog);
      await expectOneQuestion();
      await tab.getByRole("button", { name: "Change robot" }).click();
      await tab.getByRole("button", { name: "Random" }).waitFor();
      await expectOneQuestion();
      await tab.getByRole("button", { name: "Random" }).click();
      await expectOneQuestion();
      await tab.getByRole("button", { name: "Save", exact: true }).click();
      await name(tab).fill("Lagerwaage");
      await expectOneQuestion();
      await create(tab).click();
      await tab.getByText("cld_invented-key-for-the-test").waitFor();
      await expectOneQuestion();
      await tab.evaluate(() =>
        Object.defineProperty(navigator, "clipboard", { value: { writeText: () => Promise.resolve() }, configurable: true }),
      );
      await tab.getByRole("button", { name: "Copy" }).click();
      // the form has nothing to lose any more: the question is about the list, and names the account without access
      await expectOneQuestion();
      await tab.evaluate(() => {
        type Checks = { checks: Set<{ input?: { dirty: () => boolean; confirm: (url: URL) => unknown } }> };
        const state = Reflect.get(window, Symbol.for("@k2b/ssr/nav-veto")) as Checks;
        for (const { input } of state.checks) if (input?.dirty()) void input.confirm(new URL(location.href));
      });
      await question(tab)
        .getByText("2 changes are not saved yet. “Lagerwaage” is one of your service accounts now, but it has no access here.")
        .waitFor();
      await askedToDiscard(tab, "Keep editing");
      await tab.getByRole("button", { name: "Done" }).click();
      await row(accounts(tab), "Lagerwaage").waitFor();
      await expectOneQuestion();
    } finally {
      await context.close();
    }
  });

  test("the focus goes to the new account, also when its name is a part of somebody else's", async () => {
    const { context, tab, dialog } = await open(views[0]!, "?own=0");
    try {
      await start(tab, dialog);
      await name(tab).fill("Lea");
      await tab.getByRole("checkbox", { name: /Create an API key/ }).click();
      await create(tab).click();
      await tab.getByText("Without an API key the program cannot sign in.", { exact: false }).waitFor();
      await tab.getByRole("button", { name: "Done" }).click();
      const added = accounts(tab)
        .locator('[data-k2-part="Row"]')
        .filter({ has: tab.getByText("Lea", { exact: true }) });
      await added.waitFor();
      await settled(tab);
      expect(await added.evaluate((element) => element.contains(document.activeElement))).toBe(true);
    } finally {
      await context.close();
    }
  });

  test("on a phone and without a key; whoever leaves without Save reads that the account has no access", async () => {
    const { context, tab, dialog } = await open(views[2]!, "?own=0");
    try {
      const most = await watchWindows(tab);
      await start(tab, dialog);
      await tab.getByRole("button", { name: "Change robot" }).click();
      await tab.getByRole("button", { name: "Random" }).waitFor();
      await settled(tab);
      expect(await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
      await tab.getByRole("button", { name: "Cancel", exact: true }).click();
      await name(tab).fill("Lagerwaage");
      await tab.getByRole("checkbox", { name: /Create an API key/ }).click();
      await clean(tab);
      await create(tab).click();
      await tab.getByText("Without an API key the program cannot sign in.", { exact: false }).waitFor();
      await tab.getByRole("button", { name: "Done" }).click();
      await row(accounts(tab), "Lagerwaage").waitFor();

      // taken out of the list again: the dialog says what is left
      await levelButton(dialog, "Lagerwaage").click();
      await tab.getByRole("menuitem", { name: /^Remove/ }).click();
      await dialog.getByText("“Lagerwaage” is one of your service accounts now, but it has no access here.", { exact: false }).waitFor();
      await dialog.getByRole("searchbox").click();
      await dialog
        .getByRole("region", { name: "Your service accounts" })
        .getByRole("button", { name: /Lagerwaage/ })
        .click();
      await tab.keyboard.press("Escape");
      await question(tab)
        .getByText("“Lagerwaage” is one of your service accounts now, but it has no access here.", { exact: false })
        .waitFor();
      await question(tab)
        .getByRole("button", { name: /^Discard/ })
        .click();
      await tab.waitForFunction(() => (window as unknown as { result?: boolean }).result === false);
      expect(await calls(tab)).toEqual([{ create: "Lagerwaage", access: "own", withKey: false, picture: "robot" }]);
      expect(await most()).toBe(1);
    } finally {
      await context.close();
    }
  });

  test("a sign-in that is too old opens beside the page, and everything that waits stays", async () => {
    const { context, tab, dialog } = await open(views[0]!, "?own=1&signIn");
    try {
      await change(tab, dialog);
      await start(tab, dialog);
      await name(tab).fill("Lagerwaage");
      await tab.evaluate(() => {
        const opened: string[] = [];
        Reflect.set(window, "opened", opened);
        window.open = (url) => {
          opened.push(String(url));
          return window;
        };
      });
      await create(tab).click();
      await question(tab).getByText("It opens in a new tab.", { exact: false }).waitFor();
      await question(tab).getByRole("button", { name: "Sign in again" }).click();
      await tab.getByText("Then come back and press “Create” again.", { exact: false }).waitFor();
      expect(await tab.evaluate(() => Reflect.get(window, "opened"))).toEqual([
        expect.stringMatching(/^\/auth\/login\?redirectTo=.*reauthenticate%3D1/),
      ]);
      await tab.evaluate(() => Reflect.get(window, "signedIn")());
      await create(tab).click();
      await tab.getByText("cld_invented-key-for-the-test").waitFor();
      await tab.keyboard.press("Escape");
      await question(tab).getByRole("button", { name: "Close without the key" }).click();
      await row(accounts(tab), "Lagerwaage").getByText("New").waitFor();
      expect(await dialog.getByRole("region", { name: "Unsaved changes" }).innerText()).toContain("2");
    } finally {
      await context.close();
    }
  });

  test("in a settings dialog the form is a page of the same window, and a discard says what is left", async () => {
    const { context, tab, dialog } = await open(views[0]!, "?embedded&own=1");
    try {
      const most = await watchWindows(tab);
      await dialog.getByRole("tab", { name: "Access" }).click();
      await change(tab, dialog);
      await start(tab, dialog);
      await name(tab).fill("Lagerwaage");
      await tab.getByRole("button", { name: "Change robot" }).click();
      await tab.getByRole("button", { name: "Random" }).waitFor();
      await tab.keyboard.press("Escape");
      expect(await name(tab).inputValue()).toBe("Lagerwaage");
      // Escape asks, and a second one only takes the question back
      await tab.keyboard.press("Escape");
      await question(tab).waitFor();
      await tab.keyboard.press("Escape");
      await question(tab).waitFor({ state: "detached" });
      expect(await name(tab).inputValue()).toBe("Lagerwaage");
      await tab.getByRole("checkbox", { name: /Create an API key/ }).click();
      await create(tab).click();
      await tab.getByText("Without an API key the program cannot sign in.", { exact: false }).waitFor();
      await tab.getByRole("button", { name: "Done" }).click();
      await row(accounts(tab), "Lagerwaage").getByText("New").waitFor();
      expect(await levelButton(dialog, "Lea Schmitt").innerText()).toContain("Edit");
      await dialog.getByRole("button", { name: "Discard", exact: true }).click();
      await dialog.getByText("“Lagerwaage” is one of your service accounts now, but it has no access here.", { exact: false }).waitFor();
      expect(await calls(tab)).toEqual([{ create: "Lagerwaage", access: "own", withKey: false, picture: "robot" }]);
      expect(await most()).toBe(1);
    } finally {
      await context.close();
    }
  });
});
