import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { registerSsrTestPlugin } from "../../../../../../../../packages/ui/test/ssr-test-plugin";
import { exampleFiles, isExampleList } from "./files";
import { writeExampleRegistry } from "./generate";

registerSsrTestPlugin({ dev: true, rootDir: import.meta.dir });
// Like every Fibel start and build: lanes add example files on main without touching the generated list.
writeExampleRegistry();
const { showcaseDashboards } = await import("../dashboards");
const { resolveDrawing } = await import("../resolve");
const { GUIDANCE_LIMIT, kindGuidance, schemaValues } = await import("../guidance");
const { chartShowcaseExamples, chartShowcaseKinds, chartShowcaseQuestions } = await import(".");

test("every example file in the folder reaches the registry", () => {
  expect(exampleFiles().length).toBeGreaterThanOrEqual(14);
  for (const file of exampleFiles()) {
    const module = require(resolve(import.meta.dir, file)) as Record<string, unknown>;
    const examples = Object.values(module).filter(isExampleList).flat();
    expect(examples.length, file).toBeGreaterThan(0);
    for (const example of examples)
      expect(
        chartShowcaseExamples.some((entry) => entry.id === example.id),
        `${file}: ${example.id}`,
      ).toBe(true);
  }
});

test("examples have unique URL-safe ids, a known question and complete guidance", () => {
  const ids = chartShowcaseExamples.map((example) => example.id);
  expect(new Set(ids).size).toBe(ids.length);
  const questions = new Set(chartShowcaseQuestions.map((question) => question.id));
  for (const example of chartShowcaseExamples) {
    expect(example.id).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    expect(questions.has(example.question), example.id).toBe(true);
    for (const list of [example.useFor, example.avoidFor, example.a11y, example.options])
      expect(list.length, example.id).toBeGreaterThan(0);
  }
  expect(new Set(chartShowcaseKinds.map((kind) => kind.slug)).size).toBe(chartShowcaseKinds.length);
});

test("every example of a kind that exists today draws, never as a slot", () => {
  for (const example of chartShowcaseExamples) {
    const drawing = resolveDrawing(example.spec);
    expect(drawing.mode, example.id).not.toBe("slot");
    if (drawing.mode === "snapshot") {
      expect(drawing.snapshot.marks.length, example.id).toBeGreaterThan(0);
      // Every mark, the first one too, names its values in the tooltip.
      for (const mark of drawing.snapshot.marks) expect(mark.tooltip.rows.length, `${example.id} ${mark.key}`).toBeGreaterThan(0);
      expect(drawing.rows.length, example.id).toBeGreaterThan(0);
    }
    if (drawing.mode === "live") expect(drawing.rows.length, example.id).toBeGreaterThan(0);
  }
});

test("a description with an option this build does not know becomes a slot instead of a smaller chart", () => {
  const known = resolveDrawing({
    kind: "line",
    title: "Balance",
    series: [
      {
        data: [
          { x: 1, y: 2 },
          { x: 2, y: 3 },
        ],
      },
    ],
  });
  expect(known.mode).toBe("snapshot");
  const unknown = resolveDrawing({
    kind: "line",
    title: "Balance",
    series: [
      {
        data: [
          { x: 1, y: 2 },
          { x: 2, y: 3 },
        ],
      },
    ],
    notAnOption: true,
  });
  expect(unknown).toMatchObject({ mode: "slot", kind: "line" });
  expect(resolveDrawing({ kind: "notAKind", title: "Flows", nodes: [] })).toMatchObject({ mode: "slot", kind: "notAKind" });
  expect(resolveDrawing({ block: "notABlock", items: [] })).toMatchObject({ mode: "slot", kind: "notABlock" });
});

test("a dashboard panel draws as soon as an example with its kind, layout and options draws", () => {
  // A slot only waits for a kind or option this build lacks; a mistake in the panel's own data must not hide it.
  const fields = (spec: unknown) =>
    spec !== null && typeof spec === "object" && !Array.isArray(spec) ? (spec as Record<string, unknown>) : {};
  const drawn = chartShowcaseExamples
    .map((example) => fields(example.spec))
    .filter((spec) => resolveDrawing(spec as never).mode !== "slot");
  // Words around the chart say nothing about what the build can draw.
  const presentation = new Set(["title", "subtitle", "tooltip"]);
  const covered = (spec: Record<string, unknown>) =>
    drawn.some(
      (example) =>
        (example.kind ?? example.block) === (spec.kind ?? spec.block) &&
        example.layout === spec.layout &&
        Object.keys(spec).every((key) => presentation.has(key) || key in example),
    );
  const panels = showcaseDashboards.flatMap((dashboard) =>
    dashboard.sections.flatMap((section) =>
      section.panels.map((panel) => ({ id: `${dashboard.slug} ${panel.id}`, spec: fields(panel.spec) })),
    ),
  );
  const checked = panels.filter((panel) => covered(panel.spec));
  // Kinds and options on main today: at least the calendars and the blocks.
  expect(checked.length).toBeGreaterThanOrEqual(4);
  for (const panel of checked) {
    const drawing = resolveDrawing(panel.spec as never);
    expect(drawing.mode === "slot" ? drawing.reason : "draws", panel.id).toBe("draws");
  }
  // Broken data in a covered panel is caught, not taken for a later option.
  const calendar = checked.find((panel) => panel.spec.layout === "calendar")!;
  const broken = { ...calendar.spec, data: [["2026-02-30", 1]] };
  expect(covered(broken)).toBe(true);
  expect(resolveDrawing(broken as never).mode).toBe("slot");
});

test("a kind's page lists each option once, with the values the schema accepts, and short guidance", () => {
  for (const kind of chartShowcaseKinds) {
    const { options, useFor, avoidFor, a11y } = kindGuidance(kind);
    const names = options.map((option) => option.name);
    expect(new Set(names).size, kind.kind).toBe(names.length);
    // A detail such as forecast.from belongs to its option.
    for (const name of names.filter((name) => name.includes("."))) expect(names, `${kind.kind} ${name}`).not.toContain(name.split(".")[0]);
    for (const list of [useFor, avoidFor]) expect(list.length, kind.kind).toBeLessThanOrEqual(GUIDANCE_LIMIT);
    // The keyboard is described once.
    expect(a11y.filter((item) => /arrow keys/i.test(item)).length, kind.kind).toBeLessThanOrEqual(1);
  }
  // Enumerated options read their values from the schema, such as every bar layout once the build has them.
  for (const kind of chartShowcaseKinds) {
    const spec = kind.examples[0]!.spec as Record<string, unknown>;
    for (const option of kindGuidance(kind).options) {
      const values = typeof spec.kind === "string" ? schemaValues(spec.kind, option.name) : undefined;
      if (values) expect(option.type, `${kind.kind}.${option.name}`).toBe(values.map((value) => JSON.stringify(value)).join(" | "));
    }
  }
  // An option this build rejects is not listed.
  const bar = kindGuidance(chartShowcaseKinds.find((kind) => kind.kind === "bar")!);
  expect(bar.options.some((option) => option.name === "layout")).toBe(schemaValues("bar", "layout") !== undefined);
});

test("dashboard panels have unique ids and say what each slot stands for", () => {
  for (const dashboard of showcaseDashboards) {
    const ids = dashboard.sections.flatMap((section) => section.panels.map((panel) => panel.id));
    expect(new Set(ids).size, dashboard.slug).toBe(ids.length);
    for (const panel of dashboard.sections.flatMap((section) => section.panels)) expect(panel.intended.length, panel.id).toBeGreaterThan(0);
  }
});

test("the Liquidity Balance panel draws the full forecast rather than a catalog placeholder", () => {
  const dashboard = showcaseDashboards.find((entry) => entry.slug === "liquidity")!;
  const panel = dashboard.sections.flatMap((section) => section.panels).find((entry) => entry.id === "balance-line")!;
  const drawing = resolveDrawing(panel.spec);
  expect(drawing.mode).toBe("snapshot");
  if (drawing.mode !== "snapshot") throw new Error("The balance must be drawable");
  expect(drawing.snapshot.svg).toContain("k2b-line-forecast-band");
  expect(drawing.snapshot.svg).toContain("k2b-line-threshold");
  expect(drawing.snapshot.svg).toContain("k2b-line-marker");
  expect(drawing.rows).toHaveLength(96);
  expect(drawing.legend.map((entry) => entry.label)).toEqual(["Balance"]);
});
