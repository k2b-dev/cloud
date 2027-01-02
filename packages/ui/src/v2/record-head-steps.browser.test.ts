import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { inlineIconSheet } from "../../test/icon-font";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-record-head-steps.client";
import type { RecordHeadStepsProps } from "../../test/v2-record-head-steps.fixture";
import { foldScript } from "./fold-prepaint";
import { measureV2Layout } from "./testing";

// A record's way (`RecordHead steps`, test/v2-record-head-steps.fixture.tsx): in the white row under the head, after the
// facts and at their edge, then the note. The way runs across where its words fit and down on the phone, from the
// server's first paint on.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
// the symbols' font, so the ticks stand as in an app
const iconCss = inlineIconSheet();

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

/** The parts under the head as drawn: where each starts and ends, their edge, and whether the way runs down. */
const parts = (page: Page) =>
  page.evaluate(() => {
    const head = document.querySelector<HTMLElement>(".k2-ohead-top")!;
    const row = document.querySelector<HTMLElement>(".k2-ohead-more")!;
    const box = (selector: string) => {
      const element = row.querySelector<HTMLElement>(selector);
      if (!element || element.getClientRects().length === 0) return undefined;
      const rect = element.getBoundingClientRect();
      return { top: Math.round(rect.top), bottom: Math.round(rect.bottom), left: Math.round(rect.left), width: Math.round(rect.width) };
    };
    return {
      edge: Math.round(head.getBoundingClientRect().left + Number.parseFloat(getComputedStyle(head).paddingLeft)),
      head: Math.round(document.querySelector(".k2-ohead")!.getBoundingClientRect().bottom),
      facts: box(".k2-ohead-facts"),
      way: box(".k2-ohead-steps"),
      note: box(".k2-ohead-note"),
      down: row.querySelector(".k2-ohead-steps > .k2-steps")?.hasAttribute("data-fold") ?? false,
      steps: row.querySelectorAll(".k2-ohead-steps .k2-step").length,
    };
  });

for (const width of [1440, 390])
  for (const facts of [true, false])
    test(`${width} px, ${facts ? "with" : "without"} facts: the way stands under ${facts ? "the facts" : "the head"} at the head's edge, then the note`, async () => {
      await withPage(width, { facts }, async (page) => {
        const phone = width < 1024;
        const now = await parts(page);
        expect(now.steps).toBe(5);
        const way = now.way!;
        expect(now.facts !== undefined).toBe(facts);
        expect(way.top).toBeGreaterThan(facts ? now.facts!.bottom : now.head);
        expect(way.left).toBe(now.edge);
        // across where its words fit, down on the phone
        expect(now.down).toBe(phone);
        // the note follows in its own place
        expect(now.note!.top).toBeGreaterThan(way.bottom);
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
      expect(after).toEqual(before!);
    },
    async (page) => {
      before = await parts(page);
      expect(before.down).toBe(true);
    },
  );
}, 30_000);
