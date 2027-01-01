import { afterAll, beforeAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { aiSkills, migrateCloudAi } from "@k2b/cloud/ai";
import { serviceAccounts } from "@k2b/cloud/services";
import { useRegisteredTestApp } from "@k2b/cloud/services/identity/application.test-fixture";
import { createTestSession } from "@k2b/cloud/services/session/session.test-fixture";
import { z } from "zod";
import { capabilityHttp } from "../../../../../scripts/fixtures/capability-http";
import { suiteFor } from "../../../../../scripts/fixtures/test-infra";
import "../../../../../scripts/fixtures/authorization-preload";
import { aiCapabilities } from "./capabilities";

const http = capabilityHttp("core", aiCapabilities);
const suffix = crypto.randomUUID().slice(0, 8);
const people: string[] = [];
const accounts: string[] = [];

const addPerson = async (name: string) => {
  const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name)
    VALUES (${`preview-${suffix}-${people.length}`}, 'local', 'user', ${name}) RETURNING id`;
  if (!row) throw new Error("The person is missing");
  people.push(row.id);
  return {
    id: row.id,
    session: {
      cookie: `session_token=${await createTestSession(row.id)}`,
      "sec-fetch-mode": "cors",
      "sec-fetch-site": "same-origin",
      origin: "http://cloud.test",
    },
  };
};
type Person = Awaited<ReturnType<typeof addPerson>>;
const addAccount = async (sort: "own" | "all rights", person: Person, name: string) => {
  const input = { name: `${name} ${suffix}`, createdBy: person.id };
  const created =
    sort === "own"
      ? await serviceAccounts.createOwnOfPerson({ ...input, userId: person.id })
      : await serviceAccounts.createUserDelegated({ ...input, delegatedUserId: person.id });
  if (!created.ok) throw new Error(created.error.message);
  accounts.push(created.data.id);
  return { id: created.data.id, name: input.name };
};

const send = async (person: Person, path: string, body: unknown, headers: Record<string, string> = {}) => {
  const response = await http.request(`/api/capabilities/v1/${path}`, {
    method: "POST",
    headers: { ...person.session, ...headers, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: z.record(z.string(), z.unknown()).parse(await response.json()) };
};
const act = (person: Person, action: string, body: unknown) =>
  send(person, `actions/core/${action}`, body, { "idempotency-key": crypto.randomUUID() });
const Skill = z.object({ data: z.object({ id: z.string() }) });
const Access = z.object({ data: z.object({ accessRevision: z.string(), grants: z.array(z.unknown()) }) });
const readAccess = async (person: Person, skillId: string) =>
  Access.parse((await send(person, "queries/core/ai.skill.access.read", { input: { skillId } })).body).data;
const grantBody = async (person: Person, skillId: string, principal: unknown, permission: string) => ({
  target: { type: "core.ai.skill", id: skillId },
  input: { expectedAccessRevision: (await readAccess(person, skillId)).accessRevision, principal, permission },
});
/** The preview and the share itself, one after the other, with exactly the same request. */
const both = async (person: Person, skillId: string, principal: unknown, permission: string) => {
  const body = await grantBody(person, skillId, principal, permission);
  return {
    preview: await send(person, "actions/core/ai.skill.access.change/review", body),
    share: await act(person, "ai.skill.access.change", body),
  };
};
const accountPrincipal = (serviceAccountId: string) => ({ type: "service_account", serviceAccountId });

suiteFor(
  "database",
  "valkey",
  "nats",
)("the preview before a Skill is shared", () => {
  useRegisteredTestApp("core", { kind: "signedIn" });
  const skills: string[] = [];
  let [anna, ben]: Person[] = [];
  const managers = () => {
    if (!anna || !ben) throw new Error("The people are missing");
    return { anna, ben };
  };
  /** A Skill that both people manage. */
  const sharedSkill = async () => {
    const { anna, ben } = managers();
    const input = { name: `preview-${suffix}-${skills.length}`, description: "Fixture", instructions: "Use it." };
    const created = await act(anna, "ai.skill.create", { input });
    expect(created.status).toBe(200);
    const { id } = Skill.parse(created.body).data;
    skills.push(id);
    const shared = await act(anna, "ai.skill.access.change", await grantBody(anna, id, { type: "user", userId: ben.id }, "admin"));
    expect(shared.status).toBe(200);
    return id;
  };

  beforeAll(async () => {
    await migrateCloudAi();
    anna = await addPerson("Anna Example");
    ben = await addPerson("Ben Example");
  });
  afterAll(async () => {
    for (const id of skills) {
      const skill = await aiSkills.admin.getByShortId(id);
      if (skill) await aiSkills.admin.delete(skill.id);
    }
    for (const id of accounts) await sql`DELETE FROM auth.service_accounts WHERE id = ${id}::uuid`;
    for (const id of people) await sql`DELETE FROM auth.users WHERE id = ${id}::uuid`;
  });

  test("gives the same answer as the share for every service account that cannot be added", async () => {
    const { anna, ben } = managers();
    const skill = await sharedSkill();
    const [own, allRights, disabled] = [
      await addAccount("own", anna, "Night script"),
      await addAccount("all rights", anna, "Personal key"),
      await addAccount("own", anna, "Old script"),
    ];
    await sql`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${disabled.id}::uuid`;

    const { preview: answer } = await both(ben, skill, accountPrincipal(crypto.randomUUID()), "read");
    expect(answer).toMatchObject({ status: 403, body: { code: "ACCOUNT_NOT_AVAILABLE" } });
    for (const permission of ["read", "write", "admin"])
      for (const id of [crypto.randomUUID(), own.id, allRights.id, disabled.id])
        for (const written of [id, id.toUpperCase()])
          expect(await both(ben, skill, accountPrincipal(written), permission)).toEqual({ preview: answer, share: answer });
    expect(await both(anna, skill, accountPrincipal(disabled.id), "read")).toEqual({ preview: answer, share: answer });
    for (const change of [
      (tx: typeof sql) => tx`UPDATE auth.users SET display_name = display_name WHERE id = ${anna.id}::uuid`,
      (tx: typeof sql) => tx`UPDATE auth.service_accounts SET name = name WHERE id = ${own.id}::uuid`,
    ])
      await sql.begin(async (tx) => {
        await change(tx);
        expect(await both(ben, skill, accountPrincipal(own.id), "read")).toEqual({ preview: answer, share: answer });
      });
    expect((await readAccess(anna, skill)).grants).toHaveLength(2);
  });

  test("gives the reason of the share to the owner, and for people and groups that do not exist", async () => {
    const { anna } = managers();
    const skill = await sharedSkill();
    const [own, allRights] = [await addAccount("own", anna, "Day script"), await addAccount("all rights", anna, "Second key")];
    for (const [principal, permission, refusal] of [
      [accountPrincipal(own.id), "admin", { status: 400, body: { code: "BAD_INPUT" } }],
      [accountPrincipal(allRights.id), "read", { status: 403, body: { code: "ACCOUNT_USES_RIGHTS_OF_ITS_PERSON" } }],
      [{ type: "user", userId: crypto.randomUUID() }, "read", { status: 404, body: { code: "NOT_FOUND" } }],
      [{ type: "group", groupId: crypto.randomUUID() }, "read", { status: 404, body: { code: "NOT_FOUND" } }],
    ] as const) {
      const { preview, share } = await both(anna, skill, principal, permission);
      expect(preview).toMatchObject(refusal);
      expect(share).toEqual(preview);
    }
  });

  test("names the recipient that the share then adds", async () => {
    const { anna, ben } = managers();
    const skill = await sharedSkill();
    const own = await addAccount("own", anna, "Backup script");
    const added = await both(anna, skill, accountPrincipal(own.id), "read");
    expect(added.preview.status).toBe(200);
    expect(JSON.stringify(added.preview.body)).toContain(own.name);
    expect(added.share.status).toBe(200);
    expect((await readAccess(ben, skill)).grants).toContainEqual(
      expect.objectContaining({ principal: accountPrincipal(own.id), displayName: own.name, permission: "read" }),
    );
  });
});
