import { afterAll, beforeAll, expect, setSystemTime, spyOn, test } from "bun:test";
import * as registry from "@k2b/cloud";
import { bindProcessSync, connections, sql, unbindProcessSync } from "@k2b/cloud";
import type { CodeRunTokenClaims } from "@k2b/cloud/code/run-token";
import { CodeHttpRequestSchema, type CodeSecretVersionBinding, type User } from "@k2b/cloud/contracts";
import { createAppEventTestHarness, installLiveOutbox } from "@k2b/cloud/events/testing";
import { mandates, requestPublicHttps as publicHttps, purposeSecretCipher, type requestPublicHttps } from "@k2b/cloud/services";
import { migrateApprovals } from "@k2b/cloud/services/approvals";
import { CLOUD_INVOCATION_PROTOCOL_VERSION } from "@k2b/cloud/services/identity";
import { resolvePublicNetworkAddresses } from "@k2b/cloud/services/network-security";
import { createSync, type Sync } from "@k2b/sync";
import { acceptanceProvider } from "../../../../../../scripts/fixtures/code-acceptance-provider";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { connectTestNats, suiteFor, testSyncNamespace, useFreshDatabase } from "../../../../../../scripts/fixtures/test-infra";
import { aiCapabilities } from "../capabilities";
import { migrate as migrateAppApproval } from "../migrate/core/app-approval";
import { migrate as migrateAudit } from "../migrate/core/audit";
import { migrate as migrateAuth } from "../migrate/core/auth";
import { migrate as migrateCode } from "../migrate/core/code";
import { migrate as migratePolicy } from "../migrate/core/code-policy";
import { migrate as migrateScheduling } from "../migrate/core/code-scheduling";
import { migrate as migrateSecrets } from "../migrate/core/code-secrets";
import { migrate as migrateVersions } from "../migrate/core/code-versions";
import { migrate as migrateRailPreferences } from "../migrate/core/rail-preferences";
import { migrate as migrateRailShortcuts } from "../migrate/core/rail-shortcuts";
import { migrate as migrateSettings } from "../migrate/core/settings";
import { type CodeContext, CodeDataError } from "./access";
import * as authoringChecks from "./authoring-check";
import { createCodeBridgeHost } from "./bridge";
import * as origins from "./origins";
import { openCodeOutput } from "./output";
import { offerPageUpload, takePageUpload } from "./page-upload";
import { createCodeResourceContext } from "./permissions";
import { dispatchCodeSecretHttp } from "./secret-http";
import {
  CODE_SECRET_PURPOSE,
  checkCodeSecretBinding,
  codeSecretContext,
  deleteCodeSecret,
  listCodeSecrets,
  reencryptCodeSecretBatch,
  reviewCodeSecretDeletion,
  setCodeSecret,
} from "./secrets";
import { CODE_SETTINGS, codeSettings } from "./settings";
import { codeBundleHash, codeSourceHash, readCodeRun } from "./store";
import { decideCodeVersion, diffCodeVersion, startCodeVersionApprovals, submitCodeVersion } from "./versions";

const fixed = new Date("2030-01-02T12:00:00Z");
const authorId = "11111111-1111-4111-8111-111111111111",
  reviewerId = "22222222-2222-4222-8222-222222222222";
const person = (id: string): User => ({
  id,
  uid: id,
  roles: ["admin"],
  provider: "local",
  profile: "user",
  givenname: "Code",
  sn: "Test",
  displayName: "Code Test",
  mail: null,
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
});
const context = (id = authorId): CodeContext => ({
  authority: {
    actor: { kind: "user", user: person(id) },
    accessSubject: { type: "user", userId: id },
    credentialKind: "session",
    scopes: [],
  },
});
const destination = { origin: "https://api.example:8443", pathPrefix: "/v1", headers: ["authorization"] };

suiteFor(
  "database",
  "nats",
  "valkey",
)("C11 version-bound write-only secrets", () => {
  let database: Awaited<ReturnType<typeof useFreshDatabase>>;
  let connection: Awaited<ReturnType<typeof connectTestNats>>;
  let sync: Sync;
  let settings: ReturnType<typeof spyOn<typeof codeSettings, "get">>;
  let serverCheck: ReturnType<typeof spyOn<typeof authoringChecks, "verifyCodeSubmission">>;
  let ownOrigins: ReturnType<typeof spyOn<typeof origins, "readCodeOwnOrigins">>;
  let app: ReturnType<typeof spyOn<typeof registry, "getApp">>;
  let stopApprovals: (() => void) | undefined;
  let ordinal = 0;
  beforeAll(async () => {
    setSystemTime(fixed);
    database = await useFreshDatabase("code_secrets_c11");
    connection = await connectTestNats();
    sync = createSync({ connection, namespace: testSyncNamespace("code-secrets"), application: "core", defaults: { replicas: 1 } });
    bindProcessSync(sync, connection);
    await sync.ready();
    await migrateAuth();
    await installLiveOutbox(sql);
    await migrateRailPreferences();
    await migrateRailShortcuts();
  });
  beforeAll(async () => {
    await migrateAppApproval();
    await migrateSettings();
    await migrateAudit();
    await migrateCode();
    await migrateScheduling();
    await migratePolicy();
    await migrateApprovals();
    await migrateVersions();
    await migrateSecrets();
    for (const id of [authorId, reviewerId])
      await sql`INSERT INTO auth.users(id,uid,provider,profile,admin) VALUES(${id}::uuid,${id},'local','user',true)`;
    settings = spyOn(codeSettings, "get").mockImplementation(async (key) => CODE_SETTINGS[key].default);
    serverCheck = spyOn(authoringChecks, "verifyCodeSubmission").mockResolvedValue([]);
    ownOrigins = spyOn(origins, "readCodeOwnOrigins").mockResolvedValue(["https://cloud.example"]);
    app = spyOn(registry, "getApp").mockImplementation(async (id) => ({
      id,
      name: id,
      icon: "ti ti-code",
      description: "Fixture",
      baseUrl: "https://cloud.example",
      invocationVersion: CLOUD_INVOCATION_PROTOCOL_VERSION,
      routes: [],
      access: { kind: "signedIn" },
    }));
    createAppEventTestHarness("core", aiCapabilities);
    stopApprovals = startCodeVersionApprovals();
  });
  afterAll(async () => {
    stopApprovals?.();
    serverCheck?.mockRestore();
    settings?.mockRestore();
    ownOrigins?.mockRestore();
    app?.mockRestore();
    unbindProcessSync();
    await sync?.drain();
    await connection?.drain();
    await database?.drop();
    setSystemTime();
  });
  async function fixture(value = "test-only-private-credential") {
    const codeId = `c_c11${String(++ordinal).padStart(4, "0")}`;
    await sql`INSERT INTO code.codes(id,owner_kind,owner_user_id,title,created_by) VALUES(${codeId},'person',${authorId}::uuid,'Fixture',${authorId}::uuid)`;
    const { secret } = await setCodeSecret(
      { codeId, name: "API", binding_revision: null, binding: destination, value },
      createCodeResourceContext(context()),
    );
    expect(JSON.stringify(secret)).not.toContain(value);
    const { configured: _configured, ...binding } = secret;
    return { codeId, secret, binding };
  }
  test("a changed request ID cannot redirect an authorized secret write", async () => {
    const first = await fixture(),
      other = await fixture();
    const request = { codeId: first.codeId, name: "NEW", binding_revision: null, binding: destination, value: "private" };
    const pending = setCodeSecret(request, createCodeResourceContext(context()));
    request.codeId = other.codeId;
    await pending;
    expect(await sql<{ code_id: string }[]>`SELECT code_id FROM code.secrets WHERE name='NEW'`).toEqual([{ code_id: first.codeId }]);
  });
  test("secret entries have a fixed authorization statement budget", async () => {
    const f = await fixture();
    await sql`INSERT INTO auth.access(user_id,permission) VALUES(${reviewerId}::uuid,'write') RETURNING id`.then(async ([grant]) => {
      await sql`INSERT INTO code.shares(code_id,access_id) VALUES(${f.codeId},${grant!.id}::uuid)`;
    });
    const meter = await meterSql();
    try {
      for (const ctx of [context(), context(reviewerId)]) {
        const request = { codeId: f.codeId, name: "API", binding_revision: f.secret.binding_revision };
        for (const [operation, call] of [
          ["list", async () => listCodeSecrets({ codeId: f.codeId, limit: 10 }, createCodeResourceContext(ctx))],
          ["set", async () => setCodeSecret({ ...request, value: "budget-value", binding: destination }, createCodeResourceContext(ctx))],
          ["review", async () => reviewCodeSecretDeletion(request, createCodeResourceContext(ctx))],
          ["check", async () => checkCodeSecretBinding({ codeId: f.codeId, binding: destination }, createCodeResourceContext(ctx))],
          ["delete", async () => deleteCodeSecret(request, createCodeResourceContext(ctx))],
        ] as const) {
          const statements = await meter.during(call);
          expect(statements).toHaveLength({ list: 6, set: 7, review: 6, check: 2, delete: 6 }[operation]);
          expect(statements.filter((statement) => statement.startsWith("SELECT s.position::int"))).toHaveLength(1);
        }
        await setCodeSecret({ ...request, value: "budget-value", binding: destination }, createCodeResourceContext(context()));
      }
    } finally {
      await meter.close();
    }
  });
  async function submit(
    codeId: string,
    binding: CodeSecretVersionBinding,
    baseVersionId: string | null = null,
    internet = [destination.origin],
  ) {
    const sourceFiles = { "code.ts": "export const weekly = () => {};" },
      bundle = "export const weekly = () => {};";
    return submitCodeVersion(
      {
        codeId,
        sourceFiles,
        bundle,
        baseVersionId,
        manifest: {
          version: 1,
          entry: "code.ts",
          entrypoints: [{ kind: "manual", entrypoint: "weekly", cron: null, file: "code.ts", line: 1 }],
          permissions: [],
          ai: false,
          internet,
          policyRows: ["internet"],
          secrets: [binding],
          hashes: { source: codeSourceHash(sourceFiles, "code.ts"), bundle: codeBundleHash(bundle), sdk: "a".repeat(64) },
        },
      },
      createCodeResourceContext(context()),
    );
  }
  async function running(codeId: string, binding: CodeSecretVersionBinding, internet = [destination.origin]) {
    const submission = await submit(codeId, binding, null, internet);
    expect(submission.status).toBe("pending");
    await decideCodeVersion(submission.binding, { outcome: "approved" }, createCodeResourceContext(context(reviewerId)));
    await sql`UPDATE code.codes SET active_version_id=${submission.version.id}::uuid,state='active' WHERE id=${codeId}`;
    const mandate = await mandates.create({
      authority: { kind: "admin", userId: authorId },
      subject: { type: "user", id: authorId },
      ownerAppId: "core",
      workloadType: "code.version",
      workloadId: submission.version.id,
      policy: {
        version: 1,
        apps: ["core"],
        operations: ["runtime.http"],
        actions: "preapproved",
        grants: internet.map((origin) => ({ kind: "http", fixedInput: { origin } })),
      },
    });
    if (!mandate.ok) throw new Error(mandate.error.code);
    const [run] = await sql<
      { id: string }[]
    >`INSERT INTO code.runs(code_id,version_id,trigger,entrypoint,state,started_at,lease_expires_at,generation,payload_bytes,calls_limit)
      VALUES(${codeId},${submission.version.id}::uuid,'manual','weekly','running',clock_timestamp(),clock_timestamp()+interval '10 minutes',1,32768,200) RETURNING id`;
    const seconds = Math.floor(fixed.getTime() / 1000);
    const claims: CodeRunTokenClaims = {
      ver: 1,
      token_use: "code_run",
      iss: "https://cloud.example",
      aud: "cloud-code-bridge",
      iat: seconds,
      nbf: seconds,
      exp: seconds + 300,
      codeId,
      versionId: submission.version.id,
      runId: run!.id,
      generation: 1,
      entrypoint: "weekly",
      mandateId: mandate.data.id,
      mandateRevision: mandate.data.revision,
      bundleHash: submission.binding.bundleHash,
    };
    await openCodeOutput(
      { ...claims, token: "fixture-output-proof", deadlineAt: claims.exp * 1000, leaseExpiresAt: claims.exp * 1000 },
      32768,
    );
    return { claims, submission };
  }
  const request = (url = destination.origin + "/v1/items") =>
    CodeHttpRequestSchema.parse({ url, method: "POST", headers: { authorization: "Bearer [secret:API]" }, body: "{}" });
  const invoke = (claims: CodeRunTokenClaims, send: typeof requestPublicHttps, url?: string) => {
    const req = request(url);
    return createCodeBridgeHost({ checkRate: async () => ({ limited: false }) }).withCall(
      { claims, kind: "internet", call: { capability: "http.fetch", target: null, refs: {}, input: req } },
      (authority) =>
        dispatchCodeSecretHttp(
          { claims, request: req, authority, ownOrigins: ["https://cloud.example"], signal: new AbortController().signal },
          send,
        ),
    );
  };
  const publicCall = (claims: CodeRunTokenClaims, req: ReturnType<typeof CodeHttpRequestSchema.parse>, send: typeof requestPublicHttps) =>
    createCodeBridgeHost({ checkRate: async () => ({ limited: false }) }).withCall(
      { claims, kind: "internet", call: { capability: "http.fetch", target: null, refs: {}, input: req } },
      (authority) =>
        dispatchCodeSecretHttp(
          { claims, request: req, authority, ownOrigins: ["https://cloud.example"], signal: new AbortController().signal },
          send,
        ),
    );
  test("one page file reaches its approved HTTPS request byte for byte and is not replayed on redirect", async () => {
    const { codeId, binding } = await fixture();
    const { claims } = await running(codeId, binding);
    const original = Buffer.alloc(131073, 255);
    original[1] = 0;
    original[65536] = 123;
    const upload = { uploadId: "56565656-5656-4656-8656-565656565656", size: original.length };
    const signal = AbortSignal.timeout(5000);
    const stop = offerPageUpload(claims.runId, upload, new Blob([original]).stream(), signal);
    try {
      await expect(takePageUpload(claims.runId, { ...upload, uploadId: "45454545-4545-4454-8454-454545454545" }, signal)).rejects.toThrow();
      await expect(takePageUpload(claims.runId, { ...upload, size: upload.size - 1 }, signal)).rejects.toThrow();
      const req = CodeHttpRequestSchema.parse({ ...request(), body: undefined, upload });
      const invalid = await publicCall(claims, { ...req, method: "GET" }, async () => {
        throw new Error("unexpected send");
      });
      expect(await invalid.json()).toMatchObject({ ok: false, error: { code: "code_http_invalid_call" } });
      const sent: Uint8Array[] = [];
      const response = await publicCall(claims, req, async (input) => {
        sent.push(input.body!);
        return { status: 307, headers: {}, body: new Uint8Array(), redirectLocation: "/next" };
      });
      expect(sent).toHaveLength(1);
      expect(Buffer.compare(sent[0]!, original)).toBe(0);
      expect(await response.json()).toMatchObject({ ok: false, error: { code: "code_http_upload_redirect" } });
      await expect(takePageUpload(claims.runId, upload, signal)).rejects.toThrow();
    } finally {
      stop();
    }
  });
  test("a short, oversized or cancelled page upload is never returned as a file", async () => {
    const runId = "12121212-1212-4212-8212-121212121212";
    const upload = { uploadId: "56565656-5656-4656-8656-565656565656", size: 4 };
    for (const n of [3, 5]) {
      const signal = AbortSignal.timeout(3000);
      const stop = offerPageUpload(runId, upload, new Blob([new Uint8Array(n)]).stream(), signal);
      try {
        await expect(takePageUpload(runId, upload, signal)).rejects.toThrow();
      } finally {
        stop();
      }
    }
    const controller = new AbortController();
    const cancelled = Promise.withResolvers<void>();
    const stop = offerPageUpload(
      runId,
      upload,
      new ReadableStream({
        cancel() {
          cancelled.resolve();
        },
      }),
      controller.signal,
    );
    try {
      controller.abort();
      await cancelled.promise;
      await expect(takePageUpload(runId, upload, AbortSignal.timeout(3000))).rejects.toThrow();
    } finally {
      stop();
    }
  });
  test("harden secret dispatch admission against the retained redaction byte budget", async () => {
    const { codeId, binding } = await fixture();
    const { claims } = await running(codeId, binding);
    let sent = false;
    const req = request();
    req.headers.authorization = `${"x".repeat(CODE_SETTINGS["core.code.payload_bytes"].default / 4)} [secret:API]`;
    const response = await publicCall(claims, req, async () => {
      sent = true;
      return { status: 204, headers: {}, body: new Uint8Array() };
    });
    expect(await response.json()).toMatchObject({ ok: false, error: { code: "code_http_output_redaction_limit" } });
    expect(sent).toBe(false);
  });
  test("requests without a secret require the exact version origin, including the effective port", async () => {
    const { codeId, binding } = await fixture();
    const { claims } = await running(codeId, binding);
    const sent: string[] = [];
    const send: typeof requestPublicHttps = async (input) => {
      sent.push(input.url);
      return { status: 200, headers: {}, body: new Uint8Array() };
    };
    for (const url of ["https://other.example/v1", "https://api.example/v1", "https://api.example:9443/v1"]) {
      const response = await publicCall(claims, CodeHttpRequestSchema.parse({ url }), send);
      expect(await response.json()).toEqual({ ok: false, error: { code: "code_http_origin_undeclared", origin: new URL(url).origin } });
    }
    expect(sent).toEqual([]);
    expect(
      await (await publicCall(claims, CodeHttpRequestSchema.parse({ url: destination.origin + "/public" }), send)).json(),
    ).toMatchObject({ ok: true });
    expect(sent).toEqual([destination.origin + "/public"]);
  });
  test("every redirect hop must be declared; refused redirect names its origin before any request there", async () => {
    const { codeId, binding } = await fixture();
    const middle = "https://middle.example";
    const { claims } = await running(codeId, binding, [destination.origin, middle]);
    const sent: string[] = [];
    const response = await publicCall(claims, CodeHttpRequestSchema.parse({ url: destination.origin + "/start" }), async (input) => {
      sent.push(input.url);
      return {
        status: 307,
        headers: {},
        body: new Uint8Array(),
        redirectLocation: sent.length === 1 ? middle + "/next" : "https://undeclared.example/final",
      };
    });
    expect(await response.json()).toEqual({
      ok: false,
      error: { code: "code_http_origin_undeclared", origin: "https://undeclared.example" },
    });
    expect(sent).toEqual([destination.origin + "/start", middle + "/next"]);
  });
  test("declared redirects work, but secret bindings still constrain their path and origin", async () => {
    const { codeId, binding } = await fixture();
    const other = "https://other.example";
    const { claims } = await running(codeId, binding, [destination.origin, other]);
    const sent: string[] = [];
    const send: typeof requestPublicHttps = async (input) => {
      sent.push(input.url);
      return sent.length === 1
        ? { status: 302, headers: {}, body: new Uint8Array(), redirectLocation: other + "/final" }
        : { status: 200, headers: {}, body: Buffer.from("ok") };
    };
    expect(
      await (await publicCall(claims, CodeHttpRequestSchema.parse({ url: destination.origin + "/start" }), send)).json(),
    ).toMatchObject({ ok: true });
    expect(sent).toEqual([destination.origin + "/start", other + "/final"]);
    sent.length = 0;
    expect(await (await invoke(claims, send)).json()).toEqual({ ok: false, error: { code: "code_http_secret_forbidden" } });
    expect(sent).toEqual([destination.origin + "/v1/items"]);
  });
  test("noncanonical redirect origins finish as a structured refusal", async () => {
    const { codeId, binding } = await fixture();
    const { claims } = await running(codeId, binding);
    for (const origin of ["https://evil.example.", "https://a*b.example"]) {
      const response = await publicCall(claims, CodeHttpRequestSchema.parse({ url: destination.origin }), async () => ({
        status: 307,
        headers: {},
        body: new Uint8Array(),
        redirectLocation: origin + "/final",
      }));
      expect(await response.json()).toEqual({ ok: false, error: { code: "code_http_origin_forbidden" } });
    }
    const calls = await sql<{ state: string }[]>`SELECT state FROM code.calls WHERE run_id=${claims.runId}::uuid ORDER BY ordinal`;
    expect(calls.map((call) => call.state)).toEqual(["failed", "failed"]);
  });
  test("redirect responses redact credentials used at every hop, including values rotated between requests", async () => {
    const oldValue = "old-hop-credential";
    const newValue = "new-hop-credential";
    const { codeId, secret, binding } = await fixture(oldValue);
    const { claims } = await running(codeId, binding);
    let sent = 0;
    const response = await invoke(claims, async (input) => {
      if (++sent === 1) {
        expect(input.headers.authorization).toBe("Bearer " + oldValue);
        await setCodeSecret(
          { codeId, name: "API", binding_revision: secret.binding_revision, value: newValue },
          createCodeResourceContext(context()),
        );
        return { status: 307, headers: {}, body: new Uint8Array(), redirectLocation: "/v1/next" };
      }
      expect(input.headers.authorization).toBe("Bearer " + newValue);
      return { status: 200, headers: {}, body: Buffer.from(oldValue + " " + newValue) };
    });
    const result = await response.json();
    expect(result.ok).toBe(true);
    expect(Buffer.from(result.data.body, "base64").toString()).toBe("[secret:API] [secret:API]");
    expect(sent).toBe(2);
  });
  test("redirect refusal metadata never echoes an inserted credential in the origin", async () => {
    const value = "MixedCaseCredential";
    const { codeId, binding } = await fixture(value);
    const { claims } = await running(codeId, binding);
    const response = await invoke(claims, async () => ({
      status: 307,
      headers: {},
      body: new Uint8Array(),
      redirectLocation: `https://${value}.example/final`,
    }));
    expect(await response.json()).toEqual({ ok: false, error: { code: "code_http_origin_undeclared" } });
    expect(
      JSON.stringify(
        await readCodeRun({ codeId, runId: claims.runId, cursor: 0, offset: 0, length: 16384 }, createCodeResourceContext(context())),
      ).toLowerCase(),
    ).not.toContain(value.toLowerCase());
  });
  test("declared private/internal addresses and private DNS answers still never reach the transport", async () => {
    const { codeId, binding } = await fixture();
    const urls = ["https://127.0.0.1", "https://[::1]", "https://metadata.google.internal", "https://public.example"];
    const { claims } = await running(codeId, binding, [destination.origin, ...urls]);
    let transported = 0;
    const send: typeof requestPublicHttps = (input) =>
      publicHttps(input, {
        resolve: (host) => resolvePublicNetworkAddresses(host, async () => [{ address: "10.0.0.1", family: 4 }]),
        request: () => {
          transported++;
          throw new Error("unexpected transport");
        },
      });
    for (const url of urls)
      expect(await (await publicCall(claims, CodeHttpRequestSchema.parse({ url }), send)).json()).toEqual({
        ok: false,
        error: { code: "code_http_failed" },
      });
    expect(transported).toBe(0);
  });
  test("redirects recheck live authority before another network effect", async () => {
    const { codeId, binding } = await fixture();
    const { claims } = await running(codeId, binding);
    let sent = 0;
    const response = await publicCall(claims, CodeHttpRequestSchema.parse({ url: destination.origin + "/start" }), async () => {
      sent++;
      await sql`UPDATE code.codes SET state='paused' WHERE id=${codeId}`;
      return { status: 307, headers: {}, body: new Uint8Array(), redirectLocation: "/next" };
    });
    expect(await response.json()).toEqual({ ok: false, error: { code: "code_not_active", status: 409 } });
    expect(sent).toBe(1);
  });
  test("a declared redirect still resolves and refuses private DNS answers on its next hop", async () => {
    const { codeId, binding } = await fixture();
    const next = "https://dns.example";
    const { claims } = await running(codeId, binding, [destination.origin, next]);
    let transported = 0;
    let hops = 0;
    const response = await publicCall(claims, CodeHttpRequestSchema.parse({ url: destination.origin + "/start" }), async (input) => {
      if (++hops === 1) return { status: 307, headers: {}, body: new Uint8Array(), redirectLocation: next + "/final" };
      return publicHttps(input, {
        resolve: (host) => resolvePublicNetworkAddresses(host, async () => [{ address: "10.0.0.1", family: 4 }]),
        request: () => {
          transported++;
          throw new Error("unexpected transport");
        },
      });
    });
    expect(await response.json()).toEqual({ ok: false, error: { code: "code_http_failed" } });
    expect(hops).toBe(2);
    expect(transported).toBe(0);
  });
  test("a redirect loop stops at the Fetch limit of twenty redirects", async () => {
    const { codeId, binding } = await fixture();
    const { claims } = await running(codeId, binding);
    let calls = 0;
    const response = await publicCall(claims, CodeHttpRequestSchema.parse({ url: destination.origin + "/loop" }), async () => {
      calls++;
      return { status: 307, headers: {}, body: new Uint8Array(), redirectLocation: "/loop" };
    });
    expect(await response.json()).toEqual({ ok: false, error: { code: "code_http_redirect_limit" } });
    expect(calls).toBe(21);
  });
  test("metadata, runner response, ordered calls, audit, logs and errors never contain inserted values", async () => {
    const { codeId, binding } = await fixture();
    const { claims } = await running(codeId, binding);
    const value = "test-only-private-credential";
    const messages: unknown[] = [];
    const logs = [spyOn(console, "log"), spyOn(console, "warn"), spyOn(console, "error")];
    for (const log of logs)
      log.mockImplementation((...args) => {
        messages.push(args);
      });
    try {
      const response = await invoke(claims, async (input) => {
        expect(input.headers.authorization).toBe("Bearer " + value);
        return { status: 200, headers: { etag: value }, body: Buffer.from(JSON.stringify({ echo: value })) };
      });
      const text = await response.text();
      expect(text).not.toContain(value);
      expect(Buffer.from(JSON.parse(text).data.body, "base64").toString()).toContain("[secret:API]");
      const failed = await invoke(claims, async () => {
        throw new Error(value);
      });
      expect(await failed.json()).toEqual({ ok: false, error: { code: "code_http_failed" } });
      expect(JSON.stringify(await listCodeSecrets({ codeId }, createCodeResourceContext(context())))).not.toContain(value);
      expect(
        JSON.stringify(
          await reviewCodeSecretDeletion(
            { codeId, name: "API", binding_revision: binding.binding_revision },
            createCodeResourceContext(context()),
          ),
        ),
      ).not.toContain(value);
      const run = await readCodeRun(
        { codeId, runId: claims.runId, cursor: 0, offset: 0, length: 16384 },
        createCodeResourceContext(context()),
      );
      expect(JSON.stringify(run)).not.toContain(value);
      const rawCalls = await sql`SELECT * FROM code.calls WHERE run_id=${claims.runId}::uuid`;
      expect(JSON.stringify(rawCalls)).not.toContain(value);
      expect(rawCalls[0]?.kind).toBe("action");
      expect(JSON.stringify(await sql`SELECT * FROM audit.events`)).not.toContain(value);
      expect(JSON.stringify(messages)).not.toContain(value);
    } finally {
      for (const log of logs) log.mockRestore();
    }
  });
  test("a changed destination stays ineffective for an approved version, while a new value applies immediately", async () => {
    const { codeId, secret, binding } = await fixture("old-value-credential");
    const { claims, submission } = await running(codeId, binding);
    const changed = await setCodeSecret(
      {
        codeId,
        name: "API",
        binding_revision: secret.binding_revision,
        binding: { ...destination, origin: "https://new.example" },
        value: "new-value-credential",
      },
      createCodeResourceContext(context()),
    );
    expect(changed.secret.binding_revision).not.toBe(binding.binding_revision);
    let count = 0;
    const send: typeof requestPublicHttps = async (input) => {
      count++;
      expect(input.headers.authorization).toBe("Bearer new-value-credential");
      return { status: 204, headers: {}, body: new Uint8Array() };
    };
    expect(await (await invoke(claims, send)).json()).toMatchObject({ ok: true });
    expect(await (await invoke(claims, send, "https://new.example/v1/items")).json()).toEqual({
      ok: false,
      error: { code: "code_http_origin_undeclared", origin: "https://new.example" },
    });
    expect(count).toBe(1);
    const { configured: _configured, ...newBinding } = changed.secret;
    const pending = await submit(codeId, newBinding, submission.version.id);
    expect(pending.status).toBe("pending");
    expect((await diffCodeVersion({ codeId, versionId: pending.version.id }, createCodeResourceContext(context()))).secrets).toEqual([
      newBinding,
    ]);
    const cleared = await deleteCodeSecret(
      { codeId, name: "API", binding_revision: changed.secret.binding_revision },
      createCodeResourceContext(context()),
    );
    expect(cleared.deleted).toBe(true);
    expect(await (await invoke(claims, send)).json()).toEqual({ ok: false, error: { code: "code_http_secret_unavailable" } });
    expect(count).toBe(1);
  });
  test("slow network effects hold no issuance locks on runs, Code edits or values", async () => {
    const { codeId, secret, binding } = await fixture();
    const { claims } = await running(codeId, binding);
    const response = await invoke(claims, async () => {
      // These would time out if the network callback still owned C4's issuance transaction.
      await sql.begin(async (tx) => {
        await tx`SET LOCAL lock_timeout='1s'`.simple();
        await tx`UPDATE code.runs SET lease_expires_at=clock_timestamp()+interval '10 minutes' WHERE id=${claims.runId}::uuid`;
        await tx`SELECT id FROM code.codes WHERE id=${codeId} FOR UPDATE`;
        await tx`SELECT name FROM code.secrets WHERE code_id=${codeId} FOR UPDATE`;
      });
      await setCodeSecret(
        { codeId, name: "API", binding_revision: secret.binding_revision, value: "replacement" },
        createCodeResourceContext(context()),
      );
      return { status: 204, headers: {}, body: new Uint8Array() };
    });
    expect(await response.json()).toMatchObject({ ok: true });
  });
  test("the browser capability seam enforces editor rights for list, check and target-bound set", async () => {
    const { codeId, secret } = await fixture();
    const provider = acceptanceProvider("core", aiCapabilities);
    const privateValue = "private-browser-only-capability-fixture";
    const logs = spyOn(console, "error");
    const call = async (localId: string, kind: "query" | "action", input: unknown, userId: string) => {
      const authority = context(userId).authority;
      return provider.invoke({
        kind,
        localId,
        input,
        ...(kind === "action" ? { target: { type: "core.code", id: codeId } } : {}),
        expectedSchemaHash: (kind === "action" ? provider.manifest.actions : provider.manifest.queries).find(
          (operation) => operation.localId === localId,
        )!.schemaHash,
        context: {
          authority,
          actor: authority.actor,
          accessSubject: authority.accessSubject,
          user: person(userId),
          origin: "http",
          locale: "de",
          requestId: "secret-card-test",
          signal: new AbortController().signal,
        },
      });
    };
    try {
      for (const userId of [authorId, reviewerId]) {
        const listed = await call("code.secret.list", "query", { codeId }, userId);
        const written = await call(
          "code.secret.set",
          "action",
          { name: "API", value: privateValue, binding_revision: secret.binding_revision },
          userId,
        );
        expect(listed.status).toBe(userId === authorId ? 200 : 403);
        expect(written.status).toBe(userId === authorId ? 200 : 404);
        expect(await listed.text()).not.toContain(privateValue);
        expect(await written.text()).not.toContain(privateValue);
      }
      await expect(
        (async () => checkCodeSecretBinding({ codeId, binding: destination }, createCodeResourceContext(context(reviewerId))))(),
      ).rejects.toBeInstanceOf(CodeDataError);
      expect(await checkCodeSecretBinding({ codeId, binding: destination }, createCodeResourceContext(context()))).toEqual({
        allowed: true,
      });
      expect(
        await checkCodeSecretBinding(
          { codeId, binding: { ...destination, origin: "https://cloud.example" } },
          createCodeResourceContext(context()),
        ),
      ).toEqual({
        allowed: false,
      });
      expect(JSON.stringify(logs.mock.calls)).not.toContain(privateValue);
    } finally {
      logs.mockRestore();
    }
  });
  test("metadata and all mutations require an editor, including for Cloud administrators", async () => {
    const { codeId, secret } = await fixture();
    for (const operation of [
      async () => listCodeSecrets({ codeId }, createCodeResourceContext(context(reviewerId))),
      async () =>
        setCodeSecret(
          { codeId, name: "API", binding_revision: secret.binding_revision, value: "replacement" },
          createCodeResourceContext(context(reviewerId)),
        ),
      async () =>
        deleteCodeSecret(
          { codeId, name: "API", binding_revision: secret.binding_revision },
          createCodeResourceContext(context(reviewerId)),
        ),
    ])
      await expect(operation()).rejects.toBeInstanceOf(CodeDataError);
    await expect(
      (async () =>
        setCodeSecret({ codeId, name: "API", binding_revision: null, value: "replacement" }, createCodeResourceContext(context())))(),
    ).rejects.toMatchObject({
      code: "CONFLICT",
    });
    await expect(
      (async () =>
        setCodeSecret(
          {
            codeId,
            name: "OWN",
            binding_revision: null,
            value: "replacement",
            binding: {
              ...destination,
              origin: "https://cloud.example",
            },
          },
          createCodeResourceContext(context()),
        ))(),
    ).rejects.toMatchObject({ code: "BAD_INPUT" });
    const delegated = context();
    delegated.authority.credentialKind = "invocation";
    delegated.authority.actor.delegation = {
      kind: "invocation",
      callingAppId: "example",
      credentialKind: "mandate",
      invocationId: authorId,
    };
    await expect(
      (async () =>
        setCodeSecret(
          { codeId, name: "API", binding_revision: secret.binding_revision, value: "replacement" },
          createCodeResourceContext(delegated),
        ))(),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  test("historical binding evidence is immutable, submission refuses foreign evidence and root re-encryption preserves current decryptability", async () => {
    const { codeId, binding } = await fixture();
    await migrateSecrets();
    await expect(Promise.resolve(sql`UPDATE code.secret_bindings SET binding='{}'::jsonb WHERE code_id=${codeId}`)).rejects.toThrow(
      "immutable",
    );
    const other = await fixture();
    await expect(submit(other.codeId, binding)).rejects.toBeInstanceOf(CodeDataError);
    const before = await sql<{ encrypted: string }[]>`SELECT encrypted FROM code.secrets WHERE code_id=${codeId}`;
    const roots = { previous: connections().appSecret.current, current: "c11-new-test-only-root" };
    const snapshot = await sql<{ code_id: string; name: string; encrypted: string }[]>`
      SELECT code_id,name,encrypted FROM code.secrets WHERE encrypted IS NOT NULL ORDER BY code_id,name`;
    const damaged = snapshot.find((row) => row.code_id === other.codeId)!;
    await sql`UPDATE code.secrets SET encrypted='unreadable-fixture' WHERE code_id=${other.codeId}`;
    await expect(reencryptCodeSecretBatch({ limit: 50 }, sql, roots)).rejects.toMatchObject({ code: "CONFLICT" });
    const unchanged = await sql`SELECT code_id,name,encrypted FROM code.secrets
      WHERE encrypted IS NOT NULL AND code_id<>${other.codeId} ORDER BY code_id,name`;
    expect([...unchanged]).toEqual(snapshot.filter((row) => row.code_id !== other.codeId));
    await sql`UPDATE code.secrets SET encrypted=${damaged.encrypted} WHERE code_id=${other.codeId}`;
    let cursor: { codeId: string; name: string } | undefined;
    do {
      const page = await reencryptCodeSecretBatch({ cursor, limit: 2 }, sql, roots);
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    const after = await sql<{ encrypted: string }[]>`SELECT encrypted FROM code.secrets WHERE code_id=${codeId}`;
    expect(after[0]!.encrypted).not.toBe(before[0]!.encrypted);
    const current = purposeSecretCipher(CODE_SECRET_PURPOSE, { current: roots.current });
    expect(current.decrypt(after[0]!.encrypted, codeSecretContext(codeId, "API"))).toBe("test-only-private-credential");
    expect(() => current.decrypt(before[0]!.encrypted, codeSecretContext(codeId, "API"))).toThrow("secret_unreadable");
  });
});
