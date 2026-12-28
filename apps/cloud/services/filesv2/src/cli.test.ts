import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { CloudCliContext } from "@k2b/cloud/cli";
import { hc } from "hono/client";
import filesCli from "./cli";
import { withEntryPermalink, withEntryPermalinks, withEntryResultPermalink } from "./cli-address";
import type { AdminResult, InventoryEntry } from "./contracts";
import { configuration } from "./frontend/admin-v2/files-admin.fixture";
import { entryRefId } from "./resource-ref";

const entry = (name: string, displayName: string | null): InventoryEntry => ({
  identityId: displayName === null ? null : `${name}-id`,
  name,
  displayName,
  path: `users/${name}`,
  kind: "users",
  area: "cloud",
  status: "existing",
  reason: null,
  backend: "filegate",
  baseId: null,
  operationId: null,
  uid: null,
  gid: null,
  actions: { create: false, adopt: false, archive: false, browse: true, delete: false, retire: false },
});

const inventory = (output: "text" | "json") => {
  const result = {
    items: [entry("qdt", "Quinn Doe"), entry("ghost", null)],
    next: null,
    issue: null,
    root: null,
  } satisfies Pick<AdminResult, "items" | "next" | "issue" | "root">;
  const requests: string[] = [];
  const tables: { labels: (string | undefined)[]; cells: unknown[][] }[] = [];
  const lines: string[] = [];
  const ctx: CloudCliContext = {
    args: ["admin", "inventory"],
    flags: {},
    options: { profile: "test", server: "http://cloud.test", token: "token", output },
    getDefault: async () => undefined,
    setDefault: async () => undefined,
    createApiClient: ((basePath: string) =>
      hc(`http://cloud.test${basePath}`, {
        fetch: async (input: Parameters<typeof fetch>[0]) => {
          requests.push(String(input));
          return Response.json(result);
        },
      })) as CloudCliContext["createApiClient"],
    fetch: async () => {
      throw new Error("Unexpected fetch");
    },
    readJson: async (response) => response.json(),
    print: (value = "") => void lines.push(value),
    write: async (value) => void lines.push(value),
    error: (value) => void lines.push(value),
    json: (value) => void lines.push(JSON.stringify(value)),
    jsonLine: (value) => void lines.push(JSON.stringify(value)),
    table: (rows, columns) =>
      void tables.push({
        labels: columns.map((column) => column.label),
        cells: rows.map((row) => columns.map((column) => (column.value ? column.value(row) : row[String(column.key)]))),
      }),
  };
  return { ctx, requests, tables, lines };
};

test("admin inventory shows display names and marks directories without an account", async () => {
  const { ctx, requests, tables } = inventory("text");
  await filesCli.run(ctx);
  expect(requests).toHaveLength(1);
  const [table] = tables;
  const index = table!.labels.indexOf("Display name");
  expect(index).toBeGreaterThan(-1);
  expect(table!.cells.map((row) => row[index])).toEqual(["Quinn Doe", "unknown account"]);
});

test("admin inventory JSON keeps displayName null for unknown owners", async () => {
  const { ctx, lines } = inventory("json");
  await filesCli.run(ctx);
  const value: Pick<AdminResult, "items"> = JSON.parse(lines[0]!);
  expect(value.items.map((item) => item.displayName)).toEqual(["Quinn Doe", null]);
});

test("resource URLs use Files reader IDs for stable, persisted, and inline entries", () => {
  const { ctx, requests } = inventory("json");
  const baseId = "cloud:users:11111111-1111-4111-8111-111111111111";
  const base = {
    id: baseId,
    name: "Home",
    area: "cloud" as const,
    kind: "users" as const,
    status: "existing" as const,
    reason: null,
    indexEnabled: true,
    versioningEnabled: true,
  };
  const entry = { name: "a.txt", path: "Docs/a.txt", directory: false, size: 1, modified: "2026-10-01" };
  const stableId = `n:${baseId}:22222222-2222-4222-8222-222222222222`;
  for (const id of [stableId, `p:${"a".repeat(64)}`, entryRefId(baseId, entry.path)!]) {
    const result = withEntryResultPermalink(ctx, { base, entry, resourceId: id });
    expect(result.entry).toEqual({ ...entry, permalink: `http://cloud.test/open/filesv2.entry/~${encodeURIComponent(id)}` });
  }
  const inline = withEntryResultPermalink(ctx, { base, entry });
  expect(inline.entry.permalink).toBe(`http://cloud.test/open/filesv2.entry/~${entryRefId(baseId, entry.path)}`);
  expect(entry).not.toHaveProperty("permalink");
  expect(requests).toHaveLength(0);
});

test("resource URLs use locally known IDs and leave unknown entries unchanged without fetching", () => {
  const baseId = "cloud:users:11111111-1111-4111-8111-111111111111";
  const base = {
    id: baseId,
    name: "Home",
    area: "cloud" as const,
    kind: "users" as const,
    status: "existing" as const,
    reason: null,
    indexEnabled: true,
    versioningEnabled: true,
  };
  const entry = { name: "a.txt", path: `${"folder/".repeat(100)}a.txt`, directory: false, size: 1, modified: "2026-10-01" };
  const resourceId = `p:${"b".repeat(64)}`;
  const { ctx, requests } = inventory("json");
  expect(entryRefId(baseId, entry.path)).toBeNull();
  expect(withEntryPermalink(ctx, baseId, entry)).toBe(entry);
  expect(withEntryResultPermalink(ctx, { base, entry }).entry).toBe(entry);
  expect(withEntryPermalinks(ctx, baseId, [entry])).toEqual([entry]);
  const known = { ...entry, resourceId };
  expect(withEntryPermalink(ctx, baseId, known).permalink).toBe(`http://cloud.test/open/filesv2.entry/~${encodeURIComponent(resourceId)}`);
  expect(withEntryPermalink(ctx, baseId, known, "explicit-id").permalink).toBe("http://cloud.test/open/filesv2.entry/~explicit-id");
  expect(withEntryResultPermalink(ctx, { base, entry, resourceId }).entry.permalink).toBe(
    `http://cloud.test/open/filesv2.entry/~${encodeURIComponent(resourceId)}`,
  );
  expect(requests).toHaveLength(0);
  const text = inventory("text");
  expect(withEntryPermalinks(text.ctx, baseId, [known])).toEqual([known]);
  expect(text.requests).toHaveLength(0);
});

test("configuration reset requires --yes and calls the admin DELETE endpoint", async () => {
  const { ctx, requests } = inventory("json");
  ctx.args = ["admin", "configuration", "reset"];
  await expect(filesCli.run(ctx)).rejects.toThrow("--yes");
  expect(requests).toHaveLength(0);
  const methods: string[] = [];
  ctx.flags = { yes: true };
  ctx.createApiClient = ((basePath: string) =>
    hc(`http://cloud.test${basePath}`, {
      fetch: async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        requests.push(String(input));
        methods.push(init?.method ?? "GET");
        return Response.json({ reset: true });
      },
    })) as CloudCliContext["createApiClient"];
  await filesCli.run(ctx);
  expect(methods).toEqual(["DELETE"]);
  expect(requests).toEqual(["http://cloud.test/api/filesv2/admin/configuration"]);
});

test("deleting for good sends the storage and the entry that were shown, and works without them", async () => {
  const { ctx, requests } = inventory("json");
  const bodies: unknown[] = [];
  ctx.createApiClient = ((basePath: string) =>
    hc(`http://cloud.test${basePath}`, {
      fetch: async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        requests.push(`${init?.method} ${new URL(String(input)).pathname}`);
        bodies.push(JSON.parse(String(init?.body)));
        return Response.json({ id: "operation", state: "complete", path: "users/alice" });
      },
    })) as CloudCliContext["createApiClient"];
  const commands = [
    ["admin", "directories", "delete", "cloud/users/alice"],
    ["admin", "files", "rm", "cloud/users/alice:/plan.txt"],
    ["admin", "versions", "delete", "cloud/users/alice:/plan.txt", "v1"],
  ];
  const confirmed = { yes: true, "confirm-path": "users/alice" };
  const storage = { ...confirmed, "location-key": "shown-storage" };
  const entry = { ...storage, "entry-id": "shown-entry", revision: "shown-revision" };
  // The server refuses a storage in object storage without its key; Filegate accepts the name alone.
  for (const flags of [
    [confirmed, confirmed, confirmed],
    [entry, entry, storage],
  ])
    for (const [index, args] of commands.entries()) {
      ctx.args = args;
      ctx.flags = flags[index]!;
      await filesCli.run(ctx);
    }
  const routes = ["POST /api/filesv2/admin/directories/delete", "DELETE /api/filesv2/admin/entries", "DELETE /api/filesv2/admin/versions"];
  expect(requests).toEqual([...routes, ...routes]);
  const target = { area: "cloud", kind: "users", name: "alice", confirmPath: "users/alice" };
  const shown = { ...target, locationKey: "shown-storage", entryId: "shown-entry", revision: "shown-revision" };
  expect(bodies).toEqual([
    target,
    { ...target, path: "plan.txt" },
    { ...target, path: "plan.txt", id: "v1" },
    shown,
    { ...shown, path: "plan.txt" },
    { ...target, locationKey: "shown-storage", path: "plan.txt", id: "v1" },
  ]);
});

test("a configuration read with get says on set which version numbers it was made from", async () => {
  const { ctx, lines } = inventory("json");
  const versions = { last: 10, days: 30, weeks: 0, months: 12 };
  const bodies: unknown[] = [];
  ctx.createApiClient = ((basePath: string) =>
    hc(`http://cloud.test${basePath}`, {
      fetch: async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        if (init?.method !== "PUT") return Response.json({ configuration: { ...configuration, versions } });
        bodies.push(JSON.parse(String(init.body)));
        return Response.json({ saved: true });
      },
    })) as CloudCliContext["createApiClient"];
  ctx.args = ["admin", "configuration", "get"];
  await filesCli.run(ctx);
  const file = join(await mkdtemp(join(tmpdir(), "filesv2-cli-")), "filesv2.json");
  try {
    await Bun.write(file, JSON.stringify({ ...JSON.parse(lines[0]!), versions: { ...versions, last: 20 } }));
    ctx.args = ["admin", "configuration", "set"];
    ctx.flags = { yes: true, "input-file": file };
    await filesCli.run(ctx);
  } finally {
    await rm(dirname(file), { recursive: true });
  }
  expect(bodies).toEqual([expect.objectContaining({ versions: { ...versions, last: 20 }, versionsBefore: versions })]);
});

test("configuration writes require confirmation and refuse credentials in arguments", async () => {
  const { ctx, requests, lines } = inventory("json");
  ctx.args = ["admin", "configuration", "set"];
  ctx.flags = { "input-file": "/nonexistent/configuration.json" };
  await expect(filesCli.run(ctx)).rejects.toThrow("--yes");
  ctx.flags = { yes: true, input: '{"token":"private-credential"}' };
  await expect(filesCli.run(ctx)).rejects.toThrow("--input-file or --stdin");
  expect(requests).toHaveLength(0);
  expect(lines.join("\n")).not.toContain("private-credential");
});
