import { beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { sql } from "@k2b/cloud";
import type { RequestActor } from "@k2b/cloud/server";
import { AccountIdentityError } from "@k2b/cloud/services";
import type { ExecutionIdentity, Node, Session, WriteOptions } from "@k2b/filegate";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { migrate as migrateAudit } from "../../../core/src/migrate/core/audit";
import { filesActor, testCall } from "../../test/files-call";
import { assertPrivateDatabase } from "../../test/private-database";
import type { BaseSummary } from "../contracts";
import { type Binding, bindings } from "../data/bases";
import { shares, shareTokenHash } from "../data/shares";
import { migrateSharing } from "../data/sharing-migration";
import { sameUploadExecution, sameUploadOptions, uploads } from "../data/uploads";
import { migrate } from "../migrate";
import { sealCursor } from "./cursor-seal";
import { FilesError } from "./errors";
import { connectFilegate } from "./filegate-facade";
import { createSharingService, type SharingAccess } from "./sharing";

const suite = suiteFor("database");
const actor: RequestActor = {
  kind: "user",
  user: {
    id: "00000000-0000-4000-8000-000000000001",
    uid: "alice",
    provider: "local",
    profile: "user",
    roles: ["user"],
    givenname: "Alice",
    sn: "Example",
    displayName: "Alice",
    mail: null,
    avatarHash: null,
    ipa: null,
    accountExpires: null,
    lastLoginLocal: null,
    memberofGroup: [],
    memberofGroupIds: [],
    manages: [],
    managesGroupIds: [],
  },
};
const summary: BaseSummary = {
  id: `cloud:users:${actor.user.id}`,
  name: "alice",
  area: "cloud",
  kind: "users",
  status: "existing",
  reason: null,
  indexEnabled: false,
  versioningEnabled: false,
};
const node = (path: string, directory = false): Node => ({
  root: "cloud",
  path,
  directory,
  size: 3,
  modified: "2026-09-19T10:00:00Z",
  uid: 1000,
  gid: 1000,
  mode: directory ? "0700" : "0600",
});

suite("share authority, public privacy and durable inbox budgets", () => {
  let binding: Binding;
  let denied = false;
  let stableIds = false;
  let currentItemId: string | undefined;
  let admin = false;
  let inactiveCreator = false;
  let missingReceipts = false;
  let loseCommit = false;
  let loseCreate = false;
  let execution: ExecutionIdentity | null = null;
  const archiveExecutions: Array<ExecutionIdentity | null> = [];
  const keys = new Map<string, string>();
  const createRequests: Array<{ key: string; options: WriteOptions; execution: ExecutionIdentity | null }> = [];
  let commitCalls = 0;
  let commitResultPatch: Partial<Node> | null = null;
  let authorizationCalls = 0;
  const validatedTargets: Array<{ target: string; path: string; root: string; server: string }> = [];
  const deniedPaths = new Set<string>();
  const listCalls: Array<{ path: string | null; after: string | null }> = [];
  const sessions = new Map<string, Session>();
  const config = {
    activityRetentionDays: 365,
    url: "http://filegate.test:4000",
    token: "test",
    tokenConfigured: true,
    unreadable: false,
    cloud: {
      enabled: true,
      root: "cloud",
      prefix: "",
      homes: "home",
      groups: "groups",
      archive: "archive",
      autoCreate: false,
      autoArchive: true,
    },
    freeipa: { autoCreate: false, enabled: false, root: "freeipa", prefix: "", homes: "home", groups: "groups", archive: "archive" },
    collabora: { url: "", internalUrl: "", wopiOrigin: "", documentFormat: "odf" as const },
  };
  const transport: typeof fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const path = url.pathname;
      if (path === "/v1/roots/cloud" && (!init?.method || init.method === "GET")) return Response.json({ available: 1e9 });
      if (path.endsWith("/entries")) {
        listCalls.push({ path: url.searchParams.get("path"), after: url.searchParams.get("after") });
        return Response.json({ items: [node("home/alice/Docs/public.txt"), node("home/alice/Docs/private.txt")], next: "next-page" });
      }
      if (path === "/v1/downloads/archives") {
        const identity = new Headers(init?.headers).get("X-Filegate-Execution");
        archiveExecutions.push(identity ? JSON.parse(identity) : null);
        return Response.json({ url: "http://filegate.test/direct/archive", expires: "2099-01-01T00:00:00Z", manifest: { items: [] } });
      }
      if (path.endsWith("/downloads/direct"))
        return Response.json({ url: "http://filegate.test/direct/read", expires: "2099-01-01T00:00:00Z" });
      if (path.endsWith("/sessions") && init?.method === "POST") {
        const {
          path,
          size,
          idempotencyKey,
          expiresIn: _expires,
          allowAbort: _abort,
          ...options
        } = JSON.parse(String(init.body)) as WriteOptions & {
          path: string;
          size: number;
          idempotencyKey: string;
          expiresIn?: number;
          allowAbort?: boolean;
        };
        const identity = new Headers(init.headers).get("X-Filegate-Execution");
        const scope: ExecutionIdentity | null = identity ? JSON.parse(identity) : null;
        createRequests.push({ key: idempotencyKey, options, execution: scope });
        let session = sessions.get(keys.get(idempotencyKey) ?? "");
        if (
          session &&
          (session.path !== path ||
            session.size !== size ||
            !sameUploadOptions(session.options, options) ||
            !sameUploadExecution(session.execution ?? null, scope))
        )
          return Response.json({ code: "conflict", error: "changed binding" }, { status: 409 });
        if (!session) {
          const id = randomUUID();
          session = {
            id,
            root: "cloud",
            path,
            size,
            chunkSize: 8 * 1024 * 1024,
            received: size,
            expires: new Date(Date.now() + 86_400_000).toISOString(),
            uploadedSegments: size ? 1 : 0,
            state: "open",
            options,
            ...(scope ? { execution: scope } : {}),
          };
          sessions.set(id, session);
          keys.set(idempotencyKey, id);
        }
        if (loseCreate) throw new Error("lost create response");
        return Response.json({
          session,
          ...(session.state === "open"
            ? {
                lease: {
                  url: `http://filegate.test/direct/${session.id}`,
                  expires: new Date(Date.now() + 300000).toISOString(),
                  operations: ["write", "abort", "status"],
                },
              }
            : {}),
        });
      }
      const match = path.match(/\/sessions\/([^/]+)(?:\/(lease|commit))?$/);
      if (match) {
        const session = sessions.get(match[1]!);
        if (!session || missingReceipts) return Response.json({ code: "not_found", error: "not_found" }, { status: 404 });
        const identity = new Headers(init?.headers).get("X-Filegate-Execution");
        if (JSON.stringify(session.execution ?? null) !== JSON.stringify(identity ? JSON.parse(identity) : null))
          return Response.json({ code: "forbidden", error: "execution" }, { status: 403 });
        if (match[2] === "lease")
          return Response.json({ url: "http://filegate.test/direct/renewed", expires: session.expires, operations: ["write"] });
        if (match[2] === "commit") {
          commitCalls++;
          session.state = "committed";
          session.result = { ...node(session.path), size: session.size, ...commitResultPatch };
          if (loseCommit) throw new Error("lost commit response");
          return Response.json(session.result);
        }
        if (init?.method === "DELETE") {
          session.state = "aborted";
          return new Response(null, { status: 204 });
        }
        return Response.json(session);
      }
      return Response.json({ code: "unexpected", error: path }, { status: 500 });
    },
    { preconnect: fetch.preconnect },
  );
  const filegate = connectFilegate(config, transport);
  const authorize = async (_actor: RequestActor, _baseId: string, path: string, directory = false): Promise<SharingAccess> => {
    authorizationCalls++;
    if (denied || deniedPaths.has(path)) throw new FilesError("forbidden", 403);
    return {
      root: execution ? filegate.root("cloud").as(execution) : filegate.root("cloud"),
      info: { stableIds },
      target: path ? `home/alice/${path}` : "home/alice",
      relative: path,
      node: { ...node(path ? `home/alice/${path}` : "home/alice", directory), id: currentItemId },
      inspection: { binding, summary, candidate: { ...binding, name: "alice" } },
      state: { config, unix: null, self: { user: { id: actor.user.id, username: "alice" } } },
    };
  };
  const makeService = () =>
    createSharingService({
      authorized: authorize,
      readOnlyAuthorized: (actor, baseId, path) => authorize(actor, baseId, path, path === "Inbox"),
      displayNames: async (rows) => rows.map((row) => ({ ...row, displayName: "Current Alice" })),
      shareAuthority: async () => {},
      guardShare: (current) => current,
      async writableParent(requestActor, baseId, path) {
        const current = await authorize(requestActor, baseId, path.split("/").slice(0, -1).join("/"), true);
        return { ...current, relative: path };
      },
      executionFor: () => execution,
      async requireAdmin() {
        if (!admin) throw new FilesError("forbidden", 403);
      },
      async actorUserId(requestActor) {
        if (requestActor.kind !== "user") throw new FilesError("forbidden", 403);
        return requestActor.user.id;
      },
      async creatorActor() {
        if (inactiveCreator) throw new AccountIdentityError("identity_unavailable");
        return filesActor(actor);
      },
      async validateUploadTarget(current, path) {
        validatedTargets.push({ target: current.target, path, root: current.root.name, server: current.state.config.url });
        if (denied) throw new FilesError("forbidden", 403);
      },
      bindings,
      readConfiguration: async () => config,
      connect: () => filegate,
      publicOrigin: async () => "https://cloud.test",
      ownershipFor: () => ({ mode: "0600" }),
    });
  const service = makeService();
  const create = (overrides: Partial<Parameters<typeof service.createShare>[1]> = {}) =>
    service.createShare(testCall(actor), {
      baseId: summary.id,
      kind: "inbox",
      folder: "Inbox",
      title: "Inbox",
      expiresIn: "unlimited",
      maxFileSize: 10,
      maxTotalSize: 10,
      ...overrides,
    });
  const token = (share: { url: string | null }) => share.url!.split("/").at(-1)!;
  beforeAll(async () => {
    await assertPrivateDatabase();
    await sql`CREATE SCHEMA IF NOT EXISTS auth`.simple();
    await sql`CREATE TABLE IF NOT EXISTS auth.access(id uuid PRIMARY KEY DEFAULT gen_random_uuid())`.simple();
    await sql`CREATE TABLE IF NOT EXISTS auth.users(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),uid text,provider text,profile text,status text NOT NULL DEFAULT 'active',is_admin boolean,account_expires timestamptz)`.simple();
    await migrate();
    await migrateAudit();
    await sql`INSERT INTO auth.users(id,uid,provider,profile,is_admin) VALUES(${actor.user.id}::uuid,'alice','local','user',false) ON CONFLICT DO NOTHING`;
  });
  beforeEach(async () => {
    await sql`TRUNCATE filesv2.bases,filesv2.activity,filesv2.share_access,filesv2.share_access_daily,audit.events CASCADE`;
    binding = (
      await bindings.claim({
        area: "cloud",
        kind: "users",
        identity_id: actor.user.id,
        identity_name: "alice",
        root: "cloud",
        path: "home/alice",
        uid_number: null,
        gid_number: null,
      })
    )[0]!;
    denied = false;
    stableIds = false;
    currentItemId = undefined;
    admin = false;
    inactiveCreator = false;
    missingReceipts = false;
    loseCommit = false;
    loseCreate = false;
    execution = null;
    keys.clear();
    createRequests.length = 0;
    archiveExecutions.length = 0;
    commitCalls = 0;
    commitResultPatch = null;
    authorizationCalls = 0;
    validatedTargets.length = 0;
    sessions.clear();
    deniedPaths.clear();
    listCalls.length = 0;
    config.url = "http://filegate.test:4000";
  });
  test("public service paths account for page views, released downloads and failed passwords only", async () => {
    const context = { network: "192.0.2.231", client: "chrome" as const };
    const share = await create({ kind: "download", paths: ["Docs/public.txt"] });
    await service.publicShare(token(share), "download", {}, undefined, context);
    await service.publicShareDownload(token(share), "Docs/public.txt", undefined, context);
    await service.publicShareArchive(token(share), undefined, context);
    await service.listShares(testCall(actor));
    const [count] = await sql`SELECT sum(pages)::int AS pages,sum(downloads)::int AS downloads,
      sum(password_failed)::int AS password_failed FROM filesv2.share_access WHERE share_id=${share.id}::uuid`;
    expect(count).toEqual({ pages: 1, downloads: 2, password_failed: 0 });
    expect(
      await sql<
        { network: string; client: string }[]
      >`SELECT DISTINCT network,client FROM filesv2.share_access WHERE share_id=${share.id}::uuid`,
    ).toEqual([{ network: "192.0.2.0/24", client: "chrome" }]);
    const locked = await create({ password: "fictional correct passphrase" });
    await expect(service.unlockShare(token(locked), "inbox", "incorrect password", context)).rejects.toMatchObject({
      code: "share_password_invalid",
    });
    const [failure] = await sql`SELECT sum(pages)::int AS pages,sum(downloads)::int AS downloads,
      sum(password_failed)::int AS password_failed FROM filesv2.share_access WHERE share_id=${locked.id}::uuid`;
    expect(failure).toEqual({ pages: 0, downloads: 0, password_failed: 1 });
    denied = true;
    await expect(service.publicShareDownload(token(share), "Docs/public.txt", undefined, context)).rejects.toThrow();
    const [unchanged] = await sql`SELECT sum(downloads)::int AS downloads FROM filesv2.share_access WHERE share_id=${share.id}::uuid`;
    expect(unchanged?.downloads).toBe(2);
  });

  test("hashes links, reveals their URL once, and keeps internal notes private", async () => {
    const share = await create({ note: "internal secret", publicNote: "hello visitors" });
    const saved = await shares.get(share.id);
    expect(saved?.target_snapshots).toEqual([{ path: "home/alice/Inbox", directory: true, itemId: null }]);
    const [stored] = await sql`SELECT jsonb_typeof(target_snapshots) AS snapshots_type,jsonb_typeof(items) AS items_type
      FROM filesv2.shares WHERE id=${share.id}::uuid`;
    expect(stored).toEqual({ snapshots_type: "array", items_type: "array" });
    expect(saved?.token_hash).toBe(shareTokenHash(token(share)));
    expect(JSON.stringify(saved)).not.toContain(token(share));
    expect((await service.listShares(testCall(actor))).items[0]?.url).toBeNull();
    expect((await service.publicShare(token(share), "inbox")).note).toBe("hello visitors");
    const privateOnly = await create({ note: "old internal secret" });
    expect((await service.publicShare(token(privateOnly), "inbox")).note).toBeNull();
  });
  test("migrates existing bearer links to hashes without breaking their tokens", async () => {
    const share = await create();
    const secret = token(share);
    await sql`ALTER TABLE filesv2.shares ADD COLUMN token TEXT`;
    await sql`ALTER TABLE filesv2.shares ALTER COLUMN token_hash DROP NOT NULL`;
    await sql`UPDATE filesv2.shares SET token=${secret},token_hash=NULL WHERE id=${share.id}::uuid`;
    await migrateSharing();
    expect((await shares.byToken(secret))?.id).toBe(share.id);
    expect(
      await sql`SELECT column_name FROM information_schema.columns WHERE table_schema='filesv2' AND table_name='shares' AND column_name='token'`,
    ).toHaveLength(0);
  });
  test("owners can list and revoke after losing access; other readers cannot manage their links", async () => {
    const share = await create();
    denied = true;
    await expect(service.publicShare(token(share), "inbox")).rejects.toMatchObject({ code: "not_found" });
    expect((await service.listShares(testCall(actor))).items).toHaveLength(1);
    const stranger: RequestActor = { ...actor, user: { ...actor.user, id: randomUUID() } };
    expect((await service.listShares(testCall(stranger))).items).toHaveLength(0);
    await expect(service.revokeShare(testCall(stranger), { id: share.id })).rejects.toMatchObject({ code: "not_found" });
    expect((await service.revokeShare(testCall(actor), { id: share.id })).state).toBe("revoked");
  });
  test("inactive creators are hidden and admin list/revoke is independent of file access", async () => {
    const share = await create();
    inactiveCreator = true;
    await expect(service.publicShare(token(share), "inbox")).rejects.toMatchObject({ code: "not_found" });
    await expect(service.listShares(testCall(actor), { admin: true })).rejects.toMatchObject({ code: "forbidden" });
    admin = true;
    denied = true;
    expect((await service.listShares(testCall(actor), { admin: true })).items).toHaveLength(1);
    expect((await service.revokeShare(testCall(actor), { id: share.id, admin: true })).state).toBe("revoked");
  });
  test.each(["array", "legacy"] as const)(
    "item filtering precedes 50-row pagination for %s snapshots and keeps own management bounded",
    async (representation) => {
      await Promise.all(
        Array.from({ length: 51 }, (_, i) =>
          create({ kind: "download", paths: ["Docs/file.txt"], title: `Match ${i}`, expiresIn: "unlimited" }),
        ),
      );
      await Promise.all(
        Array.from({ length: 51 }, (_, i) =>
          create({ kind: "download", paths: ["Other/file.txt"], title: `Other ${i}`, expiresIn: "unlimited" }),
        ),
      );
      if (representation === "legacy") await sql`UPDATE filesv2.shares SET target_snapshots=NULL`;
      const input = { baseId: summary.id, path: "Docs/file.txt" };
      const first = await service.listShares(testCall(actor), input);
      expect(first.items).toHaveLength(50);
      expect(first.items.every((row) => row.title.startsWith("Match") && row.managementMode === "creator")).toBe(true);
      expect(first.items.every((row) => row.createdBy === "Current Alice" && row.url === null)).toBe(true);
      const second = await service.listShares(testCall(actor), { ...input, after: first.next! });
      expect(second.items).toHaveLength(1);
      expect(second.next).toBeNull();
      expect(new Set([...first.items, ...second.items].map((row) => row.id)).size).toBe(51);
      const stranger: RequestActor = { ...actor, user: { ...actor.user, id: randomUUID() } };
      // the one on the second page opens by its own address, for its creator alone and without its secret link
      const later = second.items[0]!.id;
      expect(await service.ownShare(testCall(actor), later)).toMatchObject({ id: later, url: null });
      await expect(service.ownShare(testCall(stranger), later)).rejects.toMatchObject({ code: "not_found" });
      await expect(service.ownShare(testCall(actor), "no-share")).rejects.toMatchObject({ code: "not_found" });
      expect((await service.listShares(testCall(stranger), input)).items).toEqual([]);
      denied = true;
      await expect(service.listShares(testCall(actor), input)).rejects.toMatchObject({ code: "forbidden" });
      expect((await service.listShares(testCall(actor))).items).toHaveLength(50);
    },
  );
  test("item links use fresh stable identity, and never a replaced item or a rebound server", async () => {
    stableIds = true;
    currentItemId = "stable-file";
    const link = await create({ kind: "download", paths: ["Docs/old.txt"], expiresIn: "unlimited" });
    expect((await service.listShares(testCall(actor), { baseId: summary.id, path: "Moved/new.txt" })).items.map((row) => row.id)).toEqual([
      link.id,
    ]);
    currentItemId = "replacement";
    expect((await service.listShares(testCall(actor), { baseId: summary.id, path: "Docs/old.txt" })).items).toEqual([]);
    stableIds = false;
    expect((await service.listShares(testCall(actor), { baseId: summary.id, path: "Docs/old.txt" })).items.map((row) => row.id)).toEqual([
      link.id,
    ]);
    config.url = "http://replacement.test";
    expect((await service.listShares(testCall(actor), { baseId: summary.id, path: "Docs/old.txt" })).items).toEqual([]);
    config.url = "http://filegate.test:4000";
    await sql`UPDATE filesv2.shares SET base_path='home/old-alice' WHERE id=${link.id}::uuid`;
    expect((await service.listShares(testCall(actor), { baseId: summary.id, path: "Docs/old.txt" })).items).toEqual([]);
  });
  test("item administration is server-selected and every administrator revoke checks administration again", async () => {
    const link = await create({ kind: "download", paths: ["Docs/file.txt"], expiresIn: "unlimited" });
    const stranger: RequestActor = { ...actor, user: { ...actor.user, id: randomUUID() } };
    await sql`INSERT INTO auth.users(id,uid,provider,profile,is_admin)
      VALUES(${stranger.user.id}::uuid,'administrator','local','user',true)`;
    admin = true;
    const page = await service.listShares(testCall(stranger), { baseId: summary.id, path: "Docs/file.txt" });
    expect(page.items).toMatchObject([{ id: link.id, managementMode: "admin", createdBy: "Current Alice", url: null }]);
    admin = false;
    await expect(service.revokeShare(testCall(stranger), { id: link.id, admin: true })).rejects.toMatchObject({ code: "forbidden" });
    await expect(service.revokeShare(testCall(stranger), { id: link.id })).rejects.toMatchObject({ code: "not_found" });
    admin = true;
    expect((await service.revokeShare(testCall(stranger), { id: link.id, admin: true })).state).toBe("revoked");
  });
  test("inbox item filtering requires the current folder and rejects incomplete scope inputs", async () => {
    const link = await create({ kind: "inbox", folder: "Inbox", expiresIn: "unlimited" });
    expect((await service.listShares(testCall(actor), { baseId: summary.id, path: "Inbox" })).items.map((row) => row.id)).toEqual([
      link.id,
    ]);
    expect((await service.listShares(testCall(actor), { baseId: summary.id, path: "Inbox/file.txt" })).items).toEqual([]);
    await expect(service.listShares(testCall(actor), { baseId: summary.id })).rejects.toMatchObject({ code: "invalid_path" });
    await expect(service.listShares(testCall(actor), { path: "Inbox" })).rejects.toMatchObject({ code: "invalid_path" });
  });
  test("quota reservation is atomic across concurrent requests and rejects unsafe sizes", async () => {
    const share = await create();
    const results = await Promise.allSettled([
      service.publicInboxUpload(token(share), { idempotencyKey: randomUUID(), name: "a", size: 6 }),
      service.publicInboxUpload(token(share), { idempotencyKey: randomUUID(), name: "b", size: 6 }),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    await expect(
      service.publicInboxUpload(token(share), { idempotencyKey: randomUUID(), name: "c", size: Number.MAX_SAFE_INTEGER + 1 }),
    ).rejects.toBeDefined();
    await expect(service.publicInboxUpload(token(share), { idempotencyKey: randomUUID(), name: "c", size: 11 })).rejects.toMatchObject({
      code: "inbox_file_limit",
    });
  });
  test("lost commit responses reconcile once, and completed bytes never become free again", async () => {
    const share = await create();
    const opened = await service.publicInboxUpload(token(share), { idempotencyKey: randomUUID(), name: "a", size: 6 });
    loseCommit = true;
    expect(await service.publicInboxCommit(token(share), opened.id)).toEqual({ name: "a", size: 6 });
    expect(await service.publicInboxCommit(token(share), opened.id)).toEqual({ name: "a", size: 6 });
    expect(commitCalls).toBe(1);
    await expect(service.publicInboxUpload(token(share), { idempotencyKey: randomUUID(), name: "b", size: 6 })).rejects.toMatchObject({
      code: "inbox_total_limit",
    });
    await service.revokeShare(testCall(actor), { id: share.id });
    expect(await service.publicInboxCommit(token(share), opened.id)).toEqual({ name: "a", size: 6 });
  });
  test("missing receipts retain reservations and are visible to admins", async () => {
    const share = await create();
    const opened = await service.publicInboxUpload(token(share), { idempotencyKey: randomUUID(), name: "a", size: 10 });
    missingReceipts = true;
    await service.publicInboxAbort(token(share), opened.id);
    expect((await uploads.getForShare(opened.id, share.id))?.state).toBe("open");
    await expect(service.publicInboxUpload(token(share), { idempotencyKey: randomUUID(), name: "b", size: 1 })).rejects.toMatchObject({
      code: "inbox_total_limit",
    });
    admin = true;
    expect((await service.adminUploadReservations(testCall(actor))).items[0]?.error).toBe("receipt_unknown");
  });
  test("a legacy Filegate reservation without a server address stays unresolved even when the configuration is empty", async () => {
    const share = await create();
    const opened = await service.publicInboxUpload(token(share), { idempotencyKey: randomUUID(), name: "a", size: 10 });
    await sql`UPDATE filesv2.uploads SET server_url='' WHERE id=${opened.id}`;
    config.url = "";
    sessions.values().next().value!.state = "expired";
    expect(await service.reconcileInboxUploads()).toEqual({ processed: 1, unresolved: 1 });
    expect(await uploads.getForShare(opened.id, share.id)).toMatchObject({ state: "open", error_code: "storage_changed" });
    await expect(service.publicInboxCommit(token(share), opened.id)).rejects.toMatchObject({ code: "upload_uncertain" });
    expect(commitCalls).toBe(0);
  });
  test("expired receipts release their reservation even after link revocation", async () => {
    const share = await create();
    const opened = await service.publicInboxUpload(token(share), { idempotencyKey: randomUUID(), name: "a", size: 10 });
    sessions.values().next().value!.state = "expired";
    await service.revokeShare(testCall(actor), { id: share.id });
    await service.reconcileInboxUploads();
    expect((await uploads.getForShare(opened.id, share.id))?.state).toBe("expired");
  });
  test("a committed receipt without its result leaves quota and history open", async () => {
    const share = await create();
    const opened = await service.publicInboxUpload(token(share), { idempotencyKey: randomUUID(), name: "a", size: 10 });
    sessions.values().next().value!.state = "committed";
    await expect(service.publicInboxCommit(token(share), opened.id)).rejects.toMatchObject({ code: "upload_changed" });
    expect((await uploads.getForShare(opened.id, share.id))?.state).toBe("open");
    expect((await sql`SELECT state FROM filesv2.activity WHERE upload_id=${opened.id}`)[0]?.state).toBe("pending");
    expect(commitCalls).toBe(0);
  });
  test("backend and session path changes fail closed without releasing quota", async () => {
    const share = await create();
    const opened = await service.publicInboxUpload(token(share), { idempotencyKey: randomUUID(), name: "a", size: 10 });
    sessions.values().next().value!.path = "home/bob/a";
    await expect(service.publicInboxCommit(token(share), opened.id)).rejects.toMatchObject({ code: "upload_changed" });
    expect(commitCalls).toBe(0);
    config.url = "http://other-backend.test";
    await expect(service.publicInboxCommit(token(share), opened.id)).rejects.toMatchObject({ code: "upload_changed" });
    expect(commitCalls).toBe(0);
  });
  test("name listings include only completed uploads to this inbox, with private default", async () => {
    const first = await create({ showUploadNames: true });
    const second = await create();
    const opened = await service.publicInboxUpload(token(first), { idempotencyKey: randomUUID(), name: "received.txt", size: 3 });
    expect((await service.publicShare(token(first), "inbox")).uploadedNames).toEqual([]);
    await service.publicInboxCommit(token(first), opened.id);
    expect((await service.publicShare(token(first), "inbox")).uploadedNames).toEqual(["received.txt"]);
    expect((await service.publicShare(token(second), "inbox")).uploadedNames).toEqual([]);
    // a continuation names no upload: it is sealed for its inbox, and an upload's ID or another inbox's cursor does not open
    const own = sealCursor({ after: opened.id }, JSON.stringify(["inbox", first.id]));
    expect((await service.publicShare(token(first), "inbox", { after: own })).uploadedNames).toEqual([]);
    for (const after of [opened.id, sealCursor({ after: opened.id }, JSON.stringify(["inbox", second.id]))])
      await expect(service.publicShare(token(first), "inbox", { after })).rejects.toMatchObject({ code: "cursor_invalid" });
  });
  test("shared folder pages filter unreadable children and reject paths outside the selection", async () => {
    const share = await create({ kind: "download", paths: ["Docs"] });
    deniedPaths.add("Docs/private.txt");
    const page = await service.publicShare(token(share), "download", { path: "Docs" });
    expect(page.items.map((item) => item.name)).toEqual(["public.txt"]);
    // the continuation is sealed: it shows nothing of the storage's own, and continues only this share's folder
    expect(page.next).toStartWith("c1.");
    expect(page.next).not.toContain("next-page");
    await service.publicShare(token(share), "download", { path: "Docs", after: page.next! });
    expect(listCalls.at(-1)).toEqual({ path: "home/alice/Docs", after: "next-page" });
    await expect(service.publicShare(token(share), "download", { path: "Docs", after: "old-page" })).rejects.toMatchObject({
      code: "cursor_invalid",
    });
    const other = await create({ kind: "download", paths: ["Docs"] });
    await expect(service.publicShare(token(other), "download", { path: "Docs", after: page.next! })).rejects.toMatchObject({
      code: "cursor_invalid",
    });
    expect((await service.publicShareDownload(token(share), "Docs/public.txt")).method).toBe("GET");
    await expect(service.publicShareDownload(token(share), "Docs/private.txt")).rejects.toMatchObject({ code: "forbidden" });
    await expect(service.publicShare(token(share), "download", { path: "Other" })).rejects.toMatchObject({ code: "not_found" });
  });
  test("lists the items of active download shares only, for the review of a remembered change", async () => {
    const docs = await create({ kind: "download", paths: ["Docs"] });
    await create({ kind: "inbox", folder: "Inbox" });
    const revoked = await create({ kind: "download", paths: ["Old"] });
    await service.revokeShare(testCall(actor), { id: revoked.id });
    const expired = await create({ kind: "download", paths: ["Expired"] });
    await sql`UPDATE filesv2.shares SET expires_at=now() - interval '1 minute' WHERE id=${expired.id}::uuid`;
    expect(await shares.activeDownloadItems(binding.id)).toEqual([["Docs"]]);
    await service.revokeShare(testCall(actor), { id: docs.id });
    expect(await shares.activeDownloadItems(binding.id)).toEqual([]);
  });
  test("share pagination exposes every row once and an aborted recovery tick does no work", async () => {
    await Promise.all(Array.from({ length: 51 }, (_, i) => create({ title: `Share ${i}` })));
    const first = await service.listShares(testCall(actor));
    expect(first.items).toHaveLength(50);
    expect(first.next).not.toBeNull();
    const second = await service.listShares(testCall(actor), { after: first.next! });
    expect(second.items).toHaveLength(1);
    expect(second.next).toBeNull();
    expect(new Set([...first.items, ...second.items].map((item) => item.id)).size).toBe(51);
    expect(await service.reconcileInboxUploads({ signal: AbortSignal.abort() })).toEqual({ processed: 0, unresolved: 0 });
  });
  test("successful but mismatched commit results never complete an inbox reservation", async () => {
    const mismatches: Partial<Node>[] = [
      { root: "other" },
      { path: "home/bob/a" },
      { size: 4 },
      { directory: true },
      { path: "home/alice/Inbox/.." },
    ];
    for (const mismatch of mismatches) {
      const share = await create();
      const opened = await service.publicInboxUpload(token(share), { idempotencyKey: randomUUID(), name: "a", size: 3 });
      commitResultPatch = mismatch;
      await expect(service.publicInboxCommit(token(share), opened.id)).rejects.toMatchObject({ code: "upload_changed" });
      const stored = await uploads.getForShare(opened.id, share.id);
      expect(stored?.state).toBe("open");
      expect(stored?.result).toBeNull();
      expect(stored?.error_code).toBe("receipt_unknown");
    }
  });
  test("renewal and commit validate the leaf on their original authorization snapshot", async () => {
    const share = await create();
    const opened = await service.publicInboxUpload(token(share), { idempotencyKey: randomUUID(), name: "a", size: 3 });
    validatedTargets.length = 0;
    let before = authorizationCalls;
    await service.publicInboxLease(token(share), opened.id);
    expect(authorizationCalls - before).toBe(1);
    before = authorizationCalls;
    await service.publicInboxCommit(token(share), opened.id);
    expect(authorizationCalls - before).toBe(1);
    expect(validatedTargets).toEqual([
      { target: "home/alice/Inbox", path: "Inbox/a", root: "cloud", server: "http://filegate.test:4000" },
      { target: "home/alice/Inbox", path: "Inbox/a", root: "cloud", server: "http://filegate.test:4000" },
    ]);
  });
  test("lost create responses replay the durable key after restart without reserving quota twice", async () => {
    const share = await create();
    const input = { idempotencyKey: randomUUID(), name: "a", size: 10 };
    loseCreate = true;
    await expect(service.publicInboxUpload(token(share), input)).rejects.toThrow("lost create response");
    const reservation = await uploads.getForShare(input.idempotencyKey, share.id);
    expect(reservation?.filegate_session_id).toBeNull();
    const [activity] = await sql`SELECT id FROM filesv2.activity WHERE upload_id=${input.idempotencyKey}`;
    expect(reservation?.write_options).toEqual({
      onConflict: "rename",
      ownership: { mode: "0600" },
      metadata: { activity: activity!.id },
    });
    expect(sessions.size).toBe(1);
    loseCreate = false;
    const restarted = makeService();
    await restarted.reconcileInboxUploads();
    const opened = await restarted.publicInboxUpload(token(share), input);
    expect(opened.state).toBe("open");
    expect(opened.url).toBeDefined();
    expect(opened.id).toBe(input.idempotencyKey);
    expect(sessions.size).toBe(1);
    expect(createRequests.map((request) => request.key)).toEqual([input.idempotencyKey, input.idempotencyKey]);
    await expect(restarted.publicInboxUpload(token(share), { ...input, name: "changed" })).rejects.toMatchObject({
      code: "upload_changed",
    });
    await expect(restarted.publicInboxUpload(token(share), { ...input, idempotencyKey: randomUUID() })).rejects.toMatchObject({
      code: "inbox_total_limit",
    });
  });
  test("terminal create replay has no lease and records committed quota exactly once", async () => {
    const share = await create();
    const input = { idempotencyKey: randomUUID(), name: "a", size: 10 };
    loseCreate = true;
    await expect(service.publicInboxUpload(token(share), input)).rejects.toThrow();
    const session = sessions.values().next().value!;
    session.state = "committed";
    session.result = { ...node(session.path), size: 10 };
    loseCreate = false;
    const replayed = await makeService().publicInboxUpload(token(share), input);
    expect(replayed.state).toBe("committed");
    expect(replayed.url).toBeUndefined();
    expect(await service.publicInboxCommit(token(share), input.idempotencyKey)).toEqual({ name: "a", size: 10 });
    expect(commitCalls).toBe(0);
    expect(sessions.size).toBe(1);
    expect((await uploads.getForShare(input.idempotencyKey, share.id))?.state).toBe("committed");
  });
  test("create recovery requires the original current execution and stops after receipt retention", async () => {
    execution = { uid: 1001, gid: 1002, groups: [1003] };
    const share = await create();
    const input = { idempotencyKey: randomUUID(), name: "a", size: 10 };
    loseCreate = true;
    await expect(service.publicInboxUpload(token(share), input)).rejects.toThrow();
    loseCreate = false;
    execution = { uid: 1001, gid: 1002, groups: [1004] };
    await service.reconcileInboxUploads();
    expect(createRequests).toHaveLength(1);
    execution = { uid: 1001, gid: 1002, groups: [1003] };
    await sql`UPDATE filesv2.uploads SET created_at=now()-interval '7 days' WHERE id=${input.idempotencyKey}`;
    await service.reconcileInboxUploads();
    expect(createRequests).toHaveLength(1);
    expect((await uploads.getForShare(input.idempotencyKey, share.id))?.state).toBe("open");
  });
  test("revoking an inbox prevents create replay but known scoped terminal receipts still reconcile", async () => {
    execution = { uid: 1001, gid: 1002, groups: [1003] };
    const share = await create();
    const input = { idempotencyKey: randomUUID(), name: "a", size: 10 };
    loseCreate = true;
    await expect(service.publicInboxUpload(token(share), input)).rejects.toThrow();
    loseCreate = false;
    await service.revokeShare(testCall(actor), { id: share.id });
    await service.reconcileInboxUploads();
    expect(createRequests).toHaveLength(1);
    const session = sessions.values().next().value!;
    await uploads.attachSession(input.idempotencyKey, session);
    session.state = "expired";
    execution = null;
    await service.reconcileInboxUploads();
    expect((await uploads.getForShare(input.idempotencyKey, share.id))?.state).toBe("expired");
  });
  test("concurrent replays reserve once and aborted replay remains terminal", async () => {
    const share = await create();
    const input = { idempotencyKey: randomUUID(), name: "a", size: 10 };
    const [first, second] = await Promise.all([
      service.publicInboxUpload(token(share), input),
      service.publicInboxUpload(token(share), input),
    ]);
    expect(first.id).toBe(second.id);
    expect(sessions.size).toBe(1);
    await service.publicInboxAbort(token(share), first.id);
    const replay = await service.publicInboxUpload(token(share), input);
    expect(replay.state).toBe("aborted");
    expect(replay.url).toBeUndefined();
    expect((await service.publicInboxUpload(token(share), { ...input, idempotencyKey: randomUUID() })).state).toBe("open");
  });
  test("public ZIP leases carry creator execution without prewalking the shared tree", async () => {
    execution = { uid: 1001, gid: 1002, groups: [1003] };
    const share = await create({ kind: "download", paths: ["Docs"] });
    expect((await service.publicShareArchive(token(share))).method).toBe("POST");
    expect(archiveExecutions).toEqual([execution]);
    expect(listCalls).toHaveLength(0);
  });
});
