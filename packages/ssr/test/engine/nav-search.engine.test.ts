import { afterAll, afterEach, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { toJSON } from "seroval";
import { launchBrowser, pageErrors } from "../../../ui/test/browser";
import { buildIslands } from "../../src/build";
import { islandIdFromFile } from "../../src/island-id";
import { TYPED_INPUT_SCRIPT } from "../../src/typed-fields";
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
/** The chunk of the carry's module, which `swapPage()` loads when it starts from a field. */
let carryChunk: string;
/** The carry's chunk answers with an error. */
let carryRefused = false;
/** While set, the carry's chunk waits for it; `carryAsked` resolves when it was asked for. */
let carryGate: ReturnType<typeof Promise.withResolvers<void>> | undefined;
let carryAsked = Promise.withResolvers<void>();
/** Page fetches of the swap so far. */
let swaps = 0;

/**
 * The field each kind of page shows at the same place: the search (`q`), a field of another name (`form`), a password
 * under the same name (`secret`), the search with `autocomplete="off"` (`off`), one without a name (`unnamed`),
 * a search that asks for its trimmed words on every key (`live`), the search under another label (`relabel`), the
 * search in a form with `autocomplete="off"` (`formoff`), the search labelled by the page's words "Suche"
 * (`labelled`) or "Einladung" (`relabelled`) through `aria-labelledby`, one whose label names nothing (`dangling`), and
 * the search far below the first screen (`below`).
 */
const FIELDS = {
  search: `type="search" name="q"`,
  form: `type="search" name="name"`,
  secret: `type="password" name="q"`,
  off: `type="search" name="q" autocomplete="off"`,
  unnamed: `type="search"`,
  live: `type="search" name="q"`,
  relabel: `type="search" name="q" aria-label="Filter"`,
  formoff: `type="search" name="q"`,
  labelled: `type="search" name="q" aria-labelledby="field-label"`,
  relabelled: `type="search" name="q" aria-labelledby="field-label"`,
  dangling: `type="search" name="q" aria-labelledby="missing-label"`,
  below: `type="search" name="q"`,
};
const LABELS: Partial<Record<Kind, string>> = { labelled: "Suche", relabelled: "Einladung" };
type Kind = keyof typeof FIELDS;
const page = (query: string, kind: Kind, next: Kind) => {
  const props = `<!--ssr-props:${JSON.stringify(toJSON({ q: query, kind, next }))}-->`;
  return `<!doctype html><html lang="en"><head><title>Results for ${query}</title></head><body><script>${TYPED_INPUT_SCRIPT}</script>
    <div data-nav-shell="sig" data-nav-scope="/app"><solid-island data-id="${railId}"><!--ssr-props:${JSON.stringify(toJSON({}))}--></solid-island>
    <input id="shell-field" aria-label="Note">
    <main data-nav-root><h1>Results for ${query}</h1>${LABELS[kind] ? `<span id="field-label">${LABELS[kind]}</span>` : ""}${kind === "below" ? '<div style="height:3000px"></div>' : ""}
    <solid-island data-id="${searchId}">${props}<form role="search"${kind === "formoff" ? ' autocomplete="off"' : ""}><input ${FIELDS[kind]} aria-label="Search" value="${kind === "form" ? "" : query}"></form></solid-island>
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
    const FIELDS = { search: { type: "search", name: "q" }, form: { type: "search", name: "name" }, secret: { type: "password", name: "q" }, off: { type: "search", name: "q", autocomplete: "off" }, unnamed: { type: "search" }, live: { type: "search", name: "q" }, relabel: { type: "search", name: "q", "aria-label": "Filter" }, formoff: { type: "search", name: "q" }, labelled: { type: "search", name: "q", "aria-labelledby": "field-label" }, relabelled: { type: "search", name: "q", "aria-labelledby": "field-label" }, dangling: { type: "search", name: "q", "aria-labelledby": "missing-label" }, below: { type: "search", name: "q" } };
    export default function Search(props) {
      const [text, setText] = createSignal(props.kind === "form" ? "" : props.q);
      const send = (e) => { e.preventDefault(); void swapPage("/app/list?q=" + encodeURIComponent(text().trim()) + "&kind=" + props.next + "&next=" + props.next); };
      return <form role="search" data-mounted autocomplete={props.kind === "formoff" ? "off" : undefined} onSubmit={send}>
        <input aria-label="Search" {...FIELDS[props.kind]} value={text()} onInput={(e) => {
          setText(e.currentTarget.value);
          document.documentElement.dataset.heard = e.currentTarget.value;
          if (props.kind === "live") void swapPage("/app/list?q=" + encodeURIComponent(text().trim()) + "&kind=live&next=live");
        }} />
      </form>;
    }`,
  );
  railId = islandIdFromFile(rail, root);
  searchId = islandIdFromFile(search, root);
  await buildIslands({ pattern: "**/*.island.tsx", cwd: root, outdir: join(root, "_ssr"), dev: false, verbose: false });
  // The only module the build loads by a fixed name on demand is the carry's.
  const lazy = new Set(
    readdirSync(join(root, "_ssr"))
      .filter((file) => file.endsWith(".js"))
      .flatMap((file) =>
        [...readFileSync(join(root, "_ssr", file), "utf8").matchAll(/import\("\.\/(chunk-\w+\.js)"\)/g)].map((match) => match[1]!),
      ),
  );
  expect(lazy.size).toBe(1);
  carryChunk = [...lazy][0]!;
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname.startsWith("/_ssr/v1/")) {
        if (url.pathname.endsWith(`/${carryChunk}`)) {
          if (carryRefused) return new Response("refused", { status: 500 });
          if (carryGate) {
            carryAsked.resolve();
            await carryGate.promise;
          }
        }
        const file = Bun.file(join(root, "_ssr", url.pathname.split("/").at(-1)!));
        return (await file.exists())
          ? new Response(file, { headers: { "content-type": "text/javascript" } })
          : new Response("missing", { status: 404 });
      }
      if (url.pathname !== "/app/list") return new Response("missing", { status: 404 });
      if (request.headers.get("sec-fetch-dest") !== "document") swaps++;
      if (request.headers.get("sec-fetch-dest") !== "document" && gate) {
        asked.resolve();
        await gate.promise;
      }
      const kind = (url.searchParams.get("kind") ?? "search") as Kind;
      const next = (url.searchParams.get("next") ?? kind) as Kind;
      return new Response(page(url.searchParams.get("q") ?? "", kind, next), { headers: { "content-type": "text/html" } });
    },
  });
  origin = `http://127.0.0.1:${server.port}`;
  browser = await launchBrowser();
}, 30_000);
afterEach(() => {
  gate?.resolve();
  gate = undefined;
  asked = Promise.withResolvers<void>();
  carryGate?.resolve();
  carryGate = undefined;
  carryRefused = false;
  carryAsked = Promise.withResolvers<void>();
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

/** Opens the results for `query` with its islands mounted and the field focused, its words selected; Enter opens a `next` page. */
const open = async (query: string, kind: Kind = "search", next: Kind = kind): Promise<Page> => {
  const tab = await browser.newPage();
  await tab.goto(`${origin}/app/list?q=${encodeURIComponent(query)}&kind=${kind}&next=${next}`);
  await tab.waitForFunction(() => document.documentElement.dataset.ready === "yes" && !!document.querySelector("[data-mounted]"));
  await tab.locator("main input").focus();
  await tab.locator("main input").selectText();
  return tab;
};
const field = (tab: Page) =>
  tab.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>("main input")!;
    return {
      title: document.querySelector("h1")?.textContent,
      name: input.name,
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
    await tab.evaluate(() => document.querySelector<HTMLInputElement>("main input")!.setSelectionRange(2, 2));
    await tab.keyboard.type("x");
    const before = await tab.evaluate(() => {
      const input = document.querySelector("main input");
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
      name: "q",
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

test("a field that keeps its words and stands far below on the new page comes into view", async () => {
  const tab = await open("rechnung", "below");
  try {
    await tab.keyboard.type("angebot");
    gate = Promise.withResolvers<void>();
    await tab.keyboard.press("Enter");
    await asked.promise;
    await tab.keyboard.type(" neu");
    gate.resolve();
    await tab.waitForFunction(() => document.querySelector("h1")?.textContent === "Results for angebot");
    expect(await field(tab)).toMatchObject({ focused: true, value: "angebot neu" });
    const place = await tab.evaluate(() => {
      const { top, bottom } = document.querySelector("main input")!.getBoundingClientRect();
      return top >= 0 && bottom <= innerHeight;
    });
    expect(place).toBe(true);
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
    await tab.evaluate(() => document.querySelector<HTMLInputElement>("main input")!.blur());
    gate.resolve();
    await tab.waitForFunction(() => document.querySelector("h1")?.textContent === "Results for angebot");
    expect(await field(tab)).toMatchObject({ focused: false, value: "angebot" });
    expect(await tab.evaluate(() => document.activeElement?.localName)).toBe("h1");
  } finally {
    await tab.close();
  }
});

test("a field of the kept shell the person moved to while the page loaded keeps the focus and its words", async () => {
  const tab = await open("rechnung");
  try {
    await tab.keyboard.type("angebot");
    gate = Promise.withResolvers<void>();
    await tab.keyboard.press("Enter");
    await asked.promise;
    await tab.locator("#shell-field").focus();
    await tab.keyboard.type("notiz");
    gate.resolve();
    await tab.waitForFunction(() => document.querySelector("h1")?.textContent === "Results for angebot");
    expect(await tab.evaluate(() => [document.activeElement?.id, document.querySelector<HTMLInputElement>("#shell-field")?.value])).toEqual(
      ["shell-field", "notiz"],
    );
    await tab.keyboard.type("!");
    expect(await tab.evaluate(() => document.querySelector<HTMLInputElement>("#shell-field")?.value)).toBe("notiz!");
  } finally {
    await tab.close();
  }
});

test("a field labelled by the page's words carries its typing to the field labelled by the same words", async () => {
  const tab = await open("rechnung", "labelled");
  try {
    await tab.keyboard.type("angebot");
    gate = Promise.withResolvers<void>();
    await tab.keyboard.press("Enter");
    await asked.promise;
    await tab.keyboard.type(" neu");
    gate.resolve();
    await tab.waitForFunction(() => document.querySelector("h1")?.textContent === "Results for angebot");
    expect(await field(tab)).toMatchObject({ focused: true, value: "angebot neu", caret: [11, 11] });
  } finally {
    await tab.close();
  }
});

test("a swap whose carry cannot load commits its page with the focus on the heading, and reports nothing", async () => {
  const tab = await open("rechnung");
  const errors = pageErrors(tab);
  try {
    carryRefused = true;
    await tab.evaluate(() => Object.assign(window, { stays: true }));
    await tab.keyboard.type("angebot");
    gate = Promise.withResolvers<void>();
    await tab.keyboard.press("Enter");
    await asked.promise;
    await tab.keyboard.type(" neu");
    gate.resolve();
    await tab.waitForFunction(() => document.querySelector("h1")?.textContent === "Results for angebot");
    // the swap committed (no document load), without the carry: the page's words, the heading focused
    expect(await field(tab)).toMatchObject({ focused: false, value: "angebot" });
    expect(await tab.evaluate(() => [document.activeElement?.localName, "stays" in window])).toEqual(["h1", true]);
    expect(errors).toEqual([]);
  } finally {
    await tab.close();
  }
});

test("a swap a newer one replaced while its carry loaded never commits", async () => {
  const tab = await open("rechnung");
  try {
    carryGate = Promise.withResolvers<void>();
    await tab.keyboard.type("angebot");
    const answered = tab.waitForEvent("requestfinished", (request) => new URL(request.url()).searchParams.get("q") === "angebot");
    await tab.keyboard.press("Enter");
    await carryAsked.promise;
    await answered;
    // the first swap has its page and waits for the carry; a link starts the next one, which commits
    await tab.evaluate(() => document.getElementById("away")!.click());
    await tab.waitForFunction(() => document.querySelector("h1")?.textContent === "Results for other");
    const entries = await tab.evaluate(() => history.length);
    const loaded = tab.waitForEvent("requestfinished", (request) => request.url().endsWith(`/${carryChunk}`));
    carryGate.resolve();
    await loaded;
    await tab.waitForTimeout(300);
    expect(
      await tab.evaluate(() => [document.querySelector("h1")?.textContent, new URL(location.href).searchParams.get("q"), history.length]),
    ).toEqual(["Results for other", "other", entries]);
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

test("a link clicked from code while the search keeps focus opens its page with the focus on the heading", async () => {
  const tab = await open("rechnung");
  try {
    await tab.keyboard.type("angebot");
    // `anchor.click()` from code leaves the focus in the field; only `swapPage()` itself may carry a field
    await tab.evaluate(() => document.getElementById("away")!.click());
    await tab.waitForFunction(() => document.querySelector("h1")?.textContent === "Results for other");
    expect(await field(tab)).toMatchObject({ focused: false, value: "other" });
    expect(await tab.evaluate(() => document.activeElement?.localName)).toBe("h1");
  } finally {
    await tab.close();
  }
});

test("a character the input method still builds holds the commit until it ends, then the field keeps it", async () => {
  const tab = await open("rechnung");
  try {
    await tab.keyboard.type("angebot");
    gate = Promise.withResolvers<void>();
    await tab.keyboard.press("Enter");
    await asked.promise;
    // an input method starts a character after Enter; the field shows it unfinished
    await tab.evaluate(() => {
      const input = document.querySelector<HTMLInputElement>("main input")!;
      input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      input.value = "angebot k";
      input.setSelectionRange(9, 9);
    });
    const answered = tab.waitForEvent("requestfinished", (request) => new URL(request.url()).searchParams.get("q") === "angebot");
    gate.resolve();
    await answered;
    await tab.waitForTimeout(300);
    // the page's answer waits: the unfinished character stays in the field it is built in
    expect(await tab.evaluate(() => document.querySelector("h1")?.textContent)).toBe("Results for rechnung");
    await tab.evaluate(() => {
      const input = document.querySelector<HTMLInputElement>("main input")!;
      input.value = "angebot か";
      input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "か" }));
    });
    await tab.waitForFunction(() => document.querySelector("h1")?.textContent === "Results for angebot");
    expect(await field(tab)).toMatchObject({ focused: true, value: "angebot か", caret: [9, 9], heard: "angebot か" });
  } finally {
    await tab.close();
  }
});

test("a live search shown with its trimmed words keeps the typed space and asks no more", async () => {
  const tab = await open("", "live");
  try {
    await tab.keyboard.type("word ");
    await tab.waitForFunction(() => {
      const input = document.querySelector<HTMLInputElement>("main input");
      return (
        document.querySelector("h1")?.textContent === "Results for word" && input?.value === "word " && document.activeElement === input
      );
    });
    // swaps the keys started may still arrive; then the count must stand
    await tab.waitForTimeout(400);
    const before = swaps;
    await tab.waitForTimeout(400);
    expect(swaps).toBe(before);
    expect(await field(tab)).toMatchObject({ title: "Results for word", focused: true, value: "word ", caret: [5, 5] });
  } finally {
    await tab.close();
  }
});

for (const [kind, next, what, words] of [
  ["search", "form", "a page whose field at the same place has another name", ""],
  ["secret", "secret", "a password field", "geheim"],
  ["off", "off", "a field with autocomplete off", "geheim"],
  // the opt-out on one side is enough
  ["off", "search", "a field with autocomplete off before a page without it", "geheim"],
  ["search", "off", "a page whose field of the same name has autocomplete off", "geheim"],
  // a form's autocomplete="off" holds for its fields that set none
  ["formoff", "formoff", "a field in a form with autocomplete off", "geheim"],
  ["search", "formoff", "a page whose field of the same name sits in a form with autocomplete off", "geheim"],
  // the same type and name under another label is another field
  ["search", "relabel", "a page whose field of the same name has another label", "geheim"],
  // the words aria-labelledby names are part of the label; a label that names nothing carries nothing
  ["labelled", "relabelled", "a page whose field of the same name is labelled by other words", "geheim"],
  ["dangling", "dangling", "a field whose aria-labelledby names a missing element", "geheim"],
  // only its place would tie it to the field of the next page
  ["unnamed", "unnamed", "a field without a name", "geheim"],
] as const)
  test(`${what} takes no typed text; the heading takes the focus`, async () => {
    const tab = await open("rechnung", kind, next);
    try {
      await tab.keyboard.type("geheim");
      gate = Promise.withResolvers<void>();
      await tab.keyboard.press("Enter");
      await asked.promise;
      await tab.keyboard.type("x");
      gate.resolve();
      await tab.waitForFunction(() => document.querySelector("h1")?.textContent === "Results for geheim");
      expect(await field(tab)).toMatchObject({ focused: false, value: words });
      expect(await tab.evaluate(() => document.activeElement?.localName)).toBe("h1");
    } finally {
      await tab.close();
    }
  });

test("an HTML GET search and its clear link keep one history entry and leave Back to the previous page", async () => {
  const tab = await open("old");
  try {
    const documents: string[] = [];
    tab.on("request", (request) => {
      if (request.isNavigationRequest()) documents.push(request.url());
    });
    await tab.locator("#away").click();
    await tab.waitForURL((url) => url.searchParams.get("q") === "other");
    const length = await tab.evaluate(() => history.length);
    await tab.evaluate(() => {
      document
        .querySelector("main")!
        .insertAdjacentHTML(
          "beforeend",
          '<form method="get" action="/app/list?page=9#matches" data-nav-replace><input type="hidden" name="kind" value="search"><input type="hidden" name="tag" value="A"><input type="hidden" name="tag" value="B"><input type="hidden" name="skip" value="no" disabled><input type="search" id="native-query" name="q"><button>Go</button></form>',
        );
    });
    const input = tab.locator("#native-query");
    await input.fill("a & b");
    await input.press("Enter");
    await tab.waitForURL((url) => url.searchParams.get("q") === "a & b");
    expect(tab.url()).toBe(`${origin}/app/list?kind=search&tag=A&tag=B&q=a+%26+b#matches`);
    expect(await tab.evaluate(() => history.length)).toBe(length);
    await tab.evaluate(() =>
      document
        .querySelector("main")!
        .insertAdjacentHTML("beforeend", '<a id="reset" data-nav-replace href="/app/list?tag=A&amp;tag=B">Clear</a>'),
    );
    await tab.locator("#reset").click();
    await tab.waitForURL((url) => !url.searchParams.has("q"));
    expect(await tab.evaluate(() => history.length)).toBe(length);
    expect(new URL(tab.url()).searchParams.getAll("tag")).toEqual(["A", "B"]);
    await tab.goBack();
    await tab.waitForFunction(() => document.querySelector("h1")!.textContent === "Results for old");
    expect(new URL(tab.url()).searchParams.get("q")).toBe("old");
    expect(documents).toEqual([]);
  } finally {
    await tab.close();
  }
});
