import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import ts from "@typescript/typescript6";
import { compileCapabilities } from "../../packages/cloud/src/_internal/capabilities";
import type { CapabilityDefinitions } from "../../packages/cloud/src/contracts/capabilities";
import { appIds, packageDir } from "../workspace";
import { PLACES, type Places } from "./app-neutral-agents/places";
import { ACTION_ROW, ACTION_TABLES, EXAMPLE_FOLDERS, exampleBlocks, TESTED_SKILL } from "./app-neutral-agents/skill-examples";
import { declarationOf } from "./capability-presentation";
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
 * No finding is `core`, because it is the platform itself, an address that Core lists in its own routes, such as
 * `/api/accounts/entities`, the app that owns the file, a comment, an import, a test, a text for people, and an id that
 * is only known at run time.
 *
 * What the rule cannot see:
 * - An id that is also an ordinary word (`ORDINARY_WORDS`), such as the `"assistant"` role of a message. It counts where
 *   the other side clearly is an app (`appId`, `appName`, `ownerAppId`, `app.id`), a type or a capability (`ref.type`,
 *   `capabilityId`, `call("…")`), and wherever a text is a type, query, action or event that the app declares. So
 *   `"files.zip"` alone stays free, and a type of such an app alone (`"chat.message"`) does too, because the runner has
 *   an operation of that name.
 * - What `examples.test.ts` of the Skill `code-authoring` reads: its code blocks with a `check` or `fixture` line, and
 *   the rows of its tables for each action. That test holds them against the SDK and demands the rows, so a number here
 *   would only stop correct work. Both use the patterns in `app-neutral-agents/skill-examples.ts`. Everything else in
 *   the Skill counts, but not a comment in such a block or the words in the middle of such a row.
 * - A thing of an app, except the singular of its id with a capital letter in the middle of a sentence, such as "Space".
 *   Not seen are "Space" at the beginning of a sentence, "notebook" in small letters, and "mailbox" or "task".
 * - The name of an app that differs from its id, such as "Files" for `filesv2`, except beside `appName`.
 * - An app that is only named as a value and not decided on, such as `callingAppId: "assistant"` or an argument of an
 *   ordinary function.
 * - Values that need more than this one file: an imported constant counts only when it is written in capitals and
 *   compared with an app, and an address counts only when its text stands together in strings, templates, `+` and
 *   constants of the file. An address without `/app`, such as `/mail`, counts only in an `href`, a `url` or a link.
 * - A text for the model whose variable, function, property or file does not say so (`MODEL_TEXT`), unless it holds the
 *   whole id of a capability, and a text that an operator or a person has stored.
 * - Code for agents outside of `ROOTS` and `NAMED`. Sign-in, accounts, the gateway and outgoing mail are not covered.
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
  "packages/cloud/src/api/search",
  "packages/cloud/src/workflows/ai",
  // Approvals and the rights that Code works with.
  "packages/cloud/src/approvals",
  "packages/cloud/src/services/approvals",
  "packages/cloud/src/services/mandates",
  "packages/cloud/src/ssr/code-page",
  // Core: chats that programs start, Code, and the pages for AI.
  "apps/cloud/services/core/src/code",
  "apps/cloud/services/core/src/pages/admin/ai",
  "apps/cloud/services/core/src/pages/admin/code",
  // The whole Assistant with its built-in Skills.
  "apps/cloud/services/assistant/src",
];
/** Folders of which only some files are code for agents. Their names say so, and a new one is covered by its name. */
const NAMED: Record<string, RegExp> = {
  "packages/cloud/src/api":
    /^(?:action|admin-ai|app-approval|approval|capabilit|code-|legacy-presentation|mcp|resource-|search-|view-forms)/,
  "packages/cloud/src/browser": /^(?:app-a|code-|panel|resource-|search-)/,
  "packages/cloud/src/cli": /^(?:capabilit|resource-)/,
  "packages/cloud/src/contracts": /^(?:ai-|app-approval|approval|assistant-|capabilit|code-|open-questions|panel-|resource-|view-forms)/,
  "packages/cloud/src/server": /^code-/,
  "packages/cloud/src/services": /^(?:app-approval|panel-|resource-)/,
  "packages/cloud/src/shared": /^(?:ai-|capabilit|code-)/,
  "packages/cloud/src/ssr": /^(?:code-|global-search|panel-)/,
  "packages/cloud/src/workflows": /^ai-/,
  "apps/cloud/services/core/src": /^(?:ai-|app-approval|capabilit|geo-capabilit|notifications|retired-chat)/,
  "apps/cloud/services/core/src/api": /^(?:ai-|code-|identity-mandates)/,
  "apps/cloud/services/core/src/pages/admin/settings/_components": /^(?:ai-|Ai|skill-)/,
  "apps/cloud/services/core/src/pages/me": /^(?:Activity|activity|PendingApprovals|connect-setup|mcp-setup)/,
};
/** Built-in Skills. The other Markdown of the Assistant is the help of `cld`, which only names its own commands. */
const SKILLS = "apps/cloud/services/assistant/src/skills";
const SUPPORT =
  /\/fixtures?(?:-[\w-]+)?\.tsx?$|(?:[.-](?:test-)?fixtures?|harness|\.eval|\.generated)(?:-data)?\.tsx?$|\/(?:fixtures|evals)\/|\/test-identity\.ts$/;

/** `core` is the platform itself. */
const CORE = "core";
/** `/pwa` is the frame of the mobile app. The part of an app in it is `/pwa/<id>`. */
const PWA = "pwa";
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

/** What the rule reads from the workspace besides the files it checks. */
export type Workspace = {
  apps: readonly string[];
  /** The whole ids of the types, queries, actions and events that apps with an ordinary word as their id declare. */
  capabilities: readonly string[];
  /** The addresses that Core serves itself, such as `/api/accounts/entities`. */
  coreRoutes: readonly string[];
};

/** Where a text goes to the model: the name of the variable, function, property or file that holds it. */
const MODEL_TEXT = /prompt|instruction|guidance|^system(?:$|_|text|message)|tool_?description/i;
const MODEL_FILE = /(?:prompt|guidance|-tools?|tool-contracts)\.tsx?$/;

export type PlaceKind = "decision" | "address" | "instruction";
export type Place = { line: number; kind: PlaceKind; text: string };

const alternatives = (ids: readonly string[]) => (ids.length ? ids.join("|") : "(?!)");
const title = (id: string) => id[0]!.toUpperCase() + id.slice(1);

/** The patterns for the apps that a file must not name: all of the workspace except `core` and its own. */
const patternsFor = ({ apps, capabilities }: Workspace, own: string | undefined) => {
  const others = apps.filter((app) => app !== CORE && app !== own);
  const clear = others.filter((app) => !ORDINARY_WORDS.has(app));
  const any = alternatives(others);
  // `assistant.chat` is clear, `chat.send` and `files.zip` are not.
  const qualified = alternatives(others.filter((app) => app === "assistant" || !ORDINARY_WORDS.has(app)));
  const declared = capabilities.filter((id) => !own || !id.startsWith(`${own}.`)).map((id) => id.replaceAll(".", "\\."));
  // `chat.message` is also an operation of the runner, `chat.message.post` can only be the action of Chat.
  const operations = declared.filter((id) => id.split(".").length > 2);
  return {
    exact: new RegExp(`^(?:${any})$`, "i"),
    id: new RegExp(`^(?:${any})$`),
    word: new RegExp(`(?<![\\w-])(?:${any})(?![\\w-])`, "i"),
    clear: new RegExp(`^(?:${alternatives([...clear, ...clear.map(title)])})$`),
    // A type, a capability, a scope or a tool name of the app, or the beginning of one.
    qualified: new RegExp(`^(?:(?:${qualified})[.:](?:[a-z*%][\\w.*%:-]*)?|(?:${any})__\\w*)$`),
    // The same for every app, where the other side is a type or a capability.
    typed: new RegExp(`^(?:${any})[.:](?:[a-z*%][\\w.*%:-]*)?$`),
    // The whole id of a query or an action, where something is called.
    called: new RegExp(`^(?:${any})(?:\\.[a-z][\\w-]*){2,}$`),
    // A whole type or capability that can be nothing else.
    fixed: new RegExp(`^(?:(?:${alternatives(clear)})(?:\\.[a-z][\\w-]*)+|${alternatives(operations)})$`),
    declared: new RegExp(`^(?:${alternatives(declared)})$`),
    typedPattern: new RegExp(`\\^\\(?(?:\\?:)?(?:[\\w-]+\\|)*(?:${any})\\)?\\\\.`),
    pattern: new RegExp(`(?<![\\w/-])(?:${qualified})(?:\\\\\\.|:|__)|\\^\\(?(?:\\?:)?(?:[\\w-]+\\|)*(?:${alternatives(clear)})[|)$]`),
    address: new RegExp(
      `/(?:app|api|admin|public|pwa|_internal)/(?:${any})(?![\\w.-])|/open/(?:${any})\\.[a-z]|//(?:cloud-)?app-(?:${any})(?![\\w.-])`,
      "g",
    ),
    // `/mail/inbox`, the form without `/app`.
    bareAddress: new RegExp(`^/(?:${alternatives(others.filter((app) => app !== PWA))})(?![\\w.-])`, "g"),
    sql: new RegExp(
      `app_id\\s*(?:=|<>|!=|(?:NOT\\s+)?IN\\s*\\()\\s*'(?:${any})'|'(?:${qualified})\\.[a-z%][\\w.%]*'|(?:type|capability(?:_id)?)\\s*(?:=|<>|!=|(?:NOT\\s+)?(?:LIKE|IN\\s*\\())\\s*'(?:${any})\\.[a-z%][\\w.%]*'`,
      "gi",
    ),
    // The whole id of a capability inside a sentence.
    capability: new RegExp(
      `(?<![\\w./@~:-])(?:(?:${alternatives(clear)})(?:\\.[a-z][\\w-]*){2,}|(?:${alternatives(operations)})(?!\\.?[\\w-]))`,
      "g",
    ),
    // `Space`, one thing of the app `spaces`: a capital letter in the middle of a sentence, where only a name has one.
    thing: new RegExp(
      `(?<=[\\w,;)"'\`–](?:[ \\t]+|\\n[ \\t]*)\\(?)(?:${alternatives(clear.filter((app) => app.endsWith("s")).map((app) => title(app.slice(0, -1))))})(?![\\w-])`,
      "g",
    ),
    prose: new RegExp(
      [
        // The SDK for Code writes `_chat`, because `chat` is a word of its own there.
        `(?<![\\w./@~-])(?:_?(?:${qualified})|_(?:${any}))\\.(?!md\\b|ts\\b)[a-z]\\w*`,
        `(?<![\\w./@~-])(?:${alternatives(declared)})(?!\\.?[\\w-])`,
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

/** `call("mail.message.list")`, `runCapability(…)`, `cloud.capabilities.run(…)` */
const CAPABILITY_CALL = /(?:^|\.)(?:call|invoke|\w*Capability)$|capabilities\.\w+$/;
/** A name that stands for a type or a capability, whichever app declares it. */
const TYPE_NAME = /^(?:type|capability|capabilityId)$|(?:Type|Capability|CapabilityId)$|_(?:type|capability|capability_id)$/;
/** A name that stands for an address. */
const ADDRESS_NAME = /(?:href|url|link|address|location|redirect)$/i;

/** What the other side of a comparison is: surely the id or name of an app, perhaps one, or a type or capability. */
type Beside = "app" | "maybe" | "type" | undefined;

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

/** The addresses of apps in a text, without those that Core serves itself although they begin like the address of an app. */
const addressesIn = (text: string, pattern: RegExp, coreRoutes: readonly string[]) =>
  [...text.matchAll(pattern)].filter(({ 0: address, index }) => {
    const rest = text.slice(index);
    return !coreRoutes.some((route) => route.startsWith(address) && rest.startsWith(route) && !/^[\w\0.-]/.test(rest.slice(route.length)));
  });

/** Every place in one source file that names an app the file must not know. */
export const appPlaces = (
  fileName: string,
  source: string,
  workspace: Workspace,
  own?: string,
): { places: Place[]; findings: Finding[] } => {
  const { sourceFile, findings } = parseSource(fileName, source);
  const patterns: Patterns = patternsFor(workspace, own);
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
  const nameIsApp = (name: string): Beside =>
    /(?:^|[a-z_])app(?:lication)?_?(?:id|name)$/i.test(name)
      ? "app"
      : /^app(?:lication)?$|[a-z]App$/.test(name)
        ? "maybe"
        : TYPE_NAME.test(name)
          ? "type"
          : undefined;
  const isApp = (node: ts.Node, depth = 0): Beside => {
    const inner = unwrap(node);
    if (depth > 5) return undefined;
    if (ts.isIdentifier(inner)) {
      const direct = nameIsApp(renamed.get(inner.text) ?? inner.text);
      const value = constants.get(inner.text);
      return direct ?? (value && !ts.isFunctionLike(value) ? isApp(value, depth + 1) : undefined);
    }
    if (ts.isPropertyAccessExpression(inner)) {
      if (["id", "name"].includes(inner.name.text)) {
        const owner = isApp(inner.expression, depth + 1);
        if (owner) return owner === "type" ? "type" : "app";
      }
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
  const isFixedApp = (node: ts.Node, beside: Beside): boolean => {
    const inner = resolved(node);
    const text = textOf(inner);
    if (text !== undefined) {
      if (patterns.clear.test(text) || patterns.qualified.test(text)) return true;
      if (beside === undefined || !text || text.includes("\0")) return false;
      if (beside === "type") return patterns.typed.test(text);
      return beside === "app" ? isOtherApp(text) : patterns.exact.test(text);
    }
    const matches = (pattern: string) => patterns.pattern.test(pattern) || (beside === "type" && patterns.typedPattern.test(pattern));
    if (ts.isNewExpression(inner) && inner.expression.getText(sourceFile) === "RegExp" && inner.arguments?.[0])
      return matches(textOf(inner.arguments[0]) ?? "");
    // A pattern for the shape of an id names nobody.
    if (ts.isRegularExpressionLiteral(inner)) return (beside === "app" && patterns.word.test(inner.text)) || matches(inner.text);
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
  const listNamesApp = (entries: readonly (string | undefined)[], beside: Beside): boolean => {
    const texts = entries.filter((entry) => entry !== undefined);
    if (texts.some((text) => patterns.qualified.test(text))) return true;
    if (beside === "app") return texts.some(isOtherApp);
    if (beside === "maybe") return texts.some((text) => patterns.exact.test(text));
    if (beside === "type") return texts.some((text) => patterns.typed.test(text));
    if (texts.filter((text) => patterns.declared.test(text)).length > 1) return true;
    // Without an app beside it, one word such as `mail` proves nothing, but two apps are a list of apps.
    return texts.filter((text) => patterns.id.test(text)).length > 1 && texts.some((text) => patterns.clear.test(text));
  };
  const seenLists = new Set<ts.Node>();
  const isFixedList = (node: ts.Node, beside: Beside): boolean => {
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

  /** `settings.get("mail.password_reset")` reads a setting of the installation, and no capability has that name. */
  const isSetting = (node: ts.Node): boolean =>
    ts.isCallExpression(node.parent) &&
    ts.isPropertyAccessExpression(node.parent.expression) &&
    /(?:^|\.)settings$/i.test(node.parent.expression.expression.getText(sourceFile));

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
      if (first && CAPABILITY_CALL.test(callee.getText(sourceFile)) && patterns.called.test(textOf(first) ?? "")) report("decision", node);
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
    if (ts.isStringLiteralLike(node) && patterns.fixed.test(node.text) && !isSetting(node)) report("decision", node);
    // `{ appId: "mail", capabilityId: … }` calls one app, and `targetAppId: "mail"` sends to one.
    if (ts.isPropertyAssignment(node) && ts.isObjectLiteralExpression(node.parent)) {
      const name = keyText(node.name);
      const calls = node.parent.properties.some((property) => property.name && keyText(property.name) === "capabilityId");
      if (name && TYPE_NAME.test(name) && patterns.typed.test(textOf(node.initializer) ?? "")) report("decision", node);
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

  /** `href: "/mail"`, `const url = "/mail/inbox"`, `href="/mail"`, `location.assign("/mail")` */
  const isAddress = (node: ts.Node): boolean => {
    const { parent } = node;
    if (ts.isPropertyAssignment(parent)) return ADDRESS_NAME.test(keyText(parent.name) ?? "");
    if (ts.isVariableDeclaration(parent) || ts.isJsxAttribute(parent)) return ADDRESS_NAME.test(parent.name.getText(sourceFile));
    if (ts.isBinaryExpression(parent))
      return parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
        ? ADDRESS_NAME.test(parent.left.getText(sourceFile))
        : isAddress(parent);
    if (ts.isCallExpression(parent))
      return /(?:^|\.)(?:fetch|assign|redirect|navigate\w*|open)$/.test(parent.expression.getText(sourceFile));
    return (
      (ts.isJsxExpression(parent) ||
        ts.isConditionalExpression(parent) ||
        ts.isParenthesizedExpression(parent) ||
        ts.isArrowFunction(parent)) &&
      isAddress(parent)
    );
  };

  const texts = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isTypeNode(node)) return;
    if ((ts.isArrayLiteralExpression(node) || ts.isObjectLiteralExpression(node)) && !seenLists.has(node)) {
      const inUse = node.parent && ts.isNewExpression(node.parent) && seenLists.has(node.parent);
      if (!inUse && listNamesApp(entriesOf(node)?.entries ?? [], undefined)) {
        // One place for each entry of an object, so that a list which grows is seen.
        if (ts.isObjectLiteralExpression(node)) {
          for (const property of node.properties) {
            const key = property.name && keyText(property.name);
            // Beside the id of another app `chat.cloud-chat` is one too.
            if (key && (listNamesApp([key], "maybe") || listNamesApp([key], "type"))) report("decision", property.name);
          }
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
        const each = (kind: PlaceKind, matches: Iterable<RegExpMatchArray>, inside = text) => {
          for (const match of matches) report(kind, node, match[0], inside.slice(0, match.index).split("\n").length - 1);
        };
        each("address", addressesIn(text, patterns.address, workspace.coreRoutes));
        if (isAddress(node)) each("address", addressesIn(text, patterns.bareAddress, workspace.coreRoutes));
        if (tagged) each("decision", text.matchAll(patterns.sql));
        else if (/\s/.test(text) && !ts.isJsxText(node)) {
          // A constant inside the text is read where it is written.
          const own = textOf(node, unwrap) ?? text;
          // Only a model is told to use `mail.message.list`, whatever holds the text.
          const forModel = isModelText(node);
          each("instruction", own.matchAll(forModel ? patterns.prose : patterns.capability), own);
          if (forModel) each("instruction", own.matchAll(patterns.thing), own);
        }
      }
    }
    // An address that only comes together in `join()` or `concat()`.
    if (ts.isCallExpression(node)) {
      const [joined] = addressesIn(textOf(node) ?? "", patterns.address, workspace.coreRoutes);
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

/** A text without a part that a test reads. Its lines stay, so that every other line keeps its number. */
const without = (text: string, part: string, index: number) =>
  text.slice(0, index) + part.replace(/[^\n]/g, " ") + text.slice(index + part.length);

/** Every line of a built-in Skill that names an app or one of its capabilities. `file` is its path below the Skills. */
export const skillPlaces = (source: string, workspace: Workspace, own?: string, file = ""): Place[] => {
  const { prose, thing, address } = patternsFor(workspace, own);
  const [, skill, name = ""] = /^([^/]+)\/(.+)$/.exec(file) ?? [];
  let text = source;
  if (skill === TESTED_SKILL && (name === "SKILL.md" || EXAMPLE_FOLDERS.some((folder) => dirname(name) === folder)))
    for (const { whole, index, tested } of exampleBlocks(source)) if (tested) text = without(text, whole, index);
  if (skill === TESTED_SKILL && name === ACTION_TABLES)
    for (const row of text.matchAll(ACTION_ROW)) text = without(text, row[0], row.index);
  // The line before says whether a word at the beginning of a line stands in the middle of a sentence.
  const things = new Map([...text.matchAll(thing)].map((match) => [text.slice(0, match.index).split("\n").length, match[0]]));
  return text.split("\n").flatMap((line, index): Place[] => {
    const match = addressesIn(line, address, workspace.coreRoutes)[0]?.[0] ?? line.match(prose)?.[0] ?? things.get(index + 1);
    return match ? [{ line: index + 1, kind: "instruction", text: match }] : [];
  });
};

/**
 * The ids that apps with an ordinary word as their id declare. For every other app the form of an id is proof enough.
 * They are imported as in `capability-targets`, so a new type or action is covered as soon as its app declares it.
 */
const ordinaryCapabilities = async (workspaceRoot: string, apps: readonly string[]): Promise<string[]> => {
  const ids: string[] = [];
  for (const app of apps.filter((id) => ORDINARY_WORDS.has(id))) {
    const declaration = declarationOf(join(workspaceRoot, packageDir(app), "src"));
    if (!declaration) continue;
    if (declaration instanceof Error) throw declaration;
    const loaded: Record<string, CapabilityDefinitions | undefined> = await import(declaration.file);
    const definitions = loaded[declaration.exportName];
    if (!definitions) throw new Error(`${declaration.exportName} is not exported`);
    const { types, queries, actions, events } = compileCapabilities(app, definitions).manifest;
    ids.push(...[...types, ...queries, ...actions, ...(events ?? [])].map(({ localId }) => `${app}.${localId}`));
  }
  return ids;
};

/** The list `routes` in the configuration of Core. */
const coreRoutesIn = (workspaceRoot: string): string[] => {
  const file = join(workspaceRoot, packageDir(CORE), "src/config.ts");
  if (!existsSync(file)) return [];
  const routes: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAssignment(node) && node.name.getText() === "routes" && ts.isArrayLiteralExpression(node.initializer))
      routes.push(...node.initializer.elements.filter(ts.isStringLiteralLike).map((element) => element.text));
    ts.forEachChild(node, visit);
  };
  visit(parseSource(file, readFileSync(file, "utf8")).sourceFile);
  return routes;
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
    const workspace: Workspace = {
      apps,
      capabilities: await ordinaryCapabilities(workspaceRoot, apps),
      coreRoutes: coreRoutesIn(workspaceRoot),
    };
    const found = new Map<string, Place[]>();
    for (const file of [...new Set(files)].sort()) {
      const path = relative(workspaceRoot, file);
      if (isTestFile(file) || SUPPORT.test(path)) continue;
      const source = readFileSync(file, "utf8");
      const own = /^apps\/cloud\/services\/([^/]+)\//.exec(path)?.[1];
      if (file.endsWith(".md")) {
        const places = skillPlaces(source, workspace, own, relative(join(workspaceRoot, SKILLS), file));
        if (places.length) found.set(path, places);
        continue;
      }
      const { places, findings: unparsed } = appPlaces(file, source, workspace, own);
      findings.push(...unparsed);
      if (places.length) found.set(path, places);
    }
    return [...findings, ...comparePlaces(found, PLACES, workspaceRoot)];
  },
};
