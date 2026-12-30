import { expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderMarkdownInfoBlock } from "@k2b/ui";

// The icon font comes from `@tabler/icons-webfont` in @k2b/ui, the single drawings from `@tabler/icons` here. A later
// version of Tabler draws some icons again, so both must be the same version or one icon has two shapes.
const manifest = async (specifier: string, from: string): Promise<{ version: string }> =>
  JSON.parse(await readFile(Bun.resolveSync(`${specifier}/package.json`, from), "utf8"));
const uiRoot = dirname(Bun.resolveSync("@k2b/ui/package.json", import.meta.dir));
const outline = join(dirname(Bun.resolveSync("@tabler/icons/package.json", import.meta.dir)), "icons/outline");

test("the icon font and the single drawings are the same version of Tabler", async () => {
  expect((await manifest("@tabler/icons-webfont", uiRoot)).version).toBe((await manifest("@tabler/icons", import.meta.dir)).version);
});

test("the icon font has every outline icon that Tabler draws", async () => {
  const sheet = await readFile(fileURLToPath(import.meta.resolve("@k2b/ui/icons/tabler.css")), "utf8");
  const shipped = new Set([...sheet.matchAll(/\.ti-([a-z0-9-]+):before/g)].map((match) => match[1]!));
  const drawn = (await readdir(outline)).map((file) => file.slice(0, -".svg".length));
  expect(drawn.length).toBeGreaterThan(5000);
  expect(drawn.filter((name) => !shipped.has(name))).toEqual([]);
});

test.each([
  ["note", "note"],
  ["info", "info-circle"],
  ["success", "circle-check"],
  ["warning", "alert-triangle"],
  ["danger", "alert-octagon"],
] as const)("the %s box in Markdown shows the current drawing of %s", async (type, icon) => {
  const paths = (svg: string) => [...svg.matchAll(/ d="([^"]+)"/g)].map((match) => match[1]!);
  const [canvas, ...drawing] = paths(await readFile(join(outline, `${icon}.svg`), "utf8"));
  // Some versions start with a transparent path for the whole canvas.
  expect(paths(renderMarkdownInfoBlock({ type, bodyHtml: "" }))).toEqual(canvas === "M0 0h24v24H0z" ? drawing : [canvas!, ...drawing]);
});
