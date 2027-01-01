import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { toJSON } from "seroval";
import { browserName, launchBrowser } from "../../../ui/test/browser";
import { buildIslands } from "../../src/build";
import { islandIdFromFile } from "../../src/island-id";
import { makeTempRoot } from "../temp-root";

// Where a person stands once islands have drawn their part of the page again: what they read does not jump, and a
// component that scrolls by itself when it starts has the last word.

// A test opens several pages one after the other.
setDefaultTimeout(30_000);

/** Lines that an island draws: `from` lines on the server, `to` lines in the browser. */
type Lines = {
  name: string;
  from: number;
  to?: number;
  /** When it draws the other number: at once, in an effect of its mount, a frame later, or after some frames. */
  when?: "draws" | "effect" | "frame" | "later";
  /** It makes the browser lay out the page while it is empty. */
  reads?: boolean;
  /** It scrolls by itself when it starts: to one of its lines, or its area to the end. */
  starts?: number | "end";
  /** It draws the area that scrolls itself. */
  area?: boolean;
  /** It is another component, which the page loads on its own. */
  other?: boolean;
  /** An effect of its own root, which no error boundary holds, throws when it starts. */
  throws?: boolean;
};

type Browser = Awaited<ReturnType<typeof launchBrowser>>;
type Page = Awaited<ReturnType<Browser["newPage"]>>;
let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
let origin: string;
let root: string;
let linesId: string;
let otherId: string;
let railId: string;

const text = (name: string, count: number) =>
  Array.from({ length: count }, (_, at) => `<p class="line" id="${name}-${at}">${name} ${at}</p>`).join("");
const areaStart = '<div class="area" data-scroll-preserve="area">';
const island = (props: Lines) => {
  const lines = text(props.name, props.from);
  return `<solid-island data-id="${props.other ? otherId : linesId}"><!--ssr-props:${JSON.stringify(toJSON(props))}-->${props.area ? `${areaStart}${lines}</div>` : `<section>${lines}</section>`}</solid-island>`;
};
/** What stands on a page: lines of the page itself, and islands. `area`: all of it in an area that scrolls. */
type Content = { area?: boolean; parts: (Lines | { text: string; count: number })[] };
const pages = new Map<string, Content>();
const htmlOf = ({ area, parts }: Content) => {
  const content = parts.map((part) => ("text" in part ? text(part.text, part.count) : island(part))).join("");
  return `<!doctype html><html lang="en"><head><title>Lines</title><style>body{margin:0}p{margin:0;height:20px}solid-island{display:contents}.area{height:400px;overflow:auto}</style></head><body>
    <div data-nav-shell="lines" data-nav-scope="/"><solid-island data-id="${railId}"><!--ssr-props:${JSON.stringify(toJSON({}))}--></solid-island><main data-nav-root>${area ? areaStart : ""}${content}${area ? "</div>" : ""}</main></div>
    <script type="module" data-ssr-assets="/_ssr/v1">window.mountIslands = () => Promise.all([import("/_ssr/v1/${linesId}.js"), import("/_ssr/v1/${otherId}.js")]); await import("/_ssr/v1/${railId}.js"); if (location.search === "?early") await window.mountIslands();</script></body></html>`;
};
beforeAll(async () => {
  root = makeTempRoot(".ssr-scroll-engine-");
  const lines = join(root, "Lines.island.tsx");
  const other = join(root, "Other.island.tsx");
  writeFileSync(
    lines,
    `import { createEffect, createRoot, createSignal, For, onMount } from "solid-js";
    export default function Lines(props) {
      if (props.reads) document.documentElement.dataset.read = String(window.scrollY);
      if (props.throws) createRoot(() => createEffect(() => { throw new Error("outside of the island"); }), null);
      const to = props.to ?? props.from;
      const [count, setCount] = createSignal(props.when === "draws" ? to : props.from);
      onMount(() => {
        if (props.when === "effect") setCount(to);
        if (props.when === "frame") requestAnimationFrame(() => setCount(to));
        if (props.when === "later") requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => setCount(to))));
        const line = document.getElementById(props.name + "-" + (props.starts === "end" ? 0 : props.starts));
        if (props.starts === "end") line.closest(".area").scrollTop = 1e6;
        else line?.scrollIntoView();
        document.documentElement.dataset.mounted = String(Number(document.documentElement.dataset.mounted ?? 0) + 1);
      });
      const content = () => <For each={Array.from({ length: count() }, (_, at) => at)}>{(at) => <p class="line" id={props.name + "-" + at}>{props.name} {at}</p>}</For>;
      return props.area ? <div class="area" data-scroll-preserve="area">{content()}</div> : <section>{content()}</section>;
    }`,
  );
  writeFileSync(other, readFileSync(lines, "utf8").replace("function Lines", "function Other"));
  const rail = join(root, "Rail.island.tsx");
  writeFileSync(
    rail,
    `import { onCleanup, onMount } from "solid-js";
    import { installPageSwap, swapPage } from ${JSON.stringify(resolve(import.meta.dir, "../../src/nav.ts"))};
    export default function Rail() {
      onMount(() => { onCleanup(installPageSwap()); window.swapTo = (path) => swapPage(path); });
      return null;
    }`,
  );
  linesId = islandIdFromFile(lines, root);
  otherId = islandIdFromFile(other, root);
  railId = islandIdFromFile(rail, root);
  await buildIslands({ pattern: "**/*.island.tsx", cwd: root, outdir: join(root, "_ssr"), dev: false, verbose: false });
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const { pathname } = new URL(request.url);
      const content = pages.get(pathname);
      if (content) return new Response(htmlOf(content), { headers: { "content-type": "text/html" } });
      const file = Bun.file(join(root, "_ssr", pathname.split("/").at(-1)!));
      return (await file.exists())
        ? new Response(file, { headers: { "content-type": "text/javascript" } })
        : new Response("missing", { status: 404 });
    },
  });
  origin = `http://127.0.0.1:${server.port}`;
  browser = await launchBrowser();
}, 30_000);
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

declare global {
  interface Window {
    mountIslands?: () => Promise<unknown>;
    swapTo?: (path: string) => Promise<unknown>;
    turnOn?: () => Promise<unknown>;
    /** What the page was asked for its layout while islands drew. */
    asked?: string[];
  }
}

const painted = (page: Page) =>
  page.evaluate(async () => {
    for (let frame = 0; frame < 6; frame++) await new Promise((done) => requestAnimationFrame(done));
  });
/** How far below the upper edge of its area, or of the window, a line stands. */
const lineAt = (page: Page, id: string) =>
  page.evaluate((id) => {
    const line = document.getElementById(id)!;
    const area = line.closest(".area");
    return Math.round(line.getBoundingClientRect().top - (area?.getBoundingClientRect().top ?? 0));
  }, id);
/** The first line that the person sees in whole. */
const firstLine = (page: Page) =>
  page.evaluate(() => {
    const top = document.querySelector(".area")?.getBoundingClientRect().top ?? 0;
    return [...document.querySelectorAll(".line")].find((line) => line.getBoundingClientRect().top >= top)!.id;
  });
const withPage = async (content: Content, run: (page: Page) => Promise<void>, { at = "/" } = {}) => {
  pages.clear();
  pages.set("/", content);
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  try {
    await page.goto(`${origin}${at}`);
    await page.waitForFunction(() => window.swapTo !== undefined);
    await run(page);
  } finally {
    await page.close();
  }
};
const wheel = async (page: Page, by: number) => {
  const most = await page.evaluate(() => {
    const area = document.querySelector(".area") ?? document.scrollingElement!;
    return area.scrollHeight - area.clientHeight;
  });
  await page.mouse.move(100, 100);
  await page.mouse.wheel(0, by);
  await page.waitForFunction(
    (to) => Math.abs((document.querySelector(".area") ?? document.scrollingElement!).scrollTop - to) < 2,
    Math.min(by, most),
  );
  await painted(page);
};
const mounted = async (page: Page, count: number) => {
  await page.waitForFunction((count) => document.documentElement.dataset.mounted === String(count), count);
  await painted(page);
};
const load = async (page: Page) => {
  await page.evaluate(() => window.mountIslands!());
  await mounted(page, 1);
};

/**
 * Turns the wheel while islands draw, `first` ticks that start them and `then` ticks between their last step and the next
 * frame, which the page is too busy to draw at once. Returns when the page stands still.
 */
const wheelWhileDrawing = async (page: Page, { first, then }: { first: number; then: number }, islands: number) => {
  const turn = async (ticks: number) => {
    for (let tick = 0; tick < ticks; tick++) await page.mouse.wheel(0, 100);
  };
  await page.mouse.move(100, 100);
  await page.exposeFunction("turnOn", () => turn(then));
  await page.evaluate(() => {
    const draw = async () => {
      await window.mountIslands!();
      void window.turnOn!();
      const busy = performance.now() + 250;
      while (performance.now() < busy);
    };
    addEventListener("wheel", () => void draw(), { once: true, passive: true });
  });
  await turn(first);
  await mounted(page, islands);
  await page.evaluate(async () => {
    const area = document.querySelector(".area") ?? document.scrollingElement!;
    for (let still = 0, top = area.scrollTop; still < 15; still = area.scrollTop === top ? still + 1 : 0) {
      top = area.scrollTop;
      await new Promise((done) => requestAnimationFrame(done));
    }
  });
};

/** Comes to a page whose islands draw late (`load`) or while it still loads (`early`), or by a page swap from another one. */
const arriving = (
  arrives: "load" | "early" | "swap",
  content: Content,
  { by = 0, hash = "", islands }: { by?: number; hash?: string; islands: number },
  run: (page: Page) => Promise<void>,
) =>
  withPage(
    arrives === "swap" ? { parts: [{ text: "other", count: 200 }] } : content,
    async (page) => {
      pages.set("/next", content);
      if (by) await wheel(page, by);
      if (arrives === "load") await page.evaluate(() => window.mountIslands!());
      if (arrives === "swap") await page.evaluate((path) => window.swapTo!(path), `/next${hash}`);
      await mounted(page, islands);
      await run(page);
    },
    { at: arrives === "swap" ? "/" : `/${arrives === "early" ? "?early" : ""}${hash}` },
  );

for (const area of [false, true])
  describe(area ? "in an area that scrolls" : "on the page", () => {
    for (const when of ["draws", "effect", "frame", "later"] as const)
      test(`the line that somebody reads stays when an island above it changes its height: ${when}`, async () => {
        const wrong: string[] = [];
        // In the middle, near the end, and at the end. Near the end, WebKit loses the line when an island gets lower only
        // after its mount, and `mount` no longer sees that.
        for (const to of [30, 50])
          for (const reads of [false, true])
            for (const by of to < 40 && when !== "draws" ? [1500, 9000] : [1500, 2250, 9000])
              await withPage(
                {
                  area,
                  parts: [
                    { text: "before", count: 10 },
                    { name: "island", from: 40, to, when, reads },
                    { text: "after", count: 100 },
                  ],
                },
                async (page) => {
                  await wheel(page, by);
                  const line = await firstLine(page);
                  expect(line).toStartWith("after");
                  const before = await lineAt(page, line);
                  await load(page);
                  const moved = (await lineAt(page, line)) - before;
                  if (Math.abs(moved) > 1) wrong.push(`${to} lines, reads ${reads}, scrolled by ${by}: ${moved}`);
                },
              );
        expect(wrong).toEqual([]);
      });

    test.each([
      ["the wheel turns as it starts", { first: 1, then: 0 }],
      ["the wheel keeps turning", { first: 4, then: 4 }],
    ])("somebody who scrolls while an island above draws more or fewer lines keeps the line: %s", async (_, ticks) => {
      const sum = (ticks.first + ticks.then) * 100;
      const wrong: string[] = [];
      for (const to of [60, 45, 20])
        for (const when of ["draws", "effect"] as const)
          await withPage(
            {
              area,
              parts: [
                { text: "before", count: 10 },
                { name: "island", from: 40, to, when },
                { text: "after", count: 200 },
                ...Array.from({ length: 20 }, (_, at) => ({ name: `small${at}`, from: 1, other: true })),
              ],
            },
            async (page) => {
              await wheel(page, 1500);
              const line = await firstLine(page);
              const before = await lineAt(page, line);
              await wheelWhileDrawing(page, ticks, 21);
              const moved = before - (await lineAt(page, line));
              // Where the page is put back in the same moment, WebKit drops the tick, as it does when it follows the text itself.
              const least = browserName === "webkit" ? 0 : sum;
              if (moved < least - 1 || moved > sum + 1) wrong.push(`${to} lines, ${when}: ${moved} of ${sum}`);
            },
          );
      expect(wrong).toEqual([]);
    });

    test("an island that scrolls by itself has the last word, also while somebody scrolls", async () => {
      const wrong: string[] = [];
      for (const to of [60, 90])
        await withPage(
          {
            area,
            parts: [
              { name: "first", from: 60, to, when: "draws" },
              { name: "second", from: 100, starts: 29 },
            ],
          },
          async (page) => {
            await wheel(page, 1500);
            await wheelWhileDrawing(page, { first: 1, then: 1 }, 2);
            // A tick after it comes on top.
            const at = await lineAt(page, "second-29");
            if (at > 1 || at < -201) wrong.push(`${to} lines: ${at}`);
          },
        );
      expect(wrong).toEqual([]);
    });

    test("the line that somebody reads in an island stays when the island draws it again", async () => {
      const wrong: string[] = [];
      for (const reads of [false, true])
        for (const by of [400, 9000])
          await withPage(
            {
              area,
              parts: [
                { text: "before", count: 10 },
                { name: "island", from: 100, reads },
              ],
            },
            async (page) => {
              await wheel(page, by);
              const line = await firstLine(page);
              expect(line).toStartWith("island");
              const before = await lineAt(page, line);
              await load(page);
              const moved = (await lineAt(page, line)) - before;
              if (Math.abs(moved) > 1) wrong.push(`reads ${reads}, scrolled by ${by}: ${moved}`);
            },
          );
      expect(wrong).toEqual([]);
    });

    for (const arrives of ["load", "swap"] as const)
      test(`one of two islands scrolls by itself when it starts, and the other leaves it there: ${arrives}`, async () => {
        const wrong: string[] = [];
        // two instances of one component, and two components that load on their own
        for (const starts of ["first", "second"])
          for (const other of [false, true])
            for (const by of [0, 300, 1500])
              await arriving(
                arrives,
                {
                  area,
                  parts: ["first", "second"].map((name) => ({
                    name,
                    from: 60,
                    other: other && name === "second",
                    ...(name === starts ? { starts: 29 } : {}),
                  })),
                },
                { by, islands: 2 },
                async (page) => {
                  // A page swap ends at the top of the window, whatever its islands did.
                  const top = arrives === "swap" && !area ? "first-0" : `${starts}-29`;
                  if (Math.abs(await lineAt(page, top)) > 1)
                    wrong.push(
                      `${starts}, ${other ? "two components" : "one component"}, scrolled by ${by}: ${await firstLine(page)} instead of ${top}`,
                    );
                },
              );
        expect(wrong).toEqual([]);
      });
  });

// The line is put back in the same step in which the island draws.
test.each([0, 1500])("once the last island has drawn, nothing of its mount is left waiting: scrolled by %d", async (by) => {
  const parts = [
    { text: "before", count: 10 },
    { name: "island", from: 40, to: 50, when: "draws" as const },
    { text: "after", count: 100 },
  ];
  await withPage({ parts }, async (page) => {
    if (by) await wheel(page, by);
    const left = await page.evaluate(async () => {
      const waiting = new Set<string>();
      let asked = 0;
      const ask = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (run) => {
        const name = `frame ${asked++}`;
        waiting.add(name);
        return ask((time) => {
          waiting.delete(name);
          run(time);
        });
      };
      const later = window.setTimeout.bind(window);
      Object.assign(window, {
        setTimeout: (run: () => void, after?: number) => {
          const name = `timer ${asked++}`;
          waiting.add(name);
          return later(() => {
            waiting.delete(name);
            run();
          }, after);
        },
      });
      const { observe, disconnect } = ResizeObserver.prototype;
      ResizeObserver.prototype.observe = function (...target) {
        waiting.add("observer");
        observe.apply(this, target);
      };
      ResizeObserver.prototype.disconnect = function () {
        waiting.delete("observer");
        disconnect.call(this);
      };
      const { addEventListener, removeEventListener } = document;
      document.addEventListener = (...given: Parameters<typeof addEventListener>) => {
        waiting.add(`listener ${given[0]}`);
        addEventListener.apply(document, given);
      };
      document.removeEventListener = (...given: Parameters<typeof removeEventListener>) => {
        waiting.delete(`listener ${given[0]}`);
        removeEventListener.apply(document, given);
      };
      await window.mountIslands!();
      return { mounted: document.documentElement.dataset.mounted, waiting: [...waiting], asked };
    });
    expect(left).toEqual({ mounted: "1", waiting: [], asked: 0 });
    expect(await page.evaluate(() => document.documentElement.getAttribute("style"))).toBe(null);
  });
});

test("an effect that throws outside of the islands leaves nothing of the hold on the page", async () => {
  const parts = [
    { name: "first", from: 40, to: 60, when: "draws" as const },
    { name: "second", from: 40, throws: true },
    { text: "after", count: 100 },
  ];
  await withPage({ parts }, async (page) => {
    await wheel(page, 2000);
    const line = await firstLine(page);
    const before = await lineAt(page, line);
    const thrown = await page.evaluate(() => window.mountIslands!().catch((error: Error) => error.message));
    await painted(page);
    expect(thrown).toBe("outside of the island");
    expect(await page.evaluate(() => [...document.documentElement.children].map((child) => child.tagName))).toEqual(["HEAD", "BODY"]);
    expect(await page.evaluate(() => document.documentElement.getAttribute("style"))).toBe(null);
    expect(await lineAt(page, line)).toBe(before);
  });
});

// After many islands have drawn between blocks of text, WebKit takes half a second for one layout. The next frame needs it
// in any case, but a question in between holds up all islands that wait for their turn.
test("a scrolled page is not laid out again between the first and the last of many islands", async () => {
  const parts = Array.from({ length: 60 }, (_, at) => [
    { name: `island${at}`, from: 1 },
    { text: `text${at}`, count: 2 },
  ]).flat();
  // the first visible line in the text, in an island, and the end of the page
  for (const by of [1220, 1260, 9000])
    await withPage({ parts }, async (page) => {
      await wheel(page, by);
      await page.evaluate(() => {
        const asked: string[] = [];
        let drawing = false;
        const note = (name: string) => {
          if (drawing && document.documentElement.dataset.mounted !== "60") asked.push(name);
        };
        const wrap = (owner: object, name: string, kind: "get" | "set" | "value", before: (value: unknown) => void) => {
          const own = Object.getOwnPropertyDescriptor(owner, name)!;
          const call = own[kind];
          Object.defineProperty(owner, name, {
            ...own,
            [kind](...values: unknown[]) {
              before(values[0]);
              return Reflect.apply(call, this, values);
            },
          });
        };
        for (const name of ["scrollTop", "scrollLeft", "scrollHeight", "clientHeight", "clientTop"])
          wrap(Element.prototype, name, "get", () => note(name));
        for (const name of ["getBoundingClientRect", "getClientRects", "scrollTo", "scrollIntoView"])
          wrap(Element.prototype, name, "value", () => note(name));
        wrap(Range.prototype, "getBoundingClientRect", "value", () => note("range"));
        // from the moment in which the first island is emptied
        wrap(Element.prototype, "innerHTML", "set", (value) => {
          drawing ||= value === "";
        });
        Object.assign(window, { asked });
      });
      const line = await firstLine(page);
      const before = await lineAt(page, line);
      await page.evaluate(() => window.mountIslands!());
      await mounted(page, 60);
      expect(await page.evaluate(() => window.asked)).toEqual([]);
      expect(await lineAt(page, line)).toBe(before);
    });
});

for (const arrives of ["load", "early", "swap"] as const) {
  test(`an address with #part ends at that part: ${arrives}`, async () => {
    const wrong: string[] = [];
    // A part in the island itself: lines that come or go below it in an effect still move it, as they always did.
    for (const area of [false, true])
      for (const part of ["after-50", "island-20"])
        for (const to of [30, 50])
          for (const when of part === "after-50" ? (["draws", "effect"] as const) : (["draws"] as const))
            await arriving(
              arrives,
              {
                area,
                parts: [
                  { text: "before", count: 10 },
                  { name: "island", from: 40, to, when },
                  { text: "after", count: 100 },
                ],
              },
              { hash: `#${part}`, islands: 1 },
              async (page) => {
                const at = await lineAt(page, part);
                if (Math.abs(at) > 1) wrong.push(`${part}, area ${area}, ${to} lines, ${when}: ${at}`);
              },
            );
    expect(wrong).toEqual([]);
  });

  test(`a list that begins at its end or at a row stays there: ${arrives}`, async () => {
    const wrong: string[] = [];
    for (const starts of ["end", 40] as const)
      for (const to of [80, 120])
        await arriving(
          arrives,
          {
            parts: [
              { text: "before", count: 2 },
              { name: "list", from: 100, to, when: "draws", starts, area: true },
              { text: "after", count: 100 },
            ],
          },
          { islands: 1 },
          async (page) => {
            const at = await lineAt(page, starts === "end" ? `list-${to - 1}` : "list-40");
            // the area is 400 px high, a line 20 px
            if (Math.abs(at - (starts === "end" ? 380 : 0)) > 1) wrong.push(`${starts}, ${to} lines: ${at}`);
          },
        );
    expect(wrong).toEqual([]);
  });
}
