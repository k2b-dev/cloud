import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { browserTestConditions, launchBrowser, settled } from "../../test/browser";
import { expectCompactPills, measurePills, PILL_HEIGHT } from "../../test/pill";
import type {} from "../../test/toolbar.browser-harness";

let browser: Browser;
let bundle: string;
let css: string;
beforeAll(async () => {
  const { transformAsync } = await import("@babel/core");
  const typescript = (await import("@babel/preset-typescript")).default;
  const solid = (await import("babel-preset-solid")).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "../../test/toolbar.browser-harness.tsx")],
    target: "browser",
    format: "iife",
    conditions: browserTestConditions,
    plugins: [
      {
        name: "toolbar-dom",
        setup(builder) {
          builder.onLoad({ filter: /\.tsx$/ }, async ({ path }) => {
            const result = await transformAsync(await Bun.file(path).text(), {
              filename: path,
              babelrc: false,
              configFile: false,
              presets: [typescript, [solid, { generate: "dom", hydratable: false }]],
            });
            if (!result?.code) throw new Error(`Could not transform ${path}`);
            return { contents: result.code, loader: "js" };
          });
        },
      },
    ],
  });
  if (!build.success) throw new AggregateError(build.logs, "Toolbar harness failed");
  bundle = await build.outputs[0]!.text();
  css = await Bun.file(resolve(import.meta.dir, "../../dist/styles.css")).text();
  browser = await launchBrowser();
}, 30_000);
afterAll(async () => {
  await browser?.close();
});

const open = async () => {
  const page = await browser.newPage();
  await page.setContent(
    `<!doctype html><html><head><style>${css}
      .k2b-ui .k2b-toolbar .hidden-group, .hidden-ancestor, body.hide-last #last {display:none}
    </style></head><body class="k2b-ui"><div id="root"></div></body></html>`,
  );
  await page.addScriptTag({ content: bundle });
  await page.waitForSelector('#first[tabindex="0"]');
  return page;
};
const focused = (page: Page) => page.evaluate(() => document.activeElement?.id);
const stops = (page: Page) => page.locator('[aria-label="Horizontal"] [tabindex="0"]').count();

test("one tab stop enters at the first control and leaves in one Tab", async () => {
  const page = await open();
  try {
    expect(await stops(page)).toBe(1);
    await page.locator("#before").focus();
    await page.keyboard.press("Tab");
    expect(await focused(page)).toBe("first");
    await page.keyboard.press("Tab");
    expect(await focused(page)).toBe("after");
  } finally {
    await page.close();
  }
});

test("arrows wrap, Home/End jump, hidden and disabled controls are skipped", async () => {
  const page = await open();
  try {
    await page.locator("#first").focus();
    for (const [key, id] of [
      ["ArrowRight", "unavailable"],
      ["ArrowRight", "menu"],
      ["End", "last"],
      ["ArrowRight", "first"],
      ["ArrowLeft", "last"],
      ["Home", "first"],
    ]) {
      await page.keyboard.press(key!);
      expect(await focused(page)).toBe(id!);
      expect(await stops(page)).toBe(1);
    }
    await page.locator("#last").focus();
    await page.locator("#before").focus();
    await page.keyboard.press("Tab");
    expect(await focused(page)).toBe("last");
  } finally {
    await page.close();
  }
});

test("open Dropdown menu keys keep their own focus", async () => {
  const page = await open();
  try {
    await page.locator("#menu").focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.activeElement?.getAttribute("role") === "menuitem");
    await page.keyboard.press("ArrowRight");
    expect(await page.evaluate(() => document.activeElement?.getAttribute("role"))).toBe("menuitem");
    expect(await stops(page)).toBe(1);
  } finally {
    await page.close();
  }
});

test("a Dropdown closed with Escape reopens on the very next Enter", async () => {
  const page = await open();
  try {
    await page.locator("#menu").focus();
    // Escape then Enter in one task: the popover toggle event has not arrived yet when Enter is handled.
    await page.locator("#menu").evaluate(async (trigger) => {
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      await new Promise((resolve) => setTimeout(resolve, 0));
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    await page.waitForFunction(() => document.activeElement?.getAttribute("role") === "menuitem");
    expect(await page.locator("#menu").getAttribute("aria-expanded")).toBe("true");
  } finally {
    await page.close();
  }
});

test("vertical and RTL orientations, modifiers and text-entry keys", async () => {
  const page = await open();
  try {
    await page.locator("#top").focus();
    await page.keyboard.press("ArrowDown");
    expect(await focused(page)).toBe("bottom");
    await page.keyboard.press("ArrowDown");
    expect(await focused(page)).toBe("top");
    await page.keyboard.press("ArrowUp");
    expect(await focused(page)).toBe("bottom");
    await page.keyboard.press("ArrowRight");
    expect(await focused(page)).toBe("bottom");
    await page.locator('[aria-label="Horizontal"]').evaluate((root) => {
      root.setAttribute("dir", "rtl");
    });
    await page.locator("#first").focus();
    await page.keyboard.press("ArrowLeft");
    expect(await focused(page)).toBe("unavailable");
    await page.keyboard.press("Shift+ArrowLeft");
    expect(await focused(page)).toBe("unavailable");
    for (const id of ["text", "textarea", "select", "editable"]) {
      await page.locator(`#${id}`).focus();
      await page.keyboard.press("ArrowRight");
      expect(await focused(page)).toBe(id);
    }
    await page.locator("#checkbox").focus();
    await page.keyboard.press("ArrowRight");
    expect(await focused(page)).toBe("field-last");
  } finally {
    await page.close();
  }
});

test("a toolbar mounted inside a hidden ancestor gains a tab stop when shown", async () => {
  const page = await open();
  try {
    const toolbar = page.locator('[aria-label="Initially hidden"]');
    // While hidden it keeps one stop on its first control, so Tab right after it shows cannot pass it.
    expect(await toolbar.locator('[tabindex="0"]').count()).toBe(1);
    await page.locator("#hidden-ancestor").evaluate((ancestor) => ancestor.classList.remove("hidden-ancestor"));
    await page.waitForSelector('#revealed-first[tabindex="0"]');
    expect(await toolbar.locator('[tabindex="0"]').count()).toBe(1);
    await page.locator("#hidden-before").focus();
    await page.keyboard.press("Tab");
    expect(await focused(page)).toBe("revealed-first");
  } finally {
    await page.close();
  }
});

test("an outside stylesheet hiding the tab stop chooses a visible control", async () => {
  const page = await open();
  try {
    await page.locator("#last").focus();
    expect(await page.locator("#last").getAttribute("tabindex")).toBe("0");
    await page.locator("body").evaluate((body) => body.classList.add("hide-last"));
    await page.waitForSelector('#first[tabindex="0"]');
    expect(await stops(page)).toBe(1);
    await page.locator("#before").focus();
    await page.keyboard.press("Tab");
    expect(await focused(page)).toBe("first");
  } finally {
    await page.close();
  }
});

test("fields keep their own Tab stops and native value keys beside the roving group", async () => {
  const page = await open();
  try {
    await page.locator("#fields-before").focus();
    for (const id of ["field-first", "text", "textarea", "select", "editable", "range", "radio", "fields-after"]) {
      await page.keyboard.press("Tab");
      expect(await focused(page)).toBe(id);
      if (["text", "textarea", "select", "range", "radio"].includes(id))
        expect(await page.locator(`#${id}`).getAttribute("tabindex")).toBeNull();
      if (id === "editable") expect(await page.locator("#editable").getAttribute("tabindex")).toBe("0");
      if (id === "range") {
        for (const [key, value] of [
          ["ArrowRight", "6"],
          ["Home", "0"],
          ["End", "10"],
        ]) {
          await page.keyboard.press(key!);
          expect(await focused(page)).toBe("range");
          expect(await page.locator("#range").inputValue()).toBe(value!);
        }
      }
    }
    expect(
      await page.locator('[aria-label="Fields"] button[tabindex="0"], [aria-label="Fields"] input[type="checkbox"][tabindex="0"]').count(),
    ).toBe(1);
  } finally {
    await page.close();
  }
});

test("subtree mutations choose a remaining control when the tab stop disappears", async () => {
  const page = await open();
  try {
    await page.locator("#last").focus();
    await page.locator("#last").evaluate((button) => button.setAttribute("disabled", ""));
    await page.waitForSelector('#first[tabindex="0"]');
    await page.locator(".hidden-group").evaluate((group) => group.setAttribute("style", "display:flex"));
    await page.locator("#first").focus();
    await page.keyboard.press("ArrowRight");
    expect(await focused(page)).toBe("hidden");
    await page.locator("#hidden").evaluate((button) => button.remove());
    await page.waitForSelector('#first[tabindex="0"]');
    expect(await stops(page)).toBe(1);
  } finally {
    await page.close();
  }
});

// Include real icon glyph metrics in the hint geometry checks, without a server or network.
beforeAll(async () => {
  let icons = await Bun.file(resolve(import.meta.dir, "../../dist/tabler.css")).text();
  for (const match of icons.matchAll(/url\(([^)]+\.woff2[^)]*)\)/g)) {
    const font = await Bun.file(resolve(import.meta.dir, "../../dist", match[1]!.split("?")[0]!)).arrayBuffer();
    icons = icons.replace(match[0], `url(data:font/woff2;base64,${Buffer.from(font).toString("base64")})`);
  }
  css += `\n${icons}`;
});

const selectionOrder = ["Reply", "Forward", "Archive", "Later", "Move", "Delete", "Assistant", "Done"];
const removalOrder = ["Forward", "Delete", "Assistant", "Move", "Later", "Reply", "Archive"];
const selectionToolbar = (page: Page) => page.getByRole("toolbar", { name: "Selection actions" });
const movedLabels = (page: Page) =>
  selectionToolbar(page)
    .locator('.k2b-toolbar__action[data-overflow="hidden"]')
    .evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label")!));
const openFloating = async (width = 575) => {
  const page = await open();
  await page.evaluate((width) => window.toolbarFixture.mount(width), width);
  await page.evaluate(() => document.fonts.ready.then(() => {}));
  return page;
};
/**
 * Column widths at which the selection pill overflows in this engine, measured from the column the whole pill needs with
 * every action shown. Text widths differ between engines, so a fixed width that overflows in one may fit in another.
 * `middle` leaves out room for about two compact actions (`k2b-pill`, 24 px each), `narrow` for about four.
 */
const overflowWidths = async (page: Page) => {
  await page.evaluate(() => window.toolbarFixture.mount(575));
  await page.evaluate(() => document.fonts.ready.then(() => {}));
  await settled(page);
  const fits = await page.evaluate(() => {
    const strip = document.querySelector<HTMLElement>("#selection-column .k2b-toolbar-float")!;
    const style = getComputedStyle(strip);
    const pill = strip.querySelector<HTMLElement>(".k2b-toolbar")!.getBoundingClientRect().width;
    return pill + Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.paddingRight);
  });
  return { middle: Math.floor(fits - 50), narrow: Math.floor(fits - 100) };
};
/** The selection pill in a column too narrow for it, so several actions have moved into More. */
const openNarrow = async () => {
  const page = await open();
  const widths = await overflowWidths(page);
  await page.evaluate((width) => window.toolbarFixture.mount(width), widths.narrow);
  return { page, widths };
};
const resizeFloating = async (page: Page, width: number) => {
  await page.evaluate((width) => window.toolbarFixture.resize(width), width);
  // A ResizeObserver cycle decides the new layout; wait two frames before inspecting it.
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
};

for (const [viewport, width] of [
  [{ width: 1194, height: 834 }, 575],
  [{ width: 834, height: 1194 }, 437],
  [{ width: 694, height: 834 }, 340],
] as const) {
  test(`floating actions fit a ${width}px column with ordered overflow and reserved row space`, async () => {
    const page = await open();
    try {
      await page.setViewportSize(viewport);
      await page.evaluate((width) => window.toolbarFixture.mount(width), width);
      const toolbar = selectionToolbar(page);
      const moved = await movedLabels(page);
      expect(new Set(moved)).toEqual(new Set(removalOrder.slice(0, moved.length)));
      const visible = await toolbar
        .locator(".k2b-toolbar__action:visible")
        .evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label")));
      expect(visible).toEqual(selectionOrder.filter((label) => !moved.includes(label)));
      expect(await toolbar.locator(".k2b-toolbar__label").isVisible()).toBe(true);
      // Actions move before the selection count truncates.
      expect(await toolbar.locator(".k2b-toolbar__label").evaluate((label) => label.scrollWidth <= label.clientWidth)).toBe(true);
      expect(await toolbar.getByRole("button", { name: "Done", exact: true }).isVisible()).toBe(true);
      expect(
        await toolbar.evaluate((root) => {
          const children = Array.from(root.children).filter(
            (child) => child.getClientRects().length && !child.matches("[popover], .k2b-toolbar__spacer, [data-overflow]"),
          );
          const separators = children.map((child) => child.classList.contains("k2b-toolbar__separator"));
          return !separators[0] && !separators.at(-1) && separators.every((separator, index) => !separator || !separators[index + 1]);
        }),
      ).toBe(true);
      const pill = await toolbar.boundingBox();
      const column = await page.locator("#selection-column").boundingBox();
      expect(pill!.x + pill!.width).toBeLessThanOrEqual(column!.x + column!.width + 0.5);
      await page.locator("#selection-scroll").evaluate((scroll) => {
        scroll.scrollTop = scroll.scrollHeight;
      });
      const lastRow = await page.locator(".selection-row").last().boundingBox();
      const strip = await page.locator("#selection-column .k2b-toolbar-float").boundingBox();
      expect(lastRow!.y + lastRow!.height).toBeLessThanOrEqual(strip!.y + 0.5);
      const more = toolbar.getByRole("button", { name: "More actions", exact: true });
      expect(await more.isVisible()).toBe(moved.length > 0);
      if (moved.length) {
        await more.click();
        expect(await page.getByRole("menuitem").allTextContents()).toEqual(moved);
        await page.keyboard.press("Escape");
      }
      // A pill of small controls (`k2b-pill`): 38 px high, the same space around each round control on every side.
      expectCompactPills(await measurePills(page, '[aria-label="Selection actions"]'));
    } finally {
      await page.close();
    }
  });
}

test("ToolbarDock keeps two pills at the edges and brings moved actions back when the row widens", async () => {
  const page = await open();
  const moved = (name: string) =>
    page
      .getByRole("toolbar", { name })
      .locator('.k2b-toolbar__action[data-overflow="hidden"]')
      .evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label")!));
  // A ResizeObserver cycle decides each pill's layout: wait until no pill is pending, then two frames.
  const frame = async () => {
    await page.waitForFunction(() => !document.querySelector(".k2b-toolbar[data-overflow-pending]"));
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  };
  try {
    await page.evaluate(() => window.toolbarFixture.mountDock(720));
    await frame();
    expect([...(await moved("Formatting")), ...(await moved("Page"))]).toEqual([]);
    const edges = await page.evaluate(() => {
      const column = document.getElementById("dock-column")!.getBoundingClientRect();
      const [start, end] = Array.from(document.querySelectorAll<HTMLElement>('.k2b-toolbar[data-variant="floating"]')).map((pill) =>
        pill.getBoundingClientRect(),
      );
      return { start: start!.left - column.left, end: column.right - end!.right };
    });
    // Both pills sit at the dock's inner edge, 1rem from the column edge.
    expect(edges).toEqual({ start: 16, end: 16 });
    // Actions with `text` show their labels while the pill has room.
    const page2 = page.getByRole("toolbar", { name: "Page" });
    const compact = () => page2.evaluate((toolbar) => toolbar.hasAttribute("data-compact"));
    const labels = () => page2.locator(".k2b-toolbar__text:visible").count();
    expect(await compact()).toBe(false);
    expect(await labels()).toBe(2);
    await page.evaluate(() => window.toolbarFixture.resizeDock(360));
    await frame();
    expect((await moved("Formatting")).length).toBeGreaterThan(0);
    // When room runs out, the labels go first, before any of the pill's actions moves into More.
    expect(await compact()).toBe(true);
    expect(await labels()).toBe(0);
    await page.evaluate(() => window.toolbarFixture.resizeDock(720));
    await frame();
    expect([...(await moved("Formatting")), ...(await moved("Page"))]).toEqual([]);
    expect(await labels()).toBe(2);
  } finally {
    await page.close();
  }
});

test("a danger toolbar is one red pill across the row that announces its message and keeps its first action", async () => {
  const page = await open();
  const frame = async () => {
    await page.waitForFunction(() => !document.querySelector(".k2b-toolbar[data-overflow-pending]"));
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  };
  const pill = page.getByRole("toolbar", { name: "Saving stopped" });
  const moved = () =>
    pill
      .locator('.k2b-toolbar__action[data-overflow="hidden"]')
      .evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label")!));
  try {
    await page.evaluate(() => window.toolbarFixture.mountAlert(960));
    await frame();
    const layout = await page.evaluate(() => {
      const column = document.getElementById("dock-column")!.getBoundingClientRect();
      const toolbar = document.querySelector<HTMLElement>('.k2b-toolbar[data-tone="danger"]')!;
      const box = toolbar.getBoundingClientRect();
      return {
        start: box.left - column.left,
        end: column.right - box.right,
        height: box.height,
        surface: getComputedStyle(toolbar).backgroundColor,
        compact: toolbar.hasAttribute("data-compact"),
      };
    });
    // The pill spans the dock between its 1rem insets, at the floating height, on the danger surface. The spacer
    // between message and actions counts with its minimum only, so the labels stay.
    expect(layout).toEqual({ start: 16, end: 16, height: PILL_HEIGHT, surface: "rgb(254, 242, 242)", compact: false });
    // An application's own small control, wrapped in its own element, gets the pill's round control size.
    expect(await pill.getByRole("button", { name: "Navigation" }).evaluate((button) => button.getBoundingClientRect().height)).toBe(24);
    const label = () =>
      pill.locator(".k2b-toolbar__label").evaluate((label) => {
        const main = label.querySelector<HTMLElement>(".k2b-toolbar__label-main")!;
        const detail = label.querySelector<HTMLElement>(".k2b-toolbar__label-detail")!;
        return {
          mainWhole: main.scrollWidth <= main.clientWidth,
          // The detail sits on the first line while it fits; otherwise it wraps away and the label clips it.
          detailShown: detail.getBoundingClientRect().top < label.getBoundingClientRect().bottom,
        };
      });
    expect(await label()).toEqual({ mainWhole: true, detailShown: true });
    expect(await moved()).toEqual([]);
    await page.waitForFunction(() =>
      document
        .querySelector('[data-k2b-live] [data-politeness="assertive"]')
        ?.textContent?.includes("Changes not saved. Connection closed"),
    );
    // A phone-wide row: the reason drops first, then the action labels, then the lower-priority actions. Copy text
    // has no priority and stays, and the save state keeps its full width. The row width comes from this engine's own
    // measurements, because the label's text width differs between engines and fonts: it holds the fixed controls,
    // the whole save state and More, plus less room than one more icon action, so Keep and Discard cannot both stay.
    const narrow = await page.evaluate(() => {
      const dock = document.querySelector<HTMLElement>(".k2b-toolbar-dock")!;
      const toolbar = dock.querySelector<HTMLElement>('.k2b-toolbar[data-tone="danger"]')!;
      const px = (value: string) => Number.parseFloat(value) || 0;
      const inline = (style: CSSStyleDeclaration) =>
        px(style.paddingLeft) + px(style.paddingRight) + px(style.borderLeftWidth) + px(style.borderRightWidth);
      const label = toolbar.querySelector<HTMLElement>(".k2b-toolbar__label")!;
      const labelStyle = getComputedStyle(label);
      const stateWidth =
        label.querySelector<HTMLElement>(".k2b-toolbar__label-main")!.scrollWidth +
        px(labelStyle.paddingLeft) +
        px(labelStyle.paddingRight);
      const width = (selector: string) => toolbar.querySelector<HTMLElement>(selector)!.getBoundingClientRect().width;
      const action = px(getComputedStyle(toolbar.querySelector<HTMLElement>(".k2b-toolbar__action")!).minInlineSize);
      const gap = px(getComputedStyle(toolbar).columnGap);
      const spacer = px(getComputedStyle(toolbar.querySelector<HTMLElement>(".k2b-toolbar__spacer")!).minWidth);
      // Navigation, state, spacer, Copy text and More, with the gaps between them.
      const fixed = width(".app-toggle") + stateWidth + spacer + action + width(".k2b-toolbar__more") + 4 * gap;
      return Math.ceil(inline(getComputedStyle(dock)) + inline(getComputedStyle(toolbar)) + fixed + (action + gap) / 2);
    });
    await page.evaluate((width) => window.toolbarFixture.resizeDock(width), narrow);
    await frame();
    expect(await pill.evaluate((toolbar) => toolbar.hasAttribute("data-compact"))).toBe(true);
    expect(await moved()).toContain("Discard");
    expect(await pill.getByRole("button", { name: "Copy text" }).isVisible()).toBe(true);
    // The reason gave way whole; the save state still reads in full.
    expect(await label()).toEqual({ mainWhole: true, detailShown: false });
  } finally {
    await page.close();
  }
});

test("narrowing moves a superset of the least important actions and widening restores the original layout", async () => {
  const page = await openFloating();
  try {
    const widths = await overflowWidths(page);
    const wide = await movedLabels(page);
    await resizeFloating(page, widths.middle);
    const middle = await movedLabels(page);
    await resizeFloating(page, widths.narrow);
    const narrow = await movedLabels(page);
    expect(narrow.length).toBeGreaterThan(wide.length);
    expect(wide.every((label) => middle.includes(label))).toBe(true);
    expect(middle.every((label) => narrow.includes(label))).toBe(true);
    for (const moved of [wide, middle, narrow]) expect(new Set(moved)).toEqual(new Set(removalOrder.slice(0, moved.length)));
    await resizeFloating(page, 575);
    expect(await movedLabels(page)).toEqual(wide);
    expect(await selectionToolbar(page).getByRole("button", { name: "More actions" }).isVisible()).toBe(wide.length > 0);
    expect(
      await selectionToolbar(page)
        .locator(".k2b-toolbar__action:visible")
        .evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label"))),
    ).toEqual(selectionOrder.filter((label) => !wide.includes(label)));
  } finally {
    await page.close();
  }
});

test("a floating pill keeps its shortcuts in the tooltips and aria-keyshortcuts, with no hint below the icon", async () => {
  const page = await openFloating();
  try {
    const toolbar = selectionToolbar(page);
    expect(await toolbar.locator(".k2b-toolbar__hint").count()).toBe(0);
    expect(await toolbar.getByRole("button", { name: "Archive", exact: true }).getAttribute("aria-keyshortcuts")).toBe("E");
  } finally {
    await page.close();
  }
});

test("keyboard hints paint below stationary icons without changing any toolbar or button boxes", async () => {
  const page = await open();
  try {
    await page.evaluate(() => window.toolbarFixture.mount(340, false, {}));
    const geometry = () =>
      selectionToolbar(page).evaluate((root) => {
        const box = (element: Element) => {
          const { x, y, width, height } = element.getBoundingClientRect();
          return { x, y, width, height };
        };
        return { toolbar: box(root), buttons: Array.from(root.querySelectorAll("button")).map(box) };
      });
    const before = await geometry();
    const hints = selectionToolbar(page).locator(".k2b-toolbar__action:visible .k2b-toolbar__hint");
    expect(await hints.count()).toBeGreaterThan(0);
    for (const hint of await hints.all()) expect(await hint.evaluate((hint) => getComputedStyle(hint).visibility)).toBe("hidden");
    await page.evaluate(() => {
      document.documentElement.dataset.k2bKbd = "on";
    });
    expect(await geometry()).toEqual(before);
    for (const hint of await hints.all()) {
      expect(await hint.evaluate((hint) => getComputedStyle(hint).visibility)).toBe("visible");
      expect(
        await hint.evaluate((hint) => {
          const button = hint.closest("button")!.getBoundingClientRect();
          const icon = hint.closest("button")!.querySelector("i")!.getBoundingClientRect();
          const box = hint.getBoundingClientRect();
          return box.top >= icon.bottom && box.bottom <= button.bottom && box.left >= button.left && box.right <= button.right;
        }),
      ).toBe(true);
    }
  } finally {
    await page.close();
  }
});

test("the synchronous mount decides overflow before yielding, while hidden ancestors keep it pending", async () => {
  const page = await open();
  try {
    const { narrow } = await overflowWidths(page);
    const snapshot = await page.evaluate((width) => {
      window.toolbarFixture.mount(width);
      const root = document.querySelector('[aria-label="Selection actions"]')!;
      return {
        pending: root.hasAttribute("data-overflow-pending"),
        moved: root.querySelectorAll('.k2b-toolbar__action[data-overflow="hidden"]').length,
      };
    }, narrow);
    expect(snapshot.pending).toBe(false);
    expect(snapshot.moved).toBeGreaterThan(0);
    const hidden = await page.evaluate((width) => {
      window.toolbarFixture.mount(width, true);
      return document.querySelector('[aria-label="Selection actions"]')!.hasAttribute("data-overflow-pending");
    }, narrow);
    expect(hidden).toBe(true);
    await page.evaluate(() => window.toolbarFixture.show());
    await page.waitForFunction(() => !document.querySelector('[aria-label="Selection actions"]')!.hasAttribute("data-overflow-pending"));
    expect((await movedLabels(page)).length).toBeGreaterThan(0);
  } finally {
    await page.close();
  }
});

// Split in two: one long keyboard walk with dozens of round trips can outgrow the per-test budget on a loaded machine.
test("floating More is the last roving stop and moved actions are skipped", async () => {
  const { page } = await openNarrow();
  try {
    const toolbar = selectionToolbar(page);
    const moved = await movedLabels(page);
    expect(moved.length).toBeGreaterThan(0);
    // The focusable message list comes right before the toolbar.
    await page.locator("#selection-scroll").focus();
    await page.keyboard.press("Tab");
    expect(await toolbar.evaluate((root) => root.contains(document.activeElement))).toBe(true);
    expect(await toolbar.locator('button[tabindex="0"]').count()).toBe(1);
    const visited: (string | null)[] = [];
    const visibleCount = await toolbar.locator("button:visible").count();
    for (let index = 0; index < visibleCount; index++) {
      visited.push(await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? null));
      await page.keyboard.press("ArrowRight");
    }
    expect(visited.at(-1)).toBe("More actions");
    expect(visited.some((name) => name && moved.includes(name))).toBe(false);
    await page.keyboard.press("Tab");
    expect(await focused(page)).toBe("floating-after");
  } finally {
    await page.close();
  }
});

test("Escape from More returns focus to it, and a moved action runs from the menu", async () => {
  const { page } = await openNarrow();
  try {
    const toolbar = selectionToolbar(page);
    const moved = await movedLabels(page);
    const more = toolbar.getByRole("button", { name: "More actions", exact: true });
    await toolbar.getByRole("button", { name: "Done", exact: true }).focus();
    await page.keyboard.press("End");
    expect(await more.evaluate((button) => button === document.activeElement)).toBe(true);
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.activeElement?.getAttribute("role") === "menuitem");
    await page.keyboard.press("Escape");
    expect(await more.evaluate((button) => button === document.activeElement)).toBe(true);
    expect(await page.getByRole("menu").count()).toBe(0);
    await page.keyboard.press("Enter");
    await page.getByRole("menuitem", { name: moved[0]!, exact: true }).click();
    expect(await page.evaluate(() => window.toolbarFixture.clicked)).toEqual([moved[0]!]);
    expect(await toolbar.locator('button[tabindex="0"]').count()).toBe(1);
  } finally {
    await page.close();
  }
});

test("resizing while More is open keeps keyboard focus in the menu", async () => {
  const { page, widths } = await openNarrow();
  try {
    const more = selectionToolbar(page).getByRole("button", { name: "More actions", exact: true });
    await more.focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.activeElement?.getAttribute("role") === "menuitem");
    await page.keyboard.press("End");
    const focusedRow = await page.evaluate(() => document.activeElement?.textContent);
    // A wider column brings important actions back but keeps the least important rows, Assistant among them, in More.
    await resizeFloating(page, widths.middle);
    const rows = await page.getByRole("menuitem").allTextContents();
    expect(rows).toContain(focusedRow!);
    expect(await page.evaluate(() => document.activeElement?.getAttribute("role"))).toBe("menuitem");
    expect(await page.evaluate(() => document.activeElement?.textContent)).toBe(focusedRow!);
    await page.keyboard.press("Escape");
    expect(await more.evaluate((button) => button === document.activeElement)).toBe(true);
  } finally {
    await page.close();
  }
});

test("widening until every action fits closes an open More and keeps focus in the toolbar", async () => {
  const { page } = await openNarrow();
  try {
    const toolbar = selectionToolbar(page);
    await toolbar.getByRole("button", { name: "More actions", exact: true }).focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.activeElement?.getAttribute("role") === "menuitem");
    await resizeFloating(page, 575);
    expect(await movedLabels(page)).toEqual([]);
    expect(await page.getByRole("menu").count()).toBe(0);
    expect(
      await toolbar.evaluate((root) => root.contains(document.activeElement) && document.activeElement!.getClientRects().length > 0),
    ).toBe(true);
    expect(await toolbar.locator('button[tabindex="0"]').count()).toBe(1);
  } finally {
    await page.close();
  }
});

test("reprioritising the focused More row hands focus to More instead of the page", async () => {
  const { page } = await openNarrow();
  try {
    const more = selectionToolbar(page).getByRole("button", { name: "More actions", exact: true });
    await more.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("menuitem", { name: "Forward", exact: true }).focus();
    await page.evaluate(() => window.toolbarFixture.override("Forward", { priority: 1 }));
    await page.waitForFunction(() => !document.querySelector('[aria-label="Forward"]')?.hasAttribute("data-overflow"));
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    expect(await more.evaluate((button) => button === document.activeElement)).toBe(true);
  } finally {
    await page.close();
  }
});

for (const [property, value] of [
  ["display", "none"],
  ["visibility", "hidden"],
] as const)
  test(`actions an application hides with ${property}: ${value} leave More`, async () => {
    const { page } = await openNarrow();
    try {
      await page.evaluate(() => {
        window.toolbarFixture.override("Reply", { priority: 99 });
        window.toolbarFixture.override("Forward", { priority: 99 });
      });
      expect(await movedLabels(page)).toEqual(expect.arrayContaining(["Reply", "Forward"]));
      await selectionToolbar(page)
        .getByRole("group", { name: "Respond", includeHidden: true })
        .evaluate(
          (group, style) => {
            (group as HTMLElement).style.setProperty(style.property, style.value);
          },
          { property, value },
        );
      await page.waitForFunction(() => !document.querySelector('[aria-label="Reply"]')?.hasAttribute("data-overflow"));
      const moved = await movedLabels(page);
      expect(moved).not.toContain("Reply");
      expect(moved).not.toContain("Forward");
      await selectionToolbar(page).getByRole("button", { name: "More actions", exact: true }).click();
      const rows = await page.getByRole("menuitem").allTextContents();
      expect(rows).not.toContain("Reply");
      expect(rows).not.toContain("Forward");
    } finally {
      await page.close();
    }
  });

test("Toolbar.Action keeps the plain accessible label and ARIA shortcut while its tooltip names the shortcut", async () => {
  const page = await openFloating();
  try {
    const { narrow } = await overflowWidths(page);
    const archive = selectionToolbar(page).getByRole("button", { name: "Archive", exact: true });
    expect(await archive.getAttribute("aria-label")).toBe("Archive");
    expect(await archive.getAttribute("aria-keyshortcuts")).toBe("E");
    await archive.hover();
    await page.getByRole("tooltip", { name: "Archive (E)", exact: true }).waitFor();
    await resizeFloating(page, narrow);
    expect(await selectionToolbar(page).getByRole("button", { name: "More actions", exact: true }).isVisible()).toBe(true);
  } finally {
    await page.close();
  }
});

test("moving the focused action transfers focus to More and repairs its tab stop", async () => {
  const page = await openFloating();
  try {
    const { narrow } = await overflowWidths(page);
    await selectionToolbar(page).getByRole("button", { name: "Forward", exact: true }).focus();
    await resizeFloating(page, narrow);
    expect(
      await selectionToolbar(page)
        .getByRole("button", { name: "More actions", exact: true })
        .evaluate((button) => button === document.activeElement),
    ).toBe(true);
    expect(await selectionToolbar(page).locator('button[tabindex="0"]').count()).toBe(1);
  } finally {
    await page.close();
  }
});

test("inline toolbars keep every prioritised action in place and render no More menu", async () => {
  const page = await open();
  try {
    await page.evaluate(() => window.toolbarFixture.mount(340, false, { variant: "inline" }));
    const toolbar = selectionToolbar(page);
    expect(await movedLabels(page)).toEqual([]);
    expect(await toolbar.getByRole("button", { name: "More actions", includeHidden: true }).count()).toBe(0);
    expect(await toolbar.getAttribute("data-overflow-pending")).toBeNull();
    expect(
      await toolbar.locator(".k2b-toolbar__action").evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label"))),
    ).toEqual(selectionOrder);
  } finally {
    await page.close();
  }
});

test("priority ties follow current DOM order, and registration cleanup removes stale menu rows", async () => {
  const { page, widths } = await openNarrow();
  try {
    await page.evaluate(() => {
      for (const label of ["Reply", "Forward", "Archive", "Later", "Move", "Delete", "Assistant"]) {
        window.toolbarFixture.override(label, { priority: 1 });
      }
    });
    const tied = await movedLabels(page);
    expect(tied.length).toBeGreaterThan(0);
    expect(tied).toEqual(selectionOrder.slice(0, -1).slice(-tied.length));
    // Move an earlier-registered control to the end: registration order must not choose the menu order.
    await selectionToolbar(page).evaluate((root) => {
      const reply = root.querySelector('[aria-label="Reply"]')!;
      root.insertBefore(reply, root.querySelector(".k2b-toolbar__more"));
    });
    await page.waitForFunction(() => document.querySelector('[aria-label="Reply"]')?.hasAttribute("data-overflow"));
    const reordered = await movedLabels(page);
    const order = ["Forward", "Archive", "Later", "Move", "Delete", "Assistant", "Reply"];
    expect(reordered).toEqual(order.slice(-reordered.length));
    await selectionToolbar(page).getByRole("button", { name: "More actions" }).click();
    expect(await page.getByRole("menuitem").allTextContents()).toEqual(reordered);
    await page.keyboard.press("Escape");
    // Remount disposes the registry and its observers; the fresh menu contains only the new actions.
    await page.evaluate((width) => window.toolbarFixture.mount(width), widths.narrow);
    const fresh = await movedLabels(page);
    expect(new Set(fresh)).toEqual(new Set(removalOrder.slice(0, fresh.length)));
    await selectionToolbar(page).getByRole("button", { name: "More actions" }).click();
    expect(await page.getByRole("menuitem").allTextContents()).toEqual(fresh);
  } finally {
    await page.close();
  }
});

test("moved rows retain reactive names, icons, disabled state, and handlers", async () => {
  const { page } = await openNarrow();
  try {
    await page.evaluate(() => {
      window.toolbarFixture.override("Forward", {
        label: "Redirect",
        icon: "ti ti-send",
        onClick: () => window.toolbarFixture.clicked.push("updated"),
      });
      window.toolbarFixture.override("Delete", { disabled: true });
    });
    const toolbar = selectionToolbar(page);
    await toolbar.getByRole("button", { name: "More actions" }).click();
    expect(await page.getByRole("menuitem", { name: "Delete", exact: true }).getAttribute("aria-disabled")).toBe("true");
    expect(await page.getByRole("menuitem", { name: "Redirect", exact: true }).locator("i.ti-send").count()).toBe(1);
    await page.getByRole("menuitem", { name: "Redirect", exact: true }).click();
    expect(await page.evaluate(() => window.toolbarFixture.clicked)).toEqual(["updated"]);
    // Reprioritising an action remeasures it even when the column width stays the same.
    await page.evaluate(() => window.toolbarFixture.override("Archive", { priority: 99 }));
    expect(await movedLabels(page)).toContain("Archive");
  } finally {
    await page.close();
  }
});

test("empty groups and redundant separators disappear, including beside a spacer", async () => {
  const { page } = await openNarrow();
  try {
    await page.evaluate(() => {
      window.toolbarFixture.override("Reply", { priority: 99 });
      window.toolbarFixture.override("Forward", { priority: 99 });
    });
    const toolbar = selectionToolbar(page);
    expect(await toolbar.getByRole("group", { name: "Respond", includeHidden: true }).getAttribute("data-overflow")).toBe("hidden");
    await toolbar.evaluate((root) => {
      const separator = root.querySelector(".k2b-toolbar__separator")!;
      const leading = separator.cloneNode();
      root.prepend(leading);
      root.append(separator.cloneNode(), separator.cloneNode());
      const spacer = document.createElement("span");
      spacer.className = "k2b-toolbar__spacer";
      root.prepend(spacer);
    });
    await page.waitForFunction(() => {
      const children = Array.from(document.querySelector('[aria-label="Selection actions"]')!.children).filter(
        (child) => child.getClientRects().length && !child.matches("[popover], .k2b-toolbar__spacer, [data-overflow]"),
      );
      const separators = children.map((child) => child.matches(".k2b-toolbar__separator"));
      return !separators[0] && !separators.at(-1) && separators.every((value, index) => !value || !separators[index + 1]);
    });
  } finally {
    await page.close();
  }
});

test("a separator groups actions with space and draws no line", async () => {
  const page = await open();
  try {
    await page.evaluate(() => window.toolbarFixture.mount(575));
    await settled(page);
    const separators = await page.locator(".k2b-toolbar__separator").evaluateAll((elements) =>
      elements.map((element) => {
        const style = getComputedStyle(element);
        const box = element.getBoundingClientRect();
        return {
          role: element.getAttribute("role"),
          background: style.backgroundColor,
          border: ["Top", "Right", "Bottom", "Left"].map((side) => style.getPropertyValue(`border-${side.toLowerCase()}-width`)),
          space: Math.min(box.width, box.height) > 0,
        };
      }),
    );
    expect(separators.length).toBeGreaterThan(0);
    for (const separator of separators)
      expect(separator).toEqual({ role: "separator", background: "rgba(0, 0, 0, 0)", border: ["0px", "0px", "0px", "0px"], space: true });
  } finally {
    await page.close();
  }
});
