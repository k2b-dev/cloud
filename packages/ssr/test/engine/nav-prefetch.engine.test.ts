import { afterAll, beforeAll, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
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
/** Every page request the server saw: path and whether it was a prefetch. */
let seen: { path: string; prefetch: boolean }[] = [];
/** Bumped by POST /api/write: pages show it, so a stale page is visible. */
let revision = 0;
const wrapper = (id: string, props: unknown, body: string) =>
  `<solid-island data-id="${id}"><!--ssr-props:${JSON.stringify(toJSON(props))}-->${body}</solid-island>`;
const html = (label: string) => `<!doctype html><html lang="en"><head><title>${label}</title></head><body>
  <div data-nav-shell="sig" data-nav-scope="/app">${wrapper(railId, {}, "")}
  <main data-nav-root><h1>${label}</h1>${wrapper(pageId, { label, revision }, "")}</main></div>
  <script type="module" data-ssr-assets="/_ssr">document.querySelectorAll('solid-island').forEach(e=>import('/_ssr/'+e.dataset.id+'.js'));</script>
  </body></html>`;
beforeAll(async () => {
  root = makeTempRoot(".ssr-nav-prefetch-");
  const rail = join(root, "Rail.island.tsx");
  const page = join(root, "Page.island.tsx");
  writeFileSync(
    rail,
    `import { onMount, onCleanup } from "solid-js";
    import { installPageSwap, Link } from ${JSON.stringify(resolve(import.meta.dir, "../../src/nav.ts"))};
    export default function Rail() {
      onMount(() => { onCleanup(installPageSwap({ prefetch: true })); document.documentElement.dataset.ready = "yes"; });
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
        <button id="write" onClick={() => void fetch("/api/write", { method: "POST" })}>write</button>
      </nav>;
    }`,
  );
  writeFileSync(page, `export default (props) => <p data-mounted>{props.label} r{props.revision}</p>;`);
  railId = islandIdFromFile(rail, root);
  pageId = islandIdFromFile(page, root);
  await buildIslands({ pattern: "**/*.island.tsx", cwd: root, outdir: join(root, "_ssr"), dev: false, verbose: false });
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname.startsWith("/_ssr/"))
        return new Response(Bun.file(join(root, "_ssr", url.pathname.split("/").at(-1)!)), {
          headers: { "content-type": "text/javascript" },
        });
      if (url.pathname === "/api/write") {
        revision++;
        return Response.json({ revision });
      }
      if (url.pathname === "/favicon.ico") return new Response(null, { status: 404 });
      seen.push({ path: url.pathname, prefetch: request.headers.get("purpose") === "prefetch" });
      return new Response(html(url.pathname.split("/").at(-1)!), { headers: { "content-type": "text/html" } });
    },
  });
  origin = `http://127.0.0.1:${server.port}`;
  browser = await launchBrowser();
}, 30_000);
beforeEach(() => {
  seen = [];
  revision = 0;
});
afterAll(async () => {
  try {
    await browser?.close();
  } finally {
    try {
      await server?.stop(true);
    } finally {
      if (root) rmSync(root, { recursive: true, force: true });
    }
  }
});
const open = async (page: Page) => {
  page.setDefaultTimeout(10_000);
  await page.goto(`${origin}/app/a`);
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
/** Waits until the server answered the prefetch of `path`. */
const prefetched = (page: Page, path: string) =>
  page.waitForResponse((response) => new URL(response.url()).pathname === path && response.request().headers().purpose === "prefetch");

test(`${browserName}: resting on a link prefetches it once, and the click swaps without another request`, async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await open(page);
    const loads = documents(page);
    const answered = prefetched(page, "/app/b");
    await page.hover("#b");
    await answered;
    expect(seen).toEqual([{ path: "/app/b", prefetch: true }]);
    await page.click("#b");
    await shows(page, "b r0");
    expect(seen).toEqual([{ path: "/app/b", prefetch: true }]);
    expect(loads).toEqual([]);
    expect(await page.evaluate(() => location.pathname)).toBe("/app/b");
  } finally {
    await context.close();
  }
});

test(`${browserName}: a prefetched page with loaded islands commits before the next frame`, async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await open(page);
    const answered = prefetched(page, "/app/b");
    await page.hover("#b");
    await answered;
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
    await page.click("#b");
    await shows(page, "b r0");
    // An import() of a loaded island module settles a task later, in Chromium after a frame: the swap must not wait.
    expect(await page.evaluate(() => (window as unknown as { record: { framesAtSwap: number } }).record.framesAtSwap)).toBe(0);
  } finally {
    await context.close();
  }
});

test(`${browserName}: a touch prefetches at once, before the tap ends`, async () => {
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

test(`${browserName}: a write after the prefetch makes the click load the page fresh`, async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await open(page);
    const answered = prefetched(page, "/app/b");
    await page.hover("#b");
    await answered;
    await page.evaluate(() => fetch("/api/write", { method: "POST" }).then((response) => response.json()));
    await page.click("#b");
    await shows(page, "b r1");
    // The press prefetches again after the write; the swap takes that answer.
    expect(seen.map((request) => request.path)).toEqual(["/app/b", "/app/b"]);
  } finally {
    await context.close();
  }
});

test(`${browserName}: links marked or unfit for a swap, and the shown page, are never prefetched`, async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await open(page);
    for (const id of ["off", "region", "document", "download", "external", "blank", "outside", "self", "owned"]) {
      await page.hover(`#${id}`);
      await page.focus(`#${id}`);
      await page.dispatchEvent(`#${id}`, "pointerdown", { button: 0, pointerType: "mouse", isPrimary: true });
    }
    // A probe the prefetcher does take: once the server saw it, any earlier prefetch would have arrived too.
    const answered = prefetched(page, "/app/c");
    await page.hover("#c");
    await answered;
    expect(seen).toEqual([{ path: "/app/c", prefetch: true }]);
  } finally {
    await context.close();
  }
});
