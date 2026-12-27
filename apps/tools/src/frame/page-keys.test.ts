import { expect, test } from "bun:test";
import { dirname, resolve } from "node:path";

test("a tool with shortcuts asks its questions with askFirst, so no key reaches the page while one opens", async () => {
  const tools = resolve(import.meta.dir, "../tools");
  const sources = new Map<string, string>();
  for await (const file of new Bun.Glob("*/*.{ts,tsx}").scan(tools))
    if (!file.includes(".test.")) sources.set(file, await Bun.file(resolve(tools, file)).text());
  const withKeys = new Set([...sources].filter(([, source]) => source.includes("isPageKey")).map(([file]) => dirname(file)));
  expect([...withKeys]).toContain("pdf");
  expect(
    [...sources].filter(([file, source]) => withKeys.has(dirname(file)) && source.includes("Dialog.confirm(")).map(([file]) => file),
  ).toEqual([]);
});
