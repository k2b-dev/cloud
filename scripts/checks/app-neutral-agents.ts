import { existsSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "@typescript/typescript6";
import { appIds } from "../workspace";
import { PLACES, type Places } from "./app-neutral-agents/places";
import { isTestFile, listFiles, parseSource, sourceFilePattern } from "./files";
import type { Finding, Rule } from "./rule";

/**
 * No code for agents names an app (rule 12 of #7306): Cloud uses what an app declares about itself, so an app that Cloud
 * does not know works like a built-in one. The rule reports three kinds of places:
 *
 * - `decision`: code does something else for one app. It compares with its id, its name, one of its types or one of its
 *   capabilities, looks one of them up in a fixed list, or fetches or calls one fixed app.
 * - `address`: an address of another app that was built by hand, such as `/app/<id>/…`.
 * - `instruction`: a text for the model that names an app or one of its capabilities as if it were always there: a
 *   system prompt, the description of a tool or of its fields, a built-in Skill.
 *
 * No finding is `core`, because it is the platform itself, the app that owns the file, a comment, an import, a test, a
 * text for people, and an id that is only known at run time.
 *
 * What the rule cannot see:
 * - An id that is also an ordinary word (`ORDINARY_WORDS`), such as the `"assistant"` role of a message. It counts only
 *   where the other side clearly is an app: `appId`, `appName`, `ownerAppId`, `app.id`.
 * - The name of an app that differs from its id, such as "Files" for `filesv2`, except beside `appName`.
 * - An app that is only named as a value and not decided on, such as `callingAppId: "assistant"` or an argument of an
 *   ordinary function.
 * - Values that need more than this one file: an imported constant counts only when it is written in capitals and
 *   compared with an app, and an address counts only when its text stands together in strings, templates, `+` and
 *   constants of the file.
 * - A text for the model whose variable, function, property or file does not say so (`MODEL_TEXT`), unless it holds the
 *   whole id of a capability, and a text that an operator or a person has stored.
 * - Behaviour that depends on one app without naming it, such as a field that only one app fills. The tests with the
 *   example app in `tests/fixtures/example-app` are there for that.
 */

/** Folders and files with code for agents. A new file in a folder is covered by itself. */
const ROOTS = [
  // The platform: chats, models, tools and Skills, and the SDK for Code.
  "packages/cloud/src/ai",
  "packages/cloud/src/code",
  // Finds, describes, reviews and runs capabilities, for a chat as for everybody else.
  "packages/cloud/src/_internal",
  "packages/cloud/src/capabilities",
  // Core: chats that programs start, Code, and the pages for AI.
  "apps/cloud/services/core/src/code",
  "apps/cloud/services/core/src/pages/admin/ai",
  "apps/cloud/services/core/src/pages/admin/code",
  // The whole Assistant with its built-in Skills.
  "apps/cloud/services/assistant/src",
];
/** Folders of which only some files are code for agents. Their names say so, and a new one is covered by its name. */
const NAMED: Record<string, RegExp> = {
  "packages/cloud/src/api": /^(?:action|capabilit|legacy-presentation|view-forms)/,
  "apps/cloud/services/core/src": /^(?:ai-|capabilit)/,
  "apps/cloud/services/core/src/api": /^(?:ai-|code-)/,
};
/** Built-in Skills. The other Markdown of the Assistant is the help of `cld`, which only names its own commands. */
const SKILLS = "apps/cloud/services/assistant/src/skills";
const SUPPORT =
  /\/fixtures?(?:-[\w-]+)?\.tsx?$|(?:[.-](?:test-)?fixtures?|harness|\.eval|\.generated)(?:-data)?\.tsx?$|\/(?:fixtures|evals)\/|\/test-identity\.ts$/;

/** `core` is the platform itself. */
const CORE = "core";
/** Ids that this code also uses as ordinary words, such as the role `assistant` or the kind `chat`. */
const ORDINARY_WORDS = new Set([
  "accounts",
  "assistant",
  "chat",
  "dashboard",
  "files",
  "gateway",
  "oauth",
  "pwa",
  "quotes",
  "runner",
  "tools",
]);

/** Where a text goes to the model: the name of the variable, function, property or file that holds it. */
const MODEL_TEXT = /prompt|instruction|guidance|^system(?:$|_|text|message)|tool_?description/i;
const MODEL_FILE = /(?:prompt|guidance|-tools?|tool-contracts)\.tsx?$/;

export type PlaceKind = "decision" | "address" | "instruction";
export type Place = { line: number; kind: PlaceKind; text: string };

const alternatives = (ids: readonly string[]) => (ids.length ? ids.join("|") : "(?!)");
const title = (id: string) => id[0]!.toUpperCase() + id.slice(1);

/** The patterns for the apps that a file must not name: all of the workspace except `core` and its own. */
const patternsFor = (apps: readonly string[], own: string | undefined) => {
  const others = apps.filter((app) => app !== CORE && app !== own);
  const clear = others.filter((app) => !ORDINARY_WORDS.has(app));
  const any = alternatives(others);
  // `assistant.chat` is clear, `chat.send` and `files.zip` are not.
  const qualified = alternatives(others.filter((app) => app === "assistant" || !ORDINARY_WORDS.has(app)));
  return {
    exact: new RegExp(`^(?:${any})$`, "i"),
    id: new RegExp(`^(?:${any})$`),
    word: new RegExp(`(?<![\\w-])(?:${any})(?![\\w-])`, "i"),
    clear: new RegExp(`^(?:${alternatives([...clear, ...clear.map(title)])})$`),
    // A type, a capability, a scope or a tool name of the app, or the beginning of one.
    qualified: new RegExp(`^(?:(?:${qualified})[.:](?:[a-z*%][\\w.*%:-]*)?|(?:${any})__\\w*)$`),
    // A whole type or capability of an app whose id is no ordinary word.
    fixed: new RegExp(`^(?:${alternatives(clear)})(?:\\.[a-z][\\w-]*)+$`),
    pattern: new RegExp(`(?<![\\w/-])(?:${qualified})(?:\\\\\\.|:|__)|\\^\\(?(?:\\?:)?(?:[\\w-]+\\|)*(?:${alternatives(clear)})[|)$]`),
    address: new RegExp(
      `/(?:app|api|admin|public|pwa|_internal)/(?:${any})(?![\\w.-])|/open/(?:${any})\\.[a-z]|//(?:cloud-)?app-(?:${any})(?![\\w.-])`,
      "g",
    ),
    sql: new RegExp(`app_id\\s*(?:=|<>|!=|(?:NOT\\s+)?IN\\s*\\()\\s*'(?:${any})'|'(?:${qualified})\\.[a-z%][\\w.%]*'`, "gi"),
    // The whole id of a capability inside a sentence.
    capability: new RegExp(`(?<![\\w./@~:-])(?:${alternatives(clear)})(?:\\.[a-z][\\w-]*){2,}`, "g"),
    prose: new RegExp(
      [
        `(?<![\\w./@~-])(?:${qualified})\\.(?!md\\b|ts\\b)[a-z]\\w*`,
        `(?<![\\w-])(?:${any})__(?:query|action)__`,
        `(?<![\\w./-])(?:${alternatives(clear.map(title))})(?![\\w-])`,
        `(?<![\\w-])(?:${any}|${alternatives(others.map(title))}) app(?!\\w)`,
        `import \\{[^}]*\\b(?:${any})\\b[^}]*\\} from "@sdk"`,
      ].join("|"),
      "g",
    ),
  };
};
type Patterns = ReturnType<typeof patternsFor>;

const unwrap = (node: ts.Node): ts.Node =>
  ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)
    ? unwrap(node.expression)
    : node;

const EQUALITY = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
]);
const MATCHES = new Set(["startsWith", "endsWith", "includes", "indexOf", "match", "search", "test", "localeCompare"]);
const LOOKUPS = new Set(["includes", "indexOf", "has", "get"]);
/** `["mail"].some((id) => id === appId)` */
const SEARCHES = new Set(["some", "every", "find", "findIndex", "filter"]);
const SAME_VALUE = new Set(["toLowerCase", "trim", "toString"]);
/** `apps.get("mail")`, `byApp["mail"]`, `registry.mail` */
const APP_TABLE = /(?:^|[a-z.])(?:apps|byApp(?:Id)?|appsBy\w+|registry)$/i;
/** `getApp("mail")`, `findCapability("mail")` */
const APP_LOOKUP = /^(?:get|find|load|read|require|resolve|has)\w*(?:App|Capability|Capabilities)$/;

/** The constants of a file by name. A name that is declared twice stands for nothing. */
const constantsOf = (sourceFile: ts.SourceFile) => {
  const constants = new Map<string, ts.Node | null>();
  /** `const { appId: id } = ref`: the name `id` stands for the property `appId`. */
  const renamed = new Map<string, string>();
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && node.parent.flags & ts.NodeFlags.Const)
      constants.set(node.name.text, constants.has(node.name.text) ? null : node.initializer);
    if (ts.isBindingElement(node) && ts.isIdentifier(node.name) && node.propertyName && ts.isIdentifier(node.propertyName))
      renamed.set(node.name.text, node.propertyName.text);
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return { constants, renamed };
};

/** Every place in one source file that names an app the file must not know. */
export const appPlaces = (
  fileName: string,
  source: string,
  apps: readonly string[],
  own?: string,
): { places: Place[]; findings: Finding[] } => {
  const { sourceFile, findings } = parseSource(fileName, source);
  const patterns: Patterns = patternsFor(apps, own);
  const { constants, renamed } = constantsOf(sourceFile);
  const places = new Map<string, Place>();
  const report = (kind: PlaceKind, node: ts.Node, text = node.getText(sourceFile), linesBefore = 0) => {
    const line = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1 + linesBefore;
    const key = `${kind}:${line}`;
    if (!places.has(key)) places.set(key, { line, kind, text: text.replace(/\s+/g, " ").slice(0, 120) });
  };

  const resolved = (node: ts.Node, depth = 0): ts.Node => {
    const inner = unwrap(node);
    const value = ts.isIdentifier(inner) && depth < 5 ? constants.get(inner.text) : undefined;
    return value ? resolved(value, depth + 1) : inner;
  };

  /** The text of a node as far as this file fixes it. A part that is only known at run time becomes `\0`. */
  const textOf = (node: ts.Node, read: (node: ts.Node) => ts.Node = resolved): string | undefined => {
    const inner = read(node);
    if (ts.isStringLiteralLike(inner)) return inner.text;
    if (ts.isTemplateExpression(inner))
      return inner.head.text + inner.templateSpans.map((span) => (textOf(span.expression, read) ?? "\0") + span.literal.text).join("");
    if (ts.isBinaryExpression(inner) && inner.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const [left, right] = [textOf(inner.left, read), textOf(inner.right, read)];
      return left === undefined && right === undefined ? undefined : `${left ?? "\0"}${right ?? "\0"}`;
    }
    // `["/app", "mail"].join("/")` and `"/app/".concat("mail")`
    if (ts.isCallExpression(inner) && ts.isPropertyAccessExpression(inner.expression)) {
      const method = inner.expression.name.text;
      const receiver = unwrap(inner.expression.expression);
      const parts = method === "join" && ts.isArrayLiteralExpression(receiver) ? receiver.elements : undefined;
      if (parts) return parts.map((part) => textOf(part) ?? "\0").join(inner.arguments[0] ? (textOf(inner.arguments[0]) ?? "\0") : ",");
      const start = method === "concat" ? textOf(receiver) : undefined;
      if (start !== undefined) return start + inner.arguments.map((part) => textOf(part) ?? "\0").join("");
    }
    return undefined;
  };

  /** A name that stands for an app: `appId`, `ownerAppId`, `app_name`. `app` alone may be more than that. */
  const nameIsApp = (name: string): "app" | "maybe" | undefined =>
    /(?:^|[a-z_])app(?:lication)?_?(?:id|name)$/i.test(name) ? "app" : /^app(?:lication)?$|[a-z]App$/.test(name) ? "maybe" : undefined;
  const isApp = (node: ts.Node, depth = 0): "app" | "maybe" | undefined => {
    const inner = unwrap(node);
    if (depth > 5) return undefined;
    if (ts.isIdentifier(inner)) {
      const direct = nameIsApp(renamed.get(inner.text) ?? inner.text);
      const value = constants.get(inner.text);
      return direct ?? (value && !ts.isFunctionLike(value) ? isApp(value, depth + 1) : undefined);
    }
    if (ts.isPropertyAccessExpression(inner)) {
      if (["id", "name"].includes(inner.name.text) && isApp(inner.expression, depth + 1)) return "app";
      // `meta` is what an app says about itself in `defineApp()`, but other things have a `meta` too.
      if (inner.name.text === "id" && /(?:^|\.)meta$/.test(inner.expression.getText(sourceFile))) return "maybe";
      return nameIsApp(inner.name.text);
    }
    if (ts.isElementAccessExpression(inner)) {
      const key = unwrap(inner.argumentExpression);
      if (ts.isStringLiteralLike(key)) return nameIsApp(key.text);
      // `type.split(".")[0]` is the app of a type.
      const list = unwrap(inner.expression);
      return ts.isNumericLiteral(key) &&
        key.text === "0" &&
        ts.isCallExpression(list) &&
        ts.isPropertyAccessExpression(list.expression) &&
        list.expression.name.text === "split" &&
        list.arguments[0] !== undefined &&
        [".", ":", "__"].includes(textOf(list.arguments[0]) ?? "")
        ? "app"
        : undefined;
    }
    if (ts.isCallExpression(inner)) {
      const callee = unwrap(inner.expression);
      if (ts.isPropertyAccessExpression(callee))
        return SAME_VALUE.has(callee.name.text) ? isApp(callee.expression, depth + 1) : nameIsApp(callee.name.text);
      return ts.isIdentifier(callee) ? nameIsApp(callee.text) : undefined;
    }
    if (ts.isBinaryExpression(inner) && inner.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
      return isApp(inner.left, depth + 1);
    return undefined;
  };

  /** Beside the id or name of an app every fixed name is an app, also one that this repository does not hold. */
  const isOtherApp = (text: string): boolean => /^[a-z]/i.test(text) && text.toLowerCase() !== CORE && text !== own;

  /** How surely a value is one fixed app, beside a value that is (or may be) the id or name of an app. */
  const isFixedApp = (node: ts.Node, beside: "app" | "maybe" | undefined): boolean => {
    const inner = resolved(node);
    const text = textOf(inner);
    if (text !== undefined) {
      if (patterns.clear.test(text) || patterns.qualified.test(text)) return true;
      if (beside === undefined || !text || text.includes("\0")) return false;
      return beside === "app" ? isOtherApp(text) : patterns.exact.test(text);
    }
    if (ts.isNewExpression(inner) && inner.expression.getText(sourceFile) === "RegExp" && inner.arguments?.[0])
      return patterns.pattern.test(textOf(inner.arguments[0]) ?? "");
    // A pattern for the shape of an id names nobody.
    if (ts.isRegularExpressionLiteral(inner))
      return (beside === "app" && patterns.word.test(inner.text)) || patterns.pattern.test(inner.text);
    // An imported constant such as `MAIL_APP_ID`; `CORE_APP_ID` is the platform.
    return beside === "app" && ts.isIdentifier(inner) && /^(?!CORE_)[A-Z][A-Z0-9_]*$/.test(inner.text);
  };

  const keyText = (name: ts.PropertyName): string | undefined =>
    ts.isIdentifier(name) || ts.isStringLiteralLike(name)
      ? name.text
      : ts.isComputedPropertyName(name)
        ? textOf(name.expression)
        : undefined;
  /** The entries of a fixed list: an array, a Set or Map, or the keys of an object. */
  const entriesOf = (node: ts.Node): { list: ts.Node; entries: (string | undefined)[] } | undefined => {
    const inner = resolved(node);
    if (ts.isNewExpression(inner) && ts.isIdentifier(inner.expression) && ["Set", "Map"].includes(inner.expression.text)) {
      const argument = inner.arguments?.[0];
      const content = argument && entriesOf(argument);
      return content ? { list: inner, entries: content.entries } : undefined;
    }
    if (ts.isArrayLiteralExpression(inner))
      return {
        list: inner,
        entries: inner.elements.map((element) => {
          const value = unwrap(element);
          // `[["mail", "Send"]]`, as a Map takes it.
          return ts.isArrayLiteralExpression(value) ? value.elements[0] && textOf(value.elements[0]) : textOf(value);
        }),
      };
    if (ts.isObjectLiteralExpression(inner))
      return { list: inner, entries: inner.properties.map((property) => (property.name ? keyText(property.name) : undefined)) };
    return undefined;
  };
  const listNamesApp = (entries: readonly (string | undefined)[], beside: "app" | "maybe" | undefined): boolean => {
    const texts = entries.filter((entry) => entry !== undefined);
    if (texts.some((text) => patterns.qualified.test(text))) return true;
    if (beside === "app") return texts.some(isOtherApp);
    if (beside === "maybe") return texts.some((text) => patterns.exact.test(text));
    // Without an app beside it, one word such as `mail` proves nothing, but two apps are a list of apps.
    return texts.filter((text) => patterns.id.test(text)).length > 1 && texts.some((text) => patterns.clear.test(text));
  };
  const seenLists = new Set<ts.Node>();
  const isFixedList = (node: ts.Node, beside: "app" | "maybe" | undefined): boolean => {
    const content = entriesOf(node);
    if (!content) {
      const inner = resolved(node);
      return beside === "app" && ts.isIdentifier(inner) && /^[A-Z][A-Z0-9_]*$/.test(inner.text);
    }
    if (!listNamesApp(content.entries, beside)) return false;
    seenLists.add(content.list);
    return true;
  };

  /** One fixed entry of a table that holds apps by their id. */
  const namesAppIn = (table: ts.Expression, key: string): boolean =>
    patterns.id.test(key) && APP_TABLE.test(unwrap(table).getText(sourceFile));
  /** Whether a function compares something with the id or name of an app. */
  const usesApp = (node: ts.Node): boolean =>
    (ts.isBinaryExpression(node) && EQUALITY.has(node.operatorToken.kind) && (isApp(node.left) ?? isApp(node.right)) === "app") ||
    (ts.forEachChild(node, usesApp) ?? false);

  const decisions = (node: ts.Node): void => {
    if (ts.isBinaryExpression(node) && EQUALITY.has(node.operatorToken.kind)) {
      if (isFixedApp(node.right, isApp(node.left)) || isFixedApp(node.left, isApp(node.right))) report("decision", node);
    }
    if (ts.isSwitchStatement(node)) {
      const beside = isApp(node.expression);
      if (beside === "app") report("decision", node.expression);
      else
        for (const clause of node.caseBlock.clauses)
          if (ts.isCaseClause(clause) && isFixedApp(clause.expression, beside)) report("decision", clause.expression);
    }
    if (ts.isElementAccessExpression(node)) {
      const key = textOf(node.argumentExpression);
      if (isFixedList(node.expression, isApp(node.argumentExpression)) || (key !== undefined && namesAppIn(node.expression, key)))
        report("decision", node);
    }
    if (ts.isPropertyAccessExpression(node) && patterns.clear.test(node.name.text) && namesAppIn(node.expression, node.name.text))
      report("decision", node);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.InKeyword && isFixedList(node.right, isApp(node.left)))
      report("decision", node);
    if (ts.isCallExpression(node)) {
      const callee = unwrap(node.expression);
      const method = ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : "";
      const first = node.arguments[0];
      if (first && APP_LOOKUP.test(method) && isFixedApp(first, "maybe")) report("decision", node);
      if (first && ts.isPropertyAccessExpression(callee)) {
        const receiver = callee.expression;
        const appArgument = node.arguments.map((argument) => isApp(argument)).find(Boolean);
        const key = first && textOf(first);
        if (LOOKUPS.has(method) && isFixedList(receiver, appArgument)) report("decision", node);
        else if (SEARCHES.has(method) && usesApp(first) && isFixedList(receiver, "app")) report("decision", node);
        else if (["get", "has"].includes(method) && key !== undefined && namesAppIn(receiver, key)) report("decision", node);
        else if (method === "hasOwn" && node.arguments[1] && isFixedList(first, isApp(node.arguments[1]))) report("decision", node);
        else if (MATCHES.has(method)) {
          const beside = isApp(receiver);
          if (node.arguments.some((argument) => isFixedApp(argument, beside)) || isFixedApp(receiver, appArgument))
            report("decision", node);
        }
      }
    }
    // `call("mail.message.list")` uses one fixed capability or type, wherever the text goes.
    if (ts.isStringLiteralLike(node) && patterns.fixed.test(node.text)) report("decision", node);
    // `{ appId: "mail", capabilityId: … }` calls one app, and `targetAppId: "mail"` sends to one.
    if (ts.isPropertyAssignment(node) && ts.isObjectLiteralExpression(node.parent)) {
      const name = keyText(node.name);
      const calls = node.parent.properties.some((property) => property.name && keyText(property.name) === "capabilityId");
      if (name === "type" && patterns.qualified.test(textOf(node.initializer) ?? "")) report("decision", node);
      if ((name === "targetAppId" || (name === "appId" && calls)) && isFixedApp(node.initializer, "maybe")) report("decision", node);
    }
    ts.forEachChild(node, decisions);
  };
  decisions(sourceFile);

  /** The name of a variable, function or property around a text says that the text is for the model. */
  const isModelText = (node: ts.Node): boolean => {
    let inTool = false;
    for (let at: ts.Node | undefined = node.parent, below = node; at; below = at, at = at.parent) {
      if (ts.isCallExpression(at)) {
        const callee = at.expression.getText(sourceFile);
        // Words for people, whatever they stand in.
        if (/\bdefine$/.test(callee) && /i18n/.test(callee)) return false;
        if (/\.(?:describe|meta)$/.test(callee) && at.arguments.some((argument) => argument === below)) return true;
        // `lines.push("…")` belongs to the text it is added to.
        if (/\.(?:push|unshift|concat)$/.test(callee) && MODEL_TEXT.test(callee.split(".").at(-2) ?? "")) return true;
      }
      if (ts.isBinaryExpression(at) && below === at.right && /^\+?=$/.test(at.operatorToken.getText(sourceFile))) {
        if (MODEL_TEXT.test(at.left.getText(sourceFile).split(".").at(-1) ?? "")) return true;
      }
      // `{ role: "system", content: "…" }`
      if (ts.isObjectLiteralExpression(at) && at.properties.some((property) => /^role: ["']system["']$/.test(property.getText(sourceFile))))
        return true;
      if (ts.isPropertyAssignment(at) && below === at.initializer) {
        const name = keyText(at.name) ?? "";
        if (MODEL_TEXT.test(name)) return true;
        // `description` of something that also has an input, or that goes into `defineTool()`, is the description of a tool.
        if (name === "description" && ts.isObjectLiteralExpression(at.parent))
          inTool ||=
            at.parent.properties.some(
              (property) => property.name && /^(?:input|inputSchema|parameters|run|execute)$/.test(keyText(property.name) ?? ""),
            ) ||
            (ts.isCallExpression(at.parent.parent) && /tool$/i.test(at.parent.parent.expression.getText(sourceFile)));
      }
      if ((ts.isVariableDeclaration(at) || ts.isFunctionDeclaration(at)) && at.name && MODEL_TEXT.test(at.name.getText(sourceFile)))
        return true;
    }
    return inTool || MODEL_FILE.test(fileName);
  };

  const texts = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isTypeNode(node)) return;
    if ((ts.isArrayLiteralExpression(node) || ts.isObjectLiteralExpression(node)) && !seenLists.has(node)) {
      const inUse = node.parent && ts.isNewExpression(node.parent) && seenLists.has(node.parent);
      if (!inUse && listNamesApp(entriesOf(node)?.entries ?? [], undefined)) {
        // One place for each entry of an object, so that a list which grows is seen.
        if (ts.isObjectLiteralExpression(node)) {
          for (const property of node.properties)
            if (property.name && listNamesApp([keyText(property.name), keyText(property.name), "\0"], "maybe"))
              report("decision", property.name);
        } else report("decision", node);
      }
    }
    const isText =
      ts.isStringLiteralLike(node) ||
      ts.isTemplateExpression(node) ||
      ts.isJsxText(node) ||
      ts.isRegularExpressionLiteral(node) ||
      (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken);
    if (isText) {
      const text = ts.isJsxText(node) ? node.text : ts.isRegularExpressionLiteral(node) ? node.text.replaceAll("\\/", "/") : textOf(node);
      if (text !== undefined) {
        const tagged = ts.isTaggedTemplateExpression(node.parent);
        const each = (kind: PlaceKind, pattern: RegExp) => {
          for (const match of text.matchAll(pattern)) report(kind, node, match[0], text.slice(0, match.index).split("\n").length - 1);
        };
        each("address", patterns.address);
        if (tagged) each("decision", patterns.sql);
        else if (/\s/.test(text) && !ts.isJsxText(node)) {
          // A constant inside the text is read where it is written.
          const own = textOf(node, unwrap) ?? text;
          // Only a model is told to use `mail.message.list`, whatever holds the text.
          for (const match of own.matchAll(isModelText(node) ? patterns.prose : patterns.capability))
            report("instruction", node, match[0], own.slice(0, match.index).split("\n").length - 1);
        }
      }
    }
    // An address that only comes together in `join()` or `concat()`.
    if (ts.isCallExpression(node)) {
      const joined = textOf(node)?.match(patterns.address);
      const parts = ts.isPropertyAccessExpression(node.expression) ? node.expression.expression.getText(sourceFile) : "";
      if (joined && !parts.match(patterns.address)) report("address", node, joined[0]);
    }
    // The parts of a sum were read as one text; only what stands inside a template still has to be visited.
    if (ts.isBinaryExpression(node) && isText && textOf(node) !== undefined) {
      const inside = (part: ts.Node): void => {
        if (ts.isStringLiteralLike(part)) return;
        if (ts.isBinaryExpression(part) && part.operatorToken.kind === ts.SyntaxKind.PlusToken) return void ts.forEachChild(part, inside);
        if (ts.isTemplateExpression(part)) return void part.templateSpans.forEach((span) => texts(span.expression));
        texts(part);
      };
      ts.forEachChild(node, inside);
      return;
    }
    ts.forEachChild(node, texts);
  };
  texts(sourceFile);
  return { places: [...places.values()].sort((a, b) => a.line - b.line), findings };
};

/** Every line of a built-in Skill that names an app or one of its capabilities. */
export const skillPlaces = (source: string, apps: readonly string[], own?: string): Place[] => {
  const { prose, address } = patternsFor(apps, own);
  return source.split("\n").flatMap((text, index): Place[] => {
    const match = text.match(address)?.[0] ?? text.match(prose)?.[0];
    return match ? [{ line: index + 1, kind: "instruction", text: match }] : [];
  });
};

const ADVICE: Record<PlaceKind, string> = {
  decision:
    "Decides by one app. Decide by what the app declares about itself: its manifest, its presentation, or the reference at run time",
  address:
    "Builds the address of another app by hand. Take it from the app: a link of its answer, its entry in the directory, or cloudResourceHref()",
  instruction:
    "Tells the model about one app as if it were always there. Describe the way to find it (search_tools, list_apps), or let the app say it in its own Skill",
};

/** Compares what was found with the list of places from before. */
export const comparePlaces = (
  found: ReadonlyMap<string, readonly Place[]>,
  listed: readonly Places[],
  workspaceRoot: string,
): Finding[] => {
  const allowed = new Map<string, number>();
  for (const { files } of listed) for (const [file, count] of Object.entries(files)) allowed.set(file, (allowed.get(file) ?? 0) + count);
  const findings: Finding[] = [];
  for (const [file, places] of found) {
    const limit = allowed.get(file) ?? 0;
    allowed.delete(file);
    const path = join(workspaceRoot, file);
    if (places.length < limit)
      findings.push({
        file: path,
        message: `Has fewer places than app-neutral-agents/places.ts says (${places.length} of ${limit}). Lower the number, or remove the entry.`,
      });
    if (places.length <= limit) continue;
    const known = limit ? ` The list allows ${limit} of these ${places.length} places.` : "";
    for (const { line, kind, text } of places) findings.push({ file: path, line, message: `${ADVICE[kind]} (${text}).${known}` });
  }
  for (const [file, limit] of allowed)
    if (limit > 0)
      findings.push({
        file: join(workspaceRoot, file),
        message: "Is in app-neutral-agents/places.ts but has no places any more. Remove the entry.",
      });
  return findings;
};

export const rule: Rule = {
  name: "app-neutral-agents",
  description: "Code for agents treats every app the same: no decision, address or instruction names one app",
  run: async ({ workspaceRoot }) => {
    const findings: Finding[] = [];
    const missing = (path: string) => findings.push({ file: path, message: "This folder with code for agents moved. Name its new place." });
    const files = [...ROOTS, SKILLS].flatMap((root) => {
      const path = join(workspaceRoot, root);
      if (!existsSync(path)) missing(path);
      return listFiles(path, root === SKILLS ? /\.md$/ : sourceFilePattern);
    });
    for (const [folder, names] of Object.entries(NAMED)) {
      const path = join(workspaceRoot, folder);
      const named = listFiles(path, sourceFilePattern).filter((file) => {
        const name = relative(path, file);
        return !name.includes("/") && names.test(name);
      });
      if (!named.length) missing(path);
      files.push(...named);
    }
    const apps = appIds(workspaceRoot);
    const found = new Map<string, Place[]>();
    for (const file of [...new Set(files)].sort()) {
      const path = relative(workspaceRoot, file);
      if (isTestFile(file) || SUPPORT.test(path)) continue;
      const source = readFileSync(file, "utf8");
      const own = /^apps\/cloud\/services\/([^/]+)\//.exec(path)?.[1];
      if (file.endsWith(".md")) {
        const places = skillPlaces(source, apps, own);
        if (places.length) found.set(path, places);
        continue;
      }
      const { places, findings: unparsed } = appPlaces(file, source, apps, own);
      findings.push(...unparsed);
      if (places.length) found.set(path, places);
    }
    return [...findings, ...comparePlaces(found, PLACES, workspaceRoot)];
  },
};
