import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { measureV2Layout } from "@k2b/ui/v2/testing";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../../../../packages/ui/test/browser";
import { renderMailCodeShell } from "./mail-code-shell.browser-fixture";

// The mailbox's automations on v2 (mockup cloud-dev/code-ueberall v4, Mail) at 1920, 1440, 1024 and 390 px: the shared
// Code view with Mail's tab "Frühere Regeln" (`?history=1`) and "Bestehende Mails verarbeiten …" in "…" (`?catchUp=1`).
// No part spills over the page's width, the v2 layout rules hold, every tab and line is an address, and reload and back
// return to the same tab. With CLOUD_MAIL_CODE_V2_SHOTS set it also shoots each width inside Cloud's real shell.
type Browser = Awaited<ReturnType<typeof launchBrowser>>;
type Page = Awaited<ReturnType<Awaited<ReturnType<Browser["newContext"]>>["newPage"]>>;

const ui = resolve(import.meta.dir, "../../../../../../packages/ui");
const origin = "https://cloud.example.test";
const shots = process.env.CLOUD_MAIL_CODE_V2_SHOTS;
const WIDTHS = [1920, 1440, 1024, 390] as const;
/** One page load in a browser, with room for a busy machine. */
const PAGE_MS = 60_000;

const buildHarness = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "MailboxCodeV2.browser-harness.tsx")],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-mail-code-v2-test",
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
  if (!build.success) throw new AggregateError(build.logs, "Mail Code v2 harness build failed");
  return build.outputs[0]!.text();
};

// Built once before the tests (top level, outside the launch hook's budget): the harness, the sheets and the icons.
const harness = await buildHarness();
const iconCssUrl = import.meta.resolve("@k2b/ui/icons/tabler.css");
const iconCss = await Bun.file(fileURLToPath(iconCssUrl)).text();
const fontAsset = iconCss.match(/url\((\.\/[^)"']+\.woff2(?:[?#][^)"']*)?)\)/)?.[1];
if (!fontAsset) throw new Error("@k2b/ui Tabler preset does not reference a WOFF2 asset");
const icons = { css: iconCss.replace(fontAsset, "/tabler-icons.woff2"), font: fileURLToPath(new URL(fontAsset, iconCssUrl)) };
// A Cloud page loads the v1 sheet and then v2.css; the interim Code page and the catch-up step need the first.
const tailwind = (await import(Bun.resolveSync("bun-plugin-tailwind", ui))).default;
const styles = [
  resolve(import.meta.dir, "../styles/app.css"),
  resolve(import.meta.dir, "../../../../../../packages/cloud/src/styles/global.css"),
];
const built = await Promise.all(styles.map((entry) => Bun.build({ entrypoints: [entry], plugins: [tailwind] })));
for (const build of built) if (!build.success) throw new AggregateError(build.logs, "Could not compile the stylesheets.");
const [appCss, globalCss] = await Promise.all(built.map((build) => build.outputs[0]!.text()));
const v2Css = readFileSync(fileURLToPath(import.meta.resolve("@k2b/ui/v2.css")), "utf8");
const css = ["@layer properties, theme, base, components, utilities;", appCss, globalCss, v2Css].join("\n");
// Pictures show the page inside Cloud's real shell, drawn by the server around an empty root.
const shell = shots ? await renderMailCodeShell() : undefined;
if (shots) mkdirSync(shots, { recursive: true });

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  shell?.restore();
  await browser?.close();
});

const head = () =>
  `<link rel="stylesheet" href="${origin}/ui/onest.css"><link rel="stylesheet" href="${origin}/tabler-icons.css"><style>${css}</style>`;
const page = async (address: string) => {
  if (shell)
    return (await shell.page(address, [{ title: "Kontakt", href: "/app/mail/Mb4kd2" }, { title: "Code" }]))
      .replace("</head>", `${head()}</head>`)
      .replace("</body>", '<script src="/harness.js"></script></body>');
  return (
    `<!doctype html><html lang="de" class="light"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">${head()}` +
    `<style>html,body{height:100%;margin:0}#root{position:fixed;inset:0;display:flex}</style></head>` +
    `<body class="k2b-ui k2-ui" data-k2-host-navigation><div id="root"></div><script src="/harness.js"></script></body></html>`
  );
};

const open = async (address: string, width: number) => {
  const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 }, colorScheme: "light" });
  const tab = await context.newPage();
  const errors = pageErrors(tab);
  await tab.route(`${origin}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/harness.js") return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: harness });
    if (url.pathname === "/tabler-icons.css") return route.fulfill({ contentType: "text/css", body: icons.css });
    if (url.pathname === "/tabler-icons.woff2") return route.fulfill({ path: icons.font });
    if (url.pathname === "/branding/logo") return route.fulfill({ path: resolve(ui, "../cloud/public/logo.svg") });
    if (url.pathname.startsWith("/ui/")) return route.fulfill({ path: resolve(ui, "dist", url.pathname.slice(4)) });
    if (url.pathname.startsWith("/api/")) return route.fulfill({ status: 404, contentType: "application/json", body: "{}" });
    if (/\.[a-z0-9]+$/.test(url.pathname)) return route.fulfill({ status: 404, body: "" });
    return route.fulfill({ contentType: "text/html; charset=utf-8", body: await page(`${url.pathname}${url.search}`) });
  });
  await tab.goto(`${origin}${address}`);
  await tab.waitForSelector('body[data-ready="true"]');
  await tab.evaluate(() => window.document.fonts.ready);
  await settled(tab);
  return { context, tab, errors };
};
const shoot = async (tab: Page, name: string) => {
  if (shots) await tab.screenshot({ path: join(shots, `${name}.png`) });
};
const overflow = (tab: Page) => tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

const openTab = (tab: Page) => tab.locator('.cp-tabs a[aria-current="page"]');

describe("the mailbox's automations on v2", () => {
  for (const width of WIDTHS)
    test(
      `the retired rules at ${width} px: no spill, the v2 rules hold`,
      async () => {
        const { context, tab, errors } = await open("/app/mail/Mb4kd2/code?history=1", width);
        try {
          await shoot(tab, `code-history-${width}`);
          expect(await overflow(tab)).toBe(0);
          expect((await measureV2Layout(tab, { root: "#root" })).problems).toEqual([]);
          // one head, the shared one, with the mailbox's Code as its name
          expect(await tab.locator(".cp-head").count()).toBe(1);
          expect(await tab.locator(".cp-head h1").textContent()).toBe("Code von Kontakt");
          // Mail's tab is open and in view, also where the tabs scroll sideways on the phone
          expect(await openTab(tab).textContent()).toMatch(/^Frühere Regeln\s*5$/);
          const [bar, current] = await Promise.all([tab.locator(".cp-tabs").boundingBox(), openTab(tab).boundingBox()]);
          expect(bar && current && current.x >= bar.x && current.x + current.width <= bar.x + bar.width + 1).toBe(true);
          // the history starts at the head's edge (code-ueberall v4 .sx: 24, phone 16)
          const [head, body] = await Promise.all([
            tab.locator(".cp-head h1").boundingBox(),
            tab.locator(".mail-cp.cbody > *").first().boundingBox(),
          ]);
          expect(head && body && Math.abs(head.x - body.x) <= 1).toBe(true);
          const events = tab.locator('.mail-cp [data-k2-part="Digest.Entry"]');
          expect(await events.count()).toBeGreaterThan(1);
          // A phone can wrap the subject and details without pushing the event past its pane.
          if (width === 390)
            expect(
              await tab.evaluate(() =>
                Array.from(document.querySelectorAll<HTMLElement>('.mail-cp [data-k2-part="Digest.Entry"], .mail-cp .tb .until'))
                  .filter((part) => part.scrollWidth > part.clientWidth + 1)
                  .map((part) => part.textContent),
              ),
            ).toEqual([]);
          // a rule's name stays on one line: a long one ends in "…" and its title holds all of it
          const names = tab.locator(".mail-cp .tb .nm");
          expect(await names.count()).toBe(5);
          for (const name of await names.all()) {
            expect(await name.evaluate((cell) => getComputedStyle(cell).textOverflow)).toBe("ellipsis");
            expect(await name.getAttribute("title")).toBe(await name.textContent());
            expect((await name.boundingBox())?.height).toBeLessThanOrEqual(41);
          }
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      },
      PAGE_MS,
    );

  test(
    "the lines of the retired rules are addresses: an entry opens by its link and the tab stays open",
    async () => {
      const { context, tab } = await open("/app/mail/Mb4kd2/code?history=1", 1440);
      try {
        const first = tab.locator('.mail-cp [data-k2-part="Digest.Entry"] a[href*="entry="]').first();
        expect(await first.getAttribute("href")).toContain("entry=");
        await first.click();
        await tab.waitForURL(/entry=/);
        await tab.waitForSelector('body[data-ready="true"]');
        const opened = tab.locator('.mail-cp [data-k2-part="Digest.Entry"] button[aria-expanded="true"]');
        expect(await opened.count()).toBe(1);
        expect(await openTab(tab).textContent()).toMatch(/^Frühere Regeln\s*5$/);
        await opened.press("Enter");
        await tab.waitForURL((url) => !url.searchParams.has("entry"));
        await tab.waitForSelector('body[data-ready="true"]');
        expect(await opened.count()).toBe(0);
      } finally {
        await context.close();
      }
    },
    PAGE_MS,
  );

  for (const width of [1440, 390] as const)
    test(
      `the overview and the catch-up step at ${width} px keep their parts in the frame`,
      async () => {
        for (const address of ["/app/mail/Mb4kd2/code", "/app/mail/Mb4kd2/code?catchUp=1"]) {
          const { context, tab, errors } = await open(address, width);
          try {
            await shoot(tab, `${address.includes("catchUp") ? "code-catchup" : "code-code"}-${width}`);
            expect(await overflow(tab)).toBe(0);
            expect((await measureV2Layout(tab, { root: "#root" })).problems).toEqual([]);
            expect(await tab.locator(".cp-head").count()).toBe(1);
            expect(await openTab(tab).textContent()).toBe(address.includes("catchUp") ? "Bestehende Mails verarbeiten" : "Übersicht");
            expect(errors).toEqual([]);
          } finally {
            await context.close();
          }
        }
      },
      2 * PAGE_MS,
    );

  for (const width of [1440, 390] as const)
    test(
      `"…" at ${width} px opens the catch-up step; reload keeps it, back returns to the overview`,
      async () => {
        const { context, tab, errors } = await open("/app/mail/Mb4kd2/code", width);
        try {
          await tab.locator(".cp-head").getByRole("button", { name: "Weitere Aktionen" }).click();
          const entry = tab.getByRole("menuitem", { name: "Bestehende Mails verarbeiten …" });
          await entry.waitFor();
          await settled(tab);
          await shoot(tab, `code-menu-${width}`);
          expect(await entry.getAttribute("href")).toBe("/app/mail/Mb4kd2/code?catchUp=1");
          await entry.click();
          await tab.waitForURL(/\?catchUp=1$/);
          await tab.waitForSelector('body[data-ready="true"]');
          expect(await openTab(tab).textContent()).toBe("Bestehende Mails verarbeiten");
          await tab.reload();
          await tab.waitForSelector('body[data-ready="true"]');
          expect(await openTab(tab).textContent()).toBe("Bestehende Mails verarbeiten");
          await tab.goBack();
          await tab.waitForURL(/\/code$/);
          await tab.waitForSelector('body[data-ready="true"]');
          expect(await openTab(tab).textContent()).toBe("Übersicht");
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      },
      2 * PAGE_MS,
    );

  test(
    "390: a run opened by its address is its own screen, and its one way back returns to the runs with their filter",
    async () => {
      const { context, tab, errors } = await open("/app/mail/Mb4kd2/code?tab=runs&filter=failed&run=today", 390);
      try {
        const pane = tab.locator(".cp");
        await pane.getByRole("heading", { level: 2, name: "Offene Angebote prüfen" }).waitFor();
        await pane.locator(".cp-rlist").waitFor({ state: "hidden" });
        await shoot(tab, "code-run-390");
        // one way back, to the runs, not to the mailbox (code-ueberall v4 after a tap on a row)
        const back = tab.locator('[data-k2-part="Back"]');
        expect(await back.count()).toBe(1);
        expect((await back.textContent())?.trim()).toBe("Läufe");
        const way = back.getByRole("link", { name: "Läufe" });
        expect(await way.getAttribute("href")).toBe("/app/mail/Mb4kd2/code?tab=runs&filter=failed");
        expect(await overflow(tab)).toBe(0);
        expect((await measureV2Layout(tab, { root: "#root" })).problems).toEqual([]);
        await way.click();
        await tab.waitForURL((url) => url.searchParams.get("filter") === "failed" && !url.searchParams.has("run"));
        await tab.waitForSelector('body[data-ready="true"]');
        await pane.locator(".cp-rr").first().waitFor();
        await pane.locator(".cp-rdet").waitFor({ state: "hidden" });
        // back on the list, the pane leads to the mailbox again
        expect(await tab.locator('[data-k2-part="Back"]').getByRole("link").getAttribute("href")).toBe("/app/mail/Mb4kd2");
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    },
    PAGE_MS,
  );

  test(
    "the sidebar marks Automationen under the mailbox's folders",
    async () => {
      const { context, tab } = await open("/app/mail/Mb4kd2/code?history=1", 1440);
      try {
        const entry = tab.locator('.k2-ws-side [role="treeitem"][aria-current="page"] > div > a[href="/app/mail/Mb4kd2/code"]');
        expect((await entry.textContent())?.trim()).toBe("Automationen");
      } finally {
        await context.close();
      }
    },
    PAGE_MS,
  );
});
