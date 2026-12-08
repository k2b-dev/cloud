import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rule } from "./repeated-jsx-slot-reads";

// The rule reads packages/ui/tsconfig.json; the fixtures get a small one of their own and a stand-in for Solid's JSX.
const tsconfig = JSON.stringify({
  compilerOptions: {
    strict: true,
    target: "ESNext",
    module: "ESNext",
    moduleResolution: "Bundler",
    jsx: "preserve",
    noEmit: true,
    types: [],
  },
  include: ["./src/**/*.tsx"],
});
const prelude = [
  "declare namespace JSX { type Element = object | string | number | undefined; interface IntrinsicElements { [name: string]: unknown } }",
  "declare const Show: (props: { when: unknown; fallback?: JSX.Element; children: unknown }) => JSX.Element;",
].join("\n");

const run = async (source: string) => {
  const root = await mkdtemp(join(tmpdir(), "repeated-jsx-slot-reads-"));
  try {
    await mkdir(join(root, "packages/ui/src/v2"), { recursive: true });
    await writeFile(join(root, "packages/ui/tsconfig.json"), tsconfig);
    await writeFile(join(root, "packages/ui/src/v2/part.tsx"), `${prelude}\n${source}`);
    const findings = await rule.run({ workspaceRoot: root, fix: false, flags: new Set() });
    return findings.map((finding) => `${finding.line} ${finding.message.split(" ")[0]}`).sort();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};

test("red: a JSX slot read in a Show's check and again in its content, after &&, and in a ? :", async () => {
  expect(
    await run(
      [
        "type Props = { foot?: JSX.Element; status?: JSX.Element | string; preview?: JSX.Element };",
        "export const Part = (props: Props) => (",
        "  <div>",
        "    <Show when={props.foot}>",
        "      <div>{props.foot}</div>",
        "    </Show>",
        "    {props.status && <p>{props.status}</p>}",
        "    {props.preview ? <span>{props.preview}</span> : null}",
        "  </div>",
        ");",
      ].join("\n"),
    ),
  ).toEqual(["10 `props.preview`", "7 `props.foot`", "9 `props.status`"]);
});

test("green: a slot read once, strings and numbers read twice, a render function, and a DOM element's own property", async () => {
  expect(
    await run(
      [
        "declare const children: <T,>(read: () => T) => () => T;",
        "type Props = { foot?: JSX.Element; meta?: string; count?: number; row?: (item: string) => JSX.Element };",
        "export const Part = (props: Props) => {",
        "  const foot = children(() => props.foot);",
        "  const focused = document.activeElement;",
        "  return (",
        "    <div>",
        "      <Show when={foot()}>{foot()}</Show>",
        "      <Show when={props.meta}>{props.meta}</Show>",
        "      {props.count && <b>{props.count}</b>}",
        '      {props.row ? props.row("a") : null}',
        "      {focused?.parentElement ? focused.parentElement.id : null}",
        "    </div>",
        "  );",
        "};",
      ].join("\n"),
    ),
  ).toEqual([]);
});
