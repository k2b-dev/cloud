import { expect, test } from "bun:test";
import { checkPhoneBoundarySource } from "./phone-boundary";

const css = "apps/cloud/services/example/src/styles/app.css";
const tsx = "apps/cloud/services/example/src/Workspace.tsx";
const old = ["48rem", "47.99rem", "47.999rem", "768px", "767px", "767.98px"];
const lines = (file: string, source: string) => checkPhoneBoundarySource(file, source).map(({ line }) => line);

test("finds the old phone boundary in CSS media conditions, also negated, nested and over several lines", () => {
  for (const value of old)
    for (const bound of ["min", "max"]) {
      const source = `/* @media (${bound}-width: ${value}) {} */\n@layer app {\n@media\n not all and (${bound}-width: ${value}) { .x { display: none; } }\n}`;
      expect(lines(css, source)).toEqual([3]);
    }
  expect(lines(css, "@media (width < 48rem) { .x {} }\n@media (width >= 768px) { .x {} }")).toEqual([1, 2]);
});

test("finds it in any string or template of TypeScript, the way matchMedia, query constants and inline styles carry it", () => {
  expect(
    lines(
      tsx,
      [
        "// matchMedia('(max-width: 47.999rem)')",
        'const PHONE_QUERY = "(max-width: 47.999rem)";',
        "matchMedia(`not all and (min-width: 768px)`);",
        "const rule = `@media not all and (min-width:48rem){${host}{display:none}}`;",
      ].join("\n"),
    ),
  ).toEqual([2, 3, 4]);
});

test("leaves the phone boundary, wider steps, container queries, content widths, pointer and motion alone", () => {
  for (const source of [
    "@media not all and (min-width: 1024px) { .x {} }",
    "@media (max-width: 63.999rem) { .x {} }",
    "@media (min-width: 80rem) { .x {} }",
    "@container k2b-app-area (min-width: 48rem) { .x {} }",
    "@media (min-width: 1024px) { @container k2-host (width >= 768px) { .x {} } }",
    ".x { max-width: 48rem; width: min(96vw, 48rem); }",
    "@media (pointer: coarse), (prefers-reduced-motion: reduce) { .x {} }",
  ])
    expect(lines(css, source)).toEqual([]);
  expect(lines(tsx, 'const style = { "max-width": "48rem" }; const box = "@container k2b-app-area (max-width: 47.999rem)";')).toEqual([]);
});

test("skips tests, browser fixtures and suites, build outputs, and source outside a package's src", () => {
  for (const file of [
    "apps/cloud/services/example/src/app.browser.test.ts",
    "apps/cloud/services/example/src/app.browser-harness.tsx",
    "apps/cloud/services/example/src/app.browser-suite.ts",
    "apps/cloud/services/example/src/__tests__/app.ts",
    "apps/cloud/services/example/dist/app.ts",
    "apps/cloud/docs/src/ui/demo.tsx",
  ])
    expect(lines(file, 'matchMedia("(max-width: 767px)")')).toEqual([]);
});
