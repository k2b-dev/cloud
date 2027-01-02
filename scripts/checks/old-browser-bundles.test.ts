import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseSource } from "./files";
import { findNewerThanSafari154, rule } from "./old-browser-bundles";

const found = (source: string, options?: { syntaxOnly?: boolean }) => {
  const { sourceFile, findings } = parseSource("bundle.js", source);
  expect(findings).toEqual([]);
  return findNewerThanSafari154(sourceFile, options).map(({ what }) => what);
};

test("finds an expression that looks behind, wherever it is written", () => {
  for (const source of [
    "text.replace(/(?<!a)b/g, '');",
    "const pattern = /x|(?<=[(])b/;",
    "new RegExp('(?<!a)b', 'g');",
    "const behind = '(?<=^|\\\\s)'; new RegExp(behind + word);",
    "const sign = '?<!'; RegExp('(' + sign + 'a)b');",
    "new RegExp(`${start}(?<![\\\\p{L}])${word}`, 'u');",
    "new RegExp(`(?<!${sign})b`);",
    "new RegExp(String.raw`(?<!\\w)b`);",
  ])
    expect({ source, found: found(source) }).toEqual({ source, found: ["lookbehind"] });
});

test("leaves groups with a name, a look ahead and signs that only look alike", () => {
  for (const source of [
    "/(?<year>\\d+)(?!a)(?=b)(?:c)/;",
    "/\\(?<!--/;",
    "/[(?<!]/;",
    "const html = '<p>(a) <!-- b --></p>';",
    "new RegExp('(?<name>a)');",
    "// (?<!a)b",
  ])
    expect({ source, found: found(source) }).toEqual({ source, found: [] });
});

test("finds syntax that stops the whole script", () => {
  expect(found("class A { static { A.b = 1; } }")).toEqual(["static block"]);
  expect(found("class A extends mixin(class { static {} }) {}")).toEqual(["static block"]);
  expect(found("/[\\p{L}--[a-z]]/v;")).toEqual(["flag v"]);
  expect(found("new RegExp(source, 'gv');")).toEqual(["flag v"]);
  expect(found("/(?i:a)b/;")).toEqual(["modifiers"]);
  expect(found("{ using file = open(); }")).toEqual(["using"]);
});

test("finds a call however it is made", () => {
  for (const source of [
    "element.checkVisibility();",
    "element.checkVisibility?.();",
    "element?.checkVisibility({ opacityProperty: true });",
    "element['checkVisibility']();",
    "const name = 'checkVisibility'; element[name]();",
    "const { checkVisibility } = Element.prototype;",
    "const { checkVisibility: shows } = Element.prototype;",
    "Reflect.get(element, 'checkVisibility');",
  ])
    expect({ source, found: found(source) }).toEqual({ source, found: ["checkVisibility"] });
  expect(found("list.toSorted(); list.with(0, 1); new Set(a).union(b); list.toReversed?.();")).toEqual([
    "toSorted",
    "with",
    "union",
    "toReversed",
  ]);
  expect(found("new CompressionStream('gzip'); event instanceof ToggleEvent; navigation.back();")).toEqual([
    "CompressionStream",
    "ToggleEvent",
    "window.navigation",
  ]);
});

test("tells a call by its object where the name alone says too little", () => {
  expect(found("AbortSignal.any(list); globalThis.AbortSignal?.any(list); const { any } = AbortSignal; AbortSignal['any'](list);")).toEqual(
    Array(4).fill("AbortSignal.any"),
  );
  expect(found("Object.groupBy(rows, by); Promise.withResolvers(); window.navigation;")).toEqual([
    "Object.groupBy",
    "withResolvers",
    "window.navigation",
  ]);
  expect(found("any(list); rules.any(list); props.groupBy; props.navigation; z.union([a, b]); 'with'; 'navigation';")).toEqual([]);
});

test("finds a selector that throws, and what an iterator cannot do yet", () => {
  expect(found("element.matches(':popover-open'); document.querySelector(`dialog:modal ${inner}`);")).toEqual([":popover-open", ":modal"]);
  expect(found("element.matches('a:open:not(b):user-invalid');")).toEqual([":open", ":user-invalid"]);
  expect(found("'k2:opener'; 'dialog::backdrop'; 'a:hover'; 'x::state'; '[open]';")).toEqual([]);
  expect(found("text.matchAll(/a/g).map((match) => match[0]);")).toEqual(["matchAll().map"]);
  expect(found("[...text.matchAll(/a/g)].map((match) => match[0]);")).toEqual([]);
});

test("does not take a name of the file, a key or a type for the one of the browser", () => {
  expect(found("import { showPopover } from './top-layer'; showPopover(menu); const box = { toHex: 1 };")).toEqual([]);
  const { sourceFile } = parseSource(
    "source.ts",
    "type A = Pick<Element, 'checkVisibility'>; let event: ToggleEvent; interface B { toSorted(): void }",
  );
  expect(findNewerThanSafari154(sourceFile)).toEqual([]);
});

test("asks a file with other libraries in it only for what stops the script", () => {
  const source = "const a = '(?<!b)'; element.checkVisibility(); /(?<!a)b/;";
  expect(found(source, { syntaxOnly: true })).toEqual(["lookbehind"]);
});

test("names file and line in the built files, and every exception that no longer fits", async () => {
  const root = await mkdtemp(join(tmpdir(), "old-browser-bundles-"));
  const run = () => rule.run({ workspaceRoot: root, fix: false, flags: new Set() });
  try {
    expect((await run()).map(({ message }) => message)).toEqual([expect.stringContaining("are not built")]);
    const ui = join(root, "packages/ui/dist");
    await Bun.write(join(ui, "elements.js"), "export {};\n");
    await Bun.write(join(ui, "browser/v2/list.js"), "const rows = [];\n\nrows.toSorted();\n");
    await Bun.write(join(ui, "browser/content/pdf-viewer-engine.js"), "class A { static {} }\n");
    await Bun.write(join(ui, "browser/v2/testing/settled.js"), "element.checkVisibility();\n");
    await Bun.write(join(root, "packages/ssr/src/mount.ts"), "const a: string = '';\nclass A { static {} }\n");
    await Bun.write(join(root, "packages/ssr/src/build.ts"), "list.toSorted();\n");
    await Bun.write(join(root, "packages/stdlib/src/bun/a.ts"), "list.toSorted();\n");
    await Bun.write(join(root, "packages/stdlib/src/a.test.ts"), "list.toSorted();\n");
    await mkdir(join(root, "packages/editor/src"), { recursive: true });
    const findings = await run();
    const stale = findings.filter(({ message }) => message.startsWith("No longer holds"));
    expect(
      findings.filter((finding) => !stale.includes(finding)).map(({ file, line }) => `${file?.slice(root.length + 1)}:${line}`),
    ).toEqual(["packages/ui/dist/browser/v2/list.js:3", "packages/ssr/src/mount.ts:2"]);
    expect(stale.length).toBeGreaterThan(0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
