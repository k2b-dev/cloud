import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { FONT_PRELOAD_LINKS } from "./font-preloads";

const presetPath = fileURLToPath(import.meta.resolve("@k2b/ui/fonts/plex.css"));
const preset = readFileSync(presetPath, "utf8");

test("preloads the Latin IBM Plex Sans faces the preset declares for regular, medium and semibold text", () => {
  const hrefs = [...FONT_PRELOAD_LINKS.matchAll(/<link rel="preload" href="([^"]+)" as="font" type="font\/woff2" crossorigin>/g)].map(
    (match) => match[1]!,
  );
  expect(hrefs).toHaveLength(3);
  const faces = hrefs.map((href) => {
    const file = href.replace("/public/fonts/", "");
    // Core copies the preset's files to /public/fonts under the same names.
    expect(existsSync(resolve(dirname(presetPath), "fonts", file)), file).toBe(true);
    const rule = [...preset.matchAll(/@font-face\{([^}]*)\}/g)].map((match) => match[1]!).find((body) => body.includes(`./fonts/${file})`));
    expect(rule, file).toBeDefined();
    return {
      family: /font-family:([^;]+)/.exec(rule!)?.[1],
      style: /font-style:([^;]+)/.exec(rule!)?.[1],
      weight: /font-weight:([^;]+)/.exec(rule!)?.[1],
      // The Latin subset covers U+0000-00FF (ASCII, German umlauts and ß); minified as `U+??`.
      latin: /unicode-range:U\+(\?\?|0*0-0*ff),/i.test(rule!),
    };
  });
  expect(faces).toEqual(["400", "500", "600"].map((weight) => ({ family: "IBM Plex Sans", style: "normal", weight, latin: true })));
});

test("a page that keeps the fallback drops IBM Plex Sans from every font stack of @k2b/ui and Cloud, and only it", async () => {
  const { FONT_FALLBACK_STACKS } = await import("./font-preloads");
  const { Glob } = await import("bun");
  const roots = [resolve(dirname(presetPath), "../src"), resolve(import.meta.dir, "..")];
  const stacks = new Map<string, Set<string>>();
  for (const root of roots)
    for await (const file of new Glob("**/*.css").scan({ cwd: root, absolute: true })) {
      for (const match of readFileSync(file, "utf8").matchAll(/(--[\w-]+)\s*:\s*([^;{}]*"IBM Plex Sans"(?=[,\s;])[^;{}]*)/g)) {
        const without = match[2]!
          .split(",")
          .map((family) => family.trim())
          .filter((family) => family !== '"IBM Plex Sans"')
          .join(", ");
        stacks.set(match[1]!, (stacks.get(match[1]!) ?? new Set()).add(without));
      }
    }
  // each name has one stack wherever it is set, so one fallback serves it
  expect([...stacks].filter(([, values]) => values.size > 1).map(([name]) => name)).toEqual([]);
  expect(Object.fromEntries([...stacks].map(([name, values]) => [name, [...values][0]]).sort(([a], [b]) => a!.localeCompare(b!)))).toEqual(
    Object.fromEntries(Object.entries(FONT_FALLBACK_STACKS).sort(([a], [b]) => a.localeCompare(b))),
  );
});
