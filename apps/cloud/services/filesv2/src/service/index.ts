import { sql } from "@k2b/cloud";
import { type CloudResourceReaderView, DISCUSSION_PAGE_LIMIT } from "@k2b/cloud/contracts";
import { type Principal, REQUEST_IDLE_TIMEOUT_SECONDS, type RequestActor, resolveDisplayNames } from "@k2b/cloud/server";
import {
  AccountIdentityError,
  type AccountIdentityGroup,
  type AccountIdentityPage,
  type AccountIdentityUser,
  accountIdentities,
  accounts,
  audit,
  coreSettings,
  logger,
  type PreviewVariant,
  previews,
  serviceAccounts,
} from "@k2b/cloud/services";
import { publicCloudOrigin } from "@k2b/cloud/shared";
import { type ExecutionContext, type ExecutionIdentity, FilegateError, type Node, type Page, type RootInfo } from "@k2b/filegate";
import { z } from "zod";
import type { ActivityInput, ActivityPage } from "../activity-contracts";
import { filegateErrorCode } from "../api/filegate-error";
import { uploadEventScope } from "../app-events";
import { readBoundedBody } from "../bounded-body";
import type {
  AdminResult,
  ArchiveDownload,
  Area,
  Availability,
  BaseKind,
  BaseSummary,
  BasesResult,
  ConfigurationInput,
  DirectoryResult,
  DownloadIntent,
  DownloadLease,
  EditorLaunch,
  EntriesResult,
  EntryResult,
  FileEntry,
  FileVersion,
  FolderBatchResult,
  FolderResult,
  InventoryEntry,
  InventoryState,
  MaintenanceResult,
  MarkedEntry,
  PreparedStorage,
  QuickPlace,
  SearchHit,
  SearchQuery,
  SearchResult,
  StoredChecksum,
  UploadLease,
  UploadSession,
} from "../contracts";
import {
  BATCH_LIMIT,
  HomeProvisioningOverviewSchema,
  HomeProvisioningQuerySchema,
  HomeProvisioningResultSchema,
  hasSearchFilters,
  searchSort,
  TagChangeSchema,
  type TagPage,
  type TagQuerySchema,
  tagKey,
} from "../contracts";
import { activityRecoveryRecord } from "../data/activity-recovery";
import { type Binding, type BindingInspection, bindings, type NewBinding } from "../data/bases";
import { homeProvisioning } from "../data/home-provisioning";
import { machineStorage, machineStorageName, machineStorageOwnerId } from "../data/machine-storage";
import { favorites, type RecentKind, recent } from "../data/marks";
import { operations, rootLockWait, withRootLock, withUploadLock } from "../data/operations";
import { entryRef, persistedEntryRefId, resolveEntryRefId, resolveEntryRefIds } from "../data/references";
import { maintainShareAccess } from "../data/share-access";
import { shares } from "../data/shares";
import { entryTags } from "../data/tags";
import { sameUploadExecution, sameUploadOptions, type Upload, uploadSessionId, uploads } from "../data/uploads";
import { isMarkdown, MARKDOWN_LIMIT, markdownRevision, TEMPLATE_LIMIT } from "../document-assets";
import { type DocumentKind, documentExtension, editableExtension } from "../documents";
import { entryPictureKind } from "../entry-picture";
import type { MachineOwner } from "../machine-contracts";
import { isPdfName, pdfBody } from "../pdf-body";
import { FOLDER_TYPE, parseStableEntryRefId, stableEntryRefId } from "../resource-ref";
import { type ViewedContent, viewedContent, viewedType } from "../viewed-content";
import { currentActivityId, fileAction, type Intent, purgeActivity, recoverActivity, type UserFilesCall, uploadAction } from "./activity";
import { createActivityActions } from "./activity-actions";
import { createActivityExportService } from "./activity-export";
import { createActivityObservations } from "./activity-observations";
import { type ActivityReadBudget, readStep, withActivityReadBudget } from "./activity-read-budget";
import { type ActivityReadCall, type ActivityReaderDependencies, createActivityReader, parseActivityInput } from "./activity-reader";
import { recordAdminHistoryRead } from "./admin-history-read";
import { normalizeSelection, runFileBatch } from "./batches";
import { type BrowseInput, browsePage } from "./browsing";
import { discoverEditor, signEditorToken, verifyEditorToken, wopiTimestamp } from "./collabora";
import { readConfiguration, resetConfiguration, writeConfiguration } from "./configuration";
import { openCursor, readerOf, sealCursor } from "./cursor-seal";
import { documentTemplate } from "./document-template";
import { FilesError } from "./errors";
import { fileEntry } from "./file-entry";
import { connectFilegate, type FilesRoot } from "./filegate-facade";
import { createHomeProvisioning } from "./home-provisioning";
import { createDirectoryLifecycle, shownEntry } from "./lifecycle";
import { createListingFactsReader } from "./listing-facts";
import {
  checkStorage,
  currentCredential,
  currentMachine,
  filesAuditActor,
  filesRequestActor,
  filesScope,
  filesSubject,
  grantStorage,
  listMachineStorage,
  lookupStorageCandidates,
  machineActor,
  machineOwner,
  principalMetadata,
  readableStoragePaths,
  readTransferTicket,
  revokeStorage,
  type StorageGrantAccounts,
  storageBaseId,
  storageCandidates,
  storageGrants,
  storagePermission,
  storageTrashPath,
  transferTicket,
} from "./machine-access";
import { joinPath, relativePath, userPath, validateConfiguration } from "./paths";
import { createPdfOperation, FilesPdfError } from "./pdf";
import { permits, type UnixIdentity } from "./posix";
import { enqueueFilePreview, filePreviewSource } from "./previews";
import { rootSummary } from "./root-summary";
import { S3_ARCHIVE_TICKET, s3ArchiveLease, s3ArchiveTransfer } from "./s3-archive";
import { newLocalRoot, resolveS3Nodes, S3_ROOT, s3FileLimit, storageLocationKey, storageServer } from "./s3-root";
import { withSegmentBody } from "./s3-sessions";
import { highlight, searchPage, trashHits } from "./search";
import { createSharingService } from "./sharing";
import { uploadStreamChunks } from "./stream-chunks";
import { createTrashLifecycle } from "./trash-lifecycle";

export { FilesError } from "./errors";

type Config = Awaited<ReturnType<typeof readConfiguration>>;
type Group = Awaited<ReturnType<typeof accountIdentities.groups>>["items"][number];
type Identity = { id: string; name: string; uid: number | null; gid: number | null };
/** `otherRoot` is the backend this storage does not use: a claim or an archive under its path there refuses it. */
type Candidate = NewBinding & { name: string; storage?: Binding; owner?: MachineOwner; otherRoot?: string };
type Inspection = { summary: BaseSummary; candidate: Candidate; binding: Binding | null; resumableCreation?: boolean };
const PAGE_SIZE = 50;
const maintenanceLog = logger("filesv2:maintenance");
const basesLog = logger("filesv2:bases");
const listingLog = logger("filesv2:listing");
/**
 * How long a folder or a search waits for its authors and links: a fifth of a request's idle time, so a slow history
 * leaves the listing its own.
 */
const LISTING_FACTS_MS = (REQUEST_IDLE_TIMEOUT_SECONDS * 1000) / 5;
/** Covers a tab left open overnight; every WOPI call re-checks permissions, the token only names user and file. */
const EDITOR_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
/** Collabora hands over whole documents; Cloud holds one in memory while forwarding it to Filegate. */
export const EDITOR_DOCUMENT_LIMIT = 256 * 1024 * 1024;
const EDITOR_TRANSFER_TIMEOUT_MS = 5 * 60 * 1000;
const withWopiSrc = (action: string, wopiSrc: string) =>
  `${action}${action.endsWith("?") || action.endsWith("&") ? "" : action.includes("?") ? "&" : "?"}WOPISrc=${encodeURIComponent(wopiSrc)}`;
/** Filesystem scans without an index stop here; Filegate answers 413 beyond it. */
const SEARCH_SCAN_LIMIT = 10_000;
const filesystemCursor = z.tuple([
  z.string().max(8192).nullable(),
  z
    .number()
    .int()
    .min(0)
    .max(PAGE_SIZE - 1),
]);
function readFilesystemCursor(value: string): [string | null, number] {
  if (value === "fs:" || value === "s3:") return [null, 0];
  try {
    return filesystemCursor.parse(JSON.parse(Buffer.from(value.slice(3), "base64url").toString()));
  } catch {
    throw new FilesError("invalid_cursor");
  }
}
const writeFilesystemCursor = (after: string | null, offset = 0, source = "fs:") =>
  `${source}${Buffer.from(JSON.stringify([after, offset])).toString("base64url")}`;
const areaProvider = (area: Area) => (area === "cloud" ? ("local" as const) : ("ipa" as const));
const sameBinding = (binding: Binding, candidate: Candidate) =>
  binding.identity_id === candidate.identity_id &&
  binding.area === candidate.area &&
  binding.kind === candidate.kind &&
  binding.root === candidate.root &&
  binding.path === candidate.path &&
  binding.uid_number === candidate.uid_number &&
  binding.gid_number === candidate.gid_number;
const issueFor = (config: Config, area: Area, availability: Availability, root = config[area].root) =>
  config.unreadable
    ? "configuration_unreadable"
    : !config[area].enabled
      ? "area_disabled"
      : root === S3_ROOT
        ? null
        : area === "cloud" && config.url && !availability.localLinuxEnabled
          ? "local_linux_disabled"
          : area === "freeipa" && !availability.freeipaEnabled
            ? "freeipa_disabled"
            : !config.url || !config.token
              ? "not_configured"
              : null;

/** One service for API and SSR. Every operation resolves the acting identity again. */
export function createFilesService(
  deps = {
    identities: accountIdentities,
    displayNames: resolveDisplayNames,
    bindings,
    readConfiguration,
    writeConfiguration,
    resetConfiguration,
    publicOrigin: async () => publicCloudOrigin(await coreSettings.get<string>("app.url")),
    userById: (id: string) => accounts.users.get({ id }),
    /** Byte transfers between Filegate leases and Collabora; separate from the short-timeout API client. */
    transfer: fetch as typeof fetch,
    connect: (config: Config, signal?: AbortSignal) => connectFilegate(config, undefined, signal),
  },
) {
  const { provisionCandidate, provisionLocalCandidate, ...lifecycle } = createDirectoryLifecycle(deps);
  const homes = createHomeProvisioning({
    identities: deps.identities,
    store: homeProvisioning,
    readConfiguration: deps.readConfiguration,
    localRoot: async (config, userId) =>
      (await deps.bindings.rootOf("cloud", "users", userId)) === S3_ROOT ? S3_ROOT : newLocalRoot(config),
    provision: provisionLocalCandidate,
    lock: (run) => withRootLock("filesv2:home-reconciliation", run),
  });
  const observations = createActivityObservations(deps);
  async function observeContact(
    current: { state: { config: Config }; inspection: Inspection; root: FilesRoot },
    path: string,
    options: { underRootLock?: boolean; signal?: AbortSignal; stableId?: string } = {},
  ) {
    const binding = current.inspection.binding;
    if (!binding || binding.area !== "cloud") return;
    try {
      await observations.check(
        {
          serverUrl: storageServer(current.state.config, current.root.name),
          root: current.root.name,
          baseId: binding.id,
          path,
          stableId: options.stableId,
        },
        options,
      );
    } catch (error) {
      maintenanceLog.error("History contact observation failed", { baseId: binding.id, error });
      options.signal?.throwIfAborted();
      throw new FilesError("activity_cannot_record", 503, { cause: error });
    }
  }
  const emptyActivityPage = (): ActivityPage => ({
    items: [],
    next: null,
    visibleCount: 0,
    batches: [],
    exhausted: true,
    scanLimitReached: false,
    searchLimitReached: false,
  });
  /** One explicitly addressed contact, after read-only authority; never enumerate a folder or mint a reference. */
  async function historyContact(
    call: ActivityReadCall,
    input: Pick<ActivityInput, "baseId" | "itemId" | "path">,
    budget: ActivityReadBudget,
    state: Awaited<ReturnType<typeof context>>,
  ): Promise<boolean> {
    if (input.baseId?.startsWith("freeipa:")) throw new FilesError("history_unavailable", 409);
    if (!input.baseId || (input.itemId === undefined && input.path === undefined)) return true;
    const base = await authorizedBase(call.actor, input.baseId, state, true, budget);
    let path = input.path;
    let resolved: Node | undefined;
    const itemId = input.itemId;
    if (itemId !== undefined) {
      if (base.info.stableIds !== true) return false;
      try {
        resolved = await budget.run(() => base.service.resolve(itemId));
      } catch (error) {
        if (error instanceof FilegateError && [400, 404, 409].includes(error.status)) return false;
        throw error;
      }
      if (resolved.id !== input.itemId || resolved.root !== base.item.root || !resolved.path.startsWith(`${base.item.path}/`)) return false;
      const relative = userPath(resolved.path.slice(base.item.path.length + 1));
      if (path !== undefined && userPath(path) !== relative) return false;
      path = relative;
    }
    if (path === undefined) return false;
    path = userPath(path);
    const target = joinPath(base.item.path, path);
    // The unscoped stat distinguishes absence from an existing unreadable leaf; it grants no authority.
    const node = await budget
      .run(() => base.service.stat(target))
      .catch((error: unknown) => {
        if (error instanceof FilegateError && error.status === 404) return null;
        throw error;
      });
    if (node) {
      const current = await authorizedPath(base, path, undefined, budget);
      if (current.node.path !== target || (resolved && current.node.id !== resolved.id)) return false;
      await budget.run(() =>
        observeContact(current, target, {
          stableId: current.info.stableIds ? current.node.id : undefined,
          signal: budget.signal,
        }),
      );
    } else {
      if (resolved || !path) return false;
      const parent = path.split("/").slice(0, -1).join("/");
      const current = await authorizedPath(base, parent, undefined, budget);
      if (!current.node.directory) return false;
      await budget.run(() => observeContact(current, target, { signal: budget.signal }));
    }
    return true;
  }
  const deniedHistoryContact = (error: unknown) =>
    (error instanceof FilesError || error instanceof FilegateError || error instanceof AccountIdentityError) &&
    [403, 404].includes(error.status);
  async function allGroups(actor: RequestActor, budget?: ActivityReadBudget): Promise<Group[]> {
    const result: Group[] = [];
    const deadline = Date.now() + 10_000;
    let after: string | undefined;
    do {
      if (Date.now() >= deadline) throw new FilesError("unavailable", 503);
      const page = await readStep(budget, () => deps.identities.groups(actor, { after }));
      result.push(...page.items);
      after = page.nextCursor ?? undefined;
    } while (after);
    return result;
  }
  function candidate(config: Config, area: Area, kind: BaseKind, identity: Identity): Candidate {
    const name = relativePath(identity.name, false);
    if (name.includes("/")) throw new FilesError("invalid_path");
    return {
      area,
      kind,
      identity_id: identity.id,
      identity_name: name,
      name,
      root: config[area].root,
      path: joinPath(config[area].prefix, kind === "users" ? config[area].homes : config[area].groups, name),
      uid_number: identity.uid,
      gid_number: identity.gid,
    };
  }
  async function inspect(
    root: FilesRoot,
    item: Candidate,
    info: RootInfo,
    serverUrl: string,
    actor: RequestActor,
    adopt = false,
    call?: UserFilesCall,
    readOnly = false,
    budget?: ActivityReadBudget,
    facts?: BindingInspection,
  ): Promise<Inspection> {
    const server = storageServer({ url: serverUrl }, item.root);
    const summary: BaseSummary = {
      id: `${item.area}:${item.kind}:${item.identity_id}`,
      area: item.area,
      kind: item.kind,
      name: item.owner?.name ?? item.name,
      status: "unknown",
      reason: null,
      indexEnabled: info.index.enabled,
      versioningEnabled: info.versioning.enabled,
      managed: info.managed,
      executionEnabled: info.execution,
      // A 6.1 daemon omits the field; only an explicit capability promises IDs that survive rename and move.
      stableIds: info.stableIds === true,
      ...(item.owner ? { owner: item.owner } : {}),
    };
    const result = (status: BaseSummary["status"], reason: string | null, binding: Binding | null = null): Inspection => ({
      candidate: item,
      summary: {
        ...summary,
        status,
        reason,
        locationKey: storageLocationKey({ url: serverUrl }, item.root, item.path, binding?.id),
      },
      binding,
    });
    if (item.area === "freeipa" && !info.execution) return result("unknown", "execution_disabled");
    let existing = facts ? facts.bindings : await readStep(budget, () => deps.bindings.find(item));
    if (adopt && !existing.length && item.area === "cloud" && (await deps.bindings.nameTaken(item)))
      return result("conflict", "binding_conflict");
    if (!existing.length && item.otherRoot && (await readStep(budget, () => deps.bindings.path(item.otherRoot!, item.path))))
      return result("conflict", "binding_conflict");
    if (!existing.length && item.otherRoot && (await readStep(budget, () => operations.retiredPath(item.otherRoot!, item.path))))
      return result("retired", "retired");
    if (!existing.length && (facts ? facts.retired : await readStep(budget, () => operations.retiredPath(item.root, item.path))))
      return result("retired", "retired");
    if (existing.some((binding) => !sameBinding(binding, item))) return result("conflict", "binding_conflict");
    if (existing.some((binding) => ["retired", "archived", "deleted"].includes(binding.lifecycle)))
      return result("retired", "retired", existing[0] ?? null);
    const pending = facts ? facts.pending : await readStep(budget, () => operations.pending(item.root, item.path));
    if (pending) {
      const binding = existing[0];
      return {
        ...result("unknown", "operation_pending", binding ?? null),
        resumableCreation:
          typeof pending !== "boolean" &&
          pending.action === "create" &&
          pending.server_url === server &&
          binding?.lifecycle === "provisioning" &&
          pending.base_id === binding.id,
      };
    }
    let node: Node;
    try {
      node = await readStep(budget, () => root.stat(item.path));
    } catch (error) {
      if (error instanceof FilegateError && error.status === 404) return result("missing", "not_found");
      throw error;
    }
    if (!node.directory) return result("conflict", "not_directory");
    if (item.area === "freeipa") {
      if (item.gid_number === null || (item.kind === "users" && item.uid_number === null)) return result("unknown", "identity_incomplete");
      if (node.gid !== item.gid_number || (item.kind === "users" && node.uid !== item.uid_number))
        return result("conflict", "ownership_mismatch");
    }
    if (!readOnly && !existing.length && (item.area === "freeipa" || adopt))
      existing = await deps.bindings.claim(item, { actor, requestId: call?.requestId, via: call?.via });
    if (!existing.length) return result("unassigned", "unassigned");
    if (existing.length !== 1 || !sameBinding(existing[0]!, item)) return result("conflict", "binding_conflict");
    return result("existing", null, existing[0]!);
  }
  async function currentUser(actor: RequestActor, budget?: ActivityReadBudget) {
    const self = await readStep(budget, () => deps.identities.self(actor));
    if (self.user.profile !== "user") throw new FilesError("forbidden", 403);
    return self;
  }
  async function context(actor: RequestActor, budget?: ActivityReadBudget, lookupBaseIds?: string[]) {
    if (machineActor(actor)) {
      const account = await currentMachine(actor);
      if (filesScope(actor) === "none") throw new FilesError("forbidden", 403);
      const config = await readStep(budget, () => deps.readConfiguration());
      const { candidates } = await grantedStorage(actor, config, lookupBaseIds);
      return {
        actor,
        machine: account,
        config,
        unix: null,
        candidates,
        personalGroupIds: new Set<string>(),
        self: {
          user: { id: account.id, username: account.name, profile: "user" as const, provider: "local" as const, posix: null },
          availability: { localLinuxEnabled: true, freeipaEnabled: false },
        },
      };
    }
    const self = await currentUser(actor, budget);
    const config = await readStep(budget, () => deps.readConfiguration());
    const groups = await allGroups(actor, budget);
    const unix: UnixIdentity | null =
      self.user.provider === "ipa" && self.user.posix
        ? {
            uid: self.user.posix.uidNumber,
            gids: new Set([
              self.user.posix.primaryGidNumber,
              ...groups.filter((group) => group.provider === "ipa" && group.gidNumber !== null).map((group) => group.gidNumber!),
            ]),
          }
        : null;
    const candidates: Candidate[] = [];
    const homeArea: Area = self.user.provider === "ipa" ? "freeipa" : "cloud";
    if (self.user.provider === "local" || self.user.provider === "ipa")
      candidates.push(
        candidate(config, homeArea, "users", {
          id: self.user.id,
          name: self.user.username,
          uid: homeArea === "freeipa" ? (self.user.posix?.uidNumber ?? null) : null,
          gid: homeArea === "freeipa" ? (self.user.posix?.primaryGidNumber ?? null) : null,
        }),
      );
    for (const group of groups)
      if (group.gidNumber !== null || (group.provider === "local" && !group.personal))
        candidates.push(
          candidate(config, group.provider === "ipa" ? "freeipa" : "cloud", "groups", {
            id: group.id,
            name: group.name,
            uid: null,
            gid: group.gidNumber,
          }),
        );
    // Personal Linux groups are not offered as group areas; links that already name such a base keep working.
    const personalGroupIds = new Set(groups.filter((group) => group.personal).map((group) => group.id));
    // A Cloud account's or group's base stays on the backend it has. The storage read names the actor's bases that live
    // in S3, whose own root then routes every call.
    const cloud = candidates.filter((item) => item.area === "cloud");
    const granted = await grantedStorage(
      actor,
      config,
      lookupBaseIds,
      cloud.map((item) => item.identity_id),
    );
    const own = new Map(granted.own.map((row) => [`${row.kind}:${row.identity_id}`, row]));
    const boundTo = (item: Candidate) => own.get(`${item.kind}:${item.identity_id}`);
    const fresh = cloud.filter((item) => !boundTo(item) && !(item.kind === "groups" && personalGroupIds.has(item.identity_id)));
    // With creation off, a reachable Filegate keeps showing unbound folders, so an administrator can adopt them.
    const discovers = !config.cloud.autoCreate && config.url && self.availability.localLinuxEnabled;
    const freshRoot =
      fresh.length && !config.unreadable && config.cloud.enabled && !discovers
        ? await readStep(budget, () => newLocalRoot(config))
        : config.cloud.root;
    if (freshRoot === S3_ROOT)
      for (const item of fresh) {
        item.root = S3_ROOT;
        item.otherRoot = config.cloud.root;
      }
    for (const item of cloud) {
      const bound = boundTo(item);
      if (bound?.root !== S3_ROOT) continue;
      item.root = S3_ROOT;
      // Linux identities do not determine access to S3. Retain the binding's old metadata without requiring it.
      item.uid_number = bound.uid_number;
      item.gid_number = bound.gid_number;
    }
    candidates.push(...granted.candidates);
    return {
      actor,
      self,
      config,
      unix,
      // A Filegate folder of a group needs the group's Linux number.
      candidates: candidates.filter((item) => item.kind !== "groups" || item.root === S3_ROOT || item.gid_number !== null),
      personalGroupIds,
      machine: null,
    };
  }
  /** Granted storage and the actor's existing Cloud bindings, read together. */
  async function grantedStorage(
    actor: RequestActor,
    config: Config,
    lookupBaseIds?: string[],
    ownIdentityIds: readonly string[] = [],
  ): Promise<{ candidates: Candidate[]; own: Binding[] }> {
    if (config.unreadable || !config.cloud.enabled) return { candidates: [], own: [] };
    if (lookupBaseIds) {
      if (!lookupBaseIds.some((id) => id.startsWith("cloud:"))) return { candidates: [], own: [] };
      const { rows, own } = await lookupStorageCandidates(actor, lookupBaseIds, ownIdentityIds);
      const candidates = rows
        .filter(
          (row) =>
            row.server_url === config.url &&
            row.area === "cloud" &&
            row.root === config.cloud.root &&
            row.path === joinPath(config.cloud.prefix, config.cloud.homes, row.identity_name),
        )
        .map((row) => ({ ...row, name: row.identity_name, storage: row }));
      return { candidates, own };
    }
    const { rows, own } = await storageCandidates(actor, ownIdentityIds);
    const result: Candidate[] = [];
    for (const row of rows) {
      if ((await machineStorage.server(row.id)) !== config.url) continue;
      if (
        row.area !== "cloud" ||
        row.root !== config.cloud.root ||
        row.path !== joinPath(config.cloud.prefix, config.cloud.homes, row.identity_name)
      )
        continue;
      result.push({ ...row, name: row.identity_name, storage: row, owner: (await machineOwner(row.id))! });
    }
    return { candidates: result, own };
  }
  function guardedRoot(
    root: FilesRoot,
    actor: RequestActor,
    item: Candidate,
    config: Config,
    shareId?: string,
    trashAccess = false,
    shareBinding?: Binding,
  ): FilesRoot {
    const binding = item.storage ?? shareBinding;
    if (!binding) return root;
    const relative = async (path: string, session = false) => {
      if (session) {
        const [upload] = await sql<
          { path: string }[]
        >`SELECT path FROM filesv2.uploads WHERE base_id=${binding.id}::uuid AND filegate_session_id=${path}`;
        if (!upload) throw new FilesError("not_found", 404);
        return userPath(upload.path);
      }
      if (path !== binding.path && !path.startsWith(`${binding.path}/`)) throw new FilesError("forbidden", 403);
      const selected = relativePath(path === binding.path ? "" : path.slice(binding.path.length + 1));
      if (trashAccess) return storageTrashPath(binding.id, selected);
      return selected;
    };
    return root.guarded({
      check: async (permission, path, session) => {
        const live = await deps.bindings.byId(binding.id);
        if (!live || !sameBinding(live, item) || live.lifecycle !== "active") throw new FilesError("forbidden", 403);
        const selected = await relative(path, session);
        if (trashAccess && permission === "read" && (selected === "" || selected === "trash")) {
          const fresh = await context(actor);
          if (!fresh.candidates.some((candidate) => candidate.storage?.id === binding.id)) throw new FilesError("forbidden", 403);
          return;
        }
        if (item.storage) await checkStorage(actor, live, selected, permission);
        if (shareId) await sharing.authorizeTransfer(shareId, actor, selected);
      },
      target: async (targetRoot, path) => {
        const state = await context(actor);
        const target = state.candidates.find(
          (candidate) => candidate.root === targetRoot && (path === candidate.path || path.startsWith(`${candidate.path}/`)),
        );
        if (!target) throw new FilesError("forbidden", 403);
        if (target.storage)
          await checkStorage(
            actor,
            target.storage,
            trashAccess && target.storage.id === binding.id
              ? await relative(path)
              : path === target.path
                ? ""
                : path.slice(target.path.length + 1),
            "write",
          );
      },
      lease: async (kind, path, lease, session) => {
        if (shareId) await sharing.authorizeTransfer(shareId, actor, await relative(path, session));
        if (!item.storage) return lease;
        return {
          ...lease,
          url: `${await deps.publicOrigin()}${await transferTicket(
            actor,
            binding,
            await relative(path, session),
            {
              kind,
              url: deps.connect(config).leaseTransportUrl(lease.url),
            },
            lease.expires,
            shareId,
          )}`,
        };
      },
    });
  }
  async function checkUnix(root: FilesRoot, path: string, unix: UnixIdentity | null, leafRights: number, budget?: ActivityReadBudget) {
    if (!unix) throw new FilesError("identity_incomplete", 403);
    // Every caller supplies an execution-scoped root. Filegate's kernel path resolution checks ancestor x bits;
    // metadata access does not require leaf read/write rights, so the requested leaf permission remains explicit.
    try {
      const node = await readStep(budget, () => root.stat(path));
      const acl = await readStep(budget, () => root.getACL(path, "access"));
      if (!permits(node, acl, unix, leafRights)) throw new FilesError("forbidden", 403);
    } catch (error) {
      if (error instanceof FilegateError && error.status === 403) throw new FilesError("forbidden", 403);
      throw error;
    }
  }
  /** The actor's base, usable and bound, before any path in it is looked at. */
  async function authorizedBase(
    actor: RequestActor,
    baseId: string,
    snapshot?: Awaited<ReturnType<typeof context>>,
    readOnly = false,
    budget?: ActivityReadBudget,
    signal?: AbortSignal,
    facts?: BindingInspection,
  ) {
    const state = snapshot ?? (await context(actor, budget));
    const item = state.candidates.find((candidate) => `${candidate.area}:${candidate.kind}:${candidate.identity_id}` === baseId);
    if (!item) throw new FilesError("not_found", 404);
    const issue = issueFor(
      state.config,
      item.area,
      item.storage ? { ...state.self.availability, localLinuxEnabled: true } : state.self.availability,
      item.root,
    );
    if (issue) throw new FilesError(issue, 403);
    signal?.throwIfAborted();
    const service = deps.connect(state.config, signal ?? budget?.signal).root(item.root);
    const info = await readStep(budget, () => service.info());
    let inspection = await inspect(service, item, info, state.config.url, actor, false, undefined, readOnly, budget, facts);
    if (
      !readOnly &&
      !item.storage &&
      (inspection.summary.status === "missing" || inspection.resumableCreation) &&
      item.area === "cloud" &&
      state.config.cloud.autoCreate
    ) {
      await provisionLocalCandidate(state.config, item, state.self.user.id, state.self.user.username);
      inspection = await inspect(service, item, info, state.config.url, actor);
    }
    if (inspection.summary.status !== "existing") throw new FilesError(inspection.summary.reason ?? "forbidden", 403);
    const execution = executionFor({ inspection, state });
    return {
      state,
      item,
      info,
      inspection,
      service,
      root: guardedRoot(execution ? service.as(execution) : service, actor, item, state.config),
    };
  }
  /** An existing entry in that base, after the path checks the actor's execution identity must pass. */
  async function authorizedPath(
    base: Awaited<ReturnType<typeof authorizedBase>>,
    path: string,
    directory?: boolean,
    budget?: ActivityReadBudget,
  ) {
    const { state, item, info, inspection, root } = base;
    const relative = userPath(path);
    const target = joinPath(item.path, relative);
    let node: Node;
    try {
      node = await readStep(budget, () => root.stat(target));
    } catch (error) {
      // A missing leaf must not reveal itself to users who may not even traverse its parent.
      if (error instanceof FilegateError && error.status === 404 && item.area === "freeipa" && relative)
        await checkUnix(root, joinPath(item.path, relative.split("/").slice(0, -1).join("/")), state.unix, 1, budget);
      throw error;
    }
    if (item.area === "freeipa")
      await checkUnix(root, target, state.unix, node.directory ? 5 : 4, budget).catch((error: unknown) => {
        // The stat above already passed every folder on the way, so the person may see what this folder holds; an
        // entry there they may not read answers as a missing one does, as the listings leave it out. The promise is
        // for reads: whoever may write in the folder learns from a conflict whether a name is taken, as on any Unix
        // system (decided 03.12.2026; no write path hides it).
        if (relative && error instanceof FilesError && error.code === "forbidden") throw new FilesError("not_found", 404);
        throw error;
      });
    if (directory !== undefined && node.directory !== directory) throw new FilesError(directory ? "not_directory" : "not_file", 400);
    return { root, inspection, target, relative, state, node, info };
  }
  async function authorized(
    actor: RequestActor,
    baseId: string,
    path: string,
    directory?: boolean,
    snapshot?: Awaited<ReturnType<typeof context>>,
    signal?: AbortSignal,
  ) {
    return authorizedPath(await authorizedBase(actor, baseId, snapshot, false, undefined, signal), path, directory);
  }
  function executionFor(current: { inspection: Inspection; state: Awaited<ReturnType<typeof context>> }): ExecutionIdentity | null {
    if (current.inspection.candidate.area !== "freeipa") return null;
    const { unix, self } = current.state;
    if (!unix || !self.user.posix || unix.uid === 0) throw new FilesError("identity_incomplete", 403);
    const groups = [...unix.gids].filter((gid) => gid !== self.user.posix!.primaryGidNumber).sort((a, b) => a - b);
    if (groups.length > 64) throw new FilesError("identity_incomplete", 403);
    return { uid: unix.uid, gid: self.user.posix.primaryGidNumber, groups };
  }
  function targetExecution(current: Parameters<typeof executionFor>[0]): ExecutionContext {
    const identity = executionFor(current);
    return identity ? { mode: "unix", identity } : { mode: "service" };
  }
  /** Parent folder of a new entry: authorized for reading, writable, and never inside trash. */
  async function writableParent(
    actor: RequestActor,
    baseId: string,
    path: string,
    base?: Awaited<ReturnType<typeof authorizedBase>>,
    writeDeniedCode?: "create_forbidden",
    signal?: AbortSignal,
  ) {
    const relative = userPath(path);
    if (!relative) throw new FilesError("invalid_path");
    const parts = relative.split("/");
    const selected = base ?? (await authorizedBase(actor, baseId, undefined, false, undefined, signal));
    const parent = parts.slice(0, -1).join("/");
    const current = selected.item.storage
      ? await (async () => {
          // A leaf write grant permits checking its parent, without granting a parent listing.
          await checkStorage(actor, selected.item.storage!, relative, "write");
          const target = joinPath(selected.item.path, parent);
          const node = await selected.service.stat(target);
          if (!node.directory) throw new FilesError("not_directory", 400);
          return { ...selected, relative: parent, target, node };
        })()
      : await authorizedPath(selected, parent, true);
    if (current.inspection.candidate.area === "freeipa") {
      try {
        await checkUnix(current.root, current.target, current.state.unix, 3);
      } catch (error) {
        if (writeDeniedCode && error instanceof FilesError && error.code === "forbidden") throw new FilesError(writeDeniedCode, 403);
        throw error;
      }
    }
    return { ...current, relative, name: parts.at(-1)! };
  }
  const ownershipFor = (current: { inspection: Inspection; state: { unix: UnixIdentity | null }; node: Node }, directory: boolean) => {
    const { candidate } = current.inspection;
    const mode = directory ? (candidate.kind === "groups" ? "2770" : "0700") : candidate.kind === "groups" ? "0660" : "0600";
    return candidate.area === "freeipa"
      ? { uid: current.state.unix!.uid, gid: current.node.gid, [directory ? "dirMode" : "mode"]: mode }
      : { [directory ? "dirMode" : "mode"]: mode };
  };
  /**
   * One page of a name search below an authorized folder. `extras` adds what the Files page shows beside the hits: the
   * folder's README and the exact total, which costs a second search inside the trash.
   */
  async function searchIn(
    current: Awaited<ReturnType<typeof authorized>>,
    input: { after?: string; signal?: AbortSignal; facts?: "1" | boolean } & Partial<SearchQuery>,
    extras: boolean,
    /** Who reads, so the search's continuation opens for them only (`readerOf`). */
    reader: string,
    pageSize?: number,
  ): Promise<SearchResult> {
    const q = input.q?.trim() ?? "";
    const scope = input.scope ?? "tree";
    const within = input.in ?? "path";
    const sort = searchSort({ q, sort: input.sort });
    const options = {
      match: input.match ?? "fuzzy",
      in: within,
      ext: input.ext,
      minSize: input.minSize,
      maxSize: input.maxSize,
      modifiedAfter: input.modifiedAfter,
      modifiedBefore: input.modifiedBefore,
      path: current.target,
      // An S3 root holds every storage and counts search slots per storage.
      storage: current.inspection.candidate.path,
      maxEntries: SEARCH_SCAN_LIMIT,
    };
    if (!q && !hasSearchFilters(options) && (input.type ?? "all") === "all") throw new FilesError("invalid_input");
    const basePath = current.inspection.candidate.path;
    // Files hides the base's trash, unreadable FreeIPA entries and, for one folder, deeper hits: only a plain subtree total stays exact.
    const countable = extras && scope === "tree" && current.inspection.candidate.area === "cloud";
    const trashInside = current.target === basePath;
    const page = await browsePage(
      { ...input, sort },
      JSON.stringify([current.inspection.summary.locationKey, current.target, q, scope, options, reader]),
      async (paging) => {
        const found = await searchPage(current.root, q, { ...options, ...paging, signal: input.signal });
        let total = countable ? (found.total ?? null) : null;
        if (total !== null && trashInside && !paging.after) {
          const hidden = await trashHits(current.root, q, {
            ...options,
            ...paging,
            path: joinPath(basePath, "trash"),
            signal: input.signal,
          });
          total = hidden === null ? null : Math.max(0, total - hidden);
        }
        const items = found.items.map((node, index) => ({ node, ranges: found.matches?.[index] }));
        return { items, next: found.next, total, truncated: !!found.truncated };
      },
      pageSize,
    );
    const items: SearchHit[] = [];
    for (const { node, ranges } of page.items) {
      if (!node.path.startsWith(`${current.target}/`)) continue;
      const relative = node.path.slice(basePath.length + 1);
      if (relative.split("/")[0] === "trash") continue;
      const below = node.path.slice(current.target.length + 1);
      if (scope === "folder" && below.includes("/")) continue;
      const actions = await entryActions(current, node, node.path);
      if (current.inspection.candidate.area === "freeipa" && !actions.share) continue;
      items.push({ ...fileEntry(current.inspection.summary, relative, node), actions, highlight: highlight(below, ranges, within) });
    }
    if (input.facts === true || input.facts === "1")
      await listingFacts(
        current,
        items,
        page.items.map(({ node }) => node),
        input.signal,
      );
    return {
      base: current.inspection.summary,
      path: current.relative,
      query: q,
      scope,
      resourceId: await entryRef(
        current.inspection.summary.id,
        fileEntry(current.relative ? current.inspection.summary : { id: current.inspection.summary.id }, current.relative, current.node),
      ),
      items,
      next: page.next ?? null,
      total: page.total,
      truncated: page.truncated,
      readme: extras ? await folderReadme(current) : null,
    };
  }
  async function canWriteDirectory(current: Awaited<ReturnType<typeof authorized>>) {
    if (current.inspection.candidate.storage)
      return ["write", "admin"].includes(
        await storagePermission(current.state.actor, current.inspection.candidate.storage, current.relative),
      );
    if (current.inspection.candidate.area !== "freeipa") return true;
    return permits(current.node, await current.root.getACL(current.target, "access"), current.state.unix!, 3);
  }
  async function folderReadme(current: Awaited<ReturnType<typeof authorized>>): Promise<FileEntry | null> {
    const candidates: Node[] = [];
    let after: string | undefined;
    let pages = 0;
    do {
      const page = await current.root
        .list(current.target, { type: "files", sort: "name", order: "asc", limit: 1000, maxEntries: SEARCH_SCAN_LIMIT, after })
        .catch((error) => {
          if (error instanceof FilegateError && error.code === "limit_exceeded") return null;
          throw error;
        });
      if (!page) return null;
      for (const node of page.items) {
        const name = node.path.slice(current.target.length + 1);
        if (node.path.startsWith(`${current.target}/`) && !node.directory && name.toLowerCase() === "readme.md") candidates.push(node);
      }
      pages++;
      after = page.next ?? undefined;
    } while (after && pages < Math.ceil(SEARCH_SCAN_LIMIT / 1000));
    // Never choose from an incomplete observation.
    if (after) return null;
    const rank = (node: Node) => (node.path.split("/").at(-1) === "README.md" ? 0 : node.path.split("/").at(-1) === "readme.md" ? 1 : 2);
    candidates.sort((a, b) => rank(a) - rank(b) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    for (const node of candidates) {
      try {
        const actions = await entryActions(current, node, node.path);
        if (actions.share)
          return { ...fileEntry(current.inspection.summary, node.path.slice(current.inspection.candidate.path.length + 1), node), actions };
      } catch (error) {
        if (!(error instanceof FilegateError && [403, 404].includes(error.status))) throw error;
      }
    }
    return null;
  }
  async function entryActions(
    current: Awaited<ReturnType<typeof authorized>>,
    node = current.node,
    target = current.target,
    parentWritable?: boolean,
  ): Promise<NonNullable<FileEntry["actions"]>> {
    if (current.inspection.candidate.storage) {
      const path = target === current.inspection.candidate.path ? "" : target.slice(current.inspection.candidate.path.length + 1);
      const permission = await storagePermission(current.state.actor, current.inspection.candidate.storage, path);
      return {
        write: ["write", "admin"].includes(permission),
        move: ["write", "admin"].includes(permission),
        share: permission === "admin",
      };
    }
    if (current.inspection.candidate.area !== "freeipa") return { write: true, move: true, share: true };
    const acl = await current.root.getACL(target, "access");
    const readable = permits(node, acl, current.state.unix!, node.directory ? 5 : 4);
    let move = parentWritable;
    if (move === undefined) {
      const parent = target.split("/").slice(0, -1).join("/") || ".";
      move = permits(await current.root.stat(parent), await current.root.getACL(parent, "access"), current.state.unix!, 3);
    }
    return {
      write: readable && move && permits(node, acl, current.state.unix!, node.directory ? 3 : 2),
      move: readable && move,
      share: readable,
    };
  }
  /** An existing entry the user may remove from its folder: readable itself, parent writable, never trash. */
  async function movable(actor: RequestActor, baseId: string, path: string) {
    const current = await authorized(actor, baseId, path);
    if (!current.relative) throw new FilesError("invalid_path");
    const parts = current.relative.split("/");
    const parentTarget = joinPath(current.inspection.candidate.path, parts.slice(0, -1).join("/"));
    if (current.inspection.candidate.area === "freeipa") await checkUnix(current.root, parentTarget, current.state.unix, 3);
    return { ...current, name: parts.at(-1)!, parentTarget };
  }
  const versionEntry = (version: {
    id: string;
    created: string;
    size: number;
    pinned: boolean;
    metadata?: Record<string, unknown>;
  }): FileVersion => ({
    id: version.id,
    created: version.created,
    size: version.size,
    pinned: version.pinned,
    comment: typeof version.metadata?.comment === "string" ? version.metadata.comment : null,
    author: typeof version.metadata?.author === "string" ? version.metadata.author : null,
  });
  async function versionFile(actor: RequestActor, baseId: string, path: string, write: boolean) {
    const current = write ? await movable(actor, baseId, path) : await authorized(actor, baseId, path, false);
    if (current.node.directory) throw new FilesError("not_file");
    if (write && current.inspection.candidate.area === "freeipa") await checkUnix(current.root, current.target, current.state.unix, 2);
    if (!current.info.versioning.enabled) throw new FilesError("versioning_disabled");
    return current;
  }
  /** A file Collabora can open, with the write decision the editor and every WOPI call share. */
  async function editableFile(actor: RequestActor, baseId: string, path: string) {
    const current = await authorized(actor, baseId, path, false);
    const extension = editableExtension(current.relative.split("/").at(-1)!);
    if (!extension) throw new FilesError("editor_unsupported", 400);
    let canWrite = current.inspection.candidate.storage ? await canWriteDirectory(current) : true;
    if (current.inspection.candidate.area === "freeipa") {
      const parentTarget = joinPath(current.inspection.candidate.path, current.relative.split("/").slice(0, -1).join("/"));
      try {
        await checkUnix(current.root, parentTarget, current.state.unix, 3);
        await checkUnix(current.root, current.target, current.state.unix, 2);
      } catch (error) {
        if (!(error instanceof FilesError && error.code === "forbidden")) throw error;
        canWrite = false;
      }
    }
    return { ...current, extension, canWrite };
  }
  /** Whole-document writes from Cloud: a direct lease, one PUT, and the resulting node. */
  async function writeBytes(
    call: UserFilesCall,
    current: Awaited<ReturnType<typeof authorized>> & { target: string },
    body: Blob,
    onConflict: "error" | "overwrite" | "rename",
    templateId?: string,
    signal: AbortSignal = AbortSignal.timeout(EDITOR_TRANSFER_TIMEOUT_MS),
  ): Promise<Node> {
    if (onConflict === "overwrite") await observeContact(current, current.target, { underRootLock: true });
    if (current.info.managed && onConflict === "overwrite" && !current.node.revision) throw new FilesError("write_conflict", 409);
    await checkFileSize(current, body.size);
    const writeOptions = {
      onConflict,
      ownership: onConflict !== "overwrite" ? ownershipFor(current, false) : undefined,
      precondition:
        current.info.managed && onConflict !== "rename"
          ? onConflict === "error"
            ? { ifNoneMatch: true as const }
            : { ifMatch: current.node.revision! }
          : undefined,
    };
    return fileAction(
      call,
      {
        action: onConflict === "overwrite" ? "file.edit" : "file.create",
        serverUrl: storageServer(current.state.config, current.root.name),
        root: current.root.name,
        baseId: current.inspection.binding!.id,
        directory: false,
        name: current.target.split("/").at(-1)!,
        pathAfter: current.target,
        pathBefore: onConflict === "overwrite" ? current.target : null,
        itemId: onConflict === "overwrite" && current.info.stableIds ? current.node.id : null,
        revisionBefore: onConflict === "overwrite" ? current.node.revision : null,
        size: body.size,
        onConflict: onConflict === "rename" ? "rename" : "error",
        writeOptions,
        detail: templateId ? { template: templateId } : undefined,
      },
      () => {
        signal.throwIfAborted();
        return current.root.put(current.target, body, { ...writeOptions, metadata: { activity: currentActivityId() } }, signal);
      },
      async (_tx, node) => {
        const expectedPath =
          onConflict === "rename"
            ? node.path.split("/").slice(0, -1).join("/") === current.target.split("/").slice(0, -1).join("/")
            : node.path === current.target;
        if (node.root !== current.root.name || !expectedPath || node.directory || node.size !== body.size)
          throw new FilesError("unavailable", 503);
        return {
          pathAfter: node.path,
          itemAfterId: current.info.stableIds ? node.id : null,
          revisionAfter: node.revision,
          size: node.size,
        };
      },
    )
      .then(async (node) => {
        await enqueueFilePreview(current.inspection.summary, userPath(node.path.slice(current.inspection.candidate.path.length + 1)), node);
        return node;
      })
      .catch(async (error: unknown) => {
        // The write owner has finished its definite refusal before this comparison. Open upload journals still suppress observations.
        if (error instanceof FilegateError && error.status === 412)
          await observeContact(current, current.target, {
            underRootLock: true,
            stableId: current.info.stableIds ? current.node.id : undefined,
          });
        throw error;
      });
  }

  function versionIntent(
    current: Awaited<ReturnType<typeof authorized>>,
    action: "version.comment" | "version.restore" | "version.restore_copy" | "version.delete",
    versionId: string,
  ): Intent {
    return {
      action,
      serverUrl: storageServer(current.state.config, current.root.name),
      root: current.root.name,
      baseId: current.inspection.binding!.id,
      itemId: current.info.stableIds ? current.node.id : null,
      directory: false,
      name: current.relative.split("/").at(-1)!,
      pathBefore: current.target,
      pathAfter: current.target,
      revisionBefore: current.node.revision,
      versionId,
      size: current.node.size,
    };
  }

  async function createFolder(call: UserFilesCall, current: Awaited<ReturnType<typeof writableParent>>, batchId?: string) {
    const path = joinPath(current.target, current.name);
    return fileAction(
      call,
      {
        action: "folder.create",
        serverUrl: storageServer(current.state.config, current.inspection.candidate.root),
        root: current.inspection.candidate.root,
        baseId: current.inspection.binding!.id,
        directory: true,
        name: current.name,
        pathAfter: path,
        batchId,
      },
      () => current.root.mkdir(path, { ownership: ownershipFor(current, true) }),
      async (_tx, node) => ({ itemAfterId: node.id ?? null }),
    );
  }
  async function transferItem(
    call: UserFilesCall,
    source: Awaited<ReturnType<typeof authorized>>,
    destination: Awaited<ReturnType<typeof authorized>>,
    path: string,
    action: "item.rename" | "item.move" | "item.copy",
    options: NonNullable<Parameters<FilesRoot["transfer"]>[3]>,
    batchId?: string,
  ): Promise<Node> {
    return fileAction(
      call,
      {
        action,
        serverUrl: storageServer(source.state.config, source.root.name),
        root: source.root.name,
        rootAfter: destination.root.name,
        baseId: source.inspection.binding!.id,
        baseAfterId: destination.inspection.binding!.id,
        itemId: source.info.stableIds ? source.node.id : null,
        directory: source.node.directory,
        name: source.relative.split("/").at(-1)!,
        pathBefore: source.target,
        pathAfter: path,
        size: source.node.size,
        revisionBefore: source.node.revision,
        onConflict: options.onConflict === "rename" ? "rename" : "error",
        batchId,
      },
      async () => {
        if (source.inspection.candidate.storage)
          await checkStorage(
            call.actor,
            source.inspection.candidate.storage,
            source.relative,
            options.move ? "write" : "read",
            call.requestId,
          );
        if (destination.inspection.candidate.storage) {
          // A conflict rename may publish any sibling, beyond an exact leaf grant.
          const target = options.onConflict === "rename" ? destination.relative.split("/").slice(0, -1).join("/") : destination.relative;
          await checkStorage(call.actor, destination.inspection.candidate.storage, target, "write", call.requestId);
        }
        const result = await source.root.transfer(source.target, destination.root.name, path, options);
        if (result.state !== "completed") throw new FilesError("operation_pending", 409);
        const node = result.node;
        const parent = path.slice(0, path.lastIndexOf("/"));
        if (
          !node ||
          node.root !== destination.root.name ||
          !(options.onConflict === "rename" ? node.path.slice(0, node.path.lastIndexOf("/")) === parent : node.path === path)
        )
          throw new FilesError("unavailable", 503);
        return node;
      },
      async (_tx, node) => ({
        pathAfter: node.path,
        itemAfterId: destination.info.stableIds ? node.id : null,
        size: node.size,
        revisionAfter: node.revision,
      }),
    );
  }
  // Reuse the lifecycle lock: no expiry, no per-process mutex, and the same root
  // cannot be archived/trashed while a document publication is in progress.
  async function publish<T>(root: string, run: () => Promise<T>, wait: AbortSignal = rootLockWait()): Promise<T> {
    try {
      return await withRootLock(root, run, wait);
    } catch (error) {
      if (error instanceof Error && error.message === "operation_busy") throw new FilesError("operation_busy", 503);
      throw error;
    }
  }

  const editorConfig = (config: Config) => {
    if (!config.collabora.url) throw new FilesError("editor_disabled", 403);
    return config.collabora;
  };
  async function entry(actor: RequestActor, input: { baseId: string; path: string }): Promise<EntryResult> {
    if (!input.path) throw new FilesError("invalid_path");
    const base = await authorizedBase(actor, input.baseId);
    let current: Awaited<ReturnType<typeof authorizedPath>>;
    try {
      current = await authorizedPath(base, input.path);
    } catch (error) {
      if (error instanceof FilegateError && error.status === 404 && error.code === "not_found") {
        // Preserve the authorized storage result. A successful detail read must still surface observer failure.
        await observeContact(base, joinPath(base.item.path, userPath(input.path))).catch((failure: unknown) =>
          maintenanceLog.error("Missing entry observation unavailable", { error: failure }),
        );
      }
      throw error;
    }
    return entryResult(current);
  }
  async function entryResult(current: Awaited<ReturnType<typeof authorized>>): Promise<EntryResult> {
    await observeContact(current, current.target, { stableId: current.info.stableIds ? current.node.id : undefined });
    const result = fileEntry(current.inspection.summary, current.relative, current.node);
    const target = tagTarget(current);
    const [favorite, tags, actions] = await Promise.all([
      favorites.has(current.state.self.user.id, current.inspection.binding!.id, current.relative),
      target ? entryTags.labels(target) : undefined,
      entryActions(current),
    ]);
    return {
      base: current.inspection.summary,
      entry: { ...result, actions },
      ...(tags ? { tags } : {}),
      favorite,
      resourceId: await entryRef(current.inspection.summary.id, result),
    };
  }
  function tagTarget(current: Awaited<ReturnType<typeof authorized>>) {
    const base = current.inspection.summary;
    if (!current.relative || !base.stableIds || !current.node.id || !stableEntryRefId(base.id, current.node.id)) return null;
    return { baseId: current.inspection.binding!.id, fileId: current.node.id, s3: current.inspection.candidate.root === S3_ROOT };
  }
  /**
   * The authorized entry a file ID names. Path refs decode to their base and path. A stable ref needs a base the
   * actor can use before Filegate is asked for the ID, so no answer depends on files in storage the actor cannot use.
   * Every failure to resolve it is `not_found`; storage outages stay outages. After the usual path checks, the entry
   * must still be the same file.
   */
  async function located(actor: RequestActor, id: string, directory?: boolean, signal?: AbortSignal) {
    const stable = parseStableEntryRefId(id);
    if (!stable) {
      const ref = await resolveEntryRefId(id);
      if (!ref) throw new FilesError("not_found", 404);
      return authorized(actor, ref.baseId, ref.path, directory, undefined, signal);
    }
    const base = await authorizedBase(actor, stable.baseId, undefined, false, undefined, signal);
    let node: Node;
    try {
      // Unscoped like `info()`: the Unix checks follow on the resolved path with the actor's execution identity.
      node = await base.service.resolve(stable.fileId);
    } catch (error) {
      // Unknown, invalid, or disabled IDs (`feature_disabled` once `managed` is off) are not found.
      if (error instanceof FilegateError && [400, 404, 409].includes(error.status)) throw new FilesError("not_found", 404);
      if (error instanceof FilegateError) throw error;
      throw new FilesError("unavailable", 503, { cause: error });
    }
    const { item } = base;
    if (node.root !== item.root || !node.path.startsWith(`${item.path}/`)) throw new FilesError("not_found", 404);
    const path = node.path.slice(item.path.length + 1);
    if (path.split("/")[0] === "trash") throw new FilesError("not_found", 404);
    try {
      const current = await authorizedPath(base, path, directory);
      if (current.node.id !== stable.fileId) throw new FilesError("not_found", 404);
      return current;
    } catch (error) {
      // Moved away between resolve and stat: still the same unresolvable ref.
      if (error instanceof FilegateError && error.status === 404) throw new FilesError("not_found", 404);
      throw error;
    }
  }
  /** WOPI calls carry only the editor token; user, file and rights are resolved fresh on every call. */
  async function wopiFile(token: string, id: string, requestId: string | null) {
    const payload = verifyEditorToken(token);
    const ref = await resolveEntryRefId(id);
    if (!payload || !ref || ref.baseId !== payload.baseId || ref.path !== payload.path) throw new FilesError("forbidden", 403);
    let actor: RequestActor;
    if (payload.machine) {
      const account = await serviceAccounts.get({ id: payload.userId });
      if (!account) throw new FilesError("forbidden", 403);
      const { delegatedUserId, ...credential } = payload.machine;
      const delegatedUser = delegatedUserId ? await deps.userById(delegatedUserId) : null;
      if (delegatedUserId && (!delegatedUser || account.kind !== "user_delegated" || account.delegatedUserId !== delegatedUserId))
        throw new FilesError("forbidden", 403);
      const serviceActor: Extract<RequestActor, { kind: "service_account" }> = {
        kind: "service_account",
        serviceAccount: account,
        delegatedUser,
        ...credential,
      };
      await currentCredential(serviceActor);
      actor = serviceActor;
    } else {
      const user = await deps.userById(payload.userId);
      if (!user) throw new FilesError("forbidden", 403);
      actor = { kind: "user", user };
    }
    actor = filesRequestActor(actor, requestId);
    const current = await editableFile(actor, payload.baseId, payload.path);
    editorConfig(current.state.config);
    const call: UserFilesCall = {
      kind: "user",
      actor,
      accessSubject: filesSubject(actor),
      via: "office",
      requestId,
      origin: null,
      invocationId: null,
      callingApp: null,
    };
    return { ...current, canWrite: payload.canWrite && current.canWrite, actor, call };
  }
  /** Stale favorites a preview of the start page may pass over before it stops checking (see `startMarks`). */
  const STALE_FAVORITES = 4;
  /** Pointers name a binding; only bases the user can still reach are returned, under their current name. */
  /** What one request knows already about the storages its marks point at, so each is read and checked once. */
  type MarkScope = {
    state: Awaited<ReturnType<typeof context>>;
    bases: Map<string, Promise<Awaited<ReturnType<typeof authorizedBase>> | null>>;
    /** The bindings the lists point at, read once for all of them. */
    bindings?: Map<string, Binding>;
  };
  /** A storage or entry this person cannot reach (any more): its mark is left out, not an error. */
  const unreachable = (error: unknown) =>
    (error instanceof FilesError && [403, 404, 409].includes(error.status)) ||
    (error instanceof FilegateError && [403, 404].includes(error.status));
  async function markedEntries(
    actor: RequestActor,
    rows: { base_id: string; path: string; name: string; directory: boolean; marked_at: Date; kind?: RecentKind }[],
    /** Stop once this many entries are authorized; a preview never checks the whole list. */
    limit = Number.POSITIVE_INFINITY,
    scope?: MarkScope,
    /** Stop after checking this many marks, readable or not, so stale marks cannot stretch a preview. */
    attempts = Number.POSITIVE_INFINITY,
  ): Promise<MarkedEntry[]> {
    const state = scope?.state ?? (await context(actor));
    const bases = scope?.bases ?? new Map<string, Promise<Awaited<ReturnType<typeof authorizedBase>> | null>>();
    // every binding of the list in one statement; each storage is checked once, then only its entries are read
    const found =
      scope?.bindings ??
      new Map((await deps.bindings.byIds([...new Set(rows.map((row) => row.base_id))])).map((binding) => [binding.id, binding]));
    const output: MarkedEntry[] = [];
    let tried = 0;
    for (const row of rows) {
      if (output.length >= limit || tried >= attempts) break;
      tried++;
      const binding = found.get(row.base_id);
      const item = binding && state.candidates.find((candidate) => sameBinding(binding, candidate));
      if (!item || !binding || binding.lifecycle !== "active") continue;
      const id = `${item.area}:${item.kind}:${item.identity_id}`;
      let base = bases.get(id);
      if (!base) {
        base = authorizedBase(actor, id, state).catch((error: unknown) => {
          if (unreachable(error)) return null;
          throw error;
        });
        bases.set(id, base);
      }
      const reached = await base;
      if (!reached) continue;
      try {
        const current = await authorizedPath(reached, row.path);
        if (current.inspection.binding?.id !== row.base_id) continue;
        output.push({
          base: { id, name: item.owner?.name ?? item.name, kind: item.kind, area: item.area, ...(item.owner ? { owner: item.owner } : {}) },
          entry: fileEntry(current.inspection.summary, current.relative, current.node),
          markedAt: row.marked_at.toISOString(),
          ...(row.kind ? { kind: row.kind } : {}),
        });
      } catch (error) {
        if (unreachable(error)) continue;
        throw error;
      }
    }
    return output;
  }
  /** `remember` says what the person's recent entries keep of this lease: opened, downloaded, or nothing (false). */
  async function downloadLease(current: Awaited<ReturnType<typeof authorized>>, remember: RecentKind | false): Promise<DownloadLease> {
    if (remember) void rememberRecent(current, remember);
    const lease = await current.root.directDownload(current.target, { expiresIn: 60, fileName: current.relative.split("/").at(-1)! });
    return { url: lease.url, method: "GET", expires: lease.expires };
  }
  /** The stored bytes as Cloud reads them: straight from S3 or machine storage, elsewhere through a short lease with the person's own rights. */
  async function storedBytes(current: Awaited<ReturnType<typeof authorized>>, signal: AbortSignal): Promise<Response> {
    if (current.inspection.candidate.storage || current.root.s3) return current.root.contentRaw(current.target, signal);
    return deps.connect(current.state.config).downloadRaw(await current.root.directDownload(current.target, { expiresIn: 60 }), signal);
  }
  const rememberRecent = (current: Awaited<ReturnType<typeof authorized>>, kind: RecentKind) =>
    recent
      .touch({
        user_id: current.state.self.user.id,
        base_id: current.inspection.binding!.id,
        path: current.relative,
        name: current.relative.split("/").at(-1)!,
        directory: current.node.directory,
        kind,
      })
      .catch(() => {});
  const forgetMarks = async (current: { state: { self: { user: { id: string } } }; inspection: Inspection }, relative: string) => {
    const binding = current.inspection.binding;
    if (!binding) return;
    await Promise.all([
      recent.forget(current.state.self.user.id, binding.id, relative),
      favorites.remove(current.state.self.user.id, binding.id, relative),
    ]).catch(() => {});
  };
  /** Say why a file does not fit before anything is reserved or sent. */
  async function checkFileSize(current: { root: FilesRoot; info: RootInfo }, size: number) {
    if (size > current.info.available) throw new FilesError("insufficient_space", 409);
    if (current.root.s3 && size > (await s3FileLimit())) throw new FilesError("file_too_large", 409);
  }
  const UPLOAD_LEASE_SECONDS = 300;
  const UPLOAD_RECOVERY_MS = 7 * 24 * 60 * 60 * 1000;
  function uploadResult(
    current: Awaited<ReturnType<typeof writableParent>>,
    row: Awaited<ReturnType<typeof uploads.get>> & object,
    node: Node,
  ): FileEntry {
    // Private uploads never rename on conflict: a receipt must describe exactly the authorized target.
    if (node.root !== row.root || node.directory || node.size !== row.size || node.path !== joinPath(current.target, current.name))
      throw new FilesError("upload_changed", 409);
    relativePath(node.path, false);
    return fileEntry(current.inspection.summary, [...row.path.split("/").slice(0, -1), node.path.split("/").at(-1)!].join("/"), node);
  }
  function checkUploadSession(
    current: Awaited<ReturnType<typeof writableParent>>,
    row: Awaited<ReturnType<typeof uploads.get>> & object,
    session: Awaited<ReturnType<FilesRoot["session"]>>,
  ) {
    if (
      session.id !== uploadSessionId(row) ||
      session.root !== row.root ||
      session.path !== joinPath(current.target, current.name) ||
      session.size !== row.size ||
      !sameUploadOptions(session.options, row.write_options) ||
      !sameUploadExecution(session.execution ?? null, row.execution)
    )
      throw new FilesError("upload_changed", 409);
    if (session.state === "committed" && !session.result) throw new FilesError("upload_changed", 409);
    if (session.result) uploadResult(current, row, session.result);
  }
  /** A commit whose response was lost is recognised from Filegate's session record; repeats are idempotent. */
  async function commitSession(
    current: Awaited<ReturnType<typeof writableParent>>,
    row: Awaited<ReturnType<typeof uploads.get>> & object,
    signal?: AbortSignal,
  ): Promise<FileEntry> {
    const { root } = current;
    if (row.state === "committed" && row.result) {
      const result = uploadResult(current, row, row.result);
      await enqueueFilePreview(current.inspection.summary, result.path, row.result);
      return result;
    }
    if (row.state === "aborted" || row.state === "expired") throw new FilesError("upload_closed", 409);
    const sessionId = uploadSessionId(row);
    if (!sessionId) throw new FilesError("receipt_unknown", 409);
    const session = await privateReceipt(root, row, sessionId);
    checkUploadSession(current, row, session);
    if (session.state === "committed" && session.result) {
      const result = uploadResult(current, row, session.result);
      await uploads.finish(row.id, "committed", session.result);
      await enqueueFilePreview(current.inspection.summary, result.path, session.result);
      return result;
    }
    if (session.state === "aborted" || session.state === "expired") {
      await uploads.finish(row.id, session.state, null);
      throw new FilesError("upload_closed", 409);
    }
    if (session.state !== "open") throw new FilesError("upload_changed", 409);
    if (row.expected_revision) {
      const node = await root.stat(joinPath(current.target, current.name));
      if (markdownRevision(node) !== row.expected_revision) throw new FilesError("write_conflict", 409);
    }
    if (session.received !== session.size) throw new FilesError("upload_incomplete");
    if (root.s3 && row.size > (await s3FileLimit())) throw new FilesError("file_too_large", 409);
    signal?.throwIfAborted();
    await uploads.bindEventScope(row.id, await uploadEventScope(current.inspection.summary, current.node, current.relative));
    // An administrator replaces the file of somebody else, so its content always stays as a version.
    const replaced =
      row.administrative && row.write_options?.precondition?.ifMatch && current.info.versioning.enabled
        ? joinPath(current.target, current.name)
        : undefined;
    const node = await uploadAction(row.id, () => root.commitSession(sessionId, replaced));
    const result = uploadResult(current, row, node);
    await uploads.finish(row.id, "committed", node);
    await enqueueFilePreview(current.inspection.summary, result.path, node);
    return result;
  }
  /**
   * The storage of a local account, a local group or a machine account as the administration writes into it: the role
   * instead of a permission on the storage, checked again by every request. FreeIPA storage belongs to Linux identities
   * and is refused. The result works like a person's own storage, so the same functions open and publish an upload.
   */
  async function administeredBase(actor: RequestActor, baseId: string, signal?: AbortSignal) {
    const self = await requireAdmin(actor);
    const [area, kind, identityId] = baseId.split(":");
    if (area === "freeipa") throw new FilesError("admin_upload_linux", 400);
    if (area !== "cloud" || (kind !== "users" && kind !== "groups") || !z.uuid().safeParse(identityId).success)
      throw new FilesError("not_found", 404);
    const config = await deps.readConfiguration();
    const binding = await deps.bindings.current("cloud", kind, identityId!);
    if (!binding) throw new FilesError("not_found", 404);
    const owner = await machineOwner(binding.id);
    // Machine storage needs no Linux accounts, as for the machine accounts themselves.
    const issue = issueFor(config, "cloud", owner ? { ...self.availability, localLinuxEnabled: true } : self.availability, binding.root);
    if (issue) throw new FilesError(issue, 403);
    if (
      (binding.root !== S3_ROOT && binding.root !== config.cloud.root) ||
      binding.path !== joinPath(config.cloud.prefix, kind === "users" ? config.cloud.homes : config.cloud.groups, binding.identity_name) ||
      (owner && binding.root !== S3_ROOT && (await machineStorage.server(binding.id)) !== config.url)
    )
      throw new FilesError("configuration_changed", 409);
    const item: Candidate = { ...binding, name: binding.identity_name, ...(owner ? { owner } : {}) };
    const service = deps.connect(config, signal).root(item.root);
    const info = await service.info();
    const inspection = await inspect(service, item, info, config.url, actor, false, undefined, true);
    if (inspection.summary.status !== "existing") throw new FilesError(inspection.summary.reason ?? "forbidden", 403);
    const state = { actor, self, config, unix: null, candidates: [item], personalGroupIds: new Set<string>(), machine: null };
    return { state, item, info, inspection, service, root: service };
  }
  /**
   * Sessions are bound to the user that opened them; commit re-checks the target before Filegate publishes. An upload of
   * the administration (`administrative`) continues only through the administration, and one of a person never does.
   */
  async function uploadRow(actor: RequestActor, baseId: string, id: string, administrative = false) {
    const base = administrative ? await administeredBase(actor, baseId) : undefined;
    const state = base?.state ?? (await context(actor));
    let row = await uploads.get(id, state.self.user.id);
    if (!row || row.share_id || row.administrative !== administrative) throw new FilesError("not_found", 404);
    const current = await writableParent(actor, baseId, row.path, base);
    if (current.inspection.binding?.id !== row.base_id || current.root.name !== row.root) throw new FilesError("not_found", 404);
    if (row.server_url !== storageServer(current.state.config, row.root)) throw new FilesError("configuration_changed", 409);
    if (!sameUploadExecution(row.execution, executionFor(current))) throw new FilesError("upload_changed", 409);
    await checkUploadTarget(current);
    await uploads.history(row.id);
    if (row.state === "open" && !uploadSessionId(row)) row = await ensureUploadSession(current, row);
    return { row, current };
  }
  async function privateReceipt(root: FilesRoot, row: Upload, sessionId: string) {
    try {
      return await root.session(sessionId);
    } catch (error) {
      if (!(error instanceof FilegateError && error.status === 404)) throw error;
      await uploads.unresolved(row.id);
      throw new FilesError("receipt_unknown", 409);
    }
  }
  async function ensureUploadSession(current: Awaited<ReturnType<typeof writableParent>>, row: Upload): Promise<Upload> {
    if (!uploadSessionId(row)) {
      // Filegate retains creation keys for seven days. Never recreate an ambiguous old transfer after GC.
      if (Date.now() - row.created_at.getTime() >= UPLOAD_RECOVERY_MS || !row.write_options) throw new FilesError("receipt_unknown", 409);
      const created = await uploadAction(row.id, () =>
        current.root.createSession(joinPath(current.target, current.name), row.size, {
          ...row.write_options,
          idempotencyKey: row.id,
          expiresIn: UPLOAD_LEASE_SECONDS,
          allowAbort: true,
        }),
      );
      checkUploadSession(current, { ...row, filegate_session_id: created.session.id }, created.session);
      await uploads.attachSession(row.id, created.session);
      if (created.session.state !== "open") await uploads.finish(row.id, created.session.state, created.session.result ?? null);
      row = { ...row, filegate_session_id: created.session.id, state: created.session.state, result: created.session.result ?? null };
    }
    return row;
  }
  async function openUpload(current: Awaited<ReturnType<typeof writableParent>>, row: Upload): Promise<UploadSession> {
    await uploads.history(row.id);
    if (row.state !== "open")
      return {
        id: row.id,
        path: row.path,
        size: row.size,
        chunkSize: 0,
        state: row.state,
        expires: row.expires_at?.toISOString() ?? row.created_at.toISOString(),
      };
    row = await ensureUploadSession(current, row);
    const sessionId = uploadSessionId(row);
    if (!sessionId) throw new FilesError("receipt_unknown", 409);
    // A known missing receipt remains unknown; it is never a reason to create a new session.
    const session = await privateReceipt(current.root, row, sessionId);
    checkUploadSession(current, row, session);
    if (session.state !== "open") {
      if (session.state === "committed" && !session.result) throw new FilesError("upload_changed", 409);
      await uploads.finish(row.id, session.state, session.result ?? null);
      return { id: row.id, path: row.path, size: row.size, chunkSize: session.chunkSize, state: session.state, expires: session.expires };
    }
    const lease = await current.root.sessionLease(sessionId, { expiresIn: UPLOAD_LEASE_SECONDS, allowAbort: true });
    return {
      id: row.id,
      path: row.path,
      size: row.size,
      chunkSize: session.chunkSize,
      state: "open",
      url: lease.url,
      expires: lease.expires,
    };
  }
  async function checkUploadTarget(current: Awaited<ReturnType<typeof writableParent>>) {
    // A file may have appeared or changed ownership since the session was opened.
    const target = joinPath(current.target, current.name);
    const existing = await current.root.stat(target).catch((error: unknown) => {
      if (error instanceof FilegateError && error.status === 404) return null;
      throw error;
    });
    if (existing?.directory) throw new FilesError("not_file", 409);
    if (existing && current.inspection.candidate.area === "freeipa") await checkUnix(current.root, target, current.state.unix, 2);
  }
  type UploadRequest = {
    path: string;
    size: number;
    onConflict: "error" | "overwrite";
    idempotencyKey: string;
    expectedRevision?: string;
  };
  function checkUploadRequest(input: UploadRequest) {
    if (!Number.isSafeInteger(input.size) || input.size < 0) throw new FilesError("invalid_size");
    if (!z.string().uuid().safeParse(input.idempotencyKey).success) throw new FilesError("upload_changed", 409);
  }
  /** Reserves an upload in an authorized storage and opens its session, or continues the one with this key. */
  async function reserveUpload(
    call: UserFilesCall,
    input: UploadRequest,
    current: Awaited<ReturnType<typeof writableParent>>,
    administrative: boolean,
  ): Promise<UploadSession> {
    const target = joinPath(current.target, current.name);
    // Compare external changes before the open upload journal suppresses contact observation.
    await observeContact(current, target);
    const previous = await uploads.get(input.idempotencyKey, current.state.self.user.id);
    if (previous) {
      // A managed absent target is always create-only. Both conflict choices have the same effective intent.
      const onConflict = previous.write_options?.precondition?.ifNoneMatch ? "error" : input.onConflict;
      if (
        previous.expected_revision !== (input.expectedRevision ?? null) ||
        previous.share_id ||
        previous.administrative !== administrative ||
        previous.base_id !== current.inspection.binding!.id ||
        previous.root !== current.root.name ||
        previous.server_url !== storageServer(current.state.config, previous.root) ||
        previous.path !== current.relative ||
        previous.size !== input.size ||
        previous.write_options?.onConflict !== onConflict ||
        !sameUploadExecution(previous.execution, executionFor(current))
      )
        throw new FilesError("upload_changed", 409);
      await checkUploadTarget(current);
      return openUpload(current, previous);
    }
    // Filegate only detects name conflicts at commit; checking now avoids transferring bytes that cannot be published.
    let existing: Node | null = null;
    try {
      existing = await current.root.stat(target);
    } catch (error) {
      if (!(error instanceof FilegateError && error.status === 404)) throw error;
    }
    if (input.expectedRevision && (!existing || markdownRevision(existing) !== input.expectedRevision))
      throw new FilesError("write_conflict", 409);
    if (existing && input.onConflict === "error") throw new FilesError("path_conflict", 409);
    if (existing?.directory) throw new FilesError("not_file", 409);
    if (existing && current.inspection.candidate.area === "freeipa") await checkUnix(current.root, target, current.state.unix, 2);
    await checkFileSize(current, input.size);
    if (current.info.managed && existing && !existing.revision) throw new FilesError("upload_changed", 409);
    const writeOptions = {
      onConflict: current.info.managed && !existing ? ("error" as const) : input.onConflict,
      // Replacing keeps the file's owner and mode; only new files take the uploader's ownership.
      ownership: existing ? undefined : ownershipFor(current, false),
      precondition: current.info.managed ? (existing ? { ifMatch: existing.revision! } : { ifNoneMatch: true as const }) : undefined,
    };
    const row = await uploads.reservePrivate(
      {
        id: input.idempotencyKey,
        base_id: current.inspection.binding!.id,
        user_id: current.state.self.user.id,
        root: current.inspection.candidate.root,
        server_url: storageServer(current.state.config, current.inspection.candidate.root),
        path: current.relative,
        size: input.size,
        write_options: writeOptions,
        expected_revision: input.expectedRevision ?? null,
        administrative,
        execution: executionFor(current),
      },
      {
        call,
        target,
        previous: existing,
        eventScope: await uploadEventScope(current.inspection.summary, current.node, current.relative),
      },
    );
    return openUpload(current, row);
  }
  async function commitUploadRow(
    call: UserFilesCall,
    input: { baseId: string; id: string },
    administrative: boolean,
  ): Promise<EntryResult> {
    const actor = call.actor;
    const { current } = await uploadRow(actor, input.baseId, input.id, administrative);
    return publish(current.root.name, async () => {
      const fresh = await uploadRow(actor, input.baseId, input.id, administrative);
      return { base: fresh.current.inspection.summary, entry: await commitSession(fresh.current, fresh.row) };
    });
  }
  async function abortUploadRow(call: UserFilesCall, input: { baseId: string; id: string }, administrative: boolean): Promise<void> {
    const actor = call.actor;
    const { row, current } = await uploadRow(actor, input.baseId, input.id, administrative);
    if (row.state !== "open") return;
    const sessionId = uploadSessionId(row);
    if (!sessionId) throw new FilesError("receipt_unknown", 409);
    const before = await privateReceipt(current.root, row, sessionId);
    checkUploadSession(current, row, before);
    if (before.state !== "open") {
      if (before.state === "committed" && !before.result) throw new FilesError("upload_changed", 409);
      await uploads.finish(row.id, before.state, before.result ?? null);
      if (before.state === "committed") throw new FilesError("upload_closed", 409);
      return;
    }
    try {
      await uploadAction(row.id, () => current.root.abortSession(sessionId));
    } catch (error) {
      // An abort may race a commit. Only a retained terminal receipt proves the outcome.
      const receipt = await privateReceipt(current.root, row, sessionId);
      checkUploadSession(current, row, receipt);
      if (receipt.state === "committed" && receipt.result) {
        await uploads.finish(row.id, "committed", receipt.result);
        throw new FilesError("upload_closed", 409);
      }
      if (receipt.state !== "aborted" && receipt.state !== "expired") throw error;
      await uploads.finish(row.id, receipt.state, null);
      return;
    }
    await uploads.finish(row.id, "aborted", null);
  }
  async function createFolders(
    call: UserFilesCall,
    input: { paths: string[]; dryRun: boolean },
    authorize: () => ReturnType<typeof authorizedBase>,
  ): Promise<FolderBatchResult> {
    const batchId = Bun.randomUUIDv7();
    const actor = call.actor;
    if (!input.paths.length || input.paths.length > BATCH_LIMIT) throw new FilesError("invalid_selection");
    const paths = [
      ...new Set(
        input.paths.map((path) => {
          const value = userPath(path);
          if (!value || value.length > 4096 || value.split("/").some((segment) => new TextEncoder().encode(segment).length > 255))
            throw new FilesError("invalid_path");
          return value;
        }),
      ),
    ].sort((a, b) => a.split("/").length - b.split("/").length);
    const resolvedBase = await authorize();
    const base = resolvedBase.inspection.summary;
    const errorCode = (error: unknown) =>
      error instanceof FilesError ? error.code : error instanceof FilegateError ? filegateErrorCode(error) : "operation_unresolved";
    const results: FolderResult[] = [];
    let failed = false;
    for (const path of paths) {
      const parent = results.find((result) => result.path === path.split("/").slice(0, -1).join("/"));
      if (input.dryRun && parent && ["planned", "failed", "skipped"].includes(parent.state)) {
        results.push({ path, state: parent.state === "planned" ? "planned" : "skipped" });
        continue;
      }
      if (!input.dryRun && failed) {
        results.push({ path, state: "skipped" });
        continue;
      }
      try {
        const existing = await authorizedPath(resolvedBase, path).catch((error: unknown) => {
          if (errorCode(error) === "not_found") return null;
          throw error;
        });
        if (existing) {
          if (!existing.node.directory) throw new FilesError("path_conflict", 409);
          results.push({ path, state: "existing", entry: fileEntry(base, path, existing.node) });
          continue;
        }
        const current = await writableParent(actor, base.id, path, resolvedBase, "create_forbidden");
        if (input.dryRun) {
          results.push({ path, state: "planned" });
          continue;
        }
        try {
          const node = await createFolder(call, current, batchId);
          results.push({ path, state: "created", entry: fileEntry(base, path, node) });
        } catch (error) {
          if (errorCode(error) !== "path_conflict") throw error;
          const concurrent = await authorizedPath(resolvedBase, path);
          if (!concurrent.node.directory) throw error;
          results.push({ path, state: "existing", entry: fileEntry(base, path, concurrent.node) });
        }
      } catch (error) {
        results.push({ path, state: "failed", error: errorCode(error) });
        failed = true;
      }
    }
    return { base, results };
  }
  /** The stored bytes of one part of a file, read back from the storage that holds them. */
  async function storedRange(
    current: Awaited<ReturnType<typeof administeredBase>>,
    target: string,
    range: { start: number; endExclusive: number },
    signal: AbortSignal,
  ): Promise<{ body: ReadableStream<Uint8Array> | null; skip: number }> {
    if (current.root.s3) return { body: (await current.root.contentRange(target, range, signal)).body, skip: 0 };
    const lease = await current.root.directDownload(target, { expiresIn: 60 });
    const response = await deps.transfer(deps.connect(current.state.config).leaseTransportUrl(lease.url), {
      headers: { range: `bytes=${range.start}-${range.endExclusive - 1}` },
      redirect: "error",
      signal,
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new FilesError("unavailable", 503);
    }
    // A server that ignores the range sends the file from its start.
    return { body: response.body, skip: response.status === 206 ? 0 : range.start };
  }
  async function storedChecksum(
    current: Awaited<ReturnType<typeof administeredBase>>,
    input: { path: string; offset: number; length: number },
    signal: AbortSignal,
  ): Promise<StoredChecksum> {
    const path = userPath(input.path);
    if (!path) throw new FilesError("invalid_path");
    const target = joinPath(current.item.path, path);
    const node = await current.root.stat(target).catch((error: unknown) => {
      if (error instanceof FilegateError && error.status === 404) return null;
      throw error;
    });
    if (!node) return { path: input.path, kind: "missing" };
    if (node.directory) return { path: input.path, kind: "directory" };
    const revision = markdownRevision(node);
    const start = Math.min(input.offset, node.size);
    const endExclusive = Math.min(node.size, start + input.length);
    const hash = new Bun.CryptoHasher("sha256");
    let left = endExclusive - start;
    if (left > 0) {
      const { body, skip } = await storedRange(current, target, { start, endExclusive }, signal);
      let ignore = skip;
      if (body)
        for await (const chunk of body) {
          const bytes = chunk.subarray(Math.min(ignore, chunk.length));
          ignore -= chunk.length - bytes.length;
          const part = bytes.subarray(0, Math.min(left, bytes.length));
          hash.update(part);
          left -= part.length;
          if (left === 0) break;
        }
      if (left > 0) throw new FilesError("unavailable", 503);
      // The bytes above belong to this revision only if it is still the current one.
      if (markdownRevision(await current.root.stat(target)) !== revision) throw new FilesError("source_changed", 409);
    }
    return { path: input.path, kind: "file", size: node.size, revision, length: endExclusive - start, sha256: hash.digest("hex") };
  }
  /** A lease is a credential that works without the role, so an upload of the administration never hands one out. */
  const withoutLease = ({ url: _url, ...session }: UploadSession): UploadSession => session;
  const segmentStatus = (session: Awaited<ReturnType<FilesRoot["session"]>>) => ({
    state: session.state,
    size: session.size,
    chunkSize: session.chunkSize,
    received: session.received,
    expires: session.expires,
  });
  async function requireAdmin(actor: RequestActor) {
    // The public inventory contract performs the canonical admin check.
    await deps.identities.inventory(actor, { kind: "groups", provider: "local" });
    return deps.identities.self(actor);
  }
  async function maintainActivity(input: { now?: Date; signal?: AbortSignal; heartbeat?: () => Promise<void> }) {
    const config = await deps.readConfiguration().then(
      (value) => (value.unreadable ? null : value),
      (error: unknown) => {
        maintenanceLog.error("History maintenance could not read the configuration", { error });
        return null;
      },
    );
    // Without a readable configuration recovery still ends dead entries, but nothing is purged.
    const activityChecked = await recoverActivity({
      now: input.now,
      connect: deps.connect,
      config,
      signal: input.signal,
      heartbeat: input.heartbeat,
    }).then(
      (result) => result.checked,
      (error: unknown) => {
        maintenanceLog.error("History recovery failed", { error });
        return 0;
      },
    );
    const activityPurged = config
      ? await purgeActivity({ now: input.now, retentionDays: config.activityRetentionDays }).then(
          (result) => result.purged,
          (error: unknown) => {
            maintenanceLog.error("History retention failed", { error });
            return 0;
          },
        )
      : 0;
    await observations.maintain(input).catch((error: unknown) => {
      input.signal?.throwIfAborted();
      maintenanceLog.error("History observation maintenance failed", { error });
    });
    const shareAccess = config
      ? await maintainShareAccess({ now: input.now, retentionDays: config.activityRetentionDays }).catch((error: unknown) => {
          maintenanceLog.error("Public link access retention failed", { error });
          return { rolledUp: 0, purged: 0 };
        })
      : { rolledUp: 0, purged: 0 };
    return { activityChecked, activityPurged, shareAccessRolledUp: shareAccess.rolledUp, shareAccessPurged: shareAccess.purged };
  }
  const activityExport = createActivityExportService({ requireAdmin, displayNames: deps.displayNames });
  /**
   * What a history read may see. With `page`, a listing that has just authorized that folder: its state and binding are
   * reused, and only that exact folder's proof is (local Cloud children have no per-item Unix checks).
   */
  async function historyRequestContext(
    actor: RequestActor,
    budget: ActivityReadBudget,
    page?: Awaited<ReturnType<typeof authorized>>,
  ): ReturnType<ActivityReaderDependencies["requestContext"]> {
    const state = page?.state ?? (await context(actor, budget));
    if (page && !state.candidates.includes(page.inspection.candidate)) throw new FilesError("not_found", 404);
    let admin = false;
    if (!page)
      try {
        // Same canonical check as requireAdmin, without repeating self().
        await budget.run(() => deps.identities.inventory(actor, { kind: "groups", provider: "local" }));
        admin = true;
      } catch (error) {
        if (!((error instanceof AccountIdentityError || error instanceof FilesError) && [403, 404].includes(error.status))) throw error;
      }
    const allowedBindingIds: string[] = [];
    for (const item of page ? [page.inspection.candidate] : state.candidates) {
      if (item.area !== "cloud") continue;
      if (issueFor(state.config, item.area, state.self.availability, item.root)) continue;
      const found = page ? (page.inspection.binding ? [page.inspection.binding] : []) : await budget.run(() => deps.bindings.find(item));
      for (const binding of found)
        if (found.length === 1 && binding.lifecycle === "active" && sameBinding(binding, item) && !allowedBindingIds.includes(binding.id))
          allowedBindingIds.push(binding.id);
    }
    const bases = new Map<string, ReturnType<typeof authorizedBase>>();
    return {
      userId: state.self.user.id,
      admin,
      config: state.config,
      allowedBindingIds,
      historyAvailable: admin || state.self.user.provider !== "ipa" || state.candidates.some((item) => item.area === "cloud"),
      readOnlyAuthorized: (baseId, path) => {
        budget.check();
        if (page && baseId === page.inspection.summary.id && path === page.relative) return Promise.resolve(page);
        let base = bases.get(baseId);
        if (!base) {
          base = authorizedBase(actor, baseId, state, true, budget);
          bases.set(baseId, base);
        }
        return budget.run(async () => authorizedPath(await base, path, undefined, budget));
      },
    };
  }
  /**
   * The listing facts of one page of a folder: one read of the history and the links, one of the authors' names. They
   * only add to a listing: a history that fails or takes too long leaves its entries without them.
   */
  async function listingFacts(current: Awaited<ReturnType<typeof authorized>>, items: FileEntry[], nodes: Node[], signal?: AbortSignal) {
    const binding = current.inspection.binding;
    if (!binding || !items.length) return;
    const byPath = new Map(nodes.map((node) => [node.path, node]));
    const reader = createListingFactsReader({
      requestContext: (actor, budget) => historyRequestContext(actor, budget, current),
      displayNames: deps.displayNames,
    });
    const late = AbortSignal.timeout(LISTING_FACTS_MS);
    const facts = await reader(
      { actor: current.state.actor, requestAbort: signal ? AbortSignal.any([signal, late]) : late },
      {
        binding,
        baseId: current.inspection.summary.id,
        folder: current.relative,
        items: items.map((item) => {
          const target = joinPath(binding.path, item.path);
          return {
            path: item.path,
            target,
            directory: item.directory,
            itemId: current.info.stableIds ? (byPath.get(target)?.id ?? null) : null,
          };
        }),
      },
    ).catch((error: unknown) => {
      signal?.throwIfAborted();
      listingLog.warn("The authors and links of a listing could not be read; it shows without them", {
        baseId: current.inspection.summary.id,
        error,
      });
      return null;
    });
    if (facts) for (const item of items) item.facts = facts.get(item.path);
  }
  const activityReader = createActivityReader({
    recordAdminRead: recordAdminHistoryRead,
    requestContext: (actor, budget) => historyRequestContext(actor, budget),
    requireAdmin: async (actor, budget) => {
      await currentUser(actor, budget);
      await budget.run(() => deps.identities.inventory(actor, { kind: "groups", provider: "local" }));
    },
    canReadShare: async (actor, creatorId, budget) => {
      const self = await currentUser(actor, budget);
      if (self.user.id === creatorId) return true;
      try {
        await budget.run(() => deps.identities.inventory(actor, { kind: "groups", provider: "local" }));
        return true;
      } catch (error) {
        if ((error instanceof AccountIdentityError || error instanceof FilesError) && [403, 404].includes(error.status)) return false;
        throw error;
      }
    },
    bindings: deps.bindings,
    connect: deps.connect,
    displayNames: deps.displayNames,
    shares,
  });
  const sharing = createSharingService<Awaited<ReturnType<typeof authorized>>>({
    authorized,
    readOnlyAuthorized: (actor, baseId, path) =>
      withActivityReadBudget(undefined, async (budget) => {
        const state = await context(actor, budget);
        return authorizedPath(await authorizedBase(actor, baseId, state, true, budget), path, undefined, budget);
      }),
    displayNames: deps.displayNames,
    writableParent,
    executionFor,
    requireAdmin,
    ownershipFor,
    validateUploadTarget: (current, path) => checkUploadTarget({ ...current, relative: path, name: path.split("/").at(-1)! }),
    actorUserId: async (actor) => (await context(actor)).self.user.id,
    shareAuthority: async (actor, current, path) => {
      if (current.inspection.candidate.storage) await checkStorage(actor, current.inspection.candidate.storage, path, "admin");
    },
    archiveTicket: async (actor, current, shareId, lease) => {
      const binding = current.inspection.candidate.storage;
      if (!binding) return lease.url;
      const share = await shares.get(shareId);
      if (!share) throw new FilesError("not_found", 404);
      const ticket = await transferTicket(
        actor,
        binding,
        share.items[0] ?? current.relative,
        {
          kind: "archive",
          url: deps.connect(current.state.config).leaseTransportUrl(lease.url),
          manifest: lease.manifest,
          paths: share.items,
        },
        lease.expires,
        shareId,
      );
      return `${await deps.publicOrigin()}${ticket}`;
    },
    guardShare: (current, actor, shareId) => ({
      ...current,
      root: guardedRoot(
        current.root,
        actor,
        current.inspection.candidate,
        current.state.config,
        shareId,
        false,
        current.inspection.binding ?? undefined,
      ),
    }),
    creatorActor: async (id, kind) => {
      const account = kind === "service_account" ? await serviceAccounts.get({ id }) : null;
      if (account) {
        const actor: RequestActor = { kind: "service_account", serviceAccount: account, delegatedUser: null, scopes: ["admin"] };
        await currentMachine(actor);
        return actor;
      }
      if (kind === "service_account") throw new FilesError("not_found", 404);
      const user = await deps.userById(id);
      if (!user) throw new FilesError("not_found", 404);
      const actor: RequestActor = { kind: "user", user };
      await deps.identities.self(actor);
      return actor;
    },
    bindings: deps.bindings,
    readConfiguration: deps.readConfiguration,
    connect: deps.connect,
    publicOrigin: deps.publicOrigin,
  });
  const trashDeleters = async (userIds: string[]) =>
    new Map(
      (await deps.displayNames(userIds.map((userId) => ({ principal: { type: "user" as const, userId } })))).flatMap((row) =>
        row.principal.type === "user" && row.displayName ? [[row.principal.userId, row.displayName] as const] : [],
      ),
    );
  const trashLifecycle = createTrashLifecycle(
    async (actor, baseId, path, access) => {
      const current =
        access === "move"
          ? await movable(actor, baseId, path)
          : access === "write-parent"
            ? await writableParent(actor, baseId, path)
            : path === ""
              ? await (async () => {
                  const base = await authorizedBase(actor, baseId);
                  if (!base.item.storage) return authorizedPath(base, path);
                  const node = await base.service.stat(base.item.path);
                  return { ...base, target: base.item.path, relative: "", node };
                })()
              : await authorized(actor, baseId, path);
      const { candidate, binding } = current.inspection;
      const trashRoot = candidate.storage
        ? guardedRoot(current.root, actor, candidate, current.state.config, undefined, true)
        : current.root;
      return {
        root: trashRoot,
        rootName: candidate.root,
        serverUrl: storageServer(current.state.config, candidate.root),
        basePath: candidate.path,
        bindingId: binding!.id,
        userId: current.state.self.user.id,
        unix: current.state.unix ?? null,
        base: current.inspection.summary,
        relative: current.relative,
        node: current.node,
        check: async (target, rights) => {
          if (candidate.storage) {
            const relative = target === candidate.path ? "" : target.slice(candidate.path.length + 1);
            if (!(rights & 2) && (relative === "" || relative === "trash")) {
              const fresh = await context(actor);
              if (!fresh.candidates.some((item) => item.storage?.id === candidate.storage!.id)) throw new FilesError("forbidden", 403);
            } else {
              const parentMetadata =
                target === candidate.path ||
                target === joinPath(candidate.path, "trash") ||
                target === current.target ||
                target === current.target.split("/").slice(0, -1).join("/");
              const selected = rights & 2 && parentMetadata ? current.relative : await storageTrashPath(candidate.storage.id, relative);
              await checkStorage(actor, candidate.storage, selected, rights & 2 ? "write" : "read");
            }
          }
          if (candidate.area === "freeipa") await checkUnix(current.root, target, current.state.unix, rights);
        },
        ensureTrash: async () => {
          const target = joinPath(candidate.path, "trash");
          const root = candidate.storage ? deps.connect(current.state.config).root(candidate.root) : current.root;
          if (candidate.storage) await checkStorage(actor, candidate.storage, current.relative, "write");
          try {
            const node = await root.stat(candidate.path);
            await root.mkdir(target, { ownership: ownershipFor({ ...current, node }, true) });
          } catch (error) {
            if (!(error instanceof FilegateError && error.status === 409)) throw error;
            if (!(await root.stat(target)).directory) throw new FilesError("not_directory", 409);
          }
          if (candidate.area === "freeipa") await checkUnix(current.root, target, current.state.unix, 3);
        },
        forget: (relative) => forgetMarks(current, relative),
      };
    },
    undefined,
    undefined,
    undefined,
    trashDeleters,
  );
  const activityActions = createActivityActions({
    entry: (call, input) => activityReader.activityEntry(call, input),
    chain: (call, input) => activityReader.movementChain(call, input),
    record: activityRecoveryRecord,
    binding: (id) => deps.bindings.byId(id),
    oldLocation: async (call, record, binding, path) => {
      const baseId = `${binding.area}:${binding.kind}:${binding.identity_id}`;
      const base = await authorizedBase(call.actor, baseId, undefined, true);
      if (
        base.inspection.binding?.id !== binding.id ||
        storageServer(base.state.config, record.root) !== record.server_url ||
        base.root.name !== record.root
      )
        throw new FilesError("binding_changed", 409);
      await authorizedPath(base, path, true);
    },
    writable: async (call, baseId, path) => {
      const base = await authorizedBase(call.actor, baseId, undefined, true);
      await writableParent(call.actor, baseId, path, base);
    },
    trashEntry: (call, input) => trashLifecycle.trashEntry(call, input),
    restoreTrash: (call, input) => trashLifecycle.restoreTrash(call, input),
    moveBack: async (call, record, endpoint, path) => {
      const initial = await authorizedBase(call.actor, endpoint.baseId, undefined, true);
      return publish(
        initial.root.name,
        async () => {
          call.requestAbort?.throwIfAborted();
          const base = await authorizedBase(call.actor, endpoint.baseId, undefined, true);
          if (
            base.inspection.binding?.id !== record.base_id ||
            storageServer(base.state.config, record.root) !== record.server_url ||
            base.root.name !== record.root
          )
            throw new FilesError("binding_changed", 409);
          const source = await authorizedPath(base, endpoint.path);
          if (!source.info.stableIds || !endpoint.itemId || source.node.id !== endpoint.itemId) throw new FilesError("source_changed", 409);
          await writableParent(call.actor, endpoint.baseId, endpoint.path, base);
          const destination = await writableParent(call.actor, endpoint.baseId, path, base);
          const target = joinPath(base.inspection.candidate.path, path);
          if (target === source.target)
            return { base: source.inspection.summary, entry: fileEntry(source.inspection.summary, source.relative, source.node) };
          if (target.startsWith(`${source.target}/`)) throw new FilesError("move_into_self", 409);
          call.requestAbort?.throwIfAborted();
          const action =
            source.target.split("/").slice(0, -1).join("/") === target.split("/").slice(0, -1).join("/") ? "item.rename" : "item.move";
          const node = await transferItem(call, source, destination, target, action, { move: true, onConflict: "error" });
          await forgetMarks(source, source.relative);
          return { base: source.inspection.summary, entry: fileEntry(source.inspection.summary, path, node) };
        },
        call.requestAbort ? AbortSignal.any([rootLockWait(), call.requestAbort]) : rootLockWait(),
      );
    },
    recheck: async (call, activityId) => {
      const config = await deps.readConfiguration();
      if (config.unreadable) throw new FilesError("configuration_unreadable", 503);
      await recoverActivity({ activityId, config, connect: deps.connect, signal: call.requestAbort });
    },
  });
  /** One bounded search lookup: resolve refs together, inspect each base once, and check current path access. */
  async function lookupEntries(
    call: UserFilesCall,
    ids: string[],
    signal?: AbortSignal,
    scope?: { state: Awaited<ReturnType<typeof context>>; inspections: Map<string, BindingInspection> },
  ) {
    const paths = await resolveEntryRefIds(ids);
    const baseIds = [
      ...new Set(
        ids.flatMap((id) => {
          const ref = parseStableEntryRefId(id) ?? paths.get(id);
          return ref ? [ref.baseId] : [];
        }),
      ),
    ];
    if (!baseIds.length) return [];
    const state = scope?.state ?? (await context(call.actor, undefined, baseIds));
    const inspections =
      scope?.inspections ??
      (await deps.bindings.inspectMany(
        state.candidates.filter((item) => baseIds.includes(`${item.area}:${item.kind}:${item.identity_id}`)),
      ));
    const s3Bases = new Set(state.candidates.filter((c) => c.root === S3_ROOT).map((c) => `${c.area}:${c.kind}:${c.identity_id}`));
    const s3 = await resolveS3Nodes(
      ids.flatMap((id) => {
        const stable = parseStableEntryRefId(id);
        return stable && s3Bases.has(stable.baseId) ? [stable.fileId] : [];
      }),
    );
    const bases = new Map<string, Awaited<ReturnType<typeof authorizedBase>> | null>();
    const located: { id: string; base: Awaited<ReturnType<typeof authorizedBase>>; path: string; fileId?: string }[] = [];
    for (const id of new Set(ids)) {
      signal?.throwIfAborted();
      const stable = parseStableEntryRefId(id);
      const ref = stable ?? paths.get(id);
      if (!ref) continue;
      try {
        if (!bases.has(ref.baseId)) {
          try {
            bases.set(
              ref.baseId,
              await authorizedBase(call.actor, ref.baseId, state, true, undefined, signal, inspections.get(ref.baseId)),
            );
          } catch (error) {
            if (!unreachable(error)) throw error;
            bases.set(ref.baseId, null);
          }
        }
        const base = bases.get(ref.baseId);
        if (!base) continue;
        let path = paths.get(id)?.path;
        if (stable) {
          let node: Node;
          try {
            if (base.item.root === S3_ROOT) {
              const stored = s3.get(stable.fileId);
              if (!stored) continue;
              node = stored;
            } else node = await base.service.resolve(stable.fileId);
          } catch (error) {
            if (error instanceof FilegateError && [400, 404, 409].includes(error.status)) continue;
            throw error;
          }
          if (node.root !== base.item.root || !node.path.startsWith(`${base.item.path}/`)) continue;
          path = node.path.slice(base.item.path.length + 1);
        }
        if (path === undefined || path.split("/")[0] === "trash") continue;
        try {
          userPath(path);
        } catch {
          continue;
        }
        located.push({ id, base, path, ...(stable ? { fileId: stable.fileId } : {}) });
      } catch (error) {
        if (!unreachable(error)) throw error;
      }
    }
    const readable = await readableStoragePaths(
      call.actor,
      located.flatMap(({ id, base, path }) => (base.item.storage ? [{ id, bindingId: base.item.storage.id, path }] : [])),
      Boolean(state.machine),
    );
    // Re-read after the path grants. A move since resolution must never apply a grant for the old path.
    const fresh = await resolveS3Nodes(located.flatMap((e) => (e.fileId && e.base.item.root === S3_ROOT ? [e.fileId] : [])));
    const output: { id: string; base: BaseSummary; entry: FileEntry }[] = [];
    for (const entry of located) {
      signal?.throwIfAborted();
      if (entry.base.item.storage && !readable.has(entry.id)) continue;
      try {
        // The batch above authorized this exact storage path. Unix bases retain their execution-scoped root.
        const base = entry.base.item.storage ? { ...entry.base, root: entry.base.service } : entry.base;
        if (entry.fileId && base.item.root === S3_ROOT) {
          const node = fresh.get(entry.fileId);
          if (!node || node.path !== joinPath(base.item.path, entry.path)) continue;
          const summary = base.inspection.summary;
          output.push({ id: entry.id, base: summary, entry: fileEntry(summary, entry.path, node) });
          continue;
        }
        const current = await authorizedPath(base, entry.path);
        if (entry.fileId && current.node.id !== entry.fileId) continue;
        const summary = current.inspection.summary;
        const projected = fileEntry(current.relative ? summary : { id: summary.id }, current.relative, current.node);
        output.push({ id: entry.id, base: summary, entry: { ...projected, name: current.relative ? projected.name : summary.name } });
      } catch (error) {
        if (!unreachable(error)) throw error;
      }
    }
    return output;
  }

  return {
    ...lifecycle,
    /** Private history-reader hook: authorize the current item before comparing any stored endpoint. */
    async observeActivityContact(call: ActivityReadCall, id: string, signal?: AbortSignal): Promise<void> {
      const requestAbort = signal && call.requestAbort ? AbortSignal.any([signal, call.requestAbort]) : (signal ?? call.requestAbort);
      await withActivityReadBudget(requestAbort, async (budget) => {
        const state = await context(call.actor, budget);
        if (state.config.unreadable) throw new FilesError("configuration_unreadable", 409);
        const stable = parseStableEntryRefId(id);
        const location = stable ?? (await budget.run(() => resolveEntryRefId(id)));
        if (!location) throw new FilesError("not_found", 404);
        const filter = stable ? { baseId: stable.baseId, itemId: stable.fileId } : location;
        if (!(await historyContact(call, filter, budget, state))) throw new FilesError("not_found", 404);
      });
    },
    exportActivity: activityExport.export,
    previewActivityExport: activityExport.preview,
    ...sharing,
    ...trashLifecycle,
    activityRecovery: activityActions.recovery,
    restoreActivity: activityActions.restore,
    moveActivityBack: activityActions.moveBack,
    recheckActivity: activityActions.recheck,
    ...activityReader,
    async activity(call: ActivityReadCall, rawInput: ActivityInput = {}): Promise<ActivityPage> {
      const input = parseActivityInput(rawInput);
      // Global history remains a read: only an explicitly scoped item is a contact.
      if (!input.baseId || (input.itemId === undefined && input.path === undefined)) return activityReader.activity(call, input);
      return withActivityReadBudget(call.requestAbort, async (budget) => {
        const state = await context(call.actor, budget);
        if (state.config.unreadable) throw new FilesError("configuration_unreadable", 409);
        try {
          await historyContact(call, input, budget, state);
        } catch (error) {
          // Contact authority controls observation, not the reader's independently
          // authorized own snapshots and visible ancestor movements at an old path.
          if (!deniedHistoryContact(error)) throw error;
        }
        return activityReader.activity({ ...call, requestAbort: budget.signal }, input);
      });
    },
    /** Authorize the ref's current item or missing path's parent before observation and candidate SQL. */
    async activityForEntry(
      call: ActivityReadCall,
      id: string,
      input: Omit<ActivityInput, "baseId" | "itemId" | "path"> = {},
    ): Promise<ActivityPage> {
      return withActivityReadBudget(call.requestAbort, async (budget) => {
        const state = await context(call.actor, budget);
        if (state.config.unreadable) throw new FilesError("configuration_unreadable", 409);
        let filter: Pick<ActivityInput, "baseId" | "itemId" | "path">;
        try {
          const stable = parseStableEntryRefId(id);
          const location = stable ?? (await budget.run(() => resolveEntryRefId(id)));
          if (!location) return emptyActivityPage();
          if (stable) filter = { baseId: stable.baseId, itemId: stable.fileId };
          else if ("path" in location) filter = { baseId: location.baseId, path: userPath(location.path) };
          else return emptyActivityPage();
          parseActivityInput({ ...input, ...filter });
          if (!(await historyContact(call, filter, budget, state))) return emptyActivityPage();
        } catch (error) {
          // Unknown and forbidden anchors keep the same terminal page, without candidate SQL.
          if (deniedHistoryContact(error)) return emptyActivityPage();
          throw error;
        }
        return activityReader.activity({ ...call, requestAbort: budget.signal }, { ...input, ...filter });
      });
    },
    async machineStorageById(call: UserFilesCall, baseId: string) {
      await requireAdmin(call.actor);
      const owner = await machineOwner(baseId);
      if (!owner) throw new FilesError("not_found", 404);
      return { id: baseId, owner };
    },
    async machineStorage(call: UserFilesCall, after?: string) {
      await requireAdmin(call.actor);
      return listMachineStorage(after);
    },
    async createMachineStorage(call: UserFilesCall, input: { ownerId: string; area: Area }) {
      await requireAdmin(call.actor);
      const owner = await serviceAccounts.get({ id: input.ownerId });
      if (!owner || owner.status !== "active" || (owner.kind !== "standalone" && owner.kind !== "agent"))
        throw new FilesError("forbidden", 403);
      if (input.area !== "cloud") throw new FilesError("identity_incomplete", 403);
      const config = await deps.readConfiguration();
      const issue = issueFor(config, "cloud", { localLinuxEnabled: true, freeipaEnabled: false });
      if (issue) throw new FilesError(issue, 403);
      const item = candidate(config, "cloud", "users", { id: owner.id, name: machineStorageName(owner.id), uid: null, gid: null });
      const retired = await deps.bindings.current("cloud", "users", owner.id);
      const supersedes = retired?.lifecycle === "retired" ? retired.id : undefined;
      if (supersedes) {
        const occupied = await deps
          .connect(config)
          .root(item.root)
          .stat(item.path)
          .catch((error: unknown) => {
            if (error instanceof FilegateError && error.status === 404) return null;
            throw error;
          });
        if (occupied) throw new FilesError("retired_in_place", 409);
      }
      const claimed = await deps.bindings.claim(item, undefined, supersedes);
      const binding = claimed.find((row) => sameBinding(row, item));
      if (!binding || claimed.some((row) => !sameBinding(row, item))) throw new FilesError("binding_conflict", 409);
      await sql`INSERT INTO filesv2.machine_storage(base_id,owner_id,owner_kind,owner_name,server_url) VALUES(${binding.id}::uuid,${owner.id}::uuid,${owner.kind},${owner.name},${config.url}) ON CONFLICT DO NOTHING`;
      if ((await machineStorage.owner(binding.id)) !== owner.id) throw new FilesError("binding_conflict", 409);
      if ((await machineStorage.server(binding.id)) !== config.url) throw new FilesError("configuration_changed", 409);
      await provisionCandidate(config, item, (await context(call.actor)).self.user.id, owner.name);
      await audit.record({
        actor: filesAuditActor(call.actor),
        action: "files.storage.create",
        outcome: "allowed",
        requestId: call.requestId,
        target: { type: "filesv2.storage", id: binding.id },
        metadata: { ...principalMetadata(call.actor), ownerId: owner.id, ownerKind: owner.kind },
      });
      return {
        id: binding.id,
        baseId: storageBaseId(binding),
        owner: { id: owner.id, name: owner.name, kind: owner.kind },
        area: "cloud" as const,
        state: "active",
        path: binding.path,
        backend: binding.root === S3_ROOT ? ("s3" as const) : ("filegate" as const),
        superseded: false,
      };
    },
    async storageGrants(call: UserFilesCall, baseId: string, after?: string, accounts?: StorageGrantAccounts) {
      await requireAdmin(call.actor);
      return storageGrants(baseId, after, undefined, "admin", accounts);
    },
    async grantStorage(
      call: UserFilesCall,
      baseId: string,
      input: { path: string; principal: Principal; permission: "read" | "write" | "admin" },
    ) {
      await requireAdmin(call.actor);
      const result = await grantStorage(call.actor, baseId, userPath(input.path), input.principal, input.permission);
      await audit.record({
        actor: filesAuditActor(call.actor),
        action: "files.storage.grant",
        outcome: "allowed",
        requestId: call.requestId,
        target: { type: "filesv2.storage", id: baseId },
        metadata: { ...principalMetadata(call.actor), accessId: result.id, permission: input.permission },
      });
      return result;
    },
    async revokeStorage(call: UserFilesCall, baseId: string, accessId: string) {
      await requireAdmin(call.actor);
      await revokeStorage(call.actor, baseId, accessId);
      await audit.record({
        actor: filesAuditActor(call.actor),
        action: "files.storage.revoke",
        outcome: "allowed",
        requestId: call.requestId,
        target: { type: "filesv2.storage", id: baseId },
        metadata: { ...principalMetadata(call.actor), accessId },
      });
      return { deleted: true };
    },
    async transfer(token: string, request: Request): Promise<Response> {
      if (token === S3_ARCHIVE_TICKET) {
        return s3ArchiveTransfer(request, deps.userById, async (actor, claims) => {
          const base = await authorizedBase(actor, claims.baseId, undefined, true, undefined, request.signal);
          const { binding, candidate } = base.inspection;
          if (
            candidate.storage ||
            binding?.id !== claims.bindingId ||
            binding.root !== S3_ROOT ||
            binding.path !== claims.basePath ||
            binding.lifecycle !== "active"
          )
            throw new FilesError("forbidden", 403);
          if (claims.shareId)
            await sharing.authorizeTransfer(
              claims.shareId,
              actor,
              claims.items.map((item) => item.path),
            );
        });
      }
      const { ticket, actor, payload } = await readTransferTicket(token);
      const binding = await deps.bindings.byId(ticket.base_id);
      if (!binding || !(await machineStorage.owner(binding.id))) throw new FilesError("forbidden", 403);
      await checkStorage(actor, binding, ticket.path, ticket.permission, request.headers.get("x-request-id")?.slice(0, 64));
      const current =
        payload.kind === "upload"
          ? await writableParent(actor, storageBaseId(binding), ticket.path)
          : await authorized(actor, storageBaseId(binding), ticket.path);
      if (ticket.share_id) await sharing.authorizeTransfer(ticket.share_id, actor, ticket.path);
      for (const path of payload.paths ?? []) {
        await authorized(actor, storageBaseId(binding), path);
        if (ticket.share_id) await sharing.authorizeTransfer(ticket.share_id, actor, path);
      }
      const config = await deps.readConfiguration();
      if (new URL(payload.url).origin !== new URL(config.url).origin) throw new FilesError("configuration_changed", 409);
      const url = new URL(payload.url);
      const input = new URL(request.url);
      const allowedMethods = payload.kind === "upload" ? ["GET", "PUT", "DELETE"] : payload.kind === "archive" ? ["POST"] : ["GET", "HEAD"];
      if (!allowedMethods.includes(request.method)) throw new FilesError("forbidden", 403);
      if (payload.kind === "upload") {
        for (const [key, value] of input.searchParams) {
          if (!["segments", "after", "limit", "segment"].includes(key) || !/^-?\d+$/.test(value)) throw new FilesError("invalid_path", 400);
          url.searchParams.set(key, value);
        }
      }
      const headers = new Headers();
      for (const key of ["range", "if-range", "content-type", "content-length"]) {
        const value = request.headers.get(key);
        if (value) headers.set(key, value);
      }
      let body: BodyInit | null = request.method === "PUT" ? request.body : null;
      if (payload.kind === "archive") {
        body = new URLSearchParams({ manifest: payload.manifest! });
        headers.delete("content-length");
        headers.set("content-type", "application/x-www-form-urlencoded");
      }
      void current;
      const response = await deps.transfer(url, { method: request.method, headers, body, signal: request.signal, redirect: "error" });
      const safeHeaders = new Headers();
      for (const key of [
        "content-type",
        "content-length",
        "content-range",
        "content-disposition",
        "etag",
        "retry-after",
        "accept-ranges",
      ]) {
        const value = response.headers.get(key);
        if (value) safeHeaders.set(key, value);
      }
      safeHeaders.set("cache-control", "no-store");
      safeHeaders.set("referrer-policy", "no-referrer");
      return new Response(response.body, { status: response.status, headers: safeHeaders });
    },
    provisionUserHome: homes.ensure,
    reconcileUserHomes: homes.reconcile,
    async adminHomeProvisioning(call: UserFilesCall, input: z.infer<typeof HomeProvisioningQuerySchema>) {
      await requireAdmin(call.actor);
      return HomeProvisioningResultSchema.parse(await homeProvisioning.page(HomeProvisioningQuerySchema.parse(input)));
    },
    async maintain(input: Parameters<typeof lifecycle.maintain>[0] & { now?: Date } = {}): Promise<MaintenanceResult> {
      // The history goes first and alone: its failure never stops directory work, and theirs never stops it.
      const activity = await maintainActivity(input);
      await sharing.reconcileInboxUploads(input);
      input.signal?.throwIfAborted();
      return { ...(await lifecycle.maintain(input)), ...activity };
    },
    async bases(call: UserFilesCall): Promise<BasesResult> {
      const actor = call.actor;
      const state = await context(actor);
      const output: BasesResult = {
        items: [],
        issues: [],
        editor: state.config.collabora.url ? { documentFormat: state.config.collabora.documentFormat } : null,
      };
      for (const area of ["cloud", "freeipa"] as const) {
        // Disabled areas stay silent unless unreadable configuration is hiding their stored state.
        if (!state.config[area].enabled && !state.config.unreadable) continue;
        // Homes and groups follow their own providers; an area without candidates stays silent.
        const items = state.candidates.filter(
          (item) => item.area === area && !(item.kind === "groups" && state.personalGroupIds.has(item.identity_id)),
        );
        if (!items.length) continue;
        const issues = new Set<string>();
        // Bases of one area may live in its Filegate root or in S3; each root is asked once. The first failure in a root
        // hides that root's remaining bases without asking it again, so a hanging root costs one timeout, not one per
        // base; the bases in other roots stay listed.
        const roots = new Map<string, Promise<{ root: FilesRoot; info: RootInfo }>>();
        const failed = new Set<string>();
        const rootOf = (name: string) => {
          let found = roots.get(name);
          if (!found) {
            const root = deps.connect(state.config).root(name);
            found = root.info().then((info) => ({ root, info }));
            roots.set(name, found);
          }
          return found;
        };
        let unavailable = false;
        for (const item of items) {
          const issue = issueFor(state.config, area, state.self.availability, item.root);
          if (issue && !(issue === "local_linux_disabled" && item.storage)) {
            if (!issues.has(issue)) output.issues.push({ area, code: issue });
            issues.add(issue);
            continue;
          }
          // A new S3 base also depends on the legacy absence check; its failure must not hide bound S3 bases.
          const failureKey = item.otherRoot ? `${item.root}:${item.otherRoot}` : item.root;
          if (failed.has(failureKey) || failed.has(item.root)) continue;
          try {
            const { root, info } = await rootOf(item.root);
            let entry = await inspect(root, item, info, state.config.url, actor, false, call);
            if (
              !item.storage &&
              (entry.summary.status === "missing" || entry.resumableCreation) &&
              area === "cloud" &&
              state.config.cloud.autoCreate
            ) {
              try {
                await provisionLocalCandidate(state.config, item, state.self.user.id, state.self.user.username);
                entry = await inspect(root, item, info, state.config.url, actor, false, call);
              } catch (error) {
                if (!(error instanceof FilesError) || error.status >= 500) throw error;
                entry.summary.status = error.code === "retired" ? "retired" : error.code.endsWith("conflict") ? "conflict" : "unknown";
                entry.summary.reason = error.code;
              }
            }
            if (entry.summary.status === "existing" && area === "freeipa") {
              try {
                const execution = executionFor({ inspection: entry, state });
                if (!execution) throw new FilesError("identity_incomplete", 403);
                await checkUnix(root.as(execution), item.path, state.unix, 5);
              } catch (error) {
                entry.summary.status = error instanceof FilesError && error.code === "forbidden" ? "conflict" : "unknown";
                entry.summary.reason = error instanceof FilesError ? error.code : "unavailable";
              }
            }
            output.items.push(entry.summary);
          } catch (error) {
            basesLog.warn("A storage root could not list its bases; they are hidden for this request", {
              area,
              root: item.root,
              error,
            });
            failed.add(failureKey);
            if (!unavailable) output.issues.push({ area, code: "unavailable" });
            unavailable = true;
          }
        }
      }
      return output;
    },
    /**
     * Name and kind of every base the actor may address, for labels such as approval reviews. Unlike `bases`, this
     * never asks storage and never provisions a base; access is still decided where the base is used.
     */
    async baseNames(call: UserFilesCall): Promise<Pick<BaseSummary, "id" | "name" | "kind" | "owner">[]> {
      const actor = call.actor;
      const state = await context(actor);
      return state.candidates.map((item) => ({
        id: `${item.area}:${item.kind}:${item.identity_id}`,
        name: item.owner?.name ?? item.name,
        kind: item.kind,
        ...(item.owner ? { owner: item.owner } : {}),
      }));
    },
    async list(
      call: UserFilesCall,
      input: { baseId: string; path?: string; facts?: "1" | boolean; signal?: AbortSignal } & BrowseInput,
    ): Promise<DirectoryResult> {
      const actor = call.actor;
      const current = await authorized(actor, input.baseId, input.path ?? "", true);
      const reader = readerOf(call.accessSubject, current.state.unix);
      const page = await browsePage(input, JSON.stringify([current.inspection.summary.locationKey, current.target, reader]), (options) =>
        current.root.list(current.target, { ...options, maxEntries: SEARCH_SCAN_LIMIT }),
      );
      const items: DirectoryResult["items"] = [];
      const create = await canWriteDirectory(current);
      for (const node of page.items) {
        const relative = node.path.slice(current.inspection.candidate.path.length + 1);
        if (!node.path.startsWith(`${current.target}/`) || node.path.slice(current.target.length + 1).includes("/"))
          throw new FilesError("unavailable", 503);
        if (!relative || relative.split("/")[0] === "trash") continue;
        const actions = await entryActions(current, node, node.path, create);
        // as the chooser and the search do: a FreeIPA entry the person cannot read is not listed, not even its name
        if (current.inspection.candidate.area === "freeipa" && !actions.share) continue;
        items.push({ ...fileEntry(current.inspection.summary, relative, node), actions });
      }
      if (input.facts === true || input.facts === "1") await listingFacts(current, items, page.items, input.signal);
      return {
        base: current.inspection.summary,
        path: current.relative,
        resourceId: await entryRef(
          current.inspection.summary.id,
          fileEntry(current.relative ? current.inspection.summary : { id: current.inspection.summary.id }, current.relative, current.node),
        ),
        items,
        next: page.next ?? null,
        actions: { create },
        readme: await folderReadme(current),
      };
    },
    async search(
      call: UserFilesCall,
      input: {
        baseId: string;
        path?: string;
        after?: string;
        pageSize?: number;
        signal?: AbortSignal;
        facts?: "1" | boolean;
      } & Partial<SearchQuery>,
    ): Promise<SearchResult> {
      const current = await authorized(call.actor, input.baseId, input.path ?? "", true);
      return searchIn(current, input, true, readerOf(call.accessSubject, current.state.unix), input.pageSize);
    },
    /**
     * Names in a folder named by its file ID and in every folder below it, for apps that choose files through Files:
     * the same search as `search`, with the folder's write permission, without its README and exact total.
     */
    async folderSearch(
      call: UserFilesCall,
      input: { id: string; q: string; after?: string; pageSize: number; signal?: AbortSignal },
    ): Promise<SearchResult & { writable: boolean }> {
      const current = await located(call.actor, input.id, true);
      const [result, writable] = await Promise.all([
        searchIn(
          current,
          { q: input.q, after: input.after, signal: input.signal, scope: "tree" },
          false,
          readerOf(call.accessSubject, current.state.unix),
          input.pageSize,
        ),
        canWriteDirectory(current),
      ]);
      return { ...result, writable };
    },
    /**
     * One page of a folder named by its file ID, for apps that choose or save files through Files. Only readable
     * children are listed, filtered by name inside the folder, folders first. A Filegate read returns at most
     * `pageSize` entries, so one page holds at most 2 × pageSize − 1 where folders end and files begin. The name
     * filter applies to each Filegate page, so a narrow filter in a large folder returns empty pages that continue.
     */
    async folder(
      call: UserFilesCall,
      input: { id: string; q?: string; after?: string; pageSize: number },
    ): Promise<{ base: BaseSummary; writable: boolean; items: FileEntry[]; next: string | null }> {
      const actor = call.actor;
      const current = await located(actor, input.id, true);
      const q = input.q?.trim().toLocaleLowerCase();
      const page = await browsePage(
        { after: input.after },
        JSON.stringify([current.inspection.summary.locationKey, current.target, q ?? "", readerOf(call.accessSubject, current.state.unix)]),
        (options) => current.root.list(current.target, { ...options, maxEntries: SEARCH_SCAN_LIMIT }),
        input.pageSize,
      );
      const writable = await canWriteDirectory(current);
      const items: FileEntry[] = [];
      for (const node of page.items) {
        if (!node.path.startsWith(`${current.target}/`) || node.path.slice(current.target.length + 1).includes("/"))
          throw new FilesError("unavailable", 503);
        const relative = node.path.slice(current.inspection.candidate.path.length + 1);
        if (!relative || relative.split("/")[0] === "trash") continue;
        if (q && !relative.split("/").at(-1)!.toLocaleLowerCase().includes(q)) continue;
        if (current.inspection.candidate.area === "freeipa" && !(await entryActions(current, node, node.path, writable)).share) continue;
        items.push(fileEntry(current.inspection.summary, relative, node));
      }
      return { base: current.inspection.summary, writable, items, next: page.next };
    },
    /**
     * Whether something placed at `path` would be public: an active download share covers that path, or an entry below
     * it, because a shared folder serves everything inside it.
     */
    async publiclyShared(call: UserFilesCall, baseId: string, path: string): Promise<boolean> {
      const actor = call.actor;
      const current = await authorizedBase(actor, baseId);
      const binding = current.inspection.binding;
      if (!binding) return false;
      const relative = userPath(path);
      if (current.item.storage) await checkStorage(actor, current.item.storage, relative, "read", call.requestId);
      const within = (inner: string, outer: string) => outer === "" || inner === outer || inner.startsWith(`${outer}/`);
      return (await shares.activeDownloadItems(binding.id)).some((items) =>
        items.some((item) => within(relative, item) || within(item, relative)),
      );
    },
    /** Resolve a fixed storage-root target without requiring read access to the root's children.
     * Operations still authorize their own path, including Unix ancestor traversal and leaf rights.
     */
    async rootLocation(call: UserFilesCall, id: string): Promise<{ baseId: string }> {
      const stable = parseStableEntryRefId(id);
      if (stable) {
        await authorizedBase(call.actor, stable.baseId);
        // Storage roots always use path refs, including on storage with stable entry IDs.
        throw new FilesError("root_target_required", 400);
      }
      const ref = await resolveEntryRefId(id);
      if (!ref) throw new FilesError("not_found", 404);
      const current = await authorizedBase(call.actor, ref.baseId);
      if (ref.path !== "") throw new FilesError("root_target_required", 400);
      return { baseId: current.inspection.summary.id };
    },
    /** The base and base-relative path of a folder named by its file ID, after the usual access checks. */
    async folderLocation(call: UserFilesCall, id: string): Promise<{ baseId: string; path: string }> {
      const actor = call.actor;
      const current = await located(actor, id, true);
      return { baseId: current.inspection.summary.id, path: current.relative };
    },
    async mkdir(call: UserFilesCall, input: { baseId: string; path: string }): Promise<EntryResult> {
      const actor = call.actor;
      const current = await writableParent(actor, input.baseId, input.path);
      const node = await createFolder(call, current);
      return { base: current.inspection.summary, entry: fileEntry(current.inspection.summary, current.relative, node) };
    },
    mkdirs: (call: UserFilesCall, input: { baseId: string; paths: string[]; dryRun: boolean }) =>
      createFolders(call, input, () => authorizedBase(call.actor, input.baseId)),
    /** Read-only validation for an upload approval; opening a session remains a separate effect. */
    async uploadTarget(call: UserFilesCall, input: { baseId: string; path: string }) {
      const current = await writableParent(call.actor, input.baseId, input.path);
      await checkUploadTarget(current);
      return current.inspection.summary;
    },
    async upload(call: UserFilesCall, input: UploadRequest & { baseId: string }): Promise<UploadSession> {
      checkUploadRequest(input);
      return reserveUpload(call, input, await writableParent(call.actor, input.baseId, input.path), false);
    },
    async uploadLease(call: UserFilesCall, input: { baseId: string; id: string }): Promise<UploadLease> {
      const actor = call.actor;
      const { row, current } = await uploadRow(actor, input.baseId, input.id);
      if (row.state !== "open") throw new FilesError("upload_closed", 409);
      const session = await openUpload(current, row);
      if (!session.url || session.state !== "open") throw new FilesError("upload_closed", 409);
      return { url: session.url, expires: session.expires };
    },
    commitUpload: (call: UserFilesCall, input: { baseId: string; id: string }) => commitUploadRow(call, input, false),
    async rename(call: UserFilesCall, input: { baseId: string; path: string; name: string }): Promise<EntryResult> {
      const actor = call.actor;
      const prepared = await movable(actor, input.baseId, input.path);
      return publish(prepared.root.name, async () => {
        const source = await movable(actor, input.baseId, input.path);
        if (source.root.name !== prepared.root.name || source.state.config.url !== prepared.state.config.url)
          throw new FilesError("configuration_changed", 409);
        const relative = userPath(joinPath(source.relative.split("/").slice(0, -1).join("/"), input.name));
        if (relative.split("/").length !== source.relative.split("/").length) throw new FilesError("invalid_path");
        const node = await transferItem(call, source, source, joinPath(source.inspection.candidate.path, relative), "item.rename", {
          move: true,
          onConflict: "error",
        });
        await forgetMarks(source, source.relative);
        return {
          base: source.inspection.summary,
          entry: fileEntry(source.inspection.summary, userPath(node.path.slice(source.inspection.candidate.path.length + 1)), node),
        };
      });
    },
    async move(call: UserFilesCall, input: { baseId: string; paths: string[]; folder: string }): Promise<EntriesResult> {
      const actor = call.actor;
      const prepare = async (path: string) => {
        const source = await movable(actor, input.baseId, path);
        const destination = await writableParent(actor, input.baseId, joinPath(input.folder, source.name));
        if (
          source.state.config.url !== destination.state.config.url ||
          source.inspection.binding?.id !== destination.inspection.binding?.id
        )
          throw new FilesError("configuration_changed", 409);
        if (destination.target === source.target || destination.target.startsWith(`${source.target}/`))
          throw new FilesError("move_into_self", 409);
        return { source, destination };
      };
      const base = (await authorized(actor, input.baseId, input.folder, true)).inspection.summary;
      const wait = rootLockWait();
      const batchId = Bun.randomUUIDv7();
      const result = await runFileBatch(input.paths, prepare, async (prepared, path) =>
        publish(
          prepared.source.root.name,
          async () => {
            const { source, destination } = await prepare(path);
            if (source.root.name !== prepared.source.root.name || source.state.config.url !== prepared.source.state.config.url)
              throw new FilesError("configuration_changed", 409);
            if (destination.relative === source.relative) return fileEntry(source.inspection.summary, source.relative, source.node);
            const node = await transferItem(
              call,
              source,
              destination,
              joinPath(destination.target, source.name),
              "item.move",
              {
                move: true,
                onConflict: "error",
              },
              batchId,
            );
            await forgetMarks(source, source.relative);
            return fileEntry(
              destination.inspection.summary,
              userPath(node.path.slice(destination.inspection.candidate.path.length + 1)),
              node,
            );
          },
          wait,
        ),
      );
      return { base, ...result };
    },
    // Copies may cross bases; moves never do.
    async copy(
      call: UserFilesCall,
      input: { baseId: string; paths: string[]; targetBaseId: string; folder: string },
    ): Promise<EntriesResult> {
      const actor = call.actor;
      const prepare = async (path: string) => {
        const source = await authorized(actor, input.baseId, path);
        const name = source.relative.split("/").at(-1)!;
        const destination = await writableParent(actor, input.targetBaseId, joinPath(input.folder, name));
        if (
          source.root.name === destination.root.name &&
          JSON.stringify(executionFor(source)) !== JSON.stringify(executionFor(destination))
        )
          throw new FilesError("configuration_changed", 409);
        if (source.state.config.url !== destination.state.config.url) throw new FilesError("configuration_changed", 409);
        // A copy runs inside one store. Object storage and Filegate share none.
        if (Boolean(source.root.s3) !== Boolean(destination.root.s3)) throw new FilesError("different_storage", 409);
        if (
          source.root.name === destination.root.name &&
          (destination.target === source.target || destination.target.startsWith(`${source.target}/`))
        )
          throw new FilesError("move_into_self", 409);
        return { source, destination, name };
      };
      const base = (await authorized(actor, input.targetBaseId, input.folder, true)).inspection.summary;
      const batchId = Bun.randomUUIDv7();
      const wait = rootLockWait();
      const result = await runFileBatch(input.paths, prepare, async (prepared, path) =>
        publish(
          prepared.source.root.name,
          async () => {
            const { source, destination, name } = await prepare(path);
            if (source.root.name !== prepared.source.root.name || source.state.config.url !== prepared.source.state.config.url)
              throw new FilesError("configuration_changed", 409);
            const sameFolder = destination.target === source.target.slice(0, -(name.length + 1)) && input.targetBaseId === input.baseId;
            const node = await transferItem(
              call,
              source,
              destination,
              joinPath(destination.target, name),
              "item.copy",
              {
                targetExecution: targetExecution(destination),
                move: false,
                onConflict: sameFolder ? "rename" : "error",
                ownership: { ...ownershipFor(destination, true), ...ownershipFor(destination, false) },
              },
              batchId,
            );
            await enqueueFilePreview(
              destination.inspection.summary,
              userPath(node.path.slice(destination.inspection.candidate.path.length + 1)),
              node,
            );
            return fileEntry(
              destination.inspection.summary,
              userPath(node.path.slice(destination.inspection.candidate.path.length + 1)),
              node,
            );
          },
          wait,
        ),
      );
      return { base, ...result };
    },
    async bundle(call: UserFilesCall, input: { baseId: string; paths: string[] }): Promise<ArchiveDownload> {
      const actor = call.actor;
      const state = await context(actor);
      const paths = normalizeSelection(input.paths);
      const candidate = state.candidates.find((item) => `${item.area}:${item.kind}:${item.identity_id}` === input.baseId);
      if (candidate?.root === S3_ROOT && !candidate.storage) {
        const base = await authorizedBase(actor, input.baseId, state);
        const binding = base.inspection.binding;
        if (!binding) throw new FilesError("not_found", 404);
        return s3ArchiveLease(await deps.publicOrigin(), actor, binding, paths);
      }
      let client = deps.connect(state.config);
      const items: { root: string; path: string; archivePath: string }[] = [];
      for (const path of paths) {
        const current = await authorized(actor, input.baseId, path, undefined, state);
        const execution = executionFor(current);
        if (execution) client = deps.connect(state.config).as(execution);
        items.push({ root: current.inspection.candidate.root, path: current.target, archivePath: current.relative });
      }
      const lease = await client.archiveLease(items, 300);
      const machineBase = state.candidates.find((item) => item.storage && storageBaseId(item.storage) === input.baseId)?.storage;
      const url = machineBase
        ? `${await deps.publicOrigin()}${await transferTicket(actor, machineBase, input.paths[0]!, { kind: "archive", url: client.leaseTransportUrl(lease.url), manifest: lease.manifest, paths: normalizeSelection(input.paths) }, lease.expires)}`
        : lease.url;
      return { url, method: "POST", expires: lease.expires, manifest: lease.manifest };
    },
    async versions(call: UserFilesCall, input: { baseId: string; path: string }): Promise<FileVersion[]> {
      const actor = call.actor;
      const current = await authorized(actor, input.baseId, input.path, false);
      if (!current.info.versioning.enabled) return [];
      return (await current.root.versions(current.target)).map(versionEntry);
    },
    async commentVersion(call: UserFilesCall, input: { baseId: string; path: string; id: string; comment: string }): Promise<FileVersion> {
      const actor = call.actor;
      const current = await versionFile(actor, input.baseId, input.path, true);
      const existing = (await current.root.versions(current.target)).find((version) => version.id === input.id);
      if (!existing) throw new FilesError("not_found", 404);
      const metadata = {
        ...existing.metadata,
        comment: input.comment || undefined,
        author: input.comment ? current.state.self.user.username : undefined,
      };
      const options = { pinned: existing.pinned, metadata };
      return versionEntry(
        await fileAction(
          call,
          { ...versionIntent(current, "version.comment", input.id), versionOptions: options },
          () =>
            current.root.updateVersion(current.target, input.id, {
              ...options,
              metadata: { ...metadata, comment_activity: currentActivityId() },
            }),
          async (_tx, version) => {
            if (version.id !== input.id) throw new FilesError("unavailable", 503);
          },
        ),
      );
    },
    async restoreVersion(
      call: UserFilesCall,
      input: { baseId: string; path: string; id: string; expectedRevision?: string },
    ): Promise<EntryResult> {
      const actor = call.actor;
      const current = await versionFile(actor, input.baseId, input.path, true);
      return publish(current.root.name, async () => {
        const fresh = await versionFile(actor, input.baseId, input.path, true);
        if (
          fresh.root.name !== current.root.name ||
          fresh.state.config.url !== current.state.config.url ||
          fresh.inspection.binding!.id !== current.inspection.binding!.id
        )
          throw new FilesError("configuration_changed", 409);
        if (input.expectedRevision !== undefined && fresh.node.revision !== input.expectedRevision)
          throw new FilesError("version_restore_changed", 409);
        const node = await fileAction(
          call,
          versionIntent(fresh, "version.restore", input.id),
          () => fresh.root.restore(fresh.target, input.id),
          async (_tx, node) => {
            if (
              node.root !== fresh.root.name ||
              node.path !== fresh.target ||
              node.directory ||
              (fresh.info.stableIds && node.id !== fresh.node.id)
            )
              throw new FilesError("unavailable", 503);
            return { itemAfterId: fresh.info.stableIds ? node.id : null, size: node.size, revisionAfter: node.revision };
          },
        );
        await enqueueFilePreview(fresh.inspection.summary, fresh.relative, node);
        return { base: fresh.inspection.summary, entry: fileEntry(fresh.inspection.summary, fresh.relative, node) };
      });
    },
    async restoreVersionAs(call: UserFilesCall, input: { baseId: string; path: string; id: string; name: string }): Promise<EntryResult> {
      const actor = call.actor;
      const prepared = await versionFile(actor, input.baseId, input.path, false);
      return publish(prepared.root.name, async () => {
        const current = await versionFile(actor, input.baseId, input.path, false);
        if (
          current.root.name !== prepared.root.name ||
          current.state.config.url !== prepared.state.config.url ||
          current.inspection.binding!.id !== prepared.inspection.binding!.id
        )
          throw new FilesError("configuration_changed", 409);
        const relative = userPath(joinPath(current.relative.split("/").slice(0, -1).join("/"), input.name));
        if (relative.split("/").length !== current.relative.split("/").length || relative === current.relative)
          throw new FilesError("invalid_path");
        const destination = await writableParent(actor, input.baseId, relative);
        if (
          JSON.stringify(executionFor(current)) !== JSON.stringify(executionFor(destination)) ||
          current.state.config.url !== destination.state.config.url ||
          current.inspection.binding!.id !== destination.inspection.binding!.id
        )
          throw new FilesError("configuration_changed", 409);
        const target = joinPath(destination.target, destination.name);
        const options = {
          onConflict: "error" as const,
          ownership: ownershipFor(destination, false),
          targetExecution: targetExecution(destination),
        };
        const node = await fileAction(
          call,
          {
            ...versionIntent(current, "version.restore_copy", input.id),
            rootAfter: destination.root.name,
            baseAfterId: destination.inspection.binding!.id,
            pathAfter: target,
            copyOptions: options,
          },
          () => current.root.copyVersion(current.target, input.id, destination.root.name, target, options),
          async (_tx, node) => {
            if (node.root !== destination.root.name || node.path !== target || node.directory) throw new FilesError("unavailable", 503);
            return { itemAfterId: destination.info.stableIds ? node.id : null, size: node.size, revisionAfter: node.revision };
          },
        );
        await enqueueFilePreview(destination.inspection.summary, relative, node);
        return { base: destination.inspection.summary, entry: fileEntry(destination.inspection.summary, relative, node) };
      });
    },
    async deleteVersion(call: UserFilesCall, input: { baseId: string; path: string; id: string }): Promise<void> {
      const actor = call.actor;
      await requireAdmin(actor);
      const current = await versionFile(actor, input.baseId, input.path, true);
      await fileAction(
        call,
        versionIntent(current, "version.delete", input.id),
        () => current.root.deleteVersion(current.target, input.id),
        async (tx) => {
          await audit.record(
            {
              action: "filesv2.version.delete",
              outcome: "allowed",
              actor: { userId: current.state.self.user.id },
              target: { type: "filesv2.version", id: input.id, label: current.target },
              requestId: call.requestId,
              metadata: { root: current.root.name },
            },
            tx,
          );
        },
      );
    },
    async versionDownload(call: UserFilesCall, input: { baseId: string; path: string; id: string }): Promise<DownloadLease> {
      const actor = call.actor;
      const current = await versionFile(actor, input.baseId, input.path, false);
      const lease = await current.root.directVersionDownload(current.target, input.id, {
        expiresIn: 60,
        fileName: current.relative.split("/").at(-1)!,
      });
      return { url: lease.url, method: "GET", expires: lease.expires };
    },
    async editor(call: UserFilesCall, input: { baseId: string; path: string; canWrite: boolean }): Promise<EditorLaunch> {
      const actor = call.actor;
      if (isMarkdown(input.path)) {
        const current = await authorized(actor, input.baseId, input.path, false);
        if (current.node.directory) throw new FilesError("not_file");
        if (current.node.size > MARKDOWN_LIMIT) throw new FilesError("preview_too_large", 400);
        const actions = await entryActions(current, current.node, current.target);
        return {
          kind: "markdown",
          managed: current.info.managed,
          base: current.inspection.summary,
          entry: {
            ...fileEntry(current.inspection.summary, current.relative, current.node),
            resourceId: await entryRef(input.baseId, fileEntry(current.inspection.summary, current.relative, current.node)),
          },
          canWrite: input.canWrite && actions.write,
        };
      }

      const current = await editableFile(actor, input.baseId, input.path);
      const canWrite = input.canWrite && current.canWrite;
      const collabora = editorConfig(current.state.config);
      const action = await discoverEditor(
        {
          url: collabora.url,
          internalUrl: collabora.internalUrl,
          extension: current.extension,
          action: canWrite ? "edit" : "view",
        },
        deps.transfer,
      );
      const id = await persistedEntryRefId(input.baseId, current.relative);
      if (!id) throw new FilesError("invalid_path");
      void rememberRecent(current, "opened");
      const wopiSrc = `${collabora.wopiOrigin || (await deps.publicOrigin())}/api/filesv2/wopi/files/${id}`;
      const expiresAt = Date.now() + EDITOR_TOKEN_TTL_MS;
      return {
        base: current.inspection.summary,
        entry: {
          ...fileEntry(current.inspection.summary, current.relative, current.node),
          resourceId: await entryRef(input.baseId, fileEntry(current.inspection.summary, current.relative, current.node)),
        },
        action: withWopiSrc(action, wopiSrc),
        token: signEditorToken({
          userId: actor.kind === "service_account" ? actor.serviceAccount.id : current.state.self.user.id,
          baseId: input.baseId,
          path: current.relative,
          expiresAt,
          canWrite,
          ...(actor.kind === "service_account"
            ? {
                machine: {
                  scopes: actor.scopes,
                  credentialId: actor.credentialId ?? null,
                  oauthClientId: actor.oauthClientId ?? null,
                  credentialExpiresAt: actor.credentialExpiresAt ?? null,
                  delegatedUserId: actor.delegatedUser?.id ?? null,
                },
              }
            : {}),
        }),
        tokenTtl: expiresAt,
        canWrite,
        managed: current.info.managed,
      };
    },
    /** Read a bounded independent catalog snapshot with the source actor's permissions. */
    async templateSource(call: UserFilesCall, input: { baseId: string; path: string }) {
      const actor = call.actor;
      const current = await authorized(actor, input.baseId, input.path, false);
      if (current.node.directory) throw new FilesError("not_file");
      if (current.node.size > TEMPLATE_LIMIT) throw new FilesError("preview_too_large", 400);
      const signal = AbortSignal.timeout(30_000);
      const bytes = await readBoundedBody(await current.root.contentRaw(current.target, signal), TEMPLATE_LIMIT, signal);
      return { bytes: new Uint8Array(bytes), filename: current.relative.split("/").at(-1)! };
    },
    preparePdf: createPdfOperation({
      async source(call, baseId, path, signal) {
        signal.throwIfAborted();
        const current = await authorized(call.actor, baseId, path, false, undefined, signal);
        const revision = markdownRevision(current.node);
        return {
          size: current.node.size,
          revision,
          async read(readSignal) {
            readSignal.throwIfAborted();
            // Reauthorize each source at the point of reading, just as download does, and read only the version checked.
            const fresh = await authorized(call.actor, baseId, path, false, undefined, readSignal);
            if (markdownRevision(fresh.node) !== revision) throw new FilesPdfError("pdf_changed", path);
            return fresh.root.contentRaw(fresh.target, readSignal);
          },
        };
      },
      async destination(call, baseId, path, signal) {
        signal.throwIfAborted();
        const current = await writableParent(call.actor, baseId, path, undefined, undefined, signal);
        const storage = current.inspection.candidate.storage;
        if (storage) await checkStorage(call.actor, storage, path.split("/").slice(0, -1).join("/"), "write", call.requestId);
        signal.throwIfAborted();
      },
      async save(call, baseId, path, bytes, signal) {
        signal.throwIfAborted();
        const initial = await writableParent(call.actor, baseId, path, undefined, undefined, signal);
        return publish(
          initial.root.name,
          async () => {
            signal.throwIfAborted();
            const current = await writableParent(call.actor, baseId, path, undefined, undefined, signal);
            if (
              current.root.name !== initial.root.name ||
              current.state.config.url !== initial.state.config.url ||
              current.inspection.binding?.id !== initial.inspection.binding?.id
            )
              throw new FilesError("configuration_changed", 409);
            const storage = current.inspection.candidate.storage;
            if (storage) await checkStorage(call.actor, storage, path.split("/").slice(0, -1).join("/"), "write", call.requestId);
            const node = await writeBytes(
              call,
              { ...current, target: joinPath(current.target, current.name) },
              new Blob([new Uint8Array(bytes)]),
              "rename",
              undefined,
              signal,
            );
            const relative = userPath(node.path.slice(current.inspection.candidate.path.length + 1));
            return { base: current.inspection.summary, entry: fileEntry(current.inspection.summary, relative, node) };
          },
          AbortSignal.any([signal, rootLockWait()]),
        );
      },
    }),
    async createFromBytes(
      call: UserFilesCall,
      input: { baseId: string; path: string; templateId?: string },
      bytes: Uint8Array<ArrayBuffer>,
    ): Promise<EntryResult> {
      const actor = call.actor;
      if (bytes.byteLength > TEMPLATE_LIMIT) throw new FilesError("preview_too_large", 400);
      const current = await writableParent(actor, input.baseId, input.path);
      const target = joinPath(current.target, current.name);
      const node = await writeBytes(call, { ...current, target }, new Blob([bytes]), "error", input.templateId);
      return { base: current.inspection.summary, entry: fileEntry(current.inspection.summary, current.relative, node) };
    },
    /** A new document starts in the administrator's format; the extension is appended here. */
    async createDocument(call: UserFilesCall, input: { baseId: string; path: string; kind: DocumentKind }): Promise<EntryResult> {
      const actor = call.actor;
      const current = await writableParent(actor, input.baseId, input.path);
      const extension = documentExtension(input.kind, editorConfig(current.state.config).documentFormat);
      const relative = `${current.relative}.${extension}`;
      const target = joinPath(current.target, `${current.name}.${extension}`);
      try {
        await current.root.stat(target);
        throw new FilesError("path_conflict", 409);
      } catch (error) {
        if (!(error instanceof FilegateError && error.status === 404)) throw error;
      }
      const node = await writeBytes(call, { ...current, target }, await documentTemplate(extension), "error");
      return { base: current.inspection.summary, entry: fileEntry(current.inspection.summary, relative, node) };
    },
    async editorFileInfo(token: string, id: string, requestId: string | null = null) {
      const current = await wopiFile(token, id, requestId);
      const identity =
        current.actor.kind === "user"
          ? { id: current.actor.user.id, name: current.actor.user.displayName || current.actor.user.uid }
          : current.actor.delegatedUser
            ? { id: current.actor.delegatedUser.id, name: current.actor.delegatedUser.displayName || current.actor.delegatedUser.uid }
            : { id: current.actor.serviceAccount.id, name: current.actor.serviceAccount.name };
      const modified = wopiTimestamp(current.node.modified);
      if (!modified) throw new FilesError("unavailable", 503);
      return {
        BaseFileName: current.relative.split("/").at(-1)!,
        Size: current.node.size,
        OwnerId: current.inspection.summary.id,
        UserId: identity.id,
        UserFriendlyName: identity.name,
        UserCanWrite: current.canWrite,
        UserCanNotWriteRelative: true,
        LastModifiedTime: modified,
        PostMessageOrigin: await deps.publicOrigin(),
        EnableShare: false,
        HidePrintOption: true,
        HideExportOption: true,
        DisableAISettings: true,
        SupportsLocks: false,
        SupportsRename: false,
        EnableOwnerTermination: false,
      };
    },
    /** Bytes flow Filegate → Cloud → Collabora on the server side; the browser never sees a Filegate lease here. */
    async editorContent(token: string, id: string, requestId: string | null = null): Promise<Response> {
      const current = await wopiFile(token, id, requestId);
      const response = await current.root.contentRaw(current.target, AbortSignal.timeout(EDITOR_TRANSFER_TIMEOUT_MS));
      if (!response.ok || !response.body) throw new FilesError("unavailable", 503);
      return response;
    },
    /** Every save overwrites the file in place; Filegate's own versioning policy decides what becomes a version. */
    async editorSave(
      token: string,
      id: string,
      input: { read: () => Promise<Blob>; timestamp: string | null },
      requestId: string | null = null,
    ): Promise<{ modified: string } | { conflict: true }> {
      const current = await wopiFile(token, id, requestId);
      if (!current.canWrite) throw new FilesError("forbidden", 403);
      // writeBytes observes under the publication lock after rechecking the WOPI target.
      // Collabora deliberately omits the timestamp when the user confirms
      // "Overwrite". A present timestamp must retain its microsecond precision.
      const timestamp = wopiTimestamp(current.node.modified);
      if (!timestamp) throw new FilesError("unavailable", 503);
      if (input.timestamp !== null && wopiTimestamp(input.timestamp) !== timestamp) return { conflict: true };
      const body = await input.read();
      if (body.size > EDITOR_DOCUMENT_LIMIT) throw new FilesError("too_large", 400);
      return publish(current.root.name, async () => {
        const latest = await wopiFile(token, id, requestId);
        if (!latest.canWrite) throw new FilesError("forbidden", 403);
        if (
          latest.root.name !== current.root.name ||
          latest.target !== current.target ||
          latest.state.config.url !== current.state.config.url ||
          latest.node.modified !== current.node.modified ||
          markdownRevision(latest.node) !== markdownRevision(current.node)
        )
          return { conflict: true };
        try {
          const node = await writeBytes(latest.call, latest, body, "overwrite");
          const modified = wopiTimestamp(node.modified);
          if (!modified) throw new FilesError("unavailable", 503);
          return { modified };
        } catch (error) {
          if ((error instanceof FilesError && error.code === "write_conflict") || (error instanceof FilegateError && error.status === 412))
            return { conflict: true };
          throw error;
        }
      });
    },
    abortUpload: (call: UserFilesCall, input: { baseId: string; id: string }) => abortUploadRow(call, input, false),
    entry: (call: UserFilesCall, input: { baseId: string; path: string }) => entry(call.actor, input),
    lookupEntries: (call: UserFilesCall, ids: string[], signal?: AbortSignal) => lookupEntries(call, ids, signal),
    async setTag(
      call: UserFilesCall,
      id: string,
      change: z.infer<typeof TagChangeSchema>,
      signal?: AbortSignal,
    ): Promise<{ tags: string[] }> {
      const parsed = TagChangeSchema.safeParse(change);
      if (!parsed.success) throw new FilesError("invalid_input");
      if (!parseStableEntryRefId(id)) throw new FilesError("not_found", 404);
      const current = await located(call.actor, id, undefined, signal);
      const target = tagTarget(current);
      if (!target) throw new FilesError("not_found", 404);
      if (!(await entryActions(current)).write) throw new FilesError("forbidden", 403);
      return { tags: await entryTags.change(target, parsed.data.tag, parsed.data.attached) };
    },
    async tags(call: UserFilesCall, input: z.infer<typeof TagQuerySchema>, signal?: AbortSignal): Promise<TagPage> {
      const state = await context(call.actor);
      const key = input.tag ? tagKey(input.tag) : null;
      const listing = JSON.stringify(["tags", readerOf(call.accessSubject, state.unix), input.baseId ?? null, key]);
      const after = input.cursor
        ? z.object({ base_id: z.string().uuid(), file_id: z.string().uuid() }).safeParse(openCursor(input.cursor, listing))
        : null;
      if (after && !after.success) throw new FilesError("invalid_cursor");
      const inspections = await deps.bindings.inspectMany(state.candidates);
      const refs = new Map<string, string>();
      let first: string | null = null;
      for (const item of state.candidates) {
        const id = `${item.area}:${item.kind}:${item.identity_id}`;
        const binding = inspections.get(id)?.bindings.find((b) => b.lifecycle === "active" && sameBinding(b, item));
        if (!binding) continue;
        refs.set(binding.id, id);
        if (input.baseId === id) first = binding.id;
      }
      signal?.throwIfAborted();
      const page = await entryTags.page([...refs.keys()], first, key, after?.data ?? null, PAGE_SIZE + 1);
      const last = page[PAGE_SIZE - 1];
      const next = last && page.length > PAGE_SIZE ? sealCursor({ base_id: last.base_id, file_id: last.file_id }, listing) : null;
      const labels = new Map<string, string[]>();
      for (const row of page.slice(0, PAGE_SIZE)) {
        const base = refs.get(row.base_id);
        const id = base && stableEntryRefId(base, row.file_id);
        if (id) labels.set(id, row.labels);
      }
      const matches = await lookupEntries(call, [...labels.keys()], signal, { state, inspections });
      const suggestions = new Map<string, string>();
      const items: TagPage["items"] = [];
      for (const { id, base, entry } of matches) {
        if (!base.stableIds || entry.resourceId !== id) continue;
        if (key) items.push({ base, entry });
        else
          for (const label of labels.get(id) ?? []) {
            const normalized = tagKey(label);
            if (!suggestions.has(normalized)) suggestions.set(normalized, label);
          }
      }
      return { items, suggestions: [...suggestions.values()], next };
    },
    /** Canonical discussion presentation uses the same current path authority as API reads. */
    async resourceEntry(call: UserFilesCall, id: string, folder = false, signal?: AbortSignal) {
      const current = await located(call.actor, id, folder ? true : undefined, signal);
      const base = current.inspection.summary;
      const projected = fileEntry(current.relative ? base : { id: base.id }, current.relative, current.node);
      const item = { ...projected, name: current.relative ? projected.name : base.name };
      const storage = current.inspection.candidate.storage;
      let permission: CloudResourceReaderView["permission"];
      if (storage) {
        const level = await storagePermission(call.actor, storage, current.relative);
        if (level === "none") throw new FilesError("forbidden", 403);
        permission = level;
      } else {
        const writable = current.node.directory ? await canWriteDirectory(current) : (await entryActions(current)).write;
        permission = writable ? "write" : "read";
      }
      const view: CloudResourceReaderView = { title: item.name.slice(0, 500), permission };
      if (!folder) {
        const path = current.relative.split("/").slice(0, -1).join("/");
        const container = await authorized(call.actor, base.id, path, true, current.state, signal);
        const entry = fileEntry(path ? base : { id: base.id }, path, container.node);
        view.container = {
          ref: { type: FOLDER_TYPE, id: await entryRef(base.id, entry) },
          title: (path ? entry.name : base.name).slice(0, 500),
        };
      }
      return { base, entry: item, view };
    },
    /** One fixed source page; callers may change their output limit without changing Filegate's cursor. */
    async discussionFolderPage(call: UserFilesCall, input: { baseId: string; after?: string; signal?: AbortSignal }) {
      let base: Awaited<ReturnType<typeof authorizedBase>>;
      let current: Awaited<ReturnType<typeof authorizedPath>>;
      try {
        base = await authorizedBase(call.actor, input.baseId, undefined, true, undefined, input.signal);
        current = await authorizedPath(base, "", true);
      } catch (error) {
        if (
          (error instanceof FilesError &&
            (error.status === 404 || ["forbidden", "not_found", "area_disabled", "retired"].includes(error.code))) ||
          (error instanceof FilegateError && [403, 404].includes(error.status))
        )
          return { items: [], next: null };
        throw error;
      }
      const page = await searchIn(
        current,
        { q: "", type: "directories", sort: "name", groupFolders: false, after: input.after, signal: input.signal },
        false,
        readerOf(call.accessSubject, current.state.unix),
        DISCUSSION_PAGE_LIMIT,
      );
      const items: Array<{ ref: { type: string; id: string }; title: string }> = [];
      if (!input.after)
        items.push({
          ref: { type: FOLDER_TYPE, id: await persistedEntryRefId(input.baseId, "") },
          title: current.inspection.summary.name.slice(0, 500),
        });
      for (const hit of page.items) {
        input.signal?.throwIfAborted();
        try {
          const checked = await authorizedPath(base, hit.path, true);
          const entry = fileEntry(current.inspection.summary, checked.relative, checked.node);
          items.push({
            ref: { type: FOLDER_TYPE, id: await entryRef(input.baseId, entry) },
            title: `${current.inspection.summary.name} / ${checked.relative}`.slice(0, 500),
          });
        } catch (error) {
          if ((error instanceof FilesError || error instanceof FilegateError) && [403, 404].includes(error.status)) continue;
          throw error;
        }
      }
      return { items, next: page.next };
    },
    /** A file ID (`resourceId`, or a `filesv2.entry` ref) resolves to its current area and path, with the same access checks. */
    async entryById(call: UserFilesCall, id: string): Promise<EntryResult> {
      const actor = call.actor;
      const current = await located(actor, id);
      if (!current.relative) {
        // A storage root is an addressable entry too; it has no parent entry or favorite state.
        const base = current.inspection.summary;
        const resourceId = await entryRef(base.id, { path: "" });
        return {
          base,
          entry: { ...fileEntry(base, "", current.node), name: base.name, resourceId },
          resourceId,
        };
      }
      return entryResult(current);
    },
    async recent(call: UserFilesCall): Promise<MarkedEntry[]> {
      const actor = call.actor;
      const { self } = await context(actor);
      return markedEntries(actor, await recent.list(self.user.id));
    },
    /**
     * The favorites and the recent entries of the start page in one pass: the person, their storages and each storage
     * are read and checked once for both lists. With `favoritesLimit`, only that many favorites are checked (the first
     * row and one more, which says that more exist); their number is then unknown (`null`) unless all of them fit.
     */
    async startMarks(
      call: UserFilesCall,
      options: { favoritesLimit?: number } = {},
    ): Promise<{ favorites: MarkedEntry[]; favoriteCount: number | null; recent: MarkedEntry[] }> {
      const actor = call.actor;
      const state = await context(actor);
      const [favoriteRows, recentRows] = await Promise.all([favorites.list(state.self.user.id), recent.list(state.self.user.id)]);
      const ids = [...new Set([...favoriteRows, ...recentRows].map((row) => row.base_id))];
      const bindingsById = new Map((await deps.bindings.byIds(ids)).map((binding) => [binding.id, binding]));
      const scope: MarkScope = { state, bases: new Map(), bindings: bindingsById };
      // A preview checks its row, the one more that says more exist, and STALE_FAVORITES marks whose file is gone or
      // unreadable now. Each check costs Filegate up to three requests (two stats and an ACL), so the start page asks it
      // at most (row + 1 + 4) x 3 times however long the list; a list with more stale marks shows fewer tiles there.
      const attempts = options.favoritesLimit === undefined ? undefined : options.favoritesLimit + STALE_FAVORITES;
      const found = await markedEntries(actor, favoriteRows, options.favoritesLimit, scope, attempts);
      // A count is only ever of favorites that passed the list's own checks, so it is exact or not given at all:
      // exact when every mark was checked and fewer than the limit passed.
      const complete =
        options.favoritesLimit === undefined || (found.length < options.favoritesLimit && favoriteRows.length <= (attempts ?? 0));
      return {
        favorites: found,
        favoriteCount: complete ? found.length : null,
        recent: await markedEntries(actor, recentRows, undefined, scope),
      };
    },
    /** Favorites by name; with `limit`, only that many are authorized, for a preview. */
    async favorites(call: UserFilesCall, options: { limit?: number } = {}): Promise<MarkedEntry[]> {
      const actor = call.actor;
      const { self } = await context(actor);
      return markedEntries(actor, await favorites.list(self.user.id), options.limit);
    },
    /**
     * The folders the person marked, for the sidebar of every page: their own pointers in the storages they belong to
     * now, read from the database alone. Opening one checks its access, and one that is gone says where it went.
     */
    async quickAccess(call: UserFilesCall): Promise<QuickPlace[]> {
      const state = await context(call.actor);
      const rows = await favorites.folders(state.self.user.id);
      if (!rows.length) return [];
      const bindings = new Map((await deps.bindings.byIds([...new Set(rows.map((row) => row.base_id))])).map((item) => [item.id, item]));
      return rows.flatMap((row) => {
        const binding = bindings.get(row.base_id);
        const item = binding?.lifecycle === "active" && state.candidates.find((candidate) => sameBinding(binding, candidate));
        return item ? [{ baseId: `${item.area}:${item.kind}:${item.identity_id}`, path: row.path, name: row.name }] : [];
      });
    },
    async setFavorite(call: UserFilesCall, input: { baseId: string; path: string; favorite: boolean }): Promise<{ favorite: boolean }> {
      const actor = call.actor;
      const { self } = await context(actor);
      const path = userPath(input.path);
      if (!path) throw new FilesError("invalid_path");
      if (!input.favorite) {
        // Removing one's own pointer needs no current access to the file or provider.
        const match = /^(cloud|freeipa):(users|groups):([0-9a-f-]{36})$/i.exec(input.baseId);
        if (!match) throw new FilesError("invalid_path");
        await favorites.removeByIdentity(self.user.id, match[1]!, match[2]!, match[3]!, path);
        return { favorite: false };
      }
      const current = await authorized(actor, input.baseId, path);
      await favorites.add({
        user_id: self.user.id,
        base_id: current.inspection.binding!.id,
        path,
        name: path.split("/").at(-1)!,
        directory: current.node.directory,
      });
      return { favorite: true };
    },
    async thumbnail(call: UserFilesCall, input: { baseId: string; path: string; size: "small" | "large" }): Promise<DownloadLease> {
      const actor = call.actor;
      if (!input.path) throw new FilesError("invalid_path");
      const current = await authorized(actor, input.baseId, input.path, false);
      const dimension = input.size === "large" ? 1024 : 320;
      const lease = await current.root.directThumbnail(current.target, { width: dimension, height: dimension, expiresIn: 60 });
      return { url: lease.url, method: "GET", expires: lease.expires };
    },
    async preview(call: UserFilesCall, input: { baseId: string; path: string; rev: string; size: PreviewVariant }, signal: AbortSignal) {
      const current = await authorized(call.actor, input.baseId, input.path, false);
      const source = filePreviewSource(current.inspection.summary, current.relative, current.node);
      return { result: await previews.read(source, input.size, { signal }), immutable: input.rev === source.revision };
    },
    /**
     * The picture of an entry for capability views, by its entry ref: the download checks on every request, then the
     * large preview Files' details panel shows, for a document its first page. Refused, foreign, missing, and entries
     * without a picture answer alike.
     */
    async entryImage(call: UserFilesCall, input: { id: string; rev: string }, signal: AbortSignal) {
      try {
        const current = await located(call.actor, input.id, false, signal);
        const source = filePreviewSource(current.inspection.summary, current.relative, current.node);
        if (!entryPictureKind(source.name)) throw new FilesError("not_found", 404);
        return { result: await previews.read(source, "large", { signal }), immutable: input.rev === source.revision };
      } catch (error) {
        if ((error instanceof FilesError || error instanceof FilegateError) && [400, 403, 404].includes(error.status))
          throw new FilesError("not_found", 404);
        throw error;
      }
    },
    /**
     * The picture of one file of a download link for its visitor, from Files' preview pipeline (queued, bounded by its
     * deadline, kept once drawn): `large` for a single file (a document's first page, an image as itself), `small` for an
     * image's row. It checks the link as its download does on every request. A file without a picture, outside the link,
     * no longer readable, or beyond the preview's limits answers like a missing one.
     */
    async publicSharePreview(token: string, path: string, size: "small" | "large", access: string | undefined, signal: AbortSignal) {
      try {
        const current = await sharing.publicShareFile(token, path, access);
        const source = filePreviewSource(current.inspection.summary, current.relative, current.node);
        if (!entryPictureKind(source.name)) throw new FilesError("not_found", 404);
        if (size === "small" && entryPictureKind(source.name) !== "image") throw new FilesError("not_found", 404);
        return { result: await previews.read(source, size, { signal }), immutable: false };
      } catch (error) {
        // the content limits (too large, a format Filegate refuses) read like a missing picture too
        if ((error instanceof FilesError || error instanceof FilegateError) && [400, 403, 404, 413, 415, 422].includes(error.status))
          throw new FilesError("not_found", 404);
        throw error;
      }
    },
    async retryPreview(call: UserFilesCall, input: { baseId: string; path: string }) {
      const current = await authorized(call.actor, input.baseId, input.path, false);
      await previews.retry(filePreviewSource(current.inspection.summary, current.relative, current.node));
      return { state: "pending" as const };
    },
    async capabilityDownload(call: UserFilesCall, input: { id: string; revision: string }, signal: AbortSignal): Promise<Response> {
      const actor = call.actor;
      const current = await located(actor, input.id, false);
      if (markdownRevision(current.node) !== input.revision) throw new FilesError("write_conflict", 409);
      return storedBytes(current, signal);
    },
    async capabilityUploadStatus(call: UserFilesCall, input: { baseId: string; id: string }) {
      const actor = call.actor;
      const { row, current } = await uploadRow(actor, input.baseId, input.id);
      if (row.state === "committed" && row.result) return { state: "completed" as const, entry: uploadResult(current, row, row.result) };
      if (row.state === "aborted" || row.state === "expired") return { state: "aborted" as const };
      const sessionId = uploadSessionId(row);
      if (!sessionId) throw new FilesError("receipt_unknown", 409);
      const session = await privateReceipt(current.root, row, sessionId);
      checkUploadSession(current, row, session);
      if (session.state === "committed" && session.result) {
        await uploads.finish(row.id, "committed", session.result);
        return { state: "completed" as const, entry: uploadResult(current, row, session.result) };
      }
      if (session.state === "aborted" || session.state === "expired") {
        await uploads.finish(row.id, session.state, null);
        return { state: "aborted" as const };
      }
      return { state: "open" as const };
    },
    async capabilityUpload(
      call: UserFilesCall,
      input: { baseId: string; id: string },
      body: ReadableStream<Uint8Array>,
      signal: AbortSignal,
    ): Promise<EntryResult> {
      const actor = call.actor;
      return withUploadLock(input.id, async () => {
        signal.throwIfAborted();
        const { row, current } = await uploadRow(actor, input.baseId, input.id);
        const session = await openUpload(current, row);
        if (session.state !== "open") {
          await body.cancel();
          if (session.state !== "committed") throw new FilesError("upload_closed", 409);
          const committed = row.result ?? (await privateReceipt(current.root, row, uploadSessionId(row)!)).result;
          if (!committed) throw new FilesError("receipt_unknown", 409);
          return { base: current.inspection.summary, entry: uploadResult(current, row, committed) };
        }
        if (!session.url) throw new FilesError("receipt_unknown", 409);
        const sessionId = uploadSessionId(row);
        if (current.root.s3 && sessionId) {
          // S3 sessions belong to this process, so their segments need neither the browser's lease nor a Filegate client.
          await uploadStreamChunks(body, row.size, session.chunkSize, (index, chunk) =>
            current.root.writeSegment(sessionId, index, chunk, signal),
          );
        } else {
          const transportUrl = current.inspection.candidate.storage
            ? (await readTransferTicket(new URL(session.url).pathname.split("/").at(-1)!)).payload.url
            : session.url;
          const direct = deps
            .connect(current.state.config)
            .directSession({ url: transportUrl, expires: session.expires, operations: ["write"] });
          await uploadStreamChunks(body, row.size, session.chunkSize, async (index, chunk) => {
            if (current.inspection.candidate.storage)
              await checkStorage(actor, current.inspection.candidate.storage, row.path, "write", call.requestId);
            return direct.put(index, new Blob([chunk]), signal);
          });
        }
        signal.throwIfAborted();
        // A disconnected client stops waiting at once and frees its upload slot.
        return publish(
          current.root.name,
          async () => {
            const fresh = await uploadRow(actor, input.baseId, input.id);
            return { base: fresh.current.inspection.summary, entry: await commitSession(fresh.current, fresh.row, signal) };
          },
          AbortSignal.any([signal, rootLockWait()]),
        );
      }).catch((error) => {
        if (error instanceof Error && error.message === "operation_busy") throw new FilesError("operation_busy", 409);
        throw error;
      });
    },
    /**
     * A lease to read one file; `intent` `download` (saving it) is the only way a recent entry reads as downloaded, and
     * a `preview` beside the list leaves the recent entries as they are.
     */
    async download(call: UserFilesCall, input: { baseId: string; path: string; intent?: DownloadIntent }): Promise<DownloadLease> {
      const actor = call.actor;
      if (!input.path) throw new FilesError("not_file");
      const remember = input.intent === "download" ? "downloaded" : input.intent !== "preview" && "opened";
      return downloadLease(await authorized(actor, input.baseId, input.path, false), remember);
    },
    /**
     * The bytes a viewer or editor on a Files page reads: the same read right as a download, bounded by what the viewer
     * can show, and served by Cloud itself. A lease would send the page to another origin, which a browser lets it read
     * only where the operator configured CORS on the storage.
     */
    async content(
      call: UserFilesCall,
      input: { baseId: string; path: string; intent?: DownloadIntent },
      signal: AbortSignal,
    ): Promise<ViewedContent> {
      const actor = call.actor;
      if (!input.path) throw new FilesError("not_file");
      const current = await authorized(actor, input.baseId, input.path, false);
      if (current.node.directory) throw new FilesError("not_file");
      const { type, limit } = viewedType(current.relative);
      if (current.node.size > limit) throw new FilesError("preview_too_large", 400);
      const content = await viewedContent(await storedBytes(current, signal), type, limit);
      if (input.intent !== "preview") void rememberRecent(current, "opened");
      return content;
    },
    /**
     * Leases stay path-based: the file ID was checked against the authorized path just before. `remember: false` keeps
     * the person's recent entries as they are, for a GET link that must change nothing.
     */
    async downloadById(call: UserFilesCall, id: string, options: { remember?: boolean } = {}): Promise<DownloadLease> {
      const actor = call.actor;
      return downloadLease(await located(actor, id, false), options.remember === false ? false : "downloaded");
    },
    /** A PDF for the browser's own viewer: the same read right as a download, and only for a PDF by name and content. */
    async inlinePdf(
      call: UserFilesCall,
      input: { baseId: string; path: string },
      signal: AbortSignal,
    ): Promise<{ name: string; length: string | null; body: ReadableStream<Uint8Array> }> {
      const actor = call.actor;
      if (!input.path) throw new FilesError("not_file");
      const current = await authorized(actor, input.baseId, input.path, false);
      const name = current.relative.split("/").at(-1)!;
      if (!isPdfName(name)) throw new FilesError("not_pdf");
      const response = await storedBytes(current, signal);
      return { name, length: response.headers.get("content-length"), body: await pdfBody(response) };
    },
    async saveConfiguration(call: UserFilesCall, input: ConfigurationInput) {
      const actor = call.actor;
      const self = await requireAdmin(actor);
      validateConfiguration(input);
      if (input.freeipa.enabled && !self.availability.freeipaEnabled) throw new FilesError("freeipa_disabled");
      const current = await deps.readConfiguration();
      if (current.unreadable && !input.token) throw new FilesError("configuration_unreadable", 409);
      const next = {
        ...input,
        token: input.token || current.token,
        tokenConfigured: Boolean(input.token || current.token),
        unreadable: false,
      };
      if (input.cloud.enabled || input.freeipa.enabled) {
        if ((input.freeipa.enabled || next.url || next.token) && (!next.url || !next.token)) throw new FilesError("not_configured");
        if (input.cloud.enabled && (!next.url || input.cloud.newStorage === "s3") && (await newLocalRoot(next)) !== S3_ROOT)
          throw new FilesError("not_configured");
        const client = deps.connect(next);
        for (const area of ["cloud", "freeipa"] as const)
          if (input[area].enabled && (area === "freeipa" || next.url)) {
            const root = client.root(input[area].root);
            const info = await root.info();
            if (area === "freeipa" && !info.execution) throw new FilesError("execution_disabled");
            const node = await root.stat(joinPath(input[area].prefix));
            if (!node.directory) throw new FilesError("not_directory");
          }
      }
      await deps.writeConfiguration(input, call);
    },
    async resetConfiguration(call: UserFilesCall): Promise<void> {
      const actor = call.actor;
      await requireAdmin(actor);
      await deps.resetConfiguration(call);
    },
    async admin(
      call: UserFilesCall,
      input: {
        area: Area;
        kind: BaseKind;
        after?: string;
        q?: string;
        status?: InventoryState;
        includeEntries?: "true" | "false";
        view?: "overview" | "directories" | "archive" | "settings" | "shares" | "templates";
      },
    ): Promise<AdminResult> {
      const actor = call.actor;
      const self = await requireAdmin(actor);
      const config = await deps.readConfiguration();
      const { token: _token, ...configuration } = config;
      const output: AdminResult = { configuration, availability: self.availability, root: null, items: [], next: null, issue: null };
      if (input.view === "overview") {
        const progress = await homeProvisioning.page({ area: input.area, pendingOnly: true });
        output.provisioning = HomeProvisioningOverviewSchema.parse({ ...progress, area: input.area, counts: progress.counts[input.area] });
      }
      const freshRoot = input.area === "cloud" && config.cloud.enabled ? await newLocalRoot(config) : config[input.area].root;
      const issue = issueFor(config, input.area, self.availability, freshRoot);
      // Without local Linux accounts Filegate takes no new storage; what is already in the bucket stays manageable.
      if (issue && !(issue === "local_linux_disabled" && (await deps.bindings.anyOn(S3_ROOT)))) {
        output.issue = issue;
        return output;
      }
      // Share the existing HTTP scan budget across every backend request.
      const deadline = Date.now() + 5_000;
      const signal = AbortSignal.timeout(5_000);
      const expired = () => signal.aborted || Date.now() >= deadline;
      const connection = deps.connect(config, signal);
      const root = connection.root(input.area === "cloud" && !config.url ? S3_ROOT : config[input.area].root);
      const rootInfos = new Map<string, RootInfo>();
      const rootInfo = async (target: FilesRoot) => {
        const cached = rootInfos.get(target.name);
        if (cached) return cached;
        const value = await target.info();
        rootInfos.set(target.name, value);
        return value;
      };
      try {
        // Defer a configured legacy root's summary until after the S3 scan. A bucket has no capacity or index to report.
        if (!root.s3 && (input.area !== "cloud" || input.includeEntries === "false")) output.root = rootSummary(await rootInfo(root));
      } catch {
        if (!signal.aborted) output.issue = "unavailable";
        if (input.area !== "cloud" && !signal.aborted) return output;
      }
      if (input.includeEntries === "false") return output;
      // Display names are presentation only; one batched lookup per identity page keeps search on them cheap.
      const names = new Map<string, string | undefined>();
      const resolveNames = async (ids: string[]) => {
        const missing = [...new Set(ids)].filter((id) => !names.has(id));
        if (missing.length === 0) return;
        const principal = (id: string): Principal =>
          input.kind === "users" ? { type: "user", userId: id } : { type: "group", groupId: id };
        for (const resolved of await deps.displayNames(missing.map((id) => ({ id, principal: principal(id) }))))
          names.set(resolved.id, resolved.displayName);
      };
      const matchesSearch = (name: string, path: string, identityId: string | null) =>
        !input.q ||
        `${name} ${(identityId && names.get(identityId)) || ""} ${path}`.toLocaleLowerCase().includes(input.q.toLocaleLowerCase());
      const include = (item: InventoryEntry) => {
        if (input.status && item.status !== input.status) return;
        if (!matchesSearch(item.name, item.path, item.identityId)) return;
        output.items.push(item);
      };
      const entry = async (
        name: string,
        identityId: string | null,
        knownCandidate: Candidate | null,
        scan?: { root: FilesRoot; conflict: boolean },
        location?: Pick<InventoryEntry, "backend">,
      ): Promise<InventoryEntry> => {
        const filesystemRoot = scan?.root;
        const path = joinPath(
          config[input.area].prefix,
          input.kind === "users" ? config[input.area].homes : config[input.area].groups,
          name,
        );
        const candidates = knownCandidate
          ? await deps.bindings.find(knownCandidate)
          : await sql<Binding[]>`SELECT * FROM filesv2.bases
              WHERE superseded_at IS NULL AND area=${input.area} AND kind=${input.kind} AND identity_name=${name} LIMIT 2`;
        const bound =
          candidates.find((binding) => (filesystemRoot ? binding.root === filesystemRoot.name : binding.identity_id === identityId)) ??
          candidates[0];
        const legacyNode =
          input.area === "cloud" && knownCandidate && !bound && config.url
            ? await root.stat(path).catch((error: unknown) => {
                if (error instanceof FilegateError && error.status === 404) return null;
                throw error;
              })
            : null;
        const entryRoot =
          filesystemRoot ??
          (bound?.root === S3_ROOT || (freshRoot === S3_ROOT && !bound && knownCandidate && !legacyNode) ? connection.root(S3_ROOT) : root);
        const backend = entryRoot.s3 ? "s3" : "filegate";
        if (location) location.backend = backend;
        if (knownCandidate && entryRoot.s3) {
          knownCandidate.root = S3_ROOT;
          if (bound) {
            knownCandidate.uid_number = bound.uid_number;
            knownCandidate.gid_number = bound.gid_number;
          }
        }
        const binding = await deps.bindings.path(entryRoot.name, path);
        const entryInfo = await rootInfo(entryRoot);
        const proof = await deps.identities.reconcile(actor, {
          kind: input.kind,
          provider: areaProvider(input.area),
          name,
          identityId: binding?.identity_id,
          signal,
        });
        // Reconciliation can return unknown after cancellation; that row still needs inspection on the next page.
        signal.throwIfAborted();
        const node =
          legacyNode ??
          (await entryRoot.stat(path).catch((error) => {
            if (error instanceof FilegateError && error.status === 404) return null;
            throw error;
          }));
        const identityEligible =
          proof.state === "present" &&
          (entryRoot.s3 && input.kind === "groups" ? proof.identity.id === identityId && !proof.personal : proof.eligible);
        let status: InventoryState = node ? "unassigned" : "missing";
        let reason: string | null = null;
        if (proof.state === "unknown") {
          status = "unknown";
          reason = "identity_unknown";
        } else if (proof.state === "absent") {
          status = node ? "orphaned" : "missing";
          reason = "identity_missing";
        } else if (binding && proof.identity.id !== null && binding.identity_id !== proof.identity.id) {
          status = "conflict";
          reason = "binding_conflict";
        } else if (!identityEligible) {
          status = input.area === "freeipa" ? "unknown" : node ? "orphaned" : "missing";
          reason = "identity_ineligible";
        } else if (node && !node.directory) {
          status = "conflict";
          reason = "not_directory";
        } else if (
          node &&
          input.area === "freeipa" &&
          (node.gid !== proof.identity.gidNumber || (input.kind === "users" && node.uid !== proof.identity.uidNumber))
        ) {
          status = "conflict";
          reason = "ownership_mismatch";
        } else if (knownCandidate) {
          const checked = await inspect(entryRoot, knownCandidate, entryInfo, config.url, actor, false, call);
          status = checked.summary.status;
          reason = checked.summary.reason;
        } else if (node && proof.state === "present") {
          status = "existing";
          reason = null;
        }
        if (binding && status !== "conflict" && ["retired", "archived", "deleted"].includes(binding.lifecycle)) {
          status = "retired";
          reason = "retired";
        }
        if (!binding && status !== "conflict" && (await operations.retiredPath(entryRoot.name, path))) {
          status = "retired";
          reason = "retired";
        }
        if (node?.directory && proof.state !== "unknown" && proof.personal && status !== "conflict") {
          status = "legacy";
          reason = "legacy_personal_group";
        }
        const pending = await operations.pendingWithin(entryRoot.name, path);
        // An interrupted deletion that never began refuses a changed directory; confirming the one of now takes its place.
        const renewable =
          status !== "conflict" &&
          pending?.action === "delete" &&
          pending.source === path &&
          pending.receipt === null &&
          (entryRoot.s3 || !pending.effect_started);
        if (pending) {
          if (status === "legacy") reason = pending.action === "archive" ? "legacy_personal_group_pending" : "operation_pending";
          else {
            status = "unknown";
            reason = "operation_pending";
          }
        }
        // A scan describes this backend's path; its own binding is never a backend conflict.
        const backendConflict = Boolean(
          scan?.conflict || (filesystemRoot && candidates.some((binding) => binding.root !== entryRoot.name)),
        );
        if (backendConflict) {
          status = "conflict";
          reason = "binding_conflict";
        }
        // The current admin targets resolve S3 through a binding. An unbound S3 scan row
        // has no unambiguous action target, so expose it for inspection only.
        const actionTarget = !backendConflict && (!filesystemRoot?.s3 || binding !== null);
        const manageable = actionTarget && (entryRoot.s3 || input.area !== "cloud" || self.availability.localLinuxEnabled);
        const safe = manageable && !pending && proof.state !== "unknown" && status !== "conflict";
        const adopt = input.area === "cloud" && status === "unassigned" && identityId !== null;
        signal.throwIfAborted();
        return {
          backend,
          area: input.area,
          kind: input.kind,
          identityId,
          name,
          displayName: null,
          path,
          status,
          reason,
          baseId: binding?.id ?? null,
          operationId: actionTarget ? (pending?.id ?? null) : null,
          uid: node?.uid ?? null,
          gid: node?.gid ?? null,
          locationKey: storageLocationKey(config, entryRoot.name, path, binding?.id),
          ...(node ? shownEntry(node) : {}),
          actions: {
            create: manageable && status === "missing" && identityId !== null && proof.state === "present" && identityEligible,
            adopt: manageable && adopt,
            archive: Boolean(node?.directory && safe && binding?.lifecycle !== "archived" && binding?.lifecycle !== "deleted"),
            browse: manageable && Boolean(node?.directory),
            delete: Boolean(node && (safe || (renewable && manageable && proof.state !== "unknown"))),
            retire: binding !== null && binding.lifecycle === "active" && safe,
          },
        };
      };
      // Fill a filtered page across both sources within the scan budget.
      // The cursor records every consumed row,
      // including filtered rows, so empty partial scans still make progress.
      let cursor: string | null = input.after ?? "";
      const firstFilesystem = input.area === "cloud" ? "s3:" : "fs:";
      while (cursor !== null && output.items.length < PAGE_SIZE && !expired()) {
        if (!cursor?.startsWith("fs:") && !cursor?.startsWith("s3:")) {
          const page: AccountIdentityPage<AccountIdentityUser | AccountIdentityGroup> =
            input.kind === "users"
              ? await deps.identities.inventory(actor, { kind: "users", provider: areaProvider(input.area), after: cursor || undefined })
              : await deps.identities.inventory(actor, { kind: "groups", provider: areaProvider(input.area), after: cursor || undefined });
          if (page.items.length === 0) cursor = page.nextCursor ?? firstFilesystem;
          const eligible = (identity: AccountIdentityUser | AccountIdentityGroup) =>
            !(
              ("gidNumber" in identity && freshRoot !== S3_ROOT && identity.gidNumber === null) ||
              ("profile" in identity && identity.profile !== "user")
            );
          await resolveNames(page.items.filter(eligible).map((identity) => identity.id));
          for (const [index, identity] of page.items.entries()) {
            if (expired() || output.items.length >= PAGE_SIZE) break;
            const nextCursor = index === page.items.length - 1 ? (page.nextCursor ?? firstFilesystem) : identity.id;
            if (!eligible(identity)) {
              cursor = nextCursor;
              continue;
            }
            const item = candidate(
              config,
              input.area,
              input.kind,
              "username" in identity
                ? {
                    id: identity.id,
                    name: identity.username,
                    uid: input.area === "freeipa" ? (identity.posix?.uidNumber ?? null) : null,
                    gid: input.area === "freeipa" ? (identity.posix?.primaryGidNumber ?? null) : null,
                  }
                : { id: identity.id, name: identity.name, uid: null, gid: identity.gidNumber },
            );
            if (!matchesSearch(item.name, item.path, item.identity_id)) {
              cursor = nextCursor;
              continue;
            }
            const location: Pick<InventoryEntry, "backend"> = { backend: null };
            try {
              include(await entry(item.name, item.identity_id, item, undefined, location));
            } catch {
              if (signal.aborted) break;
              include({
                backend: location.backend,
                area: input.area,
                kind: input.kind,
                identityId: item.identity_id,
                name: item.name,
                displayName: null,
                path: item.path,
                status: "unknown",
                reason: "unavailable",
                baseId: null,
                operationId: null,
                uid: null,
                gid: null,
                actions: { create: false, adopt: false, archive: false, browse: false, delete: false, retire: false },
              });
            }
            cursor = nextCursor;
          }
          continue;
        }
        const source: "s3:" | "fs:" = cursor!.startsWith("s3:") ? "s3:" : "fs:";
        if (source === "s3:" && input.area !== "cloud") throw new FilesError("invalid_cursor");
        const scanRoot: FilesRoot = source === "s3:" ? connection.root(S3_ROOT) : root;
        const nextSource: "fs:" | null = source === "s3:" && config.url ? "fs:" : null;
        const [after, offset] = readFilesystemCursor(cursor);
        const parent = joinPath(config[input.area].prefix, input.kind === "users" ? config[input.area].homes : config[input.area].groups);
        try {
          const page: Page = await scanRoot.list(parent, { limit: PAGE_SIZE, after: after ?? undefined });
          if (page.items.length <= offset) cursor = page.next ? writeFilesystemCursor(page.next, 0, source) : nextSource;
          for (let index = offset; index < page.items.length; index++) {
            if (expired() || output.items.length >= PAGE_SIZE) break;
            const node = page.items[index]!;
            if (!node.path.startsWith(`${parent}/`) || node.path.slice(parent.length + 1).includes("/"))
              throw new FilesError("unavailable", 503);
            const name = node.path.slice(parent.length + 1);
            const nextCursor: string | null =
              index === page.items.length - 1
                ? page.next
                  ? writeFilesystemCursor(page.next, 0, source)
                  : nextSource
                : writeFilesystemCursor(after, index + 1, source);
            const bound = await deps.bindings.path(scanRoot.name, node.path);
            if (bound && (await machineStorage.owner(bound.id))) {
              if (expired()) break;
              cursor = nextCursor;
              continue;
            }
            // A retired storage that was created again elsewhere leaves its directory here, for the operator to keep or remove.
            const former = bound ? null : await deps.bindings.retiredHere(scanRoot.name, node.path);
            if (former) {
              if (expired()) break;
              await resolveNames([former.identity_id]);
              if (!(await machineStorage.owner(former.id)))
                include({
                  backend: scanRoot.s3 ? "s3" : "filegate",
                  area: input.area,
                  kind: input.kind,
                  identityId: former.identity_id,
                  name,
                  displayName: null,
                  path: node.path,
                  status: "retired",
                  reason: "superseded",
                  baseId: former.id,
                  operationId: null,
                  uid: node.uid ?? null,
                  gid: node.gid ?? null,
                  actions: { create: false, adopt: false, archive: false, browse: false, delete: false, retire: false },
                });
              cursor = nextCursor;
              continue;
            }
            if (expired()) break;
            if (!matchesSearch(name, node.path, null)) {
              cursor = nextCursor;
              continue;
            }
            const known =
              input.kind === "users"
                ? await deps.identities.inventory(actor, { kind: "users", provider: areaProvider(input.area), name })
                : await deps.identities.inventory(actor, { kind: "groups", provider: areaProvider(input.area), name });
            if (expired()) break;
            const identity = known.items[0];
            // Identity rows already inspected their selected backend; a second backend's
            // path must remain visible, including an S3 path beside a Filegate binding.
            const otherBackend =
              identity && input.area === "cloud"
                ? await deps.bindings.find(
                    candidate(config, input.area, input.kind, {
                      id: identity.id,
                      name,
                      uid: null,
                      gid: "gidNumber" in identity ? identity.gidNumber : null,
                    }),
                  )
                : [];
            const selectedBinding = otherBackend.find((binding) => binding.identity_id === identity?.id) ?? otherBackend[0];
            const legacyNode =
              identity && scanRoot.s3 && !otherBackend.length && config.url
                ? await root.stat(node.path).catch((error: unknown) => {
                    if (error instanceof FilegateError && error.status === 404) return null;
                    throw error;
                  })
                : null;
            if (expired()) break;
            if (
              (selectedBinding && selectedBinding.root !== scanRoot.name) ||
              legacyNode ||
              !identity ||
              !(
                ("profile" in identity && identity.profile === "user") ||
                ("gidNumber" in identity && (freshRoot === S3_ROOT || identity.gidNumber !== null))
              )
            )
              include(await entry(name, identity?.id ?? null, null, { root: scanRoot, conflict: Boolean(legacyNode) }));
            cursor = nextCursor;
          }
        } catch (error) {
          if (signal.aborted) break;
          if (error instanceof FilegateError && error.status === 404) cursor = nextSource;
          else {
            output.issue = "unavailable";
            break;
          }
        }
      }
      output.next = cursor;
      const cachedRootInfo = root.s3 ? undefined : rootInfos.get(root.name);
      if (!output.root && cachedRootInfo) output.root = rootSummary(cachedRootInfo);
      if (!root.s3 && !output.root && !output.issue && !expired()) {
        try {
          output.root = rootSummary(await rootInfo(root));
        } catch {
          if (!signal.aborted) output.issue = "unavailable";
        }
      }
      // Filesystem-only rows with an ineligible identity were not part of an identity page.
      await resolveNames(output.items.flatMap((item) => (item.identityId ? [item.identityId] : [])));
      for (const item of output.items) item.displayName = (item.identityId && names.get(item.identityId)) || null;
      return output;
    },
    /**
     * The storage of a local account, a local group or a machine account that an administrator is about to fill. It is
     * created where new storage goes when it does not exist, also after the earlier one was retired.
     */
    async prepareStorage(call: UserFilesCall, input: { area: Area; kind: BaseKind; name: string }): Promise<PreparedStorage> {
      const actor = call.actor;
      await requireAdmin(actor);
      if (input.area !== "cloud") throw new FilesError("admin_upload_linux", 400);
      const machineId = input.kind === "users" ? machineStorageOwnerId(input.name) : null;
      let identityId = machineId;
      if (!identityId) {
        const page =
          input.kind === "users"
            ? await deps.identities.inventory(actor, { kind: "users", provider: "local", name: input.name })
            : await deps.identities.inventory(actor, { kind: "groups", provider: "local", name: input.name });
        identityId = page.items[0]?.id ?? null;
      }
      if (!identityId) throw new FilesError("identity_not_found", 404);
      const baseId = `cloud:${input.kind}:${identityId}`;
      const before = await deps.bindings.current("cloud", input.kind, identityId);
      const existing =
        before?.lifecycle === "active"
          ? await administeredBase(actor, baseId).catch((error: unknown) => {
              // An interrupted creation left the claim without its directory; creating it again finishes that.
              if (error instanceof FilesError && error.code === "not_found") return null;
              throw error;
            })
          : null;
      if (!existing) {
        if (machineId) await this.createMachineStorage(call, { ownerId: machineId, area: "cloud" });
        else {
          const operation = await lifecycle.provision(call, { area: "cloud", kind: input.kind, identityId }, { again: true });
          if (operation.state !== "complete") throw new FilesError("operation_pending", 409);
        }
      }
      const { inspection, root } = existing ?? (await administeredBase(actor, baseId));
      return {
        base: inspection.summary,
        backend: root.s3 ? "s3" : "filegate",
        created: !existing,
        machine: machineId !== null,
      };
    },
    adminFolders: (call: UserFilesCall, input: { baseId: string; paths: string[] }) =>
      createFolders(call, { paths: input.paths, dryRun: false }, () => administeredBase(call.actor, input.baseId)),
    /** SHA-256 of stored content, read back from the storage, so a client can prove that both sides hold the same bytes. */
    async storedChecksums(
      call: UserFilesCall,
      input: { baseId: string; items: { path: string; offset: number; length: number }[] },
      signal: AbortSignal,
    ): Promise<{ items: StoredChecksum[] }> {
      const base = await administeredBase(call.actor, input.baseId);
      const items: StoredChecksum[] = [];
      for (let index = 0; index < input.items.length; index += 4)
        items.push(...(await Promise.all(input.items.slice(index, index + 4).map((item) => storedChecksum(base, item, signal)))));
      return { items };
    },
    async adminUpload(call: UserFilesCall, input: UploadRequest & { baseId: string }): Promise<UploadSession> {
      checkUploadRequest(input);
      const base = await administeredBase(call.actor, input.baseId);
      const current = await writableParent(call.actor, input.baseId, input.path, base);
      return withoutLease(await reserveUpload(call, input, current, true));
    },
    async adminUploadLease(call: UserFilesCall, input: { baseId: string; id: string }): Promise<UploadSession> {
      const { row, current } = await uploadRow(call.actor, input.baseId, input.id, true);
      const session = await openUpload(current, row);
      if (session.state !== "open") throw new FilesError("upload_closed", 409);
      return withoutLease(session);
    },
    async adminUploadStatus(call: UserFilesCall, input: { baseId: string; id: string }) {
      const { row, current } = await uploadRow(call.actor, input.baseId, input.id, true);
      const session = await privateReceipt(current.root, row, uploadSessionId(row)!);
      checkUploadSession(current, row, session);
      return segmentStatus(session);
    },
    async adminUploadSegments(call: UserFilesCall, input: { baseId: string; id: string; after: number; limit: number }) {
      const { row, current } = await uploadRow(call.actor, input.baseId, input.id, true);
      return current.root.sessionSegments(uploadSessionId(row)!, input.after, input.limit);
    },
    /** One part of an upload of the administration. The bytes pass through Cloud, which checks the role before it takes them. */
    async adminUploadSegment(call: UserFilesCall, input: { baseId: string; id: string; index: number }, request: Request) {
      const { row, current } = await uploadRow(call.actor, input.baseId, input.id, true);
      const session = await openUpload(current, row);
      const sessionId = uploadSessionId(row);
      if (session.state !== "open" || !session.url || !sessionId) throw new FilesError("upload_closed", 409);
      const start = input.index * session.chunkSize;
      if (start >= row.size) throw new FilesError("invalid_size");
      const lease = { url: session.url, expires: session.expires, operations: ["write" as const] };
      await withSegmentBody(request, input.index, Math.min(session.chunkSize, row.size - start), async (bytes) => {
        if (current.root.s3) await current.root.writeSegment(sessionId, input.index, bytes, request.signal);
        else
          await deps
            .connect(current.state.config)
            .directSession(lease)
            .put(input.index, new Blob([bytes]), request.signal);
      });
      return segmentStatus(await privateReceipt(current.root, row, sessionId));
    },
    adminCommitUpload: (call: UserFilesCall, input: { baseId: string; id: string }) => commitUploadRow(call, input, true),
    adminAbortUpload: (call: UserFilesCall, input: { baseId: string; id: string }) => abortUploadRow(call, input, true),
    async adopt(call: UserFilesCall, input: { area: Area; kind: BaseKind; identityId: string }) {
      const actor = call.actor;
      const self = await requireAdmin(actor);
      const config = await deps.readConfiguration();
      const issue = issueFor(config, input.area, self.availability);
      if (issue) throw new FilesError(issue, 403);
      // Filled using public filtered inventory, never application reads of auth tables.
      const page =
        input.kind === "users"
          ? await deps.identities.inventory(actor, { kind: "users", provider: areaProvider(input.area), id: input.identityId })
          : await deps.identities.inventory(actor, { kind: "groups", provider: areaProvider(input.area), id: input.identityId });
      const identity = page.items.find((item) => item.id === input.identityId);
      if (!identity || ("gidNumber" in identity && identity.gidNumber === null) || ("profile" in identity && identity.profile !== "user"))
        throw new FilesError("not_found", 404);
      const item = candidate(
        config,
        input.area,
        input.kind,
        "username" in identity
          ? {
              id: identity.id,
              name: identity.username,
              uid: input.area === "freeipa" ? (identity.posix?.uidNumber ?? null) : null,
              gid: input.area === "freeipa" ? (identity.posix?.primaryGidNumber ?? null) : null,
            }
          : { id: identity.id, name: identity.name, uid: null, gid: identity.gidNumber },
      );
      if (input.area === "cloud") item.otherRoot = S3_ROOT;
      const root = deps.connect(config).root(item.root);
      return publish(item.root, async () => {
        const result = await inspect(root, item, await root.info(), config.url, actor, true, call);
        if (result.summary.status !== "existing") throw new FilesError(result.summary.reason ?? "binding_conflict", 409);
        return result.summary;
      });
    },
  };
}
export const filesService = createFilesService();
