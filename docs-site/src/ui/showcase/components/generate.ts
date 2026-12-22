import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const target = resolve(import.meta.dir, "index.ts");

/** The example files of this folder, or of a repository check's copy of it, in name order. */
export const showcaseFiles = (folder = import.meta.dir) =>
  readdirSync(folder)
    .filter((file) => file.endsWith(".tsx"))
    .sort();

const camelCase = (name: string) => name.replace(/-(\w)/g, (_, letter: string) => letter.toUpperCase());

/** `index.ts` for the example files in this folder, or for the given file names. */
export const showcaseIndexSource = (files = showcaseFiles()) => {
  const names = files.map((file) => file.slice(0, -".tsx".length)).sort();
  // `switch` and `import` are words of the language, so every example gets a name of its own.
  const variable = (name: string) => `${camelCase(name)}Example`;
  return [
    "// Generated from the example files in this folder by generate.ts, which every Fibel start and build runs.",
    "// Do not edit: add a `<component>.tsx` next to it instead. After a merge conflict here, run generate.ts again.",
    'import type { AnyShowcase } from "../showcase";',
    ...names.map((name) => `import ${variable(name)} from "./${name}";`),
    "",
    "/** Every example file by its name: the last part of its page's address, with `chart-` before a chart. */",
    "export const showcases: Readonly<Record<string, AnyShowcase>> = {",
    ...names.map((name) => `  ${name.includes("-") ? JSON.stringify(name) : name}: ${variable(name)},`),
    "};",
    "",
  ].join("\n");
};

/** Rewrites index.ts when the folder changed; returns whether it did. */
export const writeShowcaseIndex = (): boolean => {
  const next = showcaseIndexSource();
  if (readFileSync(target, "utf8") === next) return false;
  writeFileSync(target, next);
  return true;
};

if (import.meta.main) console.log(writeShowcaseIndex() ? "Updated index.ts" : "index.ts is current");
