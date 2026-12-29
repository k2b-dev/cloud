import { expect, test } from "bun:test";
import type { CloudCliContext } from "@k2b/cloud/cli";
import admin from "./admin";

const helpFor = async (path: readonly string[]) => {
  const lines: string[] = [];
  const ctx = { args: [...path, "help"], flags: {}, options: {}, print: (line: string) => lines.push(line) };
  await admin.run(ctx as unknown as CloudCliContext);
  return lines.join("\n");
};

/** Every command below this path, as the help of `cld admin` lists them. */
const commandsBelow = async (path: readonly string[]): Promise<string[]> => {
  const children = (await helpFor(path)).match(/\nCommands:\n((?: {2}\S.*(?:\n|$))+)/)?.[1];
  if (!children) return [path.join(" ")];
  const names = children
    .trim()
    .split("\n")
    .map((line) => line.trim().split(/\s/)[0]!);
  return (await Promise.all(names.map((name) => commandsBelow([...path, name])))).flat();
};

test("the command catalogue names every command of its areas, and none that is not there", async () => {
  const markdown = await Bun.file(new URL("../cli-references/admin/index.md", import.meta.url)).text();
  const table = markdown.split("## Complete command catalogue")[1]!.split("\n## ")[0]!;
  const named = [...table.matchAll(/`([a-z][a-z -]*)`/g)].map((match) => match[1]!);
  const registered = await commandsBelow([]);
  expect(registered).toContain("service-accounts keys list");
  const areas = new Set(named.map((command) => command.split(" ")[0]));
  expect(named.sort()).toEqual(registered.filter((command) => areas.has(command.split(" ")[0]!)).sort());
});
