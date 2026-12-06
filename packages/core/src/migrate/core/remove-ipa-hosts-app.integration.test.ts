import { afterAll, beforeAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { SQL } from "bun";
import { suiteFor, useFreshDatabase } from "../../../../../scripts/fixtures/test-infra";
import { migrate } from "./remove-ipa-hosts-app";

suiteFor(
  "database",
  "nats",
  "valkey",
)("removed ipa-hosts application data", () => {
  let disposable: Awaited<ReturnType<typeof useFreshDatabase>>;
  let db: SQL;
  beforeAll(async () => {
    disposable = await useFreshDatabase("remove_ipa_hosts_app");
    db = new SQL(disposable.url);
    await (await import("../../runtime-helpers")).runCoreSetup();
  }, 120_000);
  afterAll(async () => {
    await db?.close();
    await sql.close();
    await disposable?.drop();
  });

  test("drops the host mirror and the application's state once, moves rail entries to FreeIPA, and keeps its settings", async () => {
    await db`DELETE FROM settings.migrations WHERE name = 'remove-ipa-hosts-app-v1'`;
    await db`CREATE SCHEMA ipa_hosts; CREATE TABLE ipa_hosts.hosts (fqdn text PRIMARY KEY);
      INSERT INTO ipa_hosts.hosts VALUES ('a.example.test'), ('b.example.test')`.simple();
    for (const appId of ["ipa-hosts", "freeipa"]) await db`INSERT INTO core.known_apps(id, name) VALUES (${appId}, ${appId})`;
    await db`INSERT INTO auth.app_access_state(app_id) VALUES ('ipa-hosts')`;
    const [person] = await db<{ id: string }[]>`INSERT INTO auth.users(uid, provider, profile) VALUES ('rail-admin', 'local', 'user')
      RETURNING id`;
    await db`INSERT INTO auth.rail_shortcuts(id, position, shortcut)
      VALUES ('hosts', 1, '{"id": "hosts", "kind": "app", "appId": "ipa-hosts"}'::jsonb)`;
    await db`INSERT INTO auth.rail_preferences(user_id, revision, visibility, shortcuts) VALUES (${person?.id}::uuid, 1,
      '{"ipa-hosts": true, "mail": false}'::jsonb,
      '[{"id": "m", "kind": "app", "appId": "mail"}, {"id": "h", "kind": "app", "appId": "ipa-hosts"}]'::jsonb)`;
    await db`INSERT INTO settings.entries(key, value) VALUES ('freeipa.url', '"https://ipa.example.test"')
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;

    await migrate(db);
    await migrate(db);

    expect((await db`SELECT to_regnamespace('ipa_hosts') IS NULL AS absent`)[0]?.absent).toBe(true);
    expect<unknown>(await db`SELECT id FROM core.known_apps WHERE id IN ('ipa-hosts', 'freeipa') ORDER BY id`).toEqual([{ id: "freeipa" }]);
    expect<unknown>(await db`SELECT app_id FROM auth.app_access_state WHERE app_id = 'ipa-hosts'`).toEqual([]);
    expect<unknown>(await db`SELECT key FROM settings.entries WHERE key = 'freeipa.url'`).toEqual([{ key: "freeipa.url" }]);
    expect<unknown>(await db`SELECT shortcut->>'appId' AS app FROM auth.rail_shortcuts WHERE id = 'hosts'`).toEqual([{ app: "freeipa" }]);
    expect<unknown>(
      await db`SELECT visibility, shortcuts, revision FROM auth.rail_preferences WHERE user_id = ${person?.id}::uuid`,
    ).toEqual([
      {
        visibility: { freeipa: true, mail: false },
        shortcuts: [
          { id: "m", kind: "app", appId: "mail" },
          { id: "h", kind: "app", appId: "freeipa" },
        ],
        revision: 2,
      },
    ]);
    const events = await db<{ counts: Record<string, number> }[]>`SELECT metadata->'counts' AS counts FROM audit.events
      WHERE action = 'app.removed' AND target_id = 'ipa-hosts'`;
    expect(events).toHaveLength(1);
    expect(events[0]?.counts).toMatchObject({ "ipa_hosts.hosts": 2, "core.known_apps": 1, "auth.app_access_state": 1 });
  });
});
