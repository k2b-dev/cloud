import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Browser, BrowserContextOptions, Page } from "playwright";
import { launchBrowser, pageErrors } from "../../../../../../../packages/ui/test/browser";
import { imap, inspector, jmap } from "./message-inspector.test-fixture";

// Whether switching between the pending body states moves anything needs real layout and real text wrapping.
const buildHarness = async (): Promise<string> => {
  const ui = new URL("../../../../../../../packages/ui/", import.meta.url).pathname;
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [new URL("./MailMessageCard.browser-harness.tsx", import.meta.url).pathname],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-mail-message-card-test",
        setup(builder) {
          builder.onLoad({ filter: /\.tsx$/ }, async ({ path }) => {
            const result = await transformAsync(await Bun.file(path).text(), {
              filename: path,
              babelrc: false,
              configFile: false,
              presets: [typescript, [solid, { generate: "dom", hydratable: false }]],
            });
            return { contents: result.code, loader: "js" };
          });
        },
      },
    ],
  });
  if (!build.success) throw new AggregateError(build.logs, "Mail message card harness build failed");
  return build.outputs[0]!.text();
};

const buildCss = async (entry: string): Promise<string> => {
  // The production stylesheets compile through Cloud's Tailwind plugin.
  const tailwind = (
    await import(Bun.resolveSync("bun-plugin-tailwind", new URL("../../../../../../../packages/cloud/", import.meta.url).pathname))
  ).default;
  const build = await Bun.build({ entrypoints: [entry], plugins: [tailwind] });
  if (!build.success) throw new AggregateError(build.logs, `Could not compile ${entry}`);
  return build.outputs[0]!.text();
};

const harness = await buildHarness();
const css =
  (await buildCss(resolve(import.meta.dir, "../../../../../../../packages/cloud/src/styles/global.css"))) +
  (await buildCss(resolve(import.meta.dir, "../../styles/app.css")));
/** How the server answers the reader's next body request, and every request body it received. */
let answer: { state: string; waitedMs: number } = { state: "requested", waitedMs: 0 };
const bodyRequests: unknown[] = [];
const contentReads: string[] = [];
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname === "/harness.js") return new Response(harness, { headers: { "Content-Type": "text/javascript; charset=utf-8" } });
    if (pathname === "/styles.css") return new Response(css, { headers: { "Content-Type": "text/css; charset=utf-8" } });
    if (request.method === "POST" && pathname === "/api/mail/mailboxes/Box001/messages/Msg001/body-request") {
      bodyRequests.push(await request.json());
      return Response.json(answer);
    }
    if (pathname.includes("/attachments/")) {
      contentReads.push(pathname);
      return new Response(PIXEL, { headers: { "Content-Type": "image/png" } });
    }
    if (pathname.startsWith("/api/")) return Response.json({ items: [] });
    return new Response(
      '<!doctype html><html class="light" style="--app-accent:#0f766e"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
        '<link rel="stylesheet" href="/styles.css"></head><body class="k2b-ui" style="margin:0"><div id="root"></div>' +
        '<script src="/harness.js"></script></body></html>',
      { headers: { "Content-Type": "text/html" } },
    );
  },
});

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, 30_000);
afterAll(async () => {
  await browser?.close();
  server.stop(true);
});

const desktop: BrowserContextOptions = { viewport: { width: 1280, height: 900 } };
const phone: BrowserContextOptions = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const smallPhone: BrowserContextOptions = { viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true };

const layout = (page: Page) =>
  page.evaluate(() => {
    const card = document.querySelector('[data-mail-message-id="Msg001"]')!.getBoundingClientRect();
    const state = document.querySelector("[data-mail-body-state]")!.getBoundingClientRect();
    return { cardBottom: card.bottom, stateTop: state.top, stateHeight: state.height };
  });

describe("Mail reader pending body", () => {
  test("a complete message retains HTML and offers retry for a failed text projection", async () => {
    answer = { state: "loaded", waitedMs: 0 };
    bodyRequests.length = 0;
    const page = await (await browser.newContext(desktop)).newPage();
    try {
      await page.goto(server.url.href);
      await page.evaluate(() => {
        window.mountReader("en");
        window.setTextFailure();
      });
      const notice = page.getByText("The message text could not be prepared");
      await notice.waitFor();
      await page.frameLocator("iframe").getByText("Readable HTML body").waitFor();
      const retry = page.waitForResponse(
        (response) => response.url().endsWith("/body-request") && response.request().postDataJSON()?.retry === true,
      );
      await page.locator('[data-mail-message-id="Msg001"]').getByRole("button", { name: "Try again", exact: true }).click();
      await retry;
      expect(bodyRequests).toContainEqual({ retry: true });
      await notice.waitFor();
    } finally {
      await page.context().close();
    }
  });
  for (const [name, context] of [
    ["desktop", desktop],
    ["phone", phone],
    ["small phone", smallPhone],
  ] as const) {
    for (const locale of ["en", "de"] as const) {
      test(`loading, waiting for the mailbox and a failed body take the same place on ${name} in ${locale}`, async () => {
        answer = { state: "requested", waitedMs: 0 };
        bodyRequests.length = 0;
        const page = await (await browser.newContext(context)).newPage();
        try {
          await page.goto(server.url.href);
          await page.evaluate((value) => window.mountReader(value), locale);
          const pendingState = page.locator('[data-mail-body-state] .k2b-placeholder[data-state="loading"]');
          await pendingState.waitFor();
          while (bodyRequests.length < 1) await Bun.sleep(10);
          const loading = await layout(page);

          // The server has counted more than the deadline since the first request, as after a reload.
          answer = { state: "requested", waitedMs: 31_000 };
          await pendingState.locator("button").click();
          await page.locator("[data-mail-body-waiting]").waitFor();
          const waiting = await layout(page);

          await page.evaluate(() => window.setHydration("failed"));
          const failedState = page.locator('[data-mail-body-state] .k2b-placeholder[data-state="error"]');
          await failedState.waitFor();
          const failed = await layout(page);

          answer = { state: "unavailable", waitedMs: 0 };
          await failedState.locator("button").click();
          await failedState.locator("button").waitFor({ state: "detached" });
          const unavailable = await layout(page);

          expect(bodyRequests).toEqual([{}, { retry: true }, { retry: true }]);
          for (const state of [waiting, failed, unavailable]) expect(state).toEqual(loading);
        } finally {
          await page.context().close();
        }
      }, 30_000);
    }
  }
});

describe("Mail reader with a text whose attachments are not there", () => {
  for (const [name, context] of [
    ["desktop", { ...desktop, viewport: { width: 1440, height: 900 } }],
    ["phone", phone],
  ] as const) {
    test(`names the files, offers none of them, and opens them once they are loaded on ${name}`, async () => {
      answer = { state: "requested", waitedMs: 0 };
      bodyRequests.length = 0;
      contentReads.length = 0;
      const page = await (await browser.newContext(context)).newPage();
      const errors = pageErrors(page);
      try {
        await page.goto(server.url.href);
        await page.evaluate(() => {
          window.mountReader("en");
          window.setAttachments("loading");
        });
        const card = page.locator('[data-mail-message-id="Msg001"]');
        const text = page.frameLocator("iframe").getByText("here are the plans for the new stand");
        const file = card.getByRole("button", { name: /Stand plans\.pdf/u });
        const state = (value: string) => card.locator(`[data-mail-attachments-state="${value}"]`);

        await text.waitFor();
        await state("loading").getByText("The attachments are still loading.").waitFor();
        expect(await file.isDisabled()).toBe(true);
        expect(await card.getByRole("button", { name: /Actions for|Download all/u }).count()).toBe(0);
        const textTop = await text.evaluate((element) => element.getBoundingClientRect().top);

        await page.evaluate(() => window.setAttachments("failed"));
        await state("failed").getByText("The attachments could not be loaded.").waitFor();
        expect(await file.isDisabled()).toBe(true);
        // A tile says that its file is missing, and does not cut that off.
        const facts = card.locator(".mail-attachment-tile__meta");
        expect(await facts.allTextContents()).toEqual(["19.5 MB · not loaded", "9 MB · not loaded"]);
        expect(await facts.evaluateAll((all) => all.every((fact) => fact.scrollWidth <= fact.clientWidth))).toBe(true);
        const requests = bodyRequests.length;
        await state("failed").getByRole("button", { name: "Try again", exact: true }).click();
        while (bodyRequests.length === requests) await Bun.sleep(10);
        expect(bodyRequests.at(-1)).toEqual({ retry: true });

        await page.evaluate(() => window.setAttachments("too_large"));
        await state("too_large").getByText("The attachments are too large to load in Mail.").waitFor();
        expect(await state("too_large").getByRole("button").count()).toBe(0);
        // Nothing asked for a file that is not there, the picture in the text included.
        expect(contentReads).toEqual([]);

        const picture = page.waitForResponse((response) => response.url().includes("/attachments/Att003?"));
        await page.evaluate(() => window.setAttachments("complete"));
        await picture;
        await card.locator("[data-mail-attachments-state]").waitFor({ state: "detached" });
        expect(await card.getByRole("button", { name: /^Open Stand plans\.pdf/u }).isEnabled()).toBe(true);
        // The text a person is reading stays where it is.
        expect(await text.evaluate((element) => element.getBoundingClientRect().top)).toBe(textTop);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
        expect(errors).toEqual([]);
      } finally {
        await page.context().close();
      }
    }, 30_000);
  }
});

describe("Mail message inspector", () => {
  for (const [name, context] of [
    ["desktop", desktop],
    ["phone", phone],
  ] as const) {
    test(`one snapshot keeps repeated headers, placements and MIME parts reachable on ${name}`, async () => {
      const page = await browser.newPage(context);
      const errors = pageErrors(page);
      let reads = 0;
      try {
        await page.route("**/messages/Msg001/inspector", (route) => {
          reads++;
          return route.fulfill({
            json: {
              ...inspector,
              id: "Msg001",
              headers: Array.from({ length: 500 }, (_, i) => ({ name: "Received", value: `relay-${i}` })),
              placements: Array.from({ length: 200 }, (_, i) => ({
                ...(i % 2 ? jmap : imap),
                folderId: String(i).padStart(6, "0"),
                folderName: `Folder ${i}`,
              })),
              parts: Array.from({ length: 500 }, (_, i) => ({
                partPath: `1.${i}`,
                contentType: "application/pdf",
                charset: null,
                transferEncoding: null,
                disposition: "attachment",
                contentId: null,
                filename: null,
                sizeBytes: 1200,
                hydrationStatus: "complete",
              })),
            },
          });
        });
        await page.goto(server.url.href);
        await page.evaluate(() => window.mountReader("en"));
        await page.getByRole("button", { name: "Message actions", exact: true }).click();
        await page.getByText("Technical details", { exact: true }).click();
        const body = page.locator(".k2b-panel-dialog__body");
        await body.getByText("relay-0", { exact: true }).waitFor();
        expect(await body.getByText("Received", { exact: true }).count()).toBeLessThan(100);
        const last = async (label: string, value: string, count: number) => {
          const table = body.getByRole("table", { name: label });
          expect(await table.getAttribute("aria-rowcount")).toBe(String(count));
          await table.evaluate((element) => element.scrollIntoView({ block: "end" }));
          const cell = table.getByText(value, { exact: true });
          await cell.waitFor();
          // Wait for this row's position to settle independently of hover transitions on the inspector tabs.
          await cell.scrollIntoViewIfNeeded();
          expect(await cell.evaluate((element) => element.closest("tr")?.getAttribute("aria-rowindex"))).toBe(String(count));
          expect(
            await cell.evaluate((element) => {
              const row = element.getBoundingClientRect();
              const view = element.closest(".k2b-panel-dialog__body")!.getBoundingClientRect();
              return row.top >= view.top && row.bottom <= view.bottom + 1;
            }),
          ).toBe(true);
          expect(await table.locator("tbody tr").count()).toBeLessThan(100);
          expect(await body.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
        };
        await last("All headers", "relay-499", 500);
        await body.getByText("Overview", { exact: true }).click();
        await body.getByText("Provider placements", { exact: true }).waitFor();
        await last("Provider placements", "Folder 199", 201);
        await last("MIME parts", "1.499", 501);
        expect(reads).toBe(1);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 30_000);
  }
});
