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

test("the host can set its documented app and amount colours on the scope in each theme", () => {
  expect(
    checkV2Css(`
    .k2-ui { --k2-app: #2563eb; --k2-app-ink: #1d4ed8; }
    .dark .k2-ui, .k2-ui[data-theme="dark"] { --k2-amount-in: teal; --k2-amount-out: violet; }
    body.workshop.k2-ui { --k2-app: var(--brand); }
    .dark .app-accent-scope .k2-ui:not([data-theme="light"], [data-theme="light"] .k2-ui) { --k2-app-ink: #e0f2fe; }
  `),
  ).toEqual([]);
});

test("host colour configuration gives no permission to change spacing or restyle a part", () => {
  for (const css of [
    ".k2-ui { --k2-app: blue; --k2-edge: 24px; }",
    ".k2-ui { --k2-app: blue; padding: 24px; }",
    ".k2-ui .k2-row { --k2-app: blue; }",
    ".drawing { --k2-app: blue; }",
    ".k2-ui:not(.k2-row) { --k2-app: blue; }",
    ".k2-ui :not(.drawing) { --k2-app: red; }",
    ".k2-ui [class] { --k2-app: red; }",
    '.k2-ui [data-theme="dark"] { --k2-app: red; }',
  ])
    expect(checkV2Css(css).length).toBeGreaterThan(0);
});

test("theme modifiers on the host allow documented colours, without granting descendant overrides", () => {
  for (const modifier of ["where", "is", "not"]) {
    expect(checkV2Css(`.k2-ui:${modifier}([data-theme="dark"]) { --k2-app: #2563eb; }`)).toEqual([]);
    expect(checkV2Css(`.k2-ui :${modifier}([data-theme="dark"]) { --k2-app: #2563eb; }`).length).toBeGreaterThan(0);
    expect(checkV2Css(`.k2-ui:${modifier}(.k2-row) { --k2-app: #2563eb; }`).length).toBeGreaterThan(0);
  }
});

test("a comment between host modifiers preserves the compound and the following finding's line", () => {
  for (const comment of ["/**/", "/* theme\n modifier */"]) {
    const host = `.k2-ui${comment}[data-theme="dark"] { --k2-app: blue; }`;
    expect(checkV2Css(host)).toEqual([]);
    expect(checkV2Css(`.k2-ui ${comment}[data-theme="dark"] { --k2-app: blue; }`).length).toBeGreaterThan(0);
    const findings = checkV2Css(`${host}\n.k2-row { margin: 9px; }`);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.line).toBe(comment.includes("\n") ? 3 : 2);
  }
});

test("quoted CSS text is neither a selector nor a token assignment or a comment", () => {
  expect(
    checkV2Css(`
    .drawing::after { content: "--k2-edge: 24px; .k2-row { padding: 3px; }"; }
    [title=".k2-row"] { color: red; }
    .drawing { content: '/*'; }
    .drawing { content: '*/'; }
  `),
  ).toEqual([]);
});

test("comment-looking strings cannot hide a real spacing violation, and line numbers stay intact", () => {
  const findings = checkV2Css(
    [
      '.drawing { content: "/*"; }',
      ".k2-row { margin: 99px; }",
      '.drawing { content: "*/"; }',
      "/* a real comment\n .k2-row { padding: 2px; } */",
      ".drawing { --k2-edge: 24px; }",
    ].join("\n"),
  );
  expect(findings.map(({ line }) => line)).toEqual([2, 6]);
});

test("escaped quotes and backslashes keep string boundaries intact", () => {
  const findings = checkV2Css(String.raw`
    .drawing { content: "a \" /* --k2-edge: 24px */"; }
    .drawing { content: 'a \' .k2-row {}'; }
    .drawing { content: "a \\"; }
    .k2-row { margin: 99px; }
  `);
  expect(findings).toHaveLength(1);
  expect(findings[0]?.line).toBe(5);
  expect(findings[0]?.message).toContain(".k2-row");
});

test("an unterminated string ends at a CSS newline, leaving later rules visible", () => {
  const findings = checkV2Css('.drawing { content: "a\n}\n.k2-row { margin: 99px; }\n.drawing { content: "b"; }');
  expect(findings).toHaveLength(1);
  expect(findings[0]?.line).toBe(3);
});

test("a bad unquoted URL cannot start a string that hides the following rule", () => {
  const findings = checkV2Css(".drawing { background: url(it's.png); }\n.k2-row { margin: 9px; }");
  expect(findings).toHaveLength(1);
  expect(findings[0]?.line).toBe(2);
  expect(checkV2Css('.drawing { background: url("it\'s.png"); }')).toEqual([]);
});

test("escaped CRLF continues a string and preserves the line of the next rule", () => {
  const findings = checkV2Css(['.drawing { content: "a\\', 'b"; }', ".k2-row { margin: 9px; }"].join("\r\n"));
  expect(findings).toHaveLength(1);
  expect(findings[0]?.line).toBe(3);
});
