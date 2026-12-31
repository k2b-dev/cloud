import { expect } from "bun:test";
import type { Browser, Locator, Page } from "playwright";
import { settled } from "../../../../../../packages/ui/test/browser";
import { GARDEN, PLANS, usual } from "./files-scenes.fixture";
import { type FakeFiles, idOf } from "./files-server.fixture";
import { type OpenFiles, openFiles, press } from "./files-shell.fixture";

// What the tests of what a person does in Files share: the page, what it shows, and what a person does there.

export const inFiles = async (
  browser: Browser,
  files: FakeFiles,
  options: Parameters<typeof openFiles>[2],
  run: (page: OpenFiles & { tab: Page }) => Promise<void>,
) => {
  const page = await openFiles(browser, files, options);
  try {
    await run(page);
    expect(page.errors).toEqual([]);
  } finally {
    await page.context.close();
  }
};

export const isPhone = (tab: Page) => tab.viewportSize()!.width < 600;
/** The entries as they show: the wide table, the rows of a phone, or the tiles. */
export const main = (tab: Page) =>
  tab
    .locator('[data-scroll-preserve="files"]')
    .locator(`[data-k2-part="${isPhone(tab) ? "List" : "Table"}"], [data-k2-part="Tiles"]`)
    .first();
export const entry = (tab: Page, id: string): Locator =>
  main(tab).locator(`a[href^="/app/files/${id}"], a[href="/api/files/entries/${id}/content"]`).first();
export const names = (tab: Page) =>
  main(tab)
    .locator("tbody tr a")
    .evaluateAll((links) => links.map((link) => link.querySelector(".k2-hidden-text")?.textContent ?? link.textContent));
export const focused = (tab: Page) =>
  tab.evaluate(() => document.activeElement?.closest("a")?.getAttribute("href") ?? document.activeElement?.tagName ?? null);
export const until = async (what: string, check: () => Promise<boolean> | boolean) => {
  const end = performance.now() + 8_000;
  while (!(await check())) {
    if (performance.now() > end) throw new Error(`Waited in vain: ${what}`);
    await Bun.sleep(20);
  }
};
export const focusOn = (tab: Page, id: string) => until(`the focus on ${id}`, async () => (await focused(tab))?.includes(id) ?? false);
export const at = (tab: Page) => new URL(tab.url()).pathname + new URL(tab.url()).search;
export const idNamed = (files: FakeFiles, name: string) =>
  [...files.entries.values()].find((each) => each.name === name)?.id ?? `no entry ${name}`;
export const garden = `/app/files/${GARDEN}`;
export const plans = `/app/files/${PLANS}`;

export const openNew = async (tab: Page, ...labels: string[]) => {
  await press(tab.getByRole("button", { name: "Neu", exact: true }));
  for (const label of labels) await press(tab.getByRole("menuitem", { name: label }));
};
/** Chooses files after the press that asks for them: Cloud shows where files can come from, and the device is one place. */
export const pick = async (tab: Page, press: () => Promise<unknown>, chosen: { name: string; mimeType: string; buffer: Buffer }[]) => {
  const chooser = tab.waitForEvent("filechooser");
  await press();
  const device = tab.locator("dialog[open] .k2b-dropzone");
  const shown = await Promise.race([device.waitFor().then(() => true), chooser.then(() => false)]);
  if (shown) await tab.keyboard.press("Enter");
  await (await chooser).setFiles(chosen);
};
export const field = (tab: Page) => tab.getByRole("dialog").getByRole("textbox", { name: "Name" });

/** Drops files on the page and says whether the page kept the browser from opening it in its place. */
export const drop = (tab: Page, ...names: string[]) =>
  tab.evaluate((fileNames) => {
    const data = new DataTransfer();
    for (const name of fileNames) data.items.add(new File(["text"], name));
    const at = document.querySelector("[data-k2-workspace]")!;
    return ["dragenter", "dragover", "drop"]
      .map((type) => new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }))
      .map((event) => !at.dispatchEvent(event))
      .at(-1);
  }, names);

/** The first entry that stands whole in the list's window, and how far below the window's edge. */
export const topEntry = (tab: Page) =>
  main(tab).evaluate((list) => {
    let area: Element | null = list;
    while (area && !(area.scrollHeight > area.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(area).overflowY)))
      area = area.parentElement;
    const edge = (area ?? document.documentElement).getBoundingClientRect().top;
    const head = list.querySelector("thead")?.getBoundingClientRect().height ?? 0;
    const entries = [...list.querySelectorAll<HTMLElement>("tbody tr, [role=listitem]")].filter((row) => row.querySelector("a[href]"));
    const first = entries.find((row) => row.getBoundingClientRect().top >= edge + head - 1);
    return {
      id: first?.querySelector("a[href]")?.getAttribute("href") ?? null,
      y: Math.round(first?.getBoundingClientRect().top ?? -1),
      scrolled: Math.round(area?.scrollTop ?? 0),
    };
  });
export const middleOf = async (what: Locator) => {
  const box = (await what.boundingBox())!;
  return [box.x + Math.min(30, box.width / 2), box.y + box.height / 2] as const;
};
/** The entry that a click at this point would hit. */
export const under = (tab: Page, x: number, y: number) =>
  tab.evaluate(
    ([left, top]) =>
      document.elementFromPoint(left!, top!)?.closest("tbody tr, [role=listitem]")?.querySelector("a[href]")?.getAttribute("href") ?? null,
    [x, y],
  );
export const scroll = async (tab: Page, by: number) => {
  await settled(tab);
  const before = (await topEntry(tab)).scrolled;
  // Playwright cannot swipe, and its WebKit turns no wheel on a phone.
  if (isPhone(tab)) await tab.locator('[data-scroll-preserve="files"]').evaluate((column, way) => column.scrollBy(0, way), by);
  else {
    const box = (await main(tab).boundingBox())!;
    await tab.mouse.move(box.x + 60, 500);
    await tab.mouse.wheel(0, by);
  }
  await until("the list scrolled", async () => (await topEntry(tab)).scrolled !== before);
  await Bun.sleep(250);
  await settled(tab);
};
export const slips = (count: number, files = usual()) => {
  for (let index = 1; index <= count; index++)
    files.add(GARDEN, `Zettel ${index}.txt`, 100 + ((index * 37) % 5_000), { id: idOf(0x20000 + index) });
  return files;
};
export const slip = (index: number) => idOf(0x20000 + index);
export const text = (name: string) => ({ name, mimeType: "text/plain", buffer: Buffer.from("a") });
/** Starts an upload that ends when the returned function is called. */
export const slowUpload = async (tab: Page, files: FakeFiles, name = "Neu dabei.txt") => {
  const wait = Promise.withResolvers<void>();
  files.before = ({ path }) => (path.endsWith("/files") ? wait.promise : undefined);
  await pick(tab, () => openNew(tab, "Hochladen"), [text(name)]);
  await tab.getByText(`„${name}“ wird hochgeladen`).waitFor();
  return async ({ elsewhere = false } = {}) => {
    const reads = files.reads.length;
    wait.resolve();
    await tab.getByText(`„${name}“ hochgeladen`).first().waitFor();
    if (!elsewhere) await until("the list read again", () => files.reads.length > reads);
  };
};
