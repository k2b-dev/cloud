import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describeV2Page, measureV2Layout } from "@k2b/ui/v2/testing";
import type { Page } from "playwright";
import { launchBrowser, pageErrors, settled, waitInPage } from "../../../../../packages/ui/test/browser";
import { staticFile } from "../../../scripts/static-files";
import { startMeasurementServer } from "./test-server";

// Real measurements: the built site, the real measurement server of `@k2b/speedtest` and a real browser. The site is
// served on this computer too, because a browser lets only such a page reach a server on this computer.
let server = startMeasurementServer();
const port = server.port;
let folder: string;
let site: ReturnType<typeof Bun.serve>;
let bare: ReturnType<typeof Bun.serve>;
let browser: Awaited<ReturnType<typeof launchBrowser>>;

const serve = async (name: string, address: string) => {
  const outdir = join(folder, name);
  const run = Bun.spawn([process.execPath, resolve(import.meta.dir, "../../../scripts/build.ts"), "--outdir", outdir], {
    env: { ...process.env, TOOLS_SPEEDTEST_SERVER: address },
    stdio: ["ignore", "ignore", "pipe"],
  });
  const [code, error] = await Promise.all([run.exited, new Response(run.stderr).text()]);
  if (code !== 0) throw new Error(error);
  return Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => staticFile(outdir, request) });
};

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "tools-site-speedtest-"));
  site = await serve("with", server.origin);
  bare = await serve("without", "");
  browser = await launchBrowser();
}, 90_000);
afterAll(async () => {
  await browser?.close();
  await site?.stop(true);
  await bare?.stop(true);
  await server.stop();
  await rm(folder, { recursive: true, force: true });
});

/** A server with a fresh limit on the same address. */
const restart = async () => {
  await server.stop();
  server = startMeasurementServer(port);
};

const visit = async (width: number, address: string, run: (page: Page, requests: string[], errors: string[]) => Promise<void>) => {
  const context = await browser.newContext({ viewport: { width, height: width < 600 ? 844 : 900 }, reducedMotion: "reduce" });
  try {
    const page = await context.newPage();
    const errors = pageErrors(page);
    const requests: string[] = [];
    page.on("request", (request) => requests.push(request.url()));
    await page.goto(address);
    await settled(page);
    await run(page, requests, errors);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};
/** The server draws the page before its code runs, and `settled` does not wait for the code: a click would be lost. */
const alive = (page: Page) =>
  waitInPage(page, "the page came alive", () => {
    const island = document.querySelector("solid-island");
    return Reflect.get(globalThis, Symbol.for("@k2b/ssr/islands"))?.mounted.has(island) === true;
  });
const speedtestPage = () => `${site.url.origin}/de/speedtest/`;
const start = (page: Page) => page.getByRole("button", { name: /^(Test starten|Erneut testen)$/ });
const notice = (page: Page) => page.locator('[data-k2-part="Notice"]');
const finished = (page: Page) => page.locator(".spd-lead", { hasText: /^Fertig nach/ }).waitFor({ timeout: 40_000 });

test("without a server the page says so, contacts nobody and the other tools work", async () => {
  await visit(1440, `${bare.url.origin}/de/speedtest/`, async (page, requests) => {
    await page.getByText("für diese Website ist keiner eingerichtet").waitFor();
    expect(await start(page).count()).toBe(0);
    await page.getByRole("link", { name: "Farben", exact: true }).click();
    await page.waitForURL(`${bare.url.origin}/de/color/`);
    await alive(page);
    await page.getByLabel("HEX").fill("#ff0000");
    expect(await page.getByLabel("RGB").inputValue()).toBe("255, 0, 0");
    expect(requests.filter((url) => !url.startsWith(bare.url.origin))).toEqual([]);
  });
}, 60_000);

test("the page says that it contacts a server, and contacts it only when a test starts", async () => {
  await visit(1440, speedtestPage(), async (page, requests) => {
    await page.getByText("Anders als die anderen Werkzeuge nimmt dieses Verbindung zu einem Server auf.").waitFor();
    expect(requests.filter((url) => url.startsWith(server.origin))).toEqual([]);
    await start(page).click();
    await finished(page);
    expect(requests.some((url) => url === `${server.origin}/session?mode=quick`)).toBe(true);
    // the command for the terminal names the same server
    expect(await page.getByRole("group", { name: "Messfortschritt" }).textContent()).toContain(`--server '${server.origin}'`);
  });
}, 90_000);

test("a server that stops in a measurement is named as unreachable, and the next test works once it is back", async () => {
  await restart();
  await visit(1440, speedtestPage(), async (page, _requests, errors) => {
    await page.evaluate(() =>
      window.addEventListener("unhandledrejection", (event) => {
        document.documentElement.dataset.unhandled = String(event.reason);
      }),
    );
    await start(page).click();
    await page.locator(".spd-phase", { hasText: "Download wird gemessen" }).waitFor();
    await server.stop();
    await notice(page).filter({ hasText: "Der Messserver ist nicht erreichbar." }).waitFor({ timeout: 40_000 });
    // without the server a new test says the same and stays ready for the next
    await start(page).click();
    await notice(page).filter({ hasText: "Der Messserver ist nicht erreichbar." }).waitFor();
    // WebKit reports every refused request to the stopped server as a page error, although the page catches each one.
    // Only what it reported while the server was down is let through; nothing may be left unhandled.
    const refused = (error: string) =>
      error.startsWith(`Fetch API cannot load ${server.origin}/`) && error.endsWith(" due to access control checks.");
    errors.splice(0, errors.length, ...errors.filter((error) => !refused(error)));
    server = startMeasurementServer(port);
    await start(page).click();
    await finished(page);
    expect(await notice(page).count()).toBe(0);
    expect(await page.locator("html").getAttribute("data-unhandled")).toBeNull();
  });
}, 90_000);

test("the start answers no click before the page's code runs, so none gets lost", async () => {
  await restart();
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
  try {
    const page = await context.newPage();
    const held = Promise.withResolvers<void>();
    await page.route("**/*", async (route) => {
      if (route.request().resourceType() === "script") await held.promise;
      await route.continue();
    });
    // only for the document: WebKit holds back `load` as long as the scripts are held
    await page.goto(speedtestPage(), { waitUntil: "domcontentloaded" });
    expect(await start(page).isDisabled()).toBe(true);
    // a click that is made now waits for the start and then counts
    const clicked = start(page).click();
    held.resolve();
    await clicked;
    await finished(page);
  } finally {
    await context.close();
  }
}, 90_000);

test("the limit of the server is explained when it is reached, and its reason leaves with the wait", async () => {
  await restart();
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
  try {
    const page = await context.newPage();
    await page.clock.install({ time: new Date("2026-12-25T12:00:00Z") });
    await page.goto(speedtestPage());
    await alive(page);
    // two tests of a minute are used up by others behind the same internet connection
    for (let test = 0; test < 2; test++) {
      const started = await fetch(`${server.origin}/session?mode=quick`, { method: "POST" });
      const { token }: { token: string } = await started.json();
      await fetch(`${server.origin}/session/end`, { method: "POST", headers: { "X-Speedtest-Token": token } });
    }
    await page.getByRole("button", { name: "Test starten" }).click();
    await notice(page).filter({ hasText: "Testlimit erreicht" }).waitFor();
    expect(await notice(page).textContent()).toContain("Der Messserver erlaubt 2 Tests pro Minute je Internetzugang.");
    expect(await page.getByRole("button", { name: "Erneut testen" }).isDisabled()).toBe(true);
    await page.clock.runFor(61_000);
    await notice(page).waitFor({ state: "detached" });
    expect(await page.getByRole("button", { name: "Test starten" }).isEnabled()).toBe(true);
  } finally {
    await context.close();
  }
}, 60_000);

/**
 * What a picture would show as cut off or out of line, measured: every word inside its own box and inside the page, and
 * the parts of each column on the same two edges.
 */
const faults = (page: Page) =>
  page.evaluate(() => {
    const found: string[] = [];
    const root = document.querySelector(".spd")!;
    const pane = root.getBoundingClientRect();
    const round = (value: number) => Math.round(value * 10) / 10;
    // a terminal and the columns scroll on purpose
    const scrolls = ".k2-codeline, .k2-codeline *, .spd-side, .spd-main, .spd-in, svg, svg *";
    for (const element of root.querySelectorAll<HTMLElement>("*")) {
      if (element.matches(scrolls) || element.getClientRects().length === 0) continue;
      const rect = element.getBoundingClientRect();
      const name = `${element.tagName}.${element.className} "${element.textContent?.trim().slice(0, 40)}"`;
      if (rect.left < pane.left - 0.5 || rect.right > pane.right + 0.5) found.push(`outside: ${name}`);
      const style = getComputedStyle(element);
      if (style.overflowX !== "visible" && element.scrollWidth > element.clientWidth + 1) found.push(`cut: ${name}`);
    }
    /** The left and right edge of each part; none of them has a padding of its own at its sides. */
    const edges = (selectors: string[]) =>
      selectors.flatMap((selector) =>
        [...root.querySelectorAll(selector)].map((element) => {
          const rect = element.getBoundingClientRect();
          return { selector, left: round(rect.left), right: round(rect.right) };
        }),
      );
    const column = (name: string, parts: ReturnType<typeof edges>, sides: ("left" | "right")[]) => {
      for (const side of sides)
        for (const part of parts)
          if (Math.abs(part[side] - parts[0]![side]) > 0.5)
            found.push(`${name} ${side}: ${part.selector} ${part[side]} ${parts[0]![side]}`);
    };
    const side = [".spd-meas > [role='radiogroup']", ".spd-meas > .spd-tiny", ".spd-part > h3", ".spd-part > dl", ".spd-notes > p"];
    const main = [".spd-block > h3", ".spd-course", ".spd-block > .k2-codeline", ".spd-run"];
    column("side", edges(side), ["left", "right"]);
    // the row of the runtime starts early by its button's padding, so its words stand on the edge
    const text = edges(main).filter((part) => part.selector !== ".spd-run");
    column("main", text, ["left", "right"]);
    const runtime = root.querySelector<HTMLElement>(".spd-run button")!;
    const start = round(runtime.getBoundingClientRect().left + Number.parseFloat(getComputedStyle(runtime).paddingLeft));
    if (Math.abs(start - text[0]!.left) > 1.5) found.push(`runtime left: ${start} ${text[0]!.left}`);
    const axis = [...root.querySelectorAll(".spd-axis > span")].map((span) => span.getBoundingClientRect());
    if (Math.abs(axis[0]!.left - text[0]!.left) > 0.5 || Math.abs(axis[1]!.right - text[0]!.right) > 0.5) found.push("axis");
    // on the phone the two columns are one
    if (pane.width <= 600) column("page", [...edges(side), ...text], ["left", "right"]);
    return found;
  });

for (const width of [1440, 1024, 390])
  test(`at ${width}px nothing is cut off and the parts stand on the same edges, before and after a test`, async () => {
    await restart();
    for (const locale of ["de", "en"])
      await visit(width, `${site.url.origin}/${locale}/speedtest/`, async (page) => {
        expect(await faults(page), locale).toEqual([]);
        await page.getByRole("button", { name: locale === "de" ? "Test starten" : "Start test" }).click();
        await page.getByRole("button", { name: locale === "de" ? "Erneut testen" : "Run again" }).waitFor({ timeout: 40_000 });
        await settled(page);
        expect(await faults(page), locale).toEqual([]);
        const outline = await describeV2Page(page);
        expect(outline.includes("Problems") ? outline : "", locale).toBe("");
        expect((await measureV2Layout(page)).problems, locale).toEqual([]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), locale).toBe(true);
      });
  }, 90_000);
