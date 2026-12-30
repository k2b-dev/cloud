import { afterAll, beforeAll, expect, test } from "bun:test";
import { ok } from "@k2b/stdlib";
import { generateKeyPair } from "jose";
import { z } from "zod";
import { useTestAppRegistry } from "../../../../scripts/fixtures/app-registry";
import { databaseSuite, testInfra } from "../../../../scripts/fixtures/test-infra";
import { compileCapabilities } from "../_internal/capabilities";
import { dispatchCapability } from "../api/capabilities";
import { defineCapabilities } from "../contracts/capabilities";
import type { CapabilityRegistryEntry } from "../contracts/registry";
import type { User } from "../contracts/shared";
import { sql } from "../runtime/clients";
import type { RequestAuthority } from "../server";
import { accounts } from "../services/accounts";
import type { withActiveIdentitySigner } from "../services/identity/key-ring";
import { personServiceAccounts } from "../services/person-service-accounts";
import { serviceAccountCredentials } from "../services/service-account-credentials";
import { serviceAccounts } from "../services/service-accounts";
import {
  CAPABILITY_CLAIM_RETENTION_HOURS,
  capabilityIdempotencyKeyHash,
  capabilityRequestHash,
  claimCapabilityIdempotency,
  completeCapabilityClaim,
  pruneCapabilityIdempotencyClaims,
} from "./claims";
import { listCapabilityExecutions, migrateCloudCapabilities } from "./executions";

const suite = databaseSuite();
beforeAll(async () => {
  if (!testInfra.database) return;
  await migrateCloudCapabilities();
  await sql`INSERT INTO auth.service_accounts (id, name, kind)
    VALUES (${serviceAccountId}::uuid, 'Caller', 'standalone')`;
  const created = await serviceAccountCredentials.createApiToken({ serviceAccountId, name: "Claims fixture", scopes: ["write"] });
  if (!created.ok) throw new Error(created.error.message);
  const authenticated = await serviceAccountCredentials.authenticateApiToken(created.data.token);
  if (!authenticated) throw new Error("Claims fixture API key did not authenticate");
  authority = {
    actor: {
      kind: "service_account",
      serviceAccount: authenticated.serviceAccount,
      delegatedUser: authenticated.delegatedUser,
      scopes: ["write"],
      credentialId: authenticated.credential.id,
      credentialExpiresAt: authenticated.credential.expiresAt,
    },
    accessSubject: { type: "service_account", serviceAccountId },
    credentialKind: "api_key",
    scopes: ["write"],
  };
});
afterAll(async () => {
  if (testInfra.database) await sql`DELETE FROM auth.service_accounts WHERE id = ${serviceAccountId}::uuid`;
});

const compiled = compileCapabilities(
  "demo",
  defineCapabilities({
    protocolVersion: 2,
    types: { item: { title: "Item", description: "One demo item." } },
    queries: {
      get: {
        title: "Get item",
        description: "Return one demo item.",
        input: z.object({ id: z.string().describe("Stable item id.") }).strict(),
        data: z.object({ id: z.string() }).strict(),
        openWorld: false,
        run: async ({ id }) => ok({ data: { id } }),
      },
    },
    actions: {
      add: {
        title: "Add item",
        description: "Add one demo item exactly once.",
        input: z.object({ name: z.string().describe("New item name.") }).strict(),
        data: z.object({ id: z.string(), name: z.string() }).strict(),
        destructive: false,
        openWorld: false,
        idempotency: "required",
        run: async ({ name }) => ok({ data: { id: "item-1", name } }),
      },
    },
  }),
);

const registryEntry: CapabilityRegistryEntry = {
  appId: "demo",
  appName: "demo",
  appIcon: "ti ti-box",
  appDescription: "demo app",
  endpoint: "http://demo:3000/api/_internal/capabilities/v1",
  manifest: compiled.manifest,
};

let signerKey: CryptoKey | undefined;
const withActiveSigner: typeof withActiveIdentitySigner = async (_purpose, callback) => {
  signerKey ??= (await generateKeyPair("RS256")).privateKey;
  return callback(
    {
      kid: "33333333-3333-4333-8333-333333333333",
      key: signerKey,
      signUntil: new Date(Date.now() + 60_000),
      issuer: "https://cloud.example.test",
    },
    sql,
  );
};

const serviceAccountId = crypto.randomUUID();
let authority: RequestAuthority;

type UpstreamFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

const invoke = async (options: {
  key: string;
  entry?: CapabilityRegistryEntry;
  target?: { type: string; id: string };
  refs?: Record<string, { type: string; id: string }>;
  input?: unknown;
  fetch: UpstreamFetch;
  actionTimeoutMs?: number;
  authority?: RequestAuthority;
}): Promise<{ status: number; body: unknown }> => {
  const response = await dispatchCapability({
    request: new Request("http://cloud.test/capabilities/v1/actions/demo/add", {
      method: "POST",
      headers: { "idempotency-key": options.key },
    }),
    kind: "actions",
    origin: "http",
    appId: "demo",
    capabilityId: "add",
    input: options.input ?? { name: "first" },
    target: options.target,
    refs: options.refs,
    authority: options.authority ?? authority,
    dependencies: {
      getCapability: async () => options.entry ?? registryEntry,
      fetch: options.fetch,
      withActiveSigner,
      ...(options.actionTimeoutMs === undefined ? {} : { actionTimeoutMs: options.actionTimeoutMs }),
    },
  });
  return { status: response.status, body: await response.json() };
};

const succeeds: UpstreamFetch = async () => Response.json({ data: { id: "item-1", name: "first" } }, { status: 200 });
const rejects =
  (status: number, code: string): UpstreamFetch =>
  async () =>
    Response.json({ code, message: "rejected" }, { status });
const claimState = async (keyHash?: string) =>
  await sql<{ state: string; response_status: number | null }[]>`
    SELECT state, response_status FROM capabilities.idempotency_claims
    WHERE app_id = 'demo' AND capability = 'demo.add' ${keyHash ? sql`AND key_hash = ${keyHash}` : sql``}
  `;

/** Signs in with a new personal API key; `null` stands for a key without scopes, `[]` and the others for one from before. */
const signInWithPersonalKey = async (userId: string, scopes: string[] | null) => {
  const account = await serviceAccounts.createUserDelegated({ name: "Personal key", delegatedUserId: userId });
  if (!account.ok) throw new Error(account.error.message);
  const created = await serviceAccountCredentials.createApiToken({ serviceAccountId: account.data.id, name: "Key", scopes });
  if (!created.ok) throw new Error(created.error.message);
  const authenticated = await serviceAccountCredentials.authenticateApiToken(created.data.token);
  if (!authenticated) throw new Error("Personal key did not authenticate");
  const signedIn: RequestAuthority = {
    actor: {
      kind: "service_account",
      serviceAccount: authenticated.serviceAccount,
      delegatedUser: authenticated.delegatedUser,
      scopes: scopes ?? [],
      ...(scopes === null ? { unscoped: true } : {}),
      credentialId: authenticated.credential.id,
      credentialExpiresAt: authenticated.credential.expiresAt,
    },
    accessSubject: { type: "user", userId },
    credentialKind: "api_key",
    scopes: scopes ?? [],
  };
  return { authority: signedIn, credentialId: created.data.credential.id, serviceAccountId: account.data.id };
};

const withPeople = async (count: number, run: (ids: string[]) => Promise<void>) => {
  const ids: string[] = [];
  try {
    for (let index = 0; index < count; index++) {
      const [person] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile)
        VALUES (${`claims-${crypto.randomUUID()}`}, 'local', 'user') RETURNING id`;
      ids.push(person!.id);
    }
    await run(ids);
  } finally {
    for (const id of ids) await sql`DELETE FROM auth.users WHERE id = ${id}::uuid`;
  }
};

const counted = () => {
  const calls = { forwarded: 0 };
  const fetch: UpstreamFetch = async (...args) => {
    calls.forwarded += 1;
    return succeeds(...args);
  };
  return { calls, fetch };
};

suite("platform capability idempotency claims", () => {
  useTestAppRegistry(["demo"]);
  test.each([
    { body: { data: { id: "item-1" } }, jsonType: "object" },
    { body: [1, "two", null], jsonType: "array" },
    { body: "plain text", jsonType: "string" },
    { body: '{"data":1}', jsonType: "string" },
    { body: "42", jsonType: "string" },
    { body: "null", jsonType: "string" },
    { body: "", jsonType: "string" },
    { body: " ", jsonType: "string" },
    { body: 42, jsonType: "number" },
    { body: false, jsonType: "boolean" },
    { body: null, jsonType: "null" },
  ])("stores and replays the original JSON value ($jsonType)", async ({ body, jsonType }) => {
    const scope = { appId: "demo", capability: "demo.add", principal: "anonymous", keyHash: crypto.randomUUID() };
    const hash = capabilityRequestHash({ input: "unchanged" });
    expect(await claimCapabilityIdempotency(scope, hash)).toEqual({ state: "claimed" });
    await completeCapabilityClaim(scope, 200, body);
    const [stored] = await sql<{ json_type: string; response_body: unknown }[]>`
      SELECT jsonb_typeof(response_body) AS json_type, response_body
      FROM capabilities.idempotency_claims
      WHERE app_id = ${scope.appId} AND capability = ${scope.capability}
        AND principal = ${scope.principal} AND key_hash = ${scope.keyHash}
    `;
    expect(stored?.json_type).toBe(jsonType);
    expect(stored?.response_body).toEqual(body);
    expect(await claimCapabilityIdempotency(scope, hash)).toEqual({ state: "replay", status: 200, body });
  });

  test("replays a stored success without forwarding again", async () => {
    const key = `replay-${crypto.randomUUID()}`;
    let forwarded = 0;
    const counting: UpstreamFetch = async (...args) => {
      forwarded += 1;
      return succeeds(...args);
    };
    const first = await invoke({ key, fetch: counting });
    expect(first).toEqual({ status: 200, body: { data: { id: "item-1", name: "first" } } });

    const replay = await invoke({ key, fetch: counting });
    expect(replay).toEqual(first);
    expect(forwarded).toBe(1);

    const executions = await listCapabilityExecutions({ capability: "demo.add" });
    const rows = executions.items.filter((item) => item.idempotencyKey === key);
    expect(rows).toHaveLength(2);
    expect(rows.filter((item) => item.replayed)).toHaveLength(1);
  });

  test("the API keys of one person share a stored success, another person's key does not", () =>
    withPeople(2, async ([mia, jonas]) => {
      const [first, second, stranger] = [
        await signInWithPersonalKey(mia!, ["write"]),
        await signInWithPersonalKey(mia!, ["write"]),
        await signInWithPersonalKey(jonas!, ["write"]),
      ];
      const key = `person-${crypto.randomUUID()}`;
      const { calls, fetch } = counted();
      const answer = await invoke({ key, fetch, authority: first.authority });
      expect(answer.status).toBe(200);
      expect(await invoke({ key, fetch, authority: second.authority })).toEqual(answer);
      expect(calls.forwarded).toBe(1);
      expect((await invoke({ key, fetch, authority: stranger.authority })).status).toBe(200);
      expect(calls.forwarded).toBe(2);
    }));

  test("a weaker key of the same person gets no result that a stronger one stored, and does not repeat the call", () =>
    withPeople(1, async ([mia]) => {
      const signIn = async (scopes: string[] | null) => (await signInWithPersonalKey(mia!, scopes)).authority;
      const full = [await signIn(null), await signIn(["admin"])];
      const [write, read, nothing] = [await signIn(["write"]), await signIn(["read"]), await signIn([])];
      const { calls, fetch } = counted();

      const key = `stronger-${crypto.randomUUID()}`;
      const answer = await invoke({ key, fetch, authority: full[0] });
      expect(answer.status).toBe(200);
      const withheld = await invoke({ key, fetch, authority: write });
      expect(withheld).toMatchObject({ status: 409, body: { code: "IDEMPOTENCY_UNCERTAIN" } });
      expect(JSON.stringify(withheld.body)).not.toContain("item-1");
      for (const authority of [read, nothing])
        expect(await invoke({ key, fetch, authority })).toMatchObject({ status: 403, body: { code: "FORBIDDEN" } });
      for (const authority of full) expect(await invoke({ key, fetch, authority })).toEqual(answer);
      expect(calls.forwarded).toBe(1);

      const weaker = `weaker-${crypto.randomUUID()}`;
      const stored = await invoke({ key: weaker, fetch, authority: write });
      expect(stored.status).toBe(200);
      for (const authority of [write, ...full]) expect(await invoke({ key: weaker, fetch, authority })).toEqual(stored);
      expect(calls.forwarded).toBe(2);
    }));

  test("a repeated request still finds its result after the oldest key of the person has ended, and after its account is gone", () =>
    withPeople(1, async ([mia]) => {
      const [oldest, other] = [await signInWithPersonalKey(mia!, null), await signInWithPersonalKey(mia!, null)];
      const key = `ended-${crypto.randomUUID()}`;
      const { calls, fetch } = counted();
      const answer = await invoke({ key, fetch, authority: other.authority });
      expect(answer.status).toBe(200);
      const ended = await serviceAccountCredentials.revoke({
        credentialId: oldest.credentialId,
        system: { service: "claims-test", reason: "ended" },
      });
      expect(ended.ok).toBe(true);
      // The account stays without a key, and only the person deletes it.
      expect((await serviceAccounts.delete({ id: oldest.serviceAccountId })).ok).toBe(false);
      expect(await serviceAccounts.get({ id: oldest.serviceAccountId })).toMatchObject({ status: "active" });
      expect(await invoke({ key, fetch, authority: other.authority })).toEqual(answer);
      expect(calls.forwarded).toBe(1);

      const user = await accounts.users.get({ id: mia! });
      if (!user) throw new Error("Missing fixture account");
      const byOldest = await signInWithPersonalKey(mia!, null);
      const repeated = `deleted-${crypto.randomUUID()}`;
      const before = await invoke({ key: repeated, fetch, authority: byOldest.authority });
      // A claim from before the keys of a person shared theirs has the name of the account.
      await sql`UPDATE capabilities.idempotency_claims SET principal = ${`service_account:${byOldest.serviceAccountId}`}
        WHERE app_id = 'demo' AND key_hash = ${capabilityIdempotencyKeyHash(repeated)}`;
      for (const { serviceAccountId: id } of [oldest, byOldest]) expect((await personServiceAccounts.remove({ user }, id)).ok).toBe(true);
      for (const again of [other, await signInWithPersonalKey(mia!, null)]) {
        expect(await invoke({ key, fetch, authority: again.authority })).toEqual(answer);
        expect(await invoke({ key: repeated, fetch, authority: again.authority })).toEqual(before);
      }
      expect(calls.forwarded).toBe(2);
    }));

  test("rejects the same key with different input", async () => {
    const key = `conflict-${crypto.randomUUID()}`;
    await invoke({ key, fetch: succeeds });
    const conflict = await invoke({ key, input: { name: "second" }, fetch: succeeds });
    expect(conflict.status).toBe(409);
    expect(conflict.body).toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
  });

  test("a key starts a new call once its 24-hour claim window has passed", async () => {
    const key = `window-${crypto.randomUUID()}`;
    expect((await invoke({ key, fetch: succeeds })).status).toBe(200);
    // Before the retention sweep removes it, an aged claim no longer holds the key.
    await sql`UPDATE capabilities.idempotency_claims SET created_at=now()-interval '25 hours'
      WHERE app_id='demo' AND capability='demo.add' AND key_hash=${capabilityIdempotencyKeyHash(key)}`;
    let forwarded = 0;
    const next = await invoke({
      key,
      input: { name: "second" },
      fetch: async (...args) => {
        forwarded += 1;
        return succeeds(...args);
      },
    });
    // A new call reaches the app instead of a conflict or a replay of yesterday's result.
    expect(next.status).toBe(200);
    expect(forwarded).toBe(1);
  });
  test("personal Codes of one owner share the documented Action key scope", async () => {
    const owner = crypto.randomUUID();
    const user: User = {
      id: owner,
      uid: `claims-${owner}`,
      roles: ["user"],
      provider: "local",
      profile: "user",
      givenname: "Code",
      sn: "Owner",
      displayName: "Code Owner",
      mail: null,
      avatarHash: null,
      ipa: null,
      accountExpires: null,
      lastLoginLocal: null,
      memberofGroup: [],
      memberofGroupIds: [],
      manages: [],
      managesGroupIds: [],
    };
    const codeCaller = (workloadId: string): RequestAuthority => ({
      actor: {
        kind: "user",
        user,
        delegation: {
          kind: "invocation",
          credentialKind: "mandate",
          callingAppId: "core",
          invocationId: crypto.randomUUID(),
          workloadType: "code.version",
          workloadId,
          workloadRun: crypto.randomUUID(),
        },
      },
      accessSubject: { type: "user", userId: owner },
      credentialKind: "session",
      scopes: [],
    });
    await sql`INSERT INTO auth.users(id,uid,provider,profile) VALUES(${owner}::uuid,${user.uid},'local','user')`;
    const key = `owner-scope-${crypto.randomUUID()}`;
    const first = await invoke({ key, fetch: succeeds, authority: codeCaller(crypto.randomUUID()) });
    expect(first.status).toBe(200);
    // A second Code of the same person reuses the person's key space: a different body conflicts.
    const other = await invoke({ key, input: { name: "second" }, fetch: succeeds, authority: codeCaller(crypto.randomUUID()) });
    expect(other).toMatchObject({ status: 409, body: { code: "IDEMPOTENCY_CONFLICT" } });
    await sql`DELETE FROM auth.users WHERE id=${owner}::uuid`;
  });
  test("the same key cannot replay an effect at another target or additional ref", async () => {
    const entry = {
      ...registryEntry,
      manifest: {
        ...compiled.manifest,
        actions: compiled.manifest.actions.map((action) => ({ ...action, target: "item", refs: { destination: "item" } })),
      },
    };
    const key = `target-conflict-${crypto.randomUUID()}`;
    let forwarded = 0;
    const fetch: UpstreamFetch = async (...args) => {
      forwarded++;
      return succeeds(...args);
    };
    const first = { entry, key, target: { type: "demo.item", id: "one" }, refs: { destination: { type: "demo.item", id: "two" } }, fetch };
    expect((await invoke(first)).status).toBe(200);
    expect((await invoke(first)).status).toBe(200);
    for (const changed of [
      { ...first, target: { type: "demo.item", id: "other" } },
      { ...first, refs: { destination: { type: "demo.item", id: "other" } } },
    ])
      expect(await invoke(changed)).toMatchObject({ status: 409, body: { code: "IDEMPOTENCY_CONFLICT" } });
    expect(forwarded).toBe(1);
  });

  test("hashes input independently of key order", async () => {
    expect(capabilityRequestHash({ a: 1, b: [{ x: 1, y: 2 }] })).toBe(capabilityRequestHash({ b: [{ y: 2, x: 1 }], a: 1 }));
    expect(capabilityRequestHash({ a: 1 })).not.toBe(capabilityRequestHash({ a: 2 }));
  });

  test("rejects a concurrent attempt while the first is still in flight", async () => {
    const key = `inflight-${crypto.randomUUID()}`;
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const forwarded = Promise.withResolvers<void>();
    const slow: UpstreamFetch = async (...args) => {
      forwarded.resolve();
      await held;
      return succeeds(...args);
    };
    const first = invoke({ key, fetch: slow });
    // The claim is written before the request is forwarded, so a second call
    // observing `in_flight` proves the ordering.
    await forwarded.promise;
    const concurrent = await invoke({ key, fetch: succeeds });
    expect(concurrent.status).toBe(409);
    expect(concurrent.body).toMatchObject({ code: "IDEMPOTENCY_IN_PROGRESS" });
    release?.();
    expect((await first).status).toBe(200);
  });

  test("freezes the claim as uncertain when the request times out", async () => {
    const key = `timeout-${crypto.randomUUID()}`;
    // Like a real fetch, rejects immediately when the signal is already
    // aborted; only listening for a future "abort" event would hang forever
    // if the deadline fired before the upstream call was reached.
    const stalls: UpstreamFetch = async (_input, init) => {
      const signal = init?.signal;
      if (!signal) throw new Error("upstream fetch requires the dispatch signal");
      signal.throwIfAborted();
      await new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
      throw new Error("unreachable");
    };
    // The deadline starts before the invocation is signed and the claim is
    // written; both must finish first, or the claim is never recorded. That
    // phase takes 2-7 ms idle and up to ~70 ms on a saturated machine.
    const timedOut = await invoke({ key, fetch: stalls, actionTimeoutMs: 1_000 });
    expect(timedOut.status).toBe(504);

    const retry = await invoke({ key, fetch: succeeds });
    expect(retry.status).toBe(409);
    expect(retry.body).toMatchObject({ code: "IDEMPOTENCY_UNCERTAIN" });
  });

  test("releases the claim when the app proves nothing happened", async () => {
    const key = `rejected-${crypto.randomUUID()}`;
    const denied = await invoke({ key, fetch: rejects(409, "SCHEMA_MISMATCH") });
    expect(denied.status).toBe(409);
    expect(denied.body).toMatchObject({ code: "SCHEMA_MISMATCH" });

    let forwarded = 0;
    const corrected = await invoke({
      key,
      fetch: async (...args) => {
        forwarded += 1;
        return succeeds(...args);
      },
    });
    expect(corrected.status).toBe(200);
    expect(forwarded).toBe(1);
  });

  test("keeps the claim when the app fails with a 5xx", async () => {
    const key = `server-error-${crypto.randomUUID()}`;
    const failed = await invoke({ key, fetch: rejects(500, "INTERNAL") });
    expect(failed.status).toBe(500);
    const retry = await invoke({ key, fetch: succeeds });
    expect(retry.body).toMatchObject({ code: "IDEMPOTENCY_UNCERTAIN" });
  });

  test("prunes claims past the retention window", async () => {
    const key = `prune-${crypto.randomUUID()}`;
    await invoke({ key, fetch: succeeds });
    await sql`UPDATE capabilities.idempotency_claims SET created_at = now() - interval '48 hours'`;
    const removed = await pruneCapabilityIdempotencyClaims(new Date(Date.now() - CAPABILITY_CLAIM_RETENTION_HOURS * 3_600_000));
    expect(removed).toBeGreaterThan(0);
    expect(await claimState()).toHaveLength(0);
  });
});
