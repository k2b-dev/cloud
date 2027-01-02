/**
 * What the UI topic pages read from the repository: the text of every recipe of the `k2b-ui` skill and the props of
 * every component of `@k2b/ui/v2`, read from its types with the type checker on the same path as the rule
 * `v2-primitive-props`. In development and tests the site computes it at start; the production build writes it once
 * as `ui-v2-reference.json` beside the server, so the running site needs neither the recipe files nor TypeScript.
 */
import { readdirSync, readFileSync } from "node:fs";
import { basename, relative, resolve } from "node:path";
import type ts from "@typescript/typescript6";
import { compileExample } from "../showcase/code/compile";
import type { Template } from "../showcase/code/template";

const repositoryRoot = resolve(import.meta.dir, "../../../../../..");
const recipesDirectory = "packages/ui/skills/k2b-ui/recipes";
const v2Entry = resolve(repositoryRoot, "packages/ui/src/v2/index.ts");
/** The charts and the blocks around them are documented with v2 and live beside it: `Chart.Line`, `StatGrid`, … */
const chartEntries = [
  "content/Chart",
  "content/BalanceSummary",
  "content/FlowAmount",
  "content/DataTable",
  "surfaces/BudgetList",
  "surfaces/StatCell",
  "surfaces/StatGrid",
].map((file) => resolve(repositoryRoot, `packages/ui/src/${file}.tsx`));
const everyChart = new Set(
  "title subtitle padding class className style labels interactive tooltip selected onSelect cursor locale displayWidth".split(" "),
);
const v2Config = resolve(repositoryRoot, "packages/ui/tsconfig.json");

/** Every recipe file by its name without `.tsx`, with its full text. */
export function recipeSources(): Record<string, string> {
  const directory = resolve(repositoryRoot, recipesDirectory);
  return Object.fromEntries(
    readdirSync(directory)
      .filter((file) => file.endsWith(".tsx"))
      .sort()
      .map((file) => [file.slice(0, -".tsx".length), readFileSync(resolve(directory, file), "utf8")]),
  );
}

/** One prop of a part: its name, its type as written, whether it is required, and the first sentence of its TSDoc. */
export type PropRow = {
  name: string;
  type: string;
  required: boolean;
  description: string;
  /** The values of a prop that is a union of strings, also behind a named type. */
  values?: string[];
};

/**
 * The props of one part of `@k2b/ui/v2` (`Table`, `Pane.Split`) or of one exported object type (`Column`). Props every
 * variant of a union shares stand in `rows`; props only one variant takes stand in a group named by what selects it.
 */
export type PropsDoc = {
  name: string;
  /** `Table<T, Id>` for a generic component. */
  title: string;
  file: string;
  kind: "component" | "type";
  rows: PropRow[];
  /** Alternatives ("With `markdown`", "Or with `children`"): a prop required there is required only in its variant. */
  groups: { title: string; rows: PropRow[] }[];
};

export const firstSentence = (text: string) => {
  const paragraph =
    text
      .trim()
      .split(/\n\s*\n/)[0]
      ?.replace(/\s+/g, " ") ?? "";
  // The first end of a sentence that does not stand inside a quote ("… could not load. Your view …").
  for (const end of paragraph.matchAll(/[.!?]"?(?=\s+[A-Z(`"„]|$)/g)) {
    const sentence = paragraph.slice(0, end.index + end[0].length);
    if ((sentence.match(/"/g)?.length ?? 0) % 2 === 0) return sentence;
  }
  return paragraph;
};

/** The type of a prop as its author wrote it; a long object literal becomes the list of its keys. */
const typeText = (ts: TypeScript, symbol: ts.Symbol, checker: ts.TypeChecker, at: ts.Node) => {
  const declaration = symbol.valueDeclaration ?? symbol.declarations?.[0];
  const written =
    declaration && (ts.isPropertySignature(declaration) || ts.isPropertyDeclaration(declaration)) ? declaration.type : undefined;
  // `K extends "pareto" ? … : …` says nothing on the page of one chart; the checker has resolved it.
  const node = written && ts.isConditionalTypeNode(written) ? undefined : written;
  let text = node ? node.getText() : checker.typeToString(checker.getTypeOfSymbolAtLocation(symbol, at));
  text = text.replace(/\s+/g, " ").replace(/;\s*}/g, " }").trim();
  if (text.startsWith("{") && text.length > 48 && node && ts.isTypeLiteralNode(node)) {
    const keys = node.members.map((member) => {
      const name = member.name?.getText() ?? "";
      return member.questionToken ? `${name}?` : name;
    });
    text = `{ ${keys.filter(Boolean).join(", ")} }`;
  }
  return text;
};

type TypeScript = typeof ts;

const propRow = (ts: TypeScript, symbol: ts.Symbol, checker: ts.TypeChecker, at: ts.Node): PropRow => {
  const type = checker.getNonNullableType(checker.getTypeOfSymbolAtLocation(symbol, at));
  const values = type.isUnion() && type.types.every((member) => member.isStringLiteral()) ? type.types.map((member) => member.value) : [];
  return {
    name: symbol.getName(),
    type: typeText(ts, symbol, checker, at),
    required: (symbol.flags & ts.SymbolFlags.Optional) === 0,
    description: firstSentence(ts.displayPartsToString(symbol.getDocumentationComment(checker))),
    ...(values.length ? { values } : {}),
  };
};

const byRequired = (rows: PropRow[]) => [...rows.filter((row) => row.required), ...rows.filter((row) => !row.required)];

/** A prop a variant only names to forbid it (`rowKey?: undefined`) is no prop of that variant. */
const forbidden = (row: PropRow) => row.type === "undefined" || row.type === "never";

/**
 * Rows of an object type. A union, also one inside an intersection (`Base & (Keyed | Plain)`), becomes the props every
 * variant shares plus one group per variant with the props of its own, named by the props it requires.
 */
const describeProps = (ts: TypeScript, type: ts.Type, checker: ts.TypeChecker, at: ts.Node) => {
  const propsOf = (member: ts.Type) => checker.getPropertiesOfType(checker.getApparentType(member));
  const parts = type.isIntersection() ? type.types : [type];
  const variantsPart = parts.find((part) => part.isUnion());
  const base = parts.filter((part) => part !== variantsPart).flatMap(propsOf);
  const allowed = (props: readonly ts.Symbol[]) => props.filter((prop) => !forbidden(propRow(ts, prop, checker, at)));
  const variants = variantsPart?.isUnion() ? variantsPart.types.map((variant) => allowed(propsOf(variant))) : [];
  // A prop is shared only when every variant has it the same way (type and requiredness); `label` that a button with
  // words may add but a button without words requires stands in each variant instead.
  const same = (a: ts.Symbol, b: ts.Symbol) => {
    const [left, right] = [propRow(ts, a, checker, at), propRow(ts, b, checker, at)];
    return left.type === right.type && left.required === right.required;
  };
  const sharedByVariants =
    variants[0]?.filter((prop) =>
      variants.every((variant) => variant.some((other) => other.getName() === prop.getName() && same(prop, other))),
    ) ?? [];
  const shared = [...base, ...sharedByVariants];
  const sharedNames = new Set(shared.map((prop) => prop.getName()));
  const rows = (props: readonly ts.Symbol[]) => byRequired(allowed(props).map((prop) => propRow(ts, prop, checker, at)));
  const own = variants.map((variant) => rows(variant.filter((prop) => !sharedNames.has(prop.getName()))));
  const named = (found: PropRow[]) => found.map((row) => `\`${row.name}\``);
  const required = own.map((group) => named(group.filter((row) => row.required)));
  const groups = own
    .map((group, index) => {
      const selectors = required[index] ?? [];
      if (selectors.length) return { title: `with ${selectors.join(" and ")}`, rows: group };
      // It requires nothing itself: the one prop the others require tells it apart, or what only it has.
      const others = [...new Set(required.flat())];
      if (others.length === 1) return { title: `without ${others[0]}`, rows: group };
      const only = named(group.filter((row) => !own.some((other) => other !== group && other.some(({ name }) => name === row.name))));
      return { title: others.length || !only.length ? "with none of them" : `with ${only.join(" or ")}`, rows: group };
    })
    .filter((group) => group.rows.length > 0)
    // The variants are alternatives: one is given, never two. "With `markdown`", "Or with `children`".
    .map((group, index) => ({ ...group, title: index === 0 ? `W${group.title.slice(1)}` : `Or ${group.title}` }));
  return { rows: rows(shared), groups };
};

/** The props of every component of `@k2b/ui/v2` and its dotted parts, and the fields of every exported object type. */
export async function v2PropsTables(): Promise<Record<string, PropsDoc>> {
  // Loaded here, not at the top: the production bundle keeps TypeScript out (see build.ts) and never calls this.
  const ts: TypeScript = (await import("@typescript/typescript6")).default;
  const parsed = ts.getParsedCommandLineOfConfigFile(
    v2Config,
    { noEmit: true },
    { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} },
  );
  if (!parsed) throw new Error(`cannot read ${v2Config}`);
  const program = ts.createProgram({ rootNames: [v2Entry, ...chartEntries], options: parsed.options });
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(v2Entry);
  const module = source && checker.getSymbolAtLocation(source);
  if (!source || !module) throw new Error("the v2 entry is no module the type checker can read");
  const fileOf = (symbol: ts.Symbol) => {
    const declaration = symbol.valueDeclaration ?? symbol.declarations?.[0];
    return declaration ? relative(repositoryRoot, declaration.getSourceFile().fileName) : "";
  };
  const tables: Record<string, PropsDoc> = {};
  const component = (name: string, type: ts.Type, symbol: ts.Symbol, depth: number) => {
    // of several signatures the last one, which is also what `ComponentProps` reads
    const signature = type.getCallSignatures().at(-1);
    const parameter = signature?.getParameters()[0];
    if (signature && parameter) {
      const generic = signature.getTypeParameters()?.length
        ? `<${signature
            .getTypeParameters()!
            .map((p) => p.symbol.getName())
            .join(", ")}>`
        : "";
      tables[name] = {
        name,
        title: `${name}${generic}`,
        file: fileOf(symbol),
        kind: "component",
        ...describeProps(ts, checker.getTypeOfSymbolAtLocation(parameter, source), checker, source),
      };
    }
    if (depth >= 3) return;
    for (const part of type.getProperties())
      if (/^[A-Z]/.test(part.getName()))
        component(`${name}.${part.getName()}`, checker.getTypeOfSymbolAtLocation(part, source), part, depth + 1);
  };
  for (const exported of checker.getExportsOfModule(module)) {
    const name = exported.getName();
    if (!/^[A-Z]/.test(name)) continue;
    const symbol = exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
    if (symbol.flags & ts.SymbolFlags.Value) {
      component(name, checker.getTypeOfSymbolAtLocation(symbol, source), symbol, 0);
      continue;
    }
    // An exported object type such as `Column` or `NavItem`; the `…Props` types are the components above.
    if (name.endsWith("Props") || !(symbol.flags & (ts.SymbolFlags.TypeAlias | ts.SymbolFlags.Interface))) continue;
    const type = checker.getDeclaredTypeOfSymbol(symbol);
    if (type.getCallSignatures().length || !(type.flags & (ts.TypeFlags.Object | ts.TypeFlags.Union | ts.TypeFlags.Intersection))) continue;
    // A tuple such as `RowLines` has places, not props.
    if ((type.isUnion() ? type.types : [type]).some((member) => checker.isTupleType(member) || checker.isArrayType(member))) continue;
    if (checker.getPropertiesOfType(checker.getApparentType(type)).length === 0) continue;
    const parameters = (symbol.declarations?.[0] as ts.TypeAliasDeclaration | ts.InterfaceDeclaration | undefined)?.typeParameters;
    tables[name] = {
      name,
      title: parameters?.length ? `${name}<${parameters.map((p) => p.name.getText()).join(", ")}>` : name,
      file: fileOf(symbol),
      kind: "type",
      ...describeProps(ts, type, checker, source),
    };
  }
  for (const file of chartEntries) {
    const entry = program.getSourceFile(file);
    const found = entry && checker.getSymbolAtLocation(entry)?.exports?.get("default" as ts.__String);
    if (!entry || !found) throw new Error(`${file} has no default export`);
    const symbol = found.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(found) : found;
    component(basename(file, ".tsx"), checker.getTypeOfSymbolAtLocation(symbol, entry), symbol, 2);
  }
  for (const [name, table] of Object.entries(tables)) {
    if (!name.startsWith("Chart.")) continue;
    table.file = relative(repositoryRoot, chartEntries[0]!);
    // What one chart takes reads first; what every chart takes follows under a heading of its own.
    const common = table.rows.filter((row) => everyChart.has(row.name) && !row.required);
    table.rows = table.rows.filter((row) => !common.includes(row));
    table.groups.push({ title: "Every chart", rows: common });
  }
  return tables;
}

/** The file the production build writes beside `server.js` (see src/build.ts). */
export const referenceFile = "ui-v2-reference.json";

/** In a module with several iPad scenes, show a single function with the named imports it uses. */
async function sampleSources(file: string): Promise<Record<string, string>> {
  const ts: TypeScript = (await import("@typescript/typescript6")).default;
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const imports = source.statements.filter(ts.isImportDeclaration);
  const samples: Record<string, string> = {};
  for (const fn of source.statements.filter(ts.isFunctionDeclaration)) {
    if (!fn.name) continue;
    const identifiers = new Set<string>();
    const visit = (node: ts.Node) => {
      if (ts.isIdentifier(node)) identifiers.add(node.text);
      ts.forEachChild(node, visit);
    };
    visit(fn);
    const prelude = imports.flatMap((entry) => {
      const bindings = entry.importClause?.namedBindings;
      if (!bindings || !ts.isNamedImports(bindings)) return [];
      const names = bindings.elements.filter((name) => identifiers.has(name.name.text)).map((name) => name.getText(source));
      return names.length ? [`import { ${names.join(", ")} } from ${entry.moduleSpecifier.getText(source)};`] : [];
    });
    // The function name identifies the variant in the address. Each copied module has its own default export.
    const example = `export default function Example${source.text.slice(fn.name.end, fn.end)}`;
    samples[fn.name.text] = [...prelude, "", example].join("\n");
  }
  return samples;
}

/** The files the iPad examples run. Present self-contained samples without their other scenes. */
async function pwaSources(): Promise<Record<string, string>> {
  const directory = resolve(import.meta.dir, "../touch");
  const source: Record<string, string> = {};
  for (const file of readdirSync(directory).sort()) {
    if (!file.endsWith(".tsx")) continue;
    const path = resolve(directory, file);
    if (["forms.tsx", "feedback.tsx", "visit-samples.tsx"].includes(file)) {
      Object.assign(source, await sampleSources(path));
    } else source[file.slice(0, -4)] = readFileSync(path, "utf8");
  }
  return source;
}

/** The code of every example file, with its options left open (see `showcase/code/compile.ts`). */
async function showcaseTemplates(): Promise<Record<string, Template>> {
  const ts: TypeScript = (await import("@typescript/typescript6")).default;
  const directory = resolve(import.meta.dir, "../showcase/components");
  return Object.fromEntries(
    readdirSync(directory)
      .filter((file) => file.endsWith(".tsx"))
      .sort()
      .map((file) => {
        const name = file.slice(0, -".tsx".length);
        return [name, compileExample(ts, name, readFileSync(resolve(directory, file), "utf8"))];
      }),
  );
}

/** Everything the topic pages read from the repository, in one value the production build writes as JSON. */
export type UiV2Reference = {
  recipes: Record<string, string>;
  props: Record<string, PropsDoc>;
  pwa: Record<string, string>;
  showcases: Record<string, Template>;
};

export const uiV2Reference = async (): Promise<UiV2Reference> => ({
  recipes: recipeSources(),
  props: await v2PropsTables(),
  pwa: await pwaSources(),
  showcases: await showcaseTemplates(),
});
