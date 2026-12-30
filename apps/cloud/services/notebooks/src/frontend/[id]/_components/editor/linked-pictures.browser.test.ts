/**
 * What a person writes and deletes beside a picture in a link, and where the caret goes (#6947). `linked-pictures.fixture.ts`
 * says what each action does.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, settled } from "../../../../../../../../../packages/ui/test/browser";
import { EDITS } from "./drawn-blocks.fixture";
import { BESIDE_PICTURES } from "./linked-pictures.fixture";
import { openNote } from "./long-note.browser";
import { startNotebookEditorFixture } from "./shared-text-editor.browser-fixture";

let browser: Browser;
let server: Awaited<ReturnType<typeof startNotebookEditorFixture>>;
beforeAll(async () => {
  server = await startNotebookEditorFixture();
  browser = await launchBrowser();
}, 60_000);
afterAll(async () => {
  await browser?.close();
  server?.stop();
});

const picture = (name: string) => `![${name}](attach://Pict01 =120x80)`;
const SOURCES = {
  "a picture": picture("Site"),
  "a picture in a link": `[${picture("Site")}](note://note03)`,
  "two pictures in a link": `[${picture("Site")} ${picture("Dock")}](note://note03)`,
};

type Seen = { text: string; anchor: number; head: number; pictures: number };
/** What a person sees, in the words of the fixture. */
const told = ({ text, anchor, head, pictures }: Seen, source: string): string => {
  const [piece, name] = [
    [source, pictures ? "drawn" : "source"],
    [source.slice(1), "source without its first sign"],
    [source.slice(0, -1), "source without its last sign"],
  ].find(([piece]) => text.includes(piece!)) ?? ["", ""];
  const from = text.indexOf(piece!);
  const to = from + piece!.length;
  // Each sign goes to its place from the end on, so that the places in front of it stay right.
  let [before, inside, after] = [text.slice(0, from), "", text.slice(to)];
  for (const [at, sign] of [[head, "|"] as const, ...(anchor === head ? [] : [[anchor, "‹"] as const])].sort(
    ([one], [other]) => other - one,
  )) {
    if (at <= from) before = before.slice(0, at) + sign + before.slice(at);
    else if (at >= to) after = after.slice(0, at - to) + sign + after.slice(at - to);
    else inside = ` ${sign}${at - from <= source.length / 2 ? at - from : at - to}${inside}`;
  }
  return `${before}<${name}${inside}>${after}`.replaceAll("\n", "⏎");
};

type Start = { note: string; anchor: number; head: number } | "undo" | null;
/** Shows a note with this selection, or takes the last edit back, and tells what the page shows once it holds still. */
const look = (page: Page, start: Start): Promise<Seen> =>
  page.evaluate(async (start) => {
    const { noteHarness } = window;
    if (start === "undo") await noteHarness.undo();
    else if (start) {
      noteHarness.reset(start.note);
      noteHarness.caret(start.anchor, start.head);
    }
    for (let frame = 0; frame < 2; frame++) await new Promise<void>((done) => requestAnimationFrame(() => done()));
    const { anchor, head } = noteHarness.blocks();
    return { text: noteHarness.editorText(), anchor, head, pictures: document.querySelectorAll(".cm-image-widget").length };
  }, start);

/** Presses into the line above or below the picture, or beside the picture in the margin of the text. */
const click = async (page: Page, where: string) => {
  if (where === "above" || where === "below") {
    const line = page.locator(".cm-line", { hasText: where === "above" ? "Above" : "Below" });
    return line.click({ position: { x: 60, y: 8 } });
  }
  await settled(page);
  const { x, y } = await page.evaluate((where) => {
    const text = document.querySelector(".cm-content")!.getBoundingClientRect();
    const pictures = [...document.querySelectorAll(".cm-image-widget")];
    // The source of a picture shows in one line.
    const line = [...document.querySelectorAll(".cm-line")].find((line) => line.textContent?.includes("![Site]"));
    // At the height of the first picture on the left, and of the last one's caption on the right.
    if (where === "left") return { x: text.left - 20, y: (pictures[0] ?? line!).getBoundingClientRect().top + 10 };
    return { x: text.right + 20, y: (pictures.at(-1) ?? line!).getBoundingClientRect().bottom - 10 };
  }, where);
  await page.mouse.click(x, y);
};
const act = (page: Page, action: string) => {
  if (action.startsWith("click ")) return click(page, action.slice("click ".length));
  return EDITS[action]?.(page) ?? page.keyboard.press(action);
};

/** Where a person starts, as the ends of the selection. */
const startsAt = (note: string, source: string, place: string): [anchor: number, head: number] => {
  const from = note.indexOf(source);
  const to = from + source.length;
  if (place === "line above, selected") return [note.indexOf("Above"), from];
  // As with Shift+ArrowLeft from the line below.
  if (place === "break below, selected") return [to + 1, to];
  if (place === "break and mark below, selected") return [note.indexOf("Below"), to];
  const caret = {
    "above, middle": note.indexOf("Above") + 2,
    "above, end": note.indexOf("Above") + 5,
    "empty line above": from - 1,
    start: from,
    end: to,
    "empty line below": to + 1,
    "mark below": to + 1,
    "below, start": note.indexOf("Below"),
    "below, middle": note.indexOf("Below") + 2,
  }[place]!;
  return [caret, caret];
};

for (const [kind, source] of Object.entries(SOURCES))
  test(`what the arrow keys, the other keys, a press and an edit do beside ${kind}`, async () => {
    const jobs = Object.entries(BESIDE_PICTURES)
      // The first and the last line of a note matter to the link, however many pictures it holds.
      .filter(([lines]) => kind === "a picture in a link" || (lines.includes("First") && lines.includes("Last")))
      .flatMap(([lines, places]) =>
        Object.entries(places).flatMap(([place, rows]) =>
          rows
            // Only Chromium lets a test delete with a key that has no name.
            .filter(([action]) => browserName === "chromium" || action !== "a key without a name deletes back")
            .map(([action, linked, plain = linked]) => ({ lines, place, action, expected: kind === "a picture" ? plain : linked })),
        ),
      );
    const found: Record<string, string> = {};
    const lane = async () => {
      const page = await openNote(browser, server.url, "# Title", "Title", { width: 1000, height: 700 });
      for (let job = jobs.shift(); job; job = jobs.shift()) {
        const { lines, place, action, expected } = job;
        const name = `${lines}, ${place}: ${action}`;
        const note = lines.replace("<P>", source).replaceAll("⏎", "\n");
        const [anchor, head] = startsAt(note, source, place);
        // Where the last press was, the pointer could rest on a link of this note, and the preview of that link cover a line.
        await page.mouse.move(0, 0);
        const before = await look(page, { note, anchor, head });
        await act(page, action);
        const after = await look(page, null);
        const seen = told(after, source);
        const right = expected.endsWith("…") ? seen.startsWith(expected.slice(0, -1)) : seen === expected;
        if (!right) found[name] = `${seen}, and not ${expected}`;
        if (after.text === note) continue;
        let back = await look(page, "undo");
        // Typed words can be more than one step.
        for (let step = 0; action === "words" && back.text !== note && step < 2; step++) back = await look(page, "undo");
        if (back.text !== note || back.pictures !== before.pictures) found[`${name}, undone`] = told(back, source);
      }
      await page.close();
    };
    await Promise.all([lane(), lane(), lane(), lane()]);
    expect(found).toEqual({});
  }, 120_000);
