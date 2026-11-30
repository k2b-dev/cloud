import { afterAll, beforeAll, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { toJSON } from "seroval";
import { browserName, launchBrowser } from "../../../ui/test/browser";
import { buildIslands } from "../../src/build";
import { islandIdFromFile } from "../../src/island-id";
import { TYPED_INPUT_SCRIPT } from "../../src/typed-fields";
import { makeTempRoot } from "../temp-root";

// Each test opens a fresh context and waits for real page loads.
setDefaultTimeout(30_000);

type Browser = Awaited<ReturnType<typeof launchBrowser>>;
type Page = Awaited<ReturnType<Browser["newPage"]>>;
let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
let root: string;
let origin: string;
const ids: Record<string, string> = {};
/** The server's data: pages show it, so a stale column is visible. */
let revision = 0;
let failing = false;
let requests: string[] = [];
const wrapper = (name: string, props: unknown, body = "") =>
  `<solid-island data-id="${ids[name]}"><!--ssr-props:${JSON.stringify(toJSON(props))}-->${body}</solid-island>`;
const html = (path: string) => `<!doctype html><html lang="en"><head><title>${path} r${revision}</title></head><body>
  <script>${TYPED_INPUT_SCRIPT}</script>
  <div data-nav-shell="sig" data-nav-scope="/app">${wrapper("Rail", {})}
  <main data-nav-root><h1>List</h1>
    <p id="static">revision ${revision}</p>
    <input id="static-field" aria-label="Static note">
    <div id="region" data-scroll-preserve="region" style="height:80px;overflow:auto"><div style="height:800px">tall</div></div>
    ${wrapper("Changing", { revision })}
    ${wrapper("Stable", { label: "stable" })}
    ${wrapper("Guarded", { revision })}
    <a id="leave" href="/app/other">other</a>
    <div style="height:3000px"></div>
  </main></div>
  <script type="module" data-ssr-assets="/_ssr">document.querySelectorAll('solid-island').forEach(e=>import('/_ssr/'+e.dataset.id+'.js'));</script>
  </body></html>`;
const islands = {
  Rail: `import { onMount, onCleanup } from "solid-js";
    import { installPageSwap, refreshCurrentPath } from NAV;
    export default function Rail() {
      onMount(() => { onCleanup(installPageSwap()); document.documentElement.dataset.ready = "yes"; });
      let count = 0;
      return <button id="refresh" onClick={() => void refreshCurrentPath().then(() => (document.documentElement.dataset.refreshed = String(++count)))}>refresh</button>;
    }`,
  Changing: `export default (props) => <section><p id="changing">r{props.revision}</p><input id="changing-field" aria-label="Changing note" /></section>;`,
  Stable: `import { createSignal } from "solid-js";
    export default function Stable(props) {
      const [count, setCount] = createSignal(0);
      let dialog;
      return <section>
        <button id="count" onClick={() => setCount(count() + 1)}>{props.label} {count()}</button>
        <button id="open" onClick={() => dialog.showModal()}>open</button>
        <dialog ref={dialog} id="dialog"><input id="dialog-field" aria-label="Dialog note" /></dialog>
      </section>;
    }`,
  Guarded: `import { createSignal } from "solid-js";
    import { protectUnsavedInput } from NAV;
    export default function Guarded(props) {
      const [draft, setDraft] = createSignal("");
      protectUnsavedInput({ dirty: () => draft() !== "", confirm: () => { document.documentElement.dataset.asked = "yes"; return false; } });
      return <section><p id="guarded">r{props.revision}</p><input id="draft" aria-label="Draft" onInput={(event) => setDraft(event.currentTarget.value)} /></section>;
    }`,
};
beforeAll(async () => {
  root = makeTempRoot(".ssr-nav-refresh-");
  const nav = JSON.stringify(resolve(import.meta.dir, "../../src/nav.ts"));
  for (const [name, source] of Object.entries(islands)) {
    const file = join(root, `${name}.island.tsx`);
    writeFileSync(file, source.replaceAll("NAV", nav));
    ids[name] = islandIdFromFile(file, root);
  }
  await buildIslands({ pattern: "**/*.island.tsx", cwd: root, outdir: join(root, "_ssr"), dev: false, verbose: false });
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      if (url.pathname.startsWith("/_ssr/"))
        return new Response(Bun.file(join(root, "_ssr", url.pathname.split("/").at(-1)!)), {
          headers: { "content-type": "text/javascript" },
        });
      if (url.pathname === "/favicon.ico") return new Response(null, { status: 404 });
      requests.push(`${request.headers.get("sec-fetch-dest") === "document" ? "document" : "fetch"} ${url.pathname}`);
      if (failing && request.headers.get("sec-fetch-dest") !== "document") return new Response("broken", { status: 500 });
      return new Response(html(url.pathname), { headers: { "content-type": "text/html" } });
    },
  });
  origin = `http://127.0.0.1:${server.port}`;
  browser = await launchBrowser();
}, 30_000);
beforeEach(() => {
  revision = 0;
  failing = false;
  requests = [];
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
  await page.goto(`${origin}/app/list`);
  await page.waitForFunction(() => document.documentElement.dataset.ready === "yes" && document.querySelector("#guarded") !== null);
  requests = [];
};
const refresh = async (page: Page, times = 1) => {
  // From code, as an application does after a change: a click would move focus to the button.
  await page.evaluate(() =>
    document.querySelector<HTMLButtonElement>("#refresh")!.dispatchEvent(new MouseEvent("click", { bubbles: true })),
  );
  await page.waitForFunction((count) => document.documentElement.dataset.refreshed === String(count), times);
};

test(`${browserName}: a soft refresh shows the server's new data in place, without a document load or history entry`, async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await open(page);
    const length = await page.evaluate(() => history.length);
    revision = 1;
    await refresh(page);
    expect(await page.locator("#static").textContent()).toBe("revision 1");
    expect(await page.locator("#changing").textContent()).toBe("r1");
    expect(await page.title()).toBe("/app/list r1");
    expect(await page.evaluate(() => history.length)).toBe(length);
    expect(requests).toEqual(["fetch /app/list"]);
  } finally {
    await context.close();
  }
});

test(`${browserName}: a soft refresh keeps scroll, focus, typed text, island state and an open dialog`, async () => {
  const context = await browser.newContext({ viewport: { width: 800, height: 600 } });
  try {
    const page = await context.newPage();
    await open(page);
    await page.click("#count");
    await page.fill("#static-field", "static text");
    await page.locator("#changing-field").pressSequentially("typed here");
    await page.evaluate(() => {
      window.scrollTo(0, 240);
      document.querySelector("#region")!.scrollTop = 120;
    });
    revision = 1;
    await refresh(page);
    expect(await page.locator("#changing").textContent()).toBe("r1");
    // The island with new props rendered again: its typed text and focus moved to the same field.
    expect(await page.locator("#changing-field").inputValue()).toBe("typed here");
    expect(await page.evaluate(() => document.activeElement?.id)).toBe("changing-field");
    expect(await page.locator("#static-field").inputValue()).toBe("static text");
    expect(await page.locator("#count").textContent()).toBe("stable 1");
    expect(await page.evaluate(() => [window.scrollY, document.querySelector("#region")!.scrollTop])).toEqual([240, 120]);

    await page.click("#open");
    await page.fill("#dialog-field", "in the dialog");
    revision = 2;
    await refresh(page, 2);
    expect(await page.locator("#changing").textContent()).toBe("r2");
    expect(await page.evaluate(() => document.querySelector<HTMLDialogElement>("#dialog")!.matches(":modal"))).toBe(true);
    expect(await page.evaluate(() => document.activeElement?.id)).toBe("dialog-field");
    expect(await page.locator("#dialog-field").inputValue()).toBe("in the dialog");
  } finally {
    await context.close();
  }
});

test(`${browserName}: an island with unsaved input keeps it through a soft refresh, and leaving still asks`, async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await open(page);
    await page.locator("#draft").pressSequentially("unsaved");
    revision = 1;
    await refresh(page);
    expect(await page.locator("#changing").textContent()).toBe("r1");
    // The person's work wins over newer data until it is saved or discarded.
    expect(await page.locator("#guarded").textContent()).toBe("r0");
    expect(await page.locator("#draft").inputValue()).toBe("unsaved");
    await page.click("#leave");
    await page.waitForFunction(() => document.documentElement.dataset.asked === "yes");
    expect(await page.evaluate(() => location.pathname)).toBe("/app/list");

    await page.fill("#draft", "");
    await refresh(page, 2);
    expect(await page.locator("#guarded").textContent()).toBe("r1");
  } finally {
    await context.close();
  }
});

test(`${browserName}: a failed soft refresh loads the page as a document once`, async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await open(page);
    failing = true;
    revision = 1;
    await page.evaluate(() => document.querySelector<HTMLButtonElement>("#refresh")!.click());
    await page.waitForFunction(() => document.querySelector("#static")?.textContent === "revision 1");
    expect(requests).toEqual(["fetch /app/list", "document /app/list"]);
  } finally {
    await context.close();
  }
});
