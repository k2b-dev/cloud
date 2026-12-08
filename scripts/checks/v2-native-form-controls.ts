import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { isDirectory, isTestFile, listFiles } from "./files";
import type { Finding, Rule } from "./rule";
import { usesV2Source } from "./v2-app-layout-css";

/**
 * A v2 screen takes its form controls from v2, never from a raw tag or from v1:
 *
 * - no raw `<textarea>` or `<select>`: the v2 controls (`Input multiline`, `Select`) carry their values in the server's
 *   first picture (a raw textarea's `value` stands there as an attribute, which browsers ignore, so the field is empty
 *   until the page comes alive) and keep the shared look;
 * - no v1 control from `@k2b/ui` that v2 has in its own form (`TextInput` → `Input`, `Select` or `RichSelect` →
 *   `Select`, …): it draws v1's type, height and arrow next to v2's fields;
 * - no part of a `@k2b/cloud/<area>/ui` entry that its `@k2b/cloud/<area>/v2` entry exports under the same name, such as
 *   `AiModelField`: the v2 entry is that part for v2 pages.
 *
 * A v2 screen is an application's frontend `.tsx` file that uses `@k2b/ui/v2` as `v2-app-layout-css` reads it (a value
 * import, also through a local barrel one level deep; a type-only import does not count), or that lives in a `v2/`
 * folder, where a ported screen draws its parts through local wrappers. `packages/ui` itself, tests, browser harnesses
 * and fixtures are left out, and this rule's controls leave out the component library `packages/editor` too, whose
 * `MarkdownField` writes in a plain textarea only while its editor loads, never on the server (its screens still count
 * for `v2-data-pattern`). Screens that still draw a v1 control are counted in the baseline, which only shrinks.
 */
const RAW_CONTROL = /<(textarea|select)\b/g;
const SKIP = /\.(?:test|spec)\.tsx$|harness|fixture/;
const IMPORT = /import\s+(type\s+)?\{([^}]*)\}\s+from\s+["']([^"']+)["']/g;
const BASELINE = "scripts/checks/v2-native-form-controls.baseline";

/** v1 controls of `@k2b/ui` and the v2 control of `@k2b/ui/v2` that takes their place. */
export const V1_CONTROLS: Readonly<Record<string, string>> = {
  TextInput: "Input",
  Select: "Select",
  RichSelect: "Select",
  Checkbox: "Check",
  DatePicker: "DateInput",
  TagsInput: "TagsInput",
  ColorInput: "ColorInput",
  PinInput: "CodeInput",
  Slider: "Slider",
};

type Control = { line: number; message: string };

const lineAt = (source: string, index: number) => source.slice(0, index).split("\n").length;

/** The value names an import list brings in: `A, type B, C as D` → `A`, `C`. */
const importedNames = (list: string) =>
  list
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part && !part.startsWith("type "))
    .map((part) => part.split(/\s+as\s+/)[0]!);

/** Every raw `<textarea>` or `<select>` in a source, with its line. */
export const rawFormControls = (source: string): { line: number; tag: string }[] =>
  source.split("\n").flatMap((text, index) => [...text.matchAll(RAW_CONTROL)].map((match) => ({ line: index + 1, tag: match[1]! })));

/**
 * Every v1 control a source imports: from `@k2b/ui`, and from a `@k2b/cloud/<area>/ui` entry the names `v2Parts` lists
 * for that area.
 */
export const v1FormControls = (source: string, v2Parts: ReadonlyMap<string, ReadonlySet<string>>): Control[] =>
  [...source.matchAll(IMPORT)].flatMap((match) => {
    if (match[1]) return [];
    const from = match[3]!;
    const line = lineAt(source, match.index);
    const names = importedNames(match[2]!);
    if (from === "@k2b/ui")
      return names
        .filter((name) => Object.hasOwn(V1_CONTROLS, name))
        .map((name) => ({ line, message: `v1 ${name} from @k2b/ui in a v2 screen; use ${V1_CONTROLS[name]} from @k2b/ui/v2` }));
    const area = /^@k2b\/cloud\/(.+)\/ui$/.exec(from)?.[1];
    const parts = area ? v2Parts.get(area) : undefined;
    if (!parts) return [];
    return names
      .filter((name) => parts.has(name))
      .map((name) => ({ line, message: `v1 ${name} from ${from} in a v2 screen; import it from @k2b/cloud/${area}/v2` }));
  });

/** The names each `@k2b/cloud/<area>/v2` entry exports, by area, read from the package's exports. */
const cloudV2Parts = (workspaceRoot: string): Map<string, Set<string>> => {
  const cloud = join(workspaceRoot, "packages/cloud");
  const manifest = join(cloud, "package.json");
  const parts = new Map<string, Set<string>>();
  if (!existsSync(manifest)) return parts;
  const exports = (JSON.parse(readFileSync(manifest, "utf8")) as { exports?: Record<string, unknown> }).exports ?? {};
  for (const [entry, target] of Object.entries(exports)) {
    const area = /^\.\/(.+)\/v2$/.exec(entry)?.[1];
    if (!area || typeof target !== "string" || !(`./${area}/ui` in exports)) continue;
    const source = readFileSync(join(cloud, target), "utf8");
    const names = new Set<string>();
    for (const match of source.matchAll(/export\s+(type\s+)?\{([^}]*)\}/g)) {
      if (match[1]) continue;
      for (const part of match[2]!.split(",")) {
        const name = part.trim();
        if (name && !name.startsWith("type ")) names.add(name.split(/\s+as\s+/).at(-1)!);
      }
    }
    for (const match of source.matchAll(/export\s+(?:const|function)\s+([A-Za-z_$][\w$]*)/g)) names.add(match[1]!);
    parts.set(area, names);
  }
  return parts;
};

const isV2Screen = (path: string, source: string) => /\/v2\//.test(path) || usesV2Source(path, source);

/** The application sources both v2 migration rules treat as screens. */
export const v2Screens = (workspaceRoot: string): { file: string; source: string }[] => {
  const packages = join(workspaceRoot, "packages");
  const screens: { file: string; source: string }[] = [];
  if (!isDirectory(packages)) return screens;
  for (const name of readdirSync(packages)) {
    if (name === "ui") continue;
    const src = join(packages, name, "src");
    if (!isDirectory(src)) continue;
    for (const path of listFiles(src, /\.tsx$/)) {
      if (isTestFile(path) || SKIP.test(path)) continue;
      const source = readFileSync(path, "utf8");
      if (isV2Screen(path, source)) screens.push({ file: relative(workspaceRoot, path), source });
    }
  }
  return screens;
};

/** Every finding in the workspace's v2 screens, by file relative to the workspace. */
export const collectV2FormControlFindings = (workspaceRoot: string): Map<string, Finding[]> => {
  const byFile = new Map<string, Finding[]>();
  const v2Parts = cloudV2Parts(workspaceRoot);
  for (const { file, source } of v2Screens(workspaceRoot)) {
    if (file.startsWith("packages/editor/")) continue;
    const controls: Control[] = [
      ...rawFormControls(source).map(({ line, tag }) => ({
        line,
        message: `raw <${tag}> in a v2 screen; use ${tag === "textarea" ? "Input multiline" : "Select"} from @k2b/ui/v2, which carries its value in the server's first picture`,
      })),
      ...v1FormControls(source, v2Parts),
    ];
    if (controls.length)
      byFile.set(
        file,
        controls.map((control) => ({ file, ...control })),
      );
  }
  return byFile;
};

const BASELINE_HEADER = [
  "# v2 screens that still draw v1 form controls, one per file: <file> | <count>.",
  "# Migrations lower counts and remove entries; the rule never raises counts or adds lines.",
  "# `bun scripts/check.ts v2-native-form-controls --fix` lowers counts whose findings are gone.",
];
export const formatBaseline = (counts: ReadonlyMap<string, number>): string =>
  `${[...BASELINE_HEADER, ...[...counts].map(([file, count]) => `${file} | ${count}`).sort()].join("\n")}\n`;

const readBaseline = (path: string): Map<string, number> => {
  const counts = new Map<string, number>();
  if (!existsSync(path)) return counts;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.trim() || line.startsWith("#")) continue;
    const match = /^(.+) \| ([1-9]\d*)$/.exec(line);
    if (!match) throw new Error(`Invalid v2-native-form-controls baseline entry: ${line}`);
    counts.set(match[1]!, Number(match[2]));
  }
  return counts;
};

export const rule: Rule = {
  name: "v2-native-form-controls",
  description: "v2 screens take their form controls from v2, never a raw <textarea>/<select> or a v1 control",
  run: async ({ workspaceRoot, fix }) => {
    const baselinePath = join(workspaceRoot, BASELINE);
    const baseline = readBaseline(baselinePath);
    const byFile = collectV2FormControlFindings(workspaceRoot);
    const failures: Finding[] = [];
    for (const [file, findings] of byFile) if (findings.length > (baseline.get(file) ?? 0)) failures.push(...findings);
    let lowered = false;
    for (const [file, count] of baseline) {
      const actual = byFile.get(file)?.length ?? 0;
      if (actual >= count) continue;
      if (fix) {
        if (actual === 0) baseline.delete(file);
        else baseline.set(file, actual);
        lowered = true;
      } else {
        failures.push({
          file: BASELINE,
          message: `${file} has ${actual} finding(s), below its baseline of ${count}; lower/remove the entry (bun scripts/check.ts v2-native-form-controls --fix).`,
        });
      }
    }
    if (lowered) writeFileSync(baselinePath, formatBaseline(baseline));
    return failures;
  },
};
