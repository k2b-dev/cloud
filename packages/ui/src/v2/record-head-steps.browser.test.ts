import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-record-head-steps.client";
import type { RecordHeadStepsProps } from "../../test/v2-record-head-steps.fixture";
import { foldScript } from "./fold-prepaint";
import { measureV2Layout } from "./testing";

// A record's way in its head (`RecordHead steps`, test/v2-record-head-steps.fixture.tsx): one block under the facts
// (`.k2-ohead-under`) at the name's edge, in the facts' rhythm (16 px, 14 on the phone), also from the name's line
// where the head has no facts; then the note. The way runs across where its words fit and down on the phone, from the
// server's first paint on. A head in its one line leaves the block out whole, and what it gives up, the block
// included, is what the column gains: the content under it moves by exactly that.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
// the symbols' font, so the ticks stand as in an app
const fonts = dirname(Bun.resolveSync("@tabler/icons-webfont/dist/tabler-icons.min.css", import.meta.dir));
const iconCss = readFileSync(join(fonts, "tabler-icons.min.css"), "utf8").replace(
  /src:url\("\.\/fonts\/tabler-icons\.woff2[^)]*\)/,
  `src:url(data:font/woff2;base64,${readFileSync(join(fonts, "fonts/tabler-icons.woff2")).toString("base64")})`,
);

let browser: Browser;
let client: string;
let server: (props: RecordHeadStepsProps) => { html: string; script: string };
beforeAll(async () => {
  const file = resolve(mkdtempSync(resolve(tmpdir(), "k2-record-head-steps-")), "server.js");
  await Bun.write(file, await bundleV2Entry("v2-record-head-steps.server.tsx", "ssr"));
  let made: { render: typeof server };
  [client, browser, made] = await Promise.all([
    bundleV2Entry("v2-record-head-steps.client.tsx", "dom"),
    launchBrowser(),
    import(file) as Promise<{ render: typeof server }>,
  ]);
  server = made.render;
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/** The head at a width: drawn in the browser, or (`drawn`) as the server sends it with the page's script, hydrated after `drawn` has read it. */
const withPage = async (
  width: number,
  props: RecordHeadStepsProps,
  run: (page: Page) => Promise<void>,
  drawn?: (page: Page) => Promise<void>,
) => {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    const sent = drawn ? server(props) : { html: "", script: "" };
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${sent.script}${drawn ? `<script>${foldScript}</script>` : ""}<style>${iconCss}</style><style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div id="root">${sent.html}</div></body></html>`,
    );
    await page.evaluate(() => document.fonts.ready);
    if (drawn) await drawn(page);
    await page.evaluate((props) => (window.__recordHeadSteps = props), props);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** The head's parts as drawn: where each starts and ends, the name's edge, and whether the way runs down. */
const parts = (page: Page) =>
  page.evaluate(() => {
    const head = document.querySelector<HTMLElement>(".k2-ohead")!;
    const box = (selector: string) => {
      const element = head.querySelector<HTMLElement>(selector);
      if (!element || element.getClientRects().length === 0) return undefined;
      const rect = element.getBoundingClientRect();
      return { top: Math.round(rect.top), bottom: Math.round(rect.bottom), left: Math.round(rect.left), width: Math.round(rect.width) };
    };
    const frame = head.getBoundingClientRect();
    return {
      inner: Math.round(frame.left + Number.parseFloat(getComputedStyle(head).paddingLeft)),
      top: box(":scope > .k2-ohead-top")!,
      name: box(":scope > .k2-ohead-top > .k2-ohead-name")!,
      facts: box(":scope > .k2-ohead-facts"),
      under: box(":scope > .k2-ohead-under"),
      note: box(":scope > .k2-ohead-note"),
      // the block's own children, in their order
      rows: [...head.querySelectorAll(":scope > .k2-ohead-under > *")].map((row) => row.className),
      order: [...head.children].map((child) => child.className.split(" ")[0]),
      down: head.querySelector(".k2-ohead-under > .k2-ohead-steps > .k2-steps")?.hasAttribute("data-fold") ?? false,
      steps: head.querySelectorAll(".k2-ohead-under .k2-step").length,
    };
  });

for (const width of [1440, 390])
  for (const facts of [true, false])
    test(`${width} px, ${facts ? "with" : "without"} facts: the way stands under ${facts ? "the facts" : "the name's line"} at the name's edge, in one rhythm, then the note`, async () => {
      await withPage(width, { facts }, async (page) => {
        const phone = width < 1024;
        const now = await parts(page);
        expect(now.order).toEqual(["k2-ohead-top", ...(facts ? ["k2-ohead-facts"] : []), "k2-ohead-under", "k2-ohead-note"]);
        expect(now.rows).toEqual(["k2-ohead-steps"]);
        expect(now.steps).toBe(5);
        const under = now.under!;
        // one rhythm: 16 px under what stands above it, 14 px on the phone
        expect(under.top - (facts ? now.facts!.bottom : now.top.bottom)).toBe(phone ? 14 : 16);
        // at the name's edge beside the sign; on the phone at the head's own edge, as the facts
        expect(under.left).toBe(phone ? now.inner : now.name.left);
        if (facts) expect(under.left).toBe(now.facts!.left);
        // across where its words fit, down on the phone
        expect(now.down).toBe(phone);
        // the note follows in its own place
        expect(now.note!.top).toBeGreaterThan(under.bottom);
        expect((await measureV2Layout(page)).problems).toEqual([]);
      });
    }, 30_000);

test("390 px as the server sends it: the way runs down before the first paint and stays where it stood as the page comes alive", async () => {
  let before: Awaited<ReturnType<typeof parts>> | undefined;
  await withPage(
    390,
    { facts: true },
    async (page) => {
      const after = await parts(page);
      expect(after.down).toBe(true);
      expect(after.under).toEqual(before!.under);
      expect(after.note).toEqual(before!.note);
    },
    async (page) => {
      before = await parts(page);
      expect(before.down).toBe(true);
    },
  );
}, 30_000);

/** Scrolls the column of the facts as a person does: an input in the pane first (a wheel), then the scroll. */
const scroll = (page: Page, top: number) =>
  page.evaluate(async (top) => {
    const column = [...document.querySelectorAll<HTMLElement>(".k2-pane > .k2-scroll")].find(
      (scroll) => scroll.scrollHeight > scroll.clientHeight && scroll.querySelector('[aria-label="Positionen"]'),
    )!;
    column.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: top - column.scrollTop }));
    column.scrollTop = top;
    await new Promise<void>((done) => column.addEventListener("scroll", () => done(), { once: true }));
    for (const animation of document.getAnimations()) if (animation.timeline === document.timeline) animation.finish();
    const probe = [...document.querySelectorAll<HTMLElement>(".k2-row")].find((row) => row.textContent?.includes("Position 12"))!;
    const head = document.querySelector<HTMLElement>(".k2-ohead")!;
    return {
      condensed: head.hasAttribute("data-condensed"),
      head: Math.round(head.getBoundingClientRect().height),
      probe: Math.round(probe.getBoundingClientRect().top),
      under: head.querySelector(".k2-ohead-under")!.getClientRects().length > 0,
    };
  }, top);

for (const width of [1440, 390])
  test(`${width} px: a head in its one line leaves the way out whole, and the content moves by all the head gave up`, async () => {
    await withPage(width, { facts: true }, async (page) => {
      const full = await scroll(page, 150);
      expect(full).toMatchObject({ condensed: false, under: true });
      const line = await scroll(page, 260);
      expect(line).toMatchObject({ condensed: true, under: false, head: 53 });
      // the column scrolled 110 px more, and its content rose by what the head gave up, the way included
      expect(Math.abs(line.probe - (full.probe - 110 - (full.head - line.head)))).toBeLessThanOrEqual(1);
      const back = await scroll(page, 100);
      expect(back).toMatchObject({ condensed: false, under: true, head: full.head });
      await settled(page);
      expect((await parts(page)).down).toBe(width < 1024);
    });
  }, 30_000);
