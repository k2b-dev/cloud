import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, settled } from "../../../ui/test/browser";
import tailwind from "../../scripts/tailwind";

// The stylesheet that every page loads, built as the release builds it. A rule in it that depends on every element
// makes a small change style the whole page again, so the tests count what the browser styles for one change.
let browser: Browser;
let css: string;
beforeAll(async () => {
  const build = await Bun.build({ entrypoints: [resolve(import.meta.dir, "./global.css")], plugins: [tailwind], minify: true });
  if (!build.success) throw new AggregateError(build.logs, "Could not compile the global stylesheet.");
  css = await build.outputs[0]!.text();
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const open = async (body: string) => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.setContent(`<!doctype html><html><head><style>${css}</style></head><body class="k2b-ui">${body}</body></html>`);
  return page;
};

const hidden = "<div hidden></div>";
const shown = "<div>shown</div>";

test("a divided list draws a line above each shown child except the first", async () => {
  const lists: [name: string, children: string, lines: number[]][] = [
    ["one", shown, [0]],
    ["three", shown + shown + shown, [0, 1, 1]],
    ["hidden first", hidden + shown + shown, [0, 0, 1]],
    ["hidden in the middle", shown + hidden + shown, [0, 0, 1]],
    ["hidden last", shown + shown + hidden, [0, 1, 0]],
    ["one shown between hidden", hidden + shown + hidden, [0, 0, 0]],
    ["nested", `${shown}<div class="nested">${hidden}${shown}${shown}</div>`, [0, 1]],
  ];
  for (const [axis, side] of [
    ["k2b-divided", "borderTopWidth"],
    ["k2b-divided-inline", "borderLeftWidth"],
  ] as const) {
    const page = await open(
      lists.map(([, children]) => `<section class="${axis}">${children.replace("nested", axis)}</section>`).join("") +
        `<section class="k2b-ui ${axis}">${shown}${shown}</section>`,
    );
    try {
      await settled(page);
      const lines = await page
        .locator("section")
        .evaluateAll(
          (sections, side) =>
            sections.map((section) => [...section.children].map((child) => Number.parseFloat(getComputedStyle(child)[side]))),
          side,
        );
      expect(lines).toEqual([...lists.map(([, , expected]) => expected), [0, 1]]);
      const nested = await page
        .locator(`section .${axis}`)
        .evaluate((list, side) => [...list.children].map((child) => Number.parseFloat(getComputedStyle(child)[side])), side);
      expect(nested).toEqual([0, 0, 1]);
    } finally {
      await page.close();
    }
  }
}, 30_000);

test("a dialog section alone in the body draws no group, and notices beside it do not count", async () => {
  const section =
    '<section class="k2b-panel-dialog__section"><header>Title</header><div class="k2b-panel-dialog__section-body">Fields</div></section>';
  const notice = '<div class="k2b-notice-card">Notice</div>';
  const guidance = '<p class="k2b-inline-guidance">Guidance</p>';
  const text = "<p>Words</p>";
  const bodies: [content: string, groups: boolean[]][] = [
    [section, [false]],
    [notice + section, [false]],
    [section + notice + guidance, [false]],
    [guidance + section + notice, [false]],
    [section + section, [true, true]],
    [text + section, [true]],
    [section + text, [true]],
    [`<p hidden></p>${section}`, [true]],
    [`<form>${section}</form>`, [false]],
    [`<form>${notice}${section}</form>`, [false]],
    [`<form>${section}${section}</form>`, [true, true]],
  ];
  const page = await open(bodies.map(([content]) => `<div class="k2b-panel-dialog__body">${content}</div>`).join(""));
  try {
    await settled(page);
    const groups = await page
      .locator(".k2b-panel-dialog__body")
      .evaluateAll((all) =>
        all.map((body) =>
          [...body.querySelectorAll(".k2b-panel-dialog__section-body")].map((fields) => getComputedStyle(fields).paddingLeft !== "0px"),
        ),
      );
    expect(groups).toEqual(bodies.map(([, expected]) => expected));
  } finally {
    await page.close();
  }
}, 30_000);

test("an approval at the end of a form stands further from the fields than the foot", async () => {
  const form = (end: string) =>
    `<form class="cloud-blocks__form"><p>Question</p><div class="cloud-blocks__form-fields">Fields</div>${end}</form>`;
  const page = await open(form("") + form('<div class="cloud-blocks__choice-foot">Foot</div>') + form("<section>Approval</section>"));
  try {
    await settled(page);
    const margins = await page
      .locator("form > :last-child")
      .evaluateAll((all) => all.map((child) => Number.parseFloat(getComputedStyle(child).marginTop)));
    expect(margins).toEqual([4, 4, 8]);
  } finally {
    await page.close();
  }
}, 30_000);

/** How many elements the browser styles for one change of the page. */
const styledBy = async (page: Page, change: () => void) => {
  await browser.startTracing(page, { categories: ["-*", "devtools.timeline", "blink.user_timing"] });
  let trace: Buffer;
  try {
    await page.evaluate(`(async () => {
      const drawn = () => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
      await drawn();
      performance.mark("change-start");
      (${change})();
      await drawn();
      performance.mark("change-end");
    })()`);
  } finally {
    trace = await browser.stopTracing();
  }
  const { traceEvents }: { traceEvents: { name: string; ts: number; pid: number; args?: { elementCount?: number } }[] } = JSON.parse(
    trace.toString(),
  );
  const mark = (name: string) => traceEvents.find((event) => event.name === name)!;
  const start = mark("change-start");
  const end = mark("change-end");
  return traceEvents
    .filter((event) => event.name === "UpdateLayoutTree" && event.pid === start.pid && event.ts >= start.ts && event.ts <= end.ts)
    .reduce((sum, event) => sum + (event.args?.elementCount ?? 0), 0);
};

// Only Chromium tells how many elements it styled.
test.skipIf(browserName !== "chromium")(
  "a change in one place does not style the rest of the page",
  async () => {
    const row = `<div class="row">${"<div><span>word</span><span>word</span></div>".repeat(20)}</div>`;
    const page = await open(`<div id="page"><div id="rows">${row.repeat(40)}</div></div>`);
    try {
      await settled(page);
      const all = await page.locator("*").count();
      expect(all).toBeGreaterThan(2400);
      expect(await styledBy(page, () => document.querySelectorAll(".row")[10]!.remove()), "a row goes").toBeLessThan(100);
      expect(await styledBy(page, () => document.querySelector("#page")!.classList.add("other")), "a class changes").toBeLessThan(100);
      const added = await styledBy(page, () => {
        const rows = document.querySelectorAll(".row");
        rows[10]!.before(rows[10]!.cloneNode(true));
      });
      // The new row itself has 61 elements.
      expect(added, "a row comes").toBeLessThan(160);
    } finally {
      await page.close();
    }
  },
  30_000,
);
