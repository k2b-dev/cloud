import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { shippedV2Css } from "../../scripts/v2-island-css";
import { launchBrowser, settled } from "../../test/browser";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";
import { describeV2Page, measureV2Layout } from "./testing";

// A small island can stand wherever a v2 primitive stands. @k2b/ssr renders every island in a `<solid-island>` (a
// client in a `<solid-client>`) of `display: contents`; the shipped v2.css looks through it. Each recipe of the k2b-ui
// skill renders once without islands and once with its controls, and once with its blocks, each in an island of its
// own: every box, every drawn line and the outline stay the same.
const root = mkdtempSync(resolve(tmpdir(), "k2-v2-islands-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const recipesDir = resolve(import.meta.dir, "../../skills/k2b-ui/recipes");
const recipes = readdirSync(recipesDir)
  .filter((name) => name.endsWith(".tsx"))
  .sort();
const markup = new Map<string, string>();
for (const name of recipes) {
  const screen = (await import(resolve(recipesDir, name))) as { default: Parameters<typeof createComponent>[0] };
  markup.set(
    name,
    renderToString(() => createComponent(screen.default, {})),
  );
}
const source = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const shipped = shippedV2Css(source);
// The style `html()` of @k2b/ssr writes into every page.
const islandStyle = "solid-client,solid-island{display:contents}";
const testCss =
  "html, body { margin: 0; height: 100%; } .frame { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

const controls = [
  "Button",
  "Input",
  "Select",
  "DateInput",
  "Check",
  "Choice",
  "Tabs",
  "FilterBar",
  "Field",
  "Chip",
  "Avatar",
  "Text",
  "Inline",
  "Path",
  "Steps",
  "Progress",
];
const blocks = [
  "Bar",
  "StatusRow",
  "Section",
  "Group",
  "List",
  "Row",
  "Table",
  "Facts",
  "Notice",
  "Band",
  "Prose",
  "Cells",
  "Tiles",
  "Nav",
];
const modes = {
  controls: controls.map((name) => `[data-k2-part="${name}"]`).join(", "),
  blocks: blocks.map((name) => `[data-k2-part="${name}"]`).join(", "),
  // A row that is one island in its list (an HTML parser moves an element out of a table, so no table row). The row
  // before a marked one stays in the page: from an island of its own it could not see its neighbour and would keep its
  // quiet line, the one case scripts/v2-island-css.ts does not support. A list and its rows share an island.
  rows: '[data-k2-part="Row"]:not(:has(+ :is([data-current], [data-selected]))), [data-k2-part="Digest.Entry"], [data-k2-part="Field"], [data-k2-part="Cells.Cell"]',
};

/**
 * `wrap` puts each outermost match in an island of its own, as an application would write it; `empty` adds islands
 * that render nothing before and after it (three between two neighbours); `remove` takes it away, as the page would
 * stand without it.
 */
type Islands = { selector: string; as: "wrap" | "empty" | "remove" };

const page = async (css: string, html: string, width: number, islands?: Islands) => {
  const opened = await browser.newPage({ viewport: { width, height: 900 } });
  await opened.setContent(
    `<!doctype html><html lang="en-GB"><head><style>${islandStyle}</style><style>${css}</style><style>${testCss}</style></head>` +
      `<body class="k2-ui"><div class="frame">${html}</div></body></html>`,
  );
  if (islands)
    await opened.evaluate(({ selector, as }) => {
      const picked = [...document.querySelectorAll(selector)].filter((element) => !element.parentElement?.closest(selector));
      picked.forEach((element, index) => {
        if (as === "remove") {
          // a Table goes with its phone form
          if (element.nextElementSibling?.classList.contains("k2-table-phone")) element.nextElementSibling.remove();
          element.remove();
          return;
        }
        const island = (side: string) => {
          const made = document.createElement(index % 2 ? "solid-client" : "solid-island");
          made.dataset.id = `island-${index}${side}`;
          return made;
        };
        if (as === "empty") {
          // two before and one after: three empty islands stand between two neighbours. A Table is two siblings, its
          // large and its phone form, which no island can stand between: its islands stand around both.
          const last = element.nextElementSibling?.classList.contains("k2-table-phone") ? element.nextElementSibling : element;
          element.before(island("-before-1"), island("-before-2"));
          last.after(island("-after"));
          return;
        }
        // already in the island of the primitive it belongs to (a Table's phone form)
        if (element.closest("solid-island, solid-client")) return;
        const wrapper = island("");
        // a Table renders its large and its phone form side by side: an island that holds it holds both
        const phone = element.nextElementSibling?.classList.contains("k2-table-phone") ? element.nextElementSibling : null;
        element.replaceWith(wrapper);
        wrapper.append(element, ...(phone ? [phone] : []));
      });
    }, islands);
  await settled(opened);
  return opened;
};

/** Every island's content leaves (`out`), kept in a template outside the frame, or comes back. */
const moveContent = async (opened: Page, out: boolean) => {
  await opened.evaluate((out) => {
    document.querySelectorAll("solid-island, solid-client").forEach((island, index) => {
      const id = `kept-${index}`;
      let kept = document.head.querySelector<HTMLTemplateElement>(`template#${id}`);
      if (!kept) {
        kept = document.createElement("template");
        kept.id = id;
        document.head.append(kept);
      }
      if (out) kept.content.append(...island.childNodes);
      else island.append(kept.content);
    });
  }, out);
  await settled(opened);
};

/** Every box and every line a person sees: the boxes of all elements but the wrappers, with their drawn style. */
const snapshot = (opened: Page) =>
  opened.evaluate(() => {
    const properties = [
      "display",
      "position",
      "margin-top",
      "margin-right",
      "margin-bottom",
      "margin-left",
      "padding-top",
      "padding-right",
      "padding-bottom",
      "padding-left",
      "border-top",
      "border-right",
      "border-bottom",
      "border-left",
      "border-radius",
      "box-shadow",
      "outline",
      "background-color",
      "color",
      "font-size",
      "font-weight",
      "line-height",
      "opacity",
      "visibility",
      "overflow",
      "white-space",
      "text-overflow",
      "gap",
      "flex",
      "order",
      "z-index",
    ];
    const pseudo = ["content", "display", "position", "width", "height", "border-top", "border-bottom", "background-color", "box-shadow"];
    const rows: string[] = [];
    for (const element of document.querySelectorAll(".frame *")) {
      if (/^solid-(?:island|client)$/.test(element.localName)) continue;
      const box = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      const before = getComputedStyle(element, "::before");
      const after = getComputedStyle(element, "::after");
      const name = `${element.localName}${element.className && typeof element.className === "string" ? `.${element.className.trim().split(/\s+/).join(".")}` : ""}`;
      // A part out of sight at this width (the other form of a table, a phone-only bar) draws nothing; WebKit also
      // computes its display differently below a wrapper (`flex` against `inline-flex`), which no one sees.
      if (!element.getClientRects().length) {
        rows.push(`${name} hidden`);
        continue;
      }
      rows.push(
        [
          name,
          [box.x, box.y, box.width, box.height].map((value) => value.toFixed(2)).join(","),
          properties.map((property) => style.getPropertyValue(property)).join("|"),
          before.content === "none" ? "" : pseudo.map((property) => before.getPropertyValue(property)).join("|"),
          after.content === "none" ? "" : pseudo.map((property) => after.getPropertyValue(property)).join("|"),
        ].join(" "),
      );
    }
    return rows;
  });

/** The first rows that differ, so a failure names the element and what changed. */
const differences = (expected: string[], actual: string[]) => {
  const found: string[] = [];
  if (expected.length !== actual.length) found.push(`${expected.length} elements, then ${actual.length}`);
  for (let index = 0; index < Math.min(expected.length, actual.length) && found.length < 6; index++)
    if (expected[index] !== actual[index]) found.push(`- ${expected[index]}\n+ ${actual[index]}`);
  return found;
};

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, 30_000);
afterAll(async () => {
  await browser?.close();
});

// Neighbouring primitives keep their spacing and lines beside up to three empty islands in a row and in an island of
// their own, and real content between two of a kind still takes it away, as without islands.
test("groups, fields and cells keep their spacing beside empty islands, and content between them still counts", async () => {
  const empty = (count: number) => "<solid-island></solid-island>".repeat(count);
  const notice = '<div class="k2-notice">Hinweis</div>';
  for (const count of [0, 1, 2, 3])
    for (const between of ["", notice])
      for (const wrapped of [false, true]) {
        const second = (html: string) => (wrapped ? `<solid-client>${html}</solid-client>` : html);
        const gap = `${empty(count)}${between}${between ? empty(count) : ""}`;
        const html =
          `<div class="k2-sec"><div class="k2-sh"><h3>Titel</h3></div><section class="k2-group" id="g1"></section>${gap}${second('<section class="k2-group" id="g2"></section>')}</div>` +
          `<div class="k2-sec"><div class="k2-field" id="f1"></div>${gap}${second('<div class="k2-field" id="f2"></div>')}</div>` +
          `<div class="k2-cells"><div class="k2-cell" id="c1"></div>${empty(count)}${second('<div class="k2-cell" id="c2"></div>')}</div>`;
        const opened = await page(shipped, `<div style="display:block">${html}</div>`, 1440);
        try {
          const look = await opened.evaluate(() => {
            const style = (id: string) => getComputedStyle(document.getElementById(id)!);
            return [style("g2").marginTop, style("f2").marginTop, style("c1").borderLeftWidth, style("c2").borderLeftWidth];
          });
          const spaced = between ? "0px" : "12px";
          expect(look, `${count} empty, ${between ? "a notice between" : "neighbours"}, ${wrapped ? "in an island" : "plain"}`).toEqual([
            spaced,
            spaced,
            "0px",
            "1px",
          ]);
        } finally {
          await opened.close();
        }
      }
}, 90_000);

test("the initial tabular search hides only the adjacent bar in the workspace head across islands", async () => {
  const bar = '<div class="k2-bar"></div>';
  const canvas = '<div class="k2-canvas"></div>';
  const head = (content: string) => `<div class="k2-slot" data-slot="head">${content}</div>`;
  const gap = "<solid-island></solid-island>".repeat(3);
  const html =
    '<div class="k2-ws-main">' +
    head(bar + gap + `<solid-client>${canvas}</solid-client>`) +
    '<div class="k2-split"><section class="k2-pane" data-tabular-first data-tabular>' +
    head(bar + canvas) +
    "</section></div></div>";
  const opened = await page(shipped, html, 1440);
  try {
    const hidden = () =>
      opened.locator(".k2-bar, .k2-canvas").evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).display === "none"));
    expect(await hidden()).toEqual([true, false, false, false]);
    await opened
      .locator("solid-island")
      .first()
      .evaluate((node) => node.append(document.createElement("span")));
    expect(await hidden()).toEqual([false, false, false, false]);
    await opened
      .locator("solid-island")
      .first()
      .evaluate((node) => node.replaceChildren());
    await opened.locator(".k2-pane").evaluate((node) => node.removeAttribute("data-tabular"));
    expect(await hidden()).toEqual([false, true, false, false]);
  } finally {
    await opened.close();
  }
});

describe("a small island inside a v2 container keeps the container's layout", () => {
  test("there are recipes", () => {
    expect(recipes.length).toBeGreaterThanOrEqual(6);
  });
  for (const name of recipes)
    for (const width of [1440, 390])
      test(`${name} at ${width} px`, async () => {
        const html = markup.get(name)!;
        const plain = await page(source, html, width);
        const opened: Page[] = [plain];
        try {
          const expected = await snapshot(plain);
          const outline = await describeV2Page(plain, ".frame");
          // Without an island, the shipped sheet draws exactly what the source draws.
          const same = await page(shipped, html, width);
          opened.push(same);
          expect(differences(expected, await snapshot(same))).toEqual([]);
          let placed = 0;
          for (const [mode, selector] of Object.entries(modes)) {
            const wrapped = await page(shipped, html, width, { selector, as: "wrap" });
            opened.push(wrapped);
            // A recipe without rows has nothing to wrap in that mode.
            const islands = await wrapped.locator("solid-island, solid-client").count();
            placed += islands;
            if (!islands) continue;
            expect(differences(expected, await snapshot(wrapped)), mode).toEqual([]);
            expect(await describeV2Page(wrapped, ".frame"), mode).toBe(outline);
            expect((await measureV2Layout(wrapped, { root: "[data-k2-workspace]" })).problems, mode).toEqual([]);
            // An island that renders nothing changes nothing, wherever it stands.
            const empty = await page(shipped, html, width, { selector, as: "empty" });
            opened.push(empty);
            expect(differences(expected, await snapshot(empty)), `${mode} beside empty islands`).toEqual([]);
            // Content that leaves its islands leaves the page as if it were not there, and comes back as it was.
            const without = await page(source, html, width, { selector, as: "remove" });
            opened.push(without);
            await moveContent(wrapped, true);
            expect(differences(await snapshot(without), await snapshot(wrapped)), `${mode} emptied`).toEqual([]);
            await moveContent(wrapped, false);
            expect(differences(expected, await snapshot(wrapped)), `${mode} filled again`).toEqual([]);
          }
          expect(placed, "islands placed").toBeGreaterThanOrEqual(2);
        } finally {
          await Promise.all(opened.map((each) => each.close()));
        }
      }, 60_000);
});
