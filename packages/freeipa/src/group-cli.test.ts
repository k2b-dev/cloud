import { expect, test } from "bun:test";
import type { CloudCliContext, CloudCliFlags } from "@k2b/cloud/cli";
import cli from "./cli";

const group = { externalId: "g-staff", handle: "staff", description: "Staff", gidNumber: null, excluded: false };
const fixture = (args: string[], flags: CloudCliFlags = {}, output: "text" | "json" = "json") => {
  const calls: { path: string; method: string; body: unknown }[] = [];
  const printed: unknown[] = [];
  const ctx: CloudCliContext = {
    args,
    flags,
    options: { profile: "test", server: "https://example.test", token: "unused", output },
    getDefault: async () => undefined,
    setDefault: async () => {},
    createApiClient: () => {
      throw new Error("not used");
    },
    readJson: async (response) => response.json(),
    fetch: async (path, init) => {
      calls.push({ path, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : null });
      if (init?.method)
        return Response.json({
          group,
          pending: { people: 1, changes: 1, failures: [], message: "Cloud is still applying this change (1 people)." },
          notice: null,
          warning: null,
        });
      if (path.includes("/access")) return Response.json({ grants: 2, apps: [{ id: "grids", manages: false }] });
      if (path.includes("/members?"))
        return Response.json({
          users: [{ externalId: "u-ada", handle: "ada", displayName: "Ada Example", via: { externalId: "g-dev", handle: "dev" } }],
          groups: [],
        });
      if (path.includes("/candidates")) return Response.json({ items: [{ externalId: "u-ada", handle: "ada" }], next: null });
      if (path.includes("/groups?")) return Response.json({ groups: [group], next: "g-next" });
      return Response.json({ group, pending: { people: 0, changes: 0, failures: [], message: null } });
    },
    print: (value) => {
      printed.push(value);
    },
    write: async (value) => {
      printed.push(value);
    },
    error: (value) => {
      printed.push(value);
    },
    json: (value) => {
      printed.push(value);
    },
    jsonLine: (value) => {
      printed.push(value);
    },
    table: (value) => {
      printed.push(value);
    },
  };
  return { ctx, calls, printed };
};

test("groups list queries directory groups and preserves structured pagination; hostgroups retain their own namespace", async () => {
  const run = fixture(["groups", "list"], { scope: "managed" });
  await cli.run(run.ctx);
  expect(run.calls[0]?.path).toBe("/api/freeipa/groups?scope=managed");
  expect(run.printed).toEqual([{ groups: [group], next: "g-next" }]);
  const help = fixture(["hostgroups", "create", "--help"]);
  await cli.run(help.ctx);
  expect(help.printed.join("\n")).toContain("Create a hostgroup");
  expect(help.calls).toHaveLength(0);
});

test("member commands resolve a directory identity and call the authenticated groups endpoint", async () => {
  const run = fixture(["groups", "members", "add", "staff"], { user: "ada" });
  await cli.run(run.ctx);
  expect(run.calls.at(-1)).toEqual({
    path: "/api/freeipa/groups/g-staff/members",
    method: "POST",
    body: { kind: "user", externalId: "u-ada" },
  });
  expect(run.printed).toHaveLength(1);
  expect(run.printed[0]).toMatchObject({ pending: { people: 1, changes: 1 } });
  const both = fixture(["groups", "members", "add", "staff"], { user: "ada", group: "dev" });
  await expect(cli.run(both.ctx)).rejects.toThrow("exactly one");
  expect(both.calls).toHaveLength(0);
});

test("destructive commands require --yes and deletion exposes affected grants before refusing", async () => {
  for (const args of [
    ["groups", "make-posix", "staff"],
    ["groups", "members", "remove", "staff"],
    ["groups", "managers", "remove", "staff"],
  ]) {
    const run = fixture(args, args[1] === "make-posix" ? {} : { user: "ada" });
    await expect(cli.run(run.ctx)).rejects.toThrow("--yes");
    expect(run.calls.some((c) => c.method !== "GET")).toBe(false);
  }
  const run = fixture(["groups", "delete", "staff"]);
  await expect(cli.run(run.ctx)).rejects.toThrow("--yes");
  expect(run.calls.at(-1)?.path).toBe("/api/freeipa/groups/g-staff/access");
  expect(run.printed).toEqual([{ grants: 2, apps: [{ id: "grids", manages: false }] }]);
});

test("members list prints each person's display name and the group that brings them in", async () => {
  const run = fixture(["groups", "members", "list", "staff"], {}, "text");
  await cli.run(run.ctx);
  expect(run.calls.at(-1)?.path).toBe("/api/freeipa/groups/g-staff/members?direct=false");
  expect(run.printed[0]).toEqual([
    { externalId: "u-ada", handle: "ada", displayName: "Ada Example", via: "dev", kind: "user", name: "Ada Example" },
  ]);
});
