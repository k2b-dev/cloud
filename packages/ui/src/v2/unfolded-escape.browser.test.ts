import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import type { Container, Content, Folds, Place } from "../../test/unfolded-escape.client";
import { bundleV2Entry } from "../../test/v2-bundle";

// Something that folds stands around other things: an unfolded row of a table, an unfolded entry of a timeline. One Escape
// moves exactly one thing. What is innermost decides first, also a field of the application with Solid's `onKeyDown`; what
// is left folds the row or the entry; and what is left after that closes the container (#6741, #6742).

const ui = resolve(import.meta.dir, "../..");
const css = readFileSync(resolve(ui, "dist/styles.css"), "utf8") + readFileSync(resolve(ui, "src/v2/v2.css"), "utf8");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";

let browser: Browser;
let script: string;
beforeAll(async () => {
  [script, browser] = await Promise.all([bundleV2Entry("unfolded-escape.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});
const withPage = async (run: (page: Page) => Promise<void>) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    const errors = pageErrors(page);
    await page.setContent(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2b-ui k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: script });
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

/** What a person sees: whether a list is open and the details are, and the texts. `null` is a field that is gone. */
type Seen = { list: boolean; own: string | null; unfolded: boolean; note: string | null; subject: string | null };
const read = async (page: Page): Promise<Seen> => {
  await settled(page);
  return page.evaluate(() => {
    const text = (label: string) => document.querySelector<HTMLInputElement>(`.folding input[aria-label="${label}"]`)?.value ?? null;
    return {
      list: [...document.querySelectorAll(":popover-open")].some(
        (popup) => !popup.querySelector(".folding") && !popup.matches(".k2-backdrop, .k2b-toast-viewport") && popup.checkVisibility(),
      ),
      own: text("Own"),
      unfolded: document.querySelector(".folding .details") !== null,
      note: text("Note in the details"),
      subject: text("Subject"),
    };
  });
};

const containers: Container[] = ["page", "dialog", "drawer", "popover", "window"];
const folding: Folds[] = ["table", "timeline"];
const contents: Content[] = ["select", "suggestions", "search", "dropdown", "date", "clearing", "plain", "nothing"];
const places: Place[] = ["row", "details"];

/** Unfolds, types in the container and in the details, and uses the control: opens its list or types in it. */
const start = async (page: Page, content: Content) => {
  const inside = page.locator(".folding");
  await page.getByLabel("Subject").fill("Pallets for Monday");
  await inside.locator(".k2-row-expand:visible, .k2-event-toggle").first().focus();
  await page.keyboard.press("Enter");
  await page.getByLabel("Note in the details").fill("Two are broken");
  const own = inside
    .getByLabel("Own")
    .or(inside.getByRole("button", { name: "Own" }))
    .first();
  // With the keyboard: the button that unfolds an entry of a timeline covers its whole row, so the mouse reaches no control there.
  await own.focus();
  if (content === "select" || content === "dropdown") await page.keyboard.press("Enter");
  if (content === "date") await page.keyboard.press("ArrowDown");
  if (content === "clearing" || content === "plain" || content === "suggestions") await page.keyboard.type("mine");
  if (content === "suggestions" || content === "search") await page.getByRole("option", { name: "Alder" }).waitFor();
};
/** What a person sees at first and after each Escape. */
const steps = (container: Container, content: Content, place: Place, first: Seen): [string, Seen][] => {
  const all: [string, Seen][] = [["at first", first]];
  const next = (name: string, change: Partial<Seen>) => all.push([name, { ...(all.at(-1)?.[1] ?? first), ...change }]);
  if (first.list) next("closes the list", { list: false });
  // a text that nobody chose from the suggestions goes back to the one before
  if (content === "clearing" || content === "suggestions") next("empties its own field", { own: "" });
  // the details go with everything in them; a field in the row stays with its text
  next("folds", { unfolded: false, note: null, ...(place === "details" && { own: null }) });
  if (container !== "page") next("closes the container", { own: null, subject: null });
  return all;
};

for (const container of containers)
  describe(`in a ${container}`, () => {
    for (const folds of folding)
      for (const place of places)
        test(
          `each Escape moves one thing, from a control in the ${place} of a ${folds} outwards`,
          () =>
            withPage(async (page) => {
              for (const content of contents) {
                await page.mouse.move(5, 890);
                await page.evaluate((scene) => window.show(scene), { container, folds, content, place });
                await start(page, content);
                const expected = steps(container, content, place, {
                  list: ["select", "suggestions", "search", "dropdown", "date"].includes(content),
                  own: ["clearing", "plain", "suggestions"].includes(content) ? "mine" : ["search", "date"].includes(content) ? "" : null,
                  unfolded: true,
                  note: "Two are broken",
                  subject: "Pallets for Monday",
                });
                const seen: typeof expected = [];
                for (const [name] of expected) {
                  if (seen.length > 0) await page.keyboard.press("Escape");
                  seen.push([name, await read(page)]);
                }
                expect({ content, seen }).toEqual({ content, seen: expected });
                await page.evaluate(() => window.show());
                await settled(page);
              }
            }),
          60_000,
        );
  });
