/**
 * The code of an example with its options left open, and the printer that fills them in. The build writes the
 * template (compile.ts); the page prints it on the server and after every change, without TypeScript.
 */

export type Value = string | number | boolean | undefined;
export type Values = Readonly<Record<string, Value>>;

/** An expression over options and literals: `["option", "icon"]`, `["===", a, b]`, `["?", test, yes, no]`. */
export type Expr = ["literal", Value] | ["option", string] | [string, ...Expr[]];

export type Doc =
  | null
  | string
  | Doc[]
  | { value: Expr }
  | { if: Expr; yes: Doc; no: Doc }
  | { lines: string[] }
  | { words: string }
  | { child: Doc }
  | { paren: Doc }
  | { block: Doc[] }
  | { list: Doc[]; open: string; close: string }
  | { key: string; value: Doc }
  | { spread: Doc }
  | { attribute: string; value: Doc }
  | { tag: string; generic?: string; attributes: Doc[]; children?: Doc[] };

type Part = { names: string[]; doc: Doc };
export type Template = {
  imports: { from: string; names: string[] }[];
  retry?: string;
  /** Constants, helpers and types of the file; only those the code uses are shown. */
  declarations: Part[];
  statements: Part[];
  returned: Doc;
};

export function evaluate(expr: Expr, values: Values): Value {
  const [kind, ...rest] = expr;
  if (kind === "literal") return rest[0] as Value;
  if (kind === "option") return values[rest[0] as string];
  const [a, b, c] = rest as Expr[];
  const left = evaluate(a!, values);
  if (kind === "!") return !left;
  if (kind === "?") return evaluate(left ? b! : c!, values);
  if (kind === "&&") return left && evaluate(b!, values);
  if (kind === "||") return left || evaluate(b!, values);
  if (kind === "??") return left ?? evaluate(b!, values);
  const right = evaluate(b!, values);
  if (kind === "===") return left === right;
  if (kind === "!==") return left !== right;
  const [x, y] = [Number(left), Number(right)];
  if (kind === "-") return x - y;
  return kind === "<" ? x < y : kind === "<=" ? x <= y : kind === ">" ? x > y : x >= y;
}

/* ---- fill in the options ---- */

type Filled =
  | string
  | Filled[]
  | { lines: string[] }
  | { words: string }
  | { paren: Filled }
  | { braces: Filled }
  | { block: Filled[] }
  | { list: Filled[]; open: string; close: string }
  | { tag: string; attributes: Filled[]; children?: Filled[] };

const literal = (value: Value) => (typeof value === "string" ? JSON.stringify(value) : String(value));
const isList = (doc: Filled): doc is Extract<Filled, { open: string }> => typeof doc === "object" && "open" in doc;
const isTag = (doc: Filled): doc is Extract<Filled, { tag: string }> => typeof doc === "object" && "tag" in doc;

function fill(doc: Doc, values: Values, defaults: Values): Filled | undefined {
  const next = (inner: Doc) => fill(inner, values, defaults);
  const all = (docs: Doc[]) => docs.map(next).filter((item) => item !== undefined);
  if (doc === null) return undefined;
  if (typeof doc === "string") return doc;
  if (Array.isArray(doc)) return all(doc);
  if ("if" in doc) return next(evaluate(doc.if, values) ? doc.yes : doc.no);
  if ("attribute" in doc) return attribute(doc, values, defaults);
  if ("key" in doc) {
    const value = next(doc.value);
    return value === undefined ? undefined : doc.key === value ? value : [`${doc.key}: `, value];
  }
  if ("value" in doc) {
    const value = evaluate(doc.value, values);
    return value === undefined ? undefined : literal(value);
  }
  if ("child" in doc) {
    if (
      doc.child !== null &&
      typeof doc.child === "object" &&
      "value" in doc.child &&
      !("key" in doc.child) &&
      !("attribute" in doc.child)
    ) {
      const value = evaluate(doc.child.value as Expr, values);
      if (value === undefined || value === "" || typeof value === "boolean") return undefined;
      return /[{}<>]/.test(String(value)) ? `{${literal(value)}}` : { words: String(value) };
    }
    const inner = next(doc.child);
    if (inner === undefined || isTag(inner)) return inner;
    if (typeof inner === "string" && /^"[^"{}<>\\]*"$/.test(inner)) return { words: inner.slice(1, -1) };
    return ["{", inner, "}"];
  }
  if ("paren" in doc) {
    const inner = next(doc.paren);
    return inner === undefined ? "null" : { paren: inner };
  }
  if ("block" in doc) return { block: all(doc.block) };
  if ("list" in doc)
    return {
      open: doc.open,
      close: doc.close,
      list: doc.list.flatMap((item): Filled[] => {
        const spread = item !== null && typeof item === "object" && "spread" in item;
        const filled = next(spread ? item.spread : item);
        if (filled === undefined) return [];
        if (!spread) return [filled];
        return isList(filled) && filled.open !== "(" ? filled.list : [["...", filled]];
      }),
    };
  if ("spread" in doc) return next(doc.spread);
  if ("tag" in doc) {
    const children =
      doc.children &&
      all(doc.children)
        .filter((item) => !Array.isArray(item) || item.length)
        // A fragment only groups what a choice brought in; its parent holds the parts just as well.
        .flatMap((item) => (isTag(item) && item.tag === "" ? (item.children ?? []) : [item]));
    return {
      tag: doc.tag + (doc.generic ?? ""),
      attributes: all(doc.attributes),
      ...(children?.length || doc.tag === "" ? { children: children ?? [] } : {}),
    };
  }
  return doc;
}

const attribute = (doc: { attribute: string; value: Doc }, values: Values, defaults: Values): Filled | undefined => {
  const name = doc.attribute;
  if (doc.value !== null && typeof doc.value === "object" && !Array.isArray(doc.value) && "value" in doc.value && !("key" in doc.value)) {
    const value = evaluate(doc.value.value as Expr, values);
    if (value === undefined || value === "" || value === (defaults[name] ?? false)) return undefined;
    if (value === true) return name;
    return typeof value === "string" && !value.includes('"') ? `${name}="${value}"` : `${name}={${literal(value)}}`;
  }
  const value = fill(doc.value, values, defaults);
  if (value === undefined || value === "false") return undefined;
  if (typeof value === "string" && /^"[^"\\]*"$/.test(value)) return `${name}=${value}`;
  return isTag(value) ? [`${name}=`, { braces: value }] : [`${name}={`, value, "}"];
};

/* ---- print ---- */

const WIDTH = 88;

/** Everything on one line, or nothing when it cannot be. */
function flat(doc: Filled): string | undefined {
  if (typeof doc === "string") return doc;
  if (Array.isArray(doc)) {
    const parts = doc.map(flat);
    return parts.includes(undefined) ? undefined : parts.join("");
  }
  if ("lines" in doc) return undefined;
  if ("block" in doc) return doc.block.length ? undefined : "{}";
  if ("words" in doc) return doc.words;
  if ("paren" in doc) return flat(doc.paren);
  if ("braces" in doc) {
    const inside = flat(doc.braces);
    return inside === undefined ? undefined : `{${inside}}`;
  }
  if ("list" in doc) {
    const items = doc.list.map(flat);
    if (items.includes(undefined)) return undefined;
    const pad = doc.open === "{" && items.length ? " " : "";
    return `${doc.open}${pad}${items.join(", ")}${pad}${doc.close}`;
  }
  const attributes = doc.attributes.map(flat);
  if (attributes.includes(undefined)) return undefined;
  const open = `<${[doc.tag, ...attributes].join(" ")}`;
  if (!doc.children) return `${open} />`;
  if (doc.children.length > 1) return undefined;
  const inside = doc.children.map(flat);
  return inside.includes(undefined) ? undefined : `${open}>${inside.join("")}</${doc.tag.replace(/<.*/, "")}>`;
}

const space = (count: number) => " ".repeat(count);
const last = (text: string, column: number) => (text.includes("\n") ? text.length - text.lastIndexOf("\n") - 1 : column + text.length);

/** `column` is where the text starts, `indent` the indentation of its line, `after` what still follows on the last line. */
function print(doc: Filled, indent: number, column = indent, after = 0): string {
  const one = flat(doc);
  if (one !== undefined && column + one.length + after <= WIDTH) return one;
  if (typeof doc === "string") return doc;
  const deeper = indent + 2;
  const line = (item: Filled, tail = 0) => `\n${space(deeper)}${print(item, deeper, deeper, tail)}`;
  if (Array.isArray(doc)) {
    let text = "";
    doc.forEach((part, index) => {
      const next = doc.slice(index + 1).map(flat);
      const rest = next.includes(undefined) ? 1 : next.join("").length;
      text += print(part, indent, last(text, column), Math.min(rest, 12) + after);
    });
    return text;
  }
  if ("lines" in doc) return doc.lines.join(`\n${space(indent)}`);
  if ("words" in doc) {
    const lines = [""];
    for (const word of doc.words.split(" ")) {
      const current = lines.at(-1)!;
      if (current && indent + current.length + word.length + 1 > WIDTH) lines.push(word);
      else lines[lines.length - 1] = current ? `${current} ${word}` : word;
    }
    return lines.join(`\n${space(indent)}`);
  }
  if ("paren" in doc) return `(${line(doc.paren)}\n${space(indent)})`;
  if ("braces" in doc) return `{${line(doc.braces)}\n${space(indent)}}`;
  if ("block" in doc) return `{${doc.block.map((item) => line(item)).join("")}\n${space(indent)}}`;
  if ("list" in doc) {
    const before = doc.list.slice(0, -1).map(flat);
    const final = doc.list.at(-1);
    // A call hugs its last argument when that is a function, a list or an object.
    if (doc.open === "(" && final !== undefined && !before.includes(undefined) && (Array.isArray(final) || isList(final))) {
      const lead = `(${before.map((item) => `${item}, `).join("")}`;
      if (column + lead.length < WIDTH) return `${lead}${print(final, indent, column + lead.length, 1)})`;
    }
    return `${doc.open}${doc.list.map((item) => `${line(item, 1)},`).join("")}\n${space(indent)}${doc.close}`;
  }
  const attributes = doc.attributes.map(flat);
  const head = `<${[doc.tag, ...attributes].join(" ")}`;
  const fits = !attributes.includes(undefined) && column + head.length + 1 <= WIDTH;
  const open = fits ? head : `<${doc.tag}${doc.attributes.map((item) => line(item)).join("")}`;
  const end = fits ? "" : `\n${space(indent)}`;
  if (!doc.children) return `${open}${fits ? " " : end}/>`;
  return `${open}${end}>${doc.children.map((item) => line(item)).join("")}\n${space(indent)}</${doc.tag.replace(/<.*/, "")}>`;
}

/** Whether the code names it, outside of strings. */
const uses = (code: string, name: string) =>
  new RegExp(`(?<![\\w$-]|(?<!\\.\\.)\\.)${name.replaceAll("$", "\\$")}(?![\\w$])`).test(code.replace(/"[^"\n]*"/g, '""'));

/** The whole module for the chosen options: the imports, constants and state it needs, and nothing else. */
export function printCode(template: Template, values: Values, defaults: Values = {}): string {
  const filled = (doc: Doc, indent: number) => {
    const result = fill(doc, values, defaults);
    return result === undefined ? "" : print(result, indent);
  };
  const keep = (parts: Part[], indent: number, code: string) => {
    let rest = parts.map((part) => ({ names: part.names, text: filled(part.doc, indent), kept: !part.names.length }));
    let seen =
      code +
      rest
        .filter((part) => part.kept)
        .map((part) => part.text)
        .join("\n");
    for (let found = true; found; ) {
      found = false;
      rest = rest.map((part) => {
        if (part.kept || !part.names.some((name) => uses(seen, name))) return part;
        found = true;
        seen += `\n${part.text}`;
        return { ...part, kept: true };
      });
    }
    return rest.filter((part) => part.kept).map((part) => part.text);
  };
  const returned = filled(template.returned, 2);
  const statements = keep(template.statements, 2, returned);
  const body = [...statements, returned].map((text) => `  ${text}`).join("\n");
  const declarations = keep(template.declarations, 0, body);
  const code = [...declarations, body].join("\n");
  const imports = template.imports.flatMap(({ from, names }) => {
    const used = names.filter((name) =>
      uses(
        code,
        name
          .replace(/^type /, "")
          .split(" as ")
          .at(-1)!,
      ),
    );
    return used.length ? [print([`import `, { list: used, open: "{", close: "}" }, ` from "${from}";`], 0)] : [];
  });
  const retry = template.retry;
  const props = retry && uses(body, retry) ? `{ ${retry} }: { ${retry}: () => void }` : "";
  return [
    imports.join("\n"),
    ...(declarations.length ? [declarations.join("\n")] : []),
    `export default function Example(${props}) {\n${body}\n}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/**
 * Whether another value of an option would change the code. One that changes nothing, such as the legend of an empty
 * chart, cannot be chosen for now. An option the code never reads acts on the preview itself, such as `open`.
 */
export function matters(template: Template, values: Values, defaults: Values, name: string, others: readonly Value[]): boolean {
  if (!JSON.stringify(template).includes(JSON.stringify(["option", name]))) return true;
  const code = printCode(template, values, defaults);
  return others.some((value) => value !== values[name] && printCode(template, { ...values, [name]: value }, defaults) !== code);
}
