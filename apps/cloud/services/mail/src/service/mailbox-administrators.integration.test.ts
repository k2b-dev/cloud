import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { asAnotherRequest } from "../../../../../../scripts/fixtures/transaction-pool-guard";
import { migrate } from "../migrate";
import {
  grantMailboxAccess,
  grantMailboxAccessAsPlatformAdmin,
  listMailboxAccess,
  revokeMailboxAccess,
  revokeMailboxAccessAsPlatformAdmin,
  updateMailboxAccess,
  updateMailboxAccessAsPlatformAdmin,
} from "./access";
import type { MailRequestContext } from "./auth";
import { localizeMailError } from "./error-messages";
import { createMailbox } from "./mailboxes";

type TestUser = { id: string; context: MailRequestContext };

const REFUSED = { ok: false as const, error: { code: "LAST_MANAGER", status: 409 } };

/**
 * A mailbox keeps at least one administrator whose account is active. Grants that
 * nobody can use — an expired or locked person, a disabled service account, a
 * group without an active member — do not count.
 */
suiteFor("database", "nats")("mail keeps an active mailbox administrator", () => {
  const suffix = crypto.randomUUID();
  const userIds: string[] = [];
  const groupIds: string[] = [];
  const serviceAccountIds: string[] = [];
  const mailboxIds: string[] = [];
  let owner: TestUser;
  let second: TestUser;
  let expired: TestUser;
  let locked: TestUser;
  let cloudAdmin: TestUser;
  let mailboxId = "";
  let ownerAccessId = "";

  const createUser = async (role: string, options: { admin?: boolean; status?: "locked"; expired?: boolean } = {}): Promise<TestUser> => {
    const uid = `mail-admins-${role}-${suffix}`;
    const [row] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name, admin, status, account_expires)
      VALUES (${uid}, 'local', 'user', ${role}, ${options.admin ?? false}, ${options.status ?? "active"},
        CASE WHEN ${options.expired ?? false} THEN now() - interval '1 day' END)
      RETURNING id
    `;
    userIds.push(row!.id);
    const roles = options.admin ? ["user", "admin"] : ["user"];
    const actor = {
      kind: "user",
      user: { id: row!.id, uid, provider: "local", profile: "user", displayName: role, roles, memberofGroupIds: [] },
    } as unknown as MailRequestContext["actor"];
    return {
      id: row!.id,
      context: { actor, accessSubject: { type: "user", userId: row!.id }, requestId: `mail-admins-${role}` },
    };
  };

  const createGroup = async (name: string, members: TestUser[] = []): Promise<string> => {
    const groupName = `mail-admins-${name}-${crypto.randomUUID()}`;
    const [group] = await sql<{ id: string }[]>`
      INSERT INTO auth.groups (cn, provider, name) VALUES (${groupName}, 'local', ${groupName}) RETURNING id
    `;
    groupIds.push(group!.id);
    for (const member of members)
      await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${member.id}::uuid, ${group!.id}::uuid)`;
    return group!.id;
  };

  const createServiceAccount = async (status: "active" | "disabled"): Promise<string> => {
    const [row] = await sql<{ id: string }[]>`
      INSERT INTO auth.service_accounts (name, kind, status)
      VALUES (${`mail-admins-${crypto.randomUUID()}`}, 'standalone', ${status})
      RETURNING id
    `;
    serviceAccountIds.push(row!.id);
    return row!.id;
  };

  /** Writes a grant directly, as data from before the rule, or from a later change in Accounts, does. */
  const storeGrant = async (column: "user_id" | "group_id" | "service_account_id", id: string): Promise<string> => {
    const [row] = await sql<{ id: string }[]>`
      INSERT INTO auth.access (${sql.unsafe(column)}, permission) VALUES (${id}::uuid, 'admin') RETURNING id
    `;
    await sql`INSERT INTO mail.mailbox_access (mailbox_id, access_id) VALUES (${mailboxId}::uuid, ${row!.id}::uuid)`;
    return row!.id;
  };

  const activeAdministrators = async (): Promise<number> => {
    const entries = await listMailboxAccess(owner.context, mailboxId);
    const listed = entries.ok ? entries.data : [];
    return listed.filter((entry) => entry.permission === "admin" && !entry.scope).length;
  };

  const storedAdminGrants = async (): Promise<number> => {
    const [row] = await sql<{ count: number }[]>`
      SELECT count(*)::int AS count FROM mail.mailbox_access ma JOIN auth.access a ON a.id = ma.access_id
      WHERE ma.mailbox_id = ${mailboxId}::uuid AND a.permission = 'admin'
    `;
    return row!.count;
  };

  /** Every way a mailbox administrator or a Cloud admin has to take the owner's right away. */
  const attempts = () => [
    () => revokeMailboxAccess({ context: owner.context, mailboxId, accessId: ownerAccessId }),
    () => updateMailboxAccess({ context: owner.context, mailboxId, accessId: ownerAccessId, permission: "write" }),
    () => updateMailboxAccess({ context: owner.context, mailboxId, accessId: ownerAccessId, permission: "read", scope: "assigned" }),
    () => revokeMailboxAccessAsPlatformAdmin({ context: cloudAdmin.context, mailboxId, accessId: ownerAccessId }),
    () => updateMailboxAccessAsPlatformAdmin({ context: cloudAdmin.context, mailboxId, accessId: ownerAccessId, permission: "write" }),
  ];

  const expectOwnerKept = async () => {
    for (const attempt of attempts()) expect(await attempt()).toMatchObject(REFUSED);
    expect(await activeAdministrators()).toBeGreaterThan(0);
  };

  beforeAll(async () => {
    await migrate();
    owner = await createUser("owner");
    second = await createUser("second");
    expired = await createUser("expired", { expired: true });
    locked = await createUser("locked", { status: "locked" });
    cloudAdmin = await createUser("cloud-admin", { admin: true });
  });

  beforeEach(async () => {
    const mailbox = await createMailbox(owner.context, { name: `Administrators ${crypto.randomUUID()}` });
    if (!mailbox.ok) throw new Error(mailbox.error.message);
    mailboxId = mailbox.data.id;
    mailboxIds.push(mailboxId);
    const entries = await listMailboxAccess(owner.context, mailboxId);
    if (!entries.ok) throw new Error(entries.error.message);
    ownerAccessId = entries.data[0]!.id;
  });

  afterAll(async () => {
    for (const id of mailboxIds) await sql`DELETE FROM mail.mailboxes WHERE id = ${id}::uuid`;
    for (const id of userIds) await sql`DELETE FROM auth.users WHERE id = ${id}::uuid`;
    for (const id of groupIds) await sql`DELETE FROM auth.groups WHERE id = ${id}::uuid`;
    for (const id of serviceAccountIds) await sql`DELETE FROM auth.service_accounts WHERE id = ${id}::uuid`;
  });

  test("the only administrator cannot be removed, lowered or limited to assigned conversations", async () => {
    await expectOwnerKept();
  });

  test("an expired person does not count", async () => {
    await storeGrant("user_id", expired.id);
    await expectOwnerKept();
  });

  test("a locked person does not count", async () => {
    await storeGrant("user_id", locked.id);
    await expectOwnerKept();
  });

  test("a disabled service account does not count", async () => {
    await storeGrant("service_account_id", await createServiceAccount("disabled"));
    await expectOwnerKept();
  });

  test("a group without members does not count, also when it is granted through the access API", async () => {
    const group = await createGroup("empty");
    const granted = await grantMailboxAccess({
      context: owner.context,
      mailboxId,
      principal: { type: "group", groupId: group },
      permission: "admin",
    });
    expect(granted.ok).toBe(true);
    await expectOwnerKept();
  });

  test("a group with only expired, locked and disabled members does not count", async () => {
    const group = await createGroup("inactive", [expired, locked]);
    await sql`INSERT INTO auth.service_account_groups (service_account_id, group_id)
      VALUES (${await createServiceAccount("disabled")}::uuid, ${group}::uuid)`;
    await storeGrant("group_id", group);
    await expectOwnerKept();
  });

  test("an active service account counts", async () => {
    await storeGrant("service_account_id", await createServiceAccount("active"));
    expect(await revokeMailboxAccess({ context: owner.context, mailboxId, accessId: ownerAccessId })).toMatchObject({ ok: true });
  });

  test("a group counts through an active member of a nested group", async () => {
    const parent = await createGroup("parent");
    const child = await createGroup("child", [second]);
    await sql`INSERT INTO auth.group_groups_v2 (parent_group_id, child_group_id) VALUES (${parent}::uuid, ${child}::uuid)`;
    await storeGrant("group_id", parent);
    expect(await revokeMailboxAccess({ context: owner.context, mailboxId, accessId: ownerAccessId })).toMatchObject({ ok: true });
    expect(await listMailboxAccess(second.context, mailboxId)).toMatchObject({ ok: true });
  });

  test("a group counts through an active service account", async () => {
    const group = await createGroup("machines");
    await sql`INSERT INTO auth.service_account_groups (service_account_id, group_id)
      VALUES (${await createServiceAccount("active")}::uuid, ${group}::uuid)`;
    await storeGrant("group_id", group);
    expect(await revokeMailboxAccess({ context: owner.context, mailboxId, accessId: ownerAccessId })).toMatchObject({ ok: true });
  });

  test("the only group with an active member cannot be removed or lowered", async () => {
    const group = await createGroup("team", [second]);
    const groupAccessId = await storeGrant("group_id", group);
    await storeGrant("user_id", expired.id);
    expect(await revokeMailboxAccess({ context: owner.context, mailboxId, accessId: ownerAccessId })).toMatchObject({ ok: true });
    expect(await revokeMailboxAccess({ context: second.context, mailboxId, accessId: groupAccessId })).toMatchObject(REFUSED);
    expect(await updateMailboxAccess({ context: second.context, mailboxId, accessId: groupAccessId, permission: "write" })).toMatchObject(
      REFUSED,
    );
  });

  const addSecondAdministrator = async (): Promise<string> => {
    const granted = await grantMailboxAccess({
      context: owner.context,
      mailboxId,
      principal: { type: "user", userId: second.id },
      permission: "admin",
    });
    if (!granted.ok) throw new Error(granted.error.message);
    return granted.data.id;
  };

  /**
   * Runs two changes on two connections at the same moment: a third transaction
   * holds the mailbox until both have reached it.
   */
  const atTheSameMoment = async <A, B>(first: () => Promise<A>, other: () => Promise<B>): Promise<[A, B]> => {
    let pending: Promise<[A, B]> | undefined;
    await sql.begin(async (tx) => {
      await tx`SELECT id FROM mail.mailboxes WHERE id = ${mailboxId}::uuid FOR UPDATE`;
      pending = asAnotherRequest(() => Promise.all([first(), other()]));
      for (let tries = 0; ; tries += 1) {
        const [row] = await asAnotherRequest(
          async () =>
            await sql<{ waiting: number }[]>`
              SELECT count(*)::int AS waiting FROM pg_stat_activity
              WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%FROM mail.mailboxes%FOR UPDATE%'
            `,
        );
        if (row!.waiting >= 2) return;
        if (tries > 200) throw new Error("Both changes did not reach the mailbox lock");
        await Bun.sleep(25);
      }
    });
    return pending!;
  };

  test("two administrators who remove each other at the same moment leave one", async () => {
    const secondAccessId = await addSecondAdministrator();
    const results = await atTheSameMoment(
      () => revokeMailboxAccess({ context: owner.context, mailboxId, accessId: secondAccessId }),
      () => revokeMailboxAccess({ context: second.context, mailboxId, accessId: ownerAccessId }),
    );
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(await storedAdminGrants()).toBe(1);
  });

  test("two administrators who leave at the same moment leave one", async () => {
    const secondAccessId = await addSecondAdministrator();
    const results = await atTheSameMoment(
      () => revokeMailboxAccess({ context: owner.context, mailboxId, accessId: ownerAccessId }),
      () => revokeMailboxAccess({ context: second.context, mailboxId, accessId: secondAccessId }),
    );
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.find((result) => !result.ok)).toMatchObject(REFUSED);
    expect(await storedAdminGrants()).toBe(1);
  });

  test("a mailbox without an active administrator stays repairable by a Cloud admin", async () => {
    const staleAccessId = await storeGrant("user_id", expired.id);
    await sql`DELETE FROM auth.access WHERE id = ${ownerAccessId}::uuid`;
    expect(
      await updateMailboxAccessAsPlatformAdmin({ context: cloudAdmin.context, mailboxId, accessId: staleAccessId, permission: "write" }),
    ).toMatchObject({ ok: true });
    expect(await revokeMailboxAccessAsPlatformAdmin({ context: cloudAdmin.context, mailboxId, accessId: staleAccessId })).toMatchObject({
      ok: true,
    });
    expect(
      await grantMailboxAccessAsPlatformAdmin({
        context: cloudAdmin.context,
        mailboxId,
        principal: { type: "user", userId: second.id },
        permission: "admin",
      }),
    ).toMatchObject({ ok: true });
    expect(await listMailboxAccess(second.context, mailboxId)).toMatchObject({ ok: true });
  });

  test("the refusal says in English and German why and what to do", async () => {
    const refused = await revokeMailboxAccess({ context: owner.context, mailboxId, accessId: ownerAccessId });
    if (refused.ok) throw new Error("The last administrator was removed");
    expect(localizeMailError(refused.error, "en").message).toBe(
      "A mailbox needs at least one administrator with an active account. First give “Manage” access to another person with an active account, or to a group with an active member.",
    );
    expect(localizeMailError(refused.error, "de").message).toBe(
      "Ein Postfach braucht mindestens eine Person mit Verwaltungsrechten und aktivem Konto. Gib zuerst einer anderen Person mit aktivem Konto oder einer Gruppe mit aktivem Mitglied den Zugriff „Verwalten“.",
    );
  });
});
