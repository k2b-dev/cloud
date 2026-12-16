import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { SQL } from "bun";
import { useUnitClients } from "../../../../scripts/fixtures/unit-clients";
import * as registry from "../_internal/registry";
import { sql } from "../runtime/clients";
import type { RequestAuthority } from "../server";
import * as access from "../server/services/access";
import * as users from "../services/accounts/users";
import * as appAccess from "../services/app-access";
import { buildProjectedUser } from "../services/session/user";
import { aiSkills, type SkillRow } from "./skills";

useUnitClients();

const user = buildProjectedUser({ id: "11111111-1111-4111-8111-111111111111", provider: "local", profile: "user", effective_admin: false });
const authority: RequestAuthority = {
  actor: { kind: "user", user, sessionKind: "app" },
  accessSubject: { type: "user", userId: user.id },
  credentialKind: "oauth",
  scopes: ["core:read"],
};
const row: SkillRow = {
  id: "22222222-2222-4222-8222-222222222222",
  short_id: "sKi234",
  managed_key: null,
  name: "private-skill",
  description: "Private instructions.",
  instructions: "Do work.",
  extra_frontmatter: {},
  revision: 1,
  created_at: "2026-10-01T00:00:00Z",
  updated_at: "2026-10-01T00:00:00Z",
};
const clients: SQL[] = [];
afterEach(async () => {
  mock.restore();
  await Promise.all(clients.splice(0).map((client) => client.close()));
});

test("every Skill mutation keeps the resolved authority and stops before effects when access is denied", async () => {
  const apps = [
    {
      id: "private",
      name: "Private",
      description: "Private",
      icon: "ti ti-lock",
      routes: [],
      baseUrl: "http://private.invalid",
      access: { kind: "signedIn" as const },
    },
  ];
  spyOn(registry, "listApps").mockResolvedValue(apps);
  const resolve = spyOn(appAccess, "usableAppIds").mockResolvedValue(new Set());
  const reloadRoles = spyOn(users, "getRoles").mockImplementation(async () => {
    throw new Error("Must keep effective phone roles");
  });
  const client = new SQL("postgres://localhost/unused_test");
  clients.push(client);
  let denied = false;
  const directoryLocks = new Set(
    [
      "auth.groups",
      "auth.group_groups_v2",
      "auth.user_groups_v2",
      "auth.service_account_groups",
      "auth.ipa_user_effective_groups",
      "settings.entries",
    ].map((table) => `LOCK TABLE ${table} IN SHARE MODE NOWAIT`),
  );
  const answer = (statement: string) => {
    const query = statement.replace(/\s+/g, " ").trim();
    if (denied) throw new Error(`Unexpected effect or query after denial: ${query}`);
    // Reading the wait budget and retaining authority precede the permission decision; they mutate no domain data.
    if (
      query ===
      "SELECT setting::int AS timeout, current_setting('transaction_isolation') AS isolation FROM pg_settings WHERE name = 'statement_timeout'"
    )
      return Promise.resolve([{ timeout: 0, isolation: "read committed" }]);
    if (
      query === "SAVEPOINT access_mutation_directory" ||
      query === "RELEASE SAVEPOINT access_mutation_directory" ||
      directoryLocks.has(query)
    )
      return Promise.resolve([]);
    if (query.startsWith("SELECT * FROM ai.skills") || query.startsWith("SELECT id FROM ai.skills")) return Promise.resolve([row]);
    if (query.startsWith("SELECT id, (account_expires")) return Promise.resolve([{ id: user.id, active: true }]);
    if (query.startsWith("SELECT service_account_id, user_id FROM auth.access")) return Promise.resolve([]);
    if (query.startsWith("SELECT id FROM ai.projects")) return Promise.resolve([{ id: "33333333-3333-4333-8333-333333333333" }]);
    if (query.startsWith("SELECT requested.id, access.permission")) {
      denied = true;
      return Promise.resolve([]);
    }
    throw new Error(`Unexpected effect or query before denial: ${query}`);
  };
  const tx = Object.assign(
    new Proxy(client, {
      apply(_target, _receiver, [strings]) {
        return answer(strings.join("?"));
      },
      get(target, key, receiver) {
        if (key === "unsafe") return answer;
        return Reflect.get(target, key, receiver);
      },
    }),
    {
      savepoint: async () => {
        throw new Error("Unexpected savepoint after denial");
      },
    },
  );
  spyOn(sql, "begin").mockImplementation(async (run) => {
    if (typeof run !== "function") throw new Error("Expected transaction callback");
    denied = false;
    return run(tx);
  });
  // The project grants admin in both contexts. The Skill decision must still deny the link.
  const grants = spyOn(access, "getEffectivePermissions").mockResolvedValue(["admin"]);
  const subject = { actor: authority.actor, accessSubject: authority.accessSubject };
  const grantId = "gRa234";
  const content = { expectedRevision: 1, name: row.name, description: row.description, instructions: row.instructions };
  const results = [
    await aiSkills.update(row.id, subject, content, authority),
    await aiSkills.delete(row.id, subject, authority),
    await aiSkills.setReference(row.id, subject, { expectedRevision: 1, path: "references/a.md", content: "A" }, authority),
    await aiSkills.setReferences(
      row.id,
      subject,
      { expectedRevision: 1, references: [{ path: "references/a.md", content: "A" }] },
      authority,
    ),
    await aiSkills.removeReference(row.id, subject, { expectedRevision: 1, path: "references/a.md" }, authority),
    await aiSkills.setEnabled(row.id, subject, false, authority),
    await aiSkills.grantAccess(row.id, subject, { principal: { type: "authenticated" }, permission: "read" }, undefined, authority),
    await aiSkills.updateAccess(row.id, grantId, subject, "read", undefined, authority),
    await aiSkills.revokeAccess(row.id, grantId, subject, undefined, authority),
    await aiSkills.linkProject(row.id, "33333333-3333-4333-8333-333333333333", true, subject, authority),
  ];
  expect(grants).toHaveBeenCalledTimes(2);
  expect(results).toEqual([null, false, null, null, null, null, null, false, false, false]);
  expect(resolve).toHaveBeenCalledTimes(results.length);
  for (const [received, registered] of resolve.mock.calls) {
    expect(received).toBe(authority);
    expect(registered).toBe(apps);
  }
  expect(reloadRoles).not.toHaveBeenCalled();
});

test.each(["code-authoring", { id: "Sk2345" }])("guests cannot explicitly load Code authoring by name or ID (%j)", async (selector) => {
  spyOn(registry, "listApps").mockResolvedValue([]);
  spyOn(appAccess, "usableAppIds").mockResolvedValue(new Set());
  const client = new SQL("postgres://localhost/unused_test");
  clients.push(client);
  const tx = Object.assign(
    new Proxy(client, {
      apply(_target, _receiver, [strings]) {
        expect(strings.join("?").replace(/\s+/g, " ").trim()).toStartWith("SELECT * FROM ai.skills");
        return Promise.resolve([{ ...row, name: "code-authoring" }]);
      },
    }),
    {
      savepoint: async () => {
        throw new Error("Guest loading must stop before a savepoint");
      },
    },
  );
  spyOn(sql, "begin").mockImplementation(async (run) => {
    if (typeof run !== "function") throw new Error("Expected transaction callback");
    return run(tx);
  });
  const guest = { ...authority, actor: { kind: "user" as const, user: { ...user, profile: "guest" as const } } };
  expect(
    await aiSkills.loadForTurn(
      "33333333-3333-4333-8333-333333333333",
      selector,
      { actor: guest.actor, accessSubject: guest.accessSubject },
      guest,
    ),
  ).toBeNull();
});
