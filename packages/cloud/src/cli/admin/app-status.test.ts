import { expect, test } from "bun:test";
import { defineCliCommands } from "../commands";
import type { CloudCliContext, CloudCliFlags } from "../index";
import { appStatusCommands } from "./app-status";

const module = defineCliCommands({ name: "admin", summary: "Application migration", commands: appStatusCommands });
const invoke = async (args: string[], flags: CloudCliFlags, result: unknown, outputMode: "text" | "json" = "json") => {
  const output: unknown[] = [],
    requests: { path: string; body: unknown; method: string | undefined }[] = [];
  const ctx: CloudCliContext = {
    args: ["apps", ...args],
    flags,
    options: { profile: "test", server: "https://test.example", token: "test", output: outputMode },
    getDefault: async () => undefined,
    setDefault: async () => {},
    createApiClient: () => {
      throw new Error("Unused");
    },
    fetch: async (path, init) => {
      requests.push({ path, method: init?.method, body: typeof init?.body === "string" ? JSON.parse(init.body) : null });
      return Response.json(result);
    },
    readJson: async (response) => response.json(),
    print: (value) => output.push(value),
    write: async () => {},
    error: () => {},
    json: (value) => output.push(value),
    jsonLine: (value) => output.push(value),
    table: (rows) => output.push(rows),
  };
  const code = await module.run(ctx);
  return { code, output, requests };
};
test("status preserves machine JSON, explicit inventory and exceptions, and never exits zero for incomplete data", async () => {
  for (const needsAttention of [true, false]) {
    const result = {
      needsAttention,
      apps: [],
      registryIssues: [],
      observation: { startedAt: null, lastLegacyUseAt: null, observedAt: "2030-01-02T00:00:00.000Z", windowSeconds: null, complete: false },
    };
    expect(await invoke(["migration", "status"], { strict: true, expect: "mail,inventory", "allow-env": "inventory" }, result)).toEqual({
      code: needsAttention ? 1 : 0,
      output: [result],
      requests: [{ path: "/api/admin/apps/status?expect=mail%2Cinventory&allowEnv=inventory", body: {}, method: "POST" }],
    });
    expect((await invoke(["migration", "status"], {}, result)).code).toBe(needsAttention ? 1 : 0);
  }
  await expect(invoke(["migration", "status"], { expect: "core" }, {})).rejects.toThrow("Core and Gateway");
  await expect(invoke(["migration", "status"], { "allow-env": "../wrong" }, {})).rejects.toThrow("App ID");
  await expect(invoke(["migration", "status"], {}, { apps: [] })).rejects.toThrow();
});

test("status includes rejected starts and attention reasons in text and machine JSON", async () => {
  const lastRejectedStart = { at: "2030-01-02T00:00:00.000Z", reason: "revoked", keyId: null };
  const result = {
    needsAttention: true,
    registryIssues: [],
    observation: { startedAt: null, lastLegacyUseAt: null, observedAt: "2030-01-02T00:00:00.000Z", windowSeconds: 86400, complete: false },
    apps: [
      {
        appId: "mail",
        status: "stopped",
        expectedBy: ["expect"],
        allowedEnv: false,
        needsAttention: true,
        attentionReasons: ["last_rejected_start"],
        lastRejectedStart,
        instances: [],
        probes: [],
      },
    ],
  };
  const json = await invoke(["migration", "status"], { "observation-seconds": "86400" }, result);
  expect(json.output).toEqual([result]);
  expect(json.requests[0]?.path).toContain("windowSeconds=86400");
  const text = await invoke(["migration", "status"], {}, result, "text");
  expect(text.code).toBe(1);
  expect(text.output).toContain("mail: last_rejected_start");
  expect(text.output).toContain("mail: lastRejectedStart 2030-01-02T00:00:00.000Z · revoked · key unknown");
});
test("text output says what an app without a live instance needs and which services the check leaves out", async () => {
  const app = (appId: string, attentionReasons: string[]) => ({
    appId,
    status: attentionReasons.length ? "stopped" : "core",
    expectedBy: ["keys"],
    allowedEnv: false,
    needsAttention: attentionReasons.length > 0,
    attentionReasons,
    lastRejectedStart: null,
    instances: [],
    probes: [],
  });
  const result = (apps: ReturnType<typeof app>[]) => ({
    needsAttention: apps.some((entry) => entry.needsAttention),
    registryIssues: [],
    observation: { startedAt: null, lastLegacyUseAt: null, observedAt: "2030-01-02T00:00:00.000Z", windowSeconds: 1, complete: true },
    apps,
  });
  const hint = "no_live_instance: start the app, or leave it out of --expect and revoke its key if this installation does not run it";
  const open = await invoke(["migration", "status"], {}, result([app("mail", []), app("pwa", ["no_live_instance"])]), "text");
  expect(open.code).toBe(1);
  expect(open.output).toContain(hint);
  const complete = await invoke(["migration", "status"], {}, result([app("mail", [])]), "text");
  expect(complete.code).toBe(0);
  expect(complete.output).not.toContain(hint);
  expect(complete.output).toContain(
    "Not part of this check: core and gateway keep their environment values, the Code runner never receives any",
  );
});
test("observation begins through the administrator write endpoint", async () => {
  const result = { startedAt: "2030-01-02T00:00:00.000Z" };
  expect((await invoke(["migration", "observe"], {}, result)).requests).toEqual([
    { path: "/api/admin/apps/observation", body: {}, method: "POST" },
  ]);
});
