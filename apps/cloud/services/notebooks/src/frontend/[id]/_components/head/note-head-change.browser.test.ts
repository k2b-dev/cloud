import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { hoverInPlace, launchBrowser, pageErrors } from "../../../../../../../../../packages/ui/test/browser";
import { type NotePage, startNotePage } from "./note-page.browser-fixture";

// From one note to the next on the note's own page: the line, the contents and the lines at the edge are those of the note
// that shows, from its first picture on.
let site: Awaited<ReturnType<typeof startNotePage>>;
let browser: Browser;
beforeAll(async () => {
  site = await startNotePage();
  browser = await launchBrowser();
}, 120_000);
afterAll(async () => {
  await browser?.close();
  site?.stop();
});

const paragraph = "The crew keeps the paths free and tells the office about changes before leaving. ".repeat(6);
const headings = (names: string[]) => names.map((name) => `## ${name}\n\n${Array(3).fill(paragraph).join("\n\n")}`).join("\n\n");
const by = (name: string): NotePage["head"] => ({
  noteAuthors: { createdBy: null, lastEditedBy: { kind: "user", id: `u-${name}`, displayName: name, avatarHash: null } },
});
const NOTES = {
  note01: { text: `# Plan\n\n${headings(["Site", "Crew", "Rules", "Food"])}`, head: by("Ada Renz") },
  // Names a heading as the note before does.
  other2: { text: `# Harbour\n\n${headings(["Boats", "Crew", "Ropes"])}`, head: by("Jonas Kern") },
  short3: { text: `# Lanterns\n\nTwo words.\n\n${headings(["Colours"])}`, head: by("Mira Solberg") },
  empty4: { text: "", head: by("Sami Yilmaz") },
  many05: { text: `# Stock\n\n${headings(Array.from({ length: 24 }, (_, index) => `Shelf ${index + 1}`))}`, head: by("Lena Hartwig") },
  locked: { text: `# Closed\n\n${headings(["Old", "Older", "Oldest"])}`, head: by("Tom Ahrens"), as: "viewer" },
} satisfies Record<string, NotePage>;
type NoteId = keyof typeof NOTES;

/** What the page says about the open note besides its text, and where that stands. */
type Shown = { text: string; line: string; contents: string[]; strokes: string[]; current: string[]; places: number[] };
type Watched = Window & { shown?: Shown[] };
/** Writes down each picture the browser paints that differs from the one before. */
const watch = (tab: Page) =>
  tab.evaluate(() => {
    const seen: Shown[] = [];
    (window as Watched).shown = seen;
    const probe = document.body.appendChild(document.createElement("i"));
    probe.style.cssText = "position:fixed;width:1px;height:1px;visibility:hidden";
    // A phone has the contents in the bar and no lines at the edge.
    const strokes = (selector: string) =>
      [...document.querySelectorAll(selector)]
        .filter((line) => line.getBoundingClientRect().height > 0)
        .map((line) => line.getAttribute("data-stroke")!);
    // Runs after the frame's own code and right before the paint.
    new ResizeObserver(() => {
      const surface = document.querySelector(".notebook-document-surface")!;
      const port = surface.querySelector(".k2b-scroll-area")!.getBoundingClientRect();
      const seenIn = (element: Element) => {
        const { top, bottom } = element.getBoundingClientRect();
        return bottom > port.top && top < port.bottom;
      };
      const rows = [...surface.querySelectorAll(".cm-content > *, .nb-contents li")].filter(seenIn);
      // The editor may keep the head of a note that is read further down, where nobody sees it.
      const head = [...surface.querySelectorAll(".cm-content .nb-head")].filter(seenIn);
      const words = (selector: string) =>
        head.flatMap((shown) => [...shown.querySelectorAll(selector)]).map((element) => element.textContent ?? "");
      const now: Shown = {
        text: rows.map((row) => row.textContent).join("|"),
        line: words(".nb-title-meta").join("|"),
        contents: words(".nb-contents .nb-nm"),
        strokes: strokes("[data-stroke]"),
        current: strokes("[data-stroke][data-current]"),
        places: rows.map((row) => row.getBoundingClientRect().top),
      };
      const before = seen.at(-1);
      // Nobody sees less than a pixel.
      const still = before?.places.length === now.places.length && now.places.every((top, row) => Math.abs(top - before.places[row]!) <= 1);
      if (!still || JSON.stringify({ ...now, places: [] }) !== JSON.stringify({ ...before, places: [] })) seen.push(now);
    }).observe(probe);
    const tick = () => {
      probe.style.width = probe.style.width === "1px" ? "2px" : "1px";
      requestAnimationFrame(tick);
    };
    tick();
  });
const shown = (tab: Page) => tab.evaluate(() => (window as Watched).shown!);

const open = async (width: number, id: NoteId = "note01") => {
  const context = await browser.newContext({
    viewport: { width, height: width < 600 ? 844 : 900 },
    isMobile: width < 600,
    hasTouch: width < 600,
    colorScheme: "light",
  });
  const tab = await context.newPage();
  tab.setDefaultTimeout(20_000);
  const errors = pageErrors(tab);
  await tab.goto(site.serve(NOTES.note01, NOTES).replace("note01", id));
  await tab.locator(".cm-content").waitFor();
  await watch(tab);
  await picturesOf(tab, id, 0);
  return { tab, errors, close: () => context.close() };
};
/** As a link to the note does. */
const go = (tab: Page, id: string) =>
  tab.evaluate((id) => {
    const link = document.body.appendChild(document.createElement("a"));
    link.href = `/app/notebooks/book01/notes/${id}`;
    link.click();
    link.remove();
  }, id);
/** The pictures since `from`, once the note is there and has not changed for a while. */
const picturesOf = async (tab: Page, id: NoteId, from: number) => {
  await tab.waitForURL(`**/notes/${id}`);
  const title = /^# (.*)/.exec(NOTES[id].text)?.[1] ?? "";
  // A note that opens further down does not draw its title.
  await tab.waitForFunction((title) => document.title.startsWith(title), title);
  for (let quiet = 0, count = -1; quiet < 6; quiet++) {
    await tab.waitForTimeout(100);
    const { length } = await shown(tab);
    if (length !== count) quiet = 0;
    count = length;
  }
  return (await shown(tab)).slice(from);
};
const change = async (tab: Page, id: NoteId, act: () => Promise<unknown> = () => go(tab, id)) => {
  const from = (await shown(tab)).length;
  await act();
  return picturesOf(tab, id, from);
};
const scrollTo = (tab: Page, top: number) =>
  tab.locator(".notebook-document-surface .k2b-scroll-area").evaluate((port, top) => port.scrollTo(0, top), top);
const scrollTop = (tab: Page) => tab.locator(".notebook-document-surface .k2b-scroll-area").evaluate((port) => port.scrollTop);

/** The same picture, each row within a pixel of its place. */
const expectSame = (picture: Shown, other: Shown) => {
  expect({ ...picture, places: [] }).toEqual({ ...other, places: [] });
  expect(picture.places).toHaveLength(other.places.length);
  for (const [row, top] of picture.places.entries()) expect(Math.abs(top - other.places[row]!)).toBeLessThanOrEqual(1);
};

const names = (id: NoteId) => [...NOTES[id].text.matchAll(/^## (.*)/gm)].map(([, name]) => name!);
/** The words of the head that this note has: 12 of many headings, and none below three. */
const headOf = (id: NoteId) => ({
  line: NOTES[id].text ? NOTES[id].head!.noteAuthors!.lastEditedBy!.displayName : "",
  contents: names(id).length < 3 ? [] : names(id).slice(0, names(id).length > 13 ? 12 : undefined),
});
const expectHead = (picture: Shown | undefined, id: NoteId) => {
  const { line, contents } = headOf(id);
  expect(picture?.contents, id).toEqual(contents);
  if (line) expect(picture?.line, id).toContain(line);
  else expect(picture?.line, id).toBe("");
};

for (const width of [1440, 390])
  test(`${width}: the next note has its line and its contents in its first picture, and nothing of the note before`, async () => {
    const { tab, errors, close } = await open(width);
    try {
      for (const id of ["other2", "short3", "many05", "empty4", "note01", "short3", "other2"] as const) {
        const pictures = await change(tab, id);
        expectSame(pictures[0]!, pictures.at(-1)!);
        expect(pictures, id).toHaveLength(1);
        expectHead(pictures[0], id);
        expect(pictures[0]!.strokes, id).toEqual([]);
      }
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

test("the lines at the edge are those of the open note, also when both notes name a heading alike", async () => {
  const { tab, close } = await open(1440);
  try {
    const crew = async () => {
      await tab.evaluate(() => document.querySelector<HTMLElement>('.nb-contents [data-nb-heading*="crew"]')!.click());
      await tab.waitForFunction(() => document.querySelector("[data-stroke][data-current]"));
    };
    await crew();
    const read = (await picturesOf(tab, "note01", 0)).at(-1)!;
    expect(read.strokes).toHaveLength(4);
    expect(read.current).toHaveLength(1);
    // The next note opens at its top, where its contents are in view.
    const next = await change(tab, "other2");
    expect(next).toHaveLength(1);
    expect(next[0]!.strokes).toEqual([]);
    await crew();
    // Back at the place in the text, with the lines of that note and the same one marked.
    const back = await change(tab, "note01", () => tab.evaluate(() => history.back()));
    expectSame(back[0]!, read);
    expect(back).toHaveLength(1);
    // And one without contents has no lines, wherever the note before was read.
    const short = await change(tab, "short3");
    expect(short).toHaveLength(1);
    expect(short[0]!.strokes).toEqual([]);
    // An open list goes with its note: the next one shows only its lines.
    await change(tab, "note01");
    await scrollTo(tab, 1500);
    await hoverInPlace(tab.locator(".nb-strokes-lines"));
    await tab.locator(".nb-strokes li").first().waitFor();
    await change(tab, "other2");
    await tab.mouse.move(400, 400);
    await scrollTo(tab, 1500);
    await tab.locator('[data-stroke="boats"]').waitFor();
    expect(await tab.locator(".nb-strokes li").count()).toBe(0);
  } finally {
    await close();
  }
}, 60_000);

test("going quickly through notes shows each one whole, and an answer that comes late changes nothing", async () => {
  const { tab, errors, close } = await open(1440);
  try {
    const whole = (pictures: Shown[], first: NoteId) => {
      for (const picture of pictures) {
        const id = (Object.keys(NOTES) as NoteId[]).find((id) => {
          const title = /^# (.*)/.exec(NOTES[id].text)?.[1];
          return title ? picture.text.startsWith(title) : picture.contents.length === 0 && picture.line === "";
        });
        expectHead(picture, id ?? first);
        expect(picture.strokes).toEqual([]);
      }
    };
    const quick = await change(tab, "short3", async () => {
      for (const id of ["other2", "empty4", "many05", "note01", "other2", "short3"]) {
        await go(tab, id);
        await tab.waitForTimeout(30);
      }
    });
    whole(quick, "short3");
    // The answers with these notes wait, and the person stays with the last one.
    const release = site.holdNext();
    const late = await change(tab, "empty4", async () => {
      for (const id of ["many05", "other2", "empty4"]) await go(tab, id);
      await tab.waitForTimeout(100);
      release();
    });
    expect(late).toHaveLength(1);
    expectHead(late[0], "empty4");
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

test("to a note that can only be read and back again, each has its own line and contents", async () => {
  const { tab, close } = await open(1440, "other2");
  try {
    for (const id of ["locked", "short3"] as const) {
      // The editor cannot open or leave such a note, so its page loads.
      await go(tab, id);
      await tab.waitForURL(`**/notes/${id}`);
      await tab.locator(".cm-content .nb-head").waitFor();
      await watch(tab);
      expectHead((await picturesOf(tab, id, 0)).at(-1), id);
    }
  } finally {
    await close();
  }
}, 60_000);

test("a note read inside its contents comes back there, on the way back and after a reload", async () => {
  const { tab, close } = await open(1440, "many05");
  try {
    await scrollTo(tab, 260);
    const read = (await picturesOf(tab, "many05", 0)).at(-1)!;
    const place = await scrollTop(tab);
    expect(place).toBeGreaterThan(200);
    // The title is out of view, and the contents are not.
    expect(read.text).not.toStartWith("Stock");
    expect(read.strokes).toEqual([]);
    await tab.waitForFunction(() => !!history.state?.["notebooks.reading"]);
    await change(tab, "note01");
    const back = await change(tab, "many05", () => tab.evaluate(() => history.back()));
    expect(back).toHaveLength(1);
    expectSame(back[0]!, read);
    expect(Math.abs((await scrollTop(tab)) - place)).toBeLessThanOrEqual(1);
    await tab.reload();
    await tab.locator('.cm-content[contenteditable="true"]').waitFor();
    await watch(tab);
    await picturesOf(tab, "many05", 0);
    expect(Math.abs((await scrollTop(tab)) - place)).toBeLessThanOrEqual(1);
  } finally {
    await close();
  }
}, 60_000);
