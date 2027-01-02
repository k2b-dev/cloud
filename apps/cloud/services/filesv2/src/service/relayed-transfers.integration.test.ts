import { afterAll, beforeAll, beforeEach, expect, setSystemTime, test } from "bun:test";
import { sql } from "@k2b/cloud";
import type { CapabilityExecutionContext } from "@k2b/cloud/contracts";
import type { AuthContext, RequestActor } from "@k2b/cloud/server";
import { accounts, coreSettings, type Mandate, mandates, serviceAccountCredentials, serviceAccounts } from "@k2b/cloud/services";
import { invocationAuthorityFromMandate, type ResolvedInvocationAuthority, resolveInvocationAuthority } from "@k2b/cloud/services/identity";
import { useTestSettings } from "@k2b/cloud/services/settings/settings.test-fixture";
import { Filegate } from "@k2b/filegate";
import { Hono } from "hono";
import { useTestAppRegistry } from "../../../../../../scripts/fixtures/app-registry";
import { insertCodeAccount } from "../../../../../../scripts/fixtures/code-account";
import { asCore } from "../../../../../../scripts/fixtures/platform";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import "../../../../../../scripts/fixtures/authorization-preload";
import { createProxyStats, proxyRequest } from "../../../gateway/src/proxy";
import { buildRouteTable } from "../../../gateway/src/trie";
import { activityFilegate } from "../../test/activity-filegate";
import { testCall } from "../../test/files-call";
import { assertPrivateDatabase } from "../../test/private-database";
import { bindings } from "../data/bases";
import { entryRef } from "../data/references";
import { fileActions } from "../file-capabilities";
import { capabilityCall } from "../files-call";
import { migrate } from "../migrate";
import { publicApi } from "../public";
import { filesService as service } from ".";
import { FilesError } from "./errors";
import { s3ArchiveLease, s3ArchiveTransfer } from "./s3-archive";
import { S3_ROOT } from "./s3-root";

useTestAppRegistry(["filesv2", "core", "runner"]);

/** What Core signs for a call that it passes on, without the facts of the single call. */
type Claims = Omit<Parameters<typeof resolveInvocationAuthority>[0], "act" | "jti" | "exp">;
/** A caller with a storage of its own, and what ends its permission. */
type Caller = { claims: Claims; baseId: string; folder: string; end: Record<string, () => Promise<unknown>> };
/** What is left of a large upload, a download, an archive and an office editor that a call began. */
type Begun = { upload: number; download: number | string; archive: number; editor: number };

const must = <T>(result: { ok: true; data: T } | { ok: false; error: unknown }): T => {
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.data;
};
/** The download answers with exactly the part that was asked for, and not with the whole file. */
const goesOn: Begun = { upload: 200, download: "206 def", archive: 200, editor: 200 };
const refused: Begun = { upload: 403, download: 403, archive: 403, editor: 403 };
/** Filegate takes an upload in parts of this size. */
const PART = 8 * 1024 * 1024;

suiteFor(
  "database",
  "nats",
  "valkey",
)("a transfer that a call through Cloud began", () => {
  useTestSettings({ "security.rate_limit_per_second": 1000 });
  const prefix = `relayed-transfers-${crypto.randomUUID()}`;
  let filegate: Awaited<ReturnType<typeof activityFilegate>> | undefined;
  let client: Filegate | undefined;
  let office: ReturnType<typeof Bun.serve> | undefined;
  let files: ReturnType<typeof Bun.serve> | undefined;
  let gateway: ReturnType<typeof Bun.serve> | undefined;
  let admin: Extract<RequestActor, { kind: "user" }>;
  let start = 0;
  let visitors = 0;

  /** Moves the clock of Cloud to this many seconds after the call. */
  const at = (seconds: number) => setSystemTime(start + seconds * 1000);
  const endsAt = (seconds: number) => new Date(start + seconds * 1000).toISOString();
  const call = () => testCall(admin);
  const person = async (name: string, isAdmin = false): Promise<Extract<RequestActor, { kind: "user" }>> => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid,provider,profile,display_name,admin)
      VALUES (${`${name.toLowerCase()}-${crypto.randomUUID()}`},'local','user',${name},${isAdmin}) RETURNING id`;
    return { kind: "user", user: (await accounts.users.get({ id: row!.id }))! };
  };

  /** The caller as Files sees it: a call that Core passed on ends after 30 seconds. */
  const relay = async (claims: Claims): Promise<ResolvedInvocationAuthority> => {
    const authority = await resolveInvocationAuthority({
      ...claims,
      act: { sub: "app:core" },
      jti: crypto.randomUUID(),
      exp: Math.floor(Date.now() / 1000) + 30,
    });
    if (!authority) throw new Error("The caller is not current");
    return authority;
  };
  const contextOf = (authority: ResolvedInvocationAuthority): CapabilityExecutionContext => ({
    authority,
    actor: authority.actor,
    accessSubject: authority.accessSubject,
    user: null,
    locale: "en",
    origin: "http",
    requestId: "relayed-transfers",
    signal: new AbortController().signal,
    idempotencyKey: crypto.randomUUID(),
  });
  /** An account of the organization, which also owns the storage. */
  const organization = async (expiresAt: string | null = null) => {
    const { credential } = must(
      await serviceAccountCredentials.createServiceAccountWithKey({
        owner: { type: "organization", actor: admin.user },
        name: `Program ${crypto.randomUUID()}`,
        expiresAt,
      }),
    );
    const storage = await service.createMachineStorage(call(), { ownerId: credential.serviceAccountId, area: "cloud" });
    const id = credential.serviceAccountId;
    return { id, keyId: credential.id, storage, at: { baseId: storage.baseId, folder: `${prefix}/users/machine-${id}` } };
  };
  const share = async (
    storage: { id: string },
    principal: Parameters<typeof service.grantStorage>[2]["principal"],
  ): Promise<() => Promise<unknown>> => {
    const grant = await service.grantStorage(call(), storage.id, { path: "", principal, permission: "write" });
    return () => service.revokeStorage(call(), storage.id, grant.id);
  };
  const program = async (signIn: "key" | "oauth", expiresAt: string | null = null): Promise<Caller> => {
    const { id, keyId, storage, at: where } = await organization(signIn === "key" ? expiresAt : null);
    const stopSharing = await share(storage, { type: "service_account", serviceAccountId: id });
    const clientId = `relayed-${crypto.randomUUID()}`;
    if (signIn === "oauth")
      await sql`INSERT INTO oauth.clients(name,client_id,redirect_uris,service_account_id,scopes)
        VALUES (${clientId},${clientId},ARRAY[]::text[],${id}::uuid,ARRAY['read','write'])`;
    return {
      claims: {
        sub: id,
        principal_type: "service_account",
        access_subject_type: "service_account",
        access_subject_id: id,
        ...(signIn === "key"
          ? { credential_kind: "api_key", credential_id: keyId, scopes: null }
          : { credential_kind: "oauth", oauth_client_id: clientId, scopes: ["read", "write"] }),
        ...(expiresAt ? { credential_expires_at: expiresAt } : {}),
      },
      ...where,
      end: {
        "the access": stopSharing,
        "the account": () => sql`UPDATE auth.service_accounts SET status='disabled' WHERE id=${id}::uuid`,
        "the sign-in": () =>
          signIn === "key"
            ? serviceAccountCredentials.revoke({ credentialId: keyId, actor: admin.user })
            : sql`DELETE FROM oauth.clients WHERE client_id=${clientId}`,
      },
    };
  };
  const mandateClaims = (mandate: Mandate): Claims => ({
    ...invocationAuthorityFromMandate({ ...mandate, mandateId: mandate.id, mandateRevision: mandate.revision }),
    ...(mandate.workloadType === "code.version" ? { workload_run: "fixture-run" } : {}),
  });
  /** What ends a mandate. A mandate that was paused and resumed has a new revision. */
  const mandateEnd = (mandate: Mandate, authority: { kind: "admin" | "interactive"; userId: string }): Caller["end"] => {
    const target = { mandateId: mandate.id, expectedRevision: mandate.revision, authority };
    return {
      "the mandate": async () => must(await mandates.pause(target)),
      "its revision": async () => {
        const paused = must(await mandates.pause(target));
        expect(must(await mandates.resume({ ...target, expectedRevision: paused.revision })).state).toBe("active");
      },
    };
  };
  const code = async (): Promise<Caller> => {
    const { storage, at: where } = await organization();
    const { id } = await insertCodeAccount(`demo.item:${crypto.randomUUID()}`);
    const stopSharing = await share(storage, { type: "service_account", serviceAccountId: id });
    const authority = { kind: "admin" as const, userId: admin.user.id };
    const pending = must(
      await mandates.createPending({
        authority,
        subject: { type: "service_account", id },
        ownerAppId: "runner",
        workloadType: "code.version",
        workloadId: crypto.randomUUID(),
        policy: null,
      }),
    );
    const mandate = must(
      await mandates.confirm({
        mandateId: pending.id,
        expectedRevision: pending.revision,
        authority: { kind: "workload", ownerAppId: "runner" },
      }),
    );
    return { claims: mandateClaims(mandate), ...where, end: { ...mandateEnd(mandate, authority), "the access": stopSharing } };
  };
  const workOf = async (subject: Mandate["subject"], userId: string) =>
    must(
      await asCore(() =>
        mandates.create({
          subject,
          ownerAppId: "filesv2",
          workloadType: "fixture.job",
          workloadId: crypto.randomUUID(),
          policy: { version: 1, apps: ["filesv2"], operations: ["capability.query:content.download"], actions: "deny" },
          authority: { kind: "interactive", userId },
        }),
      ),
    );
  const workOfPerson = async (): Promise<Caller> => {
    const { storage, at: where } = await organization();
    const { user } = await person("Anna");
    const stopSharing = await share(storage, { type: "user", userId: user.id });
    const mandate = await workOf({ type: "user", id: user.id }, user.id);
    return {
      claims: mandateClaims(mandate),
      ...where,
      end: { ...mandateEnd(mandate, { kind: "interactive", userId: user.id }), "the access": stopSharing },
    };
  };

  /** Sends one part of a transfer the way a program does, through the gateway of Cloud. */
  const send = (url: string, init: RequestInit = {}, query = "") => fetch(new URL(new URL(url).pathname + query, gateway!.url), init);
  const statusOf = async (run: () => Promise<unknown>) => {
    try {
      await run();
      return 200;
    } catch (error) {
      if (error instanceof FilesError) return error.status;
      throw error;
    }
  };
  const newUpload = (baseId: string, path: string, size: number) => ({
    baseId,
    path,
    size,
    onConflict: "error" as const,
    idempotencyKey: crypto.randomUUID(),
  });
  /** One call begins each of the four. What comes back asks them how they go on now. */
  const begin = async ({ claims, baseId }: Caller): Promise<() => Promise<Begun>> => {
    const by = capabilityCall(contextOf(await relay(claims)));
    // The public routes limit the requests of one address in a minute, and the clock stands still here.
    visitors++;
    const report = await service.upload(by, newUpload(baseId, "report.odt", 6));
    expect((await send(report.url!, { method: "PUT", body: "abcdef" }, "?segment=0")).status).toBe(200);
    await service.commitUpload(by, { baseId, id: report.id });

    const upload = await service.upload(by, newUpload(baseId, "large.bin", PART + 3));
    expect(upload.chunkSize).toBe(PART);
    expect((await send(upload.url!, { method: "PUT", body: new Uint8Array(PART) }, "?segment=0")).status).toBe(200);
    const download = await service.download(by, { baseId, path: "report.odt" });
    const first = await send(download.url, { headers: { range: "bytes=0-2" } });
    expect({ status: first.status, body: await first.text() }).toEqual({ status: 206, body: "abc" });
    const archive = await service.bundle(by, { baseId, paths: ["report.odt"] });
    const editor = await service.editor(by, { baseId, path: "report.odt", canWrite: true });
    if (editor.kind === "markdown") throw new Error("Expected the office editor");
    const ref = new URL(new URL(editor.action).searchParams.get("WOPISrc")!).pathname.split("/").at(-1)!;
    return async () => {
      const next = await send(download.url, { headers: { range: "bytes=3-5" } });
      const body = await next.text();
      const zip = await send(archive.url, { method: "POST", body: new URLSearchParams({ manifest: archive.manifest }) });
      await zip.arrayBuffer();
      return {
        upload: (await send(upload.url!, { method: "PUT", body: "end" }, "?segment=1")).status,
        download: next.status < 300 ? `${next.status} ${body}` : next.status,
        archive: zip.status,
        editor: await statusOf(() => service.editorFileInfo(editor.token, ref)),
      };
    };
  };

  beforeAll(async () => {
    await assertPrivateDatabase();
    await migrate();
    await coreSettings.set("app.url", "http://relayed-transfers.test");
    filegate = await activityFilegate();
    client = new Filegate({ baseUrl: filegate.url, token: filegate.token, transferBaseUrl: filegate.url });
    await client.root("cloud").mkdir(prefix, { ownership: { dirMode: "0700" } });
    office = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () =>
        new Response(
          `<wopi-discovery><net-zone name="external-http"><app name="writer"><action ext="odt" name="edit" urlsrc="https://office.example.test/browser/editor?"/></app></net-zone></wopi-discovery>`,
        ),
    });
    files = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: new Hono<AuthContext>().route("/share/filesv2", publicApi).fetch });
    const routes = buildRouteTable([{ prefix: "/share/filesv2", appId: "filesv2", baseUrl: files.url.origin }]);
    const stats = createProxyStats();
    gateway = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request, server) => {
        const address = `203.0.113.${visitors}`;
        return proxyRequest(request, routes, stats, () => {}, { address, forwardedFor: address }, server.timeout.bind(server));
      },
    });
    admin = await person("Ada", true);
    const area = { root: "cloud", prefix, homes: "users", groups: "groups", archive: "archive", autoCreate: false };
    await service.saveConfiguration(call(), {
      url: filegate.url,
      token: filegate.token,
      activityRetentionDays: 365,
      cloud: { ...area, enabled: true, autoArchive: true },
      freeipa: { ...area, enabled: false, root: "freeipa" },
      collabora: { url: "https://office.example.test", internalUrl: office.url.origin, wopiOrigin: "", documentFormat: "odf" },
    });
  }, 120_000);
  /** The database keeps its own clock. So each case starts from it, and not from the time that the cases before it took. */
  beforeEach(async () => {
    const [clock] = await sql<{ now: Date }[]>`SELECT now() AS now`;
    start = Math.floor(clock!.now.getTime() / 1000) * 1000;
    at(0);
  });
  afterAll(async () => {
    await client
      ?.root("cloud")
      .remove(prefix, true)
      .catch(() => undefined);
    setSystemTime();
    await gateway?.stop(true);
    await files?.stop(true);
    office?.stop(true);
    await filegate?.stop();
  });

  test.each([
    ["an API key without an end", "key", null],
    ["an API key", "key", 45],
    ["an OAuth sign-in", "oauth", 45],
  ] as const)("%s carries it past the end of the call, and not past its own", async (_, signIn, ends) => {
    const goOn = await begin(await program(signIn, ends && endsAt(ends)));
    at(31);
    expect(await goOn()).toEqual(goesOn);
    at(46);
    expect(await goOn()).toEqual(ends ? refused : goesOn);
  });

  test("an OAuth sign-in whose end an older Core did not pass on ends with the call", async () => {
    const goOn = await begin(await program("oauth"));
    at(29);
    expect(await goOn()).toEqual(goesOn);
    at(31);
    expect(await goOn()).toEqual(refused);
  });

  test.each([
    ["an API key", "key", "the access"],
    ["an API key", "key", "the account"],
    ["an API key", "key", "the sign-in"],
    ["an OAuth sign-in", "oauth", "the access"],
    ["an OAuth sign-in", "oauth", "the sign-in"],
  ] as const)("the next part through %s (%s) is refused after %s ended", async (_, signIn, what) => {
    const caller = await program(signIn);
    // The key has no end here, and a sign-in through OAuth always has one.
    if (signIn === "oauth") caller.claims.credential_expires_at = endsAt(3600);
    const goOn = await begin(caller);
    at(31);
    expect(await goOn()).toEqual(goesOn);
    await caller.end[what]!();
    expect(await goOn()).toEqual(refused);
  });

  test.each([
    ["Code", "the mandate"],
    ["Code", "its revision"],
    ["Code", "the access"],
    ["a person", "the mandate"],
    ["a person", "its revision"],
    ["a person", "the access"],
  ] as const)("the work of %s under a mandate goes on until %s ended", async (who, what) => {
    const caller = who === "Code" ? await code() : await workOfPerson();
    const goOn = await begin(caller);
    at(31);
    expect(await goOn()).toEqual(goesOn);
    await caller.end[what]!();
    // Without the access, the editor does not find the storage of a person's work any more.
    expect(await goOn()).toEqual({ ...refused, ...(who === "a person" && what === "the access" ? { editor: 404 } : {}) });
  });

  test.each(["Code", "a person"] as const)("a mandate of %s with an end carries it until then", async (who) => {
    const caller = who === "Code" ? await code() : await workOfPerson();
    // The database decides about this end by its own clock, so the end moves and not the clock of Cloud.
    const endIn = (seconds: number) =>
      sql`UPDATE auth.mandates SET expires_at = clock_timestamp() + ${seconds} * interval '1 second' WHERE id = ${caller.claims.mandate_id!}::uuid`;
    await endIn(3600);
    const goOn = await begin(caller);
    at(31);
    expect(await goOn()).toEqual(goesOn);
    await endIn(0);
    expect(await goOn()).toEqual(refused);
  });

  test.each([
    // Without its access, the account does not find the storage any more when it publishes.
    ["content.create", "key", "the access", 404],
    ["provider.save", "key", "the account", 403],
    ["content.create", "code", "the mandate", 403],
  ] as const)("the stream of %s by %s outlives the call, and ends with %s", async (action, by, what, unpublished) => {
    const newCaller = () => (by === "key" ? program("key") : code());
    /** Sends a file in two parts. `second` runs before the second part, and `last` between this part and the publishing. */
    const write = async (caller: Caller, name: string, second: () => unknown, last: () => unknown = () => {}) => {
      at(0);
      const context = contextOf(await relay(caller.claims));
      const root = await entryRef(caller.baseId, { path: "" });
      const file = { size: PART + 3, mediaType: "application/octet-stream" };
      const started =
        action === "content.create"
          ? await fileActions[action].run(
              { ...file, path: name, onConflict: "error" },
              { ...context, target: { type: "filesv2.entry", id: root } },
            )
          : await fileActions[action].run({ ...file, parent: root, name }, context);
      if (!started.ok || !started.data.stream) throw new Error("Missing upload stream");
      let pulled = 0;
      const body = new ReadableStream<Uint8Array>(
        {
          async pull(controller) {
            pulled++;
            if (pulled === 1) return controller.enqueue(new Uint8Array(PART));
            await (pulled === 2 ? second() : last());
            if (pulled === 2) controller.enqueue(new TextEncoder().encode("end"));
            else controller.close();
          },
        },
        { highWaterMark: 0 },
      );
      return fileActions[action].stream.write(started.data.stream, body, context);
    };
    const published = async ({ folder }: Caller) =>
      (await client!.root("cloud").list(folder)).items.map(({ path, size }) => ({ name: path.split("/").at(-1), size }));

    const caller = await newCaller();
    await write(caller, "whole.bin", () => at(31));
    const whole = [{ name: "whole.bin", size: PART + 3 }];
    expect(await published(caller)).toEqual(whole);
    await expect(write(caller, "part.bin", caller.end[what]!)).rejects.toMatchObject({ status: 403 });
    expect(await published(caller)).toEqual(whole);

    const late = await newCaller();
    await expect(write(late, "late.bin", () => at(31), late.end[what]!)).rejects.toMatchObject({ status: unpublished });
    expect(await published(late)).toEqual([]);
  });

  test("an archive from object storage outlives the call, and ends with the key or the mandate", async () => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO filesv2.bases(area,kind,identity_id,identity_name,root,path)
      VALUES ('cloud','groups',${crypto.randomUUID()}::uuid,'objects',${S3_ROOT},'groups/objects') RETURNING id`;
    await sql`INSERT INTO filesv2.s3_entries(root,path,parent,directory) VALUES
      (${S3_ROOT},'groups','',true),(${S3_ROOT},'groups/objects','groups',true),(${S3_ROOT},'groups/objects/Empty','groups/objects',true)`;
    const binding = (await bindings.byId(row!.id))!;
    const { user } = await person("Ben");
    const account = must(await asCore(() => serviceAccounts.createUserDelegated({ name: "Ben's program", delegatedUserId: user.id })));
    const key = must(
      await asCore(() => serviceAccountCredentials.createApiToken({ serviceAccountId: account.id, name: "Test key", scopes: null })),
    );
    const mandate = await workOf({ type: "service_account", id: account.id }, user.id);
    const begun = async (claims: Claims) => {
      const { actor } = capabilityCall(contextOf(await relay(claims)));
      const lease = await s3ArchiveLease("https://cloud.example.test", actor, binding, ["Empty"]);
      return () =>
        statusOf(async () => {
          const request = new Request(lease.url, { method: "POST", body: new URLSearchParams({ manifest: lease.manifest }) });
          const response = await s3ArchiveTransfer(
            request,
            (id) => accounts.users.get({ id }),
            async () => {},
          );
          await response.arrayBuffer();
        });
    };
    const withKey = await begun({
      sub: account.id,
      principal_type: "service_account",
      access_subject_type: "user",
      access_subject_id: user.id,
      credential_kind: "api_key",
      credential_id: key.credential.id,
      scopes: null,
    });
    const underMandate = await begun(mandateClaims(mandate));
    at(31);
    expect([await withKey(), await underMandate()]).toEqual([200, 200]);
    await mandateEnd(mandate, { kind: "interactive", userId: user.id })["the mandate"]!();
    expect([await withKey(), await underMandate()]).toEqual([200, 403]);
    must(await serviceAccountCredentials.revoke({ credentialId: key.credential.id, actor: admin.user }));
    expect([await withKey(), await underMandate()]).toEqual([403, 403]);
  });
});
