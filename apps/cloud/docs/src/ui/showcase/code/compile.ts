import type tsType from "@typescript/typescript6";
import type { Doc, Expr, Template } from "./template";

/**
 * Turns the `example` of a showcase file into a template of its code. The page fills it with the options the reader
 * chose, so the code shown is always the code that runs and nobody writes it a second time. Runs at build time only.
 */

type TypeScript = typeof tsType;

const OPERATORS = new Set(["===", "!==", "<", "<=", ">", ">=", "&&", "||", "??", "-"]);

export function compileExample(ts: TypeScript, name: string, text: string): Template {
  const source = ts.createSourceFile(`${name}.tsx`, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const fail = (node: tsType.Node, why: string): never => {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
    throw new Error(`showcase/components/${name}.tsx:${line + 1}: ${why}`);
  };
  const raw = (node: tsType.Node) => node.getText(source);

  let param: string | undefined;
  /** `p.icon`, or nothing. */
  const option = (node: tsType.Node) =>
    ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === param ? node.name.text : undefined;
  const reads = (node: tsType.Node): boolean => option(node) !== undefined || !!ts.forEachChild(node, (child) => reads(child) || undefined);

  /** An expression made of options and literals only; its value is known once the options are. */
  const pure = (node: tsType.Expression): Expr | undefined => {
    if (ts.isParenthesizedExpression(node)) return pure(node.expression);
    const key = option(node);
    if (key) return ["option", key];
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return ["literal", node.text];
    if (ts.isNumericLiteral(node)) return ["literal", Number(node.text)];
    if (node.kind === ts.SyntaxKind.TrueKeyword) return ["literal", true];
    if (node.kind === ts.SyntaxKind.FalseKeyword) return ["literal", false];
    if (ts.isIdentifier(node) && node.text === "undefined") return ["literal", undefined];
    if (ts.isPrefixUnaryExpression(node)) {
      const value = pure(node.operand);
      if (value && node.operator === ts.SyntaxKind.ExclamationToken) return ["!", value];
      return value && node.operator === ts.SyntaxKind.MinusToken ? ["-", ["literal", 0], value] : undefined;
    }
    if (ts.isBinaryExpression(node) && OPERATORS.has(node.operatorToken.getText(source))) {
      const left = pure(node.left);
      const right = pure(node.right);
      return left && right && [node.operatorToken.getText(source), left, right];
    }
    if (ts.isConditionalExpression(node)) {
      const test = pure(node.condition);
      const yes = pure(node.whenTrue);
      const no = pure(node.whenFalse);
      return test && yes && no && ["?", test, yes, no];
    }
    return undefined;
  };

  const verbatim = (node: tsType.Node): Doc => {
    const lines = raw(node).split("\n");
    if (lines.length === 1) return lines[0]!;
    const { character } = source.getLineAndCharacterOfPosition(node.getStart(source));
    const lineStart = source.text.lastIndexOf("\n", node.getStart(source)) + 1;
    const indent = Math.min(character, /^\s*/.exec(source.text.slice(lineStart))![0].length);
    return { lines: lines.map((line, index) => (index ? line.slice(Math.min(indent, /^\s*/.exec(line)![0].length)) : line)) };
  };

  const isJsx = (node: tsType.Node) => ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node);
  const list = (open: string, items: readonly Doc[], close: string): Doc => ({ list: [...items], open, close });

  const property = (node: tsType.ObjectLiteralElementLike): Doc => {
    if (ts.isPropertyAssignment(node)) return { key: raw(node.name), value: expression(node.initializer) };
    if (ts.isSpreadAssignment(node)) return { spread: expression(node.expression) };
    return verbatim(node);
  };

  const functionBody = (body: tsType.ConciseBody): Doc => {
    if (ts.isBlock(body)) return { block: body.statements.map(statement) };
    const inner = ts.isParenthesizedExpression(body) ? body.expression : body;
    if (ts.isObjectLiteralExpression(inner)) return ["(", expression(inner), ")"];
    return isJsx(inner) ? { paren: expression(inner) } : expression(inner);
  };

  const expression = (node: tsType.Expression): Doc => {
    if (ts.isParenthesizedExpression(node)) return expression(node.expression);
    if (reads(node)) {
      const value = pure(node);
      if (value) return { value };
      if (ts.isConditionalExpression(node)) {
        const test = pure(node.condition);
        if (test) return { if: test, yes: expression(node.whenTrue), no: expression(node.whenFalse) };
      }
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
        const test = pure(node.left);
        if (test) return { if: test, yes: expression(node.right), no: null };
      }
    }
    if (ts.isIdentifier(node) && node.text === "undefined") return null;
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node)) return element(node);
    if (ts.isArrayLiteralExpression(node))
      return list(
        "[",
        node.elements.map((item) => (ts.isSpreadElement(item) ? { spread: expression(item.expression) } : expression(item))),
        "]",
      );
    if (ts.isObjectLiteralExpression(node)) return list("{", node.properties.map(property), "}");
    if (ts.isArrowFunction(node)) {
      const start = node.getStart(source);
      return [`${source.text.slice(start, node.equalsGreaterThanToken.end)} `, functionBody(node.body)];
    }
    if (ts.isCallExpression(node) && !reads(node.expression) && !raw(node.expression).includes("\n")) {
      const callee = source.text.slice(node.getStart(source), node.typeArguments ? node.typeArguments.end + 1 : node.expression.end);
      return [callee, list("(", node.arguments.map(expression), ")")];
    }
    if (ts.isAsExpression(node)) return [expression(node.expression), ` as ${raw(node.type)}`];
    if (reads(node))
      return fail(node, `the code of \`${raw(node).slice(0, 60)}\` cannot be derived. Use an option as it is, with \`?:\` or with \`&&\`.`);
    return verbatim(node);
  };

  const attribute = (node: tsType.JsxAttributeLike): Doc => {
    if (ts.isJsxSpreadAttribute(node)) return ["{...", expression(node.expression), "}"];
    const name = raw(node.name);
    const value = node.initializer;
    if (!value) return name;
    if (ts.isStringLiteral(value)) return `${name}=${raw(value)}`;
    const inner = ts.isJsxExpression(value) ? value.expression : undefined;
    return inner ? { attribute: name, value: expression(inner) } : fail(node, "an attribute without a value");
  };

  /** The children, one entry per line of the source; what shares a line there shares it in the code. */
  const children = (nodes: readonly tsType.JsxChild[]): Doc[] => {
    const lines: Doc[][] = [[]];
    for (const node of nodes) {
      if (ts.isJsxText(node)) {
        const text = node.text.replace(/[ \t]*\n\s*/g, "\n");
        text.split("\n").forEach((part, index) => {
          if (index) lines.push([]);
          if (part) lines.at(-1)!.push({ words: part });
        });
      } else if (ts.isJsxExpression(node)) {
        if (node.expression) lines.at(-1)!.push({ child: expression(node.expression) });
      } else lines.at(-1)!.push(element(node));
    }
    // Words over several lines are one paragraph.
    const out: Doc[] = [];
    for (const line of lines.filter((line) => line.length)) {
      const before = out.at(-1);
      const words = line.length === 1 && isWords(line[0]!) ? line[0] : undefined;
      if (words && isWords(before)) before.words += ` ${words.words}`;
      else out.push(line.length === 1 ? line[0]! : line);
    }
    return out;
  };
  const isWords = (doc: Doc | undefined): doc is { words: string } => typeof doc === "object" && doc !== null && "words" in doc;

  const element = (node: tsType.JsxElement | tsType.JsxSelfClosingElement | tsType.JsxFragment): Doc => {
    if (ts.isJsxFragment(node)) return { tag: "", attributes: [], children: children(node.children) };
    const head = ts.isJsxElement(node) ? node.openingElement : node;
    const generic = head.typeArguments ? `<${head.typeArguments.map(raw).join(", ")}>` : "";
    return {
      tag: raw(head.tagName),
      ...(generic ? { generic } : {}),
      attributes: head.attributes.properties.map(attribute),
      ...(ts.isJsxElement(node) ? { children: children(node.children) } : {}),
    };
  };

  const namesOf = (node: tsType.Statement): string[] => {
    const names: string[] = [];
    const bind = (name: tsType.BindingName) => {
      if (ts.isIdentifier(name)) names.push(name.text);
      else for (const part of name.elements) if (ts.isBindingElement(part)) bind(part.name);
    };
    if (ts.isVariableStatement(node)) for (const declaration of node.declarationList.declarations) bind(declaration.name);
    else if ((ts.isFunctionDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isInterfaceDeclaration(node)) && node.name)
      names.push(node.name.text);
    return names;
  };

  const statement = (node: tsType.Statement): Doc => {
    if (ts.isReturnStatement(node)) {
      if (!node.expression) return "return;";
      const value = ts.isParenthesizedExpression(node.expression) ? node.expression.expression : node.expression;
      return ["return ", isJsx(value) ? { paren: expression(value) } : expression(value), ";"];
    }
    if (ts.isExpressionStatement(node)) return [expression(node.expression), ";"];
    if (ts.isVariableStatement(node) && node.declarationList.declarations.length === 1) {
      const declaration = node.declarationList.declarations[0]!;
      if (declaration.initializer)
        return [
          source.text.slice(node.getStart(source), declaration.initializer.getStart(source)),
          expression(declaration.initializer),
          ";",
        ];
    }
    if (reads(node)) return fail(node, "an option may stand in the markup, in a value or in a call, not in this statement");
    return verbatim(node);
  };

  const declared = source.statements.find((node): node is tsType.ExportAssignment => ts.isExportAssignment(node));
  const call = declared?.expression;
  const settings = call && ts.isCallExpression(call) ? call.arguments.at(-1) : undefined;
  if (!settings || !ts.isObjectLiteralExpression(settings))
    throw new Error(`showcase/components/${name}.tsx: needs \`export default showcase(…)\``);
  const setting = (key: string) =>
    settings.properties.find((node): node is tsType.PropertyAssignment => ts.isPropertyAssignment(node) && raw(node.name) === key)
      ?.initializer;

  const parameterOf = (node: tsType.ArrowFunction) => {
    const first = node.parameters[0]?.name;
    param = first && ts.isIdentifier(first) ? first.text : undefined;
  };

  const example = setting("example");
  if (!example || !ts.isArrowFunction(example)) return fail(settings, "`example` must be an arrow function");
  parameterOf(example);
  const retry = example.parameters[1]?.name;
  if (retry && !ts.isIdentifier(retry)) return fail(retry, "give the retry callback a name");
  const statements = ts.isBlock(example.body) ? [...example.body.statements] : [];
  const returned = statements.at(-1);

  const imports = source.statements.filter(ts.isImportDeclaration).flatMap((node) => {
    const from = (node.moduleSpecifier as tsType.StringLiteral).text;
    const bindings = node.importClause?.namedBindings;
    if (from === "../showcase") return [];
    if (from.startsWith(".")) return fail(node, "the code can only name published packages");
    if (!bindings || !ts.isNamedImports(bindings)) return fail(node, "use named imports");
    const only = node.importClause?.isTypeOnly ? "type " : "";
    return [{ from, names: bindings.elements.map((item) => `${only}${raw(item)}`) }];
  });
  return {
    imports,
    retry: retry?.text,
    declarations: source.statements
      .filter((node) => !ts.isImportDeclaration(node) && !ts.isExportAssignment(node))
      .map((node) => ({ names: namesOf(node), doc: verbatim(node) })),
    statements: statements.slice(0, -1).map((node) => ({ names: namesOf(node), doc: statement(node) })),
    returned: returned
      ? statement(returned)
      : [
          "return ",
          {
            paren: expression(
              ts.isParenthesizedExpression(example.body as tsType.Expression)
                ? (example.body as tsType.ParenthesizedExpression).expression
                : (example.body as tsType.Expression),
            ),
          },
          ";",
        ],
  };
}
