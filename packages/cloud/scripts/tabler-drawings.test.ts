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

const iconSheet = () => readFile(fileURLToPath(import.meta.resolve("@k2b/ui/icons/tabler.css")), "utf8");

test("the icon font has every outline icon that Tabler draws", async () => {
  const sheet = await iconSheet();
  const shipped = new Set([...sheet.matchAll(/\.ti-([a-z0-9-]+):before/g)].map((match) => match[1]!));
  const drawn = (await readdir(outline)).map((file) => file.slice(0, -".svg".length));
  expect(drawn.length).toBeGreaterThan(5000);
  expect(drawn.filter((name) => !shipped.has(name))).toEqual([]);
});

test("a browser finds a part of the font for every icon", async () => {
  const sheet = await iconSheet();
  const covered = new Set<number>();
  // Not the first face, which only keeps an empty place for every icon until its part is there.
  const parts = [...sheet.matchAll(/@font-face\{[^}]*\}/g)].map(([face]) => face).filter((face) => face.includes(".woff2"));
  expect(parts.length).toBeGreaterThan(40);
  for (const [, ranges] of parts.join("").matchAll(/unicode-range:([^;}]+)/g))
    for (const range of ranges!.split(",")) {
      // `U+1021?` is every point from 10210 to 1021F.
      const [first, last = first] = range.trim().slice(2).split("-");
      const [from, to] = [first!.replaceAll("?", "0"), last!.replaceAll("?", "F")];
      for (let point = Number.parseInt(from, 16); point <= Number.parseInt(to, 16); point++) covered.add(point);
    }
  const icons = [...sheet.matchAll(/\.ti-([a-z0-9-]+):before\{content:"([^"]+)"/g)];
  expect(icons.length).toBeGreaterThan(5000);
  // The sheet writes a glyph as the character itself or as its escape.
  const point = (content: string) => (content.startsWith("\\") ? Number.parseInt(content.slice(1), 16) : content.codePointAt(0)!);
  expect(icons.filter(([, , content]) => !covered.has(point(content!))).map(([, name]) => name)).toEqual([]);
});

test.each([
  ["note", "note"],
  ["info", "info-circle"],
  ["success", "circle-check"],
  ["warning", "alert-triangle"],
  ["danger", "alert-octagon"],
  ["tip", "bulb"],
  ["important", "message-exclamation"],
  ["caution", "alert-octagon"],
  ["any other word", "bookmark"],
])("the box in Markdown for %s shows the current drawing of %s", async (word, icon) => {
  const paths = (svg: string) => [...svg.matchAll(/ d="([^"]+)"/g)].map((match) => match[1]!);
  const [canvas, ...drawing] = paths(await readFile(join(outline, `${icon}.svg`), "utf8"));
  // Some versions start with a transparent path for the whole canvas.
  expect(paths(renderMarkdownInfoBlock({ type: "note", word, bodyHtml: "" }))).toEqual(
    canvas === "M0 0h24v24H0z" ? drawing : [canvas!, ...drawing],
  );
});
