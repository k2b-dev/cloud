import { expect, test } from "bun:test";
import { defineCliCommands } from "../commands";
import type { CloudCliContext, CloudCliFlags } from "../index";
import { serviceAccountCommands } from "./service-accounts";

const id = "11111111-1111-4111-8111-111111111111";
const run = async (args: string[], flags: CloudCliFlags, locale: string, status: string) => {
  const requests: { path: string; method: string; body: unknown }[] = [];
  const printed: string[] = [];
  const ctx: CloudCliContext = {
    args: ["service-accounts", ...args],
    flags,
    options: { profile: "test", server: "https://cloud.example.test", token: "test", output: "text", locale },
    getDefault: async () => undefined,
    setDefault: async () => {},
    createApiClient: () => {
      throw new Error("unused");
    },
    fetch: async (path, init) => {
      requests.push({ path, method: init?.method ?? "GET", body: typeof init?.body === "string" ? JSON.parse(init.body) : null });
      return Response.json({ id, name: "Import", status, owner: { kind: "resource", ref: { type: "inventory.item", id: "i_1" } } });
    },
    readJson: (response) => response.json(),
    print: () => {},
    write: async () => {},
    error: () => {},
    json: () => {},
    jsonLine: () => {},
    table: (rows) => {
      printed.push(...rows.map((row) => Object.values(row).join(": ")));
    },
  };
  await defineCliCommands({ name: "admin", summary: "Accounts", commands: serviceAccountCommands }).run(ctx);
  return { requests, printed };
};

test("shows in words that an account waits for its app, and whose it is", async () => {
  const { requests, printed } = await run(["show", id], {}, "en", "waiting");
  expect(requests).toEqual([{ path: `/api/admin/identity/service-accounts/${id}`, method: "GET", body: null }]);
  expect(printed).toEqual(["Name: Import", `ID: ${id}`, "Belongs to: inventory.item i_1", "Status: waiting for its app"]);
  expect((await run(["show", id], {}, "de", "waiting")).printed).toContain("Status: wartet auf die App");
});

test("enables and disables only with --yes, and shows the status that the account has afterwards", async () => {
  for (const [name, status] of [
    ["enable", "active"],
    ["disable", "disabled"],
  ] as const) {
    await expect(run([name, id], {}, "en", status)).rejects.toThrow("requires --yes");
    const { requests, printed } = await run([name, id], { yes: true }, "en", status);
    expect(requests).toEqual([{ path: `/api/admin/identity/service-accounts/${id}`, method: "PATCH", body: { status } }]);
    expect(printed).toContain(`Status: ${status}`);
  }
  // An account that was disabled while it waited waits again.
  expect((await run(["enable", id], { yes: true }, "en", "waiting")).printed).toContain("Status: waiting for its app");
});
