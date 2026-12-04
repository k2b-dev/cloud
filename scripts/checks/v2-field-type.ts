import { readFileSync } from "node:fs";
import { join } from "node:path";
import { workspacePackages } from "../workspace";
import { listFiles } from "./files";
import type { Finding, Rule } from "./rule";

/**
 * A v2 field speaks in one type step (Valentin 30.11. on Mail's compose window: "label, placeholder and content in
 * exactly the same font size"): @k2b/ui/v2 sets the type of a field's label, its value, its placeholder, the chips of
 * tags and a chosen entry. Application or port CSS that sets type (`font`, `font-size`, `font-weight`, `line-height`)
 * on these parts gives one field a size of its own and is reported; the fix belongs in @k2b/ui. A justified exception
 * names its reason in a comment on the line above: `v2-field-type: allow <reason>`.
 */
const message =
  "a v2 field's label, value, placeholder and chips take their type from @k2b/ui/v2 (one step); change the primitive instead of setting type on its parts";

/** A selector that reaches a v2 field's words: the control box and what is in it, or a field's label. */
const fieldPart = /\.k2-(?:input(?:-value)?|field-label)(?![\w-])/;
const typeProperty = /^(?:font|font-size|font-weight|line-height)$/;
const allowMarker = /v2-field-type:\s*allow\s+\S/;

const lineOf = (source: string, index: number) => source.slice(0, index).split("\n").length;

/** Reports each type declaration in a rule whose selector reaches a v2 field part. */
const checkCss = (original: string, report: (index: number, detail: string) => void) => {
  // Comments become blanks of the same length, so offsets stay true; allow markers are read from the original.
  const source = original.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, " "));
  for (const block of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = (block[1] ?? "").trim();
    if (!fieldPart.test(selector)) continue;
    const bodyStart = (block.index ?? 0) + (block[1] ?? "").length + 1;
    for (const declaration of (block[2] ?? "").matchAll(/([\w-]+)\s*:\s*([^;]*)/g)) {
      const property = declaration[1] ?? "";
      if (!typeProperty.test(property)) continue;
      const at = bodyStart + (declaration.index ?? 0);
      const lines = original.slice(0, at).split("\n");
      if (allowMarker.test(lines.at(-1) ?? "") || allowMarker.test(lines.at(-2) ?? "")) continue;
      report(at, `${selector.replace(/\s+/g, " ")} { ${property} }`);
    }
  }
};

export const rule: Rule = {
  name: "v2-field-type",
  description: "Application and port CSS sets no type on a v2 field's label, value, placeholder or chips",
  run: async ({ workspaceRoot }) => {
    const findings: Finding[] = [];
    for (const pkg of workspacePackages(workspaceRoot)) {
      // @k2b/ui owns the type of its fields
      if (pkg === "packages/ui") continue;
      for (const file of listFiles(join(workspaceRoot, pkg, "src"), /\.css$/)) {
        const original = readFileSync(file, "utf8");
        checkCss(original, (index, detail) => findings.push({ file, line: lineOf(original, index), message: `${detail}: ${message}` }));
      }
    }
    return findings;
  },
};
