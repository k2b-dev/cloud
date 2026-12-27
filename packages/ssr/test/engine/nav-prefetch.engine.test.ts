import { afterAll, afterEach, beforeAll, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { toJSON } from "seroval";
import { browserName, launchBrowser } from "../../../ui/test/browser";
import { buildIslands } from "../../src/build";
import { islandIdFromFile } from "../../src/island-id";
import { makeTempRoot } from "../temp-root";

// Each test opens a fresh context and waits for real page loads.
setDefaultTimeout(30_000);

type Browser = Awaited<ReturnType<typeof launchBrowser>>;
type Page = Awaited<ReturnType<Browser["newPage"]>>;
let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
let root: string;
let origin: string;
let railId: string;
let pageId: string;
let slowId: string;
/** Every page request the server saw: path and whether it was an early request. */
let seen: { path: string; prefetch: boolean }[] = [];
/** Bumped by POST /api/write: pages show it, so a stale page is visible. */
let revision = 0;
/** Whether the server holds the module of the island that only the page `slow` has. */
let holdModule = false;
/** Early requests the test holds; each answers with the revision it saw when it arrived. */
const held = new Set<() => void>();
/** How many requests the server has held so far; a test waits for it before releasing. */
let heldTotal = 0;
const heldReached = async (count: number) => {
  // Bounded by the test's timeout: the browser's request event comes before the server holds it.
  while (heldTotal < count) await Bun.sleep(10);
};
const releaseHeld = () => {
  for (const release of held) release();
  held.clear();
};
const wrapper = (id: string, props: unknown, body: string) =>
  `<solid-island data-id="${id}"><!--ssr-props:${JSON.stringify(toJSON(props))}-->${body}</solid-island>`;
const html = (label: string, seenRevision: number) => `<!doctype html><html lang="en"><head><title>${label}</title></head><body>
  <div data-nav-shell="sig" data-nav-scope="/app">${wrapper(railId, {}, "")}
  <main data-nav-root><h1>${label}</h1>${wrapper(pageId, { label, revision: seenRevision }, "")}${label === "slow" ? wrapper(slowId, {}, "") : ""}</main></div>
  <script type="module" data-ssr-assets="/_ssr">document.querySelectorAll('solid-island').forEach(e=>import('/_ssr/'+e.dataset.id+'.js'));</script>
  </body></html>`;
beforeAll(async () => {
  root = makeTempRoot(".ssr-nav-prefetch-");
  const rail = join(root, "Rail.island.tsx");
  const page = join(root, "Page.island.tsx");
  const slow = join(root, "Slow.island.tsx");
  writeFileSync(
    rail,
    `import { createSignal, onMount, onCleanup } from "solid-js";
    import { installPageSwap, Link } from ${JSON.stringify(resolve(import.meta.dir, "../../src/nav.ts"))};
    export default function Rail() {
      const [local, setLocal] = createSignal(false);
      onMount(() => { onCleanup(installPageSwap({ generationCookie: "sg", prefetch: true })); document.documentElement.dataset.ready = "yes"; });
      return <nav>
        <a id="b" href="/app/b">b</a><a id="c" href="/app/c">c</a>
        <a id="off" href="/app/off" data-nav-prefetch="off">off</a>
        <span data-nav-prefetch="off"><a id="region" href="/app/region">region</a></span>
        <a id="document" href="/app/document" data-nav-document>document</a>
        <a id="download" href="/app/download" download>download</a>
        <a id="external" href="/app/external" rel="external">external</a>
        <a id="blank" href="/app/blank" target="_blank">blank</a>
        <a id="outside" href="/outside">outside</a>
        <a id="self" href="/app/a">self</a>
        <Link id="owned" href="/app/owned" onNavigate={(nav) => nav.push()}>owned</Link>
        <button id="mode" onClick={() => setLocal(value => !value)}>Mode</button>
        <Link id="dynamic" href="/app/dynamic" onNavigate={local() ? () => setLocal(false) : undefined}>dynamic</Link>
      </nav>;
    }`,
  );
  writeFileSync(page, `export default (props) => <p data-mounted>{props.label} r{props.revision}</p>;`);
  writeFileSync(slow, `export default () => <p data-slow>slow</p>;`);
  railId = islandIdFromFile(rail, root);
  pageId = islandIdFromFile(page, root);
  slowId = islandIdFromFile(slow, root);
  await buildIslands({ pattern: "**/*.island.tsx", cwd: root, outdir: join(root, "_ssr"), dev: false, verbose: false });
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname.startsWith("/_ssr/")) {
        const file = url.pathname.split("/").at(-1)!;
        if (holdModule && file === `${slowId}.js`) {
          const { promise, resolve } = Promise.withResolvers<void>();
          held.add(resolve);
          heldTotal++;
          await promise;
        }
        return new Response(Bun.file(join(root, "_ssr", file)), { headers: { "content-type": "text/javascript" } });
      }
      if (url.pathname === "/api/write") {
        revision++;
        return Response.json({ revision });
      }
      if (url.pathname === "/favicon.ico") return new Response(null, { status: 404 });
      const prefetch = request.headers.get("purpose") === "prefetch";
      seen.push({ path: url.pathname, prefetch });
      const seenRevision = revision;
      const label = url.pathname.split("/").at(-1)!;
      // `hold` holds early requests; `holdall` holds every swap fetch, never a document load.
      const holds = url.searchParams.has("holdall")
        ? request.headers.get("sec-fetch-dest") !== "document"
        : prefetch && url.searchParams.has("hold");
      if (holds) {
        const { promise, resolve } = Promise.withResolvers<void>();
        held.add(resolve);
        heldTotal++;
        await promise;
      }
      // The page names the session generation it was rendered under: the one its request carried.
      const generation = request.headers.get("cookie")?.match(/(?:^|;\s*)sg=([^;]+)/)?.[1];
      return new Response(html(label, seenRevision), {
        headers: { "content-type": "text/html", ...(generation ? { "Nav-Generation": generation } : {}) },
      });
    },
  });
  origin = `http://127.0.0.1:${server.port}`;
  browser = await launchBrowser();
}, 30_000);
beforeEach(() => {
  seen = [];
  revision = 0;
  holdModule = false;
});
afterEach(releaseHeld);
afterAll(async () => {
  try {
    await browser?.close();
  } finally {
    releaseHeld();
    try {
      await server?.stop(true);
    } finally {
      if (root) rmSync(root, { recursive: true, force: true });
    }
  }
});
/** The browser's session generation cookie, as the server sets it with a session; `null` signs out without one. */
const generation = (page: Page, value: string | null) =>
  page.evaluate((next) => {
    document.cookie = next === null ? "sg=; path=/; max-age=0" : `sg=${next}; path=/`;
  }, value);
const open = async (page: Page, sessionGeneration: string | null = "A") => {
  page.setDefaultTimeout(10_000);
  await page.goto(`${origin}/app/a`);
  await generation(page, sessionGeneration);
  await page.waitForFunction(() => document.documentElement.dataset.ready === "yes" && document.querySelector("[data-mounted]") !== null);
  seen = [];
};
const documents = (page: Page) => {
  const urls: string[] = [];
  page.on("request", (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) urls.push(request.url());
  });
  return urls;
};
const shows = (page: Page, text: string) =>
  page.waitForFunction((expected) => document.querySelector("main [data-mounted]")?.textContent === expected, text);
const early = (page: Page, path: string) =>
  page.waitForRequest((request) => new URL(request.url()).pathname === path && request.headers().purpose === "prefetch");
/** The server answered the early request of `path`, so it also recorded it. */
const answered = (page: Page, path: string) =>
  page.waitForResponse((response) => new URL(response.url()).pathname === path && response.request().headers().purpose === "prefetch");

test(`${browserName}: a Link inherits the page's new window and can opt back into local navigation`, async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await open(page);
    await page.evaluate(() => document.head.insertAdjacentHTML("beforeend", '<base target="_blank">'));
    const owned = page.locator("#owned");
    const [popup] = await Promise.all([page.waitForEvent("popup"), owned.click()]);
    await popup.waitForURL(`${origin}/app/owned`);
    expect(page.url()).toBe(`${origin}/app/a`);
    await popup.close();
    await owned.evaluate((anchor) => anchor.setAttribute("target", "_SELF"));
    await owned.click();
    await page.waitForURL(`${origin}/app/owned`);
    expect(await page.locator("main h1").textContent()).toBe("a");
    expect(seen).toEqual([{ path: "/app/owned", prefetch: false }]);
  } finally {
    await context.close();
  }
});

test(`${browserName}: resting on a link fetches nothing; its press starts the click's request, and the click uses it`, async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await open(page);
    const loads = documents(page);
    await page.hover("#b");
    // A probe the prefetcher does take shows that the hover's time passed without a request.
    const probe = early(page, "/app/c");
    await page.dispatchEvent("#c", "pointerdown", { button: 0, isPrimary: true, pointerType: "mouse" });
    await probe;
    await page.hover("#b");
    const pressed = early(page, "/app/b");
    await page.mouse.down();
    await pressed;
    await page.mouse.up();
    await shows(page, "b r0");
    expect(seen).toEqual([
      { path: "/app/c", prefetch: true },
      { path: "/app/b", prefetch: true },
    ]);
    expect(loads).toEqual([]);
    expect(await page.evaluate(() => location.pathname)).toBe("/app/b");
  } finally {
    await context.close();
  }
});

test(`${browserName}: an early answered page with loaded islands commits before the next frame`, async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await open(page);
    await page.hover("#b");
    const pressed = answered(page, "/app/b");
    await page.mouse.down();
    await pressed;
    await page.evaluate(() => {
      const record = { frames: 0, framesAtSwap: -1 };
      Object.assign(window, { record });
      window.addEventListener(
        "click",
        () => {
          const count = () => {
            record.frames++;
            if (record.framesAtSwap < 0) requestAnimationFrame(count);
          };
          requestAnimationFrame(count);
        },
        { capture: true, once: true },
      );
      window.addEventListener("ssr:nav-swapped", () => (record.framesAtSwap = record.frames), { once: true });
    });
    await page.mouse.up();
    await shows(page, "b r0");
    // An import() of a loaded island module settles a task later, in Chromium after a frame: the swap must not wait.
    expect(await page.evaluate(() => (window as unknown as { record: { framesAtSwap: number } }).record.framesAtSwap)).toBe(0);
  } finally {
    await context.close();
  }
});

test(`${browserName}: a tap starts the request at the touch`, async () => {
  const context = await browser.newContext({ hasTouch: true });
  try {
    const page = await context.newPage();
    await open(page);
    await page.tap("#c");
    await shows(page, "c r0");
    expect(seen).toEqual([{ path: "/app/c", prefetch: true }]);
  } finally {
    await context.close();
  }
});

test(`${browserName}: a write while the taken early answer still loads makes the swap fetch the page again`, async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await open(page);
    await page.evaluate(() => document.querySelector("#b")!.setAttribute("href", "/app/b?hold"));
    await page.hover("#b");
    const pressed = early(page, "/app/b");
    await page.mouse.down();
    await pressed;
    await page.mouse.up();
    // The click took the early request; the server holds it with revision 0 while a write lands.
    await page.evaluate(() => fetch("/api/write", { method: "POST" }).then((response) => response.json()));
    releaseHeld();
    await shows(page, "b r1");
    expect(seen).toEqual([
      { path: "/app/b", prefetch: true },
      { path: "/app/b", prefetch: false },
    ]);
  } finally {
    await context.close();
  }
});

test(`${browserName}: a write while the new page's modules load makes the swap fetch the page again`, async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await open(page);
    holdModule = true;
    const before = heldTotal;
    await page.evaluate(() => document.querySelector("#b")!.setAttribute("href", "/app/slow"));
    await page.hover("#b");
    const pressed = answered(page, "/app/slow");
    await page.mouse.down();
    await pressed;
    await page.mouse.up();
    // The swap accepted the early answer and now waits for the island module, when a write lands.
    await heldReached(before + 1);
    await page.evaluate(() => fetch("/api/write", { method: "POST" }).then((response) => response.json()));
    releaseHeld();
    await page.waitForSelector("main [data-slow]");
    expect(await page.locator("main [data-mounted]").textContent()).toBe("slow r1");
    expect(seen).toEqual([
      { path: "/app/slow", prefetch: true },
      { path: "/app/slow", prefetch: false },
    ]);
  } finally {
    await context.close();
  }
});

test(`${browserName}: a page fetched under one session generation is never shown after another tab changed it`, async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const other = await context.newPage();
    await open(other);
    await open(page);
    await page.evaluate(() => document.querySelector("#b")!.setAttribute("href", "/app/b?hold"));
    await page.hover("#b");
    const pressed = early(page, "/app/b");
    await page.mouse.down();
    await pressed;
    // Another tab signs in as someone else: the server's Set-Cookie moves the shared generation on.
    await generation(other, "B");
    await page.mouse.up();
    releaseHeld();
    await shows(page, "b r0");
    expect(seen.map((request) => request.prefetch)).toEqual([true, false]);
  } finally {
    await context.close();
  }
});

test(`${browserName}: without a session generation cookie an early answer is never shown`, async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await open(page, null);
    await page.hover("#b");
    const pressed = early(page, "/app/b");
    await page.mouse.down();
    await pressed;
    await page.mouse.up();
    await shows(page, "b r0");
    expect(seen.map((request) => request.prefetch)).toEqual([true, false]);
  } finally {
    await context.close();
  }
});

test(`${browserName}: a persistent link fetches on press only while it opens a page`, async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await open(page);
    const loads = documents(page);
    await page.click("#mode");
    await page.click("#dynamic");
    expect(new URL(page.url()).pathname).toBe("/app/a");
    const response = answered(page, "/app/dynamic");
    await page.hover("#dynamic");
    await page.mouse.down();
    await response;
    await page.mouse.up();
    await shows(page, "dynamic r0");
    expect(seen).toEqual([{ path: "/app/dynamic", prefetch: true }]);
    expect(loads).toEqual([]);
  } finally {
    await context.close();
  }
});

test(`${browserName}: links marked or unfit for a swap, and the shown page, are never fetched early`, async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await open(page);
    for (const id of ["off", "region", "document", "download", "external", "blank", "outside", "self", "owned"])
      await page.dispatchEvent(`#${id}`, "pointerdown", { button: 0, isPrimary: true, pointerType: "mouse" });
    // A probe the prefetcher does take: once the server saw it, any earlier request would have arrived too.
    const probe = answered(page, "/app/c");
    await page.dispatchEvent("#c", "pointerdown", { button: 0, isPrimary: true, pointerType: "mouse" });
    await probe;
    expect(seen).toEqual([{ path: "/app/c", prefetch: true }]);
  } finally {
    await context.close();
  }
});

test(`${browserName}: a page fetched again after a session change commits only if no further change came while it loaded`, async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const other = await context.newPage();
    await open(other);
    await open(page);
    const start = heldTotal;
    await page.evaluate(() => document.querySelector("#b")!.setAttribute("href", "/app/b?holdall"));
    await page.hover("#b");
    await page.mouse.down();
    await heldReached(start + 1);
    await generation(other, "B");
    const loads = documents(page);
    await page.mouse.up();
    // The early answer names generation A: the swap fetches the page again, under B.
    releaseHeld();
    await heldReached(start + 2);
    // Another tab changes the session again while that page still loads.
    await generation(other, "C");
    releaseHeld();
    await page.waitForFunction(() => document.documentElement.dataset.ready === "yes" && location.search === "?holdall");
    await shows(page, "b r0");
    expect(loads).toEqual([`${origin}/app/b?holdall`]);
    expect(seen.map((request) => request.prefetch)).toEqual([true, false, false]);
  } finally {
    await context.close();
  }
});
