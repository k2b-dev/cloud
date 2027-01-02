import { afterAll, beforeAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { getProcessSync, type ProcessSync, sql, startProcessSync } from "@k2b/cloud";
import { type CapabilityExecutionContext, type CloudRuntime, UniversalSearchDataSchema, UserSchema } from "@k2b/cloud/contracts";
import type { AppEventEnvelope } from "@k2b/cloud/events";
import { type AuthContext, createPermissionContext, type Principal, type RequestActor, resolveDisplayNames } from "@k2b/cloud/server";
import { accountIdentities, previews, secrets } from "@k2b/cloud/services";
import { type ExecutionIdentity, Filegate, FilegateError, type Node, type WriteOptions } from "@k2b/filegate";
import { Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import { createEmptyAccessBasis } from "../../../../../../scripts/fixtures/access-basis";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { migrate as migrateAudit } from "../../../core/src/migrate/core/audit";
import { migrateGroupLabels } from "../../../core/src/migrate/core/group-labels";
import { migratePosix } from "../../../core/src/migrate/core/posix";
import { testAuthority, testCall } from "../../test/files-call";
import { assertPrivateDatabase } from "../../test/private-database";
import { filegateErrorCode } from "../api/filegate-error";
import { filesCapabilities } from "../capabilities";
import { bindings } from "../data/bases";
import { recent } from "../data/marks";
import { operations, ROOT_LOCK_WAIT_MS, withRootLock, withUploadLock } from "../data/operations";
import { persistedEntryRefId, resolveEntryRefId, resolveEntryRefIds } from "../data/references";
import { markdownRevision } from "../document-assets";
import type { DocumentFormat } from "../documents";
import { migrate } from "../migrate";
import { entryRefId, stableEntryRefId } from "../resource-ref";
import { createFilesService, FilesError, filesService } from ".";
import { systemCall } from "./activity";
import { connectFilegate } from "./filegate-facade";
import { createTemplateService } from "./templates";

const suite = suiteFor("database", "nats");
/** The statements of the start page's favorites and recent entries (`startMarks`), pinned. */
const START_MARKS_STATEMENTS = 15;
/** The statements of one trash page (`trash`), pinned: they do not grow with the entries it lists. */
const TRASH_PAGE_STATEMENTS = 14;
/** The statements of one page of the person's shares (`listShares`), pinned: they do not grow with the shares. */
const SHARE_PAGE_STATEMENTS = 13;
suite("Files service and durable bindings", () => {
  let processSync: ProcessSync | undefined;
  const nodes = new Map<string, Node>();
  const defaults = new Map<string, unknown>();
  let lostMoveResponse = false;
  let failMove = false;
  let leases = 0;
  const mkdirRequests: string[] = [];
  let beforeMkdir: ((root: string, path: string) => void) | undefined;
  const downloadRequests: unknown[] = [];
  let sessionCounter = 0;
  let versionCounter = 0;
  let nodeRevisionCounter = 0;
  let directCounter = 0;
  let afterSegment: (() => void) | undefined;
  let afterSessionRead: (() => void) | undefined;
  let beforeDirectPublish: (() => void) | undefined;
  const directRequests: Array<{ root: string; path: string; precondition?: { ifMatch?: string; ifNoneMatch?: boolean } }> = [];
  let ipaIndexed = false;
  let stableIds = false;
  const executions: Array<{ source: unknown; target: unknown; operation: string }> = [];
  const versions = new Map<
    string,
    Array<{
      id: string;
      fileId: string;
      created: string;
      size: number;
      pinned: boolean;
      metadata?: Record<string, unknown>;
      copyMode: string;
      content: string;
    }>
  >();
  const archives: Array<Array<{ root: string; path: string; archivePath: string }>> = [];
  let lostCommitResponse = false;
  const sessionKeys = new Map<string, string>();
  let lostCreateResponse = false;
  const sessions = new Map<
    string,
    {
      id: string;
      root: string;
      path: string;
      size: number;
      received: number;
      state: string;
      options: WriteOptions;
      execution?: ExecutionIdentity;
      ownership?: unknown;
      onConflict?: string;
      result?: Node;
    }
  >();
  const privateSession = (id: string) => sessions.get(sessionKeys.get(id)!)!;
  let reconciliations = 0;
  let identityLookups = 0;
  let configurationLookups = 0;
  let rootInfoLookups = 0;
  const scopedMetadata: Array<{ operation: string; path: string }> = [];
  let config = {
    activityRetentionDays: 365,
    url: "http://filegate:4000",
    token: "backend-test-secret",
    tokenConfigured: true,
    unreadable: false,
    cloud: {
      autoCreate: false,
      autoArchive: true,
      enabled: true,
      root: "cloud",
      prefix: "",
      homes: "users",
      groups: "groups",
      archive: "archive",
    },
    freeipa: { autoCreate: false, enabled: true, root: "freeipa", prefix: "", homes: "users", groups: "groups", archive: "archive" },
    collabora: { url: "", internalUrl: "", wopiOrigin: "", documentFormat: "odf" as DocumentFormat },
  };
  const set = async (key: string, value: unknown) => {
    const encrypted = await secrets.encrypt(value);
    await sql`INSERT INTO settings.entries(key,value) VALUES(${key},${encrypted}) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value`;
  };
  const directory = (root: string, path: string, uid = 1001, gid = 2001, mode = "0770", directory = true) => {
    const revision = ++nodeRevisionCounter;
    const node = {
      root,
      path,
      uid,
      gid,
      mode,
      directory,
      size: directory ? 0 : 12,
      modified: new Date(Date.now() + revision).toISOString(),
      ...(root === "cloud" && !directory ? { revision: `revision-${revision}` } : {}),
    };
    nodes.set(`${root}:${path}`, node);
    return node;
  };
  const directUploads = new Map<
    string,
    {
      root: string;
      path: string;
      size: number;
      ownership: { uid?: number; gid?: number; mode?: string };
      onConflict?: string;
      precondition?: { ifMatch?: string; ifNoneMatch?: boolean };
    }
  >();
  const contents = new Map<string, string>();
  const downloadLeases = new Map<string, string>();
  const DISCOVERY = `<wopi-discovery><net-zone name="external-http"><app name="writer"><action default="true" ext="odt" name="edit" urlsrc="http://collabora:9980/browser/abc/cool.html?"/><action ext="odt" name="view" urlsrc="http://collabora:9980/browser/abc/cool.html?"/></app></net-zone></wopi-discovery>`;
  const transport = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const req = new URL(input instanceof Request ? input.url : input.toString());
      const parts = req.pathname.split("/");
      const executionHeader = new Headers(init?.headers).get("X-Filegate-Execution");
      const execution = executionHeader
        ? z.object({ uid: z.number(), gid: z.number(), groups: z.array(z.number()).optional() }).parse(JSON.parse(executionHeader))
        : null;
      const allowed = (node: Node, rights: number) => {
        if (!execution) return true;
        const mode = Number.parseInt(node.mode, 8);
        const bits =
          node.uid === execution.uid ? mode >> 6 : node.gid === execution.gid || execution.groups?.includes(node.gid) ? mode >> 3 : mode;
        return (bits & rights) === rights;
      };
      const readableTree = (root: string, path: string) => {
        for (const node of nodes.values())
          if (
            node.root === root &&
            (node.path === path || node.path.startsWith(`${path}/`) || path.startsWith(`${node.path}/`) || node.path === ".")
          ) {
            const ancestor = node.path === "." || path.startsWith(`${node.path}/`);
            if (!allowed(node, ancestor ? 1 : node.directory ? 5 : 4)) return false;
          }
        return true;
      };
      // Direct leases: bytes bypass the API and land on the storage node itself.
      if (req.pathname === "/hosting/discovery") return new Response(DISCOVERY);
      if (parts[1] === "v1" && parts[2] === "direct" && /\.(test|renewed)$/.test(parts[3] ?? "") && init?.method === "PUT") {
        const session = sessions.get(parts[3]!.split(".")[0]!);
        if (!session) return Response.json({ error: "not_found" }, { status: 404 });
        init.signal?.throwIfAborted();
        const bytes = await new Response(init.body).arrayBuffer();
        session.received += bytes.byteLength;
        afterSegment?.();
        return Response.json({ ...session, chunkSize: 4, expires: "2099-01-01T00:00:00Z", uploadedSegments: 1 });
      }
      // Download leases are transfer URLs; a GET reads the file the lease was issued for.
      if (parts[1] === "v1" && parts[2] === "direct" && downloadLeases.has(parts[3] ?? "") && (init?.method ?? "GET") === "GET") {
        const key = downloadLeases.get(parts[3]!)!;
        return nodes.has(key) ? new Response(contents.get(key) ?? "") : new Response("", { status: 404 });
      }
      if (parts[1] === "v1" && parts[2] === "direct") {
        const leaseId = parts[3]?.split(".")[0] ?? "";
        const pending = directUploads.get(leaseId);
        if (!pending || init?.method !== "PUT") return Response.json({ error: "not_found" }, { status: 404 });
        const key = `${pending.root}:${pending.path}`;
        expect(new Headers(init.headers).has("Authorization")).toBeFalse();
        expect(new Headers(init.headers).has("X-Filegate-Execution")).toBeFalse();
        expect(init.credentials).toBe("omit");
        expect(req.origin).toBe(config.url);
        const bytes = await new Response(init.body as BodyInit).arrayBuffer();
        if (bytes.byteLength !== pending.size) return Response.json({ error: "invalid_size", message: "size mismatch" }, { status: 400 });
        const body = new TextDecoder().decode(bytes);
        const beforePublish = beforeDirectPublish;
        beforeDirectPublish = undefined;
        beforePublish?.();
        const existing = nodes.get(key);
        if (
          (pending.precondition?.ifNoneMatch && existing) ||
          (pending.precondition?.ifMatch && existing?.revision !== pending.precondition.ifMatch)
        )
          return Response.json({ error: "precondition_failed", message: "changed" }, { status: 412 });
        if (existing && (existing.directory || pending.onConflict === "error"))
          return Response.json({ error: "already_exists", message: "exists" }, { status: 409 });
        const node = {
          ...directory(
            pending.root,
            pending.path,
            pending.ownership.uid ?? existing?.uid ?? 0,
            pending.ownership.gid ?? existing?.gid ?? 0,
            pending.ownership.mode ?? existing?.mode ?? "0644",
            false,
          ),
          size: bytes.byteLength,
          modified: new Date(Date.now() + ++versionCounter * 1000).toISOString(),
        };
        nodes.set(key, node);
        contents.set(key, body);
        directUploads.delete(leaseId);
        return Response.json(node);
      }
      if (req.pathname === "/v1/downloads/archives") {
        const input = z
          .object({ items: z.array(z.object({ root: z.string(), path: z.string(), archivePath: z.string() })) })
          .parse(JSON.parse(String(init?.body)));
        if (input.items.some((item) => !readableTree(item.root, item.path)))
          return Response.json({ error: "forbidden", message: "Unix access denied" }, { status: 403 });
        archives.push(input.items);
        return Response.json({ url: "http://localhost:4000/archive", method: "POST", expires: "2099-01-01T00:00:00Z", manifest: "signed" });
      }
      const root = parts[3]!;
      const operation = parts[4];
      if (execution && (operation === "stat" || operation === "acl")) {
        const path = req.searchParams.get("path") ?? ".";
        scopedMetadata.push({ operation, path });
        // O_PATH metadata lookup needs search permission on ancestors, not read permission on the leaf.
        const segments = path === "." ? [] : path.split("/");
        for (let i = 0; i < segments.length; i++) {
          const parent = i === 0 ? "." : segments.slice(0, i).join("/");
          const node = nodes.get(`${root}:${parent}`);
          if (!node?.directory) return Response.json({ error: "not_found" }, { status: 404 });
          if (!allowed(node, 1)) return Response.json({ error: "forbidden" }, { status: 403 });
        }
      }
      if (!operation) {
        rootInfoLookups++;
        return Response.json({
          name: root,
          managed: root === "cloud",
          stableIds,
          execution: true,
          index: { enabled: root === "cloud" || ipaIndexed },
          versioning: { enabled: root === "cloud" },
          stats: null,
          versions: 0,
          versionBytes: 0,
          activeUploads: 0,
          available: 1_000_000,
          capacity: 2_000_000,
        });
      }
      if (operation === "content")
        return nodes.has(`${root}:${req.searchParams.get("path")}`)
          ? new Response(contents.get(`${root}:${req.searchParams.get("path")}`) ?? "")
          : new Response("", { status: 404 });
      if (operation === "downloads" || operation === "thumbnail") {
        leases++;
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        if (operation === "downloads") downloadRequests.push(body);
        const target = z.object({ path: z.string().optional() }).parse(body);
        const leaseId = `${operation}-${downloadLeases.size + 1}.signature`;
        downloadLeases.set(leaseId, `${root}:${target.path ?? ""}`);
        return Response.json({
          method: "GET",
          url: `http://localhost:4000/v1/direct/${leaseId}`,
          expires: "2099-01-01T00:00:00Z",
        });
      }
      if (operation === "uploads") {
        const sessionId = parts[6];
        const action = parts[7];
        const input = z
          .object({
            path: z.string().optional(),
            size: z.number().optional(),
            onConflict: z.enum(["error", "overwrite", "rename"]).optional(),
            ownership: z.object({ uid: z.number().optional(), gid: z.number().optional(), mode: z.string().optional() }).optional(),
            precondition: z.object({ ifMatch: z.string().optional(), ifNoneMatch: z.literal(true).optional() }).optional(),
            metadata: z.record(z.string(), z.unknown()).optional(),
            idempotencyKey: z.string().optional(),
          })
          .parse(init?.body ? JSON.parse(String(init.body)) : {});
        if (parts[5] === "direct") {
          if (input.precondition && root !== "cloud")
            return Response.json({ error: "feature_disabled", message: "managed root required" }, { status: 409 });
          if (nodes.has(`${root}:${input.path}`) && input.onConflict === "error")
            return Response.json({ error: "already_exists", message: "exists" }, { status: 409 });
          const ownership = z
            .object({ uid: z.number().optional(), gid: z.number().optional(), mode: z.string().optional() })
            .parse(input.ownership ?? {});
          const leaseId = `direct-${++directCounter}`;
          directUploads.set(leaseId, {
            root,
            path: input.path!,
            size: input.size!,
            ownership,
            onConflict: input.onConflict,
            precondition: input.precondition,
          });
          directRequests.push({ root, path: input.path!, precondition: input.precondition });
          return Response.json({
            method: "PUT",
            url: `http://localhost:4000/v1/direct/${leaseId}.signature`,
            expires: "2099-01-01T00:00:00Z",
          });
        }
        if (!sessionId) {
          if (input.precondition?.ifNoneMatch && input.onConflict === "overwrite")
            return Response.json({ error: "invalid_argument" }, { status: 400 });
          const key = input.idempotencyKey;
          const prior = key ? sessions.get(sessionKeys.get(key) ?? "") : undefined;
          if (prior)
            return Response.json({
              session: { ...prior, chunkSize: 4, expires: "2099-01-01T00:00:00Z", uploadedSegments: 0 },
              ...(prior.state === "open"
                ? {
                    lease: {
                      url: `http://localhost:4000/v1/direct/${prior.id}.test`,
                      expires: "2099-01-01T00:00:00Z",
                      operations: ["status", "write", "abort"],
                    },
                  }
                : {}),
            });
          if (nodes.has(`${root}:${input.path}`) && input.onConflict === "error")
            return Response.json({ error: "already_exists", message: "exists" }, { status: 409 });
          const id = `session-${++sessionCounter}`;
          const executionHeader = new Headers(init?.headers).get("X-Filegate-Execution");
          const execution = executionHeader
            ? z.object({ uid: z.number(), gid: z.number(), groups: z.array(z.number()).optional() }).parse(JSON.parse(executionHeader))
            : undefined;
          const options = {
            onConflict: input.onConflict,
            ownership: input.ownership,
            precondition: input.precondition,
            metadata: input.metadata,
          };
          sessions.set(id, {
            id,
            root,
            path: input.path!,
            size: input.size!,
            received: 0,
            state: "open",
            options,
            execution,
            ownership: input.ownership,
            onConflict: input.onConflict,
          });
          if (key) sessionKeys.set(key, id);
          if (lostCreateResponse) {
            lostCreateResponse = false;
            throw new Error("lost_create_response");
          }
          return Response.json({
            session: { ...sessions.get(id), chunkSize: 4, expires: "2099-01-01T00:00:00Z", uploadedSegments: 0 },
            lease: {
              url: `http://localhost:4000/v1/direct/${id}.test`,
              expires: "2099-01-01T00:00:00Z",
              operations: ["status", "write", "abort"],
            },
          });
        }
        const session = sessions.get(sessionId);
        if (!session) return Response.json({ error: "not_found", message: "missing" }, { status: 404 });
        const requestExecution = new Headers(init?.headers).get("X-Filegate-Execution");
        if (JSON.stringify(session.execution ?? null) !== JSON.stringify(requestExecution ? JSON.parse(requestExecution) : null))
          return Response.json({ error: "forbidden" }, { status: 403 });
        if (action === "lease")
          return Response.json({
            url: `http://localhost:4000/v1/direct/${sessionId}.renewed`,
            expires: "2099-01-01T00:00:00Z",
            operations: ["status", "write"],
          });
        if (action === "commit") {
          if (session.state !== "open") return Response.json({ error: "conflict", message: "closed" }, { status: 409 });
          const old = nodes.get(`${root}:${session.path}`);
          if (
            (session.options.precondition?.ifNoneMatch && old) ||
            (session.options.precondition?.ifMatch && old?.revision !== session.options.precondition.ifMatch)
          )
            return Response.json({ error: "precondition_failed" }, { status: 412 });
          const ownership = z
            .object({ uid: z.number().optional(), gid: z.number().optional(), mode: z.string().optional() })
            .parse(session.ownership ?? {});
          let target = session.path;
          if (session.onConflict === "rename")
            for (let i = 1; nodes.has(`${root}:${target}`); i++)
              target = session.path.replace(/(\.[^./]+)?$/, `-${String(i).padStart(2, "0")}$1`);
          const node = {
            ...directory(root, target, ownership.uid ?? 0, ownership.gid ?? 0, ownership.mode ?? "0644", false),
            size: session.size,
          };
          nodes.set(`${root}:${target}`, node);
          session.state = "committed";
          session.result = node;
          if (lostCommitResponse) {
            lostCommitResponse = false;
            throw new Error("lost_response");
          }
          return Response.json(node);
        }
        if (init?.method === "DELETE") {
          if (session.state === "committed" || session.state === "expired")
            return Response.json({ error: `session_${session.state}` }, { status: 409 });
          session.state = "aborted";
          return new Response(null, { status: 204 });
        }
        afterSessionRead?.();
        return Response.json({ ...session, chunkSize: 4, expires: "2099-01-01T00:00:00Z", uploadedSegments: 0 });
      }
      const body = z
        .object({
          path: z.string().optional(),
          targetRoot: z.string().optional(),
          targetExecution: z
            .discriminatedUnion("mode", [
              z.object({ mode: z.literal("service") }),
              z.object({
                mode: z.literal("unix"),
                identity: z.object({ uid: z.number(), gid: z.number(), groups: z.array(z.number()).optional() }),
              }),
            ])
            .optional(),
          targetPath: z.string().optional(),
          ownership: z
            .object({ uid: z.number().optional(), gid: z.number().optional(), mode: z.string().optional(), dirMode: z.string().optional() })
            .optional(),
          acl: z.object({ default: z.unknown().optional() }).optional(),
          move: z.boolean().optional(),
          onConflict: z.string().optional(),
        })
        .parse(init?.body ? JSON.parse(String(init.body)) : {});
      if (operation === "directories" && init?.method === "POST") {
        const target = body.path!;
        mkdirRequests.push(`${root}:${target}`);
        beforeMkdir?.(root, target);
        if (nodes.has(`${root}:${target}`)) return Response.json({ error: "path_conflict", message: "exists" }, { status: 409 });
        const made = directory(root, target, body.ownership?.uid ?? 0, body.ownership?.gid ?? 0, body.ownership?.dirMode ?? "0755");
        if (body.acl?.default) defaults.set(`${root}:${target}`, body.acl.default);
        return Response.json(made);
      }
      if (operation === "transfers") {
        executions.push({ source: execution, target: body.targetExecution, operation });
        if (failMove) {
          failMove = false;
          throw new Error("unavailable");
        }
        const source = body.path!;
        const targetRoot = body.targetRoot ?? root;
        if (body.move === true && root === targetRoot && body.ownership)
          return Response.json({ error: "invalid_request", message: "native moves do not accept ownership" }, { status: 400 });
        let target = body.targetPath!;
        const original = nodes.get(`${root}:${source}`);
        if (!original) return Response.json({ error: "not_found", message: "missing" }, { status: 404 });
        if (body.move !== true && !readableTree(root, source))
          return Response.json({ error: "forbidden", message: "Unix access denied" }, { status: 403 });
        if (nodes.has(`${targetRoot}:${target}`)) {
          if (body.onConflict !== "rename") return Response.json({ error: "already_exists", message: "exists" }, { status: 409 });
          const dot = body.targetPath!.slice(body.targetPath!.lastIndexOf("/") + 1).lastIndexOf(".");
          const stem =
            dot > 0
              ? body.targetPath!.slice(
                  0,
                  body.targetPath!.length - (body.targetPath!.slice(body.targetPath!.lastIndexOf("/") + 1).length - dot),
                )
              : body.targetPath!;
          const ext = dot > 0 ? body.targetPath!.slice(stem.length) : "";
          for (let attempt = 0; nodes.has(`${targetRoot}:${target}`) && attempt < 8; attempt++)
            target = `${stem}-${crypto.randomUUID().replaceAll("-", "")}${ext}`;
          if (nodes.has(`${targetRoot}:${target}`))
            return Response.json({ error: "already_exists", message: "rename exhausted" }, { status: 409 });
        }
        for (const [key, node] of [...nodes])
          if (node.root === root && (node.path === source || node.path.startsWith(source + "/"))) {
            if (body.move === true) nodes.delete(key);
            const updated = {
              ...node,
              root: targetRoot,
              path: target + node.path.slice(source.length),
              ...(body.move !== true && body.ownership
                ? {
                    uid: body.ownership.uid ?? (body.targetExecution?.mode === "unix" ? body.targetExecution.identity.uid : 0),
                    gid: body.ownership.gid ?? (body.targetExecution?.mode === "unix" ? body.targetExecution.identity.gid : 0),
                    mode: node.directory ? (body.ownership.dirMode ?? node.mode) : (body.ownership.mode ?? node.mode),
                  }
                : {}),
            };
            nodes.set(`${targetRoot}:${updated.path}`, updated);
          }
        if (body.move !== true) return Response.json({ state: "completed", node: nodes.get(`${targetRoot}:${target}`) });
        if (lostMoveResponse) {
          lostMoveResponse = false;
          failMove = false;
          throw new Error("lost_response");
        }
        const state = contents.get("__transfer_response_state__") ?? "completed";
        return Response.json({ state, node: nodes.get(`${targetRoot}:${target}`) }, { status: state === "completed" ? 200 : 202 });
      }
      const path = req.searchParams.get("path") ?? ".";
      if (operation === "versions") {
        const versionId = parts[5];
        const action = parts[6];
        // Direct version downloads carry the path in the body instead of the query.
        const vpath = req.searchParams.get("path") ?? z.object({ path: z.string() }).parse(JSON.parse(String(init?.body ?? "{}"))).path;
        const fileVersions = () => versions.get(`${root}:${vpath}`) ?? [];
        if (!versionId) {
          if (init?.method === "POST") {
            const options = z
              .object({ pinned: z.boolean().optional(), metadata: z.record(z.string(), z.unknown()).optional() })
              .parse(init.body ? JSON.parse(String(init.body)) : {});
            const version = {
              id: `v${++versionCounter}`,
              fileId: "file",
              created: new Date().toISOString(),
              size: nodes.get(`${root}:${vpath}`)?.size ?? 0,
              pinned: options.pinned ?? false,
              metadata: options.metadata,
              copyMode: "copy",
              content: `content-of-${nodes.get(`${root}:${vpath}`)?.modified}`,
            };
            versions.set(`${root}:${vpath}`, [version, ...fileVersions()]);
            return Response.json(version, { status: 201 });
          }
          return Response.json(fileVersions());
        }
        const version = fileVersions().find((item) => item.id === versionId);
        if (!version) return Response.json({ error: "not_found", message: "missing" }, { status: 404 });
        if (action === "copy") {
          executions.push({ source: execution, target: body.targetExecution, operation: "copyVersion" });
          const targetRoot = body.targetRoot ?? root;
          const targetPath = body.targetPath!;
          if (root === targetRoot && vpath === targetPath)
            return Response.json({ error: "invalid_request", message: "same source and target" }, { status: 400 });
          if (nodes.has(`${targetRoot}:${targetPath}`))
            return Response.json({ error: "already_exists", message: "exists" }, { status: 409 });
          const original = nodes.get(`${root}:${vpath}`)!;
          const copied = {
            ...original,
            root: targetRoot,
            path: targetPath,
            size: version.size,
            modified: `copy:${version.id}`,
            uid: body.ownership?.uid ?? 0,
            gid: body.ownership?.gid ?? 0,
            mode: body.ownership?.mode ?? "0600",
          };
          nodes.set(`${targetRoot}:${targetPath}`, copied);
          contents.set(`${targetRoot}:${targetPath}`, version.content);
          return Response.json(copied, { status: 201 });
        }
        if (action === "restore") {
          const node = nodes.get(`${root}:${vpath}`)!;
          const snapshot = {
            ...version,
            id: `v${++versionCounter}`,
            metadata: undefined,
            created: new Date().toISOString(),
            content: `content-of-${node.modified}`,
          };
          versions.set(`${root}:${vpath}`, [snapshot, ...fileVersions()]);
          const restored = { ...node, modified: `restored:${version.id}` };
          nodes.set(`${root}:${vpath}`, restored);
          return Response.json(restored);
        }
        if (action === "downloads") {
          leases++;
          return Response.json({ method: "GET", url: `http://localhost:4000/signed/${versionId}`, expires: "2099-01-01T00:00:00Z" });
        }
        if (init?.method === "PATCH") {
          const options = z
            .object({ pinned: z.boolean().optional(), metadata: z.record(z.string(), z.unknown()).optional() })
            .parse(JSON.parse(String(init.body)));
          Object.assign(version, { pinned: options.pinned ?? version.pinned, metadata: options.metadata });
          return Response.json(version);
        }
        if (init?.method === "DELETE") {
          versions.set(
            `${root}:${vpath}`,
            fileVersions().filter((item) => item.id !== versionId),
          );
          return new Response(null, { status: 204 });
        }
        return Response.json(version);
      }
      if (operation === "files" && init?.method === "DELETE") {
        for (const [key, node] of [...nodes])
          if (node.root === root && (node.path === path || node.path.startsWith(path + "/"))) nodes.delete(key);
        return new Response(null, { status: 204 });
      }
      const node = nodes.get(`${root}:${path}`);
      if (!node) return Response.json({ error: "not_found", message: "missing" }, { status: 404 });
      if (operation === "acl") {
        if (req.searchParams.get("scope") === "default") return Response.json(defaults.get(`${root}:${path}`) ?? { entries: [] });
        const mode = Number.parseInt(node.mode, 8);
        const permission = (bits: number) => `${bits & 4 ? "r" : "-"}${bits & 2 ? "w" : "-"}${bits & 1 ? "x" : "-"}`;
        return Response.json({
          entries: [
            { tag: "owner", permissions: permission((mode >> 6) & 7) },
            { tag: "owningGroup", permissions: permission((mode >> 3) & 7) },
            { tag: "other", permissions: permission(mode & 7) },
          ],
        });
      }
      if (operation === "search" || operation === "entries") {
        let items = [...nodes.values()].filter((item) => item.root === root && item.path.startsWith(`${path}/`));
        if (operation === "search") {
          executions.push({ source: execution, target: null, operation });
          if (execution && items.some((item) => item.directory && !allowed(item, 5)))
            return Response.json({ error: "forbidden" }, { status: 403 });
          if (items.length > Number(req.searchParams.get("maxEntries") ?? 100000))
            return Response.json({ error: "limit_exceeded", message: "limit exceeded" }, { status: 413 });
          const q = req.searchParams.get("q")!.toLowerCase();
          items = items.filter((item) => item.path.split("/").at(-1)!.toLowerCase().includes(q));
        } else items = items.filter((item) => !item.path.slice(path.length + 1).includes("/"));
        const type = req.searchParams.get("type") ?? "all";
        items = items.filter((item) => type === "all" || item.directory === (type === "directories"));
        const sort = req.searchParams.get("sort") ?? "path";
        const direction = req.searchParams.get("order") === "desc" ? -1 : 1;
        const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
        items.sort(
          (a, b) =>
            direction *
            ((sort === "size"
              ? a.size - b.size
              : sort === "modified"
                ? compare(a.modified, b.modified)
                : sort === "name"
                  ? compare(a.path.split("/").at(-1)!, b.path.split("/").at(-1)!)
                  : compare(a.path, b.path)) || compare(a.path, b.path)),
        );
        const offset = Number((req.searchParams.get("after") ?? "cursor:0").slice(7));
        const limit = Number(req.searchParams.get("limit") ?? 50);
        return Response.json({
          items: items.slice(offset, offset + limit),
          next: offset + limit < items.length ? `cursor:${offset + limit}` : undefined,
        });
      }
      return Response.json(node);
    },
    { preconnect: fetch.preconnect },
  );
  const displayNameLookups: Principal[][] = [];
  const service = createFilesService({
    identities: {
      ...accountIdentities,
      async self(...args: Parameters<typeof accountIdentities.self>) {
        identityLookups++;
        return accountIdentities.self(...args);
      },
      async reconcile(...args: Parameters<typeof accountIdentities.reconcile>) {
        reconciliations++;
        return accountIdentities.reconcile(...args);
      },
    },
    displayNames: <T extends { principal: Principal }>(entries: T[]) => {
      displayNameLookups.push(entries.map((entry) => entry.principal));
      return resolveDisplayNames(entries);
    },
    bindings,
    readConfiguration: async () => {
      configurationLookups++;
      return config;
    },
    writeConfiguration: async (input) => {
      config = { ...input, token: input.token || config.token, tokenConfigured: true, unreadable: false };
    },
    resetConfiguration: async () => {
      throw new Error("Unexpected configuration reset");
    },
    publicOrigin: async () => "https://cloud.test",
    userById: async (id: string) => users.get(id) ?? null,
    transfer: transport,
    connect: (configuration) => connectFilegate(configuration, transport),
  });
  /** WOPI resolves users by id; the test keeps every actor it created. */
  const users = new Map<string, Extract<RequestActor, { kind: "user" }>["user"]>();
  const user = async (
    name: string,
    provider: "local" | "ipa" = "local",
    admin = false,
    profile: "user" | "guest" = "user",
  ): Promise<RequestActor> => {
    const [row] = await sql<
      { id: string }[]
    >`INSERT INTO auth.users(uid,provider,profile,is_admin) VALUES(${name},${provider},${profile},${admin}) RETURNING id`;
    if (provider === "ipa") await sql`INSERT INTO auth.user_posix VALUES(${row!.id},'ipa',1001,2001)`;
    const parsed = UserSchema.parse({
      id: row!.id,
      uid: name,
      provider,
      profile,
      roles: admin ? ["user", "admin"] : [profile],
      givenname: "",
      sn: "",
      displayName: name,
      mail: null,
      avatarHash: null,
      accountExpires: null,
      lastLoginLocal: null,
      memberofGroup: [],
      memberofGroupIds: [],
      manages: [],
      managesGroupIds: [],
      ipa:
        provider === "local"
          ? null
          : {
              uidNumber: 1001,
              phone: null,
              employeeType: null,
              mobile: null,
              address: { street: null, postalCode: null, city: null, state: null },
              passwordExpires: null,
              lastLoginIpa: null,
              syncedAt: null,
              sshPublicKeys: [],
              sshFingerprints: [],
            },
    });
    users.set(parsed.id, parsed);
    return { kind: "user", user: parsed };
  };
  const id = (actor: RequestActor) => (actor.kind === "user" ? actor.user.id : "");
  beforeAll(async () => {
    await assertPrivateDatabase();
    processSync = await startProcessSync({ application: "filesv2" });
    // Provision the lazy mutation lock in setup, before a request can spend its 5 s budget creating a NATS stream (#5411).
    await withRootLock("cloud", async () => {});
    await sql`CREATE SCHEMA IF NOT EXISTS auth`.simple();
    await sql`DO $$ BEGIN CREATE TYPE auth.permission_level AS ENUM ('none','read','write','admin'); EXCEPTION WHEN duplicate_object THEN NULL; END $$`.simple();
    await sql`CREATE TABLE IF NOT EXISTS auth.access(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, group_id uuid, service_account_id uuid, basis_id uuid,basis_inherited boolean NOT NULL DEFAULT false, authenticated_only boolean NOT NULL DEFAULT false, permission auth.permission_level NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`.simple();
    await createEmptyAccessBasis();
    await sql`CREATE TABLE IF NOT EXISTS auth.users(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),uid text,provider text,profile text,status text NOT NULL DEFAULT 'active',is_admin boolean,account_expires timestamptz)`.simple();
    await migrate();
    await sql`CREATE SCHEMA IF NOT EXISTS auth`.simple();
    await sql`CREATE SCHEMA IF NOT EXISTS settings`.simple();
    await migrateAudit();
    await sql`ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS display_name text, ADD COLUMN IF NOT EXISTS avatar_hash text`.simple();
    await sql`CREATE TABLE IF NOT EXISTS auth.groups(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),name text,provider text,gid_number integer)`.simple();
    await migrateGroupLabels();
    // the administration's template list names service accounts that may use a template, as the platform keeps them
    await sql`CREATE TABLE IF NOT EXISTS auth.service_accounts(id uuid PRIMARY KEY,name text,kind text,status text,app_id text,resource_type text,resource_id text,owned_by_user_id uuid,owned_by_type text,account_access text,managed_by_app text,managed_for_type text)`.simple();
    await migratePosix();
    await sql`CREATE TABLE IF NOT EXISTS auth.user_groups_v2(user_id uuid REFERENCES auth.users(id),group_id uuid REFERENCES auth.groups(id))`.simple();
    await sql`CREATE TABLE IF NOT EXISTS auth.service_account_groups(service_account_id uuid,group_id uuid)`.simple();
    await sql`CREATE TABLE IF NOT EXISTS auth.group_groups_v2(parent_group_id uuid,child_group_id uuid)`.simple();
    await sql`CREATE TABLE IF NOT EXISTS auth.ipa_user_effective_groups(user_id uuid,group_name text)`.simple();
    await sql`CREATE TABLE IF NOT EXISTS settings.entries(key text PRIMARY KEY,value text)`.simple();
  }, 30_000);
  afterAll(async () => {
    await processSync?.stop();
  });
  beforeEach(async () => {
    ipaIndexed = false;
    stableIds = false;
    mkdirRequests.length = 0;
    beforeMkdir = undefined;
    executions.length = 0;
    sessions.clear();
    scopedMetadata.length = 0;
    sessionKeys.clear();
    lostCreateResponse = false;
    versions.clear();
    directUploads.clear();
    directRequests.length = 0;
    beforeDirectPublish = undefined;
    nodeRevisionCounter = 0;
    directCounter = 0;
    contents.clear();
    downloadLeases.clear();
    users.clear();
    config.collabora = { url: "", internalUrl: "", wopiOrigin: "", documentFormat: "odf" };
    archives.length = 0;
    lostCommitResponse = false;
    await sql`TRUNCATE events.outbox`;
    await sql`TRUNCATE filesv2.templates,auth.access,filesv2.recent,filesv2.favorites,filesv2.shares,filesv2.trash,filesv2.uploads,filesv2.operations,filesv2.maintenance,filesv2.bases,audit.events,auth.users,auth.user_posix,auth.personal_groups,auth.groups,auth.user_groups_v2,auth.group_groups_v2,auth.ipa_user_effective_groups,settings.entries CASCADE`.simple();
    await set(
      "linux.identity_config",
      JSON.stringify({ enabled: true, rangeStart: 200000, rangeEnd: 200100, homeTemplate: "/home/{username}", loginShell: "/bin/bash" }),
    );
    await set("freeipa.enable", true);
    config.cloud.enabled = true;
    config.freeipa.enabled = true;
    config.cloud.autoCreate = false;
    config.cloud.autoArchive = true;
    defaults.clear();
    lostMoveResponse = false;
    failMove = false;
    nodes.clear();
    leases = 0;
    downloadRequests.length = 0;
    reconciliations = 0;
    identityLookups = 0;
    configurationLookups = 0;
    rootInfoLookups = 0;
    displayNameLookups.length = 0;
    for (const root of ["cloud", "freeipa"]) {
      directory(root, ".", 0, 0, "0755");
      directory(root, "users", 0, 0, "0755");
      directory(root, "groups", 0, 0, "0755");
    }
  });
  test("the mutation lock is ready before request tests run", async () => {
    expect(
      (await getProcessSync().resources()).find((resource) => resource.kind === "mutex" && resource.id === "filesv2:operations")?.state,
    ).toBe("ready");
  });
  test("search lookup keeps file/folder places, omits deleted and revoked entries and costs the same SQL for one or twenty refs", async () => {
    const actor = await user("alice", "ipa");
    if (actor.kind !== "user") throw new Error("Expected user fixture");
    directory("freeipa", "users/alice");
    directory("freeipa", "users/alice/Reports");
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    const paths = ["Reports", ...Array.from({ length: 19 }, (_, index) => `Reports/report-${index}.txt`)];
    for (const path of paths.slice(1)) directory("freeipa", `users/alice/${path}`, 1001, 2001, "0640", false);
    const refs = paths.map((path) => ({ type: "filesv2.entry", id: entryRefId(baseId, path)! }));
    const context: CapabilityExecutionContext = {
      authority: testAuthority(actor),
      actor,
      accessSubject: { type: "user", userId: actor.user.id },
      user: actor.user,
      locale: "en",
      requestId: "search-lookup-test",
      origin: "app",
      signal: new AbortController().signal,
    };
    const lookup = spyOn(filesService, "lookupEntries").mockImplementation(service.lookupEntries);
    const query = filesCapabilities.queries["entry.search"];
    expect(query.universalSearch.lookup).toBe(true);
    const read = async (count: number, requested = refs) => {
      const result = await query.run({ query: "ignored", tags: [], limit: count, refs: requested.slice(0, count) }, context);
      if (!result.ok) throw new Error("Search lookup failed");
      return UniversalSearchDataSchema.parse(result.data.data);
    };
    try {
      const meter = await meterSql();
      try {
        const one = await meter.during(() => read(1));
        const twenty = await meter.during(() => read(20));
        expect([one.length, twenty.length]).toEqual([10, 10]);
      } finally {
        await meter.close();
      }
      const rows = await read(20);
      expect(rows).toHaveLength(20);
      expect(rows.find((row) => row.title === "report-0.txt")).toMatchObject({ location: "Personal / Reports", ref: refs[1] });
      const folders = Array.from({ length: 10 }, (_, index) => `folder-${index}-${"x".repeat(30)}`);
      for (let count = 1; count <= folders.length; count++)
        directory("freeipa", `users/alice/Reports/${folders.slice(0, count).join("/")}`);
      const longPath = `Reports/${folders.join("/")}/persisted.txt`;
      directory("freeipa", `users/alice/${longPath}`, 1001, 2001, "0640", false);
      const persisted = await persistedEntryRefId(baseId, longPath);
      expect(persisted).toStartWith("p:");
      const persistedMeter = await meterSql();
      try {
        expect(await persistedMeter.during(() => service.lookupEntries(testCall(actor), [persisted]))).toHaveLength(11);
      } finally {
        await persistedMeter.close();
      }
      expect(await service.lookupEntries(testCall(actor), [persisted])).toMatchObject([
        { id: persisted, entry: { name: "persisted.txt", path: longPath } },
      ]);
      expect(
        await query.run(
          {
            query: "",
            tags: [],
            limit: 2,
            refs: [
              { type: "other.entry", id: refs[0]!.id },
              { type: "filesv2.foreign", id: refs[0]!.id },
            ],
          },
          context,
        ),
      ).toMatchObject({ ok: true, data: { data: [] } });
      nodes.delete("freeipa:users/alice/Reports/report-0.txt");
      directory("freeipa", "users/alice/Reports/report-1.txt", 999, 999, "0600", false);
      expect(await read(20)).toHaveLength(18);
      // The batch also stays fixed when each ref lives in a different base.
      const across = [refs[0]!];
      for (let index = 0; index < 19; index++) {
        const name = `lookup-team-${index}`;
        const gid = 3000 + index;
        const [group] = await sql<{ id: string }[]>`INSERT INTO auth.groups(name,provider,gid_number)
          VALUES(${name},'ipa',${gid}) RETURNING id`;
        await sql`INSERT INTO auth.user_groups_v2 VALUES(${id(actor)},${group!.id})`;
        await sql`INSERT INTO auth.ipa_user_effective_groups VALUES(${id(actor)},${name})`;
        directory("freeipa", `groups/${name}`, 10001, gid, "2770");
        directory("freeipa", `groups/${name}/shared.txt`, 999, gid, "0640", false);
        across.push({ type: "filesv2.entry", id: entryRefId(`freeipa:groups:${group!.id}`, "shared.txt")! });
      }
      await service.bases(testCall(actor));
      const acrossMeter = await meterSql();
      try {
        const one = await acrossMeter.during(() => read(1, across));
        const twenty = await acrossMeter.during(() => read(20, across));
        expect([one.length, twenty.length]).toEqual([10, 10]);
      } finally {
        await acrossMeter.close();
      }
      expect(await read(20, across)).toHaveLength(20);
      directory("freeipa", "users/alice", 1001, 2001, "0600");
      expect(await read(20)).toEqual([]);
    } finally {
      lookup.mockRestore();
    }
  });
  test("search lookup resolves one or twenty persisted long-path refs in one statement", async () => {
    const baseId = "cloud:users:10000000-0000-4000-8000-000000000001";
    const paths = Array.from({ length: 20 }, (_, index) => `${"long-folder/".repeat(40)}file-${index}.txt`);
    const ids = await Promise.all(paths.map((path) => persistedEntryRefId(baseId, path)));
    const meter = await meterSql();
    try {
      expect(await meter.during(() => resolveEntryRefIds(ids.slice(0, 1)))).toHaveLength(1);
      expect(await meter.during(() => resolveEntryRefIds(ids))).toHaveLength(1);
    } finally {
      await meter.close();
    }
    const resolved = await resolveEntryRefIds([...ids, "p:" + "0".repeat(64)]);
    expect(resolved.size).toBe(20);
    for (const [index, id] of ids.entries()) expect(resolved.get(id)).toEqual({ baseId, path: paths[index]! });
  });
  test("external IPA home is detected without index/provisioning and direct lease checks current Unix rights", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    directory("freeipa", "users/alice/report", 1001, 2001, "0640", false);
    const bases = await service.bases(testCall(actor));
    expect(bases.items[0]?.status).toBe("existing");
    const baseId = bases.items[0]!.id;
    const listed = await service.list(testCall(actor), { baseId });
    expect(listed.items[0]?.name).toBe("report");
    expect((await service.download(testCall(actor), { baseId, path: "report" })).method).toBe("GET");
    expect(leases).toBe(1);
    expect(downloadRequests).toEqual([{ path: "users/alice/report", expiresIn: 60, fileName: "report" }]);
    await expect(service.download(testCall(actor), { baseId, path: "" })).rejects.toMatchObject({ code: "not_file" });
    expect(leases).toBe(1);
    directory("freeipa", "users/alice/report", 999, 999, "0600", false);
    await expect(service.download(testCall(actor), { baseId, path: "report" })).rejects.toMatchObject({ code: "not_found" });
    expect(leases).toBe(1);
    directory("freeipa", "users/alice", 1001, 2001, "0600");
    await expect(service.download(testCall(actor), { baseId, path: "report" })).rejects.toMatchObject({ code: "forbidden" });
  });
  test("preview uses current revisions after the ordinary download authority check", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    directory("freeipa", "users/alice/report.txt", 1001, 2001, "0640", false);
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    const read = spyOn(previews, "read").mockResolvedValue({ state: "pending", retryAfter: 2 });
    const retry = spyOn(previews, "retry").mockResolvedValue();
    try {
      const entry = (await service.list(testCall(actor), { baseId })).items[0]!;
      const signal = new AbortController().signal;
      const current = await service.preview(testCall(actor), { baseId, path: entry.path, rev: entry.revision!, size: "text" }, signal);
      expect(current.immutable).toBe(true);
      expect(read.mock.calls[0]?.[0]).toMatchObject({
        key: `${baseId}:report.txt`,
        revision: entry.revision,
        locator: JSON.stringify({ baseId, path: "report.txt" }),
      });
      expect(read.mock.calls[0]?.[2]?.signal).toBe(signal);
      expect((await service.preview(testCall(actor), { baseId, path: entry.path, rev: "stale", size: "text" }, signal)).immutable).toBe(
        false,
      );
      await service.retryPreview(testCall(actor), { baseId, path: entry.path });
      expect(retry).toHaveBeenCalledTimes(1);
      directory("freeipa", "users/alice/report.txt", 999, 999, "0600", false);
      await expect(
        service.preview(testCall(actor), { baseId, path: entry.path, rev: entry.revision!, size: "text" }, signal),
      ).rejects.toMatchObject({ code: "not_found" });
      await expect(service.retryPreview(testCall(actor), { baseId, path: entry.path })).rejects.toMatchObject({ code: "not_found" });
      expect(read).toHaveBeenCalledTimes(2);
      expect(retry).toHaveBeenCalledTimes(1);
    } finally {
      read.mockRestore();
      retry.mockRestore();
    }
  });
  test("an entry's picture rechecks read access on every request and answers every refusal like a missing entry", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    directory("freeipa", "users/alice/vase.jpg", 1001, 2001, "0640", false);
    directory("freeipa", "users/alice/notes.txt", 1001, 2001, "0640", false);
    directory("freeipa", "users/alice/offer.pdf", 1001, 2001, "0640", false);
    directory("freeipa", "users/alice/Photos", 1001, 2001, "0750");
    const bob = await user("bob", "ipa");
    directory("freeipa", "users/bob");
    directory("freeipa", "users/bob/vase.jpg", 1001, 2001, "0640", false);
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    const bobBase = (await service.bases(testCall(bob))).items[0]!.id;
    const read = spyOn(previews, "read").mockImplementation(async () => ({
      state: "ready",
      body: new Blob(["webp"]),
      type: "image/webp",
      bytes: 4,
    }));
    const signal = new AbortController().signal;
    const refusal = async (id: string) => {
      const error = await service.entryImage(testCall(actor), { id, rev: "r" }, signal).then(
        () => null,
        (failure: unknown) => failure,
      );
      expect(error).toBeInstanceOf(FilesError);
      const { name, code, status, message } = error as FilesError;
      return { name, code, status, message };
    };
    try {
      const entry = (await service.list(testCall(actor), { baseId })).items.find((item) => item.name === "vase.jpg")!;
      const id = entryRefId(baseId, "vase.jpg")!;
      const allowed = await service.entryImage(testCall(actor), { id, rev: markdownRevision(entry) }, signal);
      expect(allowed).toMatchObject({ result: { state: "ready", type: "image/webp" }, immutable: true });
      expect(read.mock.calls[0]?.[0]).toMatchObject({ key: `${baseId}:vase.jpg`, locator: JSON.stringify({ baseId, path: "vase.jpg" }) });
      expect(read.mock.calls[0]?.[1]).toBe("large");
      expect((await service.entryImage(testCall(actor), { id, rev: "stale" }, signal)).immutable).toBe(false);
      // A PDF shows its first page: the same large preview, read under the same check.
      expect(await service.entryImage(testCall(actor), { id: entryRefId(baseId, "offer.pdf")!, rev: "r" }, signal)).toMatchObject({
        result: { state: "ready" },
      });
      expect(read.mock.calls[2]?.[1]).toBe("large");
      const missing = await refusal(entryRefId(baseId, "absent.jpg")!);
      expect(missing).toEqual({ name: "FilesError", code: "not_found", status: 404, message: "not_found" });
      // Another person's storage, a text file, a folder, and an unknown ref read exactly like a missing picture.
      expect(await refusal(entryRefId(bobBase, "vase.jpg")!)).toEqual(missing);
      expect(await refusal(entryRefId(baseId, "notes.txt")!)).toEqual(missing);
      expect(await refusal(entryRefId(baseId, "Photos")!)).toEqual(missing);
      expect(await refusal(`p:${"0".repeat(64)}`)).toEqual(missing);
      expect(read).toHaveBeenCalledTimes(3);
      // Access ends on the next request: the ordinary preview says forbidden, the picture says only that there is none.
      directory("freeipa", "users/alice/vase.jpg", 999, 999, "0600", false);
      await expect(
        service.preview(testCall(actor), { baseId, path: "vase.jpg", rev: markdownRevision(entry), size: "large" }, signal),
      ).rejects.toMatchObject({ code: "not_found" });
      expect(await refusal(id)).toEqual(missing);
      directory("freeipa", "users/alice/vase.jpg", 1001, 2001, "0640", false);
      directory("freeipa", "users/alice", 999, 999, "0700");
      expect(await refusal(id)).toEqual(missing);
      expect(read).toHaveBeenCalledTimes(3);
    } finally {
      read.mockRestore();
    }
  });
  test("indexed FreeIPA search uses Unix execution, rejects unreadable trees, hides trash and reports scan limits", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    directory("freeipa", "users/alice/Reports");
    directory("freeipa", "users/alice/Reports/q3-report.pdf", 1001, 2001, "0640", false);
    directory("freeipa", "users/alice/Private", 999, 999, "0700");
    directory("freeipa", "users/alice/Private/secret-report.txt", 999, 999, "0600", false);
    directory("freeipa", "users/alice/trash");
    directory("freeipa", "users/alice/trash/old-report.txt", 1001, 2001, "0640", false);
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    ipaIndexed = true;
    await expect(service.search(testCall(actor), { baseId, q: "report", groupFolders: false })).rejects.toMatchObject({ status: 403 });
    nodes.delete("freeipa:users/alice/Private");
    nodes.delete("freeipa:users/alice/Private/secret-report.txt");
    const result = await service.search(testCall(actor), { baseId, q: "report", groupFolders: false });
    expect(executions.filter((item) => item.operation === "search").every((item) => item.source !== null)).toBe(true);
    expect(result.query).toBe("report");
    expect(result.items.map((item) => item.path)).toEqual(["Reports", "Reports/q3-report.pdf"]);
    expect((await service.search(testCall(actor), { baseId, path: "Reports", q: "REPORT" })).items).toHaveLength(1);
    await expect(service.search(testCall(actor), { baseId, path: "trash", q: "old" })).rejects.toMatchObject({ code: "reserved_path" });
    await expect(service.search(testCall(actor), { baseId, path: "Private", q: "secret" })).rejects.toMatchObject({ status: 404 });
    for (let i = 0; i < 10_001; i++) directory("freeipa", `users/alice/Reports/bulk-${i}.txt`, 1001, 2001, "0640", false);
    await expect(service.search(testCall(actor), { baseId, path: "Reports", q: "bulk" })).rejects.toMatchObject({ code: "search_limited" });
  });
  test("global listing and search sorting filter before pagination and directory grouping crosses page boundaries", async () => {
    const actor = await user("browse", "local", true);
    config.cloud.autoCreate = true;
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    for (let index = 0; index < 61; index++) {
      directory("cloud", `users/browse/z-folder-${String(index).padStart(2, "0")}`);
      const file = directory("cloud", `users/browse/a-file-${String(index).padStart(2, "0")}.txt`, 1001, 2001, "0600", false);
      file.size = index;
      file.modified = new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString();
    }
    const first = await service.list(testCall(actor), { baseId });
    expect(first.items).toHaveLength(50);
    expect(first.items.every((item) => item.directory)).toBe(true);
    const second = await service.list(testCall(actor), { baseId, after: first.next! });
    expect(second.items).toHaveLength(61);
    expect(second.items.slice(0, 11).every((item) => item.directory)).toBe(true);
    expect(second.items.slice(11).every((item) => !item.directory)).toBe(true);
    const third = await service.list(testCall(actor), { baseId, after: second.next! });
    expect(third.items).toHaveLength(11);
    expect(third.items.every((item) => !item.directory)).toBe(true);
    expect(third.next).toBeNull();
    const mixed = await service.list(testCall(actor), { baseId, groupFolders: false, sort: "name" });
    expect(mixed.items[0]?.name).toBe("a-file-00.txt");
    const sorted = await service.search(testCall(actor), { baseId, q: "file", type: "files", sort: "size", order: "desc" });
    expect(sorted.items.map((item) => item.size)).toEqual(Array.from({ length: 50 }, (_, index) => 60 - index));
    const more = await service.search(testCall(actor), {
      baseId,
      q: "file",
      type: "files",
      sort: "size",
      order: "desc",
      after: sorted.next!,
    });
    expect(more.items.map((item) => item.size)).toEqual(Array.from({ length: 11 }, (_, index) => 10 - index));
    await expect(service.list(testCall(actor), { baseId, after: first.next!, sort: "modified" })).rejects.toMatchObject({
      code: "cursor_invalid",
    });
  });
  test("mkdir requires write access to the parent, keeps user ownership and rejects reserved or existing paths", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    directory("freeipa", "users/alice/ReadOnly", 999, 2001, "0750");
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    const created = await service.mkdir(testCall(actor), { baseId, path: "Projects" });
    expect(created.entry).toMatchObject({ name: "Projects", path: "Projects", directory: true });
    expect(nodes.get("freeipa:users/alice/Projects")).toMatchObject({ uid: 1001, gid: 2001, mode: "0700" });
    expect((await service.mkdir(testCall(actor), { baseId, path: "Projects/2026" })).entry.path).toBe("Projects/2026");
    await expect(service.mkdir(testCall(actor), { baseId, path: "Projects" })).rejects.toMatchObject({ status: 409 });
    await expect(service.mkdir(testCall(actor), { baseId, path: "trash" })).rejects.toMatchObject({ code: "reserved_path" });
    await expect(service.mkdir(testCall(actor), { baseId, path: "trash/keep" })).rejects.toMatchObject({ code: "reserved_path" });
    await expect(service.mkdir(testCall(actor), { baseId, path: "ReadOnly/new" })).rejects.toMatchObject({ code: "forbidden" });
    await expect(service.mkdir(testCall(actor), { baseId, path: "Missing/new" })).rejects.toMatchObject({ code: "not_found" });
    const admin = await user("admin", "local", true);
    config.cloud.autoCreate = true;
    const cloudBase = (await service.bases(testCall(admin))).items.find((base) => base.area === "cloud")!.id;
    await service.mkdir(testCall(admin), { baseId: cloudBase, path: "Notes" });
    expect(nodes.get("cloud:users/admin/Notes")).toMatchObject({ mode: "0700" });
  });
  test("mkdirs orders and deduplicates nested folders and siblings, and reuses existing folders", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    directory("freeipa", "users/alice/Testdaten");
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    const result = await service.mkdirs(testCall(actor), {
      baseId,
      paths: ["Testdaten/Test1", "Testdaten", "Testdaten/Test2", "Testdaten/Test1", "Testdaten/Test1/Child"],
      dryRun: false,
    });
    expect(result.results.map(({ path, state }) => ({ path, state }))).toEqual([
      { path: "Testdaten", state: "existing" },
      { path: "Testdaten/Test1", state: "created" },
      { path: "Testdaten/Test2", state: "created" },
      { path: "Testdaten/Test1/Child", state: "created" },
    ]);
    expect(result.results.every((item) => item.entry?.directory)).toBe(true);
    expect(mkdirRequests).toEqual([
      "freeipa:users/alice/Testdaten/Test1",
      "freeipa:users/alice/Testdaten/Test2",
      "freeipa:users/alice/Testdaten/Test1/Child",
    ]);
    expect(nodes.get("freeipa:users/alice/Testdaten/Test1")).toMatchObject({ uid: 1001, gid: 2001, mode: "0700" });
  });
  test("mkdirs stops at a file conflict, preserving earlier creations and skipping the rest", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    directory("freeipa", "users/alice/File", 1001, 2001, "0600", false);
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    const result = await service.mkdirs(testCall(actor), { baseId, paths: ["Created", "File", "Later", "File/Child"], dryRun: false });
    expect(result.results).toMatchObject([
      { path: "Created", state: "created" },
      { path: "File", state: "failed", error: "path_conflict" },
      { path: "Later", state: "skipped" },
      { path: "File/Child", state: "skipped" },
    ]);
    expect(mkdirRequests).toEqual(["freeipa:users/alice/Created"]);
    expect(nodes.has("freeipa:users/alice/Later")).toBe(false);
  });
  test("mkdirs authorizes the base once per request for multiple paths, including dry runs", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    directory("freeipa", "users/alice/Existing");
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    for (const dryRun of [true, false]) {
      const before = identityLookups;
      const configBefore = configurationLookups;
      const infoBefore = rootInfoLookups;
      const result = await service.mkdirs(testCall(actor), { baseId, paths: ["Existing", "New", "Sibling", "New/Child"], dryRun });
      expect(result.results.map((item) => item.state)).toEqual([
        "existing",
        dryRun ? "planned" : "created",
        dryRun ? "planned" : "created",
        dryRun ? "planned" : "created",
      ]);
      expect(identityLookups - before).toBe(1);
      expect(configurationLookups - configBefore).toBe(1);
      expect(rootInfoLookups - infoBefore).toBe(1);
    }
  });
  test("mkdirs reuses folders in read-only parents, but cannot create new siblings there", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    directory("freeipa", "users/alice/ReadOnly", 999, 2001, "0750");
    directory("freeipa", "users/alice/ReadOnly/Existing");
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    const result = await service.mkdirs(testCall(actor), {
      baseId,
      paths: ["ReadOnly/Existing", "ReadOnly/New", "ReadOnly/Later"],
      dryRun: false,
    });
    expect(result.results).toMatchObject([
      { state: "existing", entry: { path: "ReadOnly/Existing" } },
      { state: "failed", error: "create_forbidden" },
      { state: "skipped" },
    ]);
    await expect(service.mkdir(testCall(actor), { baseId, path: "ReadOnly/New" })).rejects.toMatchObject({
      code: "forbidden",
      status: 403,
    });
    expect(mkdirRequests).toEqual([]);
    expect(nodes.has("freeipa:users/alice/ReadOnly/New")).toBe(false);
  });
  test("mkdirs dry run checks independent paths, plans descendants, skips failed branches, and never creates", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    directory("freeipa", "users/alice/Existing");
    directory("freeipa", "users/alice/File", 1001, 2001, "0600", false);
    directory("freeipa", "users/alice/ReadOnly", 999, 2001, "0750");
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    const before = [...nodes];
    const result = await service.mkdirs(testCall(actor), {
      baseId,
      paths: [
        "Existing",
        "File",
        "New",
        "ReadOnly/Denied",
        "File/Child",
        "New/Child",
        "Existing/Child",
        "ReadOnly/Denied/Child",
        "File/Child/Grandchild",
        "New/Child/Grandchild",
      ],
      dryRun: true,
    });
    expect(result.results).toMatchObject([
      { path: "Existing", state: "existing" },
      { path: "File", state: "failed", error: "path_conflict" },
      { path: "New", state: "planned" },
      { path: "ReadOnly/Denied", state: "failed", error: "create_forbidden" },
      { path: "File/Child", state: "skipped" },
      { path: "New/Child", state: "planned" },
      { path: "Existing/Child", state: "planned" },
      { path: "ReadOnly/Denied/Child", state: "skipped" },
      { path: "File/Child/Grandchild", state: "skipped" },
      { path: "New/Child/Grandchild", state: "planned" },
    ]);
    expect([...nodes]).toEqual(before);
    expect(mkdirRequests).toEqual([]);
    for (const path of ["New/Child", "File/Child", "ReadOnly/Denied/Child", "New/Child/Grandchild"])
      expect(scopedMetadata.some((item) => item.path === `users/alice/${path}`)).toBe(false);
  });
  test("mkdirs keeps read denial on a parent distinct from create denial", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    directory("freeipa", "users/alice/Unreadable", 999, 2001, "0710");
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    for (const dryRun of [true, false])
      expect((await service.mkdirs(testCall(actor), { baseId, paths: ["Unreadable/New"], dryRun })).results).toMatchObject([
        { path: "Unreadable/New", state: "failed", error: "not_found" },
      ]);
    expect(mkdirRequests).toEqual([]);
  });
  test("mkdirs reports mapped Filegate errors and unresolved failures", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    for (const [error, code] of [
      [new FilegateError(403, "permission_denied", "denied"), "forbidden"],
      [new FilegateError(409, "conflict", "conflict"), "operation_conflict"],
      [new Error("connection lost"), "operation_unresolved"],
    ] as const) {
      beforeMkdir = () => {
        throw error;
      };
      expect((await service.mkdirs(testCall(actor), { baseId, paths: ["New", "Later"], dryRun: false })).results).toMatchObject([
        { path: "New", state: "failed", error: code },
        { path: "Later", state: "skipped" },
      ]);
      expect(nodes.has("freeipa:users/alice/New")).toBe(false);
      expect(nodes.has("freeipa:users/alice/Later")).toBe(false);
    }
  });
  test("mkdirs rejects invalid or reserved paths before any effect and never adds unrequested ancestors", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    for (const path of ["", "../Bad", "A//B", "A/.filegate", "trash/Bad", "A\\B", "A\x00B", "a".repeat(4097)]) {
      await expect(service.mkdirs(testCall(actor), { baseId, paths: ["Good", path], dryRun: false })).rejects.toMatchObject({
        code: path.startsWith("trash") ? "reserved_path" : "invalid_path",
      });
      expect(nodes.has("freeipa:users/alice/Good")).toBe(false);
    }
    const result = await service.mkdirs(testCall(actor), { baseId, paths: ["Missing/Child", "Other/Child"], dryRun: false });
    expect(result.results).toMatchObject([{ state: "failed", error: "not_found" }, { state: "skipped" }]);
    expect(mkdirRequests).toEqual([]);
    await expect(
      service.mkdirs(testCall(actor), { baseId, paths: Array.from({ length: 101 }, (_, i) => `F${i}`), dryRun: false }),
    ).rejects.toMatchObject({ code: "invalid_selection" });
  });
  test("mkdirs validates each segment's UTF-8 byte length before any effect", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    for (const dryRun of [true, false]) {
      for (const path of ["é".repeat(128), `Parent/${"é".repeat(128)}/Child`])
        await expect(service.mkdirs(testCall(actor), { baseId, paths: ["Good", path], dryRun })).rejects.toMatchObject({
          code: "invalid_path",
        });
      expect(nodes.has("freeipa:users/alice/Good")).toBe(false);
      expect(mkdirRequests).toEqual([]);
    }
    const path = "é".repeat(127);
    expect((await service.mkdirs(testCall(actor), { baseId, paths: [path], dryRun: false })).results).toMatchObject([
      { path, state: "created", entry: { path } },
    ]);
    expect(mkdirRequests).toEqual([`freeipa:users/alice/${path}`]);
  });
  test("mkdirs rechecks a concurrent path conflict and reuses only a folder", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    beforeMkdir = (root, path) => {
      directory(root, path);
    };
    const before = identityLookups;
    expect((await service.mkdirs(testCall(actor), { baseId, paths: ["Concurrent"], dryRun: false })).results).toMatchObject([
      { state: "existing", entry: { path: "Concurrent" } },
    ]);
    expect(identityLookups - before).toBe(1);
    beforeMkdir = (root, path) => {
      directory(root, path, 1001, 2001, "0600", false);
    };
    expect((await service.mkdirs(testCall(actor), { baseId, paths: ["File", "Later"], dryRun: false })).results).toMatchObject([
      { state: "failed", error: "path_conflict" },
      { state: "skipped" },
    ]);
  });
  const uploadEvents = async (): Promise<AppEventEnvelope[]> =>
    (
      await sql<
        { envelope: AppEventEnvelope }[]
      >`SELECT payload AS envelope FROM events.outbox WHERE app_id='filesv2' AND kind='event' ORDER BY seq`
    ).map((row) => row.envelope);

  test("a committed upload publishes one file event at its readable parent, and receipt retries stay quiet", async () => {
    const actor = await user("arrival", "ipa");
    directory("freeipa", "users/arrival");
    directory("freeipa", "users/arrival/Inbox");
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    const opened = await service.upload(testCall(actor), {
      baseId,
      path: "Inbox/invoice.pdf",
      size: 12,
      onConflict: "error",
      idempotencyKey: crypto.randomUUID(),
    });
    expect(await uploadEvents()).toEqual([]);
    privateSession(opened.id).received = 12;
    await service.commitUpload(testCall(actor), { baseId, id: opened.id });
    await service.commitUpload(testCall(actor), { baseId, id: opened.id });
    const events = await uploadEvents();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "filesv2.entry.created",
      source: "filesv2",
      version: 1,
      subject: { type: "filesv2.entry", id: entryRefId(baseId, "Inbox/invoice.pdf") },
      place: { type: "filesv2.entry", id: entryRefId(baseId, "Inbox") },
      data: {},
    });
    expect((await service.entryById(testCall(actor), events[0]!.subject.id)).entry.path).toBe("Inbox/invoice.pdf");
    expect((await service.entryById(testCall(actor), events[0]!.place!.id)).entry).toMatchObject({ path: "Inbox", directory: true });
  });

  test("long-path arrivals retain public bounded refs that the entry reader resolves", async () => {
    const actor = await user("long-arrival", "ipa");
    directory("freeipa", "users/long-arrival");
    let folder = "";
    for (let i = 0; i < 5; i++) {
      folder = [folder, `folder-${i}-${"x".repeat(90)}`].filter(Boolean).join("/");
      directory("freeipa", `users/long-arrival/${folder}`);
    }
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    const path = `${folder}/invoice.pdf`;
    const opened = await service.upload(testCall(actor), {
      baseId,
      path,
      size: 0,
      onConflict: "error",
      idempotencyKey: crypto.randomUUID(),
    });
    await service.commitUpload(testCall(actor), { baseId, id: opened.id });
    const event = (await uploadEvents())[0]!;
    expect(event.subject.id).toMatch(/^p:[a-f0-9]{64}$/);
    expect(event.place!.id).toMatch(/^p:[a-f0-9]{64}$/);
    expect((await service.entryById(testCall(actor), event.subject.id)).entry.path).toBe(path);
    expect((await service.entryById(testCall(actor), event.place!.id)).entry.path).toBe(folder);
  });

  test("the entry reader accepts a storage root ref as an authorized folder place", async () => {
    const actor = await user("root-reader", "ipa");
    directory("freeipa", "users/root-reader");
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    const ref = entryRefId(baseId, "")!;
    expect(await service.entryById(testCall(actor), ref)).toMatchObject({
      base: { id: baseId },
      entry: { path: "", directory: true },
      resourceId: ref,
    });
    const other = await user("other-root-reader", "ipa");
    directory("freeipa", "users/other-root-reader");
    await expect(service.entryById(testCall(other), ref)).rejects.toMatchObject({ code: "not_found" });
    directory("freeipa", "users/root-reader", 999, 999, "0700");
    await expect(service.entryById(testCall(actor), ref)).rejects.toMatchObject({ code: "ownership_mismatch", status: 403 });
    directory("freeipa", "users/root-reader", 1001, 2001, "0300");
    await expect(service.entryById(testCall(actor), ref)).rejects.toMatchObject({ code: "forbidden", status: 403 });
  });

  test("publication refreshes a replaced parent folder's stable ref before Filegate commits", async () => {
    const actor = await user("parent-arrival", "local", true);
    directory("cloud", "users/parent-arrival", 0, 0, "0700");
    await service.adopt(testCall(actor), { area: "cloud", kind: "users", identityId: id(actor) });
    const folder = directory("cloud", "users/parent-arrival/Inbox", 0, 0, "0700");
    const firstId = "11111111-1111-4111-8111-111111111111";
    const secondId = "22222222-2222-4222-8222-222222222222";
    nodes.set("cloud:users/parent-arrival/Inbox", { ...folder, id: firstId });
    stableIds = true;
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    const opened = await service.upload(testCall(actor), {
      baseId,
      path: "Inbox/report.txt",
      size: 0,
      onConflict: "error",
      idempotencyKey: crypto.randomUUID(),
    });
    nodes.set("cloud:users/parent-arrival/Inbox", { ...folder, id: secondId });
    await service.commitUpload(testCall(actor), { baseId, id: opened.id });
    expect((await uploadEvents())[0]!.place!.id).toBe(stableEntryRefId(baseId, secondId)!);
  });

  test("a completion transaction failure rolls back the event and recovers from Filegate without a second upload", async () => {
    const actor = await user("rollback-arrival", "local", true);
    directory("cloud", "users/rollback-arrival", 0, 0, "0700");
    await service.adopt(testCall(actor), { area: "cloud", kind: "users", identityId: id(actor) });
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    const opened = await service.upload(testCall(actor), {
      baseId,
      path: "receipt.txt",
      size: 0,
      onConflict: "error",
      idempotencyKey: crypto.randomUUID(),
    });
    await sql`CREATE FUNCTION filesv2.fail_upload_event_test() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'completion_rollback_test'; END $$`.simple();
    await sql`CREATE TRIGGER fail_upload_event_test BEFORE UPDATE ON filesv2.uploads
      FOR EACH ROW WHEN (NEW.state='committed') EXECUTE FUNCTION filesv2.fail_upload_event_test()`.simple();
    try {
      await expect(service.commitUpload(testCall(actor), { baseId, id: opened.id })).rejects.toThrow("completion_rollback_test");
      expect(privateSession(opened.id).state).toBe("committed");
      expect(await uploadEvents()).toEqual([]);
      expect((await sql`SELECT state FROM filesv2.uploads WHERE id=${opened.id}`)[0]!.state).toBe("open");
    } finally {
      await sql`DROP TRIGGER fail_upload_event_test ON filesv2.uploads`.simple();
      await sql`DROP FUNCTION filesv2.fail_upload_event_test()`.simple();
    }
    await service.commitUpload(testCall(actor), { baseId, id: opened.id });
    await service.commitUpload(testCall(actor), { baseId, id: opened.id });
    expect(await uploadEvents()).toHaveLength(1);
  });

  test("replacement upload publishes the replacement fact, never its internal revisions", async () => {
    const actor = await user("replacement", "local", true);
    directory("cloud", "users/replacement", 0, 0, "0700");
    await service.adopt(testCall(actor), { area: "cloud", kind: "users", identityId: id(actor) });
    directory("cloud", "users/replacement/report.txt", 0, 0, "0600", false);
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    const opened = await service.upload(testCall(actor), {
      baseId,
      path: "report.txt",
      size: 0,
      onConflict: "overwrite",
      idempotencyKey: crypto.randomUUID(),
    });
    await service.commitUpload(testCall(actor), { baseId, id: opened.id });
    expect(await uploadEvents()).toMatchObject([{ type: "filesv2.entry.replaced", data: {} }]);
    expect(await uploadEvents()).toHaveLength(1);
    const event = (await uploadEvents())[0]!;
    expect(event.place!.id).toBe(entryRefId(baseId, "")!);
    expect(await service.entryById(testCall(actor), event.place!.id)).toMatchObject({
      entry: { path: "", directory: true },
      resourceId: event.place!.id,
    });
  });

  test("aborted, incomplete and failed uploads and folder creation publish no arrival", async () => {
    const actor = await user("cancelled", "local", true);
    directory("cloud", "users/cancelled", 0, 0, "0700");
    await service.adopt(testCall(actor), { area: "cloud", kind: "users", identityId: id(actor) });
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    const input = { baseId, path: "not-finished.txt", size: 4, onConflict: "error" as const, idempotencyKey: crypto.randomUUID() };
    const opened = await service.upload(testCall(actor), input);
    await expect(service.commitUpload(testCall(actor), { baseId, id: opened.id })).rejects.toMatchObject({ code: "upload_incomplete" });
    await service.abortUpload(testCall(actor), { baseId, id: opened.id });
    await expect(service.commitUpload(testCall(actor), { baseId, id: opened.id })).rejects.toMatchObject({ code: "upload_closed" });
    const failed = await service.upload(testCall(actor), { ...input, path: "conflict.txt", size: 0, idempotencyKey: crypto.randomUUID() });
    directory("cloud", "users/cancelled/conflict.txt", 0, 0, "0600", false);
    await expect(service.commitUpload(testCall(actor), { baseId, id: failed.id })).rejects.toMatchObject({ status: 412 });
    await service.mkdir(testCall(actor), { baseId, path: "folder" });
    expect(await uploadEvents()).toEqual([]);
  });

  test("folder upload emits one bounded fact per committed file, without traversing existing children", async () => {
    const actor = await user("bulk-arrival", "local", true);
    directory("cloud", "users/bulk-arrival", 0, 0, "0700");
    await service.adopt(testCall(actor), { area: "cloud", kind: "users", identityId: id(actor) });
    directory("cloud", "users/bulk-arrival/Inbox", 0, 0, "0700");
    for (let i = 0; i < 50; i++) directory("cloud", `users/bulk-arrival/Inbox/existing-${i}.txt`, 0, 0, "0600", false);
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    for (let i = 0; i < 25; i++) {
      const opened = await service.upload(testCall(actor), {
        baseId,
        path: `Inbox/new-${i}.txt`,
        size: 0,
        onConflict: "error",
        idempotencyKey: crypto.randomUUID(),
      });
      await service.commitUpload(testCall(actor), { baseId, id: opened.id });
    }
    const events = await uploadEvents();
    expect(events).toHaveLength(25);
    expect(new Set(events.map((event) => event.subject.id)).size).toBe(25);
    for (const event of events) {
      expect(event.place).toEqual({ type: "filesv2.entry", id: entryRefId(baseId, "Inbox")! });
      expect(Buffer.byteLength(JSON.stringify(event))).toBeLessThan(512);
    }
  });

  test("a lost Filegate commit response recovers exactly one arrival", async () => {
    const actor = await user("recovered-arrival", "local", true);
    directory("cloud", "users/recovered-arrival", 0, 0, "0700");
    await service.adopt(testCall(actor), { area: "cloud", kind: "users", identityId: id(actor) });
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    const opened = await service.upload(testCall(actor), {
      baseId,
      path: "received.txt",
      size: 0,
      onConflict: "error",
      idempotencyKey: crypto.randomUUID(),
    });
    lostCommitResponse = true;
    await expect(service.commitUpload(testCall(actor), { baseId, id: opened.id })).rejects.toThrow("lost_response");
    expect(await uploadEvents()).toEqual([]);
    await service.commitUpload(testCall(actor), { baseId, id: opened.id });
    expect(await uploadEvents()).toHaveLength(1);
  });

  test("inbox conflict renaming announces the final file and its containing folder", async () => {
    const actor = await user("inbox-arrival", "ipa");
    directory("freeipa", "users/inbox-arrival");
    directory("freeipa", "users/inbox-arrival/Inbox");
    directory("freeipa", "users/inbox-arrival/Inbox/report.pdf", 1001, 2001, "0600", false);
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    const share = await service.createShare(testCall(actor), { baseId, kind: "inbox", folder: "Inbox", title: "Inbox" });
    const token = share.url.split("/").at(-1)!;
    const opened = await service.publicInboxUpload(token, { name: "report.pdf", size: 0, idempotencyKey: crypto.randomUUID() });
    await service.publicInboxCommit(token, opened.id);
    await service.publicInboxCommit(token, opened.id);
    expect(await uploadEvents()).toHaveLength(1);
    expect((await uploadEvents())[0]).toMatchObject({
      type: "filesv2.entry.created",
      subject: { id: entryRefId(baseId, "Inbox/report-01.pdf") },
      place: { id: entryRefId(baseId, "Inbox") },
      data: {},
    });
  });

  test("uploads open a bound Filegate session and publish only after the owner commits a complete transfer", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    directory("freeipa", "users/alice/Reports");
    directory("freeipa", "users/alice/existing.txt", 1001, 2001, "0640", false);
    directory("freeipa", "users/alice/ReadOnly", 999, 2001, "0750");
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    const opened = await service.upload(testCall(actor), {
      idempotencyKey: crypto.randomUUID(),
      baseId,
      path: "Reports/new.txt",
      size: 12,
      onConflict: "error",
    });
    expect(opened).toMatchObject({
      path: "Reports/new.txt",
      size: 12,
      chunkSize: 4,
      url: `http://localhost:4000/v1/direct/${sessionKeys.get(opened.id)}.renewed`,
    });
    expect(privateSession(opened.id)?.ownership).toEqual({ uid: 1001, gid: 2001, mode: "0600" });
    await expect(service.commitUpload(testCall(actor), { baseId, id: opened.id })).rejects.toMatchObject({ code: "upload_incomplete" });
    privateSession(opened.id)!.received = 12;
    expect((await service.uploadLease(testCall(actor), { baseId, id: opened.id })).url).toContain("renewed");
    const committed = await service.commitUpload(testCall(actor), { baseId, id: opened.id });
    expect(committed.entry).toMatchObject({ path: "Reports/new.txt", size: 12, directory: false });
    expect(nodes.get("freeipa:users/alice/Reports/new.txt")).toMatchObject({ uid: 1001, gid: 2001, mode: "0600" });
    // Repeating the commit is idempotent and no longer talks to Filegate.
    sessions.delete(sessionKeys.get(opened.id)!);
    expect((await service.commitUpload(testCall(actor), { baseId, id: opened.id })).entry.path).toBe("Reports/new.txt");
    expect(await service.capabilityUploadStatus(testCall(actor), { baseId, id: opened.id })).toMatchObject({
      state: "completed",
      entry: { path: "Reports/new.txt" },
    });
    let cancelled = false;
    const replayBody = new ReadableStream<Uint8Array>({
      cancel() {
        cancelled = true;
      },
    });
    expect(
      (await service.capabilityUpload(testCall(actor), { baseId, id: opened.id }, replayBody, new AbortController().signal)).entry.path,
    ).toBe("Reports/new.txt");
    expect(cancelled).toBe(true);
    await expect(service.uploadLease(testCall(actor), { baseId, id: opened.id })).rejects.toMatchObject({ code: "upload_closed" });
    // Existing names are only replaced when the client asks for it.
    await expect(
      service.upload(testCall(actor), { idempotencyKey: crypto.randomUUID(), baseId, path: "existing.txt", size: 1, onConflict: "error" }),
    ).rejects.toMatchObject({ status: 409 });
    const replace = await service.upload(testCall(actor), {
      idempotencyKey: crypto.randomUUID(),
      baseId,
      path: "existing.txt",
      size: 1,
      onConflict: "overwrite",
    });
    expect(replace.path).toBe("existing.txt");
    await expect(
      service.upload(testCall(actor), { idempotencyKey: crypto.randomUUID(), baseId, path: "Reports", size: 1, onConflict: "overwrite" }),
    ).rejects.toMatchObject({ code: "not_file" });
    await expect(
      service.upload(testCall(actor), {
        idempotencyKey: crypto.randomUUID(),
        baseId,
        path: "ReadOnly/x.txt",
        size: 1,
        onConflict: "error",
      }),
    ).rejects.toMatchObject({ code: "forbidden" });
    await expect(
      service.upload(testCall(actor), { idempotencyKey: crypto.randomUUID(), baseId, path: "trash/x.txt", size: 1, onConflict: "error" }),
    ).rejects.toMatchObject({ code: "reserved_path" });
    await expect(
      service.upload(testCall(actor), {
        idempotencyKey: crypto.randomUUID(),
        baseId,
        path: "huge.bin",
        size: 5_000_000,
        onConflict: "error",
      }),
    ).rejects.toMatchObject({ code: "insufficient_space" });
    // Another user cannot commit, renew or abort a session they did not open.
    const bob = await user("bob", "ipa");
    directory("freeipa", "users/bob");
    await expect(service.commitUpload(testCall(bob), { baseId, id: replace.id })).rejects.toMatchObject({ code: "not_found" });
    await expect(service.abortUpload(testCall(bob), { baseId, id: replace.id })).rejects.toMatchObject({ code: "not_found" });
    await service.abortUpload(testCall(actor), { baseId, id: replace.id });
    expect(privateSession(replace.id)?.state).toBe("aborted");
    await expect(service.commitUpload(testCall(actor), { baseId, id: replace.id })).rejects.toMatchObject({ code: "upload_closed" });
    await service.abortUpload(testCall(actor), { baseId, id: replace.id });
  });
  test("private upload commits wait for a root lock released within the budget", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    const upload = await service.upload(testCall(actor), {
      baseId,
      path: "waiting.txt",
      size: 4,
      onConflict: "error",
      idempotencyKey: crypto.randomUUID(),
    });
    privateSession(upload.id).received = 4;
    const entered = Promise.withResolvers<void>();
    const holder = withRootLock("freeipa", async () => {
      entered.resolve();
      await Bun.sleep(300);
    });
    try {
      await entered.promise;
      expect((await service.commitUpload(testCall(actor), { baseId, id: upload.id })).entry).toMatchObject({
        path: "waiting.txt",
        size: 4,
      });
      expect(nodes.has("freeipa:users/alice/waiting.txt")).toBe(true);
    } finally {
      await holder;
    }
  });
  test("private upload commits answer busy only after the five-second root lock wait", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    const upload = await service.upload(testCall(actor), {
      baseId,
      path: "busy.txt",
      size: 4,
      onConflict: "error",
      idempotencyKey: crypto.randomUUID(),
    });
    privateSession(upload.id).received = 4;
    await withRootLock("freeipa", async () => {
      const started = performance.now();
      await expect(service.commitUpload(testCall(actor), { baseId, id: upload.id })).rejects.toMatchObject({
        code: "operation_busy",
        status: 503,
      });
      expect(performance.now() - started).toBeGreaterThanOrEqual(ROOT_LOCK_WAIT_MS - 100);
      expect(performance.now() - started).toBeLessThan(ROOT_LOCK_WAIT_MS + 2_000);
      expect(nodes.has("freeipa:users/alice/busy.txt")).toBe(false);
      expect(privateSession(upload.id).state).toBe("open");
    });
  }, 15_000);
  test("capability uploads answer busy immediately without consuming the body when their upload lock is held", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    const upload = await service.upload(testCall(actor), {
      baseId,
      path: "busy-capability.txt",
      size: 4,
      onConflict: "error",
      idempotencyKey: crypto.randomUUID(),
    });
    let consumed = false;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          consumed = true;
          controller.enqueue(new TextEncoder().encode("1234"));
          controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    try {
      await withUploadLock(upload.id, async () => {
        const started = performance.now();
        await expect(
          service.capabilityUpload(testCall(actor), { baseId, id: upload.id }, body, new AbortController().signal),
        ).rejects.toMatchObject({
          code: "operation_busy",
          status: 409,
        });
        expect(performance.now() - started).toBeLessThan(1_000);
        expect(consumed).toBe(false);
      });
    } finally {
      await body.cancel();
    }
  });
  test("an entry the person may not read answers as a missing one; a folder they may not pass answers alike for both", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    directory("freeipa", "users/alice/Fremd", 999, 999, "0700");
    directory("freeipa", "users/alice/Fremd/innen", 999, 999, "0700");
    directory("freeipa", "users/alice/geheim.txt", 999, 999, "0600", false);
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    // what a caller hears, as the API maps it (a Filegate refusal or absence by its status)
    const outcome = (run: () => Promise<unknown>) =>
      run().then(
        () => "read",
        (error: unknown) =>
          error instanceof FilesError
            ? `${error.status} ${error.code}`
            : error instanceof FilegateError
              ? `${error.status} ${filegateErrorCode(error)}`
              : String(error),
      );
    const call = testCall(actor);
    // below a folder the person may read: an unreadable folder or file and a missing one look the same
    expect(await outcome(() => service.list(call, { baseId, path: "Fremd" }))).toBe("404 not_found");
    expect(await outcome(() => service.list(call, { baseId, path: "Fehlt" }))).toBe("404 not_found");
    expect(await outcome(() => service.download(call, { baseId, path: "geheim.txt" }))).toBe("404 not_found");
    expect(await outcome(() => service.download(call, { baseId, path: "fehlt.txt" }))).toBe("404 not_found");
    // below a folder the person may not pass, both are refused alike
    const inside = await outcome(() => service.list(call, { baseId, path: "Fremd/innen" }));
    expect(inside).toBe(await outcome(() => service.list(call, { baseId, path: "Fremd/fehlt" })));
    expect(inside).toStartWith("403");
    // and the folder they lie in does not name them
    expect((await service.list(call, { baseId })).items.map((item) => item.name)).toEqual([]);
  });
  test("a folder lists no FreeIPA entry the person cannot read, on any page, through the old page, the API and a capability", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    directory("freeipa", "users/alice/Projekte");
    directory("freeipa", "users/alice/Fremd-Geheim", 999, 999, "0700");
    // three pages of 50 folders: readable ones, then only unreadable ones, then one more readable one
    const two = (index: number) => String(index).padStart(2, "0");
    for (let index = 0; index < 50; index++) directory("freeipa", `users/alice/Projekte/d-${two(index)}`);
    for (let index = 0; index < 50; index++) directory("freeipa", `users/alice/Projekte/x-Fremd-${two(index)}`, 999, 999, "0700");
    directory("freeipa", "users/alice/Projekte/y-Lesbar");
    const names = (items: { name: string }[]) => items.map((item) => item.name);
    const readable = Array.from({ length: 50 }, (_, index) => `d-${two(index)}`);
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    expect(names((await service.list(testCall(actor), { baseId })).items)).toEqual(["Projekte"]);
    // the middle page is filtered out entirely and still goes on to the readable one after it
    const first = await service.list(testCall(actor), { baseId, path: "Projekte", type: "directories" });
    expect(names(first.items)).toEqual(readable);
    const second = await service.list(testCall(actor), { baseId, path: "Projekte", type: "directories", after: first.next! });
    expect(second.items).toEqual([]);
    expect(second.next).toBeString();
    const third = await service.list(testCall(actor), { baseId, path: "Projekte", type: "directories", after: second.next! });
    expect(third).toMatchObject({ items: [expect.objectContaining({ name: "y-Lesbar" })], next: null });

    // The callers read through the same service: the browser's listing API, a capability and the old folder page.
    const shared = (await import(".")).filesService;
    const spies: { mockRestore: () => void }[] = [
      spyOn(shared, "bases").mockImplementation((call) => service.bases(call)),
      spyOn(shared, "list").mockImplementation((call, input) => service.list(call, input)),
    ];
    const hidden = (text: string) => {
      expect(text).not.toContain("Fremd-Geheim");
      expect(text).not.toContain("x-Fremd-");
    };
    try {
      const call = testCall(actor);
      // the browser's listing API, page by page (rate limit and role check stand aside here)
      const cloudServer = await import("@k2b/cloud/server");
      const pass: MiddlewareHandler = async (_c, next) => next();
      mock.module("@k2b/cloud/server", () => ({
        ...cloudServer,
        auth: { ...cloudServer.auth, requireRole: () => pass },
        rateLimit: () => pass,
      }));
      const { default: routes } = await import("../api");
      const api = new Hono<AuthContext>()
        .use("*", async (c, next) => {
          c.set("actor", actor);
          c.set("accessSubject", call.accessSubject);
          c.set("credentialKind", "session");
          await next();
        })
        .route("/", routes);
      const Page = z.object({ items: z.array(z.object({ name: z.string() })), next: z.string().nullable() });
      const entries = async (query: Record<string, string>) => {
        const response = await api.request(`/bases/${encodeURIComponent(baseId)}/entries?${new URLSearchParams(query)}`);
        expect(response.status).toBe(200);
        const text = await response.text();
        hidden(text);
        return Page.parse(JSON.parse(text));
      };
      expect(names((await entries({})).items)).toEqual(["Projekte"]);
      const apiFirst = await entries({ path: "Projekte", type: "directories" });
      expect(names(apiFirst.items)).toEqual(readable);
      const apiSecond = await entries({ path: "Projekte", type: "directories", after: apiFirst.next! });
      expect(apiSecond.items).toEqual([]);
      expect(apiSecond.next).toBeString();
      const apiThird = await entries({ path: "Projekte", type: "directories", after: apiSecond.next! });
      expect(apiThird).toEqual({ items: [expect.objectContaining({ name: "y-Lesbar" })], next: null });

      // a capability that lists the top of each storage
      const { filesCapabilities } = await import("../capabilities");
      const user = actor.kind === "user" ? actor.user : null;
      const listed = JSON.stringify(
        await filesCapabilities.queries["entry.search"].run(
          { query: "", tags: [], limit: 50 },
          {
            authority: testAuthority(actor),
            actor,
            accessSubject: call.accessSubject,
            user: user!,
            locale: "en",
            requestId: "test",
            origin: "app",
            signal: new AbortController().signal,
          },
        ),
      );
      expect(listed).toContain("Projekte");
      hidden(listed);

      // the old folder page, as the server renders it, with all three pages of the folder
      const { resolve } = await import("node:path");
      const { registerSsrTestPlugin } = await import("../../../../../../packages/ui/test/ssr-test-plugin");
      registerSsrTestPlugin({ dev: true, rootDir: resolve(import.meta.dir, "../.."), componentRoots: [] });
      const { stubRailSnapshot } = await import("../../../../../../tests/fixtures/rail-snapshot");
      const settings = await import("@k2b/cloud/server/middleware/settings");
      const consent = await import("@k2b/cloud/ssr/panel-consent");
      spies.push(
        stubRailSnapshot(),
        spyOn(settings, "preloadLayoutAnnouncements").mockResolvedValue(undefined),
        spyOn(consent, "preloadPanelConsent").mockResolvedValue(undefined),
      );
      const { default: page } = await import("../frontend/page");
      const pages = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>()
        .use(async (c, next) => {
          c.set("runtime", { apps: [] });
          if (user) c.set("user", user);
          c.set("actor", actor);
          c.set("accessSubject", call.accessSubject);
          c.set("credentialKind", "session");
          await next();
        })
        .get("/app/filesv2", ...page);
      const render = async (query: Record<string, string>) => {
        const response = await pages.request(`/app/filesv2?${new URLSearchParams({ base: baseId, ...query })}`);
        expect(response.status).toBe(200);
        const html = await response.text();
        hidden(html);
        return html;
      };
      expect(await render({ path: "" })).toContain("Projekte");
      const folder = await render({ path: "Projekte", pages: "3" });
      expect(folder).toContain("d-01");
      expect(folder).toContain("y-Lesbar");
      // the start page carries the name of what it shows, in the browser's tab as well
      const title = async (query: string) =>
        (await (await pages.request(`/app/filesv2${query}`)).text()).match(/<title>([^<]*)<\/title>/)?.[1];
      expect(await title("?favorites=all")).toContain("Favorites");
      expect(await title("")).toContain("Recent");
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
  test("file chooser pages show readable children per base and path, and saves create once and conflict by name", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    directory("freeipa", "users/alice/Reports");
    directory("freeipa", "users/alice/Reports/q3.pdf", 1001, 2001, "0640", false);
    directory("freeipa", "users/alice/Reports/notes.txt", 1001, 2001, "0640", false);
    directory("freeipa", "users/alice/Reports/secret.txt", 999, 999, "0600", false);
    directory("freeipa", "users/alice/Private", 999, 999, "0700");
    directory("freeipa", "users/alice/ReadOnly", 999, 2001, "0750");
    directory("freeipa", "users/alice/trash");
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    const ref = (path: string) => entryRefId(baseId, path)!;

    const top = await service.folder(testCall(actor), { id: ref(""), pageSize: 50 });
    expect(top).toMatchObject({ writable: true, next: null });
    // Unreadable folders and the trash never appear; readable ones do, even without write access.
    expect(top.items.map((item) => item.name)).toEqual(["ReadOnly", "Reports"]);
    expect((await service.folder(testCall(actor), { id: ref("ReadOnly"), pageSize: 50 })).writable).toBe(false);
    await expect(service.folder(testCall(actor), { id: ref("Private"), pageSize: 50 })).rejects.toMatchObject({ code: "not_found" });
    await expect(service.folder(testCall(actor), { id: ref("Reports/q3.pdf"), pageSize: 50 })).rejects.toMatchObject({
      code: "not_directory",
    });

    const names: string[] = [];
    let after: string | undefined;
    do {
      const page = await service.folder(testCall(actor), { id: ref("Reports"), after, pageSize: 1 });
      expect(page.items.length).toBeLessThanOrEqual(1);
      names.push(...page.items.map((item) => item.name));
      after = page.next ?? undefined;
    } while (after);
    expect(names).toEqual(["notes.txt", "q3.pdf"]);
    expect((await service.folder(testCall(actor), { id: ref("Reports"), q: " Q3 ", pageSize: 50 })).items.map((item) => item.path)).toEqual(
      ["Reports/q3.pdf"],
    );

    // A tree search from a folder ID finds readable names below it and reports the folder's own write permission.
    // Indexed FreeIPA search refuses a tree with an unreadable folder below, as Files search does (`Private` here).
    ipaIndexed = true;
    await expect(service.folderSearch(testCall(actor), { id: ref(""), q: "q3", pageSize: 50 })).rejects.toMatchObject({ status: 403 });
    const found = await service.folderSearch(testCall(actor), { id: ref("Reports"), q: "q3", pageSize: 50 });
    expect(found).toMatchObject({ writable: true, path: "Reports" });
    expect(found.items.map((item) => item.path)).toEqual(["Reports/q3.pdf"]);
    expect((await service.folderSearch(testCall(actor), { id: ref("Reports"), q: "secret", pageSize: 50 })).items).toEqual([]);
    expect((await service.folderSearch(testCall(actor), { id: ref("ReadOnly"), q: "q3", pageSize: 50 })).writable).toBe(false);
    ipaIndexed = false;

    // Another account cannot browse or save into this base, whatever ID it holds.
    const bob = await user("bob", "ipa");
    directory("freeipa", "users/bob");
    await expect(service.folder(testCall(bob), { id: ref("Reports"), pageSize: 50 })).rejects.toMatchObject({ code: "not_found" });
    await expect(service.folderSearch(testCall(bob), { id: ref("Reports"), q: "q3", pageSize: 50 })).rejects.toMatchObject({
      code: "not_found",
    });
    await expect(service.folderLocation(testCall(bob), ref("Reports"))).rejects.toMatchObject({ code: "not_found" });

    const folder = await service.folderLocation(testCall(actor), ref("Reports"));
    expect(folder).toEqual({ baseId, path: "Reports" });
    expect(await service.folderLocation(testCall(actor), ref(""))).toEqual({ baseId, path: "" });
    await expect(service.folderLocation(testCall(actor), ref("Private"))).rejects.toMatchObject({ code: "not_found" });
    const save = (name: string, idempotencyKey: string) =>
      service.upload(testCall(actor), {
        baseId: folder.baseId,
        path: `${folder.path}/${name}`,
        size: 12,
        onConflict: "error",
        idempotencyKey,
      });
    const key = crypto.randomUUID();
    const opened = await save("q4.pdf", key);
    expect((await save("q4.pdf", key)).id).toBe(opened.id);
    privateSession(opened.id)!.received = 12;
    await service.commitUpload(testCall(actor), { baseId, id: opened.id });
    // Retrying the committed save answers with the same transfer instead of a second file or a conflict.
    expect(await save("q4.pdf", key)).toMatchObject({ id: opened.id, state: "committed" });
    await expect(save("q4.pdf", crypto.randomUUID())).rejects.toMatchObject({ code: "path_conflict", status: 409 });
    await expect(save("q3.pdf", crypto.randomUUID())).rejects.toMatchObject({ code: "path_conflict", status: 409 });
    await expect(
      service.upload(testCall(actor), {
        baseId,
        path: "ReadOnly/new.pdf",
        size: 1,
        onConflict: "error",
        idempotencyKey: crypto.randomUUID(),
      }),
    ).rejects.toMatchObject({ code: "forbidden" });
  });
  test("folder readmes ignore listing filters and pages, select casing deterministically and obey Unix read access", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    directory("freeipa", "users/alice/nested");
    directory("freeipa", "users/alice/nested/README.md", 1001, 2001, "0600", false);
    directory("freeipa", "users/alice/ReAdMe.Md", 1001, 2001, "0600", false);
    directory("freeipa", "users/alice/readme.md", 1001, 2001, "0600", false);
    directory("freeipa", "users/alice/README.md", 1001, 2001, "0600", false);
    for (let i = 0; i < 1001; i++) directory("freeipa", `users/alice/000-${i}`, 1001, 2001, "0600", false);
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    expect((await service.list(testCall(actor), { baseId, type: "directories" })).readme?.name).toBe("README.md");
    expect((await service.search(testCall(actor), { baseId, q: "000", scope: "folder" })).readme?.name).toBe("README.md");
    nodes.delete("freeipa:users/alice/README.md");
    expect((await service.list(testCall(actor), { baseId })).readme?.name).toBe("readme.md");
    nodes.delete("freeipa:users/alice/readme.md");
    expect((await service.list(testCall(actor), { baseId })).readme?.name).toBe("ReAdMe.Md");
    nodes.get("freeipa:users/alice/ReAdMe.Md")!.mode = "0000";
    expect((await service.list(testCall(actor), { baseId })).readme).toBeNull();
    for (let i = 1001; i < 10001; i++) directory("freeipa", `users/alice/000-${i}`, 1001, 2001, "0600", false);
    expect((await service.list(testCall(actor), { baseId, type: "directories" })).readme).toBeNull();
  });
  test("capability transfers reject stale reads, incomplete bodies, concurrent writers and cancellation before commit", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    directory("freeipa", "users/alice/source.txt", 1001, 2001, "0600", false);
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    await expect(
      service.capabilityDownload(
        testCall(actor),
        { id: entryRefId(baseId, "source.txt")!, revision: "stale" },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: "write_conflict" });
    for (const length of [3, 5]) {
      const upload = await service.upload(testCall(actor), {
        idempotencyKey: crypto.randomUUID(),
        baseId,
        path: `bad-${length}`,
        size: 4,
        onConflict: "error",
      });
      await expect(
        service.capabilityUpload(
          testCall(actor),
          { baseId, id: upload.id },
          new Blob([new Uint8Array(length)]).stream(),
          new AbortController().signal,
        ),
      ).rejects.toThrow();
      expect(privateSession(upload.id).state).toBe("open");
      expect(nodes.has(`freeipa:users/alice/bad-${length}`)).toBe(false);
    }
    const upload = await service.upload(testCall(actor), {
      idempotencyKey: crypto.randomUUID(),
      baseId,
      path: "cancelled.bin",
      size: 4,
      onConflict: "error",
    });
    const controller = new AbortController();
    // Abort during the final receipt read, after body consumption and initial abort check.
    afterSegment = () => {
      afterSessionRead = () => controller.abort();
    };
    try {
      await expect(
        service.capabilityUpload(testCall(actor), { baseId, id: upload.id }, new Blob(["1234"]).stream(), controller.signal),
      ).rejects.toThrow();
      expect(privateSession(upload.id).state).toBe("open");
      expect(nodes.has("freeipa:users/alice/cancelled.bin")).toBe(false);
    } finally {
      afterSegment = undefined;
      afterSessionRead = undefined;
    }
    const entered = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>();
    privateSession(upload.id).received = 0;
    const first = service.capabilityUpload(
      testCall(actor),
      { baseId, id: upload.id },
      new ReadableStream(
        {
          async pull(c) {
            entered.resolve();
            await release.promise;
            c.enqueue(new TextEncoder().encode("1234"));
            c.close();
          },
        },
        { highWaterMark: 0 },
      ),
      new AbortController().signal,
    );
    // The body is consumed only after the upload lock has been acquired.
    await entered.promise;
    try {
      await expect(
        service.capabilityUpload(testCall(actor), { baseId, id: upload.id }, new Blob(["1234"]).stream(), new AbortController().signal),
      ).rejects.toMatchObject({ code: "operation_busy" });
    } finally {
      release.resolve();
    }
    expect((await first).entry.path).toBe("cancelled.bin");
  });
  test("capability upload locks reject concurrent writers without exhausting domain connections", async () => {
    const release = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    const id = crypto.randomUUID();
    const first = withUploadLock(id, async () => {
      entered.resolve();
      await release.promise;
    });
    try {
      await entered.promise;
      await expect(withUploadLock(id, async () => {})).rejects.toThrow("operation_busy");
      const probes = await Promise.all(Array.from({ length: 10 }, () => sql`SELECT 1 AS value`));
      expect(probes.every((rows) => rows[0].value === 1)).toBe(true);
    } finally {
      release.resolve();
      await first;
    }
    expect(await withUploadLock(id, async () => "released")).toBe("released");
  });
  test("a crashed lock holder frees the root and the upload after its lease expires", async () => {
    const id = crypto.randomUUID();
    const root = `crashed-${id}`;
    // Another process that acquired the same leases with a short TTL and never released them.
    const crashed = getProcessSync().mutex({ id: "filesv2:operations", ttlMs: 1_000, retry: { maxAttempts: 1 } });
    expect(await crashed.acquire({ resource: `upload:${id}` })).not.toBeNull();
    expect(await crashed.acquire({ resource: `root:${root}` })).not.toBeNull();
    await expect(withUploadLock(id, async () => "ran")).rejects.toThrow("operation_busy");
    await expect(withRootLock(root, async () => "ran")).rejects.toThrow("operation_busy");
    const recovered = async (attempt: () => Promise<string>) => {
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        try {
          return await attempt();
        } catch {
          await Bun.sleep(250);
        }
      }
      return "still busy";
    };
    expect(await recovered(() => withUploadLock(id, async () => "ran"))).toBe("ran");
    expect(await recovered(() => withRootLock(root, async () => "ran"))).toBe("ran");
  });
  test("root locks make one immediate attempt without a wait or with an already-spent budget", async () => {
    const root = `fail-fast-${crypto.randomUUID()}`;
    const spent = AbortSignal.abort();
    await withRootLock(root, async () => {
      const started = performance.now();
      await expect(withRootLock(root, async () => "ran")).rejects.toThrow("operation_busy");
      expect(performance.now() - started).toBeLessThan(1_000);
      const abortedStarted = performance.now();
      await expect(withRootLock(root, async () => "ran", spent)).rejects.toThrow("operation_busy");
      expect(performance.now() - abortedStarted).toBeLessThan(1_000);
    });
    // An exhausted wait still tries once when the root is free.
    expect(await withRootLock(root, async () => "ran", spent)).toBe("ran");
  });
  test("a caller signal never extends the root lock wait past the budget", async () => {
    const root = `bounded-wait-${crypto.randomUUID()}`;
    const neverAborts = new AbortController().signal;
    await withRootLock(root, async () => {
      const started = performance.now();
      await expect(withRootLock(root, async () => "ran", neverAborts)).rejects.toThrow("operation_busy");
      expect(performance.now() - started).toBeGreaterThanOrEqual(ROOT_LOCK_WAIT_MS - 100);
      expect(performance.now() - started).toBeLessThan(ROOT_LOCK_WAIT_MS + 2_000);
    });
  }, 15_000);
  test("a commit whose response was lost is recovered from the Filegate session record", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    const opened = await service.upload(testCall(actor), {
      idempotencyKey: crypto.randomUUID(),
      baseId,
      path: "lost.txt",
      size: 0,
      onConflict: "error",
    });
    lostCommitResponse = true;
    await expect(service.commitUpload(testCall(actor), { baseId, id: opened.id })).rejects.toThrow("lost_response");
    const recovered = await service.commitUpload(testCall(actor), { baseId, id: opened.id });
    expect(recovered.entry).toMatchObject({ path: "lost.txt", size: 0 });
    const gone = await service.upload(testCall(actor), {
      idempotencyKey: crypto.randomUUID(),
      baseId,
      path: "expired.txt",
      size: 2,
      onConflict: "error",
    });
    privateSession(gone.id)!.state = "expired";
    await expect(service.commitUpload(testCall(actor), { baseId, id: gone.id })).rejects.toMatchObject({ code: "upload_closed" });
  });
  test("private uploads reserve before creation and recover the original session and terminal receipt", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    const input = { baseId, path: "receipt.txt", size: 0, onConflict: "error" as const, idempotencyKey: crypto.randomUUID() };
    lostCreateResponse = true;
    await expect(service.upload(testCall(actor), input)).rejects.toThrow("lost_create_response");
    const [pending] = await sql`SELECT * FROM filesv2.uploads WHERE id=${input.idempotencyKey}`;
    expect(pending).toMatchObject({
      state: "open",
      filegate_session_id: null,
      write_options: { onConflict: "error" },
      execution: { uid: 1001, gid: 2001 },
    });
    const count = sessions.size;
    const opened = await service.upload(testCall(actor), input);
    expect(opened.id).toBe(input.idempotencyKey);
    expect(privateSession(opened.id).id).not.toBe(opened.id);
    expect(sessions.size).toBe(count);
    await expect(service.upload(testCall(actor), { ...input, size: 1 })).rejects.toMatchObject({ code: "upload_changed" });
    await expect(service.upload(testCall(actor), { ...input, onConflict: "overwrite" })).rejects.toMatchObject({ code: "upload_changed" });
    await service.commitUpload(testCall(actor), { baseId, id: opened.id });
    const repeated = await service.upload(testCall(actor), input);
    expect(repeated).toMatchObject({ id: opened.id, state: "committed" });
    expect(repeated.url).toBeUndefined();
    expect(sessions.size).toBe(count);
    // Recovery can receive a terminal create replay with no lease at all.
    const terminalInput = { ...input, path: "already-published.txt", idempotencyKey: crypto.randomUUID() };
    lostCreateResponse = true;
    await expect(service.upload(testCall(actor), terminalInput)).rejects.toThrow("lost_create_response");
    const terminal = privateSession(terminalInput.idempotencyKey);
    terminal.state = "committed";
    terminal.result = { ...directory("freeipa", "users/alice/already-published.txt", 1001, 2001, "0600", false), size: 0 };
    nodes.set("freeipa:users/alice/already-published.txt", terminal.result);
    expect(await service.upload(testCall(actor), terminalInput)).toMatchObject({ id: terminalInput.idempotencyKey, state: "committed" });
    expect((await service.commitUpload(testCall(actor), { baseId, id: terminalInput.idempotencyKey })).entry.path).toBe(
      "already-published.txt",
    );
  });
  test("private upload recovery never recreates missing or old ambiguous receipts", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    const input = { baseId, path: "unknown.txt", size: 0, onConflict: "error" as const, idempotencyKey: crypto.randomUUID() };
    const opened = await service.upload(testCall(actor), input);
    sessions.delete(sessionKeys.get(opened.id)!);
    await expect(service.upload(testCall(actor), input)).rejects.toMatchObject({ code: "receipt_unknown" });
    await expect(service.commitUpload(testCall(actor), { baseId, id: opened.id })).rejects.toMatchObject({ code: "receipt_unknown" });
    expect(sessions.size).toBe(0);
    const old = { ...input, path: "old.txt", idempotencyKey: crypto.randomUUID() };
    lostCreateResponse = true;
    await expect(service.upload(testCall(actor), old)).rejects.toThrow("lost_create_response");
    await sql`UPDATE filesv2.uploads SET created_at=now()-interval '8 days' WHERE id=${old.idempotencyKey}`;
    const count = sessions.size;
    await expect(service.upload(testCall(actor), old)).rejects.toMatchObject({ code: "receipt_unknown" });
    expect(sessions.size).toBe(count);
  });
  test("managed private uploads capture revisions and reject publication after another write", async () => {
    const actor = await user("alice", "local", true);
    directory("cloud", "users/alice", 0, 0, "0700");
    await service.adopt(testCall(actor), { area: "cloud", kind: "users", identityId: id(actor) });
    directory("cloud", "users/alice/report.txt", 0, 0, "0600", false);
    const before = nodes.get("cloud:users/alice/report.txt")!;
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    const input = { baseId, path: "report.txt", size: 12, onConflict: "overwrite" as const, idempotencyKey: crypto.randomUUID() };
    const opened = await service.upload(testCall(actor), input);
    expect(privateSession(opened.id).options.precondition).toEqual({ ifMatch: before.revision });
    privateSession(opened.id).received = 12;
    nodes.set("cloud:users/alice/report.txt", { ...before, revision: "new-revision" });
    await service.upload(testCall(actor), input);
    expect(privateSession(opened.id).options.precondition).toEqual({ ifMatch: before.revision });
    await expect(service.commitUpload(testCall(actor), { baseId, id: opened.id })).rejects.toMatchObject({ status: 412 });
    expect(nodes.get("cloud:users/alice/report.txt")!.revision).toBe("new-revision");
  });
  test("private upload retries and every action require the original execution and options", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    const input = { baseId, path: "scoped.txt", size: 0, onConflict: "error" as const, idempotencyKey: crypto.randomUUID() };
    const opened = await service.upload(testCall(actor), input);
    const session = privateSession(opened.id);
    session.options.onConflict = "overwrite";
    await expect(service.uploadLease(testCall(actor), { baseId, id: opened.id })).rejects.toMatchObject({ code: "upload_changed" });
    await expect(service.abortUpload(testCall(actor), { baseId, id: opened.id })).rejects.toMatchObject({ code: "upload_changed" });
    session.options.onConflict = "error";
    const [group] = await sql<
      { id: string }[]
    >`INSERT INTO auth.groups(name,provider,gid_number) VALUES('new-team','ipa',2002) RETURNING id`;
    await sql`INSERT INTO auth.user_groups_v2 VALUES(${id(actor)},${group!.id})`;
    await expect(service.upload(testCall(actor), input)).rejects.toMatchObject({ code: "upload_changed" });
    await expect(service.uploadLease(testCall(actor), { baseId, id: opened.id })).rejects.toMatchObject({ code: "upload_changed" });
    await expect(service.commitUpload(testCall(actor), { baseId, id: opened.id })).rejects.toMatchObject({ code: "upload_changed" });
    await expect(service.abortUpload(testCall(actor), { baseId, id: opened.id })).rejects.toMatchObject({ code: "upload_changed" });
    expect(session.state).toBe("open");
  });
  test("managed upload overwrite for an absent target stays create-only on retries", async () => {
    const actor = await user("alice", "local", true);
    directory("cloud", "users/alice", 0, 0, "0700");
    await service.adopt(testCall(actor), { area: "cloud", kind: "users", identityId: id(actor) });
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    const input = { baseId, path: "new.txt", size: 0, onConflict: "overwrite" as const, idempotencyKey: crypto.randomUUID() };
    const opened = await service.upload(testCall(actor), input);
    expect(privateSession(opened.id).options).toMatchObject({ onConflict: "error", precondition: { ifNoneMatch: true } });
    directory("cloud", "users/alice/new.txt", 0, 0, "0600", false);
    expect((await service.upload(testCall(actor), input)).id).toBe(opened.id);
    expect(privateSession(opened.id).options).toMatchObject({ onConflict: "error", precondition: { ifNoneMatch: true } });
    await expect(service.commitUpload(testCall(actor), { baseId, id: opened.id })).rejects.toMatchObject({ status: 412 });
    expect(nodes.get("cloud:users/alice/new.txt")!.size).toBe(12);
  });
  test("rename, move and duplicate stay inside the base, need a writable parent and never touch trash", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    directory("freeipa", "users/alice/Docs");
    directory("freeipa", "users/alice/Docs/a.txt", 1001, 2001, "0640", false);
    directory("freeipa", "users/alice/Archive", 999, 2001, "0750");
    directory("freeipa", "users/alice/Archive/old.txt", 999, 2001, "0640", false);
    directory("freeipa", "users/alice/trash");
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    expect((await service.rename(testCall(actor), { baseId, path: "Docs/a.txt", name: "b.txt" })).entry.path).toBe("Docs/b.txt");
    await expect(service.rename(testCall(actor), { baseId, path: "Docs/b.txt", name: "../x.txt" })).rejects.toMatchObject({
      code: "invalid_path",
    });
    await expect(service.rename(testCall(actor), { baseId, path: "Docs", name: "trash" })).rejects.toMatchObject({ code: "reserved_path" });
    await expect(service.rename(testCall(actor), { baseId, path: "Archive/old.txt", name: "new.txt" })).rejects.toMatchObject({
      code: "forbidden",
    });
    const moved = await service.move(testCall(actor), { baseId, paths: ["Docs/b.txt"], folder: "" });
    expect(moved.entries.map((entry) => entry.path)).toEqual(["b.txt"]);
    expect((await service.move(testCall(actor), { baseId, paths: ["Docs"], folder: "Docs" })).results).toMatchObject([
      { ok: false, error: "move_into_self" },
    ]);
    expect((await service.move(testCall(actor), { baseId, paths: ["b.txt"], folder: "Archive" })).results).toMatchObject([
      { ok: false, error: "forbidden" },
    ]);
    await expect(service.move(testCall(actor), { baseId, paths: ["b.txt"], folder: "trash" })).rejects.toMatchObject({
      code: "reserved_path",
    });
    const duplicated = await service.copy(testCall(actor), { baseId, paths: ["b.txt"], targetBaseId: baseId, folder: "" });
    expect(duplicated.entries[0]!.path).toMatch(/^b-[0-9a-f]{32}\.txt$/);
    expect(nodes.get(`freeipa:users/alice/${duplicated.entries[0]!.path}`)).toMatchObject({ uid: 1001, gid: 2001, mode: "0600" });
  });
  test("moving three entries in one root shares one root-lock wait budget", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    directory("freeipa", "users/alice/Docs");
    const paths = ["a.txt", "b.txt", "c.txt"];
    for (const path of paths) directory("freeipa", `users/alice/${path}`, 1001, 2001, "0640", false);
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    await withRootLock("freeipa", async () => {
      const started = performance.now();
      const moved = await service.move(testCall(actor), { baseId, paths, folder: "Docs" });
      const elapsed = performance.now() - started;
      expect(moved.entries).toEqual([]);
      expect(moved.results).toEqual(paths.map((path) => ({ path, ok: false, error: "operation_busy" })));
      expect(elapsed).toBeGreaterThanOrEqual(ROOT_LOCK_WAIT_MS - 100);
      expect(elapsed).toBeLessThan(ROOT_LOCK_WAIT_MS + 3_000);
    });
  }, 15_000);
  test("copies may cross bases but moves never leave a base", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    directory("freeipa", "users/alice/private.txt", 1001, 2001, "0640", false);
    const [group] = await sql<{ id: string }[]>`INSERT INTO auth.groups(name,provider,gid_number) VALUES('team','ipa',2002) RETURNING id`;
    await sql`INSERT INTO auth.user_groups_v2 VALUES(${id(actor)},${group!.id})`;
    await sql`INSERT INTO auth.ipa_user_effective_groups VALUES(${id(actor)},'team')`;
    directory("freeipa", "groups/team", 10001, 2002, "2770");
    directory("freeipa", "groups/team/shared.txt", 999, 2002, "0660", false);
    const bases = (await service.bases(testCall(actor))).items;
    const home = bases.find((base) => base.kind === "users")!.id;
    const team = bases.find((base) => base.kind === "groups")!.id;
    expect(group).toBeTruthy();
    const copied = await service.copy(testCall(actor), { baseId: home, paths: ["private.txt"], targetBaseId: team, folder: "" });
    expect(copied.base.id).toBe(team);
    expect(nodes.get("freeipa:groups/team/private.txt")).toMatchObject({ uid: 1001, gid: 2002, mode: "0660" });
    expect(nodes.has("freeipa:users/alice/private.txt")).toBeTrue();
    // The service has no cross-base move; a target folder always belongs to the source base.
    await expect(service.move(testCall(actor), { baseId: team, paths: ["shared.txt"], folder: "../../users/alice" })).rejects.toThrow();
    expect(nodes.has("freeipa:groups/team/shared.txt")).toBeTrue();
  });
  test("a trash page reads with the same statements for two entries and for eight, and names who deleted them", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    const names = Array.from({ length: 8 }, (_, index) => `t${index}.txt`);
    for (const name of names) directory("freeipa", `users/alice/${name}`, 1001, 2001, "0640", false);
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    await service.remove(testCall(actor), { baseId, paths: names.slice(0, 2) });
    const meter = await meterSql();
    try {
      let page: Awaited<ReturnType<typeof service.trash>> | undefined;
      const few = await meter.during(async () => {
        page = await service.trash(testCall(actor), { baseId });
      });
      expect(page?.entries).toHaveLength(2);
      await service.remove(testCall(actor), { baseId, paths: names.slice(2) });
      const many = await meter.during(async () => {
        page = await service.trash(testCall(actor), { baseId });
      });
      expect(page?.entries).toHaveLength(8);
      // one read of the page and one of the names that deleted it, however many entries it holds
      expect(many).toEqual(few);
      expect(many).toHaveLength(TRASH_PAGE_STATEMENTS);
      const deleters = new Set(page?.entries.map((entry) => entry.deletedBy));
      expect(deleters.size).toBe(1);
      expect([...deleters][0]).toBeTruthy();
    } finally {
      await meter.close();
    }
  });
  test("a page of the person's shares reads with the same statements for two shares and for eight", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    const names = Array.from({ length: 8 }, (_, index) => `s${index}.txt`);
    for (const name of names) directory("freeipa", `users/alice/${name}`, 1001, 2001, "0640", false);
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    const share = (name: string) =>
      service.createShare(testCall(actor), { baseId, kind: "download", paths: [name], folder: "", title: name, expiresIn: "7d" });
    for (const name of names.slice(0, 2)) await share(name);
    const meter = await meterSql();
    try {
      let page: Awaited<ReturnType<typeof service.listShares>> | undefined;
      const few = await meter.during(async () => {
        page = await service.listShares(testCall(actor));
      });
      expect(page?.items).toHaveLength(2);
      for (const name of names.slice(2)) await share(name);
      const many = await meter.during(async () => {
        page = await service.listShares(testCall(actor));
      });
      expect(page?.items).toHaveLength(8);
      // one read of the page, one of its bindings, one owner lookup per storage
      expect(many).toEqual(few);
      expect(many).toHaveLength(SHARE_PAGE_STATEMENTS);
    } finally {
      await meter.close();
    }
  });
  test("deleting moves entries into trash with a restorable record", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    directory("freeipa", "users/alice/Docs");
    directory("freeipa", "users/alice/Docs/note.txt", 1001, 2001, "0640", false);
    directory("freeipa", "users/alice/Docs/note (1).txt", 1001, 2001, "0640", false);
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    const removed = await service.remove(testCall(actor), { baseId, paths: ["Docs/note.txt"] });
    expect(removed.entries[0]).toMatchObject({ original: "Docs/note.txt", name: "note.txt", directory: false });
    expect(nodes.has("freeipa:users/alice/Docs/note.txt")).toBeFalse();
    expect(nodes.get("freeipa:users/alice/trash")).toMatchObject({ uid: 1001, gid: 2001, mode: "0700" });
    expect(nodes.has(`freeipa:users/alice/trash/${removed.entries[0]!.id}`)).toBeTrue();
    expect((await service.list(testCall(actor), { baseId, path: "" })).items.map((item) => item.name)).toEqual(["Docs"]);
    const listed = await service.trash(testCall(actor), { baseId });
    expect(listed.entries.map((entry) => entry.original)).toEqual(["Docs/note.txt"]);
    await expect(service.remove(testCall(actor), { baseId, paths: ["trash/note.txt"] })).rejects.toMatchObject({ code: "reserved_path" });
    // A second delete of the same name lands beside the first, and restoring requires a free original path.
    directory("freeipa", "users/alice/Docs/note.txt", 1001, 2001, "0640", false);
    const removedAgain = await service.remove(testCall(actor), { baseId, paths: ["Docs/note.txt"] });
    expect(nodes.has(`freeipa:users/alice/trash/${removedAgain.entries[0]!.id}`)).toBeTrue();
    expect(removedAgain.entries[0]!.id).not.toBe(removed.entries[0]!.id);
    const restored = await service.restoreTrash(testCall(actor), { baseId, id: removed.entries[0]!.id });
    expect(restored.entry.path).toBe("Docs/note.txt");
    expect((await service.restoreTrash(testCall(actor), { baseId, id: removed.entries[0]!.id })).entry.path).toBe("Docs/note.txt");
    const second = (await service.trash(testCall(actor), { baseId })).entries[0]!;
    await expect(service.restoreTrash(testCall(actor), { baseId, id: second.id })).rejects.toMatchObject({ status: 409 });
  });
  test("selections download as one signed archive of authorized entries", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    directory("freeipa", "users/alice/Docs");
    directory("freeipa", "users/alice/a.txt", 1001, 2001, "0640", false);
    directory("freeipa", "users/alice/secret.txt", 999, 999, "0600", false);
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    const lease = await service.bundle(testCall(actor), { baseId, paths: ["Docs", "a.txt"] });
    expect(lease).toMatchObject({ method: "POST", manifest: "signed" });
    expect(archives[0]).toEqual([
      { root: "freeipa", path: "users/alice/Docs", archivePath: "Docs" },
      { root: "freeipa", path: "users/alice/a.txt", archivePath: "a.txt" },
    ]);
    await expect(service.bundle(testCall(actor), { baseId, paths: ["a.txt", "secret.txt"] })).rejects.toMatchObject({ code: "not_found" });
    await expect(service.bundle(testCall(actor), { baseId, paths: ["trash"] })).rejects.toMatchObject({ code: "reserved_path" });
    expect(archives).toHaveLength(1);
  });
  test("native FreeIPA tree copies reject unreadable descendants before publishing a destination", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    directory("freeipa", "users/alice/Docs");
    directory("freeipa", "users/alice/Docs/readable.txt", 1001, 2001, "0600", false);
    directory("freeipa", "users/alice/Docs/secret.txt", 999, 999, "0600", false);
    directory("freeipa", "users/alice/Copies");
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    const result = await service.copy(testCall(actor), { baseId, paths: ["Docs"], targetBaseId: baseId, folder: "Copies" });
    expect(result.entries).toEqual([]);
    expect(result.results).toMatchObject([{ path: "Docs", ok: false, error: "forbidden" }]);
    expect(nodes.has("freeipa:users/alice/Copies/Docs")).toBe(false);
  });
  test("mixed Cloud and FreeIPA copies bind separate source and destination identities", async () => {
    const admin = await user("admin", "local", true);
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    directory("freeipa", "users/alice/private.txt", 1001, 2001, "0600", false);
    directory("cloud", "groups/team", 99, 99);
    directory("cloud", "groups/team/shared.txt", 99, 99, "0600", false);
    const [group] = await sql<
      { id: string }[]
    >`INSERT INTO auth.groups(name,provider,gid_number) VALUES('team','local',200003) RETURNING id`;
    await sql`INSERT INTO auth.user_groups_v2 VALUES(${id(actor)},${group!.id})`;
    const team = await service.adopt(testCall(admin), { area: "cloud", kind: "groups", identityId: group!.id });
    const home = (await service.bases(testCall(actor))).items.find((base) => base.area === "freeipa")!;
    const toCloud = await service.copy(testCall(actor), { baseId: home.id, paths: ["private.txt"], targetBaseId: team.id, folder: "" });
    const toFreeipa = await service.copy(testCall(actor), { baseId: team.id, paths: ["shared.txt"], targetBaseId: home.id, folder: "" });
    expect(toCloud.results).toMatchObject([{ ok: true }]);
    expect(toFreeipa.results).toMatchObject([{ ok: true }]);
    expect(nodes.get("cloud:groups/team/private.txt")).toMatchObject({ uid: 0, gid: 0, mode: "0660" });
    expect(nodes.get("freeipa:users/alice/shared.txt")).toMatchObject({ uid: 1001, gid: 2001, mode: "0600" });
    expect(executions).toEqual([
      { operation: "transfers", source: { uid: 1001, gid: 2001, groups: [] }, target: { mode: "service" } },
      { operation: "transfers", source: null, target: { mode: "unix", identity: { uid: 1001, gid: 2001, groups: [] } } },
    ]);
    directory("freeipa", "users/alice/secret.txt", 999, 999, "0600", false);
    expect(
      (await service.copy(testCall(actor), { baseId: home.id, paths: ["secret.txt"], targetBaseId: team.id, folder: "" })).results,
    ).toMatchObject([{ ok: false, error: "not_found" }]);
    expect(nodes.has("cloud:groups/team/secret.txt")).toBe(false);
    await sql`DELETE FROM auth.user_groups_v2 WHERE user_id=${id(actor)}`;
    await expect(
      service.copy(testCall(actor), { baseId: home.id, paths: ["private.txt"], targetBaseId: team.id, folder: "" }),
    ).rejects.toMatchObject({ code: "not_found" });
  });
  test("pending native transfer responses never become a completed rename", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    directory("freeipa", "users/alice/old.txt", 1001, 2001, "0600", false);
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    contents.set("__transfer_response_state__", "source_pending");
    await expect(service.rename(testCall(actor), { baseId, path: "old.txt", name: "new.txt" })).rejects.toMatchObject({
      code: "operation_pending",
    });
  });
  test("versions are listed with comments, restored in place or as a copy, and deleted", async () => {
    const admin = await user("admin", "local", true);
    config.cloud.autoCreate = true;
    const baseId = (await service.bases(testCall(admin))).items.find((base) => base.area === "cloud")!.id;
    directory("cloud", "users/admin/report.txt", 0, 0, "0600", false);
    expect(await service.versions(testCall(admin), { baseId, path: "report.txt" })).toEqual([]);
    const filegate = new Filegate({ baseUrl: "http://filegate:4000", token: "backend-test-secret", fetch: transport }).root("cloud");
    const v1 = await filegate.snapshot("users/admin/report.txt", { metadata: { comment: "first" } });
    const commented = await service.commentVersion(testCall(admin), { baseId, path: "report.txt", id: v1.id, comment: "final draft" });
    expect(commented).toMatchObject({ id: v1.id, comment: "final draft", author: "admin" });
    expect((await service.versions(testCall(admin), { baseId, path: "report.txt" }))[0]).toMatchObject({
      id: v1.id,
      comment: "final draft",
    });
    const originalNode = structuredClone(nodes.get("cloud:users/admin/report.txt"));
    const originalHistory = structuredClone(versions.get("cloud:users/admin/report.txt"));
    const originalContent = contents.get("cloud:users/admin/report.txt");
    const asCopy = await service.restoreVersionAs(testCall(admin), { baseId, path: "report.txt", id: v1.id, name: "report-v1.txt" });
    expect(executions.at(-1)).toEqual({ source: null, target: { mode: "service" }, operation: "copyVersion" });
    expect(asCopy.entry.path).toBe("report-v1.txt");
    expect(contents.get("cloud:users/admin/report-v1.txt")).toBe(originalHistory![0]!.content);
    expect(nodes.get("cloud:users/admin/report.txt")).toEqual(originalNode);
    expect(versions.get("cloud:users/admin/report.txt")).toEqual(originalHistory);
    expect(contents.get("cloud:users/admin/report.txt")).toBe(originalContent);
    await expect(
      service.restoreVersionAs(testCall(admin), { baseId, path: "report.txt", id: v1.id, name: "report-v1.txt" }),
    ).rejects.toMatchObject({
      status: 409,
    });
    expect(nodes.get("cloud:users/admin/report.txt")).toEqual(originalNode);
    expect(versions.get("cloud:users/admin/report.txt")).toEqual(originalHistory);
    expect((await service.versions(testCall(admin), { baseId, path: "report.txt" })).some((version) => version.id === v1.id)).toBeTrue();
    await expect(
      service.restoreVersionAs(testCall(admin), { baseId, path: "report.txt", id: v1.id, name: "report.txt" }),
    ).rejects.toMatchObject({
      code: "invalid_path",
    });
    await expect(
      service.restoreVersion(testCall(admin), { baseId, path: "report.txt", id: v1.id, expectedRevision: "stale-view" }),
    ).rejects.toMatchObject({ code: "version_restore_changed", status: 409 });
    expect(nodes.get("cloud:users/admin/report.txt")).toEqual(originalNode);
    expect(contents.get("cloud:users/admin/report.txt")).toBe(originalContent);
    const restored = await service.restoreVersion(testCall(admin), { baseId, path: "report.txt", id: v1.id });
    expect(restored.entry.modified).toBe(`restored:${v1.id}`);
    expect((await service.versionDownload(testCall(admin), { baseId, path: "report.txt", id: v1.id })).url).toContain(v1.id);
    await service.deleteVersion(testCall(admin), { baseId, path: "report.txt", id: v1.id });
    expect((await service.versions(testCall(admin), { baseId, path: "report.txt" })).some((version) => version.id === v1.id)).toBeFalse();
    await expect(service.versions(testCall(admin), { baseId, path: "trash/x" })).rejects.toMatchObject({ code: "reserved_path" });
  });
  test("office documents are created from templates and edited through token-bound WOPI calls that re-check rights", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    directory("freeipa", "users/alice/Docs");
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    expect((await service.bases(testCall(actor))).editor).toBeNull();
    await expect(service.createDocument(testCall(actor), { baseId, path: "Docs/Minutes", kind: "text" })).rejects.toMatchObject({
      code: "editor_disabled",
      status: 403,
    });
    config.collabora = {
      url: "http://localhost:9980",
      internalUrl: "http://collabora:9980",
      wopiOrigin: "http://gateway:3000",
      documentFormat: "odf",
    };
    expect((await service.bases(testCall(actor))).editor).toEqual({ documentFormat: "odf" });
    const created = await service.createDocument(testCall(actor), { baseId, path: "Docs/Minutes", kind: "text" });
    expect(created.entry).toMatchObject({ name: "Minutes.odt", path: "Docs/Minutes.odt", directory: false });
    expect(nodes.get("freeipa:users/alice/Docs/Minutes.odt")).toMatchObject({ uid: 1001, gid: 2001, mode: "0600" });
    expect(contents.get("freeipa:users/alice/Docs/Minutes.odt")?.length).toBeGreaterThan(0);
    await expect(service.createDocument(testCall(actor), { baseId, path: "Docs/Minutes", kind: "text" })).rejects.toMatchObject({
      code: "path_conflict",
      status: 409,
    });
    directory("freeipa", "users/alice/Docs/notes.txt", 1001, 2001, "0640", false);
    await expect(service.editor(testCall(actor), { baseId, path: "Docs/notes.txt", canWrite: true })).rejects.toMatchObject({
      code: "editor_unsupported",
    });
    const launch = await service.editor(testCall(actor), { baseId, path: "Docs/Minutes.odt", canWrite: true });
    if (launch.kind === "markdown") throw new Error("Expected office editor");
    expect(launch.canWrite).toBe(true);
    expect(launch.action.startsWith("http://localhost:9980/browser/abc/cool.html?WOPISrc=")).toBe(true);
    const wopiSrc = decodeURIComponent(launch.action.split("WOPISrc=")[1]!);
    expect(wopiSrc.startsWith("http://gateway:3000/api/filesv2/wopi/files/")).toBe(true);
    const fileId = wopiSrc.split("/").at(-1)!;
    const info = await service.editorFileInfo(launch.token, fileId);
    expect(info).toMatchObject({
      BaseFileName: "Minutes.odt",
      UserCanWrite: true,
      UserFriendlyName: "alice",
      PostMessageOrigin: "https://cloud.test",
      EnableShare: false,
      UserCanNotWriteRelative: true,
    });
    expect(await (await service.editorContent(launch.token, fileId)).text()).toBe(
      contents.get("freeipa:users/alice/Docs/Minutes.odt") ?? "",
    );
    const saved = await service.editorSave(launch.token, fileId, {
      read: async () => new Blob(["edited"]),
      timestamp: info.LastModifiedTime,
    });
    expect(saved).toMatchObject({ modified: expect.any(String) });
    expect(contents.get("freeipa:users/alice/Docs/Minutes.odt")).toBe("edited");
    expect(nodes.get("freeipa:users/alice/Docs/Minutes.odt")).toMatchObject({ uid: 1001, gid: 2001, mode: "0600" });
    // Saving a group-writable file owned by someone else keeps that owner and mode.
    directory("freeipa", "users/alice/Docs/Minutes.odt", 999, 2001, "0664", false);
    const shared = await service.editor(testCall(actor), { baseId, path: "Docs/Minutes.odt", canWrite: true });
    if (shared.kind === "markdown") throw new Error("Expected office editor");
    expect(shared.canWrite).toBe(true);
    await service.editorSave(shared.token, fileId, { read: async () => new Blob(["group edit"]), timestamp: null });
    expect(nodes.get("freeipa:users/alice/Docs/Minutes.odt")).toMatchObject({ uid: 999, gid: 2001, mode: "0664" });
    directory("freeipa", "users/alice/Docs/Minutes.odt", 1001, 2001, "0600", false);
    expect(
      await service.editorSave(launch.token, fileId, { read: async () => new Blob(["stale"]), timestamp: info.LastModifiedTime }),
    ).toEqual({ conflict: true });
    expect(contents.get("freeipa:users/alice/Docs/Minutes.odt")).toBe("group edit");
    await expect(service.editorFileInfo(`${launch.token}x`, fileId)).rejects.toMatchObject({ code: "forbidden", status: 403 });
    await expect(service.editorFileInfo(launch.token, entryRefId(baseId, "Docs/notes.txt")!)).rejects.toMatchObject({ code: "forbidden" });
    // Rights are read at call time: a file that becomes group-readable only opens read-only and refuses saves.
    directory("freeipa", "users/alice/Docs/Minutes.odt", 999, 2001, "0640", false);
    const readOnly = await service.editor(testCall(actor), { baseId, path: "Docs/Minutes.odt", canWrite: true });
    if (readOnly.kind === "markdown") throw new Error("Expected office editor");
    expect(readOnly.canWrite).toBe(false);
    expect((await service.editorFileInfo(readOnly.token, fileId)).UserCanWrite).toBe(false);
    await expect(service.editorSave(readOnly.token, fileId, { read: async () => new Blob(["x"]), timestamp: null })).rejects.toMatchObject({
      code: "forbidden",
    });
    directory("freeipa", "users/alice/Docs/Minutes.odt", 999, 999, "0600", false);
    await expect(service.editorFileInfo(launch.token, fileId)).rejects.toMatchObject({ code: "not_found" });
    users.delete(id(actor));
    await expect(service.editorFileInfo(readOnly.token, fileId)).rejects.toMatchObject({ code: "forbidden" });
  });
  test("moves and copies never land in trash, archives and shares check whole FreeIPA subtrees, and version writes need file rights", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    directory("freeipa", "users/alice/Docs");
    directory("freeipa", "users/alice/Docs/trash");
    directory("freeipa", "users/alice/Docs/trash/keep.txt", 1001, 2001, "0640", false);
    directory("freeipa", "users/alice/Docs/hr", 999, 999, "0700");
    directory("freeipa", "users/alice/Docs/hr/salaries.txt", 999, 999, "0600", false);
    directory("freeipa", "users/alice/Docs/plan.txt", 1001, 2001, "0640", false);
    directory("freeipa", "users/alice/Docs/shared.txt", 999, 2001, "0640", false);
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    expect((await service.move(testCall(actor), { baseId, paths: ["Docs/trash"], folder: "" })).results).toMatchObject([
      { ok: false, error: "reserved_path" },
    ]);
    expect(
      (await service.copy(testCall(actor), { baseId, paths: ["Docs/trash"], targetBaseId: baseId, folder: "" })).results,
    ).toMatchObject([{ ok: false, error: "reserved_path" }]);
    expect(nodes.has("freeipa:users/alice/trash")).toBe(false);
    await expect(service.bundle(testCall(actor), { baseId, paths: ["Docs"] })).rejects.toMatchObject({ code: "forbidden" });
    const share = await service.createShare(testCall(actor), {
      baseId,
      kind: "download",
      paths: ["Docs"],
      folder: "",
      title: "Docs",
      expiresIn: "7d",
    });
    const token = share.url!.split("/").at(-1)!;
    await expect(service.publicShareArchive(token)).rejects.toMatchObject({ code: "forbidden" });
    const visible = await service.publicShare(token, "download", { path: "Docs" });
    expect(visible.items.some((item) => item.path === "Docs/hr")).toBe(false);
    expect((await service.bundle(testCall(actor), { baseId, paths: ["Docs/plan.txt", "Docs/shared.txt"] })).method).toBe("POST");
    directory("freeipa", "users/alice/Docs/hr", 999, 2001, "0750");
    directory("freeipa", "users/alice/Docs/hr/salaries.txt", 999, 2001, "0640", false);
    expect((await service.bundle(testCall(actor), { baseId, paths: ["Docs"] })).method).toBe("POST");
    // A shared file that alice may only read cannot have its versions rewritten by her.
    await expect(service.restoreVersion(testCall(actor), { baseId, path: "Docs/shared.txt", id: "v1" })).rejects.toMatchObject({
      code: "forbidden",
    });
    await expect(service.versions(testCall(actor), { baseId, path: "Docs/shared.txt" })).resolves.toEqual([]);
  });
  test("a download by ID without remembering leaves the person's recent entries untouched", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    directory("freeipa", "users/alice/offer.pdf", 1001, 2001, "0640", false);
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    const touch = spyOn(recent, "touch");
    try {
      const lease = await service.downloadById(testCall(actor), entryRefId(baseId, "offer.pdf")!, { remember: false });
      expect(lease.method).toBe("GET");
      expect(touch).not.toHaveBeenCalled();
      expect(await service.recent(testCall(actor))).toEqual([]);
      // Without the option the download link counts as a download.
      await service.downloadById(testCall(actor), entryRefId(baseId, "offer.pdf")!);
      expect(touch).toHaveBeenCalledTimes(1);
      expect(touch.mock.calls[0]![0].kind).toBe("downloaded");
    } finally {
      touch.mockRestore();
    }
  });
  test("only saving a file marks it downloaded; showing or reading it marks it opened", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    directory("freeipa", "users/alice/offer.pdf", 1001, 2001, "0640", false);
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    // first only what each lease asks the marks to keep, without writing them
    const touch = spyOn(recent, "touch").mockResolvedValue();
    try {
      // a lease without an intent is the preview, the viewer, `cld filesv2 cat`: opened
      await service.download(testCall(actor), { baseId, path: "offer.pdf" });
      await service.download(testCall(actor), { baseId, path: "offer.pdf", intent: "open" });
      await service.download(testCall(actor), { baseId, path: "offer.pdf", intent: "download" });
      expect(touch.mock.calls.map(([input]) => input.kind)).toEqual(["opened", "opened", "downloaded"]);
      // the bytes Cloud serves itself: a viewer opens the file, the small preview beside a list does not
      contents.set("freeipa:users/alice/offer.pdf", "%PDF-1.7");
      const read = async (intent?: "open" | "preview") =>
        void (await service.content(testCall(actor), { baseId, path: "offer.pdf", intent }, AbortSignal.timeout(10_000))).body.cancel();
      await read("preview");
      expect(touch).toHaveBeenCalledTimes(3);
      await read();
      await read("open");
      expect(touch.mock.calls.slice(3).map(([input]) => input.kind)).toEqual(["opened", "opened"]);
    } finally {
      touch.mockRestore();
    }
    // then the marks themselves, one lease at a time: the mark keeps what was done last
    await service.download(testCall(actor), { baseId, path: "offer.pdf", intent: "download" });
    const kinds = async () => (await service.recent(testCall(actor))).map((item) => `${item.entry.path}:${item.kind}`);
    for (const deadline = Date.now() + 5_000; (await kinds())[0] !== "offer.pdf:downloaded" && Date.now() < deadline; )
      await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await kinds()).toEqual(["offer.pdf:downloaded"]);
    await service.download(testCall(actor), { baseId, path: "offer.pdf" });
    for (const deadline = Date.now() + 5_000; (await kinds())[0] !== "offer.pdf:opened" && Date.now() < deadline; )
      await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await kinds()).toEqual(["offer.pdf:opened"]);
  });
  test("recent and favorites point at bindings the user can still reach", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    directory("freeipa", "users/alice/Docs");
    directory("freeipa", "users/alice/Docs/plan.odt", 1001, 2001, "0640", false);
    directory("freeipa", "users/alice/Docs/notes.txt", 1001, 2001, "0640", false);
    contents.set("freeipa:users/alice/Docs/plan.odt", "odt bytes");
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    expect(await service.recent(testCall(actor))).toEqual([]);
    await service.download(testCall(actor), { baseId, path: "Docs/plan.odt" });
    // The download remembers the opened entry without awaiting it; poll instead of sleeping a fixed time.
    const recentPaths = async () => (await service.recent(testCall(actor))).map((item) => item.entry.path);
    for (const deadline = Date.now() + 5_000; (await recentPaths()).length === 0 && Date.now() < deadline; )
      await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await recentPaths()).toEqual(["Docs/plan.odt"]);
    expect((await service.setFavorite(testCall(actor), { baseId, path: "Docs", favorite: true })).favorite).toBe(true);
    expect((await service.entry(testCall(actor), { baseId, path: "Docs" })).favorite).toBe(true);
    expect(
      (await service.favorites(testCall(actor))).map((item) => `${item.base.name}:${item.entry.path}:${item.entry.directory}`),
    ).toEqual(["alice:Docs:true"]);
    // the sidebar lists the marked folders alone, from the database: no look into the storage
    await service.setFavorite(testCall(actor), { baseId, path: "Docs/notes.txt", favorite: true });
    expect(await service.quickAccess(testCall(actor))).toEqual([{ baseId, path: "Docs", name: "Docs" }]);
    await service.setFavorite(testCall(actor), { baseId, path: "Docs/notes.txt", favorite: false });
    await service.rename(testCall(actor), { baseId, path: "Docs/plan.odt", name: "plan2.odt" });
    expect(await service.recent(testCall(actor))).toEqual([]);
    expect((await service.setFavorite(testCall(actor), { baseId, path: "Docs", favorite: false })).favorite).toBe(false);
    expect(await service.favorites(testCall(actor))).toEqual([]);
    config.collabora = { url: "http://localhost:9980", internalUrl: "http://collabora:9980", wopiOrigin: "", documentFormat: "odf" };
    // Favorites of a base the user lost are hidden, not shown as reachable entries.
    await service.setFavorite(testCall(actor), { baseId, path: "Docs/notes.txt", favorite: true });
    await service.setFavorite(testCall(actor), { baseId, path: "Docs", favorite: true });
    await sql`UPDATE filesv2.bases SET lifecycle='archived' WHERE root='freeipa' AND path='users/alice'`;
    directory("freeipa", "users/alice", 999, 999, "0700");
    expect(await service.favorites(testCall(actor))).toEqual([]);
    expect(await service.quickAccess(testCall(actor))).toEqual([]);
  });
  test("marked folders of a storage that is gone never take the place of the reachable ones in the sidebar", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    directory("freeipa", "users/alice/Docs");
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    await service.setFavorite(testCall(actor), { baseId, path: "Docs", favorite: true });
    // as many as the sidebar shows, and every one before "Docs" by name
    const [gone] = await sql<{ id: string }[]>`INSERT INTO filesv2.bases(area,kind,identity_id,identity_name,root,path,lifecycle)
      VALUES('cloud','groups',gen_random_uuid(),'gone','cloud','groups/gone','archived') RETURNING id`;
    await sql`INSERT INTO filesv2.favorites(user_id,base_id,path,name,directory,marked_at)
      SELECT ${id(actor)}::uuid,${gone!.id}::uuid,'Attic ' || n,'Attic ' || n,true,now() FROM generate_series(1,12) AS n`;
    expect(await service.quickAccess(testCall(actor))).toEqual([{ baseId, path: "Docs", name: "Docs" }]);
  });
  test("the start page reads each storage once, however many favorites and recent entries point at it", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    for (let index = 0; index < 8; index++) directory("freeipa", `users/alice/f${index}.txt`, 1001, 2001, "0640", false);
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    const favorite = (index: number) => service.setFavorite(testCall(actor), { baseId, path: `f${index}.txt`, favorite: true });
    await favorite(0);
    await favorite(1);
    const meter = await meterSql();
    try {
      const few = await meter.during(() => service.startMarks(testCall(actor)));
      for (const index of [2, 3, 4, 5, 6, 7]) await favorite(index);
      let marks: Awaited<ReturnType<typeof service.startMarks>> | undefined;
      const many = await meter.during(async () => {
        marks = await service.startMarks(testCall(actor));
      });
      expect(marks?.favorites.map((item) => item.entry.path)).toHaveLength(8);
      expect(marks?.favoriteCount).toBe(8);
      // a preview checks only its row and one more: more exist, and how many is not known there
      const row = await service.startMarks(testCall(actor), { favoritesLimit: 3 });
      expect(row.favorites).toHaveLength(3);
      expect(row.favoriteCount).toBeNull();
      // the statements do not grow with the entries: one read of the bindings per list, each storage checked once
      // Favorites and recent marks are read in parallel; pin multiplicity, not their arrival order.
      expect(many.toSorted()).toEqual(few.toSorted());
      expect(many).toHaveLength(START_MARKS_STATEMENTS);
    } finally {
      await meter.close();
    }
  });
  test("a preview of the start page checks a bounded number of favorites, however many of them are stale", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    const names = Array.from({ length: 12 }, (_, index) => `f${String(index).padStart(2, "0")}.txt`);
    for (const name of names) directory("freeipa", `users/alice/${name}`, 1001, 2001, "0640", false);
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    for (const name of names) await service.setFavorite(testCall(actor), { baseId, path: name, favorite: true });
    // the first nine by name are gone since they were marked: stale favorites ahead of the readable ones
    for (const name of names.slice(0, 9)) nodes.delete(`freeipa:users/alice/${name}`);
    scopedMetadata.length = 0;
    const preview = await service.startMarks(testCall(actor), { favoritesLimit: 6 });
    const checked = new Set(scopedMetadata.flatMap((call) => (/^users\/alice\/f\d+\.txt$/.test(call.path) ? [call.path] : [])));
    // the row and its one more (6) and four stale marks: ten checked, never all twelve
    expect(checked.size).toBe(10);
    expect(preview.favorites.map((item) => item.entry.path)).toEqual(["f09.txt"]);
    // fewer tiles than the row, and no number: "Alle anzeigen" stays the way to all of them
    expect(preview.favoriteCount).toBeNull();
    const all = await service.startMarks(testCall(actor));
    expect(all.favorites.map((item) => item.entry.path)).toEqual(["f09.txt", "f10.txt", "f11.txt"]);
    expect(all.favoriteCount).toBe(3);
  });
  test("the favorites count of the start page counts only what the list may show, or is not given", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    for (let index = 0; index < 6; index++) directory("freeipa", `users/alice/f${index}.txt`, 1001, 2001, "0640", false);
    const [group] = await sql<{ id: string }[]>`INSERT INTO auth.groups(name,provider,gid_number) VALUES('team','ipa',2002) RETURNING id`;
    await sql`INSERT INTO auth.user_groups_v2 VALUES(${id(actor)},${group!.id})`;
    await sql`INSERT INTO auth.ipa_user_effective_groups VALUES(${id(actor)},'team')`;
    directory("freeipa", "groups/team", 10001, 2002, "2770");
    directory("freeipa", "groups/team/plan.txt", 999, 2002, "0640", false);
    const bases = (await service.bases(testCall(actor))).items;
    const home = bases.find((base) => base.kind === "users")!.id;
    const team = bases.find((base) => base.kind === "groups")!.id;
    for (let index = 0; index < 6; index++)
      await service.setFavorite(testCall(actor), { baseId: home, path: `f${index}.txt`, favorite: true });
    await service.setFavorite(testCall(actor), { baseId: team, path: "plan.txt", favorite: true });
    expect((await service.startMarks(testCall(actor))).favoriteCount).toBe(7);
    // the group storage is locked by its Unix rights while owner, group and membership stay: neither list nor count
    // shows it (the setgid bit stays; only the group loses its rights)
    directory("freeipa", "groups/team", 10001, 2002, "2700");
    const all = await service.startMarks(testCall(actor));
    expect(all.favorites.map((item) => item.entry.path).sort()).toEqual(["f0.txt", "f1.txt", "f2.txt", "f3.txt", "f4.txt", "f5.txt"]);
    expect(all.favoriteCount).toBe(6);
    // a preview that holds them all knows their number; a shorter one gives none instead of guessing
    const fits = await service.startMarks(testCall(actor), { favoritesLimit: 8 });
    expect(fits.favorites).toHaveLength(6);
    expect(fits.favoriteCount).toBe(6);
    const preview = await service.startMarks(testCall(actor), { favoritesLimit: 3 });
    expect(preview.favorites).toHaveLength(3);
    expect(preview.favoriteCount).toBeNull();
  });
  test("share scopes stop at the first differing folder and shares end with their binding", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    for (const path of ["A", "A/B", "A/B/C", "A/X", "A/X/C", "A/C"]) directory("freeipa", `users/alice/${path}`);
    directory("freeipa", "users/alice/A/B/C/f1.txt", 1001, 2001, "0640", false);
    directory("freeipa", "users/alice/A/X/C/f2.txt", 1001, 2001, "0640", false);
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    const share = await service.createShare(testCall(actor), {
      baseId,
      kind: "download",
      paths: ["A/B/C/f1.txt", "A/X/C/f2.txt"],
      folder: "",
      title: "Both",
      expiresIn: "7d",
    });
    expect(share.scope).toBe("A");
    const token = share.url!.split("/").at(-1)!;
    expect((await service.publicShare(token, "download")).items).toHaveLength(2);
    config.freeipa.enabled = false;
    await expect(service.publicShare(token, "download")).rejects.toMatchObject({ code: "not_found" });
    config.freeipa.enabled = true;
    await sql`UPDATE filesv2.bases SET lifecycle='archived' WHERE root='freeipa' AND path='users/alice'`;
    await expect(service.publicShare(token, "download")).rejects.toMatchObject({ code: "not_found" });
  });
  test("password shares gate every public operation, store only a salted hash and retain revocation", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    directory("freeipa", "users/alice/Docs");
    directory("freeipa", "users/alice/Docs/a.txt", 1001, 2001, "0640", false);
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    const password = "separate secret 123";
    const download = await service.createShare(testCall(actor), { baseId, kind: "download", paths: ["Docs"], title: "Private", password });
    const inbox = await service.createShare(testCall(actor), { baseId, kind: "inbox", folder: "Docs", title: "Private inbox", password });
    expect(download.passwordProtected).toBe(true);
    expect(JSON.stringify(download)).not.toContain(password);
    const [stored] = await sql<{ password_hash: string }[]>`SELECT password_hash FROM filesv2.shares WHERE id=${download.id}::uuid`;
    expect(stored!.password_hash).toStartWith("$argon2id$");
    expect(await Bun.password.verify(password, stored!.password_hash)).toBe(true);
    const token = download.url.split("/").at(-1)!;
    const inboxToken = inbox.url.split("/").at(-1)!;
    const denied = { code: "share_password_required" };
    await expect(service.publicShare(token, "download")).rejects.toMatchObject(denied);
    await expect(service.publicShareDownload(token, "Docs/a.txt")).rejects.toMatchObject(denied);
    await expect(service.publicShareArchive(token)).rejects.toMatchObject(denied);
    await expect(service.publicShare(inboxToken, "inbox")).rejects.toMatchObject(denied);
    await expect(
      service.publicInboxUpload(inboxToken, { name: "a.txt", size: 8, idempotencyKey: crypto.randomUUID() }),
    ).rejects.toMatchObject(denied);
    for (const operation of [service.publicInboxLease, service.publicInboxCommit, service.publicInboxAbort])
      await expect(operation(inboxToken, crypto.randomUUID())).rejects.toMatchObject(denied);
    await expect(service.unlockShare(token, "download", "wrong password")).rejects.toMatchObject({ code: "share_password_invalid" });
    const access = await service.unlockShare(token, "download", password);
    expect((await service.publicShare(token, "download", {}, access)).title).toBe("Private");
    expect((await service.publicShareDownload(token, "Docs/a.txt", access)).method).toBe("GET");
    expect((await service.publicShareArchive(token, access)).method).toBe("POST");
    await expect(service.publicShare(inboxToken, "inbox", {}, access)).rejects.toMatchObject(denied);
    const inboxAccess = await service.unlockShare(inboxToken, "inbox", password);
    const opened = await service.publicInboxUpload(
      inboxToken,
      { name: "received.txt", size: 8, idempotencyKey: crypto.randomUUID() },
      inboxAccess,
    );
    expect((await service.publicInboxLease(inboxToken, opened.id, inboxAccess)).url).toContain("renewed");
    const [reservation] = await sql<
      { filegate_session_id: string }[]
    >`SELECT filegate_session_id FROM filesv2.uploads WHERE id=${opened.id}`;
    sessions.get(reservation!.filegate_session_id)!.received = 8;
    expect((await service.publicInboxCommit(inboxToken, opened.id, inboxAccess)).name).toBe("received.txt");
    await service.publicInboxAbort(inboxToken, opened.id, inboxAccess);
    await service.revokeShare(testCall(actor), { id: download.id });
    await expect(service.publicShare(token, "download", {}, access)).rejects.toMatchObject({ code: "not_found" });
    await expect(service.unlockShare(token, "download", password)).rejects.toMatchObject({ code: "not_found" });
    await sql`UPDATE filesv2.shares SET expires_at=now()-interval '1 minute' WHERE id=${inbox.id}::uuid`;
    await expect(service.publicShare(inboxToken, "inbox", {}, inboxAccess)).rejects.toMatchObject({ code: "not_found" });
  });
  test("a download link's picture of a shared file rechecks the link on every request and answers every refusal alike", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    directory("freeipa", "users/alice/Fotos");
    directory("freeipa", "users/alice/Fotos/vase.jpg", 1001, 2001, "0640", false);
    directory("freeipa", "users/alice/Fotos/plan.pdf", 1001, 2001, "0640", false);
    directory("freeipa", "users/alice/Fotos/notes.txt", 1001, 2001, "0640", false);
    directory("freeipa", "users/alice/Fotos/Sub");
    directory("freeipa", "users/alice/offer.pdf", 1001, 2001, "0640", false);
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    const open = await service.createShare(testCall(actor), { baseId, kind: "download", paths: ["Fotos"], title: "Fotos" });
    const password = "separate secret 123";
    const guarded = await service.createShare(testCall(actor), { baseId, kind: "download", paths: ["Fotos"], title: "Fotos", password });
    const other = await service.createShare(testCall(actor), { baseId, kind: "download", paths: ["Fotos"], title: "Other", password });
    const token = open.url!.split("/").at(-1)!;
    const guardedToken = guarded.url!.split("/").at(-1)!;
    const otherToken = other.url!.split("/").at(-1)!;
    let answer: () => Promise<Awaited<ReturnType<typeof previews.read>>> = async () => ({
      state: "ready",
      body: new Blob(["webp"]),
      type: "image/webp",
      bytes: 4,
    });
    const read = spyOn(previews, "read").mockImplementation(async () => answer());
    const signal = new AbortController().signal;
    const refusal = async (attempt: Promise<unknown>) => {
      const error = await attempt.then(
        () => null,
        (failure: unknown) => failure,
      );
      expect(error).toBeInstanceOf(FilesError);
      const { name, code, status, message } = error as FilesError;
      return { name, code, status, message };
    };
    const missing = { name: "FilesError", code: "not_found", status: 404 as const, message: "not_found" };
    const sizes = ["large", "small"] as const;
    try {
      // the shared image: its large preview for a single file and its small one for its row, from the preview
      // pipeline under the link's checks, never kept as unchanging
      for (const size of sizes)
        expect(await service.publicSharePreview(token, "Fotos/vase.jpg", size, undefined, signal)).toMatchObject({
          result: { state: "ready", type: "image/webp" },
          immutable: false,
        });
      expect(read.mock.calls.map((call) => call[1])).toEqual(["large", "small"]);
      expect(read.mock.calls[0]?.[0]).toMatchObject({ locator: JSON.stringify({ baseId, path: "Fotos/vase.jpg" }) });
      // a document has its first page as its large picture, but no small one: rows of documents show their sign
      expect((await service.publicSharePreview(token, "Fotos/plan.pdf", "large", undefined, signal)).result.state).toBe("ready");
      expect(await refusal(service.publicSharePreview(token, "Fotos/plan.pdf", "small", undefined, signal))).toEqual(missing);
      // outside the link, a text file, a folder, a missing file, a way out of the link: all read like a missing picture
      for (const path of ["offer.pdf", "Fotos/notes.txt", "Fotos/Sub", "Fotos/absent.jpg", "../users/bob/vase.jpg", "Fotos/../offer.pdf"])
        for (const size of sizes) expect(await refusal(service.publicSharePreview(token, path, size, undefined, signal))).toEqual(missing);
      // the preview's content limits (too large, a format Filegate refuses) read like a missing picture too
      for (const [status, code] of [
        [413, "too_large"],
        [415, "unsupported_media_type"],
        [422, "unprocessable"],
      ] as const) {
        answer = async () => {
          throw new FilegateError(status, code, code);
        };
        for (const size of sizes)
          expect(await refusal(service.publicSharePreview(token, "Fotos/vase.jpg", size, undefined, signal))).toEqual(missing);
      }
      answer = async () => ({ state: "ready", body: new Blob(["webp"]), type: "image/webp", bytes: 4 });
      // a protected link shows nothing before its password, nor with the access of another link; its pictures after it
      const otherAccess = await service.unlockShare(otherToken, "download", password);
      for (const size of sizes) {
        expect(await refusal(service.publicSharePreview(guardedToken, "Fotos/vase.jpg", size, undefined, signal))).toEqual(missing);
        expect(await refusal(service.publicSharePreview(guardedToken, "Fotos/vase.jpg", size, otherAccess, signal))).toEqual(missing);
        expect(await refusal(service.publicSharePreview(guardedToken, "Fotos/vase.jpg", size, "forged", signal))).toEqual(missing);
      }
      const access = await service.unlockShare(guardedToken, "download", password);
      for (const size of sizes)
        expect((await service.publicSharePreview(guardedToken, "Fotos/vase.jpg", size, access, signal)).result.state).toBe("ready");
      const reads = read.mock.calls.length;
      // a link revoked or expired ends both of its pictures on the next request, before the pipeline is asked
      await service.revokeShare(testCall(actor), { id: open.id });
      await sql`UPDATE filesv2.shares SET expires_at=now()-interval '1 minute' WHERE id=${guarded.id}::uuid`;
      for (const size of sizes) {
        expect(await refusal(service.publicSharePreview(token, "Fotos/vase.jpg", size, undefined, signal))).toEqual(missing);
        expect(await refusal(service.publicSharePreview(guardedToken, "Fotos/vase.jpg", size, access, signal))).toEqual(missing);
      }
      expect(read.mock.calls.length).toBe(reads);
    } finally {
      read.mockRestore();
    }
  });
  test("shares stay inside one base, are private to their owner, and serve leases only while active", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    directory("freeipa", "users/alice/Docs");
    directory("freeipa", "users/alice/Docs/a.txt", 1001, 2001, "0640", false);
    directory("freeipa", "users/alice/Docs/Sub");
    directory("freeipa", "users/alice/Docs/Sub/b.txt", 1001, 2001, "0640", false);
    directory("freeipa", "users/alice/trash");
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    const share = await service.createShare(testCall(actor), {
      baseId,
      kind: "download",
      paths: ["Docs/a.txt", "Docs/Sub/b.txt"],
      folder: "",
      title: "Q3",
      expiresIn: "7d",
    });
    expect(share).toMatchObject({
      kind: "download",
      scope: "Docs",
      items: ["Docs/a.txt", "Docs/Sub/b.txt"],
      state: "active",
      createdBy: "alice",
    });
    expect(share.url).toMatch(/^https:\/\/cloud\.test\/share\/filesv2\/s\/[A-Za-z0-9_-]{32}$/);
    await expect(
      service.createShare(testCall(actor), { baseId, kind: "download", paths: ["trash/x"], folder: "", title: "t", expiresIn: "1d" }),
    ).rejects.toMatchObject({ code: "reserved_path" });
    const token = share.url!.split("/").at(-1)!;
    const view = await service.publicShare(token, "download");
    expect(view.items.map((item) => item.path)).toEqual(["Docs/a.txt", "Docs/Sub/b.txt"]);
    expect((await service.publicShareDownload(token, "Docs/a.txt")).method).toBe("GET");
    await expect(service.publicShareDownload(token, "Docs/Sub")).rejects.toMatchObject({ code: "not_found" });
    await expect(service.publicShare(token, "inbox")).rejects.toMatchObject({ code: "not_found" });
    expect((await service.publicShareArchive(token)).manifest).toBe("signed");
    expect((await service.listShares(testCall(actor))).items.map((item) => item.id)).toEqual([share.id]);
    // Another member without read rights on the scope does not see the share.
    const bob = await user("bob", "ipa");
    await sql`UPDATE auth.user_posix SET uid_number=1002 WHERE user_id=${id(bob)}::uuid`;
    directory("freeipa", "users/bob");
    expect((await service.listShares(testCall(bob))).items).toEqual([]);
    await expect(service.revokeShare(testCall(bob), { id: share.id })).rejects.toMatchObject({ code: "not_found" });
    const revoked = await service.revokeShare(testCall(actor), { id: share.id });
    expect(revoked.state).toBe("revoked");
    await expect(service.publicShare(token, "download")).rejects.toMatchObject({ code: "not_found" });
    expect((await service.listShares(testCall(actor))).items[0]?.accessCount).toBe(3);
  });
  test("an upload inbox accepts anonymous sessions into its folder without replacing existing files", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    directory("freeipa", "users/alice/Inbox");
    directory("freeipa", "users/alice/Inbox/report.pdf", 1001, 2001, "0640", false);
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    const inbox = await service.createShare(testCall(actor), {
      baseId,
      kind: "inbox",
      paths: [],
      folder: "Inbox",
      title: "Drop",
      expiresIn: "30d",
    });
    expect(inbox).toMatchObject({ kind: "inbox", scope: "Inbox", items: [] });
    const token = inbox.url!.split("/").at(-1)!;
    expect((await service.publicShare(token, "inbox")).title).toBe("Drop");
    const opened = await service.publicInboxUpload(token, { idempotencyKey: crypto.randomUUID(), name: "report.pdf", size: 8 });
    expect(opened.path).toBe("Inbox/report.pdf");
    const [reservation] = await sql<
      { filegate_session_id: string }[]
    >`SELECT filegate_session_id FROM filesv2.uploads WHERE id=${opened.id}`;
    const filegateId = reservation!.filegate_session_id;
    expect(sessions.get(filegateId)?.ownership).toEqual({ uid: 1001, gid: 2001, mode: "0600" });
    await expect(service.publicInboxUpload(token, { idempotencyKey: crypto.randomUUID(), name: "../x", size: 1 })).rejects.toMatchObject({
      code: "invalid_path",
    });
    await expect(service.publicInboxUpload(token, { idempotencyKey: crypto.randomUUID(), name: "sub/x", size: 1 })).rejects.toMatchObject({
      code: "invalid_path",
    });
    sessions.get(filegateId)!.received = 8;
    expect((await service.publicInboxLease(token, opened.id)).url).toContain("renewed");
    const committed = await service.publicInboxCommit(token, opened.id);
    expect(committed.name).toBe("report-01.pdf");
    expect(nodes.has("freeipa:users/alice/Inbox/report.pdf") && nodes.has("freeipa:users/alice/Inbox/report-01.pdf")).toBeTrue();
    await expect(service.publicInboxCommit("x".repeat(32), opened.id)).rejects.toMatchObject({ code: "not_found" });
    await service.revokeShare(testCall(actor), { id: inbox.id });
    await expect(
      service.publicInboxUpload(token, { idempotencyKey: crypto.randomUUID(), name: "late.txt", size: 1 }),
    ).rejects.toMatchObject({ code: "not_found" });
  });
  test("an inline PDF needs the download right and is served only for a PDF by name and content", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    directory("freeipa", "users/alice/Q3 Report.pdf", 1001, 2001, "0600", false);
    contents.set("freeipa:users/alice/Q3 Report.pdf", "%PDF-1.7 owner");
    const [group] = await sql<{ id: string }[]>`INSERT INTO auth.groups(name,provider,gid_number) VALUES('team','ipa',2002) RETURNING id`;
    await sql`INSERT INTO auth.user_groups_v2 VALUES(${id(actor)},${group!.id})`;
    await sql`INSERT INTO auth.ipa_user_effective_groups VALUES(${id(actor)},'team')`;
    directory("freeipa", "groups/team", 10001, 2002, "2770");
    directory("freeipa", "groups/team/shared.pdf", 999, 2002, "0640", false);
    contents.set("freeipa:groups/team/shared.pdf", "%PDF-1.4 shared");
    directory("freeipa", "groups/team/private.pdf", 999, 999, "0600", false);
    directory("freeipa", "groups/team/notes.txt", 999, 2002, "0640", false);
    directory("freeipa", "groups/team/renamed.pdf", 999, 2002, "0640", false);
    contents.set("freeipa:groups/team/renamed.pdf", "<html><script>alert(1)</script>");
    const bases = (await service.bases(testCall(actor))).items;
    const home = bases.find((base) => base.kind === "users")!.id;
    const team = bases.find((base) => base.kind === "groups")!.id;
    const read = (baseId: string, path: string) => service.inlinePdf(testCall(actor), { baseId, path }, new AbortController().signal);

    const owned = await read(home, "Q3 Report.pdf");
    expect(owned.name).toBe("Q3 Report.pdf");
    expect(await new Response(owned.body).text()).toBe("%PDF-1.7 owner");
    // A group member who may only read gets the same document as a download would.
    expect(await new Response((await read(team, "shared.pdf")).body).text()).toBe("%PDF-1.4 shared");

    const before = leases;
    await expect(read(team, "private.pdf")).rejects.toMatchObject({ code: "not_found", status: 404 });
    await expect(read(`freeipa:users:${crypto.randomUUID()}`, "Q3 Report.pdf")).rejects.toMatchObject({ status: 404 });
    await expect(read(team, "notes.txt")).rejects.toMatchObject({ code: "not_pdf", status: 400 });
    await expect(read(home, "trash/Q3 Report.pdf")).rejects.toMatchObject({ code: "reserved_path" });
    await expect(read(home, "")).rejects.toMatchObject({ code: "not_file" });
    expect(leases).toBe(before);
    // A renamed file is refused by its content, after the ordinary download check.
    await expect(read(team, "renamed.pdf")).rejects.toMatchObject({ code: "not_pdf", status: 400 });
  });
  test("content needs the download right, stays within what a viewer shows and is never served as a page", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    directory("freeipa", "users/alice/Docs");
    directory("freeipa", "users/alice/Notes.md", 1001, 2001, "0600", false);
    contents.set("freeipa:users/alice/Notes.md", "# Owner only");
    directory("freeipa", "users/alice/page.html", 1001, 2001, "0600", false);
    contents.set("freeipa:users/alice/page.html", "<script>alert(1)</script>");
    directory("freeipa", "users/alice/private.txt", 999, 999, "0600", false);
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    const read = (path: string, base = baseId) => service.content(testCall(actor), { baseId: base, path }, new AbortController().signal);

    const notes = await read("Notes.md");
    expect(notes.type).toBe("text/markdown; charset=utf-8");
    expect(await new Response(notes.body).text()).toBe("# Owner only");
    // Markup is only ever text here.
    expect((await read("page.html")).type).toBe("text/plain; charset=utf-8");

    const before = leases;
    await expect(read("private.txt")).rejects.toMatchObject({ code: "not_found", status: 404 });
    await expect(read("Notes.md", `freeipa:users:${crypto.randomUUID()}`)).rejects.toMatchObject({ status: 404 });
    await expect(read("trash/Notes.md")).rejects.toMatchObject({ code: "reserved_path" });
    await expect(read("Docs")).rejects.toMatchObject({ code: "not_file" });
    await expect(read("")).rejects.toMatchObject({ code: "not_file" });
    nodes.get("freeipa:users/alice/Notes.md")!.size = 2 * 1024 * 1024 + 1;
    await expect(read("Notes.md")).rejects.toMatchObject({ code: "preview_too_large", status: 400 });
    expect(leases).toBe(before);
  });
  test("detail and thumbnails enforce current leaf rights, traversal and trash before any lease", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    directory("freeipa", "users/alice/photo.png", 1001, 2001, "0640", false);
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    expect((await service.entry(testCall(actor), { baseId, path: "photo.png" })).entry.name).toBe("photo.png");
    expect((await service.thumbnail(testCall(actor), { baseId, path: "photo.png", size: "small" })).method).toBe("GET");
    expect(leases).toBe(1);
    directory("freeipa", "users/alice/photo.png", 999, 999, "0600", false);
    await expect(service.entry(testCall(actor), { baseId, path: "photo.png" })).rejects.toMatchObject({ code: "not_found" });
    await expect(service.thumbnail(testCall(actor), { baseId, path: "photo.png", size: "large" })).rejects.toMatchObject({
      code: "not_found",
    });
    for (const path of ["trash/photo.png", "../other", ""]) {
      await expect(service.entry(testCall(actor), { baseId, path })).rejects.toThrow();
      await expect(service.thumbnail(testCall(actor), { baseId, path, size: "small" })).rejects.toThrow();
    }
    expect(leases).toBe(1);
  });
  test("scoped metadata enforces ancestor traversal while leaf checks stay constant with depth", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    directory("freeipa", "users/alice/top.txt", 1001, 2001, "0600", false);
    for (const path of ["deep", "deep/one", "deep/one/two", "deep/one/two/three"]) directory("freeipa", `users/alice/${path}`);
    const deep = "deep/one/two/three/file.txt";
    directory("freeipa", `users/alice/${deep}`, 1001, 2001, "0600", false);
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    scopedMetadata.length = 0;
    await service.download(testCall(actor), { baseId, path: "top.txt" });
    const shallowCalls = scopedMetadata.length;
    scopedMetadata.length = 0;
    await service.download(testCall(actor), { baseId, path: deep });
    expect(scopedMetadata.length).toBe(shallowCalls);
    expect(scopedMetadata.filter((call) => call.operation === "acl")).toEqual([{ operation: "acl", path: `users/alice/${deep}` }]);
    directory("freeipa", "users/alice/deep/one", 1001, 2001, "0600");
    const before = leases;
    await expect(service.download(testCall(actor), { baseId, path: deep })).rejects.toMatchObject({ status: 403 });
    await expect(service.entry(testCall(actor), { baseId, path: "deep/one/missing.txt" })).rejects.toMatchObject({ status: 403 });
    expect(leases).toBe(before);
    directory("freeipa", ".", 0, 0, "0700");
    expect((await service.bases(testCall(actor))).items[0]).toMatchObject({ status: "conflict", reason: "forbidden" });
  });
  test("explicit and automatic adoption record the original actor atomically and only once", async () => {
    const admin = await user("admin", "local", true);
    directory("cloud", "users/admin", 99, 99);
    const call = { ...testCall(admin), via: "agent" as const, requestId: "adoption-request" };
    await service.adopt(call, { area: "cloud", kind: "users", identityId: id(admin) });
    await service.adopt(call, { area: "cloud", kind: "users", identityId: id(admin) });
    const [binding] = await sql<
      { id: string; xmin: string }[]
    >`SELECT id,xmin::text FROM filesv2.bases WHERE identity_id=${id(admin)}::uuid`;
    const [event] = await sql<{ actor_user_id: string; target_id: string; request_id: string; metadata: { via: string }; xmin: string }[]>`
      SELECT actor_user_id,target_id,request_id,metadata,xmin::text FROM audit.events WHERE action='filesv2.adopt'`;
    expect(event).toMatchObject({
      actor_user_id: id(admin),
      target_id: binding!.id,
      request_id: "adoption-request",
      metadata: { via: "agent" },
      xmin: binding!.xmin,
    });
    expect(await sql`SELECT 1 FROM audit.events WHERE action='filesv2.adopt'`).toHaveLength(1);
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    await service.bases(testCall(actor));
    await service.bases(testCall(actor));
    const automatic = await sql<
      { actor_user_id: string }[]
    >`SELECT actor_user_id FROM audit.events WHERE action='filesv2.adopt' AND actor_user_id=${id(actor)}::uuid`;
    expect(automatic).toEqual([{ actor_user_id: id(actor) }]);
  });
  test("failed adoption audit rolls the new binding back and leaves a safe retry", async () => {
    const admin = await user("admin", "local", true);
    directory("cloud", "users/admin", 99, 99);
    await sql`CREATE FUNCTION audit.reject_adoption() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.action='filesv2.adopt' THEN RAISE EXCEPTION 'adoption audit unavailable'; END IF; RETURN NEW;
    END $$`.simple();
    await sql`CREATE TRIGGER reject_adoption BEFORE INSERT ON audit.events FOR EACH ROW EXECUTE FUNCTION audit.reject_adoption()`.simple();
    try {
      await expect(service.adopt(testCall(admin), { area: "cloud", kind: "users", identityId: id(admin) })).rejects.toThrow();
      expect(await sql`SELECT 1 FROM filesv2.bases`).toHaveLength(0);
      expect(await sql`SELECT 1 FROM audit.events`).toHaveLength(0);
    } finally {
      await sql`DROP TRIGGER reject_adoption ON audit.events`.simple();
      await sql`DROP FUNCTION audit.reject_adoption()`.simple();
    }
    await service.adopt(testCall(admin), { area: "cloud", kind: "users", identityId: id(admin) });
    expect(await sql`SELECT 1 FROM audit.events WHERE action='filesv2.adopt'`).toHaveLength(1);
  });
  test("Cloud adoption remains stable after POSIX allocation, provider off/on, and hides top-level trash", async () => {
    const admin = await user("admin", "local", true);
    directory("cloud", "users/admin", 99, 99);
    directory("cloud", "users/admin/trash", 99, 99);
    directory("cloud", "users/admin/report", 99, 99, "0600", false);
    expect((await service.bases(testCall(admin))).items[0]?.status).toBe("unassigned");
    const base = await service.adopt(testCall(admin), { area: "cloud", kind: "users", identityId: id(admin) });
    const [personal] = await sql<
      { id: string }[]
    >`INSERT INTO auth.groups(name,provider,gid_number) VALUES('admin','local',200001) RETURNING id`;
    await sql`INSERT INTO auth.user_posix(user_id,managed_by,uid_number,primary_gid_number,primary_group_id,home_directory,login_shell)
      VALUES(${id(admin)},'local',200001,200001,${personal!.id},'/home/admin','/bin/bash')`;
    await set("freeipa.enable", false);
    expect((await service.list(testCall(admin), { baseId: base.id })).items.map((item) => item.name)).toEqual(["report"]);
    await expect(service.download(testCall(admin), { baseId: base.id, path: "trash/report" })).rejects.toMatchObject({
      code: "reserved_path",
    });
    await expect(service.download(testCall(admin), { baseId: base.id, path: "../other" })).rejects.toMatchObject({ code: "invalid_path" });
    config.cloud.enabled = false;
    await expect(service.list(testCall(admin), { baseId: base.id })).rejects.toMatchObject({ code: "area_disabled" });
    config.cloud.enabled = true;
    expect((await service.download(testCall(admin), { baseId: base.id, path: "report" })).method).toBe("GET");
  });
  test("retained claim denies a reused username and concurrent identity claims cannot take over coordinates", async () => {
    const first = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    await service.bases(testCall(first));
    await sql`DELETE FROM auth.users WHERE id=${id(first)}::uuid`;
    const second = await user("alice", "ipa");
    expect((await service.bases(testCall(second))).items[0]?.reason).toBe("binding_conflict");
    const a = {
      area: "cloud" as const,
      kind: "groups" as const,
      identity_id: crypto.randomUUID(),
      identity_name: "team",
      root: "cloud",
      path: "groups/team",
      uid_number: null,
      gid_number: 200003,
    };
    const b = { ...a, identity_id: crypto.randomUUID() };
    await Promise.all([bindings.claim(a), bindings.claim(b)]);
    const rows = await sql`SELECT * FROM filesv2.bases WHERE root='cloud' AND path='groups/team'`;
    expect(rows).toHaveLength(1);
    expect([a.identity_id, b.identity_id]).toContain(rows[0].identity_id);
  });
  test("a disabled Cloud area is hidden from users while enabled FreeIPA storage works and real failures still surface", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    const [team] = await sql<
      { id: string }[]
    >`INSERT INTO auth.groups(name,provider,gid_number) VALUES('team','local',200003) RETURNING id`;
    await sql`INSERT INTO auth.user_groups_v2 VALUES(${id(actor)},${team!.id})`;
    config.cloud.enabled = false;
    const disabled = await service.bases(testCall(actor));
    expect(disabled.issues).toEqual([]);
    expect(disabled.items.map((item) => [item.area, item.status])).toEqual([["freeipa", "existing"]]);
    config.cloud.enabled = true;
    await set(
      "linux.identity_config",
      JSON.stringify({ enabled: false, rangeStart: 200000, rangeEnd: 200100, homeTemplate: "/home/{username}", loginShell: "/bin/bash" }),
    );
    const failing = await service.bases(testCall(actor));
    expect(failing.issues).toEqual([{ area: "cloud", code: "local_linux_disabled" }]);
    expect(failing.items.map((item) => item.area)).toEqual(["freeipa"]);
  });
  test("storage areas follow the account provider: a local account never sees FreeIPA bases or notices, an IPA account never Cloud ones", async () => {
    const local = await user("bob");
    directory("cloud", "users/bob", 200001, 200001);
    await set("freeipa.enable", false);
    const bob = await service.bases(testCall(local));
    expect(bob.issues).toEqual([]);
    expect(bob.items.map((item) => [item.area, item.kind, item.name])).toEqual([["cloud", "users", "bob"]]);
    await set("freeipa.enable", true);
    const ipa = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    await set(
      "linux.identity_config",
      JSON.stringify({ enabled: false, rangeStart: 200000, rangeEnd: 200100, homeTemplate: "/home/{username}", loginShell: "/bin/bash" }),
    );
    const alice = await service.bases(testCall(ipa));
    expect(alice.issues).toEqual([]);
    expect(alice.items.map((item) => [item.area, item.kind, item.name])).toEqual([["freeipa", "users", "alice"]]);
  });
  test("a personal Linux group is not offered as a group area while real group areas stay visible", async () => {
    const actor = await user("quinn");
    directory("cloud", "users/quinn", 200001, 200004);
    directory("cloud", "groups/quinn", 0, 200004);
    directory("cloud", "groups/team", 0, 200003);
    const [personal] = await sql<
      { id: string }[]
    >`INSERT INTO auth.groups(name,provider,gid_number) VALUES('quinn','local',200004) RETURNING id`;
    const [team] = await sql<
      { id: string }[]
    >`INSERT INTO auth.groups(name,provider,gid_number) VALUES('team','local',200003) RETURNING id`;
    await sql`INSERT INTO auth.user_groups_v2 VALUES(${id(actor)},${personal!.id}),(${id(actor)},${team!.id})`;
    await sql`INSERT INTO auth.user_posix(user_id,managed_by,uid_number,primary_gid_number,primary_group_id,home_directory,login_shell)
      VALUES(${id(actor)},'local',200001,200004,${personal!.id},'/home/quinn','/bin/bash')`;
    const [ownership] = await sql`SELECT owner_id,group_name,gid_number FROM auth.personal_groups WHERE group_id=${personal!.id}`;
    expect(ownership).toMatchObject({ owner_id: id(actor), group_name: "quinn", gid_number: 200004 });
    const bases = await service.bases(testCall(actor));
    expect(bases.issues).toEqual([]);
    expect(bases.items.map((item) => [item.area, item.kind, item.name])).toEqual([
      ["cloud", "users", "quinn"],
      ["cloud", "groups", "team"],
    ]);
    await sql`DELETE FROM auth.user_posix WHERE user_id=${id(actor)}`;
    const removedPosix = await service.bases(testCall(actor));
    expect(removedPosix.issues).toEqual([]);
    expect(removedPosix.items.map((item) => [item.area, item.kind, item.name])).toEqual([
      ["cloud", "users", "quinn"],
      ["cloud", "groups", "team"],
    ]);
  });
  test("personal-group directories stay Legacy after retirement and automatic maintenance preserves their contents", async () => {
    const admin = await user("admin", "local", true);
    const owner = await user("legacy-owner");
    const [group] = await sql<{ id: string }[]>`INSERT INTO auth.groups(name,provider,gid_number)
      VALUES('legacy-owner','local',200004) RETURNING id`;
    directory("cloud", "groups/legacy-owner", 0, 200004);
    await sql`INSERT INTO auth.personal_groups(group_id,owner_id,group_name,gid_number)
      VALUES(${group!.id},${id(owner)},'legacy-owner',200004)`;
    await service.adopt(testCall(admin), { area: "cloud", kind: "groups", identityId: group!.id });
    // From the start: a personal group's directory lists in the identity pass while the group exists, later in the filesystem pass.
    const inventory = async () => service.admin(testCall(admin), { area: "cloud", kind: "groups", status: "legacy" });
    expect((await inventory()).items).toContainEqual(
      expect.objectContaining({
        name: "legacy-owner",
        status: "legacy",
        reason: "legacy_personal_group",
        actions: expect.objectContaining({ browse: true, archive: true }),
      }),
    );
    await sql`DELETE FROM auth.groups WHERE id=${group!.id}`;
    await sql`UPDATE auth.personal_groups SET retired_at=now() WHERE group_id=${group!.id}`;
    expect((await service.maintain()).archived).toBe(0);
    expect(nodes.has("cloud:groups/legacy-owner")).toBeTrue();
    expect((await inventory()).items.map((item) => item.status)).toEqual(["legacy"]);
    const binding = await bindings.path("cloud", "groups/legacy-owner");
    const pendingId = crypto.randomUUID();
    await operations.insert(
      {
        id: pendingId,
        area: "cloud",
        kind: "groups",
        root: "cloud",
        server_url: config.url,
        name: "legacy-owner",
        action: "archive",
        source: "groups/legacy-owner",
        target: `archive/${pendingId}/contents`,
        base_id: binding!.id,
        archive_id: null,
        actor_id: null,
        actor_name: "automatic-policy",
        snapshot: nodes.get("cloud:groups/legacy-owner")!,
      },
      systemCall("automatic-archive"),
    );
    expect((await service.maintain()).archived).toBe(0);
    expect(nodes.has("cloud:groups/legacy-owner")).toBeTrue();
    expect((await inventory()).items.map((item) => item.status)).toEqual(["legacy"]);
    expect((await inventory()).items[0]?.reason).toBe("legacy_personal_group_pending");
    expect((await operations.get(pendingId))?.state).toBe("pending");
    await sql`DELETE FROM filesv2.operations WHERE id=${pendingId}::uuid`;
    // Filesystem-only historical paths use the retained ownership name too.
    await sql`DELETE FROM filesv2.bases WHERE identity_id=${group!.id}`;
    expect((await inventory()).items.map((item) => item.status)).toEqual(["legacy"]);
    const archived = await service.archive(testCall(admin), { area: "cloud", kind: "groups", name: "legacy-owner" });
    expect(nodes.has("cloud:groups/legacy-owner")).toBeFalse();
    expect(nodes.has(`cloud:${archived.path}`)).toBeTrue();
  });
  test("an unbound personal directory stays Legacy when a team reuses its name", async () => {
    const admin = await user("admin", "local", true);
    const owner = await user("former-owner");
    const formerId = crypto.randomUUID();
    await sql`INSERT INTO auth.personal_groups(group_id,owner_id,group_name,gid_number,retired_at)
      VALUES(${formerId},${id(owner)},'former-owner',200004,now())`;
    await sql`INSERT INTO auth.groups(name,provider,gid_number) VALUES('former-owner','local',200005)`;
    directory("cloud", "groups/former-owner", 0, 200004);
    // The team that reuses the name lists the directory in the identity pass, so read the inventory from its start.
    const result = await service.admin(testCall(admin), { area: "cloud", kind: "groups" });
    expect(result.items).toContainEqual(
      expect.objectContaining({ name: "former-owner", status: "legacy", reason: "legacy_personal_group" }),
    );
    expect(nodes.has("cloud:groups/former-owner")).toBeTrue();
  });
  test("maintenance completes an already moved personal-group archive without another move", async () => {
    const admin = await user("admin", "local", true);
    const owner = await user("archived-owner");
    const [group] = await sql<{ id: string }[]>`INSERT INTO auth.groups(name,provider,gid_number)
      VALUES('archived-owner','local',200004) RETURNING id`;
    await sql`INSERT INTO auth.personal_groups(group_id,owner_id,group_name,gid_number)
      VALUES(${group!.id},${id(owner)},'archived-owner',200004)`;
    directory("cloud", "groups/archived-owner", 0, 200004);
    await service.adopt(testCall(admin), { area: "cloud", kind: "groups", identityId: group!.id });
    await sql`ALTER TABLE filesv2.operations ADD CONSTRAINT test_pause_finish CHECK (state<>'complete')`.simple();
    try {
      await expect(service.archive(testCall(admin), { area: "cloud", kind: "groups", name: "archived-owner" })).rejects.toThrow();
    } finally {
      await sql`ALTER TABLE filesv2.operations DROP CONSTRAINT test_pause_finish`.simple();
    }
    const [pending] = await sql<
      { id: string; target: string }[]
    >`SELECT id,target FROM filesv2.operations WHERE action='archive' AND state='pending'`;
    await sql`UPDATE filesv2.operations SET actor_id=NULL,actor_name='automatic-policy' WHERE id=${pending!.id}::uuid`;
    expect(nodes.has("cloud:groups/archived-owner")).toBeFalse();
    expect(nodes.has(`cloud:${pending!.target}`)).toBeTrue();
    await service.maintain();
    expect((await operations.get(pending!.id))?.state).toBe("complete");
    expect(nodes.has(`cloud:${pending!.target}`)).toBeTrue();
  });
  test("guest and global Cloud prerequisite denial occurs before leases", async () => {
    const guest = await user("guest", "local", false, "guest");
    await expect(service.bases(testCall(guest))).rejects.toMatchObject({ code: "forbidden" });
    const actor = await user("alice");
    await set(
      "linux.identity_config",
      JSON.stringify({ enabled: false, rangeStart: 200000, rangeEnd: 200100, homeTemplate: "/home/{username}", loginShell: "/bin/bash" }),
    );
    expect((await service.bases(testCall(actor))).issues).toContainEqual({ area: "cloud", code: "local_linux_disabled" });
    expect(leases).toBe(0);
  });
  test("admin inventory preserves unknown totals, marks ineligible folders, and never returns token", async () => {
    const admin = await user("admin", "local", true);
    directory("cloud", "groups/logical", 99, 99);
    await sql`INSERT INTO auth.groups(name,provider,gid_number) VALUES('logical','local',NULL)`;
    const result = await service.admin(testCall(admin), { area: "cloud", kind: "groups", after: "fs:" });
    expect(result.root?.bytes).toBeNull();
    expect(result.items[0]?.reason).toBe("identity_ineligible");
    expect(JSON.stringify(result)).not.toContain("backend-test-secret");
    expect("token" in result.configuration).toBeFalse();
  });
  test("summary reads skip directory reconciliation and retain unknown root statistics", async () => {
    const admin = await user("admin", "local", true);
    const result = await service.admin(testCall(admin), { area: "freeipa", kind: "users", includeEntries: "false" });
    expect(result.items).toEqual([]);
    expect(result.next).toBeNull();
    expect(result.root?.bytes).toBeNull();
    expect(reconciliations).toBe(0);
  });
  test("an interrupted FreeIPA lookup resumes the same identity and a provider failure grants no actions", async () => {
    const admin = await user("admin", "local", true);
    await user("alice", "ipa");
    directory("freeipa", "users/alice");
    let attempts = 0;
    const slowService = createFilesService({
      identities: {
        ...accountIdentities,
        async reconcile(_actor, input) {
          if (!input.signal) throw new Error("Inventory must supply its cancellation signal");
          if (++attempts > 1) return { state: "unknown", reason: "provider_unavailable" };
          await new Promise<void>((resolve) => {
            if (input.signal!.aborted) resolve();
            else input.signal!.addEventListener("abort", () => resolve(), { once: true });
          });
          return { state: "unknown", reason: "provider_unavailable" };
        },
      },
      displayNames: resolveDisplayNames,
      bindings,
      readConfiguration: async () => config,
      writeConfiguration: async () => {
        throw new Error("Unexpected configuration write");
      },
      resetConfiguration: async () => {
        throw new Error("Unexpected configuration reset");
      },
      publicOrigin: async () => "https://cloud.test",
      userById: async (id: string) => users.get(id) ?? null,
      transfer: transport,
      connect: (configuration) => connectFilegate(configuration, transport),
    });
    const first = await slowService.admin(testCall(admin), { area: "freeipa", kind: "users" });
    expect(first.items).toEqual([]);
    expect(first.next).toBe("");
    expect(first.issue).toBeNull();
    const result = await slowService.admin(testCall(admin), { area: "freeipa", kind: "users", after: first.next! });
    expect(attempts).toBe(2);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      name: "alice",
      status: "unknown",
      reason: "identity_unknown",
      actions: { create: false, archive: false, delete: false },
    });
    expect(result.next).toBeNull();
    expect(nodes.has("freeipa:users/alice")).toBeTrue();
  }, 10_000);
  test("filtered inventory finds identities beyond the first source page", async () => {
    const admin = await user("admin", "local", true);
    await sql`INSERT INTO auth.users(id,uid,provider,profile,is_admin)
      SELECT ('10000000-0000-4000-8000-' || lpad(i::text,12,'0'))::uuid,'other-'||i,'local','user',false FROM generate_series(1,60) AS i`;
    await sql`INSERT INTO auth.users(id,uid,provider,profile,is_admin)
      VALUES('ffffffff-ffff-4fff-bfff-fffffffffffe','needle','local','user',false)`;
    const result = await service.admin(testCall(admin), { area: "cloud", kind: "users", q: "needle", status: "missing" });
    expect(result.items.map((item) => item.name)).toEqual(["needle"]);
    expect(result.next).toBeNull();
  });
  test("inventory resolves display names in one batch, searches them and marks directories without an owner", async () => {
    const admin = await user("admin", "local", true);
    const alice = await user("alice");
    await user("bob");
    await sql`UPDATE auth.users SET display_name='Alice Example' WHERE id=${id(alice)}::uuid`;
    directory("cloud", "users/alice");
    directory("cloud", "users/ghost");
    const result = await service.admin(testCall(admin), { area: "cloud", kind: "users" });
    expect(displayNameLookups).toHaveLength(1);
    expect(displayNameLookups[0]).toHaveLength(3);
    expect(Object.fromEntries(result.items.map((item) => [item.name, item.displayName]))).toEqual({
      admin: "admin",
      alice: "Alice Example",
      bob: "bob",
      ghost: null,
    });
    expect(result.items.find((item) => item.name === "ghost")).toMatchObject({ identityId: null, status: "orphaned" });
    for (const q of ["alice example", "ALI"])
      expect((await service.admin(testCall(admin), { area: "cloud", kind: "users", q })).items.map((item) => item.name)).toEqual(["alice"]);
    await sql`INSERT INTO auth.groups(name,label,provider,gid_number) VALUES('team','Büro Leitung','local',200003)`;
    const lookups = displayNameLookups.length;
    const groups = await service.admin(testCall(admin), { area: "cloud", kind: "groups" });
    expect(displayNameLookups).toHaveLength(lookups + 1);
    expect(groups.items.map((item) => [item.name, item.displayName])).toEqual([["team", "Büro Leitung"]]);
    expect(
      (await service.admin(testCall(admin), { area: "cloud", kind: "groups", q: "büro leitung" })).items.map((item) => item.name),
    ).toEqual(["team"]);
  });
  test("inventory display names are resolved only for administrators", async () => {
    const member = await user("member");
    await expect(service.admin(testCall(member), { area: "cloud", kind: "users" })).rejects.toBeDefined();
    expect(displayNameLookups).toHaveLength(0);
  });
  test("inventory cursors resume partial filesystem pages without losing or duplicating entries", async () => {
    const admin = await user("admin", "local", true);
    for (let i = 0; i < 24; i++) await user(`known-${i}`);
    for (let i = 0; i < 70; i++) directory("cloud", `users/orphan-${String(i).padStart(3, "0")}`);
    const names: string[] = [];
    let after: string | undefined;
    let partialFilesystemPage = false;
    for (let pages = 0; pages < 10; pages++) {
      const page = await service.admin(testCall(admin), { area: "cloud", kind: "users", after });
      expect(page.items.length).toBeLessThanOrEqual(50);
      names.push(...page.items.map((item) => item.name));
      if (page.next?.startsWith("fs:") && page.next !== "fs:") {
        const [, offset] = JSON.parse(Buffer.from(page.next.slice(3), "base64url").toString());
        partialFilesystemPage ||= offset > 0;
      }
      after = page.next ?? undefined;
      if (!after) break;
    }
    expect(after).toBeUndefined();
    expect(partialFilesystemPage).toBeTrue();
    expect(names).toHaveLength(95);
    expect(new Set(names).size).toBe(95);
  }, 30_000);
  test("IPA user can read an adopted local POSIX group but loses it immediately when membership is removed", async () => {
    const actor = await user("alice", "ipa");
    const admin = await user("admin", "local", true);
    directory("freeipa", "users/alice");
    directory("cloud", "groups/team", 99, 99);
    directory("cloud", "groups/team/file", 99, 99, "0600", false);
    const [group] = await sql<
      { id: string }[]
    >`INSERT INTO auth.groups(name,provider,gid_number) VALUES('team','local',200003) RETURNING id`;
    await sql`INSERT INTO auth.user_groups_v2 VALUES(${id(actor)},${group!.id})`;
    const base = await service.adopt(testCall(admin), { area: "cloud", kind: "groups", identityId: group!.id });
    expect((await service.download(testCall(actor), { baseId: base.id, path: "file" })).method).toBe("GET");
    await sql`DELETE FROM auth.user_groups_v2`;
    await expect(service.download(testCall(actor), { baseId: base.id, path: "file" })).rejects.toMatchObject({ code: "not_found" });
  });
  test("auto provision is opt-in and retire prevents silent recreation", async () => {
    const admin = await user("admin", "local", true);
    expect((await service.bases(testCall(admin))).items[0]?.status).toBe("missing");
    config.cloud.autoCreate = true;
    expect((await service.bases(testCall(admin))).items[0]?.status).toBe("existing");
    expect(nodes.get("cloud:users/admin")?.mode).toBe("0700");
    await service.retire(testCall(admin), { area: "cloud", kind: "users", name: "admin" });
    nodes.delete("cloud:users/admin");
    expect((await service.bases(testCall(admin))).items[0]?.status).toBe("retired");
    expect(nodes.has("cloud:users/admin")).toBeFalse();
  });
  test("archive journal survives lost move response, restores without changing ownership and forbids old-name reuse", async () => {
    const admin = await user("admin", "local", true);
    directory("cloud", "users/admin", 0, 0, "0700");
    directory("cloud", "users/admin/file", 0, 0, "0600", false);
    await service.adopt(testCall(admin), { area: "cloud", kind: "users", identityId: id(admin) });
    lostMoveResponse = true;
    const archived = await service.archive(testCall(admin), { area: "cloud", kind: "users", name: "admin" });
    expect(archived.state).toBe("complete");
    expect(nodes.has("cloud:users/admin")).toBeFalse();
    const [journal] = await sql<{ snapshot: Node }[]>`SELECT snapshot FROM filesv2.operations WHERE id=${archived.id}::uuid`;
    expect(journal!.snapshot.uid).toBe(0);
    const archive = await service.archives(testCall(admin), { area: "cloud" });
    expect(archive.items[0]?.state).toBe("archived");
    await service.adminDelete(testCall(admin), {
      area: "cloud",
      archiveId: archived.id,
      path: "file",
      confirmPath: archived.path + "/file",
    });
    const [base] = await sql<{ lifecycle: string }[]>`SELECT lifecycle FROM filesv2.bases WHERE identity_id=${id(admin)}::uuid`;
    expect(base?.lifecycle).toBe("archived");
    await service.restore(testCall(admin), archived.id, { confirmPath: "users/admin" });
    expect(nodes.get("cloud:users/admin")?.mode).toBe("0700");
    expect((await service.bases(testCall(admin))).items[0]?.status).toBe("existing");
  });
  test("maintenance archives only proven removed users and explicit logical groups, never guest conversion or renamed identity", async () => {
    const admin = await user("admin", "local", true);
    const removed = await user("removed");
    const guest = await user("guest");
    const renamed = await user("renamed");
    for (const [name, actor] of [
      ["removed", removed],
      ["guest", guest],
      ["renamed", renamed],
    ] as const) {
      directory("cloud", `users/${name}`, 0, 0, "0700");
      await service.adopt(testCall(admin), { area: "cloud", kind: "users", identityId: id(actor) });
    }
    await sql`DELETE FROM auth.users WHERE id=${id(removed)}::uuid`;
    await sql`UPDATE auth.users SET profile='guest' WHERE id=${id(guest)}::uuid`;
    await sql`UPDATE auth.users SET uid='new-name' WHERE id=${id(renamed)}::uuid`;
    const totals = await service.maintain();
    expect(totals.archived).toBe(1);
    expect(nodes.has("cloud:users/removed")).toBeFalse();
    expect(nodes.has("cloud:users/guest")).toBeTrue();
    expect(nodes.has("cloud:users/renamed")).toBeTrue();
  });
  test("permanent deletion requires exact confirmation and service admin authorization", async () => {
    const admin = await user("admin", "local", true);
    const actor = await user("alice");
    directory("cloud", "users/alice", 0, 0, "0700");
    await expect(
      service.deleteDirectory(testCall(actor), { area: "cloud", kind: "users", name: "alice", confirmPath: "users/alice" }),
    ).rejects.toMatchObject({ code: "admin_required" });
    await expect(
      service.deleteDirectory(testCall(admin), { area: "cloud", kind: "users", name: "alice", confirmPath: "alice" }),
    ).rejects.toMatchObject({ code: "confirmation_mismatch" });
    await service.deleteDirectory(testCall(admin), { area: "cloud", kind: "users", name: "alice", confirmPath: "users/alice" });
    expect(nodes.has("cloud:users/alice")).toBeFalse();
  });
  test("Filegate deletes a version, an entry and a whole directory by name without the storage key", async () => {
    const admin = await user("admin", "local", true);
    await user("alice");
    directory("cloud", "users/alice", 0, 0, "0700");
    directory("cloud", "users/alice/plan.txt", 0, 0, "0600", false);
    const saved = { id: "v1", fileId: "file", created: "2026-01-01T00:00:00Z", size: 1, pinned: false, copyMode: "copy", content: "draft" };
    versions.set("cloud:users/alice/plan.txt", [saved]);
    const target = { area: "cloud" as const, kind: "users" as const, name: "alice" };
    const file = { ...target, path: "plan.txt", confirmPath: "users/alice/plan.txt" };
    expect(await service.adminDeleteVersion(testCall(admin), { ...file, id: "v1" })).toEqual({ deleted: true });
    expect(versions.get("cloud:users/alice/plan.txt")).toEqual([]);
    expect(await service.adminDelete(testCall(admin), file)).toMatchObject({ state: "complete" });
    expect(nodes.has("cloud:users/alice/plan.txt")).toBeFalse();
    expect(await service.deleteDirectory(testCall(admin), { ...target, confirmPath: "users/alice" })).toMatchObject({ state: "complete" });
    expect(nodes.has("cloud:users/alice")).toBeFalse();
  });
  /** Files stops after it recorded the deletion and before it marked the removal as sent. */
  const stoppedBeforeRemoval = async (run: () => Promise<unknown>) => {
    await sql`ALTER TABLE filesv2.operations ADD CONSTRAINT test_stop_before CHECK (action<>'delete' OR NOT effect_started) NOT VALID`.simple();
    try {
      await expect(run()).rejects.toThrow();
    } finally {
      await sql`ALTER TABLE filesv2.operations DROP CONSTRAINT test_stop_before`.simple();
    }
    const [pending] = await sql<
      { id: string; snapshot: Node; effect_started: boolean }[]
    >`SELECT id,snapshot,effect_started FROM filesv2.operations WHERE action='delete' AND state='pending'`;
    expect(pending).toMatchObject({ effect_started: false });
    return pending!;
  };
  test("an interrupted Filegate deletion never takes a later edit, and confirming the file of now replaces it", async () => {
    const admin = await user("admin", "local", true);
    await user("alice");
    directory("cloud", "users/alice", 0, 0, "0700");
    const file = "cloud:users/alice/plan.txt";
    const write = () => nodes.set(file, { ...directory("cloud", "users/alice/plan.txt", 0, 0, "0600", false), id: "plan-file" });
    const target = { area: "cloud" as const, kind: "users" as const, name: "alice" };
    const shown = async () => {
      const page = await service.adminList(testCall(admin), { ...target, path: "" });
      const { entryId, revision } = page.items.find((item) => item.path === "plan.txt")!;
      return { ...target, path: "plan.txt", locationKey: page.locationKey, confirmPath: "users/alice/plan.txt", entryId, revision };
    };
    write();
    const first = await shown();
    expect(first).toMatchObject({ entryId: "plan-file", revision: nodes.get(file)!.revision });
    const pending = await stoppedBeforeRemoval(() => service.adminDelete(testCall(admin), first));
    // The owner saves the file again: same id, new revision.
    write();
    const { entryId: _id, revision: _revision, ...unspecific } = first;
    for (const run of [
      () => service.adminDelete(testCall(admin), first),
      () => service.adminDelete(testCall(admin), unspecific),
      () => service.retry(testCall(admin), pending.id),
    ])
      await expect(run()).rejects.toMatchObject({ code: "source_changed" });
    const [kept] = await sql<{ snapshot: Node }[]>`SELECT snapshot FROM filesv2.operations WHERE id=${pending.id}::uuid`;
    expect(kept!.snapshot).toEqual(pending.snapshot);
    expect(nodes.has(file)).toBeTrue();

    const deleted = await service.adminDelete(testCall(admin), await shown());
    expect(deleted).toMatchObject({ state: "complete" });
    expect(deleted.id).not.toBe(pending.id);
    expect(nodes.has(file)).toBeFalse();
    expect(await sql`SELECT 1 FROM filesv2.operations WHERE state='pending'`).toHaveLength(0);
    expect(
      await sql<
        { operation_id: string; state: string }[]
      >`SELECT operation_id,state FROM filesv2.activity WHERE action='item.purge' ORDER BY id`,
    ).toEqual([
      { operation_id: pending.id, state: "not_done" },
      { operation_id: deleted.id, state: "done" },
    ]);
  });
  test("a Filegate deletion that may have begun keeps refusing, also for the file of now", async () => {
    const admin = await user("admin", "local", true);
    await user("alice");
    directory("cloud", "users/alice", 0, 0, "0700");
    directory("cloud", "users/alice/plan.txt", 0, 0, "0600", false);
    const target = { area: "cloud" as const, kind: "users" as const, name: "alice" };
    const shown = async () => {
      const page = await service.adminList(testCall(admin), { ...target, path: "" });
      const { entryId, revision } = page.items[0]!;
      return { ...target, path: "plan.txt", locationKey: page.locationKey, confirmPath: "users/alice/plan.txt", entryId, revision };
    };
    const first = await shown();
    const pending = await stoppedBeforeRemoval(() => service.adminDelete(testCall(admin), first));
    await sql`UPDATE filesv2.operations SET effect_started=true WHERE id=${pending.id}::uuid`;
    directory("cloud", "users/alice/plan.txt", 0, 0, "0600", false);
    const fresh = await shown();
    await expect(service.adminDelete(testCall(admin), fresh)).rejects.toMatchObject({ code: "operation_unresolved" });
    expect(nodes.has("cloud:users/alice/plan.txt")).toBeTrue();
    expect(await sql<{ id: string }[]>`SELECT id FROM filesv2.operations WHERE action='delete'`).toEqual([{ id: pending.id }]);
  });
  test("an interrupted deletion of a whole Filegate directory can be confirmed anew from the inventory", async () => {
    const admin = await user("admin", "local", true);
    const alice = await user("alice");
    directory("cloud", "users/alice", 0, 0, "0700");
    await service.adopt(testCall(admin), { area: "cloud", kind: "users", identityId: id(alice) });
    const confirm = async () => {
      const row = (await service.admin(testCall(admin), { area: "cloud", kind: "users" })).items.find((item) => item.name === "alice")!;
      expect(row.actions.delete).toBeTrue();
      const { locationKey, entryId, revision } = row;
      return { area: "cloud" as const, kind: "users" as const, name: "alice", locationKey, entryId, revision, confirmPath: row.path };
    };
    const first = await confirm();
    const pending = await stoppedBeforeRemoval(() => service.deleteDirectory(testCall(admin), first));
    // Without stable ids a new file at the top changes the directory.
    directory("cloud", "users/alice", 0, 0, "0700");
    directory("cloud", "users/alice/new.txt", 0, 0, "0600", false);
    await expect(service.deleteDirectory(testCall(admin), first)).rejects.toMatchObject({ code: "source_changed" });
    await expect(service.retry(testCall(admin), pending.id)).rejects.toMatchObject({ code: "source_changed" });
    expect(nodes.has("cloud:users/alice/new.txt")).toBeTrue();
    expect(await service.deleteDirectory(testCall(admin), await confirm())).toMatchObject({ state: "complete" });
    expect(nodes.has("cloud:users/alice")).toBeFalse();
  });
  test("pending archive recovery refuses recreated source and changed server, then completes durable intent", async () => {
    const admin = await user("admin", "local", true);
    directory("cloud", "users/admin", 0, 0, "0700");
    await service.adopt(testCall(admin), { area: "cloud", kind: "users", identityId: id(admin) });
    await sql`ALTER TABLE filesv2.operations ADD CONSTRAINT test_pause_finish CHECK (state<>'complete')`.simple();
    try {
      await expect(service.archive(testCall(admin), { area: "cloud", kind: "users", name: "admin" })).rejects.toThrow();
    } finally {
      await sql`ALTER TABLE filesv2.operations DROP CONSTRAINT test_pause_finish`.simple();
    }
    const [pending] = await sql<
      { id: string; target: string; state: string }[]
    >`SELECT id,target,state FROM filesv2.operations WHERE action='archive'`;
    expect(pending?.state).toBe("pending");
    expect(nodes.has("cloud:users/admin")).toBeFalse();
    directory("cloud", "users/admin", 0, 0, "0700");
    await expect(service.retry(testCall(admin), pending!.id)).rejects.toMatchObject({ code: "path_conflict" });
    expect(nodes.has("cloud:users/admin")).toBeTrue();
    nodes.delete("cloud:users/admin");
    config.url = "http://another-filegate:4000";
    await expect(service.retry(testCall(admin), pending!.id)).rejects.toMatchObject({ code: "configuration_changed" });
    config.url = "http://filegate:4000";
    expect((await service.retry(testCall(admin), pending!.id)).state).toBe("complete");
    expect((await service.retry(testCall(admin), pending!.id)).state).toBe("complete");
  });
  test("pending archive recovery compares snapshot ids only when Filegate still publishes one", async () => {
    const admin = await user("admin", "local", true);
    directory("cloud", "users/admin", 0, 0, "0700");
    await service.adopt(testCall(admin), { area: "cloud", kind: "users", identityId: id(admin) });
    await sql`ALTER TABLE filesv2.operations ADD CONSTRAINT test_pause_finish CHECK (state<>'complete')`.simple();
    try {
      await expect(service.archive(testCall(admin), { area: "cloud", kind: "users", name: "admin" })).rejects.toThrow();
    } finally {
      await sql`ALTER TABLE filesv2.operations DROP CONSTRAINT test_pause_finish`.simple();
    }
    const [pending] = await sql<
      { id: string; target: string }[]
    >`SELECT id,target FROM filesv2.operations WHERE action='archive' AND state='pending'`;
    await sql`UPDATE filesv2.operations SET snapshot=snapshot || '{"id":"6c0f4a6e-9a43-4a8e-9d0c-6f3c1f7b2a10"}'::jsonb WHERE id=${pending!.id}::uuid`;
    const moved = nodes.get(`cloud:${pending!.target}`)!;
    nodes.set(`cloud:${pending!.target}`, { ...moved, id: "0b6f8f55-2d0e-4b6a-8f7e-3c2a1d9e4b21" });
    await expect(service.retry(testCall(admin), pending!.id)).rejects.toMatchObject({ code: "source_changed" });
    nodes.set(`cloud:${pending!.target}`, moved);
    expect((await service.retry(testCall(admin), pending!.id)).state).toBe("complete");
  });
  test("per-action archive destinations stay separate from active trees and survive default changes", async () => {
    const admin = await user("admin", "local", true);
    directory("cloud", "users/admin", 0, 0, "0700");
    await service.adopt(testCall(admin), { area: "cloud", kind: "users", identityId: id(admin) });
    await expect(
      service.archive(testCall(admin), { area: "cloud", kind: "users", name: "admin", archivePath: "users/archived" }),
    ).rejects.toMatchObject({ code: "overlapping_paths" });
    const archived = await service.archive(testCall(admin), { area: "cloud", kind: "users", name: "admin", archivePath: "retained/2026" });
    expect(archived.path.startsWith("retained/2026/")).toBeTrue();
    config.cloud.archive = "archive-new";
    expect((await service.archives(testCall(admin), { area: "cloud" })).items[0]?.canRestore).toBeTrue();
    await service.restore(testCall(admin), archived.id, { confirmPath: "users/admin" });
    expect(nodes.has("cloud:users/admin")).toBeTrue();
    config.cloud.archive = "archive";
  });
  test("whole-directory deletion retains known identity before optional auto-provisioning can recreate it", async () => {
    const admin = await user("admin", "local", true);
    const actor = await user("alice");
    directory("cloud", "users/alice", 0, 0, "0700");
    await service.deleteDirectory(testCall(admin), { area: "cloud", kind: "users", name: "alice", confirmPath: "users/alice" });
    config.cloud.autoCreate = true;
    expect((await service.bases(testCall(actor))).items[0]?.status).toBe("retired");
    expect(nodes.has("cloud:users/alice")).toBeFalse();
    await expect(service.provision(testCall(admin), { area: "cloud", kind: "users", identityId: id(actor) })).rejects.toMatchObject({
      code: "retired",
    });
  });
  test("unknown orphan deletion leaves a path tombstone for a later same-name account", async () => {
    const admin = await user("admin", "local", true);
    directory("cloud", "users/old-owner", 0, 0, "0700");
    await service.deleteDirectory(testCall(admin), { area: "cloud", kind: "users", name: "old-owner", confirmPath: "users/old-owner" });
    const actor = await user("old-owner");
    config.cloud.autoCreate = true;
    expect((await service.bases(testCall(actor))).items[0]?.status).toBe("retired");
    await expect(service.provision(testCall(admin), { area: "cloud", kind: "users", identityId: id(actor) })).rejects.toMatchObject({
      code: "retired",
    });
    directory("cloud", "users/old-owner", 0, 0, "0700");
    await expect(service.adopt(testCall(admin), { area: "cloud", kind: "users", identityId: id(actor) })).rejects.toMatchObject({
      code: "retired",
    });
  });
  test("repeating the original restore action rechecks identity eligibility before replaying a pending move", async () => {
    const admin = await user("admin", "local", true);
    const actor = await user("alice");
    directory("cloud", "users/alice", 0, 0, "0700");
    await service.adopt(testCall(admin), { area: "cloud", kind: "users", identityId: id(actor) });
    const archived = await service.archive(testCall(admin), { area: "cloud", kind: "users", name: "alice" });
    failMove = true;
    await expect(service.restore(testCall(admin), archived.id, { confirmPath: "users/alice" })).rejects.toThrow();
    await sql`UPDATE auth.users SET profile='guest' WHERE id=${id(actor)}::uuid`;
    await expect(service.restore(testCall(admin), archived.id, { confirmPath: "users/alice" })).rejects.toMatchObject({
      code: "identity_incomplete",
    });
    expect(nodes.has("cloud:users/alice")).toBeFalse();
    expect(nodes.has(`cloud:${archived.path}`)).toBeTrue();
  });
  test("upload renewal and commit recheck a newly unwritable FreeIPA leaf", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    directory("freeipa", "users/alice/report.txt", 1001, 2001, "0600", false);
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    const upload = await service.upload(testCall(actor), {
      idempotencyKey: crypto.randomUUID(),
      baseId,
      path: "report.txt",
      size: 12,
      onConflict: "overwrite",
    });
    privateSession(upload.id)!.received = 12;
    directory("freeipa", "users/alice/report.txt", 9999, 9999, "0600", false);
    await expect(service.uploadLease(testCall(actor), { baseId, id: upload.id })).rejects.toMatchObject({ code: "forbidden" });
    await expect(service.commitUpload(testCall(actor), { baseId, id: upload.id })).rejects.toMatchObject({ code: "forbidden" });
    expect(privateSession(upload.id)!.state).toBe("open");
  });
  test("upload commits reject mismatched receipts and preserve unknown terminal outcomes", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    const upload = await service.upload(testCall(actor), {
      idempotencyKey: crypto.randomUUID(),
      baseId,
      path: "new.txt",
      size: 12,
      onConflict: "error",
    });
    const session = privateSession(upload.id)!;
    session.received = 12;
    session.path = "users/another/new.txt";
    await expect(service.commitUpload(testCall(actor), { baseId, id: upload.id })).rejects.toMatchObject({ code: "upload_changed" });
    session.path = "users/alice/new.txt";
    session.state = "committed";
    await expect(service.commitUpload(testCall(actor), { baseId, id: upload.id })).rejects.toMatchObject({ code: "upload_changed" });
    expect((await sql`SELECT state FROM filesv2.uploads WHERE id=${upload.id}`)[0]!.state).toBe("open");
    session.result = directory("freeipa", "users/another/new.txt", 1001, 2001, "0600", false);
    await expect(service.commitUpload(testCall(actor), { baseId, id: upload.id })).rejects.toMatchObject({ code: "upload_changed" });
    expect((await sql`SELECT state FROM filesv2.uploads WHERE id=${upload.id}`)[0]!.state).toBe("open");
  });
  test("abort recovery validates committed receipts and preserves expired state", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    const upload = await service.upload(testCall(actor), {
      idempotencyKey: crypto.randomUUID(),
      baseId,
      path: "new.txt",
      size: 12,
      onConflict: "error",
    });
    const session = privateSession(upload.id)!;
    session.state = "committed";
    session.result = directory("freeipa", "users/another/new.txt", 1001, 2001, "0600", false);
    await expect(service.abortUpload(testCall(actor), { baseId, id: upload.id })).rejects.toMatchObject({ code: "upload_changed" });
    expect((await sql`SELECT state FROM filesv2.uploads WHERE id=${upload.id}`)[0]!.state).toBe("open");
    session.result = directory("freeipa", "users/alice/new.txt", 1001, 2001, "0600", false);
    await expect(service.abortUpload(testCall(actor), { baseId, id: upload.id })).rejects.toMatchObject({ code: "upload_closed" });
    expect((await sql`SELECT state FROM filesv2.uploads WHERE id=${upload.id}`)[0]!.state).toBe("committed");
    const expired = await service.upload(testCall(actor), {
      idempotencyKey: crypto.randomUUID(),
      baseId,
      path: "expired.txt",
      size: 12,
      onConflict: "error",
    });
    privateSession(expired.id)!.state = "expired";
    await service.abortUpload(testCall(actor), { baseId, id: expired.id });
    expect((await sql`SELECT state FROM filesv2.uploads WHERE id=${expired.id}`)[0]!.state).toBe("expired");
  });
  test("root targets preserve access to readable descendants below a traverse-only FreeIPA root", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice", 1001, 2001, "0110");
    directory("freeipa", "users/alice/Shared");
    const base = (await service.bases(testCall(actor))).items[0]!;
    const id = entryRefId(base.id, "")!;
    expect(await service.rootLocation(testCall(actor), id)).toEqual({ baseId: base.id });
    await expect(
      service.rootLocation(testCall(actor), stableEntryRefId(base.id, "11111111-1111-4111-8111-111111111111")!),
    ).rejects.toMatchObject({
      code: "root_target_required",
    });
    await expect(service.folderLocation(testCall(actor), id)).rejects.toMatchObject({ code: "forbidden" });
    expect((await service.list(testCall(actor), { baseId: base.id, path: "Shared" })).path).toBe("Shared");
    await expect(service.rootLocation(testCall(actor), entryRefId(base.id, "Shared")!)).rejects.toMatchObject({
      code: "root_target_required",
    });
  });
  test("root entry refs resolve through the canonical reader with current storage permissions", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    const base = (await service.bases(testCall(actor))).items[0]!;
    const id = entryRefId(base.id, "")!;
    const root = await service.entryById(testCall(actor), id);
    expect(root).toMatchObject({
      base: { id: base.id },
      entry: { path: "", directory: true, name: base.name, resourceId: id },
      resourceId: id,
    });
    directory("freeipa", "users/alice", 1001, 2001, "0000");
    await expect(service.entryById(testCall(actor), id)).rejects.toMatchObject({ code: "forbidden" });
  });
  test("long resource references persist complete paths without bypassing current rights", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    const segments = ["a".repeat(180), "b".repeat(180), "report.txt"];
    directory("freeipa", `users/alice/${segments[0]}`);
    directory("freeipa", `users/alice/${segments.slice(0, 2).join("/")}`);
    const path = segments.join("/");
    directory("freeipa", `users/alice/${path}`, 1001, 2001, "0600", false);
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    const result = await service.entry(testCall(actor), { baseId, path });
    expect(result.resourceId).toStartWith("p:");
    expect(await resolveEntryRefId(result.resourceId!)).toEqual({ baseId, path });
    expect((await service.entry(testCall(actor), { baseId, path })).resourceId).toBe(result.resourceId);
    // The CLI addresses files by these IDs: persisted and inline IDs resolve to the same checked entry.
    expect((await service.entryById(testCall(actor), result.resourceId!)).entry.path).toBe(path);
    expect((await service.entryById(testCall(actor), entryRefId(baseId, segments[0]!)!)).entry.directory).toBe(true);
    await expect(service.entryById(testCall(actor), `p:${"0".repeat(64)}`)).rejects.toMatchObject({ code: "not_found", status: 404 });
    await expect(service.entryById(testCall(actor), "not-an-id")).rejects.toMatchObject({ code: "not_found", status: 404 });
    directory("freeipa", `users/alice/${path}`, 9999, 9999, "0600", false);
    await expect(service.entry(testCall(actor), (await resolveEntryRefId(result.resourceId!))!)).rejects.toMatchObject({
      code: "not_found",
    });
    await expect(service.entryById(testCall(actor), result.resourceId!)).rejects.toMatchObject({ code: "not_found" });
  });
  test("marks use live metadata, hide unreadable leaves and allow removal of missing entries", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    directory("freeipa", "users/alice/report.txt", 1001, 2001, "0600", false);
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    await service.setFavorite(testCall(actor), { baseId, path: "report.txt", favorite: true });
    expect((await service.favorites(testCall(actor)))[0]!.entry.size).toBe(12);
    directory("freeipa", "users/alice/report.txt", 9999, 9999, "0600", false);
    expect(await service.favorites(testCall(actor))).toEqual([]);
    nodes.delete("freeipa:users/alice/report.txt");
    await service.setFavorite(testCall(actor), { baseId, path: "report.txt", favorite: false });
    expect((await sql`SELECT * FROM filesv2.favorites`).length).toBe(0);
  });
  test("mark cleanup treats percent and underscore as literal path segments", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    for (const name of ["a%_", "abX", "a%_extra"]) {
      directory("freeipa", `users/alice/${name}`);
      directory("freeipa", `users/alice/${name}/child`, 1001, 2001, "0600", false);
    }
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    for (const path of ["a%_/child", "abX/child", "a%_extra/child"])
      await service.setFavorite(testCall(actor), { baseId, path, favorite: true });
    await service.rename(testCall(actor), { baseId, path: "a%_", name: "renamed" });
    expect((await sql<{ path: string }[]>`SELECT path FROM filesv2.favorites ORDER BY path`).map((row) => row.path)).toEqual([
      "a%_extra/child",
      "abX/child",
    ]);
  });
  test("a writable file never grants permanent version deletion to a regular user", async () => {
    const actor = await user("alice", "ipa");
    directory("freeipa", "users/alice");
    directory("freeipa", "users/alice/report.txt", 1001, 2001, "0600", false);
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    await expect(service.deleteVersion(testCall(actor), { baseId, path: "report.txt", id: "any" })).rejects.toMatchObject({
      code: "admin_required",
    });
  });

  test("an unexpected pending native archive receipt never finalizes its durable intent", async () => {
    const admin = await user("admin", "local", true);
    directory("cloud", "users/admin", 0, 0, "0700");
    await service.adopt(testCall(admin), { area: "cloud", kind: "users", identityId: id(admin) });
    contents.set("__transfer_response_state__", "source_pending");
    await expect(service.archive(testCall(admin), { area: "cloud", kind: "users", name: "admin" })).rejects.toMatchObject({
      code: "transfer_pending",
    });
    const [pending] = await sql<
      { id: string; state: string; error_code: string }[]
    >`SELECT id,state,error_code FROM filesv2.operations WHERE action='archive'`;
    expect(pending).toMatchObject({ state: "pending", error_code: "transfer_pending" });
    contents.delete("__transfer_response_state__");
    await expect(service.retry(testCall(admin), pending!.id)).rejects.toMatchObject({ code: "transfer_pending" });
    const [retained] = await sql<{ state: string }[]>`SELECT state FROM filesv2.operations WHERE id=${pending!.id}::uuid`;
    expect(retained?.state).toBe("pending");
  });

  const editorFixture = async (provider: "local" | "ipa") => {
    const actor = await user("writer", provider, provider === "local");
    const root = provider === "local" ? "cloud" : "freeipa";
    const uid = provider === "local" ? 0 : 1001;
    const gid = provider === "local" ? 0 : 2001;
    directory(root, "users/writer", uid, gid, "0700");
    if (provider === "local") await service.adopt(testCall(actor), { area: "cloud", kind: "users", identityId: id(actor) });
    const path = "users/writer/Minutes.odt";
    directory(root, path, uid, gid, "0600", false);
    contents.set(`${root}:${path}`, "original");
    config.collabora = {
      url: "http://localhost:9980",
      internalUrl: "http://collabora:9980",
      wopiOrigin: "http://gateway:3000",
      documentFormat: "odf",
    };
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    const launch = await service.editor(testCall(actor), { baseId, path: "Minutes.odt", canWrite: true });
    if (launch.kind === "markdown") throw new Error("Expected office editor");
    const fileId = decodeURIComponent(launch.action.split("WOPISrc=")[1]!).split("/").at(-1)!;
    return { actor, root, uid, gid, path, baseId, launch, fileId, key: `${root}:${path}` };
  };
  test("WOPI rejects sub-millisecond stale saves before reading and preserves explicit overwrite", async () => {
    const fixture = await editorFixture("local");
    const node = nodes.get(fixture.key)!;
    node.modified = "2026-09-20T10:00:00.123457789Z";
    expect((await service.editorFileInfo(fixture.launch.token, fixture.fileId)).LastModifiedTime).toBe("2026-09-20T10:00:00.123457Z");
    let reads = 0;
    for (const timestamp of ["2026-09-20T10:00:00.123456Z", "", "invalid"]) {
      expect(
        await service.editorSave(fixture.launch.token, fixture.fileId, {
          timestamp,
          read: async () => {
            reads++;
            return new Blob(["stale"]);
          },
        }),
      ).toEqual({ conflict: true });
    }
    expect(reads).toBe(0);
    expect(contents.get(fixture.key)).toBe("original");
    const saved = await service.editorSave(fixture.launch.token, fixture.fileId, {
      timestamp: null,
      read: async () => new Blob(["explicit overwrite"]),
    });
    expect(saved).toHaveProperty("modified");
    expect(contents.get(fixture.key)).toBe("explicit overwrite");
    nodes.get(fixture.key)!.modified = "invalid";
    await expect(service.editorFileInfo(fixture.launch.token, fixture.fileId)).rejects.toMatchObject({ code: "unavailable" });
    await expect(
      service.editorSave(fixture.launch.token, fixture.fileId, {
        timestamp: "",
        read: async () => {
          reads++;
          return new Blob(["invalid"]);
        },
      }),
    ).rejects.toMatchObject({ code: "unavailable" });
    expect(reads).toBe(0);
  });

  test("Cloud publications respect the shared root lock, release on failure, and retry safely", async () => {
    const fixture = await editorFixture("ipa");
    const timestamp = (await service.editorFileInfo(fixture.launch.token, fixture.fileId)).LastModifiedTime;
    const upload = await service.upload(testCall(fixture.actor), {
      baseId: fixture.baseId,
      path: "Minutes.odt",
      size: 0,
      onConflict: "overwrite",
      idempotencyKey: crypto.randomUUID(),
    });
    await withRootLock(fixture.root, async () => {
      // Hold the lock past the bounded wait. Start all three publications before awaiting any of
      // them, so the test spends one wait budget instead of three.
      const attempts = await Promise.allSettled([
        service.editorSave(fixture.launch.token, fixture.fileId, { timestamp, read: async () => new Blob(["busy"]) }),
        service.commitUpload(testCall(fixture.actor), { baseId: fixture.baseId, id: upload.id }),
        service.rename(testCall(fixture.actor), { baseId: fixture.baseId, path: "Minutes.odt", name: "Moved.odt" }),
      ]);
      for (const attempt of attempts)
        expect(attempt).toMatchObject({ status: "rejected", reason: { code: "operation_busy", status: 503 } });
      expect(contents.get(fixture.key)).toBe("original");
    });
    expect(
      await service.editorSave(fixture.launch.token, fixture.fileId, { timestamp, read: async () => new Blob(["retried"]) }),
    ).toHaveProperty("modified");
    expect(contents.get(fixture.key)).toBe("retried");
  }, 15_000);

  test("managed WOPI saves reject a concurrent write while reading the incoming document", async () => {
    const fixture = await editorFixture("local");
    const originalRevision = nodes.get(fixture.key)!.revision;
    const result = await service.editorSave(fixture.launch.token, fixture.fileId, {
      timestamp: null,
      read: async () => {
        directory(fixture.root, fixture.path, fixture.uid, fixture.gid, "0600", false);
        contents.set(fixture.key, "concurrent document");
        return new Blob(["stale document"]);
      },
    });
    expect(result).toEqual({ conflict: true });
    expect(contents.get(fixture.key)).toBe("concurrent document");
    expect(directRequests).toHaveLength(0);
    expect(nodes.get(fixture.key)!.revision).not.toBe(originalRevision);
  });
  test("managed WOPI conditions remain bound between lease issuance and direct publication", async () => {
    const fixture = await editorFixture("local");
    const originalRevision = nodes.get(fixture.key)!.revision;
    beforeDirectPublish = () => {
      directory(fixture.root, fixture.path, fixture.uid, fixture.gid, "0600", false);
      contents.set(fixture.key, "later writer");
    };
    const result = await service.editorSave(fixture.launch.token, fixture.fileId, {
      timestamp: null,
      read: async () => new Blob(["earlier writer"]),
    });
    expect(result).toEqual({ conflict: true });
    expect(contents.get(fixture.key)).toBe("later writer");
    expect(directRequests.at(-1)?.precondition).toEqual({ ifMatch: originalRevision });
  });
  test("managed template creation binds ifNoneMatch and preserves a concurrently created target", async () => {
    const fixture = await editorFixture("local");
    const target = "users/writer/New.odt";
    beforeDirectPublish = () => {
      directory("cloud", target, 777, 778, "0640", false);
      contents.set(`cloud:${target}`, "created by another writer");
    };
    await expect(
      service.createDocument(testCall(fixture.actor), { baseId: fixture.baseId, path: "New", kind: "text" }),
    ).rejects.toMatchObject({
      status: 412,
    });
    expect(directRequests.at(-1)?.precondition).toEqual({ ifNoneMatch: true });
    expect(contents.get(`cloud:${target}`)).toBe("created by another writer");
    expect(nodes.get(`cloud:${target}`)).toMatchObject({ uid: 777, gid: 778, mode: "0640" });
  });
  test("unmanaged WOPI saves recheck observed state after reading without claiming a publish condition", async () => {
    const fixture = await editorFixture("ipa");
    const conflicted = await service.editorSave(fixture.launch.token, fixture.fileId, {
      timestamp: null,
      read: async () => {
        directory(fixture.root, fixture.path, fixture.uid, fixture.gid, "0600", false);
        contents.set(fixture.key, "external NFS write");
        return new Blob(["stale editor write"]);
      },
    });
    expect(conflicted).toEqual({ conflict: true });
    expect(contents.get(fixture.key)).toBe("external NFS write");
    expect(directRequests).toHaveLength(0);
    const saved = await service.editorSave(fixture.launch.token, fixture.fileId, {
      timestamp: null,
      read: async () => new Blob(["fresh editor write"]),
    });
    expect(saved).toMatchObject({ modified: expect.any(String) });
    expect(contents.get(fixture.key)).toBe("fresh editor write");
    expect(directRequests.at(-1)?.precondition).toBeUndefined();
  });

  test("Markdown opens without Collabora and conditional uploads reject stale drafts and changed retry intent", async () => {
    const actor = await user("markdown", "local", true);
    directory("cloud", "users/markdown");
    await service.adopt(testCall(actor), { area: "cloud", kind: "users", identityId: id(actor) });
    const baseId = (await service.bases(testCall(actor))).items[0]!.id;
    const node = directory("cloud", "users/markdown/notes.md", 0, 0, "0600", false);
    const launch = await service.editor(testCall(actor), { baseId, path: "notes.md", canWrite: true });
    expect(launch.kind).toBe("markdown");
    expect(launch.canWrite).toBe(true);
    const key = crypto.randomUUID();
    await expect(
      service.upload(testCall(actor), {
        baseId,
        path: "notes.md",
        size: 0,
        onConflict: "overwrite",
        idempotencyKey: key,
        expectedRevision: "old",
      }),
    ).rejects.toMatchObject({ code: "write_conflict" });
    const opened = await service.upload(testCall(actor), {
      baseId,
      path: "notes.md",
      size: 0,
      onConflict: "overwrite",
      idempotencyKey: key,
      expectedRevision: node.revision,
    });
    await expect(
      service.upload(testCall(actor), {
        baseId,
        path: "notes.md",
        size: 0,
        onConflict: "overwrite",
        idempotencyKey: key,
        expectedRevision: "changed",
      }),
    ).rejects.toMatchObject({ code: "upload_changed" });
    directory("cloud", "users/markdown/notes.md", 0, 0, "0600", false);
    await expect(service.commitUpload(testCall(actor), { baseId, id: opened.id })).rejects.toMatchObject({ code: "write_conflict" });
    expect(privateSession(opened.id).state).toBe("open");
  });
  test("template snapshots and grants are independent of source files and destination permissions", async () => {
    const owner = await user("catalog-admin", "ipa", true);
    await sql`INSERT INTO auth.ipa_user_effective_groups(user_id,group_name) VALUES(${id(owner)}::uuid,'admins')`;
    const reader = await user("catalog-reader", "ipa");
    directory("freeipa", "users/catalog-admin");
    directory("freeipa", "users/catalog-reader");
    const sourceBase = (await service.bases(testCall(owner))).items[0]!.id;
    const targetBase = (await service.bases(testCall(reader))).items[0]!.id;
    directory("freeipa", "users/catalog-admin/protocol.md", 1001, 2001, "0600", false);
    contents.set("freeipa:users/catalog-admin/protocol.md", "original template");
    const templates = createTemplateService(service);
    const readerRequest = () => {
      const call = testCall(reader);
      return { ...call, permissions: createPermissionContext({ ...call, credentialKind: "session", scopes: [] }, { app: "filesv2" }) };
    };
    const template = await templates.import(testCall(owner), {
      name: "Protocol",
      description: "Independent",
      source: { baseId: sourceBase, path: "protocol.md" },
    });
    expect((await templates.list(testCall(reader), { q: "" })).items).toHaveLength(0);
    await expect(templates.use(readerRequest(), template.id, { baseId: targetBase, path: "copy.md" })).rejects.toMatchObject({
      code: "forbidden",
    });
    const grant = await templates.grant(testCall(owner), template.id, { type: "user", userId: id(reader) });
    expect((await templates.list(testCall(reader), { q: "pro" })).items.map((x) => x.id)).toEqual([template.id]);
    nodes.delete("freeipa:users/catalog-admin/protocol.md");
    contents.delete("freeipa:users/catalog-admin/protocol.md");
    await templates.use(readerRequest(), template.id, { baseId: targetBase, path: "copy.md" });
    expect(contents.get("freeipa:users/catalog-reader/copy.md")).toBe("original template");
    expect(
      (await sql`SELECT action,state,actor_user_id,detail FROM filesv2.activity WHERE path_after='users/catalog-reader/copy.md'`)[0],
    ).toMatchObject({
      action: "file.create",
      state: "done",
      actor_user_id: id(reader),
      detail: { template: template.id },
    });
    await expect(templates.use(readerRequest(), template.id, { baseId: targetBase, path: "copy.md" })).rejects.toMatchObject({
      status: 409,
    });
    await templates.replace(testCall(owner), template.id, { filename: "updated.md", content: Buffer.from("updated").toString("base64") });
    expect(contents.get("freeipa:users/catalog-reader/copy.md")).toBe("original template");
    directory("freeipa", "users/catalog-reader/readonly", 999, 2001, "0550");
    await expect(templates.use(readerRequest(), template.id, { baseId: targetBase, path: "readonly/denied.md" })).rejects.toMatchObject({
      code: "forbidden",
    });
    await templates.revoke(testCall(owner), template.id, grant.id);
    expect((await templates.list(testCall(reader), { q: "" })).items).toHaveLength(0);
    await expect(templates.use(readerRequest(), template.id, { baseId: targetBase, path: "denied.md" })).rejects.toMatchObject({
      code: "forbidden",
    });
    await expect(templates.upload(testCall(reader), { name: "Denied", description: "", filename: "x", content: "" })).rejects.toThrow();
    const [parent] = await sql<{ id: string }[]>`INSERT INTO auth.groups(name,provider) VALUES('catalog-parent','local') RETURNING id`;
    const [child] = await sql<{ id: string }[]>`INSERT INTO auth.groups(name,provider) VALUES('catalog-child','local') RETURNING id`;
    await sql`INSERT INTO auth.group_groups_v2(parent_group_id,child_group_id) VALUES(${parent!.id}::uuid,${child!.id}::uuid)`;
    await sql`INSERT INTO auth.user_groups_v2(user_id,group_id) VALUES(${id(reader)}::uuid,${child!.id}::uuid)`;
    await templates.grant(testCall(owner), template.id, { type: "group", groupId: parent!.id });
    expect((await templates.list(testCall(reader), { q: "" })).items).toHaveLength(1);
    await templates.use(readerRequest(), template.id, { baseId: targetBase, path: "nested.md" });
    expect(contents.get("freeipa:users/catalog-reader/nested.md")).toBe("updated");
    await sql`DELETE FROM auth.group_groups_v2 WHERE parent_group_id=${parent!.id}::uuid`;
    await expect(templates.use(readerRequest(), template.id, { baseId: targetBase, path: "no-membership.md" })).rejects.toMatchObject({
      code: "forbidden",
    });
    await templates.update(testCall(owner), template.id, {
      name: "Renamed",
      description: "Atomic",
      file: { filename: "atomic.md", content: Buffer.from("atomic").toString("base64") },
    });
    expect(await templates.read(testCall(owner), template.id)).toMatchObject({
      name: "Renamed",
      filename: "atomic.md",
      size: 6,
    });
    await expect(
      templates.upload(testCall(owner), {
        name: "Too large",
        description: "",
        filename: "large.bin",
        content: Buffer.alloc(20 * 1024 * 1024 + 1).toString("base64"),
      }),
    ).rejects.toMatchObject({ code: "preview_too_large" });
    expect((await templates.list(testCall(owner), { q: "Too large" }, true)).items).toHaveLength(0);
    await templates.remove(testCall(owner), template.id);
    expect(contents.get("freeipa:users/catalog-reader/copy.md")).toBe("original template");
  });
});
