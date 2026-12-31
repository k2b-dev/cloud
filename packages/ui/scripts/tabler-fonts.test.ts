import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codeRanges, emptyFont } from "./empty-font";
import { buildTablerPreset, emptyIconFace, outlineFamily, woff2Sources } from "./tabler-fonts";

// Excerpts of `dist/tabler-icons.min.css` as Tabler ships it: 3.48 lists three formats in one face, 3.50 splits the
// font into unicode-range faces with one WOFF2 file each, and 3.61 gives the outline icons a sheet and a family of their
// own, whose first face covers the space.
const v348 =
  '@font-face{font-family:"tabler-icons";font-style:normal;font-weight:400;src:url("./fonts/tabler-icons.woff2?v3.48.0") format("woff2"),url("./fonts/tabler-icons.woff?") format("woff"),url("./fonts/tabler-icons.ttf?v3.48.0") format("truetype")}.ti{font-family:"tabler-icons" !important}.ti-folder:before{content:"\\eaad"}';
const v350 =
  '@font-face{font-family:"tabler-icons";font-style:normal;font-weight:400;src:url("./fonts/tabler-icons.core.woff2?h3a24de11") format("woff2");unicode-range:U+EA03,U+EAAD}@font-face{font-family:"tabler-icons";font-style:normal;font-weight:400;src:url("./fonts/tabler-icons.numbers.woff2?h117cfd3d") format("woff2");unicode-range:U+EDF0-EDF9}.ti{font-family:"tabler-icons" !important}.ti-folder:before{content:"\\eaad"}';
const v361 =
  '@font-face{font-family:"tabler-icons-outline";font-style:normal;font-weight:400;src:url("./fonts/tabler-icons-outline.core.woff2?hdb3d3b85") format("woff2");unicode-range:U+20,U+EA03,U+EAAD}@font-face{font-family:"tabler-icons-outline";font-style:normal;font-weight:400;src:url("./fonts/tabler-icons-outline.numbers.woff2?h206dd32b") format("woff2");unicode-range:U+EDF0-EDF9}.ti{font-family:"tabler-icons-outline" !important}.ti-folder:before{content:"\\eaad"}';

test("keeps only the WOFF2 source of each Tabler face, in the 3.48 and the 3.50 format", () => {
  const old = woff2Sources(v348);
  expect(old.fonts).toEqual(["./fonts/tabler-icons.woff2?v3.48.0"]);
  expect(old.css).toContain('src:url(./fonts/tabler-icons.woff2?v3.48.0)format("woff2")}');
  expect(old.css).not.toMatch(/\.woff\?|\.ttf|unicode-range/);

  const split = woff2Sources(v350);
  expect(split.fonts).toEqual(["./fonts/tabler-icons.core.woff2?h3a24de11", "./fonts/tabler-icons.numbers.woff2?h117cfd3d"]);
  // The first face also covers the space, so icons take Tabler's line metrics as with the single font.
  expect(split.css).toContain('src:url(./fonts/tabler-icons.core.woff2?h3a24de11)format("woff2");unicode-range:U+20,U+EA03,U+EAAD}');
  expect(split.css).toContain('src:url(./fonts/tabler-icons.numbers.woff2?h117cfd3d)format("woff2");unicode-range:U+EDF0-EDF9}');
  expect(split.css).toContain(".ti-folder:before");
});

test("the outline sheet keeps the family name that applications use, and its own face for the space", () => {
  const { css, fonts } = woff2Sources(outlineFamily(v361));
  expect(fonts).toEqual(["./fonts/tabler-icons-outline.core.woff2?hdb3d3b85", "./fonts/tabler-icons-outline.numbers.woff2?h206dd32b"]);
  expect(css).not.toContain('"tabler-icons-outline"');
  expect(css).toContain('.ti{font-family:"tabler-icons" !important}');
  expect(css.match(/U\+20,/g)).toEqual(["U+20,"]);
});

test("leaves other families alone and fails without a WOFF2 file", () => {
  const filled = '@font-face{font-family:"tabler-icons-filled";src:url("./fonts/filled.ttf") format("truetype")}';
  expect(woff2Sources(`${filled}${v350}`).css).toStartWith(filled);
  expect(() => woff2Sources(filled)).toThrow("no Tabler font face");
  expect(() => woff2Sources('@font-face{font-family:"tabler-icons";src:url("./fonts/t.ttf") format("truetype")}')).toThrow(
    "without a WOFF2 file",
  );
  expect(() => woff2Sources('@font-face{font-family:tabler-icons;src:url(data:font/woff2;base64,d09GMg==) format("woff2")}')).toThrow(
    "without a WOFF2 file",
  );
});

/** Every character of a font and its glyph, read from the character map for all planes. */
const characters = (font: Buffer): Map<number, number> => {
  const tables = new Map(
    Array.from({ length: font.readUInt16BE(4) }, (_, index) => {
      const at = 12 + 16 * index;
      return [font.toString("latin1", at, at + 4), font.readUInt32BE(at + 8)] as const;
    }),
  );
  const cmap = tables.get("cmap")!;
  const map = cmap + font.readUInt32BE(cmap + 4 + 8 + 4);
  expect(font.readUInt16BE(map)).toBe(12);
  const found = new Map<number, number>();
  for (let group = 0; group < font.readUInt32BE(map + 12); group++) {
    const at = map + 16 + 12 * group;
    const [first, last, glyph] = [font.readUInt32BE(at), font.readUInt32BE(at + 4), font.readUInt32BE(at + 8)];
    for (let point = first; point <= last; point++) found.set(point, glyph + point - first);
  }
  return found;
};

test("the empty font has the characters it is given, and a glyph for each", () => {
  const ranges = codeRanges([0xeaad, 0xf994, 0xeaae, 0x10000, 0xeaaf, 0xeaad]);
  expect(ranges).toEqual([
    [0xeaad, 0xeaaf],
    [0xf994, 0xf994],
    [0x10000, 0x10000],
  ]);
  expect([...characters(emptyFont(ranges))]).toEqual([
    [0xeaad, 1],
    [0xeaae, 2],
    [0xeaaf, 3],
    [0xf994, 1],
    [0x10000, 1],
  ]);
});

test("an empty place waits for every icon of Tabler's sheet, and only for icons", async () => {
  const sheet = outlineFamily(
    await readFile(Bun.resolveSync("@tabler/icons-webfont/dist/tabler-icons-outline.min.css", import.meta.dir), "utf8"),
  );
  const icons = new Set(
    [...sheet.matchAll(/\.ti-[a-z0-9-]+:before\{content:"\\([0-9a-f]+)"\}/g)].map((match) => Number.parseInt(match[1]!, 16)),
  );
  expect(icons.size).toBeGreaterThan(5000);
  const face = emptyIconFace(sheet);
  const font = characters(Buffer.from(face.match(/base64,([^)]+)\)/)![1]!, "base64"));
  expect(new Set(font.keys())).toEqual(icons);
  const covered = face
    .match(/unicode-range:([^}]+)\}/)![1]!
    .split(",")
    .flatMap((range) => {
      const [first, last = first] = range
        .slice(2)
        .split("-")
        .map((hex) => Number.parseInt(hex, 16));
      return Array.from({ length: last! - first! + 1 }, (_, index) => first! + index);
    });
  expect(new Set(covered)).toEqual(icons);
});

test("writes one content-named font file per face and never inlines a font", async () => {
  const root = await mkdtemp(join(tmpdir(), "k2b-ui-tabler-fonts-"));
  try {
    for (const [version, css, files] of [
      ["3.48", v348, ["tabler-icons.woff2"]],
      ["3.50", v350, ["tabler-icons.core.woff2", "tabler-icons.numbers.woff2"]],
      ["3.61", v361, ["tabler-icons-outline.core.woff2", "tabler-icons-outline.numbers.woff2"]],
    ] as const) {
      const sheet = version === "3.61" ? "tabler-icons-outline" : "tabler-icons";
      const webfont = join(root, version, "dist");
      const outdir = join(root, version, "out");
      await mkdir(join(webfont, "fonts"), { recursive: true });
      await mkdir(outdir);
      await writeFile(join(webfont, `${sheet}.min.css`), css);
      for (const file of [...files, `${sheet}.woff2`]) await writeFile(join(webfont, "fonts", file), `font ${file}`);

      await buildTablerPreset(outdir, join(webfont, `${sheet}.min.css`));

      const written = (await readdir(outdir)).sort();
      const complete = "tabler-icons-complete.woff2";
      expect(await readFile(join(outdir, complete), "utf8")).toBe(`font ${sheet}.woff2`);
      const fonts = written.filter((file) => file.endsWith(".woff2") && file !== complete);
      expect(fonts.map((file) => file.replace(/-[0-9a-f]{16}\.woff2$/, ""))).toEqual(
        files.map((file) => file.slice(0, -".woff2".length).replaceAll(".", "-")),
      );
      expect(written).toEqual([...fonts, complete, "tabler.css"].sort());
      const preset = await readFile(join(outdir, "tabler.css"), "utf8");
      expect(preset).toStartWith('@charset "UTF-8";\n');
      expect([...preset.matchAll(/url\(([^)]+)\)format\(woff2\)/g)].map((match) => match[1])).toEqual(
        // The complete font is the second source of each part, for a page whose site was updated in the meantime.
        fonts.flatMap((file) => [`./${file}`, `./${complete}`]),
      );
      expect(preset.match(/data:font\/[^;]+/g)).toEqual(["data:font/ttf"]);
      expect(preset).not.toMatch(/\.woff\b|\.ttf|\?v|\?h/);
      // The empty places come before every part: of two faces with the same character, a browser takes the later one.
      expect(preset.indexOf("data:font/ttf")).toBeLessThan(preset.indexOf(".woff2"));
      // The preset's own rules follow the Tabler stylesheet.
      expect(preset).toContain(".ti:before{display:inline-block;width:1em}");
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
