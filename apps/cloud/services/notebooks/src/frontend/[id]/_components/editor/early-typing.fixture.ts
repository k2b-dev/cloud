import type { Page, Route } from "playwright";
import { TOGGLE_RICH_MODE_EVENT } from "../detail/events";
import { openEarly, settle } from "./note-preview.browser-fixture";

export const FIELD = 'textarea[aria-label="Note editor surface"]';
export const WRITABLE = '.cm-content[contenteditable="true"]';
/** Holds the note's document too: without it the editor stands there and takes no input. */
export const openHeld = async (page: Page, query: string, answer = (route: Route) => route.continue()) => {
  let read = () => {};
  const held = new Promise<void>((resolve) => {
    read = resolve;
  });
  await page.route("**/notes/note01/document*", async (route) => {
    await held;
    await answer(route);
  });
  return { ...(await openEarly(page, query)), read };
};
/** The point before a letter of a text, in the early view or in the editor. */
export const pointAt = async (page: Page, before: string, after: string) => {
  const point = await page.waitForFunction(
    ([before, after]) => {
      const root = document.querySelector("#notebook-note-preview .notebook-note-preview__rows") ?? document.querySelector(".cm-content")!;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = node.textContent!.indexOf(before! + after!);
        if (at < 0) continue;
        const range = document.createRange();
        range.setStart(node, at + before!.length);
        range.setEnd(node, at + before!.length + 1);
        const box = range.getBoundingClientRect();
        return { x: box.left + 1, y: box.top + box.height / 2 };
      }
      return null;
    },
    [before, after],
  );
  return (await point.jsonValue())!;
};
export const clickBefore = async (page: Page, before: string, after: string) => {
  const { x, y } = await pointAt(page, before, after);
  await page.mouse.click(x, y);
};
let clipboard: Promise<unknown> = Promise.resolve();
/**
 * Copies a text on another page and pastes it here, with the browser's own keys. One after the other: all pages of a
 * browser share one clipboard, and a copy on one page empties a paste that another page is just reading.
 */
export const paste = (page: Page, text: string): Promise<void> => {
  const pasted = clipboard.then(async () => {
    const other = await page.context().browser()!.newPage();
    try {
      await other.setContent("<textarea></textarea>");
      await other.locator("textarea").fill(text);
      for (const key of ["a", "c"]) await other.keyboard.press(`ControlOrMeta+${key}`);
    } finally {
      await other.close();
    }
    await page.keyboard.press("ControlOrMeta+v");
  });
  clipboard = pasted.catch(() => {});
  return pasted;
};
export const MOMENTS = ["the early view", "an editor that takes no input yet"] as const;
export const NOTICE = ":::info\nIm Kasten steht etwas.\n:::";
export const HEAD = "# Kopf\n\nEingang der Ware am Montag.";
export const note = (...blocks: string[]) => [HEAD, ...blocks, "Letzte Zeile."].join("\n\n");
/** What the editor of the page holds. What differs from a given text is taken back first. */
export const noteText = (page: Page, given?: string) =>
  page.evaluate((given) => {
    const { view } = (document.querySelector(".cm-content") as Element & { cmTile: { view: import("@codemirror/view").EditorView } })
      .cmTile;
    const now = view.state.doc.toString();
    if (given === undefined || now === given) return now;
    const shorter = Math.min(now.length, given.length);
    let from = 0;
    while (from < shorter && now[from] === given[from]) from++;
    let same = 0;
    while (same < shorter - from && now.at(-1 - same) === given.at(-1 - same)) same++;
    view.dispatch({ changes: { from, to: now.length - same, insert: given.slice(from, given.length - same) } });
    return view.state.doc.toString();
  }, given);
export const editorLines = (page: Page) =>
  page
    .locator(".cm-content > .cm-line")
    .evaluateAll((lines) => lines.map((line) => line.textContent!.replaceAll("\u00a0", " ").replaceAll("\u200b", "")));
/** The note's Markdown. */
export const markdownOf = async (page: Page) => {
  await page.evaluate((type) => window.dispatchEvent(new CustomEvent(type)), TOGGLE_RICH_MODE_EVENT);
  await page.locator(".cm-lineNumbers").waitFor();
  await settle(page);
  return (await editorLines(page)).join("\n");
};
