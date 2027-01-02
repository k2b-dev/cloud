// What one person did in the browser and with programs that act with all of their rights belongs together, and nobody else
// gets at it. With real sign-ins: a request with a key runs once for all of them, and entries of one are entries of all.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { ok } from "@k2b/stdlib";
import { Hono } from "hono";
import { z } from "zod";
import type { OAuthScope } from "../../../apps/cloud/services/oauth/src/contracts";
import oauthRoutes from "../../../apps/cloud/services/oauth/src/oauth";
import * as clients from "../../../apps/cloud/services/oauth/src/service/clients";
import * as refreshTokens from "../../../apps/cloud/services/oauth/src/service/refresh-tokens";
import { compileCapabilities } from "../../../packages/cloud/src/_internal/capabilities";
import { appRegistry } from "../../../packages/cloud/src/_internal/registry";
import { dispatchCapability } from "../../../packages/cloud/src/api/capabilities";
import { capabilityIdempotencyKeyHash } from "../../../packages/cloud/src/capabilities/claims";
import { appAccess } from "../../../packages/cloud/src/contracts/app-access";
import { defineCapabilities } from "../../../packages/cloud/src/contracts/capabilities";
import { sql } from "../../../packages/cloud/src/runtime/clients";
import { type AuthContext, auth, type RequestAuthority } from "../../../packages/cloud/src/server";
import type { StoredActor } from "../../../packages/cloud/src/services";
import { CLOUD_INVOCATION_PROTOCOL_VERSION } from "../../../packages/cloud/src/services/identity/constants";
import { serviceAccountCredentials } from "../../../packages/cloud/src/services/service-account-credentials";
import { serviceAccounts } from "../../../packages/cloud/src/services/service-accounts";
import { createTestSession } from "../../../packages/cloud/src/services/session/session.test-fixture";
import { uniqueCallerAddress } from "../../../scripts/fixtures/caller-address";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../scripts/fixtures/test-infra";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("shared_person");
  afterAll(() => database.drop());
}
await import("../../../scripts/fixtures/authorization-preload");

const APP = "sharedperson";
const { manifest } = compileCapabilities(
  APP,
  defineCapabilities({
    protocolVersion: 3,
    types: { item: { title: "Item", description: "One item." } },
    queries: {},
    actions: {
      add: {
        title: "Add item",
        description: "Add one item exactly once.",
        input: z.object({ name: z.string().describe("New item name.") }).strict(),
        data: z.object({ id: z.string() }).strict(),
        destructive: false,
        openWorld: false,
        idempotency: "required",
        run: async () => ok({ data: { id: "never" } }),
      },
    },
  }),
);

type Headers = Record<string, string>;
type SignIn = {
  name: string;
  headers: Headers;
  /** Whose the sign-in is, as the tests expect it: equal names share, others do not. */
  whose: string;
  /** Most that the credential allows. */
  level: "read" | "write" | "admin";
  actor: StoredActor;
};
type Answer = { status: number; body: unknown };
type Upstream = (run: string) => Response | Promise<Response>;

const codeOf = ({ status, body }: Answer) => {
  const code = z.object({ code: z.string() }).safeParse(body);
  return code.success ? `${status} ${code.data.code}` : `${status}`;
};
const idIn = ({ body }: Answer) => z.object({ data: z.object({ id: z.string() }) }).safeParse(body).data?.data.id;
const inOneHour = () => new Date(Date.now() + 3_600_000);

suiteFor(
  "database",
  "valkey",
  "nats",
)("one person across browser and programs", () => {
  let count = 0;
  let mia = "";
  let jonas = "";
  const signIns: SignIn[] = [];
  const named = (name: string) => {
    const found = signIns.find((signIn) => signIn.name === name);
    if (!found) throw new Error(`Unknown sign-in ${name}`);
    return found;
  };

  let seen: RequestAuthority | undefined;
  const direct = new Hono<AuthContext>().use(auth.requireRole("authenticated")).get("/", (c) => {
    seen = auth.getAuthority(c);
    return c.body(null, 204);
  });
  const authorityOf = async (headers: Headers): Promise<RequestAuthority | null> => {
    seen = undefined;
    await direct.request("/", { headers });
    return seen ?? null;
  };

  const addPerson = async (name: string) => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name)
      VALUES (${`shared-person-${++count}`}, 'local', 'user', ${name}) RETURNING id`;
    return row!.id;
  };
  const browser = async (userId: string): Promise<Headers> => ({
    cookie: `session_token=${await createTestSession(userId)}`,
    "sec-fetch-mode": "cors",
    "sec-fetch-site": "same-origin",
  });
  const keyFor = async (account: Awaited<ReturnType<typeof serviceAccounts.createUserDelegated>>) => {
    if (!account.ok) throw new Error(account.error.message);
    const key = await serviceAccountCredentials.createApiToken({ serviceAccountId: account.data.id, name: "Key", scopes: null });
    if (!key.ok) throw new Error(key.error.message);
    return { headers: { authorization: `Bearer ${key.data.token}` }, credentialId: key.data.credential.id, accountId: account.data.id };
  };
  const personalKey = async (userId: string) =>
    keyFor(await serviceAccounts.createUserDelegated({ name: `Personal ${++count}`, delegatedUserId: userId }));
  const oauthSignIn = async (userId: string, scopes: OAuthScope[]): Promise<Headers> => {
    const client = await clients.getByClientId({ clientId: "cloud-cli" });
    if (!client) throw new Error("The command line client is missing");
    const refresh = await refreshTokens.reserve({ userId, authEpoch: 0, client, scopes, expiresAt: inOneHour() });
    await sql`UPDATE oauth.refresh_token_families SET status = 'active' WHERE id = ${refresh.familyId}::uuid`;
    const answer = await oauthRoutes.request("/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": uniqueCallerAddress() },
      body: new URLSearchParams({ grant_type: "refresh_token", client_id: "cloud-cli", refresh_token: refresh.refreshToken }),
    });
    const token = z.object({ access_token: z.string() }).parse(await answer.json()).access_token;
    return { authorization: `Bearer ${token}` };
  };

  /** Counts what reaches the application. Every run has its own result. */
  const application = (upstream: Upstream = (run) => Response.json({ data: { id: run } })) => {
    const runs: string[] = [];
    const fetch = async () => {
      const run = `run-${crypto.randomUUID()}`;
      runs.push(run);
      return upstream(run);
    };
    return { runs, fetch };
  };
  const call = async (signIn: Pick<SignIn, "headers">, key: string, fetch: () => Promise<Response>, name = "Chair"): Promise<Answer> => {
    const authority = await authorityOf(signIn.headers);
    if (!authority) return { status: 401, body: null };
    return callAs(authority, key, fetch, name);
  };
  const callAs = async (authority: RequestAuthority, key: string, fetch: () => Promise<Response>, name = "Chair"): Promise<Answer> => {
    const answer = await dispatchCapability({
      request: new Request("http://core.test/capability", { method: "POST", headers: { "idempotency-key": key } }),
      kind: "actions",
      origin: "http",
      appId: APP,
      capabilityId: "add",
      input: { name },
      authority,
      dependencies: {
        getCapability: async () => ({
          appId: APP,
          appName: APP,
          appIcon: "ti ti-test-pipe",
          appDescription: "Fixture",
          endpoint: `http://${APP}.test/api/_internal/capabilities/v1`,
          manifest,
        }),
        fetch,
      },
    });
    return { status: answer.status, body: await answer.json() };
  };
  const newKey = () => `request-${crypto.randomUUID()}`;
  const claimsOf = (key: string) => sql<{ principal: string; state: string }[]>`
    SELECT principal, state FROM capabilities.idempotency_claims
    WHERE app_id = ${APP} AND key_hash = ${capabilityIdempotencyKeyHash(key)} ORDER BY principal`;
  /** Stores a claim as versions before this one did: under the name of the account, or of the person for the browser. */
  const claimFromBefore = async (key: string, principal: string, options: { state?: string; age?: string; name?: string } = {}) => {
    const { runs, fetch } = application();
    const source = newKey();
    expect((await call(named("browser"), source, fetch, options.name)).status).toBe(200);
    await sql`UPDATE capabilities.idempotency_claims
      SET principal = ${principal}, key_hash = ${capabilityIdempotencyKeyHash(key)}, state = ${options.state ?? "succeeded"},
        created_at = now() - ${options.age ?? "1 hour"}::interval
      WHERE app_id = ${APP} AND key_hash = ${capabilityIdempotencyKeyHash(source)}`;
    return runs[0]!;
  };

  beforeAll(async () => {
    await appRegistry().upsert({
      key: `apps/${APP}`,
      value: {
        id: APP,
        name: APP,
        icon: "ti ti-test-pipe",
        description: "Fixture",
        baseUrl: `http://${APP}.test`,
        invocationVersion: CLOUD_INVOCATION_PROTOCOL_VERSION,
        routes: [`/api/${APP}`],
        access: appAccess.signedIn(),
      },
    });
    mia = await addPerson("Mia Muster");
    jonas = await addPerson("Jonas Muster");
    const add = async (name: string, whose: string, level: SignIn["level"], headers: Headers) => {
      const authority = await authorityOf(headers);
      if (!authority) throw new Error(`${name} did not sign in`);
      const { actor } = authority;
      signIns.push({
        name,
        whose,
        level,
        headers,
        actor: actor.kind === "user" ? { kind: "user", id: actor.user.id } : { kind: "service_account", id: actor.serviceAccount.id },
      });
    };
    await add("browser", "Mia", "admin", await browser(mia));
    await add("first key", "Mia", "admin", (await personalKey(mia)).headers);
    await add("second key", "Mia", "admin", (await personalKey(mia)).headers);
    await add("OAuth read", "Mia", "read", await oauthSignIn(mia, ["openid", "read"]));
    await add("OAuth write", "Mia", "write", await oauthSignIn(mia, ["openid", "read", "write"]));
    await add("OAuth everything", "Mia", "admin", await oauthSignIn(mia, ["openid", "read", "write", "admin"]));
    const own = await keyFor(await serviceAccounts.createOwnOfPerson({ name: "Backup", userId: mia, createdBy: mia }));
    await add("own account", "Mia's program", "admin", own.headers);
    const organization = await keyFor(await serviceAccounts.createStandalone({ name: `Organization ${++count}`, kind: "agent" }));
    await add("organization", "organization", "admin", organization.headers);
    await add("Jonas", "Jonas", "admin", await browser(jonas));
  });
  afterAll(async () => {
    await appRegistry().delete({ key: `apps/${APP}` });
  });

  const names = [
    "browser",
    "first key",
    "second key",
    "OAuth read",
    "OAuth write",
    "OAuth everything",
    "own account",
    "organization",
    "Jonas",
  ];
  const refused = "403 FORBIDDEN";
  const kept = "409 IDEMPOTENCY_UNCERTAIN";
  const running = "409 IDEMPOTENCY_IN_PROGRESS";
  /** What the second one gets after the first one, and how often the action ran. */
  const expected = (first: SignIn, second: SignIn) => {
    const mayRun = [first, second].filter(({ level }) => level !== "read").length;
    if (mayRun < 2) return { runs: mayRun, second: second.level === "read" ? refused : "200" };
    if (first.whose !== second.whose) return { runs: 2, second: "200" };
    return { runs: 1, second: first.level === "admin" && second.level === "write" ? kept : "200" };
  };

  describe.each(names)("a repeated request that %s sent first", (firstName) => {
    test.each(names)("then %s", async (secondName) => {
      const [first, second] = [named(firstName), named(secondName)];
      const { runs, fetch } = application();
      const key = newKey();
      const before = await call(first, key, fetch);
      const after = await call(second, key, fetch);
      const wanted = expected(first, second);
      expect(codeOf(before)).toBe(first.level === "read" ? refused : "200");
      expect({ runs: runs.length, second: codeOf(after) }).toEqual(wanted);
      if (wanted.runs === 1 && first.level !== "read" && wanted.second === "200") expect(after).toEqual(before);
      if (wanted.runs === 2) expect(idIn(after)).not.toBe(idIn(before));
      // A refusal does not tell the result.
      if (wanted.second !== "200") for (const run of runs) expect(JSON.stringify(after.body)).not.toContain(run);
    });

    test.each(names)("at the same moment as %s", async (secondName) => {
      const pair = [named(firstName), named(secondName)] as const;
      // The application answers only when both have arrived there or got their answer, so they really overlap.
      let arrived = 0;
      const { promise: both, resolve } = Promise.withResolvers<void>();
      const arrive = () => {
        arrived += 1;
        if (arrived === 2) resolve();
      };
      const { runs, fetch } = application(async (run) => {
        arrive();
        await both;
        return Response.json({ data: { id: run } });
      });
      const key = newKey();
      const authorities: RequestAuthority[] = [];
      for (const { headers } of pair) authorities.push((await authorityOf(headers))!);
      const answers = await Promise.all(
        authorities.map(async (authority) => {
          const answer = await callAs(authority, key, fetch);
          if (idIn(answer) === undefined) arrive();
          return answer;
        }),
      );
      const wanted = expected(...pair);
      expect(runs).toHaveLength(wanted.runs);
      const codes = answers.map(codeOf);
      if (pair.some(({ level }) => level === "read")) expect(codes).toEqual(pair.map(({ level }) => (level === "read" ? refused : "200")));
      else if (wanted.runs === 2) expect(codes).toEqual(["200", "200"]);
      else expect(codes.toSorted()).toEqual(["200", running]);
      // Whoever came second asks again: still no second run, and no result for a weaker sign-in.
      const winner = codes.indexOf("200");
      if (wanted.runs !== 1 || pair.some(({ level }) => level === "read")) return;
      const loser = pair[1 - winner]!;
      const again = await call(loser, key, fetch);
      expect(codeOf(again)).toBe(expected(pair[winner]!, loser).second);
      if (codeOf(again) === "200") expect(again).toEqual(answers[winner]!);
      expect(runs).toHaveLength(1);
    });
  });

  const acrossBrowserAndKey = [
    ["browser", "first key"],
    ["first key", "browser"],
    ["first key", "second key"],
  ] as const;

  test.each(acrossBrowserAndKey)("%s, then %s with different input: a conflict, and nothing runs", async (first, second) => {
    const { runs, fetch } = application();
    const key = newKey();
    expect((await call(named(first), key, fetch, "Chair")).status).toBe(200);
    expect(codeOf(await call(named(second), key, fetch, "Table"))).toBe("409 IDEMPOTENCY_CONFLICT");
    expect(runs).toHaveLength(1);
  });

  test.each(acrossBrowserAndKey)("%s failed and nothing happened: %s may use the key for a corrected request", async (first, second) => {
    const key = newKey();
    const failing = application(() => Response.json({ code: "BAD_INPUT", message: "No such name" }, { status: 400 }));
    expect((await call(named(first), key, failing.fetch, "")).status).toBe(400);
    expect(failing.runs).toHaveLength(1);
    const { runs, fetch } = application();
    expect((await call(named(second), key, fetch, "Chair")).status).toBe(200);
    expect(runs).toHaveLength(1);
  });

  test.each(acrossBrowserAndKey)("nobody knows whether the request of %s ran: %s does not run it again", async (first, second) => {
    const key = newKey();
    const broken = application(() => new Response("upstream broke", { status: 502 }));
    expect((await call(named(first), key, broken.fetch)).status).toBeGreaterThanOrEqual(500);
    const { runs, fetch } = application();
    for (const name of [second, first]) expect(codeOf(await call(named(name), key, fetch))).toBe(kept);
    expect(runs).toHaveLength(0);
  });

  describe("claims from before an update", () => {
    const ofMia = ["browser", "first key", "second key", "OAuth everything"];
    const others = ["own account", "organization", "Jonas"];
    const oldNames = { browser: () => `user:${mia}`, "first key": () => `service_account:${named("first key").actor.id}` };

    test.each(["browser", "first key"] as const)("the claim of %s counts for the person, and for nobody else", async (from) => {
      const key = newKey();
      const run = await claimFromBefore(key, oldNames[from]());
      const { runs, fetch } = application();
      // At the same moment, too: none of them finds a gap.
      const authorities: RequestAuthority[] = [];
      for (const authority of [await authorityOf(named("browser").headers), await authorityOf(named("second key").headers)])
        authorities.push(authority!);
      const answers = await Promise.all(authorities.map((authority) => callAs(authority, key, fetch)));
      for (const answer of answers) expect(idIn(answer)).toBe(run);
      for (const name of ofMia) expect(idIn(await call(named(name), key, fetch)), name).toBe(run);
      expect(codeOf(await call(named("OAuth write"), key, fetch))).toBe(kept);
      expect(codeOf(await call(named("browser"), key, fetch, "Table"))).toBe("409 IDEMPOTENCY_CONFLICT");
      expect(runs).toHaveLength(0);
      // The stored row stays as it was.
      expect(await claimsOf(key)).toEqual([{ principal: oldNames[from](), state: "succeeded" }]);
      for (const name of others) expect((await call(named(name), key, fetch)).status, name).toBe(200);
      expect(runs).toHaveLength(others.length);
    });

    test("both have a result of their own: a conflict for every sign-in of the person, and neither result", async () => {
      const key = newKey();
      const results = [await claimFromBefore(key, oldNames.browser()), await claimFromBefore(key, oldNames["first key"]())];
      expect(new Set(results).size).toBe(2);
      const { runs, fetch } = application();
      for (const name of [...ofMia, "OAuth write"]) {
        const answer = await call(named(name), key, fetch);
        expect(codeOf(answer), name).toBe("409 IDEMPOTENCY_CONFLICT");
        for (const result of results) expect(JSON.stringify(answer.body)).not.toContain(result);
      }
      expect(runs).toHaveLength(0);
      for (const name of others) expect((await call(named(name), key, fetch)).status, name).toBe(200);
    });

    test.each([
      ["in_flight", running],
      ["uncertain", kept],
    ])("an old claim that is %s still stops the request", async (state, code) => {
      const key = newKey();
      await claimFromBefore(key, oldNames["first key"](), { state });
      const { runs, fetch } = application();
      for (const name of ofMia) expect(codeOf(await call(named(name), key, fetch)), name).toBe(code);
      expect(runs).toHaveLength(0);
    });

    test("after 24 hours an old claim is over, and one new run counts for all", async () => {
      const key = newKey();
      for (const principal of [oldNames.browser(), oldNames["first key"]()]) await claimFromBefore(key, principal, { age: "25 hours" });
      const { runs, fetch } = application();
      for (const name of ofMia) expect(idIn(await call(named(name), key, fetch)), name).toBe(runs[0]!);
      expect(runs).toHaveLength(1);
    });
  });

  test("a request stays done after the key that sent it has ended", async () => {
    const [ending, other] = [await personalKey(mia), await personalKey(mia)];
    const { runs, fetch } = application();
    const key = newKey();
    const answer = await call(ending, key, fetch);
    expect(answer.status).toBe(200);
    const ended = await serviceAccountCredentials.revoke({
      credentialId: ending.credentialId,
      system: { service: "shared-person-test", reason: "ended" },
    });
    expect(ended.ok).toBe(true);
    expect((await call(ending, key, fetch)).status).toBe(401);
    for (const signIn of [other, named("browser")]) expect(await call(signIn, key, fetch)).toEqual(answer);
    expect(runs).toHaveLength(1);
  });

  test("a deleted person leaves nothing that a sign-in could still use or somebody else could get", async () => {
    const leaving = await addPerson("Kim Muster");
    const signedIn = [{ headers: await browser(leaving) }, await personalKey(leaving)];
    const authorities: RequestAuthority[] = [];
    for (const { headers } of signedIn) authorities.push((await authorityOf(headers))!);
    const { runs, fetch } = application();
    const key = newKey();
    expect((await call(signedIn[0]!, key, fetch)).status).toBe(200);
    await sql`DELETE FROM auth.users WHERE id = ${leaving}::uuid`;
    for (const signIn of signedIn) expect((await call(signIn, key, fetch)).status).toBe(401);
    // Neither does a request that had signed in just before.
    for (const authority of authorities) expect((await callAs(authority, key, fetch)).status).not.toBe(200);
    expect(runs).toHaveLength(1);
    expect(idIn(await call(named("Jonas"), key, fetch))).toBe(runs[1]!);
    expect(await serviceAccounts.ownActors({ kind: "user", id: leaving })).toEqual([{ kind: "user", id: leaving }]);
  });

  test("an entry of one sign-in is an entry of the person, also of an ended key and a deleted account, and of nobody else", async () => {
    await sql`CREATE TABLE public.shared_person_entries (title text NOT NULL, author_kind text NOT NULL, author_id uuid NOT NULL)`;
    const write = ({ kind, id }: StoredActor, title: string) =>
      sql`INSERT INTO public.shared_person_entries VALUES (${title}, ${kind}, ${id}::uuid)`;
    const mine = async (actor: StoredActor) =>
      (
        await sql<{ title: string }[]>`SELECT title FROM public.shared_person_entries
          WHERE (author_kind, author_id) IN ${serviceAccounts.ownActorsSql(actor)} ORDER BY title`
      ).map(({ title }) => title);

    const [ended, gone] = [await personalKey(mia), await personalKey(mia)];
    const endedActor = { kind: "service_account", id: ended.accountId };
    const goneActor = { kind: "service_account", id: gone.accountId };
    for (const { name, actor } of signIns) await write(actor, name);
    await write(endedActor, "ended key");
    await write(goneActor, "deleted account");
    await sql`DELETE FROM auth.service_accounts WHERE id = ${gone.accountId}::uuid`;
    // The id of the person under another kind belongs to somebody else.
    await write({ kind: "service_account", id: mia }, "same id as an account");
    await write({ kind: "workflow", id: mia }, "same id as a workflow");
    expect(
      (
        await serviceAccountCredentials.revoke({
          credentialId: ended.credentialId,
          system: { service: "shared-person-test", reason: "ended" },
        })
      ).ok,
    ).toBe(true);

    const all = [
      ...signIns.map(({ name, whose, actor }) => ({ name, whose, actor })),
      { name: "ended key", whose: "Mia", actor: endedActor },
      { name: "deleted account", whose: "Mia", actor: goneActor },
    ];
    for (const { name, whose, actor } of all) {
      const wanted = all
        .filter((entry) => entry.whose === whose)
        .map((entry) => entry.name)
        .toSorted();
      expect((await mine(actor)).toSorted(), name).toEqual(wanted);
      const own = await serviceAccounts.ownActors(actor);
      for (const entry of all)
        expect(serviceAccounts.isOwnActor(own, entry.actor.kind, entry.actor.id), `${name}: ${entry.name}`).toBe(entry.whose === whose);
    }
    expect(await mine({ kind: "workflow", id: mia })).toEqual(["same id as a workflow"]);
    // Who acted stays in the entry.
    const [stored] = await sql<StoredActor[]>`SELECT author_kind AS kind, author_id AS id FROM public.shared_person_entries
      WHERE title = 'first key'`;
    expect(stored).toEqual(named("first key").actor);
  });
});
