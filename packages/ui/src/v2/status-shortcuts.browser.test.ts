import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type axeCore from "axe-core";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-status-shortcuts.client";
import { measureV2Layout } from "./testing";

// A status row that names its column's keys (test/v2-status-shortcuts.fixture.tsx): keycaps and a quiet word each, at
// the end of the statement and before the filter. They take only what the lead and the figures leave once both have
// their whole width, on one line, the later ones giving way whole: a shortcut is in sight whole or not at all. A touch
// screen does not show them, and nothing else in the row moves for that. The page is the server's markup brought to
// life, and coming alive shows or hides no shortcut and moves nothing.

declare global {
  interface Window {
    axe?: typeof axeCore;
  }
}

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const axeSource = readFileSync(Bun.resolveSync("axe-core/axe.min.js", import.meta.dir), "utf8");
const testCss = (root: number | undefined) =>
  `html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0 ${root ? "auto" : "0"} 0 0; ${root ? `width: ${root}px;` : ""} display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }`;

let browser: Browser;
let client: string;
let render: (long: boolean) => { html: string; script: string };
beforeAll(async () => {
  const server = resolve(mkdtempSync(resolve(tmpdir(), "k2-status-shortcuts-")), "_ssr/server.js");
  await Bun.write(server, await bundleV2Entry("v2-status-shortcuts.server.tsx", "ssr"));
  ({ render } = await import(server));
  [client, browser] = await Promise.all([bundleV2Entry("v2-status-shortcuts.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

type Box = { left: number; right: number; top: number; bottom: number };
type Place = "whole" | "gone" | "cut";

/**
 * The row's height and parts. Each shortcut and figure is `whole` (in sight, inside its one line and the row), `gone`
 * (not drawn, or wrapped out of its line below it, whole) or `cut` (partly in sight: never right).
 */
const read = (page: Page) =>
  page.evaluate(() => {
    const row = document.querySelector<HTMLElement>("[data-k2-part='StatusRow']")!;
    const edge = row.getBoundingClientRect();
    const box = (element: Element | null | undefined): Box | null => {
      if (!element) return null;
      const r = element.getBoundingClientRect();
      return { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom) };
    };
    const place = (part: HTMLElement, line: HTMLElement): Place => {
      if (!line.checkVisibility() || !part.checkVisibility()) return "gone";
      const strip = line.getBoundingClientRect();
      const r = part.getBoundingClientRect();
      if (r.width === 0) return "gone";
      const inside = (outer: DOMRect) =>
        r.left >= outer.left - 0.5 && r.right <= outer.right + 0.5 && r.top >= outer.top - 0.5 && r.bottom <= outer.bottom + 0.5;
      if (inside(strip) && inside(edge)) return "whole";
      return r.top >= strip.bottom - 0.5 ? "gone" : "cut";
    };
    const lead = row.querySelector<HTMLElement>(".k2-status-lead")!;
    const group = row.querySelector<HTMLElement>(".k2-status-keys")!;
    const facts = row.querySelector<HTMLElement>(".k2-status-facts");
    const label = group.querySelector<HTMLElement>(".k2-status-key");
    return {
      height: Math.round(edge.height),
      row: box(row)!,
      lead: { box: box(lead)!, cut: lead.scrollWidth > lead.clientWidth + 0.5 },
      group: group.checkVisibility() ? box(group) : null,
      end: box(row.querySelector(".k2-bar-end > .k2-btn")),
      keys: [...group.querySelectorAll<HTMLElement>(":scope > .k2-status-key")].map((key) => ({
        label: [...key.childNodes]
          .filter((node) => node.nodeType === 3)
          .map((node) => node.textContent)
          .join(""),
        place: place(key, group),
      })),
      facts: facts
        ? [...facts.querySelectorAll<HTMLElement>(".k2-fact")].map((fact) => ({ box: box(fact)!, place: place(fact, facts) }))
        : [],
      colour: label ? getComputedStyle(label).color : "",
    };
  });
type Picture = Awaited<ReturnType<typeof read>>;

/**
 * The server's markup at `width` (the root `root` px wide, else the window's), its picture read before the page comes
 * alive, then brought to life; `run` gets the live page and the server's picture.
 */
const withPage = async <T>(
  options: { width: number; touch?: boolean; long?: boolean; root?: number },
  run: (page: Page, sent: Picture) => Promise<T>,
): Promise<T> => {
  const touch = options.touch === true;
  const page = await browser.newPage({ viewport: { width: options.width, height: 800 }, hasTouch: touch });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    const sent = render(options.long === true);
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${sent.script}<style>${css}</style><style>${testCss(options.root)}</style></head><body class="k2-ui"><div id="root">${sent.html}</div></body></html>`,
    );
    // the page sees the pointer it was given
    expect(await page.evaluate(() => matchMedia("(hover: none) and (pointer: coarse)").matches)).toBe(touch);
    // settled: the server's picture before the page comes alive is the subject here
    const server = await read(page);
    await page.addScriptTag({ content: `window.__k2ShortcutsLong = ${options.long === true};` });
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Hydrated === true);
    await settled(page);
    const result = await run(page, server);
    expect(errors).toEqual([]);
    return result;
  } finally {
    await page.close();
  }
};

const axe = async (page: Page) => {
  await page.addScriptTag({ content: axeSource });
  return page.evaluate(async () => {
    const result = await window.axe!.run("[data-k2-part='StatusRow']", {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa"] },
    });
    return result.violations.map((found) => found.id);
  });
};

test("at 1440 the shortcuts stand whole at the end of the statement, before the filter, in a quiet colour", async () => {
  await withPage({ width: 1440 }, async (page, sent) => {
    const found = await read(page);
    // coming alive shows or hides no shortcut and moves nothing
    expect(found).toEqual(sent);
    expect(found.height).toBe(52);
    expect(found.lead.cut).toBe(false);
    expect(found.keys).toEqual([
      { label: "Wählen", place: "whole" },
      { label: "Auf- und zuklappen", place: "whole" },
      { label: "Übernehmen", place: "whole" },
    ]);
    // after the lead, right before the filter: the end of the start
    expect(found.group!.left).toBeGreaterThan(found.lead.box.right);
    expect(found.group!.right).toBeLessThanOrEqual(found.end!.left);
    expect(found.end!.left - found.group!.right).toBeLessThanOrEqual(24);
    // the muted colour of the figures' words, not the text's
    const muted = await page.evaluate(() => {
      const probe = document.createElement("span");
      probe.style.color = "var(--k2-muted)";
      document.querySelector(".k2-ui")!.append(probe);
      const colour = getComputedStyle(probe).color;
      probe.remove();
      return colour;
    });
    expect(found.colour).toBe(muted);
    // both keyboards' caps of ⌘ ↵ are in the page; without an Apple keyboard named on <html> the other ones show
    const caps = await page.evaluate(() => {
      const shown = (selector: string) => [...document.querySelectorAll(selector)].map((key) => key.checkVisibility());
      return {
        other: shown(".k2-status-key [data-k2-kbd-other] .k2-kbd-key"),
        apple: shown(".k2-status-key [data-k2-kbd-apple] .k2-kbd-key"),
      };
    });
    expect(caps).toEqual({ other: [true, true], apple: [false, false] });
    expect((await measureV2Layout(page)).problems).toEqual([]);
    expect(await axe(page)).toEqual([]);
  });
});

// A long lead and two figures in a column just 16 px wider than they need without shortcuts (found by measuring, so
// the case does not hang on a font): the lead and the figures keep the width they have without shortcuts, whole, and
// the shortcuts take only what is left: each stands whole or goes whole, none is cut.
test("in a narrow column a long lead and its figures keep their whole width; the shortcuts take only what is left", async () => {
  await withPage({ width: 1440, root: 1400, long: true }, async (page, sent) => {
    expect(await read(page)).toEqual(sent);
    const column = await page.evaluate(() => {
      const root = document.getElementById("root")!;
      const keys = document.querySelector<HTMLElement>(".k2-status-keys")!;
      const lead = document.querySelector<HTMLElement>(".k2-status-lead")!;
      const strip = document.querySelector<HTMLElement>(".k2-status-facts")!;
      keys.style.setProperty("display", "none");
      // the lead whole and every figure whole in its line, at a root this wide
      const fits = (width: number) => {
        root.style.width = `${width}px`;
        const line = strip.getBoundingClientRect();
        return (
          lead.scrollWidth <= lead.clientWidth + 0.5 &&
          [...strip.querySelectorAll(".k2-fact")].every((fact) => {
            const r = fact.getBoundingClientRect();
            return r.width > 0 && r.right <= line.right + 0.5 && r.bottom <= line.bottom + 0.5;
          })
        );
      };
      let low = 200;
      let high = 1400;
      while (high - low > 1) {
        const middle = Math.floor((low + high) / 2);
        if (fits(middle)) high = middle;
        else low = middle;
      }
      keys.style.removeProperty("display");
      root.style.width = `${high + 16}px`;
      return high + 16;
    });
    // wide enough for the filter's words, so the case is not a phone's row
    expect(column).toBeGreaterThan(600);
    await settled(page);
    const found = await read(page);
    await page.evaluate(() => document.querySelector<HTMLElement>(".k2-status-keys")!.style.setProperty("display", "none"));
    const alone = await read(page);
    await page.evaluate(() => document.querySelector<HTMLElement>(".k2-status-keys")!.style.removeProperty("display"));
    // without shortcuts the lead and both figures stand whole: the case this row is about
    expect(alone.lead.cut).toBe(false);
    expect(alone.facts.map((fact) => fact.place)).toEqual(["whole", "whole"]);
    // with them, the lead and the figures stand exactly so
    expect([found.lead, found.facts]).toEqual([alone.lead, alone.facts]);
    expect(found.keys.map((key) => key.place)).not.toContain("cut");
    expect(found.end!.right).toBeLessThanOrEqual(found.row.right);
    expect((await measureV2Layout(page)).problems).toEqual([]);
  });
});

test("at 390 with a mouse the lead keeps its words, the shortcuts take what is left and give way whole, the later first", async () => {
  await withPage({ width: 390 }, async (page) => {
    const found = await read(page);
    expect(found.height).toBe(52);
    expect(found.lead.cut).toBe(false);
    // each shortcut stands whole or is gone whole; the ones in sight are the first ones
    const places = found.keys.map((key) => key.place);
    expect(places).not.toContain("cut");
    const seen = places.filter((place) => place === "whole").length;
    expect(places).toEqual(places.map((_, index) => (index < seen ? "whole" : "gone")));
    expect(places[0]).toBe("whole");
    expect(places.at(-1)).toBe("gone");
    // between the lead and the filter, which stays whole in the row
    expect(found.group!.left).toBeGreaterThanOrEqual(found.lead.box.right);
    expect(found.group!.right).toBeLessThanOrEqual(found.end!.left);
    expect(found.end!.right).toBeLessThanOrEqual(found.row.right);
    expect((await measureV2Layout(page)).problems).toEqual([]);
    expect(await axe(page)).toEqual([]);
  });
});

for (const width of [1440, 390])
  test(`at ${width} a touch screen does not show the shortcuts, and the lead and the filter stand where they stand with a mouse`, async () => {
    const mouse = await withPage({ width }, read);
    const touch = await withPage({ width, touch: true }, async (page, sent) => {
      const found = await read(page);
      // from the server's markup on: no shortcut comes or goes as the page comes alive
      expect(sent.keys).toEqual(found.keys);
      return found;
    });
    expect(touch.group).toBeNull();
    expect(touch.keys.every((key) => key.place === "gone")).toBe(true);
    expect([touch.height, touch.lead, touch.end]).toEqual([mouse.height, mouse.lead, mouse.end]);
  });
