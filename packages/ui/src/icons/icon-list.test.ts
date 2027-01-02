import { expect, test } from "bun:test";
import { relative, resolve } from "node:path";
import { iconNamesSource, shippedIconNames } from "../../scripts/icon-names";
import { ICON_GROUPS, ICON_LIST } from "./icon-list";
import { isIconName } from "./icon-names";

test("the names are those of the font this package ships (run scripts/icon-names.ts --write after a font update)", async () => {
  expect(await Bun.file(new URL("./icon-names-data.ts", import.meta.url)).text()).toBe(iconNamesSource(await shippedIconNames()));
});

test("an icon exists under its bare name alone", () => {
  for (const name of ["truck", "truck-loading", "x", "2fa", "quotes", "stroke-dynamic"]) expect(isIconName(name), name).toBe(true);
  // the last two are drawn beside their box, so no picker offers them
  for (const name of ["", "ti ti-truck", "ti:truck", "Truck", "truck ", "no-such-icon", "constructor", "file-text-plus", "photo-flame"])
    expect(isIconName(name), name).toBe(false);
});

test("every suggestion is in the font and has a name and search words of its own in both languages", () => {
  expect(ICON_LIST.length).toBe(338);
  expect(ICON_LIST.filter(([name]) => !isIconName(name)).map(([name]) => name)).toEqual([]);
  expect(ICON_LIST.filter(([, , ...words]) => words.length !== 4 || words.some((word) => !word.trim())).map(([name]) => name)).toEqual([]);
  for (const at of [0, 2, 4] as const) {
    const names = ICON_LIST.map((entry) => entry[at].toLowerCase());
    expect(names.filter((name, index) => names.indexOf(name) !== index)).toEqual([]);
  }
});

test("every suggestion stands in known groups, and every group has something to offer", () => {
  const known: readonly string[] = ICON_GROUPS;
  expect(ICON_LIST.filter(([, groups]) => !groups.split(" ").every((group) => known.includes(group))).map(([name]) => name)).toEqual([]);
  for (const group of ICON_GROUPS) expect(ICON_LIST.filter(([, groups]) => groups.split(" ").includes(group)).length).toBeGreaterThan(9);
});

test("a server that asks for an icon loads the names and nothing else", async () => {
  const src = resolve(import.meta.dir, "..");
  const build = await Bun.build({ entrypoints: [resolve(src, "icon-names.ts")], target: "bun", metafile: true });
  if (!build.success || !build.metafile) throw new AggregateError(build.logs, "the entry does not build");
  expect(
    Object.keys(build.metafile.inputs)
      .map((path) => relative(src, resolve(path)))
      .sort(),
  ).toEqual(["icon-names.ts", "icons/icon-names-data.ts", "icons/icon-names.ts"]);
});
