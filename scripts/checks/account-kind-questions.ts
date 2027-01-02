/**
 * Service accounts have no kinds any more (#6930). An app asks for the three facts of a request (`account`, `person`, the
 * sign-in), and the platform for the facts of an account (`access/service-account-facts.ts`). Only the stored column
 * `auth.service_accounts.kind` still holds the old answer. This rule counts the places that ask the old question, so that
 * their number only goes down. It reads every app under `apps/`, the examples of `packages/cloud` and the platform in
 * `packages/cloud/src`, without tests.
 *
 * What counts everywhere, once per read, so one line that asks twice counts twice:
 * - `.kind` and `delegatedUserId` of a service account, found by its type: its `kind` is declared as some of the five kinds;
 * - reading `serviceAccountKind`, `service_account_kind` or `service_account_kinds`;
 * - a call of `storedKindOf` or `isStoredAsCode`, which read the stored kind for the platform;
 * - a comparison or `case` with one of the five kinds, when the value compared is not already counted as a read;
 * - a choice by kind, as a filter or an option writes it: `serviceAccountKind` or `serviceAccountKinds` set to kinds,
 *   `kind` set to `user_delegated` or `resource_bound`, and `service_account_kinds` in an address, as a string or as a
 *   property set to kinds (`{ service_account_kinds: "standalone,agent" }`);
 * - in SQL (strings and templates): the columns `kind` and `delegated_user_id` of `auth.service_accounts` where they are
 *   read or compared. A statement that names that table anywhere, such as a trigger or a constraint of it, also counts
 *   `kind`, `NEW.kind` or a row variable's `kind` compared with a kind.
 *
 * What counts in an app only, because the platform itself derives the facts of a request from it:
 * - `.kind` of a request actor, also as `actor["kind"]`, `actor?.kind` or destructured, under any variable name, and a
 *   `"delegatedUser" in actor` that tells the two sorts of actor apart. A request actor is found by its type: it has
 *   `kind: "user"` with a `user`, or `kind: "service_account"` with a `serviceAccount` and a `delegatedUser`. What
 *   `c.get("actor")` returns counts as one also where the context has no type. It is free where it only leads to the facts
 *   of the account: `actor.kind === "service_account" && isCodeAccount(actor.serviceAccount)`, or to its `status`;
 * - reading `delegatedUser`.
 *
 * What does not count, because it stays: `principal.type` of a share's recipient, stored columns of old entries
 * (`actor_kind`, `author_kind`), the kind of a credential (`api_token`, `app_key`), any other `kind` (its type says so),
 * `account.kind` of the new facts (`person` or `service_account`), type and schema declarations, and building an actor
 * (`{ kind: "user", user }`, `delegatedUser: null`), the result of a verified token (it has a `payload`), and a
 * `delegatedUserId` or `delegated_user_id` that an app stores itself to name a person.
 *
 * Gaps the rule does not see:
 * - an app's own copy of the actor with other fields, such as `{ kind: "user", userId }`: the question counts where
 *   the copy is made from the request actor, not where the copy is read;
 * - a value typed `any` or `string` that holds an actor or a kind, except comparisons with `user_delegated` or
 *   `resource_bound`, which mean nothing else; `standalone`, `agent` and `code` also name other things;
 * - a comparison with `standalone`, `agent` or `code` of a copy made after the lines above ruled the other kinds out
 *   (`{ by: x }`, `x ?? y`): the copy has only what was left;
 * - `storedKindOf` and `isStoredAsCode` under another name (`import { storedKindOf as read }`) or through a namespace;
 * - questions that name no kind, such as `accessSubject.type` or testing `serviceAccount` for null;
 * - the callers of an app's own helper around the question: its body counts, once;
 * - SQL that reaches the column through an alias bound in another file (`sa` and `service_account` are known), or through
 *   the alias of a subquery that a template puts in (`FROM (${events}) e`): the subquery counts where it is written;
 * - `delegated_user_id` in a statement that does not name `auth.service_accounts` and uses no known alias;
 * - a statement that does not name `auth.service_accounts` and compares a `kind` with `standalone`, `agent` or `code`
 *   alone, such as a fragment or the body of a trigger created apart from it;
 * - a type that adds other sorts to the request actor (`RequestActor | { kind: "system" }`);
 * - a destructuring assignment into existing variables (`({ kind } = actor)`).
 *
 * Known places stay in a baseline with one file per app and one for the platform (`cloud`), `<file> | <count>`; the counts only go down.
 */
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import ts from "@typescript/typescript6";
import { isDirectory, listFiles, parseSource, sourceFilePattern } from "./files";
import type { Finding, Rule } from "./rule";

const BASELINE = "scripts/checks/account-kind-questions.baseline";
const MESSAGE =
  "asks for the kind of account, which is going away (#6930): take auth.getCaller(c) in a route or requestCaller(context.authority) in a capability, and use `person` for whose rights apply, `account` for who acts and is shown, and `accessSubject` for rights (docs: identity/authentication)";

const PLATFORM = "packages/cloud";
const PLATFORM_MESSAGE =
  "asks for the kind of a service account, which only the stored column still has (#6930): ask its facts `owner`, `access` and `managedBy` through packages/cloud/src/access/service-account-facts.ts, or in SQL through services/accounts/group-sql.ts";

const KINDS = new Set(["user_delegated", "resource_bound", "standalone", "agent", "code"]);
/** Kinds that no other thing is called. */
const UNIQUE_KINDS = new Set(["user_delegated", "resource_bound"]);
/** Fields that say the kind, whatever they stand on. */
const KIND_FIELDS = new Set(["serviceAccountKind", "service_account_kind", "service_account_kinds"]);
/** The functions of the platform that read the stored kind of an account. */
const KIND_FUNCTIONS = new Set(["storedKindOf", "isStoredAsCode"]);
/** The questions about an account that stay. */
const FACT_FUNCTIONS = new Set([
  "actsForPersonId",
  "isAccountOfObject",
  "isCodeAccount",
  "isOrganizationAccount",
  "isOwnAccountOfPerson",
  "serviceAccountOwnerWord",
]);
const EQUALITY = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
]);
const testFile =
  /(?:\.(?:test|spec)|\.(?:test-fixture|browser-fixture|browser-harness|fixture|harness))\.tsx?$|(?:^|\/)(?:test|tests|__tests__|_fixtures)\//;
/** A file without one of these words cannot hold a finding, and is neither parsed nor typed. */
const candidate = /kind|isStoredAsCode|delegatedUser|delegated_user_id|user_delegated|resource_bound/i;

/** Every app: the workspaces below `apps/` and the examples of `packages/cloud`. */
const appFolders = (root: string): string[] => {
  const folders: string[] = [];
  const visit = (folder: string, depth: number) => {
    if (!isDirectory(join(root, folder))) return;
    const below =
      depth > 0 ? readdirSync(join(root, folder)).filter((name) => name !== "node_modules" && isDirectory(join(root, folder, name))) : [];
    const before = folders.length;
    for (const name of below) visit(`${folder}/${name}`, depth - 1);
    // `apps/cloud` has a manifest for the product version only: a folder with apps below it is none itself
    if (folders.length === before && existsSync(join(root, folder, "package.json"))) folders.push(folder);
  };
  visit("apps", 3);
  visit("packages/cloud/examples", 1);
  return folders.sort();
};

/** A `kind` column, with or without prefixes. */
const COLUMN = String.raw`(?<![\w.])(?<qualifier>(?:[a-z_]\w*\.)*)kind\b(?:::\w+)?`;
/** The column with the person whose rights an account uses, with or without prefixes. */
const PERSON_COLUMN = /(?<![\w.])(?<qualifier>(?:[a-z_]\w*\.)*)delegated_user_id\b/gi;
/** The ways SQL holds such a column against values: written out, or a parameter (no `values`). */
const COMPARISONS = [
  String.raw`${COLUMN}\s*(?:=|<>|!=|IS\s+(?:NOT\s+)?DISTINCT\s+FROM\b|(?:NOT\s+)?IN\b)\s*(?:ANY\s*)?\(?\s*(?:ARRAY\s*\[)?\s*(?<values>(?:'\w+'(?:::\w+)?\s*,?\s*)*)`,
  String.raw`(?<values>'\w+')(?:::\w+)?\s*(?:=|<>|!=)\s*${COLUMN}`,
  String.raw`\bCASE\s+${COLUMN}\s+WHEN\s+(?<values>'\w+')`,
].map((source) => new RegExp(source, "gi"));

const sqlFindings = (text: string, fileAliases: ReadonlySet<string>): number[] => {
  const offsets = new Set<number>();
  const add = (pattern: RegExp) => {
    for (const match of text.matchAll(pattern)) offsets.add(match.index + match[0].search(/\bkind\b/i));
  };
  const known = new Set(["sa", "service_account", ...fileAliases]);
  for (const alias of known) add(new RegExp(`(?<![\\w.])${alias}\\.kind\\b`, "gi"));
  // the table itself needs no alias. Other tables have a `kind` too, so without one it counts where it is selected
  // from that table alone, or compared in a statement that names it
  for (const statement of text.matchAll(/\bSELECT\b((?:(?!\b(?:SELECT|FROM)\b)[\s\S])*)\bFROM\s+auth\.service_accounts\b/gi))
    for (const column of statement[1]!.matchAll(/(?<![\w.'"]|\bAS\s)kind\b(?!['"])/gi))
      offsets.add(statement.index + "SELECT".length + column.index);
  // a statement that names the table anywhere (`FROM`, `ON`, `ALTER TABLE`, `%ROWTYPE`) may reach the column without
  // an alias, through a variable or through `NEW` and `OLD`; only a name it gives another table is not this column
  const ownTable = /\bauth\.service_accounts\b/i.test(text);
  const others = new Set(
    [
      ...text.matchAll(/\b(?:FROM|JOIN|UPDATE|INTO)\s+(?!auth\.service_accounts\b)[\w.]+\s+(?:AS\s+)?([a-z_]\w*)/gi),
      // `FROM (${events}) e`: what the template puts in is blank here
      ...text.matchAll(/\b(?:FROM|JOIN)\s+\(\s*\$\{\s*\}\s*\)\s*(?:AS\s+)?([a-z_]\w*)/gi),
    ].map((match) => match[1]!.toLowerCase()),
  );
  const isOwn = (qualifier: string) => ownTable && !others.has(qualifier.split(".").at(-2)?.toLowerCase() ?? "");
  for (const match of text.matchAll(PERSON_COLUMN)) {
    const { qualifier = "" } = match.groups!;
    if (isOwn(qualifier) || known.has(qualifier.slice(0, -1).toLowerCase()))
      offsets.add(match.index + match[0].search(/delegated_user_id/i));
  }
  for (const comparison of COMPARISONS)
    for (const match of text.matchAll(comparison)) {
      const { qualifier = "", values: written = "" } = match.groups!;
      const values = [...written.matchAll(/'(\w+)'/g)].map((value) => value[1]!);
      if (!values.every((value) => KINDS.has(value))) continue;
      const ownColumn = isOwn(qualifier);
      // without the table, only the kinds themselves say whose column this is
      if (ownColumn || values.length > 1 || UNIQUE_KINDS.has(values[0] ?? "")) offsets.add(match.index + match[0].search(/\bkind\b/i));
    }
  return [...offsets].sort((a, b) => a - b);
};

/** The aliases a file gives `auth.service_accounts`, for fragments that are written apart from their `FROM`. */
const serviceAccountAliases = (source: string): Set<string> =>
  new Set(
    [...source.matchAll(/\bauth\.service_accounts\s+(?:AS\s+)?([a-z_]+)/g)]
      .map((match) => match[1]!)
      .filter((word) => !/^(?:where|set|on|join|left|inner|for|order|group|limit|as|values|using|union|and|or)$/.test(word)),
  );

const literalsOf = (type: ts.Type): string[] | null => {
  const parts = (type.isUnion() ? type.types : [type]).filter((part) => !(part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)));
  const values = parts.map((part) => (part.isStringLiteral() ? part.value : null));
  return values.length && values.every((value) => value !== null) ? values : null;
};

/** Whether these strings are account kinds and nothing else. */
const isKindType = (values: string[] | null): boolean =>
  values !== null && values.every((value) => KINDS.has(value)) && (values.length > 1 || UNIQUE_KINDS.has(values[0]!));

const isPlatform = (file: string): boolean => file.startsWith(`${PLATFORM}/src/`);

/** The findings of one parsed file of a typed program. */
const fileFindings = (file: string, sourceFile: ts.SourceFile, checker: ts.TypeChecker): Finding[] => {
  const inPlatform = isPlatform(file);
  const message = inPlatform ? PLATFORM_MESSAGE : MESSAGE;
  const found: Finding[] = [];
  const report = (node: ts.Node, offset = node.getStart(sourceFile)) =>
    found.push({ file, line: sourceFile.getLineAndCharacterOfPosition(offset).line + 1, message });
  const aliases = serviceAccountAliases(sourceFile.text);

  const readName = (node: ts.Node): string | undefined => {
    if (ts.isPropertyAccessExpression(node)) return node.name.text;
    if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) return node.argumentExpression.text;
    return undefined;
  };
  const membersOf = (type: ts.Type): ts.Type[] => {
    const known = checker.getBaseConstraintOfType(type) ?? type;
    const present = checker.getNonNullableType(known);
    // an intersection of two actor types (`Parameters<…>[0] & { actor: RequestActor }`) also holds members that cannot
    // exist: TypeScript shows them as `never`, and they have no property
    return (present.isUnion() ? present.types : [present]).filter(
      (member) => !member.isIntersection() || member.getProperties().length > 0,
    );
  };
  const propertyType = (type: ts.Type, name: string, at: ts.Node) => {
    const symbol = type.getProperty(name);
    return symbol && checker.getTypeOfSymbolAtLocation(symbol, symbol.valueDeclaration ?? at);
  };
  const readsContextActor = (node: ts.Node | undefined): boolean =>
    node !== undefined &&
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === "get" &&
    node.arguments[0] !== undefined &&
    ts.isStringLiteralLike(node.arguments[0]) &&
    node.arguments[0].text === "actor";
  /** `c.get("actor")`, or a variable set to it. */
  const fromContext = (node: ts.Node): boolean => {
    const declaration = ts.isIdentifier(node) ? checker.getSymbolAtLocation(node)?.valueDeclaration : undefined;
    return readsContextActor(declaration && ts.isVariableDeclaration(declaration) ? declaration.initializer : node);
  };
  /** A kind written where one is chosen: a filter or an option that picks accounts by their kind. */
  const choosesKind = (name: string, value: ts.Node): boolean => {
    // in an address the kinds stand in one string
    if (name === "service_account_kinds")
      return ts.isStringLiteralLike(value) && value.text.split(",").every((kind) => KINDS.has(kind.trim()));
    const values = ts.isJsxExpression(value) && value.expression ? value.expression : value;
    const written = ts.isArrayLiteralExpression(values) ? [...values.elements] : [values];
    const kinds = name === "kind" ? UNIQUE_KINDS : /^serviceAccountKinds?$/.test(name) ? KINDS : undefined;
    return Boolean(
      kinds && written.some((element) => (ts.isAsExpression(element) ? isKind(element.expression, kinds) : isKind(element, kinds))),
    );
  };
  const isKind = (node: ts.Node, kinds: ReadonlySet<string>): boolean => ts.isStringLiteralLike(node) && kinds.has(node.text);
  /**
   * Whether every member of the value's type is a person with a `user` or a program with its `serviceAccount` and
   * `delegatedUser`, and the name was not declared to hold other sorts too: after `item.kind === "group"` returned, a
   * member of a list of users, groups and accounts alone would look like an actor.
   */
  const isRequestActor = (node: ts.Node): boolean => {
    // by its name in the context, also where the context is untyped (`Context<any>`, a generic helper)
    if (fromContext(node)) return true;
    const actorLike = (member: ts.Type) => {
      // who a verified token belongs to, before there is a request
      if (member.getProperty("payload")) return false;
      const kind = propertyType(member, "kind", node);
      const values = kind && literalsOf(kind);
      return Boolean(
        values?.every((value) =>
          value === "user"
            ? member.getProperty("user")
            : value === "service_account" && member.getProperty("serviceAccount") && member.getProperty("delegatedUser"),
        ),
      );
    };
    if (!membersOf(checker.getTypeAtLocation(node)).every(actorLike)) return false;
    const symbol = checker.getSymbolAtLocation(ts.isPropertyAccessExpression(node) ? node.name : node);
    if (!symbol || !(symbol.flags & (ts.SymbolFlags.Variable | ts.SymbolFlags.Property))) return true;
    return !membersOf(checker.getTypeOfSymbol(symbol)).some((member) => {
      const kind = propertyType(member, "kind", node);
      return literalsOf(kind ?? member)?.some((value) => value !== "user" && value !== "service_account");
    });
  };
  /**
   * The members of the type a value was declared with, not of what the lines above left of it: after
   * `if (x === "standalone") return`, `x` still holds a kind of account. A value taken from another one without a type
   * of its own (`const kind = share.createdByKind`) has the type that one was declared with. A type guard can also
   * narrow a `string` to the kinds, so the type at the line counts as well.
   */
  const declaredMembers = (node: ts.Expression, seen = new Set<ts.Node>()): ts.Type[] => {
    const here = () => membersOf(checker.getTypeAtLocation(node));
    if (seen.has(node)) return here();
    seen.add(node);
    if (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node)) return declaredMembers(node.expression, seen);
    const propertyOf = (owner: ts.Expression, name: string): ts.Type[] => {
      const types = declaredMembers(owner, seen).flatMap((member) => propertyType(member, name, node) ?? []);
      return types.length ? types.flatMap(membersOf) : here();
    };
    const name = readName(node);
    if (name && (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node))) return propertyOf(node.expression, name);
    const symbol = ts.isIdentifier(node) ? checker.getSymbolAtLocation(node) : undefined;
    if (!symbol) return here();
    const declaration = symbol.valueDeclaration;
    if (declaration && ts.isVariableDeclaration(declaration) && !declaration.type && declaration.initializer)
      return declaredMembers(declaration.initializer, seen);
    if (declaration && ts.isBindingElement(declaration) && ts.isVariableDeclaration(declaration.parent.parent)) {
      const source = declaration.parent.parent.initializer;
      const key = declaration.propertyName ?? declaration.name;
      if (source && ts.isIdentifier(key)) return propertyOf(source, key.text);
    }
    return membersOf(checker.getTypeOfSymbol(symbol));
  };
  /** The strings these members allow, or null where one of them is no string literal. */
  const literalsOfAll = (members: ts.Type[]): string[] | null => {
    const values = members.map(literalsOf);
    return values.length && values.every((value) => value !== null) ? values.flat() : null;
  };
  /** Whether these strings are kinds of account, or one of them that the line's narrowing left over. */
  const mayBeKinds = (values: string[] | null): boolean => values?.every((value) => KINDS.has(value)) ?? false;
  const isServiceAccount = (node: ts.Expression): boolean => {
    const kindsOf = (members: ts.Type[]) => members.map((member) => propertyType(member, "kind", node));
    const here = kindsOf(membersOf(checker.getTypeAtLocation(node))).map((kind) => (kind ? literalsOf(kind) : null));
    if (here.some(isKindType)) return true;
    // most `.kind` reads end here, so the declared type is looked up for few
    if (!here.some(mayBeKinds)) return false;
    const kinds = kindsOf(declaredMembers(node));
    // one member declared with kinds, or members that only hold them together (`{ kind: "agent" } | { kind: "code" }`)
    if (kinds.some((kind) => kind && isKindType(literalsOf(kind)))) return true;
    return kinds.every((kind) => kind !== undefined) && isKindType(literalsOfAll(kinds.filter((kind) => kind !== undefined)));
  };
  /** `delegatedUser` asks in an app only: the platform derives the facts of a request from it. */
  const isQuestionField = (name: string): boolean => KIND_FIELDS.has(name) || (!inPlatform && name === "delegatedUser");
  /** Whether reading `name` of this value asks for the kind. */
  const asks = (name: string, value: ts.Expression): boolean =>
    isQuestionField(name) ||
    (name === "delegatedUserId" && isServiceAccount(value)) ||
    (name === "kind" && ((!inPlatform && isRequestActor(value)) || isServiceAccount(value)));

  /** The same for a key taken out of a value: `const { kind } = account`, `({ kind }: ServiceAccount) => …`. */
  const asksOfPattern = (name: string, pattern: ts.ObjectBindingPattern): boolean => {
    if (isQuestionField(name)) return true;
    if (name !== "kind" && name !== "delegatedUserId") return false;
    const owner = pattern.parent;
    if (ts.isVariableDeclaration(owner) && !owner.type && owner.initializer) return asks(name, owner.initializer);
    const members = membersOf(checker.getTypeAtLocation(pattern));
    const kinds = members.flatMap((member) => propertyType(member, "kind", pattern) ?? []);
    return (name === "kind" && !inPlatform && isRequestActor(pattern)) || kinds.some((kind) => isKindType(literalsOf(kind)));
  };

  /**
   * Whether `.kind` here is only held against names that neither a request actor nor a service account has
   * (`block.kind === "heading"`). Such a read needs no type, and typing it is what makes the rule slow.
   */
  const otherKind = (node: ts.Node): boolean => {
    const foreign = (value: ts.Expression) =>
      ts.isStringLiteralLike(value) && value.text !== "user" && value.text !== "service_account" && !KINDS.has(value.text);
    const parent = node.parent;
    if (ts.isBinaryExpression(parent))
      return EQUALITY.has(parent.operatorToken.kind) && foreign(parent.left === node ? parent.right : parent.left);
    if (!ts.isSwitchStatement(parent) || parent.expression !== node) return false;
    return parent.caseBlock.clauses.every((clause) => !ts.isCaseClause(clause) || foreign(clause.expression));
  };

  /**
   * `actor.kind === "service_account" && isCodeAccount(actor.serviceAccount)`: the facts of an account and its status can
   * only be asked of an account, so the first half is no question of its own.
   */
  const leadsToFacts = (node: ts.PropertyAccessExpression | ts.ElementAccessExpression): boolean => {
    const equality = node.parent;
    if (!ts.isBinaryExpression(equality) || equality.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken) return false;
    if (!ts.isStringLiteralLike(equality.right) || equality.right.text !== "service_account") return false;
    const both = equality.parent;
    if (!ts.isBinaryExpression(both) || both.operatorToken.kind !== ts.SyntaxKind.AmpersandAmpersandToken || both.left !== equality)
      return false;
    const account = `${node.expression.getText(sourceFile)}.serviceAccount`;
    const asksFacts = (inner: ts.Node): boolean =>
      (ts.isCallExpression(inner) &&
        ts.isIdentifier(inner.expression) &&
        FACT_FUNCTIONS.has(inner.expression.text) &&
        inner.arguments[0]?.getText(sourceFile) === account) ||
      (ts.isPropertyAccessExpression(inner) && inner.name.text === "status" && inner.expression.getText(sourceFile) === account) ||
      (ts.forEachChild(inner, asksFacts) ?? false);
    return asksFacts(both.right);
  };

  const callsKindFunction = (node: ts.Node): boolean =>
    ts.isCallExpression(node) && ts.isIdentifier(node.expression) && KIND_FUNCTIONS.has(node.expression.text);
  const isCountedRead = (node: ts.Expression): boolean => {
    let inner = node;
    while (ts.isParenthesizedExpression(inner) || ts.isNonNullExpression(inner) || ts.isAsExpression(inner)) inner = inner.expression;
    if (callsKindFunction(inner)) return true;
    if (ts.isBinaryExpression(inner) && inner.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) return isCountedRead(inner.left);
    const name = readName(inner);
    if (!name || !(ts.isPropertyAccessExpression(inner) || ts.isElementAccessExpression(inner))) return false;
    const object = inner.expression;
    return asks(name, object);
  };
  /** A kind written as a literal, compared with something that no read already counted. */
  const comparesKind = (literal: ts.Expression, other: ts.Expression): boolean => {
    if (!ts.isStringLiteralLike(literal) || !KINDS.has(literal.text) || isCountedRead(other)) return false;
    if (UNIQUE_KINDS.has(literal.text)) return true;
    const here = literalsOf(checker.getTypeAtLocation(other));
    return isKindType(here) || (mayBeKinds(here) && isKindType(literalsOfAll(declaredMembers(other))));
  };

  const sql = (node: ts.Node) => {
    const start = node.getStart(sourceFile);
    let text = sourceFile.text.slice(start, node.end);
    // what a template puts in is code of its own, visited by itself
    if (ts.isTemplateExpression(node))
      for (const span of node.templateSpans) {
        const from = span.expression.getFullStart() - start;
        const length = span.expression.end - span.expression.getFullStart();
        text = text.slice(0, from) + text.slice(from, from + length).replace(/[^\n]/g, " ") + text.slice(from + length);
      }
    for (const offset of sqlFindings(text, aliases)) report(node, start + offset);
  };

  const visit = (node: ts.Node) => {
    if (ts.isTypeNode(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) return;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) sql(node);
    // the same choice in an address (`url.searchParams.set("service_account_kinds", "agent")`)
    if (ts.isStringLiteralLike(node) && node.text === "service_account_kinds") {
      // as the name of a property it counts below
      const isName =
        ts.isElementAccessExpression(node.parent) ||
        (ts.isPropertyAssignment(node.parent) && node.parent.name === node) ||
        (ts.isBindingElement(node.parent) && node.parent.propertyName === node);
      if (!isName) report(node);
    }
    if (callsKindFunction(node)) report(node);
    if ((ts.isPropertyAssignment(node) || ts.isJsxAttribute(node)) && node.initializer) {
      const key = node.name;
      if ((ts.isIdentifier(key) || ts.isStringLiteralLike(key)) && choosesKind(key.text, node.initializer)) report(node);
    }

    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const name = readName(node);
      const written =
        ts.isBinaryExpression(node.parent) && node.parent.left === node && node.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken;
      if (name && !written && !(name === "kind" && (otherKind(node) || leadsToFacts(node))) && asks(name, node.expression)) report(node);
    } else if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
      const key = node.propertyName ?? node.name;
      if ((ts.isIdentifier(key) || ts.isStringLiteralLike(key)) && asksOfPattern(key.text, node.parent)) report(node);
    } else if (ts.isBinaryExpression(node)) {
      const operator = node.operatorToken.kind;
      if (EQUALITY.has(operator)) {
        if (comparesKind(node.right, node.left) || comparesKind(node.left, node.right)) report(node);
      } else if (operator === ts.SyntaxKind.InKeyword && ts.isStringLiteralLike(node.left)) {
        const name = node.left.text;
        if (!inPlatform && /^(?:delegatedUser|user|serviceAccount)$/.test(name) && isRequestActor(node.right)) report(node);
      }
    } else if (ts.isCaseClause(node) && comparesKind(node.expression, node.parent.parent.expression)) report(node);
    else if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      /^(?:includes|has)$/.test(node.expression.name.text)
    ) {
      // `["standalone", "agent"].includes(x)` and `new Set([...]).has(x)`, for an `x` no read already counted
      let list: ts.Expression = node.expression.expression;
      if (ts.isNewExpression(list) && list.arguments?.[0]) list = list.arguments[0];
      while (ts.isAsExpression(list) || ts.isParenthesizedExpression(list)) list = list.expression;
      const value = node.arguments[0];
      if (value && ts.isArrayLiteralExpression(list) && list.elements.some((element) => comparesKind(element, value))) report(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
};

const optionsOf = (root: string, folder: string): ts.CompilerOptions => {
  const config = join(root, folder, "tsconfig.json");
  if (!existsSync(config)) return { target: ts.ScriptTarget.ESNext, strict: true, skipLibCheck: true, noEmit: true };
  const read = ts.readConfigFile(config, ts.sys.readFile);
  if (read.error) throw new Error(`Cannot read ${folder}/tsconfig.json`);
  return ts.parseJsonConfigFileContent(read.config, ts.sys, dirname(config)).options;
};

/**
 * One program over every app, so the platform and the libraries are typed once: each import is resolved with the
 * `tsconfig.json` of the app it stands in (`@/*` differs between them), and imports of the libraries with their own.
 */
const typedProgram = (root: string, folders: string[], files: string[]): ts.Program => {
  const perFolder = new Map(folders.map((folder) => [folder, optionsOf(root, folder)]));
  const shared = perFolder.values().next().value ?? optionsOf(root, ".");
  const options: ts.CompilerOptions = { ...shared, paths: {}, noEmit: true, skipLibCheck: true, types: shared.types ?? [] };
  const host = ts.createCompilerHost(options, true);
  const caches = new Map<ts.CompilerOptions, ts.ModuleResolutionCache>();
  const optionsFor = (containing: string): ts.CompilerOptions => {
    const file = relative(root, containing);
    const folder = folders.find((candidate) => file.startsWith(`${candidate}/`));
    return (folder && perFolder.get(folder)) || shared;
  };
  host.resolveModuleNameLiterals = (literals, containing, redirected) => {
    const own = optionsFor(containing);
    let cache = caches.get(own);
    if (!cache) {
      cache = ts.createModuleResolutionCache(root, (name) => name, own);
      caches.set(own, cache);
    }
    return literals.map((literal) => ts.resolveModuleName(literal.text, containing, own, host, cache, redirected));
  };
  return ts.createProgram({ rootNames: files, options, host });
};

/** Every finding by repository file. */
export const collectAccountKindFindings = (root: string): Map<string, Finding[]> => {
  const apps = appFolders(root);
  // the platform comes last, because its folder also holds the examples, which are apps with options of their own
  const folders = isDirectory(join(root, PLATFORM, "src")) ? [...apps, PLATFORM] : apps;
  const files = folders.flatMap((folder) =>
    listFiles(join(root, folder === PLATFORM ? `${PLATFORM}/src` : folder), sourceFilePattern).filter((path) => {
      const file = relative(root, path);
      return !file.endsWith(".d.ts") && !testFile.test(file) && candidate.test(readFileSync(path, "utf8"));
    }),
  );
  const byFile = new Map<string, Finding[]>();
  if (!files.length) return byFile;
  const program = typedProgram(root, folders, files);
  const checker = program.getTypeChecker();
  for (const path of files) {
    const file = relative(root, path);
    const sourceFile = program.getSourceFile(path);
    const broken = parseSource(file, readFileSync(path, "utf8")).findings;
    if (broken.length || !sourceFile) {
      byFile.set(file, broken.length ? broken : [{ file, message: "is not part of the program, so the rule cannot check it" }]);
      continue;
    }
    const findings = fileFindings(file, sourceFile, checker);
    // an unresolved platform type is `any`, and the rule would pass over it in silence
    for (const statement of sourceFile.statements) {
      if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
      const specifier = statement.moduleSpecifier.text;
      if (!/^@k2b\/cloud(?:\/|$)/.test(specifier) || specifier.endsWith(".css")) continue;
      if (!checker.getSymbolAtLocation(statement.moduleSpecifier))
        findings.push({
          file,
          line: sourceFile.getLineAndCharacterOfPosition(statement.getStart(sourceFile)).line + 1,
          message: `${specifier} does not resolve with the app's tsconfig.json, so the rule cannot see its types`,
        });
    }
    if (findings.length) byFile.set(file, findings);
  }
  return byFile;
};

/**
 * Runs the collection in a process of its own: the type checker holds several gigabytes, which a full run of all rules
 * must not keep. `BUN_JSC_forceRAMSize` makes Bun collect early (about 6 GB at the peak instead of 8).
 */
const collectInChild = async (root: string): Promise<Map<string, Finding[]>> => {
  const child = Bun.spawn([process.execPath, import.meta.filename, root], {
    env: { ...process.env, BUN_JSC_forceRAMSize: "4000000000" },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, output, errors] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  if (code !== 0) throw new Error(`account-kind-questions could not read the apps (exit ${code}):\n${errors.trim()}`);
  return new Map(JSON.parse(output) as [string, Finding[]][]);
};

/** The folder name of the app a file belongs to, which names its list. The platform has the list `cloud`. */
const appOf = (file: string): string =>
  isPlatform(file)
    ? "cloud"
    : (/^(?:apps\/cloud\/(?:services|pwas)\/|packages\/cloud\/examples\/|apps\/cloud\/|apps\/)([^/]+)\//.exec(file)?.[1] ?? "");

const BASELINE_HEADER = [
  "# Places that still ask for the kind of account (#6930): <file> | <count>. Every app and the platform have a list of their own.",
  "# The lists only shrink; the rule never raises counts or adds entries.",
  "# `bun scripts/check.ts account-kind-questions --fix` lowers or removes entries whose places are gone.",
];
export const formatBaseline = (counts: ReadonlyMap<string, number>): string =>
  `${[...BASELINE_HEADER, ...[...counts].map(([file, count]) => `${file} | ${count}`).sort()].join("\n")}\n`;

const readBaseline = (directory: string): Map<string, number> => {
  const counts = new Map<string, number>();
  if (!existsSync(directory)) return counts;
  for (const name of readdirSync(directory).sort()) {
    for (const line of readFileSync(join(directory, name), "utf8").split("\n")) {
      if (!line.trim() || line.startsWith("#")) continue;
      const match = /^(.+) \| ([1-9]\d*)$/.exec(line);
      if (!match || appOf(match[1]!) !== name) throw new Error(`Invalid account-kind-questions baseline entry in ${name}: ${line}`);
      counts.set(match[1]!, Number(match[2]));
    }
  }
  return counts;
};

export const rule: Rule = {
  name: "account-kind-questions",
  description:
    "No new place asks for the kind of account: apps take account, person and accessSubject, the platform asks the facts (#6930)",
  run: async ({ workspaceRoot, fix }) => {
    const directory = join(workspaceRoot, BASELINE);
    let counts: Map<string, number>;
    try {
      counts = readBaseline(directory);
    } catch (error) {
      return [{ file: BASELINE, message: error instanceof Error ? error.message : String(error) }];
    }
    const byFile = await collectInChild(workspaceRoot);
    const failures: Finding[] = [];
    for (const [file, findings] of byFile) if (findings.length > (counts.get(file) ?? 0)) failures.push(...findings);
    const lowered = new Set<string>();
    for (const [file, count] of counts) {
      const actual = byFile.get(file)?.length ?? 0;
      if (actual >= count) continue;
      if (fix) {
        if (actual === 0) counts.delete(file);
        else counts.set(file, actual);
        lowered.add(appOf(file));
      } else {
        failures.push({
          file: `${BASELINE}/${appOf(file)}`,
          message: `${file} has ${actual} finding(s), below its baseline of ${count}; lower the entry (bun scripts/check.ts account-kind-questions --fix).`,
        });
      }
    }
    for (const name of lowered) {
      const left = new Map([...counts].filter(([file]) => appOf(file) === name));
      if (left.size) writeFileSync(join(directory, name), formatBaseline(left));
      else rmSync(join(directory, name));
    }
    return failures;
  },
};

if (import.meta.main) await Bun.write(Bun.stdout, JSON.stringify([...collectAccountKindFindings(Bun.argv[2]!)]));
