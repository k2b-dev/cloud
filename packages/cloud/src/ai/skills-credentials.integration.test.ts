import { afterAll, beforeAll, expect, test } from "bun:test";
import { Hono } from "hono";
import { z } from "zod";
import { uniqueCallerAddress } from "../../../../scripts/fixtures/caller-address";
import { insertCodeAccount } from "../../../../scripts/fixtures/code-account";
import { suiteFor } from "../../../../scripts/fixtures/test-infra";
import { sql } from "../runtime/clients";
import "../../../../scripts/fixtures/authorization-preload";
import type { AuthContext } from "../server";
import { useRegisteredTestApp } from "../services/identity/application.test-fixture";
import { serviceAccountCredentials } from "../services/service-account-credentials";
import { type ServiceAccountKind, serviceAccounts } from "../services/service-accounts";
import { createTestSession } from "../services/session/session.test-fixture";
import { migrateCloudAi } from "./migrate";
import { AiSkillLastAdminError, aiSkills } from "./skills";
import { aiSkillsRoutes } from "./skills-routes";

const suite = suiteFor("database", "nats", "valkey");
const server = new Hono<AuthContext>().route("/skills", aiSkillsRoutes);
const SkillSchema = z.object({ id: z.string(), permission: z.enum(["read", "write", "admin"]), revision: z.number() });
const SkillResponseSchema = z.object({ skill: SkillSchema });
const GrantSchema = z.object({
  id: z.string(),
  principal: z.object({ type: z.literal("service_account"), serviceAccountId: z.string() }),
  permission: z.enum(["read", "write", "admin"]),
  displayName: z.string(),
  serviceAccountOwner: z.enum(["organization", "person", "object", "code"]),
});
const AccessListSchema = z.object({ access: z.array(z.object({ id: z.string(), principal: z.object({ type: z.string() }) })) });

const request = (headers: Record<string, string>, path: string, method = "GET", body?: unknown) =>
  server.request(`https://cloud.example.test${path}`, {
    method,
    headers: {
      "x-forwarded-for": uniqueCallerAddress(),
      ...headers,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const fields = () => ({
  name: `credential-${crypto.randomUUID()}`,
  description: "Original",
  instructions: "Original instructions",
});
const readSkill = async (response: Response) => SkillResponseSchema.parse(await response.json()).skill;

suite("Skill credential limits and manager eligibility", () => {
  useRegisteredTestApp("core", { kind: "signedIn" });
  const users: string[] = [];
  const accounts: string[] = [];
  const skills: string[] = [];
  const owner = async () => {
    const [row] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name)
      VALUES (${`ai-credential-${crypto.randomUUID()}`}, 'local', 'user', 'AI test owner') RETURNING id
    `;
    if (!row) throw new Error("Missing owner fixture");
    users.push(row.id);
    return { id: row.id, headers: { cookie: `session_token=${await createTestSession(row.id)}` } };
  };
  const account = async (kind: ServiceAccountKind, userId: string, skillId: string) => {
    const owner = `demo.item:${crypto.randomUUID()}`;
    const name = kind === "code" ? `code:${owner}` : `AI credential ${kind} ${crypto.randomUUID()}`;
    const bound = kind === "resource_bound";
    const [row] =
      kind === "code"
        ? [await insertCodeAccount(owner)]
        : await sql<{ id: string }[]>`
      INSERT INTO auth.service_accounts (name, kind, delegated_user_id, app_id, resource_type, resource_id)
      VALUES (${name}, ${kind}, ${kind === "user_delegated" ? userId : null}::uuid,
        ${bound ? "assistant" : null}, ${bound ? "skill" : null}, ${bound ? skillId : null}) RETURNING id
    `;
    if (!row) throw new Error("Missing account fixture");
    accounts.push(row.id);
    const token = async (scopes: string[]) => {
      const result = await serviceAccountCredentials.createApiToken({ serviceAccountId: row.id, name: "AI test token", scopes });
      if (!result.ok) throw new Error(result.error.message);
      return { authorization: `Bearer ${result.data.token}` };
    };
    const context = async (scopes: string[]) => {
      const serviceAccount = await serviceAccounts.get({ id: row.id });
      if (!serviceAccount) throw new Error("Missing machine account");
      return {
        actor: { kind: "service_account" as const, serviceAccount, delegatedUser: null, scopes },
        accessSubject: { type: "service_account" as const, serviceAccountId: row.id },
      };
    };
    return { id: row.id, name, token, context };
  };
  const create = async (headers: Record<string, string>) => {
    const input = fields();
    const response = await request(headers, "/skills", "POST", input);
    expect(response.status).toBe(201);
    const result = await readSkill(response);
    skills.push(result.id);
    return { ...result, input, path: `/skills/${result.id}` };
  };
  const grant = async (headers: Record<string, string>, path: string, serviceAccountId: string) => {
    const response = await request(headers, `${path}/access`, "POST", {
      principal: { type: "service_account", serviceAccountId },
      permission: "admin",
    });
    expect(response.status).toBe(201);
    return z.object({ access: GrantSchema }).parse(await response.json()).access;
  };
  /** "Manage" for the account of an object. The route refuses it now, but an entry from before can still be there. */
  const grantFromBefore = async (headers: Record<string, string>, path: string, serviceAccountId: string) => {
    const send = (method: string, route: string, body: unknown) => request(headers, `${path}/access${route}`, method, body);
    const principal = { type: "service_account", serviceAccountId };
    const refused = { code: "ACCOUNT_MANAGES_ONLY_ITS_OBJECT" };
    const created = await send("POST", "", { principal, permission: "admin" });
    expect({ status: created.status, body: await created.json() }).toMatchObject({ status: 403, body: refused });
    const response = await send("POST", "", { principal, permission: "write" });
    expect(response.status).toBe(201);
    const { access } = z.object({ access: GrantSchema }).parse(await response.json());
    const raised = await send("PATCH", `/${access.id}`, { permission: "admin" });
    expect({ status: raised.status, body: await raised.json() }).toMatchObject({ status: 403, body: refused });
    await sql`UPDATE auth.access SET permission = 'admin' WHERE service_account_id = ${serviceAccountId}::uuid`;
    return access;
  };
  /** An entry for an account with all rights of its person. The route refuses it now, but one from before can still be there. */
  const delegatedFromBefore = async (headers: Record<string, string>, path: string, serviceAccountId: string) => {
    const principal = { type: "service_account", serviceAccountId };
    const refused = await request(headers, `${path}/access`, "POST", { principal, permission: "admin" });
    expect({ status: refused.status, body: await refused.json() }).toMatchObject({
      status: 403,
      body: { code: "ACCOUNT_USES_RIGHTS_OF_ITS_PERSON" },
    });
    const other = await account("standalone", "", "");
    const access = await grant(headers, path, other.id);
    await sql`UPDATE auth.access SET service_account_id = ${serviceAccountId}::uuid WHERE service_account_id = ${other.id}::uuid`;
    return access;
  };
  const ownerEntry = async (headers: Record<string, string>, path: string) => {
    const response = await request(headers, `${path}/access`);
    expect(response.status).toBe(200);
    const entry = AccessListSchema.parse(await response.json()).access.find((entry) => entry.principal.type === "user");
    if (!entry) throw new Error("Missing owner access");
    return entry.id;
  };
  const mutate = async (fixture: Awaited<ReturnType<typeof create>>, headers: Record<string, string>, description: string) => {
    const current = await request(headers, fixture.path);
    expect(current.status).toBe(200);
    const { revision } = await readSkill(current);
    return request(headers, fixture.path, "PUT", { ...fixture.input, description, expectedRevision: revision });
  };

  beforeAll(async () => {
    await migrateCloudAi();
  });
  afterAll(async () => {
    for (const id of skills) {
      const skill = await aiSkills.admin.getByShortId(id);
      if (skill) await aiSkills.admin.delete(skill.id);
    }
    for (const id of accounts) {
      await sql`DELETE FROM audit.events WHERE target_id = ${id} OR actor_uid = ${id} OR metadata->>'serviceAccountId' = ${id}`;
      await sql`DELETE FROM auth.service_accounts WHERE id = ${id}::uuid`;
    }
    for (const id of users) await sql`DELETE FROM auth.users WHERE id = ${id}::uuid`;
  });

  test("normal sharing grants and switches a Code account without credentials", async () => {
    const person = await owner();
    const fixture = await create(person.headers);
    const machine = await account("code", person.id, fixture.id);
    const response = await request(person.headers, `${fixture.path}/access`, "POST", {
      principal: { type: "service_account", serviceAccountId: machine.id },
      permission: "read",
    });
    expect(response.status).toBe(201);
    const { access } = z.object({ access: GrantSchema }).parse(await response.json());
    expect(access.serviceAccountOwner).toBe("code");
    for (const permission of ["write", "read"] as const) {
      expect((await request(person.headers, `${fixture.path}/access/${access.id}`, "PATCH", { permission })).status).toBe(200);
      const subject = await machine.context(["read", "write"]);
      expect((await aiSkills.getByShortId(fixture.id, subject))?.permission).toBe(permission);
    }
    expect((await request(person.headers, `${fixture.path}/access/${access.id}`, "PATCH", { permission: "admin" })).status).toBe(400);
    expect((await request(person.headers, `${fixture.path}/access/${access.id}`, "DELETE")).status).toBe(200);
    expect(
      await serviceAccountCredentials.createApiToken({ serviceAccountId: machine.id, name: "Forbidden", scopes: ["read"] }),
    ).toMatchObject({ ok: false });
  });

  for (const kind of ["standalone", "agent"] as const) {
    test(`${kind} authenticates, receives named grants, is scope-capped and loses revoked access`, async () => {
      const person = await owner();
      const fixture = await create(person.headers);
      const machine = await account(kind, person.id, fixture.id);
      const admin = await machine.token(["openid", "admin"]);
      const write = await machine.token(["openid", "write"]);
      const read = await machine.token(["openid", "read"]);
      const noAccess = await machine.token(["openid"]);
      expect((await request(admin, fixture.path)).status).toBe(404);
      const access = await grant(person.headers, fixture.path, machine.id);
      expect(access).toMatchObject({ displayName: machine.name, serviceAccountOwner: "organization" });
      const listed = await request(person.headers, `${fixture.path}/access`);
      expect(listed.status).toBe(200);
      expect(await listed.json()).toMatchObject({
        access: expect.arrayContaining([
          expect.objectContaining({ id: access.id, displayName: machine.name, serviceAccountOwner: "organization" }),
        ]),
      });
      for (const [headers, permission] of [
        [admin, "admin"],
        [write, "write"],
        [read, "read"],
      ] as const) {
        const response = await request(headers, fixture.path);
        expect(response.status).toBe(200);
        expect((await readSkill(response)).permission).toBe(permission);
        const list = await request(headers, "/skills");
        expect(list.status).toBe(200);
        expect(await list.json()).toMatchObject({
          skills: expect.arrayContaining([expect.objectContaining({ id: fixture.id, permission })]),
        });
      }
      expect((await request(noAccess, fixture.path)).status).toBe(404);
      expect(await (await request(noAccess, "/skills")).json()).toMatchObject({ skills: [] });
      // HTTP management remains user-backed; machine service calls retain the credential cap.
      for (const headers of [read, write, admin]) {
        expect((await mutate(fixture, headers, "Machine HTTP write")).status).toBe(403);
        expect((await request(headers, `${fixture.path}/access`)).status).toBe(403);
        expect((await request(headers, `${fixture.path}/access/${access.id}`, "DELETE")).status).toBe(403);
        expect((await request(headers, fixture.path, "DELETE")).status).toBe(403);
        expect((await request(headers, "/skills", "POST", fields())).status).toBe(403);
      }
      const skill = await aiSkills.admin.getByShortId(fixture.id);
      if (!skill) throw new Error("Missing Skill");
      const content = {
        name: skill.name,
        description: "Machine service update",
        instructions: fixture.input.instructions,
        expectedRevision: skill.revision,
      };
      expect(await aiSkills.update(skill.id, await machine.context(["read"]), content)).toBeNull();
      const updated = await aiSkills.update(skill.id, await machine.context(["write"]), content);
      expect(updated).toMatchObject({ description: content.description, permission: "write", revision: skill.revision + 1 });
      expect(
        await aiSkills.update(skill.id, await machine.context(["admin"]), { ...content, expectedRevision: updated!.revision }),
      ).not.toBeNull();
      for (const permission of ["write", "admin"] as const) {
        const created = await aiSkills.create({ subject: await machine.context([permission]), ...fields() });
        skills.push(created.shortId);
        expect(created.permission).toBe(permission);
      }
      expect((await request(person.headers, `${fixture.path}/access/${access.id}`, "DELETE")).status).toBe(200);
      expect((await request(admin, fixture.path)).status).toBe(404);
      expect(await aiSkills.get(skill.id, await machine.context(["admin"]))).toBeNull();
      expect(await aiSkills.update(skill.id, await machine.context(["admin"]), content)).toBeNull();
    });
  }

  test("the key of an object uses a shared Skill, but never manages or creates one", async () => {
    const person = await owner();
    const [fixture, notShared] = [await create(person.headers), await create(person.headers)];
    const machine = await account("resource_bound", person.id, fixture.id);
    const headers = await machine.token(["openid", "admin"]);
    // The Skill that the account seems to belong to opens nothing by itself.
    expect((await request(headers, fixture.path)).status).toBe(404);
    expect(await (await request(headers, "/skills")).json()).toMatchObject({ skills: [] });
    await grantFromBefore(person.headers, fixture.path, machine.id);
    // The entry with "Manage" counts as "Edit".
    for (const [scopes, permission] of [
      [["openid", "admin"], "write"],
      [["openid", "read"], "read"],
    ] as const) {
      const scoped = await machine.token([...scopes]);
      const response = await request(scoped, fixture.path);
      expect(response.status).toBe(200);
      expect((await readSkill(response)).permission).toBe(permission);
      const { skills } = z.object({ skills: z.array(SkillSchema) }).parse(await (await request(scoped, "/skills")).json());
      expect(skills.map(({ id, permission }) => ({ id, permission }))).toEqual([{ id: fixture.id, permission }]);
    }
    expect((await request(await machine.token(["openid"]), fixture.path)).status).toBe(404);
    expect((await request(headers, notShared.path)).status).toBe(404);
    expect((await mutate(fixture, headers, "Machine HTTP write")).status).toBe(403);
    expect((await request(headers, `${fixture.path}/access`)).status).toBe(403);
    expect((await request(headers, "/skills", "POST", fields())).status).toBe(403);
  });

  test("delegated credentials retain the user's access and do not use their direct account grant", async () => {
    const person = await owner();
    const fixture = await create(person.headers);
    const machine = await account("user_delegated", person.id, fixture.id);
    const headers = await machine.token(["openid", "read"]);
    const before = await request(headers, fixture.path);
    expect(before.status).toBe(200);
    const unchanged = await before.json();
    expect((await mutate(fixture, headers, "Read must not change this")).status).toBe(403);
    expect(await (await request(headers, fixture.path)).json()).toEqual(unchanged);
    expect((await mutate(fixture, await machine.token(["write"]), "Delegated user writes")).status).toBe(200);
  });

  for (const kind of ["standalone", "agent", "user_delegated", "resource_bound"] as const) {
    test(`${kind} ${kind === "standalone" || kind === "agent" ? "can" : "cannot"} replace the last eligible manager`, async () => {
      const person = await owner();
      const fixture = await create(person.headers);
      const machine = await account(kind, person.id, fixture.id);
      const headers = await machine.token(["openid", "admin"]);
      const giveManage = kind === "resource_bound" ? grantFromBefore : kind === "user_delegated" ? delegatedFromBefore : grant;
      const machineAccess = await giveManage(person.headers, fixture.path, machine.id);
      const ownerId = await ownerEntry(person.headers, fixture.path);
      const eligible = kind === "standalone" || kind === "agent";
      const status = eligible ? 200 : 409;
      expect((await request(person.headers, `${fixture.path}/access/${ownerId}`, "PATCH", { permission: "read" })).status).toBe(status);
      if (eligible) {
        const skill = await aiSkills.admin.getByShortId(fixture.id);
        if (!skill) throw new Error("Missing Skill");
        const identity = await machine.context(["admin"]);
        expect((await request(headers, `${fixture.path}/access`)).status).toBe(403);
        expect(await aiSkills.updateAccess(skill.id, ownerId, identity, "admin")).toBe(true);
        expect((await request(person.headers, `${fixture.path}/access/${ownerId}`, "DELETE")).status).toBe(200);
        expect(await aiSkills.listAccess(skill.id, identity)).not.toBeNull();
        await expect(aiSkills.updateAccess(skill.id, machineAccess.id, identity, "read")).rejects.toBeInstanceOf(AiSkillLastAdminError);
        await expect(aiSkills.revokeAccess(skill.id, machineAccess.id, identity)).rejects.toBeInstanceOf(AiSkillLastAdminError);
        return;
      }
      expect((await request(person.headers, `${fixture.path}/access/${ownerId}`, "DELETE")).status).toBe(409);
      const skill = await aiSkills.admin.getByShortId(fixture.id);
      if (!skill) throw new Error("Missing Skill");
      await expect(aiSkills.admin.updateAccess(skill.id, ownerId, "read")).rejects.toBeInstanceOf(AiSkillLastAdminError);
      await expect(aiSkills.admin.revokeAccess(skill.id, ownerId)).rejects.toBeInstanceOf(AiSkillLastAdminError);
    });
  }

  test("a person shares a Skill with their own account through the API, and its key uses that Skill and nothing else", async () => {
    const [anna, ben] = [await owner(), await owner()];
    const [shared, other] = [await create(ben.headers), await create(anna.headers)];
    const created = await serviceAccounts.createOwnOfPerson({ name: "Night work", userId: anna.id, createdBy: anna.id });
    if (!created.ok) throw new Error(created.error.message);
    accounts.push(created.data.id);
    const issued = await serviceAccountCredentials.createApiToken({ serviceAccountId: created.data.id, name: "Key", scopes: null });
    if (!issued.ok) throw new Error(issued.error.message);
    const key = { authorization: `Bearer ${issued.data.token}` };
    const share = (by: Record<string, string>, path: string, principal: unknown, permission: string) =>
      request(by, `${path}/access`, "POST", { principal, permission });
    const account = { type: "service_account", serviceAccountId: created.data.id };

    // Ben manages the Skill, but for him the account of Anna does not exist.
    const refused = await share(ben.headers, shared.path, account, "write");
    expect({ status: refused.status, body: await refused.json() }).toMatchObject({
      status: 403,
      body: { code: "ACCOUNT_NOT_AVAILABLE" },
    });
    const manage = await share(ben.headers, shared.path, { type: "user", userId: anna.id }, "admin");
    expect(manage.status).toBe(201);
    const EntrySchema = z.object({ access: z.object({ id: z.string() }) });
    const annas = EntrySchema.parse(await manage.json()).access.id;
    expect((await share(anna.headers, shared.path, account, "write")).status).toBe(201);

    expect(await (await request(key, "/skills")).json()).toEqual({
      skills: [expect.objectContaining({ id: shared.id, permission: "write" })],
    });
    expect((await readSkill(await request(key, shared.path))).permission).toBe("write");
    expect((await request(key, other.path)).status).toBe(404);
    expect((await request(key, "/skills", "POST", fields())).status).toBe(403);
    // Management over HTTP stays with people, as for every other account.
    expect((await mutate(shared, key, "Machine HTTP write")).status).toBe(403);
    expect((await request(key, `${shared.path}/access`)).status).toBe(403);
    expect((await request(key, shared.path, "DELETE")).status).toBe(403);

    expect((await request(ben.headers, `${shared.path}/access/${annas}`, "PATCH", { permission: "write" })).status).toBe(200);
    expect((await request(key, shared.path)).status).toBe(404);
    expect(await (await request(key, "/skills")).json()).toEqual({ skills: [] });
    expect(await (await request(ben.headers, `${shared.path}/access`)).json()).toMatchObject({
      access: expect.arrayContaining([expect.objectContaining({ principal: account, permission: "write", atRest: true })]),
    });
  });

  test("direct service paths require credential context for machine subjects and cap it", async () => {
    const person = await owner();
    const skill = await create(person.headers);
    const machine = await account("agent", person.id, skill.id);
    await grant(person.headers, skill.path, machine.id);
    const serviceAccount = await serviceAccounts.get({ id: machine.id });
    if (!serviceAccount) throw new Error("Missing account");
    const accessSubject = { type: "service_account" as const, serviceAccountId: machine.id };
    const subject = { actor: { kind: "service_account" as const, serviceAccount, delegatedUser: null, scopes: ["read"] }, accessSubject };
    const skillRow = await aiSkills.admin.getByShortId(skill.id);
    if (!skillRow) throw new Error("Missing Skill");
    expect(await Reflect.apply(aiSkills.getByShortId, aiSkills, [skill.id, accessSubject])).toBeNull();
    expect((await aiSkills.getByShortId(skill.id, subject))?.permission).toBe("read");
    expect(
      await aiSkills.setReference(skillRow.id, subject, {
        path: "references/blocked.md",
        content: "Blocked",
        expectedRevision: skillRow.revision,
      }),
    ).toBeNull();
    const mismatch = { ...subject, accessSubject: { type: "service_account" as const, serviceAccountId: crypto.randomUUID() } };
    expect(await aiSkills.get(skillRow.id, mismatch)).toBeNull();
    // Scopes never promote a legacy `none` entry into a readable grant, including SQL lists.
    await sql`UPDATE auth.access SET permission = 'none' WHERE service_account_id = ${machine.id}::uuid`;
    expect(await aiSkills.get(skillRow.id, subject)).toBeNull();
    expect(await aiSkills.list(subject)).toEqual([]);
  });
});
