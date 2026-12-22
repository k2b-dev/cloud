import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { createComponent, createSignal } from "solid-js";
import { Dynamic, renderToString } from "solid-js/web";
import { hoverInPlace, launchBrowser, pageErrors, settled } from "../../test/browser";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";
import { workspaceCss, workspaceDist, workspaceFrames, workspaceTree } from "../../test/workspace-host-fixture";

const directory = mkdtempSync(resolve(tmpdir(), "k2b-resize-cue-"));
registerSsrTestPlugin({ dev: true, rootDir: directory });

process.once("exit", () => rmSync(directory, { recursive: true, force: true }));
const { default: AppWorkspace } = await import("./AppWorkspace");
const { default: ResizeSeparator } = await import("./ResizeSeparator");
const entry = resolve(import.meta.dir, "resize-cue.client-fixture.ts");
const build = await Bun.build({
  entrypoints: [entry],
  files: {
    [entry]: `
      import { installAppWorkspaceController, attachResizeSeparator } from ${JSON.stringify(resolve(workspaceDist, "browser/index.js"))};
      const saved = () => { document.body.dataset.saved = "true"; };
      installAppWorkspaceController({ writeState: saved });
      for (const handle of document.querySelectorAll(".k2b-resize-separator")) {
        const region = document.getElementById(handle.getAttribute("aria-controls"));
        const property = handle.getAttribute("aria-orientation") === "horizontal" ? "height" : "width";
        let value = 240;
        attachResizeSeparator(handle, {
          min: 160, max: 400, value: () => value, step: 8,
          grow: handle.dataset.resizeEdge,
          onResize: next => { value = next; region.style[property] = next + "px"; },
          onResizeEnd: saved,
          onReset: () => {
            value = 240;
            region.style[property] = "240px";
            handle.setAttribute("aria-valuenow", "240");
          }
        });
      }
    `,
  },
  target: "browser",
  format: "iife",
});
if (!build.success) throw new AggregateError(build.logs, "Could not bundle resize cue fixture");
const script = await build.outputs[0]!.text();
const css = workspaceCss();
let browser: Browser;
setDefaultTimeout(30_000);
beforeAll(async () => {
  browser = await launchBrowser();
}, 30_000);
afterAll(async () => {
  await browser?.close();
});

type Edge = {
  selector: string;
  axis: "width" | "height";
  edge: "start" | "end";
  active: "data-workspace-resize-active" | "data-active";
  drawer?: boolean;
  /** Workspace handles change the colour of the existing boundary. */
  column?: boolean;
  rtl?: boolean;
};
const workspaceEdges: Edge[] = [
  { selector: '[data-app-workspace-resize="sidebar"]', axis: "width", edge: "end", active: "data-workspace-resize-active", column: true },
  { selector: '[data-app-workspace-resize="pane"]', axis: "width", edge: "end", active: "data-workspace-resize-active", column: true },
  { selector: '[data-app-workspace-resize="detail"]', axis: "width", edge: "start", active: "data-workspace-resize-active", column: true },
  {
    selector: '[data-app-workspace-resize="drawer"]',
    axis: "height",
    edge: "start",
    active: "data-workspace-resize-active",
    drawer: true,
    column: true,
  },
];
const separatorEdges: Edge[] = [
  { selector: '[aria-controls="start-region"]', axis: "width", edge: "start", active: "data-active" },
  { selector: '[aria-controls="end-region"]', axis: "width", edge: "end", active: "data-active" },
  { selector: '[aria-controls="row-region"]', axis: "height", edge: "end", active: "data-active" },
];

function separators() {
  return separatorEdges
    .map(({ axis, edge }, index) => {
      const id = ["start-region", "end-region", "row-region"][index]!;
      const handle = renderToString(() =>
        createComponent(ResizeSeparator, {
          label: `Resize ${id}`,
          orientation: axis === "width" ? "vertical" : "horizontal",
          controls: id,
          grow: edge,
          value: 240,
          min: 160,
          max: 400,
          onResize: () => {},
        }),
      );
      const region = `<div id="${id}" data-cue-region style="flex:none;${axis}:240px;background:var(--k2b-surface-subtle)">Region</div>`;
      return `<div data-cue-region style="display:flex;flex-direction:${axis === "width" ? "row" : "column"};width:680px;height:${axis === "width" ? 140 : 400}px;margin:16px">
      ${edge === "end" ? region + handle : handle + region}<div style="flex:1"></div></div>`;
    })
    .join("");
}

async function load(group: "workspace" | "separators", direction: "ltr" | "rtl" | "css-rtl" | "plain-rtl" = "ltr") {
  let html =
    group === "workspace" ? renderToString(() => workspaceTree({ AppWorkspace, createComponent, createSignal, Dynamic })) : separators();
  if (direction === "plain-rtl") html = html.replaceAll(/ data-orientation="[^"]*"/g, "");
  const page = await browser.newPage({ viewport: { width: 2000, height: 1000 }, reducedMotion: "reduce" });
  const errors = pageErrors(page);
  try {
    await page.route("http://resize.test/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html><head><style>${css}</style></head>
      <body dir="${direction === "rtl" || direction === "plain-rtl" ? "rtl" : "ltr"}" class="k2b-ui" style="margin:0;${direction === "css-rtl" ? "direction:rtl" : ""}"><button id="park" style="position:fixed;right:0;top:0;z-index:100">Away</button>
      <span id="focus-swatch" style="position:fixed;background:var(--k2b-focus-ring);pointer-events:none"></span>
      <div style="container:k2b-app-area / inline-size"><div id="app" style="height:900px">${html}</div></div></body></html>`,
      }),
    );
    await page.goto("http://resize.test/");
    await page.addScriptTag({ content: script });
    await settled(page);
    return { page, errors };
  } catch (error) {
    await page.close();
    throw error;
  }
}

function geometry() {
  return Array.from(
    document.querySelectorAll<HTMLElement>(
      ".k2b-app-workspace__sidebar, [data-workspace-main-region], .k2b-app-workspace__main-primary, .k2b-app-workspace__detail, .k2b-app-workspace__drawer, [data-app-workspace-resize], [data-cue-region], .k2b-resize-separator",
    ),
  ).map((element) => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return { x, y, width, height };
  });
}

async function cue(page: Page, selector: string) {
  // settled: callers wait two frames or for the requested size before inspecting the paint-only cue.
  return page.locator(selector).evaluate((handle) => {
    const shadow = getComputedStyle(handle, "::after");
    const line = getComputedStyle(handle, "::before");
    const grip = getComputedStyle(handle.querySelector("span")!);
    const { width, height } = handle.getBoundingClientRect();
    // The Detail line or the shade of the boundary that the handle resizes.
    const kind = handle.getAttribute("data-app-workspace-resize");
    const boundary =
      kind === "sidebar"
        ? getComputedStyle(handle.closest(".k2b-app-workspace")!.querySelector(".k2b-app-workspace__content")!, "::before")
        : kind === "detail"
          ? getComputedStyle(handle.closest(".k2b-app-workspace__content")!, "::after")
          : kind === "pane" || kind === "drawer"
            ? getComputedStyle(handle.nextElementSibling!, "::before")
            : null;
    return {
      kind,
      content: shadow.content,
      opacity: shadow.opacity,
      left: Number.parseFloat(shadow.left),
      right: Number.parseFloat(shadow.right),
      top: Number.parseFloat(shadow.top),
      bottom: Number.parseFloat(shadow.bottom),
      shadowWidth: Number.parseFloat(shadow.width),
      shadowHeight: Number.parseFloat(shadow.height),
      width,
      height,
      line: line.content !== "none" && line.content !== "normal" && line.display !== "none",
      grip: grip.opacity,
      background: grip.backgroundColor,
      focusColor: getComputedStyle(document.getElementById("focus-swatch")!).backgroundColor,
      shadowTransition: shadow.transitionDuration,
      gripTransition: grip.transitionDuration,
      columnContent: boundary?.content ?? null,
      columnEdge: kind === "detail" ? boundary?.backgroundColor : boundary?.getPropertyValue("--k2b-workspace-shade-edge"),
      columnTransition: boundary?.transitionDuration ?? null,
    };
  });
}

/** The drawer edge shade: where it lies relative to the drawer, and how dark it is. */
async function drawerShade(page: Page) {
  // settled: callers wait two frames or settle before reading the paint-only shade.
  return page.locator(".k2b-app-workspace__drawer").evaluate((drawer) => {
    const shade = getComputedStyle(drawer, "::before");
    return {
      content: shade.content,
      position: shade.position,
      geometry: [shade.top, shade.right, shade.left, shade.height, shade.transform].join(" "),
      edge: shade.getPropertyValue("--k2b-workspace-shade-edge"),
    };
  });
}

async function size(page: Page, { selector, axis }: Edge) {
  // settled: callers wait for the requested size or for the initial fixture to settle.
  return page.locator(selector).evaluate(
    (handle, axis) => ({
      aria: Number(handle.getAttribute("aria-valuenow")),
      rendered: document.getElementById(handle.getAttribute("aria-controls")!)!.getBoundingClientRect()[axis],
    }),
    axis,
  );
}

async function waitSize(page: Page, spec: Edge, requested: number) {
  try {
    await page.waitForFunction(
      ({ selector, axis, requested }) => {
        const handle = document.querySelector(selector)!;
        const region = document.getElementById(handle.getAttribute("aria-controls")!)!;
        return (
          Math.abs(Number(handle.getAttribute("aria-valuenow")) - requested) <= 0.5 &&
          Math.abs(region.getBoundingClientRect()[axis] - requested) <= 0.5
        );
      },
      { selector: spec.selector, axis: spec.axis, requested },
      { timeout: 3000 },
    );
  } catch (cause) {
    const current = await size(page, spec);
    throw new Error(`${spec.selector}: requested ${requested}px; current aria-valuenow=${current.aria}, rendered=${current.rendered}px`, {
      cause,
    });
  }
}

async function away(page: Page) {
  await page.locator("#park").click();
  await settled(page);
}

async function exercise(page: Page, spec: Edge) {
  const handle = page.locator(spec.selector);
  const edge = spec.rtl && spec.axis === "width" ? (spec.edge === "start" ? "end" : "start") : spec.edge;
  await away(page);
  const initial = await size(page, spec);
  expect(Math.abs(initial.aria - initial.rendered)).toBeLessThanOrEqual(0.5);
  const baseline = await page.evaluate(geometry);
  const idle = await cue(page, spec.selector);
  // Standalone separators reveal a shadow. Workspace handles highlight their existing boundary.
  const shown = (state: typeof idle) => (spec.column ? state.columnEdge !== idle.columnEdge : state.opacity === "1");
  if (spec.column) {
    // The handle never paints a second edge.
    expect(idle.content).toBe("none");
    expect(idle.columnContent).not.toBe("none");
    expect(idle.columnContent).not.toBe("normal");
    expect(idle.columnTransition).toBe("0s");
  } else {
    // Every standalone separator renders its own shadow (#1652).
    expect(idle.content).not.toBe("none");
    expect(idle.content).not.toBe("normal");
    expect(idle.opacity).toBe("0");
    expect(idle.shadowTransition).toBe("0s");
  }
  expect(idle.grip).toBe("0");
  expect(idle.gripTransition).toBe("0s");
  expect(idle.line).toBe(false);
  if (spec.drawer) {
    // settled: the page settled in `away`; the drawer's edge is its surface step, not a border.
    const drawer = await page.locator(spec.selector).evaluate((handle) => {
      const region = document.getElementById(handle.getAttribute("aria-controls")!)!;
      const style = getComputedStyle(region);
      const main = getComputedStyle(region.closest(".k2b-app-workspace")!);
      const handleBox = handle.getBoundingClientRect();
      const detail = region.closest(".k2b-app-workspace")!.querySelector(".k2b-app-workspace__detail");
      return {
        // A floating Detail and the handles paint over the shade, whatever their order in the DOM.
        belowDetail: !detail || Number(getComputedStyle(region, "::before").zIndex) < Number(getComputedStyle(detail).zIndex),
        belowHandle: Number(getComputedStyle(region, "::before").zIndex) < Number(getComputedStyle(handle).zIndex),
        border: style.borderTopStyle,
        surfaceStep: style.backgroundColor !== main.backgroundColor,
        // The handle stays centred on the edge it resizes.
        centred: Math.abs(handleBox.top + handleBox.height / 2 - region.getBoundingClientRect().top) <= 0.5,
      };
    });
    expect(drawer).toEqual({ belowDetail: true, belowHandle: true, border: "none", surfaceStep: true, centred: true });
  }
  const restingShade = spec.drawer ? await drawerShade(page) : null;
  if (restingShade) expect(restingShade.position).toBe("absolute");

  await hoverInPlace(handle);
  await workspaceFrames(page);
  // settled: hover has painted for two frames; it must not move any region or handle.
  expect(await page.evaluate(geometry)).toEqual(baseline);
  const hovered = await cue(page, spec.selector);
  expect(shown(hovered)).toBe(true);
  if (hovered.kind === "detail") expect(hovered.columnEdge).toBe(hovered.background);
  if (restingShade) {
    // The drawer's one shade only darkens: same place and size as at rest.
    const shade = await drawerShade(page);
    expect(shade.geometry).toBe(restingShade.geometry);
    expect(shade.edge).not.toBe(restingShade.edge);
  }
  expect(hovered.grip).toBe("1");
  await page.mouse.down();
  await workspaceFrames(page);
  // settled: a press without movement has painted for two frames.
  expect(await page.evaluate(geometry)).toEqual(baseline);
  await page.mouse.up();
  await away(page);

  await hoverInPlace(handle);
  await workspaceFrames(page);
  // settled: use the current handle center after hover.
  const box = await handle.boundingBox();
  if (!box) throw new Error(`Missing ${spec.selector}`);
  await page.mouse.down();
  const delta = edge === "start" ? -8 : 8;
  await page.mouse.move(
    box.x + box.width / 2 + (spec.axis === "width" ? delta : 0),
    box.y + box.height / 2 + (spec.axis === "height" ? delta : 0),
  );
  await waitSize(page, spec, initial.rendered + 8);
  expect(await handle.getAttribute(spec.active)).toBe("true");
  const dragging = await cue(page, spec.selector);
  expect(shown(dragging)).toBe(true);
  if (dragging.kind === "detail") expect(dragging.columnEdge).toBe(dragging.background);
  expect(dragging.grip).toBe("1");
  // The Detail line belongs to the workspace even while the handle moves.
  expect(dragging.line).toBe(false);
  if (spec.column) {
    expect(dragging.content).toBe("none");
  } else if (spec.axis === "width") {
    expect(edge === "start" ? dragging.left : dragging.right).toBeCloseTo(dragging.width / 2, 1);
    expect(dragging.shadowWidth).toBeGreaterThan(0);
  } else {
    expect(edge === "start" ? dragging.top : dragging.bottom).toBeCloseTo(dragging.height / 2, 1);
    expect(dragging.shadowHeight).toBeGreaterThan(0);
  }
  await page.mouse.up();
  await away(page);
  expect(await handle.getAttribute(spec.active)).toBeNull();
  expect(shown(await cue(page, spec.selector))).toBe(false);
  expect((await cue(page, spec.selector)).grip).toBe("0");

  await handle.dblclick();
  await waitSize(page, spec, initial.rendered);
  await away(page);
  // Enter keyboard modality before focusing; the pointer stays away from the handle.
  await page.keyboard.press("Tab");
  await handle.focus();
  await workspaceFrames(page);
  const focused = await cue(page, spec.selector);
  expect(focused.grip).toBe("1");
  expect(shown(focused)).toBe(true);
  expect(focused.background).toBe(focused.focusColor);
  const increase = spec.axis === "width" ? (edge === "start" ? "ArrowLeft" : "ArrowRight") : edge === "start" ? "ArrowUp" : "ArrowDown";
  const decrease = spec.axis === "width" ? (edge === "start" ? "ArrowRight" : "ArrowLeft") : edge === "start" ? "ArrowDown" : "ArrowUp";
  await page.keyboard.press(increase);
  await waitSize(page, spec, initial.rendered + 8);
  // Same page, same handle: #1525 lost this second arrow in WebKit.
  await page.keyboard.press(decrease);
  await waitSize(page, spec, initial.rendered);
  await page.keyboard.press(increase);
  await waitSize(page, spec, initial.rendered + 8);
  await page.keyboard.press("Enter");
  await waitSize(page, spec, initial.rendered);
  await away(page);
}

for (const group of ["workspace", "separators"] as const)
  test(`${group}: every edge shares its cue, stable geometry, keyboard steps and reset`, async () => {
    const { page, errors } = await load(group);
    try {
      const edges = group === "workspace" ? workspaceEdges : separatorEdges;
      for (const spec of edges) await exercise(page, spec);
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await settled(page);
      for (const spec of edges) {
        const motion = await cue(page, spec.selector);
        expect(spec.column ? motion.columnTransition : motion.shadowTransition).not.toBe("0s");
        expect(motion.gripTransition).not.toBe("0s");
      }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

for (const group of ["workspace", "separators"] as const) {
  test(`${group}: Escape cancels a drag without saving a change on release`, async () => {
    const { page, errors } = await load(group);
    try {
      for (const spec of group === "workspace" ? workspaceEdges : separatorEdges) {
        const handle = page.locator(spec.selector).first();
        await hoverInPlace(handle);
        await settled(page);
        const initial = await size(page, spec);
        const box = await handle.boundingBox();
        if (!box) throw new Error(`Missing ${spec.selector}`);
        await page.mouse.down();
        const delta = spec.edge === "start" ? -16 : 16;
        await page.mouse.move(
          box.x + box.width / 2 + (spec.axis === "width" ? delta : 0),
          box.y + box.height / 2 + (spec.axis === "height" ? delta : 0),
        );
        await waitSize(page, spec, initial.rendered + 16);
        await page.keyboard.press("Escape");
        await page.mouse.up();
        await settled(page);
        expect(await size(page, spec)).toEqual(initial);
        expect(await handle.getAttribute(spec.active)).toBeNull();
        expect(await page.locator("body").getAttribute("data-saved")).toBeNull();
      }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  test(`${group}: a resize handle leaves composing, modified and already handled keys alone`, async () => {
    const { page, errors } = await load(group);
    try {
      for (const { selector, axis } of group === "workspace" ? workspaceEdges : separatorEdges) {
        const handle = page.locator(selector).first();
        await handle.focus();
        await settled(page);
        const before = await page.evaluate(geometry);
        const untouched = await handle.evaluate((node, axis) => {
          const send = (key: string, extra: KeyboardEventInit) =>
            node.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...extra }));
          const handled = new KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true });
          handled.preventDefault();
          node.dispatchEvent(handled);
          return [
            send("End", { ctrlKey: true }),
            send("Home", { metaKey: true }),
            send(axis === "height" ? "ArrowDown" : "ArrowRight", { isComposing: true }),
            send(axis === "height" ? "ArrowUp" : "ArrowLeft", { altKey: true }),
            send("Enter", { keyCode: 229 }),
          ];
        }, axis);
        expect(untouched).toEqual([true, true, true, true, true]);
        await settled(page);
        expect(await page.evaluate(geometry)).toEqual(before);
      }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
}

test("forced colours keep the drawer and Detail boundaries visible on Canvas", async () => {
  const { page, errors } = await load("workspace");
  try {
    await page.emulateMedia({ forcedColors: "active" });
    await settled(page);
    const border = await page.locator(".k2b-app-workspace__drawer").evaluate((drawer) => {
      const style = getComputedStyle(drawer);
      return { style: style.borderTopStyle, color: style.borderTopColor };
    });
    expect(border.style).toBe("solid");
    const selector = '[data-app-workspace-resize="detail"]';
    expect((await cue(page, selector)).columnEdge).toBe(border.color);
    await page.keyboard.press("Tab");
    await page.locator(selector).focus();
    await workspaceFrames(page);
    expect((await cue(page, selector)).columnEdge).not.toBe(border.color);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

for (const direction of ["rtl", "css-rtl", "plain-rtl"] as const)
  test(`${direction}: separators shade and resize the logical region`, async () => {
    const { page, errors } = await load("separators", direction);
    try {
      for (const spec of separatorEdges) await exercise(page, { ...spec, rtl: true });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

test("sidebar keeps paired arrow keys while the page does frame work (#1525)", async () => {
  const { page, errors } = await load("workspace");
  const spec = workspaceEdges[0]!;
  try {
    await away(page);
    await page.keyboard.press("Tab");
    await page.locator(spec.selector).focus();
    await settled(page);
    const initial = await size(page, spec);
    await page.evaluate(() => {
      // Bound the competing frame work and the test itself; no background worker survives the page.
      const until = performance.now() + 15_000;
      const work = () => {
        const started = performance.now();
        while (performance.now() - started < 8) document.body.getBoundingClientRect();
        if (performance.now() < until) requestAnimationFrame(work);
      };
      requestAnimationFrame(work);
    });
    for (let pair = 0; pair < 24; pair++) {
      await page.keyboard.press("ArrowRight");
      await waitSize(page, spec, initial.rendered + 8);
      await page.keyboard.press("ArrowLeft");
      await waitSize(page, spec, initial.rendered);
    }
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});
