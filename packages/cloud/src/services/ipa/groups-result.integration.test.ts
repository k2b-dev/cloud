import { afterAll, afterEach, beforeEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { sql } from "../../runtime/clients";
import { freeipa } from "../../server/services";
import * as settings from "../settings";
import { preserveTestSettings } from "../settings/settings.test-fixture";
import * as groups from "./groups";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("ipa_group_results");
  afterAll(() => database.drop());
}

const config = {
  "freeipa.enable": true,
  "freeipa.url": "ipa.example.test",
  "freeipa.service_user": "fixture",
  "freeipa.service_password": "fictional",
  "freeipa.groups.base_sync": ["cloud"],
  "freeipa.groups.base_ipa_realm": ["people"],
};
const operations = ["addMember", "removeMember", "addManager", "removeManager"] as const;
const principals = ["user", "group"] as const;
type Operation = (typeof operations)[number];
type Principal = (typeof principals)[number];

suiteFor(
  "database",
  "valkey",
  "nats",
)("FreeIPA group mutation results", () => {
  preserveTestSettings(Object.keys(config));
  let userId: string;
  let groupId: string;
  let childId: string;
  let rpc: ReturnType<typeof spyOn<typeof freeipa.client, "call">>;
  beforeEach(async () => {
    setSystemTime(new Date("2026-12-02T12:00:00Z"));
    for (const [key, value] of Object.entries(config)) await settings.set(key, value);
    userId = (await sql`INSERT INTO auth.users(uid,provider,profile) VALUES('ada','ipa','user') RETURNING id`)[0]!.id;
    groupId = (await sql`INSERT INTO auth.groups(cn,name,provider) VALUES('team','team','ipa') RETURNING id`)[0]!.id;
    childId = (await sql`INSERT INTO auth.groups(cn,name,provider) VALUES('child','child','ipa') RETURNING id`)[0]!.id;
    rpc = spyOn(freeipa.client, "call").mockResolvedValue({ id: 0, error: null, result: { result: {} } });
  });
  afterEach(async () => {
    rpc.mockRestore();
    setSystemTime();
    await sql`DELETE FROM auth.users`;
    await sql`DELETE FROM auth.groups WHERE provider='ipa'`;
  });

  const isAdd = (operation: Operation) => operation.startsWith("add");
  const isManager = (operation: Operation) => operation.endsWith("Manager");
  const seed = async (operation: Operation, principal: Principal) => {
    if (isManager(operation)) {
      if (principal === "user") await sql`INSERT INTO auth.group_manager_users_v2(group_id,user_id) VALUES(${groupId},${userId})`;
      else await sql`INSERT INTO auth.group_manager_groups_v2(group_id,manager_group_id) VALUES(${groupId},${childId})`;
    } else if (principal === "user") await sql`INSERT INTO auth.user_groups_v2(group_id,user_id) VALUES(${groupId},${userId})`;
    else await sql`INSERT INTO auth.group_groups_v2(parent_group_id,child_group_id) VALUES(${groupId},${childId})`;
  };
  const mirrored = async (operation: Operation, principal: Principal) => {
    const rows = isManager(operation)
      ? principal === "user"
        ? await sql`SELECT 1 FROM auth.group_manager_users_v2 WHERE group_id=${groupId} AND user_id=${userId}`
        : await sql`SELECT 1 FROM auth.group_manager_groups_v2 WHERE group_id=${groupId} AND manager_group_id=${childId}`
      : principal === "user"
        ? await sql`SELECT 1 FROM auth.user_groups_v2 WHERE group_id=${groupId} AND user_id=${userId}`
        : await sql`SELECT 1 FROM auth.group_groups_v2 WHERE parent_group_id=${groupId} AND child_group_id=${childId}`;
    return rows.length > 0;
  };
  const invoke = (operation: Operation, principal?: Principal) =>
    groups[operation]({
      id: groupId,
      ipaSession: "fixture-session",
      ...(principal !== "group" ? { user: userId } : {}),
      ...(principal !== "user" ? { group: childId } : {}),
    });
  const rejected = (operation: Operation, principal: Principal, message: string) => {
    // FreeIPA puts failed beside the entry result, rather than inside it.
    const result = {
      result: {},
      failed: { [isManager(operation) ? "membermanager" : "member"]: { [principal]: [[principal === "user" ? "ada" : "child", message]] } },
    };
    rpc.mockResolvedValue({ id: 0, error: null, result });
  };

  for (const operation of operations) {
    for (const principal of principals) {
      test.each(["Insufficient access", "no such entry"])(
        `${operation} ${principal}: %s leaves the relation unchanged`,
        async (message) => {
          if (!isAdd(operation)) await seed(operation, principal);
          rejected(operation, principal, message);
          expect(await invoke(operation, principal)).toEqual({ ok: false, error: message, status: 400 });
          expect(await mirrored(operation, principal)).toBe(!isAdd(operation));
        },
      );

      test(`${operation} ${principal}: an unchanged directory result repairs the mirror and succeeds on retry`, async () => {
        if (!isAdd(operation)) await seed(operation, principal);
        rejected(operation, principal, isAdd(operation) ? "This entry is already a member" : "This entry is not a member");
        expect((await invoke(operation, principal)).ok).toBe(true);
        expect(await mirrored(operation, principal)).toBe(isAdd(operation));
        expect((await invoke(operation, principal)).ok).toBe(true);
        expect(await mirrored(operation, principal)).toBe(isAdd(operation));
      });

      test(`${operation} ${principal}: a successful result updates the mirror`, async () => {
        rpc.mockResolvedValueOnce({
          id: 0,
          error: null,
          result: { result: {}, failed: { member: { user: [], group: [] }, membermanager: { user: [], group: [] } } },
        });
        if (!isAdd(operation)) await seed(operation, principal);
        expect((await invoke(operation, principal)).ok).toBe(true);
        expect(await mirrored(operation, principal)).toBe(isAdd(operation));
      });

      test(`${operation} ${principal}: only the rejected side of a mixed result stays unchanged`, async () => {
        const accepted = principal === "user" ? "group" : "user";
        if (!isAdd(operation)) {
          await seed(operation, principal);
          await seed(operation, accepted);
        }
        rejected(operation, principal, "Insufficient access");
        expect(await invoke(operation)).toEqual({ ok: false, error: "Insufficient access", status: 400 });
        expect(await mirrored(operation, principal)).toBe(!isAdd(operation));
        expect(await mirrored(operation, accepted)).toBe(isAdd(operation));
      });
    }
  }
});
