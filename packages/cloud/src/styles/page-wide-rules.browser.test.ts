import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { browserName, launchBrowser, launchHookMs, settled } from "../../../ui/test/browser";
import { registerSsrTestPlugin } from "../../../ui/test/ssr-test-plugin";
import tailwind from "../../scripts/tailwind";

const root = mkdtempSync(resolve(tmpdir(), "cloud-page-wide-rules-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { AppWorkspace, MobileShell, TabBar } = await import("@k2b/ui");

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

test("only the approval of a form stands further from what is above it, also while the form loads or cannot load", async () => {
  const fields = '<div class="cloud-blocks__form-fields">Fields</div>';
  const title = '<p class="cloud-blocks__question">Question</p>';
  const hint = '<p class="cloud-blocks__hint">Hint</p>';
  const forms: [state: string, content: string, margin: number][] = [
    ["fields alone", title + hint + fields, 4],
    ["foot", `${title}${fields}<div class="cloud-blocks__choice-foot">Foot</div>`, 4],
    ["approval", `${title}${fields}<div class="cloud-blocks__form-approval">Approval</div>`, 8],
    ["its code loads", title, 0],
    ["its code did not load", title + hint, 0],
  ];
  const page = await open(forms.map(([, content]) => `<div class="cloud-blocks__form">${content}</div>`).join(""));
  try {
    await settled(page);
    const margins = await page
      .locator(".cloud-blocks__form > :last-child")
      .evaluateAll((all) => all.map((child) => Number.parseFloat(getComputedStyle(child).marginTop)));
    expect(margins).toEqual(forms.map(([, , margin]) => margin));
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

/** A list of 40 rows with 61 elements each. */
const listOf = ({ row, cell, word }: { row: string; cell: string; word: string }) => {
  const cells = `<${cell}><${word}>word</${word}><${word}>word</${word}></${cell}>`.repeat(20);
  return `<div id="page"><div>${`<${row} class="probe-row">${cells}</${row}>`.repeat(40)}</div></div>`;
};

const plainRows = (row: string) => listOf({ row, cell: "div", word: "span" });
const items = [{ id: "start", label: "Start", icon: "ti ti-home", href: "/pwa/", current: true }];
/** The phone shell with a screen of its own and the keyboard up: at 1440 px the browser reaches each of its rules. */
const shell = renderToString(() =>
  createComponent(MobileShell, {
    screen: true,
    get sidebar() {
      return createComponent(MobileShell.Sidebar, { label: "App", title: "Example", items });
    },
    get header() {
      return createComponent(MobileShell.Header, { title: "Tasks" });
    },
    get footer() {
      return createComponent(TabBar, { label: "App", items });
    },
    children: "ROWS",
  }),
).replace("data-k2b-screen", "data-k2b-keyboard data-k2b-screen");
const workspace = renderToString(() =>
  createComponent(AppWorkspace, {
    get children() {
      return [
        createComponent(AppWorkspace.Sidebar, { label: "Lists", children: "Lists" }),
        createComponent(AppWorkspace.Content, {
          get children() {
            return createComponent(AppWorkspace.Main, { children: "ROWS" });
          },
        }),
      ];
    },
  }),
);

// Two lists, because each shows rules that the other hides. A rule that names nothing before `+` or `~` costs something
// only in a list whose own rows have a `+` rule, as those of Code and the notices of a dialog do. Its rows hold tags
// that no rule names: the typography rules name each tag that can follow a heading, and those still count in such a
// list. A rule such as `.a + :not(.b)`, which the browser tries on every element, shows in plain rows of common tags.
// The same plain rows stand in the phone shell and in a workspace too: a rule below one of these, such as
// `.shell > .main ~ *`, is tried on every element inside it and on none outside. A rule for one tag, such as
// `.shell .a + li`, shows only in rows of that tag, and these tests cover `div` and `li`. A rule for another tag, or
// below an element that is not on these pages, stays unseen here.
const lists: [name: string, body: string][] = [
  [
    "rows with a + rule",
    `<style>.probe-row + .probe-row { outline: 0 }</style>${listOf({ row: "probe-row", cell: "probe-cell", word: "probe-word" })}`,
  ],
  ...["div", "li"].flatMap((row): [name: string, body: string][] => [
    [`plain ${row} rows`, plainRows(row)],
    [`plain ${row} rows in the phone shell`, shell.replace("ROWS", plainRows(row))],
    [`plain ${row} rows in a workspace`, workspace.replace("ROWS", plainRows(row))],
  ]),
];

// Only Chromium tells how many elements it styled.
test.skipIf(browserName !== "chromium").each(lists)(
  "a change in one place does not style the rest of the page: %s",
  async (_name, body) => {
    const page = await open(body);
    try {
      await settled(page);
      expect(await page.locator("*").count()).toBeGreaterThan(2400);
      await page.locator(".probe-row").first().waitFor({ state: "visible" });
      expect(await styledBy(page, () => document.querySelectorAll(".probe-row")[10]!.remove()), "a row goes").toBeLessThan(100);
      expect(await styledBy(page, () => document.querySelector("#page")!.classList.add("other")), "a class changes").toBeLessThan(100);
      const added = await styledBy(page, () => {
        const rows = document.querySelectorAll(".probe-row");
        rows[10]!.before(rows[10]!.cloneNode(true));
      });
      // The new row itself has 61 elements, the other 39 rows ask once whether they follow one.
      expect(added, "a row comes").toBeLessThan(300);
    } finally {
      await page.close();
    }
  },
  30_000,
);
