import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import tailwind from "bun-plugin-tailwind";
import type { Browser, Page } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { launchBrowser, settled } from "../../../ui/test/browser";
import { registerSsrTestPlugin } from "../../../ui/test/ssr-test-plugin";
import type { ApprovalPage, PendingApproval } from "../contracts/approvals";

// How a question card sits on the page and collapses to its outcome line depends on the real layout engine, at desktop and phone widths.
const root = mkdtempSync(resolve(tmpdir(), "cloud-approvals-browser-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { default: Approvals } = await import("./Approvals");
const { LocaleProvider } = await import("@k2b/ui");

const item = (id: string, overrides: Partial<PendingApproval> = {}): PendingApproval => ({
  id: `00000000-0000-4000-8000-00000000000${id}`,
  app: { id: "mail", name: "Mail", icon: "ti ti-mail" },
  action: "draft.send",
  assurance: "confirm",
  sentence: "Mail: Send the draft “Offer Q4 – maintenance and support” to external recipients after the undo window",
  review: {
    locale: "en",
    sentence: { action: "Send the offer", running: "Sending the offer", done: "Offer sent", confirm: "Send offer", decline: "Don't run" },
    slots: {},
    ask: "sends",
    view: {
      version: 1,
      blocks: [
        {
          kind: "Detail",
          title: "Details",
          items: [
            { label: "To", value: "customer@example.com" },
            { label: "Cc", value: "alex@example.com" },
            {
              label: "Body",
              value:
                "Hello, please find our offer for maintenance and support in the fourth quarter attached. Prices are valid until 31 October. If you have questions, reach out to Alex or to me directly.",
            },
          ],
        },
      ],
    },
  },
  requester: { kind: "chat", appId: "assistant", title: "Offer Q4 for the customer", href: "/app/assistant?conversation=chat1" },
  remember: { chat: false, always: false, website: false },
  createdAt: "2026-10-11T08:00:00.000Z",
  expiresAt: "2026-10-12T08:00:00.000Z",
  ...overrides,
});

const page: ApprovalPage = {
  items: [item("1"), item("2", { assurance: "standard", remember: { chat: true, always: true, website: false } })],
  nextCursor: null,
  count: 2,
  elsewhere: 1,
};

const render = (locale: string) =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale,
      get children() {
        return createComponent(Approvals, { app: "assistant", initial: page });
      },
    }),
  );

/** The real component, compiled for the browser with Solid's DOM output as Cloud's client build does. */
const buildHarness = async (): Promise<string> => {
  const ui = resolve(import.meta.dir, "../../../ui");
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "Approvals.browser-harness.tsx")],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-approvals-test",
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
  if (!build.success) throw new AggregateError(build.logs, "Approvals harness build failed");
  return build.outputs[0]!.text();
};

let browser: Browser;
let css: string;
let harness: string;
let icons: { css: string; font: string };
beforeAll(async () => {
  const build = await Bun.build({ entrypoints: [resolve(import.meta.dir, "../../../../styles.css")], plugins: [tailwind] });
  if (!build.success) throw new AggregateError(build.logs, "Could not compile the global stylesheet.");
  css = await build.outputs[0]!.text();
  harness = await buildHarness();
  const iconCss = fileURLToPath(import.meta.resolve("@k2b/ui/icons/tabler.css"));
  const source = await Bun.file(iconCss).text();
  const font = source.match(/url\((\.\/[^)"']+\.woff2)[^)]*\)/)?.[1];
  if (!font) throw new Error("The Tabler preset references no WOFF2 file.");
  icons = { css: source.replace(font, "/tabler.woff2"), font: resolve(dirname(iconCss), font) };
  browser = await launchBrowser();
}, 60_000);
afterAll(async () => {
  await browser?.close();
});

const open = async (width: number, locale: string): Promise<Page> => {
  const tab = await browser.newPage({ viewport: { width, height: 900 } });
  await tab.setContent(
    `<!doctype html><html lang="${locale}"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head>` +
      `<body class="k2b-ui"><div style="padding:16px;max-width:48rem">${render(locale)}</div></body></html>`,
  );
  return tab;
};

describe("Approvals layout", () => {
  for (const width of [1280, 700, 390]) {
    test(`${width} px: each request is the chat's question card, and nothing overflows`, async () => {
      const tab = await open(width, "en");
      try {
        await settled(tab);
        const overflow = await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow).toBe(0);
        expect(await tab.locator("article.cloud-approval .cloud-approval-frame").count()).toBe(2);
        // The shared card keeps its tinted surface and normal-size answers at every width.
        const answer = (await tab.locator("article.cloud-approval .k2b-notice-card__actions .k2b-button").first().boundingBox())!;
        // This fixture is server-only: in a narrow container its small controls already take the box of the phone's
        // (40 px, approved gustav-pause-freigabe v10), so nothing moves when the page mounts.
        expect(answer.height).toBe(width === 390 ? 40 : 32);
        const card = tab.locator("article.cloud-approval .cloud-approval-frame").first();
        expect(await card.evaluate((node) => getComputedStyle(node).backgroundColor)).not.toBe("rgba(0, 0, 0, 0)");
        expect(await tab.locator("article.cloud-approval .cloud-approval__icon").count()).toBe(0);
      } finally {
        await tab.close();
      }
    });
  }

  test("390 px: the two answers share the row or each takes all of it", async () => {
    const tab = await open(390, "en");
    try {
      await settled(tab);
      const widths = await tab.evaluate(() => {
        const row = document.querySelector<HTMLElement>("article.cloud-approval")!;
        const answers = Array.from(row.querySelectorAll<HTMLElement>(".k2b-notice-card__actions .k2b-button")).map((node) =>
          node.getBoundingClientRect(),
        );
        return {
          row: row.querySelector(".k2b-notice-card__actions")!.getBoundingClientRect().width,
          answers: answers.map((box) => box.width),
          top: answers.map((box) => box.top),
        };
      });
      // Either both share one row, or a long answer takes the whole row; never one narrow button beside a gap.
      if (widths.top[0] === widths.top[1]) expect(widths.answers[0]! + widths.answers[1]!).toBeGreaterThan(widths.row - 12);
      else for (const width of widths.answers) expect(width).toBeGreaterThan(widths.row - 1);
    } finally {
      await tab.close();
    }
  });
});

describe("Approvals in a browser", () => {
  const origin = "https://cloud.example.test";
  const live = async (width: number, items: PendingApproval[], decided: string[] = [], locale = "en") => {
    const context = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 1, reducedMotion: "reduce" });
    const tab = await context.newPage();
    const time = new Date("2026-10-11T09:00:00.000Z");
    await tab.clock.install({ time });
    await tab.clock.pauseAt(time);
    await tab.route(`${origin}/**`, (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname === "/view")
        return route.fulfill({
          contentType: "text/html; charset=utf-8",
          body:
            `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
            `<link rel="stylesheet" href="/tabler.css"><style>${css}</style></head>` +
            `<body class="k2b-ui"><div id="root" style="padding:16px;max-width:48rem"></div><script src="/harness.js"></script></body></html>`,
        });
      if (pathname === "/harness.js") return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: harness });
      if (pathname === "/tabler.css") return route.fulfill({ contentType: "text/css", body: icons.css });
      if (pathname === "/tabler.woff2") return route.fulfill({ path: icons.font });
      if (pathname === "/api/approvals") return route.fulfill({ json: { items, nextCursor: null, count: items.length, elsewhere: 0 } });
      if (pathname === "/api/approvals/counts") return route.fulfill({ json: { total: 0, apps: {} } });
      const decision = /^\/api\/approvals\/([^/]+)\/decision$/.exec(pathname)?.[1];
      if (decision) {
        decided.push(decision);
        return route.fulfill({ json: { status: route.request().postDataJSON().approved ? "approved" : "rejected" } });
      }
      return route.fulfill({ status: 404 });
    });
    await tab.goto(`${origin}/view`);
    await tab.evaluate(() => document.fonts.ready);
    return { tab, close: () => context.close() };
  };

  for (const width of [1280, 390]) {
    test(`${width} px: an answer collapses the card at once to its outcome line, after the answers armed`, async () => {
      const decided: string[] = [];
      const { tab, close } = await live(width, page.items, decided);
      try {
        const first = tab.locator("article.cloud-approval").first();
        await first.waitFor();
        const before = await first.boundingBox();
        const top = before!.y;
        const confirm = first.locator('.k2b-notice-card__actions .k2b-button[data-variant="ai"]');
        await tab.clock.runFor(32);
        expect((await confirm.boundingBox())!.height).toBe(width === 390 ? 40 : 32);
        // The answers arm after half a second; a click before that does nothing.
        await confirm.click({ force: true });
        expect(decided).toEqual([]);
        await tab.clock.runFor(600);
        await confirm.click();
        await tab.locator("article.cloud-approval[data-decided]").waitFor();
        expect(decided).toEqual([page.items[0]!.id]);
        expect(await first.locator(".k2b-chat-decision__details").count()).toBe(0);
        expect(await first.locator(".k2b-notice-card__content").textContent()).toContain("Approved.");
        expect(await tab.evaluate(() => document.activeElement?.classList.contains("cloud-approval-frame"))).toBe(true);
        // The row keeps its place; on the phone the receipt is compact at once, as the person's own answer is final.
        const after = (await first.boundingBox())!;
        expect(after.y).toBe(top);
        if (width === 390) expect(after.height).toBeLessThan(before!.height);
        else expect(after.height).toBe(before!.height);
      } finally {
        await close();
      }
    });
  }

  for (const locale of ["en", "de"])
    for (const width of [1280, 390]) {
      test(`${width} px: BUSY in ${locale} keeps the approval in place, growing only by its longer text, and retries`, async () => {
        const request = item("1", {
          sentence: "Approve Report?",
          review: { ...page.items[0]!.review!, locale },
          requester: { kind: "code_version", appId: "core", title: "Report", href: "/code/report/" },
        });
        const { tab, close } = await live(width, [request, item("2")], [], locale);
        let attempts = 0;
        const decisions: unknown[] = [];
        await tab.route(`${origin}/api/approvals/*/decision`, (route) => {
          attempts++;
          decisions.push(route.request().postDataJSON());
          return attempts === 1 ? route.fulfill({ status: 503, json: { code: "BUSY" } }) : route.fulfill({ json: { status: "approved" } });
        });
        try {
          const row = tab.locator("article.cloud-approval").first();
          await row.waitFor();
          await tab.clock.runFor(600);
          const before = (await row.boundingBox())!;
          const next = (await tab.locator("article.cloud-approval").nth(1).boundingBox())!;
          // How far down the row's text reaches: its sentence and its quiet line.
          const textHeight = async () =>
            row.evaluate(
              (node) =>
                node.querySelector(".k2b-notice-card__description")!.getBoundingClientRect().bottom -
                node.querySelector(".k2b-notice-card")!.getBoundingClientRect().top,
            );
          const textBefore = await textHeight();
          await row.locator('.k2b-notice-card__actions .k2b-button[data-variant="ai"]').click();
          await row
            .getByText(locale === "de" ? "Gerade beschäftigt – gleich nochmal versuchen" : "Busy right now – try again in a moment")
            .waitFor();
          expect(await row.getAttribute("data-decided")).toBeNull();
          // The person's own click: the row grows by exactly the text that is longer, and only on the phone.
          const grown = width === 390 ? Math.max(0, (await textHeight()) - textBefore) : 0;
          const busy = (await row.boundingBox())!;
          expect({ ...busy, height: 0 }).toEqual({ ...before, height: 0 });
          expect(busy.height - before.height).toBeCloseTo(grown, 1);
          const pushed = (await tab.locator("article.cloud-approval").nth(1).boundingBox())!;
          expect({ ...pushed, y: 0 }).toEqual({ ...next, y: 0 });
          expect(pushed.y - next.y).toBeCloseTo(grown, 1);
          await row.getByRole("button", { name: locale === "de" ? "Erneut versuchen" : "Try again", exact: true }).click();
          await row.locator('[data-state="decided"]').waitFor();
          await row.getByText(locale === "de" ? "Freigegeben." : "Approved.", { exact: true }).waitFor();
          expect(attempts).toBe(2);
          expect(decisions[1]).toEqual(decisions[0]);
          // The person's own answer is final: the receipt is compact at once, and the next row moves up by exactly that.
          const receipt = (await row.boundingBox())!;
          expect({ ...receipt, height: 0 }).toEqual({ ...before, height: 0 });
          const moved = (await tab.locator("article.cloud-approval").nth(1).boundingBox())!;
          if (width === 390) expect(receipt.height).toBeLessThan(busy.height);
          else expect(receipt.height).toBe(busy.height);
          expect(pushed.y - moved.y).toBeCloseTo(busy.height - receipt.height, 1);
          // The focus stays on the receipt, never on the page.
          expect(await row.evaluate((node) => node.contains(document.activeElement))).toBe(true);
        } finally {
          await close();
        }
      });
    }

  test("an empty list says what will stand here", async () => {
    const { tab, close } = await live(1280, []);
    try {
      await tab.getByText("When an Action needs your approval, it appears here and in the chat it comes from.").waitFor();
    } finally {
      await close();
    }
  });
});
