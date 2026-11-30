import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { codeFrameDocument } from "@k2b/cloud/code";
import type { Browser, Frame, Page } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { launchBrowser } from "../../../ui/test/browser";
import { registerSsrTestPlugin } from "../../../ui/test/ssr-test-plugin";

// The real host and bridge in Chromium: the server's page with its sandboxed frame, the bridge island that answers
// the frame, and every request the frame makes through it. A second origin stands in for the internet.
const root = mkdtempSync(join(tmpdir(), "core-code-page-frame-browser-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { default: CodePageHost } = await import("./PageHost");
const codeId = "c_frame";
const csrf = "session-bound";

type Seen = { method: string; path: string; csrf: string | null; marker: string | null; body: string };
const state = { pages: new Map<string, string>(), seen: [] as Seen[], leaks: [] as string[] };
const frameAnswer = (body: string) =>
  Response.json(
    { document: codeFrameDocument({ body, locale: "en", theme: "light" }), title: titleOf(body), csrf },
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
      document: codeFrameDocument({ body, locale: "en", theme: "light" }),
      title,
      codeId,
      csrf,
      locale: "en",
      provenance: { label: { kind: "anonymous" }, version: "v".repeat(32), path: "/", cloudName: "Probe Cloud" },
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
  const ui = resolve(import.meta.dir, "../../../ui");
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
      const path = url.pathname.slice(`/code/${codeId}`.length) || "/";
      state.seen.push({
        method: request.method,
        path: path + url.search,
        csrf: request.headers.get("X-Code-CSRF"),
        marker: request.headers.get("X-Code-Page"),
        body: await request.text(),
      });
      if (path === "/data") return Response.json({ rows: [{ name: "<b>Chair</b>" }] });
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
      // As hosting answers: no frame policy of its own on the Cloud page, so the wrapper alone keeps the frame in place.
      return new Response(hostDocument(page), { headers: { "Content-Type": "text/html" } });
    },
  });
  browser = await launchBrowser();
}, 120_000);
afterAll(async () => {
  await browser?.close();
  await server?.stop(true);
  await internet?.stop(true);
});
beforeEach(() => {
  state.pages.clear();
  state.seen.length = 0;
  state.leaks.length = 0;
});

/** Opens the page's home with the bridge running, and returns the frame once the bridge answered it. */
const open = async (home: string): Promise<{ page: Page; frame: () => Frame }> => {
  state.pages.set("/", home);
  const page = await browser.newPage({ viewport: { width: 1024, height: 800 } });
  await page.goto(`http://127.0.0.1:${server.port}/code/${codeId}/`);
  // The page's frame sits inside the Cloud's wrapper: the frame whose parent is not the Cloud page itself.
  const frame = () => page.frames().find((candidate) => candidate.parentFrame() && candidate.parentFrame() !== page.mainFrame())!;
  await page.waitForFunction(() => document.querySelector<HTMLIFrameElement>("iframe[data-code-page-frame]")?.style.height !== "");
  return { page, frame };
};
const settledHeight = (page: Page) =>
  page.evaluate(() => Number.parseFloat(document.querySelector<HTMLIFrameElement>("iframe[data-code-page-frame]")!.style.height));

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

test("cloud.fetch reaches only this Code's routes, as the viewer with the session's token", async () => {
  const { page, frame } = await open(
    `<title>Data</title><p id="out"></p><script type="module">
      const out = document.getElementById("out");
      const rows = await (await cloud.fetch("/data")).json();
      const foreign = await cloud.fetch("/code/c_other/data").then(() => "reached", error => error.code);
      const scheme = await cloud.fetch("https://evil.example/").then(() => "reached", error => error.code);
      out.textContent = JSON.stringify({ rows, foreign, scheme });
    </script>`,
  );
  try {
    await frame().waitForFunction(() => document.getElementById("out")?.textContent !== "");
    expect(JSON.parse((await frame().textContent("#out"))!)).toEqual({
      rows: { rows: [{ name: "<b>Chair</b>" }] },
      foreign: "code_foreign_path",
      scheme: "code_foreign_path",
    });
    const data = state.seen.filter((seen) => seen.path === "/data");
    expect(data).toEqual([{ method: "GET", path: "/data", csrf, marker: "frame", body: "" }]);
    expect(state.seen.some((seen) => seen.path.includes("c_other"))).toBe(false);
  } finally {
    await page.close();
  }
}, 20_000);

test("the frame reaches no network of its own: fetch, images, beacons and navigation stay blocked", async () => {
  const leak = `http://127.0.0.1:${internet.port}`;
  const { page, frame } = await open(
    `<title>Leak</title><p id="done"></p><script>
      fetch("${leak}/fetch").catch(() => {});
      navigator.sendBeacon?.("${leak}/beacon", "x");
      const image = new Image(); image.src = "${leak}/image"; document.body.append(image);
      const style = document.createElement("link"); style.rel = "stylesheet"; style.href = "${leak}/style"; document.head.append(style);
      try { new WebSocket("ws://127.0.0.1:${internet.port}/socket"); } catch {}
      try { new RTCPeerConnection({ iceServers: [{ urls: "stun:127.0.0.1:${internet.port}" }] }); } catch {}
      window.peer = typeof RTCPeerConnection;
      setTimeout(() => { document.getElementById("done").textContent = "tried"; }, 200);
    </script>`,
  );
  try {
    await frame().waitForFunction(() => document.getElementById("done")?.textContent === "tried");
    expect(await frame().evaluate(() => (window as unknown as { peer: string }).peer)).toBe("undefined");
    // The page tries to take the whole frame elsewhere; the Cloud page's frame-src keeps it on its document.
    await frame()
      .evaluate((url) => {
        location.href = `${url}/navigate`;
      }, leak)
      .catch(() => {});
    await page.waitForTimeout(300);
    expect(state.leaks).toEqual([]);
    expect(page.url()).toBe(`http://127.0.0.1:${server.port}/code/${codeId}/`);
    // The page cannot reach the Cloud page either: its origin is opaque.
    const reach = await frame()
      .evaluate(() => {
        try {
          return String(parent.document.title);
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
    expect(await frame().evaluate(() => (window as unknown as { cloud: { theme: string } }).cloud.theme)).toBe("dark");
  } finally {
    await page.close();
  }
}, 20_000);

test("a form sends through the bridge with the token; its page answer replaces the page and a link opens another", async () => {
  state.pages.set("POST", '<title>Saved</title><p id="saved">Saved</p><a id="next" href="/moved">Next</a>');
  state.pages.set("/second", '<title>Second</title><p id="second">Second page</p>');
  const { page, frame } = await open(
    '<title>Form</title><form method="post" action="/save"><input name="title" value="Chair &amp; table"><button id="send">Save</button></form>',
  );
  try {
    await frame().click("#send");
    await page.waitForFunction(() => document.querySelector("iframe")?.title === "Saved");
    await frame().waitForSelector("#saved");
    expect(state.seen.find((seen) => seen.method === "POST")).toEqual({
      method: "POST",
      path: "/save",
      csrf,
      marker: "frame",
      body: "title=Chair+%26+table",
    });
    // A POST answered in place keeps its address.
    expect(new URL(page.url()).pathname).toBe(`/code/${codeId}/`);
    expect(await page.title()).toBe("Saved · Cloud");
    // A link follows the redirect to its page, which gets its own address; Back returns.
    await frame().click("#next");
    await page.waitForFunction(() => document.querySelector("iframe")?.title === "Second");
    expect(new URL(page.url()).pathname).toBe(`/code/${codeId}/second`);
    await page.evaluate(() => history.back());
    // Back returns to the page before, not to an earlier document of the frame.
    await page.waitForFunction(() => document.querySelector("iframe")?.title === "Form");
    expect(new URL(page.url()).pathname).toBe(`/code/${codeId}/`);
  } finally {
    await page.close();
  }
}, 20_000);

test("notices and questions are Cloud's, outside the frame, named after the page and bounded", async () => {
  const { page, frame } = await open(
    `<title>Asks</title><p id="answer"></p><script type="module">
      for (let i = 0; i < 40; i++) cloud.toast("Notice " + i);
      document.getElementById("answer").textContent = String(await cloud.confirm("Delete the order?", { confirm: "Delete", tone: "bad" }));
    </script>`,
  );
  try {
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    // Cloud's own words say it is a Code page, which page and whose; the page's words come after.
    expect(await dialog.textContent()).toContain("A Code page asks");
    expect(await dialog.textContent()).toContain("Delete the order?");
    expect(await dialog.textContent()).toContain("From the Code page “Asks” · Self-built page");
    await dialog.getByRole("button", { name: "Delete" }).click();
    await frame().waitForFunction(() => document.getElementById("answer")?.textContent === "true");
    // A page that floods notices reaches the limit, not the viewer's screen.
    const shown = await page.locator(".k2b-toast").count();
    expect(shown).toBeGreaterThan(0);
    expect(shown).toBeLessThanOrEqual(10);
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
        port.postMessage({ type: "ready" });
        for (const message of [{ type: "height", px: 1e9 }, { type: "fetch", id: 1, path: "/data", method: "TRACE" }, { type: "toast", text: "x".repeat(5000), tone: "ok" }])
          port.postMessage(message);
        parent.postMessage({ type: "toast", text: "From the window", tone: "ok" }, "*");
        setTimeout(() => { document.getElementById("done").textContent = "sent"; }, 200);
      });
    </script>`,
  );
  try {
    // Reconnecting hands the page's own listener a port as well; whatever it sends is checked like the kit's.
    await page.evaluate(() => document.querySelector("iframe")!.dispatchEvent(new Event("load")));
    await frame().waitForFunction(() => document.getElementById("done")?.textContent === "sent");
    expect(await settledHeight(page)).toBeLessThan(1000);
    expect(state.seen.filter((seen) => seen.path === "/data")).toEqual([]);
    expect(await page.locator(".k2b-toast").count()).toBe(0);
  } finally {
    await page.close();
  }
}, 20_000);

test("a refused form request is said outside the frame, never silently", async () => {
  const { page, frame } = await open('<title>Refuse</title><form method="post" action="/refuse"><button id="send">Send</button></form>');
  try {
    await frame().click("#send");
    await page.locator(".k2b-toast").first().waitFor();
    expect(await page.locator(".k2b-toast").first().textContent()).toContain("This page is out of date.");
  } finally {
    await page.close();
  }
}, 20_000);

test("the frame's own navigation never reaches another Code: a blocked navigation sends no request", async () => {
  const { page, frame } = await open("<title>Navigate</title><p>Here</p>");
  try {
    for (const target of [
      `/code/c_other/receive?secret=1`,
      `/code/${codeId}/receive?secret=2`,
      "/admin",
      "/app/assistant/receive?secret=4",
      `/redirect`,
      `http://127.0.0.1:${internet.port}/receive?secret=5`,
    ])
      await frame()
        .evaluate((url) => {
          location.href = url;
        }, target)
        .catch(() => {});
    await page.waitForTimeout(300);
    expect(state.seen.filter((seen) => /receive|admin|redirect|\/app\//.test(seen.path))).toEqual([]);
    expect(state.leaks).toEqual([]);
    expect(page.url()).toBe(`http://127.0.0.1:${server.port}/code/${codeId}/`);
  } finally {
    await page.close();
  }
}, 20_000);

test("data-confirm asks in a Cloud dialog first, and a form sends only after a yes", async () => {
  state.pages.set("POST", "<title>Deleted</title><p>Deleted</p>");
  const { page, frame } = await open(
    '<title>Confirm</title><form method="post" action="/delete" data-confirm="Delete order A1?"><button id="send">Delete</button></form>',
  );
  try {
    await frame().click("#send");
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    expect(await dialog.textContent()).toContain("Delete order A1?");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await page.waitForTimeout(200);
    expect(state.seen.filter((seen) => seen.method === "POST")).toEqual([]);
    await frame().click("#send");
    await dialog.waitFor();
    await dialog.getByRole("button", { name: "Confirm" }).click();
    await page.waitForFunction(() => document.querySelector("iframe")?.title === "Deleted");
    expect(state.seen.filter((seen) => seen.method === "POST").map((seen) => seen.path)).toEqual(["/delete"]);
  } finally {
    await page.close();
  }
}, 20_000);

test("refused links count against the notice limit like every other notice", async () => {
  const { page, frame } = await open(
    '<title>Refused</title><p id="done"></p><script>for (let i = 0; i < 40; i++) cloud.open("javascript:" + i); document.getElementById("done").textContent = "sent";</script>',
  );
  try {
    await frame().waitForFunction(() => document.getElementById("done")?.textContent === "sent");
    await page.locator(".k2b-toast").first().waitFor();
    await page.waitForTimeout(200);
    expect(await page.locator(".k2b-toast").count()).toBeLessThanOrEqual(10);
    expect(await page.locator(".k2b-toast").first().textContent()).toContain("From the Code page “Refused”");
  } finally {
    await page.close();
  }
}, 20_000);

test("a page that floods external links gets one question at a time", async () => {
  const { page, frame } = await open(
    '<title>Links</title><p id="done"></p><script>for (let i = 0; i < 30; i++) cloud.open("https://example.com/" + i); document.getElementById("done").textContent = "sent";</script>',
  );
  try {
    await frame().waitForFunction(() => document.getElementById("done")?.textContent === "sent");
    await page.getByRole("dialog").first().waitFor();
    await page.waitForTimeout(300);
    expect(await page.getByRole("dialog").count()).toBe(1);
  } finally {
    await page.close();
  }
}, 20_000);
