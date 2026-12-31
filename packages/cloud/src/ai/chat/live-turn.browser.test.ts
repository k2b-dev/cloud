import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import tailwind from "bun-plugin-tailwind";
import type { Browser, Locator, Page } from "playwright";
import { hoverInPlace, launchBrowser, pageErrors } from "../../../../ui/test/browser";
import { chartToolResult } from "../gustav-views";
import type { AiWireEvent } from "../protocol";
import { capabilityResultView } from "../result-view";
import type { AiStoredMessage } from "../types";
import { actionFixtures } from "./action-question.fixtures";
import { truncatedAnswer } from "./stop-notice.test-fixture";

// Whether the live turn moves while it reconnects depends on real layout, fonts and themes, so this
// measures the real timeline in a browser.
const ui = resolve(import.meta.dir, "../../../../ui");

const buildHarness = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "live-turn.browser-harness.tsx")],
    target: "browser",
    // MapView's lazy worker uses import.meta; keep the shared chat harness a module.
    format: "esm",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-live-turn-test",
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
  if (!build.success) throw new AggregateError(build.logs, "Live turn harness build failed");
  return build.outputs[0]!.text();
};

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
/** While set, a file of the chat arrives only when the test lets it. */
let heldImage: PromiseWithResolvers<void> | undefined;
beforeAll(async () => {
  const [harness, styles] = await Promise.all([
    buildHarness(),
    Bun.build({ entrypoints: [resolve(import.meta.dir, "../../styles/global.css")], plugins: [tailwind] }),
  ]);
  if (!styles.success) throw new AggregateError(styles.logs, "Could not compile the global stylesheet.");
  const css = await styles.outputs[0]!.text();
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (request) => {
      const url = new URL(request.url);
      if (url.pathname === "/harness.js") return new Response(harness, { headers: { "content-type": "text/javascript" } });
      // A tall screenshot that arrives late, so a thumbnail that sized itself by its image would move the rows below it.
      if (url.pathname === "/files")
        return (heldImage?.promise ?? Promise.resolve()).then(
          () =>
            new Response(
              '<svg xmlns="http://www.w3.org/2000/svg" width="390" height="1200"><rect width="390" height="1200" fill="#e4e4e7"/><rect x="24" y="24" width="342" height="64" fill="#a1a1aa"/></svg>',
              { headers: { "content-type": "image/svg+xml" } },
            ),
        );
      // the font and the icons as Core serves them, for a test that shows its images
      if (/^\/ui\/[\w-]+(\/[\w-]+)*\.(css|woff2)$/.test(url.pathname))
        return new Response(Bun.file(resolve(ui, "dist", url.pathname.slice(4))));
      if (url.pathname !== "/") return new Response(null, { status: 404 });
      const lang = url.searchParams.get("lang") ?? "en";
      const theme = url.searchParams.get("theme") ?? "light";
      return new Response(
        `<!doctype html><html lang="${lang}" class="${theme}"><head><meta name="viewport" content="width=device-width, initial-scale=1">` +
          `<style>${css}</style></head><body class="k2b-ui" style="margin: 0"><script type="module" src="/harness.js"></script></body></html>`,
        { headers: { "content-type": "text/html; charset=utf-8" } },
      );
    },
  });
  browser = await launchBrowser();
}, 60_000);
afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});

const base = { v: 1 as const, conversationId: "chat", turnId: "turn", attempt: 1 };
const testNow = Date.parse("2026-10-07T10:00:00Z");
/**
 * Pins only the page's Date to one instant, as Playwright's setFixedTime did, without its fake timers, animation frames,
 * and performance clock (the pattern of pinPageClock in apps/cloud/services/chat, held still). Pass it to page.addInitScript.
 */
const pinPageDate = (at: number) => {
  const RealDate = Date;
  class PinnedDate extends RealDate {
    constructor(...args: ConstructorParameters<DateConstructor> | []) {
      if (args.length === 0) super(at);
      else super(...(args as ConstructorParameters<DateConstructor>));
    }
    static override now() {
      return at;
    }
  }
  globalThis.Date = PinnedDate as DateConstructor;
};

test("silent truncation survives history reload and offers continuation at desktop and phone widths", async () => {
  mkdirSync("/tmp/ai-max-tokens-shots", { recursive: true });
  for (const width of [1440, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    const page = await context.newPage();
    const loadHistory = async () => {
      await page.waitForFunction(() => typeof (window as unknown as { emit?: unknown }).emit === "function");
      await emit(page, { ...base, seq: 1, type: "turn_started", modelId: "fictional-model", providerModel: "fictional-model", blocks: [] });
      await emit(page, { ...base, seq: 2, type: "turn_finished", status: "completed", error: null, messages: [truncatedAnswer] });
    };
    try {
      await page.goto(`http://127.0.0.1:${server.port}/?lang=de&theme=light`);
      await loadHistory();
      await page.reload();
      await loadHistory();
      const notice = page.locator(".ai-turn__notice");
      expect(await notice.textContent()).toContain("Die Antwort wurde abgeschnitten");
      expect(await notice.textContent()).toContain("Das Nachdenken hat den größten Teil davon verbraucht.");
      expect(await notice.locator("button").count()).toBe(1);
      await page.screenshot({ path: `/tmp/ai-max-tokens-shots/truncated-answer-light-${width}.png`, fullPage: true });
      await page.getByRole("button", { name: "Weiterschreiben" }).click();
      expect(await page.evaluate(() => (window as unknown as { continued: string[] }).continued)).toEqual([
        "Mach an der Stelle weiter, an der du aufgehört hast.",
      ]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    } finally {
      await context.close();
    }
  }
}, 60_000);
const frames = (page: Page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
/**
 * Waits until no transition runs in a subtree. Reduced motion shortens every transition to 0.01 ms rather than removing
 * it, so a typography switch still runs as one, and WebKit can hold its start or a mixed value for more than two frames.
 */
const settled = (page: Page, selector: string) =>
  page.waitForFunction(
    (query) =>
      document
        .querySelector(query)!
        .getAnimations({ subtree: true })
        .filter((animation) => animation.timeline === document.timeline)
        .every((animation) => animation.playState !== "running"),
    selector,
  );
const emit = async (page: Page, event: AiWireEvent) => {
  await page.evaluate((value) => (window as unknown as { emit: (event: AiWireEvent) => void }).emit(value), event);
  await frames(page);
};

for (const width of [390, 1280]) {
  test(`only an open chat approval has the wash, including the remember choice (${width}px)`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 844 }, reducedMotion: "reduce" });
    try {
      const errors = pageErrors(page);
      await page.addInitScript(pinPageDate, testNow);
      await page.goto(`http://127.0.0.1:${server.port}/?lang=en`);
      await emit(page, { ...base, seq: 1, type: "turn_started", modelId: "m", providerModel: "m", blocks: [] });
      const block = actionFixtures("en").note!.block;
      await emit(page, { ...base, seq: 2, type: "block_set", block });
      const frame = page.locator("[data-chat-approval]");
      const background = () => frame.evaluate((node) => getComputedStyle(node).backgroundColor);
      await settled(page, "[data-chat-approval]");
      expect(await frame.locator("h3").innerText()).toBe("Week 42");
      expect(await background()).not.toBe("rgba(0, 0, 0, 0)");
      expect(await frame.evaluate((node) => getComputedStyle(node).borderWidth)).toBe("0px");
      expect((await layout(page)).overflowX).toBeLessThanOrEqual(0);
      await frame.getByRole("checkbox", { name: "Don't ask again in this chat" }).click();
      await frame.getByRole("button", { name: "Add it", exact: true }).click();
      await frames(page);
      expect(await page.evaluate(() => (window as unknown as { approvals: unknown[] }).approvals)).toEqual([
        { callId: block.callId, approved: true, remember: "chat" },
      ]);
      await settled(page, "[data-chat-approval]");
      expect(await background()).toBe("rgba(0, 0, 0, 0)");
      expect(await frame.evaluate((node) => node === document.activeElement)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);
}

test("a form stays on the chat's background, pairs its number fields on one level and stacks them where they would not fit", async () => {
  for (const width of [320, 390, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 844 }, reducedMotion: "reduce" });
    try {
      const errors = pageErrors(page);
      await page.addInitScript(pinPageDate, testNow);
      await page.goto(`http://127.0.0.1:${server.port}/?lang=en`);
      await emit(page, { ...base, seq: 1, type: "turn_started", modelId: "m", providerModel: "m", blocks: [] });
      await emit(page, {
        ...base,
        seq: 2,
        type: "block_set",
        block: {
          id: "costs",
          kind: "tool",
          name: "demo__query__costs",
          callId: "costs",
          status: "completed",
          args: {},
          result: { data: {} },
          form: { state: "open" },
          view: {
            version: 1,
            blocks: [
              {
                kind: "Form",
                id: "costs",
                title: "Work out the costs",
                submit: "Work out",
                then: { query: "demo.query.costs" },
                fields: [
                  { kind: "number", name: "guests", label: "Guests", hint: "1 to 80 people", value: 48 },
                  { kind: "number", name: "drinks", label: "Drinks per person", hint: "Without the buffet", value: 8 },
                  { kind: "number", name: "budget", label: "Budget", hint: "For everything", value: 2000 },
                ],
              },
            ],
          },
        },
      });
      const form = page.locator(".cloud-blocks__form");
      await form.waitFor();
      await settled(page, ".cloud-blocks__form");
      const seen = await form.evaluate((node) => ({
        inputs: [...node.querySelectorAll("input")].map((input) => {
          const box = input.closest(".k2b-number-input")!.getBoundingClientRect();
          return { left: Math.round(box.left), top: Math.round(box.top), right: Math.round(box.right) };
        }),
        button: Math.round(node.querySelector("button")!.getBoundingClientRect().right),
        align: getComputedStyle(node.querySelector("input")!).textAlign,
        font: getComputedStyle(node.querySelector("input")!).fontFamily === getComputedStyle(node).fontFamily,
        background: getComputedStyle(node).backgroundColor,
        width: Math.round(node.getBoundingClientRect().width),
      }));
      const [guests, drinks, budget] = seen.inputs;
      expect({ align: seen.align, font: seen.font, background: seen.background }).toEqual({
        align: "left",
        font: true,
        background: "rgba(0, 0, 0, 0)",
      });
      expect(budget!.left).toBe(guests!.left);
      expect(budget!.top).toBeGreaterThan(drinks!.top);
      expect(seen.button).toBe(budget!.right);
      expect(drinks!.right).toBe(budget!.right);
      if (width === 320) {
        expect(drinks!.left).toBe(guests!.left);
        expect(drinks!.top).toBeGreaterThan(guests!.top);
      } else {
        expect(drinks!.top).toBe(guests!.top);
        expect(drinks!.left).toBeGreaterThan(guests!.right);
      }
      if (width === 1280) {
        expect(budget!.right - budget!.left).toBe(620);
        expect(seen.width).toBeGreaterThan(620);
      }
      expect(await page.locator("[data-chat-approval]").count()).toBe(0);
      expect((await layout(page)).overflowX).toBeLessThanOrEqual(0);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }
}, 30_000);

/** With `CLOUD_FORM_SHOTS=<dir>` the test also saves its images. */
const formShots = process.env.CLOUD_FORM_SHOTS;

for (const { width, touch, timezoneId, day, moment } of [
  { width: 1440, touch: false, timezoneId: "Europe/Berlin", day: "2026-10-24", moment: "2026-10-24T07:30:00.000Z" },
  { width: 390, touch: true, timezoneId: "America/New_York", day: "2026-10-24", moment: "2026-10-24T13:30:00.000Z" },
])
  test(`a form's day and time are picked and typed in the reader's zone (${width}px, ${timezoneId})`, async () => {
    const context = await browser.newContext({
      viewport: { width, height: 844 },
      isMobile: touch,
      hasTouch: touch,
      reducedMotion: "reduce",
      timezoneId,
    });
    const page = await context.newPage();
    const shoot = async (name: string) => {
      if (formShots) await page.screenshot({ path: resolve(formShots, `chat-${name}-${width}.png`) });
    };
    try {
      const errors = pageErrors(page);
      await page.addInitScript(pinPageDate, testNow);
      await page.goto(`http://127.0.0.1:${server.port}/?lang=en`);
      await emit(page, { ...base, seq: 1, type: "turn_started", modelId: "m", providerModel: "m", blocks: [] });
      await emit(page, {
        ...base,
        seq: 2,
        type: "block_set",
        block: {
          id: "rent",
          kind: "tool",
          name: "bikes__query__rental",
          callId: "rent",
          status: "completed",
          args: {},
          result: { data: {} },
          form: { state: "open" },
          view: {
            version: 1,
            blocks: [
              {
                kind: "Form",
                id: "rent",
                title: "Rent a bike",
                submit: "Rent",
                then: { action: "bikes.action.rent" },
                fields: [
                  { kind: "text", name: "name", label: "Name", required: true, value: "Aria" },
                  { kind: "date", name: "day", label: "Rental day", required: true, min: "2026-10-08", max: "2026-10-31" },
                  { kind: "datetime", name: "pickup", label: "Pick-up", hint: "The shop opens at nine", min: "2026-10-08T07:00:00Z" },
                ],
              },
            ],
          },
        },
      });
      for (const sheet of ["onest", "tabler"]) await page.addStyleTag({ url: `/ui/${sheet}.css` });
      await page.evaluate(() => document.fonts.ready);
      const form = page.locator(".cloud-blocks__form");
      const date = form.getByRole("textbox", { name: "Rental day" });
      const pickup = form.getByRole("group", { name: "Pick-up" });
      await date.waitFor();
      await settled(page, ".cloud-blocks__form");
      await shoot("empty");
      // the date field looks like the text field above it: the same edges, height and letters, and its label too
      const look = await form.evaluate((node) => {
        /** The mark of a required field: its sign, look and distance to the end of the name. */
        const star = (label: Element) => {
          const mark = label.querySelector(".k2b-field__required, .k2-field-required")!;
          const name = document.createRange();
          name.selectNode(document.createTreeWalker(label, NodeFilter.SHOW_TEXT).nextNode()!);
          const { color, fontSize, fontWeight, display } = getComputedStyle(mark);
          return {
            sign: mark.textContent?.trim() || getComputedStyle(mark, "::before").content.replaceAll('"', ""),
            look: [color, fontSize, fontWeight, display === "none"],
            distance: Math.round(mark.getBoundingClientRect().left - name.getBoundingClientRect().right),
          };
        };
        const of = (name: string) => {
          const place = node.querySelector(`[data-field="${name}"]`)!;
          const input = place.querySelector("input")!;
          const frame = input.closest<HTMLElement>(".k2-input, .k2b-input-frame, .k2b-text-input") ?? input;
          const label = place.querySelector("label")!;
          const box = frame.getBoundingClientRect();
          return {
            left: Math.round(box.left),
            right: Math.round(box.right),
            height: Math.round(box.height),
            size: getComputedStyle(input).fontSize,
            family: getComputedStyle(input).fontFamily.split(",")[0],
            label: [getComputedStyle(label).fontSize, getComputedStyle(label).fontWeight, getComputedStyle(label).color],
            gap: Math.round(box.top - label.getBoundingClientRect().bottom),
            star: star(label),
          };
        };
        return { name: of("name"), day: of("day") };
      });
      expect(look.name.star.sign).toBe("*");
      // for a finger the shared date field is taller than the older text field
      expect(look.day).toEqual({ ...look.name, height: touch ? 44 : 36 });

      // sent empty, the required day says so and takes the focus
      const send = form.getByRole("button", { name: "Rent", exact: true });
      const press = (target: Locator) => (touch ? target.tap() : target.click());
      await press(send);
      await form.getByText("Fill in this field.").waitFor();
      expect(await date.evaluate((input) => input === document.activeElement)).toBe(true);
      expect(await date.getAttribute("aria-invalid")).toBe("true");

      // with the mouse or a finger: the calendar opens whole inside the window, and a day in it is the field's
      const calendar = page.locator(".k2-dpop");
      const openCalendar = form.locator('[data-field="day"]').getByRole("button", { name: "Open calendar" });
      await press(openCalendar);
      await calendar.waitFor();
      await settled(page, ".cloud-blocks__form");
      const box = (await calendar.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(844);
      await shoot("calendar");
      await press(calendar.locator('[data-value="2026-10-24"]'));
      await calendar.waitFor({ state: "detached" });
      expect(await date.inputValue()).toBe("10/24/2026");
      await form.getByText("Fill in this field.").waitFor({ state: "detached" });

      // from the keyboard: the calendar opens, moves, picks and gives the focus back; Escape closes only the calendar
      const pickupDay = pickup.getByRole("textbox", { name: "Day" });
      await pickupDay.focus();
      await page.keyboard.press("Alt+ArrowDown");
      await calendar.waitFor();
      await page.waitForFunction(() => document.activeElement?.closest(".k2-dpop"));
      await page.keyboard.press("Escape");
      await calendar.waitFor({ state: "detached" });
      expect(await page.getByRole("button", { name: "Discard" }).count()).toBe(0);
      await pickupDay.fill("10/24/2026");
      await page.keyboard.press("ControlOrMeta+Enter");
      // half a time is asked for, at the part that is missing
      await form.getByText("Enter a time too.").waitFor();
      const time = pickup.getByRole("textbox", { name: "Time" });
      expect(await time.evaluate((input) => input === document.activeElement)).toBe(true);
      expect(await page.evaluate(() => Reflect.get(window, "forms"))).toEqual([]);
      await time.fill("9:30");
      await date.fill("11/02/2026");
      await press(send);
      await form.getByText("Enter 10/31/2026 or earlier.").waitFor();
      expect(await date.inputValue()).toBe("11/02/2026");
      expect((await time.inputValue()).replace("\u202f", " ")).toBe("9:30 AM");
      await settled(page, ".cloud-blocks__form");
      await shoot("error");
      await date.fill("tomorrow");
      await date.press("Tab");
      expect(await date.inputValue()).toBe("10/08/2026");
      await date.fill("10/24/2026");
      await date.press("Tab");
      await settled(page, ".cloud-blocks__form");
      await shoot("filled");

      await press(send);
      await form.getByText("Your entry didn't go through. Try again.").waitFor();
      expect(await page.evaluate(() => Reflect.get(window, "forms"))).toEqual([{ name: "Aria", day, pickup: moment }]);
      // the answer keeps what was entered
      expect(await date.inputValue()).toBe("10/24/2026");
      expect(await pickupDay.inputValue()).toBe("10/24/2026");
      expect((await layout(page)).overflowX).toBeLessThanOrEqual(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

for (const { height, fields } of [
  { height: 700, fields: 8 },
  { height: 844, fields: 12 },
])
  test(`the first press on the button after a corrected date sends the form at the end of a scrolled chat (${height}px)`, async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height }, reducedMotion: "reduce", timezoneId: "Europe/Berlin" });
    const page = await context.newPage();
    try {
      const errors = pageErrors(page);
      await page.addInitScript(pinPageDate, testNow);
      await page.goto(`http://127.0.0.1:${server.port}/?lang=en`);
      await emit(page, { ...base, seq: 1, type: "turn_started", modelId: "m", providerModel: "m", blocks: [] });
      await emit(page, {
        ...base,
        seq: 2,
        type: "block_set",
        block: {
          id: "rent",
          kind: "tool",
          name: "bikes__query__rental",
          callId: "rent",
          status: "completed",
          args: {},
          result: { data: {} },
          form: { state: "open" },
          view: {
            version: 1,
            blocks: [
              {
                kind: "Form",
                id: "rent",
                title: "Rent a bike",
                submit: "Rent",
                then: { action: "bikes.action.rent" },
                fields: Array.from({ length: fields }, (_, index) => ({
                  kind: "date" as const,
                  name: `day${index}`,
                  label: `Day ${index + 1}`,
                  max: "2026-10-31",
                })),
              },
            ],
          },
        },
      });
      for (const sheet of ["onest", "tabler"]) await page.addStyleTag({ url: `/ui/${sheet}.css` });
      await page.evaluate(() => document.fonts.ready);
      const form = page.locator(".cloud-blocks__form");
      const send = form.getByRole("button", { name: "Rent", exact: true });
      const last = form.getByRole("textbox", { name: `Day ${fields}`, exact: true });
      const tooLate = form.getByText("Enter 10/31/2026 or earlier.");
      await last.fill("11/02/2026");
      await send.click();
      await tooLate.waitFor();
      await last.fill("10/24/2026");
      /** Where the button is and how far the chat is scrolled. */
      const place = () =>
        send.evaluate((button) => {
          let scroller: Element = button;
          while (
            scroller.parentElement &&
            !(scroller.scrollHeight > scroller.clientHeight + 1 && getComputedStyle(scroller).overflowY !== "visible")
          )
            scroller = scroller.parentElement;
          return {
            button: button.getBoundingClientRect().top,
            scrolled: scroller.scrollTop,
            end: scroller.scrollHeight - scroller.clientHeight,
          };
        });
      await send.evaluate((button) => {
        for (let node = button.parentElement; node; node = node.parentElement) node.scrollTop = node.scrollHeight;
      });
      await settled(page, ".cloud-blocks__form");
      const before = await place();
      expect(before.scrolled).toBeGreaterThan(0);
      expect(Math.abs(before.end - before.scrolled)).toBeLessThanOrEqual(1);
      const box = (await send.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + 4);
      expect(await tooLate.count()).toBe(1);
      // the press takes the date first, and its words go: a page that got shorter for a moment would scroll now
      await page.mouse.down();
      expect(await tooLate.count()).toBe(0);
      // settled: where the button is while it is pressed is the subject
      expect(await place()).toEqual(before);
      await page.mouse.up();
      await form.getByText("Your entry didn't go through. Try again.").waitFor();
      expect(await page.evaluate(() => Reflect.get(window, "forms"))).toHaveLength(1);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

test("a live agenda links the full row and only emphasizes the title and arrow", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
  try {
    const errors = pageErrors(page);
    await page.addInitScript(pinPageDate, testNow);
    await page.goto(`http://127.0.0.1:${server.port}/?lang=en`);
    await emit(page, { ...base, seq: 1, type: "turn_started", modelId: "m", providerModel: "m", blocks: [] });
    await emit(page, {
      ...base,
      seq: 2,
      type: "block_set",
      block: {
        id: "agenda",
        kind: "tool",
        name: "spaces__query__today",
        callId: "agenda",
        status: "completed",
        args: {},
        result: { data: [] },
        view: {
          version: 1,
          blocks: [
            {
              kind: "List",
              items: [
                { id: "a", title: "Meet", at: "09:00", href: "/open/spaces.item/~A12345" },
                { id: "b", title: "Lunch", at: "12:00" },
              ],
              row: { id: ["id"], title: ["title"], time: ["at"], href: ["href"] },
            },
            {
              kind: "Choice",
              id: "place",
              title: "Where?",
              mode: "one",
              options: [{ id: "c", title: "Courtyard" }],
              option: { id: ["id"], title: ["title"] },
              submit: "Choose",
            },
            {
              kind: "Table",
              title: "Guests",
              columns: [{ label: "Name", path: ["name"] }],
              rows: [{ name: "Aria" }],
            },
          ],
        },
      },
    });
    await page.getByText("Courtyard", { exact: true }).first().waitFor({ timeout: 5000 });
    await page.getByText("Aria", { exact: true }).first().waitFor({ state: "attached", timeout: 5000 });
    const row = page.locator(".cb-ev").first();
    const style = () =>
      row.evaluate((node) => ({
        background: getComputedStyle(node).backgroundColor,
        time: getComputedStyle(node.querySelector(".t")!).color,
        title: getComputedStyle(node.querySelector(".nm")!).textDecorationLine,
        arrow: getComputedStyle(node.querySelector("i")!).color,
      }));
    const before = await style();
    await row.hover({ position: { x: 4, y: 12 } });
    await settled(page, ".cb-ev");
    const after = await style();
    expect(after.background).toBe(before.background);
    expect(after.time).toBe(before.time);
    expect(after.title).toBe("underline");
    expect(after.arrow).not.toBe(before.arrow);
    expect(await row.locator("a:hover").getAttribute("href")).toBe("/open/spaces.item/~A12345");
    expect(await page.locator(".cb-ev").last().locator("a, .ti-chevron-right").count()).toBe(0);
    expect(await page.locator("[data-chat-approval]").count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

test("thinking details show only duration, including legacy model text, in both request languages", async () => {
  const raw = "INTERNAL_INSTRUCTION code_Open42 22222222-2222-4222-8222-222222222222 code_run({code: 'return 42'})";
  for (const locale of ["de", "en"])
    for (const width of [1440, 390])
      for (const theme of ["light", "dark"]) {
        const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
        try {
          const page = await context.newPage();
          await page.addInitScript(pinPageDate, testNow);
          await page.goto(`http://127.0.0.1:${server.port}/?lang=${locale}&theme=${theme}`);
          await emit(page, { ...base, seq: 1, type: "turn_started", modelId: "m", providerModel: "m", blocks: [] });
          await emit(page, { ...base, seq: 2, type: "block_set", block: { id: "thought", kind: "thinking", text: raw } });
          await page.locator(".ai-turn-work > summary").click();
          const thought = page.locator(".ai-turn-steps > .k2b-chat-activity").first();
          const label = locale === "de" ? "Denkt nach" : "Thinking";
          await thought.getByRole("button", { name: `Details: ${label}`, exact: true }).waitFor();
          const before = await thought.boundingBox();
          await hoverInPlace(thought.getByRole("button"));
          const card = page.locator(".k2b-hover-card:popover-open");
          await card.waitFor();
          expect(await card.locator("p").innerText()).toBe("1 s");
          expect(await thought.boundingBox()).toEqual(before);
          for (const forbidden of ["INTERNAL_INSTRUCTION", "code_Open42", "22222222-2222-4222-8222-222222222222", "code_run", "return 42"])
            expect(await page.locator("body").innerText()).not.toContain(forbidden);
          await page.keyboard.press("Escape");
          await card.waitFor({ state: "hidden" });
          await emit(page, { ...base, seq: 3, type: "block_set", block: tool(1, "completed") });
          expect(await thought.innerText()).toContain(locale === "de" ? "Nachgedacht" : "Thought it over");
          expect(await thought.getByRole("button").count()).toBe(0);
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        } finally {
          await context.close();
        }
      }
}, 60_000);
test("thinking details return keyboard focus to their work overview before disappearing", async () => {
  for (const locale of ["de", "en"])
    for (const ending of ["next-step", "turn-finished"])
      for (const keepInfoFocus of [true, false]) {
        const context = await browser.newContext({
          viewport: { width: locale === "de" ? 390 : 1440, height: 900 },
          reducedMotion: "reduce",
        });
        try {
          const page = await context.newPage();
          await page.addInitScript(pinPageDate, testNow);
          await page.goto(`http://127.0.0.1:${server.port}/?lang=${locale}&theme=${locale === "de" ? "dark" : "light"}`);
          const request = storedMessage(10, "turn", { role: "user", content: [{ type: "text", text: "Check the delivery notes" }] });
          await emit(page, { ...base, seq: 1, type: "turn_started", modelId: "m", providerModel: "m", blocks: [] });
          await emit(page, { ...base, seq: 2, type: "message_saved", message: request });
          await emit(page, { ...base, seq: 3, type: "block_set", block: { id: "thought", kind: "thinking", text: "" } });
          const summary = page.locator(".ai-turn-work > summary");
          await summary.click();
          const info = page.locator(".ai-turn-steps > .k2b-chat-activity").first().getByRole("button");
          await info.waitFor();
          await page.keyboard.press("Tab");
          expect(await info.evaluate((button) => document.activeElement === button && button.matches(":focus-visible"))).toBe(true);
          if (!keepInfoFocus)
            await page.evaluate(() => {
              const elsewhere = document.createElement("button");
              elsewhere.id = "other-task";
              elsewhere.textContent = "Another task";
              elsewhere.style.position = "fixed";
              elsewhere.style.bottom = "0";
              document.body.append(elsewhere);
              elsewhere.focus({ preventScroll: true });
            });
          await settled(page, ".ai-turn-work");
          const before = await summary.boundingBox();
          if (ending === "next-step") await emit(page, { ...base, seq: 4, type: "block_set", block: tool(1, "completed") });
          else
            await emit(page, {
              ...base,
              seq: 4,
              type: "turn_finished",
              status: "completed",
              error: null,
              messages: [
                request,
                storedMessage(11, "turn", { role: "assistant", content: [{ type: "thinking", thinking: "" }] }, { loopDoneReason: "stop" }),
              ],
            });
          expect(await info.count()).toBe(0);
          const focused = keepInfoFocus ? summary : page.locator("#other-task");
          expect(await focused.evaluate((node) => document.activeElement === node && node.matches(":focus-visible"))).toBe(true);
          if (keepInfoFocus) {
            const ring = await summary.evaluate((node) => {
              const style = getComputedStyle(node);
              return { style: style.outlineStyle, width: parseFloat(style.outlineWidth), color: style.outlineColor };
            });
            expect(ring.style).toBe("solid");
            expect(ring.width).toBeGreaterThan(0);
            expect(ring.color).not.toBe("rgba(0, 0, 0, 0)");
          }
          expect(await summary.boundingBox()).toEqual(before);
        } finally {
          await context.close();
        }
      }
}, 60_000);
const reconnect = async (page: Page, on: boolean) => {
  await page.evaluate((value) => (window as unknown as { reconnect: (on: boolean) => void }).reconnect(value), on);
  await frames(page);
};
const steer = async (page: Page, text: string) => {
  await page.evaluate((value) => (window as unknown as { steer: (text: string) => void }).steer(value), text);
  await frames(page);
};

/** Each activity row and paragraph with its box relative to the timeline content, so following the end does not count as movement. */
const layout = (page: Page) =>
  page.evaluate(() => {
    const content = document.querySelector(".k2b-chat-timeline__content")!.getBoundingClientRect();
    const viewport = document.querySelector(".k2b-chat-timeline__viewport")!;
    return {
      overflowX: viewport.scrollWidth - viewport.clientWidth,
      nodes: Array.from(document.querySelectorAll(".k2b-chat-activity, .k2b-chat-message__content p")).map((node) => {
        const box = node.getBoundingClientRect();
        return {
          text: node.textContent?.trim() ?? "",
          busy: node.getAttribute("data-busy") === "true",
          box: [box.left - content.left, box.top - content.top, box.width, box.height].map(Math.round),
        };
      }),
    };
  });

for (const view of [
  { name: "desktop", width: 1280, height: 800, touch: false },
  { name: "phone", width: 390, height: 844, touch: true },
] as const)
  for (const theme of ["light", "dark"] as const)
    test(`the work line says in place that the turn reconnects, and nothing moves (${view.name}, ${theme})`, async () => {
      const context = await browser.newContext({
        viewport: { width: view.width, height: view.height },
        isMobile: view.touch,
        hasTouch: view.touch,
        reducedMotion: "reduce",
      });
      try {
        const page = await context.newPage();
        // The work line shows a ticking clock; a fixed time keeps its text comparable between measurements.
        await page.addInitScript(pinPageDate, testNow);
        await page.goto(`http://127.0.0.1:${server.port}/?lang=${theme === "dark" ? "de" : "en"}&theme=${theme}`);
        const label = theme === "dark" ? "Verbindung wird wiederhergestellt" : "Reconnecting";
        await emit(page, { ...base, seq: 1, type: "turn_started", modelId: "m", providerModel: "m", blocks: [] });
        await emit(page, {
          ...base,
          seq: 2,
          type: "block_delta",
          blockId: "text-1",
          blockKind: "text",
          delta: "I am checking the quarterly numbers.",
        });
        await emit(page, {
          ...base,
          seq: 3,
          type: "block_set",
          block: {
            id: "tool-1",
            kind: "tool",
            callId: "call-1",
            name: "web_search",
            args: { query: "quarterly numbers" },
            status: "completed",
            result: { results: [] },
          },
        });
        const before = await layout(page);
        const boxes = (nodes: typeof before.nodes) => nodes.map(({ box }) => box);
        const expectCalmLine = (nodes: typeof before.nodes) => {
          expect(nodes[0]!.text.startsWith(label)).toBe(true);
          expect(nodes[0]!.busy).toBe(false);
          expect(nodes.filter(({ text }) => text.includes(label))).toHaveLength(1);
        };

        // A model call waits for its retry: the work line changes its label in place.
        await emit(page, { ...base, seq: 4, type: "provider_retry" });
        const retrying = await layout(page);
        expect(boxes(retrying.nodes)).toEqual(boxes(before.nodes));
        expectCalmLine(retrying.nodes);
        expect(retrying.overflowX).toBeLessThanOrEqual(0);

        // The newest text takes the status's place in the same element and nothing moves.
        await emit(page, { ...base, seq: 5, type: "block_delta", blockId: "text-2", blockKind: "text", delta: "Here is the summary." });
        const resumed = await layout(page);
        expect(boxes(resumed.nodes)).toEqual(boxes(before.nodes));
        expect(resumed.nodes.map(({ text }) => text).join(" ")).not.toContain(label);
        expect(resumed.nodes.at(-1)).toMatchObject({ text: "Here is the summary." });

        // The stream loses its connection and gets it back: the same line says so, and again nothing moves.
        await reconnect(page, true);
        const offline = await layout(page);
        expect(boxes(offline.nodes)).toEqual(boxes(resumed.nodes));
        expectCalmLine(offline.nodes);
        expect(offline.overflowX).toBeLessThanOrEqual(0);
        await reconnect(page, false);
        const online = await layout(page);
        expect(online.nodes).toEqual(resumed.nodes);
      } finally {
        await context.close();
      }
    }, 30_000);

for (const view of [
  { name: "desktop", width: 1280, height: 800, touch: false },
  { name: "phone", width: 390, height: 844, touch: true },
] as const)
  for (const theme of ["light", "dark"] as const)
    test(`a provider retry after a pending steer appends its row below the steer (${view.name}, ${theme})`, async () => {
      const context = await browser.newContext({
        viewport: { width: view.width, height: view.height },
        isMobile: view.touch,
        hasTouch: view.touch,
        reducedMotion: "reduce",
      });
      try {
        const page = await context.newPage();
        // The work line shows a ticking clock; a fixed time keeps its text comparable between measurements.
        await page.addInitScript(pinPageDate, testNow);
        await page.goto(`http://127.0.0.1:${server.port}/?lang=${theme === "dark" ? "de" : "en"}&theme=${theme}`);
        const label = theme === "dark" ? "Verbindung wird wiederhergestellt" : "Reconnecting";
        await emit(page, { ...base, seq: 1, type: "turn_started", modelId: "m", providerModel: "m", blocks: [] });
        await emit(page, {
          ...base,
          seq: 2,
          type: "block_delta",
          blockId: "text-1",
          blockKind: "text",
          delta: "I am checking the quarterly numbers.",
        });
        await steer(page, "Use the newer report instead.");
        const before = await layout(page);
        expect(before.nodes.at(-1)).toMatchObject({ text: "Use the newer report instead." });

        await emit(page, { ...base, seq: 3, type: "provider_retry" });
        const waiting = await layout(page);
        expect(waiting.nodes.slice(0, before.nodes.length)).toEqual(before.nodes);
        expect(waiting.nodes).toHaveLength(before.nodes.length + 1);
        const row = waiting.nodes.at(-1)!;
        expect(row).toMatchObject({ text: label, busy: false });
        expect(row.box[1]).toBeGreaterThanOrEqual(Math.max(...before.nodes.map(({ box }) => box[1]! + box[3]!)));
        expect(waiting.overflowX).toBeLessThanOrEqual(0);

        await emit(page, { ...base, seq: 4, type: "block_delta", blockId: "text-2", blockKind: "text", delta: "Here is the summary." });
        const resumed = await layout(page);
        expect(resumed.nodes.slice(0, before.nodes.length)).toEqual(before.nodes);
        expect(resumed.nodes.map(({ text }) => text)).not.toContain(label);
        expect(resumed.nodes.at(-1)).toMatchObject({ text: "Here is the summary." });
        expect(resumed.nodes.at(-1)!.box[1]).toBe(row.box[1]!);
      } finally {
        await context.close();
      }
    }, 30_000);

for (const view of [
  { name: "desktop", width: 1280, height: 800, touch: false },
  { name: "phone", width: 390, height: 844, touch: true },
] as const)
  for (const { theme, failureCode } of [
    { theme: "light", failureCode: "model_unavailable" },
    { theme: "dark", failureCode: "model_unavailable" },
    { theme: "light", failureCode: "tool_failed" },
    { theme: "dark", failureCode: "tool_failed" },
  ] as const)
    test(`a failed turn keeps its results in place and ends with its reason and Continue (${failureCode}, ${view.name}, ${theme})`, async () => {
      const context = await browser.newContext({
        viewport: { width: view.width, height: view.height },
        isMobile: view.touch,
        hasTouch: view.touch,
        reducedMotion: "reduce",
      });
      try {
        const page = await context.newPage();
        await page.addInitScript(pinPageDate, testNow);
        const de = theme === "dark";
        await page.goto(`http://127.0.0.1:${server.port}/?lang=${de ? "de" : "en"}&theme=${theme}`);
        const failedStep = failureCode === "tool_failed";
        const card = { title: "Revenue Q1–Q3", value: "1.2 M", caption: "Gross, without refunds" };
        const read = { id: "tool-read", kind: "tool" as const, callId: "read", name: "read_file", args: { path: "/orders.csv" } };
        const shown = { id: "tool-card", kind: "tool" as const, callId: "card", name: "card", args: card };
        const stored = (seq: number, message: AiStoredMessage["message"], patch: Partial<AiStoredMessage> = {}): AiStoredMessage => ({
          id: `m${seq}`,
          shortId: `m${seq}`,
          conversationId: "chat",
          seq,
          kind: "message",
          message,
          loopId: "turn",
          modelId: null,
          providerModel: null,
          usage: null,
          stopReason: null,
          loopAggregate: null,
          loopDoneReason: null,
          compactedAt: null,
          meta: null,
          createdAt: "2026-10-07T09:56:00.000Z",
          ...patch,
        });
        const request = stored(10, { role: "user", content: [{ type: "text", text: "Build the revenue report" }] });
        await emit(page, { ...base, seq: 1, type: "turn_started", modelId: "m", providerModel: "m", blocks: [] });
        // The person's message is in the chat before the turn ends, as the controller keeps it.
        await emit(page, { ...base, seq: 2, type: "message_saved", message: request });
        await emit(page, {
          ...base,
          seq: 3,
          type: "block_set",
          block: {
            ...read,
            status: failedStep ? "failed" : "completed",
            result: failedStep ? "Read failed" : "id,total",
            isError: failedStep,
          },
        });
        await emit(page, { ...base, seq: 4, type: "block_set", block: { ...shown, status: "completed", result: { displayed: true } } });
        await emit(page, {
          ...base,
          seq: 5,
          type: "block_delta",
          blockId: "text-1",
          blockKind: "text",
          delta: "Now I build the report.",
        });
        const box = (selector: string) =>
          page.evaluate((query) => {
            const content = document.querySelector(".k2b-chat-timeline__content")!.getBoundingClientRect();
            const node = document.querySelector(query);
            if (!node) return null;
            const rect = node.getBoundingClientRect();
            return [rect.left - content.left, rect.top - content.top, rect.width, rect.height].map(Math.round);
          }, selector);
        const workBefore = await box(".ai-turn-work");
        const resultBefore = await box(".ai-turn > :nth-child(2)");
        await emit(page, {
          ...base,
          seq: 6,
          type: "turn_finished",
          status: "failed",
          error: failedStep ? "A step failed, and the model stopped without an answer." : "The model service did not answer.",
          messages: [
            request,
            stored(11, {
              role: "assistant",
              content: [
                ...(failedStep ? [{ type: "text" as const, text: "Now I build the report." }] : []),
                { type: "tool_call", id: "read", name: "read_file", args: read.args },
                { type: "tool_call", id: "card", name: "card", args: card },
              ],
            }),
            stored(12, {
              role: "tool_result",
              callId: "read",
              name: "read_file",
              result: failedStep ? "Read failed" : "id,total",
              isError: failedStep,
            }),
            stored(13, { role: "tool_result", callId: "card", name: "card", result: { displayed: true }, isError: false }),
            stored(
              14,
              { role: "assistant", content: failedStep ? [] : [{ type: "text", text: "Now I build the report." }] },
              { loopDoneReason: "error", meta: { turnError: { code: failureCode } }, createdAt: "2026-10-07T10:00:00.000Z" },
            ),
          ],
        });
        // The work line and the result stay where they were; the notice ends the turn. A text written before a step folds
        // away; the text Gustav had begun after its last step stays where it stood.
        expect(await box(".ai-turn-work")).toEqual(workBefore);
        expect(await box(".ai-turn > :nth-child(2)")).toEqual(resultBefore);
        const notice = await box(".ai-turn__notice");
        expect(notice).not.toBeNull();
        expect(notice![1]!).toBeGreaterThanOrEqual(resultBefore![1]! + resultBefore![3]!);
        expect(notice![0]! + notice![2]!).toBeLessThanOrEqual(Math.ceil(view.width));
        const text = await page.locator(".ai-turn__notice").innerText();
        expect(await page.locator(".ai-turn__notice .k2b-notice-card__title").innerText()).toBe(
          de ? "Die Antwort wurde abgebrochen." : "The answer was interrupted.",
        );
        expect(text).toContain(
          failedStep
            ? de
              ? "Ein Schritt ist fehlgeschlagen, und das Modell hat danach nicht geantwortet."
              : "A step failed, and the model stopped without an answer."
            : de
              ? "Der KI-Dienst hat nicht geantwortet."
              : "The model service did not answer.",
        );
        expect(
          await page.evaluate(() => document.querySelector(".ai-turn")?.lastElementChild === document.querySelector(".ai-turn__notice")),
        ).toBe(true);
        expect(await page.getByRole("button", { name: de ? "Weiterarbeiten" : "Continue", exact: true }).isVisible()).toBe(true);
        // The line says what the turn did; its steps and how long it worked stand right in their own columns. A turn whose
        // only read failed did nothing to name, so its sentence says only that it worked, and the step that failed is red.
        const sentence = (await page.locator(".ai-turn-work .ai-turn-work__sentence").textContent())?.trim();
        const steps = (await page.locator(".ai-turn-work .ai-turn-work__steps").innerText()).replace(/\s+/g, " ").trim();
        if (failureCode === "tool_failed") {
          expect(sentence).toBe(de ? "Gearbeitet" : "Worked");
          expect(steps).toBe(de ? "2 Schritte" : "2 steps");
          expect(await page.locator(".ai-turn-work__steps [data-tone]").count()).toBe(0);
        } else {
          expect(sentence).toBe(de ? "Dateien gelesen" : "Read files");
          expect(steps).toBe(de ? "2 Schritte" : "2 steps");
        }
        expect(await page.locator(".ai-turn-work .k2b-chat-activity__duration").first().innerText()).toBe(de ? "4 Min." : "4 min");
        if (failedStep) expect(await page.locator(".k2b-chat-timeline__content").innerText()).not.toContain("Now I build the report.");
        else expect(await page.locator(".ai-turn__text").innerText()).toContain("Now I build the report.");
        expect(
          await page.evaluate(() => {
            const viewport = document.querySelector(".k2b-chat-timeline__viewport")!;
            return viewport.scrollWidth - viewport.clientWidth;
          }),
        ).toBeLessThanOrEqual(0);

        await page.getByRole("button", { name: de ? "Weiterarbeiten" : "Continue" }).click();
        expect(await page.evaluate(() => (window as unknown as { continued: string[] }).continued)).toEqual([
          de ? "Mach an der Stelle weiter, an der du aufgehört hast." : "Continue where you left off.",
        ]);
      } finally {
        await context.close();
      }
    }, 30_000);

for (const view of [
  { name: "desktop", width: 1280, height: 800, touch: false },
  { name: "phone", width: 390, height: 844, touch: true },
] as const)
  for (const theme of ["light", "dark"] as const)
    test(`an app check shows its outcome and the screenshot it looked at without moving the steps (${view.name}, ${theme})`, async () => {
      const context = await browser.newContext({
        viewport: { width: view.width, height: view.height },
        isMobile: view.touch,
        hasTouch: view.touch,
        reducedMotion: "reduce",
      });
      // The screenshot arrives only after the test has measured the box that waits for it.
      heldImage = Promise.withResolvers<void>();
      try {
        const page = await context.newPage();
        await page.addInitScript(pinPageDate, testNow);
        const de = theme === "dark";
        await page.goto(`http://127.0.0.1:${server.port}/?lang=${de ? "de" : "en"}&theme=${theme}`);
        const check = { id: "tool-check", kind: "tool" as const, callId: "check", name: "code_check", args: { codeId: "c_1234" } };
        const diagnostics = [{ code: "TS2339", message: "Property does not exist.", file: "code.ts", line: 4, column: 1 }];
        await emit(page, { ...base, seq: 1, type: "turn_started", modelId: "m", providerModel: "m", blocks: [] });
        await emit(page, { ...base, seq: 2, type: "block_set", block: { ...check, status: "running" } });
        expect(await page.locator(".ai-turn-work summary").innerText()).toContain(de ? "Prüft" : "Checking");
        await page.locator(".ai-turn-work > summary").click();
        await frames(page);
        // Without its shimmer, a busy label keeps a visible text colour, in the work line and in the steps below it.
        const fills = await page.$$eval(".ai-turn-work strong", (labels) =>
          labels.map((label) => getComputedStyle(label).webkitTextFillColor),
        );
        expect(fills.length).toBeGreaterThanOrEqual(2);
        expect(fills).not.toContain("rgba(0, 0, 0, 0)");
        const before = await layout(page);

        // The outcome arrives in the step's own row: in words and with its own icon, and nothing moves.
        await emit(page, {
          ...base,
          seq: 3,
          type: "block_set",
          block: {
            ...check,
            status: "completed",
            result: { version: 1, result: { ok: false, diagnostics }, manifest: null, permissions: [] },
          },
        });
        const checked = await layout(page);
        expect(checked.nodes.map(({ box }) => box)).toEqual(before.nodes.map(({ box }) => box));
        const row = page.locator(".ai-turn-steps .k2b-chat-activity").first();
        expect(await row.innerText()).toContain(de ? "Prüft" : "Checks");
        expect(await row.innerText()).toContain(de ? "1 Befund" : "1 finding");
        expect(await row.locator(".ti-alert-triangle").count()).toBe(1);
        expect(checked.overflowX).toBeLessThanOrEqual(0);

        // The screenshot step shows the image in a box that is fixed before the image arrives.
        const path = "/checks/3f9a/desktop.png";
        await emit(page, {
          ...base,
          seq: 4,
          type: "block_delta",
          blockId: "text-1",
          blockKind: "text",
          delta: "Looking at the screenshot.",
        });
        const view = { id: "tool-view", kind: "tool" as const, callId: "view", name: "view_image", args: { path } };
        await emit(page, { ...base, seq: 5, type: "block_set", block: { ...view, status: "running" } });
        const label = de ? "Bild ansehen" : "View image";
        // While the turn runs, both steps share one group; the step is the innermost activity that names it.
        await page.locator(".ai-turn-steps .k2b-chat-activity").first().locator("summary").first().click();
        const step = page.locator(".ai-turn-steps .k2b-chat-activity", { hasText: label }).last();
        await step.locator("summary").click();
        await frames(page);
        // A reader who opened the step while it ran keeps the step and its input in place when the image arrives.
        const opened = async () => {
          const { nodes } = await layout(page);
          const index = nodes.findLastIndex((node) => node.text.includes(label));
          const region = await step.getByRole("region").evaluate((node) => {
            const content = document.querySelector(".k2b-chat-timeline__content")!.getBoundingClientRect();
            const box = node.getBoundingClientRect();
            return [box.left - content.left, box.top - content.top].map(Math.round);
          });
          return { above: nodes.slice(0, index + 1).map(({ box }) => box.slice(0, 2)), region };
        };
        const running = await opened();
        await emit(page, {
          ...base,
          seq: 6,
          type: "block_set",
          block: {
            ...view,
            status: "completed",
            result: { path, mediaType: "image/png", description: "A budget table whose totals row sits lower than its label." },
          },
        });
        expect(await opened()).toEqual(running);
        await emit(page, { ...base, seq: 7, type: "block_delta", blockId: "text-2", blockKind: "text", delta: "I fix the totals row." });
        const thumbnail = page.getByRole("button", { name: de ? "Bild desktop.png öffnen" : "Open image desktop.png" });
        await thumbnail.waitFor();
        const loading = await layout(page);
        const size = await thumbnail.boundingBox();
        expect(await thumbnail.locator("img").evaluate((image) => image instanceof HTMLImageElement && image.naturalWidth)).toBe(0);
        heldImage.resolve();
        await page.waitForFunction(() => {
          const image = document.querySelector<HTMLImageElement>(".ai-step-image img");
          return Boolean(image?.complete && image.naturalWidth > 0);
        });
        await frames(page);
        expect((await layout(page)).nodes).toEqual(loading.nodes);
        expect(await thumbnail.boundingBox()).toEqual(size);
        expect(size!.width).toBeLessThanOrEqual(192);
        expect(size!.height).toBeLessThanOrEqual(128);
        expect(await thumbnail.locator("img").getAttribute("alt")).toBe("A budget table whose totals row sits lower than its label.");
        // The button is named for opening the image and described by what the step saw in it.
        expect(
          await thumbnail.evaluate((button) => document.getElementById(button.getAttribute("aria-describedby") ?? "")?.getAttribute("alt")),
        ).toBe("A budget table whose totals row sits lower than its label.");
        expect((await layout(page)).overflowX).toBeLessThanOrEqual(0);

        await thumbnail.click();
        expect(await page.evaluate(() => (window as unknown as { opened: string[] }).opened)).toEqual([path]);
      } finally {
        heldImage.resolve();
        heldImage = undefined;
        await context.close();
      }
    }, 30_000);

const storedMessage = (
  seq: number,
  loopId: string,
  message: AiStoredMessage["message"],
  patch: Partial<AiStoredMessage> = {},
): AiStoredMessage => ({
  id: `m${seq}`,
  shortId: `m${seq}`,
  conversationId: "chat",
  seq,
  kind: "message",
  message,
  loopId,
  modelId: null,
  providerModel: null,
  usage: null,
  stopReason: null,
  loopAggregate: null,
  loopDoneReason: null,
  compactedAt: null,
  meta: null,
  createdAt: "2026-10-07T09:56:00.000Z",
  ...patch,
});

/** A box relative to the viewport, so anything that scrolls the conversation counts as movement. */
const viewportBox = (page: Page, selector: string) =>
  page.evaluate((query) => {
    const node = document.querySelector(query);
    if (!node) return null;
    const box = node.getBoundingClientRect();
    return [box.left, box.top, box.width, box.height].map(Math.round);
  }, selector);

for (const view of [
  { name: "desktop", width: 1280, height: 800, touch: false },
  { name: "phone", width: 390, height: 844, touch: true },
] as const)
  for (const theme of ["light", "dark"] as const)
    test(`the live work line opens on a press across a clock tick, Enter, and Space, and stays put and open (${view.name}, ${theme})`, async () => {
      const context = await browser.newContext({
        viewport: { width: view.width, height: view.height },
        isMobile: view.touch,
        hasTouch: view.touch,
        reducedMotion: "reduce",
      });
      try {
        const page = await context.newPage();
        const de = theme === "dark";
        await page.goto(`http://127.0.0.1:${server.port}/?lang=${de ? "de" : "en"}&theme=${theme}`);
        let seq = 1;
        await emit(page, { ...base, seq: seq++, type: "turn_started", modelId: "m", providerModel: "m", blocks: [] });
        // Earlier turns fill the conversation, so it scrolls and follows its end.
        for (let index = 0; index < 5; index++) {
          const user = storedMessage(100 + index * 2, `old-${index}`, {
            role: "user",
            content: [{ type: "text", text: `Question ${index}` }],
          });
          const answer = storedMessage(101 + index * 2, `old-${index}`, {
            role: "assistant",
            content: [{ type: "text", text: "A longer earlier answer that takes a few lines in the conversation. ".repeat(6) }],
          });
          await emit(page, { ...base, seq: seq++, type: "message_saved", message: user });
          await emit(page, { ...base, seq: seq++, type: "message_saved", message: answer });
        }
        const request = storedMessage(200, "turn", { role: "user", content: [{ type: "text", text: "Build the report" }] });
        await emit(page, { ...base, seq: seq++, type: "message_saved", message: request });
        await emit(page, {
          ...base,
          seq: seq++,
          type: "block_delta",
          blockId: "text-1",
          blockKind: "text",
          delta: "I load the skill first.",
        });
        const step = (index: number, status: "running" | "completed") => ({
          id: `tool-${index}`,
          kind: "tool" as const,
          callId: `call-${index}`,
          name: index < 3 ? "load_skill" : index % 2 ? "read_file" : "code_run",
          args: { path: `/data/part-${index}.csv` },
          status,
          ...(status === "completed" ? { result: "ok" } : {}),
        });
        for (let index = 1; index <= 8; index++)
          await emit(page, { ...base, seq: seq++, type: "block_set", block: step(index, "completed") });
        await emit(page, {
          ...base,
          seq: seq++,
          type: "block_delta",
          blockId: "text-2",
          blockKind: "text",
          delta: "The data is clean. Now I compute.",
        });
        await emit(page, { ...base, seq: seq++, type: "block_set", block: step(9, "running") });

        const summary = ".ai-turn-work > summary";
        const isOpen = () =>
          page.$eval(".ai-turn-work", (node) => (node as HTMLDetailsElement).open && node.querySelector(".ai-turn-steps") !== null);
        // The line stays where it is; its width follows its sentence (v12), so only position and height are pinned.
        const placeOf = (box: number[] | null) => (box ? [box[0], box[1], box[3]] : null);
        const before = placeOf(await viewportBox(page, summary));
        // A press on the ticking clock that spans a tick still opens the line.
        // The clock re-renders every second, so its box is read in one go inside the page.
        const meta = await page.evaluate(() => {
          const box = document.querySelector(".ai-turn-work .k2b-chat-activity__duration")!.getBoundingClientRect();
          return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
        });
        await page.mouse.move(meta.x, meta.y);
        await page.mouse.down();
        await page.waitForTimeout(1100);
        await page.mouse.up();
        await frames(page);
        await frames(page);
        expect(await isOpen()).toBe(true);
        expect(placeOf(await viewportBox(page, summary))).toEqual(before);
        // One indent below the work line: no second summary, and steps sit at the same left edge as the texts.
        expect(await page.locator(".ai-turn-steps .ai-turn-steps").count()).toBe(0);

        // New steps, a new status, and a waiting approval stream in: the line stays open and where it was.
        await emit(page, { ...base, seq: seq++, type: "block_set", block: step(9, "completed") });
        await emit(page, { ...base, seq: seq++, type: "block_delta", blockId: "think-1", blockKind: "thinking", delta: "Checking totals" });
        await emit(page, {
          ...base,
          seq: seq++,
          type: "block_delta",
          blockId: "text-3",
          blockKind: "text",
          delta: "Totals match. I send the report.",
        });
        await emit(page, {
          ...base,
          seq: seq++,
          type: "block_set",
          block: {
            ...step(10, "running"),
            name: "code_run",
            status: "awaiting_approval",
            approval: { message: "Run", allowAlways: false },
          },
        });
        await frames(page);
        expect(await isOpen()).toBe(true);
        expect(placeOf(await viewportBox(page, summary))).toEqual(before);
        expect(await page.locator(".ai-turn-work > summary").innerText()).toContain(
          de ? "Wartet auf Freigabe" : "Waiting for your approval",
        );

        // The keyboard toggles it in every state.
        await page.locator(summary).focus();
        for (const key of ["Enter", "Enter", " ", " "]) {
          const open = await isOpen();
          await page.keyboard.press(key);
          await frames(page);
          expect(await isOpen()).toBe(!open);
          expect(placeOf(await viewportBox(page, summary))).toEqual(before);
        }
        expect((await layout(page)).overflowX).toBeLessThanOrEqual(0);
      } finally {
        await context.close();
      }
    }, 60_000);

for (const view of [
  { name: "desktop", width: 1280, height: 800, touch: false },
  { name: "phone", width: 390, height: 844, touch: true },
] as const)
  for (const theme of ["light", "dark"] as const)
    test(`a pending question keeps its compact frame through the outcome and turn end (${view.name}, ${theme})`, async () => {
      const context = await browser.newContext({
        viewport: { width: view.width, height: view.height },
        isMobile: view.touch,
        hasTouch: view.touch,
        reducedMotion: "reduce",
        timezoneId: "Europe/Berlin",
      });
      try {
        const page = await context.newPage();
        await page.addInitScript(pinPageDate, testNow);
        const de = theme === "dark";
        await page.goto(`http://127.0.0.1:${server.port}/?lang=${de ? "de" : "en"}&theme=${theme}`);
        const presentation = {
          kind: "capability" as const,
          appId: "mail",
          appName: "Mail",
          appIcon: "ti ti-mail",
          title: de ? "E-Mail senden" : "Send email",
          capabilityKind: "action" as const,
        };
        const args = { draftId: "draft-118" };
        const send = { id: "tool-send", kind: "tool" as const, callId: "send", name: "mail__action__send", args, presentation };
        const read = { id: "tool-read", kind: "tool" as const, callId: "read", name: "read_file", args: { path: "/offer.pdf" } };
        const request = storedMessage(10, "turn", { role: "user", content: [{ type: "text", text: "Send the offer to Jana Berger" }] });
        await emit(page, { ...base, seq: 1, type: "turn_started", modelId: "m", providerModel: "m", blocks: [] });
        await emit(page, { ...base, seq: 2, type: "message_saved", message: request });
        await emit(page, { ...base, seq: 3, type: "block_set", block: { ...read, status: "completed", result: "pdf" } });
        await emit(page, {
          ...base,
          seq: 4,
          type: "block_delta",
          blockId: "text-1",
          blockKind: "text",
          delta: "The offer is ready. I need your approval to send it.",
        });
        await emit(page, {
          ...base,
          seq: 5,
          type: "block_set",
          block: {
            ...send,
            status: "awaiting_approval",
            approval: {
              allowAlways: false,
              review: {
                message: "Send the offer to Jana Berger.",
                details: [
                  { label: de ? "An" : "To", value: "Jana Berger <jana.berger@example.com>" },
                  { label: de ? "Betreff" : "Subject", value: "Your offer for the website relaunch" },
                  {
                    label: de ? "Text" : "Body",
                    value: "Dear Ms Berger,\n\nthank you for the good conversation on Monday.",
                    display: "block",
                  },
                ],
              },
            },
          },
        });
        const card = ".ai-turn__action .cloud-approval-frame";
        await settled(page, ".ai-turn");
        const cardBox = (await viewportBox(page, card))!;
        const workBox = await viewportBox(page, ".ai-turn-work");
        const textBox = await viewportBox(page, ".ai-turn__text");
        // The approval frame: the old message is the question, Cloud says why, on the AI ground with 12 px corners.
        expect(await page.locator(`${card} .k2b-notice-card__title`).innerText()).toBe("Send the offer to Jana Berger.");
        expect(await page.locator(`${card} .k2b-notice-card__description`).innerText()).toContain(
          de ? "Ich frage, weil Mail hier jedes Mal fragt." : "I'm asking because Mail always asks for this.",
        );
        expect(await page.$eval(card, (node) => getComputedStyle(node).backgroundColor)).not.toBe("rgba(0, 0, 0, 0)");
        expect(await page.$eval(card, (node) => getComputedStyle(node).borderTopLeftRadius)).toBe("12px");
        // The shared row has no border in either mode.
        expect(await page.$eval(card, (node) => getComputedStyle(node).borderTopWidth)).toBe("0px");
        // The filled answer stands last; the other answer before it.
        const approve = page.locator(`${card} [data-approval-primary]`);
        const decline = page.locator(`${card} .k2b-notice-card__actions button:not([data-approval-primary])`);
        const approveBox = (await approve.boundingBox())!;
        const declineBox = (await decline.boundingBox())!;
        expect(await approve.innerText()).toBe(de ? "E-Mail senden" : "Send email");
        expect(await approve.getAttribute("data-size")).toBe(view.touch ? "md" : "sm");
        if (view.touch) {
          // On a phone the answer's hit area reaches 44 px around its 32 px box.
          const hit = await approve.evaluate((node) => parseFloat(getComputedStyle(node, "::after").height));
          expect(hit).toBe(44);
        }
        expect(declineBox.y).toBe(approveBox.y);
        if (view.touch) {
          // Phones let the two answers share the row.
          const answers = (await page.locator(`${card} .k2b-notice-card__actions`).boundingBox())!;
          expect(approveBox.width + declineBox.width).toBeGreaterThan(answers.width - 12);
        }
        expect((await layout(page)).overflowX).toBeLessThanOrEqual(0);

        // Approving changes the sentence in the same frame, moves focus to the result and preserves everything above it.
        const sentenceBox = (await viewportBox(page, `${card} .k2b-notice-card__title`))!;
        await approve.click();
        await settled(page, ".ai-turn");
        expect(await page.evaluate(() => (window as unknown as { approvals: unknown[] }).approvals)).toEqual([
          { callId: "send", approved: true },
        ]);
        expect(await page.locator(`${card}[data-state="open"]`).count()).toBe(0);
        const receipt = card;
        const current = `${receipt} .k2b-notice-card__title [role=status]`;
        const receiptBox = (await viewportBox(page, receipt))!;
        expect((await viewportBox(page, card))![1]).toBe(cardBox[1]);
        expect(receiptBox).toEqual(cardBox);
        expect((await viewportBox(page, `${card} .k2b-notice-card__title`))![1]).toBe(sentenceBox[1]);
        expect(await viewportBox(page, ".ai-turn-work")).toEqual(workBox);
        expect(await viewportBox(page, ".ai-turn__text")).toEqual(textBox);
        expect(await page.evaluate(() => document.activeElement?.classList.contains("cloud-approval-frame"))).toBe(true);
        expect(await page.locator(current).innerText()).toBe(de ? "Wird ausgeführt: E-Mail senden" : "Running: Send email");

        // The turn reports the decision and the outcome: only the line's words change, by 0 px.
        const at = "2026-10-07T10:23:45.000Z";
        const sent = de ? "E-Mail an Jana Berger gesendet" : "Email to Jana Berger sent";
        await emit(page, { ...base, seq: 6, type: "block_set", block: { ...send, status: "running", approved: true } });
        expect(await page.locator(current).innerText()).toBe(de ? "Wird ausgeführt: E-Mail senden" : "Running: Send email");
        expect(await viewportBox(page, receipt)).toEqual(receiptBox);
        await emit(page, {
          ...base,
          seq: 7,
          type: "block_set",
          block: { ...send, status: "completed", approved: true, result: { summary: sent }, at },
        });
        expect(await page.locator(current).innerText()).toBe(sent);
        expect(await page.locator(`${card} .k2b-notice-card__description`).innerText()).toContain("12:23");
        // The person's own answer is final: on a phone the receipt is as high as its text, in the same place.
        const finalBox = (await viewportBox(page, receipt))!;
        expect(finalBox.slice(0, 3)).toEqual(receiptBox.slice(0, 3));
        if (view.touch) expect(finalBox[3]!).toBeLessThan(receiptBox[3]!);
        else expect(finalBox[3]!).toBe(receiptBox[3]!);
        await emit(page, {
          ...base,
          seq: 8,
          type: "block_delta",
          blockId: "text-2",
          blockKind: "text",
          delta: "Done. Jana Berger has the offer.",
        });
        const settledBoxes = {
          work: await viewportBox(page, ".ai-turn-work"),
          receipt: await viewportBox(page, receipt),
          text: await viewportBox(page, ".ai-turn__text"),
        };

        // The turn ends: its history puts every place where the live turn had it.
        await emit(page, {
          ...base,
          seq: 9,
          type: "turn_finished",
          status: "completed",
          error: null,
          messages: [
            request,
            storedMessage(
              11,
              "turn",
              {
                role: "assistant",
                content: [
                  { type: "text", text: "The offer is ready. I need your approval to send it." },
                  { type: "tool_call", id: "read", name: "read_file", args: read.args },
                  { type: "tool_call", id: "send", name: "mail__action__send", args },
                ],
              },
              { meta: { toolPresentations: { send: presentation } } },
            ),
            storedMessage(12, "turn", { role: "tool_result", callId: "read", name: "read_file", result: "pdf", isError: false }),
            storedMessage(
              13,
              "turn",
              { role: "tool_result", callId: "send", name: "mail__action__send", result: { summary: sent }, isError: false },
              { meta: { toolOutcomes: { send: "approved" } }, createdAt: at },
            ),
            storedMessage(
              14,
              "turn",
              { role: "assistant", content: [{ type: "text", text: "Done. Jana Berger has the offer." }] },
              { loopDoneReason: "stop", createdAt: "2026-10-07T10:00:00.000Z" },
            ),
          ],
        });
        await frames(page);
        expect(await page.locator(current).innerText()).toBe(sent);
        expect(await page.locator(`${card} .k2b-notice-card__description`).innerText()).toContain("12:23");
        expect(await viewportBox(page, ".ai-turn-work")).toEqual(settledBoxes.work);
        expect(await viewportBox(page, ".ai-turn__text")).toEqual(settledBoxes.text);
        expect(await viewportBox(page, receipt)).toEqual(settledBoxes.receipt);
      } finally {
        await context.close();
      }
    }, 60_000);

for (const view of [
  { name: "desktop", width: 1280, height: 800, touch: false },
  { name: "phone", width: 390, height: 844, touch: true },
] as const)
  test(`a live text turns quiet in place when a step starts after it, and nothing moves (${view.name})`, async () => {
    const context = await browser.newContext({
      viewport: { width: view.width, height: view.height },
      isMobile: view.touch,
      hasTouch: view.touch,
      reducedMotion: "reduce",
    });
    try {
      const page = await context.newPage();
      await page.addInitScript(pinPageDate, testNow);
      await page.goto(`http://127.0.0.1:${server.port}/?lang=en&theme=light`);
      const presentation = {
        kind: "capability" as const,
        appId: "mail",
        appName: "Mail",
        appIcon: "ti ti-mail",
        title: "Send email",
        capabilityKind: "action" as const,
      };
      const send = { id: "tool-send", kind: "tool" as const, callId: "send", name: "mail__action__send", args: {}, presentation };
      const write = { id: "tool-write", kind: "tool" as const, callId: "write", name: "write_file", args: { path: "/app.js" } };
      const status = "Good news: the chart API also returns the totals per month. Now I write the app files for the dashboard.";
      const place = ".ai-turn__text";
      const receipt = ".ai-turn__action .k2b-chat-outcome";
      const style = async (selector: string) => {
        await settled(page, selector);
        return page.$eval(`${selector} .assistant-markdown-block`, (node) => {
          const computed = getComputedStyle(node);
          return { color: computed.color, fontSize: computed.fontSize, lineHeight: computed.lineHeight };
        });
      };
      await emit(page, { ...base, seq: 1, type: "turn_started", modelId: "m", providerModel: "m", blocks: [] });
      await emit(page, {
        ...base,
        seq: 2,
        type: "block_delta",
        blockId: "text-1",
        blockKind: "text",
        delta: "I check the chart API first.",
      });
      await emit(page, {
        ...base,
        seq: 3,
        type: "block_set",
        block: { ...send, status: "completed", approved: true, result: { summary: "Email to Jana Berger sent" } },
      });
      await emit(page, { ...base, seq: 4, type: "block_delta", blockId: "text-2", blockKind: "text", delta: status });

      // Progress is quiet before the next tool starts, too.
      const initialStyle = await style(place);
      expect(await page.locator(place).innerText()).toBe(status);
      expect(initialStyle.fontSize).toBe("12px");
      const before = {
        work: await viewportBox(page, ".ai-turn-work"),
        text: await viewportBox(page, place),
        receipt: await viewportBox(page, receipt),
      };

      // A step starts after it: the same element reads as a status, together with the work line's new step, and keeps its
      // place, so the receipt below does not move.
      await emit(page, { ...base, seq: 5, type: "block_set", block: { ...write, status: "running" } });
      expect(await page.locator(".ai-turn-work > summary").innerText()).toContain("app.js");
      expect(await page.locator(place).innerText()).toBe(status);
      expect(await page.locator(`${place}.ai-turn__text--status`).count()).toBe(1);
      const statusStyle = await style(place);
      expect(statusStyle.fontSize).toBe("12px");
      expect(statusStyle.color).toBe(initialStyle.color);
      expect(await viewportBox(page, ".ai-turn-work")).toEqual(before.work);
      expect(await viewportBox(page, place)).toEqual(before.text);
      expect(await viewportBox(page, receipt)).toEqual(before.receipt);
      expect((await layout(page)).overflowX).toBeLessThanOrEqual(0);

      // It keeps the answer's line height, so a status and the text that replaces it line up instead of jumping by a few
      // pixels at every switch.
      expect(statusStyle.lineHeight).toBe(initialStyle.lineHeight);
    } finally {
      await context.close();
    }
  }, 30_000);

for (const view of [
  { name: "desktop", width: 1280, height: 800, touch: false },
  { name: "phone", width: 390, height: 844, touch: true },
] as const)
  test(`a short status that first shows quietly after a reload keeps its height as the answer, so the turn's end moves nothing (${view.name})`, async () => {
    const context = await browser.newContext({
      viewport: { width: view.width, height: view.height },
      isMobile: view.touch,
      hasTouch: view.touch,
      reducedMotion: "reduce",
    });
    try {
      const page = await context.newPage();
      await page.addInitScript(pinPageDate, testNow);
      await page.goto(`http://127.0.0.1:${server.port}/?lang=en&theme=light`);
      const presentation = {
        kind: "capability" as const,
        appId: "mail",
        appName: "Mail",
        appIcon: "ti ti-mail",
        title: "Send email",
        capabilityKind: "action" as const,
      };
      const read = { id: "tool-read", kind: "tool" as const, callId: "read", name: "read_file", args: { path: "/chart.json" } };
      const send = { id: "tool-send", kind: "tool" as const, callId: "send", name: "mail__action__send", args: {}, presentation };
      // Within three lines as the answer; a longer one unfolds when it becomes the answer (tested below).
      const text = "The chart API returns the totals per month. I send the summary to Jana Berger now.";
      const sent = "Email to Jana Berger sent";
      const place = ".ai-turn__text";
      const receipt = ".ai-turn__action [data-approval-frame]";
      // The chat opens while the action after the text runs: the text never showed as the answer before it is quiet.
      await emit(page, {
        ...base,
        seq: 1,
        type: "turn_started",
        modelId: "m",
        providerModel: "m",
        blocks: [
          { ...read, status: "completed", result: "{}" },
          { id: "text-1", kind: "text", text },
          { ...send, status: "running", approved: true },
        ],
      });
      const request = storedMessage(10, "turn", { role: "user", content: [{ type: "text", text: "Summarize the chart for Jana" }] });
      await emit(page, { ...base, seq: 2, type: "message_saved", message: request });
      expect(await page.locator(`${place}.ai-turn__text--status`).count()).toBe(1);
      await settled(page, place);
      const before = { text: await viewportBox(page, place), receipt: await viewportBox(page, receipt) };

      // The turn ends without another text: the status becomes the final message in answer typography within the height
      // its place already kept, so the receipt below stays where it is.
      await emit(page, {
        ...base,
        seq: 3,
        type: "block_set",
        block: { ...send, status: "completed", approved: true, result: { summary: sent } },
      });
      expect(await viewportBox(page, receipt)).toEqual(before.receipt);
      await emit(page, {
        ...base,
        seq: 4,
        type: "turn_finished",
        status: "completed",
        error: null,
        messages: [
          request,
          storedMessage(11, "turn", {
            role: "assistant",
            content: [{ type: "tool_call", id: "read", name: "read_file", args: read.args }],
          }),
          storedMessage(12, "turn", { role: "tool_result", callId: "read", name: "read_file", result: "{}", isError: false }),
          storedMessage(
            13,
            "turn",
            {
              role: "assistant",
              content: [
                { type: "text", text },
                { type: "tool_call", id: "send", name: "mail__action__send", args: {} },
              ],
            },
            { meta: { toolPresentations: { send: presentation } } },
          ),
          storedMessage(
            14,
            "turn",
            { role: "tool_result", callId: "send", name: "mail__action__send", result: { summary: sent }, isError: false },
            { meta: { toolOutcomes: { send: "approved" } }, loopDoneReason: "stop", createdAt: "2026-10-07T10:00:00.000Z" },
          ),
        ],
      });
      expect(await page.locator(`${place}.ai-turn__text--status`).count()).toBe(0);
      await settled(page, place);
      expect(await page.$eval(`${place} .assistant-markdown-block`, (node) => getComputedStyle(node).fontSize)).toBe("14px");
      expect(await page.locator(`${receipt} [role="status"]`).innerText()).toBe(sent);
      expect(await page.locator(`${receipt} .k2b-notice-card__detail-text`).innerText()).toBe("10:00");
      expect(await viewportBox(page, place)).toEqual(before.text);
      expect(await viewportBox(page, receipt)).toEqual(before.receipt);
    } finally {
      await context.close();
    }
  }, 30_000);

test("a streaming answer without steps reserves no height, so it reflows live when its Markdown settles", async () => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    reducedMotion: "reduce",
  });
  try {
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${server.port}/?lang=en&theme=light`);
    await emit(page, { ...base, seq: 1, type: "turn_started", modelId: "m", providerModel: "m", blocks: [] });
    const words = "The quarterly numbers grew in every region, and the strongest month was March.".split(" ");
    for (const [index, word] of words.entries()) {
      await emit(page, {
        ...base,
        seq: index + 2,
        type: "block_delta",
        blockId: "text-1",
        blockKind: "text",
        delta: `${index ? " " : ""}${word}`,
      });
      expect(await page.locator(".ai-turn__text").evaluate((node: HTMLElement) => node.style.minHeight)).toBe("");
    }
  } finally {
    await context.close();
  }
}, 30_000);

for (const width of [390, 320])
  test(`a long action title wraps inside its answer on a phone instead of pushing it out of the card (${width} px)`, async () => {
    const context = await browser.newContext({ viewport: { width, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: "reduce" });
    try {
      const page = await context.newPage();
      await page.goto(`http://127.0.0.1:${server.port}/?lang=de&theme=light`);
      const title = "Lokale Anwendungseinstellungen aktualisieren";
      await emit(page, { ...base, seq: 1, type: "turn_started", modelId: "m", providerModel: "m", blocks: [] });
      await emit(page, {
        ...base,
        seq: 2,
        type: "block_set",
        block: {
          id: "tool-settings",
          kind: "tool",
          callId: "settings",
          name: "settings__action__update",
          args: {},
          status: "awaiting_approval",
          presentation: {
            kind: "capability",
            appId: "settings",
            appName: "Einstellungen",
            appIcon: "ti ti-settings",
            title,
            capabilityKind: "action",
          },
          approval: { allowAlways: false, message: "Einstellungen: " + title },
        },
      });
      const card = ".ai-turn__action .cloud-approval-frame";
      await settled(page, ".ai-turn");
      const boxes = await page.evaluate((query) => {
        const box = (selector: string) => document.querySelector(`${query} ${selector}`)!.getBoundingClientRect();
        const answers = Array.from(document.querySelectorAll(`${query} .k2b-notice-card__actions button`)).map((node) =>
          node.getBoundingClientRect(),
        );
        return {
          card: box("").right,
          answers: answers.map((answer) => ({ left: answer.left, right: answer.right })),
          document: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      }, card);
      // A long answer wraps inside its button instead of leaving the card.
      for (const answer of boxes.answers) {
        expect(answer.left).toBeGreaterThanOrEqual(0);
        expect(answer.right).toBeLessThanOrEqual(boxes.card + 0.5);
      }
      expect(boxes.document).toBeLessThanOrEqual(0);
      expect((await layout(page)).overflowX).toBeLessThanOrEqual(0);
      // The sentence reads the title in full, and the answer names it.
      expect(await page.locator(`${card} .k2b-notice-card__title`).innerText()).toContain(title);
      expect(await page.getByRole("button", { name: title, exact: true }).count()).toBe(1);
    } finally {
      await context.close();
    }
  }, 30_000);

for (const view of [
  { name: "desktop", width: 1280, height: 800, touch: false },
  { name: "phone", width: 390, height: 844, touch: true },
  { name: "small phone", width: 320, height: 640, touch: true },
] as const)
  for (const theme of ["light", "dark"] as const)
    test(`a chart takes its full size when its call is known and keeps it while the turn ends (${view.name}, ${theme})`, async () => {
      const context = await browser.newContext({
        viewport: { width: view.width, height: view.height },
        isMobile: view.touch,
        hasTouch: view.touch,
        reducedMotion: "reduce",
      });
      try {
        const page = await context.newPage();
        await page.addInitScript(pinPageDate, testNow);
        const german = theme === "dark";
        await page.goto(`http://127.0.0.1:${server.port}/?lang=${german ? "de" : "en"}&theme=${theme}`);
        await emit(page, { ...base, seq: 1, type: "turn_started", modelId: "m", providerModel: "m", blocks: [] });
        await emit(page, {
          ...base,
          seq: 2,
          type: "block_delta",
          blockId: "text-1",
          blockKind: "text",
          delta: "I am charting the orders.",
        });
        const chart = {
          id: "tool-chart",
          kind: "tool" as const,
          callId: "chart",
          name: "chart",
          status: "running" as const,
        };
        // The model still writes the arguments: no frame yet, so no empty frame can change its size later.
        await emit(page, { ...base, seq: 3, type: "block_set", block: chart });
        expect(await page.locator(".k2b-chart-explorer").count()).toBe(0);

        const args = {
          kind: "bar",
          title: "Orders per region",
          subtitle: "Q3 2026",
          data: [
            { label: "North", value: 1_250_000 },
            { label: "South", value: 980_000.5 },
            { label: "East", value: 410_250 },
            { label: "West", value: 720_000 },
          ],
        };
        await emit(page, { ...base, seq: 4, type: "block_set", block: { ...chart, args } });
        const section = page.locator(".k2b-chart-explorer");
        const viewport = page.locator(".k2b-chart-explorer__viewport");
        const shown = { section: await section.boundingBox(), viewport: await viewport.boundingBox() };
        expect(shown.viewport!.height).toBe(288);

        await emit(page, {
          ...base,
          seq: 5,
          type: "block_set",
          // The server stores the chart's view with the result; it is the island the running call already showed.
          block: {
            ...chart,
            args,
            status: "completed",
            result: chartToolResult(args),
            view: capabilityResultView(chartToolResult(args)) ?? undefined,
          },
        });
        await emit(page, {
          ...base,
          seq: 6,
          type: "block_delta",
          blockId: "text-2",
          blockKind: "text",
          delta: "North leads with 1.25 million orders.",
        });
        expect({ section: await section.boundingBox(), viewport: await viewport.boundingBox() }).toEqual(shown);
        expect((await layout(page)).overflowX).toBeLessThanOrEqual(0);

        // The section is named by its title, and the chart can be explored by keyboard.
        expect(await page.getByRole("region", { name: "Orders per region" }).count()).toBe(1);
        expect(await page.locator(".k2b-chart[tabindex='0']").count()).toBe(1);
        // In an answer the chart's head carries Copy as a picture and Maximize (Feinschliff v3 §5), not the explorer's own.
        expect(await page.getByRole("button", { name: german ? "Diagramm als Bild kopieren" : "Copy chart as image" }).count()).toBe(1);
        expect(await page.getByRole("button", { name: german ? "Maximieren" : "Maximize" }).count()).toBe(1);
        expect(await page.getByRole("button", { name: german ? "Daten kopieren" : "Copy data" }).count()).toBe(0);
        // Tick labels stay inside the chart, also for long values on a phone.
        const ticks = await page.evaluate(() => {
          const frame = document.querySelector(".k2b-chart__svg")!.getBoundingClientRect();
          return Array.from(document.querySelectorAll(".k2b-chart__svg .stdlib-chart-tick-label")).map((label) => {
            const box = label.getBoundingClientRect();
            return { left: box.left - frame.left, right: frame.right - box.right };
          });
        });
        expect(ticks.length).toBeGreaterThan(0);
        for (const tick of ticks) {
          expect(tick.left).toBeGreaterThanOrEqual(-1);
          expect(tick.right).toBeGreaterThanOrEqual(-1);
        }

        // Drawn large, the chart has the explorer's own controls again: its rows are one switch away as a table, in the
        // chart's height. The answer's chart stays as it was.
        await page.getByRole("button", { name: german ? "Maximieren" : "Maximize" }).click();
        const large = page.locator(".k2-lightbox[open] .k2-lightbox-view");
        await large.getByRole("button", { name: german ? "Diagrammansicht" : "Chart view" }).click();
        await page.getByRole("menuitemradio", { name: german ? "Tabelle" : "Table" }).click();
        await frames(page);
        expect(await large.locator(".k2b-chart-explorer__viewport table").count()).toBe(1);
        const table = await large.locator(".k2b-chart-explorer__viewport").innerText();
        for (const label of ["North", "South", "East", "West", german ? "1.250.000" : "1,250,000"]) expect(table).toContain(label);
        await page.keyboard.press("Escape");
        await frames(page);
        expect({ section: await section.boundingBox(), viewport: await viewport.boundingBox() }).toEqual(shown);
      } finally {
        await context.close();
      }
    }, 30_000);

for (const view of [
  { name: "desktop", width: 1280, height: 800, touch: false },
  { name: "phone", width: 390, height: 844, touch: true },
] as const)
  test(`a code run's website question offers the chat, and its receipts show each full URL with one-click revoke (${view.name})`, async () => {
    const context = await browser.newContext({
      viewport: { width: view.width, height: view.height },
      isMobile: view.touch,
      hasTouch: view.touch,
      reducedMotion: "reduce",
    });
    try {
      const page = await context.newPage();
      await page.addInitScript(pinPageDate, testNow);
      await page.goto(`http://127.0.0.1:${server.port}/?lang=en&theme=light`);
      const url = "https://query1.finance.yahoo.com/v8/finance/chart/NVDA?range=1d&interval=5m&includePrePost=false";
      const run = { id: "tool-run", kind: "tool" as const, callId: "run-approval-0", name: "code_run", args: { code: "…" } };
      await emit(page, { ...base, seq: 1, type: "turn_started", modelId: "m", providerModel: "m", blocks: [] });
      await emit(page, {
        ...base,
        seq: 2,
        type: "block_set",
        block: {
          ...run,
          status: "awaiting_approval",
          approval: {
            message: `External HTTP request: GET ${url}`,
            allowAlways: false,
            allowChat: true,
            website: "https://query1.finance.yahoo.com",
          },
        },
      });
      const card = ".ai-turn__action .cloud-approval-frame";
      // The quiet third answer remembers this website for the chat; Always is no longer offered.
      expect(await page.locator(card).innerText()).not.toContain("Always approve");
      const approveLabel = await page.locator(`${card} [data-approval-primary]`).innerText();
      // Remembering is a box in the complete proposal before the answer.
      await page.locator(card).getByRole("button", { name: "See everything", exact: true }).click();
      expect(await page.getByRole("dialog").innerText()).toContain(url);
      await page.getByRole("checkbox", { name: "Allow this website in this chat", exact: true }).click();
      await page.getByRole("dialog").getByRole("button", { name: approveLabel, exact: true }).click();
      await frames(page);
      expect(await page.evaluate(() => (window as unknown as { approvals: unknown[] }).approvals)).toEqual([
        { callId: "run-approval-0", approved: true, remember: "chat" },
      ]);

      // The run finishes with a request the approval let through: the work line holds its receipt.
      await emit(page, {
        ...base,
        seq: 3,
        type: "block_set",
        block: {
          ...run,
          callId: "run",
          status: "completed",
          approved: true,
          result: { status: "ok" },
          receipts: [{ method: "GET", url }],
        },
      });
      const work = page.locator(".ai-turn-work > summary");
      if ((await work.count()) > 0 && !(await page.$eval(".ai-turn-work", (node) => (node as HTMLDetailsElement).open)))
        await work.first().click();
      await page.getByText(url).waitFor();
      const revoke = page.getByRole("button", { name: "Revoke the approval for query1.finance.yahoo.com", exact: true });
      const before = (await revoke.boundingBox())!;
      await revoke.click();
      await frames(page);
      expect(await page.evaluate(() => (window as unknown as { revoked: string[] }).revoked)).toEqual(["https://query1.finance.yahoo.com"]);
      // Revoking keeps the button in place, disabled, so the row does not move.
      const after = (await revoke.boundingBox())!;
      expect([after.x, after.y]).toEqual([before.x, before.y]);
      expect(await revoke.isDisabled()).toBe(true);
      expect((await layout(page)).overflowX).toBeLessThanOrEqual(0);
      await page.screenshot({ path: `/tmp/ai-website-receipt-${view.name}.png` });
    } finally {
      await context.close();
    }
  }, 60_000);

for (const view of [
  { name: "desktop", width: 1280, height: 800, touch: false },
  { name: "phone", width: 390, height: 844, touch: true },
] as const)
  for (const theme of ["light", "dark"] as const)
    test(`the expanded work sits flush with the work line and folds one file read in parts into one row (${view.name}, ${theme})`, async () => {
      const context = await browser.newContext({
        viewport: { width: view.width, height: view.height },
        isMobile: view.touch,
        hasTouch: view.touch,
        reducedMotion: "reduce",
      });
      try {
        const page = await context.newPage();
        await page.addInitScript(pinPageDate, testNow);
        const de = theme === "dark";
        await page.goto(`http://127.0.0.1:${server.port}/?lang=${de ? "de" : "en"}&theme=${theme}`);
        // A Project file path, long enough that a phone cuts it short.
        const path = "/project/reports/2026/quarterly-products-export-final.csv";
        const calls = [
          { callId: "tools", name: "load_tools", args: { names: ["files"] }, result: { loaded: ["files"] } },
          { callId: "skill", name: "load_skill", args: { name: "reports" }, result: { loaded: true } },
          ...[0, 16_384, 32_768].map((offset, part) => ({
            callId: `read-${part}`,
            name: "read_file",
            args: { path, offset, length: 16_384 },
            result: { content: "id,name", nextOffset: offset + 16_384 },
          })),
          { callId: "search", name: "web_search", args: { query: "product price index" }, result: { results: [] } },
          { callId: "write", name: "write_file", args: { path: "/report.md", content: "# Report" }, result: { path: "/report.md" } },
        ];
        const request = storedMessage(10, "turn", { role: "user", content: [{ type: "text", text: "Summarize the products" }] });
        await emit(page, { ...base, seq: 1, type: "turn_started", modelId: "m", providerModel: "m", blocks: [] });
        await emit(page, { ...base, seq: 2, type: "message_saved", message: request });
        let seq = 3;
        for (const [index, call] of calls.entries()) {
          if (index === 2)
            await emit(page, {
              ...base,
              seq: seq++,
              type: "block_delta",
              blockId: "text-1",
              blockKind: "text",
              delta: "I read the file in parts.",
            });
          await emit(page, {
            ...base,
            seq: seq++,
            type: "block_set",
            block: {
              id: `tool-${call.callId}`,
              kind: "tool",
              callId: call.callId,
              name: call.name,
              args: call.args,
              status: "completed",
              result: call.result,
            },
          });
        }
        await emit(page, { ...base, seq: seq++, type: "block_delta", blockId: "text-2", blockKind: "text", delta: "Here is the report." });

        /** Left edges of the work line and of every row and paragraph it shows when open, relative to the timeline content. */
        const rows = () =>
          page.evaluate(() => {
            const content = document.querySelector(".k2b-chat-timeline__content")!.getBoundingClientRect();
            const viewport = document.querySelector(".k2b-chat-timeline__viewport")!;
            const left = (node: Element) => Math.round(node.getBoundingClientRect().left - content.left);
            const work = document.querySelector(".ai-turn-work")!;
            return {
              overflowX: viewport.scrollWidth - viewport.clientWidth,
              line: left(work.querySelector(":scope > summary .k2b-chat-activity__leading")!),
              rows: Array.from(work.querySelectorAll(".ai-turn-steps > :is(details, div)")).map((node) => {
                const leading = node.querySelector(
                  ":scope > summary .k2b-chat-activity__leading, :scope > .k2b-chat-activity__row .k2b-chat-activity__leading",
                );
                const box = node.getBoundingClientRect();
                return {
                  text: (node.querySelector(":scope > summary") ?? node).textContent?.trim() ?? "",
                  left: leading ? left(leading) : left(node),
                  box: [box.left - content.left, box.top - content.top, box.width, box.height].map(Math.round),
                };
              }),
            };
          });
        const workBefore = await viewportBox(page, ".ai-turn-work > summary");
        await page.locator(".ai-turn-work > summary").click();
        await frames(page);
        expect(await viewportBox(page, ".ai-turn-work > summary")).toEqual(workBefore);
        const live = await rows();
        // Housekeeping, the intermediate text, the three reads as one row, the search, and the write.
        expect(live.rows).toHaveLength(5);
        expect(live.rows.map(({ left }) => left)).toEqual(live.rows.map(() => live.line));
        expect(live.overflowX).toBeLessThanOrEqual(0);
        const repeat = live.rows[2]!.text;
        expect(repeat).toContain(de ? "Datei lesen" : "Read file");
        expect(repeat).toContain(de ? "3-mal" : "3 times");
        // The counts of the folded rows are never cut, also where a phone cuts the target short.
        const counts = await page.evaluate(() =>
          Array.from(document.querySelectorAll(".ai-turn-work .ai-turn-steps > details > summary")).flatMap((summary) => {
            const count = summary.querySelector(".k2b-chat-activity__meta");
            const target = summary.querySelector(".k2b-chat-activity__copy");
            if (!count) return [];
            const row = summary.getBoundingClientRect();
            const box = count.getBoundingClientRect();
            return [
              {
                text: count.textContent?.trim() ?? "",
                inside: box.left >= row.left && box.right <= row.right,
                cut: count.scrollWidth > count.clientWidth,
                targetCut: target ? target.scrollWidth > target.clientWidth : false,
              },
            ];
          }),
        );
        expect(counts.map(({ text, inside, cut }) => ({ text, inside, cut }))).toEqual([
          { text: de ? "2 Schritte" : "2 steps", inside: true, cut: false },
          { text: de ? "3-mal" : "3 times", inside: true, cut: false },
        ]);
        if (view.name === "phone") expect(counts[1]!.targetCut).toBe(true);
        await page.screenshot({ path: `/tmp/ai-work-flush-${view.name}-${theme}.png` });

        // The row opens in place to its three reads at the same left edge; nothing above it moves, and closing it restores the list.
        const repeatSummary = page.locator(".ai-turn-work .ai-turn-steps > details").nth(1).locator(":scope > summary");
        await repeatSummary.click();
        await frames(page);
        const opened = await rows();
        // The row grows downwards only: its own top, left, and width and every row above it stay.
        const top = (rows: typeof live.rows) => rows.slice(0, 3).map(({ box }) => box.slice(0, 3));
        expect(top(opened.rows)).toEqual(top(live.rows));
        // Rows name the file, never its path; the reads start on the group's text edge, a level below it.
        const file = path.slice(path.lastIndexOf("/") + 1);
        expect(opened.rows.some(({ text }) => text.includes(path))).toBe(false);
        const parts = opened.rows.filter(({ text }) => text.includes(file)).slice(1);
        expect(parts).toHaveLength(3);
        expect(parts.map(({ left }) => left)).toEqual([live.line + 24, live.line + 24, live.line + 24]);
        expect(opened.overflowX).toBeLessThanOrEqual(0);
        await page.screenshot({ path: `/tmp/ai-work-repeat-open-${view.name}-${theme}.png` });
        await repeatSummary.click();
        await frames(page);
        expect((await rows()).rows).toEqual(live.rows);

        // The turn ends: its history shows the same rows in the same places.
        await emit(page, {
          ...base,
          seq: seq++,
          type: "turn_finished",
          status: "completed",
          error: null,
          messages: [
            request,
            storedMessage(11, "turn", {
              role: "assistant",
              content: calls.slice(0, 2).map((call) => ({ type: "tool_call" as const, id: call.callId, name: call.name, args: call.args })),
            }),
            ...calls.slice(0, 2).map((call, index) =>
              storedMessage(12 + index, "turn", {
                role: "tool_result",
                callId: call.callId,
                name: call.name,
                result: call.result,
                isError: false,
              }),
            ),
            storedMessage(14, "turn", {
              role: "assistant",
              content: [
                { type: "text", text: "I read the file in parts." },
                ...calls.slice(2).map((call) => ({ type: "tool_call" as const, id: call.callId, name: call.name, args: call.args })),
              ],
            }),
            ...calls.slice(2).map((call, index) =>
              storedMessage(15 + index, "turn", {
                role: "tool_result",
                callId: call.callId,
                name: call.name,
                result: call.result,
                isError: false,
              }),
            ),
            storedMessage(
              20,
              "turn",
              { role: "assistant", content: [{ type: "text", text: "Here is the report." }] },
              { loopDoneReason: "stop", createdAt: "2026-10-07T10:00:00.000Z" },
            ),
          ],
        });
        await frames(page);
        const history = await rows();
        expect(history.rows.map(({ text, left }) => ({ text, left }))).toEqual(live.rows.map(({ text, left }) => ({ text, left })));
      } finally {
        await context.close();
      }
    }, 60_000);

for (const width of [1440, 390])
  test(`a decision line at the end of the chat is one row with its action as a real small button at the right (${width})`, async () => {
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    try {
      const page = await context.newPage();
      await page.goto(`http://127.0.0.1:${server.port}/?lang=de&theme=light`);
      await page.waitForFunction(() => typeof (window as unknown as { emit?: unknown }).emit === "function");
      const decision = storedMessage(
        1,
        "decision",
        { role: "assistant", content: [{ type: "text", text: "Jana Probe hat Version 5 freigegeben." }] },
        {
          loopId: null,
          meta: {
            codeDecision: {
              codeId: "c_info01",
              versionId: "66666666-6666-4666-8666-666666666666",
              number: 5,
              outcome: "approved",
              person: { id: null, name: "Jana Probe" },
              anchor: "code-version-66666666-6666-4666-8666-666666666666",
            },
          },
        },
      );
      // Cloud writes the line outside any turn; the projection takes it like a finished turn's saved message.
      await emit(page, { ...base, seq: 1, type: "turn_started", modelId: "m", providerModel: "m", blocks: [] });
      await emit(page, { ...base, seq: 2, type: "turn_finished", status: "completed", error: null, messages: [decision] });
      const line = page.locator(".ai-code-decision-line");
      await line.waitFor();
      // The activity lends only its place: no second sign, the line fills the row.
      expect(await line.locator(".k2b-chat-activity__leading").isVisible()).toBe(false);
      const action = line.getByRole("button", { name: "Zur Karte" });
      const look = await action.evaluate((node) => {
        const style = getComputedStyle(node);
        return { border: style.borderTopWidth, background: style.backgroundColor, height: Math.round(node.getBoundingClientRect().height) };
      });
      expect(look.border).not.toBe("0px");
      expect(look.background).not.toBe("rgba(0, 0, 0, 0)");
      expect(look.height).toBeGreaterThanOrEqual(28);
      const right = await page.evaluate(() => {
        const row = document.querySelector(".ai-code-decision-line")!.getBoundingClientRect();
        const button = document.querySelector(".ai-code-decision-line .k2b-button")!.getBoundingClientRect();
        return Math.round(row.right - button.right);
      });
      expect(right).toBeLessThanOrEqual(8);
      mkdirSync("/tmp/gustav-code-chat-shots-8", { recursive: true });
      await page.screenshot({ path: `/tmp/gustav-code-chat-shots-8/ereigniszeile-chat-light-${width}.png` });
    } finally {
      await context.close();
    }
  }, 60_000);

for (const width of [1440, 390])
  test(`Gustav writing Code shows no source, no file name and no line, and the work line keeps its height (${width})`, async () => {
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    try {
      const page = await context.newPage();
      await page.goto(`http://127.0.0.1:${server.port}/?lang=de&theme=light`);
      await page.waitForFunction(() => typeof (window as unknown as { emit?: unknown }).emit === "function");
      const source = Array.from({ length: 30 }, (_, index) =>
        index === 0 ? 'import { app, spaces } from "@sdk";' : `  await spaces.space("sp_team").task.create({ title: "Aufgabe ${index}" });`,
      ).join("\n");
      const write = { id: "tool-write", kind: "tool" as const, callId: "write", name: "code_write" };
      await emit(page, { ...base, seq: 1, type: "turn_started", modelId: "m", providerModel: "m", blocks: [] });
      await emit(page, {
        ...base,
        seq: 2,
        type: "block_set",
        block: {
          ...write,
          status: "running",
          args: { path: "code.ts", content: source },
          liveArgs: { omittedLines: { path: 0, content: 0 } },
        },
      });
      await settled(page, ".ai-turn-work");
      const work = page.locator(".ai-turn-work > summary");
      expect(await work.innerText()).toContain("Schreibt die Änderung");
      expect(await work.innerText()).not.toContain("code.ts");
      const running = await work.evaluate((node) => node.getBoundingClientRect().height);
      await work.click();
      await frames(page);
      await page.locator(".ai-turn-steps .k2b-chat-activity").first().locator("summary").first().click();
      await frames(page);
      expect(await page.locator(".ai-code-step__source, .k2b-content-code-display, details.ai-code-step__raw").count()).toBe(0);
      await emit(page, {
        ...base,
        seq: 3,
        type: "block_set",
        block: { ...write, status: "completed", args: { codeId: "c_1234", path: "code.ts", content: source }, result: { version: 1 } },
      });
      await settled(page, ".ai-turn-work");
      // The work line is as high running as finished: the building blocks below it never move.
      expect(await work.evaluate((node) => node.getBoundingClientRect().height)).toBe(running);
      const shown = await page.locator(".ai-turn").first().innerText();
      for (const pattern of [/code\.tsx?/, /[\w./-]+\.[a-z]{1,8}:\d+/, /sp_team/, /spaces\.task\.create/, /"version"/])
        expect(shown).not.toMatch(pattern);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    } finally {
      await context.close();
    }
  }, 60_000);

for (const width of [1440, 390])
  test(`a check's notices and the tried examples stand in the conversation as words, with a result word of fixed width (${width})`, async () => {
    const context = await browser.newContext({ viewport: { width, height: 1100 }, reducedMotion: "reduce" });
    try {
      const page = await context.newPage();
      await page.goto(`http://127.0.0.1:${server.port}/?lang=de&theme=light`);
      await page.waitForFunction(() => typeof (window as unknown as { emit?: unknown }).emit === "function");
      await emit(page, { ...base, seq: 1, type: "turn_started", modelId: "m", providerModel: "m", blocks: [] });
      const check = { id: "tool-check", kind: "tool" as const, callId: "check", name: "code_check", args: { codeId: "c_1234" } };
      await emit(page, {
        ...base,
        seq: 2,
        type: "block_set",
        block: {
          ...check,
          status: "completed",
          result: {
            version: 1,
            result: {
              ok: true,
              diagnostics: [],
              warnings: [
                { code: "code_route_unchecked", message: "Diese Seite prüft c.user nicht.", file: "code.ts", line: 12, column: 1 },
              ],
            },
            manifest: null,
            permissions: [
              {
                operation: "spaces.task.create",
                target: { type: "spaces.space", id: "sp_team" },
                title: "Team",
                typeTitle: "Space",
                own: false,
                file: "code.ts",
                line: 2,
                status: "new",
              },
            ],
            words: {
              notices: [
                {
                  severity: "warning",
                  text: "Die Seite „Rückruf bestätigen“ ist für alle Angemeldeten offen.",
                  consequence: "Jede Person in eurer Cloud kann sie aufrufen, nicht nur dein Team.",
                },
              ],
              mayDo: [{ text: "Aufgabe anlegen · Space", isNew: true }],
            },
          },
        },
      });
      const example = (name: string, ok: boolean) => ({
        name,
        modelLabel: "✦",
        state: ok ? "succeeded" : "failed",
        status: ok ? "Erfolgreich" : "Fehlgeschlagen",
        sentence: ok ? "Aufgabe anlegen · 1 im Beispiel erfolgreich" : "Weicht von der Erwartung ab",
        differences: ok
          ? []
          : [{ subject: "Aufrufe", expected: "Keine Aufrufe aufgezeichnet", actual: "Datei ablegen · 1 im Beispiel erfolgreich" }],
      });
      const test = { id: "tool-test", kind: "tool" as const, callId: "test", name: "code_test", args: { codeId: "c_1234" } };
      await emit(page, {
        ...base,
        seq: 3,
        type: "block_set",
        block: {
          ...test,
          status: "completed",
          result: {
            version: 1,
            mode: "test",
            ok: false,
            error: null,
            diagnostics: [],
            cases: [
              { name: "Montag", file: "test/montag.json", ok: true, runs: [] },
              { name: "Leere Woche", file: "test/leer.json", ok: false, runs: [] },
            ],
            words: {
              notices: [],
              examples: {
                passed: 1,
                total: 2,
                summary: "1 von 2 Beispielen erfolgreich",
                explanation: "Erfolgreich heißt: Die Automation hat getan, was Gustav für den Fall erwartet hat.",
                items: [example("Lieferavis mit Lieferschein im Anhang", true), example("Lieferavis ohne Anhang", false)],
              },
            },
          },
        },
      });
      await settled(page, ".ai-turn-work");
      const turn = page.locator(".ai-turn").first();
      // Both stand in the conversation without opening anything.
      expect(await turn.locator(".k2b-notice-card").count()).toBe(1);
      expect(await turn.locator(".k2b-notice-card").innerText()).toContain("Folge: Jede Person in eurer Cloud");
      const examples = turn.locator(".ai-code-examples");
      expect(await examples.innerText()).toContain("1 von 2 erfolgreich");
      expect(await examples.innerText()).toContain("Erwartet");
      // The result word has the width of the longest one, so the text beside it starts and ends at one edge.
      const statuses = await examples
        .locator(".ai-code-examples__status")
        .evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().width));
      expect(Math.min(...statuses)).toBeGreaterThanOrEqual(120);
      const names = await examples
        .locator(".ai-code-examples__name")
        .evaluateAll((nodes) => nodes.map((node) => Math.round(node.getBoundingClientRect().right)));
      expect(new Set(names).size).toBe(1);
      const shown = await turn.innerText();
      for (const pattern of [/code\.tsx?/, /[\w./-]+\.[a-z]{1,8}:\d+/, /sp_team/, /code_[a-z_]+/, /test\/\S+\.json/, /\$\.calls/])
        expect(shown).not.toMatch(pattern);
      await page.locator(".ai-turn-work > summary").click();
      await frames(page);
      await page.locator(".ai-turn-steps .k2b-chat-activity", { hasText: "Prüft" }).last().locator("summary").first().click();
      await frames(page);
      expect(await page.locator(".ai-turn-steps").first().innerText()).toContain("Aufgabe anlegen · Space");
      expect(await page.locator("details.ai-code-step__raw").count()).toBe(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      mkdirSync("/tmp/gustav-code-chat-shots", { recursive: true });
      await page.screenshot({ path: `/tmp/gustav-code-chat-shots/code-steps-light-${width}.png`, fullPage: true });
    } finally {
      await context.close();
    }
  }, 60_000);

/** What a model writes between two steps: paragraphs, a list and a code block, far longer than three lines. */
const longStatus = [
  "The check passed. Before I write the test, I compare the delivery notes with the orders, because the import marks a note as done only when every line matched an order.",
  "- Notes without an order stay open.\n- Notes with a different amount get a remark.\n- Duplicates are skipped.",
  "```\nnotes.filter((note) => note.lines.every(matches))\n```",
  "Then I run the examples again and submit the new version.",
].join("\n\n");
const tool = (index: number, status: "running" | "completed") => ({
  id: `tool-${index}`,
  kind: "tool" as const,
  callId: `call-${index}`,
  name: "read_file",
  args: { path: `/notes-${index}.json` },
  status,
  ...(status === "completed" ? { result: "{}" } : {}),
});
/** The clamped text's markdown block, its chevron, and the line height it clamps by, in viewport pixels. */
const clampState = (page: Page, scope: string) =>
  page.$$eval(scope, (nodes) => {
    // Earlier answers have their own text place; the newest turn's is last.
    const node = nodes.at(-1)!;
    const block = node.querySelector<HTMLElement>(".ai-turn-clamp > .assistant-markdown-block")!;
    const toggle = node.querySelector<HTMLElement>(".ai-turn-clamp__toggle");
    const box = (element: Element | null) => {
      const rect = element?.getBoundingClientRect();
      return rect ? [rect.left, rect.top, rect.width, rect.height].map(Math.round) : null;
    };
    return {
      height: Math.round(block.getBoundingClientRect().height),
      full: block.scrollHeight,
      lineHeight: Number.parseFloat(getComputedStyle(block).lineHeight),
      toggle: box(toggle),
      text: box(node),
      expanded: toggle?.getAttribute("aria-expanded") ?? null,
      controls: toggle?.getAttribute("aria-controls") === block.id && block.id !== "",
      label: toggle?.getAttribute("aria-label") ?? null,
    };
  });
const fillConversation = async (page: Page, from: number) => {
  let seq = from;
  for (let index = 0; index < 4; index++) {
    const user = storedMessage(100 + index * 2, `old-${index}`, { role: "user", content: [{ type: "text", text: `Question ${index}` }] });
    const answer = storedMessage(101 + index * 2, `old-${index}`, {
      role: "assistant",
      content: [{ type: "text", text: "A longer earlier answer that takes a few lines in the conversation. ".repeat(6) }],
    });
    await emit(page, { ...base, seq: seq++, type: "message_saved", message: user });
    await emit(page, { ...base, seq: seq++, type: "message_saved", message: answer });
  }
  const request = storedMessage(200, "turn", { role: "user", content: [{ type: "text", text: "Import the delivery notes" }] });
  await emit(page, { ...base, seq: seq++, type: "message_saved", message: request });
  return seq;
};

for (const view of [
  { name: "desktop", width: 1280, height: 800, touch: false },
  { name: "phone", width: 390, height: 844, touch: true },
] as const)
  for (const theme of ["light", "dark"] as const)
    test(`a long text between steps shows three lines, and its chevron opens and closes it in place (${view.name}, ${theme})`, async () => {
      mkdirSync("/tmp/chat-steps-shots", { recursive: true });
      const context = await browser.newContext({
        viewport: { width: view.width, height: view.height },
        isMobile: view.touch,
        hasTouch: view.touch,
        reducedMotion: "reduce",
      });
      try {
        const page = await context.newPage();
        await page.addInitScript(pinPageDate, testNow);
        await page.goto(`http://127.0.0.1:${server.port}/?lang=de&theme=${theme}`);
        await emit(page, { ...base, seq: 1, type: "turn_started", modelId: "m", providerModel: "m", blocks: [] });
        let seq = await fillConversation(page, 2);
        await emit(page, { ...base, seq: seq++, type: "block_set", block: tool(1, "completed") });
        await emit(page, { ...base, seq: seq++, type: "block_delta", blockId: "text-1", blockKind: "text", delta: longStatus });
        // Trailing, it may still be the answer: whole, without a chevron.
        const place = ".ai-turn__text";
        let state = await clampState(page, place);
        expect(state.toggle).toBeNull();
        expect(state.height).toBe(state.full);
        expect(state.height).toBeGreaterThan(5 * state.lineHeight);

        // The next step starts: the text turns quiet, shows three lines, and the chevron says what it does.
        await emit(page, { ...base, seq: seq++, type: "block_set", block: tool(2, "running") });
        await settled(page, ".k2b-chat-timeline__content");
        state = await clampState(page, place);
        expect(state.height).toBeCloseTo(3 * state.lineHeight, 0);
        expect(state.full).toBeGreaterThan(state.height);
        expect([state.expanded, state.controls, state.label]).toEqual(["false", true, "Ganzen Text zeigen"]);
        if (theme === "light") await page.screenshot({ path: `/tmp/chat-steps-shots/after-status-clamped-${view.width}.png` });
        const closed = { state, work: await viewportBox(page, ".ai-turn-work") };

        // Opening shows the whole text below its first lines; nothing above it and the chevron move.
        await page.locator(`${place} .ai-turn-clamp__toggle`).last().click();
        await settled(page, ".k2b-chat-timeline__content");
        state = await clampState(page, place);
        expect([state.expanded, state.label]).toEqual(["true", "Weniger zeigen"]);
        expect(state.height).toBe(state.full);
        expect(state.toggle).toEqual(closed.state.toggle);
        expect(state.text?.slice(0, 3)).toEqual(closed.state.text?.slice(0, 3));
        expect(await viewportBox(page, ".ai-turn-work")).toEqual(closed.work);
        if (theme === "light") await page.screenshot({ path: `/tmp/chat-steps-shots/after-status-open-${view.width}.png` });

        // The keyboard closes it again from the same place.
        await page.locator(`${place} .ai-turn-clamp__toggle`).last().focus();
        await page.keyboard.press("Enter");
        await settled(page, ".k2b-chat-timeline__content");
        expect(await clampState(page, place)).toEqual(closed.state);
        expect((await layout(page)).overflowX).toBeLessThanOrEqual(0);
      } finally {
        await context.close();
      }
    }, 30_000);

for (const view of [
  { name: "desktop", width: 1280, height: 800, touch: false },
  { name: "phone", width: 390, height: 844, touch: true },
] as const)
  test(`a short status that replaces a long one leaves no empty space, and the conversation stays at its end (${view.name})`, async () => {
    const context = await browser.newContext({
      viewport: { width: view.width, height: view.height },
      isMobile: view.touch,
      hasTouch: view.touch,
      reducedMotion: "reduce",
    });
    try {
      const page = await context.newPage();
      await page.addInitScript(pinPageDate, testNow);
      await page.goto(`http://127.0.0.1:${server.port}/?lang=de&theme=light`);
      await emit(page, { ...base, seq: 1, type: "turn_started", modelId: "m", providerModel: "m", blocks: [] });
      let seq = await fillConversation(page, 2);
      await emit(page, { ...base, seq: seq++, type: "block_set", block: tool(1, "completed") });
      await emit(page, { ...base, seq: seq++, type: "block_delta", blockId: "text-1", blockKind: "text", delta: longStatus });
      await emit(page, { ...base, seq: seq++, type: "block_set", block: tool(2, "completed") });
      await emit(page, {
        ...base,
        seq: seq++,
        type: "block_delta",
        blockId: "text-2",
        blockKind: "text",
        delta: "Der Check ist erfolgreich. Jetzt der Test.",
      });
      await emit(page, { ...base, seq: seq++, type: "block_set", block: tool(3, "running") });
      await settled(page, ".k2b-chat-timeline__content");
      await settled(page, ".k2b-chat-timeline__content");
      if (view.width === 1280) await page.screenshot({ path: "/tmp/chat-steps-shots/after-replaced-1280.png" });
      const space = await page.evaluate(() => {
        const place = Array.from(document.querySelectorAll<HTMLElement>(".ai-turn__text")).at(-1)!;
        const block = place.querySelector<HTMLElement>(".assistant-markdown-block")!;
        const viewport = document.querySelector<HTMLElement>(".k2b-chat-timeline__viewport")!;
        return {
          below: place.getBoundingClientRect().bottom - block.getBoundingClientRect().bottom,
          lineHeight: Number.parseFloat(getComputedStyle(block).lineHeight),
          fromEnd: viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight,
          textBottom: block.getBoundingClientRect().bottom,
          viewportBottom: viewport.getBoundingClientRect().bottom,
        };
      });
      // At most the two lines a three-line status would take stay reserved, not the long text's height.
      expect(space.below).toBeLessThanOrEqual(2 * space.lineHeight + 1);
      // The reader stays at the end and sees the new status near the bottom, not an empty view.
      expect(space.fromEnd).toBeLessThanOrEqual(1);
      expect(space.viewportBottom - space.textBottom).toBeLessThan(8 * space.lineHeight);
      expect(await page.locator(".ai-turn__text").last().innerText()).toBe("Der Check ist erfolgreich. Jetzt der Test.");
    } finally {
      await context.close();
    }
  }, 30_000);

test("the final answer shows whole, and a long quiet text that becomes it unfolds below its first lines", async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });
  try {
    const page = await context.newPage();
    await page.addInitScript(pinPageDate, testNow);
    await page.goto(`http://127.0.0.1:${server.port}/?lang=en&theme=light`);
    await emit(page, { ...base, seq: 1, type: "turn_started", modelId: "m", providerModel: "m", blocks: [] });
    const request = storedMessage(10, "turn", { role: "user", content: [{ type: "text", text: "Import the delivery notes" }] });
    await emit(page, { ...base, seq: 2, type: "message_saved", message: request });
    await emit(page, { ...base, seq: 3, type: "block_set", block: tool(1, "completed") });
    await emit(page, { ...base, seq: 4, type: "block_delta", blockId: "text-1", blockKind: "text", delta: longStatus });
    await emit(page, { ...base, seq: 5, type: "block_set", block: tool(2, "running") });
    await settled(page, ".k2b-chat-timeline__content");
    const before = await clampState(page, ".ai-turn__text");
    expect(before.toggle).not.toBeNull();
    const work = await viewportBox(page, ".ai-turn-work");

    // The turn ends without another text: it is the final message, whole and without a chevron, below the same top.
    await emit(page, {
      ...base,
      seq: 6,
      type: "turn_finished",
      status: "completed",
      error: null,
      messages: [
        request,
        storedMessage(11, "turn", {
          role: "assistant",
          content: [{ type: "tool_call", id: "call-1", name: "read_file", args: tool(1, "completed").args }],
        }),
        storedMessage(12, "turn", { role: "tool_result", callId: "call-1", name: "read_file", result: "{}", isError: false }),
        storedMessage(13, "turn", {
          role: "assistant",
          content: [
            { type: "text", text: longStatus },
            { type: "tool_call", id: "call-2", name: "read_file", args: tool(2, "completed").args },
          ],
        }),
        storedMessage(
          14,
          "turn",
          { role: "tool_result", callId: "call-2", name: "read_file", result: "{}", isError: false },
          { loopDoneReason: "stop", createdAt: "2026-10-07T10:00:00.000Z" },
        ),
      ],
    });
    await settled(page, ".k2b-chat-timeline__content");
    const after = await clampState(page, ".ai-turn__text");
    expect(after.toggle).toBeNull();
    expect(after.height).toBe(after.full);
    expect(after.height).toBeGreaterThan(5 * after.lineHeight);
    expect(after.text?.[1]).toBe(before.text?.[1]);
    expect(await viewportBox(page, ".ai-turn-work")).toEqual(work);
    expect(await page.locator(".ai-turn__text").evaluate((node: HTMLElement) => node.style.minHeight)).toBe("");
  } finally {
    await context.close();
  }
}, 30_000);

test("each text in the expanded work is a step of its own whose card holds the whole text, and the work line stays put", async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });
  try {
    const page = await context.newPage();
    await page.addInitScript(pinPageDate, testNow);
    await page.goto(`http://127.0.0.1:${server.port}/?lang=en&theme=light`);
    await emit(page, { ...base, seq: 1, type: "turn_started", modelId: "m", providerModel: "m", blocks: [] });
    const request = storedMessage(10, "turn", { role: "user", content: [{ type: "text", text: "Import the delivery notes" }] });
    await emit(page, { ...base, seq: 2, type: "message_saved", message: request });
    await emit(page, { ...base, seq: 3, type: "block_set", block: tool(1, "completed") });
    await emit(page, { ...base, seq: 4, type: "block_delta", blockId: "text-1", blockKind: "text", delta: longStatus });
    await emit(page, { ...base, seq: 5, type: "block_set", block: tool(2, "completed") });
    await emit(page, { ...base, seq: 6, type: "block_delta", blockId: "text-2", blockKind: "text", delta: "Both files are read." });
    await emit(page, { ...base, seq: 7, type: "block_set", block: tool(3, "running") });
    await settled(page, ".ai-turn-work");
    const summary = await viewportBox(page, ".ai-turn-work > summary");
    await page.locator(".ai-turn-work > summary").click();
    await page.locator(".ai-turn-steps").waitFor();
    // The text is no paragraph and no "Note on this step" line any more: one row, "Thought it over", like every step.
    expect(await page.locator(".ai-turn-steps .ai-turn-note__toggle").count()).toBe(0);
    const note = page.locator(".ai-turn-steps > .k2b-chat-activity", { hasText: "Thought it over" }).first();
    expect((await note.locator(".k2b-chat-activity__row").boundingBox())!.height).toBe(32);
    const rows = () =>
      page.locator(".ai-turn-work .k2b-chat-activity__row").evaluateAll((nodes) =>
        nodes.map((node) => {
          const rect = node.getBoundingClientRect();
          return [rect.top, rect.left, rect.width, rect.height];
        }),
      );
    const before = await rows();
    // A resting pointer opens the card of a step without actions.
    await hoverInPlace(note.getByRole("button", { name: "Details: Thought it over" }));
    const card = page.locator(".k2b-hover-card:popover-open");
    await card.waitFor();
    // The whole text, also its last sentence; the card's body scrolls a long one.
    expect(await card.innerText()).toContain(longStatus.trim().split("\n").at(-1)!.trim().slice(-40));
    expect(await rows()).toEqual(before);
    expect(await viewportBox(page, ".ai-turn-work > summary")).toEqual(summary);
    await page.keyboard.press("Escape");
    await card.waitFor({ state: "hidden" });
    await settled(page, ".ai-turn-work");
    expect(await rows()).toEqual(before);
  } finally {
    await context.close();
  }
}, 30_000);

test("a long list opens on its newest six steps, and while it is open a new step adds a row and removes none", async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" });
  try {
    const page = await context.newPage();
    await page.addInitScript(pinPageDate, testNow);
    await page.goto(`http://127.0.0.1:${server.port}/?lang=en&theme=light`);
    await emit(page, { ...base, seq: 1, type: "turn_started", modelId: "m", providerModel: "m", blocks: [] });
    const request = storedMessage(10, "turn", { role: "user", content: [{ type: "text", text: "Import the delivery notes" }] });
    await emit(page, { ...base, seq: 2, type: "message_saved", message: request });
    let seq = 3;
    for (let index = 1; index <= 8; index++) await emit(page, { ...base, seq: seq++, type: "block_set", block: tool(index, "completed") });
    await emit(page, { ...base, seq: seq++, type: "block_set", block: tool(9, "running") });
    await page.locator(".ai-turn-work > summary").click();
    await page.locator(".ai-turn-steps").waitFor();
    const earlier = page.locator(".ai-turn-steps__earlier > summary");
    const shown = () =>
      page.locator(".ai-turn-work > .k2b-chat-activity__body > .ai-turn-steps > .k2b-chat-activity:not(.ai-turn-steps__earlier)");
    expect(await earlier.innerText()).toBe("Show 3 earlier steps");
    expect(await shown().count()).toBe(6);
    const rows = () =>
      shown().evaluateAll((nodes) =>
        nodes.map((node) => {
          const rect = node.getBoundingClientRect();
          return [node.textContent, Math.round(rect.top), Math.round(rect.height)];
        }),
      );
    const before = await rows();
    // A new step while the list is open: one more row at the end, none drops out, the earlier row stays as it was.
    await emit(page, { ...base, seq: seq++, type: "block_set", block: tool(9, "completed") });
    await emit(page, { ...base, seq: seq++, type: "block_set", block: tool(10, "running") });
    await page.waitForFunction(() => document.querySelectorAll(".ai-turn-work .ai-turn-steps > .k2b-chat-activity").length === 8);
    const after = await rows();
    expect(after).toHaveLength(7);
    expect(after.slice(0, 6).map(([, top, height]) => [top, height])).toEqual(before.map(([, top, height]) => [top, height]));
    expect(await earlier.innerText()).toBe("Show 3 earlier steps");
    // The earlier steps open in place.
    await earlier.click();
    await page.waitForFunction(() => document.querySelectorAll(".ai-turn-steps__earlier .k2b-chat-activity").length === 3);
    // The next opening shows the newest six again.
    await page.locator(".ai-turn-work > summary").click();
    await page.waitForFunction(() => document.querySelector(".ai-turn-steps") === null);
    await page.locator(".ai-turn-work > summary").click();
    await page.locator(".ai-turn-steps").first().waitFor();
    expect(await earlier.innerText()).toBe("Show 4 earlier steps");
    expect(await shown().count()).toBe(6);
  } finally {
    await context.close();
  }
}, 30_000);

test("a link in the visible lines keeps a clamped text closed, and one in the hidden part opens it and stays in view", async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 700 }, reducedMotion: "reduce" });
  try {
    const page = await context.newPage();
    await page.addInitScript(pinPageDate, testNow);
    await page.goto(`http://127.0.0.1:${server.port}/?lang=en&theme=light`);
    await emit(page, { ...base, seq: 1, type: "turn_started", modelId: "m", providerModel: "m", blocks: [] });
    let seq = await fillConversation(page, 2);
    const text = `See [the import guide](https://example.com/guide) first.\n\n${longStatus}\n\nDetails are in [the order list](https://example.com/orders).`;
    await emit(page, { ...base, seq: seq++, type: "block_set", block: tool(1, "completed") });
    await emit(page, { ...base, seq: seq++, type: "block_delta", blockId: "text-1", blockKind: "text", delta: text });
    await emit(page, { ...base, seq: seq++, type: "block_set", block: tool(2, "running") });
    await settled(page, ".k2b-chat-timeline__content");
    const place = page.locator(".ai-turn__text").last();
    const toggle = place.locator(".ai-turn-clamp__toggle");

    await place.getByRole("link", { name: "the import guide" }).focus();
    await settled(page, ".k2b-chat-timeline__content");
    expect(await toggle.getAttribute("aria-expanded")).toBe("false");

    const hidden = place.getByRole("link", { name: "the order list" });
    await hidden.focus();
    await page.waitForFunction(() => {
      const link = document.querySelector('a[href="https://example.com/orders"]')!;
      const viewport = document.querySelector(".k2b-chat-timeline__viewport")!.getBoundingClientRect();
      const box = link.getBoundingClientRect();
      return box.top >= viewport.top && box.bottom <= viewport.bottom;
    });
    expect(await toggle.getAttribute("aria-expanded")).toBe("true");
    expect(await page.evaluate(() => document.activeElement?.getAttribute("href"))).toBe("https://example.com/orders");
  } finally {
    await context.close();
  }
}, 30_000);

describe("a step's card", () => {
  const sendLost = {
    ...actionFixtures("de").mail!.block,
    id: "tool-send",
    kind: "tool" as const,
    callId: "send",
    name: "mail__action__send",
    args: {},
    status: "failed" as const,
    isError: true,
    result: "ACTION_OUTCOME_UNKNOWN: The Action response was lost.",
  };
  for (const view of [
    { name: "desktop", width: 1280, height: 800, touch: false },
    { name: "phone", width: 390, height: 844, touch: true },
  ])
    test(`says in meta that Cloud could not see a step's outcome, and offers Check status only on a press or Enter (${view.name})`, async () => {
      const context = await browser.newContext({
        viewport: { width: view.width, height: view.height },
        hasTouch: view.touch,
        isMobile: view.touch,
        reducedMotion: "reduce",
      });
      try {
        const page = await context.newPage();
        const errors = pageErrors(page);
        await page.addInitScript(pinPageDate, testNow);
        await page.goto(`http://127.0.0.1:${server.port}/?lang=de&theme=light`);
        await emit(page, { ...base, seq: 1, type: "turn_started", modelId: "m", providerModel: "m", blocks: [] });
        await emit(page, { ...base, seq: 2, type: "block_set", block: sendLost });
        await emit(page, { ...base, seq: 3, type: "block_delta", blockId: "text-1", blockKind: "text", delta: "Fertig." });
        await page.locator(".ai-turn-work > summary").click();
        await page.locator(".ai-turn-steps").waitFor();
        await settled(page, ".ai-turn-work");
        const step = page.locator(".ai-turn-steps > .k2b-chat-activity").first();
        const meta = step.locator(".k2b-chat-activity__meta");
        expect(await meta.innerText()).toBe("Ausgang unklar");
        expect(await meta.getAttribute("data-tone")).toBe("warning");
        const info = step.getByRole("button", { name: /^Details: / });
        expect(await info.getAttribute("aria-haspopup")).toBe("dialog");
        const card = page.locator(".k2b-hover-card:popover-open");
        if (view.touch) {
          // A tap opens the card as a sheet from below.
          await info.tap();
          await card.waitFor();
          expect(await card.getAttribute("data-sheet")).toBe("");
        } else {
          // A resting pointer opens no card with an action; Enter does, and the focus moves in.
          await info.hover();
          await page.waitForTimeout(700); // fixed wait: nothing may open, so there is no event to await
          expect(await card.count()).toBe(0);
          await info.focus();
          await page.keyboard.press("Enter");
          await card.waitFor();
        }
        expect(await card.innerText()).toContain("Ob das geschehen ist, steht nicht fest.");
        await card.getByRole("button", { name: "Stand prüfen" }).click();
        await page.waitForFunction(() => (window as unknown as { checks: string[] }).checks.length === 1);
        // The check found it done: the card says so, the row's outcome word is gone, and the focus stayed in the card.
        await card.getByText("Geprüft: Es ist geschehen.").waitFor();
        expect(await meta.count()).toBe(0);
        expect(await page.evaluate(() => document.querySelector(".k2b-hover-card:popover-open")?.contains(document.activeElement))).toBe(
          true,
        );
        await page.keyboard.press("Escape");
        await page.waitForFunction(() => document.querySelector(".k2b-hover-card:popover-open") === null);
        expect(await info.evaluate((node) => node === document.activeElement)).toBe(true);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 30_000);

  test("of a step that waits for an approval leads to it", async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });
    try {
      const page = await context.newPage();
      await page.addInitScript(pinPageDate, testNow);
      await page.goto(`http://127.0.0.1:${server.port}/?lang=de&theme=light`);
      await emit(page, { ...base, seq: 1, type: "turn_started", modelId: "m", providerModel: "m", blocks: [] });
      await emit(page, { ...base, seq: 2, type: "block_set", block: tool(1, "completed") });
      await emit(page, {
        ...base,
        seq: 3,
        type: "block_set",
        block: {
          ...actionFixtures("de").mail!.block,
          id: "tool-run",
          callId: "run",
          status: "awaiting_approval",
        },
      });
      await page.locator(".ai-turn-work > summary").click();
      await page.locator(".ai-turn-steps").waitFor();
      const step = page.locator(".ai-turn-steps > .k2b-chat-activity", { has: page.locator('.k2b-chat-activity__meta[data-tone="ai"]') });
      expect(await step.locator(".k2b-chat-activity__meta").innerText()).toBe("Wartet auf Rückmeldung");
      await step.getByRole("button", { name: /^Details: / }).click();
      const card = page.locator(".k2b-hover-card:popover-open");
      await card.waitFor();
      await card.getByRole("button", { name: "Zur Freigabe" }).click();
      // The host lands on the question's anchor, the step's block id, with the landing of "Waiting for you".
      expect(await page.evaluate(() => (window as unknown as { shownQuestions: string[] }).shownQuestions)).toEqual(["tool-run"]);
    } finally {
      await context.close();
    }
  }, 30_000);
});

for (const language of ["de", "en"] as const)
  for (const width of [390, 1280])
    test(`a queue-skipped approval stays stopped after history reload (${language}, ${width}px)`, async () => {
      const context = await browser.newContext({ viewport: { width, height: 844 }, reducedMotion: "reduce" });
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(5_000);
        await page.addInitScript(pinPageDate, testNow);
        await page.goto(`http://127.0.0.1:${server.port}/?lang=${language}&theme=${language === "de" ? "dark" : "light"}`);
        const messages = [
          storedMessage(1, "turn", { role: "user", content: [{ type: "text", text: "Send the offer" }] }),
          storedMessage(
            2,
            "turn",
            {
              role: "assistant",
              content: [{ type: "tool_call", id: "send", name: "mail__action__send", args: {} }],
            },
            {
              loopDoneReason: "aborted",
              meta: {
                queueInterrupted: true,
                toolPresentations: {
                  send: {
                    kind: "capability",
                    appId: "mail",
                    appName: "Mail",
                    appIcon: "ti ti-mail",
                    title: language === "de" ? "E-Mail senden" : "Send email",
                    capabilityKind: "action",
                  },
                },
              },
            },
          ),
          storedMessage(3, "turn", {
            role: "tool_result",
            callId: "send",
            name: "mail__action__send",
            isError: true,
            reason: "not_run",
            result: { code: "QUEUE_INTERRUPTED", started: false, message: "Turn interrupted before this step ran." },
          }),
        ];
        await emit(page, { ...base, seq: 1, type: "turn_started", modelId: "m", providerModel: "m", blocks: [] });
        await emit(page, { ...base, seq: 2, type: "turn_finished", status: "aborted", error: null, messages });
        await settled(page, ".ai-turn");
        const outcome = await page.locator(".ai-turn__action .k2b-chat-outcome").innerText();
        expect(outcome).toContain(language === "de" ? "Die Antwort wurde angehalten." : "The response was stopped.");
        expect(outcome).not.toMatch(/abgelehnt|declined|denied|failed|fehlgeschlagen/i);
        expect(await page.locator(".k2b-chat-decision__answer").count()).toBe(0);
        expect(await page.evaluate(() => (window as unknown as { approvals: unknown[] }).approvals)).toEqual([]);
        expect((await layout(page)).overflowX).toBeLessThanOrEqual(0);
      } finally {
        await context.close();
      }
    }, 30_000);
