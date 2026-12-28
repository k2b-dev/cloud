import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, settled } from "../../../ui/test/browser";
import { readInside, stateMark, statePdf, stateShows, watchedPages, watchPages } from "../../../ui/test/lightbox-states";

// A draft that is made again while the small viewer or its large view shows it (#7018), in a real engine: page, place
// and scale of both views, the large view that stays open, and the head that belongs to the host.
const ui = resolve(import.meta.dir, "../../../ui");

const buildHarness = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "small-viewer.browser-harness.tsx")],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-small-viewer-test",
        setup(builder) {
          builder.onLoad({ filter: /\.tsx$/ }, async ({ path }) => {
            const result = await transformAsync(await Bun.file(path).text(), {
              filename: path,
              babelrc: false,
              configFile: false,
              presets: [typescript, [solid, { generate: "dom", hydratable: false }]],
            });
            return { contents: result.code, loader: "js" };
          });
        },
      },
    ],
  });
  if (!build.success) throw new AggregateError(build.logs, "Small viewer harness build failed");
  return build.outputs[0]!.text();
};

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
beforeAll(async () => {
  const harness = await buildHarness();
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (request) => {
      const url = new URL(request.url);
      if (url.pathname.startsWith("/ui/")) return new Response(Bun.file(resolve(ui, "dist", url.pathname.slice(4))));
      const asset = /^\/pdf-viewer-(engine|worker)(?:-[a-zA-Z0-9]+)?\.js$/.exec(url.pathname);
      if (asset)
        return new Response(Bun.file(resolve(ui, `dist/browser/content/pdf-viewer-${asset[1]}.js`)), {
          headers: { "content-type": "application/javascript" },
        });
      if (url.pathname === "/harness.js") return new Response(harness, { headers: { "content-type": "text/javascript" } });
      if (url.pathname === "/state.pdf")
        return new Response(statePdf(Number(url.searchParams.get("state")), Number(url.searchParams.get("pages"))), {
          headers: { "content-type": "application/pdf" },
        });
      if (url.pathname !== "/") return new Response(null, { status: 404 });
      return new Response(
        '<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1">' +
          '<link rel="stylesheet" href="/ui/tabler.css"><link rel="stylesheet" href="/ui/v2.css">' +
          // stands for the full stylesheet, without which a text has no preview
          "<style>body{--k2b-surface:Canvas}</style></head>" +
          '<body class="k2-ui"><script src="/harness.js"></script></body></html>',
        { headers: { "content-type": "text/html; charset=utf-8" } },
      );
    },
  });
  browser = await launchBrowser();
}, 60_000);
afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});

const SMALL = "dialog.k2-lightbox[data-compact]:not([open])";
const LARGE = "dialog.k2-lightbox[open]";
type Harness = {
  give: (
    state: number,
    options?: { pages?: number; stateOf?: string | null; hold?: boolean; kind?: "pdf" | "md" | "zip" | "drawing" | "txt" },
  ) => void;
  again: (state: number) => void;
  asked: number[];
  answer: (state: number) => void;
  refuse: (state: number) => void;
};
const open = async (search = "") => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(15_000);
  await page.goto(server.url.href + search);
  await page.waitForFunction(() => "give" in window);
  return page;
};
const give = (page: Page, state: number, options?: Parameters<Harness["give"]>[1]) =>
  page.evaluate(([state, options]) => (window as unknown as Harness).give(state, options), [state, options] as const);
const again = (page: Page, state: number) => page.evaluate((state) => (window as unknown as Harness).again(state), state);
const asked = (page: Page) => page.evaluate(() => (window as unknown as Harness).asked);
const answer = (page: Page, state: number) => page.evaluate((state) => (window as unknown as Harness).answer(state), state);
const refuse = (page: Page, state: number) => page.evaluate((state) => (window as unknown as Harness).refuse(state), state);
const jump = (page: Page, viewer: string) => page.locator(`${viewer} .k2-lightbox-jump`).inputValue();

test("ten states in a row keep page, place and scale of the small view in every frame", async () => {
  const page = await open();
  try {
    await give(page, 1);
    await stateShows(page, SMALL, 1);
    await readInside(page, SMALL, 3);
    await watchPages(page, SMALL);
    for (let state = 2; state <= 11; state++) {
      await give(page, state);
      await stateShows(page, SMALL, state);
    }
    const seen = await watchedPages(page);
    expect({ bare: seen.bare, mixed: seen.mixed }).toEqual({ bare: [], mixed: [] });
    expect(seen.places).toEqual([expect.objectContaining({ page: 3, jump: "3" })]);
    expect(seen.states).toEqual(Array.from({ length: 11 }, (_, n) => stateMark(n + 1)));
  } finally {
    await page.close();
  }
}, 60_000);

test("the large view stays open, follows ten states in the same way and closes on the page of the small one", async () => {
  const page = await open();
  try {
    await give(page, 1);
    await stateShows(page, SMALL, 1);
    await page.locator(`${SMALL} .k2-lightbox-jump`).fill("2");
    await page.locator(`${SMALL} .k2-lightbox-jump`).press("Enter");
    await page.getByRole("button", { name: "Open large preview" }).click();
    await stateShows(page, LARGE, 1);
    expect(await jump(page, LARGE)).toBe("2");
    await readInside(page, LARGE, 4);
    await watchPages(page, LARGE);
    for (let state = 2; state <= 11; state++) {
      await give(page, state);
      await stateShows(page, LARGE, state);
    }
    const seen = await watchedPages(page);
    expect({ bare: seen.bare, mixed: seen.mixed }).toEqual({ bare: [], mixed: [] });
    expect(seen.places).toEqual([expect.objectContaining({ page: 4, jump: "4" })]);
    expect(await page.locator(`${LARGE} .k2-lightbox-download a`).getAttribute("href")).toBe("/download?state=11");
    // a newer state that takes its time: the download still is the shown one
    await give(page, 12, { hold: true });
    await page.locator(`${LARGE} .k2-lightbox-newer`).waitFor();
    expect(await page.locator(`${LARGE} .k2-lightbox-download a`).getAttribute("href")).toBe("/download?state=11");
    await answer(page, 12);
    await stateShows(page, LARGE, 12);
    await page.keyboard.press("Escape");
    await page.locator(LARGE).waitFor({ state: "detached" });
    await stateShows(page, SMALL, 12);
    expect(await jump(page, SMALL)).toBe("2");
    // the large view opens again on that page, not where it was left
    await page.getByRole("button", { name: "Open large preview" }).click();
    await stateShows(page, LARGE, 12);
    expect(await jump(page, LARGE)).toBe("2");
  } finally {
    await page.close();
  }
}, 120_000);

test("the large view opens on the shown state while a newer one is on its way", async () => {
  const page = await open();
  try {
    await give(page, 1);
    await stateShows(page, SMALL, 1);
    await give(page, 2, { hold: true });
    await page.getByRole("button", { name: "Open large preview" }).click();
    await stateShows(page, LARGE, 1);
    await page.locator(`${LARGE} .k2-lightbox-newer`).waitFor();
    expect(await page.locator(`${LARGE} .k2-lightbox-download a`).getAttribute("href")).toBe("/download?state=1");
    await watchPages(page, LARGE);
    await answer(page, 2);
    await stateShows(page, LARGE, 2);
    const seen = await watchedPages(page);
    expect({ bare: seen.bare, mixed: seen.mixed }).toEqual({ bare: [], mixed: [] });
    // after a failure there is no older state to open on
    await page.keyboard.press("Escape");
    await give(page, 3, { hold: true });
    await refuse(page, 3);
    await page.locator(SMALL).getByRole("button", { name: "Try again" }).waitFor();
    await give(page, 4, { hold: true });
    await page.getByRole("button", { name: "Open large preview" }).click();
    await page.locator(`${LARGE} .k2-lightbox-placeholder`).waitFor();
    await answer(page, 4);
    await stateShows(page, LARGE, 4);
  } finally {
    await page.close();
  }
}, 60_000);

test("a failed state shows its error with Try again in both views, and the next one shows at the old place", async () => {
  const page = await open();
  try {
    await give(page, 1);
    await stateShows(page, SMALL, 1);
    await readInside(page, SMALL, 3);
    await give(page, 2, { hold: true });
    await refuse(page, 2);
    await page.locator(SMALL).getByRole("button", { name: "Try again" }).waitFor();
    expect(await page.locator(`${SMALL} [data-pdf-page]`).count()).toBe(0);
    await give(page, 3);
    await stateShows(page, SMALL, 3);
    expect(await jump(page, SMALL)).toBe("3");
  } finally {
    await page.close();
  }
}, 60_000);

test("another file closes the large view and starts on its first page, also with the same name and no identity", async () => {
  const page = await open();
  try {
    for (const [first, second] of [
      ["draft:1", "draft:2"],
      [null, null],
    ] as const) {
      await give(page, 1, { stateOf: first });
      await stateShows(page, SMALL, 1);
      await page.locator(`${SMALL} .k2-lightbox-jump`).fill("3");
      await page.locator(`${SMALL} .k2-lightbox-jump`).press("Enter");
      await page.getByRole("button", { name: "Open large preview" }).click();
      await stateShows(page, LARGE, 1);
      await give(page, 2, { stateOf: second });
      await page.locator(LARGE).waitFor({ state: "detached" });
      await stateShows(page, SMALL, 2);
      await settled(page);
      expect(await jump(page, SMALL)).toBe("1");
    }
  } finally {
    await page.close();
  }
}, 60_000);

for (const [kind, words] of [
  ["zip", "There is no preview for this file."],
  ["drawing", "Drawing 2"],
] as const)
  test(`the large view opens at once on a state that is a ${kind}, not on the PDF before it`, async () => {
    const page = await open();
    try {
      await give(page, 1);
      await stateShows(page, SMALL, 1);
      await give(page, 2, { kind });
      await page.locator(SMALL).getByText(words).waitFor();
      // what Download of the large view hands out, in every frame from its first one
      await page.evaluate((large) => {
        const seen = new Set<string | null>();
        Object.assign(window, { seen });
        const look = () => {
          const download = document.querySelector(`${large} .k2-lightbox-download a`);
          if (download) seen.add(download.getAttribute("href"));
          requestAnimationFrame(look);
        };
        look();
      }, LARGE);
      await page.getByRole("button", { name: "Open large preview" }).click();
      await page.locator(LARGE).getByText(words).waitFor();
      await settled(page);
      expect(await page.evaluate(() => [...(window as unknown as { seen: Set<string> }).seen])).toEqual(["/download?state=2"]);
    } finally {
      await page.close();
    }
  }, 60_000);

test("the large view opens on the wait for a state of another kind, not on the PDF that is gone", async () => {
  const page = await open();
  try {
    await give(page, 1);
    await stateShows(page, SMALL, 1);
    await give(page, 2, { kind: "md", hold: true });
    await page.locator(`${SMALL} .k2-lightbox-placeholder`).waitFor();
    await page.getByRole("button", { name: "Open large preview" }).click();
    await page.locator(`${LARGE} .k2-lightbox-placeholder`).waitFor();
    expect(await page.locator(`${LARGE} [data-pdf-page]`).count()).toBe(0);
    expect(await page.locator(`${LARGE} .k2-lightbox-download a`).getAttribute("href")).toBe("/download?state=2");
    await answer(page, 2);
    await page.locator(LARGE).getByText("Words of 2").waitFor();
  } finally {
    await page.close();
  }
}, 60_000);

test("dropping a newer state asks nobody again, in both views", async () => {
  const page = await open();
  try {
    for (const [kind, first] of [
      ["pdf", 1],
      ["md", 11],
    ] as const) {
      const options = { kind, stateOf: kind };
      const shows = (viewer: string) =>
        kind === "pdf" ? stateShows(page, viewer, first) : page.locator(viewer).getByText(`Words of ${first}`).waitFor();
      await give(page, first, options);
      await shows(SMALL);
      await page.getByRole("button", { name: "Open large preview" }).click();
      await shows(LARGE);
      const before = (await asked(page)).length;
      await give(page, first + 1, { ...options, hold: true });
      for (const viewer of [SMALL, LARGE]) await page.locator(`${viewer} .k2-lightbox-newer`).waitFor();
      await again(page, first);
      for (const viewer of [SMALL, LARGE]) await page.locator(`${viewer} .k2-lightbox-newer`).waitFor({ state: "detached" });
      await settled(page);
      for (const viewer of [SMALL, LARGE]) await shows(viewer);
      // once for each view, and never again for the state that shows
      expect((await asked(page)).slice(before)).toEqual([first + 1, first + 1]);
      await page.keyboard.press("Escape");
      await page.locator(LARGE).waitFor({ state: "detached" });
    }
  } finally {
    await page.close();
  }
}, 60_000);

test("the large view gives the focus back to its button, also after a failure and on a state with nothing to open", async () => {
  const page = await open();
  const expand = page.getByRole("button", { name: "Open large preview" });
  const focused = () => expand.evaluate((button) => button === document.activeElement);
  try {
    await give(page, 1);
    await stateShows(page, SMALL, 1);
    await expand.focus();
    await page.keyboard.press("Enter");
    await stateShows(page, LARGE, 1);
    await give(page, 2, { hold: true });
    await page.locator(`${LARGE} .k2-lightbox-newer`).waitFor();
    await refuse(page, 2);
    await page.locator(LARGE).getByRole("button", { name: "Try again" }).waitFor();
    await page.keyboard.press("Escape");
    await page.locator(LARGE).waitFor({ state: "detached" });
    expect(await focused()).toBe(true);
    await give(page, 3);
    await stateShows(page, SMALL, 3);
    await page.keyboard.press("Enter");
    await stateShows(page, LARGE, 3);
    await give(page, 4, { kind: "txt" });
    await page.locator(LARGE).getByText("This file is empty.").waitFor();
    await page.keyboard.press("Escape");
    await page.locator(LARGE).waitFor({ state: "detached" });
    // the button stays, switched off with its reason, and a press on it opens nothing
    expect(await focused()).toBe(true);
    expect(await expand.getAttribute("aria-disabled")).toBe("true");
    await page.keyboard.press("Enter");
    await settled(page);
    expect(await page.locator(LARGE).count()).toBe(0);
    // another file without anything to open does not offer it at all
    await give(page, 5, { kind: "txt", stateOf: "draft:2" });
    await expand.waitFor({ state: "detached" });
  } finally {
    await page.close();
  }
}, 60_000);

// #7032: the small viewer stands in place, so inside an application's form its fields belong to that form.
test("a form around the small viewer hears nothing of it or its large view", async () => {
  const page = await open("?form");
  try {
    await give(page, 1);
    await stateShows(page, SMALL, 1);
    for (const viewer of [SMALL, LARGE]) {
      if (viewer === LARGE) {
        await page.getByRole("button", { name: "Open large preview" }).press("Enter");
        await stateShows(page, LARGE, 1);
        await page.locator(LARGE).getByRole("button", { name: "Find in document", exact: true }).press("Enter");
        await page.getByRole("searchbox").fill("state");
        await page.getByRole("searchbox").press("Enter");
        await page.getByRole("searchbox").press("Shift+Enter");
      }
      await page.locator(`${viewer} .k2-lightbox-jump`).fill("2");
      await page.locator(`${viewer} .k2-lightbox-jump`).press("Enter");
      for (const name of ["Zoom in", "Zoom out", "Rotate clockwise"])
        await page.locator(viewer).getByRole("button", { name, exact: true }).press("Enter");
      expect(await page.locator(`${viewer} button:not([type=button])`).count()).toBe(0);
    }
    await page.locator(LARGE).getByRole("button", { name: "Close", exact: true }).press("Enter");
    await page.locator(LARGE).waitFor({ state: "detached" });
    expect(await page.evaluate(() => Number(Reflect.get(window, "submitted") ?? 0))).toBe(0);
  } finally {
    await page.close();
  }
}, 60_000);
