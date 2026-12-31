import { afterAll, beforeAll, describe, expect } from "bun:test";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { sql } from "@k2b/cloud";
import type { AuthContext } from "@k2b/cloud/server";
import { serviceAccountCredentials, serviceAccounts } from "@k2b/cloud/services";
import { accounts } from "@k2b/cloud/services/accounts";
import { useRegisteredTestApp } from "@k2b/cloud/services/identity/application.test-fixture";
import { decryptSecret, encryptSecret } from "@k2b/cloud/services/secrets";
import { session } from "@k2b/cloud/services/session";
import { createTestSession } from "@k2b/cloud/services/session/session.test-fixture";
import { invalidateSettingsCache, writeKey } from "@k2b/cloud/services/settings/store";
import { Hono } from "hono";
import { z } from "zod";
import { capabilityHttp } from "../../../../../../scripts/fixtures/capability-http";
import { asCore } from "../../../../../../scripts/fixtures/platform";
import { requireInfraUrl, testFor, testInfra, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";
import "../../../../../../scripts/fixtures/authorization-preload";
import gridsApi from "../api";
import { gridsCapabilities } from "../capabilities";
import { applySchema } from "../engine/schema-change";
import { grantBaseAccess, revokeBaseAccess } from "./access";
import { testIdentity } from "./access.test-fixture";
import { createBase, deleteBase, openEngine } from "./bases";
import { clearTestObjects, configureTestObjects } from "./file-objects.test-fixture";
import { runTransfer } from "./transfer-jobs";

// A person begins an upload with one sign-in and goes on with another, as they really do it: every request goes through
// the public routes of Core with a real session or API key.

const uploadTest = testFor("s3", "database", "valkey", "rsql", "nats");
type SignIn = Record<string, string>;
const Prepared = z.object({
  data: z.object({ uploadId: z.uuid(), file: z.null() }),
  stream: z.looseObject({ id: z.string(), expiresAt: z.string() }),
});
const Stored = z.object({ data: z.object({ uploadId: z.uuid(), file: z.object({ ref: z.string(), size: z.number() }) }) });
const must = <T>(result: { ok: true; data: T } | { ok: false; error: { message: string } }): T => {
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
};

describe("A Grids upload and the sign-ins of a person", () => {
  useRegisteredTestApp("grids");
  const tag = crypto.randomUUID().slice(0, 8);
  const bases: string[] = [];
  let database: Awaited<ReturnType<typeof useMigratedDatabase>> | undefined;
  let http: ReturnType<typeof capabilityHttp>;
  let anna: Awaited<ReturnType<typeof person>>;
  let ben: Awaited<ReturnType<typeof person>>;
  // the query check's program lies in the package's assets, whatever directory the runner starts in
  const previousAppDir = process.env.APP_DIR;

  /** A person with a browser session, a personal API key, its replacement on demand and an account with rights of its own. */
  const person = async (name: string) => {
    const [row] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name, given_name, sn, last_login_local)
      VALUES (${`uploads-${name.toLowerCase()}-${tag}`}, 'local', 'user', ${`${name} ${tag}`}, ${name}, 'Test', now()) RETURNING id`;
    const { id } = row!;
    const token = await createTestSession(id);
    const user = (await accounts.users.get({ id }))!;
    const browserSignIn = { userId: id, sid: (await session.authenticate(token))!.data.sid };
    const newKey = async (serviceAccountId?: string, scopes: string[] | null = null) =>
      must(
        serviceAccountId
          ? await serviceAccountCredentials.createApiToken({ serviceAccountId, name: "Limited", scopes })
          : await serviceAccountCredentials.createUserApiToken({ user, browserSignIn, name: "Script" }),
      );
    const bearer = (key: { token: string }): SignIn => ({ authorization: `Bearer ${key.token}` });
    const alone = must(await serviceAccounts.createOwnOfPerson({ name: "Alone", userId: id }));
    const shared = must(await serviceAccounts.createUserDelegated({ name: "Limited", delegatedUserId: id }));
    return {
      identity: testIdentity({ actor: { kind: "user", user }, accessSubject: { type: "user", userId: id } }),
      id,
      aloneId: alone.id,
      browser: { cookie: `session_token=${token}` } as SignIn,
      key: bearer(await newKey()),
      reads: bearer(await newKey(shared.id, ["read"])),
      writes: bearer(await newKey(shared.id, ["read", "write"])),
      manages: bearer(await newKey(shared.id, ["admin"])),
      alone: bearer(await newKey(alone.id)),
      /** A key, and what replaces it. The first one stops to work. */
      replaced: async () => {
        const first = await newKey();
        return {
          first: bearer(first),
          replace: async () =>
            bearer(
              must(
                await serviceAccountCredentials.replaceApiKey({
                  credentialId: first.credential.id,
                  owner: { type: "person", user, browserSignIn },
                }),
              ),
            ),
        };
      },
    };
  };

  beforeAll(async () => {
    if (!testInfra.database || !testInfra.rsql || !testInfra.nats || !testInfra.valkey || !testInfra.s3) return;
    process.env.APP_DIR = resolve(import.meta.dir, "../..");
    database = await useMigratedDatabase("grids_upload_sign_ins");
    [anna, ben] = await asCore(async () => [await person("Anna"), await person("Ben")] as const);
    await configureTestObjects();
    const url = new URL(requireInfraUrl("rsql"));
    await writeKey("rsql.url", url.toString().replace(/\/+$/, ""));
    await writeKey("rsql.api_token", process.env.RSQL_API_TOKEN ?? "cloud-code-test-token");
    await writeKey("rsql.allowed_targets", [url.hostname]);
    // Every test asks as the same two people, faster than one person may.
    await writeKey("security.rate_limit_per_second", 1000);
    await invalidateSettingsCache(["rsql.url", "rsql.api_token", "rsql.allowed_targets", "security.rate_limit_per_second"]);
    http = capabilityHttp("grids", gridsCapabilities);
  }, 120_000);
  afterAll(async () => {
    if (!database) return;
    for (const id of bases) await deleteBase(id, anna.identity).catch(() => undefined);
    await clearTestObjects(bases);
    if (previousAppDir === undefined) delete process.env.APP_DIR;
    else process.env.APP_DIR = previousAppDir;
    await database.drop();
  }, 120_000);

  /** A base of Anna's with a file field, in which Ben and the account with rights of its own may write. */
  const newBase = async () => {
    const { id } = must(await createBase({ name: "Workshop" }, anna.identity));
    bases.push(id);
    await applySchema(
      must(await openEngine(id)),
      { id: `account:${anna.id}` },
      { version: 2, tables: [{ name: "entry", label: "Entries", fields: [{ name: "scan", type: "file" }], rules: {} }] },
      { expectVersion: 1, backupName: "uploads" },
    );
    for (const principal of [
      { type: "user" as const, userId: ben.id },
      { type: "service_account" as const, serviceAccountId: anna.aloneId },
    ])
      must(await grantBaseAccess({ baseId: id, principal, permission: "write", caller: anna.identity }));
    return id;
  };
  const answerOf = async (response: Response) => {
    const text = await response.text();
    return { status: response.status, body: (text ? JSON.parse(text) : null) as unknown };
  };
  const act = async (by: SignIn, action: string, baseId: string, key: string, input: unknown) =>
    answerOf(
      await http.request(`/api/capabilities/v1/actions/grids/${action}`, {
        method: "POST",
        headers: { ...by, "content-type": "application/json", "idempotency-key": key },
        body: JSON.stringify({ target: { type: "grids.base", id: baseId }, input }),
      }),
    );
  const ask = (by: SignIn, baseId: string, key: string) =>
    act(by, "file.upload", baseId, key, {
      table: "entry",
      field: "scan",
      file: { name: "scan.pdf", mediaType: "application/pdf", size: 3 },
    });
  const prepare = async (by: SignIn, baseId: string, key: string) => {
    const { status, body } = await ask(by, baseId, key);
    expect({ status, body }).toMatchObject({ status: 200 });
    return Prepared.parse(body);
  };
  const transfer = async (by: SignIn, verb: "write" | "status" | "abort", reference: string, bytes = [1, 2, 3]) =>
    answerOf(
      await http.request(`/api/capabilities/v1/streams/${verb}`, {
        method: "POST",
        headers: { ...by, "x-cloud-stream-id": reference },
        ...(verb === "write" ? { body: new Uint8Array(bytes) } : {}),
      }),
    );
  const refused = { status: 403, body: { code: "STREAM_DENIED" } };
  const api = new Hono<AuthContext>().route("/api/grids", gridsApi);
  /** A request to the API of Grids. */
  const call = async (by: SignIn, method: string, path: string, body?: object) =>
    answerOf(
      await api.request(`https://cloud.example.test/api/grids${path}`, {
        method,
        headers: {
          ...by,
          origin: "https://cloud.example.test",
          ...(body instanceof Uint8Array ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: body instanceof Uint8Array ? new Blob([new Uint8Array(body)]) : JSON.stringify(body) }),
      }),
    );
  const Row = z.looseObject({ id: z.string() });
  /** The files that the base knows. Bytes of a write that lost the race are not one of them, and the file sweep removes them. */
  const uploadsOf = async (baseId: string) => (await sql`SELECT id FROM grids.file_uploads WHERE base_id = ${baseId}::uuid`).length;
  const filesOf = async (baseId: string) => (await must(await openEngine(baseId)).store.query("SELECT sha256 FROM grids_files")).length;

  for (const [name, signIns] of [
    ["from an API key to the browser", async () => ({ begins: anna.key, goesOn: async () => anna.browser })],
    ["from the browser to an API key", async () => ({ begins: anna.browser, goesOn: async () => anna.key })],
    ["from a limited API key to the browser", async () => ({ begins: anna.writes, goesOn: async () => anna.browser })],
    [
      "from an API key to the one that replaces it",
      async () => {
        const { first, replace } = await anna.replaced();
        return { begins: first, goesOn: replace, ended: true as const };
      },
    ],
  ] as const)
    uploadTest(
      `an upload goes on ${name} when the request is sent again`,
      async () => {
        const base = await newBase();
        const key = crypto.randomUUID();
        const signedIn = await signIns();
        const { begins, goesOn } = signedIn;
        const ended = "ended" in signedIn;
        const begun = await prepare(begins, base, key);
        // The same sign-in gets the same answer.
        expect(await prepare(begins, base, key)).toEqual(begun);

        const other = await goesOn();
        for (const verb of ["write", "status", "abort"] as const)
          expect(await transfer(other, verb, begun.stream.id)).toMatchObject(refused);

        const again = await prepare(other, base, key);
        expect(again).toEqual({ ...begun, stream: { ...begun.stream, id: again.stream.id } });
        expect(again.stream.id).not.toBe(begun.stream.id);
        for (const by of [ben.browser, ben.key, anna.alone, anna.reads])
          for (const reference of [begun.stream.id, again.stream.id]) expect(await transfer(by, "write", reference)).toMatchObject(refused);

        // The first reference counts as before in the first sign-in, if that still exists, and in no other one.
        expect(await transfer(other, "status", begun.stream.id)).toMatchObject(refused);
        expect(await transfer(begins, "status", again.stream.id)).toMatchObject(ended ? { status: 401 } : refused);
        expect(await transfer(begins, "status", begun.stream.id)).toMatchObject(
          ended ? { status: 401 } : { status: 200, body: { state: "open" } },
        );

        const written = await transfer(other, "write", again.stream.id);
        expect(written).toMatchObject({ status: 200, body: { data: { uploadId: begun.data.uploadId } } });
        const { file } = Stored.parse(written.body).data;
        expect(await transfer(other, "status", again.stream.id)).toMatchObject({ status: 200, body: { state: "completed" } });
        // The request once more after the upload is done, and a write with its reference, make nothing a second time.
        const done = await prepare(other, base, key);
        expect(done.data.uploadId).toBe(begun.data.uploadId);
        expect(await transfer(other, "write", done.stream.id, [4, 5, 6])).toEqual(written);
        expect([await uploadsOf(base), await filesOf(base)]).toEqual([1, 1]);
        expect(await act(other, "record.create", base, crypto.randomUUID(), { table: "entry", values: { scan: file.ref } })).toMatchObject({
          status: 200,
        });
      },
      60_000,
    );

  uploadTest(
    "a file that one sign-in uploaded goes into a record with the other one",
    async () => {
      const base = await newBase();
      for (const [uploads, saves] of [
        [anna.key, anna.browser],
        [anna.browser, anna.key],
      ] as const) {
        const { stream } = await prepare(uploads, base, crypto.randomUUID());
        const { file } = Stored.parse((await transfer(uploads, "write", stream.id)).body).data;
        const save = (by: SignIn) => act(by, "record.create", base, crypto.randomUUID(), { table: "entry", values: { scan: file.ref } });
        for (const by of [ben.browser, anna.alone]) expect(await save(by)).toMatchObject({ status: 403, body: { code: "FILE_UNCLAIMED" } });
        expect((await save(saves)).status).toBe(200);
      }
    },
    60_000,
  );

  uploadTest(
    "two keys upload the same bytes for two records: both are saved, whoever saves first, and a third record gets nothing",
    async () => {
      const { first: other } = await anna.replaced();
      for (const second of [anna.key, other]) {
        const base = await newBase();
        const upload = async (by: SignIn) => {
          const { stream } = await prepare(by, base, crypto.randomUUID());
          return Stored.parse((await transfer(by, "write", stream.id)).body).data.file.ref;
        };
        const scan = await upload(anna.key);
        expect(await upload(other)).toBe(scan);
        const records = `/bases/${base}/tables/entry/records`;
        const { body } = await call(anna.browser, "POST", records, { values: {} });
        const { record } = z.looseObject({ record: z.looseObject({ id: z.number(), revision: z.number() }) }).parse(body);
        // The browser changes a record, and one of the keys creates the other one.
        const change = { revision: record.revision, values: { scan } };
        expect((await call(anna.browser, "PATCH", `${records}/${record.id}`, change)).status).toBe(200);
        expect((await call(second, "POST", records, { values: { scan } })).status).toBe(200);
        for (const by of [anna.browser, anna.key, other])
          expect(await call(by, "POST", records, { values: { scan } })).toMatchObject({ status: 403, body: { code: "FILE_UNCLAIMED" } });
      }
    },
    60_000,
  );

  uploadTest(
    "nobody but the person gets their upload with the same key, and a sign-in that allows less gets no reference",
    async () => {
      const base = await newBase();
      const key = crypto.randomUUID();
      const begun = await prepare(anna.browser, base, key);
      const scale = must(
        await serviceAccounts.createResourceBound({ name: "Scale", appId: "grids", resourceType: "base", resourceId: base }),
      );
      const principal = { type: "service_account" as const, serviceAccountId: scale.id };
      must(await grantBaseAccess({ baseId: base, principal, permission: "write", caller: anna.identity }));
      const { token } = must(await serviceAccountCredentials.createApiToken({ serviceAccountId: scale.id, name: "Scale", scopes: null }));
      for (const by of [ben.browser, ben.key, anna.alone, { authorization: `Bearer ${token}` }]) {
        const theirs = await prepare(by, base, key);
        expect(theirs.data.uploadId).not.toBe(begun.data.uploadId);
        expect(await transfer(by, "write", begun.stream.id)).toMatchObject(refused);
        expect(await transfer(anna.browser, "write", theirs.stream.id)).toMatchObject(refused);
      }
      const reads = await ask(anna.reads, base, key);
      expect(reads.status).toBe(403);
      expect(reads.body).not.toHaveProperty("stream");
      const writes = await ask(anna.writes, base, key);
      expect(writes).toMatchObject({ status: 409, body: { code: "IDEMPOTENCY_UNCERTAIN" } });
      expect(writes.body).not.toHaveProperty("stream");
      // A different request with the same key is still refused.
      expect(
        await act(anna.key, "file.upload", base, key, {
          table: "entry",
          field: "scan",
          file: { name: "other.pdf", mediaType: "application/pdf", size: 3 },
        }),
      ).toMatchObject({
        status: 409,
        body: { code: "IDEMPOTENCY_CONFLICT" },
      });
    },
    60_000,
  );

  uploadTest(
    "a person without access to the base any more cannot use a new reference",
    async () => {
      const base = await newBase();
      const key = crypto.randomUUID();
      await prepare(ben.key, base, key);
      const { stream } = await prepare(ben.browser, base, key);
      await sql`DELETE FROM grids.base_access WHERE base_id = ${base}::uuid
        AND access_id IN (SELECT id FROM auth.access WHERE user_id = ${ben.id}::uuid)`;
      expect((await transfer(ben.browser, "write", stream.id)).status).toBe(404);
      expect(await filesOf(base)).toBe(0);
    },
    60_000,
  );

  uploadTest(
    "an upload that expired stays expired in every sign-in",
    async () => {
      const base = await newBase();
      const key = crypto.randomUUID();
      const { stream } = await prepare(anna.key, base, key);
      const grant = z.looseObject({ stream: z.looseObject({}) }).parse(await decryptSecret(stream.id));
      const past = "2026-01-01T00:00:00.000Z";
      const expired = { ...stream, expiresAt: past, id: await encryptSecret({ ...grant, stream: { ...grant.stream, expiresAt: past } }) };
      const stored = await sql`UPDATE capabilities.idempotency_claims
        SET response_body = jsonb_set(response_body, '{stream}', ${JSON.stringify(expired)}::text::jsonb)
        WHERE response_body #>> '{stream,id}' = ${stream.id} RETURNING 1`;
      expect(stored).toHaveLength(1);
      for (const by of [anna.browser, anna.key, anna.browser, anna.key]) {
        expect((await prepare(by, base, key)).stream).toEqual(expired);
        expect(await transfer(by, "write", expired.id)).toMatchObject({ status: 410, body: { code: "STREAM_EXPIRED" } });
      }
    },
    60_000,
  );

  for (const [name, bytes] of [
    ["the same bytes", [1, 2, 3]],
    ["different bytes", [4, 5, 6]],
  ] as const)
    uploadTest(
      `two sign-ins that write ${name} at the same moment get one whole file`,
      async () => {
        const base = await newBase();
        const key = crypto.randomUUID();
        const begun = await prepare(anna.key, base, key);
        const again = await prepare(anna.browser, base, key);
        const both = await Promise.all([
          transfer(anna.key, "write", begun.stream.id, [1, 2, 3]),
          transfer(anna.browser, "write", again.stream.id, [...bytes]),
        ]);
        expect(both.map(({ status }) => status)).toEqual([200, 200]);
        const [first, second] = both.map(({ body }) => Stored.parse(body).data);
        expect(first).toEqual(second!);
        const refs = [[1, 2, 3], bytes].map((sent) => `file:${createHash("sha256").update(new Uint8Array(sent)).digest("hex")}:scan.pdf`);
        expect(refs).toContain(first!.file.ref);
        expect(await uploadsOf(base)).toBe(1);
        if (name === "the same bytes") expect(await filesOf(base)).toBe(1);
      },
      60_000,
    );

  uploadTest(
    "an import, a saved query and a hold go on in the other sign-in through the API of Grids",
    async () => {
      const base = await newBase();
      for (const [begins, goesOn] of [
        [anna.key, anna.browser],
        [anna.browser, anna.key],
      ] as const) {
        const imported = { kind: "import", key: crypto.randomUUID(), name: "Import", fileName: "base.sqlite", bytes: 512 };
        const { id } = Row.parse((await call(begins, "POST", "/transfers", imported)).body);
        expect(await call(goesOn, "POST", "/transfers", imported)).toMatchObject({ status: 200, body: { id } });
        for (const by of [ben.key, anna.alone]) expect((await call(by, "GET", `/transfers/${id}`)).status).toBe(404);
        expect((await call(goesOn, "PUT", `/transfers/${id}/chunks/0`, new Uint8Array(512))).status).toBe(200);
        expect((await call(goesOn, "POST", `/transfers/${id}/cancel`)).status).toBe(200);

        const query = Row.parse((await call(begins, "POST", `/bases/${base}/sql/saved`, { name: "Mine", sql: "SELECT 1" })).body);
        expect((await call(ben.key, "DELETE", `/bases/${base}/sql/saved/${query.id}`)).status).toBe(404);
        expect((await call(goesOn, "DELETE", `/bases/${base}/sql/saved/${query.id}`)).status).toBe(200);

        const hold = { id: crypto.randomUUID(), scope: { type: "base" }, reason: "Fictional review" };
        const release = { reason: "Review complete" };
        for (const by of [begins, goesOn]) expect((await call(by, "POST", `/bases/${base}/retention/holds`, hold)).status).toBe(200);
        for (const by of [begins, goesOn])
          expect((await call(by, "DELETE", `/bases/${base}/retention/holds/${hold.id}`, release)).status).toBe(200);
      }
    },
    60_000,
  );

  /** The account of another base, with a key for each of the limits. */
  const outsider = async (...limits: (string[] | null)[]) => {
    const account = must(
      await serviceAccounts.createResourceBound({ name: "Scale", appId: "grids", resourceType: "base", resourceId: await newBase() }),
    );
    const signIns: SignIn[] = [];
    for (const scopes of limits) {
      const { token } = must(await serviceAccountCredentials.createApiToken({ serviceAccountId: account.id, name: "Scale", scopes }));
      signIns.push({ authorization: `Bearer ${token}` });
    }
    const readsIn = async (baseId: string) => {
      const principal = { type: "service_account" as const, serviceAccountId: account.id };
      return must(await grantBaseAccess({ baseId, principal, permission: "read", caller: anna.identity }));
    };
    return { signIns, readsIn };
  };
  /** An {@link outsider} with Read at `base`. */
  const visitor = async (base: string, ...limits: (string[] | null)[]) => {
    const { signIns, readsIn } = await outsider(...limits);
    await readsIn(base);
    return signIns;
  };

  uploadTest(
    "with Read at a base, a sign-in that only reads sees and downloads an export, and one that may write also starts, retries and cancels it",
    async () => {
      const base = await newBase();
      const [reads, writes] = (await visitor(base, ["read"], ["read", "write"])) as [SignIn, SignIn];
      const [full] = (await visitor(base, null)) as [SignIn];
      const start = (by: SignIn) => call(by, "POST", "/transfers", { kind: "export", key: crypto.randomUUID(), baseId: base });
      expect((await call(reads, "GET", `/bases/${base}`)).status).toBe(200);
      expect(await start(reads)).toMatchObject({ status: 403, body: { code: "FORBIDDEN" } });
      for (const [by, sees] of [
        [writes, reads],
        [full, full],
      ] as const) {
        const started = await start(by);
        expect(started.status).toBe(200);
        const transferPath = `/transfers/${Row.parse(started.body).id}`;
        for (const step of ["cancel", "retry"]) {
          expect((await call(reads, "POST", `${transferPath}/${step}`)).status).toBe(403);
          expect((await call(by, "POST", `${transferPath}/${step}`)).status).toBe(200);
        }
        const { id } = Row.parse(started.body);
        await runTransfer(id, 2, { signal: new AbortController().signal, heartbeat: async () => {} });
        expect(await call(sees, "GET", transferPath)).toMatchObject({ status: 200, body: { id, status: "ready" } });
        expect(JSON.stringify((await call(sees, "GET", "/transfers")).body)).toContain(id);
        const file = await api.request(`https://cloud.example.test/api/grids${transferPath}/download`, { headers: sees });
        expect(file.status).toBe(200);
        expect((await file.arrayBuffer()).byteLength).toBeGreaterThan(0);
      }
    },
    60_000,
  );

  uploadTest(
    "with Read at a base, a sign-in that only reads runs queries and reads holds, and only one that may write saves a query",
    async () => {
      const base = await newBase();
      const closed = await newBase();
      const [reads, writes] = (await visitor(base, ["read"], ["read", "write"])) as [SignIn, SignIn];
      const [full] = (await visitor(base, null)) as [SignIn];
      for (const by of [reads, writes, full]) {
        expect((await call(by, "GET", `/bases/${base}/retention/holds`)).status).toBe(200);
        expect((await call(by, "GET", `/bases/${closed}/retention/holds`)).status).toBe(404);
        expect((await call(by, "POST", `/bases/${base}/sql`, { sql: "SELECT scan FROM entry" })).status).toBe(200);
        expect((await call(by, "GET", `/bases/${base}/sql/saved`)).status).toBe(200);
        const allowed = by === reads ? 403 : 200;
        const saved = await call(by, "POST", `/bases/${base}/sql/saved`, { name: "Mine", sql: "SELECT 1" });
        expect(saved.status).toBe(allowed);
        if (allowed === 403) continue;
        const query = `/bases/${base}/sql/saved/${Row.parse(saved.body).id}`;
        for (const [method, body] of [["PATCH", { name: "Other" }], ["DELETE"]] as const) {
          expect((await call(reads, method, query, body)).status).toBe(403);
          expect((await call(by, method, query, body)).status).toBe(200);
        }
        const hold = { id: crypto.randomUUID(), scope: { type: "base" }, reason: "Fictional review" };
        expect((await call(by, "POST", `/bases/${base}/retention/holds`, hold)).status).toBe(403);
      }
      // What the sign-in may do is asked before the base: only one that may write learns that it does not reach it.
      const release = { reason: "Review complete" };
      for (const [by, answer] of [
        [reads, 403],
        [writes, 404],
      ] as const) {
        expect((await call(by, "DELETE", `/bases/${closed}/retention/holds/${crypto.randomUUID()}`, release)).status).toBe(answer);
        expect((await call(by, "POST", `/bases/${closed}/sql/saved`, { name: "Mine", sql: "SELECT 1" })).status).toBe(answer);
      }
      must(await deleteBase(base, anna.identity));
      const [trashed] = await sql<{ deletion_id: string }[]>`SELECT deletion_id FROM grids.bases WHERE id = ${base}::uuid`;
      const restore = { deletionId: trashed!.deletion_id };
      expect((await call(reads, "POST", `/trash/bases/${base}/restore`, restore)).status).toBe(403);
      expect((await call(writes, "POST", `/trash/bases/${base}/restore`, restore)).status).toBe(404);
    },
    60_000,
  );

  uploadTest(
    "at a base that is only public, a sign-in runs queries and reads holds, and its runs and saved queries need an entry that is not public",
    async () => {
      const base = await newBase();
      must(await grantBaseAccess({ baseId: base, principal: { type: "public" }, permission: "read", caller: anna.identity }));
      const { signIns, readsIn } = await outsider(["read"], ["read", "write"]);
      const [reads, writes] = signIns as [SignIn, SignIn];
      const query = { name: "Mine", sql: "SELECT 42" };
      const asks = async (found: number) => {
        for (const by of [reads, writes]) {
          expect(await call(by, "POST", `/bases/${base}/sql`, { sql: "SELECT 42" })).toMatchObject({ status: 200, body: { rows: [[42]] } });
          for (const list of ["runs", "saved"]) expect((await call(by, "GET", `/bases/${base}/sql/${list}`)).status).toBe(found);
          expect((await call(by, "GET", `/bases/${base}/retention/holds`)).status).toBe(200);
        }
        expect((await call(reads, "POST", `/bases/${base}/sql/saved`, query)).status).toBe(403);
        const saved = await call(writes, "POST", `/bases/${base}/sql/saved`, query);
        expect(saved.status).toBe(found);
        return saved.body;
      };
      await asks(404);
      const entry = await readsIn(base);
      // The runs from before the entry were kept.
      expect(await call(reads, "GET", `/bases/${base}/sql/runs`)).toMatchObject({ status: 200, body: { total: 2 } });
      const { id } = Row.parse(await asks(200));

      // Without the entry the account's own saved query is out of reach again, and a sign-in that only reads is refused first.
      must(await revokeBaseAccess({ baseId: base, accessId: entry.id, caller: anna.identity }));
      await asks(404);
      for (const [method, body] of [["PATCH", { name: "Other" }], ["DELETE"]] as const) {
        expect((await call(reads, method, `/bases/${base}/sql/saved/${id}`, body)).status).toBe(403);
        expect((await call(writes, method, `/bases/${base}/sql/saved/${id}`, body)).status).toBe(404);
      }
      expect(await sql<{ name: string }[]>`SELECT name FROM grids.sql_saved WHERE id = ${id}::uuid`).toEqual([{ name: "Mine" }]);
    },
    60_000,
  );

  uploadTest(
    "a sign-in that only reads reads holds with GET and HEAD, and only one that allows Manage sets and releases them and destroys drafts",
    async () => {
      const base = await newBase();
      const holds = `/bases/${base}/retention/holds`;
      for (const [by, allowed] of [
        [anna.reads, 403],
        [anna.writes, 403],
        [anna.manages, 200],
        [anna.key, 200],
        [anna.browser, 200],
      ] as const) {
        expect((await call(by, "GET", holds)).status).toBe(200);
        expect(await call(by, "HEAD", holds)).toEqual({ status: 200, body: null });
        const holdOf = () => ({ id: crypto.randomUUID(), scope: { type: "base" }, reason: "Fictional review" });
        expect((await call(by, "POST", holds, holdOf())).status).toBe(allowed);
        // Every sign-in tries to release a hold that is there.
        const hold = holdOf();
        expect((await call(anna.browser, "POST", holds, hold)).status).toBe(200);
        expect((await call(by, "DELETE", `${holds}/${hold.id}`, { reason: "Review complete" })).status).toBe(allowed);
        const { body } = await call(anna.browser, "GET", `${holds}?status=active`);
        expect(JSON.stringify(body).includes(hold.id)).toBe(allowed !== 200);
        // The draft is not there, so whoever may destroy it gets an answer with the result for each item.
        const draft = { table: "entry", tableId: crypto.randomUUID(), recordId: "1", revision: 1, deletionId: crypto.randomUUID() };
        expect((await call(by, "POST", `/bases/${base}/retention/destroy`, { generation: 0, items: [draft] })).status).toBe(allowed);
      }
    },
    60_000,
  );
});
