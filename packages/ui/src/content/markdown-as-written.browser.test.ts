import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, pageErrors, settled, waitInPage } from "../../test/browser";
import type {} from "../../test/markdown-as-written.client";
import type { AsWrittenScene } from "../../test/markdown-as-written.fixture";
import { bundleV2Entry } from "../../test/v2-bundle";

// A text that cannot be read as Markdown shows as it was written, HTML in it does nothing, and the page around it works.
// The server and the browser read on their own, so one may read a text that the other cannot.
const css = [resolve(import.meta.dir, "../../dist/styles.css"), resolve(import.meta.dir, "../v2/v2.css")]
  .map((file) => readFileSync(file, "utf8"))
  .join("\n");
const temp = mkdtempSync(resolve(tmpdir(), "k2b-ui-markdown-as-written-"));
let browser: Browser;
let client: string;
let render: (scene: AsWrittenScene, reads: boolean) => string;
beforeAll(async () => {
  const serverFile = resolve(temp, "server.js");
  await Bun.write(serverFile, await bundleV2Entry("markdown-as-written.server.tsx", "ssr"));
  ({ render } = await import(serverFile));
  [client, browser] = await Promise.all([bundleV2Entry("markdown-as-written.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  rmSync(temp, { recursive: true, force: true });
});

const text = [
  "# Plan for the summer party",
  "",
  "- **Tents** & tables",
  "- Music",
  "",
  "",
  "<script>window.ran = true</script>",
  '<img src="x" onerror="window.ran = true">',
  '<a href="javascript:window.ran = true" onclick="window.ran = true">here</a> [here](javascript:window.ran=true)',
  "<b title='open",
  "```",
  "</code></pre></p></div></section>",
  "```",
  "&lt;i&gt; stays",
  ...Array.from({ length: 12 }, (_, index) => `Line ${index + 1}`),
].join("\n");
const scene: AsWrittenScene = { text, short: "Bring *chairs*\nand cake" };

/** What a person reads in a part of the page, and the kinds of elements that draw it. */
const drawn = (page: Page, selector: string) =>
  page.locator(selector).evaluate((element) => ({
    text: (element as HTMLElement).innerText,
    elements: [...new Set([...element.querySelectorAll("*")].map(({ localName }) => localName))].sort(),
  }));

const open = async (width: number, serverReads: boolean) => {
  const page = await browser.newPage({ viewport: { width, height: 1400 } });
  page.setDefaultTimeout(5000);
  const errors = pageErrors(page);
  await page.setContent(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head>` +
      `<body class="k2b-ui" data-theme="light" style="margin:0"><main id="root" style="display:grid;gap:12px;padding:16px">${render(scene, serverReads)}</main></body></html>`,
  );
  return { page, errors };
};

const start = async (page: Page, errors: string[], reads: boolean) => {
  await page.evaluate(
    (value) => {
      window.asWritten = value;
    },
    { scene, reads },
  );
  await page.addScriptTag({ content: client });
  await waitInPage(
    page,
    "the page did not start",
    () => window.asWritten.started,
    () => errors,
  );
  await settled(page);
};

const showsAsWritten = async (page: Page) => {
  for (const part of ["#view .k2b-content-markdown", "#prose .k2-prose", "#long .k2b-message-row__text"])
    expect([part, await drawn(page, part)]).toEqual([part, { text, elements: ["br", "p"] }]);
  expect((await drawn(page, "#short .k2b-message-row__text")).text).toBe("Bring *chairs*\nand cake edited");
};

for (const width of [1440, 390])
  for (const [serverReads, browserReads] of [
    [false, false],
    [false, true],
    [true, false],
  ] as const)
    test(`at ${width}: the server ${serverReads ? "reads" : "does not read"} the text and the browser ${browserReads ? "reads" : "does not read"} it`, async () => {
      const { page, errors } = await open(width, serverReads);
      try {
        if (!serverReads) await showsAsWritten(page);
        await start(page, errors, browserReads);
        if (browserReads) {
          expect(await page.locator("#view h1").innerText()).toBe("Plan for the summer party");
          expect(await page.locator("#short em").innerText()).toBe("chairs");
        } else await showsAsWritten(page);
        if (!serverReads && !browserReads)
          await page.screenshot({ path: `/tmp/k2b-ui-markdown-as-written-${browserName}-${width}.png`, fullPage: true });

        // The page around the text works: a long message opens and closes, and the control beside it answers.
        const long = page.locator("#long .k2b-message-row__text");
        const height = () => long.evaluate((element) => element.getBoundingClientRect().height);
        const folded = await height();
        // The button takes its new name together with the height of the text. It also moves away from the pointer then and
        // fades out of its hover color, so the page is not at rest yet.
        const more = page.getByRole("button", { name: "Show more" });
        const less = page.getByRole("button", { name: "Show less" });
        await more.click();
        await less.waitFor();
        if (!browserReads) expect(await height()).toBeGreaterThan(folded);
        await less.click();
        await more.waitFor();
        expect(await height()).toBe(folded);
        await page.getByRole("button", { name: "Pressed 0" }).click();
        await page.getByRole("button", { name: "Pressed 1" }).waitFor();

        expect(
          await page.evaluate(() => ({ ran: "ran" in window, wide: document.documentElement.scrollWidth > window.innerWidth })),
        ).toEqual({
          ran: false,
          wide: false,
        });
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    });
