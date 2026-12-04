import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { measureV2Layout } from "@k2b/ui/v2/testing";
import { browserTestConditions, launchBrowser, launchHookMs, pageErrors, settled } from "../../../ui/test/browser";
import { renderMailCodeShell } from "./mail-code-shell.browser-fixture";

// The mailbox's Code page on v2 (mockup cloud-dev/m-mail-v2 v2, "06-code") at 1920, 1440, 1024 and 390 px: no part
// spills over the page's width, the v2 layout rules hold for the head and the history, and every tab and line is an
// address. With CLOUD_MAIL_CODE_V2_SHOTS set it also shoots each width inside Cloud's real shell.
type Browser = Awaited<ReturnType<typeof launchBrowser>>;
type Page = Awaited<ReturnType<Awaited<ReturnType<Browser["newContext"]>>["newPage"]>>;

const ui = resolve(import.meta.dir, "../../../ui");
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
    conditions: browserTestConditions,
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
const styles = [resolve(import.meta.dir, "../styles/app.css"), resolve(import.meta.dir, "../../../../styles.css")];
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

describe("the mailbox's Code page on v2", () => {
  for (const width of WIDTHS)
    test(
      `the retired rules at ${width} px: no spill, the v2 rules hold`,
      async () => {
        const { context, tab, errors } = await open("/app/mail/Mb4kd2/code?history=1", width);
        try {
          await shoot(tab, `code-history-${width}`);
          expect(await overflow(tab)).toBe(0);
          expect((await measureV2Layout(tab, { root: "#root" })).problems).toEqual([]);
          // the head keeps its name on one line, and its facts stand beside it on wide screens, under it on the phone
          const title = tab.locator(".mail-cp.ohead h1");
          expect(await title.textContent()).toBe("Code · Kontakt");
          const facts = await tab.locator(".mail-cp .facts").boundingBox();
          const name = await title.boundingBox();
          expect(facts && name && (width === 390 ? facts.y > name.y : Math.abs(facts.y - name.y) < 24)).toBe(true);
          // phone rows may take three lines, but no word of a row is cut off
          if (width === 390)
            expect(
              await tab.evaluate(() =>
                Array.from(document.querySelectorAll<HTMLElement>(".mail-cp .hrow > *, .mail-cp .hrow .nm, .mail-cp .hsub"))
                  .filter((part) => part.scrollWidth > part.clientWidth + 1)
                  .map((part) => part.textContent),
              ),
            ).toEqual([]);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      },
      PAGE_MS,
    );

  test(
    "the tabs and the lines are addresses: an entry opens and closes by its link",
    async () => {
      const { context, tab } = await open("/app/mail/Mb4kd2/code?history=1", 1440);
      try {
        expect(await tab.locator('.mail-cp .tabs a[aria-current="page"]').textContent()).toBe("Frühere Regeln");
        const first = tab.locator(".mail-cp .hrow").first();
        expect(await first.getAttribute("href")).toContain("entry=");
        await first.click();
        await tab.waitForURL(/entry=/);
        await tab.waitForSelector('body[data-ready="true"]');
        expect(await tab.locator('.mail-cp .hrow[aria-expanded="true"]').count()).toBe(1);
      } finally {
        await context.close();
      }
    },
    PAGE_MS,
  );

  test(
    "the Code tab and the catch-up tab keep their parts in the frame",
    async () => {
      for (const address of ["/app/mail/Mb4kd2/code", "/app/mail/Mb4kd2/code?catchUp=1"]) {
        const { context, tab, errors } = await open(address, 1440);
        try {
          await shoot(tab, address.includes("catchUp") ? "code-catchup-1440" : "code-code-1440");
          expect(await overflow(tab)).toBe(0);
          expect(await tab.locator(".mail-cp.ohead").count()).toBe(1);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
    },
    2 * PAGE_MS,
  );
});
