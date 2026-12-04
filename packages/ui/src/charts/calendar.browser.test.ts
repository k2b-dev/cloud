import { expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { browserTestConditions, hoverInPlace, launchBrowser, pageErrors, settled } from "../../test/browser";
import { renderCalendarSvg } from "./core/calendar";

// Resolve the CSS length in the SVG's query-container context, not in the host.
const scrollRange = (container: Element) => {
  const svg = container.querySelector("svg[data-calendar]")!;
  const probe = document.createElementNS("http://www.w3.org/2000/svg", "rect");
  probe.style.width = "var(--k2b-calendar-overflow)";
  probe.style.height = "0px";
  svg.append(probe);
  const css = Number.parseFloat(getComputedStyle(probe).width);
  probe.remove();
  return { css, dom: container.scrollWidth - container.clientWidth };
};
const root = resolve(import.meta.dir, "../..");
const spec = {
  kind: "heatmap" as const,
  locale: "en-GB",
  layout: "calendar" as const,
  scale: "sequential" as const,
  data: Array.from({ length: 420 }, (_, i): [string, number] => [
    new Date(Date.UTC(2025, 0, 6) + i * 86400000).toISOString().slice(0, 10),
    (i * 17) % 211,
  ]),
};
test("Calendar SSR, calm hover, keyboard, touch, scroll, theme and fixed host states", async () => {
  const ServerChart = (await import(resolve(root, "dist/ssr/content/Chart.js"))).default;
  const server = renderToString(() => createComponent(ServerChart, spec));
  const build = await Bun.build({
    entrypoints: ["calendar-fixture"],
    target: "browser",
    conditions: browserTestConditions,
    format: "iife",
    plugins: [
      {
        name: "fixture",
        setup(b) {
          b.onResolve({ filter: /^calendar-fixture$/ }, () => ({ path: "fixture", namespace: "fixture" }));
          b.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
            loader: "ts",
            resolveDir: import.meta.dir,
            contents: `
 import {createComponent,createSignal} from 'solid-js';import {render} from 'solid-js/web';
 import Chart from ${JSON.stringify(resolve(root, "dist/browser/content/Chart.js"))};
 import {ChartExplorer} from ${JSON.stringify(resolve(root, "dist/browser/content/ChartExplorer.js"))};
 import {prepareChartSnapshot} from ${JSON.stringify(resolve(root, "dist/browser/charts/core/snapshot.js"))};
 const spec=${JSON.stringify(spec)}; render(()=>createComponent(Chart,{...spec,title:'Daily opens',style:{height:'224px'}}),document.querySelector('#titled'));const [selected,setSelected]=createSignal(null); render(()=>createComponent(Chart,{...spec,get selected(){return selected()},onSelect:s=>setSelected(s.datum)}),document.querySelector('#mount'));
 const [state,setState]=createSignal('data');
 const snapshot=prepareChartSnapshot(spec,{key:s=>String(s.datum.index),tooltip:s=>({title:s.datum.label,rows:s.datum.values.map(v=>({label:'Value',value:v.formatted}))})});
 const populated={chart:snapshot,rows:snapshot.marks.map(m=>({key:m.key}))};
 const empty={chart:{...snapshot,svg:'',marks:[]},rows:[]};
 render(()=>createComponent(ChartExplorer,{title:'Calendar states',height:'280px',renderDetails:false,get data(){return ['data','stale'].includes(state())?populated:empty},columns:[{id:'day',label:'Day',value:r=>r.key}],get request(){return {status:state()==='loading'?'loading':['error','stale'].includes(state())?'error':'idle',message:'Could not load observations.'}},onRetry:()=>setState('data'),empty:'No observations in this period.'}),document.querySelector('#explorer'));
 document.querySelectorAll('button[data-state]').forEach(button=>button.onclick=()=>{setState(button.dataset.state);document.querySelector('#retry').hidden=state()!=='error';document.querySelector('#subtitle').textContent=state()==='stale'?'Previous data':'November 2026';});
 document.querySelector('#retry').onclick=()=>document.querySelector('button[data-state=data]').click();
 `,
          }));
        },
      },
    ],
  });
  expect(build.success).toBe(true);
  const bundle = await build.outputs[0]!.text();
  const css = await Bun.file(resolve(root, "dist/styles.css")).text();
  const browser = await launchBrowser();
  try {
    for (const width of [1440, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 800 }, hasTouch: true, reducedMotion: "reduce" });
      try {
        const errors = pageErrors(page);
        await page.setContent(
          `<html><head><style>${css}body{padding:20px;margin:0}article{max-width:900px;border:1px solid #e4e4e7;border-radius:12px;padding:16px}h2{margin:0}#subtitle{height:20px}#frame{height:280px;position:relative}#mount{height:100%}#status{pointer-events:none;position:absolute;inset:60px 0;text-align:center}</style></head><body><section class="k2b-ui"><article><h2>Opens per day</h2><div id="subtitle">November 2026</div><div id="frame"><div id="mount">${server}</div><p id="status"></p><button id="retry" hidden>Retry</button></div></article><div id="explorer"></div><div id="titled"></div><button data-state="data">Data</button><button data-state="loading">Loading</button><button data-state="empty">Empty</button><button data-state="error">Error</button><button data-state="stale">Stale</button></section><div id="standalone">${renderCalendarSvg({ ...spec, inspect: true })}</div></body></html>`,
        );
        await settled(page);
        const before = await page.locator("#mount .k2b-chart__svg > svg").evaluate((e) => e.outerHTML);
        const serverStyle = await page.locator("#mount .k2b-chart").evaluate((e) => (e as HTMLElement).style.cssText);
        const serverPinned = await page
          .locator("#mount [data-calendar-pinned] text")
          .evaluateAll((nodes) => nodes.map((e) => e.getBoundingClientRect().toJSON()));
        await page.locator("#mount").evaluate((e) => e.replaceChildren());
        await page.addScriptTag({ content: bundle });
        await settled(page);
        expect(errors).toEqual([]);
        expect(await page.locator("#mount .k2b-chart__svg > svg").evaluate((e) => e.outerHTML)).toBe(before);
        expect(await page.locator("#mount .k2b-chart").evaluate((e) => (e as HTMLElement).style.cssText)).toBe(serverStyle);
        const titled = page.locator("#titled .k2b-chart");
        const headerBox = await titled.locator(".stdlib-chart-title").boundingBox();
        const titledBox = await titled.boundingBox();
        expect(headerBox!.x).toBeGreaterThanOrEqual(titledBox!.x);
        expect(headerBox!.x + headerBox!.width).toBeLessThanOrEqual(titledBox!.x + titledBox!.width);
        const frame = page.locator("#explorer .k2b-chart-explorer__viewport");
        const documentBox = (e: Element) => {
          const b = e.getBoundingClientRect();
          return { x: b.x + window.scrollX, y: b.y + window.scrollY, width: b.width, height: b.height };
        };
        const box = await frame.evaluate(documentBox);
        const realBox = await page.locator("#mount .k2b-chart").evaluate(documentBox);
        const lightText = await page
          .locator("#mount text")
          .first()
          .evaluate((e) => getComputedStyle(e).fill);
        const chart = page.locator("#mount .k2b-chart");
        expect(
          await chart.locator("[data-calendar-pinned] text").evaluateAll((nodes) => nodes.map((e) => e.getBoundingClientRect().toJSON())),
        ).toEqual(serverPinned);
        // Reproduce a host that changes the nearest query box while leaving the
        // scrollport unchanged. Its CSS estimate differs from the DOM by 34px.
        if (width === 390) {
          await page.locator("section.k2b-ui").evaluate((e) => (e.style.containerType = "inline-size"));
          await chart.evaluate((e) => (e.style.containerType = "normal"));
          await settled(page);
          // A query-context change need not resize the scrollport. Its first
          // real scroll refreshes the native correction, including at zero.
          await chart.evaluate((e) => (e.scrollLeft = -1));
          await settled(page);
          await chart.evaluate((e) => (e.scrollLeft = 0));
          await settled(page);
        }
        const newestRange = await chart.evaluate(scrollRange);
        expect(newestRange.css).toBe(newestRange.dom);
        const visible = await chart.boundingBox(),
          last = await chart.locator("[data-chart-datum]").last().boundingBox();
        expect(last!.x).toBeGreaterThanOrEqual(visible!.x);
        expect(last!.x + last!.width).toBeLessThanOrEqual(visible!.x + visible!.width + 1);
        const newestGap = await chart.evaluate((e) => {
          const label = e.querySelector("[data-calendar-weekdays] text")!.getBoundingClientRect(),
            mask = e.querySelector("[data-calendar-weekdays] > rect")!.getBoundingClientRect(),
            viewport = e.getBoundingClientRect();
          // Include the visible part of a cell clipped by the opaque weekday rail.
          const paintedLeft = Math.min(
            ...Array.from(e.querySelectorAll("[data-chart-datum] rect"))
              .map((cell) => cell.getBoundingClientRect())
              .filter((cell) => cell.right > mask.right && cell.left < viewport.right)
              .map((cell) => Math.max(cell.left, mask.right)),
          );
          return paintedLeft - label.right;
        });
        expect(newestGap).toBeGreaterThanOrEqual(0);
        expect(newestGap).toBeLessThanOrEqual(8);
        // The newest end can cut through a week. A fully visible cell then starts
        // up to one column step after the pinned labels; that is scroll phase,
        // not label padding. Measure padding at the oldest, full-column origin.
        // Newest-first visibility is checked above, before changing scroll.
        const newestScroll = await chart.evaluate((e) => e.scrollLeft);
        await chart.evaluate((e) => (e.scrollLeft = -e.scrollWidth));
        await settled(page);
        const originRange = await chart.evaluate(scrollRange);
        expect(originRange.css).toBe(originRange.dom);
        // Use one geometry API for both SVG text and cells. WebKit's
        // Playwright text quad differs from its DOM client rect; mixing them
        // measures different text extents, even at the same scroll origin.
        const originGeometry = await chart.evaluate((e) => {
          const label = e.querySelector<SVGGraphicsElement>("[data-calendar-weekdays] text")!,
            text = label.getBoundingClientRect(),
            viewport = e.getBoundingClientRect(),
            anchor = new DOMPoint(-3, 0).matrixTransform(label.getScreenCTM()!),
            firstCell = Math.min(
              ...Array.from(e.querySelectorAll("[data-chart-datum] rect"))
                .map((cell) => cell.getBoundingClientRect().left)
                .filter((x) => x >= text.right),
            );
          return {
            left: text.left - viewport.left,
            right: viewport.right - text.right,
            gap: firstCell - text.right,
            anchorError: Math.abs(text.right - anchor.x),
          };
        });
        expect(originGeometry.left).toBeGreaterThanOrEqual(0);
        expect(originGeometry.right).toBeGreaterThanOrEqual(0);
        expect(originGeometry.anchorError).toBeLessThan(0.1);
        expect(originGeometry.gap, JSON.stringify({ originRange, originGeometry })).toBeGreaterThanOrEqual(0);
        expect(originGeometry.gap, JSON.stringify({ originRange, originGeometry })).toBeLessThanOrEqual(8);
        // The opaque rail is painted after the cells, so partial columns cannot
        // show through the pinned weekday labels during touch/trackpad scrolling.
        expect(
          await chart.locator("[data-calendar-weekdays]").evaluate((rail) => {
            const background = rail.querySelector("rect")!;
            const cell = rail.closest("svg")!.querySelector("[data-chart-datum]")!;
            return {
              fill: getComputedStyle(background).fill,
              afterCells: Boolean(cell.compareDocumentPosition(rail) & Node.DOCUMENT_POSITION_FOLLOWING),
            };
          }),
        ).toEqual({ fill: "rgb(255, 255, 255)", afterCells: true });
        if (width === 390) {
          await chart.evaluate((e) => e.style.removeProperty("container-type"));
          await page.locator("section.k2b-ui").evaluate((e) => e.style.removeProperty("container-type"));
          await chart.evaluate((e) => (e.style.width = "280.375px"));
          await settled(page);
          const resizedRange = await chart.evaluate(scrollRange);
          expect(resizedRange.css).toBe(resizedRange.dom);
          await chart.evaluate((e) => e.style.removeProperty("width"));
          await settled(page);
        }
        await chart.evaluate((e, scroll) => (e.scrollLeft = scroll), newestScroll);
        await settled(page);
        const monthBoxes = await chart
          .locator("[data-calendar-month]")
          .evaluateAll((elements) => elements.map((e) => e.getBoundingClientRect()).map((b) => ({ left: b.x, right: b.x + b.width })));
        for (let i = 1; i < monthBoxes.length; i++) expect(monthBoxes[i]!.left).toBeGreaterThan(monthBoxes[i - 1]!.right);
        const cellBox = await chart.locator("[data-chart-datum] rect").last().boundingBox();
        const legendBox = await chart.locator("[data-calendar-legend]").boundingBox();
        expect(legendBox!.y + legendBox!.height - visible!.y).toBeGreaterThan(visible!.height * 0.85);
        expect(Math.abs(cellBox!.height - cellBox!.width)).toBeLessThan(0.2);
        await chart.focus();
        await settled(page);
        expect(await chart.locator("[data-inspected]").getAttribute("data-chart-datum")).toContain("Sunday, 1 March 2026");
        await page.keyboard.press("Home");
        await page.keyboard.press("ArrowRight");
        await settled(page);
        expect(await chart.locator("[data-inspected]").getAttribute("data-chart-datum")).toContain("Monday, 13 January 2025");
        await page.keyboard.press("ArrowDown");
        await settled(page);
        expect(await chart.locator("[data-inspected]").getAttribute("data-chart-datum")).toContain("Tuesday, 14 January 2025");
        const anchorError = await chart.evaluate((e) => {
          const m = e.querySelector<SVGGraphicsElement>("[data-inspected]"),
            anchor = e.querySelector(".k2b-chart__anchor"),
            tooltip = e.querySelector("[role=tooltip]"),
            raw = m?.getAttribute("data-chart-datum"),
            mat = m?.getScreenCTM();
          if (!m || !raw || !anchor || !tooltip || !mat) throw new Error("Missing inspection");
          const d = JSON.parse(raw),
            point = new DOMPoint(...d.anchor).matrixTransform(mat);
          return { error: Math.abs(point.x - anchor.getBoundingClientRect().x), direction: getComputedStyle(tooltip).direction };
        });
        expect(anchorError.error).toBeLessThan(1);
        expect(anchorError.direction).toBe("ltr");
        await page.keyboard.press("End");
        await page.keyboard.press("Enter");
        await settled(page);
        expect(await chart.locator("[data-selected]").count()).toBe(1);
        expect(await chart.locator("[data-selected] rect").evaluate((e) => getComputedStyle(e).strokeWidth)).toBe("2.5px");
        await page.keyboard.press("Escape");
        await chart.evaluate((e) => (e.scrollLeft = -e.scrollWidth));
        await settled(page);
        await chart.evaluate((e) => e.blur());
        const mark = chart.locator("[data-chart-datum]").first().locator("rect");
        const beforeTap = await chart.evaluate((e) => e.scrollLeft);
        await hoverInPlace(mark);
        await settled(page);
        expect(await chart.locator("[data-inspected]").count()).toBe(1);
        expect(await mark.evaluate((e) => getComputedStyle(e).strokeWidth)).toBe("1.5px");
        await page.keyboard.press("Escape");
        await mark.tap();
        await settled(page);
        expect(await chart.evaluate((e) => e.scrollLeft)).toBe(beforeTap);
        expect(await chart.locator("[data-selected]").getAttribute("data-chart-datum")).toContain('"index":0');
        // A swipe has no click. Its pointerup/cancel must not suppress the next keyboard focus.
        for (const end of ["pointerup", "pointercancel"]) {
          await page.keyboard.press("Escape");
          await chart.evaluate((e, end) => {
            e.blur();
            e.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch" }));
            e.dispatchEvent(new PointerEvent(end, { bubbles: true, pointerType: "touch" }));
            e.focus();
          }, end);
          await settled(page);
          expect(await chart.locator("[data-inspected]").count()).toBe(1);
        }
        const square = await mark.boundingBox();
        expect(Math.abs(square!.width - square!.height)).toBeLessThan(0.2);
        expect(await chart.locator("[data-inspected]").count()).toBe(1);
        const scroll = await chart.evaluate((e) => ({ visible: e.clientWidth, full: e.scrollWidth }));
        if (width === 390) expect(scroll.full).toBeGreaterThan(scroll.visible);
        expect(
          await page
            .locator("#standalone rect")
            .first()
            .evaluate((e) => getComputedStyle(e).fill),
        ).not.toBe("rgb(0, 0, 0)");
        for (const state of ["loading", "empty", "error", "stale", "data"]) {
          await page.locator(`button[data-state=${state}]`).click();
          await settled(page);
          expect(await frame.evaluate(documentBox)).toEqual(box);
          expect(await chart.evaluate(documentBox)).toEqual(realBox);
          expect(await page.locator("#explorer .k2b-chart-explorer").getAttribute("data-state")).toBe(state === "data" ? "data" : state);
          if (state === "error") {
            await page.locator("#explorer .k2b-chart-explorer__state[data-state=error] button").click();
            await settled(page);
            expect(await page.locator("#mount").isVisible()).toBe(true);
          }
        }
        await page.locator("section.k2b-ui").evaluate((e) => e.setAttribute("data-theme", "dark"));
        await settled(page);
        expect(
          await page
            .locator("#mount text")
            .first()
            .evaluate((e) => getComputedStyle(e).fill),
        ).not.toBe(lightText);
        await page.locator("section.k2b-ui").evaluate((e) => e.setAttribute("data-theme", "light"));
        await settled(page);
        await chart.evaluate((e) => (e.scrollLeft = e.scrollWidth));
        await settled(page);
        if (process.env.CHART_SCREENSHOTS) {
          mkdirSync(process.env.CHART_SCREENSHOTS, { recursive: true });
          await page.locator("article").screenshot({ path: resolve(process.env.CHART_SCREENSHOTS, `calendar-data-light-${width}.png`) });
        }
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
}, 30000);

test("calendar explicit short date formats preserve SSR text for US, German and French locales", async () => {
  const specs = ["en-US", "de-DE", "fr-FR"].map((locale, index) => ({
    id: `locale-${index}`,
    spec: {
      ...spec,
      locale,
      data: [
        ["2026-06-01", 2],
        ["2026-07-31", 3],
      ] as [string, number][],
    },
  }));
  const build = await Bun.build({
    entrypoints: ["calendar-locales"],
    target: "browser",
    format: "iife",
    plugins: [
      {
        name: "locales",
        setup(b) {
          b.onResolve({ filter: /^calendar-locales$/ }, () => ({ path: "entry", namespace: "locales" }));
          b.onLoad({ filter: /.*/, namespace: "locales" }, () => ({
            loader: "ts",
            contents: `import {renderCalendarSvg} from ${JSON.stringify(resolve(import.meta.dir, "core/calendar.ts"))};
         for(const {id,spec} of ${JSON.stringify(specs)}) document.getElementById(id).innerHTML=renderCalendarSvg(spec);`,
          }));
        },
      },
    ],
  });
  expect(build.success).toBe(true);
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    const errors = pageErrors(page);
    await page.setContent(specs.map(({ id, spec }) => `<div class="k2b-chart__svg" id="${id}">${renderCalendarSvg(spec)}</div>`).join(""));
    await settled(page);
    const server = await page.locator(".k2b-chart__svg > svg").evaluateAll((nodes) => nodes.map((node) => node.outerHTML));
    await page.addScriptTag({ content: await build.outputs[0]!.text() });
    await settled(page);
    expect(await page.locator(".k2b-chart__svg > svg").evaluateAll((nodes) => nodes.map((node) => node.outerHTML))).toEqual(server);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

for (const width of [280.375, 284.625])
  test(`calendar native scroll correction preserves exact SSR markup and cleans up at ${width}px`, async () => {
    const ServerChart = (await import(resolve(root, "dist/ssr/content/Chart.js"))).default;
    const server = renderToString(() => createComponent(ServerChart, spec));
    const build = await Bun.build({
      entrypoints: ["calendar-scroll-mount"],
      target: "browser",
      format: "iife",
      plugins: [
        {
          name: "mount",
          setup(b) {
            b.onResolve({ filter: /^calendar-scroll-mount$/ }, () => ({ path: "entry", namespace: "mount" }));
            b.onLoad({ filter: /.*/, namespace: "mount" }, () => ({
              loader: "ts",
              contents: `import {mountCalendarScroll} from ${JSON.stringify(resolve(root, "dist/browser/content/chart-calendar.js"))};
              document.getElementById('cleanup').onclick=mountCalendarScroll(document.querySelector('.k2b-chart'));`,
            }));
          },
        },
      ],
    });
    expect(build.success).toBe(true);
    const script = await build.outputs[0]!.text();
    const browser = await launchBrowser();
    try {
      const page = await browser.newPage({ reducedMotion: "reduce" });
      try {
        const errors = pageErrors(page);
        await page.setContent(`<style>${await Bun.file(resolve(root, "dist/styles.css")).text()}</style>
          <section class="k2b-ui" style="width:${width}px">${server}</section><button id="cleanup">Unmount</button>`);
        await settled(page);
        const chart = page.locator(".k2b-chart");
        const before = await chart.evaluate((e) => e.outerHTML);
        const sheets = await page.evaluate(() => document.adoptedStyleSheets.length);
        // Native clientWidth rounds to a whole pixel; CSS query lengths do not.
        const estimate = await chart.evaluate(scrollRange);
        expect(estimate.css).not.toBe(estimate.dom);
        await page.addScriptTag({ content: script });
        await settled(page);
        expect(errors).toEqual([]);
        expect(await chart.evaluate((e) => e.outerHTML)).toBe(before);
        expect(await page.evaluate(() => document.adoptedStyleSheets.length)).toBe(sheets + 1);
        const newest = await chart.evaluate(scrollRange);
        expect(newest.css).toBe(newest.dom);
        await chart.evaluate((e) => (e.scrollLeft = -e.scrollWidth));
        await settled(page);
        const oldest = await chart.evaluate(scrollRange);
        expect(oldest.css).toBe(oldest.dom);
        expect(await chart.evaluate((e) => e.outerHTML)).toBe(before);
        await page.locator("#cleanup").click();
        await settled(page);
        expect(await page.evaluate(() => document.adoptedStyleSheets.length)).toBe(sheets);
        expect(await chart.evaluate((e) => e.outerHTML)).toBe(before);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    } finally {
      await browser.close();
    }
  });
