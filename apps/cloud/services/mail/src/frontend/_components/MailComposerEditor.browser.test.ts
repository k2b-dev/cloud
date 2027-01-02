import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Browser, BrowserContextOptions, Page } from "playwright";
import { launchBrowser, pageErrors, settled } from "../../../../../../../packages/ui/test/browser";
import type { ComposeFormattingWarning } from "../../contracts";
import { renderComposeContent } from "../../service/compose-renderer";
import type { MailComposerEditorHarnessOptions, MailComposerHarnessOptions } from "./MailComposerEditor.browser-harness";

// Whether the hint about removed HTML leaves the previewed message in place and stays on screen on a phone is a
// layout question, which only a real engine answers.
const buildHarness = async (): Promise<string> => {
  const ui = new URL("../../../../../../../packages/ui/", import.meta.url).pathname;
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [new URL("./MailComposerEditor.browser-harness.tsx", import.meta.url).pathname],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-composer-editor-test",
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
  if (!build.success) throw new AggregateError(build.logs, "Composer editor harness build failed");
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
// As a Cloud page loads them: the layer order first, then the app's utilities, then the shared styles, whose
// responsive variants win over the app's plain utilities.
const css =
  "@layer properties, theme, base, components, utilities;" +
  (await buildCss(resolve(import.meta.dir, "../../styles/app.css"))) +
  (await buildCss(resolve(import.meta.dir, "../../../../../../../packages/cloud/src/styles/global.css")));
// The icon font gives icon-only buttons their real width.
const uiDist = new URL("../../../../../../../packages/ui/dist/", import.meta.url).pathname;
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/harness.js") return new Response(harness, { headers: { "Content-Type": "text/javascript; charset=utf-8" } });
    if (url.pathname === "/styles.css") return new Response(css, { headers: { "Content-Type": "text/css; charset=utf-8" } });
    if (url.pathname === "/tabler.css" || url.pathname.endsWith(".woff2")) return new Response(Bun.file(uiDist + url.pathname.slice(1)));
    return new Response(
      '<!doctype html><html class="light" style="--app-accent:#0f766e"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
        '<link rel="stylesheet" href="/tabler.css"><link rel="stylesheet" href="/styles.css"><style>#root{position:fixed;inset:0;display:flex}</style></head>' +
        '<body class="k2b-ui" style="margin:0"><div id="root"></div><script src="/harness.js"></script></body></html>',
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

const desktop: BrowserContextOptions = { viewport: { width: 1440, height: 900 } };
const phone: BrowserContextOptions = { viewport: { width: 375, height: 740 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };

const load = async (options: { context: BrowserContextOptions; theme: "light" | "dark"; locale: "en" | "de" }) => {
  const page = await (await browser.newContext(options.context)).newPage();
  page.setDefaultTimeout(10_000);
  const errors = pageErrors(page);
  await page.goto(server.url.href);
  if (options.theme === "dark") await page.evaluate(() => document.documentElement.classList.replace("light", "dark"));
  await page.evaluate((harnessOptions: MailComposerEditorHarnessOptions) => window.mountComposerEditor(harnessOptions), {
    locale: options.locale,
  } satisfies MailComposerEditorHarnessOptions);
  return Object.assign(page, { errors });
};

const loadComposer = async (context: BrowserContextOptions, locale: "en" | "de") => {
  const page = await (await browser.newContext(context)).newPage();
  page.setDefaultTimeout(10_000);
  const errors = pageErrors(page);
  await page.goto(server.url.href);
  await page.evaluate((options: MailComposerHarnessOptions) => window.mountComposer(options), {
    locale,
    intent: "reply_all",
    signatureTemplateId: "Sign02",
  } satisfies MailComposerHarnessOptions);
  await page.waitForSelector("button.mail-composer-signature:not(:disabled)");
  await page.evaluate(() => document.fonts.ready);
  return Object.assign(page, { errors });
};

const box = async (page: Page, selector: string) => {
  const rect = await page.locator(selector).first().boundingBox();
  if (!rect) throw new Error(`${selector} is not visible`);
  return rect;
};
/** Where the first paragraph of the previewed message sits on the page. */
const messageStart = async (page: Page) => {
  const rect = await page.frameLocator('iframe[sandbox=""]').locator("p").first().boundingBox();
  if (!rect) throw new Error("The previewed message is not visible");
  return rect;
};

const warnings: ComposeFormattingWarning[] = [
  { code: "ignored_mailbox_css", property: "font-family" },
  { code: "unsupported_element", element: "small" },
  { code: "unsupported_attribute", element: "span", attribute: "class" },
];
const manyWarnings: ComposeFormattingWarning[] = Array.from({ length: 20 }, (_, index) => ({
  code: "unsupported_element",
  element: `x-tag${index}`,
}));

describe("Mail composer recovery", () => {
  for (const move of [false, true])
    test(`binding a shared draft respects the selected input, moved=${move}`, async () => {
      const page = await (await browser.newContext(desktop)).newPage();
      try {
        await page.clock.install({ time: new Date("2026-10-11T10:00:00.000Z") });
        await page.goto(server.url.href);
        await page.evaluate(() =>
          window.mountComposer({ locale: "en", intent: "new", signatureTemplateId: null, seed: true, sharedSeed: true }),
        );
        const editor = page.getByRole("textbox", { name: "Message body", exact: true });
        await editor.fill("First autosave text");
        await page.evaluate(() => window.setComposerCaret(6));
        const before = await editor.elementHandle();
        const subject = page.getByRole("textbox", { name: "Subject", exact: true });
        if (move) await subject.focus();
        await page.clock.fastForward(800);
        await page.waitForFunction((old) => !old.isConnected, before);
        await editor.waitFor();
        if (move) expect(await subject.evaluate((el) => document.activeElement === el)).toBe(true);
        else {
          expect(await page.evaluate(() => window.composerEditorState())).toEqual({
            source: "First autosave text",
            focused: true,
            caret: 6,
          });
          await page.keyboard.type("shared ");
          expect(await page.evaluate(() => window.composerEditorState().source)).toBe("First shared autosave text");
        }
      } finally {
        await page.context().close();
      }
    }, 30000);
  for (const shared of [false, true])
    test(`text in a cell and text typed in the message right after are two undo steps, shared=${shared}`, async () => {
      const page = await (await browser.newContext(desktop)).newPage();
      const before = "| Item | Cost |\n| --- | --- |\n| Paper | 4 |\n\nAfter";
      const source = () => page.evaluate(() => window.composerEditorState().source);
      const undo = async (expected: string) => {
        await page.keyboard.press("ControlOrMeta+z");
        await page
          .waitForFunction((expected) => window.composerEditorState().source === expected, expected, { timeout: 3_000 })
          .catch(() => {});
        expect(await source()).toBe(expected);
      };
      try {
        await page.clock.install({ time: new Date("2026-10-11T10:00:00.000Z") });
        await page.goto(server.url.href);
        await page.evaluate(
          (sharedSeed) => window.mountComposer({ locale: "en", intent: "new", signatureTemplateId: null, seed: true, sharedSeed }),
          shared,
        );
        const editor = page.getByRole("textbox", { name: "Message body", exact: true });
        await editor.fill(before);
        const first = await editor.elementHandle();
        await page.clock.fastForward(800);
        if (shared) await page.waitForFunction((old) => !old?.isConnected, first);
        else await page.waitForURL(/Draft1/);
        await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>("button.mail-composer-signature")?.disabled);
        await page.locator('.k2b-ste-cell[data-r="1"][data-c="0"]').click();
        // A mail does not calculate.
        expect(await page.locator(".k2b-ste-line").count()).toBe(0);
        await page.keyboard.type("Ink");
        await page.locator(".cm-line", { hasText: "After" }).click();
        await page.keyboard.press("End");
        await page.keyboard.type(" all");
        expect(await source()).toBe(before.replace("Paper", "Ink").replace("After", "After all"));
        await undo(before.replace("Paper", "Ink"));
        await undo(before);
      } finally {
        await page.context().close();
      }
    }, 30_000);
  for (const [label, context] of [
    ["desktop", desktop],
    ["phone", phone],
    ["tablet dark", { viewport: { width: 768, height: 1024 } }],
  ] as const) {
    test(`first autosave keeps focus and expired sign-in returns to preserved text on ${label}`, async () => {
      const page = await (await browser.newContext(context)).newPage();
      try {
        await page.clock.install({ time: new Date("2026-10-11T10:00:00.000Z") });
        await page.goto(server.url.href);
        if (label === "tablet dark") await page.evaluate(() => document.documentElement.classList.replace("light", "dark"));
        await page.evaluate(() => window.mountComposer({ locale: "en", intent: "new", signatureTemplateId: null, seed: true }));
        const editor = page.getByRole("textbox", { name: "Message body", exact: true });
        await editor.fill("First autosave text");
        await page.evaluate(() => window.setComposerCaret(6));
        await page.clock.fastForward(800);
        await page.waitForURL(/Draft1/);
        await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>("button.mail-composer-signature")?.disabled);
        expect(
          await page.evaluate(() => {
            const { focused, caret } = window.composerEditorState();
            return { focused, caret };
          }),
        ).toEqual({ focused: true, caret: 6 });
        await page.evaluate(() => window.expireComposerSession());
        await editor.fill("Preserved after sign-in expires");
        await page.clock.fastForward(800);
        const signIn = page.getByRole("button", { name: "Sign in again", exact: true });
        await signIn.waitFor();
        expect(await page.evaluate(() => window.composerEditorState().source)).toBe("Preserved after sign-in expires");
        const returnUrl = page.url();
        await Promise.all([page.waitForEvent("load"), signIn.click()]);
        expect(page.url()).toBe(returnUrl);
        // The route has returned from authentication: the new editor holds a lease and restores its local journal.
        await page.evaluate(() => window.mountComposer({ locale: "en", intent: "new", signatureTemplateId: null }));
        await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>("button.mail-composer-signature")?.disabled);
        await page.getByRole("tab", { name: "Write", exact: true }).click();
        await page.getByRole("textbox", { name: "Message body", exact: true }).waitFor();
        expect(await page.evaluate(() => window.composerEditorState().source)).toBe("Preserved after sign-in expires");
      } finally {
        await page.context().close();
      }
    });
  }
  test("sign-in before first autosave restores seed text on reload", async () => {
    const page = await (await browser.newContext(desktop)).newPage();
    try {
      await page.clock.install({ time: new Date("2026-10-11T10:00:00.000Z") });
      await page.goto(server.url.href);
      await page.evaluate(() => window.mountComposer({ locale: "en", intent: "new", signatureTemplateId: null, seed: true }));
      await page.evaluate(() => window.expireComposerSession());
      await page.getByRole("textbox", { name: "Message body", exact: true }).fill("Preserved before first save");
      await page.clock.fastForward(800);
      const signIn = page.getByRole("button", { name: "Sign in again", exact: true });
      await signIn.waitFor();
      await Promise.all([page.waitForEvent("load"), signIn.click()]);
      await page.evaluate(() => window.mountComposer({ locale: "en", intent: "new", signatureTemplateId: null, seed: true }));
      await page.getByRole("textbox", { name: "Message body", exact: true }).waitFor();
      expect(await page.evaluate(() => window.composerEditorState().source)).toBe("Preserved before first save");
      await page.clock.fastForward(800);
      await page.waitForURL(/Draft1/);
      await page.getByRole("textbox", { name: "Message body", exact: true }).waitFor();
      expect(await page.evaluate(() => window.composerEditorState().source)).toBe("Preserved before first save");
    } finally {
      await page.context().close();
    }
  });
});

describe("Mail composer preview", () => {
  for (const [label, context] of [
    ["desktop", desktop],
    ["phone", phone],
  ] as const) {
    for (const theme of ["light", "dark"] as const) {
      test(`lists removed HTML below the message without moving it on ${label} in ${theme} mode`, async () => {
        const locale = theme === "dark" ? "de" : "en";
        const page = await load({ context, theme, locale });
        try {
          await page.waitForSelector('iframe[sandbox=""]');
          const frame = await box(page, 'iframe[sandbox=""]');
          const start = await messageStart(page);

          await page.evaluate((list) => window.setFormattingWarnings(list), warnings);
          const title =
            locale === "de"
              ? "Ein Teil der Formatierung dieser Nachricht wird in der E-Mail weggelassen."
              : "Email leaves out some formatting of this message.";
          const hint = page.locator(".k2b-inline-guidance", { hasText: title });
          await hint.waitFor();

          // The message keeps its place; the hint takes room below it and stays on screen.
          expect(await messageStart(page)).toEqual(start);
          const shown = await box(page, 'iframe[sandbox=""]');
          expect({ x: shown.x, y: shown.y, width: shown.width }).toEqual({ x: frame.x, y: frame.y, width: frame.width });
          const hintBox = await box(page, ".k2b-inline-guidance");
          expect(hintBox.y).toBeGreaterThanOrEqual(shown.y + shown.height - 0.5);
          expect(hintBox.y + hintBox.height).toBeLessThanOrEqual((context.viewport?.height ?? 0) + 0.5);
          expect(hintBox.x + hintBox.width).toBeLessThanOrEqual((context.viewport?.width ?? 0) + 0.5);
          expect(await hint.locator("li").count()).toBe(3);

          // A long list scrolls inside a bounded hint instead of pushing the message away.
          await page.evaluate((list) => window.setFormattingWarnings(list), manyWarnings);
          await page.waitForFunction(() => document.querySelectorAll(".k2b-inline-guidance li").length === 20);
          const bounded = await box(page, ".k2b-inline-guidance");
          expect(bounded.height).toBeLessThanOrEqual(112.5);
          expect(await page.locator(".k2b-inline-guidance").evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
          expect((await box(page, 'iframe[sandbox=""]')).y).toBe(frame.y);
          expect(await messageStart(page)).toEqual(start);

          await page.evaluate(() => window.setFormattingWarnings([]));
          await hint.waitFor({ state: "detached" });
          expect(await box(page, 'iframe[sandbox=""]')).toEqual(frame);
          expect(page.errors).toEqual([]);
        } finally {
          await page.context().close();
        }
      }, 30_000);
    }
  }
});

describe("Mail composer layout", () => {
  test("puts the formatting toolbar right under the subject and the pane tabs, aligned with the preview", async () => {
    const page = await (await browser.newContext(desktop)).newPage();
    const errors = pageErrors(page);
    try {
      await page.goto(server.url.href);
      await page.evaluate(() => window.mountComposer({ locale: "de", intent: "new", signatureTemplateId: null, seed: true, split: true }));
      const toolbar = page.getByRole("toolbar", { name: "Formatierung", exact: true });
      await toolbar.waitFor();
      await page.evaluate(() => document.fonts.ready);
      const subject = await page.getByRole("textbox", { name: "Betreff", exact: true }).boundingBox();
      const write = await page.getByRole("tab", { name: "Verfassen", exact: true }).boundingBox();
      const preview = await page.getByRole("tab", { name: "Vorschau", exact: true }).boundingBox();
      const bold = await toolbar.getByRole("button", { name: "Fett", exact: true }).boundingBox();
      if (!subject || !write || !preview || !bold) throw new Error("The composer layout is not visible");
      // No empty status row or doubled padding: subject → pane tabs → toolbar with the normal small gaps only.
      expect(write.y - (subject.y + subject.height)).toBeLessThanOrEqual(20);
      expect(bold.y - (write.y + write.height)).toBeLessThanOrEqual(20);
      expect(bold.y - (subject.y + subject.height)).toBeLessThanOrEqual(64);
      // Both panes start on the same line.
      expect(Math.abs(preview.y - write.y)).toBeLessThanOrEqual(1);
      expect(await page.locator(".k2b-ste-status").count()).toBe(0);
      expect(await page.locator(".k2b-ste-views").count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await page.context().close();
    }
  }, 30_000);
});

describe("Mail composer with a long message", () => {
  // A reply quotes the whole earlier message, so the draft is far longer than the Write pane.
  const longMessage = [
    "Thanks, see my answer below.",
    ...Array.from({ length: 60 }, (_, index) => `> Quoted line ${index + 1} of the earlier message.`),
    "Last line of the reply.",
  ].join("\n\n");
  for (const [label, context] of [
    ["desktop", desktop],
    ["phone", phone],
  ] as const) {
    test(`scrolls the message by wheel and keeps the caret visible below the toolbar on ${label}`, async () => {
      const page = await (await browser.newContext(context)).newPage();
      const errors = pageErrors(page);
      try {
        await page.goto(server.url.href);
        await page.evaluate(() => window.mountComposer({ locale: "en", intent: "reply_all", signatureTemplateId: null, seed: true }));
        const editor = page.getByRole("textbox", { name: "Message body", exact: true });
        await editor.fill(longMessage);
        await settled(page);
        const scroller = page.locator(".k2b-text-editor").locator("xpath=..");
        const geometry = () =>
          page.evaluate(() => {
            const scroller = document.querySelector(".k2b-text-editor")!.parentElement!;
            const view = scroller.getBoundingClientRect();
            const toolbar = document.querySelector(".k2b-ste-toolbar")!.getBoundingClientRect();
            const caret = document.querySelector(".cm-cursor")?.getBoundingClientRect();
            return {
              scrollTop: scroller.scrollTop,
              overflow: scroller.scrollHeight - scroller.clientHeight,
              view: { top: view.top, bottom: view.bottom },
              toolbar: { top: toolbar.top, bottom: toolbar.bottom },
              caret: caret ? { top: caret.top, bottom: caret.bottom } : null,
            };
          });
        const end = await geometry();
        expect(end.overflow).toBeGreaterThan(500);
        // The caret at the end of the text is on screen inside the Write pane, not under the toolbar or past the pane.
        expect(end.caret).not.toBeNull();
        expect(end.caret!.bottom).toBeLessThanOrEqual(Math.min(end.view.bottom, label === "phone" ? end.toolbar.top : end.view.bottom) + 1);
        if (label === "desktop") expect(end.caret!.top).toBeGreaterThanOrEqual(end.toolbar.bottom - 1);

        // The Write pane itself scrolls: a wheel (desktop) or a finger (phone) moves the message back up.
        // Mobile WebKit has no wheel, so the phone case checks that the pane accepts user scrolling and scrolls it.
        if (label === "desktop") {
          const box = await scroller.boundingBox();
          if (!box) throw new Error("The Write pane is not visible");
          await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
          await page.mouse.wheel(0, -600);
        } else {
          await settled(page);
          expect(await scroller.evaluate((element) => getComputedStyle(element).overflowY)).toMatch(/^(auto|scroll)$/);
          await scroller.evaluate((element) => element.scrollBy({ top: -600 }));
        }
        await page.waitForFunction(
          (before) => document.querySelector(".k2b-text-editor")!.parentElement!.scrollTop < before,
          end.scrollTop,
        );
        const wheeled = await geometry();
        expect(wheeled.scrollTop).toBeLessThan(end.scrollTop);
        if (label === "desktop") {
          // The toolbar stays where it was, right under the pane tabs.
          expect(Math.abs(wheeled.toolbar.top - end.toolbar.top)).toBeLessThanOrEqual(1);
        }

        // The caret moved by keyboard to the start scrolls the first line into view, and back to the end.
        await page.keyboard.press("ControlOrMeta+Home");
        await page.waitForFunction(() => {
          const scroller = document.querySelector(".k2b-text-editor")!.parentElement!;
          const line = document.querySelector(".cm-line")?.getBoundingClientRect();
          return !!line && line.top >= scroller.getBoundingClientRect().top - 1 && scroller.scrollTop < 120;
        });
        await page.keyboard.press("ControlOrMeta+End");
        await page.waitForFunction(() => {
          const scroller = document.querySelector(".k2b-text-editor")!.parentElement!;
          return scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 120;
        });
        await settled(page);
        const back = await geometry();
        expect(back.caret).not.toBeNull();
        expect(back.caret!.bottom).toBeLessThanOrEqual(back.view.bottom + 1);
        if (label === "desktop") expect(back.caret!.top).toBeGreaterThanOrEqual(back.toolbar.bottom - 1);
        expect(errors).toEqual([]);
      } finally {
        await page.context().close();
      }
    }, 60_000);
  }
});

describe("Mail composer action bar", () => {
  for (const [device, context] of [
    ["desktop", { viewport: { width: 1366, height: 900 } }],
    // The narrowest width at which the neighbors show their labels.
    ["tablet", { viewport: { width: 640, height: 900 }, isMobile: true, hasTouch: true }],
    ["phone", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }],
  ] as const) {
    for (const locale of ["en", "de"] as const) {
      test(`keeps the signature choice in one action row on ${device} in ${locale}`, async () => {
        const page = await loadComposer(context, locale);
        try {
          const prefix = locale === "de" ? "Signatur" : "Signature";
          const trigger = page.getByRole("button", { name: `${prefix}: Personal signature`, exact: true });
          expect(await trigger.count()).toBe(1);
          const footer = page.locator("footer");
          const measure = () =>
            footer.evaluate((element) => ({
              width: element.clientWidth,
              scrollWidth: element.scrollWidth,
              height: element.getBoundingClientRect().height,
              children: Array.from(element.children)
                .filter((child) => child.getBoundingClientRect().width > 0 && child.getBoundingClientRect().height > 0)
                .map((child) => {
                  const rect = child.getBoundingClientRect();
                  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
                }),
            }));
          const before = await measure();
          // One row: controls of different heights share a vertical center.
          const centers = before.children.map((child) => child.y + child.height / 2);
          expect(Math.max(...centers) - Math.min(...centers)).toBeLessThanOrEqual(1);
          expect(before.height).toBeLessThan(64);
          expect(before.scrollWidth).toBeLessThanOrEqual(before.width);
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
          const ai = footer.getByRole("button", { name: locale === "de" ? "Formulieren mit KI" : "Write with AI", exact: true });
          const options = footer.getByRole("button", { name: locale === "de" ? "Nachrichtenoptionen" : "Message options", exact: true });
          const aiBox = await ai.boundingBox();
          const signatureBox = await box(page, "button.mail-composer-signature");
          const optionsBox = await options.boundingBox();
          expect(aiBox!.x).toBeLessThan(signatureBox.x);
          expect(signatureBox.x).toBeLessThan(optionsBox!.x);
          expect(await trigger.locator(".k2b-button__label > span").isVisible()).toBe(device === "desktop");
          expect(await trigger.locator(".k2b-button__label > span").textContent()).toBe("Personal signature");
          expect(await trigger.locator(".ti-chevron-down").isVisible()).toBe(device === "desktop");
          if (device !== "desktop") expect(signatureBox.width).toBeLessThanOrEqual(44);
          expect(await page.locator(".mail-composer-signature").count()).toBe(1);
          expect(await footer.locator(".mail-composer-signature").count()).toBe(1);
          const editor = await box(page, ".k2b-panes");
          const footerBox = await box(page, "footer");
          expect(editor.y + editor.height).toBeLessThanOrEqual(footerBox.y + 0.5);

          await trigger.focus();
          await page.keyboard.press("Enter");
          const items = page.getByRole("menuitemradio");
          await items.first().waitFor({ state: "visible" });
          expect(await items.count()).toBe(4);
          for (const item of await items.all()) {
            expect(await item.isVisible()).toBe(true);
            const rect = await item.boundingBox();
            expect(rect!.x).toBeGreaterThanOrEqual(0);
            expect(rect!.y).toBeGreaterThanOrEqual(0);
            expect(rect!.x + rect!.width).toBeLessThanOrEqual(context.viewport.width + 0.5);
            expect(rect!.y + rect!.height).toBeLessThanOrEqual(context.viewport.height + 0.5);
            expect(await item.getAttribute("aria-checked")).toBe(String((await item.textContent())?.includes("Personal signature")));
          }
          const menu = await box(page, '[role="menu"]:visible');
          expect(menu.y + menu.height).toBeLessThanOrEqual(signatureBox.y);
          await page.keyboard.press("Home");
          const none = page.getByRole("menuitemradio", { name: locale === "de" ? "Keine Signatur" : "No signature", exact: true });
          expect(await none.evaluate((element) => document.activeElement === element)).toBe(true);
          await page.keyboard.press("Enter");
          const cleared = page.getByRole("button", { name: `${prefix}: ${locale === "de" ? "Keine" : "None"}`, exact: true });
          await cleared.waitFor({ state: "visible" });
          expect(await cleared.evaluate((element) => document.activeElement === element)).toBe(true);
          if (device !== "desktop") {
            const after = await measure();
            expect(after.children.map((child) => child.x)).toEqual(before.children.map((child) => child.x));
            expect((await box(page, "button.mail-composer-signature")).width).toBe(signatureBox.width);
          }
          expect(page.errors).toEqual([]);
        } finally {
          await page.context().close();
        }
      }, 30_000);
    }
  }
});

describe("Mail composer preview with the mailbox logo", () => {
  /** The server's preview HTML for a signature with the mailbox logo, from Mail's own renderer. */
  const previewWithLogo = (logo: { dataUrl: string; byteLength: number }, src = logo.dataUrl) => {
    const rendered = renderComposeContent({
      body: "First paragraph of the message.",
      format: "markdown",
      customCss: "",
      renderLiquid: true,
      signature: "Kind regards\n\n{{ mailbox.logo }}\n\nExample Team",
      context: {
        actor: { display_name: "Ada Lovelace", email: "ada@example.test" },
        mailbox: { name: "Example Team", description: "" },
        sender: { display_name: "Example Team", email: "team@example.test", reply_to: "" },
        message: { subject: "Offer", to: ["reader@example.test"], cc: [] },
      },
      logo: { src, altText: "Example Team", displayWidth: 200, pixelWidth: 600, pixelHeight: 200, byteLength: logo.byteLength },
    });
    if (!rendered.ok || !rendered.data.html) throw new Error("The preview did not render");
    return rendered.data.html;
  };
  const drawLogo = (page: Page) =>
    page.evaluate(async () => {
      const canvas = new OffscreenCanvas(600, 200);
      const context = canvas.getContext("2d")!;
      context.fillStyle = "#0f766e";
      context.beginPath();
      context.arc(100, 100, 72, 0, Math.PI * 2);
      context.fill();
      const blob = await canvas.convertToBlob({ type: "image/png" });
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let binary = "";
      for (const byte of bytes) binary += String.fromCharCode(byte);
      return { dataUrl: `data:image/png;base64,${btoa(binary)}`, byteLength: bytes.byteLength };
    });
  const preview = (page: Page) => page.frameLocator('iframe[sandbox=""]');
  const logoBox = async (page: Page) => {
    const rect = await preview(page).locator('img[alt="Example Team"]').boundingBox();
    if (!rect) throw new Error("The previewed logo is not visible");
    return rect;
  };
  const closingBox = async (page: Page) => {
    const rect = await preview(page).getByText("Example Team", { exact: true }).last().boundingBox();
    if (!rect) throw new Error("The text below the logo is not visible");
    return rect;
  };

  for (const [label, context] of [
    ["desktop", desktop],
    ["phone", phone],
  ] as const) {
    test(`shows the logo from a data URL in the box the server reserves on ${label}`, async () => {
      const page = await load({ context, theme: "dark", locale: "en" });
      try {
        await page.waitForSelector('iframe[sandbox=""]');
        const logo = await drawLogo(page);

        // An image whose size is not known yet takes the box the server's width and height attributes reserve. An image
        // without a size of its own stands in for one still loading: the preview allows only data: URLs, which load at
        // once, and a broken image ignores the attributes in WebKit.
        const sizeless = "data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%2F%3E";
        await page.evaluate((html) => window.setPreviewHtml(html), previewWithLogo(logo, sizeless));
        await preview(page).locator('img[alt="Example Team"]').waitFor();
        const pending = await logoBox(page);
        const pendingClosing = await closingBox(page);

        await page.evaluate((html) => window.setPreviewHtml(html), previewWithLogo(logo));
        const image = preview(page).locator('img[alt="Example Team"]');
        await image.evaluate((element: HTMLImageElement) => element.decode());
        expect(await image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBe(600);
        expect(await image.getAttribute("src")).toBe(logo.dataUrl);
        expect(await image.getAttribute("width")).toBe("200");
        expect(await image.getAttribute("height")).toBe("67");
        const sources = await preview(page)
          .locator("img")
          .evaluateAll((images) => images.map((element) => element.getAttribute("src") ?? ""));
        expect(sources.every((source) => source.startsWith("data:image/"))).toBe(true);

        const loaded = await logoBox(page);
        expect(loaded.width).toBe(200);
        // The attribute height is rounded; the loaded image keeps its exact 3:1 ratio.
        expect(Math.abs(loaded.height - pending.height)).toBeLessThan(0.5);
        expect(Math.abs((await closingBox(page)).y - pendingClosing.y)).toBeLessThan(0.5);
        // The preview is the recipient's white paper, also in dark mode.
        expect(await page.locator('iframe[sandbox=""]').evaluate((frame) => getComputedStyle(frame).backgroundColor)).toBe(
          "rgb(255, 255, 255)",
        );
        expect(page.errors).toEqual([]);
      } finally {
        await page.context().close();
      }
    }, 30_000);
  }
});

describe("Mail composer preview with extra blank lines", () => {
  const previewWithBlankLines = () => {
    const rendered = renderComposeContent({
      body: "Hello Grace,\n\nthe garden plan is ready.\n\n\nWe meet on Friday.\n\n\n\nSee you soon,\nAda",
      format: "markdown",
      customCss: "",
      renderLiquid: false,
      context: {
        actor: { display_name: "Ada Lovelace", email: "ada@example.test" },
        mailbox: { name: "Example Team", description: "" },
        sender: { display_name: "Example Team", email: "team@example.test", reply_to: "" },
        message: { subject: "Garden", to: ["grace@example.test"], cc: [] },
      },
    });
    if (!rendered.ok || !rendered.data.html) throw new Error("The preview did not render");
    return rendered.data.html;
  };

  for (const [label, context] of [
    ["desktop", desktop],
    ["phone", phone],
  ] as const) {
    test(`adds one text line of space for each extra blank line on ${label}`, async () => {
      const page = await load({ context, theme: "light", locale: "en" });
      try {
        await page.waitForSelector('iframe[sandbox=""]');
        await page.evaluate((html) => window.setPreviewHtml(html), previewWithBlankLines());
        const frame = page.frameLocator('iframe[sandbox=""]');
        await frame.getByText("We meet on Friday.").waitFor();
        const paragraphs = await frame.locator("p:not(.mail-blank-line)").evaluateAll((elements) =>
          elements.map((element) => {
            const rect = element.getBoundingClientRect();
            return { top: rect.top, bottom: rect.bottom };
          }),
        );
        const spacers = await frame
          .locator("p.mail-blank-line")
          .evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect().height));
        expect(paragraphs).toHaveLength(4);
        expect(spacers).toHaveLength(3);
        const line = paragraphs[0]!.bottom - paragraphs[0]!.top;
        // Each empty line is as tall as one line of text and adds no paragraph margin of its own.
        for (const height of spacers) expect(Math.abs(height - line)).toBeLessThan(0.5);
        const gap = (index: number) => paragraphs[index + 1]!.top - paragraphs[index]!.bottom;
        expect(Math.abs(gap(1) - gap(0) - line)).toBeLessThan(0.5);
        expect(Math.abs(gap(2) - gap(0) - 2 * line)).toBeLessThan(0.5);
        expect(page.errors).toEqual([]);
      } finally {
        await page.context().close();
      }
    }, 30_000);
  }
});

describe("Mail composer preview with Markdown dividers", () => {
  const previewWithDividers = () => {
    const rendered = renderComposeContent({
      body: "Hello Grace,\n\nthe garden plan is ready.\n\n---\n\nWe meet on Friday.\nSee you soon\n---\nAda",
      format: "markdown",
      customCss: "",
      renderLiquid: false,
      context: {
        actor: { display_name: "Ada Lovelace", email: "ada@example.test" },
        mailbox: { name: "Example Team", description: "" },
        sender: { display_name: "Example Team", email: "team@example.test", reply_to: "" },
        message: { subject: "Garden", to: ["grace@example.test"], cc: [] },
      },
    });
    if (!rendered.ok || !rendered.data.html) throw new Error("The divider message did not render");
    return rendered.data.html;
  };
  for (const [label, context] of [
    ["desktop", desktop],
    ["phone", phone],
  ] as const) {
    test(`shows two full-width 1px dividers with paragraph spacing on ${label}`, async () => {
      const page = await load({ context, theme: "light", locale: "en" });
      try {
        await page.waitForSelector('iframe[sandbox=""]');
        await page.evaluate((html) => window.setPreviewHtml(html), previewWithDividers());
        const frame = page.frameLocator('iframe[sandbox=""]');
        await frame.getByText("Ada", { exact: true }).waitFor();
        const dividers = await frame.locator("hr").evaluateAll((elements) =>
          elements.map((element) => {
            const rect = element.getBoundingClientRect();
            const before = element.previousElementSibling;
            const after = element.nextElementSibling;
            if (before?.tagName !== "P" || after?.tagName !== "P") throw new Error("Divider needs neighboring paragraphs");
            const previous = before.getBoundingClientRect();
            const next = after.getBoundingClientRect();
            return {
              height: rect.height,
              width: rect.width,
              paragraphWidth: previous.width,
              nextWidth: next.width,
              above: rect.top - previous.bottom,
              below: next.top - rect.bottom,
            };
          }),
        );
        expect(dividers).toHaveLength(2);
        for (const divider of dividers) {
          expect(divider.height).toBeGreaterThanOrEqual(0.5);
          expect(divider.height).toBeLessThanOrEqual(1.5);
          expect(Math.abs(divider.width - divider.paragraphWidth)).toBeLessThanOrEqual(1);
          expect(Math.abs(divider.width - divider.nextWidth)).toBeLessThanOrEqual(1);
          expect(divider.above).toBeGreaterThanOrEqual(8);
          expect(divider.below).toBeGreaterThanOrEqual(8);
        }
        expect(page.errors).toEqual([]);
      } finally {
        await page.context().close();
      }
    }, 30_000);
  }
});

const tableMarkdown = [
  "| Nr. | Artikel | Menge |",
  "| --- | --- | --- |",
  `| 100 | ${"https://example.test/".padEnd(120, "x")} | 2 |`,
  `| 110 | \`${"item".repeat(30)}\` | 3 |`,
  "",
  "See [the catalog](https://example.test/catalog).",
].join("\n");

describe("Mail composer preview with a table", () => {
  const previewWithTable = () => {
    const rendered = renderComposeContent({
      body: tableMarkdown,
      format: "markdown",
      customCss: "",
      renderLiquid: false,
      context: {
        actor: { display_name: "Ada Lovelace", email: "ada@example.test" },
        mailbox: { name: "Example Team", description: "" },
        sender: { display_name: "Example Team", email: "team@example.test", reply_to: "" },
        message: { subject: "Catalog", to: ["grace@example.test"], cc: [] },
      },
    });
    if (!rendered.ok || !rendered.data.html) throw new Error("The table preview did not render");
    return rendered.data.html;
  };
  for (const [label, context] of [
    ["desktop", desktop],
    ["phone", phone],
  ] as const) {
    test(`keeps short tokens on one line and long links and code inside the preview on ${label}`, async () => {
      const page = await load({ context: { ...context, reducedMotion: "reduce" }, theme: "light", locale: "en" });
      try {
        await page.waitForSelector('iframe[sandbox=""]');
        await page.evaluate((html) => window.setPreviewHtml(html), previewWithTable());
        const frame = page.frameLocator('iframe[sandbox=""]');
        await frame.locator("table").waitFor();
        await frame.locator("html").evaluate((element) => element.ownerDocument.fonts.ready);
        await settled(page);
        const layout = await frame.locator("table").evaluate((table) => {
          const document = table.ownerDocument;
          const tokens = Array.from(table.querySelectorAll("th, td"))
            .filter((cell) => ["Nr.", "100", "110"].includes(cell.textContent?.trim() ?? ""))
            .map((cell) => {
              // Count the text's own line boxes: inline padding of the element adds rects of its own.
              const text = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT).nextNode();
              if (!text) throw new Error("Expected a cell text node");
              const range = document.createRange();
              range.selectNodeContents(text);
              return { text: text.textContent, lines: new Set(Array.from(range.getClientRects(), (rect) => Math.round(rect.top))).size };
            });
          return {
            clientWidth: document.documentElement.clientWidth,
            scrollWidth: document.documentElement.scrollWidth,
            right: table.getBoundingClientRect().right,
            tokens,
          };
        });
        expect(layout.tokens).toEqual(["Nr.", "100", "110"].map((text) => ({ text, lines: 1 })));
        expect(layout.scrollWidth).toBeLessThanOrEqual(layout.clientWidth);
        expect(layout.right).toBeLessThanOrEqual(layout.clientWidth + 0.5);
        expect(page.errors).toEqual([]);
      } finally {
        await page.context().close();
      }
    }, 30_000);
  }
});

describe("shared Mail text editor", () => {
  for (const [label, context] of [
    ["desktop", desktop],
    ["phone", phone],
  ] as const) {
    test(`loads one labeled standalone plain editor and reports its edits on ${label}`, async () => {
      const page = await (await browser.newContext(context)).newPage();
      const errors = pageErrors(page);
      try {
        await page.goto(server.url.href);
        await page.evaluate(() => window.mountComposerEditor({ locale: "en", body: "Plain body", format: "plain" }));
        const editor = page.getByRole("textbox", { name: "Message body", exact: true });
        await editor.waitFor();
        expect(await editor.count()).toBe(1);
        expect(await editor.getAttribute("contenteditable")).toBe("true");
        expect(await page.evaluate(() => window.editorSource())).toBe("Plain body");
        expect(await page.locator('.k2b-placeholder[data-state="loading"]').count()).toBe(0);
        expect(await page.getByRole("tablist").count()).toBe(0);
        await editor.fill("Edited plain body");
        expect(await page.evaluate(() => window.editorSource())).toBe("Edited plain body");
        expect(await page.evaluate(() => window.editorBody())).toBe("Edited plain body");
        expect(errors).toEqual([]);
      } finally {
        await page.context().close();
      }
    });

    test(`edits table cells, offers no Markdown view, and keeps the same text in the plain view on ${label}`, async () => {
      const page = await (await browser.newContext(context)).newPage();
      const initial = "Before\n\n| Item | Cost |\n| --- | ---: |\n| Paper | 4 |\n\nAfter";
      const errors = pageErrors(page);
      try {
        await page.goto(server.url.href);
        await page.evaluate((body) => window.mountComposerEditor({ locale: "en", body, editorActive: true }), initial);
        const cell = page.locator('.k2b-ste-cell[data-r="1"][data-c="0"]');
        await cell.click();
        await page.keyboard.type("Ink");
        const expected = initial.replace("Paper", "Ink");
        expect(await page.evaluate(() => window.editorBody())).toBe(expected);
        expect(await page.evaluate(() => window.editorSource())).toBe(expected);
        // The composer always edits formatted: no Formatted/Markdown switch.
        expect(await page.locator(".k2b-ste-views").count()).toBe(0);
        expect(await page.getByRole("radio").count()).toBe(0);
        expect(await page.locator(".k2b-text-editor").getAttribute("data-mode")).toBe("formatted");
        await page.evaluate(() => window.setEditorFormat("plain"));
        await page.waitForSelector('.k2b-text-editor[data-mode="plain"]');
        expect(await page.evaluate(() => window.editorSource())).toBe(expected);
        expect(await page.evaluate(() => window.editorBody())).toBe(expected);
        // innerText adds layout-dependent separators around empty CodeMirror lines.
        expect(await page.locator(".cm-content > .cm-line").allTextContents()).toEqual(expected.split("\n"));
        expect(await page.locator(".k2b-ste-table").count()).toBe(0);
        await page.evaluate(() => window.setEditorEditable(false));
        await page.waitForSelector('.cm-content[contenteditable="false"]');
        await page.evaluate(() => window.replaceEditorBody("Restored body"));
        expect(await page.locator(".cm-content").innerText()).toBe("Restored body");
        expect(errors).toEqual([]);
      } finally {
        await page.context().close();
      }
    });

    test(`opens a draft written in the former Markdown view formatted with identical text on ${label}`, async () => {
      const page = await (await browser.newContext(context)).newPage();
      // Drafts always stored Markdown; the removed switch only changed how the editor showed it.
      const draft = [
        "## Angebot",
        "",
        "Hallo **Jana**, hier ist *unser* Angebot mit [Link](https://example.test/angebot):",
        "",
        "- Visitenkarten",
        "- Versand",
        "",
        "| Position | Preis |",
        "| :--- | ---: |",
        "| Druck | 89,00 € |",
        "",
        "> Gilt bis Freitag.",
        "",
        "`Code` und ~~alt~~",
      ].join("\n");
      const errors = pageErrors(page);
      try {
        await page.goto(server.url.href);
        await page.evaluate((body) => window.mountComposerEditor({ locale: "de", body, editorActive: true }), draft);
        await page.locator(".k2b-ste-table").first().waitFor();
        expect(await page.locator(".k2b-text-editor").getAttribute("data-mode")).toBe("formatted");
        expect(await page.locator(".k2b-ste-views").count()).toBe(0);
        expect(await page.evaluate(() => window.editorSource())).toBe(draft);
        expect(await page.evaluate(() => window.editorBody())).toBe(draft);
        expect(errors).toEqual([]);
      } finally {
        await page.context().close();
      }
    });
  }
});
