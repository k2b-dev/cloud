import { expect, test } from "bun:test";
import { defineCliCommands } from "../commands";
import type { CloudCliContext, CloudCliFlags, CloudCliOutputMode } from "../index";
import { SERVICE_ACCOUNT_CLIENT_SCOPES, serviceAccountCommands } from "./service-accounts";

const account = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Release bot",
  status: "active",
  waitsForApp: false,
  owner: { kind: "organization" },
  managedBy: null,
  createdBy: null,
  createdAt: "2026-11-03T00:00:00Z",
};
const ofObject = { ...account, name: "Import", owner: { kind: "resource", ref: { type: "inventory.item", id: "i_1" } } };
const key = {
  id: "22222222-2222-4222-8222-222222222222",
  serviceAccountId: account.id,
  name: "Automation",
  kind: "api_token",
  status: "active",
  tokenPrefix: "cld_fixture",
  createdBy: null,
  createdAt: "2026-11-03T00:00:00Z",
  expiresAt: null,
  lastUsedAt: null,
  revokedAt: null,
  revokedBy: null,
};
const listedKey = {
  ...key,
  state: "active",
  serviceAccount: { id: account.id, name: account.name, status: "active", waitsForApp: false },
  owner: { kind: "organization" },
};
const accountPath = `/api/admin/identity/service-accounts/${account.id}`;
const page = (items: unknown[]) => ({ items, page: 1, perPage: 500, total: items.length, hasNext: false });
const keyPage = (credentials: unknown[]) => ({
  credentials,
  pagination: { page: 1, per_page: 100, total: credentials.length, total_pages: 1, has_next: false },
});

const fixture = (
  args: string[],
  flags: CloudCliFlags = {},
  {
    output = "text",
    locale = "en",
    respond,
  }: { output?: CloudCliOutputMode; locale?: string; respond?: (path: string, method: string) => unknown } = {},
) => {
  const requests: { path: string; method: string; body: unknown }[] = [];
  const printed: unknown[] = [];
  const saved: unknown[] = [];
  const ctx: CloudCliContext = {
    args: ["service-accounts", ...args],
    flags,
    options: { profile: "test", server: "https://cloud.example.test", token: "test", output, locale },
    getDefault: async () => undefined,
    setDefault: async () => {},
    profiles: {
      saveClientCredentials: async (input) => {
        saved.push(input);
      },
    },
    createApiClient: () => {
      throw new Error("unused");
    },
    fetch: async (path, init) => {
      const method = init?.method ?? "GET";
      requests.push({ path, method, body: typeof init?.body === "string" ? JSON.parse(init.body) : null });
      if (respond) return Response.json(respond(path, method));
      if (method === "DELETE") return Response.json({ revoked: true });
      if (path.endsWith("/api-keys")) return Response.json({ credential: key, token: "fictional-one-time-token" });
      if (path.startsWith("/api/accounts/service-accounts")) return Response.json(keyPage([listedKey]));
      if (path === "/api/oauth/admin/clients")
        return Response.json({
          id: "client",
          clientId: "oauth-client",
          clientSecret: "fictional-client-secret",
          name: "Service account: Release bot",
          scopes: [...SERVICE_ACCOUNT_CLIENT_SCOPES],
        });
      if (method === "POST" || path === accountPath) return Response.json(account);
      return Response.json(page([account]));
    },
    readJson: (response) => response.json(),
    print: (value) => {
      printed.push(value);
    },
    write: async () => {},
    error: () => {},
    json: (value) => {
      printed.push(value);
    },
    jsonLine: (value) => {
      printed.push(value);
    },
    table: (rows, columns) => {
      printed.push(
        rows.map((row) => Object.fromEntries(columns.map((column) => [column.key, column.value ? column.value(row) : row[column.key]]))),
      );
    },
  };
  return {
    requests,
    printed,
    saved,
    run: () => defineCliCommands({ name: "admin", summary: "Accounts", commands: serviceAccountCommands }).run(ctx),
  };
};
const shown = (printed: unknown[]) => (printed[0] as { key: string; value: string }[]).map((row) => `${row.key}: ${row.value}`);

test("shows in words that an account waits for its app, and whose it is", async () => {
  const waiting = { ...ofObject, status: "waiting", waitsForApp: true };
  const en = fixture(["show", account.id], {}, { respond: () => waiting });
  await en.run();
  expect(en.requests).toEqual([{ path: accountPath, method: "GET", body: null }]);
  expect(shown(en.printed)).toEqual(["Name: Import", `ID: ${account.id}`, "Belongs to: inventory.item i_1", "Status: waiting for its app"]);
  const de = fixture(["show", account.id], {}, { locale: "de", respond: () => waiting });
  await de.run();
  expect(shown(de.printed)).toContain("Status: wartet auf die App");
  // that an administrator disabled it and that it waits are two facts
  const both = fixture(["show", account.id], {}, { respond: () => ({ ...waiting, status: "disabled" }) });
  await both.run();
  expect(shown(both.printed)).toContain("Status: disabled, and waits for its app");
  const person = { kind: "person", userId: key.id, uid: "ada", name: "Ada Example", mail: null };
  const ofPerson = fixture(["show", account.id], {}, { respond: () => ({ ...account, owner: person }) });
  await ofPerson.run();
  expect(shown(ofPerson.printed)).toContain("Belongs to: person ada");
  // The account of an agent is no key that the person made, so it says who keeps it and for what.
  const managedBy = { appId: "core", for: { type: "core.agent", id: "aB3xYz" } };
  const ofAgent = fixture(["show", account.id], {}, { respond: () => ({ ...account, name: "Gustav", owner: person, managedBy }) });
  await ofAgent.run();
  expect(shown(ofAgent.printed)).toEqual([
    "Name: Gustav",
    `ID: ${account.id}`,
    "Belongs to: person ada",
    "Managed by: core, for core.agent aB3xYz",
    "Status: active",
  ]);
});

test("enables and disables only with --yes, and shows the status that the account has afterwards", async () => {
  for (const [name, status] of [
    ["enable", "active"],
    ["disable", "disabled"],
  ] as const) {
    const respond = () => ({ ...account, status });
    const refused = fixture([name, account.id], {}, { respond });
    await expect(refused.run()).rejects.toThrow("requires --yes");
    expect(refused.requests).toEqual([]);
    const done = fixture([name, account.id], { yes: true }, { respond });
    await done.run();
    expect(done.requests).toEqual([
      { path: accountPath, method: "GET", body: null },
      { path: accountPath, method: "PATCH", body: { status } },
    ]);
    expect(shown(done.printed)).toContain(`Status: ${status}`);
  }
  // An account that was disabled while it waited waits again.
  const again = fixture(["enable", account.id], { yes: true }, { respond: () => ({ ...ofObject, status: "waiting", waitsForApp: true }) });
  await again.run();
  expect(shown(again.printed)).toContain("Status: waiting for its app");
});

for (const output of ["text", "json", "jsonl"] as const)
  test(`keys create prints the token exactly once in ${output}`, async () => {
    const f = fixture(["keys", "create", "release BOT"], { name: "Automation", expires: "2027-01-01T00:00:00Z" }, { output });
    await f.run();
    expect(f.requests).toEqual([
      { path: "/api/admin/identity/service-accounts?search=release+BOT&page=1&perPage=500", method: "GET", body: null },
      { path: `${accountPath}/api-keys`, method: "POST", body: { name: "Automation", expiresAt: "2027-01-01T00:00:00Z" } },
    ]);
    expect(f.printed).toEqual(output === "text" ? ["fictional-one-time-token"] : [{ credential: key, token: "fictional-one-time-token" }]);
  });

test("keys create needs a name and knows neither scopes nor a purpose any more", async () => {
  for (const flags of [{}, { name: "Models", models: true }, { name: "Limited", scopes: "read" }] as CloudCliFlags[]) {
    const f = fixture(["keys", "create", account.id], flags);
    await expect(f.run()).rejects.toThrow();
    expect(f.requests).toEqual([]);
  }
});

test("an ambiguous or unknown name stops a command before it changes anything", async () => {
  for (const [items, message] of [
    [[account, { ...account, id: key.id }], "Several service accounts match"],
    [[], "No service account of the organization is named"],
  ] as const) {
    const f = fixture(["disable", account.name], { yes: true }, { respond: () => page([...items]) });
    await expect(f.run()).rejects.toThrow(message);
    expect(f.requests).toHaveLength(1);
  }
});

test("keys list names the account and its owner for each key, of all accounts or of one", async () => {
  const credentials = [
    listedKey,
    { ...listedKey, name: "Old", state: "expired" },
    { ...listedKey, name: "Gone", state: "revoked" },
    {
      ...listedKey,
      name: "Stopped",
      state: "account_disabled",
      serviceAccount: { ...listedKey.serviceAccount, status: "disabled" },
      owner: ofObject.owner,
    },
    { ...listedKey, name: "Locked", state: "owner_locked" },
  ];
  const all = fixture(["keys", "list"], { owner: "object", status: "active", search: "auto" }, { respond: () => keyPage(credentials) });
  await all.run();
  expect(all.requests.map((request) => request.path)).toEqual([
    "/api/accounts/service-accounts?page=1&per_page=100&search=auto&owner=object&status=active",
  ]);
  const rows = all.printed[0] as Record<string, unknown>[];
  expect(rows.map((row) => [row.name, row.status, row.account, row.owner])).toEqual([
    ["Automation", "active", "Release bot", "organization"],
    ["Old", "expired", "Release bot", "organization"],
    ["Gone", "revoked", "Release bot", "organization"],
    ["Stopped", "account disabled", "Release bot", "inventory.item i_1"],
    ["Locked", "person locked", "Release bot", "organization"],
  ]);
  const one = fixture(["keys", "list", account.id], {}, { output: "json" });
  await one.run();
  expect(one.requests[1]?.path).toBe(`/api/accounts/service-accounts?page=1&per_page=100&serviceAccountId=${account.id}`);
  expect(one.printed).toEqual([keyPage([listedKey])]);
  await expect(fixture(["keys", "list"], { kind: "agent" }).run()).rejects.toThrow();
});

test("keys revoke requires confirmation before any request and revokes through the route of the account", async () => {
  const no = fixture(["keys", "revoke", account.id, key.id], {}, { locale: "de" });
  await expect(no.run()).rejects.toThrow("erfordert --yes");
  expect(no.requests).toEqual([]);
  const invalid = fixture(["keys", "revoke", account.id, "invalid"], { yes: true });
  await expect(invalid.run()).rejects.toThrow();
  expect(invalid.requests).toEqual([]);
  const revoked = fixture(["keys", "revoke", account.id, key.id], { yes: true }, { output: "json" });
  await revoked.run();
  expect(revoked.requests[1]).toEqual({ path: `${accountPath}/api-keys/${key.id}`, method: "DELETE", body: null });
  expect(revoked.printed).toEqual([{ revoked: true }]);
});

test("the OAuth client of a new account includes admin as a cap, and its secret is never printed", async () => {
  const f = fixture(["create", account.name], { profile: "release-bot", yes: true });
  await f.run();
  expect(SERVICE_ACCOUNT_CLIENT_SCOPES).toEqual(["openid", "profile", "email", "offline_access", "read", "write", "admin"]);
  expect(f.requests[0]?.body).toEqual({ name: account.name });
  expect(f.requests[1]?.body).toMatchObject({ scopes: [...SERVICE_ACCOUNT_CLIENT_SCOPES], serviceAccountId: account.id });
  expect(f.saved).toEqual([
    expect.objectContaining({ scope: SERVICE_ACCOUNT_CLIENT_SCOPES.join(" "), clientSecret: "fictional-client-secret" }),
  ]);
  expect(JSON.stringify(f.printed)).not.toContain("fictional-client-secret");
});
