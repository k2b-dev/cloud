import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { hoverInPlace, launchBrowser, settled } from "../../test/browser";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";
import { clientFixture, type FixtureOptions, workspaceCss, workspaceFrames } from "../../test/workspace-host-fixture";

// Sidebar, panes and levels share one quiet shadow. Docked Detail has a line.
const directory = mkdtempSync(resolve(tmpdir(), "k2b-workspace-column-shadow-"));
registerSsrTestPlugin({ dev: true, rootDir: directory });

process.once("exit", () => rmSync(directory, { recursive: true, force: true }));
const script = await clientFixture();
const css = workspaceCss();
let browser: Browser;
setDefaultTimeout(30_000);
beforeAll(async () => {
  browser = await launchBrowser();
}, 30_000);
afterAll(async () => {
  await browser?.close();
});

const shades = [".k2b-app-workspace__content::before", ".k2b-app-workspace__content::after", "[data-workspace-main-region]::before"].join(
  ",",
);

const load = async (width: number, options: FixtureOptions, dark: boolean) => {
  const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
  try {
    await page.setContent(`<!doctype html><html><head><style>${css}</style></head>
      <body class="k2b-ui" ${dark ? 'data-theme="dark"' : ""} style="margin:0">
        <script type="application/json" data-k2b-page-trail>{"title":"Messages","ancestors":[]}</script>
        <div id="app" style="height:100vh;margin-inline:64px"></div>
      </body></html>`);
    await page.evaluate((options) => {
      document.body.dataset.options = JSON.stringify(options);
    }, options);
    await page.addScriptTag({ content: script });
    await workspaceFrames(page);
    // Only the columns' own paint stays, so pixels show the boundary alone.
    await page.addStyleTag({
      content: `.k2b-app-workspace__sidebar *, .k2b-app-workspace__main-primary *, .k2b-app-workspace__main-pane *,
        .k2b-app-workspace__detail *, .k2b-app-workspace__resize, .k2b-app-workspace__drawer * { visibility: hidden }`,
    });
    await settled(page);
    return page;
  } catch (error) {
    await page.close();
    throw error;
  }
};

/** The left edge of every column that follows another column. */
const boundaries = (page: Page) =>
  page.evaluate(() => {
    const shown = (selector: string) =>
      [...document.querySelectorAll<HTMLElement>(selector)].filter((element) => getComputedStyle(element).display !== "none");
    return [
      ...shown(".k2b-app-workspace__content").map((element) => ({ name: "sidebar", x: element.getBoundingClientRect().left })),
      ...shown("[data-workspace-main-region]")
        .slice(1)
        .map((element) => ({ name: element.dataset.workspaceMainRegion!, x: element.getBoundingClientRect().left })),
      ...shown(".k2b-app-workspace__detail").map((element) => ({ name: "detail", x: element.getBoundingClientRect().left })),
    ].map(({ name, x }) => ({ name, x: Math.round(x) }));
  });

const luminance = (page: Page, png: Buffer, points: { x: number; y: number }[]) =>
  page.evaluate(
    async ({ src, points }) => {
      const image = new Image();
      image.src = src;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext("2d")!;
      context.drawImage(image, 0, 0);
      return points.map(({ x, y }) => {
        const data = context.getImageData(x, y, 1, 1).data;
        return (data[0]! + data[1]! + data[2]!) / 3;
      });
    },
    { src: `data:image/png;base64,${png.toString("base64")}`, points },
  );

/** How much darker the shade makes a point: the same frame with and without it. */
const shadeAt = async (page: Page, points: { x: number; y: number }[]) => {
  const shaded = await luminance(page, await page.screenshot(), points);
  const suppress = await page.addStyleTag({ content: `${shades} { content: none !important }` });
  await settled(page);
  const plain = await luminance(page, await page.screenshot(), points);
  await suppress.evaluate((element) => element.parentNode?.removeChild(element));
  await settled(page);
  return { shade: plain.map((value, index) => value - shaded[index]!), plain };
};

const scenarios: { label: string; options: FixtureOptions; expected: string[] }[] = [
  { label: "sidebar, list pane, reading area, and Detail", options: {}, expected: ["sidebar", "main", "detail"] },
  { label: "sidebar and three levels", options: { scenario: "levels" }, expected: ["sidebar", "messages", "reader"] },
];

for (const dark of [false, true])
  for (const { label, options, expected } of scenarios)
    test(`1440 ${dark ? "dark" : "light"}: ${label} keep their own column boundaries`, async () => {
      const page = await load(1440, options, dark);
      try {
        const edges = await boundaries(page);
        expect(edges.map((edge) => edge.name)).toEqual(expected);
        const y = 300;
        const points = edges.flatMap(({ x }) => [-1, -12, -23, -30, 1].map((offset) => ({ x: x + offset, y })));
        const { shade, plain } = await shadeAt(page, points);
        const rows = edges.map((edge, index) => {
          const [edgeShade, mid, start, outside, right] = shade.slice(index * 5, index * 5 + 5);
          return {
            name: edge.name,
            edgeShade,
            mid,
            start,
            outside,
            right,
            edgePlain: plain[index * 5]!,
            innerPlain: plain[index * 5 + 1]!,
          };
        });
        const detail = rows.find((row) => row.name === "detail");
        if (detail) {
          expect(Math.abs(detail.edgeShade!)).toBeGreaterThan(4);
          expect([detail.mid, detail.start, detail.outside, detail.right]).toEqual([0, 0, 0, 0]);
        }
        const shadows = rows.filter((row) => row.name !== "detail");
        const strongest = Math.max(...shadows.map((row) => row.edgeShade!));
        for (const row of shadows) {
          // Darkest at the boundary, fading over 24 px into the column before it.
          expect(row.edgeShade!).toBeGreaterThanOrEqual(dark ? 0.9 : 4);
          expect(row.edgeShade!).toBeLessThanOrEqual(dark ? 3 : 8);
          expect(row.mid!).toBeLessThan(row.edgeShade!);
          expect(row.start!).toBeLessThanOrEqual(dark ? 1 : 1.5);
          expect(row.outside!).toBe(0);
          // The column on the right is untouched: the shade falls to the left.
          expect(row.right!).toBe(0);
          // All shaded boundaries have the same strength.
          expect(strongest - row.edgeShade!).toBeLessThanOrEqual(1.5);
        }
        // Without the shade, the column before a boundary keeps its own paint up
        // to the edge: no line. A raised last level brings its own frame, which
        // the level styling owns.
        const raised = await page.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>("[data-workspace-main-region]")]
            .filter((element) => getComputedStyle(element).boxShadow !== "none")
            .map((element) => element.dataset.workspaceMainRegion),
        );
        for (const row of rows.filter((row) => !raised.includes(row.name)))
          expect(Math.abs(row.edgePlain - row.innerPlain)).toBeLessThanOrEqual(0.5);
        // The shade is paint only and lighter at the bottom.
        const paints = await page.evaluate(() =>
          [
            getComputedStyle(document.querySelector(".k2b-app-workspace__content")!, "::before"),
            ...[...document.querySelectorAll("[data-workspace-main-region]")]
              .map((element) => getComputedStyle(element, "::before"))
              .filter((style) => style.content !== "none"),
          ].map((style) => ({ width: style.width, pointerEvents: style.pointerEvents, mask: style.maskImage !== "none" })),
        );
        expect(paints.length).toBe(expected.filter((name) => name !== "detail").length);
        for (const paint of paints) expect(paint).toEqual({ width: "24px", pointerEvents: "none", mask: true });
        // Main draws no side shadow. The Detail line takes no space in either column.
        expect(
          await page.evaluate(() => {
            const main = getComputedStyle(document.querySelector(".k2b-app-workspace__main")!).boxShadow;
            const lines = [
              ...document.querySelectorAll(".k2b-app-workspace__sidebar, [data-workspace-main-region], .k2b-app-workspace__detail"),
            ]
              .map((element) => getComputedStyle(element))
              .flatMap((style) => [
                [style.borderLeftWidth, style.borderLeftColor],
                [style.borderRightWidth, style.borderRightColor],
              ])
              .filter(([width, color]) => parseFloat(width!) > 0 && !/rgba\([^)]*, 0\)$/.test(color!));
            return { main, lines: lines.length };
          }),
        ).toEqual({ main: "none", lines: 0 });
      } finally {
        await page.close();
      }
    });

test("1440: the bottom 96 px of a boundary shade fade to 45 %", async () => {
  const page = await load(1440, { scenario: "levels" }, false);
  try {
    const [, level] = await boundaries(page);
    const bottom = await page
      .locator('[data-workspace-main-region="messages"]')
      .evaluate((element) => element.getBoundingClientRect().bottom);
    const { shade } = await shadeAt(page, [
      { x: level!.x - 1, y: 300 },
      { x: level!.x - 1, y: Math.floor(bottom) - 2 },
    ]);
    expect(shade[1]!).toBeGreaterThan(0);
    expect(shade[1]!).toBeLessThan(shade[0]!);
  } finally {
    await page.close();
  }
});

for (const options of [{}, { scenario: "levels" }] as FixtureOptions[])
  test(`390: a phone shows one column at a time and no boundary shade (${options.scenario ?? "panes"})`, async () => {
    const page = await load(390, options, false);
    try {
      const generated = await page.evaluate(
        () =>
          [
            ...[...document.querySelectorAll(".k2b-app-workspace__content")].flatMap((element) => [
              getComputedStyle(element, "::before"),
              getComputedStyle(element, "::after"),
            ]),
            ...[...document.querySelectorAll("[data-workspace-main-region]")].map((element) => getComputedStyle(element, "::before")),
          ].filter((style) => style.content !== "none" && style.content !== "normal").length,
      );
      expect(generated).toBe(0);
    } finally {
      await page.close();
    }
  });

/** For every shown column with rows: the space from its fill's side edges to each row and to its group title. */
const insets = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("[data-workspace-main-region]")]
      .filter((column) => column.getClientRects().length > 0 && column.querySelector(".k2b-app-workspace__sidebar-item"))
      .map((column) => {
        const box = column.getBoundingClientRect();
        // A fill stops before the space at a pane's end, so its edge is the border's inner edge.
        const end = box.right - parseFloat(getComputedStyle(column).borderRightWidth);
        const round = (value: number) => Math.round(value * 10) / 10;
        const rows = [...column.querySelectorAll(".k2b-app-workspace__sidebar-item")].map((row) => {
          const { left, right } = row.getBoundingClientRect();
          return { start: round(left - box.left), end: round(end - right) };
        });
        const title = column.querySelector(".k2b-app-workspace__sidebar-section-header h2")!.getBoundingClientRect();
        // A back step lines up its icon, not its target, so only a head without one counts.
        const back = column.querySelector(".k2b-app-workspace__level-back");
        const head = back?.getClientRects().length ? null : column.querySelector(".k2b-app-workspace__level-title");
        return {
          name: column.dataset.workspaceMainRegion,
          rows,
          title: round(title.left - box.left),
          head: head ? round(head.getBoundingClientRect().left - box.left) : null,
        };
      }),
  );

// The boundary marks every column edge, so content that touches one edge reads as
// stuck to it: rows and group titles keep the same space from both side edges,
// whether a classic scrollbar takes room at the end or not.
for (const [width, options] of [
  [1440, { scenario: "levels", rows: true }],
  [1440, { rows: true }],
  [390, { scenario: "levels", rows: true }],
] as [number, FixtureOptions][])
  test(`${width}: rows in every ${options.scenario ?? "pane"} column keep the same space from both side edges`, async () => {
    const page = await load(width, options, false);
    try {
      await page.addStyleTag({ content: "* { visibility: visible !important }" });
      const columns = await insets(page);
      expect(columns.length).toBeGreaterThan(0);
      for (const column of columns) {
        for (const row of column.rows) expect({ name: column.name, ...row }).toEqual({ name: column.name, start: 8, end: 8 });
        // A group title lines up with a level's head, 1rem from the edge.
        expect(column.title).toBe(16);
        if (column.head !== null) expect(column.head).toBe(16);
      }
      // Hover and focus paint only: every row keeps its place.
      const row = page.locator(".k2b-app-workspace__main .k2b-app-workspace__sidebar-item >> visible=true").nth(1);
      await hoverInPlace(row);
      await settled(page);
      expect(await insets(page)).toEqual(columns);
      await row.focus();
      await settled(page);
      expect(await insets(page)).toEqual(columns);
      // A column that starts to scroll keeps the same space: the end track is
      // there before anything overflows, also where no gutter is reserved.
      await page.evaluate(() => {
        for (const section of document.querySelectorAll(".k2b-app-workspace__main .k2b-app-workspace__sidebar-section"))
          for (let copy = 0; copy < 30; copy++) section.after(section.cloneNode(true));
      });
      await settled(page);
      const grown = await insets(page);
      expect(grown.map((column) => column.rows.length)).toEqual(columns.map((column) => column.rows.length * 31));
      for (const column of grown)
        for (const row of column.rows) expect({ name: column.name, ...row }).toEqual({ name: column.name, start: 8, end: 8 });
    } finally {
      await page.close();
    }
  });
