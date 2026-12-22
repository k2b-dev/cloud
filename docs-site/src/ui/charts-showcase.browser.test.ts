import { afterAll, beforeAll, expect, test } from "bun:test";
import { launchBrowser, pageErrors, settled } from "../../../packages/ui/test/browser";
import { registerSsrTestPlugin } from "../../../packages/ui/test/ssr-test-plugin";

// Driven by the showcase registry: the real Fibel pages of the overview, every kind and both dashboards render on
// the server, hydrate without a console error into the same markup, and keep every frame in place while the state
// switch walks through data, loading, empty, error and stale, on a desktop and a phone.
type Browser = Awaited<ReturnType<typeof launchBrowser>>;
type Page = Awaited<ReturnType<Browser["newPage"]>>;

registerSsrTestPlugin(await import("../ssr"));
// buildAssets regenerates the example registry, so the list below is the one the pages draw.
await (await import("../build-assets")).buildAssets();
const { showcaseDashboards } = await import("./demo-sections/charts/dashboards");
const { chartShowcaseKinds } = await import("./demo-sections/charts/examples");
const { default: app } = await import("../server");

let browser: Browser | undefined;
let server: ReturnType<typeof Bun.serve> | undefined;
let origin: string;
beforeAll(async () => {
  browser = await launchBrowser();
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const response = await app.fetch(request);
      if (request.headers.has("x-server-geometry")) response.headers.set("content-security-policy", "script-src 'none'");
      return response;
    },
  });
  origin = `http://127.0.0.1:${server.port}`;
}, 120_000);
afterAll(async () => {
  try {
    await browser?.close();
  } finally {
    server?.stop(true);
  }
});

test("the Fibel navigation starts at the viewport edge on a tablet and on a wide display", async () => {
  const page = await browser!.newPage();
  try {
    for (const path of ["/en/ui/v2/forms-and-input", "/en/docs"]) {
      await page.goto(origin + path);
      const sidebar = page.locator(".fibel-app > .fibel-reader-grid > [data-sidebar]");
      for (const width of [1024, 1366, 1920, 2560]) {
        await page.setViewportSize({ width, height: 900 });
        await settled(page);
        const bounds = await sidebar.boundingBox();
        expect(bounds?.x).toBe(0);
        expect(bounds?.width).toBeGreaterThan(200);
        expect(await sidebar.evaluate((el) => Number.parseFloat(getComputedStyle(el).paddingInlineStart))).toBeGreaterThan(0);
      }
      await page.setViewportSize({ width: 390, height: 844 });
      await settled(page);
      expect(await sidebar.evaluate((el) => el.getBoundingClientRect().right)).toBeLessThanOrEqual(0);
    }
  } finally {
    await page.close();
  }
}, 60_000);

const states = ["Loading", "Empty", "Error", "Stale", "Data"];
/**
 * Island markup in a canonical form: @k2b/ssr renders islands again in the browser, so attribute order and the
 * generated ids (and the references to them) may differ; every element, attribute value and text must not.
 */
const islands = (page: Page) =>
  page.evaluate(() => {
    // Generated ids, and the marks of enhancements that run after mounting: tooltips move a title into their
    // popover, and scroll areas measure and mark their overflow.
    const generated = new Set([
      "id",
      "for",
      "aria-describedby",
      "aria-labelledby",
      "aria-controls",
      "data-hk",
      "title",
      "data-scrollbar-enhanced",
    ]);
    const canonical = (node: Node): string => {
      if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
      if (!(node instanceof Element)) return "";
      const attributes = [...node.attributes]
        .filter(
          (attribute) =>
            !generated.has(attribute.name) &&
            !attribute.name.startsWith("data-overflow") &&
            // The server writes an empty field's value; the browser sets the property instead.
            !(attribute.value === "" && (attribute.name === "style" || attribute.name === "class" || attribute.name === "value")),
        )
        .map((attribute) => {
          // The server writes class and style as text, the browser as tokens and declarations.
          const value =
            attribute.name === "class"
              ? attribute.value.split(/\s+/).filter(Boolean).sort().join(" ")
              : attribute.name === "style"
                ? attribute.value
                    .split(";")
                    .map((declaration) => declaration.replace(/\s+/g, ""))
                    // Tables measure their scroll bars and calendars their sticky header after mounting.
                    .filter(
                      (declaration) =>
                        declaration &&
                        !declaration.startsWith("--k2b-data-table-scroll") &&
                        !declaration.startsWith("--k2b-calendar-header"),
                    )
                    // The browser keeps fewer decimals: 12.000% reads 12%, 52.33333% reads 52.3333%.
                    .map((declaration) => declaration.replace(/\d+\.\d+/g, (number) => String(Number(Number(number).toFixed(3)))))
                    .sort()
                    .join(";")
                : // The chart core numbers sparkline gradients per process, so a server that rendered earlier pages counts on.
                  // A chart's own definitions take the id of its instance (generated, as above), and so do the
                  // references to them.
                  attribute.value
                    .replace(/stdlib-spark-grad-\d+/g, "stdlib-spark-grad")
                    .replace(/k2b-chart-tooltip-[\w-]+?-drawing/g, "k2b-chart-tooltip-ID-drawing");
          return `${attribute.name}="${value}"`;
        })
        .sort()
        .join(" ");
      return `<${node.localName}${attributes ? ` ${attributes}` : ""}>${[...node.childNodes].map(canonical).join("")}</${node.localName}>`;
    };
    return [...document.querySelectorAll("solid-island")].map((island) => [...island.childNodes].map(canonical).join(""));
  });
const frames = (page: Page, scope: string) =>
  page.evaluate(
    (selector) =>
      [...document.querySelectorAll(selector)].map((frame) =>
        [
          frame,
          frame.querySelector(".k2b-chart-explorer__title"),
          frame.querySelector(".k2b-chart-explorer__description"),
          frame.querySelector(".k2b-chart-explorer__viewport"),
        ].map((element) => {
          const box = element?.getBoundingClientRect();
          // Focusing a tall chart may scroll the page. Layout stability concerns its document position.
          return box
            ? [Math.round(box.x + window.scrollX), Math.round(box.y + window.scrollY), Math.round(box.width), Math.round(box.height)]
            : null;
        }),
      ),
    scope,
  );
/** The shared menu is ready once the island has replaced its server markup. */
const pick = async (page: Page, group: string, label: string) => {
  const trigger = page.getByRole("button", { name: new RegExp(`^${group} `) });
  await page.waitForFunction(
    () => document.querySelector(".ui-preview")?.closest("solid-island")?.firstChild?.nodeType === Node.ELEMENT_NODE,
  );
  if ((await trigger.innerText()).trim() !== label) {
    await trigger.click();
    await page.getByRole("menuitemradio", { name: label, exact: true }).click();
  }
  expect((await trigger.innerText()).trim(), `${group}: ${label}`).toBe(label);
  await settled(page);
};

const pickChartView = async (page: Page, view: "Table" | "Diagram") => {
  const stage = page.locator(".ui-charts-stage");
  const toggle = stage.getByRole("group", { name: "Chart view", exact: true });
  if (await toggle.count()) {
    await toggle.getByRole("button", { name: view }).click();
  } else {
    await stage.getByRole("button", { name: /^Chart view / }).click();
    await page.getByRole("menuitemradio", { name: view, exact: true }).click();
  }
  await settled(page);
};

const open = async (path: string, width: number) => {
  const plain = await browser!.newPage({ viewport: { width, height: 900 }, javaScriptEnabled: false });
  await plain.goto(`${origin}${path}`);
  const server = await islands(plain);
  await plain.close();
  const page = await browser!.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
  const errors = pageErrors(page);
  page.on("console", (message) => {
    if (message.type() === "error" || (message.type() === "warning" && /hydrat/i.test(message.text()))) errors.push(message.text());
  });
  await page.goto(`${origin}${path}`, { waitUntil: "networkidle" });
  await settled(page);
  expect(server.length).toBeGreaterThan(0);
  expect(await islands(page)).toEqual(server);
  return { page, errors };
};

test("the overview hydrates its live cards without a console error", async () => {
  const { page, errors } = await open("/en/ui/charts", 1280);
  try {
    expect(await page.locator(".ui-charts-card").count()).toBe(chartShowcaseKinds.length);
    const raised = await page
      .locator(".ui-charts-card")
      .evaluateAll((cards) =>
        cards.filter((card) => getComputedStyle(card).boxShadow !== "none").map((card) => card.querySelector("h3")?.textContent),
      );
    expect(raised).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 120_000);

test("the table and key figures have flat controls and no raised preview frame", async () => {
  for (const [kind, selector] of [
    ["table", ".k2b-dashboard-frame"],
    ["stats", ".k2b-stat-cell"],
  ] as const) {
    const { page, errors } = await open(`/en/ui/charts/${kind}`, 1280);
    try {
      await pick(page, "State", "Data");
      const state = page.getByRole("button", { name: /^State / });
      expect(await state.evaluate((el) => getComputedStyle(el).boxShadow)).toBe("none");
      await state.press("Enter");
      await page.getByRole("menuitemradio", { name: "Loading" }).press("Enter");
      expect(await state.innerText()).toBe("Loading");
      await pick(page, "State", "Data");
      expect(await page.getByRole("radiogroup", { name: "View", exact: true }).count()).toBe(0);
      const panels = page.locator(`.ui-charts-stage ${selector}`);
      expect(await panels.count()).toBeGreaterThan(0);
      expect(
        await panels.evaluateAll((els) =>
          els.every((el) => {
            const style = getComputedStyle(el);
            return style.boxShadow === "none" && style.borderRadius === "0px" && style.borderTopWidth === "0px";
          }),
        ),
      ).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }
}, 60_000);

for (const width of [1280, 390]) {
  test(`every kind's examples keep their frame in every state at ${width} px`, async () => {
    for (const kind of chartShowcaseKinds) {
      const { page, errors } = await open(`/en/ui/charts/${kind.slug}`, width);
      try {
        // Every kind that has a page today draws; slots belong only to dashboards waiting for other lanes.
        expect(await page.locator(".ui-charts-slot").count(), kind.kind).toBe(0);
        for (const example of kind.examples) {
          if (kind.examples.length > 1) await pick(page, "Example", example.title);
          const before = await frames(page, ".ui-charts-stage > :first-child");
          expect(before.length, example.id).toBe(1);
          // Charts inspect and turn into tables; blocks such as key figures draw with their own components.
          const block =
            Array.isArray(example.spec) || (typeof example.spec === "object" && example.spec !== null && "block" in example.spec);
          if (width === 1280 && !block) {
            // Focus inspects the first value: its tooltip names it, also for the first mark of the chart.
            await page.locator(".ui-charts-stage .k2b-chart[tabindex]").first().focus();
            const tooltip = page.locator('.ui-charts-stage [role="tooltip"]:popover-open');
            await tooltip.waitFor({ state: "visible" });
            expect((await tooltip.locator(".k2b-chart__tooltip-row").count()) > 0, example.id).toBe(true);
            await page.keyboard.press("Escape");
            // The table view lists the typed rows inside the same frame.
            await pickChartView(page, "Table");
            expect(await page.locator(".ui-charts-stage tbody tr").count(), example.id).toBeGreaterThan(0);
            expect(await frames(page, ".ui-charts-stage > :first-child").then((boxes) => boxes[0]![0])).toEqual(before[0]![0]);
            await pickChartView(page, "Diagram");
          }
          for (const state of states) {
            await pick(page, "State", state);
            if (!block && (state === "Empty" || state === "Error")) {
              const stage = page.locator(".ui-charts-stage");
              const motif = state === "Empty" ? "filter" : "error";
              expect(await stage.locator(`svg.k2-ill[data-name="${motif}"]:visible`).count(), example.id).toBe(1);
              if (state === "Error") expect(await stage.locator("button.k2-state-inline:visible").count(), example.id).toBe(1);
            }
            expect({ example: example.id, state, frames: await frames(page, ".ui-charts-stage > :first-child") }).toEqual({
              example: example.id,
              state,
              frames: before,
            });
          }
        }
        expect(errors, kind.kind).toEqual([]);
      } finally {
        await page.close();
      }
    }
  }, 600_000);
}

test("both dashboards keep every panel in place in every state", async () => {
  for (const dashboard of showcaseDashboards) {
    for (const width of [1440, 390]) {
      const { page, errors } = await open(`/en/ui/charts/dashboards/${dashboard.slug}`, width);
      try {
        const before = await frames(page, ".k2b-dashboard-section__grid > .k2b-dashboard-frame, .k2b-stat-cell");
        expect(before.length, dashboard.slug).toBeGreaterThan(4);
        // Every panel keeps its title and its controls on one row, also in a third of the grid and on a phone.
        const wrapped = await page.$$eval(".k2b-chart-explorer > .k2b-chart-explorer__header", (headers) =>
          headers.flatMap((header) => {
            const parts = [...header.children].map((part) => part.getBoundingClientRect());
            return parts.length > 1 && parts.at(-1)!.top >= parts[0]!.bottom - 2
              ? [header.querySelector(".k2b-chart-explorer__title")?.textContent ?? ""]
              : [];
          }),
        );
        expect({ dashboard: dashboard.slug, width, wrapped }).toEqual({ dashboard: dashboard.slug, width, wrapped: [] });
        for (const state of states) {
          await pick(page, "State", state);
          expect({
            dashboard: dashboard.slug,
            width,
            state,
            frames: await frames(page, ".k2b-dashboard-section__grid > .k2b-dashboard-frame, .k2b-stat-cell"),
          }).toEqual({
            dashboard: dashboard.slug,
            width,
            state,
            frames: before,
          });
        }
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }
  }
}, 600_000);

// Geometry comes from the real server document. Keep hydration in open()/the
// parity tests: starting every overview island is unrelated to these bounds.
// A script-src 'none' policy keeps the document exactly the server markup while
// test evaluation (settled, measurements) still runs. Set it in the fixture
// server so navigation needs no Playwright fetch/fulfill round trip.
const openServerGeometry = async (width: number, height: number, path: string) => {
  const page = await browser!.newPage({
    viewport: { width, height },
    reducedMotion: "reduce",
    extraHTTPHeaders: { "x-server-geometry": "true" },
  });
  const response = await page.goto(`${origin}${path}`, { waitUntil: "load" });
  expect(response!.ok()).toBe(true);
  await settled(page);
  return { page, response: response! };
};

for (const width of [390, 800, 1440, 1920]) {
  for (const path of ["/en/ui/charts/calendar", "/en/ui/charts/dashboards/newsletter", "/en/ui/charts"]) {
    test(`calendar starts flush with newest weeks in ${path} at ${width}px`, async () => {
      const { page, response } = await openServerGeometry(width, 1000, path);
      const errors = pageErrors(page);
      try {
        // Extract in Bun; normalize only the SVG fragment in the browser, not the whole overview again.
        const fragment = (await response.text()).match(/<svg\b[^>]*\bdata-calendar="true"[^>]*>[\s\S]*?<\/svg>/)?.[0];
        expect(fragment, path).toBeDefined();
        const serverSvg = await page.evaluate(
          (html) => new DOMParser().parseFromString(html!, "text/html").querySelector("svg")!.outerHTML,
          fragment,
        );
        // These are immediate reads of a settled server document. Native DOM queries avoid Playwright's
        // locator polling and repeated document scans on the large overview (#3021).
        const geometry = await page.evaluate(() => {
          const element = document.querySelector(".k2b-chart:has(svg[data-calendar])")!;
          const viewport = element.getBoundingClientRect();
          const drawing = element.querySelector(".k2b-chart__svg")!.getBoundingClientRect();
          const newest = element.querySelectorAll("[data-chart-datum] rect");
          const last = newest[newest.length - 1]!.getBoundingClientRect();
          const label = element.querySelector("[data-calendar-weekdays] text")!.getBoundingClientRect();
          const firstVisible = [...newest]
            .map((e) => e.getBoundingClientRect())
            .filter((b) => b.left >= label.right - 0.1)
            .sort((a, b) => a.left - b.left)[0]!;
          return {
            svg: element.querySelector(".k2b-chart__svg > svg[data-calendar]")!.outerHTML,
            left: element.scrollLeft,
            gap: drawing.width > viewport.width ? drawing.right - viewport.right : drawing.left - viewport.left,
            lastRight: last.right - viewport.right,
            lastLeft: last.left - viewport.left,
            cell: last.width,
            square: Math.abs(last.width - last.height),
            labelGap: firstVisible.left - label.right,
            labelLeft: label.left - viewport.left,
            railLeft: element.querySelector("[data-calendar-weekdays] > rect")!.getBoundingClientRect().left - viewport.left,
            height: drawing.height,
            viewportHeight: viewport.height,
          };
        });
        expect(geometry.svg, path).toBe(serverSvg);
        expect(Math.abs(geometry.gap), path).toBeLessThan(1);
        expect(geometry.labelGap, path).toBeGreaterThanOrEqual(0);
        expect(geometry.labelGap, path).toBeLessThanOrEqual(8);
        expect(geometry.labelLeft, path).toBeGreaterThanOrEqual(0);
        expect(geometry.railLeft, path).toBeLessThanOrEqual(0);
        expect(geometry.left, path).toBe(0);
        expect(geometry.lastRight, path).toBeLessThanOrEqual(1);
        expect(geometry.lastLeft, path).toBeGreaterThanOrEqual(0);
        expect(geometry.cell, path).toBeLessThanOrEqual(32.1);
        expect(geometry.square, path).toBeLessThan(0.2);
        expect(geometry.viewportHeight - geometry.height, path).toBeGreaterThanOrEqual(-1);
        expect(geometry.viewportHeight - geometry.height, path).toBeLessThanOrEqual(17);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    });
  }
}

for (const width of [390, 1440]) {
  test(`distribution overview cards keep axes and name/value blocks inside at ${width}px`, async () => {
    // This guard measures server SVGs. Hydrating every overview card belongs to
    // the separate parity test and must not consume this geometry test's budget.
    const { page } = await openServerGeometry(width, 900, "/en/ui/charts");
    const errors = pageErrors(page);
    try {
      const geometry = await page.evaluate(() => {
        const paretos = document.querySelectorAll('[data-chart-kind="pareto"]');
        const pareto = paretos[0]!;
        const ticks = [...pareto.querySelectorAll("svg > text")];
        const bounds = pareto.getBoundingClientRect();
        const treemaps = document.querySelectorAll('[data-chart-kind="treemap"]');
        const treemap = treemaps[0]!;
        return {
          paretos: paretos.length,
          ticks: ticks.length,
          ticksInside: ticks.every((tick) => {
            const box = tick.getBoundingClientRect();
            return box.left >= bounds.left - 1 && box.right <= bounds.right + 1;
          }),
          treemaps: treemaps.length,
          names: treemap.querySelectorAll("[data-treemap-name]").length,
          values: treemap.querySelectorAll("[data-treemap-value]").length,
          fits: [...treemap.querySelectorAll("[data-chart-datum]")].every((group) => {
            const text = group.querySelector("[data-treemap-name]");
            if (!text) return true;
            const cell = group.querySelector("rect")!.getBoundingClientRect(),
              name = text.getBoundingClientRect(),
              value = group.querySelector("[data-treemap-value]")?.getBoundingClientRect();
            return (
              name.left >= cell.left - 1 &&
              name.right <= cell.right + 1 &&
              name.bottom <= cell.bottom + 1 &&
              (!value ||
                (name.bottom <= value.top &&
                  value.left >= cell.left - 1 &&
                  value.right <= cell.right + 1 &&
                  value.bottom <= cell.bottom + 1))
            );
          }),
        };
      });
      expect(geometry.paretos).toBe(1);
      expect(geometry.ticks).toBeGreaterThan(0);
      expect(geometry.ticksInside).toBe(true);
      expect(geometry.treemaps).toBe(1);
      expect(geometry.names).toBeGreaterThan(0);
      expect(geometry.values).toBeGreaterThan(0);
      expect(geometry.fits).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
}

for (const width of [390, 1440]) {
  test(`small Sankey card keeps its source label inside the initial viewport at ${width}px`, async () => {
    const { page } = await openServerGeometry(width, 900, "/en/ui/charts");
    const errors = pageErrors(page);
    try {
      const geometry = await page.evaluate(() => {
        const cards = document.querySelectorAll('.ui-charts-card:has([data-chart-kind="sankey"])');
        const card = cards[0]!;
        const scroller = card.querySelector(".ui-charts-card__chart")!;
        const source = card.querySelector("[data-chart-datum]:has(rect) text")!;
        return {
          cards: cards.length,
          heading: card.querySelector("h1, h2, h3, h4, h5, h6, [role=heading]")!.textContent,
          left: scroller.scrollLeft,
          source: source.textContent,
          viewport: scroller.getBoundingClientRect().toJSON(),
          label: source.getBoundingClientRect().toJSON(),
          inside: [...card.querySelectorAll<SVGGraphicsElement>("[data-chart-datum] text")].every((element) => {
            const box = element.getBBox(),
              svg = element.closest("svg")!;
            return box.x >= 0 && box.x + box.width <= svg.viewBox.baseVal.width;
          }),
        };
      });
      expect(geometry.cards).toBe(1);
      expect(geometry.heading).toBe("Sankey");
      expect(geometry.left).toBe(0);
      expect(geometry.source).toContain("Clicked");
      expect(geometry.label.x).toBeGreaterThanOrEqual(geometry.viewport.x);
      expect(geometry.label.x + geometry.label.width).toBeLessThanOrEqual(geometry.viewport.x + geometry.viewport.width);
      expect(geometry.inside).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
}
