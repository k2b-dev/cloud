import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { insertCodeAccount } from "../../../../scripts/fixtures/code-account";
import { databaseSuite } from "../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../scripts/fixtures/test-short-id";
import * as registry from "../_internal/registry";
import type { AppRegistryEntry } from "../contracts/registry";
import { sql } from "../runtime/clients";
import type { RequestAuthority } from "../server";
import type { PermissionLevel } from "../server/services/access";
import { type ServiceAccount, serviceAccounts } from "../services/service-accounts";
import { buildProjectedUser } from "../services/session/user";
import { prepareAgents } from "./agents/agents.test-fixture";
import { asAccount } from "./agents/chat-access.test-fixture";
import { migrateCloudAi } from "./migrate";
import { AiAccessRefusedError, AiResourceCredentialError } from "./projects-authorization";
import { AiSkillAppForbiddenError, aiSkills } from "./skills";

const SORTS = ["standalone", "agent", "key of a person", "object", "app", "code", "own"] as const;
type Sort = (typeof SORTS)[number] | "code of an app";
/** The scopes of the sign-in; `null` is an API key without scopes. */
type Scopes = readonly string[] | null;

databaseSuite()("Skills and service accounts", () => {
  const suffix = crypto.randomUUID().slice(0, 8);
  const app: AppRegistryEntry = {
    id: `skill-accounts-${suffix}`,
    name: "Inventory",
    description: "Count inventory",
    icon: "ti ti-box",
    baseUrl: "http://inventory.invalid",
    routes: [],
    access: { kind: "signedIn" },
  };
  let count = 0;
  let registered: ReturnType<typeof spyOn<typeof registry, "listApps">>;
  const users: string[] = [];
  const accounts: string[] = [];
  const skills: string[] = [];
  const groups: string[] = [];
  const agents = prepareAgents();

  beforeAll(async () => {
    registered = spyOn(registry, "listApps").mockResolvedValue([app]);
    await migrateCloudAi();
  });
  afterAll(async () => {
    registered?.mockRestore();
    for (const id of skills) await aiSkills.admin.delete(id);
    await sql`DELETE FROM ai.app_skills WHERE app_id = ${app.id}`;
    await agents.cleanUp();
    for (const id of accounts) await sql`DELETE FROM auth.service_accounts WHERE id = ${id}::uuid`;
    for (const id of groups) await sql`DELETE FROM auth.groups WHERE id = ${id}::uuid`;
    for (const id of users) await sql`DELETE FROM auth.users WHERE id = ${id}::uuid`;
  });

  const addPerson = async () => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name)
      VALUES (${`skill-accounts-${suffix}-${++count}`}, 'local', 'user', 'Anna Example') RETURNING id`;
    if (!row) throw new Error("Missing person");
    users.push(row.id);
    const authority: RequestAuthority = {
      actor: { kind: "user", user: buildProjectedUser({ id: row.id, provider: "local", profile: "user", effective_admin: false }) },
      accessSubject: { type: "user", userId: row.id },
      credentialKind: "session",
      scopes: [],
    };
    return { id: row.id, authority };
  };
  const addAccount = async (sort: Sort, personId: string): Promise<ServiceAccount> => {
    const name = `${sort} ${suffix} ${++count}`;
    const objectId = crypto.randomUUID();
    if (sort === "code" || sort === "code of an app") {
      const { id } = await insertCodeAccount(sort === "code" ? `demo.item:${objectId}` : "app:demo");
      accounts.push(id);
      const code = await serviceAccounts.get({ id });
      if (!code) throw new Error("Missing Code account");
      return code;
    }
    const created =
      sort === "standalone" || sort === "agent"
        ? await serviceAccounts.createStandalone({ name, kind: sort })
        : sort === "key of a person"
          ? await serviceAccounts.createUserDelegated({ name, delegatedUserId: personId })
          : sort === "own"
            ? await serviceAccounts.createOwnOfPerson({ name, userId: personId, createdBy: personId })
            : await serviceAccounts.createResourceBound({
                name,
                appId: "demo",
                resourceType: sort === "app" ? "cloud.app" : "item",
                resourceId: sort === "app" ? "demo" : objectId,
              });
    if (!created.ok) throw new Error(created.error.message);
    accounts.push(created.data.id);
    const account = await serviceAccounts.get({ id: created.data.id });
    if (!account) throw new Error("Missing account");
    return account;
  };
  /** What the sign-in of this account hands on. Code acts only through the confirmed mandate of its version. */
  const signIn = (account: ServiceAccount, person: RequestAuthority, scopes: Scopes): RequestAuthority => {
    const list = [...(scopes ?? [])];
    const unscoped = scopes === null ? { unscoped: true as const } : {};
    if (account.kind === "user_delegated") {
      if (person.actor.kind !== "user" || person.accessSubject.type !== "user") throw new Error("Missing person");
      return {
        actor: {
          kind: "service_account",
          serviceAccount: account,
          delegatedUser: person.actor.user,
          scopes: list,
          credentialId: "key",
          ...unscoped,
        },
        accessSubject: { ...person.accessSubject, delegatedByServiceAccountId: account.id },
        credentialKind: "api_key",
        scopes: list,
      };
    }
    const accessSubject = { type: "service_account" as const, serviceAccountId: account.id };
    const actor = { kind: "service_account" as const, serviceAccount: account, delegatedUser: null, scopes: list };
    if (account.kind !== "code")
      return { actor: { ...actor, credentialId: "key", ...unscoped }, accessSubject, credentialKind: "api_key", scopes: list };
    return {
      actor: {
        ...actor,
        delegation: {
          kind: "invocation",
          callingAppId: "core",
          credentialKind: "mandate",
          invocationId: "call",
          mandateId: "33333333-3333-4333-8333-333333333333",
          mandateRevision: 1,
          workloadType: "code.version",
          workloadId: "version",
        },
      },
      accessSubject,
      credentialKind: "invocation",
      scopes: list,
    };
  };
  const addSkill = async (owner: RequestAuthority, ofApp = false) => {
    const skill = await aiSkills.create(
      { subject: owner, name: `accounts-${suffix}-${++count}`, description: "Count.", instructions: "Count each item." },
      owner,
    );
    skills.push(skill.id);
    if (ofApp)
      await sql`INSERT INTO ai.app_skills (key, app_id, app_name, name, skill_id, available)
        VALUES (${`app:${app.id}/${skill.name}`}, ${app.id}, ${app.name}, ${skill.name}, ${skill.id}::uuid, true)`;
    return skill;
  };
  /** Written past `createAccess()`: the question is what an entry gives, not whether it can be made. */
  const addEntry = async (
    principal: { type: "user"; userId: string } | { type: "service_account"; serviceAccountId: string },
    permission: "read" | "write" | "admin",
  ) => {
    const [user, account] = principal.type === "user" ? [principal.userId, null] : [null, principal.serviceAccountId];
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.access (user_id, service_account_id, permission)
      VALUES (${user}::uuid, ${account}::uuid, ${permission}) RETURNING id`;
    if (!row) throw new Error("Missing entry");
    return row.id;
  };
  const level = async (skillId: string, caller: RequestAuthority): Promise<PermissionLevel> => {
    const found = (await aiSkills.get(skillId, caller, "read", caller))?.permission ?? "none";
    // The list and the single read decide alike.
    const listed = (await aiSkills.list(caller, { authority: caller })).find((skill) => skill.id === skillId);
    expect(listed?.permission ?? "none").toBe(found);
    return found;
  };

  /** Each cell: an API key without scopes, then `read`, `read write`, `admin`, and a scope of the app that brings the Skill. */
  const SIGN_INS: Record<string, Scopes> = {
    unlimited: null,
    read: ["read"],
    write: ["read", "write"],
    admin: ["admin"],
    app: [`${app.id}:admin`],
    nothing: ["openid"],
  };

  test("a Skill that an app brings along answers every sort of account as before", async () => {
    const person = await addPerson();
    const answers: Record<string, Record<string, string>> = {};
    for (const sort of SORTS) {
      const row: Record<string, string> = {};
      for (const via of ["app", "read", "write", "manage"] as const) {
        // Code and the account of an app never had "Manage", and nobody could share with an account of a person.
        if ((via === "manage" && (sort === "code" || sort === "app")) || (sort === "own" && via !== "app")) continue;
        const skill = await addSkill(person.authority, true);
        const account = await addAccount(sort, (await addPerson()).id);
        const other = await addPerson();
        // The key of a person signs in as that person, so the entries go to them.
        const caller = (scopes: Scopes) => signIn(account, other.authority, scopes);
        const principal =
          sort === "key of a person"
            ? ({ type: "user", userId: other.id } as const)
            : ({ type: "service_account", serviceAccountId: account.id } as const);
        if (via === "app") await aiSkills.admin.grantAccess(skill.id, { principal: { type: "authenticated" }, permission: "read" });
        else {
          // Nobody can give "Manage" to the account of an object, or anything to that of an app, so the test writes it.
          const accessId = await addEntry(principal, via === "manage" ? "admin" : via);
          await sql`INSERT INTO ai.skill_access (skill_id, access_id, short_id)
            VALUES (${skill.id}::uuid, ${accessId}::uuid, ${testShortId()})`;
        }
        row[via] = (await Promise.all(Object.values(SIGN_INS).map((scopes) => level(skill.id, caller(scopes))))).join(" ");
      }
      answers[sort] = row;
    }
    // Each cell holds the answers for `SIGN_INS`, in this order.
    const byShare = {
      app: "read read read read read none",
      read: "read read read read read none",
      write: "write read write write read none",
      manage: "admin read write admin read none",
    };
    const onlyReads = { ...byShare, write: byShare.read };
    const mandate = "none read read read none none";
    const nothing = "none none none none none none";
    expect(answers).toEqual({
      standalone: byShare,
      agent: byShare,
      "key of a person": {
        app: "read read read read none none",
        read: "read read read read none none",
        write: "write read write write none none",
        manage: "admin read write admin none none",
      },
      object: { ...onlyReads, manage: byShare.read },
      // Nothing can be shared with it, so an entry for it at the Skill gives nothing.
      app: { app: byShare.app, read: nothing, write: nothing },
      // A mandate always names its scopes, so the first sign-in opens nothing.
      code: { app: mandate, read: mandate, write: "none read write write none none" },
      own: { app: nothing },
    });
  });

  const own = async (personId: string) => addAccount("own", personId);
  const toAccount = (account: ServiceAccount) => ({ type: "service_account" as const, serviceAccountId: account.id });
  const refusedWith = async (attempt: Promise<unknown>) => {
    const error = await attempt.then(
      () => null,
      (reason: unknown) => reason,
    );
    if (!(error instanceof AiAccessRefusedError)) throw new Error(`Not refused: ${error}`);
    return { status: error.refusal.status, code: error.refusal.code };
  };
  const share = async (
    skillId: string,
    by: RequestAuthority,
    account: ServiceAccount,
    permission: "read" | "write" | "admin" = "write",
  ) => {
    const entry = await aiSkills.grantAccess(skillId, by, { principal: toAccount(account), permission }, undefined, by);
    if (!entry) throw new Error("Not shared");
    return entry;
  };
  const entries = async (skillId: string) => aiSkills.admin.listAccess(skillId);
  const entryOf = async (skillId: string, id: string) =>
    (await entries(skillId)).find(({ principal }) =>
      principal.type === "service_account" ? principal.serviceAccountId === id : principal.type === "user" && principal.userId === id,
    );
  const addGroupOf = async (personId: string) => {
    const name = `skill-accounts-${suffix}-${++count}`;
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.groups (cn, name, provider) VALUES (${name}, ${name}, 'local') RETURNING id`;
    if (!row) throw new Error("Missing group");
    groups.push(row.id);
    await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${personId}::uuid, ${row.id}::uuid)`;
    return row.id;
  };
  const change = (skill: { id: string; name: string; revision: number }, caller: RequestAuthority) =>
    aiSkills.update(
      skill.id,
      caller,
      { expectedRevision: skill.revision, name: skill.name, description: "Changed.", instructions: "Count twice." },
      caller,
    );

  test("every sort of account uses a Skill at the shared level and never more than its sign-in allows", async () => {
    const anna = await addPerson();
    for (const sort of ["standalone", "agent", "object", "code", "code of an app", "own"] as const) {
      const account = await addAccount(sort, anna.id);
      const caller = (scopes: Scopes) => signIn(account, anna.authority, scopes);
      const all = sort === "code" || sort === "code of an app" ? ["read", "write"] : null;
      const other = await addSkill(anna.authority);
      for (const shared of ["read", "write"] as const) {
        const skill = await addSkill(anna.authority);
        expect(await level(skill.id, caller(all))).toBe("none");
        await share(skill.id, anna.authority, account, shared);
        expect({ sort, level: await level(skill.id, caller(all)) }).toEqual({ sort, level: shared });
        expect(await level(skill.id, caller(["read"]))).toBe("read");
        expect(await level(skill.id, caller(["read", "write"]))).toBe(shared);
        expect(await level(skill.id, caller(["openid"]))).toBe("none");
        expect(await level(other.id, caller(all))).toBe("none");

        expect(await change(skill, caller(["read"]))).toBeNull();
        const changed = await change(skill, caller(all));
        expect(changed?.description).toBe(shared === "write" ? "Changed." : undefined);
        // Neither level manages: no list of the entries, no new entry, no deletion.
        for (const scopes of [all, ["admin"]]) {
          expect(await aiSkills.listAccess(skill.id, caller(scopes), caller(scopes))).toBeNull();
          expect(
            await aiSkills.grantAccess(
              skill.id,
              caller(scopes),
              { principal: { type: "authenticated" }, permission: "read" },
              undefined,
              caller(scopes),
            ),
          ).toBeNull();
          expect(await aiSkills.delete(skill.id, caller(scopes), caller(scopes))).toBe(false);
        }
        expect(await aiSkills.get(skill.id, anna.authority, "admin", anna.authority)).not.toBeNull();
      }
    }
  });

  test("the account of a shared agent uses no Skill that somebody shared with it", async () => {
    const anna = await addPerson();
    const all = ["read", "write", "admin"];
    for (const agent of [await agents.addTeam(), await agents.addPrivateChats()]) {
      const account = await serviceAccounts.get({ id: agent.accountId });
      if (!account) throw new Error("Missing account of the agent");
      const mandate = await asAccount(account.id);
      if (mandate.actor.kind !== "service_account") throw new Error("Missing account of the agent");
      const callers: RequestAuthority[] = [
        { ...mandate, actor: { ...mandate.actor, scopes: all }, scopes: all },
        ...Object.values(SIGN_INS).map((scopes) => signIn(account, anna.authority, scopes)),
      ];
      // The same Skill at the same level, for the account of another object: that one uses it.
      const object = await addAccount("object", anna.id);
      for (const shared of ["read", "write"] as const) {
        const skill = await addSkill(anna.authority);
        await share(skill.id, anna.authority, object, shared);
        await share(skill.id, anna.authority, account, shared);
        expect(await level(skill.id, signIn(object, anna.authority, null))).toBe(shared);
        expect(await entryOf(skill.id, account.id)).toMatchObject({ permission: shared });
        for (const caller of callers) {
          expect(await level(skill.id, caller)).toBe("none");
          // What "/" offers: the Skills by name, and those that a search finds.
          expect(await aiSkills.list(caller, { name: skill.name, authority: caller })).toEqual([]);
          expect((await aiSkills.search(caller, skill.name, 30, { authority: caller })).skills).toEqual([]);
          expect(await aiSkills.getByName(skill.name, caller, "read", caller)).toBeNull();
          expect(await aiSkills.getByShortId(skill.shortId, caller, "read", caller)).toBeNull();
          expect(await change(skill, caller)).toBeNull();
        }
        expect((await aiSkills.get(skill.id, anna.authority, "read", anna.authority))?.description).toBe("Count.");
      }
      const name = `refused-${suffix}-${++count}`;
      for (const caller of callers)
        await expect(aiSkills.create({ subject: caller, name, description: "No.", instructions: "No." }, caller)).rejects.toBeInstanceOf(
          AiResourceCredentialError,
        );
      // An entry of its own counts as little at the Skill of an app. It only reads the one that an app brings along for
      // everybody who is signed in, as the account of an app does.
      const ofApp = await addSkill(anna.authority, true);
      for (const shared of [object, account])
        await aiSkills.admin.grantAccess(ofApp.id, { principal: toAccount(shared), permission: "write" });
      expect(await level(ofApp.id, signIn(object, anna.authority, null))).toBe("read");
      for (const caller of callers) {
        expect(await level(ofApp.id, caller)).toBe("none");
        expect(await aiSkills.list(caller, { name: ofApp.name, authority: caller })).toEqual([]);
        expect((await aiSkills.search(caller, ofApp.name, 30, { authority: caller })).skills).toEqual([]);
        expect(await aiSkills.getByName(ofApp.name, caller, "read", caller)).toBeNull();
      }
      await aiSkills.admin.grantAccess(ofApp.id, { principal: { type: "authenticated" }, permission: "read" });
      expect(await level(ofApp.id, signIn(account, anna.authority, null))).toBe("read");
      await expect(change(ofApp, signIn(account, anna.authority, null))).rejects.toBeInstanceOf(AiSkillAppForbiddenError);
    }
  });

  test("no Skill can be shared with an account with which an app signs in, and it uses no Skill of a person", async () => {
    const anna = await addPerson();
    const skill = await addSkill(anna.authority);
    // An app can have several of these accounts. Only the first one belongs to those that the app looks after.
    for (const account of [await addAccount("app", anna.id), await addAccount("app", anna.id)]) {
      const refusal = { status: 403, code: "ACCOUNT_ONLY_SIGNS_APP_IN" } as const;
      expect(await refusedWith(share(skill.id, anna.authority, account, "read"))).toMatchObject(refusal);
      expect(await refusedWith(aiSkills.admin.grantAccess(skill.id, { principal: toAccount(account), permission: "read" }))).toMatchObject(
        refusal,
      );
      expect((await aiSkills.admin.listAccess(skill.id)).map((entry) => entry.principal)).not.toContainEqual(toAccount(account));

      await sql`INSERT INTO ai.skill_access (skill_id, access_id, short_id)
        VALUES (${skill.id}::uuid, ${await addEntry(toAccount(account), "write")}::uuid, ${testShortId()})`;
      for (const scopes of Object.values(SIGN_INS)) expect(await level(skill.id, signIn(account, anna.authority, scopes))).toBe("none");
    }
  });

  test("only an account of the organization may manage a Skill, and a sign-in without that level does not delete it", async () => {
    const anna = await addPerson();
    for (const [sort, refusal] of [
      ["object", { status: 403, code: "ACCOUNT_MANAGES_ONLY_ITS_OBJECT" }],
      ["own", { status: 400 }],
      ["code", { status: 400 }],
    ] as const) {
      const skill = await addSkill(anna.authority);
      const account = await addAccount(sort, anna.id);
      expect(await refusedWith(share(skill.id, anna.authority, account, "admin"))).toMatchObject(refusal);
      const entry = await share(skill.id, anna.authority, account);
      expect(
        await refusedWith(aiSkills.updateAccess(skill.id, entry.id, anna.authority, "admin", undefined, anna.authority)),
      ).toMatchObject(refusal);
      if (sort !== "object") continue;
      // Nor does it when the entry says so.
      await sql`UPDATE auth.access SET permission = 'admin' WHERE service_account_id = ${account.id}::uuid`;
      expect(await level(skill.id, signIn(account, anna.authority, null))).toBe("write");
      expect(await aiSkills.delete(skill.id, signIn(account, anna.authority, null), signIn(account, anna.authority, null))).toBe(false);
    }
    const skill = await addSkill(anna.authority);
    const organization = await addAccount("standalone", anna.id);
    await share(skill.id, anna.authority, organization, "admin");
    const writes = signIn(organization, anna.authority, ["read", "write"]);
    expect(await aiSkills.delete(skill.id, writes, writes)).toBe(false);
    const unlimited = signIn(organization, anna.authority, null);
    expect(await aiSkills.delete(skill.id, unlimited, unlimited)).toBe(true);
    skills.splice(skills.indexOf(skill.id), 1);
  });

  test("a new account of a person reaches nothing of theirs and creates no Skill", async () => {
    const anna = await addPerson();
    const skill = await addSkill(anna.authority);
    const ofApp = await addSkill(anna.authority, true);
    for (const sort of ["own", "object", "app"] as const) {
      const account = await addAccount(sort, anna.id);
      const caller = signIn(account, anna.authority, null);
      for (const id of [skill.id, ofApp.id]) expect(await level(id, caller)).toBe("none");
      // An app shares its Skills with the account of an object, but not with that of a person.
      if (sort === "own") expect(await aiSkills.list(caller, { authority: caller })).toEqual([]);
      const name = `refused-${suffix}-${++count}`;
      await expect(aiSkills.create({ subject: caller, name, description: "No.", instructions: "No." }, caller)).rejects.toBeInstanceOf(
        AiResourceCredentialError,
      );
      expect(await sql`SELECT id FROM ai.skills WHERE name = ${name}`).toHaveLength(0);
    }
  });

  test("the access of Anna's account rests while she does not manage the Skill", async () => {
    const [anna, ben] = [await addPerson(), await addPerson()];
    const skill = await addSkill(ben.authority);
    await aiSkills.admin.grantAccess(skill.id, { principal: { type: "user", userId: anna.id }, permission: "admin" });
    const account = await own(anna.id);
    const caller = signIn(account, anna.authority, null);
    const shared = await share(skill.id, anna.authority, account);
    expect(shared).toMatchObject({ permission: "write" });
    expect(shared.atRest).toBeUndefined();
    expect(await level(skill.id, caller)).toBe("write");
    // It has its entry already.
    expect(await refusedWith(share(skill.id, anna.authority, account, "read"))).toMatchObject({ status: 409 });

    const annas = await entryOf(skill.id, anna.id);
    if (!annas) throw new Error("Missing entry");
    const setAnna = (permission: "read" | "write" | "admin") =>
      aiSkills.updateAccess(skill.id, annas.id, ben.authority, permission, undefined, ben.authority);

    // She keeps "Edit" and still loses the access of her account.
    expect(await setAnna("write")).toBe(true);
    expect(await level(skill.id, caller)).toBe("none");
    expect(await change(skill, caller)).toBeNull();
    expect(await entryOf(skill.id, account.id)).toMatchObject({ id: shared.id, permission: "write", atRest: true });
    // Also as an administrator of Cloud, who can change every list.
    const byAdministrator = aiSkills.admin.grantAccess(
      skill.id,
      { principal: toAccount(account), permission: "write" },
      undefined,
      anna.authority.accessSubject,
    );
    expect(await refusedWith(byAdministrator)).toEqual({ status: 403, code: "ACCOUNT_OWNER_DOES_NOT_MANAGE" });
    // For Ben it does not exist, also while he manages the Skill.
    expect(await refusedWith(share(skill.id, ben.authority, account))).toEqual({ status: 403, code: "ACCOUNT_NOT_AVAILABLE" });

    // The same way back: it works again by itself.
    expect(await setAnna("admin")).toBe(true);
    expect(await level(skill.id, caller)).toBe("write");
    expect((await entryOf(skill.id, account.id))?.atRest).toBeUndefined();

    // Another way back: it keeps resting until somebody adds the account again.
    expect(await setAnna("read")).toBe(true);
    const groupId = await addGroupOf(anna.id);
    await aiSkills.admin.grantAccess(skill.id, { principal: { type: "group", groupId }, permission: "admin" });
    expect(await aiSkills.get(skill.id, anna.authority, "admin", anna.authority)).not.toBeNull();
    expect(await level(skill.id, caller)).toBe("none");
    const renewed = await share(skill.id, anna.authority, account, "read");
    expect(renewed).toMatchObject({ id: shared.id, permission: "read" });
    expect(renewed.atRest).toBeUndefined();
    expect(await level(skill.id, caller)).toBe("read");

    // The entry on which it rests now is deleted, and the access goes with it.
    const byGroup = (await entries(skill.id)).find(({ principal }) => principal.type === "group");
    if (!byGroup) throw new Error("Missing entry of the group");
    expect(await aiSkills.revokeAccess(skill.id, byGroup.id, ben.authority, undefined, ben.authority)).toBe(true);
    expect(await level(skill.id, caller)).toBe("none");
    expect(await entryOf(skill.id, account.id)).toBeUndefined();
    expect(await setAnna("admin")).toBe(true);
    expect(await level(skill.id, caller)).toBe("none");
    expect(await share(skill.id, anna.authority, account)).toMatchObject({ permission: "write" });
    expect(await level(skill.id, caller)).toBe("write");
  });

  test("being an administrator of Cloud is not enough to share a Skill with such an account", async () => {
    const [anna, ben] = [await addPerson(), await addPerson()];
    await sql`UPDATE auth.users SET admin = true WHERE id = ${anna.id}::uuid`;
    const skill = await addSkill(ben.authority);
    const account = await own(anna.id);
    const refusal = { status: 403, code: "ACCOUNT_OWNER_DOES_NOT_MANAGE" } as const;
    const input = { principal: toAccount(account), permission: "read" as const };
    expect(await refusedWith(aiSkills.admin.grantAccess(skill.id, input, "en", anna.authority.accessSubject))).toEqual(refusal);
    const hidden = { status: 403, code: "ACCOUNT_NOT_AVAILABLE" } as const;
    expect(await refusedWith(aiSkills.admin.grantAccess(skill.id, input, "en", ben.authority.accessSubject))).toEqual(hidden);
    expect(await refusedWith(aiSkills.admin.grantAccess(skill.id, input))).toEqual(hidden);
    expect(await refusedWith(share(skill.id, ben.authority, account, "read"))).toEqual(hidden);
    expect(await level(skill.id, signIn(account, anna.authority, null))).toBe("none");
    expect(await entryOf(skill.id, account.id)).toBeUndefined();
  });

  test("the Skill of an app that was shared with Anna's account works at that level while the app does", async () => {
    const anna = await addPerson();
    const skill = await addSkill(anna.authority, true);
    const account = await own(anna.id);
    const caller = signIn(account, anna.authority, null);
    await share(skill.id, anna.authority, account);
    expect(await level(skill.id, caller)).toBe("write");
    expect(await level(skill.id, signIn(account, anna.authority, ["read"]))).toBe("read");
    registered.mockResolvedValue([{ ...app, access: { kind: "roles", roles: ["admin"] } }]);
    try {
      expect(await level(skill.id, caller)).toBe("none");
    } finally {
      registered.mockResolvedValue([app]);
    }
  });
});
