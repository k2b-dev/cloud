import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "@typescript/typescript6";
import { packageRoots, siteRoots, workspacePackages } from "../workspace";
import { isTestFile, listFiles, parseSource, sourceFilePattern } from "./files";
import type { Finding, Rule } from "./rule";

/**
 * The texts of a package's messages. A key may stand in several catalogs, so each entry holds one list per catalog, with
 * its texts in every language.
 */
export type Messages = Map<string, string[][]>;

const DEEDS = ["delete", "remove", "revoke", "discard", "withdraw", "purge", "erase", "disconnect", "unlink"];
/** A text that says something goes away. "deleted" and "gelöscht" say it is gone ("Restore the deleted file?"). */
const TEXT = new RegExp(
  `(?<!\\p{L})(?:${DEEDS.join("|")}|to (?:the )?trash|löschen|löscht|entfernen|entziehen|widerrufen|verwerfen|zurückziehen|trennen|in den papierkorb)(?!\\p{L})`,
  "iu",
);
/** The same for a message key, word by word: `deleteTitle`, `tokenRevokeConfirm`, but not `deletedToast`. */
const inKey = (key: string): boolean => key.split(/(?=[A-Z])/).some((word) => DEEDS.includes(word.toLowerCase()));

/** The types of a menu's entries, in v2 and v1: what is declared as one is an entry wherever a menu takes it from. */
const MENU_TYPE = /\b(?:MenuEntry|MenuItem|DropdownItem|DropdownAction)\b/;

/** The types of an action as data in v2: what is declared as one becomes a button wherever a component takes it. */
const ACTION_TYPE = /\b(?:Action|RowAction|TwoActions)\b/;
/** The props that take an action as data, on a component and inside the object of another prop (`selection`). */
const ACTION_PROPS = new Set(["action", "actions", "back", "deeds", "menu", "more", "primary", "rowAction", "secondary", "selection"]);

const nameOf = (node: ts.PropertyName | undefined): string | undefined =>
  node && (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) ? node.text : undefined;

const unwrap = (node: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node)
    ? unwrap(node.expression)
    : node;

/** The fixed text of a string or template, its substitutions as an ellipsis. */
const literalText = (node: ts.Node): string | undefined => {
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isTemplateExpression(node)) return [node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join("…");
  return undefined;
};

/** What a message shows: its string, or every string its function can return. */
const messageTexts = (node: ts.Node): string[] => {
  const text = literalText(node);
  if (text !== undefined) return [text];
  if (ts.isObjectLiteralExpression(node)) return [];
  const texts: string[] = [];
  ts.forEachChild(node, (child) => {
    texts.push(...messageTexts(child));
  });
  return texts;
};

const isCatalog = (node: ts.Node): node is ts.CallExpression =>
  ts.isCallExpression(node) &&
  ts.isPropertyAccessExpression(node.expression) &&
  ts.isIdentifier(node.expression.expression) &&
  node.expression.expression.text === "i18n" &&
  node.expression.name.text === "define";

/** Adds the messages of every `i18n.define` catalog of a file. */
export const collectMessages = (sourceFile: ts.SourceFile, into: Messages): void => {
  const visit = (node: ts.Node, catalog?: Map<string, string[]>): void => {
    if (catalog && ts.isPropertyAssignment(node)) {
      const key = nameOf(node.name);
      const texts = messageTexts(node.initializer);
      if (key && texts.length) catalog.set(key, [...(catalog.get(key) ?? []), ...texts]);
    }
    const inside = catalog ?? (isCatalog(node) ? new Map<string, string[]>() : undefined);
    ts.forEachChild(node, (child) => visit(child, inside));
    if (inside && !catalog) for (const [key, texts] of inside) into.set(key, [...(into.get(key) ?? []), texts]);
  };
  visit(sourceFile);
};

type Property = ts.PropertyAssignment | ts.ShorthandPropertyAssignment;
const property = (object: ts.ObjectLiteralExpression, name: string): Property | undefined =>
  object.properties.find(
    (entry): entry is Property =>
      (ts.isPropertyAssignment(entry) || ts.isShorthandPropertyAssignment(entry)) && nameOf(entry.name) === name,
  );
const valueOf = (entry: Property | undefined): ts.Expression | undefined =>
  entry && (ts.isPropertyAssignment(entry) ? entry.initializer : entry.name);

/**
 * The questions, buttons, menu entries and actions as data of one file that make something go away and are not
 * red. What each is about comes from its words: their text, their message key, or the message's text in the catalogs.
 */
export const confirmDangerFindings = (file: string, source: string, messages: Messages = new Map()): Finding[] => {
  if (!/\bconfirm\b|<Button\b|<Menu|\b(?:actions?|deeds|menu|rowAction)\b/.test(source) && !MENU_TYPE.test(source)) return [];
  const { sourceFile, findings } = parseSource(file, source);
  const v2 = /from "(?:@k2b\/ui\/v2|\.\/(?:button|menu|overlays))"/.test(source);
  // v1's `Button` has no `danger`, its red look is a variant
  const v2Button = v2 && !/import \{[^}]*\bButton\b[^}]*\} from "@k2b\/ui"/.test(source);
  // a file that asks, or that makes the questions of one that does
  const asks = /\b(?:confirm|ask)\(|Question\b|\bConfirmOptions\b/.test(source);

  const constants = new Map<string, ts.Expression>();
  const functions = new Map<string, ts.Node>();
  const constant = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) constants.set(node.name.text, node.initializer);
    if (ts.isFunctionDeclaration(node) && node.name && node.body) functions.set(node.name.text, node.body);
    ts.forEachChild(node, constant);
  };
  constant(sourceFile);

  /** What in an expression says that something goes away; undefined when nothing does. */
  const deed = (given: ts.Expression | undefined, seen = new Set<ts.Node>()): string | undefined => {
    if (!given) return undefined;
    const node = unwrap(given);
    if (seen.has(node)) return undefined;
    seen.add(node);
    const text = literalText(node);
    if (text !== undefined && TEXT.test(text)) return `"${text}"`;
    if (ts.isTemplateExpression(node)) return node.templateSpans.map((span) => deed(span.expression, seen)).find(Boolean);
    if (ts.isConditionalExpression(node)) return deed(node.whenTrue, seen) ?? deed(node.whenFalse, seen);
    if (ts.isBinaryExpression(node)) return deed(node.left, seen) ?? deed(node.right, seen);
    const named = ts.isCallExpression(node) ? node.expression : node;
    const key = ts.isPropertyAccessExpression(named) ? named.name.text : ts.isIdentifier(named) ? named.text : undefined;
    if (!key) return undefined;
    if (inKey(key)) return key;
    if (ts.isIdentifier(node)) return deed(constants.get(key), seen);
    // a key of several catalogs counts when each of them says so
    const texts = ts.isPropertyAccessExpression(named) ? messages.get(key) : undefined;
    return texts?.every((list) => list.some((words) => TEXT.test(words)))
      ? `${key} ("${texts[0]?.find((words) => TEXT.test(words))}")`
      : undefined;
  };

  /** Whether a decision against red has its reason beside it. */
  const explained = (node: ts.Node): boolean => {
    const end = node.getEnd() + (source[node.getEnd()] === "," ? 1 : 0);
    const around = [
      ...(ts.getLeadingCommentRanges(source, node.getFullStart()) ?? []),
      ...(ts.getTrailingCommentRanges(source, end) ?? []),
    ];
    return around.some((range) => /\p{L}/u.test(source.slice(range.pos + 2, range.end)));
  };
  const decided = (object: ts.ObjectLiteralExpression): boolean => {
    const danger = property(object, "danger");
    return danger !== undefined && (valueOf(danger)?.kind !== ts.SyntaxKind.FalseKeyword || explained(danger));
  };
  const report = (node: ts.Node, what: string, about: string | undefined, how = "`danger: true`") => {
    if (!about) return;
    const line = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
    findings.push({ file, line, message: `${what} takes something away (${about}) and is not red: set ${how}, or say why not beside it.` });
  };

  const question = (object: ts.ObjectLiteralExpression) => {
    if (!property(object, "title") && !object.properties.some(ts.isSpreadAssignment)) return;
    if (!decided(object))
      report(object, "This question", deed(valueOf(property(object, "confirm"))) ?? deed(valueOf(property(object, "title"))));
  };
  /** The confirm of an app's own settings dialog: `confirm(body, { title, confirmText })`, a `SettingsQuestion` in the end. */
  const questionOfSettings = (call: ts.CallExpression) => {
    const options = call.arguments[1] && unwrap(call.arguments[1]);
    if (!options || !ts.isObjectLiteralExpression(options) || !property(options, "confirmText") || decided(options)) return;
    report(options, "This question", deed(valueOf(property(options, "confirmText"))) ?? deed(valueOf(property(options, "title"))));
  };
  const questionV1 = (call: ts.CallExpression) => {
    const given = call.arguments[1] && unwrap(call.arguments[1]);
    const options = given && ts.isObjectLiteralExpression(given) ? given : undefined;
    const variant = options && property(options, "variant");
    if (variant && (/"danger"/.test(variant.getText(sourceFile)) || explained(variant))) return;
    const words = options ? [valueOf(property(options, "confirmText")), valueOf(property(options, "title"))] : [call.arguments[0]];
    report(call, "This question", words.map((word) => deed(word)).find(Boolean), '`variant: "danger"`');
  };
  const attributeOf = (tag: ts.JsxOpeningLikeElement, name: string) =>
    tag.attributes.properties.find(
      (entry): entry is ts.JsxAttribute => ts.isJsxAttribute(entry) && entry.name.getText(sourceFile) === name,
    );
  /** A `Button`, also a quiet one of a symbol alone: its words, or the name (`label`) of its symbol. */
  const button = (tag: ts.JsxOpeningLikeElement, children: readonly ts.JsxChild[]) => {
    const danger = attributeOf(tag, "danger");
    const off = danger?.initializer && ts.isJsxExpression(danger.initializer) ? danger.initializer : undefined;
    if (danger && (off?.expression?.kind !== ts.SyntaxKind.FalseKeyword || /\/[/*].*\p{L}/u.test(off.getText(sourceFile)))) return;
    // what only closes keeps its thing
    if (attributeOf(tag, "closes") || inDangerZone(tag)) return;
    const words = children.map((child) => {
      if (ts.isJsxText(child)) return TEXT.test(child.text) ? `"${child.text.trim()}"` : undefined;
      return ts.isJsxExpression(child) ? deed(child.expression) : undefined;
    });
    const label = attributeOf(tag, "label")?.initializer;
    const name = label && (ts.isJsxExpression(label) ? deed(label.expression) : ts.isStringLiteral(label) ? deed(label) : undefined);
    // a bin deletes, whatever its name is; as a link it leads to the trash
    const icon = attributeOf(tag, "icon")?.initializer;
    const bin =
      !attributeOf(tag, "href") && icon && ts.isStringLiteral(icon) && /^trash(?:-x)?$/.test(icon.text)
        ? `the symbol "${icon.text}"`
        : undefined;
    const about = words.find(Boolean) ?? name ?? bin;
    // "Discard" beside Save throws typing away and stands on every page with a form: only as the main button is it red
    const variant = attributeOf(tag, "variant")?.initializer;
    const look = variant && ts.isStringLiteral(variant) ? variant.text : undefined;
    // v1's red button
    if (look === "danger") return;
    if (look !== "primary" && about && /discard|verwerfen/i.test(about)) return;
    report(tag, "This button", about, v2Button ? "`danger`" : '`variant="danger"`');
  };
  const seen = new Set<ts.Node>();
  /** The entries a menu takes and the actions a component takes: written in place, or in the constant or function named. */
  const entries = (node: ts.Node, what: "menu entry" | "action" = "menu entry"): void => {
    if (seen.has(node)) return;
    seen.add(node);
    if (ts.isObjectLiteralExpression(node) && property(node, "label")) {
      const icon = valueOf(property(node, "icon"));
      const bin = icon && ts.isStringLiteral(icon) && /^trash(?:-x)?$/.test(icon.text) && !property(node, "href");
      const about = () => deed(valueOf(property(node, "label"))) ?? (bin ? `the symbol "${icon.text}"` : undefined);
      if ((property(node, "onClick") || property(node, "href")) && !decided(node)) report(node, `This ${what}`, about());
      const variant = property(node, "variant");
      if (property(node, "action") && !(variant && (/"danger"/.test(variant.getText(sourceFile)) || explained(variant))))
        report(node, `This ${what}`, about(), '`variant: "danger"`');
    }
    const named = ts.isCallExpression(node) ? node.expression : node;
    if (ts.isIdentifier(named)) {
      const made = constants.get(named.text) ?? functions.get(named.text);
      if (made) entries(made, what);
    }
    ts.forEachChild(node, (child) => {
      // what an entry does and how it looks is none of the menu
      if (ts.isPropertyAssignment(child) || ts.isMethodDeclaration(child)) {
        const name = nameOf(child.name);
        if (name !== "items" && !(what === "action" && name && ACTION_PROPS.has(name))) return;
      }
      entries(child, what);
    });
  };

  const inDangerZone = (node: ts.Node): boolean => {
    for (let at = node.parent; at; at = at.parent)
      if (ts.isJsxOpeningElement(at) || ts.isJsxSelfClosingElement(at)) return at.tagName.getText(sourceFile) === "DangerZone";
    return false;
  };

  const visit = (node: ts.Node): void => {
    if (isCatalog(node)) return;
    if (ts.isCallExpression(node)) {
      const asked = node.expression.getText(sourceFile);
      if (/prompts\.confirm$/i.test(asked)) questionV1(node);
      else if (/(?:^|\.)confirm$/.test(asked)) questionOfSettings(node);
    }
    // a question is told by its shape, so one that a helper builds or a call spreads is seen where it is written
    if (asks && ts.isObjectLiteralExpression(node) && property(node, "confirm")) question(node);
    if (v2 && ts.isJsxElement(node) && node.openingElement.tagName.getText(sourceFile) === "Button")
      button(node.openingElement, node.children);
    if (v2 && ts.isJsxSelfClosingElement(node) && node.tagName.getText(sourceFile) === "Button") button(node, []);
    if (
      v2 &&
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      /^Menu(?:\.Context)?$/.test(node.tagName.getText(sourceFile))
    ) {
      const items = attributeOf(node, "items");
      if (items) entries(items);
    }
    // a component's prop, or the key of an object that describes one (an entry of the navigation, a page's frame); every
    // deed of a `DangerZone` is red by its place, and the way out of an empty state (`inlineAction`) is a link
    if (ts.isJsxAttribute(node) && node.initializer) {
      const name = node.name.getText(sourceFile);
      // only v2 has `deeds`, so an app's own component around a `Notice` is read too
      if (name === "deeds" || (v2 && ACTION_PROPS.has(name))) entries(node.initializer, "action");
    }
    if (v2 && ts.isPropertyAssignment(node) && ACTION_PROPS.has(nameOf(node.name) ?? "") && !inDangerZone(node))
      entries(node.initializer, "action");
    const declared =
      ts.isVariableDeclaration(node) || ts.isArrowFunction(node) || ts.isFunctionDeclaration(node) || ts.isSatisfiesExpression(node)
        ? node.type
        : undefined;
    const type = declared?.getText(sourceFile) ?? "";
    const isAction = v2 && ACTION_TYPE.test(type);
    if (isAction || MENU_TYPE.test(type)) {
      const made = ts.isVariableDeclaration(node)
        ? node.initializer
        : ts.isSatisfiesExpression(node)
          ? node.expression
          : (node as ts.ArrowFunction | ts.FunctionDeclaration).body;
      if (made) entries(made, isAction ? "action" : "menu entry");
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return findings;
};

export const rule: Rule = {
  name: "confirm-danger",
  description:
    'Questions, buttons, menu entries and actions as data that delete, remove, revoke or discard something are red (a quiet "Discard" beside Save, what only closes and a link to the trash are not)',
  run: async ({ workspaceRoot }) => {
    const workspaces = workspacePackages(workspaceRoot);
    const roots = [...packageRoots, ...siteRoots, "apps/cloud/docs/src"].map((dir) => join(workspaceRoot, dir));
    const files = roots
      .flatMap((root) => listFiles(root, sourceFilePattern))
      .filter((file) => !isTestFile(file) && !file.endsWith(".d.ts"))
      .sort()
      .map((file) => ({
        file,
        source: readFileSync(file, "utf8"),
        owner: workspaces.find((dir) => file.startsWith(join(workspaceRoot, dir, ""))),
      }));
    const catalogs = new Map<string, Messages>();
    for (const { file, source, owner } of files) {
      const messages = catalogs.get(owner) ?? new Map();
      catalogs.set(owner, messages);
      if (source.includes("i18n.define")) collectMessages(parseSource(file, source).sourceFile, messages);
    }
    return files.flatMap(({ file, source, owner }) => confirmDangerFindings(file, source, catalogs.get(owner)));
  },
};
