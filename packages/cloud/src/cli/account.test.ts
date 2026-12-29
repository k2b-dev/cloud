import { describe, expect, test } from "bun:test";
import account from "./account";
import type { CloudCliContext, CloudCliFlags, CloudCliOutputMode } from "./index";

function fixture(
  args: string[],
  flags: CloudCliFlags = {},
  output: CloudCliOutputMode = "text",
  options: { createdAccess?: "full" | "models"; revokeFails?: boolean; creationCode?: string; profileCode?: string; user?: unknown } = {},
) {
  const lines: string[] = [];
  const tables: Record<string, unknown>[][] = [];
  const calls: { path: string; method: string; body: unknown }[] = [];
  const credentials = [
    { id: "full", name: "Full", state: "active", scopes: [], tokenPrefix: "full-prefix", expiresAt: null, lastUsedAt: null },
    {
      id: "models",
      name: "Models",
      state: "account_disabled",
      scopes: ["ai:inference"],
      tokenPrefix: "models-prefix",
      expiresAt: null,
      lastUsedAt: null,
    },
  ];
  const ctx: CloudCliContext = {
    args,
    flags,
    options: { profile: "test", server: "http://cloud.test", token: "token", output },
    getDefault: async () => undefined,
    setDefault: async () => undefined,
    createApiClient: () => {
      throw new Error("unused");
    },
    fetch: async (path, init) => {
      const body: unknown = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ path: String(path), method: init?.method ?? "GET", body });
      if (init?.method === "POST" && options.creationCode) return Response.json({ code: options.creationCode }, { status: 403 });
      if (init?.method === "PATCH" && options.profileCode) return Response.json({ code: options.profileCode }, { status: 403 });
      if (!init?.method && String(path) === "/api/me" && options.user) return Response.json(options.user);
      if (init?.method === "DELETE") return Response.json({ message: "Revoked." }, { status: options.revokeFails ? 500 : 200 });
      const access = options.createdAccess ?? flags.access ?? "full";
      return Response.json(
        init?.method === "POST" ? { credential: credentials[access === "models" ? 1 : 0], token: "new-token" } : { items: credentials },
      );
    },
    readJson: async (response) => {
      if (!response.ok) throw new Error("request failed");
      return response.json();
    },
    print: (text = "") => lines.push(text),
    error: (text) => lines.push(text),
    write: async (text) => void lines.push(text),
    json: (value) => lines.push(JSON.stringify(value)),
    jsonLine: (value) => lines.push(JSON.stringify(value)),
    table: (rows) => void tables.push(rows),
  };
  return { ctx, lines, tables, calls, credentials };
}
describe("account API key access", () => {
  for (const access of ["full", "models"] as const) {
    test(`creates ${access} keys and prints the models-only instruction when needed`, async () => {
      const f = fixture(["api-keys", "create", "Client"], { access });
      await account.run(f.ctx);
      expect(f.calls[0]).toMatchObject({ path: "/api/me/api-keys", body: { name: "Client", access } });
      expect(f.lines[0]).toContain("Token: new-token");
      expect(f.lines.join("\n").includes("/api/ai/openai/v1")).toBe(access === "models");
    });
  }
  test("prints the hint based on the returned credential", async () => {
    const f = fixture(["api-keys", "create", "Client"], { access: "full" }, "text", { createdAccess: "models" });
    await account.run(f.ctx);
    expect(f.lines.join("\n")).toContain("/api/ai/openai/v1");
  });
  for (const output of ["text", "json"] as const) {
    test(`revokes unexpected full-access keys without exposing the token in ${output} output`, async () => {
      const f = fixture(["api-keys", "create", "Client"], { access: "models" }, output, { createdAccess: "full" });
      await expect(account.run(f.ctx)).rejects.toThrow(
        "This Cloud does not support models-only API keys. The full-access key it created was revoked.",
      );
      expect(f.calls).toHaveLength(2);
      expect(f.calls[1]).toMatchObject({ path: "/api/me/api-keys/full", method: "DELETE" });
      expect(f.lines.join("\n")).not.toContain("new-token");
      expect(f.lines).toHaveLength(0);
    });
    test(`reports failed automatic revocation without exposing the token in ${output} output`, async () => {
      const f = fixture(["api-keys", "create", "Client"], { access: "models" }, output, {
        createdAccess: "full",
        revokeFails: true,
      });
      await expect(account.run(f.ctx)).rejects.toThrow(
        "The key was created with full access and could not be revoked automatically. Run: cld account api-keys revoke full --yes",
      );
      expect(f.calls).toHaveLength(2);
      expect(f.calls[1]).toMatchObject({ path: "/api/me/api-keys/full", method: "DELETE" });
      expect(f.lines.join("\n")).not.toContain("new-token");
      expect(f.lines).toHaveLength(0);
    });
  }
  test("defaults to full and rejects invalid access without a request", async () => {
    const f = fixture(["api-keys", "create", "Client"]);
    await account.run(f.ctx);
    expect(f.calls[0]?.body).toMatchObject({ access: "full" });
    const invalid = fixture(["api-keys", "create", "Client"], { access: "other" });
    await expect(account.run(invalid.ctx)).rejects.toThrow();
    expect(invalid.calls).toHaveLength(0);
  });
  test("table includes access and state while JSON list remains the server payload", async () => {
    const f = fixture(["api-keys", "list"]);
    await account.run(f.ctx);
    expect(f.tables[0]?.map((row) => [row.access, row.state])).toEqual([
      ["full", "Active"],
      ["models", "Account disabled"],
    ]);
    const json = fixture(["api-keys", "list"], {}, "json");
    await account.run(json.ctx);
    expect(JSON.parse(json.lines[0] ?? "")).toEqual({ items: json.credentials });
  });
  test("JSON creation has no extra instruction", async () => {
    const f = fixture(["api-keys", "create", "Client"], { access: "models" }, "json");
    await account.run(f.ctx);
    expect(f.lines).toHaveLength(1);
    expect(JSON.parse(f.lines[0] ?? "")).toEqual({ credential: f.credentials[1], token: "new-token" });
  });
});

for (const code of ["BROWSER_SIGN_IN_REQUIRED", "REAUTHENTICATE"]) {
  test(`changing SSH keys explains ${code} without retrying`, async () => {
    const user = { ipa: { sshPublicKeys: [] } };
    const f = fixture(["ssh-keys", "add", "ssh-ed25519", "AAAAC3Nza"], {}, "text", { profileCode: code, user });
    await expect(account.run(f.ctx)).rejects.toThrow(
      code === "BROWSER_SIGN_IN_REQUIRED"
        ? "Change SSH keys in the browser: http://cloud.test/me"
        : "Sign in again in the browser, then change the SSH keys: http://cloud.test/me",
    );
    expect(f.calls.map((call) => call.method)).toEqual(["GET", "PATCH"]);
    expect(f.lines).toHaveLength(0);
  });
  test(`API key creation explains ${code} without retrying`, async () => {
    const f = fixture(["api-keys", "create", "Client"], {}, "text", { creationCode: code });
    await expect(account.run(f.ctx)).rejects.toThrow(
      code === "BROWSER_SIGN_IN_REQUIRED"
        ? "Create API keys in the browser: http://cloud.test/me/security"
        : "Sign in again in the browser, then create the API key: http://cloud.test/me/security",
    );
    expect(f.calls).toHaveLength(1);
    expect(f.lines).toHaveLength(0);
  });
}

test("the own activity says which key acted, and has no such column when none did", async () => {
  const entry = { createdAt: "2026-12-27T12:00:00.000Z", outcome: "allowed", action: "accounts.user.update", label: "Profile updated" };
  for (const [items, keys] of [
    [[{ id: 1, ...entry }], ["time", "outcome", "action", "label"]],
    [
      [
        { id: 2, ...entry, actor: "Anna via Backup script" },
        { id: 1, ...entry },
      ],
      ["time", "outcome", "action", "label", "actor"],
    ],
  ] as const) {
    const f = fixture(["activity"]);
    const columns: unknown[] = [];
    f.ctx.fetch = async () => Response.json({ items });
    f.ctx.table = (rows, shown) => {
      f.tables.push(rows);
      columns.push(...shown.map((column) => column.key));
    };
    await account.run(f.ctx);
    expect(columns).toEqual([...keys]);
    expect(f.tables[0]!.map((row) => row.actor)).toEqual(items.map((item) => ("actor" in item ? item.actor : "")));
  }
});
