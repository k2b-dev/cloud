// Who adds the service account of a person to a Space, through the routes and through `cld`: that person, and nobody else.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "@k2b/cloud";
import type { AuthContext } from "@k2b/cloud/server";
import { serviceAccountCredentials, serviceAccounts } from "@k2b/cloud/services";
import { createTestSession } from "@k2b/cloud/services/session/session.test-fixture";
import { Hono } from "hono";
import { z } from "zod";
import { uniqueCallerAddress } from "../../../../../../scripts/fixtures/caller-address";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";
import { installFirstPartyModules } from "../../../../cli/test/fixtures/first-party";
import { AccessEntrySchema } from "../contracts";
import { newShortId } from "../lib/short-id";

if (testInfra.database && testInfra.nats && testInfra.valkey) {
  const database = await useMigratedDatabase("spaces_own_accounts");
  afterAll(() => database.drop());
}
await import("../../../../../../scripts/fixtures/authorization-preload");
const { default: spacesApi } = await import(".");

const app = new Hono<AuthContext>().route("/api/spaces", spacesApi);

type Headers = Record<string, string>;
type Level = "read" | "write" | "admin";
const idOf = (rows: { id: string }[]) => {
  const id = rows[0]?.id;
  if (!id) throw new Error("The fixture row is missing");
  return id;
};
const valueOf = <T>(result: { ok: true; data: T } | { ok: false; error: { message: string } }): T => {
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
};

let count = 0;
const addPerson = async (name: string) => {
  const id = idOf(
    await sql`INSERT INTO auth.users (uid, provider, profile, display_name)
      VALUES (${`spaces-own-${++count}`}, 'local', 'user', ${name}) RETURNING id`,
  );
  const session: Headers = { cookie: `session_token=${await createTestSession(id)}`, "x-forwarded-for": uniqueCallerAddress() };
  return { id, session };
};
type Person = Awaited<ReturnType<typeof addPerson>>;
const addAccount = async (person: Person, name: string) =>
  valueOf(await serviceAccounts.createOwnOfPerson({ name, userId: person.id, createdBy: person.id })).id;
const addAllRights = async (person: Person, name: string) =>
  valueOf(await serviceAccounts.createUserDelegated({ name, delegatedUserId: person.id, createdBy: person.id })).id;

const entriesIn = async (spaceId: string, accessId: string) =>
  sql`INSERT INTO spaces.space_access (space_id, access_id) VALUES (${spaceId}::uuid, ${accessId}::uuid)`;
const addSpace = async (name: string, people: readonly [Person, Level][]) => {
  const [space] = await sql<{ id: string; short_id: string }[]>`
    INSERT INTO spaces.spaces (short_id, name) VALUES (${newShortId()}, ${name}) RETURNING id, short_id`;
  if (!space) throw new Error("The Space is missing");
  for (const [person, permission] of people)
    await entriesIn(
      space.id,
      idOf(await sql`INSERT INTO auth.access (user_id, permission) VALUES (${person.id}::uuid, ${permission}) RETURNING id`),
    );
  return { id: space.id, shortId: space.short_id, name };
};
type Space = Awaited<ReturnType<typeof addSpace>>;
/** From now on the person manages the Space through this group too. */
const manageThroughGroup = async (space: Space, person: Person) => {
  const name = `spaces-own-group-${++count}`;
  const group = idOf(await sql`INSERT INTO auth.groups (cn, name, provider) VALUES (${name}, ${name}, 'local') RETURNING id`);
  await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${person.id}::uuid, ${group}::uuid)`;
  await entriesIn(space.id, idOf(await sql`INSERT INTO auth.access (group_id, permission) VALUES (${group}::uuid, 'admin') RETURNING id`));
};

const call = async (person: Person, method: string, path: string, body?: unknown) => {
  const answer = await app.request(`/api/spaces${path}`, {
    method,
    headers: { ...person.session, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: answer.status, body: (await answer.json()) as unknown };
};
const add = (person: Person, space: Space, serviceAccountId: string, permission: Level = "read") =>
  call(person, "POST", `/${space.shortId}/access`, { principal: { type: "service_account", serviceAccountId }, permission });
const change = (person: Person, space: Space, accessId: string | undefined, permission: Level) =>
  call(person, "PATCH", `/${space.shortId}/access/${accessId}`, { permission });
const entryOf = async (person: Person, space: Space, id: string) => {
  const answer = await call(person, "GET", `/${space.shortId}/access`);
  expect(answer.status).toBe(200);
  return z
    .array(AccessEntrySchema)
    .parse(answer.body)
    .find(({ principal }) =>
      principal.type === "user" ? principal.userId === id : principal.type === "service_account" && principal.serviceAccountId === id,
    );
};

suiteFor(
  "database",
  "nats",
  "valkey",
)("the service account of a person in a Space", () => {
  let [anna, ben, rita]: Person[] = [];
  const people = () => {
    if (!anna || !ben || !rita) throw new Error("The people are missing");
    return { anna, ben, rita };
  };
  beforeAll(async () => {
    anna = await addPerson("Anna Example");
    ben = await addPerson("Ben Example");
    rita = await addPerson("Rita Reader");
  });

  test("only the person who owns it adds it; for somebody else who manages the Space it does not exist, also while it is paused", async () => {
    const { anna, ben, rita } = people();
    const space = await addSpace("Together", [
      [anna, "admin"],
      [ben, "admin"],
      [rita, "read"],
    ]);
    const account = await addAccount(anna, "Night script");
    const allRights = await addAllRights(anna, "Personal key");

    const unknown = await add(ben, space, crypto.randomUUID());
    expect(unknown).toMatchObject({ status: 403, body: { code: "ACCOUNT_NOT_AVAILABLE" } });
    for (const id of [account, allRights])
      for (const permission of ["read", "write", "admin"] as const) expect(await add(ben, space, id, permission)).toEqual(unknown);
    expect(await entryOf(ben, space, account)).toBeUndefined();
    expect(await add(anna, space, allRights)).toMatchObject({ status: 403, body: { code: "ACCOUNT_USES_RIGHTS_OF_ITS_PERSON" } });

    expect(await add(anna, space, account)).toMatchObject({ status: 200, body: { serviceAccountOwnerName: "Anna Example" } });
    const added = await entryOf(ben, space, account);
    expect(added).toMatchObject({
      displayName: "Night script",
      permission: "read",
      serviceAccountOwner: "person",
      serviceAccountOwnerName: "Anna Example",
    });
    // Who only reads the Space sees the members without the owner of the account.
    const readMembers = () => call(rita, "GET", `/${space.shortId}/access/members`);
    const members = await readMembers();
    expect(members).toMatchObject({
      status: 200,
      body: expect.arrayContaining([expect.objectContaining({ displayName: "Night script" })]),
    });
    expect(JSON.stringify(members.body)).not.toContain("serviceAccountOwnerName");
    expect(JSON.stringify(members.body)).not.toContain("atRest");

    // While Anna does not manage the Space, the entry is paused, and Ben cannot make it count again.
    expect((await change(ben, space, (await entryOf(ben, space, anna.id))?.id, "write")).status).toBe(200);
    expect(await add(ben, space, account)).toEqual(unknown);
    expect(await entryOf(ben, space, account)).toMatchObject({ id: added?.id, atRest: true });
    // Rita reads that it is paused, and neither why nor since when.
    const pausedMember = z
      .array(z.looseObject({ displayName: z.string().nullish() }))
      .parse((await readMembers()).body)
      .find(({ displayName }) => displayName === "Night script");
    expect(pausedMember).toEqual({
      principal: { type: "service_account", serviceAccountId: account },
      displayName: "Night script",
      permission: "read",
      serviceAccountOwner: "person",
      serviceAccountAccess: "own",
      atRest: true,
    });

    // Anna manages it through a group now. She adds the account again, and the same entry goes on.
    await manageThroughGroup(space, anna);
    expect(await add(ben, space, account, "write")).toEqual(unknown);
    expect(await add(anna, space, account, "write")).toMatchObject({ status: 200, body: { id: added?.id, permission: "write" } });
    expect(await entryOf(ben, space, account)).not.toHaveProperty("atRest");
    expect(JSON.stringify((await readMembers()).body)).not.toContain("atRest");

    // Ben can still lower and remove the entry. Then he cannot add it back.
    expect((await change(ben, space, added?.id, "read")).status).toBe(200);
    expect((await call(ben, "DELETE", `/${space.shortId}/access/${added?.id}`)).status).toBe(200);
    expect(await entryOf(ben, space, account)).toBeUndefined();
    expect(await add(ben, space, account)).toEqual(unknown);
  }, 60_000);

  describe("cld", () => {
    let home = "";
    let server: ReturnType<typeof Bun.serve> | undefined;
    beforeAll(async () => {
      home = await mkdtemp(join(tmpdir(), "cld-spaces-own-"));
      await installFirstPartyModules(home, ["spaces"]);
      server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: app.fetch });
    }, 60_000);
    afterAll(async () => {
      await server?.stop(true);
      if (home) await rm(home, { recursive: true, force: true });
    });
    const entry = new URL("../../../../cli/src/index.ts", import.meta.url).pathname;
    /** `cld spaces access …` with a personal API key of this person. */
    const cldOf = async (person: Person) => {
      const serviceAccountId = await addAllRights(person, "cld");
      const scopes = ["read", "write", "admin"];
      const { token } = valueOf(await serviceAccountCredentials.createApiToken({ serviceAccountId, name: "Key", scopes }));
      return async (...args: string[]) => {
        const child = Bun.spawn({
          cmd: [
            process.execPath,
            "run",
            entry,
            "--server",
            `http://127.0.0.1:${server?.port}`,
            "--token",
            token,
            "spaces",
            "access",
            ...args,
          ],
          cwd: home,
          env: { ...process.env, CLD_LOCALE: "en", HOME: home, XDG_CONFIG_HOME: home },
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
        });
        const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
        return { code, out, err };
      };
    };

    test("the person adds their account, and somebody else reads the same refusal as for an unknown ID", async () => {
      const { anna, ben } = people();
      const space = await addSpace("Terminal", [
        [anna, "admin"],
        [ben, "admin"],
      ]);
      const account = await addAccount(anna, "Backup script");
      const [asAnna, asBen] = [await cldOf(anna), await cldOf(ben)];
      const grant = (by: typeof asAnna, id: string) => by("grant", space.shortId, "--service-account", id, "--permission", "write");

      const [foreign, unknown] = await Promise.all([grant(asBen, account), grant(asBen, crypto.randomUUID())]);
      expect(foreign).toEqual(unknown);
      expect(foreign.code).not.toBe(0);
      expect(foreign.err).toContain("Only the person who owns an account can add it");

      expect(await grant(asAnna, account)).toMatchObject({ code: 0, err: "" });
      expect((await asBen("list", space.shortId)).out).toMatch(/OWNER[\s\S]*Backup script +service account +Anna Example +write /);

      expect((await change(ben, space, (await entryOf(ben, space, anna.id))?.id, "write")).status).toBe(200);
      expect(await grant(asBen, account)).toEqual(unknown);
      const paused = await entryOf(ben, space, account);
      expect(paused).toMatchObject({ atRest: true });
      await manageThroughGroup(space, anna);
      const set = (by: typeof asAnna) => by("set", space.shortId, "--access-id", paused?.id ?? "", "--permission", "read");
      expect(await set(asBen)).toMatchObject({ code: 0, out: expect.stringContaining("still paused") });
      expect(await set(asAnna)).toMatchObject({ code: 0, out: expect.stringContaining("Granted read") });
      expect(await entryOf(ben, space, account)).not.toHaveProperty("atRest");
    }, 120_000);
  });
});
