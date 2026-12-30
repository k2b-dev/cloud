import { expect, test } from "bun:test";
import { defineCliCommands } from "../commands";
import type { CloudCliContext, CloudCliFlags } from "../index";
import { agentCommands } from "./agents";

const module = defineCliCommands({ name: "admin", summary: "Agents", commands: agentCommands });
const person = "11111111-1111-4111-8111-111111111111";
const agent = { id: "aGt234", name: "Example team", kind: "private_chats" };

const invoke = async (args: string[], flags: CloudCliFlags = {}, output: "human" | "json" = "json") => {
  const requests: { path: string; method: string; body: unknown }[] = [];
  const shown: unknown[] = [];
  const ctx: CloudCliContext = {
    args,
    flags,
    options: { profile: "test", server: "http://test", token: "test", output },
    getDefault: async () => undefined,
    setDefault: async () => {},
    createApiClient: () => {
      throw new Error("unused");
    },
    fetch: async (path, init) => {
      requests.push({ path, method: init?.method ?? "GET", body: typeof init?.body === "string" ? JSON.parse(init.body) : null });
      return Response.json(path.endsWith("/unmanaged") ? { items: [agent] } : agent);
    },
    readJson: async (response) => response.json(),
    print: (line) => shown.push(line),
    write: async () => {},
    error: () => {},
    json: (value) => shown.push(value),
    jsonLine: () => {},
    table: (rows) => shown.push(rows),
  };
  await module.run(ctx);
  return { requests, shown };
};

test("list needs --unmanaged, because there is no other list", async () => {
  const { requests, shown } = await invoke(["agents", "list"], { unmanaged: true });
  expect(requests).toEqual([{ path: "/api/admin/core/agents/unmanaged", method: "GET", body: null }]);
  expect(shown).toEqual([{ items: [agent] }]);
  await expect(invoke(["agents", "list"])).rejects.toThrow("--unmanaged");
});

test("add-manager gives exactly one person Manage and requires confirmation", async () => {
  const { requests, shown } = await invoke(["agents", "add-manager", agent.id], { user: person, yes: true });
  expect(requests.at(-1)).toEqual({ path: `/api/admin/core/agents/${agent.id}/managers`, method: "POST", body: { userId: person } });
  expect(shown).toEqual([{ agent, userId: person }]);
  await expect(invoke(["agents", "add-manager", agent.id], { user: person })).rejects.toThrow("--yes");
  await expect(invoke(["agents", "add-manager", agent.id], { yes: true })).rejects.toThrow("--user");
  await expect(invoke(["agents", "add-manager"], { user: person, yes: true })).rejects.toThrow();
});
