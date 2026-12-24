import { expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { gridsCommands } from "../cli";

const index = () => Bun.file(new URL("../cli-references/index.md", import.meta.url)).text();

test("command index covers every registered Grids command and no other", async () => {
  const block = (await index()).split("## Command index")[1]!.match(/```text\n([\s\S]*?)```/)![1]!;
  const paths = block
    .trim()
    .split("\n")
    .flatMap((line) => {
      const parts = line.split(" ");
      const verbs = parts.pop()!.split("|");
      return verbs.map((verb) => [...parts, verb].join(" "));
    });
  expect(paths.sort()).toEqual(gridsCommands.map((command) => command.path.join(" ")).sort());
});

test("operator discovery names every Grids setting", async () => {
  const markdown = await index();
  const config = await Bun.file(new URL("../config.ts", import.meta.url)).text();
  const settings = [...config.matchAll(/^    "(grids\.[^"]+)":/gm)].map((match) => match[1]!);
  expect(settings.length).toBeGreaterThan(0);
  for (const name of settings) expect(markdown).toContain(`\`${name}\``);
});

test("the references describe only the new Grids", async () => {
  expect(await readdir(new URL("../cli-references", import.meta.url))).toEqual(["index.md"]);
  expect(await index()).not.toMatch(/cld grids (gql|bases|tables|forms|documents|workflows|apps)\b|\/app\/grids\/v2/);
});
