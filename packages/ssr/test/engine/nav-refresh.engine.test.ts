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
/** The records the list shows, and whether rows and islands carry `data-key`. */
let rows = ["a", "b"];
let keyed = true;
/** Whether a keyed record stands before the unkeyed static field. */
let notice = false;
/** Whether the server renders another element and another island at the places of the static text and the stable island. */
let replaced = false;
/** Whether the changing island's new props still render its field. */
let changingField = true;
const wrapper = (name: string, props: unknown, body = "") =>
  `<solid-island data-id="${ids[name]}"><!--ssr-props:${JSON.stringify(toJSON(props))}-->${body}</solid-island>`;
const record = (key: string, body: string) => (keyed ? `<div data-key="${key}">${body}</div>` : `<div>${body}</div>`);
const html = (
  path: string,
) => `<!doctype html><html lang="en"><head><title>${path} r${revision}</title><meta name="description" content="r${revision}"></head><body>
  <script>${TYPED_INPUT_SCRIPT}</script>
  <div data-nav-shell="sig" data-nav-scope="/app">${wrapper("Rail", {})}
  <main data-nav-root data-revision="${revision}"><h1>List</h1>
    ${replaced ? "<h2>Replaced</h2>" : `<p id="static" ${revision ? "data-new" : "data-old"}>revision ${revision}</p>`}
    ${notice ? '<p data-key="notice">New</p>' : ""}<input id="static-field" aria-label="Static note">
    <div id="region" data-scroll-preserve="region" style="height:80px;overflow:auto"><div style="height:800px">tall</div></div>
    ${record("changing", wrapper("Changing", { revision, field: changingField }).replace("<solid-island", `<solid-island class="r${revision}"`))}
    ${wrapper(replaced ? "Replacement" : "Stable", { label: "stable" })}
    ${record("guarded", wrapper("Guarded", { revision }))}
    <ul id="rows">${rows.map((row) => `<li${keyed ? ` data-key="${row}"` : ""}><b>${row}</b><div><input name="note" aria-label="Note"></div></li>`).join("")}</ul>
    <a id="leave" href="/app/other">other</a> <a id="hash" href="#part">part</a>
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
      onMount(() => window.addEventListener("ssr:nav-refresh-deferred", () => (document.documentElement.dataset.deferred = "yes")));
      return <button id="refresh" onClick={() => void refreshCurrentPath().then((outcome) => { document.documentElement.dataset.outcome = outcome; document.documentElement.dataset.refreshed = String(++count); })}>refresh</button>;
    }`,
  Changing: `export default (props) => <section><h2 id="changing">r{props.revision}</h2>{props.field ? <input id="changing-field" aria-label="Changing note" /> : null}</section>;`,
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
  Replacement: `export default (props) => <p id="replacement">{props.label}</p>;`,
  Guarded: `import { createSignal } from "solid-js";
    import { protectUnsavedInput } from NAV;
    export default function Guarded(props) {
      const [draft, setDraft] = createSignal("");
      const [saved, setSaved] = createSignal("");
      protectUnsavedInput({ dirty: () => draft() !== saved(), confirm: () => { document.documentElement.dataset.asked = "yes"; return false; } });
      return <section><p id="guarded">r{props.revision}</p><input id="draft" aria-label="Draft" onInput={(event) => setDraft(event.currentTarget.value)} />
        <button id="save-draft" onClick={() => setSaved(draft())}>save</button></section>;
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
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname.startsWith("/_ssr/"))
        return new Response(Bun.file(join(root, "_ssr", url.pathname.split("/").at(-1)!)), {
          headers: { "content-type": "text/javascript" },
        });
      if (url.pathname === "/favicon.ico") return new Response(null, { status: 404 });
      requests.push(`${request.headers.get("sec-fetch-dest") === "document" ? "document" : "fetch"} ${url.pathname}`);
      // A page that answers late, so a newer navigation is still pending when a waiting refresh could start.
      if (url.pathname === "/app/other") await Bun.sleep(400);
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
  rows = ["a", "b"];
  keyed = true;
  notice = false;
  replaced = false;
  changingField = true;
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
/** Records every input and change event from now on, by field and the record it sits in. */
const recordFieldEvents = (page: Page) =>
  page.evaluate(() => {
    const seen: string[] = [];
    Object.assign(window, { fieldEvents: seen });
    for (const type of ["input", "change"])
      window.addEventListener(
        type,
        (event) => seen.push(`${type}:${(event.target as Element).closest("li")?.querySelector("b")?.textContent ?? "?"}`),
        true,
      );
  });
const fieldEvents = (page: Page) => page.evaluate(() => (window as unknown as { fieldEvents: string[] }).fieldEvents);
const rowNotes = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("#rows li")].map((row) => [row.querySelector("b")!.textContent, row.querySelector("input")!.value]),
  );
const deferred = (page: Page) => page.evaluate(() => document.documentElement.dataset.deferred === "yes");
const outcome = (page: Page) => page.evaluate(() => document.documentElement.dataset.outcome);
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
    const length = await page.evaluate(() => {
      window.addEventListener("ssr:nav-swapped", (event) => {
        const { root } = (event as CustomEvent<{ root: Element }>).detail;
        root.setAttribute("data-swapped", `${Number(root.getAttribute("data-swapped")) + 1}`);
      });
      return history.length;
    });
    revision = 1;
    await refresh(page);
    expect(await page.locator("#static").textContent()).toBe("revision 1");
    expect(await page.locator("#changing").textContent()).toBe("r1");
    expect(await page.title()).toBe("/app/list r1");
    expect(await page.locator("main").getAttribute("data-swapped")).toBe("1");
    // The attributes follow too: on the column, on an element in it and on an island's wrapper, and the description.
    expect(
      await page.evaluate(() => [
        document.querySelector("main")!.dataset.revision,
        Object.keys(document.querySelector<HTMLElement>("#static")!.dataset).join(),
        document.querySelector("#changing")!.closest("solid-island")!.className,
        document.querySelector('meta[name="description"]')!.getAttribute("content"),
      ]),
    ).toEqual(["1", "new", "r1", "r1"]);
    expect(await page.evaluate(() => history.length)).toBe(length);
    expect(requests).toEqual(["fetch /app/list"]);
  } finally {
    await context.close();
  }
});

test(`${browserName}: a live refresh keeps focus on a heading reached by navigation`, async () => {
  const page = await browser.newPage();
  try {
    await open(page);
    await page.locator("#changing").evaluate((heading) => {
      heading.tabIndex = -1;
      heading.focus();
    });
    revision = 1;
    await refresh(page);
    expect(await page.locator("#changing").textContent()).toBe("r1");
    expect(await page.evaluate(() => document.activeElement?.id)).toBe("changing");
  } finally {
    await page.close();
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
    expect(await page.locator("#static").textContent()).toBe("revision 1");
    // The keyed island holding typed text keeps its older data rather than rendering again.
    expect(await page.locator("#changing").textContent()).toBe("r0");
    expect(await outcome(page)).toBe("deferred");
    expect(await page.locator("#changing-field").inputValue()).toBe("typed here");
    expect(await page.evaluate(() => document.activeElement?.id)).toBe("changing-field");
    expect(await page.locator("#static-field").inputValue()).toBe("static text");
    expect(await page.locator("#count").textContent()).toBe("stable 1");
    expect(await page.evaluate(() => [window.scrollY, document.querySelector("#region")!.scrollTop])).toEqual([240, 120]);

    // Discarding the text lets the waiting refresh show the newer data by itself.
    await page.fill("#changing-field", "");
    await page.locator("#count").focus();
    await page.waitForFunction(() => document.querySelector("#changing")?.textContent === "r1");

    await page.click("#open");
    await page.fill("#dialog-field", "in the dialog");
    revision = 2;
    await refresh(page, 2);
    expect(await outcome(page)).toBe("refreshed");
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

test(`${browserName}: a new record before a typed one leaves the text in its record, without input events in another`, async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await open(page);
    await page.locator('#rows li[data-key="b"] input').pressSequentially("note on b");
    await recordFieldEvents(page);
    rows = ["z", "a", "b"];
    await refresh(page);
    expect(await rowNotes(page)).toEqual([
      ["z", ""],
      ["a", ""],
      ["b", "note on b"],
    ]);
    expect(await page.evaluate(() => document.activeElement?.closest("li")?.getAttribute("data-key"))).toBe("b");
    expect(await fieldEvents(page)).toEqual([]);
  } finally {
    await context.close();
  }
});

test(`${browserName}: reordered records keep their typed text and the focus`, async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await open(page);
    await page.locator('#rows li[data-key="a"] input').pressSequentially("note on a");
    await recordFieldEvents(page);
    rows = ["b", "a"];
    await refresh(page);
    expect(await rowNotes(page)).toEqual([
      ["b", ""],
      ["a", "note on a"],
    ]);
    expect(await page.evaluate(() => document.activeElement?.closest("li")?.getAttribute("data-key"))).toBe("a");
    expect(await fieldEvents(page)).toEqual([]);
  } finally {
    await context.close();
  }
});

test(`${browserName}: typed text in a record the server dropped defers the refresh instead of leaving with it`, async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await open(page);
    await page.locator('#rows li[data-key="b"] input').pressSequentially("note on b");
    rows = ["a"];
    revision = 1;
    await refresh(page);
    expect(await outcome(page)).toBe("deferred");
    expect(await rowNotes(page)).toEqual([
      ["a", ""],
      ["b", "note on b"],
    ]);
    // The whole refresh waits, not only the record.
    expect(await page.locator("#static").textContent()).toBe("revision 0");

    // Once the note is discarded, the waiting refresh removes the record.
    await page.fill('#rows li[data-key="b"] input', "");
    await page.locator("#count").focus();
    await page.waitForFunction(() => document.querySelectorAll("#rows li").length === 1);
    expect(await page.locator("#static").textContent()).toBe("revision 1");
  } finally {
    await context.close();
  }
});

test(`${browserName}: unkeyed records that swap places defer the refresh instead of moving typed text to another record`, async () => {
  keyed = false;
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await open(page);
    await page.locator("#rows li").first().locator("input").pressSequentially("note on a");
    await recordFieldEvents(page);
    rows = ["b", "a"];
    revision = 1;
    await refresh(page);
    expect(await deferred(page)).toBe(true);
    // Nothing changed: the column still shows the records the note was typed for.
    expect(await rowNotes(page)).toEqual([
      ["a", "note on a"],
      ["b", ""],
    ]);
    expect(await page.locator("#static").textContent()).toBe("revision 0");
    expect(await fieldEvents(page)).toEqual([]);
  } finally {
    await context.close();
  }
});

test(`${browserName}: typed text without a key defers the refresh when a record moves in before it`, async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await open(page);
    await page.locator("#static-field").pressSequentially("typed");
    notice = true;
    revision = 1;
    await refresh(page);
    // Only its place says what the text belongs to, and that place changed.
    expect(await outcome(page)).toBe("deferred");
    expect(await page.locator("#static").textContent()).toBe("revision 0");
    expect(await page.locator("#static-field").inputValue()).toBe("typed");
  } finally {
    await context.close();
  }
});

test(`${browserName}: a guarded draft and an unfinished character without a key defer the refresh when a record moves in before them`, async () => {
  for (const work of ["draft", "composition"]) {
    keyed = false;
    notice = false;
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await open(page);
      // A value that code sets is no typed text: only the guard of the island knows of this draft.
      if (work === "draft")
        await page.locator("#draft").evaluate((field) => {
          (field as HTMLInputElement).value = "unsaved";
          field.dispatchEvent(new Event("input", { bubbles: true }));
        });
      else {
        await page.locator("#changing-field").focus();
        await page.dispatchEvent("#changing-field", "compositionstart");
      }
      // The islands keep their props, so only their new place speaks against the refresh.
      notice = true;
      await refresh(page);
      expect(await outcome(page)).toBe("deferred");
      expect(await page.locator('[data-key="notice"]').count()).toBe(0);
    } finally {
      await context.close();
    }
  }
});

test(`${browserName}: a soft refresh replaces an element and an island of another kind at the same place`, async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await open(page);
    replaced = true;
    await refresh(page);
    await page.waitForSelector("#replacement");
    expect(await page.locator("#replacement").textContent()).toBe("stable");
    expect(await page.locator("#count").count()).toBe(0);
    expect(await page.locator("main h2:not(#changing)").textContent()).toBe("Replaced");
    expect(await page.locator("#static").count()).toBe(0);
  } finally {
    await context.close();
  }
});

test(`${browserName}: typed text in an unkeyed island with new props defers the refresh`, async () => {
  keyed = false;
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await open(page);
    await page.locator("#changing-field").pressSequentially("typed");
    await recordFieldEvents(page);
    revision = 1;
    await refresh(page);
    expect(await deferred(page)).toBe(true);
    expect(await page.locator("#changing").textContent()).toBe("r0");
    expect(await page.locator("#changing-field").inputValue()).toBe("typed");
    expect(await fieldEvents(page)).toEqual([]);
  } finally {
    await context.close();
  }
});

test(`${browserName}: an unkeyed dirty editor defers the refresh; a keyed one keeps its data until it is saved`, async () => {
  for (const withKeys of [false, true]) {
    keyed = withKeys;
    revision = 0;
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await open(page);
      await page.locator("#draft").pressSequentially("unsaved");
      revision = 1;
      await refresh(page);
      // Both wait for the work; only the keyed page updated everything else meanwhile.
      expect(await deferred(page)).toBe(true);
      expect(await page.locator("#guarded").textContent()).toBe("r0");
      expect(await page.locator("#draft").inputValue()).toBe("unsaved");
      // A keyed page refreshed everything else; a deferred one changed nothing.
      expect(await page.locator("#changing").textContent()).toBe(withKeys ? "r1" : "r0");
    } finally {
      await context.close();
    }
  }
});

test(`${browserName}: an unfinished input method character keeps its island, and defers an unkeyed refresh`, async () => {
  for (const withKeys of [false, true]) {
    keyed = withKeys;
    revision = 0;
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await open(page);
      await page.locator("#changing-field").focus();
      // The page's recorder notes the composing field from the event; no input method is needed.
      await page.dispatchEvent("#changing-field", "compositionstart");
      revision = 1;
      await refresh(page);
      // Both wait for the work; only the keyed page updated everything else meanwhile.
      expect(await deferred(page)).toBe(true);
      expect(await page.locator("#changing").textContent()).toBe("r0");
      expect(await page.locator("#static").textContent()).toBe(withKeys ? "revision 1" : "revision 0");
      expect(await page.evaluate(() => document.activeElement?.id)).toBe("changing-field");
    } finally {
      await context.close();
    }
  }
});

test(`${browserName}: duplicate keys around typed text defer the refresh instead of guessing the record`, async () => {
  rows = ["a", "a"];
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await open(page);
    await page.locator("#rows li").nth(1).locator("input").pressSequentially("second a");
    await recordFieldEvents(page);
    rows = ["z", "a", "a"];
    await refresh(page);
    expect(await deferred(page)).toBe(true);
    expect(await rowNotes(page)).toEqual([
      ["a", ""],
      ["a", "second a"],
    ]);
    expect(await fieldEvents(page)).toEqual([]);
  } finally {
    await context.close();
  }
});

test(`${browserName}: a record never takes over the node of another key, also when the fetched page repeats a key`, async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await open(page);
    await page.locator('#rows li[data-key="a"]').evaluate((row) => Object.assign(row, { shownFor: "a" }));
    rows = ["b", "b"];
    await refresh(page);
    expect(await outcome(page)).toBe("refreshed");
    expect(await page.locator("#rows li").evaluateAll((items) => items.map((item) => [item.dataset.key, "shownFor" in item]))).toEqual([
      ["b", false],
      ["b", false],
    ]);
  } finally {
    await context.close();
  }
});

test(`${browserName}: a key that only the shown page repeats defers the refresh of text typed into one of its records`, async () => {
  rows = ["a", "a"];
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await open(page);
    await page.locator("#rows li").nth(1).locator("input").pressSequentially("second a");
    rows = ["a"];
    await refresh(page);
    expect(await outcome(page)).toBe("deferred");
    expect(await rowNotes(page)).toEqual([
      ["a", ""],
      ["a", "second a"],
    ]);
  } finally {
    await context.close();
  }
});

test(`${browserName}: a fetched page that shows a typed record's key twice defers the refresh`, async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await open(page);
    await page.locator('#rows li[data-key="b"] input').pressSequentially("note on b");
    rows = ["b", "b"];
    await refresh(page);
    expect(await outcome(page)).toBe("deferred");
    expect(await rowNotes(page)).toEqual([
      ["a", ""],
      ["b", "note on b"],
    ]);
  } finally {
    await context.close();
  }
});

test(`${browserName}: a keyed island whose new props drop its typed field keeps the field and its text`, async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await open(page);
    await page.locator("#changing-field").pressSequentially("keep me");
    changingField = false;
    revision = 1;
    await refresh(page);
    expect(await outcome(page)).toBe("deferred");
    expect(await page.locator("#changing-field").inputValue()).toBe("keep me");
    expect(await page.locator("#static").textContent()).toBe("revision 1");
  } finally {
    await context.close();
  }
});

test(`${browserName}: a deferred refresh runs by itself once the blocking work is discarded`, async () => {
  keyed = false;
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await open(page);
    await page.locator("#draft").pressSequentially("unsaved");
    revision = 1;
    await refresh(page);
    expect(await outcome(page)).toBe("deferred");
    expect(await page.locator("#static").textContent()).toBe("revision 0");
    await page.fill("#draft", "");
    await page.locator("#static-field").focus();
    await page.waitForFunction(() => document.querySelector("#static")?.textContent === "revision 1");
    expect(await page.locator("#guarded").textContent()).toBe("r1");
  } finally {
    await context.close();
  }
});

test(`${browserName}: a saved draft that stays in its field does not hold the refresh back`, async () => {
  keyed = false;
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await open(page);
    await page.locator("#draft").pressSequentially("kept text");
    await page.click("#save-draft");
    revision = 1;
    await refresh(page);
    expect(await outcome(page)).toBe("refreshed");
    expect(await page.locator("#guarded").textContent()).toBe("r1");
  } finally {
    await context.close();
  }
});

test(`${browserName}: a waiting refresh never takes over from a navigation the person started`, async () => {
  keyed = false;
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await open(page);
    await page.locator("#changing-field").pressSequentially("typed");
    revision = 1;
    await refresh(page);
    expect(await outcome(page)).toBe("deferred");
    // The work ends without an event, then the person leaves for another page that answers late.
    await page.evaluate(() => {
      document.querySelector<HTMLInputElement>("#changing-field")!.value = "";
    });
    requests = [];
    await page.click("#leave");
    await page.waitForFunction(() => document.title === "/app/other r1");
    // WebKit blurs the field on the press, so the refresh may start first; the person's navigation still wins.
    expect(requests.at(-1)).toBe("fetch /app/other");
    expect(requests.filter((request) => request !== "fetch /app/list")).toEqual(["fetch /app/other"]);
    expect(await page.evaluate(() => location.pathname)).toBe("/app/other");
  } finally {
    await context.close();
  }
});

test(`${browserName}: a new address, a hash jump or Back within the page ends a waiting refresh`, async () => {
  for (const leave of ["replace", "hash", "back"] as const) {
    keyed = false;
    revision = 0;
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await open(page);
      if (leave === "back") await page.evaluate(() => history.pushState(null, "", "?view=b"));
      await page.locator("#changing-field").pressSequentially("typed");
      revision = 1;
      await refresh(page);
      expect(await outcome(page)).toBe("deferred");
      if (leave === "replace") await page.evaluate(() => history.replaceState(history.state, "", "?view=c"));
      if (leave === "hash") await page.click("#hash");
      if (leave === "back") {
        await page.evaluate(() => history.back());
        await page.waitForFunction(() => location.search === "");
      }
      requests = [];
      // The work ends; a refresh that still waited would start now.
      await page.evaluate(() => {
        const field = document.querySelector<HTMLInputElement>("#changing-field")!;
        field.value = "";
        field.dispatchEvent(new Event("change", { bubbles: true }));
      });
      // fixed wait: a refresh that ended starts nothing to wait for; outlast its once-a-second check.
      await page.waitForTimeout(1_300);
      expect({ leave, requests }).toEqual({ leave, requests: [] });
    } finally {
      await context.close();
    }
  }
});

test(`${browserName}: a vetoed navigation keeps the refresh waiting, and it runs once the work is discarded`, async () => {
  keyed = false;
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await open(page);
    await page.locator("#draft").pressSequentially("unsaved");
    revision = 1;
    await refresh(page);
    expect(await outcome(page)).toBe("deferred");
    await page.click("#leave");
    await page.waitForFunction(() => document.documentElement.dataset.asked === "yes");
    expect(await page.evaluate(() => location.pathname)).toBe("/app/list");
    await page.fill("#draft", "");
    await page.locator("#static-field").focus();
    await page.waitForFunction(() => document.querySelector("#guarded")?.textContent === "r1");
  } finally {
    await context.close();
  }
});
