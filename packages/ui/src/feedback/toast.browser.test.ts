import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, BrowserContextOptions, Page } from "playwright";
import { launchBrowser, settled } from "../../test/browser";

// The rail moves into the top layer again for every new toast. Only a real engine resets scroll offsets and drops
// focus when nodes move, which is what a custom slot with a list and a focused control must survive. The stack's
// motion, hover, focus, and gestures need a real engine too.
const ui = resolve(import.meta.dir, "../..");
const css = readFileSync(resolve(ui, "dist/styles.css"), "utf8");
const entry = resolve(import.meta.dir, "toast.fixture.ts");
const fixture = `
import { isPointInsideToast, toast } from ${JSON.stringify(resolve(ui, "dist/browser/index.js"))};
window.toast = toast;
window.isPointInsideToast = isPointInsideToast;
`;
const build = await Bun.build({ entrypoints: [entry], files: { [entry]: fixture }, target: "browser", format: "iife" });
if (!build.success) throw new AggregateError(build.logs, "Could not bundle the toast fixture for the browser.");
const script = await build.outputs[0]!.text();

type ToastWindow = Window & {
  toast: typeof import("./toast").toast;
  isPointInsideToast: typeof import("./toast").isPointInsideToast;
  slot?: { dismiss: () => void };
  job?: ReturnType<typeof import("./toast").toast>;
};

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, 30_000);
afterAll(async () => {
  await browser?.close();
});

const open = async (options: BrowserContextOptions = {}): Promise<Page> => {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce", ...options })).newPage();
  page.setDefaultTimeout(5_000);
  await page.setContent(
    `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="k2b-ui"><button id="opener">Opener</button></body></html>`,
  );
  await page.addScriptTag({ content: script });
  return page;
};

/** Stops the page's time with Playwright's clock; the page keeps the browser's real animation frames, in which the stack lays out. */
const holdTime = async (page: Page) => {
  await page.clock.install({ time: new Date("2026-12-06T09:00:00Z") });
  await page.clock.pauseAt(new Date("2026-12-06T09:00:01Z"));
  await page.evaluate(() => {
    const builtins: unknown = Reflect.get(globalThis, "__pwClock")?.builtins;
    if (!builtins || typeof builtins !== "object") throw new Error("toast: Playwright's clock keeps no builtins");
    window.requestAnimationFrame = Reflect.get(builtins, "requestAnimationFrame");
    window.cancelAnimationFrame = Reflect.get(builtins, "cancelAnimationFrame");
  });
};

/** Waits until every toast has arrived in the stack. */
const arrived = (page: Page) =>
  page.waitForFunction(() => [...document.querySelectorAll(".k2b-toast")].every((card) => card.getAttribute("data-open") === "true"));

/** Each slot's place: its distance from the rail's edge and whether it is folded behind the front toast. */
const places = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("[data-k2b-toast-container] > .k2b-toast-slot:not([data-state='closing'])")].map((slot) => ({
      text: slot.querySelector(".k2b-toast__description")?.textContent ?? slot.textContent,
      bottom: Math.round(slot.getBoundingClientRect().bottom),
      top: Math.round(slot.getBoundingClientRect().top),
      behind: slot.hasAttribute("data-behind"),
    })),
  );

for (const width of [390, 1440]) {
  test(`at ${width}px the light stack keeps compact confirmations and actions distinct in either theme`, async () => {
    const page = await open({ viewport: { width, height: 844 } });
    try {
      await page.evaluate(() => {
        const { toast } = window as unknown as ToastWindow;
        (window as unknown as ToastWindow).job = toast.success("Kopiert", { duration: 60_000 });
        toast.error("Angebot für Versandkartons: Du hast nicht die erforderliche Berechtigung", {
          title: "1 von 1 Unterhaltungen fehlgeschlagen",
          action: { label: "Erneut versuchen", onClick: () => {} },
          duration: 0,
        });
      });
      await arrived(page);
      for (const theme of ["light", "dark"]) {
        await page.evaluate((theme) => {
          document.body.dataset.theme = theme;
        }, theme);
        await settled(page);
        const cards = page.locator(".k2b-toast");
        const [mini, full] = await cards.evaluateAll((elements) =>
          elements.map((card) => {
            const box = card.getBoundingClientRect();
            const style = getComputedStyle(card);
            const close = card.querySelector(".k2b-toast__close")!;
            return {
              compact: card.hasAttribute("data-compact"),
              background: style.backgroundColor,
              text: style.color,
              right: innerWidth - box.right,
              width: box.width,
              height: box.height,
              close: getComputedStyle(close).opacity,
            };
          }),
        );
        const common = { background: "rgb(255, 255, 255)", text: "rgb(27, 30, 36)", right: width === 390 ? 10 : 16 };
        expect(mini).toMatchObject({ ...common, compact: true, height: 38, close: "0" });
        expect(mini!.width).toBeLessThan(full!.width);
        expect(full).toMatchObject({ ...common, compact: false, width: width === 390 ? 370 : 345, close: "1" });
        const layout = await cards.last().evaluate((card) => {
          const content = card.querySelector(".k2b-toast__content")!.getBoundingClientRect();
          const close = card.querySelector(".k2b-toast__close")!.getBoundingClientRect();
          const action = card.querySelector(".k2b-toast__action")!;
          const box = action.getBoundingClientRect();
          return {
            underline: getComputedStyle(action).textDecorationLine,
            aligned: box.left === content.left && box.top > content.bottom,
            close: close.left >= content.right && close.top < content.top + 10,
            overflow: card.scrollWidth > card.clientWidth,
          };
        });
        expect(layout).toEqual({ underline: "underline", aligned: true, close: true, overflow: false });
      }
      const close = page.locator(".k2b-toast__close").first();
      await close.focus();
      await settled(page);
      expect(await close.evaluate((node) => getComputedStyle(node).opacity)).toBe("1");
      await page.evaluate(() => (window as unknown as ToastWindow).job!.update("Kopiert", { duration: 0 }));
      await settled(page);
      expect(await page.locator(".k2b-toast").first().getAttribute("data-compact")).toBeNull();
      expect(await close.evaluate((node) => document.activeElement === node)).toBe(true);
    } finally {
      await page.context().close();
    }
  }, 30_000);
}

test("a new toast keeps the scroll offset and the focus inside a custom slot", async () => {
  const page = await open();
  try {
    await page.evaluate(() => {
      const panel = document.createElement("section");
      const list = document.createElement("div");
      list.id = "list";
      list.style.cssText = "height:120px;overflow:auto";
      list.innerHTML = Array.from(
        { length: 30 },
        (_, i) => '<div style="height:40px">Row ' + i + ' <button type="button">Retry ' + i + "</button></div>",
      ).join("");
      panel.append(list);
      (window as unknown as ToastWindow).slot = (window as unknown as ToastWindow).toast.custom(panel);
      list.scrollTop = 200;
      list.querySelectorAll("button")[6]!.focus({ preventScroll: true });
    });
    const state = () =>
      page.evaluate(() => ({
        scrollTop: document.getElementById("list")!.scrollTop,
        focused: document.activeElement?.textContent,
        open: document.getElementById("list")!.closest("[data-k2b-toast-container]")!.matches(":popover-open"),
      }));
    expect(await state()).toEqual({ scrollTop: 200, focused: "Retry 6", open: true });
    await page.evaluate(() => (window as unknown as ToastWindow).toast("Link copied"));
    expect(await state()).toEqual({ scrollTop: 200, focused: "Retry 6", open: true });
  } finally {
    await page.context().close();
  }
}, 30_000);

test("all three messages are readable at rest, and pointing to one pauses every timer", async () => {
  const page = await open();
  try {
    // The toasts' 400 ms pass only when the test lets them, so a slow engine loses none before the pointer arrives.
    await holdTime(page);
    await page.evaluate(() => {
      const { toast } = window as unknown as ToastWindow;
      toast.success("Saved", { duration: 400 });
      toast("Link copied", { duration: 400 });
      toast("3 notes moved to the trash", { duration: 400, action: { label: "Undo", onClick: () => {}, variant: "ghost" } });
    });
    await arrived(page);
    await settled(page);
    const resting = await places(page);
    expect(resting.map((place) => place.behind)).toEqual([false, false, false]);
    expect(resting[0]!.bottom + 8).toBe(resting[1]!.top);
    expect(resting[1]!.bottom + 8).toBe(resting[2]!.top);
    const front = (await page.locator(".k2b-toast-slot").last().boundingBox())!;
    await page.mouse.move(front.x + front.width / 2, front.y + front.height / 2);
    await page.waitForFunction(() => document.querySelector("[data-k2b-toast-container]")?.getAttribute("data-expanded") === "true");
    await settled(page);
    const fanned = await places(page);
    expect(fanned).toEqual(resting);
    expect(
      await page.evaluate(() => [...document.querySelectorAll(".k2b-toast__close")].map((close) => getComputedStyle(close).opacity)),
    ).toEqual(["0", "0", "1"]);
    // Twice the toasts' 400 ms on screen, which the open stack must outlast.
    await page.clock.runFor(800);
    expect(await page.locator(".k2b-toast:not([data-closing])").count()).toBe(3);
    // The pointer crosses the gap between two toasts without folding the stack.
    await page.mouse.move(front.x + front.width - 44, fanned[1]!.bottom + 4);
    await settled(page);
    expect(await page.evaluate(() => document.querySelector("[data-k2b-toast-container]")?.getAttribute("data-expanded"))).toBe("true");
    await page.mouse.move(10, 10);
    await page.waitForFunction(() => document.querySelector("[data-k2b-toast-container]")?.getAttribute("data-expanded") === "false");
    // Folded again, the timers run on: their 400 ms, then the 200 ms in which each toast leaves, and a frame more.
    await page.clock.runFor(650);
    await page.waitForFunction(() => document.querySelectorAll(".k2b-toast").length === 0);
  } finally {
    await page.context().close();
  }
}, 30_000);

test("a toast lands clear of the control just pressed, and one under the resting pointer fans out only once it moves", async () => {
  const page = await open();
  try {
    // A reply's Send where Mail's stands at 1440 × 900: in the rail's corner, where its toast would stand at rest.
    await page.evaluate(() => {
      const send = document.createElement("button");
      send.id = "send";
      send.textContent = "Send";
      send.style.cssText = "position:fixed;right:30px;bottom:77px;width:96px;height:32px";
      send.addEventListener("click", () =>
        (window as unknown as ToastWindow).toast.error("The mail server does not answer.", {
          title: "Not sent",
          duration: 0,
          action: { label: "Try again", onClick: () => {} },
        }),
      );
      document.body.append(send);
    });
    const rail = page.locator("[data-k2b-toast-container]");
    await settled(page);
    const send = (await page.locator("#send").boundingBox())!;
    await page.mouse.click(send.x + send.width / 2, send.y + send.height / 2);
    await arrived(page);
    // fixed wait: WebKit reports the hover of a card that slid under a resting pointer only after a delay
    await page.waitForTimeout(600);
    await settled(page);
    const card = (await page.locator(".k2b-toast").boundingBox())!;
    // 8 px above Send, without covering it or hiding the close button
    expect(card.y + card.height + 8).toBeLessThanOrEqual(send.y + 0.5);
    expect(await rail.getAttribute("data-expanded")).toBe("false");
    expect(await page.evaluate(() => getComputedStyle(document.querySelector(".k2b-toast__close")!).opacity)).toBe("1");

    // A toast nobody pressed for lands at rest, also where the pointer rests; it holds the stack only after a move.
    await page.evaluate(() => (window as unknown as ToastWindow).toast.dismissAll());
    await page.waitForFunction(() => document.querySelectorAll(".k2b-toast").length === 0);
    await page.mouse.click(700, 450);
    await page.mouse.move(1300, 850);
    await page.evaluate(() => (window as unknown as ToastWindow).toast("Link copied", { duration: 0 }));
    await arrived(page);
    // fixed wait: as above, the late hover WebKit reports
    await page.waitForTimeout(600);
    await settled(page);
    const resting = (await page.locator(".k2b-toast").boundingBox())!;
    expect(resting.y).toBeLessThan(850);
    expect(resting.y + resting.height).toBeGreaterThan(850);
    expect(await rail.getAttribute("data-expanded")).toBe("false");
    await page.mouse.move(1302, 850);
    await page.waitForFunction(() => document.querySelector("[data-k2b-toast-container]")?.getAttribute("data-expanded") === "true");
  } finally {
    await page.context().close();
  }
}, 30_000);

test("the last toast fades in place and the empty rail closes without moving through the page", async () => {
  const page = await open({ reducedMotion: "no-preference" });
  try {
    await page.evaluate(() => (window as unknown as ToastWindow).toast("Message copied", { duration: 0 }));
    await arrived(page);
    const rail = page.locator("[data-k2b-toast-container]");
    const before = await rail.boundingBox();
    if (!before) throw new Error("The toast rail did not appear");
    await page.evaluate(() => (window as unknown as ToastWindow).toast.dismissAll());
    // Measure on the next painted frame while the card is leaving, before the removal timer fires.
    const leaving = await rail.evaluate(async (element) => {
      await new Promise(requestAnimationFrame);
      const { x, y, width, height } = element.getBoundingClientRect();
      return { x, y, width, height };
    });
    expect(leaving).toEqual(before);
    await rail.waitFor({ state: "hidden" });
    await page.waitForFunction(() => !document.documentElement.style.getPropertyValue("--k2-stack-rail"));
  } finally {
    await page.context().close();
  }
});

test("a lifted stack stays whole in the window when the window shrinks: it falls back to its place at rest", async () => {
  const page = await open();
  try {
    await page.evaluate(() => {
      const save = document.createElement("button");
      save.id = "save";
      save.textContent = "Save";
      save.style.cssText = "position:fixed;right:30px;bottom:260px;width:96px;height:32px";
      save.addEventListener("click", () =>
        // long enough that the toast (its message at most 15rem high) reaches the button: the stack lifts by about 280 px
        (window as unknown as ToastWindow).toast.error(
          "The server did not answer in time. Your changes are still here; try again in a moment. ".repeat(8),
          { title: "Not saved", duration: 0, action: { label: "Try again", onClick: () => {} } },
        ),
      );
      document.body.append(save);
    });
    await settled(page);
    const save = (await page.locator("#save").boundingBox())!;
    await page.mouse.click(save.x + save.width / 2, save.y + save.height / 2);
    await arrived(page);
    await settled(page);
    const lifted = (await page.locator(".k2b-toast").boundingBox())!;
    expect(lifted.y + lifted.height + 8).toBeLessThanOrEqual(save.y + 0.5);
    expect(lifted.y + lifted.height).toBeLessThan(900 - 16 - 200);
    await page.setViewportSize({ width: 1440, height: 481 });
    await page.waitForFunction(
      () => !document.querySelector<HTMLElement>("[data-k2b-toast-container]")?.style.getPropertyValue("--k2b-toast-lift"),
    );
    await settled(page);
    const boxes = await page.evaluate(() =>
      [".k2b-toast", ".k2b-toast__title", ".k2b-toast__close"].map(
        (selector) => document.querySelector(selector)!.getBoundingClientRect().top,
      ),
    );
    for (const top of boxes) expect(top).toBeGreaterThanOrEqual(0);
    // at rest: 16 px above the window's bottom
    const rest = (await page.locator(".k2b-toast").boundingBox())!;
    expect(Math.round(rest.y + rest.height)).toBe(481 - 16);
  } finally {
    await page.context().close();
  }
}, 30_000);

test("a window that grows back while the stack still glides lifts it from its place at rest, not from where the glide stands", async () => {
  const page = await open({ reducedMotion: "no-preference" });
  try {
    await page.evaluate(() => {
      const save = document.createElement("button");
      save.id = "save";
      save.textContent = "Save";
      save.style.cssText = "position:fixed;right:30px;bottom:260px;width:96px;height:32px";
      save.addEventListener("click", () =>
        (window as unknown as ToastWindow).toast.error(
          "The server did not answer in time. Your changes are still here; try again in a moment. ".repeat(8),
          { title: "Not saved", duration: 0, action: { label: "Try again", onClick: () => {} } },
        ),
      );
      document.body.append(save);
    });
    await settled(page);
    const save = (await page.locator("#save").boundingBox())!;
    await page.mouse.click(save.x + save.width / 2, save.y + save.height / 2);
    await arrived(page);
    await settled(page);
    const lift = () =>
      page.evaluate(() => document.querySelector<HTMLElement>("[data-k2b-toast-container]")!.style.getPropertyValue("--k2b-toast-lift"));
    const lifted = await lift();
    expect(Number.parseFloat(lifted)).toBeGreaterThan(200);
    // Too low for the lifted stack: it glides back to its place at rest. The test stops the glide and holds the stack
    // halfway between its two places (an engine's own glide is too quick and, in WebKit, snaps on a resize), so the window
    // grows again while the stack is on its way, as when 900 → 481 → 900 px happens within 70 ms.
    await page.setViewportSize({ width: 1440, height: 481 });
    await page.waitForFunction(
      () => !document.querySelector<HTMLElement>("[data-k2b-toast-container]")?.style.getPropertyValue("--k2b-toast-lift"),
    );
    const halfway = await page.evaluate((lifted) => {
      const rail = document.querySelector<HTMLElement>("[data-k2b-toast-container]")!;
      const glide = rail
        .getAnimations()
        .find((animation) => animation instanceof CSSTransition && animation.transitionProperty === "translate");
      if (!glide) return null;
      glide.cancel();
      const at = `0 -${Number.parseFloat(lifted) / 2}px`;
      rail.animate([{ translate: at }, { translate: at }], { id: "hold", duration: 60_000 });
      return rail.getBoundingClientRect().bottom;
    }, lifted);
    expect(halfway).toBe(481 - Number.parseFloat(lifted) / 2);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForFunction(
      () => !!document.querySelector<HTMLElement>("[data-k2b-toast-container]")?.style.getPropertyValue("--k2b-toast-lift"),
    );
    // the same lift as before, measured from the place at rest: the toast stands 8 px above Save again
    expect(await lift()).toBe(lifted);
    await page.evaluate(() =>
      document
        .querySelector<HTMLElement>("[data-k2b-toast-container]")!
        .getAnimations()
        .find((animation) => animation.id === "hold")
        ?.cancel(),
    );
    await settled(page);
    const card = (await page.locator(".k2b-toast").boundingBox())!;
    expect(card.y + card.height + 8).toBeLessThanOrEqual(save.y + 0.5);
    expect(card.y + card.height + 8).toBeGreaterThan(save.y - 1.5);
  } finally {
    await page.context().close();
  }
}, 30_000);

test("without the top layer, under a transformed ancestor, a toast still lands 8 px above the control just pressed", async () => {
  const page = await open();
  try {
    // An engine without popovers keeps the rail in the page; a transformed body then contains it instead of the window.
    await page.evaluate(() => {
      Reflect.deleteProperty(HTMLElement.prototype, "showPopover");
      document.body.style.cssText = "height:900px;transform:translateY(-100px)";
      const send = document.createElement("button");
      send.id = "send";
      send.textContent = "Send";
      send.style.cssText = "position:fixed;right:30px;bottom:77px;width:96px;height:32px";
      send.addEventListener("click", () =>
        (window as unknown as ToastWindow).toast.error("The mail server does not answer.", { title: "Not sent", duration: 0 }),
      );
      document.body.append(send);
    });
    await settled(page);
    const send = (await page.locator("#send").boundingBox())!;
    await page.mouse.click(send.x + send.width / 2, send.y + send.height / 2);
    await arrived(page);
    await settled(page);
    expect(await page.locator("[data-k2b-toast-container]").evaluate((rail) => rail.matches(":popover-open"))).toBe(false);
    const card = (await page.locator(".k2b-toast").boundingBox())!;
    expect(card.y + card.height + 8).toBeLessThanOrEqual(send.y + 0.5);
    expect(card.y + card.height + 8).toBeGreaterThan(send.y - 1.5);
  } finally {
    await page.context().close();
  }
}, 30_000);

test("Alt+T focuses the stack, Tab reaches each close button by name, and Escape returns focus", async () => {
  const page = await open();
  try {
    await page.focus("#opener");
    // The success toast's 300 ms must not run out before the stack has the focus.
    await holdTime(page);
    await page.evaluate(() => {
      const { toast } = window as unknown as ToastWindow;
      toast.success("Budget 2027.xlsx", { title: "Export finished", duration: 300 });
      toast.error("No connection to the server.", { title: "Could not save", duration: 0 });
    });
    await arrived(page);
    // Most of the success toast's 300 ms pass before the focus arrives.
    await page.clock.runFor(200);
    expect(await page.locator(".k2b-toast:not([data-closing])").count()).toBe(2);
    await page.keyboard.press("Alt+t");
    await page.waitForFunction(() => document.activeElement?.matches("[data-k2b-toast-container]"));
    // Focus pauses timers immediately; the frame that expands the stack also makes older slots tabbable.
    await page.waitForFunction(() => {
      const rail = document.querySelector<HTMLElement>("[data-k2b-toast-container]");
      const slots = [...(rail?.querySelectorAll<HTMLElement>(".k2b-toast-slot:not([data-state='closing'])") ?? [])];
      return rail?.dataset.expanded === "true" && slots.length === 2 && slots.every((slot) => !slot.inert);
    });
    // Longer than the success toast's 300 ms, which waits while the stack holds focus.
    await page.clock.runFor(500);
    expect(await page.locator(".k2b-toast:not([data-closing])").count()).toBe(2);
    // A closed toast leaves through a timer.
    await page.clock.resume();
    await page.keyboard.press("Tab");
    await settled(page);
    const focused = await page.evaluate(() => {
      const close = document.activeElement as HTMLElement;
      const box = close.getBoundingClientRect();
      const card = close.closest(".k2b-toast")!.getBoundingClientRect();
      return {
        label: close.getAttribute("aria-label"),
        size: [box.width, box.height],
        opacity: getComputedStyle(close).opacity,
        inside: box.right < card.right && box.top > card.top,
      };
    });
    expect(focused).toEqual({ label: "Close: Export finished", size: [26, 28], opacity: "1", inside: true });
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.querySelectorAll(".k2b-toast").length === 1);
    expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Close: Could not save");
    // Escape on the stack itself returns focus to where it was.
    await page.keyboard.press("Alt+t");
    await page.waitForFunction(() => document.activeElement?.matches("[data-k2b-toast-container]"));
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.activeElement?.id === "opener");
    expect(await page.evaluate(() => document.querySelector("[data-k2b-toast-container]")?.getAttribute("aria-keyshortcuts"))).toBe(
      "Alt+T",
    );
  } finally {
    await page.context().close();
  }
}, 30_000);

test("a toast that arrives while the stack holds focus keeps it open and focused, and the close button counts as the toast", async () => {
  const page = await open();
  try {
    await page.evaluate(() => (window as unknown as ToastWindow).toast("Link copied", { duration: 0 }));
    await arrived(page);
    await page.keyboard.press("Alt+t");
    await page.waitForFunction(() => document.activeElement?.matches("[data-k2b-toast-container]"));
    // The rail returns to the top layer as a new element for every toast.
    await page.evaluate(() => (window as unknown as ToastWindow).toast("Saved", { duration: 300 }));
    await arrived(page);
    await settled(page);
    expect(
      await page.evaluate(() => ({
        focused: document.activeElement?.matches("[data-k2b-toast-container]"),
        expanded: document.querySelector("[data-k2b-toast-container]")?.getAttribute("data-expanded"),
      })),
    ).toEqual({ focused: true, expanded: "true" });
    // The close control lives inside the toast and counts as part of it for dialog dismissal.
    const corner = await page.evaluate(() => {
      const close = document.querySelector(".k2b-toast__close")!.getBoundingClientRect();
      const card = document.querySelector(".k2b-toast")!.getBoundingClientRect();
      const x = close.left + 2;
      const y = close.top + 2;
      return { outsideCard: x < card.left || y < card.top, inside: (window as unknown as ToastWindow).isPointInsideToast(x, y) };
    });
    expect(corner).toEqual({ outsideCard: false, inside: true });
  } finally {
    await page.context().close();
  }
}, 30_000);

test("a loading toast turns into its result in place, without changing its size", async () => {
  const page = await open();
  try {
    await page.evaluate(() => {
      const { toast } = window as unknown as ToastWindow;
      (window as unknown as ToastWindow).job = toast("Budget 2027.grid", {
        title: "Saving …",
        progress: "indeterminate",
        action: { label: "Cancel", onClick: () => {} },
      });
    });
    await arrived(page);
    await settled(page);
    const box = () =>
      page.evaluate(() => {
        const card = document.querySelector(".k2b-toast")!.getBoundingClientRect();
        return [Math.round(card.top), Math.round(card.height)];
      });
    const before = await box();
    expect(await page.evaluate(() => getComputedStyle(document.querySelector(".k2b-toast__progress")!).display)).toBe("none");
    await page.evaluate(() =>
      (window as unknown as ToastWindow).job!.update("Budget 2027.grid", {
        variant: "success",
        title: "Saved",
        progress: null,
        action: { label: "Open", href: "#open" },
      }),
    );
    await settled(page);
    expect(await box()).toEqual(before);
    expect(await page.evaluate(() => document.querySelector(".k2b-toast__icon i")?.className)).toBe("ti ti-circle-check");
  } finally {
    await page.context().close();
  }
}, 30_000);

test("the same toast again renews the one in front: same card and place, timer restarted, said once more", async () => {
  const page = await open();
  try {
    // The second copy must reach the first while it still stands, so the test lets the time pass itself.
    await holdTime(page);
    await page.evaluate(() => (window as unknown as ToastWindow).toast.success("Link copied", { duration: 2_000 }));
    await arrived(page);
    await settled(page);
    const card = () =>
      page.evaluate(() => {
        const cards = [...document.querySelectorAll<HTMLElement>(".k2b-toast:not([data-closing])")];
        const box = cards[0]?.getBoundingClientRect();
        return { count: cards.length, marked: cards[0]?.dataset.first === "", place: box && [Math.round(box.top), Math.round(box.height)] };
      });
    const said = () =>
      page.evaluate(
        () =>
          [...document.querySelectorAll('[data-k2b-live] [data-politeness="polite"] > div')].filter(
            (line) => line.textContent === "Link copied",
          ).length,
      );
    // A screen reader hears a toast after a moment.
    await page.clock.runFor(100);
    await page.waitForFunction(() => document.querySelectorAll("[data-k2b-live] > [data-politeness] > div").length === 1);
    const before = await card();
    await page.clock.runFor(200);
    await page.evaluate(() => {
      document.querySelector<HTMLElement>(".k2b-toast")!.dataset.first = "";
      (window as unknown as ToastWindow).toast.success("Link copied", { duration: 2_000 });
    });
    await page.clock.runFor(100);
    await page.waitForFunction(() => document.querySelectorAll("[data-k2b-live] > [data-politeness] > div").length === 2);
    await settled(page);
    expect(await card()).toEqual({ ...before, marked: true });
    expect(await page.evaluate(() => document.querySelector(".k2b-toast__content")?.hasAttribute("data-swap"))).toBe(false);
    expect(await said()).toBe(2);
    // Restarted: the card stays the whole 2 s from the second copy, not the 1.7 s the first had left.
    await page.clock.runFor(1_850);
    expect(await card()).toEqual({ ...before, marked: true });
    await page.clock.runFor(100);
    await page.waitForFunction(() => !document.querySelector(".k2b-toast:not([data-closing])"));

    // A repeat behind a newer toast, one with an action, or one in another variant still stacks.
    const shown = () => page.evaluate(() => document.querySelectorAll(".k2b-toast:not([data-closing])").length);
    await page.evaluate(() => {
      const { toast } = window as unknown as ToastWindow;
      toast.success("Link copied", { duration: 0 });
      toast.success("Saved", { duration: 0 });
      toast.success("Link copied", { duration: 0 });
    });
    expect(await shown()).toBe(3);
    await page.evaluate(() => {
      const { toast } = window as unknown as ToastWindow;
      toast.dismissAll();
      toast.success("Link copied", { duration: 0 });
      toast.success("Link copied", { duration: 0, action: { label: "Open", href: "#open" } });
      toast("Link copied", { duration: 0 });
    });
    expect(await shown()).toBe(3);
  } finally {
    await page.context().close();
  }
}, 30_000);

test("a short confirmation has medium weight, a title adds a muted line and neither moves on hover", async () => {
  const page = await open();
  try {
    await page.evaluate(() => {
      const { toast } = window as unknown as ToastWindow;
      toast.success("Link copied", { duration: 0 });
      toast.success("This browser now signs out after 10 minutes without input and when it closes.", {
        duration: 0,
        link: { label: "Open settings", href: "https://cloud.example/me" },
      });
      toast.success("Budget 2027.xlsx · 48 KB", { title: "Export finished", duration: 0 });
    });
    await arrived(page);
    await settled(page);
    const read = () =>
      page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>(".k2b-toast")].map((card) => {
          const style = (selector: string) => {
            const element = card.querySelector<HTMLElement>(selector);
            if (!element || element.hidden) return null;
            const { fontWeight, fontSize, lineHeight, color } = getComputedStyle(element);
            return { fontWeight, fontSize, lineHeight, muted: color !== getComputedStyle(card).color };
          };
          return {
            title: style(".k2b-toast__title"),
            message: style(".k2b-toast__description"),
            link: style(".k2b-toast__link"),
            height: Math.round(card.getBoundingClientRect().height),
          };
        }),
      );
    const resting = await read();
    expect(resting.map(({ title, message, link }) => ({ title, message, link: link?.fontWeight ?? null }))).toEqual([
      // A short message alone reads in the title's type: medium in the text colour.
      { title: null, message: { fontWeight: "500", fontSize: "13px", lineHeight: "20px", muted: false }, link: null },
      // A longer one without a title stays calm body text; its link keeps that weight and differs only by colour.
      { title: null, message: { fontWeight: "400", fontSize: "13px", lineHeight: "20px", muted: false }, link: "400" },
      // With a title, the message is the description: the smaller, muted line under it.
      {
        title: { fontWeight: "600", fontSize: "13px", lineHeight: "20px", muted: false },
        message: { fontWeight: "400", fontSize: "12px", lineHeight: "16px", muted: true },
        link: null,
      },
    ]);
    // Hover keeps every text style and the front toast’s size.
    const front = (await page.locator(".k2b-toast-slot").last().boundingBox())!;
    await page.mouse.move(front.x + front.width / 2, front.y + front.height / 2);
    await page.waitForFunction(() => document.querySelector("[data-k2b-toast-container]")?.getAttribute("data-expanded") === "true");
    await settled(page);
    const fanned = await read();
    expect(fanned.map(({ title, message }) => ({ title, message }))).toEqual(resting.map(({ title, message }) => ({ title, message })));
    expect(fanned[2]!.height).toBe(resting[2]!.height);
  } finally {
    await page.context().close();
  }
}, 30_000);

test("a custom slot stays pinned at the edge, outside the limit of three, with toasts stacked in front of it", async () => {
  const page = await open();
  try {
    await page.evaluate(() => {
      const { toast } = window as unknown as ToastWindow;
      const panel = document.createElement("section");
      panel.style.height = "120px";
      panel.textContent = "Uploads";
      toast.custom(panel);
      for (const name of ["One", "Two", "Three", "Four"]) toast(name, { duration: 0 });
    });
    await arrived(page);
    await settled(page);
    const rail = await page.evaluate(() =>
      Math.round(document.querySelector("[data-k2b-toast-container]")!.getBoundingClientRect().bottom),
    );
    const stack = await places(page);
    expect(stack.map((place) => place.text)).toEqual(["Uploads", "Two", "Three", "Four"]);
    // The slot rests on the rail's edge padding; the front toast sits 8 px above it.
    expect(rail - stack[0]!.bottom).toBe(16);
    expect(stack[0]!.top - stack[3]!.bottom).toBe(8);
    expect(stack[0]!.behind).toBe(false);
  } finally {
    await page.context().close();
  }
}, 30_000);

test("the stack moves in 400 ms, and not at all with reduced motion", async () => {
  for (const reducedMotion of ["no-preference", "reduce"] as const) {
    const page = await open({ reducedMotion });
    try {
      await page.evaluate(() => (window as unknown as ToastWindow).toast("Link copied", { duration: 0 }));
      await arrived(page);
      await settled(page);
      const durations = await page.evaluate(() => getComputedStyle(document.querySelector(".k2b-toast-slot")!).transitionDuration);
      expect(durations).toBe(reducedMotion === "reduce" ? "0s" : "0.4s, 0.4s");
    } finally {
      await page.context().close();
    }
  }
}, 30_000);

test("a swipe towards the edge dismisses, the other way the toast springs back", async () => {
  const page = await open();
  try {
    await page.evaluate(() => (window as unknown as ToastWindow).toast("Link copied", { duration: 0 }));
    await arrived(page);
    await settled(page);
    const tile = (await page.locator(".k2b-toast__icon").boundingBox())!;
    const x = tile.x + tile.width / 2;
    const y = tile.y + tile.height / 2;
    // Up is away from the bottom edge: it resists and springs back.
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y - 80, { steps: 8 });
    await page.mouse.up();
    await settled(page);
    expect(await page.locator(".k2b-toast:not([data-closing])").count()).toBe(1);
    // Right dismisses.
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 80, y, { steps: 8 });
    await page.mouse.up();
    await page.waitForFunction(() => document.querySelectorAll(".k2b-toast").length === 0);
  } finally {
    await page.context().close();
  }
}, 30_000);

test("on a phone three persistent toasts stay above the bottom inset with accessible close buttons", async () => {
  const page = await open({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  try {
    await page.evaluate(() => {
      const { toast } = window as unknown as ToastWindow;
      for (const name of ["One", "Two", "Three"]) toast(name, { duration: 0 });
    });
    await arrived(page);
    await settled(page);
    const resting = await places(page);
    expect(resting.map((place) => place.behind)).toEqual([false, false, false]);
    expect(resting[2]!.bottom).toBe(844 - 10);
    expect(resting[0]!.bottom + 8).toBe(resting[1]!.top);
    expect(resting[1]!.bottom + 8).toBe(resting[2]!.top);
    const front = (await page.locator(".k2b-toast__description").last().boundingBox())!;
    await page.touchscreen.tap(front.x + 10, front.y + front.height / 2);
    await page.waitForFunction(() => document.querySelector("[data-k2b-toast-container]")?.getAttribute("data-expanded") === "true");
    await settled(page);
    const hit = await page.evaluate(() => {
      const close = document.querySelector<HTMLElement>(".k2b-toast-slot:last-child .k2b-toast__close")!;
      const box = close.getBoundingClientRect();
      const reaches = (x: number, y: number) => document.elementFromPoint(x, y)?.closest("button") === close;
      const midX = box.left + box.width / 2;
      const midY = box.top + box.height / 2;
      // 21 px from the centre: only the 44 px hit area reaches that far.
      return { opacity: getComputedStyle(close).opacity, reaches: [reaches(midX + 21, midY), reaches(midX, midY + 21)] };
    });
    expect(hit).toEqual({ opacity: "1", reaches: [true, true] });
    // A tap beside the stack releases it.
    await page.touchscreen.tap(200, 300);
    await page.waitForFunction(() => document.querySelector("[data-k2b-toast-container]")?.getAttribute("data-expanded") === "false");
  } finally {
    await page.context().close();
  }
}, 30_000);

test("on a phone a modal footer keeps new and existing toasts at the top only while the dialog is open", async () => {
  const page = await open({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  try {
    await page.evaluate(() => document.body.appendChild(document.createElement("dialog")).showModal());
    await settled(page);
    await page.evaluate(() => {
      (window as unknown as ToastWindow).toast("Saved", { duration: 0 });
    });
    await arrived(page);
    await settled(page);
    expect((await places(page))[0]!.top).toBe(10);
    await page.evaluate(() => document.querySelector("dialog")!.close());
    await page.waitForSelector('[data-k2b-toast-container][data-edge="bottom"]', { timeout: 3000 });
    await settled(page);
    expect((await places(page))[0]!.bottom).toBe(844 - 10);
    await page.evaluate(() => document.querySelector("dialog")!.showModal());
    await page.waitForSelector('[data-k2b-toast-container][data-edge="top"]', { timeout: 3000 });
    await settled(page);
    expect((await places(page))[0]!.top).toBe(10);
  } finally {
    await page.context().close();
  }
}, 30_000);
