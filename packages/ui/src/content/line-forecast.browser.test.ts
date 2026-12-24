import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { lineExamples } from "../../../../apps/cloud/docs/src/ui/demo-sections/charts/examples/line";
import { launchBrowser, pageErrors, settled } from "../../test/browser";
import { lineForecastFixture } from "../../test/line-forecast-fixture";

let browser: Browser, bundle: string, hostsBundle: string, css: string, baseCss: string;
const pages: Page[] = [];
const errorsByPage = new Map<Page, string[]>();
let ssr: string;
beforeAll(async () => {
  const { transformAsync } = await import("@babel/core");
  const typescript = (await import("@babel/preset-typescript")).default;
  const solid = (await import("babel-preset-solid")).default;
  for (const hosts of [false, true]) {
    const build = await Bun.build({
      entrypoints: [
        resolve(
          import.meta.dir,
          hosts ? "../../../cloud/test/charts/line-host-fixtures.tsx" : "../../test/line-forecast.browser-harness.tsx",
        ),
      ],
      target: "browser",
      format: "esm",
      conditions: ["browser"],
      plugins: [
        {
          name: "line-forecast-dom",
          setup(builder) {
            builder.onLoad({ filter: /\.tsx$/ }, async ({ path }) => {
              const result = await transformAsync(await Bun.file(path).text(), {
                filename: path,
                babelrc: false,
                configFile: false,
                presets: [typescript, [solid, { generate: "dom", hydratable: false }]],
              });
              if (!result?.code) throw new Error(`Transform failed: ${path}`);
              return { contents: result.code, loader: "js" };
            });
          },
        },
      ],
    });
    if (!build.success) throw new AggregateError(build.logs, "Line forecast harness failed");
    if (hosts) hostsBundle = await build.outputs[0]!.text();
    else bundle = await build.outputs[0]!.text();
  }
  baseCss = await Bun.file(resolve(import.meta.dir, "../../dist/base.css")).text();
  css = await Bun.file(resolve(import.meta.dir, "../../dist/styles.css")).text();
  css += `\n${await Bun.file(resolve(import.meta.dir, "../../../editor/src/styles.css")).text()}`;
  css += `\n${await Bun.file(resolve(import.meta.dir, "../../../../apps/cloud/docs/assets/ui-catalog.css")).text()}`;
  browser = await launchBrowser();
  const { default: ServerChart } = await import(resolve(import.meta.dir, "../../dist/ssr/content/Chart.js"));
  const { LocaleProvider } = await import(resolve(import.meta.dir, "../../dist/ssr/intl/locale.js"));
  ssr = renderToString(() =>
    createComponent(LocaleProvider, {
      locale: "de",
      get children() {
        return createComponent(ServerChart, {
          kind: "line",
          ...lineForecastFixture,
          yAxis: {
            format: (value: number) =>
              new Intl.NumberFormat("de", { style: "currency", currency: "EUR", maximumFractionDigits: 0 }).format(value),
          },
        });
      },
    }),
  );
}, 30000);
afterEach(async () => {
  for (const page of pages.splice(0)) {
    const errors = errorsByPage.get(page);
    await page.close();
    errorsByPage.delete(page);
    expect(errors).toEqual([]);
  }
});
afterAll(async () => {
  for (const page of pages) await page.close();
  await browser?.close();
});
const open = async (width: number, options: { dark?: boolean; touch?: boolean; fixture?: "hosts" | "examples" | "liquidity" } = {}) => {
  const { dark, touch = false, fixture = "charts" } = options;
  const hosts = fixture === "hosts";
  const root = hosts ? '<main id="line-hosts"></main>' : `<div id="root" data-fixture="${fixture}"></div>`;
  const page = await browser.newPage({
    viewport: { width, height: 900 },
    hasTouch: touch,
    isMobile: false,
    reducedMotion: hosts ? "reduce" : "no-preference",
  });
  errorsByPage.set(page, pageErrors(page));
  await page.setContent(
    `<!doctype html><html ${dark ? 'class="dark"' : ""}><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css} body{margin:0;padding:20px} main{max-width:900px;margin:auto}.line-forecast-panel{border:1px solid var(--k2b-border);border-radius:12px;padding:16px;margin-top:20px}h2{font-size:17px;margin:0}.meta{font-size:13px;margin:4px 0 16px}.line-forecast-frame{height:280px}.many{margin-top:20px}</style></head><body class="k2b-ui">${root}</body></html>`,
  );
  // Only the catalog check needs to update every example on each state change.
  await page.addScriptTag({ type: "module", content: hosts ? hostsBundle : bundle });
  const ready = {
    charts: ".line-forecast-frame .k2b-line-forecast-band",
    hosts: "[data-line-host=notebook] [data-chart-kind=line]",
    examples: "[data-line-example] [data-chart-kind=line]",
    liquidity: ".liquidity .k2b-line-forecast-band",
  };
  await page.locator(ready[fixture]).first().waitFor();
  await settled(page);
  return page;
};

for (const width of [390, 1440])
  test(`opted-in October dates keep round ticks and clear the Y labels at ${width}`, async () => {
    const page = await open(width);
    pages.push(page);
    const chart = page.locator(".time-axis-october .k2b-chart");
    await chart.scrollIntoViewIfNeeded();
    await settled(page);
    const boxes = await chart.locator(".stdlib-chart-tick-label").evaluateAll((nodes) => {
      const lowest = nodes
        .filter((node) => node.getAttribute("text-anchor") === "end" && !node.classList.contains("k2b-line-time-tick"))
        .sort((a, b) => Number(b.getAttribute("y")) - Number(a.getAttribute("y")))[0];
      const first = nodes.find((node) => node.classList.contains("k2b-line-time-tick"));
      if (!lowest || !first) throw new Error("Missing origin tick labels");
      return { y: lowest.getBoundingClientRect().toJSON(), x: first.getBoundingClientRect().toJSON() };
    });
    expect(boxes.y.right < boxes.x.left || boxes.y.bottom + 2 <= boxes.x.top).toBe(true);
    expect(await chart.locator(".k2b-line-time-tick").allTextContents()).toEqual(["Oct 5", "Oct 12", "Oct 19", "Oct 26"]);
    const extent = await chart.locator(".k2b-chart__svg > svg").evaluate((svg) => {
      const axis = Array.from(svg.querySelectorAll(".stdlib-chart-axis")).find(
        (line) => line.getAttribute("y1") === line.getAttribute("y2"),
      )!;
      const xs = Array.from(svg.querySelectorAll(".stdlib-chart-inspection-point")).map((point) => Number(point.getAttribute("cx")));
      return {
        first: Math.min(...xs),
        last: Math.max(...xs),
        left: Number(axis.getAttribute("x1")),
        right: Number(axis.getAttribute("x2")),
      };
    });
    expect(extent.first).toBe(extent.left);
    expect(extent.last).toBe(extent.right);
  });
for (const width of [1440, 390])
  test(`Liquidity balance at ${width} renders its dated forecast and supports inspection`, async () => {
    const page = await open(width, { fixture: "liquidity" });
    pages.push(page);
    const chart = page.locator(".liquidity .k2b-chart");
    await chart.scrollIntoViewIfNeeded();
    await page.mouse.move(0, 0);
    await settled(page);
    expect(await chart.locator(".k2b-line-forecast-band").count()).toBe(1);
    expect(await chart.locator(".k2b-line-threshold").count()).toBe(1);
    expect(await chart.locator(".k2b-line-marker").count()).toBe(1);
    expect(await page.locator(".liquidity [data-chart-legend-value]").count()).toBe(1);
    expect(await page.locator(".liquidity [data-chart-legend-value]").textContent()).toBe("€21.14K");
    const markerValue = await chart.locator(".k2b-chart__svg > svg").getAttribute("data-line-default-x");
    const today = await chart.locator("[data-chart-datum]").evaluateAll((nodes, at) => {
      for (const node of nodes) {
        const datum = JSON.parse(node.getAttribute("data-chart-datum") ?? "{}");
        if (datum.values?.some((field: { key: string; value: number }) => field.key === "x" && field.value === Number(at)))
          return datum.values.find((field: { key: string }) => field.key === "y")?.value;
      }
      return null;
    }, markerValue);
    expect(today).toBe(21140);
    const bandPath = await chart.locator(".k2b-line-forecast-band").getAttribute("d");
    expect(bandPath).toContain(" C ");
    expect(bandPath).not.toMatch(/[HV]/);
    const thresholdLabel = chart.locator(".k2b-line-threshold-label");
    const labelBox = (await thresholdLabel.boundingBox())!;
    const plotTop = await chart.locator(".k2b-line-marker").evaluate((mark) => mark.getBoundingClientRect().top);
    expect(labelBox.y + labelBox.height).toBeLessThan(plotTop);
    const before = await chart.boundingBox();
    await chart.focus();
    await settled(page);
    await page.keyboard.press("Home");
    await settled(page);
    expect(await page.locator('[role="tooltip"]:popover-open').textContent()).toContain("Balance");
    expect(await page.locator(".liquidity [data-chart-legend-value]").textContent()).toBe("€19.8K");
    await page.keyboard.press("End");
    await settled(page);
    expect(await page.locator('[role="tooltip"]:popover-open').textContent()).toContain("forecast");
    expect(await page.locator(".liquidity [data-chart-legend-value]").textContent()).toBe("€11K");
    expect(await chart.boundingBox()).toEqual(before);
    await page.keyboard.press("Escape");
    await settled(page);
    await chart.blur();
    await page.mouse.move(0, 0);
    await settled(page);
    expect(await page.locator(".liquidity [data-chart-legend-value]").textContent()).toBe("€21.14K");
    const frame = page.locator(".liquidity");
    const frameBefore = await documentBox(page, ".liquidity");
    for (const state of ["loading", "empty", "error", "stale", "data"]) {
      await page.getByRole("button", { name: state, exact: true }).click();
      await settled(page);
      const stateBox = await documentBox(page, ".liquidity");
      expect(stateBox.height).toBe(frameBefore.height);
      expect(stateBox.width).toBe(frameBefore.width);
      expect(await frame.locator(".k2b-line-forecast-band").count()).toBe(state === "data" || state === "stale" ? 1 : 0);
    }
  });

test("every registered line example keeps its frame and viewport in all states at 390 px", async () => {
  const page = await open(390, { fixture: "examples" });
  pages.push(page);
  const frames = () =>
    page.locator("[data-line-example]").evaluateAll((examples) =>
      examples.map((example) => ({
        id: example.getAttribute("data-line-example"),
        boxes: [".ui-charts-frame", ".k2b-chart-explorer__title", ".k2b-chart-explorer__description", ".k2b-chart-explorer__viewport"].map(
          (selector) => {
            const element = example.querySelector(selector);
            const box = element?.getBoundingClientRect();
            return box ? [Math.round(box.x), Math.round(box.y + scrollY), Math.round(box.width), Math.round(box.height)] : null;
          },
        ),
      })),
    );
  await settled(page);
  const before = await frames();
  expect(before.map((entry) => entry.id)).toEqual(lineExamples.map((example) => example.id));
  for (const state of ["loading", "empty", "error", "stale", "data"]) {
    await page.getByRole("button", { name: state, exact: true }).click();
    await settled(page);
    expect({ state, frames: await frames() }).toEqual({ state, frames: before });
  }
});

const documentBox = (page: Page, selector: string) =>
  page.locator(selector).evaluate((e) => {
    const r = e.getBoundingClientRect();
    return { x: r.x + scrollX, y: r.y + scrollY, width: r.width, height: r.height };
  });
const tooltip = (page: Page) => page.locator('[role="tooltip"]:popover-open');

for (const width of [1440, 390]) {
  test(`line legends at ${width}: early-ending series retain keyboard gaps`, async () => {
    const page = await open(width, { touch: true });
    pages.push(page);
    await page.setViewportSize({ width, height: 1100 });
    await settled(page);
    const earlyEnding = page.locator(".early-ending [data-chart-kind=line]");
    expect(await earlyEnding.locator("[data-chart-legend-value]").allTextContents()).toEqual(["—", "—"]);
    await page.mouse.move(0, 0);
    await settled(page);
    await earlyEnding.scrollIntoViewIfNeeded();
    await settled(page);
    await earlyEnding.focus();
    await settled(page);
    await page.keyboard.press("Home");
    await settled(page);
    expect(await earlyEnding.locator("[data-chart-legend-value]").nth(1).textContent()).toBe("7");
    await page.keyboard.press("End");
    await settled(page);
    expect(await earlyEnding.locator("[data-chart-legend-value]").nth(1).textContent()).toBe("—");
    await page.keyboard.press("Escape");
    await settled(page);
  });
  test(`line forecast at ${width}: SSR drawing, grouped hover, keyboard and fixed states`, async () => {
    const page = await open(width, { touch: true });
    pages.push(page);
    await page.setViewportSize({ width, height: 1100 });
    await settled(page);
    const chart = page.locator('.line-forecast-frame [data-chart-kind="line"]');
    const expected = ssr;
    expect(
      await chart.locator(".k2b-chart__svg > svg").evaluate((svg, expected) => {
        const host = document.createElement("div");
        host.innerHTML = expected;
        return svg.outerHTML === host.querySelector(".k2b-chart__svg > svg")?.outerHTML;
      }, expected),
    ).toBe(true);
    await settled(page);
    const labelsFit = await chart.evaluate((node) => {
      const box = node.getBoundingClientRect();
      return [...node.querySelectorAll(".stdlib-chart-tick-label[text-anchor=end]")].every(
        (label) => label.getBoundingClientRect().left >= box.left,
      );
    });
    expect(labelsFit).toBe(true);
    await chart.scrollIntoViewIfNeeded();
    await settled(page);
    const before = await documentBox(page, ".snapshot");
    const viewportBefore = await documentBox(page, ".snapshot .k2b-chart-explorer__viewport");
    const plot = await chart.locator(".k2b-chart__svg").boundingBox();
    await page.mouse.move(plot!.x + plot!.width * 0.55, plot!.y + plot!.height * 0.3);
    await page.waitForFunction(() => document.querySelector('[role="tooltip"]:popover-open')?.textContent?.includes("Cash"));
    expect(await tooltip(page).textContent()).toContain("Committed");
    expect(await tooltip(page).textContent()).toContain("€");
    await chart.focus();
    await settled(page);
    await page.keyboard.press("Home");
    await settled(page);
    expect(await tooltip(page).textContent()).toContain("1");
    expect(await chart.locator("[data-chart-legend-value]").first().textContent()).toBe("32.000 €");
    await page.keyboard.press("ArrowRight");
    expect(await tooltip(page).textContent()).toContain("2");
    await page.keyboard.press("ArrowLeft");
    expect(await tooltip(page).textContent()).toContain("1");
    await page.keyboard.press("End");
    await settled(page);
    expect(await tooltip(page).textContent()).toContain("9");
    await page.keyboard.press("Enter");
    await page.mouse.move(0, 0);
    expect(await tooltip(page).count()).toBe(1);
    await page.keyboard.press("Escape");
    expect(await tooltip(page).count()).toBe(0);
    for (const state of ["loading", "empty", "error", "stale", "data"]) {
      await page.getByRole("button", { name: state, exact: true }).evaluate((button) => (button as HTMLButtonElement).click());
      await settled(page);
      expect(await documentBox(page, ".snapshot")).toEqual(before);
      expect(await documentBox(page, ".snapshot .k2b-chart-explorer__viewport")).toEqual(viewportBefore);
      if (state === "error")
        await page.getByRole("button", { name: "Erneut versuchen" }).evaluate((button) => (button as HTMLButtonElement).click());
    }
  });
  test(`line at ${width}: selected mark and forecast annotations`, async () => {
    const page = await open(width, { touch: true });
    pages.push(page);
    const chart = page.locator('.line-forecast-frame [data-chart-kind="line"]');
    await page.getByRole("button", { name: "Select cash observation", exact: true }).click();
    await settled(page);
    expect(await chart.locator("[data-selected]").count()).toBe(1);
    expect(await chart.locator("[data-selected] circle").evaluate((mark) => getComputedStyle(mark).stroke)).not.toBe("none");
    await page.getByRole("button", { name: "Select cash observation", exact: true }).click();
    await settled(page);
    expect(await chart.locator(".k2b-line-forecast-band").count()).toBe(1);
    expect(await chart.locator(".k2b-line-negative-zone").count()).toBe(1);
    expect(await chart.locator(".k2b-line-threshold").count()).toBe(1);
    expect(await chart.locator(".k2b-line-marker").count()).toBe(1);
    expect(await chart.locator(".k2b-chart__legend").evaluate((e) => e.clientHeight)).toBeLessThanOrEqual(44);
  });
}
test("line tap pins at a coordinate; dark and unscoped paths remain painted", async () => {
  const page = await open(390, { dark: true, touch: true });
  pages.push(page);
  await page.setViewportSize({ width: 390, height: 1100 });
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await settled(page);
  const chart = page.locator('.line-forecast-frame [data-chart-kind="line"]');
  const plot = await chart.locator(".k2b-chart__svg").boundingBox();
  await page.touchscreen.tap(plot!.x + plot!.width * 0.6, plot!.y + plot!.height * 0.3);
  expect(await tooltip(page).count()).toBe(1);
  await page.keyboard.press("Escape");
  await chart.dispatchEvent("pointerdown", { pointerType: "touch", clientX: plot!.x + 40, clientY: plot!.y + 40 });
  await chart.dispatchEvent("pointermove", { pointerType: "touch", clientX: plot!.x + 40, clientY: plot!.y + 70 });
  await chart.dispatchEvent("click", { pointerType: "touch", clientX: plot!.x + 40, clientY: plot!.y + 70 });
  expect(await tooltip(page).count()).toBe(0);
  await settled(page);
  expect(await chart.evaluate((e) => getComputedStyle(e).colorScheme)).toBe("dark");
  const negative = await chart.locator(".k2b-line-negative-zone").evaluate((mark) => ({
    fill: getComputedStyle(mark).fill,
    opacity: Number(getComputedStyle(mark).fillOpacity),
    height: mark.getBoundingClientRect().height,
  }));
  expect(negative.fill).toBe("rgb(239, 68, 68)");
  expect(negative.opacity).toBeGreaterThan(0);
  expect(negative.opacity).toBeLessThan(0.2);
  expect(negative.height).toBeGreaterThan(0);
  const bandPaint = await chart.locator(".k2b-line-forecast-band").evaluate((mark) => getComputedStyle(mark).fill);
  const firstStroke = await chart
    .locator(".stdlib-chart-line")
    .first()
    .evaluate((mark) => getComputedStyle(mark).stroke);
  expect(bandPaint).toBe(firstStroke);
  await page.evaluate(() => document.body.classList.remove("k2b-ui"));
  await settled(page);
  const fills = await chart.locator(".stdlib-chart-line").evaluateAll((nodes) => nodes.map((e) => getComputedStyle(e).stroke));
  expect(fills.every((c) => c !== "rgb(0, 0, 0)" && c !== "none")).toBe(true);
});

const hostLegendReady = (page: Page, host: string, expected: string[]) =>
  page.waitForFunction(
    ({ host, expected }) => {
      const panel = document.querySelector(`[data-line-host="${host}"]`);
      if (!panel) return false;
      const values = Array.from(panel.querySelectorAll("[data-chart-legend-value]"), (node) => node.textContent);
      return values.length === expected.length && expected.every((value, index) => values[index] === value);
    },
    { host, expected },
  );

for (const width of [1440, 390]) {
  test(`line at ${width}: existing host legends stay unchanged; opted-in Chat and Notebook values follow the cursor`, async () => {
    const page = await open(width, { fixture: "hosts" });
    pages.push(page);
    for (const host of ["pulse", "core", "chat", "notebook"]) {
      const charts = page.locator(`[data-line-host="${host}"] [data-chart-kind="line"]`);
      const chart = host === "core" ? charts.nth(1) : charts.first();
      expect(await chart.count()).toBe(1);
      await chart.scrollIntoViewIfNeeded();
      await page.mouse.move(0, 0);
      const legacy = host === "pulse" || host === "core";
      await hostLegendReady(page, host, legacy ? [] : ["15.000 €", "10.000 €"]);
      const panelBox = await documentBox(page, `[data-line-host="${host}"]`);
      const legend = page.locator(`[data-line-host="${host}"] [data-chart-legend-value]`);
      const initial = await legend.allTextContents();
      const names = page.locator(`[data-line-host="${host}"] :is(.k2b-chart__legend,.k2b-chart-legend,.stdlib-chart-legend)`);
      const initialNames = await names.allTextContents();
      if (legacy) expect(initial).toEqual([]);
      expect(initial.every((value) => value.length > 0)).toBe(true);
      if (host === "chat" || host === "notebook") expect(initial.every((value) => value.includes("€"))).toBe(true);
      if (!legacy) expect(initial).toEqual(["15.000 €", "10.000 €"]);
      await chart.focus();
      await page.keyboard.press("Home");
      await tooltip(page).waitFor();
      if (!legacy) await hostLegendReady(page, host, ["32.000 €", "24.000 €"]);
      const first = await legend.allTextContents();
      if (!legacy) expect(first.length).toBeGreaterThan(0);
      await page.keyboard.press("End");
      await tooltip(page).waitFor();
      if (!legacy) await hostLegendReady(page, host, ["24.000 €", "16.000 €"]);
      if (legacy) {
        expect(await legend.allTextContents()).toEqual([]);
        expect(await names.allTextContents()).toEqual(initialNames);
      } else expect(await legend.allTextContents()).not.toEqual(first);
      await page.keyboard.press("Escape");
      await tooltip(page).waitFor({ state: "hidden" });
      await hostLegendReady(page, host, initial);
      expect(await legend.allTextContents()).toEqual(initial);
      expect(await documentBox(page, `[data-line-host="${host}"]`)).toEqual(panelBox);
    }
  });
}

test("framework-free line markup keeps paint and currency labels with base.css alone", async () => {
  const page = await open(390);
  pages.push(page);
  const drawing = await page.locator(".line-forecast-frame .k2b-chart__svg").evaluate((node) => {
    const clone = node.cloneNode(true) as HTMLElement;
    for (const style of clone.querySelectorAll("style")) style.remove();
    return clone.outerHTML;
  });
  await page.setContent(
    `<!doctype html><html><head><style>${baseCss}body{margin:0;padding:20px}.base-frame{height:280px;width:100%}</style></head><body><div class="k2b-chart base-frame" data-chart-kind="line">${drawing}</div></body></html>`,
  );
  await settled(page);
  expect(await page.locator(".k2b-ui").count()).toBe(0);
  expect(await page.locator("svg style").count()).toBe(0);
  const paint = await page
    .locator(".stdlib-chart-line")
    .first()
    .evaluate((node) => getComputedStyle(node).stroke);
  expect(paint).toBe("rgb(59, 130, 246)");
  expect(await page.locator(".k2b-line-threshold").evaluate((node) => getComputedStyle(node).stroke)).toBe("rgb(245, 158, 11)");
  expect(await page.locator(".k2b-line-forecast-band").evaluate((node) => getComputedStyle(node).fill)).toBe(paint);
  expect(
    await page.locator(".base-frame").evaluate((node) => {
      const left = node.getBoundingClientRect().left;
      return [...node.querySelectorAll(".stdlib-chart-tick-label[text-anchor=end]")].every(
        (label) => label.getBoundingClientRect().left >= left,
      );
    }),
  ).toBe(true);
});

test("keyboard inspection wins over a pointer frame queued before the key", async () => {
  const page = await open(390);
  pages.push(page);
  const chart = page.locator(".early-ending [data-chart-kind=line]");
  await chart.focus();
  await settled(page);
  await chart.evaluate((node) => {
    const box = node.getBoundingClientRect();
    node.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: box.right - 5, clientY: box.top + box.height / 2 }));
    node.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Home" }));
  });
  await settled(page);
  expect(await chart.locator("[data-chart-legend-value]").first().textContent()).toBe("10");
});

test("forecast inspection adds bounds while retaining legacy title, labels and error rows", async () => {
  const page = await open(900);
  pages.push(page);
  const rows: string[][] = [];
  const titles: string[] = [];
  for (const name of ["tooltip-legacy", "tooltip-opted"]) {
    const chart = page.locator(`.${name} .k2b-chart`);
    await chart.scrollIntoViewIfNeeded();
    await page.mouse.move(0, 0);
    await settled(page);
    await chart.focus();
    await settled(page);
    await page.keyboard.press("End");
    await settled(page);
    titles.push((await tooltip(page).locator("strong").textContent())!);
    rows.push(await tooltip(page).locator(".k2b-chart__tooltip-row").allTextContents());
    await page.keyboard.press("Escape");
    await settled(page);
  }
  expect(titles).toEqual(["Messreihe 1", "Messreihe 1"]);
  expect(rows[0]!.some((row) => row.includes("Messreihe: 3,5"))).toBe(true);
  expect(rows[0]!.length).toBeGreaterThan(2);
  expect(rows[1]!.slice(0, rows[0]!.length)).toEqual(rows[0]!);
  expect(rows[1]!.length).toBe(rows[0]!.length + 2);
});

test("snapshot legends use source series indices after empty series and palette wrapping", async () => {
  const page = await open(900);
  pages.push(page);
  const host = page.locator(".reference-series");
  const legend = host.locator("[data-chart-legend-value]");
  expect(await legend.allTextContents()).toEqual(["22", "88"]);
  expect(await legend.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-series-index")))).toEqual(["1", "8"]);
  const chart = host.locator(".k2b-chart");
  await chart.scrollIntoViewIfNeeded();
  await page.mouse.move(0, 0);
  await settled(page);
  await chart.focus();
  await settled(page);
  await page.keyboard.press("Home");
  await settled(page);
  expect(await legend.allTextContents()).toEqual(["11", "77"]);
  await page.keyboard.press("End");
  await settled(page);
  expect(await legend.allTextContents()).toEqual(["22", "88"]);
});
