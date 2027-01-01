import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { toJSON } from "seroval";
import { launchBrowser } from "../../../ui/test/browser";
import { buildIslands } from "../../src/build";
import { islandIdFromFile } from "../../src/island-id";
import { TYPED_INPUT_SCRIPT } from "../../src/typed-fields";
import { makeTempRoot } from "../temp-root";

setDefaultTimeout(30_000);
type Browser = Awaited<ReturnType<typeof launchBrowser>>;
let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
let root: string;
let origin: string;
let islandId: string;
let placesId: string;

// The island's server markup, as the page sends it before the island's script runs.
const link = `<a href="?section=history"><span>History</span></a>`;
const inArea = `<button class="inner">Press</button><a class="inner" href="?inner">Link</a><input class="inner" name="inner" value="">`;
const area = `<div class="area" style="height:200px;overflow:auto">${inArea}<p>${"Line<br>".repeat(200)}</p></div>`;
const below = `<input name="note" value="">${area}<div style="height:3000px">More</div>`;
const markup = `<section>${link}<h2>Chart</h2><div class="chart" tabindex="0" id="target">Values</div><button id="other">Other</button>${below}</section>`;

beforeAll(async () => {
  root = makeTempRoot(".ssr-focus-engine-");
  const island = join(root, "Focus.island.tsx");
  writeFileSync(
    island,
    `import { onMount } from "solid-js";
    export default function Focus() {
      onMount(() => { document.documentElement.dataset.mounted = "yes"; });
      const count = () => { document.documentElement.dataset.focusins = String(Number(document.documentElement.dataset.focusins ?? 0) + 1); };
      // With "?short" the island draws fewer lines than the server did.
      const lines = "Line<br>".repeat(location.search === "?short" ? 30 : 200);
      return <section>${link}<h2>Chart</h2><div class="chart" tabindex="0" id="target" data-client="yes" onFocusIn={count}>Values</div><button id="other">Other</button><input name="note" value="" />
        <div class="area" style="height:200px;overflow:auto">${inArea.replace(`value="">`, `value="" />`)}<p innerHTML={lines} /></div><div style="height:3000px">More</div></section>;
    }`,
  );
  islandId = islandIdFromFile(island, root);
  const places = join(root, "Places.island.tsx");
  writeFileSync(
    places,
    `import { createSignal, onMount, Show } from "solid-js";
    export default function Places(props) {
      const asked = new URLSearchParams(location.search);
      // Either makes the browser lay out the page while the island is empty.
      const reads = { scrollY: () => window.scrollY, innerWidth: () => window.innerWidth, nothing: () => 0 }[asked.get("reads")];
      document.documentElement.dataset.read = String(reads());
      document.documentElement.dataset.left = String(document.querySelectorAll("solid-island *").length);
      onMount(() => { document.documentElement.dataset.mounted = String(Number(document.documentElement.dataset.mounted ?? 0) + 1); });
      if (props.first) return <p style="white-space:pre">{"Line\\n".repeat(props.first)}</p>;
      const draws = asked.get("draws");
      const cells = draws === "other" ? Array.from({ length: 12 }, () => <i>Cell</i>) : [];
      const lines = "Line\\n".repeat(draws === "fewer" ? 5 : 150);
      if (draws === "cells first") return [<p style="white-space:pre">{lines}</p>, <i>Cell</i>, <i>Cell</i>, <i>Cell</i>, <div class="area" style="height:300px;overflow:auto">{lines}</div>];
      if (asked.get("where") === "later") {
        const [asks, setAsks] = createSignal(true);
        onMount(() => setAsks(false));
        return <div class="area" style="height:300px;overflow:auto"><p style="white-space:pre">{lines}</p><div style="height:40px"><Show when={!asks()}><section><button class="target">Press</button><input class="target" name="target" value="" /></section></Show></div><p style="white-space:pre">{lines}</p></div>;
      }
      const content = () => [<p style="white-space:pre">{lines}</p>, cells, <b id="place">Place</b>, <button class="target">Press</button>, <input class="target" name="target" value="" />, <p style="white-space:pre">{lines}</p>];
      return asked.get("where") === "inside" ? <div class="area" data-scroll-preserve={asked.has("keyed") ? "lines" : undefined} style="height:300px;overflow:auto">{content()}</div> : <section>{content()}</section>;
    }`,
  );
  placesId = islandIdFromFile(places, root);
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
      if (url.pathname === "/places") {
        const lines = `<p style="white-space:pre">${"Line\n".repeat(150)}</p>`;
        const targets = '<button class="target">Press</button><input class="target" name="target" value="">';
        const content = `${lines}<b id="place">Place</b>${targets}${lines}`;
        const area = '<div class="area" style="height:300px;overflow:auto">';
        const where = url.searchParams.get("where");
        const drawn =
          where === "inside"
            ? `${url.searchParams.has("keyed") ? area.replace("<div", '<div data-scroll-preserve="lines"') : area}${content}</div>`
            : where === "later"
              ? `${area}${lines}<div style="height:40px"><section>${targets}</section></div>${lines}</div>`
              : `<section>${content}</section>`;
        const wrapper = (props: object, markup: string) =>
          `<solid-island data-id="${placesId}"><!--ssr-props:${JSON.stringify(toJSON(props))}-->${markup}</solid-island>`;
        const first = wrapper({ first: 150 }, lines);
        // With "outside" the focused element stands in the page itself, between lines and an island.
        const island = url.searchParams.has("outside")
          ? `${content.slice(0, -lines.length)}${first}`
          : `${url.searchParams.has("two") ? first : ""}${wrapper({}, drawn)}`;
        return new Response(
          `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>solid-island{display:contents}</style></head><body><script>${TYPED_INPUT_SCRIPT}</script>
          ${where === "around" ? `${area}${island}</div>` : island}
          <script type="module">window.mountIsland = () => import('/_ssr/v1/${placesId}.js');</script></body></html>`,
          { headers: { "content-type": "text/html" } },
        );
      }
      // The island loads only when the test calls mountIsland(), like a script that runs late on a slow device.
      return new Response(
        `<!doctype html><html><head><style>solid-island{display:contents}</style></head><body><script>${TYPED_INPUT_SCRIPT}</script>
        <solid-island data-id="${islandId}"><!--ssr-props:${JSON.stringify(toJSON({}))}-->${markup}</solid-island>
        <script type="module">window.mountIsland = () => import('/_ssr/v1/${islandId}.js');</script></body></html>`,
        { headers: { "content-type": "text/html" } },
      );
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

/** WebKit scrolls to a focused field only with its next frames, which would undo a scroll that follows at once. */
const scrolledToFocus = (page: Awaited<ReturnType<Browser["newPage"]>>) =>
  page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

test("focus taken on the server markup moves to the same element when the island renders", async () => {
  const page = await browser.newPage();
  try {
    await page.goto(`${origin}/`);
    await page.waitForFunction(() => typeof (window as unknown as { mountIsland?: unknown }).mountIsland === "function");
    // A keyboard user (or a fast test) focuses the server element before the island's script ran.
    await page.focus("#target");
    expect(await page.evaluate(() => document.activeElement?.id)).toBe("target");
    await page.evaluate(() => (window as unknown as { mountIsland: () => Promise<unknown> }).mountIsland());
    await page.waitForFunction(() => document.documentElement.dataset.mounted === "yes");
    // The focused element is the island's own, and its focus listeners heard the focus.
    expect(
      await page.evaluate(() => ({
        id: document.activeElement?.id,
        client: (document.activeElement as HTMLElement | null)?.dataset.client,
        focusins: document.documentElement.dataset.focusins,
      })),
    ).toEqual({ id: "target", client: "yes", focusins: "1" });
  } finally {
    await page.close();
  }
});

for (const field of ["#target", "input"])
  test(`focus that moves to the island's own element leaves the page where the person scrolled it: ${field}`, async () => {
    const page = await browser.newPage();
    try {
      await page.goto(`${origin}/`);
      await page.waitForFunction(() => typeof (window as unknown as { mountIsland?: unknown }).mountIsland === "function");
      await page.focus(field);
      if (field === "input") await page.keyboard.type("typed");
      await scrolledToFocus(page);
      await page.evaluate(async () => {
        window.scrollTo(0, 1500);
        await (window as unknown as { mountIsland: () => Promise<unknown> }).mountIsland();
      });
      await page.waitForFunction(() => document.documentElement.dataset.mounted === "yes");
      const place = await page.evaluate(async (field) => {
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return [document.activeElement === document.querySelector(field), scrollY, document.querySelector("input")!.value];
      }, field);
      expect(place).toEqual([true, 1500, field === "input" ? "typed" : ""]);
    } finally {
      await page.close();
    }
  });

for (const [field, typed] of [
  ["button.inner", ""],
  ["a.inner", ""],
  ["input.inner", ""],
  ["input.inner", "typed"],
] as const)
  test(`a scroll area inside the island keeps its place, or else shows the focused element: ${field} ${typed}`, async () => {
    const page = await browser.newPage();
    try {
      for (const query of ["", "?short"]) {
        await page.goto(`${origin}/${query}`);
        await page.waitForFunction(() => typeof (window as unknown as { mountIsland?: unknown }).mountIsland === "function");
        await page.focus(field);
        if (typed) await page.keyboard.type(typed);
        await scrolledToFocus(page);
        await page.evaluate(async () => {
          document.querySelector(".area")!.scrollTop = 1500;
          await (window as unknown as { mountIsland: () => Promise<unknown> }).mountIsland();
        });
        await page.waitForFunction(() => document.documentElement.dataset.mounted === "yes");
        const place = await page.evaluate(async (field) => {
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const [area, element] = [document.querySelector(".area")!, document.querySelector(field)!];
          const [port, box] = [area.getBoundingClientRect(), element.getBoundingClientRect()];
          return {
            focused: document.activeElement === element,
            visible: box.top >= port.top - 1 && box.bottom <= port.bottom + 1,
            value: document.querySelector<HTMLInputElement>("input.inner")!.value,
            kept: area.scrollTop === 1500,
          };
        }, field);
        expect(place).toEqual({ focused: true, visible: query === "?short", value: typed, kept: query === "" });
      }
    } finally {
      await page.close();
    }
  });

const readTarget = (selector: string) => {
  const element = document.querySelector(selector)!;
  const area = document.querySelector(".area") ?? document.scrollingElement!;
  const port = area === document.scrollingElement ? { top: 0, bottom: innerHeight } : area.getBoundingClientRect();
  const box = element.getBoundingClientRect();
  return {
    top: area.scrollTop,
    focused: document.activeElement === element,
    visible: box.top >= port.top - 1 && box.bottom <= port.bottom + 1,
    inSight: box.bottom > port.top && box.top < port.bottom,
    value: document.querySelector("input")!.value,
  };
};
/**
 * Focuses the element, scrolls on until it stands `from` px below the top (out of view if negative), lets the island
 * draw, and says where the person then is.
 */
const placeAfterMount = async (width: number, query: string, target: string, from = 60) => {
  const context = await browser.newContext(
    width === 390 ? { viewport: { width, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width, height: 800 } },
  );
  const page = await context.newPage();
  try {
    await page.goto(`${origin}/places?${query}`);
    await page.waitForFunction(() => typeof (window as unknown as { mountIsland?: unknown }).mountIsland === "function");
    await page.focus(target);
    if (target.startsWith("input")) await page.keyboard.type("typed");
    await scrolledToFocus(page);
    await page.evaluate(
      ({ target, from }) => {
        const area = document.querySelector(".area") ?? document.scrollingElement!;
        const top = area === document.scrollingElement ? 0 : area.getBoundingClientRect().top;
        area.scrollTop += document.querySelector(target)!.getBoundingClientRect().top - top - from;
      },
      { target, from },
    );
    const before = await page.evaluate(readTarget, target);
    expect(before).toMatchObject({ focused: true, visible: from > 0 });
    expect(before.top).toBeGreaterThan(1000);
    await page.evaluate(() => (window as unknown as { mountIsland: () => Promise<unknown> }).mountIsland());
    await page.waitForFunction((count) => document.documentElement.dataset.mounted === count, query.includes("two") ? "2" : "1");
    await scrolledToFocus(page);
    return { before, after: await page.evaluate(readTarget, target) };
  } finally {
    await context.close();
  }
};
for (const where of ["inside", "around", "page"])
  for (const reads of ["nothing", "scrollY", "innerWidth"])
    for (const draws of ["the same", "other", "fewer"])
      test(`no scroll place is lost while an island draws: ${where}, it reads ${reads} and draws ${draws} elements`, async () => {
        for (const width of [1440, 390])
          for (const target of ["button.target", "input.target"]) {
            const { before, after } = await placeAfterMount(width, new URLSearchParams({ where, reads, draws }).toString(), target);
            const typed = target === "input.target";
            const found = `${target}, ${width}px`;
            expect({ found, value: after.value }).toEqual({ found, value: typed ? "typed" : "" });
            // Where fewer lines leave no such place, the element comes into view.
            if (draws === "fewer") expect({ found, ...after }).toMatchObject({ found, focused: true, visible: true });
            else {
              expect({ found, moved: Math.abs(after.top - before.top) > 1 }).toEqual({ found, moved: false });
              // Among other elements only typed text finds its field again, and nothing scrolls to what stands there now.
              if (draws === "the same" || typed) expect({ found, ...after }).toMatchObject({ found, focused: true });
              if (draws === "the same") expect(after.visible).toBe(true);
            }
          }
      });
test("no scroll place is lost when the focused element stands in what the island draws in an effect of its mount", async () => {
  for (const width of [1440, 390])
    for (const target of ["button.target", "input.target"]) {
      const { before, after } = await placeAfterMount(width, "where=later&reads=nothing", target, -500);
      const found = `${target}, ${width}px`;
      expect({ found, moved: Math.abs(after.top - before.top) > 1 }).toEqual({ found, moved: false });
      expect({ found, ...after }).toMatchObject({ found, focused: true, visible: false });
    }
});
test("nothing scrolls to what stands in the place of the focused element and cannot take the focus", async () => {
  for (const width of [1440, 390])
    for (const reads of ["nothing", "scrollY", "innerWidth"]) {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      try {
        await page.goto(`${origin}/places?where=inside&draws=cells first&reads=${reads}`);
        await page.waitForFunction(() => typeof (window as unknown as { mountIsland?: unknown }).mountIsland === "function");
        await page.focus("button.target");
        await scrolledToFocus(page);
        expect(await page.evaluate(() => [document.querySelector(".area")!.scrollTop > 0, window.scrollY])).toEqual([true, 0]);
        await page.evaluate(() => (window as unknown as { mountIsland: () => Promise<unknown> }).mountIsland());
        await page.waitForFunction(() => document.documentElement.dataset.mounted === "1");
        await scrolledToFocus(page);
        expect(await page.evaluate(() => [document.querySelector(".area")!.scrollTop, window.scrollY])).toEqual([0, 0]);
      } finally {
        await page.close();
      }
    }
});
test("the server's markup is gone when the component draws, so an element can hand its nodes over", async () => {
  const page = await browser.newPage();
  try {
    await page.goto(`${origin}/places?where=page&draws=the same&reads=nothing`);
    await page.waitForFunction(() => typeof (window as unknown as { mountIsland?: unknown }).mountIsland === "function");
    await page.evaluate(() => (window as unknown as { mountIsland: () => Promise<unknown> }).mountIsland());
    await page.waitForFunction(() => document.documentElement.dataset.mounted === "1");
    expect(await page.evaluate(() => document.documentElement.dataset.left)).toBe("0");
  } finally {
    await page.close();
  }
});
test.each(["two", "outside"])("no scroll place is lost when an island without the focus draws: %s", async (page) => {
  for (const width of [1440, 390])
    for (const reads of ["scrollY", "innerWidth"]) {
      const { before, after } = await placeAfterMount(width, `where=page&draws=the same&${page}&reads=${reads}`, "button.target");
      expect(Math.abs(after.top - before.top)).toBeLessThanOrEqual(1);
      expect(after).toMatchObject({ focused: true, visible: true });
    }
});

test.each([
  ["the page", "where=page&two", "2"],
  ["an area with a scroll key", "where=inside&keyed", "1"],
])("%s stays where it was scrolled when nobody has the focus and an island draws", async (_, query, islands) => {
  for (const width of [1440, 390])
    for (const reads of ["nothing", "scrollY", "innerWidth"])
      for (const by of [700, 3500]) {
        const page = await browser.newPage({ viewport: { width, height: 800 } });
        try {
          await page.goto(`${origin}/places?${query}&draws=the same&reads=${reads}`);
          await page.waitForFunction(() => typeof (window as unknown as { mountIsland?: unknown }).mountIsland === "function");
          const top = () => page.evaluate(() => Math.round((document.querySelector(".area") ?? document.scrollingElement!).scrollTop));
          await page.mouse.move(100, 100);
          await page.mouse.wheel(0, by);
          await page.waitForFunction(
            (by) => Math.abs((document.querySelector(".area") ?? document.scrollingElement!).scrollTop - by) < 2,
            by,
          );
          await scrolledToFocus(page);
          const before = await top();
          await page.evaluate(() => (window as unknown as { mountIsland: () => Promise<unknown> }).mountIsland());
          await page.waitForFunction((islands) => document.documentElement.dataset.mounted === islands, islands);
          await scrolledToFocus(page);
          const found = `${width}px, reads ${reads}, scrolled by ${by}`;
          expect({ found, moved: Math.abs((await top()) - before) > 1 }).toEqual({ found, moved: false });
        } finally {
          await page.close();
        }
      }
});

/** Opens the page at `#place`, which takes no focus, lets the island draw after the page has loaded, and says how far down the place then stands. */
const addressAfterMount = async (width: number, query: string, scrolledBack = false) => {
  const context = await browser.newContext(
    width === 390 ? { viewport: { width, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width, height: 800 } },
  );
  const page = await context.newPage();
  const read = () => page.evaluate(readTarget, "#place");
  try {
    await page.goto(`${origin}/places?${query}#place`, { waitUntil: "load" });
    await page.waitForFunction(() => {
      const area = document.querySelector(".area") ?? document.scrollingElement!;
      return area.scrollTop > 1000 && typeof (window as unknown as { mountIsland?: unknown }).mountIsland === "function";
    });
    if (scrolledBack) await page.evaluate(() => (document.querySelector(".area") ?? document.scrollingElement!).scrollTo(0, 40));
    await scrolledToFocus(page);
    const before = await read();
    await page.evaluate(() => (window as unknown as { mountIsland: () => Promise<unknown> }).mountIsland());
    await page.waitForFunction((count) => document.documentElement.dataset.mounted === count, query.includes("two") ? "2" : "1");
    await scrolledToFocus(page);
    return { before, after: await read() };
  } finally {
    await context.close();
  }
};
for (const where of ["inside", "around", "page", "page&two", "page&outside"])
  test(`the place that the address names stays in view when the island draws late: ${where}`, async () => {
    for (const width of [1440, 390])
      for (const reads of ["nothing", "scrollY", "innerWidth"])
        for (const draws of ["the same", "other"]) {
          const { before, after } = await addressAfterMount(width, `where=${where}&draws=${draws}&reads=${reads}`);
          const found = `${width}px, reads ${reads}, draws ${draws}`;
          // Other elements may wrap in another way and move the place by a part of its line. The area stays where it was.
          const seen = draws === "the same" ? after.visible : after.inSight;
          expect({ found, moved: Math.abs(after.top - before.top) > 1, seen }).toEqual({ found, moved: false, seen: true });
        }
  });
test("a person who has left the place that the address names stays where they are", async () => {
  for (const width of [1440, 390])
    for (const where of ["inside", "page"]) {
      const { after } = await addressAfterMount(width, `where=${where}&draws=the same&reads=scrollY`, true);
      expect({ width, where, top: after.top }).toEqual({ width, where, top: 40 });
    }
});

test("a heading focused by page navigation keeps focus when the island replaces the server markup", async () => {
  const page = await browser.newPage();
  try {
    await page.goto(origin);
    await page.evaluate(async () => {
      const heading = document.querySelector("h2")!;
      heading.tabIndex = -1;
      heading.focus();
      await (window as unknown as { mountIsland: () => Promise<unknown> }).mountIsland();
    });
    await page.waitForFunction(() => document.documentElement.dataset.mounted === "yes");
    expect(await page.evaluate(() => document.activeElement === document.querySelector("h2"))).toBe(true);
  } finally {
    await page.close();
  }
});

test("an island that renders without focus inside leaves the focus where it is", async () => {
  const page = await browser.newPage();
  try {
    await page.goto(`${origin}/`);
    await page.waitForFunction(() => typeof (window as unknown as { mountIsland?: unknown }).mountIsland === "function");
    await page.evaluate(() => (window as unknown as { mountIsland: () => Promise<unknown> }).mountIsland());
    await page.waitForFunction(() => document.documentElement.dataset.mounted === "yes");
    expect(await page.evaluate(() => [document.activeElement === document.body, document.documentElement.dataset.focusins])).toEqual([
      true,
      undefined,
    ]);
  } finally {
    await page.close();
  }
});

test.each(["on", "outside"])("the island loads during a press released %s the server link", async (release) => {
  const page = await browser.newPage();
  try {
    await page.goto(`${origin}/?section=groups`);
    // Let the pointer leave the link without starting a native drag.
    if (release === "outside") await page.evaluate(() => document.addEventListener("dragstart", (event) => event.preventDefault()));
    await page.locator("a span").hover();
    await page.mouse.down();
    await page.evaluate(() => (window as unknown as { mountIsland: () => Promise<unknown> }).mountIsland());
    expect(await page.locator("[data-client]").count()).toBe(0);
    if (release === "outside") await page.mouse.move(1, 1);
    await page.mouse.up();
    if (release === "on") {
      await page.waitForURL(`${origin}/?section=history`);
    } else {
      await page.locator("[data-client]").waitFor();
      expect(page.url()).toBe(`${origin}/?section=groups`);
    }
  } finally {
    await page.close();
  }
});
