import { existsSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "@typescript/typescript6";
import { isTestFile, listFiles, parseSource } from "./files";
import type { Finding, Rule } from "./rule";

/**
 * The browser files of the libraries start in Safari 15.4 and later (#7493). One expression or piece of syntax that it
 * cannot read stops the whole script, and with it every island that loads the file; a call that it lacks throws.
 *
 * The versions are those of MDN (browser-compat-data 8.1.14). A name is listed when Safari has it only since a later
 * version and a library could use it; add one when you use something newer.
 */
const calls: Record<string, string> = {
  // JavaScript
  captureStackTrace: "17.2",
  difference: "17",
  DurationFormat: "16.4",
  Float16Array: "18.2",
  fromAsync: "16.4",
  getOrInsert: "26.2",
  getOrInsertComputed: "26.2",
  intersection: "17",
  isDisjointFrom: "17",
  isSubsetOf: "17",
  isSupersetOf: "17",
  isWellFormed: "16.4",
  rawJSON: "18.4",
  setFromBase64: "18.2",
  setFromHex: "18.2",
  sumPrecise: "26.2",
  symmetricDifference: "17",
  Temporal: "27.3",
  toBase64: "18.2",
  toHex: "18.2",
  toReversed: "16",
  toSorted: "16",
  toSpliced: "16",
  toWellFormed: "16.4",
  transferToFixedLength: "17.4",
  union: "17",
  waitAsync: "16.4",
  with: "16",
  withResolvers: "17.4",
  // The page
  adoptedStyleSheets: "16.4",
  ariaActiveDescendantElement: "16.4",
  ariaControlsElements: "16.4",
  ariaDescribedByElements: "16.4",
  ariaLabelledByElements: "16.4",
  ariaNotify: "27",
  ariaOwnsElements: "16.4",
  attachInternals: "16.4",
  attributeStyleMap: "16.4",
  canParse: "17",
  caretPositionFromPoint: "26.2",
  checkVisibility: "17.4",
  clearAppBadge: "17",
  CloseWatcher: "27.3",
  commandForElement: "26.2",
  CompressionStream: "16.4",
  computedStyleMap: "16.4",
  createConicGradient: "16.1",
  createWritable: "26",
  CustomStateSet: "17.4",
  DecompressionStream: "16.4",
  exitFullscreen: "16.4",
  getCoalescedEvents: "18.2",
  getComposedRanges: "17",
  getHTML: "18",
  getPredictedEvents: "18.2",
  getSetCookie: "17",
  getWeekInfo: "17",
  Highlight: "17.2",
  highlights: "17.2",
  hidePopover: "17",
  moveBefore: "27",
  parseHTMLUnsafe: "26",
  popoverTargetElement: "17",
  registerProperty: "16.4",
  requestClose: "18.4",
  requestFullscreen: "16.4",
  requestIdleCallback: "a version still to come",
  cancelIdleCallback: "a version still to come",
  requestSubmit: "16",
  roundRect: "16",
  ScrollTimeline: "26",
  setAppBadge: "17",
  setHTMLUnsafe: "26",
  setSinkId: "18.4",
  SharedWorker: "16",
  showPicker: "16",
  showPopover: "17",
  startViewTransition: "18",
  ToggleEvent: "17",
  togglePopover: "17",
  transferControlToOffscreen: "16.4",
  URLPattern: "26",
  userActivation: "16.4",
  ViewTimeline: "26",
  wakeLock: "16.4",
};
/** Calls whose name alone says too little: they count only on the object before the dot. */
const callsOf: Record<string, Record<string, string>> = {
  AbortSignal: { any: "17.4", timeout: "16" },
  Iterator: { from: "18.4" },
  JSON: { isRawJSON: "18.4" },
  Map: { groupBy: "17.4" },
  Object: { groupBy: "17.4" },
  Promise: { try: "18.2" },
  ReadableStream: { from: "27" },
  RegExp: { escape: "18.2" },
  Response: { json: "17" },
  Uint8Array: { fromBase64: "18.2", fromHex: "18.2" },
  URL: { parse: "18" },
  window: { cookieStore: "18.4", navigation: "26.2" },
};
/** Names of `calls` that are words of their own too: a string with one of them says nothing. */
const words = new Set(["difference", "Highlight", "highlights", "intersection", "union", "with"]);
/** Selectors that throw in `matches`, `closest` and `querySelector`. */
const selectors: Record<string, string> = {
  dir: "16.4",
  fullscreen: "16.4",
  modal: "15.6",
  open: "26.5",
  "popover-open": "17",
  state: "17.4",
  "user-invalid": "16.5",
  "user-valid": "16.5",
};
/** What an iterator, such as the one of `matchAll`, can do only since Safari 18.4. */
const ofIterators = new Set(["drop", "every", "filter", "find", "flatMap", "forEach", "map", "reduce", "some", "take", "toArray"]);

type Exception = { file: string; what: string };
const except = (_why: string, entries: [file: string, what: string][]): Exception[] => entries.map(([file, what]) => ({ file, what }));
/** What stays although this rule names it, and why. An exception that no longer fits is a finding too. */
const exceptions: Exception[] = [
  ...except("Waits for other work on these two files, see #7493", [
    ["packages/ui/dist/browser/content/markdown-info-blocks.js", "lookbehind"],
    ["packages/ui/dist/browser/text-editor/table.js", "lookbehind"],
  ]),
  ...except("The code asks first whether the browser has it, and goes on without it", [
    ["packages/editor/src/field.tsx", "caretPositionFromPoint"],
    ["packages/ssr/src/nav-history.ts", "startViewTransition"],
    ["packages/ssr/src/nav-swap.ts", "moveBefore"],
    ["packages/ssr/src/nav-swap.ts", "window.navigation"],
    ["packages/ssr/src/nav-unsaved.ts", "window.navigation"],
    ["packages/stdlib/src/encoding.ts", "toHex"],
    ["packages/stdlib/src/encoding.ts", "Uint8Array.fromHex"],
    ["packages/ui/dist/browser/actions/preload-when-idle.js", "cancelIdleCallback"],
    ["packages/ui/dist/browser/actions/preload-when-idle.js", "requestIdleCallback"],
    ["packages/ui/dist/browser/charts/core/calendar-layout.js", "getWeekInfo"],
    ["packages/ui/dist/browser/content/PdfPages.js", "cancelIdleCallback"],
    ["packages/ui/dist/browser/content/PdfPages.js", "requestIdleCallback"],
    ["packages/ui/dist/browser/content/VideoPlayer.js", "exitFullscreen"],
    ["packages/ui/dist/browser/content/VideoPlayer.js", "requestFullscreen"],
    ["packages/ui/dist/browser/content/calendar-pointer.js", "getCoalescedEvents"],
    ["packages/ui/dist/browser/content/chart-calendar.js", "adoptedStyleSheets"],
    ["packages/ui/dist/browser/content/find-text.js", "Highlight"],
    ["packages/ui/dist/browser/content/find-text.js", "highlights"],
    ["packages/ui/dist/browser/elements/internals.js", "attachInternals"],
    ["packages/ui/dist/browser/feedback/dialog-core.js", "window.navigation"],
    ["packages/ui/dist/browser/feedback/prompts.js", "requestIdleCallback"],
    ["packages/ui/dist/browser/inputs/markdown/MarkdownEditor.js", "caretPositionFromPoint"],
    ["packages/ui/dist/browser/inputs/signature-pad.js", "getCoalescedEvents"],
    ["packages/ui/dist/browser/internal/any-signal.js", "AbortSignal.any"],
    ["packages/ui/dist/browser/internal/top-layer.js", ":modal"],
    ["packages/ui/dist/browser/internal/top-layer.js", ":popover-open"],
    ["packages/ui/dist/browser/internal/top-layer.js", "hidePopover"],
    ["packages/ui/dist/browser/internal/top-layer.js", "showPopover"],
    ["packages/ui/dist/browser/internal/visible.js", "checkVisibility"],
    ["packages/ui/dist/browser/intl/weekend.js", "getWeekInfo"],
    ["packages/ui/dist/browser/text-editor/table-changes.js", "caretPositionFromPoint"],
    ["packages/ui/dist/browser/v2/behavior/steps.js", "CloseWatcher"],
    ["packages/ui/dist/browser/v2/controls.js", "requestSubmit"],
    ["packages/ui/dist/browser/v2/lightbox-frame.js", "exitFullscreen"],
    ["packages/ui/dist/browser/v2/lightbox-frame.js", "requestFullscreen"],
    ["packages/ui/dist/browser/v2/lightbox-pdf.js", "Highlight"],
    ["packages/ui/dist/browser/v2/lightbox-pdf.js", "cancelIdleCallback"],
    ["packages/ui/dist/browser/v2/lightbox-pdf.js", "highlights"],
    ["packages/ui/dist/browser/v2/lightbox-pdf.js", "requestIdleCallback"],
    ["packages/ui/dist/browser/v2/lightbox-text.js", "caretPositionFromPoint"],
    ["packages/ui/dist/browser/v2/select-values.js", "requestIdleCallback"],
    ["packages/editor/src/markdown/shared-tables.ts", "showPopover"],
  ]),
  ...except("A function of our own with this name", [
    ["packages/stdlib/src/pdf/parts.ts", "with"],
    ["packages/ui/dist/browser/inputs/image-crop.js", "toBase64"],
    ["packages/ui/dist/browser/v2/filter-bar.js", "with"],
  ]),
  ...except("Safari has nothing else for it; the description of each function names the version that it needs", [
    ["packages/stdlib/src/browser/files.ts", "CompressionStream"],
    ["packages/stdlib/src/browser/files.ts", "DecompressionStream"],
    ["packages/stdlib/src/browser/files.ts", "createWritable"],
  ]),
];

/** Files that the page loads only for one view, with a library that we do not change: a map or a PDF stays closed, the page starts. */
const onDemand = ["content/map-view-worker.js", "content/pdf-viewer-engine.js", "content/pdf-viewer-worker.js"];
/** The files of the SSR package that run on the server or in the build. */
const serverOfSsr = /^(?:adapter\/(?:bun|elysia|hono|utils)|build|index|island-id|island-resolve|transform)\.ts$/;

type Found = { at: number; what: string; message: string };

/** Whether a pattern looks behind, and whether it sets flags for a part of it. Both are signs only outside of a class. */
const partsOf = (pattern: string): { lookbehind: boolean; modifiers: boolean } => {
  const signs = pattern.replace(/\\[\s\S]/g, "__").replace(/\[[^\]]*\]/g, (range) => "_".repeat(range.length));
  return { lookbehind: /\(\?<[=!]/.test(signs), modifiers: /\(\?(?:[ims]+(?:-[ims]*)?|-[ims]+):/.test(signs) };
};

/** The names that a file gives to something of its own, also with an import. */
const ownNames = (sourceFile: ts.SourceFile): Set<string> => {
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (
      (ts.isVariableDeclaration(node) ||
        ts.isParameter(node) ||
        ts.isFunctionDeclaration(node) ||
        ts.isClassDeclaration(node) ||
        ts.isImportSpecifier(node) ||
        ts.isImportClause(node) ||
        ts.isBindingElement(node)) &&
      node.name &&
      ts.isIdentifier(node.name)
    )
      names.add(node.name.text);
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return names;
};

/** Whether a name is read on its own, as a global is, and neither names a member nor a key. */
const standsAlone = (node: ts.Identifier): boolean => {
  const { parent } = node;
  if (ts.isPropertyAccessExpression(parent)) return parent.expression === node;
  if (ts.isShorthandPropertyAssignment(parent)) return true;
  if (ts.isBindingElement(parent)) return parent.initializer === node;
  if (ts.isExportSpecifier(parent) || ts.isImportSpecifier(parent) || ts.isJsxAttribute(parent)) return false;
  return !("name" in parent && parent.name === node);
};

const before = (version: string) => (/^\d/.test(version) ? `unknown to Safari before ${version}` : "unknown to Safari");

/** What Safari 15.4 does not know in one file. `syntaxOnly` leaves out what a library tests for itself before it runs. */
export const findNewerThanSafari154 = (sourceFile: ts.SourceFile, { syntaxOnly = false } = {}): Found[] => {
  const found: Found[] = [];
  const named = syntaxOnly ? new Set<string>() : ownNames(sourceFile);
  const add = (node: ts.Node, what: string, message: string) => found.push({ at: node.getStart(sourceFile), what, message });
  const call = (node: ts.Node, name: string) => {
    const version = Object.hasOwn(calls, name) ? calls[name] : undefined;
    if (version) add(node, name, `\`${name}\` is ${before(version)} and throws there`);
  };
  const callOf = (node: ts.Node, object: ts.Expression, name: string) => {
    // `z.union` of Zod.
    if (ts.isIdentifier(object) && object.text === "z") return;
    const on = ts.isIdentifier(object) ? object.text : ts.isPropertyAccessExpression(object) ? object.name.text : "";
    const owner = on === "globalThis" || on === "self" ? "window" : on;
    const version = Object.hasOwn(callsOf, owner) ? callsOf[owner]?.[name] : undefined;
    if (version) add(node, `${owner}.${name}`, `\`${owner}.${name}\` is ${before(version)} and throws there`);
    else call(node, name);
    const source = ts.isCallExpression(object) && ts.isPropertyAccessExpression(object.expression) ? object.expression.name.text : "";
    if (source === "matchAll" && ofIterators.has(name))
      add(
        node,
        `matchAll().${name}`,
        `\`${name}\` of an iterator is unknown to Safari before 18.4 and throws there; spread the matches first`,
      );
  };
  const text = (node: ts.Node, value: string) => {
    // A part of an expression may stand alone in a constant, so its opening parenthesis is not asked for.
    if (/(?:^|[^\\]|\\\\)\(\?<[=!]|^\?<[=!]/.test(value))
      add(node, "lookbehind", "A lookbehind in a string throws in Safari before 16.4 as soon as an expression is made of it");
    if (partsOf(value).modifiers) add(node, "modifiers", "Flags for a part of an expression are unknown to Safari before 26");
    for (const [, colons, name = ""] of value.matchAll(/(:+)([a-z-]+)/g)) {
      const version = colons === ":" && Object.hasOwn(selectors, name) ? selectors[name] : undefined;
      if (version) add(node, `:${name}`, `The selector \`:${name}\` is ${before(version)}; \`matches\` and \`querySelector\` throw there`);
    }
    if (!words.has(value)) call(node, value);
  };
  const visit = (node: ts.Node): void => {
    // The build takes the types out. What a class extends counts as a type here, but it runs.
    if (
      (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) ||
      ts.isInterfaceDeclaration(node) ||
      ts.isTypeAliasDeclaration(node)
    )
      return;
    if (ts.isRegularExpressionLiteral(node)) {
      const end = node.text.lastIndexOf("/");
      const { lookbehind, modifiers } = partsOf(node.text.slice(1, end));
      if (lookbehind) add(node, "lookbehind", "A lookbehind stops the whole script in Safari before 16.4");
      if (modifiers) add(node, "modifiers", "Flags for a part of an expression stop the whole script in Safari before 26");
      if (node.text.slice(end).includes("v")) add(node, "flag v", "The flag `v` stops the whole script in Safari before 17");
    } else if (ts.isClassStaticBlockDeclaration(node)) {
      add(node, "static block", "A static block stops the whole script in Safari before 16.4");
    } else if (ts.isVariableDeclarationList(node) && (node.flags & ts.NodeFlags.Using) === ts.NodeFlags.Using) {
      add(node, "using", "`using` stops the whole script in Safari before 27.3");
    } else if (!syntaxOnly) {
      if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) text(node, node.text);
      else if (ts.isPropertyAccessExpression(node)) callOf(node.name, node.expression, node.name.text);
      else if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
        const name = node.argumentExpression.text;
        // Every other name is found as the string that it is.
        if (!Object.hasOwn(calls, name) || words.has(name)) callOf(node.argumentExpression, node.expression, name);
      } else if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
        const name = node.propertyName ?? node.name;
        const from = node.parent.parent;
        if (ts.isIdentifier(name)) {
          if (ts.isVariableDeclaration(from) && from.initializer) callOf(name, from.initializer, name.text);
          else call(name, name.text);
        }
      } else if (ts.isIdentifier(node) && standsAlone(node) && !named.has(node.text)) {
        if (Object.hasOwn(callsOf.window!, node.text))
          add(node, `window.${node.text}`, `\`${node.text}\` is ${before(callsOf.window![node.text]!)} and throws there`);
        else call(node, node.text);
      }
      if ((ts.isNewExpression(node) || ts.isCallExpression(node)) && node.expression.getText(sourceFile) === "RegExp") {
        const flags = node.arguments?.[1];
        if (flags && ts.isStringLiteralLike(flags) && flags.text.includes("v"))
          add(flags, "flag v", "The flag `v` throws in Safari before 17");
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
};

/** The files that a page can load: the built ones of `@k2b/ui`, and the sources that the other three packages publish. */
const browserFiles = (root: string): { path: string; syntaxOnly?: boolean }[] => {
  const ui = join(root, "packages/ui/dist");
  const sources = (folder: string) =>
    listFiles(join(root, folder), /\.tsx?$/).filter((path) => !isTestFile(path) && !/\.fixture\./.test(path));
  return [
    ...listFiles(join(ui, "browser"), /\.js$/)
      .filter((path) => !onDemand.includes(relative(join(ui, "browser"), path)) && !/\/testing\/|\.browser-(?:harness|suite)\./.test(path))
      .map((path) => ({ path })),
    // One file with every library in it. Its own parts are checked above, and a library may test the browser itself.
    { path: join(ui, "elements.js"), syntaxOnly: true },
    ...sources("packages/editor/src").map((path) => ({ path })),
    ...sources("packages/ssr/src")
      .filter((path) => !serverOfSsr.test(relative(join(root, "packages/ssr/src"), path)))
      .map((path) => ({ path })),
    ...sources("packages/stdlib/src")
      .filter((path) => !relative(join(root, "packages/stdlib/src"), path).startsWith("bun/"))
      .map((path) => ({ path })),
  ];
};

export const rule: Rule = {
  name: "old-browser-bundles",
  description: "The browser files of ui, editor, ssr and stdlib hold nothing that stops a script in Safari 15.4",
  async run({ workspaceRoot }) {
    if (!existsSync(join(workspaceRoot, "packages/ui/dist/browser")))
      return [{ message: "The browser files of @k2b/ui are not built. Run `bun run --cwd packages/ui build` first." }];
    const findings: Finding[] = [];
    const used = new Set<Exception>();
    for (const { path, syntaxOnly } of browserFiles(workspaceRoot)) {
      const file = relative(workspaceRoot, path);
      const { sourceFile, findings: unparsed } = parseSource(path, readFileSync(path, "utf8"));
      findings.push(...unparsed);
      for (const { at, what, message } of findNewerThanSafari154(sourceFile, { syntaxOnly })) {
        const exception = exceptions.find((entry) => entry.file === file && entry.what === what);
        if (exception) used.add(exception);
        else findings.push({ file: path, line: sourceFile.getLineAndCharacterOfPosition(at).line + 1, message });
      }
    }
    for (const entry of exceptions)
      if (!used.has(entry))
        findings.push({
          file: join(workspaceRoot, entry.file),
          message: `No longer holds \`${entry.what}\`; delete its exception from this rule`,
        });
    return findings;
  },
};
