import { expect, test } from "bun:test";
import { join } from "node:path";
import { createFibelApp } from "@k2b/fibel";
import { searchPlugin } from "@k2b/fibel/plugins";
import { lessonsPlugin } from "../plugins/lessons";

const docs = join(import.meta.dir, "..");
const page = await Bun.file(join(docs, "docs/en/operations/back-up-and-restore.md")).text();
const body = page.slice(page.indexOf("# Back up and restore Cloud"));

/** The names on the page of the services in the Compose file that keep data in a volume. */
const stores: Record<string, string> = {
  clickhouse: "ClickHouse",
  rsql: "RSQL",
  postgres: "PostgreSQL",
  valkey: "Valkey",
  "nats-1": "NATS",
  filegate: "Filegate",
};

test("the table names every service that keeps data", async () => {
  const compose = Bun.YAML.parse(await Bun.file(join(docs, "../compose.yml")).text()) as {
    services: Record<string, { volumes?: string[] }>;
    volumes: Record<string, unknown>;
  };
  const named = Object.keys(compose.volumes);
  const keeping = Object.entries(compose.services)
    .filter(([, service]) => service.volumes?.some((volume) => named.includes(volume.split(":")[0]!)))
    .map(([name]) => name);
  // A new service with a volume needs a row on the page, and its name here.
  expect(keeping.sort()).toEqual(Object.keys(stores).sort());
  const table = body.slice(0, body.indexOf("## Make a backup"));
  const rows = [...table.matchAll(/^\| ([^|]+) \|/gm)].map((match) => match[1]!);
  for (const name of [...Object.values(stores), "Keys and settings", "Object storage"]) {
    expect(rows.filter((row) => row.startsWith(name))).toHaveLength(1);
  }
});

test("the assistant reads the table and both orders, because it reads the first 5000 characters", () => {
  const read = body.slice(0, 5000);
  const restore = read.slice(read.indexOf("## Restore a backup"));
  expect(read).toContain("\n| Valkey |");
  expect(read).toContain("## Make a backup");
  // The next heading shows that the order of the restore is complete.
  expect(restore.slice(3)).toContain("\n## ");
});

test("every link to a section leads to its text, not to another link", async () => {
  const folders: Record<string, string> = { docs: "docs/en", apps: "apps-content/en" };
  const links = [...body.matchAll(/\]\(\/en\/(docs|apps)\/([^)#]+)#([^)]+)\)/g)];
  expect(links.length).toBeGreaterThan(5);
  for (const [, collection, path, id] of links) {
    const target = await Bun.file(join(docs, folders[collection!]!, `${path}.md`)).text();
    const lines = target.split("\n");
    const slug = (line: string) =>
      line
        .replace(/^#+ /, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");
    const start = lines.findIndex((line) => /^#+ /.test(line) && slug(line) === id);
    expect({ path, id, found: start >= 0 }).toEqual({ path, id, found: true });
    const next = lines.findIndex((line, index) => index > start && /^#+ /.test(line));
    const text = lines
      .slice(start + 1, next < 0 ? undefined : next)
      .join(" ")
      .trim();
    expect({ path, id, stub: /^See \[[^\]]*\]\([^)]*\)\.?$/.test(text) }).toEqual({ path, id, stub: false });
  }
});

test("the search finds the page first", async () => {
  const app = await createFibelApp({
    root: docs,
    title: "Cloud",
    description: "The documentation of Cloud.",
    collections: [
      { id: "apps", label: "Apps", content: "apps-content", path: "/apps" },
      { id: "code", label: "Code", content: "code-content", path: "/code" },
      { id: "docs", label: "Docs", content: "docs", path: "/docs" },
    ],
    defaultCollection: "docs",
    locales: [{ code: "en", label: "English" }],
    // Only what the search needs. Coloring the code blocks of all pages takes as long as everything else here.
    plugins: [searchPlugin(), lessonsPlugin()],
  });
  for (const query of ["backup", "back up", "restore", "How do I back up Cloud?"]) {
    expect(app.context.services.search(query, "en", app.context)[0]?.href).toBe("/en/docs/operations/back-up-and-restore");
  }
  // It reads every page of the documentation: 3 seconds on a busy machine.
}, 20_000);
