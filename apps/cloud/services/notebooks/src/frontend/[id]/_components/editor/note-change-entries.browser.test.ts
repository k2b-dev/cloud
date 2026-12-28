/** Which history entry holds which place. What the next note shows, and when, stands in `note-change.browser.test.ts`. */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchBrowser } from "../../../../../../../../../packages/ui/test/browser";
import { serverState, startNoteServer } from "./note-preview.browser-fixture";

const lines = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, index) => `Line ${from + index}: the team keeps **important** thoughts in one place.`).join("\n\n");
/** Words only: no block that comes late moves them, so a place that is off has the wrong entry. */
const NOTES = { long03: `# Long note\n\n${lines(1, 60)}\n\n## Far down\n\n${lines(60, 140)}`, short2: "# Short\n\nTwo words.\n" };
const HASH = "#heading-far-down";

let browser: Browser;
let server: Awaited<ReturnType<typeof startNoteServer>>;
beforeAll(async () => {
  serverState.others = NOTES;
  server = await startNoteServer();
  browser = await launchBrowser();
}, 120_000);
afterAll(async () => {
  serverState.others = {};
  await browser?.close();
  server?.stop(true);
});
afterEach(() => {
  serverState.routeStateHeld = null;
});

/** The first line with words at the top edge of the note, and how far below the edge it begins. */
const placeIn = (page: Page) =>
  page.evaluate(() => {
    const rows = [...document.querySelectorAll(".cm-content > .cm-line")];
    const port = rows[0]!.closest(".k2b-scroll-area")!;
    if (port.scrollTop < 1) return { line: "the top", below: 0 };
    const edge = port.getBoundingClientRect().top;
    const row = rows.find((row) => row.getBoundingClientRect().bottom > edge && row.textContent!.trim())!;
    return { line: row.textContent!.slice(0, 20), below: row.getBoundingClientRect().top - edge };
  });
type Place = Awaited<ReturnType<typeof placeIn>>;
/** Resolves once the editor shows the words and has stood still for longer than an entry takes to keep a place. */
const settled = async (page: Page, words = "") => {
  await page.locator('.cm-content[contenteditable="true"]').filter({ hasText: words }).waitFor();
  for (let quiet = 0, before = ""; quiet < 5; quiet++) {
    await page.waitForTimeout(100);
    const place = JSON.stringify(await placeIn(page));
    if (place !== before) quiet = 0;
    before = place;
  }
};
/** The same line stands where it stood. Asking for the first line again would name the next one when it is off by a hair. */
const expectPlace = async (page: Page, { line, below }: Place, what: string) => {
  const now = await page.evaluate((line) => {
    const rows = [...document.querySelectorAll(".cm-content > .cm-line")];
    const port = rows[0]!.closest(".k2b-scroll-area")!;
    if (line === "the top") return port.scrollTop;
    const row = rows.find((row) => row.textContent!.startsWith(line));
    return row ? row.getBoundingClientRect().top - port.getBoundingClientRect().top : null;
  }, line);
  expect(now, `${what}: ${line} is drawn`).not.toBeNull();
  expect(Math.abs(now! - below), `${what}: ${line} at ${now}, not ${below}`).toBeLessThanOrEqual(1);
};
const reload = async (page: Page) => {
  await page.reload();
  await settled(page);
};
const open = async (width: number) => {
  const page = await browser.newPage({ viewport: { width, height: width < 600 ? 844 : 900 } });
  // Leaving with a word that nobody has stored asks first.
  page.on("dialog", (dialog) => void dialog.accept());
  await page.goto(`${server.url.origin}/app/notebooks/book01/notes/short2`);
  await settled(page, "Short");
  return page;
};
/** As a link of the sidebar does. */
const go = async (page: Page, id: keyof typeof NOTES, hash = "") => {
  await page.evaluate(
    ([id, hash]) => {
      const link = document.querySelector<HTMLAnchorElement>(`#navigation a[href*="/notes/${id}"]`)!;
      link.hash = hash;
      link.click();
      link.hash = "";
    },
    [id, hash] as const,
  );
  await settled(page, id === "short2" ? "Short" : hash ? "Far down" : "Long note");
};
/** As the menu of a phone does: it asks for the note and adds the history entry itself. */
const goByMenu = async (page: Page, id: keyof typeof NOTES) => {
  await page.evaluate(async (id) => {
    const detail: { href: string; push: boolean; handled?: Promise<{ href: string }> } = {
      href: `/app/notebooks/book01/notes/${id}`,
      push: false,
    };
    window.dispatchEvent(new CustomEvent("notebooks.note.softNavigationRequest", { detail }));
    const { href } = await detail.handled!;
    history.pushState(null, "", href);
  }, id);
  await settled(page, id === "short2" ? "Short" : "Long note");
};
/** Scrolls as a person does, and waits until the entry has the place. */
const scrollTo = async (page: Page, part: number) => {
  const kept = await page.evaluate((part) => {
    const port = document.querySelector(".cm-content")!.closest(".k2b-scroll-area")!;
    const kept = JSON.stringify(history.state?.["notebooks.reading"] ?? null);
    port.scrollTop = port.scrollHeight * part;
    return kept;
  }, part);
  await page.waitForFunction((kept) => JSON.stringify(history.state?.["notebooks.reading"] ?? null) !== kept, kept);
};
const step = (page: Page, delta: number) => page.evaluate((delta) => history.go(delta), delta);
const leftLong = (page: Page) => page.waitForFunction(() => !location.pathname.endsWith("long03"));
/** The next note does not arrive until the returned function runs. */
const holdNotes = () => {
  let release = () => {};
  serverState.routeStateHeld = new Promise((resolve) => {
    release = resolve;
  });
  return release;
};
/** A step that fails, and the button that tries again. */
const failing = async (page: Page, delta: number) => {
  await page.route("**/route-state?**", (route) => route.abort("connectionreset"));
  await step(page, delta);
  const retry = page.getByRole("button", { name: "Retry", exact: true });
  await retry.waitFor();
  await page.unroute("**/route-state?**");
  return retry;
};

/** Every way that ends with the long note open. Before it, the short note stands one entry back, and the person has scrolled the long one. */
const ways: Record<string, (page: Page) => Promise<unknown>> = {
  "a failed Back": (page) => failing(page, -1),
  "a failed Back, then Forward": async (page) => {
    await failing(page, -1);
    await step(page, 1);
  },
  "a failed Forward": async (page) => {
    await go(page, "short2");
    await step(page, -1);
    await settled(page, "important");
    await failing(page, 1);
  },
  "a Back that typing stops": async (page) => {
    // The server of the test has no live state of this note, so the word stays unsent.
    await page.routeWebSocket("**/api/notebooks/ws**", () => {});
    const release = holdNotes();
    await step(page, -1);
    await leftLong(page);
    await page.keyboard.type("x");
    release();
  },
  "a Back that Forward takes back": async (page) => {
    const release = holdNotes();
    await step(page, -1);
    await leftLong(page);
    await step(page, 1);
    release();
  },
  "a Back that arrives": async (page) => {
    await go(page, "short2");
    await step(page, -1);
  },
  "a Forward that arrives": async (page) => {
    await step(page, -1);
    await settled(page, "Short");
    await step(page, 1);
  },
  "a failed Back with Retry": async (page) => {
    await go(page, "short2");
    await (await failing(page, -1)).click();
  },
};
for (const [way, move] of Object.entries(ways))
  for (const hash of ["", HASH])
    for (const width of way === "a failed Back" ? [1440, 390] : [1440])
      test(`a note stands where the person read after ${way}, and after a reload then: ${hash || "no heading"}, ${width}px`, async () => {
        const page = await open(width);
        try {
          await go(page, "long03", hash);
          await scrollTo(page, 0.8);
          // The caret stands on the screen, so that typing does not scroll.
          await page.mouse.click(width / 2, 450);
          await settled(page);
          const place = await placeIn(page);
          expect(place.line).toStartWith("Line ");
          await move(page);
          await page.waitForFunction((hash) => location.pathname.endsWith("long03") && location.hash === hash, hash);
          await settled(page, "important");
          await expectPlace(page, place, way);
          await reload(page);
          expect(page.url()).toEndWith(`/notes/long03${hash}`);
          await expectPlace(page, place, "reload");
        } finally {
          await page.close();
        }
      }, 60_000);

for (const [first, hash, link] of [
  ["scrolled", "", go],
  ["scrolled", HASH, go],
  ["not scrolled", "", go],
  ["not scrolled", HASH, go],
  ["not scrolled, by the menu of a phone", "", goByMenu],
] as const)
  test(`a step over several entries goes to the place of its own entry: ${first}, ${hash || "no heading"}`, async () => {
    const page = await open(1440);
    try {
      await link(page, "long03", hash);
      if (first === "scrolled") await scrollTo(page, 0.2);
      const one = await placeIn(page);
      await link(page, "short2");
      await link(page, "long03", hash);
      await scrollTo(page, 0.7);
      const two = await placeIn(page);
      expect(two.line).not.toBe(one.line);
      const editor = await page.locator(".cm-content").elementHandle();
      let loaded = 0;
      page.on("request", (request) => {
        if (request.url().includes("/route-state")) loaded++;
      });
      for (const [delta, place] of [
        [-2, one],
        [2, two],
      ] as const) {
        const entry = await page.evaluate(() => history.state["notebooks.visit"]);
        await step(page, delta);
        await page.waitForFunction((entry) => history.state["notebooks.visit"] !== entry, entry);
        await settled(page);
        await expectPlace(page, place, `a step of ${delta}`);
      }
      expect(loaded).toBe(0);
      const release = holdNotes();
      await step(page, -1);
      await leftLong(page);
      await step(page, -1);
      await page.waitForFunction(() => location.pathname.endsWith("long03"));
      release();
      await settled(page, "important");
      await expectPlace(page, one, "two quick presses of Back");
      expect(await editor!.evaluate((editor) => editor.isConnected)).toBe(true);
      await reload(page);
      await expectPlace(page, one, "reload");
    } finally {
      await page.close();
    }
  }, 60_000);

test("a sheet that closes moves nothing, and a reload after it returns there", async () => {
  const page = await open(1440);
  try {
    await go(page, "long03");
    await scrollTo(page, 0.2);
    // A sheet has an entry of its own that copies the state of the note's.
    await page.evaluate(() => history.pushState({ ...history.state, k2bDialog: 1 }, ""));
    await scrollTo(page, 0.6);
    await settled(page);
    const place = await placeIn(page);
    await step(page, -1);
    await page.waitForFunction(() => !history.state.k2bDialog);
    await settled(page);
    await expectPlace(page, place, "the sheet closed");
    await reload(page);
    await expectPlace(page, place, "reload");
  } finally {
    await page.close();
  }
}, 60_000);
