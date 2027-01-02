import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { prepareAgents } from "../../../../../scripts/fixtures/agents";
import { giveOldCodeAccountName, insertCodeAccount } from "../../../../../scripts/fixtures/code-account";
import { databaseSuite, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import "../../../../../scripts/fixtures/authorization-preload";
import { useTestAppRegistry } from "../../../../../scripts/fixtures/app-registry";
import { isManagerEntry } from "../../access/managers";
import { isAccountOfObject, isOrganizationAccount, serviceAccountOwnerWord } from "../../access/service-account-facts";
import type { ServiceAccountAccess, ServiceAccountOwnerWord } from "../../contracts/shared";
import { sql } from "../../runtime/clients";
import { accountOfObjectSql, organizationAccountSql, serviceAccountOwnerWordSql } from "../../services/accounts/group-sql";
import { serviceAccounts } from "../../services/service-accounts";
import { resolveDisplayNames } from "./access-display";

const id = (n: number) => `20000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const person = id(1);

/** Every sort of account, the word that a list shows, and whose rights it uses. */
const sorts: [sort: string, id: string, word: ServiceAccountOwnerWord | undefined, access: ServiceAccountAccess | undefined][] = [
  ["of the organization, standalone", id(10), "organization", "own"],
  ["of the organization, agent", id(11), "organization", "own"],
  ["of the organization, without a kind", id(12), "organization", "own"],
  ["of a person, with rights of its own", id(20), "person", "own"],
  ["of a person, a program with all rights", id(21), "person", "owner"],
  ["of an object", id(30), "object", "own"],
  ["an app signs in with it", id(31), "object", "own"],
  ["of a Code", id(40), "code", "own"],
  ["of a Code of an app", id(41), "code", "own"],
  ["of a Code that is gone", id(42), "code", "own"],
  ["of a Code that is gone, without an owner", id(43), "code", "own"],
  ["deleted", id(50), undefined, undefined],
];

databaseSuite()("whose account it is", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  useTestAppRegistry(["core"]);
  const agents = prepareAgents();

  beforeAll(async () => {
    database = await useMigratedDatabase("service_account_owner_word");
    // Today the table refuses an account of the organization without a kind. A version that no longer writes the kind has them.
    await sql`ALTER TABLE auth.service_accounts DROP CONSTRAINT service_accounts_facts_check`.simple();
    await sql`INSERT INTO auth.users(id, uid, provider, profile, display_name)
      VALUES(${person}::uuid, 'example-person', 'local', 'user', 'Example Person')`;
    await sql`INSERT INTO auth.service_accounts(id, name, kind, delegated_user_id, app_id, resource_type, resource_id) VALUES
      (${id(10)}::uuid, 'Standalone', 'standalone', NULL, NULL, NULL, NULL),
      (${id(11)}::uuid, 'Agent', 'agent', NULL, NULL, NULL, NULL),
      (${id(21)}::uuid, 'Program', 'user_delegated', ${person}::uuid, NULL, NULL, NULL),
      (${id(30)}::uuid, 'Key', 'resource_bound', NULL, 'mail', 'mailbox', 'm_1'),
      (${id(31)}::uuid, 'Inventory', 'resource_bound', NULL, 'inventory', 'cloud.app', 'inventory')`;
    await sql`INSERT INTO auth.service_accounts(id, name, kind, account_access, owned_by_user_id) VALUES
      (${id(12)}::uuid, 'Without a kind', NULL, 'own', NULL),
      (${id(20)}::uuid, 'Own', NULL, 'own', ${person}::uuid)`;
    await insertCodeAccount("demo.item:1", { id: id(40) });
    await insertCodeAccount("app:inventory", { id: id(41) });
    await insertCodeAccount("demo.item:2", { id: id(42) });
    await insertCodeAccount("demo.item:3", { id: id(43) });
    await giveOldCodeAccountName(id(43));
    // What is left of both when their Code is deleted.
    await sql.begin(async (tx) => {
      await tx`SET LOCAL session_replication_role = replica`;
      await tx`UPDATE auth.service_accounts SET managed_by_app = NULL, managed_for_type = NULL, managed_for_id = NULL
        WHERE id IN (${id(42)}::uuid, ${id(43)}::uuid)`;
    });
  });
  afterAll(async () => {
    await database?.drop();
  });

  test.each(sorts)("%s: code, query and list say the same word", async (_sort, accountId, word, access) => {
    const account = await serviceAccounts.get({ id: accountId });
    expect(account ? serviceAccountOwnerWord(account) : undefined).toBe(word);

    const [row] = await sql<{ word: ServiceAccountOwnerWord | null; organization: boolean | null }[]>`
      SELECT ${serviceAccountOwnerWordSql()} AS word, ${organizationAccountSql()} AS organization
      FROM (SELECT ${accountId}::uuid AS id) wanted LEFT JOIN auth.service_accounts sa ON sa.id = wanted.id`;
    expect(row?.word ?? undefined).toBe(word);

    const principal = { type: "service_account" as const, serviceAccountId: accountId };
    // A word that somebody hands in never survives: only the account itself says whose it is.
    const [entry] = await resolveDisplayNames([{ principal, serviceAccountOwner: "organization" as const }], { locale: "en" });
    expect(entry?.serviceAccountOwner).toBe(word);
    expect(entry?.serviceAccountAccess).toBe(access);

    // The word agrees with the rule for Manage, which reads the facts.
    if (!account || !entry) return;
    expect(isOrganizationAccount(account)).toBe(word === "organization");
    expect(row?.organization).toBe(word === "organization");
    expect(isManagerEntry({ ...entry, principal, permission: "admin" })).toBe(word === "organization");
  });

  // A list leaves out the account of an object, because it stands beside the keys of this object. An agent has no such place.
  test.each(["addTeam", "addPrivateChats"] as const)(
    "%s: a list shows a shared agent like an account of the organization, and it never manages",
    async (add) => {
      const { accountId } = await agents[add]({ name: "Front desk" });
      try {
        const account = await serviceAccounts.get({ id: accountId });
        if (!account) throw new Error("The account of the agent is missing");
        const [row] = await sql<{ word: ServiceAccountOwnerWord; organization: boolean; object: boolean }[]>`
        SELECT ${serviceAccountOwnerWordSql()} AS word, ${organizationAccountSql()} AS organization, ${accountOfObjectSql()} AS object
        FROM auth.service_accounts sa WHERE sa.id = ${accountId}::uuid`;
        const principal = { type: "service_account" as const, serviceAccountId: accountId };
        const [entry] = await resolveDisplayNames([{ principal, permission: "admin" as const }], { locale: "en" });
        expect([serviceAccountOwnerWord(account), row?.word, entry?.serviceAccountOwner]).toEqual([
          "organization",
          "organization",
          "organization",
        ]);
        expect(entry).toMatchObject({ displayName: "Front desk", serviceAccountAccess: "own", serviceAccountDescription: "Agent" });

        // Only the word changes. Every rule still sees the account of an object that an app looks after.
        expect({ organization: isOrganizationAccount(account), object: isAccountOfObject(account) }).toEqual({
          organization: false,
          object: true,
        });
        expect({ organization: row?.organization, object: row?.object }).toEqual({ organization: false, object: true });
        expect(isManagerEntry(entry!)).toBe(false);
      } finally {
        await agents.cleanUp();
      }
    },
  );
});

describe("without the facts", () => {
  test("neither an owner nor a kind says nothing", () => {
    expect(serviceAccountOwnerWord({})).toBeUndefined();
  });
});
