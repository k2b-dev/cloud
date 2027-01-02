import { describe, expect, test } from "bun:test";
import { registerSsrTestPlugin } from "../../../../../../packages/ui/test/ssr-test-plugin";

// The topic pages of the UI section: every recipe file is registered, every finished topic keeps the fixed shape, and
// the Markdown twin that search and read_doc return carries the recipe's code and the generated props.
registerSsrTestPlugin(await import("../../ssr"));
const { recipeSource, v2Props } = await import("./build-results");
const { firstSentence } = await import("./build-time");
const { isRecipeName, recipeNames, recipeStates, resolveRecipeState } = await import("./recipes");
const { parseTopic, propsMarkdown, topicMarkdown, topicShapeProblems } = await import("./topic-markdown");
const { topics } = await import("./topics");
const { uiCatalogEntries } = await import("../catalog");
const { v1Pointer } = await import("./v1-pointers");

describe("recipes", () => {
  test("every screen has a home in exactly one topic and each child page has its own address", async () => {
    const { collections, chartLinks } = await import("../showcase/collections");
    const assigned = collections.flatMap((group) => group.examples.map((screen) => screen.recipe));
    expect(assigned.sort()).toEqual([...recipeNames].sort());
    const children = [
      ...chartLinks.map((link) => link.href),
      ...collections.flatMap(({ components, examplesHref }) => [...components.map((item) => item.href), examplesHref]),
    ];
    expect(new Set(children).size).toBe(children.length);
    for (const group of collections) {
      expect(group.examples.length).toBeGreaterThan(0);
      expect(group.components.length).toBeGreaterThan(0);
      for (const page of group.components) {
        expect(page.markdown).toContain("Prop | Type");
        expect(page.markdown).toContain(group.examplesHref);
      }
    }
  });
  test("every recipe file of the skill k2b-ui is one entry of recipes.ts", () => {
    const registered: string[] = [...recipeNames];
    expect(registered.sort()).toEqual(Object.keys(recipeSource).sort());
  });

  test("each recipe has one address and its own Markdown for search and read_doc", async () => {
    const { screens, screenLinks } = await import("./screens");
    expect(screens.map((screen) => screen.recipe).sort()).toEqual([...recipeNames].sort());
    for (const screen of screens) {
      expect(screen.href).toBe(`/en/ui/v2/screens/${screen.recipe}`);
      expect(screenLinks.some((link) => link.includes(`](${screen.href})`))).toBe(true);
      expect(screen.markdown).toContain(recipeSource[screen.recipe]!.trimEnd());
      expect(screen.markdown).not.toContain("<Example recipe=");
    }
  });

  test("every recipe names what it is in its first line", () => {
    for (const name of recipeNames) expect(recipeSource[name]).toMatch(/^\/\/ Recipe: /);
  });

  test("a name an object inherits is no recipe and no state", () => {
    for (const name of ["__proto__", "constructor", "toString", "hasOwnProperty"]) {
      expect(isRecipeName(name)).toBe(false);
      expect(resolveRecipeState("table", name)).toBeUndefined();
    }
  });

  test("the recipes of topic 2 offer their states", () => {
    expect(Object.keys(recipeStates("table"))).toEqual(["search", "empty", "loading", "failed", "paying"]);
    expect(Object.keys(recipeStates("list-detail"))).toEqual(["search", "closed", "loading"]);
    expect(Object.keys(recipeStates("list-keys"))).toEqual(["none", "deep"]);
    expect(Object.keys(recipeStates("table-expand"))).toEqual(["closed", "end"]);
    expect(Object.keys(recipeStates("article-table"))).toEqual([
      "grouped",
      "returns",
      "selected",
      "tiles",
      "readOnly",
      "paging",
      "pageError",
      "sortError",
      "initialError",
      "empty",
    ]);
    expect(Object.keys(recipeStates("receipt-table"))).toEqual(["sticky", "paging", "pageError", "sortError"]);
    expect(Object.keys(recipeStates("period-picker"))).toEqual(["open", "from", "until", "months", "report", "column"]);
    expect(Object.keys(recipeStates("editable-table"))).toEqual([
      "amount",
      "customer",
      "longText",
      "scrollText",
      "choice",
      "date",
      "locked",
      "computed",
      "conflict",
      "revoked",
      "retry",
      "grouped",
    ]);
    expect(Object.keys(recipeStates("filtered-table"))).toEqual([
      "threeColumns",
      "unfiltered",
      "grouped",
      "pending",
      "empty",
      "loading",
      "editor",
    ]);
  });
});

describe("topic pages", () => {
  test("there are the ten topics, in the order of the approved showcase", () => {
    expect(topics.map((topic) => topic.slug)).toEqual([
      "forms-and-input",
      "lists-and-tables",
      "actions-and-menus",
      "identity",
      "filter-sort-group",
      "states-and-notices",
      "frame",
      "dialogs-and-overlays",
      "record-and-detail",
      "content",
    ]);
  });

  test('each "Next" leads to the following topic, and the last one to the whole screens', () => {
    const next = (topic: (typeof topics)[number]) =>
      topic.parsed.sections
        .find((section) => section.kind === "next")
        ?.blocks.map((block) => (block.kind === "markdown" ? block.text : ""))
        .join("");
    topics.forEach((topic, index) => {
      expect(next(topic)).toContain(`(${topics[index + 1]?.href ?? "/en/ui/v2/screens"})`);
    });
  });

  for (const topic of topics)
    test(`${topic.slug} keeps the shape of a topic page`, () => {
      expect(topicShapeProblems(topic.parsed)).toEqual([]);
      expect(topic.summary.length).toBeGreaterThan(10);
      expect(topic.parts.length).toBeGreaterThan(0);
    });

  test("Lists and tables is finished and is the reference page", () => {
    const topic = topics.find((candidate) => candidate.slug === "lists-and-tables");
    expect(topic?.parsed.front.status).toBeUndefined();
    expect(topic?.parts).toEqual([
      "List",
      "VirtualList",
      "VirtualTableBody",
      "Row",
      "NowLine",
      "Pending",
      "Table",
      "Trees",
      "StatusRow",
      "Pane.Split",
      "Empty · Loading · Failed",
    ]);
  });

  test("a wrong shape is named", () => {
    const parsed = parseTopic("# Broken\n\nLead.\n\n## Parts\n\n### List\n\n## A table\n\nText.\n");
    expect(topicShapeProblems(parsed)).toEqual(
      expect.arrayContaining([
        '"A table" stands after a later section; the order is example, choice, parts, missing, rules, next',
        "no live example: an example section needs an <Example recipe=… />",
        "part List has no line that says what it is",
      ]),
    );
  });

  test("a placeholder that names no recipe or no part fails the build", () => {
    expect(() => parseTopic('# T\n\n## A\n\n<Example recipe="nothing" />\n')).toThrow('no recipe "nothing"');
    expect(() => parseTopic('# T\n\n## Parts\n\n### X\n\nLine.\n\n<Props of="Tabel" />\n')).toThrow("no part or type Tabel");
  });

  test("a name every object has is no part", () => {
    expect(() => parseTopic('# T\n\n## Parts\n\n### X\n\nLine.\n\n<Props of="toString" />\n')).toThrow("no part or type toString");
  });

  test("a placeholder inside a code block stays text", () => {
    const parsed = parseTopic('# T\n\nLead.\n\n## A\n\n```md\n<Example recipe="nothing" />\n```\n');
    expect(parsed.sections[0]?.blocks).toEqual([{ kind: "markdown", text: '```md\n<Example recipe="nothing" />\n```' }]);
  });
});

describe("the Markdown twin for search and read_doc", () => {
  const twin = topics.find((topic) => topic.slug === "lists-and-tables")?.markdown ?? "";

  test("replaces every placeholder", () => {
    expect(twin).not.toMatch(/^<(Example|Props)\b/m);
    expect(twin).not.toStartWith("---");
    expect(twin).toStartWith("\n# Lists and tables");
  });

  test("carries each recipe's path, states and whole file", () => {
    expect(twin).toContain("`packages/ui/skills/k2b-ui/recipes/table.tsx` (states: search, empty, loading, failed, paying)");
    expect(twin).toContain(`\`\`\`tsx\n${recipeSource.table?.trimEnd()}\n\`\`\``);
    expect(twin).toContain("`packages/ui/skills/k2b-ui/recipes/list-detail.tsx` (states: search, closed, loading)");
  });

  test("carries the props as tables, with a group per variant", () => {
    expect(twin).toContain("#### `Table<T, Id>` props");
    expect(twin).toContain("| `rows` (required) | `readonly T[]` | The rows. |");
    expect(twin).toContain("With `rowKey`:");
    expect(twin).toContain("| `rowKey` (required in this variant) | `(row: T) => string` | The stable key of a row. |");
    expect(twin).toContain("#### `Column<T, Id>` props");
    expect(twin).toContain("#### `Pane.Split` props");
  });

  test("escapes the bars of union types inside table cells", () => {
    expect(twin).toContain('`"start" \\| "end"`');
  });

  test("a code fence in a recipe never ends the twin's code block", () => {
    expect(topicMarkdown('# T\n\nLead.\n\n## A\n\n<Example recipe="table" />\n')).toContain("```tsx\n");
  });
});

describe("generated props", () => {
  test("Table carries every prop with its TSDoc sentence", () => {
    const table = v2Props.Table;
    expect(table?.title).toBe("Table<T, Id>");
    expect(table?.file).toBe("packages/ui/src/v2/content.tsx");
    expect(table?.rows.filter((row) => !row.description).map((row) => row.name)).toEqual([]);
    expect(table?.rows.slice(0, 2).every((row) => row.required)).toBe(true);
    expect(table?.groups.map((group) => group.title)).toEqual(["With `rowKey`"]);
  });

  test("virtual lists and query paging have generated API coverage", () => {
    const list = v2Props.VirtualList;
    expect(list?.rows.map((row) => row.name)).toEqual(expect.arrayContaining(["items", "rowKey", "paging", "restoreKey"]));
    // a row comes from `children` or from `row`, one of the two
    expect(list?.groups.map((group) => group.title)).toEqual(["With `children`", "Or with `row`"]);
    expect(list?.groups.map((group) => group.rows.map((row) => row.name))).toEqual([["children"], ["row"]]);
    expect(v2Props.Table?.rows.map((row) => row.name)).toEqual(expect.arrayContaining(["virtual", "paging"]));
    for (const name of ["VirtualList", "VirtualOptions", "VirtualPaging", "RowsHandle"])
      expect(topics.find((topic) => topic.slug === "lists-and-tables")?.markdown).toContain(`#### \`${v2Props[name]?.title}\``);
  });

  test("a union of props shows its variants as alternatives, each required only within its variant", () => {
    const prose = v2Props.Prose;
    if (!prose) throw new Error("Prose has no generated props");
    // what both variants take stands once, before them, and is never required
    expect(prose.rows.map((row) => `${row.name}${row.required ? "!" : ""}`)).toEqual(["compact"]);
    expect(prose.groups.map((group) => group.title)).toEqual(["With `markdown`", "Or with `children`"]);
    expect(prose.groups.flatMap((group) => group.rows.map((row) => row.name))).not.toContain("compact");
    const twin = propsMarkdown(prose);
    expect(twin).toContain("| `compact` |");
    expect(twin.indexOf("| `compact` |")).toBeLessThan(twin.indexOf("With `markdown`:"));
    expect(twin).toContain("With `markdown`:");
    expect(twin).toContain("Or with `children`:");
    expect(twin).toContain("| `markdown` (required in this variant) |");
    expect(twin).not.toContain("(required) |");
  });

  test("a prop whose requiredness differs between variants stands in each variant", () => {
    const rows = (name: string) => {
      const doc = v2Props[name];
      if (!doc) throw new Error(`${name} has no generated props`);
      return {
        shared: doc.rows.map((row) => row.name),
        groups: doc.groups.map((group) => [group.title, group.rows.map((row) => `${row.name}${row.required ? "!" : ""}`)]),
      };
    };
    // a button with words may add a label; without words its label is required
    const button = rows("Button");
    expect(button.shared).not.toContain("label");
    expect(button.groups).toEqual([
      ["With `children`", ["children!", "label"]],
      ["Or with `label`", ["label!"]],
    ]);
    // a target with an address may also call onOpen; without one, onOpen is required
    const target = rows("OpenTarget");
    expect(target.shared).toEqual([]);
    expect(target.groups).toEqual([
      ["With `href`", ["href!", "onNavigate", "onOpen"]],
      ["Or with `onOpen`", ["onOpen!"]],
    ]);
    // the Markdown twin says the same
    const buttonDoc = v2Props.Button;
    if (!buttonDoc) throw new Error("Button has no generated props");
    const twin = propsMarkdown(buttonDoc);
    expect(twin).toContain("Or with `label`:");
    expect(twin).toContain("| `label` (required in this variant) |");
  });

  test("a variant that requires nothing is named by what tells it apart", () => {
    const titles = (name: string) => v2Props[name]?.groups.map((group) => group.title);
    expect(titles("Choice")).toEqual(["Without `multiple`", "Or with `multiple`"]);
    expect(v2Props.Choice?.rows.map((row) => row.name)).toEqual(["name", "options", "id", "label", "disabled", "inline", "wide"]);
    // both variants only offer something
    expect(titles("ChoiceDetailedOption")).toEqual(["With `end`", "Or with `picture`"]);
  });

  test("a tuple type has places, not props", () => {
    expect(v2Props.RowLines).toBeUndefined();
    expect(v2Props.TwoActions).toBeUndefined();
  });

  test("the first sentence never ends inside a quote", () => {
    expect(firstSentence('What failed, such as "Nichts geladen. Die Ansicht bleibt." Then more.')).toBe(
      'What failed, such as "Nichts geladen. Die Ansicht bleibt."',
    );
    expect(firstSentence("One. Two.")).toBe("One.");
  });

  test("dotted parts and object types have props of their own", () => {
    expect(v2Props["Pane.Split"]?.kind).toBe("component");
    expect(v2Props.Column?.kind).toBe("type");
  });
});

describe("v1 pages", () => {
  test("each starts with a pointer to its v2 topic", () => {
    const hrefs = new Set(topics.map((topic) => topic.href));
    for (const entry of uiCatalogEntries) {
      const pointer = v1Pointer(entry);
      expect(pointer).toStartWith("> **v1 (existing).**");
      expect(hrefs.has(pointer.match(/\]\(([^)]+)\)/)?.[1] ?? "")).toBe(true);
    }
  });
});
