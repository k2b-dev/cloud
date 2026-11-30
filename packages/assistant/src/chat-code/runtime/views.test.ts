import { expect, test } from "bun:test";
import { checkCloudAiView, cloudAiViewSummary } from "@k2b/cloud/ai/browser";
import { BLOCK_LIMITS, bindView, blocksSummary, validateBlocks } from "@k2b/cloud/blocks";
import { createCloud } from "./cloud";
import { createViews, HISTOGRAM_MAX_BINS, normalizeChartDates, ViewRefSchema } from "./views";

/**
 * The server for these tests: a block view is checked as Gustav's chat views are (`checkGustavView`), an explorer by
 * its own reader. A single Chart block is recorded as its description, so the conversions read as charts.
 */
function fixture(timeZone = "UTC") {
  const specs: unknown[] = [];
  const views: unknown[] = [];
  const view = createViews(
    async (method, args) => {
      expect(method).toBe("view.save");
      const spec = args[0] as { version?: number; blocks?: { kind: string; description?: Record<string, unknown> }[] };
      if (spec.version === 1) {
        views.push(spec);
        const [block] = spec.blocks ?? [];
        specs.push(spec.blocks?.length === 1 && block?.kind === "Chart" ? { view: "chart", ...block.description } : spec);
        const blocks = validateBlocks(bindView(spec, {}).blocks, "result", { appId: "assistant", appPrefixes: [] });
        return { path: "/views/test-12345678.view.json", summary: blocksSummary(blocks) };
      }
      specs.push(spec);
      const checked = checkCloudAiView(spec);
      if ("issues" in checked) throw new Error(checked.issues.join("; "));
      return { path: "/views/test-12345678.view.json", ...cloudAiViewSummary(checked.view) };
    },
    { locale: "en-US", timeZone },
    true,
  );
  return { view, specs, views };
}

test("cloud.view saves one block or a list as one block view; Dates become the run's wall clock", async () => {
  const { view, views } = fixture("Europe/Berlin");
  const ref = await view({
    kind: "Detail",
    title: "Rechnung",
    items: [
      { label: "Fällig", value: new Date("2026-01-01T23:00:00Z") },
      { label: "Bezahlt", value: new Date("2026-01-02T08:15:00Z") },
      { label: "Betrag", value: 120, format: { style: "currency", currency: "EUR" } },
    ],
  });
  expect(views[0]).toEqual({
    version: 1,
    blocks: [
      {
        kind: "Detail",
        title: "Rechnung",
        items: [
          { label: "Fällig", value: "2026-01-02" },
          { label: "Bezahlt", value: "2026-01-02T09:15:00" },
          { label: "Betrag", value: 120, format: { style: "currency", currency: "EUR" } },
        ],
      },
    ],
  });
  expect(ViewRefSchema.parse(ref)).toEqual({ path: "/views/test-12345678.view.json", summary: expect.any(String) });
  await view([
    { kind: "Stats", items: [{ label: "Offen", value: 3, icon: "ti ti-receipt" }] },
    { kind: "Table", title: "Rows", columns: [{ path: ["n"], label: "N", type: "number" }], rows: [{ n: 1 }] },
  ]);
  expect((views[1] as { blocks: unknown[] }).blocks).toHaveLength(2);
});

test("cloud.view rejects what is no block before RPC, and the server's check names what to change", async () => {
  const { view, views } = fixture();
  await expect(view([])).rejects.toMatchObject({ code: "invalid", message: "blocks: Expected at least one block." });
  await expect(view(["text"])).rejects.toMatchObject({ code: "invalid", message: "blocks[0]: Expected an object." });
  expect(views).toEqual([]);
  // A Code page form has no place in the chat; the fixture's server rejects it as Cloud does.
  await expect(
    view({ kind: "Form", title: "F", action: "/x", fields: [{ name: "a", label: "A", type: "text" }], submit: "Go" }),
  ).rejects.toThrow("blocks_host");
});

test("cloud.view.chart saves one Chart block with the converted description", async () => {
  const { view, views } = fixture();
  await view.chart({ kind: "bar", title: "Counts", rows: [{ label: "A", n: 1 }], x: "label", y: "n" });
  expect(views[0]).toEqual({
    version: 1,
    blocks: [{ kind: "Chart", description: { kind: "bar", title: "Counts", data: [{ label: "A", value: 1 }] } }],
  });
});

test("the removed view forms name the blocks that replace them, before any RPC", async () => {
  const { view, specs } = fixture();
  const removed = view as unknown as Record<"group" | "table" | "stats" | "details", (spec: unknown) => Promise<unknown>>;
  for (const [name, kind] of [
    ["group", "Section"],
    ["table", "Table"],
    ["stats", "Stats"],
    ["details", "Detail"],
  ] as const)
    await expect(removed[name]({ title: "x" })).rejects.toMatchObject({
      code: "invalid",
      message: expect.stringContaining(`cloud.view.${name} is gone; use await cloud.view([{ kind: "${kind}"`),
    });
  expect(specs).toEqual([]);
});

test("a histogram keeps within the values one Chart block holds", async () => {
  expect(HISTOGRAM_MAX_BINS).toBe(BLOCK_LIMITS.chartValues);
  const { view } = fixture();
  const rows = [{ n: 1 }, { n: 2 }];
  // The block's own limit passes: 480 bins draw.
  await view.chart({
    kind: "histogram",
    title: "H",
    rows: Array.from({ length: 1_000 }, (_, n) => ({ n })),
    value: "n",
    bins: HISTOGRAM_MAX_BINS,
  });
  await expect(view.chart({ kind: "histogram", title: "H", rows, value: "n", bins: HISTOGRAM_MAX_BINS + 1 })).rejects.toMatchObject({
    code: "invalid",
    message: `bins: Use a bin count from 1 to ${HISTOGRAM_MAX_BINS}.`,
  });
});

test("HTML app createCloud rejects every view call before RPC", async () => {
  let calls = 0;
  const cloud = createCloud(
    async () => {
      calls++;
    },
    { locale: "en", timeZone: "UTC", user: null },
  );
  for (const method of [cloud.view, cloud.view.chart, cloud.view.explorer])
    await expect(method({} as never)).rejects.toMatchObject({
      code: "unavailable",
      message: "cloud.view works in code_run scripts; an app draws charts with cloud.chart().",
    });
  expect(calls).toBe(0);
});

test.each(["bar", "pie", "donut"])("converts %s rows and skips null y", async (kind) => {
  const { view, specs } = fixture();
  await view.chart({
    kind,
    title: "Counts",
    rows: [
      { label: "A", n: 1 },
      { label: "B", n: null },
    ],
    x: "label",
    y: "n",
    legend: false,
  });
  expect(specs[0]).toEqual({ view: "chart", kind, title: "Counts", legend: false, data: [{ label: "A", value: 1 }] });
});
test.each(["bar", "pie", "donut"])("converts %s Date and numeric labels in the run time zone", async (kind) => {
  const { view, specs } = fixture("Europe/Berlin");
  await view.chart({
    kind,
    title: "Days",
    rows: [
      { day: new Date("2025-12-31T23:00:00Z"), n: 1 },
      { day: new Date("2026-01-01T12:30:00Z"), n: 2 },
      { day: 3, n: 3 },
      { n: null },
      {},
    ],
    x: "day",
    y: "n",
  });
  expect(specs[0]).toMatchObject({
    data: [
      { label: "2026-01-01", value: 1 },
      { label: "2026-01-01T13:30:00", value: 2 },
      { label: "3", value: 3 },
    ],
  });
});
test.each(["bar", "pie", "donut"])("rejects missing and invalid %s labels with the row and column", async (kind) => {
  const { view } = fixture();
  for (const month of [undefined, null, {}, true, NaN, Infinity, new Date(NaN)])
    await expect(
      view.chart({
        kind,
        title: "Months",
        rows: [
          { month: "Jan", n: 1 },
          { month, n: 2 },
        ],
        x: "month",
        y: "n",
      }),
    ).rejects.toMatchObject({
      code: "invalid",
      message: expect.stringContaining("rows[1].month: Expected"),
    });
  await expect(view.chart({ kind, title: "Months", rows: [{ month: "Jan", n: 1 }, { n: 2 }], x: "month", y: "n" })).rejects.toMatchObject({
    code: "invalid",
    message: "rows[1].month: Expected a label: text, a number or a Date.",
  });
});
test.each(["line", "scatter"])("converts wide %s rows", async (kind) => {
  const { view, specs } = fixture();
  await view.chart({
    kind,
    title: "Trend",
    rows: [
      { day: 1, a: 2, b: 3 },
      { day: 2, a: 4, b: 5 },
    ],
    x: "day",
    y: ["a", "b"],
  });
  expect(specs[0]).toMatchObject({
    series: [
      {
        label: "a",
        data: [
          { x: 1, y: 2 },
          { x: 2, y: 4 },
        ],
      },
      {
        label: "b",
        data: [
          { x: 1, y: 3 },
          { x: 2, y: 5 },
        ],
      },
    ],
  });
});
test("long format keeps first-seen series order, dates use the run time zone", async () => {
  const { view, specs } = fixture("America/New_York");
  await view.chart({
    kind: "scatter",
    title: "Trend",
    rows: [
      { time: new Date("2026-01-02T00:30:00Z"), team: "B", n: 1 },
      { time: "2026-01-02", team: "A", n: 2 },
    ],
    x: "time",
    y: "n",
    series: "team",
  });
  expect(specs[0]).toMatchObject({
    series: [
      { label: "B", data: [{ x: "2026-01-01T19:30:00", y: 1 }] },
      { label: "A", data: [{ x: "2026-01-02", y: 2 }] },
    ],
  });
});
test("sparkline converts one y column", async () => {
  const { view, specs } = fixture();
  await view.chart({ kind: "sparkline", title: "Trend", rows: [{ n: 1 }, {}, { n: 2 }], y: "n", area: true });
  expect(specs[0]).toEqual({ view: "chart", kind: "sparkline", title: "Trend", area: true, data: [1, 2] });
});
test("long format keeps distinct values even when their labels match", async () => {
  const { view, specs } = fixture();
  await view.chart({
    kind: "scatter",
    title: "Groups",
    rows: [
      { x: 1, group: 1, n: 2 },
      { x: 2, group: "1", n: 3 },
    ],
    x: "x",
    y: "n",
    series: "group",
  });
  expect(specs[0]).toMatchObject({
    series: [
      { label: "1", data: [{ x: 1, y: 2 }] },
      { label: "1", data: [{ x: 2, y: 3 }] },
    ],
  });
});
test.each(["line", "scatter"])("rejects missing and invalid %s series cells", async (kind) => {
  const { view } = fixture();
  for (const group of [undefined, null, {}, true, NaN, Infinity, new Date(NaN)])
    await expect(
      view.chart({ kind, title: "Groups", rows: [{ x: 1, group, n: 2 }], x: "x", y: "n", series: "group" }),
    ).rejects.toMatchObject({
      code: "invalid",
      message: expect.stringContaining("rows[0].group: Expected"),
    });
  await expect(view.chart({ kind, title: "Groups", rows: [{ x: 1, n: 2 }], x: "x", y: "n", series: "group" })).rejects.toMatchObject({
    code: "invalid",
    message: "rows[0].group: Expected a label: text, a number or a Date.",
  });
});
test.each(["line", "scatter"])("groups equal %s Date series by wall-clock text in first-seen order", async (kind) => {
  const { view, specs } = fixture("Europe/Berlin");
  await view.chart({
    kind,
    title: "Groups",
    rows: [
      { x: 1, day: new Date("2025-12-31T23:00:00Z"), n: 1 },
      { x: 2, day: new Date("2026-01-01T12:30:00Z"), n: 2 },
      { x: 3, day: new Date("2025-12-31T23:00:00Z"), n: 3 },
      { x: 4, day: new Date("2026-01-01T12:30:00Z"), n: 4 },
      { x: 5, n: null },
    ],
    x: "x",
    y: "n",
    series: "day",
  });
  expect(specs[0]).toMatchObject({
    series: [
      {
        label: "2026-01-01",
        data: [
          { x: 1, y: 1 },
          { x: 3, y: 3 },
        ],
      },
      {
        label: "2026-01-01T13:30:00",
        data: [
          { x: 2, y: 2 },
          { x: 4, y: 4 },
        ],
      },
    ],
  });
});
test("canonical chart forms pass through for every kind including gauge", async () => {
  const { view, specs } = fixture();
  const charts = [
    { kind: "bar", data: [{ label: "A", value: 1 }] },
    { kind: "pie", data: [{ label: "A", value: 1 }] },
    { kind: "donut", data: [{ label: "A", value: 1 }] },
    {
      kind: "line",
      series: [
        {
          data: [
            { x: 0, y: 1 },
            { x: 1, y: 2 },
          ],
        },
      ],
    },
    { kind: "scatter", series: [{ data: [{ x: 0, y: 1 }] }] },
    { kind: "histogram", data: [1, 2, 3] },
    { kind: "gauge", value: 50 },
    { kind: "sparkline", data: [1, 2] },
  ];
  for (const chart of charts) await view.chart({ ...chart, title: "Result" });
  expect(specs).toHaveLength(8);
});
test("histogram counts all observations with nice edges instead of truncating raw values", async () => {
  const { view, specs } = fixture();
  const rows = Array.from({ length: 10000 }, (_, index) => ({ price: index / 100 }));
  await view.chart({ kind: "histogram", title: "Distribution", rows, value: "price", bins: 10 });
  const checked = checkCloudAiView(specs[0]);
  if ("issues" in checked || checked.view.view !== "chart" || checked.view.kind !== "bar") throw new Error("Expected binned chart");
  expect(checked.view.data.reduce((n, bin) => n + bin.value, 0)).toBe(rows.length);
  expect(checked.view.data[0]?.label).toBe("0–10");
  expect(checked.view.data.at(-1)?.label).toBe("90–100");
});
test("histogram uses half-open bins, includes the upper edge and handles equal values", async () => {
  const { view, specs } = fixture();
  await view.chart({ kind: "histogram", title: "Edges", rows: [0, 1, 2, 3, 4].map((n) => ({ n })), value: "n", bins: [0, 2, 4] });
  expect(specs[0]).toMatchObject({
    kind: "bar",
    data: [
      { label: "0–2", value: 2 },
      { label: "2–4", value: 3 },
    ],
  });
  await view.chart({ kind: "histogram", title: "Equal", rows: [{ n: 2 }, { n: 2 }], value: "n" });
  expect(specs[1]).toMatchObject({ data: [{ label: "2", value: 2 }] });
});
test.each([
  { values: [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7], bins: 7, counts: [1, 1, 1, 1, 1, 1, 2], first: "0–0.1" },
  { values: [0, 0.1, 0.2, 0.3, 0.4], bins: 4, counts: [1, 1, 1, 2], first: "0–0.1" },
  { values: [0, 1, 2, 3, 4], bins: 4, counts: [1, 1, 1, 2], first: "0–1" },
  { values: [0.3, 0.4, 0.5, 0.6, 0.7], bins: 4, counts: [1, 1, 1, 2], first: "0.3–0.4" },
])("generated histogram edges keep half-open counts: %j", async ({ values, bins, counts, first }) => {
  const { view, specs } = fixture();
  await view.chart({ kind: "histogram", title: "Edges", rows: values.map((n) => ({ n })), value: "n", bins });
  const checked = checkCloudAiView(specs[0]);
  if ("issues" in checked || checked.view.view !== "chart" || checked.view.kind !== "bar") throw new Error("Expected binned chart");
  expect(checked.view.data.map((bin) => bin.value)).toEqual([...counts]);
  expect(checked.view.data[0]?.label).toBe(first);
});
test("histogram rejects invalid or incomplete edges and bin counts", async () => {
  const { view } = fixture();
  for (const bins of [[1, 0], [1, 2], [0, 1], 0, 481, 1.5])
    await expect(view.chart({ kind: "histogram", title: "Edges", rows: [{ n: 0 }, { n: 2 }], value: "n", bins })).rejects.toMatchObject({
      code: "invalid",
    });
});
test("conversion errors name chart row and column, gauge cannot use rows", async () => {
  const { view } = fixture();
  await expect(view.chart({ kind: "bar", title: "Rows", rows: [{ name: "A", n: "1" }], x: "name", y: "n" })).rejects.toMatchObject({
    code: "invalid",
    message: expect.stringContaining("rows[0].n"),
  });
  await expect(view.chart({ kind: "gauge", title: "Rows", rows: [] })).rejects.toMatchObject({ code: "invalid" });
  await expect(view.chart({ kind: "sparkline", title: "Rows", rows: [{ a: 1, b: 2 }], y: ["a", "b"] })).rejects.toMatchObject({
    code: "invalid",
    message: "y: Choose one value column.",
  });
});
test("new convenience forms preserve first-seen labels and skip null observations", async () => {
  const { view, specs } = fixture();
  await view.chart({
    kind: "boxplot",
    title: "Boxes",
    rows: [{ name: "B", n: 2 }, { name: "A", n: 1 }, { name: "B", n: 3 }, { n: null }],
    x: "name",
    y: "n",
  });
  expect(specs[0]).toMatchObject({
    data: [
      { label: "B", values: [2, 3] },
      { label: "A", values: [1] },
    ],
  });
  await view.chart({
    kind: "heatmap",
    title: "Cells",
    rows: [{ col: "A", row: "B", n: 0.21 }, { n: null }],
    x: "col",
    y: "row",
    value: "n",
  });
  expect(specs[1]).toMatchObject({ data: [{ x: "A", y: "B", value: 0.21 }] });
  await view.chart({ kind: "barGauge", title: "Levels", rows: [{ name: "A", n: 12 }, { n: null }], x: "name", y: "n", max: 20 });
  expect(specs[2]).toMatchObject({ data: [{ label: "A", value: 12 }], max: 20 });
  await expect(view.chart({ kind: "stat", title: "Total", rows: [] })).rejects.toMatchObject({
    code: "invalid",
    message: "rows: A stat takes a value, not rows.",
  });
});

test.each(["line", "scatter"])(
  "%s midnight Dates use calendar days across the whole chart, references use wall-clock time",
  async (kind) => {
    const { view, specs } = fixture("Europe/Berlin");
    const dates = [new Date("2025-12-31T23:00:00Z"), new Date("2026-01-01T23:00:00Z")];
    await view.chart({
      kind,
      title: "Days",
      rows: dates.map((day, n) => ({ day, n })),
      x: "day",
      y: "n",
      references: [{ axis: "x", value: new Date("2026-01-03T11:30:00Z") }],
    });
    expect(specs[0]).toMatchObject({
      series: [
        {
          data: [
            { x: "2026-01-01", y: 0 },
            { x: "2026-01-02", y: 1 },
          ],
        },
      ],
      references: [{ axis: "x", value: "2026-01-03T12:30:00" }],
    });
  },
);

for (const timeZone of ["UTC", "America/New_York", "Asia/Tokyo"])
  test(`only app mode normalizes written ISO dates in ${timeZone}`, () => {
    const values = [
      "2026",
      "2026-01",
      "2026-01-02",
      "2026-01-02T10:00",
      "2026-01-02T10:00:00.123456",
      "2026-01-02 10:00:00",
      "2026-01-02T00:00:00.123",
      "not a date",
      "2026-01-02T10:00.123",
    ];
    const expected = [
      "2026-01-01",
      "2026-01-01",
      "2026-01-02",
      "2026-01-02T10:00",
      "2026-01-02T10:00:00",
      "2026-01-02T10:00:00",
      "2026-01-02T00:00:00",
      "not a date",
      "2026-01-02T10:00.123",
    ];
    const spec = {
      kind: "line",
      series: [{ data: values.map((x) => ({ x, y: 1 })) }],
      references: values.map((value) => ({ axis: "x", value })),
    };
    expect(normalizeChartDates(spec, timeZone, "", true)).toEqual({
      ...spec,
      series: [{ data: expected.map((x) => ({ x, y: 1 })) }],
      references: expected.map((value) => ({ axis: "x", value })),
    });
    expect(normalizeChartDates(spec, timeZone)).toEqual(spec);
  });

test("app mode converts Date and ISO offset variants for points and references", () => {
  const values = [
    new Date("2026-01-02T10:00:00Z"),
    "2026-01-02T10:00:00.123Z",
    "2026-01-02 11:00:00.123+01",
    "2026-01-02T11:00:00+0100",
    "2026-01-02 11:00:00+01:00",
    "2026-01-02T09:00:00-01",
    "2026-01-02 09:00:00.123-0100",
    "2026-01-02T09:00:00-01:00",
  ];
  const spec = {
    kind: "line",
    series: [{ data: values.map((x) => ({ x, y: 1 })) }],
    references: values.map((value) => ({ axis: "x", value })),
  };
  expect(normalizeChartDates(spec, "America/New_York", "", true)).toEqual({
    ...spec,
    series: [{ data: values.map(() => ({ x: "2026-01-02T05:00:00", y: 1 })) }],
    references: values.map(() => ({ axis: "x", value: "2026-01-02T05:00:00" })),
  });
});

test("explorer shares table conversion and returns its control summary", async () => {
  const { view, specs } = fixture("Europe/Berlin");
  const ref = await view.explorer({
    title: "Stock",
    rows: [
      { product: "A", price: 2, at: new Date("2026-01-01T23:00:00Z") },
      { product: "B", price: null, at: new Date("2026-01-02T23:00:00Z") },
    ],
    views: [{ id: "price", label: "Price", kind: "bar", x: "product", y: "price" }],
    controls: { step: "at" },
  });
  expect(specs[0]).toMatchObject({
    view: "explorer",
    columns: [
      { id: "product", type: "text" },
      { id: "price", type: "number" },
      { id: "at", type: "datetime" },
    ],
    rows: [
      { product: "A", price: 2, at: "2026-01-02T00:00:00" },
      { product: "B", price: null, at: "2026-01-03T00:00:00" },
    ],
  });
  expect(ref).toMatchObject({
    view: "explorer",
    rows: 2,
    columns: 3,
    step: true,
    filter: false,
    compare: false,
    views: [{ id: "price", label: "Price", kind: "bar" }],
  });
  await view.explorer({
    title: "Days",
    rows: [{ at: new Date("2026-01-01T23:30:00Z"), n: 2 }],
    columns: [{ id: "at", type: "date" }, "n"],
    views: [{ id: "day", label: "Day", kind: "scatter", x: "at", y: "n" }],
  });
  expect(specs[1]).toMatchObject({ rows: [{ at: "2026-01-02", n: 2 }] });
});
test.each([true, {}, [], Infinity, NaN])("explorer rejects unsupported cells: %j", async (cell) => {
  const { view, specs } = fixture();
  await expect(view.explorer({ title: "Cells", rows: [{ price: cell }], views: [] })).rejects.toMatchObject({
    code: "invalid",
    message: "rows[0].price: Unsupported cell; convert it to text or a number, or use a Cloud reference {type, id, title?}.",
  });
  expect(specs).toEqual([]);
});

test("explorer infers and preserves reference columns shared with table conversion", async () => {
  const { view, specs } = fixture();
  const item = { type: "spaces.item", id: "item-1", title: "Product", href: "/discard" };
  await view.explorer({
    title: "References",
    rows: [{ item, name: "Product", stock: 2 }],
    views: [{ id: "stock", label: "Stock", kind: "bar", x: "name", y: "stock" }],
  });
  expect(specs[0]).toMatchObject({
    columns: [
      { id: "item", type: "ref" },
      { id: "name", type: "text" },
      { id: "stock", type: "number" },
    ],
    rows: [{ item: { type: "spaces.item", id: "item-1", title: "Product" }, name: "Product", stock: 2 }],
  });
});

test("forecast and today coordinates normalize alongside their series", () => {
  const instant = new Date("2026-10-02T04:00:00Z");
  expect(
    normalizeChartDates(
      {
        kind: "line",
        series: [{ data: [{ x: instant, y: 1 }] }],
        forecast: { from: instant, band: [[0, 2]] },
        marker: { at: instant, label: "Today" },
      },
      "America/New_York",
      "",
      true,
    ),
  ).toEqual({
    kind: "line",
    series: [{ data: [{ x: "2026-10-02", y: 1 }] }],
    forecast: { from: "2026-10-02", band: [[0, 2]] },
    marker: { at: "2026-10-02", label: "Today" },
  });
});

test("calendar pairs convert Date values to the run's day", () => {
  expect(
    normalizeChartDates({ kind: "heatmap", layout: "calendar", data: [[new Date("2026-01-01T23:30:00Z"), 5]] }, "Europe/Berlin"),
  ).toMatchObject({ data: [["2026-01-02", 5]] });
});
