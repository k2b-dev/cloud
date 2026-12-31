/**
 * Who may use a chat is decided by one rule in `packages/cloud/src/ai/agents/chat-access.ts` (#7320). `chatAccess()` and
 * `chatAccessSql()` ask it for the caller of a request, and `storedPersonChatAccessSql()` for a stored person.
 * `chatCountsForPersonSql()` beside it names the person for whom a chat counts in usage and reports. Today many places
 * connect a chat with a person themselves: they hold the stored owner of `ai.conversations` against somebody. This rule
 * counts these places, so that the number only goes down until all of them ask the one rule. It reads `packages/cloud` and
 * every app under `apps/`.
 *
 * What counts, once per place:
 * - SQL (tagged templates and strings) that reads or compares `created_by_user_id` or `created_by_service_account_id` of
 *   `ai.conversations`: by the bare column, through an alias, a joined table, a CTE or a subquery, and in a fragment that is
 *   written apart from its `FROM`;
 * - a call of `conversationOwnerFilter()`, which writes that comparison;
 * - a call that hands the owner of a chat to a function that reads chats. These functions are read from
 *   `packages/cloud/src/ai`: the methods of `AiConversationService` and every exported function or object method there
 *   with a parameter `ownerUserId`, on its own or in an object. An `ownerUserId` next to a `conversationId` or `chatId`, or in
 *   a call named after a conversation, counts under every function name. It does not matter how the function is reached:
 *   `(deps.store ?? aiConversations).listConversations(…)` is the same as `aiConversations.listConversations(…)`;
 * - reading `createdByUserId` or `createdByServiceAccountId` of a chat, found by its name (`chat`, `conversation`), by the
 *   type `AiConversation`, or by the call it comes from.
 *
 * What does not count: the same columns of another table; migrations, index definitions, tests and their fixtures; the
 * author of a message, a usage entry or an approval; writing the owner of a new chat (the columns of an `INSERT`, a `SET`,
 * `createConversation()`, `createPlaceConversation()`); type declarations; and the row of a statement after it was read,
 * because the statement counts already.
 *
 * Gaps the rule does not see:
 * - `SELECT *` or `alias.*`, and a table or column name that code puts together (`${"ai." + table}`);
 * - a property that is read with brackets (`chat["createdByUserId"]`), also when it is a function that is called;
 * - a function that gets another name before its call (`const list = aiConversations.listConversations`), or that is handed
 *   on without a call. One that is taken out of its object counts (`const { listConversations: list } = aiConversations`);
 * - a fragment whose alias is bound in another file, unless the alias is `chat` or `conversation`;
 * - a function that takes the owner under another name (`userId`), and an object that holds an `ownerUserId` whose
 *   type stands in another file. The statement in such a function counts where it is written;
 * - the owner of a chat under a name that says nothing (`checked.createdByUserId`), and what a trigger reads of it;
 * - an owner that a chat's messages or turns repeat, such as the person in `run_config`.
 *
 * Known places stay in two baselines, `platform` (`packages/cloud`) and `apps` (Core, Assistant and all others). Their
 * first entry is the total, then `<file> | <count>`. The numbers only go down.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "@typescript/typescript6";
import { listFiles, parseSource, sourceFilePattern } from "./files";
import type { Finding, Rule } from "./rule";

const BASELINE = "scripts/checks/chat-owner-questions.baseline";
const LISTS = { platform: "packages/cloud/", apps: "apps/" } as const;
type List = keyof typeof LISTS;
const MESSAGE =
  "connects a chat with a person itself (#7320): ask chatAccess(), chatAccessSql(), storedPersonChatAccessSql() or chatCountsForPersonSql() in packages/cloud/src/ai/agents/chat-access.ts";

const TABLE = "ai.conversations";
const COLUMN = /\bcreated_by_(?:user|service_account)_id\b/g;
const PROPERTIES = new Set(["createdByUserId", "createdByServiceAccountId"]);
const OWNER_KEYS = ["ownerUserId", "owner"];
const FILTER = "conversationOwnerFilter";
/** They give a new chat its owner and ask nothing about a stored one. */
const CREATES = new Set(["createConversation", "createPlaceConversation"]);
const SERVICE = "AiConversationService";
const CHAT_NAME = /(?:^|[a-z_])(?:chat|conversation)$/i;

const skippedFile =
  /(?:\.(?:test|spec)|\.(?:test-fixture|browser-fixture|browser-harness|fixture|harness))\.tsx?$|(?:^|\/)(?:test|tests|__tests__|_fixtures|migrate|migrations)\/|(?:^|[/-])migrat(?:e|ion|ions)\.ts$|\.d\.ts$/;
/** A file without one of these words, and without a function that takes the owner of a chat, cannot hold a finding. */
const candidate = /created_by_(?:user|service_account)_id|createdBy(?:UserId|ServiceAccountId)|conversationOwnerFilter|ownerUserId/;

// ---- SQL ----

/** Spaces for everything but line breaks, so that offsets and lines stay. */
const blank = (text: string) => text.replace(/[^\n]/g, " ");
type Scope = { from: number; to: number; own: string; parent: Scope | null };

/** The text and each pair of brackets in it, every one with the brackets inside it blanked out (`own`). */
const scopesOf = (text: string): Scope[] => {
  const root: Scope = { from: 0, to: text.length, own: "", parent: null };
  const scopes = [root];
  let open = root;
  for (let index = 0; index < text.length; index++) {
    if (text[index] === "(") {
      open = { from: index + 1, to: text.length, own: "", parent: open };
      scopes.push(open);
    } else if (text[index] === ")" && open.parent) {
      open.to = index;
      open = open.parent;
    }
  }
  for (const scope of scopes) {
    let own = text.slice(scope.from, scope.to);
    for (const inner of scopes)
      if (inner.parent === scope)
        own = own.slice(0, inner.from - scope.from) + blank(text.slice(inner.from, inner.to)) + own.slice(inner.to - scope.from);
    scope.own = own;
  }
  return scopes;
};

const NO_ALIAS =
  "where|set|on|join|left|right|inner|outer|full|cross|natural|for|order|group|having|limit|offset|as|values|using|union|except|intersect|and|or|returning|select|default|when|do|not|window|fetch|lateral|tablesample|with";
const BINDING = new RegExp(
  String.raw`\b(from|join|update|into|using)\s+(?:only\s+)?(?:lateral\s+)?(?:([a-z_]\w*(?:\.[a-z_]\w*)?)|\(\s*\))(?:\s+(?:as\s+)?(?!(?:${NO_ALIAS})\b)([a-z_]\w*))?`,
  "g",
);
/** Further tables after a comma. Without a schema or brackets this could also be a column, so those are left out. */
const COMMA = new RegExp(
  String.raw`,\s*(?:lateral\s+)?(?:([a-z_]\w*\.[a-z_]\w*)|\(\s*\))\s+(?:as\s+)?(?!(?:${NO_ALIAS})\b)([a-z_]\w*)`,
  "g",
);
type Binding = { name: string; chat: boolean; into: boolean };

type Statement = { text: string; scopes: Scope[]; bindings: Map<Scope, Binding[]> };

/** The tables that every bracket level names, and whether each of them is `ai.conversations` or made from its owner. */
const readStatement = (text: string): Statement => {
  const scopes = scopesOf(text);
  const bindings = new Map<Scope, Binding[]>();
  const ctes = new Map<string, Scope>();
  for (const match of text.matchAll(/\b([a-z_]\w*)\s*(?:\([^()]*\)\s*)?\bas\s+(?:not\s+)?(?:materialized\s*)?\(/g)) {
    const body = scopes.find((scope) => scope.from === match.index + match[0].length);
    if (body) ctes.set(match[1]!, body);
  }
  const within = (outer: Scope) => scopes.filter((scope) => scope.from >= outer.from && scope.to <= outer.to);
  /** The query passes on the owner of the chats that it reads. */
  const passesOwner = (body: Scope, seen: ReadonlySet<Scope>): boolean => {
    if (seen.has(body)) return false;
    const inside = text.slice(body.from, body.to);
    if (!inside.match(COLUMN) && !/(?:select|,)\s*(?:distinct\s+)?(?:[a-z_]\w*\.)?\*/.test(inside)) return false;
    return within(body).some((scope) => bindingsOf(scope, new Set([...seen, body])).some((binding) => binding.chat && !binding.into));
  };
  const bindingsOf = (scope: Scope, seen: ReadonlySet<Scope> = new Set()): Binding[] => {
    const known = bindings.get(scope);
    if (known) return known;
    const found: Binding[] = [];
    const add = (match: RegExpMatchArray, table: string | undefined, alias: string | undefined, into: boolean) => {
      const at = (match.index ?? 0) + match[0].indexOf("(") + 1;
      const body = table ? ctes.get(table) : scopes.find((inner) => inner.parent === scope && inner.from === scope.from + at);
      const chat = table === TABLE || (body !== undefined && passesOwner(body, seen));
      found.push({ name: alias ?? table?.split(".").at(-1) ?? "", chat, into });
    };
    for (const match of scope.own.matchAll(BINDING)) add(match, match[2], match[3], match[1] === "into");
    // a list of columns has commas, too, so only behind a FROM
    const from = scope.own.search(/\b(?:from|using)\b/);
    if (from >= 0) for (const match of scope.own.matchAll(COMMA)) if (match.index > from) add(match, match[1], match[2], false);
    if (seen.size === 0) bindings.set(scope, found);
    return found;
  };
  for (const scope of scopes) bindingsOf(scope);
  return { text, scopes, bindings };
};

/** What a statement says about one use of the column. `null`: it does not name the table that the column belongs to. */
const askOwn = (statement: Statement, offset: number): { counts: boolean | null; qualifier: string | null } => {
  const { text, scopes, bindings } = statement;
  const qualifier = /(?:^|[^\w.])((?:[a-z_]\w*\.)+)$/.exec(text.slice(0, offset))?.[1]?.slice(0, -1) ?? null;
  // the innermost bracket: later ones start further right
  let scope: Scope | null = scopes.findLast((each) => each.from <= offset && offset <= each.to) ?? null;
  if (scope) {
    const before = scope.own.slice(0, offset - scope.from);
    const outside = scope.parent ? scope.parent.own.slice(0, scope.from - scope.parent.from) : "";
    if (/\binsert\s+into\s+[\w.]+(?:\s+as\s+\w+)?\s*\($/.test(outside)) return { counts: false, qualifier };
    const last = [...before.matchAll(/\b(?:set|where|from|returning|select|on|when|using)\b/g)].at(-1)?.[0];
    if (last === "set" && /(?:\bset|,)\s*$/.test(before) && /^\w+\s*=/.test(text.slice(offset))) return { counts: false, qualifier };
  }
  if (qualifier?.includes(".")) return { counts: qualifier === TABLE, qualifier };
  for (; scope; scope = scope.parent) {
    const here = bindings.get(scope) ?? [];
    if (qualifier) {
      const bound = here.filter((binding) => binding.name === qualifier);
      if (bound.length) return { counts: bound.some((binding) => binding.chat), qualifier };
      continue;
    }
    const read = here.filter((binding) => !binding.into);
    const tables = read.length ? read : here;
    if (tables.length) return { counts: tables.some((binding) => binding.chat), qualifier };
  }
  return { counts: null, qualifier };
};

// ---- Code ----

/** Functions that read chats and take their owner: as a property of an argument, or at a position. */
export type OwnerFunctions = {
  /** Methods of the service, known by their own name, because stores are passed around under many names. */
  methods: Set<string>;
  /** Exported functions, and methods of exported objects as `object.method`, with the position of a bare owner. */
  functions: Map<string, number | null>;
  /** One of these names in a source. */
  anywhere: RegExp;
};

const nameOf = (node: ts.PropertyName | ts.BindingName | undefined): string | undefined =>
  node && (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) ? node.text : undefined;
const isExported = (node: ts.Statement): boolean =>
  ts.canHaveModifiers(node) && (ts.getModifiers(node)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) ?? false);

/** The functions of the platform that take the owner of a chat, read from its sources. */
export const collectOwnerFunctions = (root: string): OwnerFunctions => {
  const methods = new Set<string>();
  const functions = new Map<string, number | null>();
  const namesOwner = /\bownerUserId\b|\bAiConversationOwnerInput\b/;
  const learn = (name: string, parameters: readonly ts.ParameterDeclaration[], sourceFile: ts.SourceFile) => {
    for (const [index, parameter] of parameters.entries()) {
      if (nameOf(parameter.name) === "ownerUserId") return void functions.set(name, index);
      if (namesOwner.test(parameter.getText(sourceFile))) return void functions.set(name, null);
    }
  };
  const folder = join(root, "packages/cloud/src/ai");
  for (const path of listFiles(folder, sourceFilePattern)) {
    const file = relative(root, path);
    // the owner of an agent is somebody else, and the filter counts by itself
    if (skippedFile.test(file) || file.startsWith("packages/cloud/src/ai/agents/") || file.endsWith("/conversation-owner.ts")) continue;
    const source = readFileSync(path, "utf8");
    if (!namesOwner.test(source)) continue;
    const { sourceFile } = parseSource(file, source);
    for (const statement of sourceFile.statements) {
      if (ts.isTypeAliasDeclaration(statement) && statement.name.text === SERVICE && ts.isTypeLiteralNode(statement.type)) {
        for (const member of statement.type.members)
          if (ts.isMethodSignature(member) && namesOwner.test(member.parameters.map((parameter) => parameter.getText(sourceFile)).join())) {
            const name = nameOf(member.name);
            if (name && !CREATES.has(name)) methods.add(name);
          }
        continue;
      }
      if (!isExported(statement)) continue;
      if (ts.isFunctionDeclaration(statement) && statement.name) learn(statement.name.text, statement.parameters, sourceFile);
      if (!ts.isVariableStatement(statement)) continue;
      for (const declaration of statement.declarationList.declarations) {
        const name = nameOf(declaration.name);
        const value = declaration.initializer;
        if (!name || !value) continue;
        if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) learn(name, value.parameters, sourceFile);
        if (ts.isObjectLiteralExpression(value))
          for (const property of value.properties) {
            const method = nameOf(property.name);
            const body = ts.isPropertyAssignment(property) ? property.initializer : property;
            if (method && (ts.isArrowFunction(body) || ts.isFunctionExpression(body) || ts.isMethodDeclaration(body)))
              learn(`${name}.${method}`, body.parameters, sourceFile);
          }
      }
    }
  }
  const names = [...methods, ...[...functions.keys()].map((key) => key.split(".")[0]!)];
  return { methods, functions, anywhere: names.length ? new RegExp(`\\b(?:${[...new Set(names)].join("|")})\\b`) : /(?!)/ };
};

/** The findings of one file. */
export const checkChatOwnerSource = (file: string, source: string, known: OwnerFunctions): Finding[] => {
  if (skippedFile.test(file) || !(candidate.test(source) || known.anywhere.test(source))) return [];
  const { sourceFile, findings } = parseSource(file, source);
  const report = (offset: number) =>
    findings.push({ file, line: sourceFile.getLineAndCharacterOfPosition(offset).line + 1, message: MESSAGE });

  // a file-local checker finds what a name stands for in its scope, without loading anything else
  let program: ts.TypeChecker | undefined;
  const checker = () =>
    (program ??= ts
      .createProgram(
        [file],
        { noLib: true, noResolve: true },
        {
          getSourceFile: (name) => (name === file ? sourceFile : undefined),
          getDefaultLibFileName: () => "",
          writeFile: () => {},
          getCurrentDirectory: () => "",
          getDirectories: () => [],
          fileExists: (name) => name === file,
          readFile: (name) => (name === file ? source : undefined),
          getCanonicalFileName: (name) => name,
          useCaseSensitiveFileNames: () => true,
          getNewLine: () => "\n",
        },
      )
      .getTypeChecker());

  const imported = new Map<string, string>();
  const statements: { node: ts.Node; statement: Statement; line: (offset: number) => number }[] = [];

  /** The SQL of a string or template: lower case, without comments and quotes, and with a space for all that code puts in. */
  const addSql = (node: ts.StringLiteralLike | ts.TemplateExpression) => {
    const parts = ts.isTemplateExpression(node) ? [node.head, ...node.templateSpans.map((span) => span.literal)] : [node];
    const starts: { at: number; source: number }[] = [];
    let text = "";
    for (const [index, part] of parts.entries()) {
      if (index > 0) text += " ";
      const from = part.getStart(sourceFile) + 1;
      const cut = part.kind === ts.SyntaxKind.TemplateHead || part.kind === ts.SyntaxKind.TemplateMiddle ? 2 : 1;
      starts.push({ at: text.length, source: from });
      text += sourceFile.text.slice(from, part.end - cut);
    }
    // same length, so that every offset still finds its line
    const cleaned = text
      .replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, blank)
      .replace(/"([a-z_]\w*)"(\.)"([a-z_]\w*)"/gi, (_, schema, dot, name) => `${schema}${dot}${name}    `)
      .replace(/"([a-z_]\w*)"/gi, "$1  ")
      .replace(/([a-z_]\w*) {2}\./gi, "  $1.")
      .toLowerCase();
    if (!cleaned.match(COLUMN) && !cleaned.includes(TABLE)) return;
    const line = (offset: number) => {
      const start = starts.findLast((each) => each.at <= offset)!;
      return start.source + offset - start.at;
    };
    statements.push({ node, statement: readStatement(cleaned), line });
  };

  const unwrap = (node: ts.Expression): ts.Expression => {
    let inner = node;
    while (
      ts.isParenthesizedExpression(inner) ||
      ts.isNonNullExpression(inner) ||
      ts.isAsExpression(inner) ||
      ts.isSatisfiesExpression(inner) ||
      ts.isAwaitExpression(inner)
    )
      inner = inner.expression;
    return inner;
  };
  /** Every value that an expression can have, through brackets, `??`, `||`, `&&` and `? :`. */
  const valuesOf = (expression: ts.Expression): ts.Expression[] => {
    const node = unwrap(expression);
    if (ts.isConditionalExpression(node)) return [...valuesOf(node.whenTrue), ...valuesOf(node.whenFalse)];
    if (!ts.isBinaryExpression(node)) return [node];
    const operator = node.operatorToken.kind;
    if (operator === ts.SyntaxKind.QuestionQuestionToken || operator === ts.SyntaxKind.BarBarToken)
      return [...valuesOf(node.left), ...valuesOf(node.right)];
    return operator === ts.SyntaxKind.AmpersandAmpersandToken ? valuesOf(node.right) : [node];
  };
  const declarationOf = (node: ts.Expression) =>
    ts.isIdentifier(node) ? checker().getSymbolAtLocation(node)?.valueDeclaration : undefined;
  const lastName = (node: ts.Expression): string | undefined =>
    ts.isIdentifier(node) ? node.text : ts.isPropertyAccessExpression(node) ? node.name.text : undefined;

  /** Whether this value is a chat: by its name, its declared type, or where it comes from. */
  const isChat = (expression: ts.Expression): boolean =>
    valuesOf(expression).some((node) => {
      if (CHAT_NAME.test(lastName(node) ?? "")) return true;
      if (ts.isCallExpression(node)) return targetsOf(node.expression).some(({ name }) => known.methods.has(name));
      const declaration = declarationOf(node);
      if (!declaration || !(ts.isVariableDeclaration(declaration) || ts.isParameter(declaration))) return false;
      if (declaration.type) return /\bAiConversation\b/.test(declaration.type.getText(sourceFile));
      return Boolean(
        declaration.initializer && valuesOf(declaration.initializer).some((value) => ts.isCallExpression(value) && isChat(value)),
      );
    });

  /** What a call can reach: the name of the function, and the names of the object it is taken from. `null`: from none. */
  type Target = { name: string; objects: string[] | null };
  const namesOf = (expression: ts.Expression): string[] =>
    valuesOf(expression).flatMap((node) => {
      const name = lastName(node);
      return name ? [ts.isIdentifier(node) ? (imported.get(name) ?? name) : name] : [];
    });
  const targetsOf = (callee: ts.Expression): Target[] =>
    valuesOf(callee).flatMap((node): Target[] => {
      if (ts.isPropertyAccessExpression(node)) return [{ name: node.name.text, objects: namesOf(node.expression) }];
      if (!ts.isIdentifier(node)) return [];
      const declaration = declarationOf(node);
      const taken = declaration && ts.isBindingElement(declaration) && nameOf(declaration.propertyName ?? declaration.name);
      if (!taken) return [{ name: imported.get(node.text) ?? node.text, objects: null }];
      const holder = declaration.parent.parent;
      return [{ name: taken, objects: ts.isVariableDeclaration(holder) && holder.initializer ? namesOf(holder.initializer) : [] }];
    });

  /** The keys of an argument, also those of an object that this file spreads into it or passes by name. */
  const keysOf = (expression: ts.Expression): Set<string> => {
    const keys = new Set<string>();
    for (const node of valuesOf(expression))
      if (ts.isObjectLiteralExpression(node)) {
        for (const property of node.properties) {
          if (ts.isSpreadAssignment(property)) for (const key of keysOf(property.expression)) keys.add(key);
          const name = nameOf(property.name);
          if (name) keys.add(name);
        }
      } else if (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) {
        const type = checker().getTypeAtLocation(node);
        for (const key of [...OWNER_KEYS, "conversationId", "chatId"])
          if ((type.isUnion() ? type.types : [type]).some((member) => member.getProperty(key))) keys.add(key);
      }
    return keys;
  };

  const handsOwner = (node: ts.CallExpression, { name, objects }: Target): boolean => {
    if (CREATES.has(name) || name.startsWith("conversationOwner")) return false;
    // Stores and functions are passed around under many names, so their own name is enough. A method of another object is
    // known only together with that object.
    const positions = [name, ...(objects ?? []).map((object) => `${object}.${name}`)].map((key) => known.functions.get(key));
    if (positions.some((position) => typeof position === "number" && node.arguments.length > position)) return true;
    const takesOwner = (objects !== null && known.methods.has(name)) || positions.includes(null);
    return node.arguments.some((argument) => {
      if (takesOwner) {
        const keys = keysOf(argument);
        return OWNER_KEYS.some((each) => keys.has(each));
      }
      // Under another name it has to be written out, because a whole value that is passed on may carry an owner for another
      // reason. `z.object({ ownerUserId: … })` and its like describe a shape.
      if (objects?.includes("z")) return false;
      return valuesOf(argument).some((written) => {
        if (!ts.isObjectLiteralExpression(written)) return false;
        if (!written.properties.some((property) => nameOf(property.name) === "ownerUserId")) return false;
        const keys = keysOf(written);
        return keys.has("conversationId") || keys.has("chatId") || /conversation/i.test(name);
      });
    });
  };

  const visit = (node: ts.Node): void => {
    if (ts.isTypeNode(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (ts.isImportDeclaration(node)) {
      const names = node.importClause?.namedBindings;
      if (names && ts.isNamedImports(names))
        for (const element of names.elements) if (element.propertyName) imported.set(element.name.text, element.propertyName.text);
      return;
    }
    if (ts.isTemplateExpression(node)) addSql(node);
    else if (ts.isStringLiteralLike(node)) {
      const parent = node.parent;
      const definesIndex = ts.isPropertyAssignment(parent) && nameOf(parent.name) === "definition";
      // a bare name is SQL only where code hands it to SQL, not as a key or a word in a list
      const isName = /^\w+$/.test(node.text);
      let user: ts.Node = parent;
      while (ts.isConditionalExpression(user) || ts.isParenthesizedExpression(user)) user = user.parent;
      const inserted = ts.isCallExpression(user) && /(?:^|\.)unsafe$/.test(user.expression.getText(sourceFile));
      if (!definesIndex && (!isName || inserted)) addSql(node);
    }
    if (ts.isCallExpression(node)) {
      const targets = targetsOf(node.expression);
      if (targets.some((target) => target.name === FILTER || handsOwner(node, target))) report(node.getStart(sourceFile));
    } else if (ts.isPropertyAccessExpression(node) && PROPERTIES.has(node.name.text) && isChat(node.expression)) {
      const written =
        ts.isBinaryExpression(node.parent) && node.parent.left === node && node.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken;
      if (!written) report(node.name.getStart(sourceFile));
    } else if (ts.isBindingElement(node) && PROPERTIES.has(nameOf(node.propertyName ?? node.name) ?? "")) {
      const holder = node.parent.parent;
      const chat = ts.isVariableDeclaration(holder)
        ? holder.initializer && isChat(holder.initializer)
        : ts.isParameter(holder) && /\bAiConversation\b/.test(holder.type?.getText(sourceFile) ?? "");
      if (chat) report(node.getStart(sourceFile));
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);

  const all = statements.flatMap(({ statement }) => [...statement.bindings.values()].flat());
  /** For a fragment without its table: the statements around it, then the other ones of the file, then its name. */
  const askAround = (node: ts.Node, qualifier: string | null): boolean => {
    for (let outer = node.parent; outer; outer = outer.parent) {
      const around = statements.find((each) => each.node === outer)?.statement;
      const tables = around ? [...around.bindings.values()].flat() : [];
      const here = qualifier ? tables.filter((binding) => binding.name === qualifier) : tables.filter((binding) => !binding.into);
      if (here.length) return here.some((binding) => binding.chat);
    }
    if (qualifier) {
      const bound = all.filter((binding) => binding.name === qualifier);
      return bound.length ? bound.some((binding) => binding.chat) : CHAT_NAME.test(qualifier);
    }
    return all.length ? all.some((binding) => binding.chat) : /conversation/i.test(source);
  };
  for (const { node, statement, line } of statements)
    for (const match of statement.text.matchAll(COLUMN)) {
      const { counts, qualifier } = askOwn(statement, match.index);
      if (counts ?? askAround(node, qualifier)) report(line(match.index));
    }
  return findings.sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
};

// ---- Lists ----

/** Every finding by repository file. */
export const collectChatOwnerFindings = (root: string): Map<string, Finding[]> => {
  const known = collectOwnerFunctions(root);
  const byFile = new Map<string, Finding[]>();
  for (const folder of ["packages/cloud/src", "packages/cloud/examples", "apps"])
    for (const path of listFiles(join(root, folder), sourceFilePattern)) {
      const file = relative(root, path);
      const findings = checkChatOwnerSource(file, readFileSync(path, "utf8"), known);
      if (findings.length) byFile.set(file, findings);
    }
  return byFile;
};

const listOf = (file: string): List => (file.startsWith(LISTS.platform) ? "platform" : "apps");
const sum = (counts: ReadonlyMap<string, number>) => [...counts.values()].reduce((all, count) => all + count, 0);

export const formatBaseline = (list: List, counts: ReadonlyMap<string, number>): string =>
  `${[
    `total | ${sum(counts)}`,
    `# Places ${list === "platform" ? "in packages/cloud" : "in the apps"} that still connect a chat with a person themselves (#7320): <file> | <count>.`,
    "# The numbers only go down; the rule never raises one or adds an entry.",
    "# `bun scripts/check.ts chat-owner-questions --fix` lowers or removes entries whose places are gone.",
    ...[...counts].map(([file, count]) => `${file} | ${count}`).sort(),
  ].join("\n")}\n`;

const readBaseline = (directory: string): Record<List, Map<string, number>> => {
  const lists = { platform: new Map<string, number>(), apps: new Map<string, number>() };
  if (!existsSync(directory)) return lists;
  for (const name of readdirSync(directory).sort()) {
    if (name !== "platform" && name !== "apps") throw new Error(`Unknown chat-owner-questions baseline: ${name}`);
    const counts = lists[name];
    let total: number | null = null;
    for (const line of readFileSync(join(directory, name), "utf8").split("\n")) {
      if (!line.trim() || line.startsWith("#")) continue;
      const [, file, count] = /^(.+) \| (\d+)$/.exec(line) ?? [];
      if (file === "total") total = Number(count);
      else if (file && Number(count) > 0 && file.startsWith(LISTS[name]) && !counts.has(file)) counts.set(file, Number(count));
      else throw new Error(`Invalid chat-owner-questions baseline entry in ${name}: ${line}`);
    }
    if (total !== sum(counts)) throw new Error(`The total of the chat-owner-questions baseline ${name} is ${sum(counts)}, not ${total}`);
  }
  return lists;
};

export const rule: Rule = {
  name: "chat-owner-questions",
  description: "No new place decides itself which person a chat belongs to: chatAccess() does (#7320)",
  run: async ({ workspaceRoot, fix }) => {
    const directory = join(workspaceRoot, BASELINE);
    let lists: Record<List, Map<string, number>>;
    try {
      lists = readBaseline(directory);
    } catch (error) {
      return [{ file: BASELINE, message: error instanceof Error ? error.message : String(error) }];
    }
    const byFile = collectChatOwnerFindings(workspaceRoot);
    const failures: Finding[] = [];
    for (const [file, findings] of byFile) if (findings.length > (lists[listOf(file)].get(file) ?? 0)) failures.push(...findings);
    for (const list of ["platform", "apps"] as const) {
      const counts = lists[list];
      let lowered = false;
      for (const [file, count] of [...counts]) {
        const actual = byFile.get(file)?.length ?? 0;
        if (actual >= count) continue;
        if (fix) {
          if (actual === 0) counts.delete(file);
          else counts.set(file, actual);
          lowered = true;
        } else {
          failures.push({
            file: `${BASELINE}/${list}`,
            message: `${file} has ${actual} finding(s), below its baseline of ${count}; lower the entry (bun scripts/check.ts chat-owner-questions --fix).`,
          });
        }
      }
      if (lowered) writeFileSync(join(directory, list), formatBaseline(list, counts));
    }
    return failures;
  },
};
