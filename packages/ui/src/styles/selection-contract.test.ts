import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cssDeclarations, parseCssRules, splitTopLevel } from "./css-contract-test-helpers";

// Include nested imports such as file-grid.css as well as entry.css's imports.
const rules = readdirSync(import.meta.dir)
  .filter((file) => file.endsWith(".css"))
  .flatMap((file) => parseCssRules(file, readFileSync(resolve(import.meta.dir, file), "utf8")));
const declarations = (selector: string) => {
  const matches = rules.filter((rule) => rule.selector === selector && !rule.context);
  expect(matches.length, selector).toBeGreaterThan(0);
  return cssDeclarations(matches.map((rule) => rule.body).join(";"));
};
const sidebar = ".k2b-ui .k2b-app-workspace__sidebar-item";
const icon = ".k2b-ui .k2b-app-workspace__sidebar-icon-action";
const navFill = [
  `${sidebar}.is-active`,
  `${sidebar}.is-active:hover`,
  `${sidebar}[data-variant="card"].is-active`,
  `${icon}.is-active`,
  `${icon}.is-active:hover`,
  ".k2b-ui .k2b-navigation__row[data-active] > .k2b-navigation__control",
  // The open page of a touch app's sidebar, and the one a press is loading, like a web sidebar's selected row.
  '.k2b-ui .k2b-mobile-shell__sidebar a[aria-current="page"]',
  '.k2b-ui .k2b-mobile-shell__sidebar a[aria-current="page"]:hover',
  ".k2b-ui .k2b-mobile-shell__sidebar a[data-k2b-pending]",
];
// The stacked object chip below 64rem (#1441) is the same selected navigation fill.
const stackedChip =
  '.k2b-ui .k2b-app-workspace__sidebar[data-mobile="stacked"] > .k2b-app-workspace__sidebar-desktop :is( .k2b-app-workspace__sidebar-body > .k2b-app-workspace__sidebar-item, .k2b-app-workspace__sidebar-section-content > .k2b-app-workspace__sidebar-item ):is(.is-active, [aria-current], :has(> [aria-current]))';
// A segment and a menu's row of choices are raised on their track, the same in every app; tabs and view tabs take a light
// fill in the app ink. No navigation fill.
const raised = [
  '.k2b-ui .k2b-segmented-control__option[aria-checked="true"]',
  '.k2b-ui .k2b-dropdown__row > .k2b-dropdown__item[data-selected="true"]',
];
const fillSelected = [
  '.k2b-ui .k2b-tabs__list button[aria-selected="true"]',
  '.k2b-ui .k2b-tabs[data-variant="pill"] .k2b-tabs__item:has([aria-selected="true"])',
  '.k2b-ui .k2b-view-tabs__tab[aria-current="page"]',
];
const selectedFill = "color-mix(in srgb, var(--k2b-app-workspace-active) var(--k2b-edge-selected-fill), var(--k2b-surface))";
const navInk = [
  `${sidebar}.is-active`,
  `${sidebar}[data-variant="object"].is-active:not(.has-action)`,
  `${sidebar}[data-variant="object"].is-active .k2b-app-workspace__sidebar-item-main`,
  `${icon}.is-active`,
  `${icon}.is-active:hover`,
  ".k2b-ui .k2b-navigation__row[data-active] > .k2b-navigation__control",
];
// A selected table row mixes a stronger fill of its own (see the table test below).
const tableRow = '.k2b-ui .k2b-data-table__row[data-selected="true"]';
const rows = ['.k2b-ui .k2b-file-grid__item[aria-selected="true"]', '.k2b-ui .k2b-content-file-tree__row[data-state="selected"]'];

describe("selection hooks", () => {
  test("one navigation fill and one row fill alias platform selection and action without color-mix", () => {
    const scope = declarations(".k2b-ui");
    for (const hook of ["--k2b-app-workspace-selected", "--k2b-row-selected"]) {
      expect(scope.get(hook), hook).toEqual(["var(--k2b-selected)"]);
      expect(scope.get(hook)!.join()).not.toContain("color-mix(");
    }
    expect(scope.get("--k2b-app-workspace-active")).toEqual(["var(--k2b-action)"]);
    // --k2b-app-workspace-selected is the navigation fill; no second hook or alias means the same.
    expect(rules.filter((rule) => rule.body.includes("--k2b-nav-selected")).map((rule) => rule.selector)).toEqual([]);
  });

  test("navigation uses the host fill and ink, including selected hover", () => {
    for (const selector of navFill)
      expect(declarations(selector).get("background"), selector).toEqual(["var(--k2b-app-workspace-selected)"]);
    const chip = rules.filter((rule) => rule.selector === stackedChip && rule.context.startsWith("@container k2b-app-area"));
    expect(chip.length).toBeGreaterThan(0);
    expect(cssDeclarations(chip.map((rule) => rule.body).join(";")).get("background")).toEqual(["var(--k2b-app-workspace-selected)"]);
    for (const selector of navInk) expect(declarations(selector).get("color"), selector).toEqual(["var(--k2b-app-workspace-active)"]);
    expect(declarations(`${sidebar}.is-active`).get("font-weight")).toEqual(["600"]);
  });

  test("a chosen segment is raised from the shared tokens, tabs and view tabs take a fill in the host ink", () => {
    for (const selector of [...raised, ...fillSelected]) {
      const selected = declarations(selector);
      const isRaised = raised.includes(selector);
      expect(selected.get("--k2b-edge-color"), selector).toBeUndefined();
      expect(selected.get("box-shadow"), selector).toEqual(isRaised ? ["var(--k2-seg-shadow)"] : undefined);
      expect(selected.get("background"), selector).toEqual([isRaised ? "var(--k2-seg-chosen)" : selectedFill]);
      if (isRaised) expect(selected.get("color"), selector).toEqual(["var(--k2-seg-chosen-ink)"]);
      expect(
        [...selected.keys()].filter((property) => /^(?:font(?:-weight)?|padding(?:-.+)?|border(?:-.+)?)$/.test(property)),
        selector,
      ).toEqual([]);
    }
    // Only these chosen values read the one shadow of a control, in either sheet, and the field that glides to one of them.
    const v2 = parseCssRules("v2.css", readFileSync(resolve(import.meta.dir, "../v2/v2.css"), "utf8"));
    const readers = [...rules, ...v2].filter((rule) => rule.body.includes("var(--k2-seg-shadow)")).map((rule) => rule.selector);
    expect(readers.sort()).toEqual(
      [
        ...raised,
        '.k2-ui .k2-seg-item:is([aria-checked="true"], [aria-current="true"])',
        '.k2-ui .k2-bar-end > .k2-tools[aria-label] > .k2-btn[aria-pressed="true"][data-icon-only]',
        '.k2b-ui .k2b-balance-flow__views button[aria-pressed="true"]',
        '[data-k2-seg-glide]:is( [aria-checked="true"], [aria-pressed="true"], [aria-current]:not([aria-current="false"]), [data-selected="true"], :has(> input:checked) )::before',
      ].sort(),
    );
  });

  test("no place around a choice paints its values", () => {
    // A rule of the place, such as `.sheet .k2b-dropdown__item`, outweighs the look of the value itself, often on a narrow
    // screen only: the chosen one then looks like the others. A place names its own entries: `.section > .k2b-dropdown__item`.
    const v2 = parseCssRules("v2.css", readFileSync(resolve(import.meta.dir, "../v2/v2.css"), "utf8"));
    const painted = [...rules, ...v2]
      .filter((rule) => [...cssDeclarations(rule.body).keys()].some((property) => /^(?:background|border|box-shadow)/.test(property)))
      .map((rule) => splitTopLevel(rule.selector, " "))
      .filter((parts) => /\.(?:k2b-segmented-control__option|k2b-dropdown__item|k2-seg-item)(?![\w-])/.test(parts.at(-1)!));
    expect(painted.length).toBeGreaterThan(0);
    expect(painted.filter((parts) => ![">", ".k2b-ui", ".k2-ui"].includes(parts.at(-2) ?? "")).map((parts) => parts.join(" "))).toEqual([]);
  });

  test("content selection changes paint without weight, padding, or border width", () => {
    // The selected row mixes into the surface it lies on: an island's surface inside an island.
    expect(declarations(tableRow).get("background")).toEqual([
      "color-mix(in srgb, var(--k2b-app-workspace-active) 16%, var(--k2b-surface-beneath, var(--k2b-surface)))",
    ]);
    for (const selector of [tableRow, ...rows]) {
      const selected = declarations(selector);
      if (selector !== tableRow) expect(selected.get("background"), selector).toEqual(["var(--k2b-row-selected)"]);
      expect(
        [...selected.keys()].filter((property) => /^(?:font(?:-weight)?|padding(?:-.+)?|border(?:-.+)?-width|border)$/.test(property)),
        selector,
      ).toEqual([]);
      for (const rule of rules.filter((rule) => rule.selector === selector)) {
        // @apply must not sneak in weight or geometry changes.
        expect(rule.body, selector).not.toMatch(/@apply[^;]*(?:font-|p[trblxyse]?-|border(?:-\d|\s|;))/);
      }
    }
  });

  test("control options and pressed states retain platform selection", () => {
    // Select and Combobox render .k2b-choice-option; ChoiceGroups also has its own button rule.
    for (const selector of [
      '.k2b-ui .k2b-choice-option[aria-selected="true"]',
      '.k2b-ui .k2b-choice-groups > button[aria-checked="true"]',
      '.k2b-ui .k2b-autocomplete__option[aria-selected="true"]',
      ".k2b-ui .k2b-pagination__page.is-current",
      '.k2b-ui .k2b-date-durations button[aria-pressed="true"]',
      '.k2b-ui .k2b-toolbar .k2b-button[aria-pressed="true"]',
      '.k2b-ui .k2b-toolbar .k2b-button[aria-pressed="true"]:hover:not(:disabled)',
      '.k2b-ui .k2b-emoji-picker__tones > button[aria-checked="true"]',
      '.k2b-ui .k2b-emoji-picker__groups > button[aria-current="true"]',
      '.k2b-ui .k2b-range-picker__option[data-selected="true"]',
      ".k2b-ui .k2b-message-row[data-own] .k2b-message-row__bubble",
    ])
      expect(declarations(selector).get("background"), selector).toEqual(["var(--k2b-selected)"]);
  });

  test("MarkdownEditor marks active formatting with the glyph colour alone", () => {
    const tool = ".k2b-ui .k2b-markdown-editor__tool";
    expect(declarations(tool).get("background")).toEqual(["transparent"]);
    const active = declarations(`${tool}[aria-pressed="true"]`);
    expect(active.get("color")).toEqual(["var(--k2b-action)"]);
    expect(active.has("background")).toBe(false);
  });

  test("framed ChoiceList rows use platform selection without individual card edges", () => {
    const frame = '.k2b-ui .k2b-choice-list[data-variant="list"]';
    expect(declarations(frame).get("border")).toEqual(["1px solid var(--k2b-border)"]);
    expect(declarations(frame).get("overflow")).toEqual(["hidden"]);
    expect(declarations(`${frame} > .k2b-choice-list__option`).get("box-shadow")).toEqual(["none"]);
    expect(declarations(`${frame} > .k2b-choice-list__option[aria-checked="true"]`).get("background")).toEqual([
      "color-mix(in srgb, var(--k2b-selected) 50%, var(--k2b-surface))",
    ]);
    const focus = declarations(`${frame} > .k2b-choice-list__option:focus-visible`);
    expect(focus.get("outline")).toEqual(["var(--k2b-focus-width) solid var(--k2b-edge-focus)"]);
    expect(focus.get("outline-offset")).toEqual(["calc(-1 * var(--k2b-focus-width))"]);
    expect(declarations(`${frame} > .k2b-choice-list__option:disabled`).get("opacity")).toEqual(["1"]);
  });

  test("other controls retain their solid action fill", () => {
    for (const selector of ['.k2b-ui .k2b-date-grid button[aria-selected="true"]', '.k2b-ui .k2b-date-months button[data-selected="true"]'])
      expect(declarations(selector).get("background"), selector).toEqual(["var(--k2b-action-solid)"]);
  });

  test("only the listed navigation and content rules consume selection hooks", () => {
    for (const [hook, allowed] of [
      ["--k2b-app-workspace-selected", [...navFill, stackedChip]],
      ["--k2b-row-selected", rows],
    ] as const) {
      const consumers = rules.filter((rule) => [...cssDeclarations(rule.body).values()].flat().some((value) => value.includes(hook)));
      expect(consumers.map((rule) => rule.selector).sort(), hook).toEqual([...allowed].sort());
    }
  });
});
