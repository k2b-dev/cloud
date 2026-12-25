import { resolve } from "node:path";
import { afterAll, beforeAll, expect, setSystemTime, spyOn, test } from "bun:test";
import * as cloud from "@k2b/cloud";
import { sql } from "@k2b/cloud";
import * as catalog from "@k2b/cloud/capabilities/server";
import { signCodeRunToken } from "@k2b/cloud/code/run-token";
import {
  type CloudRuntime,
  type CodeCheckedVersionManifest,
  capabilityResultSchema,
  NormalizedCapabilityCallSchema,
  type User,
} from "@k2b/cloud/contracts";
import { createAppEventTestHarness } from "@k2b/cloud/events/testing";
import { type AuthContext, userFromActor } from "@k2b/cloud/server";
import { accounts, session } from "@k2b/cloud/services";
import { appKeys } from "@k2b/cloud/services/app-keys";
import { useTestSettings } from "@k2b/cloud/services/settings/settings.test-fixture";
import { createSync, type Sync, type Worker } from "@k2b/sync";
import { Hono } from "hono";
import { createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import { z } from "zod";
import { APP_KEY_FIXTURES } from "../../../../../../scripts/fixtures/app-key-fixtures";
import {
  type AcceptanceProvider,
  AcceptanceProviderSchema,
  acceptanceProvider,
  loadCodePage,
} from "../../../../../../scripts/fixtures/code-acceptance-provider";
import { codeOwnerProofs, signCodeOwnerRead } from "../../../../../../scripts/fixtures/code-platform";
import { connectTestNats, suiteFor, testSyncNamespace } from "../../../../../../scripts/fixtures/test-infra";
import type { MailRequestContext } from "../../../mail/src/service/auth";
import { aiCapabilities } from "../capabilities";
import { acceptanceChecker, acceptanceDispatch, acceptanceRunners } from "./acceptance.test-fixture";
import { type CodeContext, codeAccountDisplayName } from "./access";
import { activateCodeVersion, processCodeActivation, readCodeActivation } from "./activation";
import { cleanupCodeActivation } from "./activation-maintenance";
import { codeAuthoringServices as code } from "./authoring";
import { codeDeletionOutbox, codeOwnerDeletedOutbox } from "./lifecycle";
import * as ownerTransport from "./owner-transport";
import { createCodeResourceContext } from "./permissions";
import * as runnerHosts from "./runner-jobs";

import { type CodeRunWakeup, createCodeRunOutbox, createCodeScheduleReconciler } from "./scheduling-runtime";
import { CODE_SETTINGS, codeSettings } from "./settings";
import { addCodeShare, findCode, readCodeRun } from "./store";
import type { CodeVersionSubmission } from "./version-contracts";
import { decideCodeVersion, startCodeVersionApprovals } from "./versions";

// Select an isolated clone containing the real Core, Mail and Spaces migrations before domain setup.
await import("../../../mail/test/integration-preload");
const { mailCapabilities } = await import("../../../mail/src/capabilities");
const { createMailbox, deleteMailbox } = await import("../../../mail/src/service/mailboxes");
const { createSenderIdentity } = await import("../../../mail/src/service/sender-identities");

// The conceptual sp_4kd2 is represented by a valid six-character public Space ID.
const spaceId = "Sp4kd2",
  foreignId = "Sp0bad",
  columnId = "Col025",
  itemId = "Itm025";
const space = { type: "spaces.space", id: spaceId };
const issuer = "https://cloud.example";
const secretValue = "fictional-c25-private-credential";
const context = (user: User): CodeContext & MailRequestContext => ({
  actor: { kind: "user", user },
  accessSubject: { type: "user", userId: user.id },
  authority: { actor: { kind: "user", user }, accessSubject: { type: "user", userId: user.id }, credentialKind: "session", scopes: [] },
  locale: "de",
});
const source = (body: string) => ({
  "code.ts": `import { app, spaces, mail, http, secrets } from "@sdk";
app.schedule({ cron: "0 8 * * 1", name: "monday" }, async () => {
${body}
});
export default app;`,
});
const creation = source(
  `await spaces.space("${spaceId}").task.create({ columnId: "${columnId}", title: "Rechnung 2026-025 prüfen", idempotencyKey: "invoice:2026-025" });`,
);
const update = source(
  `await spaces.space("${spaceId}").task.update({ itemId: "${itemId}", title: "Rechnung geprüft", expectedTitle: "Vorhandene Rechnung" });`,
);

suiteFor(
  "database",
  "nats",
  "valkey",
)("C25 mailbox schedule acceptance with two stateless runners", () => {
  useTestSettings({
    "app.url": issuer,
    "app.timezone": "UTC",
    "security.rate_limit_per_second": 60,
  });
  let lea: User, ben: User, reviewer: User;
  let author: ReturnType<typeof context>, manager: ReturnType<typeof context>;
  let mailboxId: string, mailboxRef: { type: string; id: string }, senderId: string;
  let internalSpaceId: string, foreignSpaceId: string;
  let checker: Awaited<ReturnType<typeof acceptanceChecker>>;
  let connection: Awaited<ReturnType<typeof connectTestNats>>, sync: Sync;
  let fleet: Awaited<ReturnType<typeof acceptanceRunners>>;
  let runOutbox: ReturnType<typeof createCodeRunOutbox>;
  let worker: Worker | undefined;
  let providers: Map<string, AcceptanceProvider>;
  let spaces: AcceptanceProvider & Required<Pick<AcceptanceProvider, "permission" | "accessList" | "grant" | "revoke">>;
  const restores: Array<() => void> = [];
  const messages: unknown[] = [];
  const sentHttp: string[] = [];
  async function person(name: string, admin = false) {
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid,provider,profile,display_name,admin)
      VALUES(${`c25-${name}`},'local','user',${name},${admin}) RETURNING id`;
    const user = await accounts.users.get({ id: row!.id });
    if (!user) throw new Error("Missing acceptance person");
    return user;
  }
  beforeAll(async () => {
    const [clock] = await sql<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
    setSystemTime(clock!.now);
    lea = await person("Lea");
    ben = await person("Ben");
    reviewer = await person("Ari", true);
    createAppEventTestHarness("core", aiCapabilities);
    restores.push(startCodeVersionApprovals());
    author = context(lea);
    manager = context(ben);
    for (const log of [spyOn(console, "log"), spyOn(console, "warn"), spyOn(console, "error")]) {
      log.mockImplementation((...args) => {
        messages.push(args);
      });
      restores.push(() => log.mockRestore());
    }
    const settings = spyOn(codeSettings, "get").mockImplementation(async (key) =>
      key === "core.code.runner_slots"
        ? 1
        : key === "core.code.runner_poll_ms"
          ? 1000
          : // The full frozen-clock suite budget (30s + 120s + 60s) fits below the token's remaining 240s margin.
            key === "core.code.wall_clock_ms"
            ? 60_000
            : CODE_SETTINGS[key].default,
    );
    restores.push(() => settings.mockRestore());
    // Ben manages both resources; Lea has an explicit Code editor share and ordinary mailbox write access.
    const mailbox = await createMailbox(manager, { name: "rechnung@beispiel.test" });
    if (!mailbox.ok) throw new Error(mailbox.error.message);
    mailboxId = mailbox.data.id;
    const [mail] = await sql<{ short_id: string }[]>`SELECT short_id FROM mail.mailboxes WHERE id=${mailboxId}::uuid`;
    mailboxRef = { type: "mail.mailbox", id: mail!.short_id };
    const [mailShare] = await sql<
      { id: string }[]
    >`INSERT INTO auth.access(user_id,permission) VALUES(${lea.id}::uuid,'write') RETURNING id`;
    await sql`INSERT INTO mail.mailbox_access(mailbox_id,access_id) VALUES(${mailboxId}::uuid,${mailShare!.id}::uuid)`;
    const identity = await createSenderIdentity({
      context: manager,
      mailboxId,
      input: { label: "Rechnung", fromAddress: "rechnung@beispiel.test" },
    });
    if (!identity.ok) throw new Error(identity.error.message);
    await sql`UPDATE mail.sender_identities SET status='verified' WHERE id=${identity.data.id}::uuid`;
    const [sender] = await sql<{ short_id: string }[]>`SELECT short_id FROM mail.sender_identities WHERE id=${identity.data.id}::uuid`;
    senderId = sender!.short_id;
    for (const id of [spaceId, foreignId]) {
      const [row] = await sql<
        { id: string }[]
      >`INSERT INTO spaces.spaces(name,short_id) VALUES(${id === spaceId ? "Buchhaltung" : "Fremder Space"},${id}) RETURNING id`;
      if (id === spaceId) internalSpaceId = row!.id;
      else foreignSpaceId = row!.id;
      const [share] = await sql<{ id: string }[]>`INSERT INTO auth.access(user_id,permission) VALUES(${ben.id}::uuid,'admin') RETURNING id`;
      await sql`INSERT INTO spaces.space_access(space_id,access_id) VALUES(${row!.id}::uuid,${share!.id}::uuid)`;
    }
    const [audience] = await sql<
      { id: string }[]
    >`INSERT INTO auth.access(authenticated_only,permission) VALUES(TRUE,'write') RETURNING id`;
    await sql`INSERT INTO spaces.space_access(space_id,access_id) VALUES(${foreignSpaceId}::uuid,${audience!.id}::uuid)`;
    const [column] = await sql<
      { id: string }[]
    >`INSERT INTO spaces.columns(space_id,name,short_id) VALUES(${internalSpaceId}::uuid,'Offen',${columnId}) RETURNING id`;
    await sql`INSERT INTO spaces.items(space_id,column_id,title,short_id,created_by)
      VALUES(${internalSpaceId}::uuid,${column!.id}::uuid,'Vorhandene Rechnung',${itemId},${ben.id}::uuid)`;

    const spacesModule: unknown = await import(new URL("../../../spaces/src/code-acceptance.test-fixture.ts", import.meta.url).href);
    spaces = z
      .object({
        provider: AcceptanceProviderSchema.extend({
          grant: AcceptanceProviderSchema.shape.grant.unwrap(),
          revoke: AcceptanceProviderSchema.shape.revoke.unwrap(),
          permission: AcceptanceProviderSchema.shape.permission.unwrap(),
          accessList: AcceptanceProviderSchema.shape.accessList.unwrap(),
        }),
      })
      .parse(spacesModule).provider;
    providers = new Map([
      ["spaces", spaces],
      ["mail", AcceptanceProviderSchema.parse(acceptanceProvider("mail", mailCapabilities))],
    ]);
    const app = (appId: string) => ({
      appId,
      appName: appId,
      appIcon: "ti ti-code",
      appDescription: "Acceptance provider",
      manifest: providers.get(appId)!.manifest,
    });
    const listing = spyOn(catalog, "listCapabilityCatalog").mockResolvedValue({
      ok: true,
      data: { protocolVersion: 2, apps: [...providers.keys()].map(app), page: { hasMore: false } },
    });
    const single = spyOn(catalog, "getCapabilityCatalogApp").mockImplementation(async (id) => ({
      ok: true,
      data: providers.has(id) ? app(id) : null,
    }));
    const coreProvider = acceptanceProvider("core", aiCapabilities);
    const reader = spyOn(catalog, "invokeCapabilityWithDataSchema").mockImplementation(async (input, schema, caller) => {
      const authority = caller.authority ?? (caller.cookie === "session_token=c25-page-lea" ? author.authority : null);
      if (!authority) throw new Error("Reader needs authority");
      const provider = input.appId === "core" ? coreProvider : providers.get(input.appId)!;
      const response = await provider.invoke({
        kind: "query",
        localId: input.capabilityId,
        input: input.input,
        expectedSchemaHash: provider.manifest.queries.find((op) => op.localId === input.capabilityId)!.schemaHash,
        context: {
          authority,
          actor: authority.actor,
          accessSubject: authority.accessSubject,
          user: userFromActor(authority.actor),
          origin: "app",
          locale: "de",
          requestId: "c25-reader",
          signal: new AbortController().signal,
        },
      });
      if (!response.ok)
        return { ok: false as const, error: { code: "FORBIDDEN", message: "Acceptance resource reader denied", status: response.status } };
      const result = capabilityResultSchema(schema).parse(await response.json());
      return { ok: true as const, data: result };
    });
    restores.push(
      () => listing.mockRestore(),
      () => single.mockRestore(),
      () => reader.mockRestore(),
    );
    const registry = spyOn(cloud, "getApp").mockImplementation(async (id) => ({
      id,
      name: id,
      icon: "ti ti-code",
      description: "Acceptance",
      baseUrl: `http://${id}.test`,
      routes: [],
      access: { kind: "signedIn" },
    }));
    restores.push(() => registry.mockRestore());
    const pair = await generateKeyPair("RS256", { extractable: true });
    const kid = "25252525-2525-4525-8525-252525252525";
    const signer = { kid, key: pair.privateKey, signUntil: new Date(clock!.now.getTime() + 3_600_000) };
    const key = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid, alg: "RS256", use: "sig" }] });
    const verifyInspection = codeOwnerProofs.verifyCodeOwnerRead;
    const inspectionKeys = spyOn(codeOwnerProofs, "verifyCodeOwnerRead").mockImplementation((token, appId) =>
      verifyInspection(token, appId, { issuer, key }),
    );
    restores.push(() => inspectionKeys.mockRestore());
    // The shared authoring service still invokes the real isolated checker. This fixture only replaces its network hop.
    checker = await acceptanceChecker();
    const checkHost = spyOn(runnerHosts, "createRunnerCodeCheckHost").mockReturnValue({ check: checker.check });
    restores.push(() => checkHost.mockRestore());
    const ownerTitle = spyOn(ownerTransport, "readCodeResourceOwnerTitle").mockImplementation(async (ref, principal) => {
      const appId = ref.type.split(".")[0]!;
      const token = await signCodeOwnerRead(appId, principal, { issuer, signer });
      const response = await providers.get(appId)!.authority(
        new Request(`http://${appId}.test/queries/code.owner.title`, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify(ref),
        }),
      );
      if (!response.ok) throw new Error("Owner title transport failed");
      return z.object({ data: z.object({ title: z.string().nullable() }) }).parse(await response.json()).data.title;
    });
    restores.push(() => ownerTitle.mockRestore());
    connection = await connectTestNats();
    sync = createSync({ connection, namespace: testSyncNamespace("c25"), application: "core", defaults: { replicas: 1 } });
    const queue = sync.queue<CodeRunWakeup>({ id: "runs", dedupeWindowMs: 60_000, retention: { maxAgeMs: 60_000, maxBytes: 1_048_576 } });
    await sync.ready();
    runOutbox = createCodeRunOutbox(() => queue);
    const keyFixture = APP_KEY_FIXTURES[0]!;
    const enrolled = await appKeys.register({
      actor: { id: reviewer.id, uid: reviewer.uid, provider: "local", roles: reviewer.roles },
      appId: "runner",
      publicKey: keyFixture.publicKey,
    });
    if (!enrolled.ok) throw new Error(enrolled.error.message);
    fleet = await acceptanceRunners({
      queue,
      issuer,
      key,
      httpSend: async (input) => {
        expect(input.headers.authorization).toBe("Bearer " + secretValue);
        sentHttp.push(String(input.url));
        if (String(input.url).endsWith("/error")) throw new Error(secretValue);
        return { status: 200, headers: { etag: secretValue }, body: Buffer.from(JSON.stringify({ echo: secretValue })) };
      },
      runnerKey: { appId: "runner", seed: keyFixture.seed, installationId: enrolled.data.installationId, keyId: enrolled.data.keyId },
      sign: (claims, options) => signCodeRunToken(claims, { ...options, issuer, signer }),
      dispatch: {
        ...acceptanceDispatch(providers, issuer, signer, key),
        getCapability: async (id) =>
          providers.has(id) ? { ...app(id), endpoint: `http://${id}.test/api/_internal/capabilities/v1` } : null,
      },
    });
  }, 30_000);
  afterAll(async () => {
    worker?.stop();
    await worker?.drain({ timeoutMs: 1000 });
    await fleet?.close();
    await runOutbox?.stop();
    await sync?.drain({ timeoutMs: 1000 });
    await connection?.drain();
    await checker?.close();
    for (const restore of restores.reverse()) restore();
    setSystemTime();
  });
  async function approve(submission: CodeVersionSubmission) {
    if (submission.status === "pending")
      await decideCodeVersion(submission.binding, { outcome: "approved" }, createCodeResourceContext(context(reviewer)));
  }
  const proof = (ctx: ReturnType<typeof context>) => ({
    ...ctx,
    authority: {
      ...ctx.authority,
      credentialProof: {
        kind: "session" as const,
        userId: ctx.authority.accessSubject.type === "user" ? ctx.authority.accessSubject.userId : "",
        sid: crypto.randomUUID(),
        authEpoch: 0,
        expiresAt: "2099-01-01T00:00:00.000Z",
      },
    },
  });
  async function activate(codeId: string, versionId: string, ctx = manager) {
    const receipt = await activateCodeVersion({ codeId, versionId, activationId: crypto.randomUUID() }, createCodeResourceContext(ctx));
    await processCodeActivation(receipt.id, {
      restoreAuthority: async () => ctx,
    });
    expect(await readCodeActivation({ codeId, activationId: receipt.id }, createCodeResourceContext(ctx))).toMatchObject({
      state: "active",
      failure: null,
    });
  }
  async function completed(codeId: string, runId: string, ctx = author) {
    const signal = AbortSignal.timeout(10_000);
    let lastState = "unobserved";
    while (!signal.aborted) {
      await runOutbox.reconcile();
      const run = await readCodeRun({ codeId, runId, cursor: 0, offset: 0, length: 32768 }, createCodeResourceContext(ctx));
      lastState = run.run.state;
      if (["succeeded", "failed", "cancelled", "skipped"].includes(run.run.state)) {
        const calls = [...(run.contents?.calls ?? [])];
        let cursor = run.contents?.nextCursor;
        while (cursor !== null && cursor !== undefined) {
          signal.throwIfAborted();
          const page = await readCodeRun({ codeId, runId, cursor }, createCodeResourceContext(ctx));
          calls.push(...(page.contents?.calls ?? []));
          cursor = page.contents?.nextCursor;
        }
        return { ...run, calls };
      }
      await Bun.sleep(10);
    }
    throw new Error(
      `Acceptance run did not reach a visible terminal state (last state: ${lastState}; runner codes: ${fleet.logs.join(",")})`,
    );
  }
  test("repro 5981", async () => {
    const [conversation] = await sql<{ short_id: string }[]>`INSERT INTO mail.conversations
      (short_id, mailbox_id, subject, latest_message_at) VALUES ('Cnv025', ${mailboxId}::uuid, 'Invoice', now()) RETURNING short_id`;
    const [message] = await sql<{ id: string }[]>`INSERT INTO mail.message_contents
      (short_id, mailbox_id, message_id, subject, internal_date, size_bytes, content_hash, hydration_status)
      VALUES ('Msg025', ${mailboxId}::uuid, '<repro@example.test>', 'Invoice', now(), 1, ${"a".repeat(64)}, 'complete') RETURNING id`;
    await sql`INSERT INTO mail.conversation_messages (conversation_id, message_id, position)
      SELECT id, ${message!.id}::uuid, 0 FROM mail.conversations WHERE short_id='Cnv025'`;
    const initialized = await code.init({ title: "Follow-ups", owner: { kind: "resource", ref: mailboxRef } }, manager);
    const codeId = initialized.config.codeId;
    const files = source(
      `await mail.mailbox("${mailboxRef.id}").conversation.reminder.set({ conversationId: "${conversation!.short_id}", dueAt: "2099-01-05T08:00:00.000Z", expectedRevision: null });`,
    );
    const submitted = await code.submit({ codeId, entry: "code.ts", files, baseVersionId: null }, createCodeResourceContext(manager));
    await approve(submitted.submission);
    await activate(codeId, submitted.submission.version.id, proof(manager));
    const account = (await findCode(codeId))!.serviceAccountId!;
    const [share] = await sql<{ id: string }[]>`INSERT INTO auth.access(service_account_id,permission) VALUES(${account}::uuid,'write') RETURNING id`;
    await sql`INSERT INTO mail.mailbox_access(mailbox_id,access_id) VALUES(${mailboxId}::uuid,${share!.id}::uuid)`;
    const scheduler = sync.scheduler({ id: "acceptance" });
    worker = await scheduler.process();
    const run = await code.run({ codeId, input: null, entrypoint: "monday", idempotencyKey: "repro" }, createCodeResourceContext(manager));
    const done = await completed(codeId, run.run.runId, manager);
    console.info("RUN", done.run.state, JSON.stringify(done.calls.map((call) => ({ refusalKind: call.refusalKind, result: call.result }))));

    // The same capability, asked directly.
    const outsider = await person("Mia");
    const { serviceAccounts } = await import("@k2b/cloud/services");
    const serviceAccount = (await serviceAccounts.get({ id: account }))!;
    const codeAuthority = {
      actor: { kind: "service_account" as const, serviceAccount, delegatedUser: null, scopes: ["read", "write"] },
      accessSubject: { type: "service_account" as const, serviceAccountId: account },
      credentialKind: "invocation" as const,
      scopes: ["read", "write"],
    };
    const ask = async (who: string, authority: unknown) => {
      const a = authority as typeof author.authority;
      const response = await providers.get("mail")!.invoke({
        kind: "action",
        localId: "conversation.reminder.set",
        target: mailboxRef,
        input: { conversationId: "Cnv025", dueAt: "2099-01-05T08:00:00.000Z", expectedRevision: null },
        expectedSchemaHash: providers.get("mail")!.manifest.actions.find((op) => op.localId === "conversation.reminder.set")!.schemaHash,
        context: { authority: a, actor: a.actor, accessSubject: a.accessSubject, user: userFromActor(a.actor), origin: "app", locale: "en", requestId: crypto.randomUUID(), signal: new AbortController().signal },
      });
      const before = messages.length;
      const answer = await response.text();
      process.stdout.write(`ASK ${who} ${response.status} ${answer}\n`);
      if (response.status >= 500) process.stdout.write(`LOG ${messages.slice(before - 3).map((m) => Bun.inspect(m).slice(0, 900)).join(" | ")}\n`);
    };
    await ask("code-account-with-access", codeAuthority);
    await ask("person-without-access", context(outsider).authority);
    await sql`DELETE FROM auth.access WHERE id=${share!.id}::uuid`;
    await ask("code-account-without-access", codeAuthority);

    const pageApp = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>();
    pageApp.use("*", async (c, next) => {
      c.set("actor", manager.authority.actor);
      c.set("user", ben);
      c.set("accessSubject", manager.authority.accessSubject);
      c.set("credentialKind", "session");
      c.set("runtime", { apps: [] });
      await next();
    });
    pageApp.get("/page", async (c) =>
      c.json(await loadCodePage(c, { owner: { ref: mailboxRef, title: "rechnung@beispiel.test" }, href: "/page", canManageOwner: true, ui: "v2" })),
    );
    const pageSession = spyOn(session, "authenticateRequest").mockImplementation(async (_c, token) =>
      token === "c25-page-lea"
        ? { user: ben, data: { userId: ben.id, sid: crypto.randomUUID(), authEpoch: 0, expiresAt: "2099-01-01T00:00:00.000Z", kind: "web" } }
        : null,
    );
    author = manager;
    const pages: Record<string, unknown> = {};
    for (const [name, query] of [["rights", "?tab=rights"], ["run", `?tab=runs&run=${run.run.runId}`]] as const) {
      const response = await pageApp.request("/page" + query, { headers: { cookie: "session_token=c25-page-lea" } });
      const value = (await response.json()) as { state: { kind: string; refusal?: unknown; tab?: string } };
      pages[name] = value;
      console.info("PAGE", name, response.status, value.state.kind, value.state.tab, JSON.stringify(value.state.refusal ?? null));
    }
    pageSession.mockRestore();
    await Bun.write(resolve(import.meta.dir, "../../../../../../tmp-out/pages.json"), JSON.stringify(pages));
  }, 60_000);
});
