import { expect, test } from "bun:test";
import account from "./account";
import type { CloudCliContext, CloudCliFlags, CloudCliOutputMode } from "./index";

function fixture(
  args: string[],
  flags: CloudCliFlags = {},
  output: CloudCliOutputMode = "text",
  options: { profileCode?: string; user?: unknown } = {},
) {
  const lines: string[] = [];
  const tables: Record<string, unknown>[][] = [];
  const calls: { path: string; method: string; body: unknown }[] = [];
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
      if (init?.method === "PATCH" && options.profileCode) return Response.json({ code: options.profileCode }, { status: 403 });
      if (!init?.method && String(path) === "/api/me" && options.user) return Response.json(options.user);
      throw new Error(`Unexpected request: ${path}`);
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
  return { ctx, lines, tables, calls };
}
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
