import { afterAll, afterEach, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { toJSON } from "seroval";
import { launchBrowser } from "../../../ui/test/browser";
import { buildIslands } from "../../src/build";
import { islandIdFromFile } from "../../src/island-id";
import { makeTempRoot } from "../temp-root";

// A search field in the swapped column sends its words with Enter, and the next page renders the same field again. The
// person goes on typing while that page loads: the swap keeps the field for them, with its words, caret and focus.
setDefaultTimeout(30_000);

type Browser = Awaited<ReturnType<typeof launchBrowser>>;
type Page = Awaited<ReturnType<Browser["newPage"]>>;
let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
let root: string;
let origin: string;
let railId: string;
let searchId: string;
/** While set, page fetches of the swap wait for it; `asked` resolves when one arrived. */
let gate: ReturnType<typeof Promise.withResolvers<void>> | undefined;
let asked = Promise.withResolvers<void>();

const page = (query: string) => {
  const props = `<!--ssr-props:${JSON.stringify(toJSON({ q: query }))}-->`;
  return `<!doctype html><html lang="en"><head><title>Results for ${query}</title></head><body>
    <div data-nav-shell="sig" data-nav-scope="/app"><solid-island data-id="${railId}"><!--ssr-props:${JSON.stringify(toJSON({}))}--></solid-island>
    <main data-nav-root><h1>Results for ${query}</h1>
    <solid-island data-id="${searchId}">${props}<form role="search"><input type="search" name="q" aria-label="Search" value="${query}"></form></solid-island>
    <ul><li><a id="away" href="/app/list?q=other">other</a></li></ul></main></div>
    <script type="module" data-ssr-assets="/_ssr/v1">document.querySelectorAll("solid-island").forEach(e=>import("/_ssr/v1/"+e.dataset.id+".js"));</script>
    </body></html>`;
};

beforeAll(async () => {
  root = makeTempRoot(".ssr-nav-search-engine-");
  const rail = join(root, "Rail.island.tsx");
  const search = join(root, "Search.island.tsx");
  const nav = JSON.stringify(resolve(import.meta.dir, "../../src/nav.ts"));
  writeFileSync(
    rail,
    `import { onMount, onCleanup } from "solid-js";
    import { installPageSwap } from ${nav};
    export default function Rail() {
      onMount(() => { onCleanup(installPageSwap()); document.documentElement.dataset.ready = "yes"; });
      return <nav />;
    }`,
  );
  writeFileSync(
    search,
    `import { createSignal } from "solid-js";
    import { swapPage } from ${nav};
    export default function Search(props) {
      const [text, setText] = createSignal(props.q);
      return <form role="search" data-mounted onSubmit={(e) => { e.preventDefault(); void swapPage("/app/list?q=" + encodeURIComponent(text().trim())); }}>
        <input type="search" name="q" aria-label="Search" value={text()} onInput={(e) => { setText(e.currentTarget.value); document.documentElement.dataset.heard = e.currentTarget.value; }} />
      </form>;
    }`,
  );
  railId = islandIdFromFile(rail, root);
  searchId = islandIdFromFile(search, root);
  await buildIslands({ pattern: "**/*.island.tsx", cwd: root, outdir: join(root, "_ssr"), dev: false, verbose: false });
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname.startsWith("/_ssr/v1/")) {
        const file = Bun.file(join(root, "_ssr", url.pathname.split("/").at(-1)!));
        return (await file.exists())
          ? new Response(file, { headers: { "content-type": "text/javascript" } })
          : new Response("missing", { status: 404 });
      }
      if (url.pathname !== "/app/list") return new Response("missing", { status: 404 });
      if (request.headers.get("sec-fetch-dest") !== "document" && gate) {
        asked.resolve();
        await gate.promise;
      }
      return new Response(page(url.searchParams.get("q") ?? ""), { headers: { "content-type": "text/html" } });
    },
  });
  origin = `http://127.0.0.1:${server.port}`;
  browser = await launchBrowser();
}, 30_000);
afterEach(() => {
  gate?.resolve();
  gate = undefined;
  asked = Promise.withResolvers<void>();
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

/** Opens the results for `query` with its islands mounted and the field focused, its words selected. */
const open = async (query: string): Promise<Page> => {
  const tab = await browser.newPage();
  await tab.goto(`${origin}/app/list?q=${encodeURIComponent(query)}`);
  await tab.waitForFunction(() => document.documentElement.dataset.ready === "yes" && !!document.querySelector("[data-mounted]"));
  await tab.locator("input[name=q]").focus();
  await tab.locator("input[name=q]").selectText();
  return tab;
};
const field = (tab: Page) =>
  tab.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>("main input[name=q]")!;
    return {
      title: document.querySelector("h1")?.textContent,
      focused: document.activeElement === input,
      value: input.value,
      caret: [input.selectionStart, input.selectionEnd],
      heard: document.documentElement.dataset.heard,
    };
  });

test("words typed while the searched page loads stay in its field, with the caret and the focus", async () => {
  const tab = await open("rechnung");
  try {
    await tab.keyboard.type("angebot");
    gate = Promise.withResolvers<void>();
    await tab.keyboard.press("Enter");
    await asked.promise;
    await tab.keyboard.type(" neu");
    await tab.evaluate(() => document.querySelector<HTMLInputElement>("main input[name=q]")!.setSelectionRange(2, 2));
    await tab.keyboard.type("x");
    const before = await tab.evaluate(() => {
      const input = document.querySelector("main input[name=q]");
      Object.assign(window, { departing: input });
      // from here on, only the new page's island can tell what it heard
      document.documentElement.dataset.heard = "";
      return input !== null;
    });
    expect(before).toBe(true);
    gate.resolve();
    await tab.waitForFunction(() => document.querySelector("h1")?.textContent === "Results for angebot");
    // the new page's field, its island told of the words, and the caret after the letter typed last
    expect(await field(tab)).toEqual({
      title: "Results for angebot",
      focused: true,
      value: "anxgebot neu",
      caret: [3, 3],
      heard: "anxgebot neu",
    });
    expect(await tab.evaluate(() => (window as unknown as { departing: Element }).departing.isConnected)).toBe(false);
    expect(new URL(tab.url()).searchParams.get("q")).toBe("angebot");
    // typing goes on in the same field
    await tab.keyboard.type("!");
    expect((await field(tab)).value).toBe("anx!gebot neu");
  } finally {
    await tab.close();
  }
});

test("a field the person left while the page loaded gets the page's words, and the heading takes the focus", async () => {
  const tab = await open("rechnung");
  try {
    await tab.keyboard.type("angebot");
    gate = Promise.withResolvers<void>();
    await tab.keyboard.press("Enter");
    await asked.promise;
    await tab.keyboard.type(" neu");
    await tab.evaluate(() => document.querySelector<HTMLInputElement>("main input[name=q]")!.blur());
    gate.resolve();
    await tab.waitForFunction(() => document.querySelector("h1")?.textContent === "Results for angebot");
    expect(await field(tab)).toMatchObject({ focused: false, value: "angebot" });
    expect(await tab.evaluate(() => document.activeElement?.localName)).toBe("h1");
  } finally {
    await tab.close();
  }
});

test("a link pressed in the page opens its page with the focus on the heading", async () => {
  const tab = await open("rechnung");
  try {
    await tab.locator("#away").click();
    await tab.waitForFunction(() => document.querySelector("h1")?.textContent === "Results for other");
    expect(await field(tab)).toMatchObject({ focused: false, value: "other" });
    expect(await tab.evaluate(() => document.activeElement?.localName)).toBe("h1");
  } finally {
    await tab.close();
  }
});
