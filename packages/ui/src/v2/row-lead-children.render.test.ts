import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import ts from "@typescript/typescript6";
import postcss from "postcss";
import selectorParser, { type Selector } from "postcss-selector-parser";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

// v2.css asks whether a row's lead holds anything by naming each part a lead can hold, one argument of the `:has()` per
// part, never `> *`, which WebKit asks again for every node any page inserts (#5652). The list only says the same as
// `> *` while it names every part @k2b/ui puts into `.k2-row-lead`, an inner part no other markup writes
// (v2-part-classes). These tests read every place in the v2 sources that renders a lead, follow its children through
// `Show`, `For`, `Switch` and `Match`, and fail on a child the list does not name.

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-row-lead-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

/** The root class of each component that a lead holds, checked against its rendered markup below. */
const ROOTS: Record<string, string> = { Icon: "k2-icon", Dot: "k2-dot", Avatar: "k2-av", Mark: "k2-mk", MarkCheck: "k2-mark" };
const FLOW = new Set(["Show", "For", "Index", "Switch", "Match"]);

/** The classes each `:has()` names after `.k2-row-lead >`, one list per `:has()` that names more than one. */
const cssLists = (): string[][] => {
  const lists: string[][] = [];
  postcss.parse(readFileSync(resolve(import.meta.dir, "v2.css"), "utf8")).walkRules((rule) => {
    selectorParser((selectors) => {
      selectors.walkPseudos((pseudo) => {
        if (pseudo.value !== ":has") return;
        const named = (pseudo.nodes as Selector[]).flatMap((argument) => {
          const text = String(argument).trim();
          const match = text.match(/:where\(\.k2-row-lead\) > \.([a-z0-9-]+)$/);
          return match ? [match[1]!] : [];
        });
        // one part alone (`:has(> .k2-row-lead > .k2-tick)`) asks for that part, not whether the lead holds anything
        if (named.length > 1) lists.push(named);
      });
    }).processSync(rule.selector);
  });
  return lists;
};

type Child = { file: string; line: number; component?: string; classes?: string[] };

/** Every child the v2 sources put into an element of class `k2-row-lead`, through control flow. */
const leadChildren = (): Child[] => {
  const found: Child[] = [];
  const files = readdirSync(import.meta.dir).filter((name) => name.endsWith(".tsx") && !name.includes(".test."));
  for (const name of files) {
    const source = ts.createSourceFile(
      name,
      readFileSync(resolve(import.meta.dir, name), "utf8"),
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX,
    );
    const line = (node: ts.Node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    const tagOf = (node: ts.JsxElement | ts.JsxSelfClosingElement) =>
      ts.isJsxElement(node) ? node.openingElement : (node as ts.JsxSelfClosingElement);
    const classLiterals = (node: ts.JsxElement | ts.JsxSelfClosingElement): string[] => {
      const attribute = tagOf(node).attributes.properties.find(
        (property): property is ts.JsxAttribute => ts.isJsxAttribute(property) && property.name.getText(source) === "class",
      );
      const words: string[] = [];
      const visit = (child: ts.Node) => {
        if (ts.isStringLiteralLike(child)) words.push(...child.text.split(/\s+/).filter((word) => word.startsWith("k2-")));
        ts.forEachChild(child, visit);
      };
      if (attribute?.initializer) visit(attribute.initializer);
      return words;
    };
    const holdsJsx = (node: ts.Node): boolean =>
      ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node) || ts.forEachChild(node, holdsJsx) === true;
    /** The elements a node puts in place: JSX found in expressions, and through the control-flow components. */
    const children = (node: ts.Node) => {
      if (ts.isJsxText(node)) {
        if (node.text.trim()) found.push({ file: name, line: line(node), classes: [] });
        return;
      }
      // an expression without JSX (`{props.lead}`, `{render()}`) puts something this cannot see: an unknown child
      if (ts.isJsxExpression(node) && node.expression && !holdsJsx(node.expression)) {
        found.push({ file: name, line: line(node), classes: [] });
        return;
      }
      if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
        const tag = tagOf(node).tagName.getText(source);
        if (FLOW.has(tag)) {
          for (const attribute of tagOf(node).attributes.properties)
            if (ts.isJsxAttribute(attribute) && attribute.name.getText(source) === "fallback" && attribute.initializer)
              children(attribute.initializer);
          if (ts.isJsxElement(node)) node.children.forEach(children);
        } else if (/^[A-Z]/.test(tag)) found.push({ file: name, line: line(node), component: tag });
        else found.push({ file: name, line: line(node), classes: classLiterals(node) });
        return;
      }
      if (ts.isJsxFragment(node)) {
        node.children.forEach(children);
        return;
      }
      ts.forEachChild(node, children);
    };
    const visit = (node: ts.Node) => {
      if (ts.isJsxElement(node) && classLiterals(node).includes("k2-row-lead")) node.children.forEach(children);
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return found;
};

test("every :has() that asks whether a lead holds anything names the same parts", () => {
  const lists = cssLists().map((list) => [...list].sort().join(" "));
  expect(lists.length).toBeGreaterThanOrEqual(18);
  expect(new Set(lists).size).toBe(1);
});

test("the list names every part the v2 sources put into a row's lead, and only those", () => {
  const named = new Set(cssLists()[0]);
  const children = leadChildren();
  // Row, its loading rows and the digest and activity entries
  expect(new Set(children.map((child) => child.file))).toEqual(new Set(["content.tsx", "components.tsx", "states.tsx"]));
  const unknown = children.filter((child) =>
    child.component ? !(child.component in ROOTS) || !named.has(ROOTS[child.component]!) : !child.classes?.some((word) => named.has(word)),
  );
  expect(unknown).toEqual([]);
  const used = new Set(
    children.flatMap((child) => (child.component ? [ROOTS[child.component]!] : (child.classes ?? []).filter((word) => named.has(word)))),
  );
  expect([...named].filter((word) => !used.has(word))).toEqual([]);
});

test("each component a lead holds renders its root with the class the list names", async () => {
  const { Avatar, Dot, Icon, Mark } = await import("./index");
  const { MarkCheck } = await import("./controls");
  const rendered: Record<string, string> = {
    Icon: renderToString(() => createComponent(Icon, { name: "folder" })),
    Dot: renderToString(() => createComponent(Dot, { status: "new" })),
    Avatar: renderToString(() => createComponent(Avatar, { name: "Alex Turner" })),
    Mark: renderToString(() => createComponent(Mark, { icon: "folder" })),
    MarkCheck: renderToString(() => createComponent(MarkCheck, { label: "Select", checked: false, onChange: () => {} })),
  };
  for (const [component, html] of Object.entries(rendered)) {
    const first = html.match(/^(?:<!--[^>]*-->)*<[a-z]+[^>]*\bclass="([^"]*)"/)?.[1]?.split(/\s+/) ?? [];
    expect({ component, root: first.includes(ROOTS[component]!) }).toEqual({ component, root: true });
  }
});
