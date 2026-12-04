import { afterAll, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { renderToString } from "solid-js/web";
import { transform } from "../../packages/ssr/src/transform";
import { makeTempRoot } from "../../packages/ssr/test/temp-root";
import { islandProps } from "./island-props";

const root = makeTempRoot(".island-props-fixture-");
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** A page rendered through the real `@k2b/ssr` transform: one island and one client component with `props` each. */
const render = async (props: string) => {
  writeFileSync(join(root, "Probe.island.tsx"), "export default (props) => props.children;");
  writeFileSync(join(root, "Late.client.tsx"), "export default () => null;");
  const page = join(root, "Page.tsx");
  const source = `import Probe from "./Probe.island";\nimport Late from "./Late.client";\nexport default () => <main><Probe {...${props}}><p>server</p></Probe><Late {...${props}} /></main>;`;
  writeFileSync(join(root, "Page.js"), await transform(source, page, "ssr", true, root));
  const { default: Page } = await import(`${join(root, "Page.js")}?${Bun.hash(props)}`);
  return renderToString(() => Page());
};

test("reads each island's props where @k2b/ssr writes them and counts the bytes the HTML carries", async () => {
  const props = { title: "</p><!-- -->ä", rows: [1, 2, 3], at: new Date(0) };
  const html = await render(`{ title: "</p><!-- -->ä", rows: [1, 2, 3], at: new Date(0) }`);
  const { islands, total } = islandProps(html);
  expect(islands.map(({ tag, file, props }) => ({ tag, file, props }))).toEqual([
    { tag: "solid-island", file: "Probe.island.tsx", props },
    { tag: "solid-client", file: "Late.client.tsx", props },
  ]);
  const comment = /<!--ssr-props:([^>]*)-->/.exec(html)?.[1] ?? "";
  // the bytes are the text as the transform wrote it, `>` escaped; `ä` counts two bytes
  expect(comment).toContain("\\u003e");
  expect(islands.map((island) => island.bytes)).toEqual([Buffer.byteLength(comment), Buffer.byteLength(comment)]);
  expect(total).toBe(2 * Buffer.byteLength(comment));
});

test("a wrapper without props still carries its comment, so its few bytes count", async () => {
  const { islands, total } = islandProps(await render("{}"));
  expect(islands).toHaveLength(2);
  expect(total).toBeGreaterThan(0);
});

test("fails instead of measuring 0 bytes when it cannot find props as @k2b/ssr writes them", () => {
  // no islands at all: a budget would measure nothing
  expect(() => islandProps("<main><p>static</p></main>")).toThrow("No island wrapper");
  // the former attribute format
  expect(() => islandProps(`<solid-island data-id="a" data-props="{&quot;x&quot;:1}"><p>x</p></solid-island>`)).toThrow(
    'Island wrapper without its <!--ssr-props:…--> comment as first child: <solid-island data-id="a">',
  );
  // a comment after the first element is not the wrapper's props, as mount() reads them
  expect(() => islandProps(`<solid-island data-id="b"><p>x</p><!--ssr-props:{}--></solid-island>`)).toThrow("Island wrapper without its");
  expect(() => islandProps(`<main><!--ssr-props:{"t":0}--></main>`)).toThrow("outside an island wrapper");
  expect(() => islandProps(`<solid-island data-id="c"><!--ssr-props:--></solid-island>`)).toThrow();
});
