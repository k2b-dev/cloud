import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "@typescript/typescript6";
import { packageRoots, siteRoots } from "../workspace";
import { isTestFile, listFiles, parseSource } from "./files";
import type { Finding, Rule } from "./rule";

/** Shared buttons that would render an icon without its label as accessible name and tooltip. */
const SHARED_BUTTONS = new Map([
  ["Button", "IconButton"],
  ["ButtonLink", "IconButtonLink"],
]);
/** Native controls and Tooltip.Trigger: an icon child carries no name, so the element needs one. */
const NATIVE_CONTROLS = new Set(["button", "a", "Tooltip.Trigger"]);
const NAME_ATTRIBUTES = new Set(["aria-label", "aria-labelledby"]);

const isIcon = (child: ts.JsxChild): boolean => {
  if (ts.isJsxText(child)) return child.containsOnlyTriviaWhiteSpaces;
  if (ts.isJsxSelfClosingElement(child)) return child.tagName.getText() === "i";
  if (ts.isJsxElement(child)) return child.openingElement.tagName.getText() === "i" && child.children.every(isIcon);
  return false;
};

/** What an element draws without words: the symbol itself, a wrapper around one, or words only a screen reader hears. */
const SYMBOLS = new Set(["i", "Icon", "svg", "img"]);
const HIDDEN_WORDS = /\bsr-only\b|\bvisually-hidden\b/;
const isSymbol = (child: ts.JsxChild): boolean => {
  if (ts.isJsxText(child)) return child.containsOnlyTriviaWhiteSpaces;
  if (ts.isJsxExpression(child)) return !child.expression;
  if (ts.isJsxSelfClosingElement(child)) return SYMBOLS.has(child.tagName.getText());
  if (!ts.isJsxElement(child)) return false;
  const tag = child.openingElement.tagName.getText();
  if (SYMBOLS.has(tag) || tag === "VisuallyHidden") return true;
  if (HIDDEN_WORDS.test(attributeOf(child.openingElement, "class")?.initializer?.getText() ?? "")) return true;
  return tag === "Show" && child.children.every(isSymbol);
};

const attributeOf = (element: ts.JsxOpeningLikeElement, name: string) =>
  element.attributes.properties.find(
    (property): property is ts.JsxAttribute => ts.isJsxAttribute(property) && property.name.getText() === name,
  );

const V2_PARTS = "packages/ui/src/v2/";
/**
 * Screens whose titles stay for now, because other open work changes the same lines. The page's tip takes over the title
 * of a control without words (tip-layer.tsx), so a person sees no difference. Take a file out once its symbols carry
 * `data-k2-tip`.
 */
const TITLES_STAY = new Set([
  "apps/cloud/services/filesv2/src/frontend/v2/FolderHead.port.tsx",
  "apps/cloud/services/notebooks/src/frontend/[id]/_components/sidebar/NewNoteMenu.tsx",
  "apps/cloud/services/spaces/src/frontend/[id]/_components/calendar/TaskTray.port.tsx",
  "apps/cloud/services/spaces/src/frontend/[id]/_components/kanban/KanbanBoard.port.tsx",
]);
const V2_IMPORT = /import\s+\{([^}]*)\}\s+from\s+"@k2b\/ui\/v2"/g;

/**
 * The browser's own hint on a v2 symbol: slow, small, never on the keyboard's focus and unlike every other tip. It names
 * a symbol where the element shows nothing else, or where the title only repeats the accessible name. A title that shows
 * the whole of cut words stays.
 */
const symbolTitle = (element: ts.JsxOpeningLikeElement, v2Buttons: boolean): string | undefined => {
  const title = attributeOf(element, "title");
  if (!title) return undefined;
  const tag = element.tagName.getText();
  const children = ts.isJsxOpeningElement(element) && ts.isJsxElement(element.parent) ? element.parent.children : [];
  if (tag === "Button") {
    return v2Buttons && children.length === 0
      ? "Icon-only <Button> with a title: its label is its tip already; words of its own for the tip go into tip={...}."
      : undefined;
  }
  // a tag of the page, or a trigger a behaviour draws (fold.Trigger): a component's title is its heading
  if (!/^[a-z]/.test(tag) && !tag.endsWith(".Trigger")) return undefined;
  const label = attributeOf(element, "aria-label")?.initializer?.getText();
  const symbol = tag === "i" || tag === "Icon" || (children.some((child) => !ts.isJsxText(child)) && children.every(isSymbol));
  if (!symbol && (label === undefined || label !== title.initializer?.getText())) return undefined;
  return `The browser's title on a symbol <${tag}>: use data-k2-tip={tipText()} (@k2b/ui/v2), which shows the aria-label in the shared tip, or tipText(words) for other words.`;
};

const attributeNames = (attributes: ts.JsxAttributes): { names: Set<string>; spread: boolean } => {
  const names = new Set<string>();
  let spread = false;
  for (const property of attributes.properties) {
    if (ts.isJsxSpreadAttribute(property)) spread = true;
    else names.add(property.name.getText());
  }
  return { names, spread };
};

/**
 * Icon-only controls carry their label as accessible name, and the shared
 * IconButton family also shows it as a tooltip. A shared Button with only an
 * icon skips that tooltip, and a native control with only an icon has no name.
 *
 * In v2 (the parts of `@k2b/ui/v2` and every file that draws with them) a symbol says its name in the shared tip, never in the
 * browser's title. A v1 screen has no such tip; it keeps its titles until it moves to v2.
 */
export const rule: Rule = {
  name: "icon-controls",
  description: "icon-only controls use IconButton or IconButtonLink, native ones carry an accessible name, and v2 symbols no title",
  run: async ({ workspaceRoot }) => {
    const sourceRoots = [...packageRoots, ...siteRoots, "apps/cloud/docs/src"].map((dir) => join(workspaceRoot, dir));
    const findings: Finding[] = [];

    for (const file of sourceRoots.flatMap((root) => listFiles(root, /\.tsx$/)).sort()) {
      if (isTestFile(file)) continue;
      const source = readFileSync(file, "utf8");
      const { sourceFile, findings: unparsed } = parseSource(file, source);
      findings.push(...unparsed);
      const v2Imports = [...source.matchAll(V2_IMPORT)].map((match) => match[1]!);
      const path = relative(workspaceRoot, file).replaceAll("\\", "/");
      const v2 = (v2Imports.length > 0 && !TITLES_STAY.has(path)) || path.startsWith(V2_PARTS);
      const v2Buttons = v2Imports.some((names) => names.split(",").some((name) => name.trim() === "Button"));

      const visit = (node: ts.Node): void => {
        if (v2 && (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node))) {
          const message = symbolTitle(node, v2Buttons);
          if (message) findings.push({ file, line: sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1, message });
        }
        if (ts.isJsxElement(node) && node.children.length > 0 && node.children.every(isIcon) && !node.children.every(ts.isJsxText)) {
          const tag = node.openingElement.tagName.getText();
          const { names, spread } = attributeNames(node.openingElement.attributes);
          const line = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
          const replacement = SHARED_BUTTONS.get(tag);
          if (replacement && !names.has("aria-labelledby")) {
            findings.push({
              file,
              line,
              message: `Icon-only <${tag}>: use <${replacement} label=...> so the label is its accessible name and tooltip.`,
            });
          } else if (NATIVE_CONTROLS.has(tag) && !spread && ![...NAME_ATTRIBUTES].some((name) => names.has(name))) {
            findings.push({
              file,
              line,
              message: `Icon-only <${tag}> has no accessible name; add aria-label (and a tooltip for actions).`,
            });
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sourceFile);
    }
    return findings;
  },
};
