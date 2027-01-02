import { expect, test } from "bun:test";
import { defineCliCommands } from "../commands";
import type { CloudCliContext, CloudCliOutputMode } from "../index";
import { type GatewayHealth, gatewayCommands } from "./gateway";

const module = defineCliCommands({ name: "admin", summary: "Apps", commands: gatewayCommands });
const signal = "Built for another version of Cloud. Install a version of the app that was built with this release.";
const app = (id: string, signals?: string[]): GatewayHealth["apps"][number] => ({
  id,
  name: id,
  status: signals?.length ? "warn" : "ok",
  online: true,
  healthy: true,
  lastSeenAt: "2026-01-01T00:00:00.000Z",
  offlineForMs: 0,
  ...(signals ? { signals } : {}),
});
const invoke = async (args: string[], output: CloudCliOutputMode) => {
  const printed: unknown[] = [];
  const ctx: CloudCliContext = {
    args,
    flags: {},
    options: { profile: "test", server: "http://test", token: "test", output },
    getDefault: async () => undefined,
    setDefault: async () => {},
    createApiClient: () => {
      throw new Error("unused");
    },
    fetch: async () => Response.json({ apps: [app("inventory", [signal]), app("mail", []), app("older")] }),
    readJson: async (response) => response.json(),
    print: (value) => void printed.push(value),
    write: async () => {},
    error: () => {},
    json: (value) => void printed.push(value),
    jsonLine: (value) => void printed.push(value),
    table: () => {},
  };
  await module.run(ctx);
  return printed;
};

test("the list of apps and one app say in words what is wrong", async () => {
  for (const args of [
    ["apps", "list"],
    ["apps", "get", "inventory"],
  ]) {
    const printed = (await invoke(args, "text")).map(String);
    expect(printed.filter((line) => line.includes("another version of Cloud"))).toEqual([`inventory: ${signal}`]);
  }
  expect((await invoke(["apps", "get", "mail"], "text")).join("\n")).not.toContain("another version of Cloud");
});

test("JSON has the same words in its own field, and nothing around it", async () => {
  const printed = await invoke(["apps", "list"], "json");
  expect(printed).toHaveLength(1);
  expect(JSON.stringify(printed[0])).toContain(signal);
});
