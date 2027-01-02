import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type CodeFrameKit, codeFrameDocument } from "@k2b/cloud/code";
import type { Browser, Frame, Page, Route } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { launchBrowser } from "../../../../../../packages/ui/test/browser";
import { registerSsrTestPlugin } from "../../../../../../packages/ui/test/ssr-test-plugin";
import { lateIcons, showIcons, versionedIconFont } from "../../scripts/icon-font.test-fixture";

// The real host and bridge in Chromium: the server's page with its sandboxed frame, the bridge island that answers
// the frame, and every request the frame makes through it. A second origin stands in for the internet.
const root = mkdtempSync(join(tmpdir(), "core-code-page-frame-browser-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { default: CodePageHost } = await import("./PageHost");
const { buildCodeKitAssets } = await import("../../scripts/code-kit-assets");
const publicDir = join(root, "public");
const codeId = "c_frame";
const csrf = "session-bound";

type Seen = { method: string; path: string; csrf: string | null; marker: string | null; body: string };
/** `scripts`: the route's script grant. Most tests drive the page with its own scripts, so they run with it. */
let failDownload: (() => void) | undefined;
const state = { pages: new Map<string, string>(), seen: [] as Seen[], leaks: [] as string[], scripts: true };
/** The kit as hosting names it, from the files this test built. */
let kit: CodeFrameKit;
const frameAnswer = (body: string) =>
  Response.json(
    {
      document: codeFrameDocument({ body, locale: "en", theme: "light", kit, scripts: state.scripts }),
      title: titleOf(body),
      scripts: state.scripts,
      csrf,
      frame: "workspace",
    },
    { headers: { "X-Code-Page": "frame" } },
  );

let script = "";
let server: ReturnType<typeof Bun.serve>;
let internet: ReturnType<typeof Bun.serve>;
let browser: Browser;

const titleOf = (body: string) => /<title>([^<]*)/.exec(body)?.[1] ?? "Page";
const hostDocument = (body: string) => {
  const title = titleOf(body);
  const html = renderToString(() =>
    createComponent(CodePageHost, {
      document: codeFrameDocument({ body, locale: "en", theme: "light", kit, scripts: state.scripts }),
      title,
      scripts: state.scripts,
      codeId,
      csrf,
      locale: "en",
      provenance: { label: { kind: "anonymous" }, version: "v".repeat(32), path: "/", cloudName: "Probe Cloud" },
      frame: "workspace",
    }),
  );
  const props = JSON.stringify({ codeId, csrf, locale: "en", title, owner: { kind: "anonymous" } }).replaceAll("<", "\\u003c");
  return (
    `<!doctype html><html lang="en" class="light"><head><meta charset="utf-8"><title>${title} · Cloud</title></head>` +
    `<body><main>${html}</main><script type="application/json" id="frame-props">${props}</script>` +
    `<script src="/client.js"></script></body></html>`
  );
};

beforeAll(async () => {
  const ui = resolve(import.meta.dir, "../../../../../../packages/ui");
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", `${ui}/`));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", `${ui}/`))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", `${ui}/`))).default;
  const entry = resolve(import.meta.dir, "page-frame.browser-entry.ts");
  // The bridge island replaces its server markup, as the island runtime would.
  const fixture = `import { createComponent } from "solid-js";
import { render } from "solid-js/web";
import Bridge from "./PageFrame.island";
const anchor = document.querySelector("[data-code-page-bridge]");
const island = anchor.parentElement;
island.textContent = "";
render(() => createComponent(Bridge, JSON.parse(document.getElementById("frame-props").textContent)), island);`;
  const bundle = await Bun.build({
    entrypoints: [entry],
    files: { [entry]: fixture },
    target: "browser",
    conditions: ["browser"],
    format: "iife",
    plugins: [
      {
        name: "code-page-dom",
        setup(builder) {
          builder.onLoad({ filter: /\.tsx$/ }, async ({ path }) => {
            const transformed = await transformAsync(await Bun.file(path).text(), {
              filename: path,
              babelrc: false,
              configFile: false,
              presets: [typescript, [solid, { generate: "dom", hydratable: false }]],
            });
            return { contents: transformed.code, loader: "js" };
          });
        },
      },
    ],
  });
  if (!bundle.success) throw new AggregateError(bundle.logs, "Could not compile the bridge");
  script = await bundle.outputs[0]!.text();
  const files = await buildCodeKitAssets(publicDir);
  internet = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      state.leaks.push(new URL(request.url).pathname);
      return new Response("leaked", { headers: { "Access-Control-Allow-Origin": "*" } });
    },
  });
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/client.js") return new Response(script, { headers: { "Content-Type": "text/javascript" } });
      // The kit and the typeface, as Core's static files answer them: public, with CORS for the opaque frame.
      if (url.pathname.startsWith("/public/")) {
        const file = Bun.file(join(root, url.pathname));
        if (!(await file.exists())) return new Response("", { status: 404 });
        return new Response(file, { headers: { "Access-Control-Allow-Origin": "*", "Content-Type": file.type } });
      }
      const path = url.pathname.slice(`/code/${codeId}`.length) || "/";
      if (path === "/upload") {
        const bytes = new Uint8Array(await request.arrayBuffer());
        return Response.json({
          size: bytes.length,
          first: bytes[0],
          last: bytes.at(-1),
          csrf: request.headers.get("X-Code-CSRF") === csrf,
          type: request.headers.get("content-type"),
        });
      }
      state.seen.push({
        method: request.method,
        path: path + url.search,
        csrf: request.headers.get("X-Code-CSRF"),
        marker: request.headers.get("X-Code-Page"),
        body: await request.text(),
      });
      if (path === "/big.csv") return new Response("x".repeat(1024 * 1024));
      if (path === "/failed.csv")
        return new Response(null, { status: 204, headers: { "X-Code-Download": `/code/${codeId}/~download/failed` } });
      if (path === "/~download/failed") {
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array(65536));
            },
            pull(controller) {
              return new Promise<void>((resolve) => {
                failDownload = () => {
                  controller.error(new Error("code_file_size_limit"));
                  resolve();
                };
              });
            },
          }),
          { headers: { "Content-Type": "text/csv", "Content-Disposition": "attachment; filename=failed.csv" } },
        );
      }
      if (path === "/data") return Response.json({ rows: [{ name: "<b>Chair</b>" }] });
      if (path === "/echo") return Response.json({ method: request.method, body: state.seen.at(-1)!.body });
      // A file, as hosting answers c.file: always an attachment.
      if (path === "/export.csv" && request.headers.get("X-Code-Page") === "frame")
        return new Response(null, { status: 204, headers: { "X-Code-Download": `/code/${codeId}/~download/export` } });
      if (path === "/~download/export") {
        let row = 0;
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("id;name\n"));
            },
            pull(controller) {
              let text = "";
              const end = Math.min(100_000, row + 1000);
              for (; row < end; row++) text += `${row};Inventory ${row}\n`;
              controller.enqueue(new TextEncoder().encode(text));
              if (row === 100_000) controller.close();
            },
          }),
          {
            headers: { "Content-Type": "text/csv", "Content-Disposition": "attachment; filename*=UTF-8''orders%20export.csv" },
          },
        );
      }
      if (path === "/moved") return Response.redirect(new URL(`/code/${codeId}/second`, url), 303);
      if (path === "/refuse") return Response.json({ code: "code_csrf_required" }, { status: 403 });
      // Elsewhere on the Cloud: a side panel app's route, and a same-origin redirect into another Code.
      if (url.pathname.startsWith("/app/") || url.pathname === "/redirect") {
        state.seen.push({ method: request.method, path: url.pathname + url.search, csrf: null, marker: null, body: "" });
        return url.pathname === "/redirect"
          ? Response.redirect(new URL("/code/c_other/receive?secret=3", url), 302)
          : new Response("panel");
      }
      const page = state.pages.get(request.method === "POST" ? "POST" : path);
      if (!page) return Response.json({ code: "code_route_not_found" }, { status: 404 });
      if (request.headers.get("X-Code-Page") === "frame") return frameAnswer(page);
      // As hosting answers a page's own fetch: the page's HTML as text, never a document of the Cloud origin.
      if (request.headers.get("X-Code-Page") === "raw")
        return new Response(page, { headers: { "Content-Type": "text/plain", "X-Code-Answer": "html" } });
      // As hosting answers: no frame policy of its own on the Cloud page, so the wrapper alone keeps the frame in place.
      return new Response(hostDocument(page), { headers: { "Content-Type": "text/html" } });
    },
  });
  const origin = `http://127.0.0.1:${server.port}`;
  const url = (file: string) => `${origin}/public/code-kit/${file}`;
  kit = { origin, css: url(files.css), html: url(files.html), elements: url(files.elements), script: url(files.script) };
  browser = await launchBrowser();
}, 120_000);
afterAll(async () => {
  await browser?.close();
  await server?.stop(true);
  await internet?.stop(true);
});
beforeEach(() => {
  state.scripts = true;
  state.pages.clear();
  state.seen.length = 0;
  state.leaks.length = 0;
});

/** Opens the page's home with the bridge running, and returns the frame once the bridge answered it. */
const open = async (home: string, listening?: string): Promise<{ page: Page; frame: () => Frame }> => {
  state.pages.set("/", home);
  const page = await browser.newPage({ viewport: { width: 1024, height: 800 } });
  const client = Promise.withResolvers<Route>();
  if (listening) await page.route("**/client.js", (route) => client.resolve(route));
  try {
    await page.goto(`http://127.0.0.1:${server.port}/code/${codeId}/`, { waitUntil: "commit" });
    if (listening) {
      // This test uses an additional raw-port listener in the body. The real bridge starts in the head.
      await page.frameLocator("iframe[data-code-page-frame]").frameLocator("iframe").locator(listening).waitFor({ state: "attached" });
      await (await client.promise).continue();
    }
    await page.waitForLoadState("load");
    // The page's frame sits inside the Cloud's wrapper: the frame whose parent is not the Cloud page itself.
    const frame = () => page.frames().find((candidate) => candidate.parentFrame() && candidate.parentFrame() !== page.mainFrame())!;
    await page.waitForFunction(() => document.querySelector<HTMLIFrameElement>("iframe[data-code-page-frame]")?.style.height !== "");
    return { page, frame };
  } catch (error) {
    await page.close();
    throw error;
  }
};
/** Waits for a text in the page's frame, across the frame being replaced by the next page. */
const textIn = async (frame: () => Frame, selector: string, text: string, timeout = 5000) => {
  for (const started = performance.now(); performance.now() - started < timeout; await Bun.sleep(100))
    if (
      (await frame()
        ?.textContent(selector, { timeout: 200 })
        .catch(() => null)) === text
    )
      return;
  throw new Error(`"${text}" did not appear in ${selector}`);
};
const settledHeight = (page: Page) =>
  page.evaluate(() => Number.parseFloat(document.querySelector<HTMLIFrameElement>("iframe[data-code-page-frame]")!.style.height));

test("a frame that connects before its first load keeps the same document", async () => {
  const style = Promise.withResolvers<Route>();
  const client = Promise.withResolvers<Route>();
  state.pages.set(
    "/",
    `<script>console.debug("frame-listening")</script><link rel="stylesheet" media="print" href="http://127.0.0.1:${server.port}/public/code-kit/first-load.css"><p id="same">Same page</p>`,
  );
  const page = await browser.newPage({ viewport: { width: 1024, height: 800 } });
  await page.route("**/public/code-kit/first-load.css", (route) => style.resolve(route));
  await page.route("**/client.js", (route) => client.resolve(route));
  // The body script runs after the real bridge registered its listener in the head.
  const listening = page.waitForEvent("console", { predicate: (message) => message.text() === "frame-listening" });
  try {
    await page.goto(`http://127.0.0.1:${server.port}/code/${codeId}/`, { waitUntil: "commit" });
    const heldStyle = await style.promise;
    await listening;
    await (await client.promise).continue();
    await page.evaluate(() => document.documentElement.classList.replace("light", "dark"));
    const inner = page.frameLocator("iframe[data-code-page-frame]").frameLocator("iframe");
    // The theme round trip proves the real bridge is connected before the first load.
    // A print stylesheet holds load open without blocking scripts or rendering.
    await inner.locator('html[data-theme="dark"]').waitFor({ state: "attached" });
    const frame = () => page.frames().find((candidate) => candidate.parentFrame() && candidate.parentFrame() !== page.mainFrame())!;
    await frame().evaluate(() => {
      document.documentElement.dataset.sameDocument = "yes";
    });
    await heldStyle.fulfill({ contentType: "text/css", body: "" });
    await page.waitForLoadState("load");
    await inner.locator("#same").waitFor();
    expect(await inner.locator("html").getAttribute("data-same-document")).toBe("yes");
    expect(state.seen.filter((request) => request.method === "GET" && request.path === "/")).toHaveLength(1);
    // A later reload must still ask the route again.
    state.pages.set("/", '<p id="same">Reloaded</p>');
    await page.unroute("**/public/code-kit/first-load.css");
    await frame().evaluate(() => {
      const refresh = document.createElement("meta");
      refresh.httpEquiv = "refresh";
      refresh.content = "0";
      document.head.append(refresh);
    });
    await textIn(frame, "#same", "Reloaded");
    expect(state.seen.filter((request) => request.method === "GET" && request.path === "/")).toHaveLength(2);
  } finally {
    await page.close();
  }
}, 20_000);

test("a page that stays open while an update removes its font files still shows icons for the first time", async () => {
  // `k2-ui` asks for the kit with its icons, under the policy that every Code page has.
  const { page, frame } = await open('<meta name="k2-ui"><p id="same"><i class="ti ti-home"></i> Same page</p>');
  const gone: string[] = [];
  try {
    await frame().evaluate(() => document.fonts.ready);
    await page.route(versionedIconFont, (route) => {
      gone.push(route.request().url());
      return route.fulfill({ status: 404, headers: { "Access-Control-Allow-Origin": "*" }, body: "" });
    });
    expect(await showIcons(frame(), lateIcons)).toEqual(lateIcons.map(() => true));
    expect(gone.length).toBeGreaterThan(1);
  } finally {
    await page.close();
  }
}, 30_000);

test("an island that binds after the wrapper finishes loading still asks the route on reload", async () => {
  const client = Promise.withResolvers<Route>();
  state.pages.set("/", '<p id="same">First answer</p>');
  const page = await browser.newPage({ viewport: { width: 1024, height: 800 } });
  // A parser-blocking client can also hold child srcdoc loading in WebKit. Defer this island's entry.
  await page.route(
    `**/code/${codeId}/`,
    async (route) => {
      const response = await route.fetch();
      await route.fulfill({
        response,
        body: (await response.text()).replace('<script src="/client.js">', '<script defer src="/client.js">'),
      });
    },
    { times: 1 },
  );
  await page.route("**/client.js", (route) => client.resolve(route));
  try {
    await page.goto(`http://127.0.0.1:${server.port}/code/${codeId}/`, { waitUntil: "commit" });
    const heldClient = await client.promise;
    await page.waitForFunction(
      () => document.querySelector<HTMLIFrameElement>("iframe[data-code-page-frame]")?.contentDocument?.readyState === "complete",
    );
    await heldClient.continue();
    await page.waitForLoadState("load");
    await page.evaluate(() => document.documentElement.classList.replace("light", "dark"));
    const inner = page.frameLocator("iframe[data-code-page-frame]").frameLocator("iframe");
    // The theme round trip proves the late island has connected to the existing document.
    await inner.locator('html[data-theme="dark"]').waitFor({ state: "attached" });
    expect(await inner.locator("#same").textContent()).toBe("First answer");
    expect(state.seen.filter((request) => request.method === "GET" && request.path === "/")).toHaveLength(1);
    const frame = () => page.frames().find((candidate) => candidate.parentFrame() && candidate.parentFrame() !== page.mainFrame())!;
    state.pages.set("/", '<p id="same">Second answer</p>');
    await frame().evaluate(() => {
      const refresh = document.createElement("meta");
      refresh.httpEquiv = "refresh";
      refresh.content = "0";
      document.head.append(refresh);
    });
    await textIn(frame, "#same", "Second answer");
    expect(state.seen.filter((request) => request.method === "GET" && request.path === "/")).toHaveLength(2);
  } finally {
    await page.close();
  }
}, 20_000);

test("the frame grows and shrinks with its content", async () => {
  const { page, frame } = await open(
    '<title>Tall</title><style>body{margin:16px}</style><div id="box" style="height:1200px"></div>' +
      "<button id=\"shrink\" onclick=\"document.getElementById('box').style.height='200px'\">Shrink</button>",
  );
  try {
    expect(await settledHeight(page)).toBeGreaterThanOrEqual(1200);
    await frame().click("#shrink");
    await page.waitForFunction(() => Number.parseFloat(document.querySelector<HTMLIFrameElement>("iframe")!.style.height) < 400);
    expect(await settledHeight(page)).toBeGreaterThan(200);
  } finally {
    await page.close();
  }
}, 20_000);

test("fetch works as on any page against this Code's routes, as the viewer, and fails like the network everywhere else", async () => {
  state.pages.set("/fragment", "<p>Fragment</p>");
  const { page, frame } = await open(
    `<title>Data</title><p id="out"></p><script type="module">
      const data = await (await fetch("./data")).json();
      const echo = await (await fetch("echo", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ a: 1 }) })).json();
      const form = new FormData(); form.set("name", "Lea");
      const posted = await (await fetch("./echo", { method: "POST", body: form })).json();
      const html = await fetch("./fragment");
      const moved = await fetch("./moved");
      const foreign = await fetch("/code/c_other/data").then(() => "reached", (error) => error.name);
      const site = await fetch("https://example.com/").then(() => "reached", (error) => error.name);
      const controller = new AbortController();
      const aborted = fetch("./data", { signal: controller.signal }).then(() => "reached", (error) => error.name);
      controller.abort();
      document.getElementById("out").textContent = JSON.stringify({
        data, echo, posted, html: [html.headers.get("content-type"), await html.text()],
        moved: [moved.redirected, new URL(moved.url).pathname], foreign, site, aborted: await aborted,
      });
    </script>`,
  );
  try {
    await frame().waitForFunction(() => document.getElementById("out")?.textContent !== "");
    expect(JSON.parse((await frame().textContent("#out"))!)).toEqual({
      data: { rows: [{ name: "<b>Chair</b>" }] },
      echo: { method: "POST", body: '{"a":1}' },
      posted: { method: "POST", body: "name=Lea" },
      html: ["text/html; charset=utf-8", "<p>Fragment</p>"],
      moved: [true, `/code/${codeId}/second`],
      foreign: "TypeError",
      site: "TypeError",
      aborted: "AbortError",
    });
    const data = state.seen.filter((seen) => seen.path === "/data");
    expect(data[0]).toEqual({ method: "GET", path: "/data", csrf, marker: "raw", body: "" });
    expect(state.seen.some((seen) => seen.path.includes("c_other"))).toBe(false);
  } finally {
    await page.close();
  }
}, 20_000);

test("even with a script grant the frame reaches no network of its own: no image, font, media, form, popup or navigation elsewhere", async () => {
  const leak = `http://127.0.0.1:${internet.port}`;
  const { page, frame } = await open(
    `<title>Leak</title><p id="done"></p>
    <form id="direct" method="post" action="${leak}/form"><input name="x" value="1"></form>
    <video src="${leak}/video"></video><audio src="${leak}/audio"></audio>
    <style>@font-face { font-family: Leak; src: url("${leak}/font-css") } p { font-family: Leak }</style>
    <script>
      navigator.sendBeacon?.("${leak}/beacon", "x");
      new FontFace("Leak2", "url(${leak}/font)").load().catch(() => {});
      HTMLFormElement.prototype.requestSubmit.call(document.getElementById("direct"));
      try { window.open("${leak}/open"); } catch {}
      try { top.location.href = "${leak}/top"; } catch {}
      try { parent.location.href = "${leak}/parent"; } catch {}
      const image = new Image(); image.src = "${leak}/image"; document.body.append(image);
      const style = document.createElement("link"); style.rel = "stylesheet"; style.href = "${leak}/style"; document.head.append(style);
      try { new WebSocket("ws://127.0.0.1:${internet.port}/socket"); } catch {}
      try { new EventSource("${leak}/events"); } catch {}
      setTimeout(() => { document.getElementById("done").textContent = "tried"; }, 200);
    </script>`,
  );
  try {
    await frame().waitForFunction(() => document.getElementById("done")?.textContent === "tried");
    await frame()
      .evaluate((url) => {
        location.href = `${url}/navigate`;
      }, leak)
      .catch(() => {});
    await page.waitForTimeout(300);
    expect(state.leaks).toEqual([]);
    expect(page.url()).toBe(`http://127.0.0.1:${server.port}/code/${codeId}/`);
    const reach = await frame()
      .evaluate(() => {
        try {
          return String(parent.parent.document.title);
        } catch {
          return "blocked";
        }
      })
      .catch(() => "blocked");
    expect(reach).toBe("blocked");
  } finally {
    await page.close();
  }
}, 20_000);

test("the frame follows the Cloud's theme without a reload", async () => {
  const { page, frame } = await open("<title>Theme</title><p>Hello</p>");
  try {
    expect(await frame().evaluate(() => document.documentElement.dataset.theme)).toBe("light");
    await page.evaluate(() => document.documentElement.classList.replace("light", "dark"));
    await frame().waitForFunction(() => document.documentElement.dataset.theme === "dark");
  } finally {
    await page.close();
  }
}, 20_000);

test("forms and links behave as on any site: validation, POST, redirect, GET query, location and Back", async () => {
  state.pages.set("POST", '<title>Saved</title><p id="saved">Saved</p><a id="next" href="./moved">Next</a>');
  state.pages.set("/second", '<title>Second</title><p id="second">Second page</p><a id="go" href="third?x=1">Go</a>');
  state.pages.set(
    "/third",
    '<title>Third</title><p id="third">Third</p><form id="search" action="./second"><input name="q" value="lamp"><button>Search</button></form>',
  );
  const { page, frame } = await open(
    '<title>Form</title><form method="post" action="./save"><input name="title" required><button id="send">Save</button></form>',
  );
  try {
    // An empty required field: the browser refuses, and nothing is sent.
    await frame().click("#send");
    await page.waitForTimeout(200);
    expect(state.seen.filter((seen) => seen.method === "POST")).toEqual([]);
    await frame().fill('input[name="title"]', "Chair & table");
    await frame().click("#send");
    await page.waitForFunction(() => document.querySelector("iframe")?.title === "Saved");
    expect(state.seen.find((seen) => seen.method === "POST")).toEqual({
      method: "POST",
      path: "/save",
      csrf,
      marker: "frame",
      body: "title=Chair+%26+table",
    });
    expect(new URL(page.url()).pathname).toBe(`/code/${codeId}/`);
    expect(await page.title()).toBe("Saved · Cloud");
    await frame().click("#next");
    await page.waitForFunction(() => document.querySelector("iframe")?.title === "Second");
    expect(new URL(page.url()).pathname).toBe(`/code/${codeId}/second`);
    // A relative link resolves against the page shown now, as in a browser.
    await frame().click("#go");
    await page.waitForFunction(() => document.querySelector("iframe")?.title === "Third");
    expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe(`/code/${codeId}/third?x=1`);
    // A GET form puts its fields into the address.
    await frame().click("#search button");
    await page.waitForFunction(() => document.querySelector("iframe")?.title === "Second");
    expect(new URL(page.url()).search).toBe("?q=lamp");
    await page.evaluate(() => history.back());
    await page.waitForFunction(() => document.querySelector("iframe")?.title === "Third");
  } finally {
    await page.close();
  }
}, 30_000);

test("a refresh meta tag asks the route again after its seconds, as a browser would", async () => {
  const { page, frame } = await open('<title>Poll</title><p id="n">first</p><meta http-equiv="refresh" content="1">');
  try {
    state.pages.set("/", '<title>Poll</title><p id="n">second</p><meta http-equiv="refresh" content="1">');
    await textIn(frame, "#n", "second");
    await page.waitForTimeout(2500);
    expect(state.seen.filter((seen) => seen.path === "/" && seen.marker === "frame").length).toBeGreaterThanOrEqual(2);
  } finally {
    await page.close();
  }
}, 20_000);

test("a link to a file route saves the file under the route's name", async () => {
  const { page, frame } = await open('<title>Export</title><a id="export" href="./export.csv">Export</a>');
  try {
    const download = page.waitForEvent("download");
    await frame().click("#export");
    const saved = await download;
    // Native downloads use the browser's filename sanitization; WebKit replaces spaces with underscores.
    expect(saved.suggestedFilename()).toBe(browser.browserType().name() === "webkit" ? "orders_export.csv" : "orders export.csv");
    expect(await saved.failure()).toBeNull();
    const path = join(root, "orders-export.csv");
    await saved.saveAs(path);
    expect((await Bun.file(path).text()).split("\n")).toHaveLength(100_002);
    expect(state.seen.filter((request) => request.path === "/export.csv")).toHaveLength(1);
    expect(state.seen.some((request) => request.path === "/~download/export")).toBe(true);
    expect(await page.locator("iframe").first().getAttribute("title")).toBe("Export");
  } finally {
    await page.close();
  }
}, 20_000);

test("a file failure after headers is a failed native download", async () => {
  const { page, frame } = await open('<title>Export</title><a id="export" href="./failed.csv">Export</a>');
  try {
    const pending = page.waitForEvent("download");
    await frame().click("#export");
    const download = await pending;
    expect(failDownload).toBeDefined();
    failDownload!();
    expect(await download.failure()).not.toBeNull();
  } finally {
    failDownload?.();
    failDownload = undefined;
    await page.close();
  }
}, 20_000);

test("a page fetch of a large file fails with the existing answer bound", async () => {
  const { page, frame } = await open(
    '<title>Fetch</title><p id="out"></p><script type="module">document.getElementById("out").textContent = await fetch("./big.csv").then(() => "unexpected success", error => error.message);</script>',
  );
  try {
    await textIn(frame, "#out", "code_answer_too_large");
  } finally {
    await page.close();
  }
}, 20_000);

test("confirm() and alert() are Cloud's dialogs naming the page; the browser's own never open, and a yes repeats the action", async () => {
  state.pages.set("POST", "<title>Deleted</title><p>Deleted</p>");
  const { page, frame } = await open(
    `<title>Confirm</title>
    <form method="post" action="./delete" onsubmit="return confirm('Delete order A1?')"><button id="send">Delete</button></form>`,
  );
  const native: string[] = [];
  page.on("dialog", (dialog) => {
    native.push(dialog.message());
    void dialog.dismiss();
  });
  try {
    const dialog = page.getByRole("dialog");
    // No: nothing is sent.
    await frame().click("#send");
    await dialog.waitFor();
    expect(await dialog.textContent()).toContain("Delete order A1?");
    expect(await dialog.textContent()).toContain("From the Code page “Confirm”");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await page.waitForTimeout(200);
    expect(state.seen.filter((seen) => seen.method === "POST")).toEqual([]);
    // Yes: the submit runs again, now with confirm() true, and the form is sent once.
    await frame().click("#send");
    await dialog.getByRole("button", { name: "OK" }).click();
    await page.waitForFunction(() => document.querySelector("iframe")?.title === "Deleted");
    expect(state.seen.filter((seen) => seen.method === "POST")).toHaveLength(1);
    expect(native).toEqual([]);
  } finally {
    await page.close();
  }
}, 20_000);

test("a yes approves only the request that was asked about: a form changed before or after the answer sends nothing", async () => {
  state.pages.set("POST", "<title>Deleted</title><p>Deleted</p>");
  const form = (extra = "") =>
    `<title>Bound</title>
    <form id="form" method="post" action="./delete" onsubmit="if (!confirm('Delete order A1?')) return false;${extra}">
      <input name="id" value="A1"><button id="send">Delete</button></form>`;
  const cases: { name: string; extra?: string; change?: string; posts?: string[] }[] = [
    // The page changes the form while Cloud asks.
    {
      name: "changed while asking",
      change: "document.getElementById('form').action = './delete-other'; document.querySelector('[name=id]').value = 'B2';",
    },
    // The page changes the form after confirm() returned true, in the same handler.
    { name: "changed after the answer", extra: " this.action = './delete-other'; this.elements.id.value = 'B2';" },
    // The page sends another request of its own while the yes is being replayed.
    {
      name: "another submit during the replay",
      extra: " if (!window.again) { window.again = 1; document.getElementById('other').requestSubmit(); }",
      posts: ["/delete id=A1"],
    },
    // A refused send does not turn the check off: a second form.submit() of the same repeat is refused too.
    { name: "changed, then submitted twice", extra: " this.elements.id.value = 'B2'; this.submit(); this.submit(); return false;" },
    // The yes is used once: the same request sent twice in the repeat goes out once.
    { name: "submitted twice unchanged", extra: " this.submit(); this.submit(); return false;", posts: ["/delete id=A1"] },
  ];
  for (const each of cases) {
    state.seen.length = 0;
    const { page, frame } = await open(
      form(each.extra) +
        `<form id="other" method="post" action="./delete-other" onsubmit="return confirm('Delete order A1?')"><input name="id" value="B2"></form>`,
    );
    try {
      const dialog = page.getByRole("dialog");
      await frame().click("#send");
      await dialog.waitFor();
      if (each.change) await frame().evaluate((code) => new Function(code)(), each.change);
      await dialog.getByRole("button", { name: "OK" }).click();
      await page.waitForTimeout(400);
      const posts = state.seen.filter((seen) => seen.method === "POST");
      expect({ name: each.name, posts: posts.map((seen) => `${seen.path} ${seen.body}`) }).toEqual({
        name: each.name,
        posts: each.posts ?? [],
      });
      // Nothing went out: Cloud says so. A repeat whose approved request went out once needs no notice.
      if (!each.posts?.length) await page.locator(".k2b-toast", { hasText: "changed" }).waitFor();
    } finally {
      await page.close();
    }
  }
}, 40_000);

test("alert() is a Cloud notice naming the page, and prompt() answers nothing", async () => {
  const { page, frame } = await open(
    `<title>Tell</title><button id="tell" onclick="alert('Saved for later'); document.getElementById('asked').textContent = String(prompt('Name?'))">Tell</button><p id="asked"></p>`,
  );
  const native: string[] = [];
  page.on("dialog", (dialog) => {
    native.push(dialog.message());
    void dialog.dismiss();
  });
  try {
    await frame().click("#tell");
    await page.locator(".k2b-toast", { hasText: "Saved for later" }).waitFor();
    expect(await page.locator(".k2b-toast", { hasText: "Saved for later" }).textContent()).toContain("From the Code page “Tell”");
    expect(await frame().textContent("#asked")).toBe("null");
    expect(native).toEqual([]);
  } finally {
    await page.close();
  }
}, 20_000);

test("messages outside the contract change nothing, and a page cannot speak for Cloud on the window", async () => {
  const { page, frame } = await open(
    `<title>Spoof</title><p id="done"></p><script>
      addEventListener("message", (event) => {
        const port = event.ports?.[0];
        if (!port) return;
        port.addEventListener("message", ({ data }) => {
          if (data.type === "result" && data.id === 1 && data.error === "code_message_refused")
            document.getElementById("done").textContent = "sent";
        });
        port.start();
        port.postMessage({ type: "ready" });
        parent.parent.postMessage({ type: "navigate", url: location.href }, "*");
        // The refused fetch acknowledges only the preceding invalid messages sent on this port.
        for (const message of [{ type: "height", px: 1e9 }, { type: "toast", text: "x", tone: "ok" }, { type: "fetch", id: 1, url: "x", method: "TRACE" }])
          port.postMessage(message);
      });
      document.getElementById("done").dataset.listening = "yes";
    </script>`,
    '#done[data-listening="yes"]',
  );
  try {
    await frame().waitForFunction(() => document.getElementById("done")?.textContent === "sent");
    expect(await settledHeight(page)).toBeLessThan(1000);
    expect(await page.locator(".k2b-toast").count()).toBe(0);
  } finally {
    await page.close();
  }
}, 20_000);

test("a refused form request is said outside the frame, never silently", async () => {
  const { page, frame } = await open('<title>Refuse</title><form method="post" action="./refuse"><button id="send">Send</button></form>');
  try {
    await frame().click("#send");
    await page.locator(".k2b-toast").first().waitFor();
    expect(await page.locator(".k2b-toast").first().textContent()).toContain("This page is out of date.");
  } finally {
    await page.close();
  }
}, 20_000);

test("the optional kit styles the page on v2 tokens in both themes", async () => {
  const { page, frame } = await open(
    `<title>Kit</title><main class="page"><h1>Kit</h1><button class="btn primary" id="primary">Save</button>
      <span class="badge" data-tone="ok" id="badge">Paid</span></main>`,
  );
  try {
    const look = () =>
      frame().evaluate(() => ({
        primary: getComputedStyle(document.getElementById("primary")!).backgroundColor,
        badge: getComputedStyle(document.getElementById("badge")!).color,
        surface: getComputedStyle(document.body).backgroundColor,
        font: getComputedStyle(document.body).fontFamily,
      }));
    expect(await look()).toMatchObject({ primary: "rgb(37, 99, 235)", badge: "rgb(4, 120, 87)", surface: "rgb(255, 255, 255)" });
    expect((await look()).font).toContain("Onest");
    await page.evaluate(() => document.documentElement.classList.replace("light", "dark"));
    await frame().waitForFunction(() => getComputedStyle(document.body).backgroundColor === "rgb(17, 21, 27)");
    expect((await look()).badge).toBe("rgb(110, 231, 183)");
  } finally {
    await page.close();
  }
}, 30_000);

test("the frame's own navigation never reaches another Code or another page of the Cloud: a blocked navigation sends no request", async () => {
  for (const target of [
    `/code/c_other/receive?secret=1`,
    "/admin",
    "/app/assistant/receive?secret=4",
    `/redirect`,
    `http://127.0.0.1:${internet.port}/receive?secret=5`,
  ]) {
    const { page, frame } = await open("<title>Navigate</title><p>Here</p>");
    try {
      await frame()
        .evaluate((url) => {
          location.href = url;
        }, target)
        .catch(() => {});
      await page.waitForTimeout(300);
      expect(page.url()).toBe(`http://127.0.0.1:${server.port}/code/${codeId}/`);
    } finally {
      await page.close();
    }
  }
  expect(state.seen.filter((seen) => /receive|admin|redirect|\/app\//.test(seen.path))).toEqual([]);
  expect(state.leaks).toEqual([]);
}, 30_000);

test("another site opens only behind Cloud's question, one at a time, and refused addresses stay bounded", async () => {
  const { page, frame } = await open(
    '<title>Links</title><p id="done"></p>' +
      Array.from(
        { length: 30 },
        (_, i) => `<a class="site" href="https://example.com/${i}">Site</a><a class="nowhere" href="javascript:${i}">No</a>`,
      ).join("") +
      '<script>for (const link of document.querySelectorAll("a")) link.click(); document.getElementById("done").textContent = "sent";</script>',
  );
  try {
    await frame().waitForFunction(() => document.getElementById("done")?.textContent === "sent");
    const dialog = page.getByRole("dialog");
    await dialog.first().waitFor();
    await page.waitForTimeout(300);
    expect(await dialog.count()).toBe(1);
    expect(await dialog.textContent()).toContain("example.com");
    expect(await dialog.textContent()).toContain("From the Code page “Links”");
    expect(await page.locator(".k2b-toast").count()).toBeLessThanOrEqual(10);
  } finally {
    await page.close();
  }
}, 20_000);

test("no nested frame loads inside a page, however the page makes it: no second window gets peer connections", async () => {
  // Each way a page can put a frame into its document; a nested frame that loaded would say so to its parent.
  const nested = "<script>parent.postMessage('nested:' + typeof RTCPeerConnection, '*')<\\/script>";
  const attr = nested.replaceAll('"', "&quot;");
  const quoted = nested.replaceAll("'", "\\'");
  const ways = [
    `<iframe srcdoc="${attr}"></iframe>`,
    `<object data="data:text/html,x"></object><embed src="data:text/html,x">`,
    `<script>const f = document.createElement("iframe"); f.srcdoc = "${nested}"; document.body.append(f);</script>`,
    `<script>document.write('<iframe srcdoc="${quoted}"></iframe>')</script>`,
    `<div id="d"></div><script>document.getElementById("d").innerHTML = '<iframe srcdoc="${quoted}"></iframe>';</script>`,
    `<div id="h"></div><script>document.getElementById("h").attachShadow({ mode: "closed" }).innerHTML = '<iframe srcdoc="${quoted}"></iframe>';</script>`,
    `<div><template shadowrootmode="closed"><iframe srcdoc="${attr}"></iframe></template></div>`,
    `<div><template SHADOWROOTMODE="open"><iframe srcdoc="${attr}"></iframe></template></div>`,
    `<div id="u"></div><script>document.getElementById("u").setHTMLUnsafe('<div><template shadowrootmode="closed"><iframe srcdoc="${quoted.replaceAll('"', "&quot;")}"></iframe></template></div>');</script>`,
    `<script>const parsed = Document.parseHTMLUnsafe('<div><template shadowrootmode="closed"><iframe srcdoc="${quoted.replaceAll('"', "&quot;")}"></iframe></template></div>'); document.body.append(document.adoptNode(parsed.body.firstChild));</script>`,
  ];
  const { page, frame } = await open(
    `<title>Nested</title><p id="done"></p><script>addEventListener("message", (event) => { if (typeof event.data === "string") window.heard = (window.heard ?? []).concat(event.data); });</script>` +
      ways.join("") +
      `<script>setTimeout(() => { document.getElementById("done").textContent = "settled"; }, 400);</script>`,
  );
  try {
    await frame().waitForFunction(() => document.getElementById("done")?.textContent === "settled");
    expect(await frame().evaluate(() => (window as unknown as { heard?: string[] }).heard ?? [])).toEqual([]);
    // The Cloud page, its wrapper and the page's own frame, nothing below it.
    expect(page.frames()).toHaveLength(3);
    expect(await frame().locator("iframe, object, embed").count()).toBe(0);
  } finally {
    await page.close();
  }
}, 30_000);

test("without a script grant only Cloud's script runs: the page's scripts and handlers stay inert, links and forms still work", async () => {
  state.scripts = false;
  state.pages.set("/next", "<title>Next</title><p id='next'>Next page</p>");
  const { page, frame } = await open(
    `<title>Plain</title><main class="page"><h1>Plain</h1>
      <p id="script">untouched</p>
      <button id="handler" onclick="window.ran = (window.ran ?? []).concat('handler')">Press</button>
      <script>window.ran = (window.ran ?? []).concat("script");</script>
      <script type="module">window.ran = (window.ran ?? []).concat("module");</script>
      <svg onload="window.ran = (window.ran ?? []).concat('svg')" width="1" height="1"></svg>
      <img alt="" src="data:,x" onerror="window.ran = (window.ran ?? []).concat('image')">
      <iframe srcdoc="&lt;script&gt;window.ran = ['nested'];&lt;/script&gt;"></iframe>
      <a id="javascript" href="javascript:window.ran = ['link']">Run</a>
      <a id="link" href="./next">Next</a></main>`,
  );
  try {
    // Cloud's hashed script runs: the frame got its height.
    expect(await settledHeight(page)).toBeGreaterThan(0);
    await frame().click("#handler");
    await frame().click("#javascript");
    await page.waitForTimeout(300);
    for (const each of page.frames()) expect(await each.evaluate(() => (window as unknown as { ran?: string[] }).ran ?? [])).toEqual([]);
    expect(await frame().textContent("#script")).toBe("untouched");
    expect(await page.locator("[data-code-page-host][data-scripts]").count()).toBe(0);
    await frame().click("#link");
    await textIn(frame, "#next", "Next page");
    expect(page.url()).toBe(`http://127.0.0.1:${server.port}/code/${codeId}/next`);
  } finally {
    await page.close();
  }
}, 30_000);

test("with a script grant the page's scripts run, and the label outside the frame says so", async () => {
  const { page, frame } = await open(
    '<title>Granted</title><p id="script">untouched</p><script>document.getElementById("script").textContent = "script ran";</script>',
  );
  try {
    expect(await frame().textContent("#script")).toBe("script ran");
    expect(await page.locator("[data-code-page-host][data-scripts]").count()).toBe(1);
  } finally {
    await page.close();
  }
}, 20_000);

test("the built HTML kit styles native buttons and upgrades fields only with a script grant", async () => {
  state.pages.set("POST", "<title>Saved</title><p>Saved</p>");
  const body = `<form method="post" action="./save"><label class="k2-field">Note<input class="k2-input"></label><k2-select name="place" label="Place"><option selected>North</option></k2-select><button class="k2-btn" data-variant="primary">Save</button></form>`;
  for (const scripts of [true, false]) {
    state.scripts = scripts;
    const { page, frame } = await open(body);
    try {
      expect(
        await frame()
          .locator("form > button")
          .evaluate((el) => getComputedStyle(el).height),
      ).toBe("36px");
      expect(
        await frame()
          .locator("form > label")
          .evaluate((el) => getComputedStyle(el).alignSelf),
      ).toBe("stretch");
      expect(await frame().evaluate(() => !!customElements.get("k2-select"))).toBe(scripts);
      expect(await frame().evaluate(() => new FormData(document.forms[0]!).get("place"))).toBe(scripts ? "North" : null);
      await page.evaluate(() => document.documentElement.classList.replace("light", "dark"));
      await frame().waitForFunction(() => document.documentElement.classList.contains("dark"));
      if (scripts) {
        await frame().click("form > button");
        await page.waitForFunction(() => document.querySelector("iframe")?.title === "Saved");
        expect(state.seen.find((seen) => seen.method === "POST")?.body).toBe("place=North");
      }
      expect(state.leaks).toEqual([]);
    } finally {
      await page.close();
    }
  }
}, 30000);

test("a page sends one selected file through its own fetch proxy without converting binary to text", async () => {
  const { page, frame } = await open(`<title>Upload</title><p id="out"></p><script type="module">
 const bytes = new Uint8Array(70000);
 bytes[0]=255; bytes[69999]=128;
 const file=new File([bytes],"image.png",{type:"image/png"});
 const form=new FormData();form.append("file",file);
 const result=[];
 for(const body of [file,form]){
 const res=await fetch("./upload",{method:"POST",body});
 result.push(await res.json());
 }
 form.append("extra","do not silently discard");
 result.push(await fetch("./upload",{method:"POST",body:form}).then(()=>"sent",e=>e.name));
 document.getElementById("out").textContent=JSON.stringify(result);
 </script>`);
  try {
    await frame().waitForFunction(() => document.getElementById("out")?.textContent !== "");
    const expected = { size: 70000, first: 255, last: 128, csrf: true, type: "application/octet-stream" };
    expect(JSON.parse((await frame().textContent("#out"))!)).toEqual([expected, expected, "TypeError"]);
  } finally {
    await page.close();
  }
}, 20000);
