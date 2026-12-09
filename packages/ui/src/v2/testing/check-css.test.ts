import { expect, test } from "bun:test";
import { checkV2Css } from "@k2b/ui/v2/testing";

test("app CSS cannot restyle v2 parts or assign their spacing tokens", () => {
  const findings = checkV2Css(
    [
      "/* .k2-row { margin: 8px; } */",
      ".k2-row { margin-block: 8px; }",
      "@media (width > 800px) {",
      '  [data-k2-part="Section"] { padding: 12px; }',
      "}",
      ".app { --k2-edge: 24px; }",
    ].join("\n"),
  );
  expect(findings.map(({ line }) => line)).toEqual([2, 4, 6]);
  expect(findings[0]?.message).toContain(".k2-row");
  expect(findings[1]?.message).toContain("data-k2-part");
  expect(findings[2]?.message).toContain("--k2-edge");
});

test("a Canvas drawing can style its own elements and read v2 tokens", () => {
  expect(
    checkV2Css(
      [".drawing { color: var(--k2-text); }", '[data-k2-canvas="map"] .marker { fill: red; }', "/* --k2-edge: 24px; .k2-row {} */"].join(
        "\n",
      ),
    ),
  ).toEqual([]);
});
