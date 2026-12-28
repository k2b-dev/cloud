import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describeV2Page, measureV2Layout } from "@k2b/ui/v2/testing";
import tailwind from "bun-plugin-tailwind";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../ui/test/browser";

// The permission editor on v2: a level change applies at once, a removal asks first, the last manager keeps Manage, a
// failed change says so in its row and tries again, a group shows its members. Invented people only.
const ui = resolve(import.meta.dir, "../../../ui");
const origin = "https://cloud.example.test";
const shots = process.env.CLOUD_PERMISSIONS_V2_SHOTS;
// The several-people picker takes 3.6 s in WebKit on a busy runner and once passed the default of 5 s.
setDefaultTimeout(20_000);

const buildHarness = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "PermissionEditorV2.browser-harness.tsx")],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-permissions-v2-test",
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
  if (!build.success) throw new AggregateError(build.logs, "Permissions v2 harness build failed");
  return build.outputs[0]!.text();
};

let browser: Browser;
let css: string;
let harness: string;
let icons: { css: string; font: string };
beforeAll(async () => {
  harness = await buildHarness();
  const iconCssUrl = import.meta.resolve("@k2b/ui/icons/tabler.css");
  const iconCss = await Bun.file(fileURLToPath(iconCssUrl)).text();
  const fontAsset = iconCss.match(/url\((\.\/[^)"']+\.woff2(?:[?#][^)"']*)?)\)/)?.[1];
  if (!fontAsset) throw new Error("@k2b/ui Tabler preset does not reference a WOFF2 asset");
  icons = { css: iconCss.replace(fontAsset, "/tabler-icons.woff2"), font: fileURLToPath(new URL(fontAsset, iconCssUrl)) };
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
    colorScheme: "light",
  });
  const tab = await context.newPage();
  tab.setDefaultTimeout(10_000);
  const errors = pageErrors(tab);
  await tab.route(`${origin}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/settings")
      return route.fulfill({
        contentType: "text/html; charset=utf-8",
        body:
          '<!doctype html><html lang="en" class="light"><head><meta charset="utf-8">' +
          `<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="${origin}/tabler-icons.css">` +
          `<style>${css}</style><style>html,body{height:100%;margin:0}#root{position:fixed;inset:0;display:flex}</style></head>` +
          '<body class="k2b-ui k2-ui"><div id="root"></div><script src="/harness.js"></script></body></html>',
      });
    if (url.pathname === "/harness.js") return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: harness });
    if (url.pathname === "/tabler-icons.css") return route.fulfill({ contentType: "text/css", body: icons.css });
    if (url.pathname === "/tabler-icons.woff2") return route.fulfill({ path: icons.font });
    return route.fulfill({ status: 404, json: { message: "Not found" } });
  });
  await tab.goto(`${origin}/settings${query}`);
  await tab.evaluate(() => document.fonts.ready);
  await tab.locator('[data-k2-part="Row"]').first().waitFor();
  await settled(tab);
  return { context, tab, errors };
};
const calls = (tab: Page) => tab.evaluate(() => (window as unknown as { calls: unknown[] }).calls);
const row = (tab: Page, name: string) => tab.locator('[data-k2-part="Row"]').filter({ hasText: name }).first();
const clean = async (tab: Page) => {
  await tab.mouse.move(0, 0);
  const outline = await describeV2Page(tab, "#root");
  expect(outline.includes("Problems (") ? outline : "").toBe("");
  const layout = await measureV2Layout(tab, { root: "[data-k2-workspace]" });
  expect(layout.problems).toEqual([]);
  expect(await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
};

describe("the permission editor on v2", () => {
  for (const view of views)
    test(`${view.name} px: every entry with its face, kind and level, clean`, async () => {
      const { context, tab, errors } = await open(view);
      try {
        for (const name of ["Mia Hoffmann", "Jonas Weber", "Logistik", "Lagerbot"]) await row(tab, name).waitFor();
        expect(await tab.locator('[data-k2-part="Mark"]').count()).toBeGreaterThanOrEqual(2);
        await clean(tab);
        if (shots) await tab.screenshot({ path: join(shots, `01-permissions-v2-${view.name}.png`) });
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });

  test("adding: pick one in the search, choose its level, Add grants it", async () => {
    const { context, tab, errors } = await open(views[0]!);
    try {
      const editor = tab.getByRole("region", { name: "Who has access" });
      await editor.getByRole("button", { name: /Add user or group/ }).click();
      const panel = tab.getByRole("dialog", { name: /Add user or group/ });
      await panel.getByRole("searchbox").fill("noah");
      // each match with its face: a person's avatar
      const noah = panel.getByRole("option", { name: /Noah Becker/ });
      await noah.waitFor();
      expect(await noah.locator('[data-k2-part="Avatar"]').count()).toBe(1);
      await noah.click();
      // a single pick closes the search; the field shows it, removable by its name
      await panel.waitFor({ state: "hidden" });
      await editor.getByRole("button", { name: "Remove Noah Becker" }).waitFor();
      await editor.getByRole("button", { name: "Add", exact: true }).click();
      await tab.waitForFunction(() => (window as unknown as { calls: { grant?: unknown }[] }).calls.some((call) => call.grant));
      expect(((await calls(tab)) as { grant?: unknown; permission?: string }[]).find((call) => call.grant)).toEqual({
        grant: { type: "user", userId: "10000000-0000-4000-8000-000000000021" },
        permission: "read",
      });
      await row(tab, "Noah Becker").waitFor();
      // the focus goes back to where the next one is added, never to the page (review of #4415)
      await tab.waitForFunction(
        () => document.activeElement?.tagName === "BUTTON" && document.activeElement.textContent?.includes("Add user or group") === true,
        undefined,
        { timeout: 1500 },
      );
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test("a failed add says so above the list and tries again", async () => {
    const { context, tab } = await open(views[0]!, "?failgrant");
    try {
      const editor = tab.getByRole("region", { name: "Who has access" });
      await editor.getByRole("button", { name: /Add user or group/ }).click();
      const panel = tab.getByRole("dialog", { name: /Add user or group/ });
      await panel.getByRole("searchbox").fill("noah");
      await panel.getByRole("option", { name: /Noah Becker/ }).click();
      await panel.waitFor({ state: "hidden" });
      await editor.getByRole("button", { name: "Add", exact: true }).click();
      await editor.getByText("The access could not be granted.").waitFor();
      expect(await calls(tab)).toEqual([]);
      await editor.getByRole("button", { name: "Try again" }).click();
      await row(tab, "Noah Becker").waitFor();
      expect(await calls(tab)).toEqual([{ grant: { type: "user", userId: "10000000-0000-4000-8000-000000000021" }, permission: "read" }]);
    } finally {
      await context.close();
    }
  });

  // review of #4415: a value the caller set after mount (a restored draft) was lost on the next pick
  test("a picker keeps a value set after it mounted when the next one is picked", async () => {
    const { context, tab } = await open(views[0]!, "?late");
    try {
      const chat = tab.getByRole("region", { name: "New chat" });
      await chat.getByRole("button", { name: "Remove Ada Draft" }).waitFor();
      await chat.getByRole("button", { name: /Add/ }).click();
      const panel = tab.getByRole("dialog", { name: "People" });
      await panel.getByRole("searchbox").fill("noah");
      await panel.getByRole("option", { name: /Noah Becker/ }).click();
      await tab.waitForFunction(() => (window as unknown as { picked: string[] }).picked.length === 2, undefined, { timeout: 1500 });
      expect(await tab.evaluate(() => (window as unknown as { picked: string[] }).picked)).toEqual(["Ada Draft", "Noah Becker"]);
    } finally {
      await context.close();
    }
  });

  for (const view of [views[0]!, views[2]!])
    test(`${view.name} px: a picker of several holds chips, offers service accounts, and works from the keyboard`, async () => {
      const { context, tab, errors } = await open(view);
      try {
        const chat = tab.getByRole("region", { name: "New chat" });
        const add = chat.getByRole("button", { name: /Add/ });
        await add.focus();
        await tab.keyboard.press("Enter");
        const panel = tab.getByRole("dialog", { name: "People" });
        await panel.waitFor();
        // on the phone the search is a sheet from the bottom
        expect(await panel.getAttribute("data-presentation")).toBe(view.width < 1024 ? "sheet" : "popover");
        const search = panel.getByRole("searchbox");
        await search.fill("ne");
        // service accounts by default, with their face
        await panel.getByRole("option", { name: /Inventurbot/ }).waitFor();
        // the keyboard: down into the list, Space picks, the next one too
        await search.press("ArrowDown");
        await tab.keyboard.press("Space");
        await tab.keyboard.press("ArrowDown");
        await tab.keyboard.press("Space");
        await tab.waitForFunction(() => (window as unknown as { picked: string[] }).picked.length === 2);
        await tab.keyboard.press("Escape");
        await panel.waitFor({ state: "hidden" });
        const picked = await tab.evaluate(() => (window as unknown as { picked: string[] }).picked);
        // a chip per pick, each removable by its name
        for (const name of picked) await chat.getByRole("button", { name: `Remove ${name}` }).waitFor();
        await chat.getByRole("button", { name: `Remove ${picked[0]}` }).click();
        await tab.waitForFunction(() => (window as unknown as { picked: string[] }).picked.length === 1);
        await clean(tab);
        if (shots) await tab.screenshot({ path: join(shots, `09-principal-picker-${view.name}.png`) });
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });

  for (const view of [views[0]!, views[2]!])
    for (const only of ["", "group"])
      test(`${view.name} px${only && ", groups alone"}: a picker of one line never forgets whom it showed`, async () => {
        const { context, tab, errors } = await open(view, `?line=${only}`);
        try {
          const field = tab.getByRole("combobox", { name: "People" });
          const option = (name: string) => tab.getByRole("option", { name, exact: true });
          const holds = async () => ((await field.getAttribute("placeholder")) ?? "").split(", ");
          const spoken: string[] = [];
          // every line that is read out, in its order
          await tab.evaluate(() => {
            const heard: string[] = [];
            Object.assign(window, { heard });
            new MutationObserver((changes) => {
              for (const change of changes)
                for (const node of change.addedNodes)
                  if (node instanceof HTMLElement && node.matches("[data-k2-update]")) heard.push(node.textContent ?? "");
            }).observe(document.body, { childList: true, subtree: true });
          });
          const heard = () => tab.evaluate(() => (window as unknown as { heard: string[] }).heard);
          /** Presses the row and hears what became of it; the row keeps its name and its face. */
          const press = async (name: string, taken: boolean) => {
            await option(name).click();
            spoken.push(`${name} ${taken ? "added" : "removed"}`);
            await tab.waitForFunction((count) => (window as unknown as { heard: string[] }).heard.length >= count, spoken.length);
            expect((await heard()).at(-1)).toBe(spoken.at(-1)!);
            expect((await holds()).includes(name)).toBe(taken);
            expect(await option(name).getAttribute("aria-selected")).toBe(String(taken));
            return option(name)
              .locator(".k2-av, [data-k2-part='Mark']")
              .first()
              .evaluate((face) => face.outerHTML);
          };
          const start = async () => {
            await field.click();
            await option("First Group").waitFor();
          };
          await tab.locator("[data-search-select] input[id^=ui-sdk]").waitFor();
          const kinds = only ? ["Group"] : ["Person", "Group", "Robot"];
          await start();
          for (const origin of ["First", "Found", "Filled"])
            for (const kind of kinds) {
              const name = `${origin} ${kind}`;
              if (origin === "Found") {
                await field.fill(name);
                await option(name).waitFor();
                await option("First Group").waitFor({ state: "detached" });
              }
              if (origin !== "Filled") await press(name, true);
              await option("First Group").waitFor();
              // half a second long a press in the place of the row just taken still means that one
              if (origin === "Found") await tab.waitForTimeout(550);
              const face = await press(name, false);
              expect(await press(name, true)).toBe(face);
              // and the same once the list was closed in between
              await tab.keyboard.press("Escape");
              await tab.getByRole("listbox").waitFor({ state: "detached" });
              await start();
              expect(await press(name, false)).toBe(face);
              expect(await press(name, true)).toBe(face);
            }
          expect(await heard()).toEqual(spoken);
          // what the page got is what the field shows: each once, by its own id
          const expected = ["First", "Found", "Filled"].flatMap((origin) => kinds.map((kind) => `${origin} ${kind}`));
          expect((await holds()).toSorted()).toEqual(expected.toSorted());
          const page = await tab.evaluate(() => {
            const { picked, principals } = window as unknown as { picked: string[]; principals: Record<string, string>[] };
            return principals.map((principal, index) => {
              const id = principal.userId ?? principal.groupId ?? principal.serviceAccountId ?? "";
              return `${picked[index]} ${principal.type} ${Number(id.slice(-4))}`;
            });
          });
          const types = { Person: ["user", 9100], Group: ["group", 9200], Robot: ["service_account", 9300] } as const;
          const ids = ["First", "Found", "Filled"].flatMap((origin, at) =>
            (["Person", "Group", "Robot"] as const)
              .filter((kind) => kinds.includes(kind))
              .map((kind) => `${origin} ${kind} ${types[kind][0]} ${types[kind][1] + at}`),
          );
          expect(page.toSorted()).toEqual(ids.toSorted());
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }, 60_000);

  test("a level change applies at once and says it saved", async () => {
    const { context, tab } = await open(views[0]!);
    try {
      await row(tab, "Jonas Weber").getByRole("button", { name: "Edit", exact: true }).click();
      await tab.getByRole("menuitemradio", { name: /View/ }).click();
      await row(tab, "Jonas Weber").getByText("Saved").waitFor();
      expect(await calls(tab)).toEqual([{ update: "00000000-0000-4000-8000-000000000002", permission: "read" }]);
    } finally {
      await context.close();
    }
  });

  test("removing asks first, then the row leaves", async () => {
    const { context, tab } = await open(views[0]!);
    try {
      await row(tab, "Lagerbot")
        .getByRole("button", { name: /Remove Lagerbot/ })
        .click();
      await tab
        .getByRole("alertdialog")
        .getByRole("button", { name: /Remove/ })
        .click();
      await tab.waitForFunction(() => (window as unknown as { calls: unknown[] }).calls.length > 0);
      await tab.locator('[data-k2-part="Row"]').filter({ hasText: "Lagerbot" }).waitFor({ state: "detached" });
      expect(await calls(tab)).toEqual([{ revoke: "00000000-0000-4000-8000-000000000004" }]);
    } finally {
      await context.close();
    }
  });

  test("removing the last row moves the focus to the Remove of the row before it", async () => {
    const { context, tab } = await open(views[0]!);
    try {
      const last = tab.locator('[data-k2-part="Row"]').last();
      const name = (await last.getByRole("button", { name: /^Remove / }).getAttribute("aria-label")) ?? "";
      await last.getByRole("button", { name: /^Remove / }).click();
      await tab
        .getByRole("alertdialog")
        .getByRole("button", { name: /Remove/ })
        .click();
      await tab.getByRole("button", { name, exact: true }).waitFor({ state: "detached" });
      await settled(tab);
      expect(await tab.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Remove Lagerbot");
    } finally {
      await context.close();
    }
  });

  test("removing a row in the middle moves the focus to the Remove of the row after it", async () => {
    const { context, tab } = await open(views[0]!);
    try {
      await row(tab, "Jonas Weber")
        .getByRole("button", { name: /Remove Jonas Weber/ })
        .click();
      await tab
        .getByRole("alertdialog")
        .getByRole("button", { name: /Remove/ })
        .click();
      await tab.getByRole("button", { name: "Remove Jonas Weber", exact: true }).waitFor({ state: "detached" });
      await settled(tab);
      expect(await tab.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Remove Logistik");
    } finally {
      await context.close();
    }
  });

  test("the last manager keeps Manage and cannot be removed", async () => {
    const { context, tab } = await open(views[0]!);
    try {
      const mia = row(tab, "Mia Hoffmann");
      expect(
        await mia
          .getByRole("button", { name: /only|last|Manage/i })
          .last()
          .isDisabled(),
      ).toBe(true);
      await mia.getByRole("button", { name: "Manage", exact: true }).click();
      expect(await tab.getByRole("menuitemradio", { name: /View/ }).isDisabled()).toBe(true);
    } finally {
      await context.close();
    }
  });

  test("a failed change says so in its row and tries again", async () => {
    const { context, tab } = await open(views[0]!, "?fail");
    try {
      await row(tab, "Jonas Weber").getByRole("button", { name: "Edit", exact: true }).click();
      await tab.getByRole("menuitemradio", { name: /View/ }).click();
      await row(tab, "Jonas Weber").getByText("The change could not be saved.").waitFor();
      await row(tab, "Jonas Weber").getByRole("button", { name: "Try again" }).click();
      await row(tab, "Jonas Weber").getByText("Saved").waitFor();
    } finally {
      await context.close();
    }
  });

  // review of #4222: a check before the change that throws (`beforeChange`, before the row saves) said nothing in v2
  test("a check that fails before the change says so in its row and tries again", async () => {
    const { context, tab } = await open(views[0]!, "?guard");
    try {
      await row(tab, "Jonas Weber").getByRole("button", { name: "Edit", exact: true }).click();
      await tab.getByRole("menuitemradio", { name: /View/ }).click();
      await row(tab, "Jonas Weber").getByText("The policy could not be checked.").waitFor();
      await row(tab, "Jonas Weber").getByRole("button", { name: "Try again" }).click();
      await row(tab, "Jonas Weber").getByText("Saved").waitFor();
      expect(await calls(tab)).toEqual([{ update: "00000000-0000-4000-8000-000000000002", permission: "read" }]);
    } finally {
      await context.close();
    }
  });

  test("a failed removal says so in its row, keeps the row and tries again", async () => {
    const { context, tab } = await open(views[0]!, "?failrevoke");
    try {
      await row(tab, "Lagerbot")
        .getByRole("button", { name: /Remove Lagerbot/ })
        .click();
      await tab
        .getByRole("alertdialog")
        .getByRole("button", { name: /Remove/ })
        .click();
      await row(tab, "Lagerbot").getByText("The access could not be removed.").waitFor();
      expect(await calls(tab)).toEqual([]);
      await row(tab, "Lagerbot").getByRole("button", { name: "Try again" }).click();
      await tab
        .getByRole("alertdialog")
        .getByRole("button", { name: /Remove/ })
        .click();
      await tab.locator('[data-k2-part="Row"]').filter({ hasText: "Lagerbot" }).waitFor({ state: "detached" });
      expect(await calls(tab)).toEqual([{ revoke: "00000000-0000-4000-8000-000000000004" }]);
    } finally {
      await context.close();
    }
  });

  test("a group shows who receives access through it", async () => {
    const { context, tab } = await open(views[2]!);
    try {
      await row(tab, "Logistik")
        .getByRole("button", { name: /Members/ })
        .click();
      await tab.getByText("Noah Becker").waitFor();
      await tab.getByText("Lea Schmitt").waitFor();
    } finally {
      await context.close();
    }
  });

  // Five pages, each after a scroll: 3.7 to 7 s in WebKit on the test VM (2026-12-09), so the test has its own bound.
  for (const view of [views[0]!, views[2]!])
    test(`${view.name} px: a large group draws only the members in view and loads on at the end, a failed page tries again`, async () => {
      const { context, tab, errors } = await open(view, "?members=95");
      const pages = () => tab.evaluate(() => (window as unknown as { memberPages: number[] }).memberPages);
      const members = tab.locator('.k2-pop [data-k2-part="Row"]');
      const toEnd = () =>
        tab.locator(".k2-pop").evaluate((pop) => {
          pop.scrollTop = pop.scrollHeight;
        });
      try {
        await row(tab, "Logistik")
          .getByRole("button", { name: /Members/ })
          .click();
        await members.filter({ hasText: "Mitglied 1" }).first().waitFor();
        await tab.getByText("95 accounts receive access through this group right now.").waitFor();
        await settled(tab);
        // the popover ends inside the window, so the end of its list can come into view (it ran 290 px below at 1440)
        expect(await tab.locator(".k2-pop").evaluate((pop) => pop.getBoundingClientRect().bottom <= window.innerHeight)).toBe(true);
        // each page once, in order; a tall popover may ask for the second before its end comes into view
        const opened = await pages();
        expect(opened).toEqual(opened.map((_, index) => index + 1));
        // only the rows in view and a few around them, never every member loaded
        const firstDrawn = await members.count();
        expect(firstDrawn).toBeGreaterThan(3);
        expect(firstDrawn).toBeLessThan(opened.length * 20);
        if (shots) await tab.screenshot({ path: join(shots, `permissions-members-light-${view.name}.png`) });
        // the next page fails: the end of the list says so with its own retry, the members above stay
        await tab.evaluate(() => {
          (window as unknown as { membersFail: boolean }).membersFail = true;
        });
        await toEnd();
        const retry = tab.locator(".k2-pop .k2-virtual-end").getByRole("button");
        await retry.waitFor();
        const failed = opened.length + 1;
        expect(await pages()).toEqual([...opened, failed]);
        expect(await members.getByText(`Mitglied ${opened.length * 20}`, { exact: true }).count()).toBe(1);
        if (shots) await tab.screenshot({ path: join(shots, `permissions-members-failed-light-${view.name}.png`) });
        await retry.click();
        // scrolling on loads page after page until the last member stands at the end
        for (let step = 0; step < 20; step += 1) {
          if ((await members.getByText("Mitglied 95", { exact: true }).count()) > 0) break;
          await toEnd();
          await settled(tab);
        }
        await members.getByText("Mitglied 95", { exact: true }).waitFor();
        // every page once, the failed one twice
        expect([...(await pages())].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, failed].sort((a, b) => a - b));
        expect(await tab.locator(".k2-pop .k2-virtual-end").count()).toBe(0);
        expect(await members.count()).toBeLessThan(60);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 30_000);

  test("read-only shows levels in words, without controls", async () => {
    const { context, tab } = await open(views[0]!, "?readonly");
    try {
      expect(await tab.getByRole("button", { name: /^(View|Edit|Manage)$/ }).count()).toBe(0);
      expect(await tab.getByRole("button", { name: /Remove/ }).count()).toBe(0);
      await row(tab, "Jonas Weber").getByText("Edit").waitFor();
    } finally {
      await context.close();
    }
  });

  for (const view of [views[0]!, views[2]!])
    test(`${view.name} px: the worst case stays readable and nothing overflows`, async () => {
      const { context, tab, errors } = await open(view, "?worst");
      try {
        await row(tab, "山田 花子").waitFor();
        await clean(tab);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });
});
