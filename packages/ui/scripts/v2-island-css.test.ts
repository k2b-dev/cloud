import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { MAX_EMPTY, transparentIslands } from "./v2-island-css";
import { v2Parts } from "./v2-parts";

const W = ":where(solid-island,solid-client)";
const E = ":where(solid-island:empty,solid-client:empty)";

describe("transparentIslands", () => {
  test("simple alternative classes index the subject without changing the weight of the selector", () => {
    const parts = new Set(["k2-lead"]);
    expect(transparentIslands(".k2-row > :is(.k2-lead, .k2-mark):hover::before{x:1}", parts)).toBe(
      `.k2-row>.k2-lead:hover::before,\n.k2-row>.k2-mark:hover::before,\n.k2-row>${W}>.k2-mark:hover::before{x:1}`,
    );
    // Splitting the mixed list would make the tag less specific. Ancestors and the zero weight of :where also stay intact.
    expect(transparentIslands(":is(.a, .b) :is(.c, input){x:1}")).toBe(":is(.a,.b) :is(.c,input){x:1}");
    expect(transparentIslands(".a :where(.b, .c){x:1}")).toBe(".a :where(.b,.c){x:1}");
  });

  test("each class in a sibling list can be indexed, also on the left inside a generated :has()", () => {
    const css = transparentIslands(":is(.a, .b) + :is(.c, .d){x:1}");
    for (const right of [".c", ".d"]) {
      expect(css).toContain(`:is(.a,.b)+${right}`);
      expect(css).toContain(`${W}:has(>.a:where(:last-child),>.b:where(:last-child))+${right}`);
    }
    expect(css).not.toContain(":has(>:is(");
    expect(css).not.toContain(":is(.c,.d)");
    expect(transparentIslands(":is(.a, .b) ~ .c{x:1}")).toContain(`${W}:has(>.a,>.b)~.c`);
    expect(transparentIslands(":is(.a, input) + .c{x:1}")).toContain(":has(>:is(.a,input):where(:last-child))");
    expect(transparentIslands(":is(.a, .b):hover + .c{x:1}")).toContain(":has(>:is(.a,.b):hover:where(:last-child))");
    expect(transparentIslands(".a:has(:focus-visible) :is(.b,.c){x:1}")).toContain(":is(.b,.c)");
  });

  test("a scope's roots and limits also hold through one wrapper", () => {
    // a bar whose root crosses a wrapper still starts its scope; a limit with no relation stays as it is, and `:scope`,
    // naming nothing a wrapper could be, is kept off the wrapper as any such compound
    expect(transparentIslands("@scope (.k2-ui .a > .b) to ([popover]) { :scope .c{x:1} }")).toBe(
      `@scope (.k2-ui .a>.b, .k2-ui .a>${W}>.b) to ([popover]) { :scope:where(:not(solid-island):not(solid-client)) .c{x:1} }`,
    );
    // a prelude with only a limit, or none, is valid CSS too
    expect(transparentIslands("@scope to (.a > .b) { .c{x:1} }")).toBe(`@scope to (.a>.b, .a>${W}>.b) { .c{x:1} }`);
    expect(transparentIslands("@scope { .c{x:1} }")).toBe("@scope { .c{x:1} }");
    // a parenthesis or an escaped quote inside a string is no part of the prelude's structure; `to` in any case
    expect(transparentIslands('@scope ([title="a\\")"] > .a) TO (.b) { .c{x:1} }')).toBe(
      `@scope ([title="a\\")"]>.a, [title="a\\")"]>${W}>.a) to (.b) { .c{x:1} }`,
    );
  });

  test("a child relation also holds through one wrapper", () => {
    // a list of whole selectors, one per way: a browser sorts each by its subject, which one `:is()` around them hides
    expect(transparentIslands(".k2-ui .a > .b{x:1}")).toBe(`.k2-ui .a>.b,\n.k2-ui .a>${W}>.b{x:1}`);
  });

  test("a sibling relation holds with either side, or both, in a wrapper", () => {
    const later = [`.a~.b`, `.a~${W}>.b`, `${W}:has(>.a)~.b`, `${W}:has(>.a)~${W}>.b`];
    expect(transparentIslands(".a ~ .b{x:1}")).toBe(`${later.join(",\n")}{x:1}`);
    // `+` keeps first and last in the wrapper, and steps over up to MAX_EMPTY empty wrappers, never over content
    const pairs = [
      [".a", ".b"],
      [".a", `${W}>.b:where(:first-child)`],
      [`${W}:has(>.a:where(:last-child))`, ".b"],
      [`${W}:has(>.a:where(:last-child))`, `${W}>.b:where(:first-child)`],
    ];
    const next = pairs.flatMap(([left, right]) => [0, 1, 2, 3].map((gap) => `${left}+${`${E}+`.repeat(gap)}${right}`));
    expect(MAX_EMPTY).toBe(3);
    expect(transparentIslands(".a + .b{x:1}")).toBe(`${next.join(",\n")}{x:1}`);
    // two parts of one primitive, marked as such, step over none
    const marked = pairs.map(([left, right]) => `${left}+${right}`);
    expect(transparentIslands("/* one primitive: a and b */.a + .b{x:1}")).toBe(`/* one primitive: a and b */${marked.join(",\n")}{x:1}`);
  });

  test("two sibling relations in a row fail the build", () => {
    expect(() => transparentIslands(".a + .b + .c{x:1}")).toThrow("two sibling relations");
    expect(() => transparentIslands(".a ~ .b ~ .c{x:1}")).toThrow("two sibling relations");
    // the S of `:nth-last-child(1 of S)`: one compound per alternative
    expect(() => transparentIslands(".a:nth-last-child(1 of .b > .c){x:1}")).toThrow("a combinator in the S");
    expect(() => transparentIslands(".a:nth-last-child(1 of :not(:last-child)){x:1}")).toThrow(":last-child in the S");
  });

  test("first and last child count the wrapper's place and skip empty wrappers; a pseudo-element stays at the end", () => {
    const last = `:nth-last-child(1 of :not(${E}))`;
    expect(transparentIslands(".b:last-child::after{x:1}")).toBe(`.b${last}:where(:not(${W}>*),${W}${last}>*)::after{x:1}`);
  });

  test("a compound without a class never matches the wrapper itself, an argument's subject is left to its compound", () => {
    expect(transparentIslands(".a > *{x:1}")).toBe(
      ".a>*:where(:not(solid-island):not(solid-client)),\n.a>:where(solid-island,solid-client)>*:where(:not(solid-island):not(solid-client)){x:1}",
    );
    expect(transparentIslands(".a:not(:hover){x:1}")).toBe(".a:not(:hover){x:1}");
  });

  test("inside :has() first and last child count the wrapper's place, but skip no empty wrapper", () => {
    // skipping would make WebKit check the :has() again on every change of the page (island-css-cost.browser.test.ts)
    const first = `:first-child:where(:not(${W}>*),${W}:first-child>*)`;
    expect(transparentIslands(".p:has(> .i:first-child){x:1}")).toBe(`.p:has(>.i${first},>${W}>.i${first}){x:1}`);
    // also inside a :not() inside :has()
    const seam = transparentIslands(".p:has(+ .s:not(:last-child)){x:1}");
    expect(seam).toContain(`.s:not(:last-child:where(:not(${W}>*),${W}:last-child>*))`);
    expect(seam).not.toContain(":nth-last-child");
  });

  test(":has() looks through a wrapper below its anchor", () => {
    expect(transparentIslands(".r:has(> .l){x:1}")).toBe(`.r:has(>.l,>${W}>.l){x:1}`);
    // never past the anchor's own wrapper: `W:has(~ …)` would restyle the whole island on every change in it
    expect(transparentIslands(".b:has(~ .c){x:1}")).toBe(`.b:has(~.c,~${W}>.c){x:1}`);
  });

  test(":has() keeps each descendant path relative and its last class visible to the browser", () => {
    expect(transparentIslands(".p:has(.a > .b){x:1}")).toBe(`.p:has(.a>.b,.a>${W}>.b){x:1}`);
    expect(transparentIslands(".p:has(> .first .a > .b){x:1}")).toBe(`.p:has(>.first .a>.b,>.first .a>${W}>.b,>${W}>.first .a>.b){x:1}`);
  });

  test("the last of some siblings counts like the last child: the wrapper's place, and empty wrappers count as none", () => {
    const last = `:nth-last-child(1 of :is(:not([popover])):not(${E}))`;
    expect(transparentIslands(".a > .b:nth-last-child(1 of :not([popover])){x:1}")).toBe(
      `.a>.b${last}:where(:not(${W}>*),${W}${last}>*),\n.a>${W}>.b${last}:where(:not(${W}>*),${W}${last}>*){x:1}`,
    );
  });

  test("a rule without a relation, an at-rule and keyframes stay as written", () => {
    const css = "@media (width < 1024px){.k2-ui .a{x:1}}@keyframes k{from{x:0}to{x:1}}";
    expect(transparentIslands(css)).toBe(css);
  });

  test("a form that cannot see through a wrapper fails, except on placeholders", () => {
    expect(() => transparentIslands(".a > .b:nth-child(2){x:1}")).toThrow(":nth-child");
    expect(() => transparentIslands(".a:empty{x:1}")).toThrow(":empty");
    expect(() => transparentIslands(".a:has(> .b + .c){x:1}")).toThrow("sibling relation inside :has()");
    expect(() => transparentIslands(".a:has(> :is(.b + .c)){x:1}")).toThrow("sibling relation inside :has()");
    expect(() => transparentIslands(".a:has(> .x) + .b{x:1}")).toThrow(":has() before a sibling relation");
    expect(() => transparentIslands(".a > .b:\\66 irst-child{x:1}")).toThrow("escaped pseudo-class");
    expect(transparentIslands(".k2-lookup-skel > .k2-skel:nth-child(2){x:1}")).toContain(":nth-child(2)");
  });

  test("an inner part of a primitive is never in a wrapper: no way through one to it, from it or for its place", () => {
    const parts = new Set(["k2-lead", "k2-main"]);
    // a child relation to a part: as written; to anything else: also through a wrapper
    expect(transparentIslands(".k2-row > .k2-lead{x:1}", parts)).toBe(".k2-row>.k2-lead{x:1}");
    expect(transparentIslands(".k2-row:has(> .k2-lead){x:1}", parts)).toBe(".k2-row:has(>.k2-lead){x:1}");
    // between two parts only empty wrappers: an app's slot between them may hold islands that render nothing
    expect(transparentIslands(".k2-lead + .k2-main{x:1}", parts)).toBe(
      [0, 1, 2, 3].map((gap) => `.k2-lead+${`${E}+`.repeat(gap)}.k2-main`).join(",\n") + "{x:1}",
    );
    // a part beside app content: only the app's side may be in a wrapper
    expect(transparentIslands(".k2-x ~ .k2-main{x:1}", parts)).toBe(`.k2-x~.k2-main,\n${W}:has(>.k2-x)~.k2-main{x:1}`);
    expect(transparentIslands(".k2-lead ~ .k2-x{x:1}", parts)).toBe(`.k2-lead~.k2-x,\n.k2-lead~${W}>.k2-x{x:1}`);
    // so it may ask about its own content before a sibling relation; an app's part there still fails (above)
    expect(transparentIslands("/* one primitive: slots */.k2-lead:has(> .k2-x) + .k2-main{x:1}", parts)).toBe(
      `/* one primitive: slots */.k2-lead:has(>.k2-x,>${W}>.k2-x)+.k2-main{x:1}`,
    );
    // its place among its siblings skips empty wrappers, but it never needs a wrapper's place
    expect(transparentIslands(".k2-row > .k2-lead:last-child{x:1}", parts)).toBe(`.k2-row>.k2-lead:nth-last-child(1 of :not(${E})){x:1}`);
    // a part in `:where()` (its weight kept out) is still the part; a list of selectors in `:where()` or `:is()` is not
    expect(transparentIslands(".k2-row:has(> :where(.k2-lead) > .k2-x){x:1}", parts)).toBe(
      `.k2-row:has(>:where(.k2-lead)>.k2-x,>:where(.k2-lead)>${W}>.k2-x){x:1}`,
    );
    expect(transparentIslands(".k2-row:has(> :where(.k2-lead, .k2-x) > .k2-y){x:1}", parts)).toContain(`>${W}>:where(.k2-lead,.k2-x)`);
  });

  // A browser moves every element but these out of a table, and a wrapper with it. A place that skips empty wrappers made
  // Chromium style all rows of a long table again at each step of a scroll (#7612).
  test("a part of a table has no wrapper beside it: every relation to it and its place stay as written", () => {
    for (const css of [
      ".k2-table > tbody > tr:last-child > td{x:1}",
      ".k2-table > :is(thead, tbody) > tr > :is(td, th):first-child{x:1}",
      ".k2-table td:not(:where(:first-child, [data-a])){x:1}",
      ".k2-table tr + tr > td{x:1}",
      ".k2-table tr:has(+ tr[data-a]) > td{x:1}",
    ])
      expect(transparentIslands(css)).toBe(css.replaceAll(/ ?([>+,]) ?/g, "$1"));
    expect(transparentIslands("tr:nth-last-child(1 of [data-a]) > td{x:1}")).toBe("tr:nth-last-child(1 of :is([data-a]))>td{x:1}");
    // the table itself and what stands in a cell may be in a wrapper
    expect(transparentIslands(".a > table > tbody{x:1}")).toBe(`.a>table>tbody,\n.a>${W}>table>tbody{x:1}`);
    expect(transparentIslands("td > .b:first-child{x:1}")).toContain(`td>${W}>.b:nth-child(1 of :not(${E}))`);
  });

  test("an :is() or :where() whose every selector names something never matches the wrapper itself", () => {
    expect(transparentIslands(".a :where(.b, [data-c]){x:1}")).toBe(".a :where(.b,[data-c]){x:1}");
    expect(transparentIslands(".a :where(.b, *){x:1}")).toContain(":where(:not(solid-island):not(solid-client))");
  });

  test("the inner parts are the classes v2's components put inside their own elements, never a component's root", () => {
    const parts = v2Parts();
    for (const part of ["k2-seam", "k2-scroll", "k2-row-lead", "k2-bar-start", "k2-bar-end", "k2-ws-main", "k2-sh"])
      expect(parts).toContain(part);
    for (const root of ["k2-btn", "k2-row", "k2-pane", "k2-sec", "k2-bar", "k2-icon", "k2-ui", "k2-t-meta"])
      expect(parts).not.toContain(root);
  });

  // The guard of the source: a new rule in v2.css that an island would break fails here and in the build.
  test("every rule of v2.css sees through a wrapper", () => {
    const source = readFileSync(resolve(import.meta.dir, "../src/v2/v2.css"), "utf8");
    expect(() => transparentIslands(source, v2Parts())).not.toThrow();
  });
});
