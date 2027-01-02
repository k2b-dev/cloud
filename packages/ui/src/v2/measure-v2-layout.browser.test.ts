import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, settled } from "../../test/browser";
import { describeV2Page, measureV2Layout } from "./testing";
import { heights, textEdge, typeRoles } from "./tokens";

// The v2 foundation measured in a browser, and the layout measurement itself proved red and green on small pages
// built like the mockup: two columns with a 1 px line between them, rows, a grip on the line.
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const TEST_TIMEOUT = 20_000;

// Page structure for the fixtures only, on the v2 tokens; the primitives bring their own later.
const fixtureCss = `
*, *::before, *::after { box-sizing: border-box; }
body { margin: 0; }
.ws { position: relative; display: grid; grid-template-columns: 248px minmax(0, 1fr); height: 400px; background: var(--k2-surface); }
.ws > .col + .col { border-left: var(--k2-hairline); }
.col { display: flex; flex-direction: column; min-width: 0; overflow: hidden; }
.row { min-height: var(--k2-h-row); padding: 8px var(--k2-edge); border-bottom: var(--k2-hairline); font: var(--k2-t-row); }
.band { padding: 12px var(--k2-edge); border-bottom: var(--k2-hairline); font: var(--k2-t-row); }
.band.top { border-top: var(--k2-hairline); }
.tint { background: var(--k2-blue-tint); height: 52px; }
.padded { padding-inline: 8px; }
.seam { display: contents; }
.seam::after { content: ""; display: block; height: 1px; background: var(--k2-line); }
.grip { position: absolute; top: calc(50% - 10px); left: 248px; width: 11px; height: 20px; margin-left: -5px; z-index: 3;
  border-radius: var(--k2-r-mark); background: var(--k2-n100); box-shadow: inset 0 0 0 1px var(--k2-line-control); }
.grip.off { margin-left: -4px; }
`;

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, 30_000);
afterAll(async () => {
  await browser?.close();
});

const open = async (body: string, { width = 1440, scale = 1, dark = false } = {}): Promise<Page> => {
  const page = await browser.newPage({ viewport: { width, height: 600 }, deviceScaleFactor: scale });
  await page.setContent(
    `<!doctype html><html lang="en" class="${dark ? "dark" : ""}"><head><style>${css}</style><style>${fixtureCss}</style></head>` +
      `<body><div class="k2-ui" id="app">${body}</div></body></html>`,
  );
  await settled(page);
  return page;
};

const columns = (main: string, side = '<div class="row">Inbox</div><div class="row">Sent</div>') =>
  `<div class="ws"><nav class="col" data-k2-column>${side}</nav><main class="col" data-k2-column>${main}</main><span class="grip" data-k2-grip data-probe="grip"></span></div>`;

test("a full row reaches the native scrollbar and a real inset before it is still a gap", async () => {
  const page = await open(
    '<div data-k2-column><div class="k2-scroll" style="height:180px;overflow-y:scroll;scrollbar-gutter:stable">' +
      '<div class="row">Full width</div><div style="height:400px"></div></div></div>',
    { width: 390 },
  );
  try {
    for (const dir of ["ltr", "rtl"]) {
      await page.locator(".k2-scroll").evaluate((el, direction) => el.setAttribute("dir", direction), dir);
      await settled(page);
      expect((await measureV2Layout(page)).edge).toEqual([]);
      await page.locator(".row").evaluate((el) => el.setAttribute("style", "margin-inline-end:8px"));
      await settled(page);
      expect((await measureV2Layout(page)).edge).toHaveLength(1);
      await page.locator(".row").evaluate((el) => el.removeAttribute("style"));
    }
  } finally {
    await page.close();
  }
}, 25000);

test(
  "a shared Seam keeps its measurable line inside a Canvas",
  async () => {
    const page = await open(
      '<div data-k2-canvas style="display:flex;height:240px;padding-left:240px">' +
        '<div data-k2-part="Seam" class="k2-seam-host"><div class="k2-seam"><span class="k2-grip" data-k2-grip></span></div></div></div>',
    );
    try {
      const measured = await measureV2Layout(page);
      expect(measured.grips).toHaveLength(1);
      expect(measured.grip).toEqual([]);
      await page.locator(".k2-seam").evaluate((line) => line.setAttribute("style", "background:transparent"));
      expect((await measureV2Layout(page)).grip.join()).toContain("no vertical line");
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT,
);

const clean = columns(
  [
    '<div class="row"><span class="k2-t-body k2-strong">Lackfabrik Nordhaus</span></div>',
    '<div class="band"><span class="k2-t-meta">seit 09:12</span></div>',
    '<div class="tint"></div>',
    // A line drawn by a pseudo-element under display: contents, which itself has no box.
    '<div class="seam"></div>',
    '<p class="k2-text k2-t-lead" style="margin:12px 0">3 offen</p>',
  ].join(""),
);

for (const width of [1440, 390])
  test(`field type at ${width} px: only phone values may use 16 px`, async () => {
    const page = await open(
      '<button class="k2-input" data-select><span class="k2-input-value" style="font-size:16px">Chosen value</span></button>' +
        '<div class="k2-input" data-tags><span class="k2-chip" style="font-size:16px">Tag</span></div>' +
        '<div class="k2-code"><span class="k2-code-box" style="font-size:16px; font-weight:400">1</span></div>' +
        '<div class="k2-input" data-multiline><textarea style="font-size:16px">Written text</textarea></div>' +
        '<span class="k2-field-label" style="font-size:16px">Field label</span>' +
        '<span class="k2-text" style="font-size:16px">Body text</span>' +
        '<div class="k2-input"><button class="k2-btn" style="font-size:16px">Field action</button></div>',
      { width },
    );
    try {
      const { type } = await measureV2Layout(page);
      expect(type.some((problem) => problem.includes("k2-input-value"))).toBe(width >= 1024);
      expect(type.some((problem) => problem.includes("k2-chip"))).toBe(width >= 1024);
      expect(type.some((problem) => problem.includes("k2-code-box"))).toBe(width >= 1024);
      expect(type.some((problem) => problem.includes("textarea"))).toBe(width >= 1024);
      expect(type.some((problem) => problem.includes("k2-field-label"))).toBe(true);
      expect(type.some((problem) => problem.includes("k2-text"))).toBe(true);
      expect(type.some((problem) => problem.includes("k2-btn"))).toBe(true);
    } finally {
      await page.close();
    }
  });

describe("v2.css in a browser", () => {
  for (const [width, edge] of [
    [1440, textEdge.wide],
    [390, textEdge.phone],
  ] as const)
    test(
      `${width} px: the type roles, text edge ${edge} px and ${edge + textEdge.afterIcon} px after an icon, one 1 px hairline`,
      async () => {
        const page = await open(
          `${Object.keys(typeRoles)
            .map((role) => `<span class="k2-t-${role}" data-role="${role}">${role}</span>`)
            .join(
              "",
            )}<p class="k2-text" data-probe="text">Text</p><p data-probe="icon" style="padding-left:var(--k2-edge-icon)">After an icon</p><div data-probe="line" style="border-bottom:var(--k2-hairline)"></div>`,
          { width },
        );
        try {
          const measured = await page.evaluate(() => {
            const style = (selector: string) => getComputedStyle(document.querySelector(selector)!);
            const roles = Object.fromEntries(
              Array.from(document.querySelectorAll("[data-role]")).map((element) => {
                const s = getComputedStyle(element);
                return [element.getAttribute("data-role"), { size: s.fontSize, lineHeight: s.lineHeight, weight: s.fontWeight }];
              }),
            );
            return {
              roles,
              text: style('[data-probe="text"]').paddingLeft,
              icon: style('[data-probe="icon"]').paddingLeft,
              line: [style('[data-probe="line"]').borderBottomWidth, style('[data-probe="line"]').borderBottomColor],
            };
          });
          for (const [role, { size, lineHeight, weight }] of Object.entries(typeRoles))
            expect(measured.roles[role]).toEqual({ size: `${size}px`, lineHeight: `${lineHeight}px`, weight: `${weight}` });
          expect(measured.text).toBe(`${edge}px`);
          expect(measured.icon).toBe(`${edge + textEdge.afterIcon}px`);
          expect(measured.line).toEqual(["1px", "rgb(232, 234, 237)"]);
        } finally {
          await page.close();
        }
      },
      TEST_TIMEOUT,
    );

  test(
    "dark mode changes colours only, never a measure",
    async () => {
      const read = async (dark: boolean) => {
        const page = await open('<div class="row" data-probe="row">Row</div>', { dark });
        try {
          return await page.evaluate(() => {
            const app = getComputedStyle(document.getElementById("app")!);
            const row = document.querySelector('[data-probe="row"]')!;
            return { color: app.color, surface: app.getPropertyValue("--k2-surface").trim(), height: row.getBoundingClientRect().height };
          });
        } finally {
          await page.close();
        }
      };
      const [light, dark] = [await read(false), await read(true)];
      expect(light.surface).toBe("#ffffff");
      expect(dark.surface).toBe("#11151b");
      expect(dark.color).not.toBe(light.color);
      expect(dark.height).toBe(light.height);
      expect(light.height).toBe(heights.row);
    },
    TEST_TIMEOUT,
  );

  test(
    "dark three ways, and a light island in a dark page stays light",
    async () => {
      const page = await open(
        // A light page with a dark scope by class, one by data-theme, and a dark part with a light island in it.
        '<div class="k2-ui dark" data-probe="class"></div><div class="k2-ui" data-theme="dark" data-probe="theme"></div>' +
          '<div class="dark"><div class="k2-ui" data-probe="page"></div><div class="k2-ui" data-theme="light" data-probe="island"></div></div>',
      );
      try {
        const surfaces = await page.evaluate(() =>
          Object.fromEntries(
            ["#app", '[data-probe="page"]', '[data-probe="class"]', '[data-probe="theme"]', '[data-probe="island"]'].map((selector) => [
              selector,
              getComputedStyle(document.querySelector(selector)!).getPropertyValue("--k2-surface").trim(),
            ]),
          ),
        );
        expect(surfaces).toEqual({
          "#app": "#ffffff",
          '[data-probe="page"]': "#11151b",
          '[data-probe="class"]': "#11151b",
          '[data-probe="theme"]': "#11151b",
          '[data-probe="island"]': "#ffffff",
        });
      } finally {
        await page.close();
      }
    },
    TEST_TIMEOUT,
  );
});

describe("measureV2Layout", () => {
  // W5 (Pulse): a table wider than its column scrolls inside it, and what it holds is cut at the column's line, right
  // beside the grip's pill. That content is not the pill: it made the pill look 0.5 to 1 px off its line at DPR 1.
  const overflowing = columns(
    '<div class="row">Leser</div>',
    '<div style="overflow-x: auto"><table style="width: 600px; border-spacing: 0">' +
      '<tr style="height: 186px"><td></td></tr>' +
      '<tr style="height: 20px"><td style="padding: 0 0 0 241px"><span data-probe="cut" style="display: inline-block; width: 40px; height: 20px; vertical-align: top; background: var(--k2-text)"></span></td></tr>' +
      "</table></div>",
  );
  for (const scale of [1, 2])
    test(
      `green at DPR ${scale}: an overflowing table cut at the line beside the grip is not the pill`,
      async () => {
        const page = await open(overflowing, { scale });
        try {
          // the table's content reaches the line at the pill's height, cut by its column
          const cut = await page.$eval('[data-probe="cut"]', (span) => {
            const r = span.getBoundingClientRect();
            const grip = document.querySelector('[data-probe="grip"]')!.getBoundingClientRect();
            return { right: r.right, gripLeft: grip.left, inside: r.top <= grip.top + 3 && r.bottom >= grip.top + 4 };
          });
          expect(cut.inside).toBe(true);
          expect(cut.right).toBeGreaterThan(cut.gripLeft);
          const result = await measureV2Layout(page);
          expect(result.problems).toEqual([]);
          expect(result.grips).toEqual([{ grip: '[data-probe="grip"]', dom: 0, pixels: 0, lineWidth: 1 }]);
        } finally {
          await page.close();
        }
      },
      TEST_TIMEOUT,
    );

  for (const scale of [1, 2])
    test(
      `green at DPR ${scale}: lines reach their edges, no double line, roles only, the grip centred on its line`,
      async () => {
        const page = await open(clean, { scale });
        try {
          const before = await page.content();
          const result = await measureV2Layout(page);
          expect(result.problems).toEqual([]);
          // Lines: the column line, 4 row lines, 1 band line, the pseudo line, the grip's frame (4 sides).
          expect(result.measured.lines).toBeGreaterThanOrEqual(10);
          expect(result.measured.bands).toBe(1);
          expect(result.grips).toEqual([{ grip: '[data-probe="grip"]', dom: 0, pixels: 0, lineWidth: 1 }]);
          // The stand-ins for pseudo-elements are gone again.
          expect(await page.content()).toBe(before);
        } finally {
          await page.close();
        }
      },
      TEST_TIMEOUT,
    );

  // A detail on the phone is a page with its way back: a close × in its head beside it is a second way back, unless it
  // is marked `Button closes` and gives way there (Storage's bucket, 06.12.). Under a head of tabs the name and the ×
  // stand in the status row (Core's apps); a × of a dialog opened in the head closes that dialog and is no way back.
  const ex = '<i class="ti ti-x k2-icon" data-k2-part="Icon" data-name="x" aria-hidden="true"></i>';
  const close = (closes: boolean) =>
    `<a class="k2-btn" data-variant="ghost" data-icon-only aria-label="Close" href="#"${closes ? " data-closes" : ""}>${ex}</a>`;
  const bar = (end: string) =>
    `<div class="k2-bar" data-k2-part="Bar"><div class="k2-bar-start">Bucket</div><div class="k2-bar-end">${end}</div></div>`;
  const detail = (slot: "head" | "status", end: string) =>
    '<section class="k2-pane" data-k2-part="Pane" data-detail aria-label="Bucket">' +
    '<div class="k2-pane-back" data-k2-part="Back"><a class="k2-btn" data-variant="text" href="#">Storage</a></div>' +
    (slot === "status" ? '<div class="k2-slot" data-slot="head"><div class="k2-bar" data-k2-part="Bar"></div></div>' : "") +
    `<div class="k2-slot" data-slot="${slot}">${bar(end)}</div></section>`;
  for (const slot of ["head", "status"] as const)
    for (const closes of [false, true])
      test(
        `${closes ? "green" : "red"}: a phone's detail with its way back ${closes ? "lets the × marked closes" : "and an unmarked close ×"} in its ${slot} ${closes ? "give way" : "stand"}`,
        async () => {
          const page = await open(detail(slot, close(closes)), { width: 390 });
          try {
            const found = (await measureV2Layout(page)).back;
            expect(found).toEqual(closes ? [] : [expect.stringContaining('close × "Close" in its head: two ways back on the phone')]);
          } finally {
            await page.close();
          }
        },
        TEST_TIMEOUT,
      );
  test(
    "green: the × of a dialog open in a phone detail's head closes the dialog and is no second way back",
    async () => {
      const dialog = `<dialog open aria-label="Rename"><a class="k2-btn" data-variant="ghost" data-icon-only aria-label="Close dialog" href="#">${ex}</a></dialog>`;
      const page = await open(detail("head", close(true) + dialog), { width: 390 });
      try {
        await page.getByRole("link", { name: "Close dialog" }).waitFor({ state: "visible" });
        expect((await measureV2Layout(page)).back).toEqual([]);
      } finally {
        await page.close();
      }
    },
    TEST_TIMEOUT,
  );

  test(
    "red: a line in a padded wrapper stops short of its column edge (the flat build's 8 px)",
    async () => {
      const page = await open(
        columns('<div class="padded"><div class="row">Row</div></div><div class="padded"><div class="tint"></div></div>'),
      );
      try {
        const { edge } = await measureV2Layout(page);
        expect(edge).toHaveLength(2);
        expect(edge[0]).toMatch(/^line div\.row border-bottom at y 39 stops 8 px short of the left and 8 px short of the right edge/);
        expect(edge[1]).toMatch(/^band div\.tint at y 40 stops 8 px short of the left and 8 px short of the right edge/);
      } finally {
        await page.close();
      }
    },
    TEST_TIMEOUT,
  );

  test(
    "green: the lines in a menu open over the page end at the menu; red: the same line in the page",
    async () => {
      const line = '<div style="height:1px;width:180px;margin-left:auto;background:#888"></div>';
      const page = await open(
        columns(
          `<div style="overflow-x:clip;width:80px;margin-left:auto"><div popover="manual" id="menu" style="margin:0;inset:80px 40px auto auto;padding:4px 0;border:0;width:180px">${line}</div></div>${line}`,
        ),
      );
      try {
        await page.locator("#menu").evaluate((element: HTMLElement) => element.showPopover());
        const { edge } = await measureV2Layout(page);
        expect(edge).toEqual([expect.stringMatching(/^line div box at y 0 stops \d+(\.\d+)? px short of the left/)]);
        // measured by itself, the menu's line reaches both of its edges: the bar around it cuts nothing of it
        expect((await measureV2Layout(page, { root: "#menu" })).edge).toEqual([]);
      } finally {
        await page.close();
      }
    },
    TEST_TIMEOUT,
  );

  test(
    "green: the shade behind a dialog covers the window, not the column it is written in; red: a short band in the dialog",
    async () => {
      const layer = "position:fixed;margin:0;padding:0;border:0";
      const page = await open(
        columns(
          `<div style="overflow-x:clip"><div popover="manual" class="shade" style="${layer};inset:0;width:auto;height:auto;background:rgba(0,0,0,.2)"></div></div><div popover="manual" role="dialog" style="${layer};inset:100px auto auto 300px;width:300px;background:#fff"><div class="tint" style="margin:0 20px"></div></div>`,
        ),
      );
      try {
        await page
          .locator("[popover]")
          .evaluateAll((elements) => elements.forEach((element) => element instanceof HTMLElement && element.showPopover()));
        const { edge } = await measureV2Layout(page);
        expect(edge.filter((line) => line.includes("shade"))).toEqual([]);
        expect(edge.filter((line) => line.startsWith("band div.tint"))).toHaveLength(1);
      } finally {
        await page.close();
      }
    },
    TEST_TIMEOUT,
  );

  test(
    "green: a row's own line from its text on (a nav's list); red: the same line starting anywhere else",
    async () => {
      const row = (inset: string) =>
        `<div class="k2-row" data-k2-part="Row" data-lead data-lines="1" style="position: relative; border-bottom: 0"><span class="k2-row-lead" style="width: 32px"><i class="k2-icon"></i></span><span class="k2-row-l1"><span class="k2-row-title">Nora Weber</span></span><span style="position: absolute; left: ${inset}; right: 0; bottom: 0; height: 1px; background: var(--k2-line)"></span></div>`;
      // the line at the text column (edge 20 px + face 32 px + gap 8 px) is the row's own; 30 px is nobody's
      const page = await open(columns(`${row("60px")}${row("30px")}`));
      try {
        const { edge } = await measureV2Layout(page);
        expect(edge).toEqual([
          expect.stringMatching(/^line span box at y \d+ stops 30 px short of the left and 0 px short of the right edge/),
        ]);
      } finally {
        await page.close();
      }
    },
    TEST_TIMEOUT,
  );

  test(
    "red: two lines on top of each other, also when a pseudo-element under display: contents draws one",
    async () => {
      const page = await open(
        columns('<div class="band">One</div><div class="band top">Two</div><div class="row">Row</div><div class="seam"></div>'),
      );
      try {
        const { double, edge } = await measureV2Layout(page);
        expect(edge).toEqual([]);
        expect(double).toEqual([
          expect.stringMatching(/^double line: div\.band border-bottom and div\.band\.top border-top at \d+ px over 1191 px$/),
          expect.stringMatching(/^double line: div\.row border-bottom and div\.seam::after box at \d+ px over 1191 px$/),
        ]);
      } finally {
        await page.close();
      }
    },
    TEST_TIMEOUT,
  );

  test(
    "green: a head pulled one pixel up over the line of the row before it shows only its own line (ListGroup)",
    async () => {
      const page = await open(
        columns(
          '<div class="row">Row</div><div class="row" style="margin-top:-1px;border-top:var(--k2-hairline);border-bottom:0;background:var(--k2-surface)">Head</div><div class="row" style="border-bottom:0">Row</div>',
        ),
      );
      try {
        expect((await measureV2Layout(page)).double).toEqual([]);
      } finally {
        await page.close();
      }
    },
    TEST_TIMEOUT,
  );

  test(
    "red at DPR 2: two lines 0.2 px apart raster side by side into one 2 px stripe",
    async () => {
      const line = (top: string) => `<div style="position:absolute;top:${top};left:0;right:0;border-top:var(--k2-hairline)"></div>`;
      const page = await open(columns(`<div style="position:relative;height:60px">${line("20.4px")}${line("20.6px")}</div>`), {
        scale: 2,
      });
      try {
        expect((await measureV2Layout(page)).double).toEqual([
          expect.stringMatching(/^double line: div border-top and div border-top at /),
        ]);
      } finally {
        await page.close();
      }
    },
    TEST_TIMEOUT,
  );

  test(
    "red: a pseudo line whose stand-in would change a :last-child neighbour is reported, not measured as a false double line",
    async () => {
      const page = await open(
        `<style>.grp > .row:last-child { border-bottom: 0; } .grp.end::after { content: ""; display: block; height: 1px; background: var(--k2-line); }</style>` +
          columns('<div class="grp end" data-probe="group"><div class="row">One</div><div class="row">Two</div></div>'),
      );
      try {
        const result = await measureV2Layout(page);
        expect(result.double).toEqual([]);
        expect(result.pseudo).toEqual([
          'pseudo-element [data-probe="group"]::after cannot be measured: in its place a real element changes div.row (a sibling selector such as :last-child depends on it)',
        ]);
        expect(result.problems).toEqual(result.pseudo);
      } finally {
        await page.close();
      }
    },
    TEST_TIMEOUT,
  );

  test(
    "green: a :last-child rule beside a pseudo line its stand-in does not disturb",
    async () => {
      const page = await open(
        `<style>.grp > .row:last-child { border-bottom: 0; } .grp.start::before { content: ""; display: block; height: 1px; background: var(--k2-line); }</style>` +
          columns('<div class="grp start"><div class="row">One</div><div class="row">Two</div></div>'),
      );
      try {
        const result = await measureV2Layout(page);
        expect(result.problems).toEqual([]);
        expect(result.pseudo).toEqual([]);
      } finally {
        await page.close();
      }
    },
    TEST_TIMEOUT,
  );

  // A head with tabs: the active tab's 2 px mark reaches 1 px below the tab box onto the head line and covers it.
  const head = (overflow: string) =>
    `<style>.head { display: flex; height: var(--k2-h-tabs); padding: 0 var(--k2-edge); border-bottom: var(--k2-hairline); font: var(--k2-t-row); }` +
    ` .tabs { display: flex; overflow: ${overflow}; } .tab { display: flex; align-items: center; border-bottom: 2px solid var(--k2-app, var(--k2-blue)); margin-bottom: -1px; }</style>` +
    columns('<div class="head"><div class="tabs"><span class="tab">Inbox</span></div></div>');

  test(
    "green: overflow: clip visible cuts only sideways, so the 2 px tab mark stays whole on the head line",
    async () => {
      const page = await open(head("clip visible"));
      try {
        expect((await measureV2Layout(page)).problems).toEqual([]);
      } finally {
        await page.close();
      }
    },
    TEST_TIMEOUT,
  );

  test(
    "red: overflow: hidden cuts the tab mark to 1 px beside the head line, a double line",
    async () => {
      const page = await open(head("hidden"));
      try {
        expect((await measureV2Layout(page)).double).toEqual([
          expect.stringMatching(/^double line: span\.tab border-bottom and div\.head border-bottom at \d+ px over [\d.]+ px$/),
        ]);
      } finally {
        await page.close();
      }
    },
    TEST_TIMEOUT,
  );

  test(
    "settings type belongs to the section and group headings only",
    async () => {
      const page = await open(
        columns(
          '<div class="k2-settings-layout"><div class="k2-settings-head"><h3>Access</h3></div>' +
            '<section class="k2-settings-panel"><div class="k2-sh"><h4>People</h4></div>' +
            '<b style="font:500 12px/17px sans-serif">Body</b></section></div>',
        ),
      );
      try {
        expect((await measureV2Layout(page)).type).toEqual(["text outside the type roles: 12px/17px 500 in b"]);
      } finally {
        await page.close();
      }
    },
    TEST_TIMEOUT,
  );

  test(
    "a weight of 650 belongs to the number of a Pending tile only",
    async () => {
      const page = await open(
        columns(
          '<div class="row"><span class="k2-pending-label"><b style="font:650 13px/20px sans-serif">3</b> Offers</span> <b style="font:650 13px/20px sans-serif">Body</b></div>',
        ),
      );
      try {
        expect((await measureV2Layout(page)).type).toEqual(["text outside the type roles: 13px/20px 650 in b"]);
      } finally {
        await page.close();
      }
    },
    TEST_TIMEOUT,
  );

  test(
    "red: text outside the four roles and three weights; a code field's 21 px lines only inside its grid",
    async () => {
      const page = await open(
        columns(
          '<div class="row"><span style="font-size:11px">11 px</span> <b style="font-weight:700">bold</b></div><div class="k2-codefield-grid"><span style="font:400 13px/21px monospace">SELECT</span></div><div><span style="font:400 13px/21px sans-serif">21 px</span></div><div class="k2-t-body" data-k2-prose><h3 style="font:600 16px/22px sans-serif">Prose heading</h3></div>',
        ),
      );
      try {
        expect((await measureV2Layout(page)).type).toEqual([
          "text outside the type roles: 11px/20px 400 in span",
          "text outside the type roles: 13px/20px 700 in b",
          "text outside the type roles: 13px/21px 400 in span",
        ]);
      } finally {
        await page.close();
      }
    },
    TEST_TIMEOUT,
  );

  for (const scale of [1, 2])
    test(
      `red at DPR ${scale}: a grip 1 px beside its line, in the DOM and in the screenshot`,
      async () => {
        const page = await open(columns('<div class="row">Row</div>').replace('class="grip"', 'class="grip off"'), { scale });
        try {
          const result = await measureV2Layout(page);
          expect(result.grips).toEqual([{ grip: '[data-probe="grip"]', dom: 1, pixels: 1, lineWidth: 1 }]);
          expect(result.grip).toEqual([
            'grip [data-probe="grip"]: pill centre 1 px off its line (DOM)',
            `grip [data-probe="grip"]: pill centre 1 px off its line in the screenshot at DPR ${scale}`,
          ]);
        } finally {
          await page.close();
        }
      },
      TEST_TIMEOUT,
    );

  test(
    "red: the line a Canvas draws itself is a divider like any other (here on top of a band's line)",
    async () => {
      const page = await open(
        columns(
          '<div class="band">Band</div><div data-k2-canvas data-probe="canvas" style="height:80px;border-top:var(--k2-hairline)"><div class="padded"><div class="row">Drawn</div></div></div>',
        ),
      );
      try {
        const result = await measureV2Layout(page);
        expect(result.double).toEqual([
          expect.stringMatching(/^double line: div\.band border-bottom and \[data-probe="canvas"\] border-top at \d+ px over 1191 px$/),
        ]);
        // Inside the canvas everything stays free: the padded row's short line is not reported.
        expect(result.edge).toEqual([]);
      } finally {
        await page.close();
      }
    },
    TEST_TIMEOUT,
  );

  // One band (rule 9): two parts told apart by spacing, or by a line between them.
  const band = (between: string) =>
    columns(
      `<section class="band" data-k2-part="Band"><div style="padding-bottom:12px;${between}">Holzwerk Brandt</div><div style="padding-top:12px">Guten Tag</div></section>`,
    );

  test(
    "green: the parts of one band are told apart by spacing; the band's own line at its end is fine",
    async () => {
      const page = await open(band(""));
      try {
        const result = await measureV2Layout(page);
        expect(result.inside).toEqual([]);
        expect(result.problems).toEqual([]);
      } finally {
        await page.close();
      }
    },
    TEST_TIMEOUT,
  );

  test(
    "red: a line between the parts of one band, 12 px from any other line, is a finding of its own",
    async () => {
      const page = await open(band("border-bottom:var(--k2-hairline)"));
      try {
        const result = await measureV2Layout(page);
        expect(result.double).toEqual([]);
        expect(result.inside).toEqual([
          expect.stringMatching(/^line inside section\.band: div border-bottom at y \d+ separates parts of one thing/),
        ]);
        // Drawn inside the band's padding, the same line also stops short of the column edges.
        expect(result.problems).toEqual([...result.edge, ...result.inside]);
      } finally {
        await page.close();
      }
    },
    TEST_TIMEOUT,
  );

  test(
    "green: a danger zone in a section keeps the line between its deeds; red: the same line on a plain part of the section",
    async () => {
      const zone = (part: string) =>
        columns(
          `<section class="k2-sec" data-k2-part="Section"><div class="k2-sh"><h3>Gefahrenzone</h3></div>` +
            `<div ${part} style="margin:0 var(--k2-edge);border:1px solid var(--k2-line);border-radius:var(--k2-r-control)">` +
            '<div class="row" style="border-bottom:0">Space löschen</div>' +
            '<div class="row" style="border-top:var(--k2-hairline);border-bottom:0">Archivieren</div>' +
            "</div></section>",
        );
      const kept = await open(zone('data-k2-part="DangerZone"'));
      try {
        expect((await measureV2Layout(kept)).inside).toEqual([]);
      } finally {
        await kept.close();
      }
      const loose = await open(zone('data-probe="loose"'));
      try {
        expect((await measureV2Layout(loose)).inside).toEqual([
          expect.stringMatching(/^line inside section\.k2-sec: div\.row border-top at y \d+ separates parts of one thing/),
        ]);
      } finally {
        await loose.close();
      }
    },
    TEST_TIMEOUT,
  );

  // A control with too little room for its label, and the lines of v2 rows: a row of three lines cuts each line with
  // "…" (its stylesheet does); `line` overrides that the way a broken rule would.
  const cutPage = (room: string, line: string) =>
    columns(
      `<div class="row"><button type="button" class="k2-btn" data-k2-part="Button" data-probe="remind" style="${room}">Mahnung senden</button></div>` +
        `<div class="k2-row" data-lines="3"><span class="k2-row-l1">Holzwerk Brandt</span><span class="k2-row-l2">Angebot</span>` +
        `<span class="k2-row-l3" data-probe="preview" style="max-width:120px;${line}">Guten Tag Frau Solberg, die Platten können wir liefern</span></div>` +
        // The title of a two-line row may wrap: it is what the row is about.
        `<div class="k2-row" data-lines="2"><span class="k2-row-l1" style="max-width:120px">Quittung Q-2611-00021 wartet auf Unterschrift</span><span class="k2-row-l2">seit 18. Nov.</span></div>` +
        // A long name a part of the button shortens on purpose with "…", as a base switcher does: the part's own clip.
        `<div class="row"><button type="button" class="k2-btn" data-k2-part="Button" aria-label="Base wechseln, aktuell Ersatzteilverwaltung" style="width:140px"><span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">Ersatzteilverwaltung-und-Reparaturdokumentation</span></button></div>`,
    );

  test(
    "green: a control with room for its label, a cut line of three, a wrapped title of two",
    async () => {
      const page = await open(cutPage("", ""));
      try {
        const result = await measureV2Layout(page);
        expect(result.cut).toEqual([]);
        expect(result.problems).toEqual([]);
      } finally {
        await page.close();
      }
    },
    TEST_TIMEOUT,
  );

  test(
    "red: a control that clips its label, and a one-line text that wraps",
    async () => {
      const page = await open(cutPage("width:64px;overflow:hidden;white-space:nowrap", "white-space:normal"));
      try {
        expect((await measureV2Layout(page)).cut).toEqual([
          'control [data-probe="remind"] cuts its label "Mahnung senden"; it needs the room of its whole label',
          expect.stringMatching(
            /^\[data-probe="preview"\] "Guten Tag Frau Solberg, die Platten könn" wraps to \d lines; it stays on one line/,
          ),
        ]);
      } finally {
        await page.close();
      }
    },
    TEST_TIMEOUT,
  );

  test(
    "the outline names the same cut texts, before any picture",
    async () => {
      const green = await open(cutPage("", ""));
      const page = await open(cutPage("width:64px;overflow:hidden;white-space:nowrap", "white-space:normal"));
      try {
        const clean = await describeV2Page(green);
        expect(clean).not.toContain("cuts its label");
        expect(clean).not.toContain("wraps");
        const outline = await describeV2Page(page);
        expect(outline).toContain('- Button "Mahnung senden" cuts its label');
        expect(outline).toContain('- a line of a three-line Row wraps: "Guten Tag Frau Solberg');
      } finally {
        await green.close();
        await page.close();
      }
    },
    TEST_TIMEOUT,
  );

  test(
    "the outline looks through a wrapper without a box (an island) and passes over a form that draws nothing; a plain box stays a problem",
    async () => {
      const pane = (inner: string) =>
        `<section class="k2-pane" data-k2-part="Pane" aria-label="Anmelden"><div class="k2-scroll">${inner}</div></section>`;
      const band = '<section class="k2-band" data-k2-part="Band"><span class="k2-text" data-k2-part="Text">Mia</span></section>';
      const island = await open(pane(`<solid-island style="display:contents"><form id="f" hidden></form>${band}</solid-island>`));
      const plain = await open(pane(`<div>${band}</div>`));
      try {
        const clean = await describeV2Page(island);
        expect(clean.includes("Problems (") ? clean : "").toBe("");
        expect(clean).toContain("Band");
        expect(await describeV2Page(plain)).toContain("plain <div> in Pane");
      } finally {
        await island.close();
        await plain.close();
      }
    },
    TEST_TIMEOUT,
  );

  test(
    "green: words that gave way to their symbol and stay only as a visually hidden name are no cut label",
    async () => {
      const page = await open(
        columns(
          '<div class="row"><button type="button" class="k2-btn" style="width:28px;padding:0"><span style="position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap">Auswahl aufheben</span></button></div>',
        ),
      );
      try {
        expect((await measureV2Layout(page)).cut).toEqual([]);
      } finally {
        await page.close();
      }
    },
    TEST_TIMEOUT,
  );

  test(
    "green: a parent of display: contents has no box, so its overflow cuts no chip (a bar's narrow form)",
    async () => {
      const page = await open(
        columns(
          '<div class="row" style="display:flex;flex-wrap:wrap;gap:8px"><span style="display:contents;overflow:hidden"><span class="k2-chip"><span class="k2-chip-text">Wartet auf Antwort</span></span><span class="k2-chip"><span class="k2-chip-text">Angebot</span></span></span></div>',
        ),
        { width: 390 },
      );
      try {
        expect((await measureV2Layout(page)).cut).toEqual([]);
      } finally {
        await page.close();
      }
    },
    TEST_TIMEOUT,
  );

  test(
    "red: a label that runs out of its control without being clipped",
    async () => {
      const page = await open(cutPage("width:64px;white-space:nowrap", ""));
      try {
        expect((await measureV2Layout(page)).cut).toEqual([
          'control [data-probe="remind"] cuts its label "Mahnung senden"; it needs the room of its whole label',
        ]);
      } finally {
        await page.close();
      }
    },
    TEST_TIMEOUT,
  );

  // A control that sticks out of its bar or pane: the actions of a head squeezed by a long subject ran over the card's
  // edge (break-ui of Mail's admin), and neither the cut rule nor any other saw it.
  const outPage = (bar: string, extra = "") =>
    columns(
      `<div class="k2-bar" style="${bar}"><div class="k2-bar-start"><span class="k2-text k2-t-body">Rückfrage</span></div>` +
        `<div class="k2-bar-end"><button type="button" class="k2-btn" data-probe="done" style="width:240px">Erledigt</button></div></div>${extra}`,
    );

  test(
    "red: a control that sticks out of its bar",
    async () => {
      const page = await open(outPage("width:200px"));
      try {
        const result = await measureV2Layout(page);
        expect(result.out).toEqual([
          expect.stringMatching(
            /^control \[data-probe="done"\] "Erledigt" sticks \d+(\.\d+)? px out of div\.k2-bar; the bar gives it its room$/,
          ),
        ]);
        expect(result.problems).toContain(result.out[0] ?? "");
      } finally {
        await page.close();
      }
    },
    TEST_TIMEOUT,
  );

  test(
    "green: a control with room in its bar, one in a scroller of the bar, one in a layer of its own",
    async () => {
      const page = await open(
        outPage(
          "width:400px",
          `<div class="k2-bar" style="width:200px"><div style="overflow-x:auto;min-width:0;flex:1"><button type="button" class="k2-btn" style="width:320px">Weiterleiten</button></div></div>` +
            `<div class="k2-bar" style="width:200px"><div popover="manual" data-probe="layer" style="margin:0;inset:auto;position:fixed;left:0;top:0;width:300px"><button type="button" class="k2-btn" style="width:280px">Löschen</button></div></div>`,
        ),
      );
      try {
        await page.evaluate(() => document.querySelector<HTMLElement>('[data-probe="layer"]')?.showPopover());
        expect((await measureV2Layout(page)).out).toEqual([]);
      } finally {
        await page.close();
      }
    },
    TEST_TIMEOUT,
  );

  // Panes side by side draw their first line at one height (K1): Chat's head (56 px) stood beside its info's (52 px),
  // and their lines missed each other by 4 px across the seam.
  const panes = (first: string, second: string) =>
    `<div style="display:flex;height:300px">` +
    `<section class="k2-pane" aria-label="Chat" style="flex:1;display:flex;flex-direction:column">${first}</section>` +
    `<section class="k2-pane" aria-label="Info" style="width:400px;display:flex;flex-direction:column;border-left:var(--k2-hairline)">${second}</section></div>`;
  const paneHead = (style: string) =>
    `<div class="k2-slot" data-slot="head"><div class="k2-bar" style="${style}"><div class="k2-bar-start"><span class="k2-text k2-t-lead">Werkstatt</span></div></div></div>`;
  const statusRow = '<div class="k2-slot" data-slot="status"><div class="k2-bar" style="height:52px"></div></div>';

  test(
    "red: two heads side by side whose lines miss each other",
    async () => {
      const page = await open(panes(paneHead("height:56px"), paneHead("height:auto;min-height:52px")));
      try {
        const result = await measureV2Layout(page);
        expect(result.heads).toEqual([
          'the first lines of pane "Chat" (y 56) and pane "Info" (y 52) side by side are 4 px apart; they meet across the seam',
        ]);
        expect(result.problems).toContain(result.heads[0] ?? "");
      } finally {
        await page.close();
      }
    },
    TEST_TIMEOUT,
  );

  test(
    "green: heads that meet, a head beside a status row of its height, a head grown for a title of two lines",
    async () => {
      for (const body of [
        panes(paneHead("height:56px"), paneHead("height:auto;min-height:56px")),
        panes(statusRow, paneHead("height:auto;min-height:52px")),
        // grown past its least height: two lines of 24 px, 8 px above and below, and its line
        panes(statusRow, paneHead("height:65px;min-height:52px")),
      ]) {
        const page = await open(body);
        try {
          expect((await measureV2Layout(page)).heads).toEqual([]);
        } finally {
          await page.close();
        }
      }
    },
    TEST_TIMEOUT,
  );

  // Two lines 8 px apart read as one doubled line: a Bar at the end of a Section drew its line above the Section's own
  // (Spaces' "Blocked by", Valentin 28.11.), and the double rule saw only lines at most 1 px apart.
  test(
    "red: two dividers 8 px apart over the same width",
    async () => {
      const page = await open(
        columns(
          '<div data-probe="upper" style="height:40px;border-bottom:var(--k2-hairline)"></div><div data-probe="lower" style="height:8px;border-bottom:var(--k2-hairline)"></div>',
        ),
      );
      try {
        const result = await measureV2Layout(page);
        expect(result.near).toEqual([
          expect.stringMatching(
            /^near lines: \[data-probe="upper"\] border-bottom at y [\d.]+ and \[data-probe="lower"\] border-bottom at y [\d.]+ are 8 px apart over [\d.]+ px; one of them owns the edge$/,
          ),
        ]);
        expect(result.problems).toContain(result.near[0] ?? "");
      } finally {
        await page.close();
      }
    },
    TEST_TIMEOUT,
  );

  test(
    "green: the line of a row behind the stuck head of its group is not seen",
    async () => {
      const table = (top: number) =>
        columns(
          '<div class="k2-table-scroll"><table class="k2-table" style="width:100%;border-spacing:0"><tbody>' +
            '<tr data-group=""><td style="position:relative;z-index:1;height:35px;padding:0;background:#fff;border-bottom:var(--k2-hairline)"></td></tr>' +
            `<tr><td style="position:relative;top:${top}px;height:39px;padding:0;border-bottom:var(--k2-hairline)"></td></tr>` +
            "</tbody></table></div>",
        );
      // 45 px up, the line of the row lies behind the head, a few pixels above the head's own
      const behind = await open(table(-45));
      // 27 px down, it is in sight, 66 px under the head's line
      const below = await open(table(27));
      try {
        expect((await measureV2Layout(behind)).near).toEqual([]);
        expect((await measureV2Layout(below)).near).toEqual([]);
      } finally {
        await behind.close();
        await below.close();
      }
    },
    TEST_TIMEOUT,
  );

  test(
    "green: dividers 16 px apart, a frame near a divider, and a short line beside a long one",
    async () => {
      const page = await open(
        columns(
          '<div style="height:40px;border-bottom:var(--k2-hairline)"></div><div style="height:16px;border-bottom:var(--k2-hairline)"></div>' +
            '<div style="height:20px"></div><div style="margin:4px 20px;height:40px;border:var(--k2-hairline)"></div><div style="height:4px;border-bottom:var(--k2-hairline)"></div>' +
            '<div style="height:20px"></div><div style="width:40px;height:8px;border-bottom:var(--k2-hairline)"></div><div style="height:8px;border-bottom:var(--k2-hairline)"></div>',
        ),
      );
      try {
        expect((await measureV2Layout(page)).near).toEqual([]);
      } finally {
        await page.close();
      }
    },
    TEST_TIMEOUT,
  );

  // v2's own parts: a Section owns one line, as a Band does; a Bar, a notice in it draw none, and a notice that ends
  // a Band or a Section meets its line (Chat's info, Valentin 28.11.: the filters on the line, the strip under the notice).
  const section = (content: string) =>
    `<section class="k2-sec" data-k2-part="Section" aria-label="Blocked by"><div class="k2-sh"><h3>Blocked by</h3></div>${content}</section>`;
  const addBar =
    '<div class="k2-bar"><div class="k2-bar-start"></div><div class="k2-bar-end"><button type="button" class="k2-btn" data-variant="secondary">Task</button></div></div>';
  const notice =
    '<div class="k2-notice" data-k2-part="Notice" data-tone="warn" data-probe="notice"><span class="k2-notice-text">Your browser blocks notifications.</span></div>';

  test(
    "green: a Section that ends with a Bar, and one with a Bar of filters before its rows, draw one line each",
    async () => {
      const page = await open(
        columns(
          section(`<div class="k2-row" data-k2-part="Row" style="padding:8px var(--k2-edge)">Task 1</div>${addBar}`) +
            section(`${addBar}<div class="k2-row" data-k2-part="Row" style="padding:8px var(--k2-edge)">Task 2</div>`),
        ),
      );
      try {
        const result = await measureV2Layout(page);
        expect({ near: result.near, inside: result.inside }).toEqual({ near: [], inside: [] });
      } finally {
        await page.close();
      }
    },
    TEST_TIMEOUT,
  );

  test(
    "green: a notice that ends a Band or a Section meets its line",
    async () => {
      for (const body of [
        `<section class="k2-band" data-k2-part="Band" data-probe="owner"><span class="k2-text k2-t-body">Notifications</span>${notice}</section>`,
        section(`<span class="k2-text k2-t-body">Notifications</span>${notice}`).replace(
          'class="k2-sec"',
          'class="k2-sec" data-probe="owner"',
        ),
      ]) {
        for (const following of [false, true]) {
          const page = await open(columns(body + (following ? '<section class="k2-sec">Following</section>' : "")));
          try {
            const edge = await page.evaluate(() => {
              const owner = document.querySelector('[data-probe="owner"]')!;
              const box = document.querySelector('[data-probe="notice"]')!.getBoundingClientRect();
              const line = Number.parseFloat(getComputedStyle(owner).borderBottomWidth);
              return { line, gap: Math.round((owner.getBoundingClientRect().bottom - line - box.bottom) * 100) / 100 };
            });
            expect(edge).toEqual({ line: following ? 1 : 0, gap: 0 });
          } finally {
            await page.close();
          }
        }
      }
    },
    TEST_TIMEOUT,
  );

  test(
    "green: v2's own Band with a Canvas in it; the band's line closes both",
    async () => {
      const page = await open(
        columns(
          '<section class="k2-band" data-k2-part="Band"><div class="k2-canvas" data-k2-canvas style="height:80px"></div><span class="k2-text k2-t-row">Karte</span></section>',
        ),
      );
      try {
        expect((await measureV2Layout(page)).problems).toEqual([]);
      } finally {
        await page.close();
      }
    },
    TEST_TIMEOUT,
  );

  test(
    "red: a line a Canvas draws with a pseudo-element counts like its border",
    async () => {
      const page = await open(
        '<style>.cv::before { content: ""; display: block; height: 1px; background: var(--k2-line); }</style>' +
          columns('<div class="band">Band</div><div class="cv" data-k2-canvas data-probe="canvas" style="height:80px"></div>'),
      );
      try {
        expect((await measureV2Layout(page)).double).toEqual([
          expect.stringMatching(/^double line: div\.band border-bottom and \[data-probe="canvas"\]::before box at \d+ px over 1191 px$/),
        ]);
      } finally {
        await page.close();
      }
    },
    TEST_TIMEOUT,
  );

  test(
    "green at 390 px: v2's three-line row cuts a long title with …",
    async () => {
      const page = await open(
        columns(
          '<div class="k2-row" data-lines="3"><span class="k2-row-l1"><span class="k2-row-title">Architekturbüro Winter und Partner, Hamburg</span></span><span class="k2-row-l2">Re: Treppe Haus am Hang</span><span class="k2-row-l3">Danke für die Zeichnung</span></div>',
        ),
        { width: 390 },
      );
      try {
        expect((await measureV2Layout(page)).cut).toEqual([]);
      } finally {
        await page.close();
      }
    },
    TEST_TIMEOUT,
  );

  test(
    "green: a label that ends in … in its own box (the way back to a long name); red: the same cut without …",
    async () => {
      const label = "Suchergebnisse für Eichenplatten in allen Postfächern";
      const button = (probe: string, labelStyle: string) =>
        `<div style="width:160px;display:flex"><a href="#liste" class="k2-btn" data-probe="${probe}" style="flex:0 1 auto;min-width:0;white-space:nowrap">` +
        `<span class="k2-t-meta" style="display:block;min-width:0;overflow:hidden;white-space:nowrap;${labelStyle}">${label}</span></a></div>`;
      const page = await open(columns(button("short", "text-overflow:ellipsis") + button("clipped", "")));
      try {
        expect((await measureV2Layout(page)).cut).toEqual([
          `control [data-probe="clipped"] cuts its label "${label.slice(0, 40)}"; it needs the room of its whole label`,
        ]);
      } finally {
        await page.close();
      }
    },
    TEST_TIMEOUT,
  );

  // A control that gave way to its symbol keeps its words only as its name (sr-only, 1 px, clipped): the outline does
  // not take that for a cut label. A label squeezed to 1 px without being hidden so is still cut.
  test(
    "the outline takes a visually hidden label as a name, and a label squeezed to 1 px as cut",
    async () => {
      const button = (probe: string, label: string) =>
        `<button type="button" class="k2-btn" data-probe="${probe}"><i class="ti ti-plus k2-icon" aria-hidden="true"></i><span class="k2-btn-label" style="${label}">Todo anlegen</span></button>`;
      const folded = await open(
        columns(button("folded", "position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%); white-space:nowrap")),
      );
      const squeezed = await open(columns(button("squeezed", "display:inline-block; width:1px; overflow:hidden; white-space:nowrap")));
      try {
        expect(await describeV2Page(folded)).not.toContain("cuts its label");
        expect(await describeV2Page(squeezed)).toContain('"Todo anlegen" cuts its label');
      } finally {
        await folded.close();
        await squeezed.close();
      }
    },
    TEST_TIMEOUT,
  );

  test(
    "red: a label cut by a parent that hides what overflows; a scroller does not cut",
    async () => {
      const page = await open(
        columns(
          '<div style="width:80px;overflow:hidden"><button type="button" class="k2-btn" data-probe="hidden" style="white-space:nowrap">Mahnung senden</button></div>' +
            '<div style="width:80px;overflow-x:auto"><button type="button" class="k2-btn" data-probe="scroller" style="white-space:nowrap">Mahnung senden</button></div>',
        ),
      );
      try {
        expect((await measureV2Layout(page)).cut).toEqual([
          'control [data-probe="hidden"] cuts its label "Mahnung senden"; it needs the room of its whole label',
        ]);
      } finally {
        await page.close();
      }
    },
    TEST_TIMEOUT,
  );

  test(
    "green: a button in a one-line cell makes the cell taller, not a second line",
    async () => {
      const page = await open(
        columns(
          '<table class="k2-table" data-sized><tbody><tr><td><span class="k2-cell-line">RE-2611-0042 <button type="button" class="k2-btn">Mahnung</button></span></td></tr></tbody></table>',
        ),
      );
      try {
        expect((await measureV2Layout(page)).cut).toEqual([]);
      } finally {
        await page.close();
      }
    },
    TEST_TIMEOUT,
  );

  // A line of text in a box of one 20 px line: cut at its end with "…", or clipped without it, or a second line hidden.
  const textBox = (style: string) =>
    columns(
      `<div class="row"><span class="k2-t-row" data-probe="box" style="display:block; width: 120px; ${style}">Angebot Eichenplatten – Liefertermin und die Frage nach den Kanten</span></div>`,
    );

  test(
    'green: a box that cuts its line with "…", and a box clamped to its lines',
    async () => {
      const page = await open(
        textBox("overflow: hidden; white-space: nowrap; text-overflow: ellipsis;") +
          textBox("display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 1; overflow: hidden;"),
      );
      try {
        expect((await measureV2Layout(page)).cut).toEqual([]);
      } finally {
        await page.close();
      }
    },
    TEST_TIMEOUT,
  );

  test(
    'red: a box that cuts its line without "…", and a box that hides its second line',
    async () => {
      const page = await open(textBox("overflow: hidden; white-space: nowrap;"));
      const lines = await open(textBox("height: 20px; overflow: hidden;"));
      try {
        expect((await measureV2Layout(page)).cut).toEqual([
          '[data-probe="box"] "Angebot Eichenplatten – Liefertermin und" cuts its line without "…"',
        ]);
        expect((await measureV2Layout(lines)).cut).toEqual([
          expect.stringMatching(/^\[data-probe="box"\] "Angebot Eichenplatten – Liefertermin und" hides \d+ px of its text above or below/),
        ]);
      } finally {
        await page.close();
        await lines.close();
      }
    },
    TEST_TIMEOUT,
  );

  // A lead that keeps its width in a start that gave way runs out of it and under the chip beside it: cut mid-word,
  // no "…" (the status rows of ipa-hosts and proxy-auth with a detail open, 26.11.).
  const leadRow = (lead: string) =>
    columns(
      '<div class="row" style="display:flex; width:300px">' +
        `<div data-probe="start" style="display:flex; flex:1 1 0; min-width:0"><span class="k2-t-row" data-probe="lead" style="${lead}">1 Client ist bis zur Konfiguration gesperrt</span></div>` +
        '<span class="k2-t-meta" style="flex:none">bis zur Konfiguration gesperrt</span></div>',
    );

  test(
    'red: a text that runs out of a box that does not clip it is cut mid-word under its neighbour; green with "…"',
    async () => {
      const page = await open(leadRow("flex:none; white-space:nowrap"));
      const ellipsis = await open(leadRow("flex:0 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap"));
      try {
        expect((await measureV2Layout(page)).cut).toEqual([
          expect.stringMatching(
            /^\[data-probe="lead"\] "1 Client ist bis zur Konfiguration ges\w*" runs \d+ px out of \[data-probe="start"\] and under what stands beside it/,
          ),
        ]);
        expect((await measureV2Layout(ellipsis)).cut).toEqual([]);
      } finally {
        await page.close();
        await ellipsis.close();
      }
    },
    TEST_TIMEOUT,
  );

  // A start that cuts its content with a clip path, as `Inline` does so the focus rings of its controls stand whole
  // (#4609), cuts like one that clips by its overflow: what runs out of it is cut there, not under the chip beside it.
  test(
    "green: a text that runs out of a box that cuts with a clip path is cut by that box, like by an overflow clip",
    async () => {
      const row = (start: string) =>
        columns(
          '<div class="row" style="display:flex; width:300px">' +
            `<div data-probe="start" style="display:flex; flex:1 1 0; min-width:0; ${start}"><span class="k2-t-row" data-probe="lead" style="flex:none; white-space:nowrap">1 Client ist bis zur Konfiguration gesperrt</span></div>` +
            '<span class="k2-t-meta" style="flex:none">bis zur Konfiguration gesperrt</span></div>',
        );
      const clipPath = await open(row("clip-path: inset(-4px)"));
      const overflow = await open(row("overflow: hidden"));
      try {
        const runs = async (page: Page) => (await measureV2Layout(page)).cut.filter((line) => line.includes(" runs "));
        expect(await runs(clipPath)).toEqual([]);
        expect(await runs(overflow)).toEqual([]);
      } finally {
        await clipPath.close();
        await overflow.close();
      }
    },
    TEST_TIMEOUT,
  );

  test(
    "green: text that scrolls in its own box, or stands out of its place on purpose, does not run under a neighbour",
    async () => {
      const long = "zeile_eins = holeDieEinträgeAusDemProtokollUndSortiereSie(nachDerZeit)";
      const page = await open(
        columns(
          [
            // code that scrolls sideways in its own box, and a bar of words that scrolls
            `<div class="row" style="width:240px"><pre class="k2-t-row" data-probe="code" style="margin:0; overflow-x:auto">${long}</pre></div>`,
            '<div class="row" style="width:240px"><div class="k2-t-row" data-probe="bar" style="overflow-x:auto; white-space:nowrap">Alle · Fehler · Warnungen · Hinweise · Gateway · Mail · Zustellung</div></div>',
            // moved on purpose: a transform, a negative margin, an indent
            '<div class="row" style="width:240px"><span class="k2-t-row" data-probe="moved" style="display:inline-block; transform:translateX(-24px)">Verschoben</span></div>',
            '<div class="row" style="width:240px"><span class="k2-t-row" data-probe="pulled" style="display:inline-block; margin-left:-8px">Eingerückt</span></div>',
            '<div class="row" style="width:240px"><div class="k2-t-row" data-probe="indent" style="text-indent:-12px">Hängend</div></div>',
            '<div class="row" style="width:240px"><span class="k2-t-row" data-probe="placed" style="display:inline-block; position:relative; left:-16px">Versetzt</span></div>',
          ].join(""),
        ),
      );
      try {
        expect((await measureV2Layout(page)).cut.filter((line) => line.includes("runs"))).toEqual([]);
      } finally {
        await page.close();
      }
    },
    TEST_TIMEOUT,
  );

  // A small move is no licence to run far out: a long word shifted by 4 px still runs out by much more than 4 px, and a
  // box that scrolls its text still must stand in its place.
  test(
    "red: a long word moved by 4 px still runs out of its row, and a scroller wider than its row sticks out",
    async () => {
      const word = "Protokolleintragszusammenfassungsübersichtsseitenkopfzeilenbeschriftungstextfeld";
      const page = await open(
        columns(
          `<div class="row" style="width:240px"><span class="k2-t-row" data-probe="shifted" style="display:inline-block; white-space:nowrap; transform:translateX(-4px)">${word}</span></div>` +
            '<div class="row" style="width:240px"><div class="k2-t-row" data-probe="wide" style="width:400px; overflow-x:auto; white-space:nowrap">Alle · Fehler · Warnungen · Hinweise · Gateway · Mail · Zustellung</div></div>',
        ),
      );
      try {
        const runs = (await measureV2Layout(page)).cut.filter((line) => line.includes(" runs "));
        expect(runs).toEqual([
          expect.stringMatching(/^\[data-probe="shifted"\] "Protokoll\S*" runs \d+ px out of/),
          expect.stringMatching(/^\[data-probe="wide"\] "Alle · Fehler[^"]*" runs \d+ px out of/),
        ]);
      } finally {
        await page.close();
      }
    },
    TEST_TIMEOUT,
  );

  test(
    "a record's head covers scrolled links but still shows collisions in the head and below it",
    async () => {
      const page = await open(`
        <main class="k2-pane" data-k2-column style="height:300px">
          <div class="k2-scroll" data-head style="height:100%; overflow:auto">
            <div data-slot="head" style="display:contents">
              <div class="k2-ohead">
                <div class="k2-ohead-top"><button class="k2-btn">Edit</button><button class="k2-btn" style="margin-left:-30px">Save</button></div>
              </div>
            </div>
            <div style="height:800px; flex:none; padding-top:120px">
              <a class="k2-btn" href="#item" style="width:240px; height:60px">Partly covered</a>
              <button class="k2-btn" style="display:block; margin-top:-12px">Visible</button>
            </div>
          </div>
        </main>`);
      try {
        await page.locator(".k2-scroll").evaluate((scroll) => {
          scroll.scrollTop = 100;
        });
        const over = (await measureV2Layout(page)).problems.filter((line) => line.includes("lie over each other"));
        expect(over).toEqual([
          expect.stringMatching(/"Edit" and .*"Save" lie over each other/),
          expect.stringMatching(/"Partly covered" and .*"Visible" lie over each other/),
        ]);
        // a head that goes with the content covers nothing
        await page.locator(".k2-ohead").evaluate((head) => {
          head.style.position = "static";
        });
        await page.locator(".k2-scroll").evaluate((scroll) => {
          scroll.scrollTop = 0;
        });
        expect((await measureV2Layout(page)).problems.filter((line) => line.includes("lie over each other"))).toHaveLength(2);
      } finally {
        await page.close();
      }
    },
    TEST_TIMEOUT,
  );

  // Rule 4f: two things in sight over each other. An empty spacer over a part of a filter bar's end hides nothing (W3
  // #4671 on Spaces: `span.k2-fbar-gap ""` over the chip "Urgent"); a control over it does ("Ansicht" over the count).
  test(
    "red: a control over a part of the bar's end lies over it; green: an empty spacer over it does not",
    async () => {
      const tail = (over: string) =>
        `<div style="padding:8px var(--k2-edge)"><div class="k2-fbar-tail" style="position:relative; display:flex; justify-content:flex-start; gap:4px; width:200px"><span class="k2-fbar-results k2-t-meta">41 offen</span>${over}</div></div>`;
      const page = await open(
        columns(
          tail('<span class="k2-fbar-gap" style="display:block; position:absolute; left:0; top:0; width:80px; height:20px"></span>') +
            tail('<button class="k2-btn" data-probe="over" style="position:absolute; left:0; top:0">Ansicht</button>') +
            // a tab wrapped under its line, where the line's box cuts it away, over a button of the row below: nothing
            // shows over the button (#4671 gate: Accounts at 390)
            '<div style="position:relative; height:80px"><nav style="height:32px; overflow:hidden; display:flex; flex-wrap:wrap; width:120px"><a class="k2-tab" href="#a" style="width:110px; height:32px">Alle</a><a class="k2-tab" href="#b" style="width:110px; height:32px">Agenten</a></nav><button class="k2-btn" style="position:absolute; left:0; top:34px">Name</button></div>' +
            // tools that stand over content that rests (`inert`, an arranged Board's tile): no one can press what lies
            // under them (#4671 gate)
            '<div style="position:relative; height:60px"><div inert><a class="k2-btn" href="#p">Prüfen</a></div><div style="position:absolute; inset:0 0 auto 0"><button class="k2-btn" aria-label="Entfernen">×</button></div></div>',
        ),
      );
      try {
        const over = (await measureV2Layout(page)).problems.filter((line) => line.includes("lie over each other"));
        // the button only; the empty spacer over the first count, the tab cut away below its line and the tools over
        // content that rests say nothing
        expect(over).toEqual([
          expect.stringMatching(
            /^span\.k2-fbar-results\S* "41 offen" and \[data-probe="over"\] "Ansicht" lie over each other by [\d.]+ px$/,
          ),
        ]);
      } finally {
        await page.close();
      }
    },
    TEST_TIMEOUT,
  );

  test(
    "free drawing in Canvas is never measured",
    async () => {
      const page = await open(
        columns('<div data-k2-canvas><div class="padded"><div class="row" style="font-size:9px">Drawn</div></div></div>'),
      );
      try {
        expect((await measureV2Layout(page)).problems).toEqual([]);
      } finally {
        await page.close();
      }
    },
    TEST_TIMEOUT,
  );
});
