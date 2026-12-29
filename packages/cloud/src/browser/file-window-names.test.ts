import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

// The window treats every application alike: its code holds no application's ID, so none is named, ordered or drawn
// in a way of its own. The IDs are the folders of the applications in this repository.
const root = resolve(import.meta.dir, "../../../..");
const applications = readdirSync(resolve(root, "apps/cloud/services"), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);
const parts = [
  ...readdirSync(import.meta.dir)
    .filter((name) => /^(?:choose-files|file-window)/.test(name) && !/test|harness|fixture|scenes/.test(name))
    .map((name) => resolve(import.meta.dir, name)),
  resolve(import.meta.dir, "../styles/file-window.port.css"),
];

test("the code of the file window names no application", () => {
  expect(applications).toContain("files");
  expect(applications.length).toBeGreaterThan(10);
  expect(parts.length).toBeGreaterThan(8);
  const quoted = new RegExp(`["'\`](?:/app/)?(${applications.join("|")})["'\`/]`, "gi");
  const found = parts.flatMap((path) =>
    [...readFileSync(path, "utf8").matchAll(quoted)].map((match) => `${path.slice(root.length)}: ${match[0]}`),
  );
  // An import of a module is no application.
  expect(found.filter((entry) => !entry.includes("./"))).toEqual([]);
});
