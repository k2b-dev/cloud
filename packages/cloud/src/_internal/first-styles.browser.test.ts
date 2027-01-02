import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import type { Browser, BrowserContextOptions, Page } from "playwright";
import { createComponent, Dynamic } from "solid-js/web";
import { cloudShellSheets } from "../../../../scripts/fixtures/cloud-shell-sheets";
import { launchBrowser, pageErrors, settled, storedCookie, waitInPage, waitInPageAsync } from "../../../ui/test/browser";
import { iconFontFile, iconSheet } from "../../../ui/test/icon-font";
import { registerSsrTestPlugin } from "../../../ui/test/ssr-test-plugin";
import { catalogSheet } from "../../scripts/first-styles";

// The first visit of a page with Cloud's real sheets, in both engines: what it shows while the complete sheets are still
// on their way is what it shows afterwards, nothing in between, and its scripts never see less than the complete sheets.
const root = mkdtempSync(resolve(tmpdir(), "cloud-first-styles-tests-"));
registerSsrTestPlugin({ dev: false, rootDir: root });

const watcher = await import("./runtime-watcher");
const { FIRST_STYLES_PATH } = await import("./first-styles");
const { loadOwnFirstStyles, loadSharedFirstStyles } = await import("./first-styles-catalogs");
const { defineApp } = await import("./define-app");

type Shift = PerformanceEntry & { value: number; hadRecentInput: boolean; sources: { node: Node | null }[] };
declare global {
  interface Window {
    changedLook?: () => string[];
    looks?: Set<string>;
    shifts: string[];
    /** What the script of the page found when it started. */
    probe?: { color: string; small: number; data?: string };
  }
}

const uiDist = dirname(fileURLToPath(import.meta.resolve("@k2b/ui/fonts/onest.css")));
const RELEASE = "sha-0123456789ab";
const app = defineApp({
  id: "first-probe",
  name: "First Probe",
  icon: "ti ti-stack",
  description: "First styles probe",
  baseUrl: "http://first-probe:3000",
  routes: ["/app/first-probe"],
});

/** What an app outside this repository may write: every kind of rule whose place or condition counts. */
const appStyles = `
  @property --probe-size { syntax: "<length>"; inherits: false; initial-value: 7px }
  :root { --probe-ink: rgb(1 2 3) }
  .k2b-ui { word-spacing: 1px }
  html.dark { --probe-ink: rgb(200 210 220) }
  @layer utilities { .probe-layered { color: rgb(255 0 0) } .probe-size { padding: var(--probe-size) } }
  .probe-layered { color: var(--probe-ink) }
  .probe-card { container-type: inline-size; border: 1px solid var(--probe-ink) }
  @container (width > 600px) { .probe-card .probe-wide { letter-spacing: 2px } }
  @media (max-width: 600px) { .probe-card .probe-wide { letter-spacing: 1px } }
  .probe-card:has(> .probe-mark:first-child) { background: rgb(9 9 90) }
  .probe-card:not(.probe-absent) em { font-weight: 800 }
  .probe-card { & > strong { text-transform: uppercase } &:is(.probe-odd, [data-odd]) { margin-top: 13px } }
  .probe-quote::before { content: "»"; color: rgb(90 9 9) }
  probe-element { display: block; outline: 3px solid rgb(4 5 6) }
  [data-probe~="two"] { text-decoration: underline }
  @keyframes probe-turn { to { rotate: 1turn } }
  @media print { .probe-card { display: none } }
  .probe-only-script { color: rgb(11 22 33) }
  .probe-title { display: none; height: 46px }
  .probe-title:not(:has(~ .probe-workspace)) { display: block }`;

const islandData = `ssr-props:{"text":"${"word ".repeat(300)}"}`;
const markup = `
  <main class="probe-main p-4">
    <div class="k2b-ui-probe flex flex-col gap-2 md:grid md:grid-cols-2">
      <button class="btn btn-primary" type="button"><i class="ti ti-star" aria-hidden="true"></i>Save</button>
      <button class="k2-button" data-variant="primary" type="button"><i class="ti ti-trash" aria-hidden="true"></i>Delete</button>
      <input class="input" aria-label="Name" value="Text">
      <p class="text-dimmed text-sm">A short text</p>
    </div>
    <section class="probe-card" data-odd><span class="probe-mark probe-layered">one</span><em>two</em><strong>three</strong>
      <span class="probe-wide probe-size" data-probe="one two">four</span><probe-element>five</probe-element>
      <blockquote class="probe-quote">six</blockquote></section>
    <details><summary>More</summary><a href="/next" id="next">Next page</a></details>
    <table><thead><tr><th>Head</th></tr></thead><tbody><tr><td>Cell</td></tr></tbody></table>
  </main>
  <solid-island data-id="probe"><!--${islandData}--></solid-island>`;
/**
 * The title goes when a workspace follows, as in Cloud's shell on a phone. WebKit draws an unfinished page only when it
 * has enough to read.
 */
const inPieces = `<main><p class="probe-title">Title</p><p id="read">${"A line of text to read. ".repeat(40)}</p><input autofocus aria-label="Name" style="visibility:visible"><hr>
  <div class="probe-workspace">Workspace</div></main><solid-island data-id="probe"></solid-island>`;
const show = (innerHTML: string) => () => createComponent(Dynamic, { component: "div", innerHTML });
const documents = new Hono().get("/app/first-probe/pieces", ...app.ssr(() => show(inPieces))).get("/*", ...app.ssr(() => show(markup)));

const SCRIPT = `
  const late = Object.assign(document.createElement("div"), { className: "probe-only-script" });
  document.body.append(late);
  window.probe = { color: getComputedStyle(late).color, small: document.querySelectorAll("[data-cloud-first-styles]").length,
    data: document.querySelector("solid-island")?.firstChild?.data };
  late.remove();`;

let sheets: Record<string, string>;
let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
/** Answers a request for a complete sheet in place of the server: later, or not at all. */
let hold: ((path: string) => Promise<Response | undefined>) | undefined;
/** What the second half of the page in pieces waits for. */
let rest = Promise.resolve();
const release = spyOn(watcher, "registeredCoreRelease").mockReturnValue(RELEASE);
const url = spyOn(watcher, "registeredCoreUrl");

beforeAll(async () => {
  const entry = resolve(root, "app.css");
  writeFileSync(entry, appStyles);
  sheets = {
    // As Core serves it, and it sets something that a later sheet sets again.
    "/public/fonts.css": `${readFileSync(resolve(uiDist, "onest.css"), "utf8")
      .replaceAll("./fonts/", "/public/fonts/")
      .replace(/font-display:\s*swap/g, "font-display:optional")}.k2b-ui{word-spacing:3px;text-indent:1px}`,
    "/public/tabler-icons.css": iconSheet(),
    ...(await cloudShellSheets({ id: "first-probe", css: entry }, import.meta.dir)),
  };
  const catalog = (paths: string[]) => ({
    release: RELEASE,
    sheets: Object.fromEntries(paths.map((path) => [path, catalogSheet(sheets[path]!, path)])),
  });
  const shared = catalog(["/public/tabler-icons.css", "/public/global.css"]);
  const own = resolve(root, "first-styles.json");
  writeFileSync(own, JSON.stringify(catalog(["/public/first-probe/app.css"])));
  const coreAnswered = Promise.withResolvers<void>();
  server = Bun.serve({
    port: 0,
    idleTimeout: 60,
    async fetch(request) {
      const { pathname } = new URL(request.url);
      if (pathname === FIRST_STYLES_PATH) {
        setTimeout(coreAnswered.resolve, 500);
        return Response.json(shared);
      }
      if (pathname.endsWith("/probe.js")) return new Response(SCRIPT, { headers: { "Content-Type": "text/javascript" } });
      if (pathname.startsWith("/icon-font/"))
        return new Response(readFileSync(iconFontFile(pathname)), {
          headers: { "Content-Type": "font/woff2", "Cache-Control": "public, max-age=31536000, immutable" },
        });
      if (pathname.startsWith("/public/fonts/"))
        return new Response(readFileSync(resolve(uiDist, "fonts", pathname.slice("/public/fonts/".length))), {
          headers: { "Content-Type": "font/woff2", "Cache-Control": "public, max-age=31536000, immutable" },
        });
      const css = sheets[pathname];
      if (css !== undefined)
        return (
          (pathname === "/public/fonts.css" ? undefined : await hold?.(pathname)) ??
          new Response(css, { headers: { "Content-Type": "text/css", "Cache-Control": "public, max-age=31536000, immutable" } })
        );
      if (pathname.endsWith("/pieces")) {
        const answer = await documents.fetch(request);
        const [start, end] = (await answer.text()).split("<hr>");
        const waits = rest;
        const encoder = new TextEncoder();
        const body = new ReadableStream({
          async start(controller) {
            controller.enqueue(encoder.encode(start));
            await waits;
            controller.enqueue(encoder.encode(end));
            controller.close();
          },
        });
        return new Response(body, { headers: { "Content-Type": answer.headers.get("Content-Type")! } });
      }
      if (pathname.startsWith("/app/")) return documents.fetch(request);
      return new Response("", { status: 404 });
    },
  });
  url.mockReturnValue(server.url.origin);
  await loadOwnFirstStyles(own);
  loadSharedFirstStyles(() => RELEASE);
  await coreAnswered.promise;
  browser = await launchBrowser();
}, 90_000);
afterAll(async () => {
  release.mockRestore();
  url.mockRestore();
  await browser?.close();
  server?.stop(true);
  rmSync(root, { recursive: true, force: true });
});

const withPage = async (options: BrowserContextOptions, use: (page: Page, address: string) => Promise<void>) => {
  const context = await browser.newContext({ reducedMotion: "reduce", ...options });
  try {
    await use(await context.newPage(), `${server.url.origin}/app/first-probe`);
  } finally {
    hold = undefined;
    await context.close();
  }
};

/** Keeps every computed value and the place of every element in the page, with what stands before and after it. */
const remember = (page: Page) =>
  page.evaluate(() => {
    const look = () =>
      [...document.querySelectorAll("html,body,main,main *")].map((element) => {
        const { x, y, width, height } = element.getBoundingClientRect();
        const values = [["box", [x, y, width, height].join()]];
        for (const part of ["", "::before", "::after", "::marker", "::placeholder"]) {
          const style = getComputedStyle(element, part || null);
          for (const name of style) values.push([`${part} ${name}`, style.getPropertyValue(name)]);
        }
        return { name: `${element.localName}.${element.className}`, values };
      });
    const before = look();
    window.changedLook = () => {
      const now = look();
      if (now.length !== before.length) return ["another number of elements"];
      return before.flatMap(({ name, values }, index) =>
        values.flatMap(([key, value], at) => {
          const [otherKey, other] = now[index]!.values[at] ?? [];
          return key === otherKey && value === other ? [] : [`${name} ${key}: ${value} became ${other}`];
        }),
      );
    };
  });
/** What is different since `remember`. */
const changed = (page: Page) => page.evaluate(() => window.changedLook!().slice(0, 20));
const started = (page: Page) => waitInPage(page, "the scripts of the page started", () => "probe" in window);
const smallStyles = (page: Page) =>
  waitInPage(
    page,
    "the small styles stand in the page",
    () => document.querySelector("main") && document.querySelector("style[data-cloud-first-styles]"),
  );
const headSheets = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLLinkElement>('head link[rel~="stylesheet"]')].map(
      (link) => `${link.getAttribute("href")}${link.media && ` for ${link.media}`}`,
    ),
  );

for (const width of [390, 1440])
  for (const colorScheme of ["light", "dark"] as const)
    test(`a page at ${width} px, ${colorScheme}, looks the same before and after its complete styles, and in every frame between`, () =>
      withPage({ viewport: { width, height: 900 }, colorScheme }, async (page, address) => {
        const errors = pageErrors(page);
        const gate = Promise.withResolvers<void>();
        hold = async () => {
          await gate.promise;
          return undefined;
        };
        await page.addInitScript(() => {
          window.shifts = [];
          try {
            new PerformanceObserver((list) => {
              // The click on "More" moves the table.
              for (const entry of list.getEntries() as Shift[])
                if (!entry.hadRecentInput)
                  window.shifts.push(`${entry.value} ${entry.sources.map(({ node }) => (node as Element | null)?.className ?? "gone")}`);
            }).observe({ type: "layout-shift", buffered: true });
          } catch {
            // WebKit does not measure shifts; the boxes of the elements are compared in both.
          }
          const draw = () => {
            if (window.looks) {
              const button = document.querySelector(".btn-primary")!;
              const icon = getComputedStyle(document.querySelector(".ti-star")!, "::before");
              // The complete sheets bring font faces of their own. Until their files are read, a browser draws no icon and
              // can set the text in another font.
              window.looks.add(
                JSON.stringify({
                  button: getComputedStyle(button).backgroundColor,
                  textWidth: button.getBoundingClientRect().width,
                  quote: getComputedStyle(document.querySelector(".probe-quote")!, "::before").color,
                  icon: document.fonts.check(`16px ${icon.fontFamily}`, icon.content.replaceAll('"', "")),
                }),
              );
            }
            requestAnimationFrame(draw);
          };
          requestAnimationFrame(draw);
        });
        await page.goto(address, { waitUntil: "commit" });
        await smallStyles(page);
        // Usable before its scripts: what the browser does on its own works and has its look.
        await page.locator("summary").click();
        await page.locator("#next").waitFor();
        await page.mouse.move(0, 0);
        await settled(page);
        await remember(page);
        expect(await page.evaluate(() => "probe" in window)).toBe(false);
        expect(await page.locator(".probe-layered").evaluate((element) => getComputedStyle(element).color)).toBe(
          colorScheme === "dark" ? "rgb(200, 210, 220)" : "rgb(1, 2, 3)",
        );

        await page.evaluate(() => {
          window.looks = new Set();
        });
        gate.resolve();
        await started(page);
        await settled(page);
        expect(await changed(page)).toEqual([]);
        // The scripts started with every complete sheet, also with a rule that no class of the page needed.
        expect(await page.evaluate(() => window.probe)).toEqual({ color: "rgb(11, 22, 33)", small: 0, data: islandData });
        const looks = await page.evaluate(() => [...window.looks!].map((look) => JSON.parse(look)));
        expect(looks).toEqual([{ ...looks[0], icon: true }]);
        expect(await page.evaluate(() => window.shifts)).toEqual([]);
        expect(errors).toEqual([]);
      }));

test("the next visit is the page with its complete styles first, and the first one ends with the same head", () =>
  withPage({}, async (page, address) => {
    await page.goto(address);
    await started(page);
    const first = await headSheets(page);
    expect((await storedCookie(page, "cloud.styles"))?.value).toBe(RELEASE);
    const html = await (await page.goto(`${address}/two`))!.text();
    expect(html).not.toContain("data-cloud-first-styles");
    await started(page);
    expect(await headSheets(page)).toEqual(first);
    expect(first.map((sheet) => sheet.split("?")[0])).toEqual([
      "/public/fonts.css",
      "/public/tabler-icons.css",
      "/public/first-probe/app.css",
      "/public/global.css",
    ]);
  }));

/** Remembers every look of the start of the page that a person could see. */
const watchPieces = (page: Page) =>
  page.addInitScript(() => {
    window.looks = new Set();
    const draw = () => {
      const text = document.querySelector("#read");
      if (text && getComputedStyle(text).visibility === "visible") window.looks!.add(`${text.getBoundingClientRect().y}`);
      requestAnimationFrame(draw);
    };
    requestAnimationFrame(draw);
  });
const shown = (page: Page) => waitInPage(page, "the page is shown", () => window.looks!.size > 0);

test("a page that arrives in pieces appears once, when nothing in it moves any more", () =>
  withPage({}, async (page, address) => {
    const gate = Promise.withResolvers<void>();
    rest = gate.promise;
    await watchPieces(page);
    await page.goto(`${address}/pieces`, { waitUntil: "commit" });
    await waitInPageAsync(page, "the start of the page arrived", async () => document.querySelector("#read") !== null);
    const visibilities = await page.evaluate(() =>
      [...document.querySelectorAll("main *")].map((element) => getComputedStyle(element).visibility),
    );
    expect(new Set(visibilities)).toEqual(new Set(["hidden"]));
    gate.resolve();
    await shown(page);
    expect(await page.evaluate(() => document.activeElement?.localName)).toBe("input");
    await started(page);
    await settled(page);
    expect(await page.evaluate(() => window.looks!.size)).toBe(1);
  }));

test("a page whose rest takes too long shows its start", () =>
  withPage({}, async (page, address) => {
    const gate = Promise.withResolvers<void>();
    rest = gate.promise;
    await watchPieces(page);
    await page.goto(`${address}/pieces`, { waitUntil: "commit" });
    await shown(page);
    expect(await page.evaluate(() => [document.readyState, performance.now() >= 3000])).toEqual(["loading", true]);
    gate.resolve();
    await started(page);
  }));

test("a complete sheet that fails is asked for again, and the page keeps its styles and waits with its scripts", () =>
  withPage({}, async (page, address) => {
    const answers = [() => new Response("", { status: 503 }), () => new Response("", { status: 404 })];
    let asked = 0;
    hold = async (path) => {
      if (path !== "/public/global.css") return undefined;
      asked++;
      return answers.shift()?.();
    };
    await page.goto(address, { waitUntil: "commit" });
    await smallStyles(page);
    await settled(page);
    await remember(page);
    expect(await page.evaluate(() => "probe" in window)).toBe(false);
    await started(page);
    await settled(page);
    expect(asked).toBeGreaterThanOrEqual(3);
    expect(await changed(page)).toEqual([]);
    expect(await headSheets(page)).toHaveLength(4);
  }));

test("a browser that cannot unpack the small styles waits for the complete ones", () =>
  withPage({}, async (page, address) => {
    await page.addInitScript(() => {
      window.atob = () => {
        throw new Error("broken on purpose");
      };
    });
    await page.goto(address);
    await started(page);
    expect(await page.evaluate(() => window.probe)).toEqual({ color: "rgb(11, 22, 33)", small: 0, data: islandData });
  }));

test("without JavaScript a page has its complete styles", () =>
  withPage({ javaScriptEnabled: false }, async (page, address) => {
    const loaded: string[] = [];
    page.on("response", (response) => loaded.push(new URL(response.url()).pathname));
    await page.goto(address);
    for (const sheet of ["/public/tabler-icons.css", "/public/first-probe/app.css", "/public/global.css"]) expect(loaded).toContain(sheet);
    // settled: a page without scripts is finished with its load event, and its sheets came before the body.
    expect(await page.locator(".probe-layered").evaluate((element) => getComputedStyle(element).color)).toBe("rgb(1, 2, 3)");
  }));

test("a printed page has its print styles while the complete ones are still missing", () =>
  withPage({}, async (page, address) => {
    const gate = Promise.withResolvers<void>();
    hold = async () => {
      await gate.promise;
      return undefined;
    };
    await page.goto(address, { waitUntil: "commit" });
    await smallStyles(page);
    await page.emulateMedia({ media: "print" });
    await settled(page);
    expect(await page.locator(".probe-card").evaluate((element) => getComputedStyle(element).display)).toBe("none");
    gate.resolve();
  }));

test("coming back keeps the finished page", () =>
  withPage({}, async (page, address) => {
    await page.goto(address);
    await started(page);
    await page.goto(`${address}/two`);
    await started(page);
    await page.goBack();
    await started(page);
    expect(await headSheets(page)).toHaveLength(4);
    expect(await page.evaluate(() => document.querySelectorAll("[data-cloud-first-styles]").length)).toBe(0);
  }));
