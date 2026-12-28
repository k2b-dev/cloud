import { randomUUID } from "node:crypto";
import { lazySync, redis, sql } from "@k2b/cloud";
import {
  createRuntimeLifecycle,
  createRuntimeTaskTracker,
  databaseFailure,
  errorText,
  logger,
  stopRuntimeJobs,
  stopRuntimeResources,
  trace,
} from "@k2b/cloud/services";
import { toPgTextArray, toPgUuidArray } from "@k2b/cloud/services/postgres";
import type { JobContext, JobFailureDecision, Worker } from "@k2b/sync";
import { z } from "zod";
import { publishMessageReceived } from "../app-events";
import { withShortIdDb } from "../lib/short-id";
import { truncateUtf8 } from "../lib/utf8";
import { buildRuntimeHistoryIndexes } from "../migrate";
import { isStorableMessageAddress, normalizeEmailAddress } from "./address-normalization";
import { cleanupPublicAttachmentLinks } from "./attachment-links";
import { type BindingRediscoveryResult, rediscoverProviderBinding } from "./bindings";
import { collectMailObjects, MAIL_STORAGE_UNAVAILABLE } from "./blob-objects";
import { runMailTransferBatch } from "./blob-transfer";
import { sha256Json } from "./canonical";
import { releaseDueSnoozes } from "./collaboration";
import type { ConnectorEnvelope, FlagChange, ProjectionEnvelope } from "./connectors";
import { imapSmtpConnector } from "./connectors";
import { closeReusableImapSessions } from "./connectors/imap-smtp";
import { readJmapEmailBlobs } from "./connectors/jmap";
import type { JmapTransportDependencies } from "./connectors/jmap-transport";
import { keepLastKeptPlacements, retireKeptCopyPlacements } from "./conversation-keep-rules";
import { isAutomaticSubmission } from "./conversation-work-state";
import { databaseErrorFacts, isPermanentDataError } from "./database-errors";
import { retryPendingDraftSendCloses } from "./draft-document-send";
import { draftDocumentSnapshots } from "./draft-document-snapshots";
import {
  enqueueDraftImports,
  enqueueDraftProjectionSnapshot,
  recordDraftFolderSyncInTransaction,
  startDraftProjectionRuntime,
  stopDraftProjectionRuntime,
  submitDueDraftProjectionWork,
} from "./draft-provider-projection";
import { deleteAbandonedDraftAttachmentUploads } from "./draft-uploads";
import { resolveMailExecution } from "./execution";
import {
  addDueFolders,
  claimFolderCheck,
  closeFolderCheck,
  dropDueFolder,
  dropDueFolders,
  dueFolderCount,
  finishDueFolder,
  nextFolderDueSince,
  noteFolderCheckWait,
  takeDueFolder,
} from "./folder-check-queue";
import {
  type FolderPlace,
  folderPlaceWithin,
  startInboxCheck,
  tryFolderPlace,
  waitForFolderPlace,
  waitForInboxChecks,
} from "./folder-places";
import { isAllMailFolder, isInboxFolder, isSentFolder, isTrashOrJunkFolder } from "./follow-up-scope";
import {
  advanceHydrationProbe,
  directHydrationPrefixQuery,
  HYDRATION_BATCH_SIZE,
  HYDRATION_PROBE_SIZE,
  type HydrationProbe,
  hydrationCandidatesQuery,
  hydrationPosition,
  hydrationProbeTurn,
  imapHydrationCandidatesQuery,
} from "./hydration-candidates";
import {
  beginMailboxHydration,
  finishMailboxHydration,
  publishPendingHydrationWork,
  recordHydrationBatchTime,
  recordHydrationLeaseWait,
  requestMailboxHydration,
} from "./hydration-work";
import { loadJmapAccountAccess } from "./jmap-account-access";
import { extendJmapCooldown, type JmapAccountFailureContext, jmapCooldownMs, recordJmapAccountFailure } from "./jmap-account-failure";
import { classifyJmapFailure } from "./jmap-failure";
import { classifyJmapSourceFailure, endsJmapBatch, hydrateJmapSource } from "./jmap-hydration";
import { withLeaseHeartbeat } from "./lease-heartbeat";
import { enqueueMailInvalidation, mailLive } from "./live";
import { mailScheduler } from "./mail-scheduler";
import { deleteUnusedMailboxLogoVersions } from "./mailbox-logos";
import { assertMailboxTransportFence, loadMailboxTransportFence } from "./mailbox-transport-fence";
import { deleteAbandonedBlobUploads, deleteOrphanedBlobs } from "./message-blobs";
import {
  hydrateMessageFromSource,
  JMAP_HYDRATION_INTERRUPTED,
  recordMissingMessageSources,
  releaseExpiredHydrationClaims,
} from "./message-hydration";
import { parseMessageProtocolFacts } from "./message-protocol";
import { hasReplySubjectPrefix, normalizeMailSubject, REPLY_SUBJECT_PREFIX_PATTERN } from "./message-threading";
import { reopenUnprovenSendWithSentCopy } from "./outbound-message-projection";
import { loadProviderConnectionRuntimeSnapshot } from "./provider-connections";
import { isProviderAuthenticationFailure, providerErrorCode, providerErrorMessage } from "./provider-errors";
import { providerMessageLookupQuery } from "./provider-message-lookup";
import {
  acquireProviderLease,
  FOLDER_CHECK_WAITER_PREFIX,
  keepProviderLeaseTurn,
  leaveProviderLeaseLine,
  MAIL_PROVIDER_JOB_CONCURRENCY,
  mailProviderOperationMutex,
  onParkedProviderWaiterWake,
  type ProviderLeasePriority,
  placeInProviderLeaseLine,
  probesProvider,
  providerBreakerOpenForMs,
  providerBusyRetryAfterMs,
  providerLeaseGoesToCommand,
  providerLeaseWaitedFor,
  providerLeaseWaitedForByOtherWork,
  providerLeaseWaiterCount,
  providerLeaseWaiterWoken,
  providerProbeFree,
  recordProviderFailure,
  recordProviderReachable,
  recordProviderTurn,
  releaseProviderLease,
  stepOutOfProviderLeaseLine,
  wakeFreeProviderLease,
  wakeParkedProviderWaiter,
} from "./provider-operation-lock";
import { waitForMailProviderSlot } from "./provider-pacer";
import { cleanupMailRuntimeHistory } from "./runtime-history-retention";
import { reconcileMailStorageUsage } from "./storage-observability";
import {
  countFolderBatch,
  countFolderSyncTrigger,
  type FolderSyncTrigger,
  startFolderSyncActivityReport,
  stopFolderSyncActivityReport,
} from "./sync-activity";
import { closeSyncClaim, recordSyncSuccess } from "./sync-history";

const log = logger("mail:sync");
const ENVELOPE_BATCH_SIZE = 200;
const AUTOMATIC_CONVERSATION_CANDIDATES = 10;
const FLAG_WINDOW_SIZE = 5_000;
const RECONCILE_WINDOW_SIZE = 5_000;
export const SYNC_LEASE_MS = 2 * 60_000;
/** How often a turn that holds the provider lease renews it and its job's lease. */
export const SYNC_LEASE_HEARTBEAT_MS = 30_000;
// A folder batch looks this often whether that time has passed. At the worst it renews a lease 40
// seconds after the last time, with 80 of its 120 seconds left for a slow answer or a busy process.
const SYNC_LEASE_LOOK_MS = 10_000;
const syncTasks = createRuntimeTaskTracker();

type EnvelopeCursor = {
  version: 1;
  uidValidity: string;
  highestSeenUid: number;
  backfillNextHigh: number | null;
  backfillComplete: boolean;
  incrementalTargetHigh: number | null;
  incrementalNextHigh: number | null;
  highestModseq: string | null;
  flagTargetModseq: string | null;
  flagNextLow: number | null;
  flagMaxUid: number | null;
  reconcileNextLow: number | null;
  lastFullReconcileAt: string | null;
  // The fields below arrived after the first cursors were stored, so a stored cursor can lack them.
  /** High UID of the next newest-first reconcile window below the newest one; null starts again at the newest message. */
  sweepNextHigh?: number | null;
  /** The next batch continues with the older window at sweepNextHigh; see fetchReconcileStep. */
  sweepOlderDue?: boolean;
  /** The folder's message count shows that messages left it; the newest-first windows look for them. */
  vanishedSearch?: boolean;
  /** The current search retired a message; see checkVanishedMessages. */
  searchRetired?: boolean;
  /** Live local UIDs plus uncounted remote messages minus STATUS MESSAGES while nothing is missing; 0 on a consistent server. */
  countOffset?: number;
  /** Remote messages the local count leaves out: outside Drafts, the drafts Mail never imports. */
  remoteUncounted?: number;
  /** STATUS MESSAGES of the latest batch after which Mail held every UID it covers, up to highestSeenUid. */
  countedMessages?: number | null;
};

type FolderSyncRow = {
  folder_id: string;
  mailbox_id: string;
  remote_resource_id: string;
  sync_generation: string | number;
  envelope_cursor: EnvelopeCursor | string;
  role: string;
  /** The mailbox's Drafts folder: the one configured for drafts, else the provider's. */
  is_drafts: boolean;
};

type FenceClaim = {
  token: number;
  generation: number;
  runId: string;
};

type SyncBatchResult = {
  hasMore: boolean;
  /**
   * New mail or flag changes still wait for the next batch, so it ranks as a folder sync;
   * otherwise only older mail or reconciliation windows remain.
   */
  syncPending: boolean;
  imported: number;
  uidValidityReset: boolean;
  draftImportsQueued: number;
  draftExportsQueued: number;
  flagsUpdated: number;
  removed: number;
  /** The folder's STATUS showed nothing new, so the batch ended without a commit. */
  unchanged?: boolean;
};

const emptyBatch = (): SyncBatchResult => ({
  hasMore: false,
  syncPending: false,
  imported: 0,
  uidValidityReset: false,
  draftImportsQueued: 0,
  draftExportsQueued: 0,
  flagsUpdated: 0,
  removed: 0,
});

type SyncLock = NonNullable<Awaited<ReturnType<ReturnType<typeof mailProviderOperationMutex>["acquire"]>>>;

const hydrationJobKey = (input: HydrationInput): string =>
  "mailboxId" in input ? `mailbox:${input.mailboxId}${input.generation ? `:${input.generation}` : ""}` : `message:${input.messageId}`;

const retryAfterMs = (error: unknown, fallback: number): number => {
  const value = Number((error as { retryAfterMs?: unknown } | null)?.retryAfterMs);
  return Number.isFinite(value) && value > 0 ? Math.max(1_000, Math.min(value, 60_000)) : fallback;
};

export const extendSyncLease = async (lock: SyncLock, phase: string): Promise<void> => {
  if (await mailProviderOperationMutex().extend(lock, { ttlMs: SYNC_LEASE_MS })) return;
  throw Object.assign(new Error(`Mail sync lease was lost ${phase}`), { code: "SYNC_LEASE_LOST" });
};

/** A provider lease and the delivery of the job that holds it, renewed together. */
type HeldSyncLease = {
  lock: SyncLock;
  /**
   * Proves that the lease is still this job's before the next step. A lease confirmed less than
   * SYNC_LEASE_HEARTBEAT_MS ago needs no write: nobody else can take it before it runs out. An
   * older one is renewed, and the step fails when another process took the mailbox over.
   */
  confirm: (phase: string) => Promise<void>;
};

const leaseClock = () => ({ wall: Date.now(), steady: performance.now() });
// The longer of both: a machine that was suspended may stop the steady clock, and the wall clock
// can be set back.
const heldForMs = (since: ReturnType<typeof leaseClock>): number => Math.max(Date.now() - since.wall, performance.now() - since.steady);

/** `askedAt` is read before the lease is asked for, so its age is never counted too low. */
const holdSyncLease = (lock: SyncLock, askedAt: ReturnType<typeof leaseClock>, jobHeartbeat: () => Promise<void>): HeldSyncLease => {
  let confirmedAt = askedAt;
  let renewal: Promise<void> | null = null;
  const renew = async (phase: string): Promise<void> => {
    const startedAt = leaseClock();
    await extendSyncLease(lock, phase);
    try {
      await jobHeartbeat();
    } catch (cause) {
      throw Object.assign(new Error("Mail sync job lease was lost during background work"), { code: "SYNC_JOB_LEASE_LOST", cause });
    }
    confirmedAt = startedAt;
  };
  return {
    lock,
    confirm: async (phase) => {
      if (heldForMs(confirmedAt) < SYNC_LEASE_HEARTBEAT_MS) return;
      renewal ??= renew(phase).finally(() => {
        renewal = null;
      });
      await renewal;
    },
  };
};

const loadResolvedRuntimeSnapshot = async (connectionId: string, secretRevision: number | null) => {
  if (secretRevision == null)
    throw Object.assign(new Error("Resolved provider credential revision is missing"), { code: "CREDENTIAL_REVISION_MISSING" });
  const snapshot = await loadProviderConnectionRuntimeSnapshot(connectionId);
  if (snapshot.secretRevision !== secretRevision) {
    throw Object.assign(new Error("Provider credentials changed after binding selection"), { code: "CREDENTIAL_REVISION_CHANGED" });
  }
  return snapshot;
};

const loadResolvedRuntime = async (connectionId: string, secretRevision: number | null) =>
  (await loadResolvedRuntimeSnapshot(connectionId, secretRevision)).runtime;

const parseCursor = (value: EnvelopeCursor | string): EnvelopeCursor | null => {
  const parsed = typeof value === "string" ? (JSON.parse(value) as Partial<EnvelopeCursor>) : value;
  return parsed?.version === 1 ? (parsed as EnvelopeCursor) : null;
};

const initialCursor = (uidValidity: string, currentHighUid: number, highestModseq: string | null): EnvelopeCursor => ({
  version: 1,
  uidValidity,
  highestSeenUid: currentHighUid,
  backfillNextHigh: currentHighUid > 0 ? currentHighUid : null,
  backfillComplete: currentHighUid === 0,
  incrementalTargetHigh: null,
  incrementalNextHigh: null,
  highestModseq,
  flagTargetModseq: null,
  flagNextLow: null,
  flagMaxUid: null,
  reconcileNextLow: null,
  lastFullReconcileAt: null,
  sweepNextHigh: null,
  vanishedSearch: false,
  countOffset: 0,
  remoteUncounted: 0,
  countedMessages: null,
});

// `degraded` only records a failed sync whose binding and credentials stayed
// valid, so the next attempt may claim the resource and its committed batch
// makes it active again. `pending`, `paused`, and `connection_required` stay
// excluded, and the mailbox and binding checks still fence pause, credential
// changes, and revocation.
// A quiet commit releases the claim without writing diagnostic history.
export const claimFence = async (
  resourceId: string,
  bindingId: string,
  kind: string,
  folderId?: string,
  db: typeof sql = sql,
): Promise<FenceClaim> =>
  db.begin(async (tx) => {
    const runId = randomUUID();
    const [resource] = await tx<{ token: string | number; generation: string | number }[]>`
      UPDATE mail.remote_resources resource
      SET current_fence_token = resource.current_fence_token + 1,
        sync_run_id = ${runId}::uuid, sync_run_binding_id = ${bindingId}::uuid, sync_run_kind = ${kind},
        sync_run_folder_id = ${folderId ?? null}::uuid, sync_run_started_at = now()
      FROM mail.mailboxes mailbox
      WHERE resource.id = ${resourceId}::uuid
        AND mailbox.id = resource.mailbox_id
        AND resource.status IN ('active', 'degraded')
        AND mailbox.sync_enabled = true
        AND mailbox.deleted_at IS NULL
        AND EXISTS (
          SELECT 1
          FROM mail.provider_bindings binding
          JOIN mail.provider_connections connection ON connection.id = binding.connection_id
          WHERE binding.id = ${bindingId}::uuid
            AND binding.remote_resource_id = resource.id
            AND binding.state = 'active'
            AND binding.verified_scope_fingerprint = resource.scope_fingerprint
            AND binding.verified_secret_revision = connection.secret_revision
            AND connection.status = 'active'
            AND connection.encrypted_secret IS NOT NULL
        )
      RETURNING resource.current_fence_token AS token, resource.sync_generation AS generation
    `;
    if (!resource)
      throw Object.assign(new Error("Mailbox transport changed before sync fence claim"), { code: "MAILBOX_TRANSPORT_CHANGED" });
    // A worker still on the previous release can have left a running row.
    await tx`
      UPDATE mail.sync_runs
      SET state = 'stale_fence', finished_at = now(), error_code = 'STALE_SYNC_FENCE'
      WHERE remote_resource_id = ${resourceId}::uuid AND state = 'running'
    `;
    return { token: Number(resource.token), generation: Number(resource.generation), runId };
  });

// RFC 5322 caps a header line at 998 characters. Counted in bytes, the lowercased value also
// fits a Postgres B-tree entry (at most 2704 bytes) in message_contents_message_id_idx.
const MESSAGE_ID_MAX_BYTES = 998;

const replyMessageIds = (message: ProjectionEnvelope): string[] => [
  ...new Set([message.inReplyTo, ...message.references].filter((value): value is string => Boolean(value))),
];

const allParticipantEmails = (message: ProjectionEnvelope): string[] => [
  ...new Set(
    Object.values(message.addresses)
      .flat()
      .map((address) => address.address.toLowerCase()),
  ),
];

/** The form `mail.message_addresses.normalized_email` stores. */
const storedAddress = (address: string): string => normalizeEmailAddress(address) ?? address.trim().toLowerCase();

/** The message's From addresses in their stored form, to compare with a stored message's. */
const senderSet = (message: ProjectionEnvelope): string[] => [
  ...new Set(message.addresses.from.map((address) => storedAddress(address.address))),
];

/** Checks stored thread membership, independent of how the automatic candidate was found. */
const getAutomaticConversationAdmission = async (params: {
  db: typeof sql;
  mailboxId: string;
  conversationId: string;
  messageId: string;
  normalizedSubject: string;
  message: ProjectionEnvelope;
  mailboxAddresses: string[];
  fromMailbox: boolean;
}): Promise<"participant" | "list" | null> => {
  const parentIds = replyMessageIds(params.message).map((value) => truncateUtf8(value, MESSAGE_ID_MAX_BYTES).toLowerCase());
  const senders = senderSet(params.message);
  if (senders.length === 0) return null;
  const list = parseMessageProtocolFacts(params.message.protocolFacts).list;
  const rawListId = list.id;
  const listId = (rawListId?.match(/<([^<>]+)>/)?.[1] ?? rawListId)?.trim().toLowerCase() || null;
  const postingAddresses = [
    ...new Set(
      list.post.flatMap((link) => {
        const address = link.match(/^mailto:([^?]+)/i)?.[1];
        const normalized = address ? normalizeEmailAddress(address) : null;
        return normalized && !params.mailboxAddresses.includes(normalized) ? [normalized] : [];
      }),
    ),
  ];
  const incomingId = params.message.messageId?.toLowerCase() ?? null;
  const storedIncomingId = incomingId ? truncateUtf8(incomingId, MESSAGE_ID_MAX_BYTES) : null;
  const [eligible] = await params.db<{ admission: "participant" | "list" }[]>`
    SELECT CASE WHEN own_reply.id IS NOT NULL OR ${params.fromMailbox} OR participant.known
      THEN 'participant' ELSE 'list' END AS admission
    FROM mail.conversations conversation
    LEFT JOIN LATERAL (
      -- An own sent reply can establish a previously unseen original during newest-first sync.
      SELECT prior.id
      FROM mail.conversation_messages link
      JOIN mail.message_contents prior ON prior.id = link.message_id
      WHERE link.conversation_id = conversation.id
        AND prior.mailbox_id = conversation.mailbox_id
        AND prior.id <> ${params.messageId}::uuid
        AND lower(prior.in_reply_to) = ${incomingId}
        AND ${Boolean(params.normalizedSubject)} AND prior.normalized_subject = ${params.normalizedSubject}
        AND EXISTS (SELECT 1 FROM mail.message_addresses sender WHERE sender.message_id = prior.id AND sender.role = 'from')
        AND NOT EXISTS (
          SELECT 1 FROM mail.message_addresses sender WHERE sender.message_id = prior.id AND sender.role = 'from'
            AND NOT (sender.normalized_email = ANY(${toPgTextArray(params.mailboxAddresses)}::text[]))
        )
        AND NOT EXISTS (
          SELECT 1 FROM mail.message_contents original
          WHERE original.mailbox_id = conversation.mailbox_id AND original.id <> ${params.messageId}::uuid
            AND lower(original.message_id) = ${storedIncomingId}
        )
      LIMIT 1
    ) own_reply ON true
    LEFT JOIN LATERAL (
      SELECT NOT EXISTS (
          SELECT 1 FROM unnest(${toPgTextArray(senders)}::text[]) sender(email)
          WHERE NOT EXISTS (
            SELECT 1
            FROM mail.conversation_messages link
            JOIN mail.message_contents prior ON prior.id = link.message_id
            JOIN mail.message_addresses address ON address.message_id = prior.id
            WHERE link.conversation_id = conversation.id
              AND prior.mailbox_id = conversation.mailbox_id
              AND prior.id <> ${params.messageId}::uuid
              AND link.added_by <> 'list'
              AND address.normalized_email = sender.email
              AND NOT (address.normalized_email = ANY(${toPgTextArray(params.mailboxAddresses)}::text[]))
              AND (
                address.role IN ('from', 'to', 'cc', 'reply_to')
                OR (
                  address.role = 'bcc'
                  AND EXISTS (SELECT 1 FROM mail.message_addresses own_sender WHERE own_sender.message_id = prior.id AND own_sender.role = 'from')
                  AND NOT EXISTS (
                    SELECT 1 FROM mail.message_addresses own_sender
                    WHERE own_sender.message_id = prior.id AND own_sender.role = 'from'
                      AND NOT (own_sender.normalized_email = ANY(${toPgTextArray(params.mailboxAddresses)}::text[]))
                  )
                )
              )
          )
        ) AS known
    ) participant ON true
    WHERE conversation.id = ${params.conversationId}::uuid
      AND conversation.mailbox_id = ${params.mailboxId}::uuid
      AND (own_reply.id IS NOT NULL OR EXISTS (
        SELECT 1
        FROM mail.conversation_messages link
        JOIN mail.message_contents message ON message.id = link.message_id
        WHERE link.conversation_id = conversation.id
          AND message.mailbox_id = conversation.mailbox_id
          AND message.id <> ${params.messageId}::uuid
          AND (
            lower(message.message_id) = ANY(${toPgTextArray(parentIds)}::text[])
            OR (${params.message.providerThreadId}::text IS NOT NULL AND message.provider_thread_id = ${params.message.providerThreadId})
            OR (${Boolean(params.normalizedSubject)} AND message.normalized_subject = ${params.normalizedSubject})
          )
      ))
      AND (
        own_reply.id IS NOT NULL
        OR ${params.fromMailbox}
        OR (
          ${listId}::text IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM mail.conversation_messages link
            JOIN mail.message_contents prior ON prior.id = link.message_id
            WHERE link.conversation_id = conversation.id
              AND prior.mailbox_id = conversation.mailbox_id
              AND prior.id <> ${params.messageId}::uuid
              AND lower(btrim(coalesce(substring(prior.protocol_facts #>> '{list,id}' FROM '<([^<>]+)>'), prior.protocol_facts #>> '{list,id}'))) = ${listId}
              AND EXISTS (
                SELECT 1
                FROM (
                  SELECT lower(btrim(substring(post.url FROM '(?i)^mailto:([^?]+)'))) AS email
                  FROM jsonb_array_elements_text(coalesce(prior.protocol_facts #> '{list,post}', '[]'::jsonb)) post(url)
                ) posting
                WHERE posting.email = ANY(${toPgTextArray(postingAddresses)}::text[])
                  AND NOT (posting.email = ANY(${toPgTextArray(params.mailboxAddresses)}::text[]))
              )
          )
        )
        OR participant.known
      )
    LIMIT 1
  `;
  return eligible?.admission ?? null;
};

const counterpartyLabels = (message: ProjectionEnvelope, outbound: boolean): string[] => {
  const addresses = outbound ? [...message.addresses.to, ...message.addresses.cc, ...message.addresses.bcc] : message.addresses.from;
  const labels = new Map<string, string>();
  for (const address of addresses) {
    const normalized = address.address.toLowerCase();
    if (!labels.has(normalized)) labels.set(normalized, address.name?.trim() || address.address);
  }
  return [...labels.values()];
};

/**
 * Adds the envelope's addresses that the stored message lacks. A message is immutable on the
 * server, but several copies can share one stored message, and not every copy carries every
 * address: the copy in Sent keeps its Bcc recipients, the delivered copy does not.
 */
const upsertAddresses = async (db: typeof sql, messageId: string, message: ProjectionEnvelope, newlyInserted = false): Promise<void> => {
  const existing = newlyInserted
    ? []
    : await db<{ role: string; position: number; normalized_email: string }[]>`
    SELECT role, position, normalized_email FROM mail.message_addresses WHERE message_id = ${messageId}::uuid
  `;
  const stored = new Set(existing.map((row) => `${row.role} ${row.normalized_email}`));
  const nextPosition = new Map<string, number>();
  for (const row of existing) nextPosition.set(row.role, Math.max(nextPosition.get(row.role) ?? 0, row.position + 1));
  const rows = Object.entries(message.addresses).flatMap(([key, addresses]) => {
    const role = key === "replyTo" ? "reply_to" : key;
    return addresses
      .map((address) => ({ address, normalized: storedAddress(address.address) }))
      .filter(({ normalized }) => !stored.has(`${role} ${normalized}`))
      .map(({ address, normalized }) => {
        stored.add(`${role} ${normalized}`);
        const position = nextPosition.get(role) ?? 0;
        nextPosition.set(role, position + 1);
        return { message_id: messageId, role, position, display_name: address.name, email: address.address, normalized_email: normalized };
      });
  });
  if (rows.length > 0) {
    await db`
      INSERT INTO mail.message_addresses ${sql(rows, "message_id", "role", "position", "display_name", "email", "normalized_email")}
    `;
  }
};

const findConversation = async (params: {
  db: typeof sql;
  mailboxId: string;
  messageId: string;
  message: ProjectionEnvelope;
  normalizedSubject: string;
  /** The other side of the message: its recipients when the mailbox sent it, otherwise its sender and Reply-To, without the mailbox's own addresses. */
  counterparties: string[];
}): Promise<string | null> => {
  // Stored Message-IDs are shortened to MESSAGE_ID_MAX_BYTES; a reply quotes the full value.
  const replyIds = [...new Set(replyMessageIds(params.message).map((value) => truncateUtf8(value, MESSAGE_ID_MAX_BYTES).toLowerCase()))];
  if (params.message.providerThreadId) {
    // A provider thread can span separate local conversations. Prefer the quoted parent,
    // then its reference chain, matching subject and counterparty before mere recency.
    const [native] = await params.db<{ conversation_id: string }[]>`
      SELECT cm.conversation_id
      FROM mail.message_contents mc
      JOIN mail.conversation_messages cm ON cm.message_id = mc.id
      WHERE mc.mailbox_id = ${params.mailboxId}::uuid
        AND mc.id <> ${params.messageId}::uuid
        AND mc.provider_thread_id = ${params.message.providerThreadId}
      ORDER BY
        CASE
          WHEN lower(mc.message_id) = ${params.message.inReplyTo ? truncateUtf8(params.message.inReplyTo, MESSAGE_ID_MAX_BYTES).toLowerCase() : null} THEN 0
          WHEN lower(mc.message_id) = ANY(${toPgTextArray(replyIds)}::text[]) THEN 1
          ELSE 2
        END,
        (mc.normalized_subject = ${params.normalizedSubject}) DESC,
        EXISTS (
          SELECT 1 FROM mail.message_addresses address
          WHERE address.message_id = mc.id
            AND address.role IN ('from', 'to', 'cc')
            AND address.normalized_email = ANY(${toPgTextArray(params.counterparties)}::text[])
        ) DESC,
        mc.internal_date DESC, mc.id DESC
      LIMIT 1
    `;
    if (native) return native.conversation_id;
  }

  // A copy whose envelope matches but whose size cannot prove it the same message (see
  // findCanonicalMessageContent), such as a second delivery with other transport headers, joins
  // the conversation of its twin; hydration merges the two once their sources match. A Message-ID
  // alone proves nothing: a sender can reuse it, even for all of its mail, so the twin also has
  // the sender, subject, Date header, and reply headers, without a Date header an INTERNALDATE
  // within a day, and the lookup reads at most one envelope batch of messages with the Message-ID.
  if (params.message.messageId) {
    const senders = senderSet(params.message);
    const [twin] = await params.db<{ conversation_id: string }[]>`
      SELECT cm.conversation_id
      FROM (
        SELECT mc.id, mc.subject, mc.sent_at, mc.internal_date, mc.in_reply_to, mc.reference_ids
        FROM mail.message_contents mc
        WHERE mc.mailbox_id = ${params.mailboxId}::uuid
          AND mc.id <> ${params.messageId}::uuid
          AND mc.message_id IS NOT NULL
          AND lower(mc.message_id) = lower(${params.message.messageId})
        LIMIT ${ENVELOPE_BATCH_SIZE}
      ) candidate
      JOIN mail.conversation_messages cm ON cm.message_id = candidate.id
      WHERE candidate.subject = ${params.message.subject}
        AND candidate.sent_at IS NOT DISTINCT FROM ${params.message.sentAt}::timestamptz
        AND (
          ${params.message.sentAt}::timestamptz IS NOT NULL
          OR candidate.internal_date BETWEEN ${params.message.internalDate}::timestamptz - interval '1 day'
            AND ${params.message.internalDate}::timestamptz + interval '1 day'
        )
        AND candidate.in_reply_to IS NOT DISTINCT FROM ${params.message.inReplyTo}
        AND candidate.reference_ids IS NOT DISTINCT FROM ${toPgTextArray(params.message.references)}::text[]
        AND ARRAY(
          SELECT sender.normalized_email FROM mail.message_addresses sender WHERE sender.message_id = candidate.id AND sender.role = 'from'
        ) <@ ${toPgTextArray(senders)}::text[]
        AND ${toPgTextArray(senders)}::text[] <@ ARRAY(
          SELECT sender.normalized_email FROM mail.message_addresses sender WHERE sender.message_id = candidate.id AND sender.role = 'from'
        )
      LIMIT 1
    `;
    if (twin) return twin.conversation_id;
  }

  const participants = allParticipantEmails(params.message);
  if (replyIds.length > 0 && participants.length > 0) {
    const [referenced] = await params.db<{ conversation_id: string }[]>`
      SELECT cm.conversation_id
      FROM mail.message_contents mc
      JOIN mail.conversation_messages cm ON cm.message_id = mc.id
      WHERE mc.mailbox_id = ${params.mailboxId}::uuid
        AND mc.id <> ${params.messageId}::uuid
        AND lower(mc.message_id) = ANY(${toPgTextArray(replyIds)}::text[])
        AND mc.internal_date BETWEEN ${params.message.internalDate}::timestamptz - interval '2 years'
          AND ${params.message.internalDate}::timestamptz + interval '1 day'
        AND EXISTS (
          SELECT 1
          FROM mail.message_addresses ma
          WHERE ma.message_id = mc.id
            AND ma.normalized_email = ANY(${toPgTextArray(participants)}::text[])
        )
      ORDER BY mc.internal_date DESC, mc.id DESC
      LIMIT 1
    `;
    if (referenced) return referenced.conversation_id;
  }

  if (!params.normalizedSubject) return null;

  // Sync does not import in conversation order: the initial sync runs newest first and every
  // folder syncs on its own, so a reply can arrive before the message it answers, and two replies
  // to a message Mail does not hold yet arrive without it. A message therefore also joins a
  // conversation with a later message that references it, or with a message that shares a
  // referenced message with it. Only a later message can answer this one. A Message-ID that
  // several stored messages carry, because their sender reuses it, does not tell which of them a
  // reply answers, so it proves nothing here. Replies keep the subject, so the lookup reads at
  // most one envelope batch of the closest messages with that subject on each side: a subject
  // that repeats thousands of times, such as a daily report, cannot make every import of the
  // initial sync read all of them.
  const lowered = (values: (string | null)[]): string[] => [
    ...new Set(values.filter((value): value is string => Boolean(value)).map((value) => value.toLowerCase())),
  ];
  const referenced = lowered([params.message.messageId, params.message.inReplyTo, ...params.message.references]);
  const reused =
    referenced.length === 0
      ? new Set<string>()
      : new Set(
          (
            await params.db<{ id: string }[]>`
              SELECT reference.id
              FROM unnest(${toPgTextArray(referenced)}::text[]) AS reference(id)
              WHERE (
                SELECT count(*)
                FROM (
                  SELECT 1
                  FROM mail.message_contents carrier
                  WHERE carrier.mailbox_id = ${params.mailboxId}::uuid
                    AND carrier.message_id IS NOT NULL
                    AND lower(carrier.message_id) = reference.id
                  LIMIT 2
                ) carriers
              ) > 1
            `
          ).map((row) => row.id),
        );
  const parentIds = lowered([params.message.inReplyTo, ...params.message.references]).filter((id) => !reused.has(id));
  const ownId = params.message.messageId?.toLowerCase();
  const threadIds = ownId && !reused.has(ownId) ? [...new Set([ownId, ...parentIds])] : parentIds;
  if (threadIds.length > 0 && participants.length > 0) {
    const [related] = await params.db<{ conversation_id: string }[]>`
      SELECT cm.conversation_id
      FROM (
        (
          SELECT mc.id, mc.internal_date, mc.in_reply_to, mc.reference_ids, true AS later
          FROM mail.message_contents mc
          WHERE mc.mailbox_id = ${params.mailboxId}::uuid
            AND mc.id <> ${params.messageId}::uuid
            AND mc.normalized_subject <> ''
            AND mc.normalized_subject = ${params.normalizedSubject}
            AND mc.internal_date >= ${params.message.internalDate}::timestamptz - interval '1 day'
            AND mc.internal_date <= ${params.message.internalDate}::timestamptz + interval '2 years'
          ORDER BY mc.internal_date, mc.id
          LIMIT ${ENVELOPE_BATCH_SIZE}
        )
        UNION ALL
        (
          SELECT mc.id, mc.internal_date, mc.in_reply_to, mc.reference_ids, false AS later
          FROM mail.message_contents mc
          WHERE mc.mailbox_id = ${params.mailboxId}::uuid
            AND cardinality(${toPgTextArray(parentIds)}::text[]) > 0
            AND mc.id <> ${params.messageId}::uuid
            AND mc.normalized_subject <> ''
            AND mc.normalized_subject = ${params.normalizedSubject}
            AND mc.internal_date >= ${params.message.internalDate}::timestamptz - interval '2 years'
            AND mc.internal_date < ${params.message.internalDate}::timestamptz - interval '1 day'
          ORDER BY mc.internal_date DESC, mc.id DESC
          LIMIT ${ENVELOPE_BATCH_SIZE}
        )
      ) candidate
      JOIN mail.conversation_messages cm ON cm.message_id = candidate.id
      CROSS JOIN LATERAL (
        SELECT CASE WHEN candidate.later THEN ${toPgTextArray(threadIds)}::text[] ELSE ${toPgTextArray(parentIds)}::text[] END AS ids
      ) matching
      WHERE (
          lower(candidate.in_reply_to) = ANY(matching.ids)
          OR EXISTS (SELECT 1 FROM unnest(candidate.reference_ids) AS reference(id) WHERE lower(reference.id) = ANY(matching.ids))
        )
        AND EXISTS (
          SELECT 1
          FROM mail.message_addresses ma
          WHERE ma.message_id = candidate.id
            AND ma.normalized_email = ANY(${toPgTextArray(participants)}::text[])
        )
      ORDER BY candidate.internal_date, candidate.id
      LIMIT 1
    `;
    if (related) return related.conversation_id;
  }

  // A subject alone links a message to mail with the same counterparty only when one of the two
  // presents itself as a reply or forward (a prefix such as Re: or reply headers whose message is
  // unknown): this reply joins the closest earlier message, and when the initial sync imports a
  // reply without reply headers first, the earlier message joins that reply as long as nothing
  // earlier has claimed it. A later reply with reply headers names its own message instead.
  // Every inbound message carries the mailbox's own address, so that address proves no relation:
  // two unrelated senders that both write "Invoice" stay two conversations. Like the lookup above,
  // it reads at most one envelope batch of the closest mail with the subject on each side.
  if (params.counterparties.length === 0) return null;
  const replyLike =
    Boolean(params.message.inReplyTo) || params.message.references.length > 0 || hasReplySubjectPrefix(params.message.subject);
  const [fallback] = await params.db<{ conversation_id: string }[]>`
    SELECT cm.conversation_id
    FROM (
      (
        SELECT mc.id, mc.internal_date, mc.subject, mc.in_reply_to, mc.reference_ids, false AS later
        FROM mail.message_contents mc
        WHERE mc.mailbox_id = ${params.mailboxId}::uuid
          AND ${replyLike}::boolean
          AND mc.id <> ${params.messageId}::uuid
          AND mc.normalized_subject <> ''
          AND mc.normalized_subject = ${params.normalizedSubject}
          AND mc.internal_date BETWEEN ${params.message.internalDate}::timestamptz - interval '30 days'
            AND ${params.message.internalDate}::timestamptz + interval '1 day'
        ORDER BY mc.internal_date DESC, mc.id DESC
        LIMIT ${ENVELOPE_BATCH_SIZE}
      )
      UNION ALL
      (
        SELECT mc.id, mc.internal_date, mc.subject, mc.in_reply_to, mc.reference_ids, true AS later
        FROM mail.message_contents mc
        WHERE mc.mailbox_id = ${params.mailboxId}::uuid
          AND mc.id <> ${params.messageId}::uuid
          AND mc.normalized_subject <> ''
          AND mc.normalized_subject = ${params.normalizedSubject}
          AND mc.internal_date > ${params.message.internalDate}::timestamptz
          AND mc.internal_date <= ${params.message.internalDate}::timestamptz + interval '30 days'
        ORDER BY mc.internal_date, mc.id
        LIMIT ${ENVELOPE_BATCH_SIZE}
      )
    ) candidate
    JOIN mail.conversation_messages cm ON cm.message_id = candidate.id
    WHERE EXISTS (
        SELECT 1
        FROM mail.message_addresses ma
        WHERE ma.message_id = candidate.id
          AND ma.normalized_email = ANY(${toPgTextArray(params.counterparties)}::text[])
      )
      AND (
        NOT candidate.later
        OR (
          candidate.in_reply_to IS NULL
          AND cardinality(candidate.reference_ids) = 0
          AND btrim(candidate.subject) ~* ${REPLY_SUBJECT_PREFIX_PATTERN}
          AND NOT EXISTS (
            SELECT 1 FROM mail.conversation_messages earlier WHERE earlier.conversation_id = cm.conversation_id AND earlier.position < cm.position
          )
        )
      )
    ORDER BY candidate.later, abs(extract(epoch FROM candidate.internal_date - ${params.message.internalDate}::timestamptz)), candidate.id
    LIMIT 1
  `;
  return fallback?.conversation_id ?? null;
};

const findManualConversationOverride = async (params: { db: typeof sql; mailboxId: string; messageId: string }): Promise<string | null> => {
  const [override] = await params.db<{ conversation_id: string }[]>`
    SELECT thread_override.conversation_id
    FROM mail.conversation_thread_overrides thread_override
    JOIN mail.conversations conversation ON conversation.id = thread_override.conversation_id
    WHERE thread_override.message_id = ${params.messageId}::uuid
      AND thread_override.mailbox_id = ${params.mailboxId}::uuid
      AND conversation.mailbox_id = ${params.mailboxId}::uuid
  `;
  return override?.conversation_id ?? null;
};

const findOutboxMessageContent = async (params: {
  db: typeof sql;
  fromMailbox: boolean;
  mailboxId: string;
  remoteResourceId: string;
  message: ProjectionEnvelope;
}): Promise<string | null> => {
  if (params.message.remoteRef.kind === "jmap") {
    if (!params.message.messageId || !params.fromMailbox) return null;
    const candidates = await params.db<{ message_id: string }[]>`
      SELECT DISTINCT outbox.message_id
      FROM mail.outbox_submissions outbox
      WHERE outbox.mailbox_id = ${params.mailboxId}::uuid
        AND outbox.message_id IS NOT NULL
        AND lower(btrim(outbox.stable_message_id)) = lower(btrim(${params.message.messageId}))
      LIMIT 2
    `;
    const [candidate] = candidates;
    if (candidates.length !== 1 || !candidate) return null;
    const [other] = await params.db<{ id: string }[]>`
      SELECT ref.id
      FROM mail.remote_message_refs ref
      JOIN mail.folders folder ON folder.id = ref.folder_id
      WHERE ref.message_id = ${candidate.message_id}::uuid
        AND folder.remote_resource_id = ${params.remoteResourceId}::uuid
        AND ref.remote_id <> ${params.message.remoteRef.emailId}
      LIMIT 1
    `;
    return other ? null : candidate.message_id;
  }
  if (params.message.messageId && params.fromMailbox) {
    const [outbound] = await params.db<{ message_id: string }[]>`
      SELECT outbox.message_id
      FROM mail.outbox_submissions outbox
      WHERE outbox.mailbox_id = ${params.mailboxId}::uuid
        AND outbox.message_id IS NOT NULL
        AND lower(btrim(outbox.stable_message_id)) = lower(btrim(${params.message.messageId}))
      ORDER BY outbox.created_at DESC
      LIMIT 1
    `;
    if (outbound) return outbound.message_id;
  }
  return null;
};

const findCanonicalMessageContent = async (params: {
  db: typeof sql;
  fromMailbox: boolean;
  mailboxId: string;
  remoteResourceId: string;
  message: ProjectionEnvelope;
  normalizedSubject: string;
}): Promise<string | null> => {
  const outbound = await findOutboxMessageContent(params);
  if (outbound) return outbound;
  if (params.message.providerMessageId) {
    const candidates = await params.db.unsafe<{ message_id: string }[]>(providerMessageLookupQuery, [
      params.remoteResourceId,
      params.message.providerMessageId,
    ]);
    if (candidates.length === 1) return candidates[0]!.message_id;
    if (candidates.length > 1) return null;
  }
  // Most IMAP servers report no provider id, and a provider id differs between the copy in Sent
  // and the delivered copy of the same mail. A message keeps its identity across folders through
  // its Message-ID, sender, subject, Date header, and reply headers instead, so a move or copy in
  // another client stays one message and is not received again. A sender can reuse a Message-ID
  // for different mail, so the copy must also have the same size, as a move or copy keeps the
  // bytes. Only one's own mail may differ in size: the copy in Sent and the one delivered back
  // through a Bcc, a list, or a team address carry different transport headers. Without a Date
  // header, the copy also keeps the INTERNALDATE, which a move or copy preserves; that also finds
  // the copy of a message without a Message-ID, through the subject index. The copy may also be
  // in the same folder: a message moved out and back before the folder sync noticed it gets a new
  // UID while its old one still looks live. Like the twin lookup in findConversation, it reads at
  // most one envelope batch of candidates.
  const senders = senderSet(params.message);
  const [sameMessage] = await params.db<{ id: string }[]>`
    SELECT candidate.id
    FROM (
      (
        SELECT mc.id, mc.subject, mc.sent_at, mc.size_bytes, mc.internal_date, mc.in_reply_to, mc.reference_ids
        FROM mail.message_contents mc
        WHERE mc.mailbox_id = ${params.mailboxId}::uuid
          AND mc.message_id IS NOT NULL
          AND lower(mc.message_id) = lower(${params.message.messageId}::text)
        LIMIT ${ENVELOPE_BATCH_SIZE}
      )
      UNION ALL
      (
        SELECT mc.id, mc.subject, mc.sent_at, mc.size_bytes, mc.internal_date, mc.in_reply_to, mc.reference_ids
        FROM mail.message_contents mc
        WHERE mc.mailbox_id = ${params.mailboxId}::uuid
          AND ${params.message.messageId}::text IS NULL
          AND mc.message_id IS NULL
          AND mc.normalized_subject <> ''
          AND mc.normalized_subject = ${params.normalizedSubject}
          AND mc.internal_date = ${params.message.internalDate}::timestamptz
        LIMIT ${ENVELOPE_BATCH_SIZE}
      )
    ) candidate
    WHERE candidate.subject = ${params.message.subject}
      AND candidate.sent_at IS NOT DISTINCT FROM ${params.message.sentAt}::timestamptz
      AND candidate.in_reply_to IS NOT DISTINCT FROM ${params.message.inReplyTo}
      AND candidate.reference_ids IS NOT DISTINCT FROM ${toPgTextArray(params.message.references)}::text[]
      AND (
        (
          candidate.size_bytes = ${params.message.sizeBytes}
          AND (${params.message.sentAt}::timestamptz IS NOT NULL OR candidate.internal_date = ${params.message.internalDate}::timestamptz)
        )
        OR (
          ${params.message.sentAt}::timestamptz IS NOT NULL
          AND EXISTS (
            SELECT 1
            FROM mail.sender_identities identity
            WHERE identity.mailbox_id = ${params.mailboxId}::uuid
              AND lower(btrim(identity.from_address)) = ANY(${toPgTextArray(senders)}::text[])
          )
        )
      )
      AND ARRAY(
        SELECT sender.normalized_email
        FROM mail.message_addresses sender
        WHERE sender.message_id = candidate.id AND sender.role = 'from'
      ) <@ ${toPgTextArray(senders)}::text[]
      AND ${toPgTextArray(senders)}::text[] <@ ARRAY(
        SELECT sender.normalized_email
        FROM mail.message_addresses sender
        WHERE sender.message_id = candidate.id AND sender.role = 'from'
      )
    LIMIT 1
  `;
  return sameMessage?.id ?? null;
};

/**
 * A message flagged `\Draft` is still being composed. Gmail lists every draft in All Mail too,
 * including the ones Mail projects into Drafts; the Drafts folder owns drafts, so no other
 * folder turns one into a conversation message. IMAP system flags ignore letter case.
 */
const isProviderDraft = (message: Pick<ConnectorEnvelope, "flags" | "labels">): boolean =>
  [...message.flags, ...message.labels].some((flag) => flag.toLowerCase() === "\\draft");

type IngestEnvelopeParams = {
  db: typeof sql;
  mailboxId: string;
  remoteResourceId: string;
  folderId: string;
  message: ProjectionEnvelope;
  captureWorkflowTriggers?: boolean;
};

type AddressRole = keyof ProjectionEnvelope["addresses"];

/**
 * Bounds the envelope values the store cannot hold as received. One unusable header must not
 * reject the whole sync batch: the message stays importable without an address outside the
 * `mail.message_addresses` bounds and with a shortened Message-ID, and the raw headers remain
 * in the message source.
 */
const storableEnvelope = (
  message: ProjectionEnvelope,
): { message: ProjectionEnvelope; skipped: { role: AddressRole; length: number }[]; messageIdShortened: boolean } => {
  const skipped: { role: AddressRole; length: number }[] = [];
  const keep = (role: AddressRole) =>
    message.addresses[role].filter((address) => {
      if (isStorableMessageAddress(address.address)) return true;
      skipped.push({ role, length: [...address.address].length });
      return false;
    });
  const addresses = { from: keep("from"), replyTo: keep("replyTo"), to: keep("to"), cc: keep("cc"), bcc: keep("bcc") };
  const messageId = message.messageId && truncateUtf8(message.messageId, MESSAGE_ID_MAX_BYTES);
  const messageIdShortened = messageId !== message.messageId;
  if (skipped.length === 0 && !messageIdShortened) return { message, skipped, messageIdShortened };
  return { message: { ...message, messageId, addresses }, skipped, messageIdShortened };
};

/**
 * Mail the provider delivers straight to Trash or Junk, such as spam its filter caught, is not
 * received mail for automations: an automatic reply would answer the spammer.
 */
const isTrashOrJunkPlacement = async (db: typeof sql, folderId: string): Promise<boolean> => {
  const [folder] = await db<{ excluded: boolean }[]>`SELECT ${isTrashOrJunkFolder(sql`${folderId}::uuid`)} AS excluded`;
  return folder?.excluded === true;
};

/**
 * Whether a message from the mailbox's own address starts its conversation waiting for an answer:
 * a human reply, or a new message found in Sent and not in the Inbox. Mail from the own address
 * delivered to the Inbox, such as a contact form that sends in the mailbox's name, still needs
 * action. Gmail lists a message in All Mail too and labels it with the folders it is in, so its
 * labels give the same answer whichever folder syncs first.
 */
const startsWaiting = async (db: typeof sql, folderId: string, message: ProjectionEnvelope): Promise<boolean> => {
  if (isAutomaticSubmission(message.protocolFacts?.autoSubmitted)) return false;
  if (message.inReplyTo || message.references.length > 0) return true;
  const labels = new Set(message.labels.map((label) => label.toLowerCase()));
  if (labels.has("\\inbox")) return false;
  const [folder] = await db<{ sent: boolean; inbox: boolean }[]>`
    SELECT ${isSentFolder(sql`${folderId}::uuid`)} AS sent, ${isInboxFolder(sql`${folderId}::uuid`)} AS inbox
  `;
  return !folder?.inbox && (folder?.sent === true || labels.has("\\sent"));
};

/** JMAP callers own a transaction and lock its remote resource before projecting any envelopes. */
export const ingestEnvelope = async (params: IngestEnvelopeParams): Promise<string> => {
  const { message, skipped, messageIdShortened } = storableEnvelope(params.message);
  if (skipped.length > 0 || messageIdShortened) {
    // Lengths only: the rejected values are untrusted header text from the message.
    log.warn("Mail adjusted envelope values it cannot store", {
      folderId: params.folderId,
      ...(message.remoteRef.kind === "imap"
        ? { uidValidity: message.remoteRef.uidValidity, uid: message.remoteRef.uid }
        : { kind: message.remoteRef.kind }),
      skippedAddresses: skipped,
      messageIdShortened,
    });
  }
  return ingestStorableEnvelope({ ...params, message });
};

const ingestStorableEnvelope = async (params: IngestEnvelopeParams): Promise<string> => {
  const context = await prepareEnvelopeContext(params);
  const resolved = await resolveEnvelopeAddress({ ...params, context });
  const content = await storeEnvelopeContent({ ...params, context, messageContentId: resolved.messageContentId });
  const bound = await bindEnvelopeRef({ ...params, ...content });
  return finishEnvelopeProjection({ ...params, context, ...bound, copyOfKnownMessage: resolved.copyOfKnownMessage });
};

const prepareEnvelopeContext = async (params: IngestEnvelopeParams) => {
  const protocolFacts = parseMessageProtocolFacts(params.message.protocolFacts);
  // Keep address hashing before the context query, as in the original ingest order.
  const contentHash = hashEnvelopeAddress(params);
  const normalizedSubject = normalizeMailSubject(params.message.subject);
  const ownAddresses = await params.db<{ address: string; sender_identity: boolean }[]>`
    SELECT from_address AS address, true AS sender_identity
    FROM mail.sender_identities
    WHERE mailbox_id = ${params.mailboxId}::uuid
    UNION ALL
    SELECT email AS address, false AS sender_identity
    FROM mail.provider_connections
    WHERE owner_mailbox_id = ${params.mailboxId}::uuid
  `;
  const senderIdentities = new Set(ownAddresses.filter((row) => row.sender_identity).map((row) => storedAddress(row.address)));
  const mailboxAddresses = new Set(ownAddresses.map((row) => storedAddress(row.address)));
  const senders = senderSet(params.message);
  const isOutbound = senders.length > 0 && senders.every((address) => senderIdentities.has(address));
  // Every From address must be ours; a mixed From set does not identify a sent copy.
  const fromMailbox = senders.length > 0 && senders.every((address) => mailboxAddresses.has(address));
  return { protocolFacts, contentHash, normalizedSubject, mailboxAddresses, isOutbound, fromMailbox };
};

export const hashEnvelopeAddress = (params: Pick<IngestEnvelopeParams, "remoteResourceId" | "folderId" | "message">) => {
  if (params.message.remoteRef.kind === "jmap") {
    return sha256Json({ kind: "jmap", remoteResourceId: params.remoteResourceId, emailId: params.message.remoteRef.emailId });
  }
  return sha256Json({
    remoteResourceId: params.remoteResourceId,
    folderId: params.folderId,
    uidValidity: params.message.remoteRef.uidValidity,
    uid: params.message.remoteRef.uid,
  });
};

const resolveEnvelopeAddress = async (params: IngestEnvelopeParams & { context: Awaited<ReturnType<typeof prepareEnvelopeContext>> }) => {
  const { normalizedSubject, fromMailbox } = params.context;
  if (params.message.remoteRef.kind === "jmap") {
    const [knownRemoteRef] = await params.db<{ message_id: string }[]>`
      SELECT message_id
      FROM mail.remote_message_refs
      WHERE folder_id = ${params.folderId}::uuid
        AND remote_id = ${params.message.remoteRef.emailId}
    `;
    if (knownRemoteRef) return { messageContentId: knownRemoteRef.message_id, copyOfKnownMessage: false };
    const candidates = await params.db<{ message_id: string }[]>`
      SELECT DISTINCT ref.message_id
      FROM mail.remote_message_refs ref
      JOIN mail.folders folder ON folder.id = ref.folder_id
      WHERE folder.remote_resource_id = ${params.remoteResourceId}::uuid
        AND ref.remote_id = ${params.message.remoteRef.emailId}
      LIMIT 2
    `;
    if (candidates.length > 1) {
      throw Object.assign(new Error("JMAP email identity resolves to multiple message contents"), {
        code: "JMAP_MESSAGE_IDENTITY_CONFLICT",
      });
    }
    const messageContentId = candidates[0]?.message_id ?? (await findOutboxMessageContent({ ...params, fromMailbox }));
    return { messageContentId, copyOfKnownMessage: messageContentId !== null };
  }
  const [knownRemoteRef] = await params.db<{ message_id: string }[]>`
    SELECT message_id
    FROM mail.remote_message_refs
    WHERE folder_id = ${params.folderId}::uuid
      AND uid_validity = ${params.message.remoteRef.uidValidity}::numeric
      AND uid = ${params.message.remoteRef.uid}::numeric
  `;
  const messageContentId =
    knownRemoteRef?.message_id ??
    (await findCanonicalMessageContent({
      db: params.db,
      fromMailbox,
      mailboxId: params.mailboxId,
      remoteResourceId: params.remoteResourceId,
      message: params.message,
      normalizedSubject,
    }));
  const copyOfKnownMessage = !knownRemoteRef && messageContentId !== null;
  return { messageContentId, copyOfKnownMessage };
};

const storeEnvelopeContent = async (
  params: IngestEnvelopeParams & {
    context: Awaited<ReturnType<typeof prepareEnvelopeContext>>;
    messageContentId: string | null;
  },
) => {
  const { normalizedSubject, protocolFacts, contentHash } = params.context;
  let { messageContentId } = params;
  // A copy in the sender's Sent folder proves a send whose outcome Mail could not prove. This
  // locks such a delivery before the message is written, in the order the send itself uses.
  if (messageContentId) {
    await reopenUnprovenSendWithSentCopy(params.db, { messageId: messageContentId, sentCopyFolderId: params.folderId });
  }
  // Only an actual insert proves there are no addresses, conversation links, manual overrides
  // or kept placements to read. A canonical copy, upsert conflict or ref race uses the full path.
  let newlyInserted = false;
  if (!messageContentId) {
    const messageRows = await withShortIdDb(
      params.db,
      "message",
      (db, shortId) => db<{ id: string; inserted: boolean }[]>`
      INSERT INTO mail.message_contents (
        short_id,
        mailbox_id,
        message_id,
        in_reply_to,
        reference_ids,
        provider_thread_id,
        subject,
        normalized_subject,
        internal_date,
        sent_at,
        size_bytes,
        mime_structure,
        protocol_facts,
        content_hash,
        hydration_status
      )
      VALUES (
        ${shortId},
        ${params.mailboxId}::uuid,
        ${params.message.messageId},
        ${params.message.inReplyTo},
        ${toPgTextArray(params.message.references)}::text[],
        ${params.message.providerThreadId},
        ${params.message.subject},
        ${normalizedSubject},
        ${params.message.internalDate},
        ${params.message.sentAt},
        ${params.message.sizeBytes},
        ${params.message.mimeStructure}::jsonb,
        ${protocolFacts}::jsonb,
        ${contentHash},
        'envelope'
      )
      ON CONFLICT (mailbox_id, content_hash) DO UPDATE SET
        message_id = EXCLUDED.message_id,
        in_reply_to = EXCLUDED.in_reply_to,
        reference_ids = EXCLUDED.reference_ids,
        provider_thread_id = EXCLUDED.provider_thread_id,
        subject = EXCLUDED.subject,
        normalized_subject = EXCLUDED.normalized_subject,
        internal_date = EXCLUDED.internal_date,
        sent_at = EXCLUDED.sent_at,
        size_bytes = EXCLUDED.size_bytes,
        mime_structure = EXCLUDED.mime_structure,
        protocol_facts = EXCLUDED.protocol_facts
      RETURNING id, (xmax = 0) AS inserted
    `,
    );
    const [messageRow] = messageRows;
    if (!messageRow) throw new Error("Message envelope insert returned no row");
    messageContentId = messageRow.id;
    newlyInserted = messageRow.inserted;
  }

  return { messageContentId, newlyInserted };
};

const bindEnvelopeRef = async (params: IngestEnvelopeParams & { messageContentId: string; newlyInserted: boolean }) => {
  let { messageContentId, newlyInserted } = params;
  let remoteRef: { id: string; message_id: string } | undefined;
  if (params.message.remoteRef.kind === "jmap") {
    [remoteRef] = await params.db<{ id: string; message_id: string }[]>`
      INSERT INTO mail.remote_message_refs (
        folder_id, message_id, remote_id, uid_validity, uid, modseq, connector_ref, last_seen_at, stale_at
      )
      VALUES (
        ${params.folderId}::uuid,
        ${messageContentId}::uuid,
        ${params.message.remoteRef.emailId},
        NULL, NULL, NULL, '{}'::jsonb, now(), NULL
      )
      ON CONFLICT (folder_id, remote_id) WHERE remote_id IS NOT NULL DO UPDATE SET
        modseq = EXCLUDED.modseq,
        connector_ref = EXCLUDED.connector_ref,
        last_seen_at = now(),
        stale_at = NULL
      RETURNING id, message_id
    `;
  } else {
    [remoteRef] = await params.db<{ id: string; message_id: string }[]>`
    INSERT INTO mail.remote_message_refs (
      folder_id, message_id, uid_validity, uid, modseq, connector_ref, last_seen_at, stale_at
    )
    VALUES (
      ${params.folderId}::uuid,
      ${messageContentId}::uuid,
      ${params.message.remoteRef.uidValidity}::numeric,
      ${params.message.remoteRef.uid}::numeric,
      ${params.message.remoteRef.modseq}::numeric,
      ${{ providerMessageId: params.message.providerMessageId }}::jsonb,
      now(),
      NULL
    )
    ON CONFLICT (folder_id, uid_validity, uid) DO UPDATE SET
      modseq = EXCLUDED.modseq,
      connector_ref = EXCLUDED.connector_ref,
      last_seen_at = now(),
      stale_at = NULL
    RETURNING id, message_id
  `;
  }
  if (!remoteRef) throw new Error("Remote message reference insert returned no row");
  if (remoteRef.message_id !== messageContentId) {
    newlyInserted = false;
    await params.db`
      DELETE FROM mail.message_contents candidate
      WHERE candidate.id = ${messageContentId}::uuid
        AND NOT EXISTS (SELECT 1 FROM mail.remote_message_refs ref WHERE ref.message_id = candidate.id)
        AND NOT EXISTS (SELECT 1 FROM mail.conversation_messages link WHERE link.message_id = candidate.id)
    `;
    messageContentId = remoteRef.message_id;
  }
  return { remoteRef, messageContentId, newlyInserted };
};

const finishEnvelopeProjection = async (
  params: IngestEnvelopeParams & {
    context: Awaited<ReturnType<typeof prepareEnvelopeContext>>;
    remoteRef: { id: string };
    messageContentId: string;
    newlyInserted: boolean;
    copyOfKnownMessage: boolean;
  },
): Promise<string> => {
  const { normalizedSubject, protocolFacts, mailboxAddresses, fromMailbox, isOutbound } = params.context;
  const { remoteRef, messageContentId, newlyInserted, copyOfKnownMessage } = params;
  // The body of a message whose source went missing, for example because another client moved
  // it before Mail loaded it, loads again from this new copy.
  if (copyOfKnownMessage) {
    await params.db`
      UPDATE mail.message_contents
      SET
        hydration_status = CASE WHEN hydration_status = 'failed' THEN 'envelope' ELSE hydration_status END,
        hydration_attempt = 0,
        hydration_error_code = NULL
      WHERE id = ${messageContentId}::uuid AND hydration_error_code = 'MESSAGE_SOURCE_MISSING'
    `;
  }
  // Copies of one message can differ in their INTERNALDATE and size, such as the copy in Sent and
  // the delivered copy, or a copy another client appended later. The message keeps the date and
  // size of the copy that stored it while another copy is still on the server, so it does not move
  // in time. The MIME structure and protocol facts still follow the latest copy, as hydration
  // labels the parts of the source it loads with that structure, and only a delivered copy carries
  // list headers.
  if (!newlyInserted)
    await params.db`
    UPDATE mail.message_contents mc
    SET
      message_id = ${params.message.messageId},
      in_reply_to = ${params.message.inReplyTo},
      reference_ids = ${toPgTextArray(params.message.references)}::text[],
      provider_thread_id = ${params.message.providerThreadId},
      subject = ${params.message.subject},
      normalized_subject = ${normalizedSubject},
      internal_date = CASE WHEN other_copy.present THEN mc.internal_date ELSE ${params.message.internalDate}::timestamptz END,
      sent_at = ${params.message.sentAt},
      size_bytes = CASE WHEN other_copy.present THEN mc.size_bytes ELSE ${params.message.sizeBytes}::bigint END,
      mime_structure = ${params.message.mimeStructure}::jsonb,
      protocol_facts = ${protocolFacts}::jsonb
    FROM (
      SELECT EXISTS (
        SELECT 1
        FROM mail.remote_message_refs other
        WHERE other.message_id = ${messageContentId}::uuid AND other.id <> ${remoteRef.id}::uuid AND other.stale_at IS NULL
      ) AS present
    ) other_copy
    WHERE mc.id = ${messageContentId}::uuid
  `;
  await upsertAddresses(params.db, messageContentId, params.message, newlyInserted);
  await params.db`
    INSERT INTO mail.message_placements (
      remote_message_ref_id, folder_id, message_id, flags, keywords, deleted_at
    )
    VALUES (
      ${remoteRef.id}::uuid,
      ${params.folderId}::uuid,
      ${messageContentId}::uuid,
      ${toPgTextArray(params.message.flags)}::text[],
      ${toPgTextArray(params.message.labels)}::text[],
      NULL
    )
    ON CONFLICT (remote_message_ref_id) DO UPDATE SET
      folder_id = EXCLUDED.folder_id,
      message_id = EXCLUDED.message_id,
      flags = EXCLUDED.flags,
      keywords = EXCLUDED.keywords,
      deleted_at = NULL,
      updated_at = now()
  `;

  if (!newlyInserted) await retireKeptCopyPlacements(params.db, [{ messageId: messageContentId, remoteRefId: remoteRef.id }]);

  const emitMessageReceived = async (): Promise<void> => {
    await publishMessageReceived(params.db, messageContentId, params.mailboxId, remoteRef.id);
  };
  // An incoming message whose first copy is in All Mail waits for its first copy in another folder:
  // automations act on that copy, as an All Mail copy carries Gmail's labels instead of keywords.
  // That copy receives the message once, so a later move or new label does not receive it again.
  const receivePendingMessage = async (): Promise<void> => {
    const [pending] = await params.db<{ id: string }[]>`
      UPDATE mail.message_contents
      SET receipt_pending = false
      WHERE id = ${messageContentId}::uuid AND receipt_pending AND NOT ${isAllMailFolder(sql`${params.folderId}::uuid`)}
      RETURNING id
    `;
    if (pending && params.captureWorkflowTriggers && !(await isTrashOrJunkPlacement(params.db, params.folderId)))
      await emitMessageReceived();
  };

  const [existingConversation] = newlyInserted
    ? []
    : await params.db<{ conversation_id: string }[]>`
    SELECT conversation_id
    FROM mail.conversation_messages
    WHERE message_id = ${messageContentId}::uuid
  `;
  if (existingConversation) {
    await receivePendingMessage();
    return messageContentId;
  }

  const { addresses } = params.message;
  const counterparties = [
    ...new Set(
      (fromMailbox ? [...addresses.to, ...addresses.cc, ...addresses.bcc] : [...addresses.from, ...addresses.replyTo]).map((address) =>
        storedAddress(address.address),
      ),
    ),
  ].filter((address) => !mailboxAddresses.has(address));
  const manualConversationId = newlyInserted
    ? null
    : await findManualConversationOverride({
        db: params.db,
        mailboxId: params.mailboxId,
        messageId: messageContentId,
      });
  let conversationId =
    manualConversationId ??
    (await findConversation({
      db: params.db,
      mailboxId: params.mailboxId,
      messageId: messageContentId,
      message: params.message,
      normalizedSubject,
      counterparties,
    }));
  let listOnly = false;
  // Existing links and manual overrides remain authoritative. Each automatic candidate
  // must pass the same membership check, including candidates with missing originals.
  if (!manualConversationId) {
    const checkedCandidates = new Set<string>();
    const eligible = async (candidate: string) => {
      if (checkedCandidates.has(candidate) || checkedCandidates.size >= AUTOMATIC_CONVERSATION_CANDIDATES) return false;
      checkedCandidates.add(candidate);
      const admission = await getAutomaticConversationAdmission({
        db: params.db,
        mailboxId: params.mailboxId,
        conversationId: candidate,
        messageId: messageContentId,
        normalizedSubject,
        message: params.message,
        mailboxAddresses: [...mailboxAddresses],
        fromMailbox,
      });
      if (admission) listOnly = admission === "list";
      return admission !== null;
    };
    if (conversationId && !(await eligible(conversationId))) conversationId = null;
    // A preferred parent may belong to a separate conversation. Try the other stored
    // references before splitting a reply from a conversation it already participates in.
    if (!conversationId) {
      const quoted = replyMessageIds(params.message).map((value) => truncateUtf8(value, MESSAGE_ID_MAX_BYTES).toLowerCase());
      if (quoted.length > 0) {
        const alternatives = await params.db<{ conversation_id: string }[]>`
          SELECT link.conversation_id
          FROM mail.message_contents prior
          JOIN mail.conversation_messages link ON link.message_id = prior.id
          WHERE prior.mailbox_id = ${params.mailboxId}::uuid
            AND prior.id <> ${messageContentId}::uuid
            AND lower(prior.message_id) = ANY(${toPgTextArray(quoted)}::text[])
            AND prior.internal_date BETWEEN ${params.message.internalDate}::timestamptz - interval '2 years'
              AND ${params.message.internalDate}::timestamptz + interval '1 day'
          GROUP BY link.conversation_id
          ORDER BY max(prior.internal_date) DESC, link.conversation_id DESC
          LIMIT ${AUTOMATIC_CONVERSATION_CANDIDATES}
        `;
        for (const { conversation_id: candidate } of alternatives) {
          if (checkedCandidates.size >= AUTOMATIC_CONVERSATION_CANDIDATES) break;
          if (await eligible(candidate)) {
            conversationId = candidate;
            break;
          }
        }
      }
    }
  }
  const participantLabels = counterpartyLabels(params.message, isOutbound);
  if (!conversationId) {
    const initialWorkStatus = isOutbound && (await startsWaiting(params.db, params.folderId, params.message)) ? "waiting" : "needs_action";
    const conversationRows = await withShortIdDb(
      params.db,
      "conversation",
      (db, shortId) => db<{ id: string }[]>`
      INSERT INTO mail.conversations (
        short_id,
        mailbox_id,
        subject,
        participant_summary,
        latest_inbound_at,
        latest_outbound_at,
        latest_message_at,
        work_status
      )
      VALUES (
        ${shortId},
        ${params.mailboxId}::uuid,
        ${params.message.subject},
        ${participantLabels.slice(0, 20).join(", ")},
        ${isOutbound ? null : params.message.internalDate},
        ${isOutbound ? params.message.internalDate : null},
        ${params.message.internalDate},
        ${initialWorkStatus}
      )
      RETURNING id
    `,
    );
    const [conversation] = conversationRows;
    if (!conversation) throw new Error("Conversation insert returned no row");
    conversationId = conversation.id;
  }
  // The position only orders a conversation and must not be negative; a server can report an
  // INTERNALDATE before 1970.
  const position = Math.max(0, params.message.internalDate.getTime());
  const [linked] = await params.db<{ message_id: string }[]>`
    INSERT INTO mail.conversation_messages (conversation_id, message_id, position, added_by)
    VALUES (
      ${conversationId}::uuid,
      ${messageContentId}::uuid,
      ${position},
      ${
        manualConversationId
          ? "manual"
          : listOnly
            ? "list"
            : params.message.providerThreadId
              ? "provider"
              : params.message.inReplyTo || params.message.references.length
                ? "headers"
                : "heuristic"
      }
    )
    ON CONFLICT (message_id) DO NOTHING
    RETURNING message_id
  `;
  if (!linked) {
    await receivePendingMessage();
    return messageContentId;
  }
  if (params.captureWorkflowTriggers && !isOutbound) {
    const [pending] = await params.db<{ id: string }[]>`
      UPDATE mail.message_contents
      SET receipt_pending = true
      WHERE id = ${messageContentId}::uuid AND ${isAllMailFolder(sql`${params.folderId}::uuid`)}
      RETURNING id
    `;
    if (!pending && !(await isTrashOrJunkPlacement(params.db, params.folderId))) await emitMessageReceived();
  }
  return messageContentId;
};

const applyFlagChanges = async (params: {
  db: typeof sql;
  folderId: string;
  uidValidity: string;
  changes: FlagChange[];
}): Promise<number> => {
  if (params.changes.length === 0) return 0;
  const [result] = await params.db<{ count: number }[]>`
    WITH incoming AS (
      SELECT
        (entry ->> 'uid')::numeric AS uid,
        (entry ->> 'modseq')::numeric AS modseq,
        ARRAY(SELECT jsonb_array_elements_text(entry -> 'flags')) AS flags,
        ARRAY(SELECT jsonb_array_elements_text(entry -> 'labels')) AS labels
      FROM jsonb_array_elements(${params.changes}::jsonb) AS entry
    ),
    matched AS (
      SELECT rmr.id, incoming.modseq, incoming.flags, incoming.labels
      FROM incoming
      JOIN mail.remote_message_refs rmr
        ON rmr.folder_id = ${params.folderId}::uuid
       AND rmr.uid_validity = ${params.uidValidity}::numeric
       AND rmr.uid = incoming.uid
    ),
    -- A reconcile window lists every message it covers, on a server without CONDSTORE once a
    -- minute: only a reference whose modseq changed is written.
    refreshed AS (
      UPDATE mail.remote_message_refs rmr
      SET modseq = matched.modseq, last_seen_at = now()
      FROM matched
      WHERE rmr.id = matched.id
        AND rmr.modseq IS DISTINCT FROM matched.modseq
      RETURNING rmr.id
    ),
    changed AS (
      UPDATE mail.message_placements mp
      SET flags = matched.flags, keywords = matched.labels, updated_at = now()
      FROM matched
      WHERE mp.remote_message_ref_id = matched.id
        AND (mp.flags IS DISTINCT FROM matched.flags OR mp.keywords IS DISTINCT FROM matched.labels)
      RETURNING mp.remote_message_ref_id
    )
    SELECT (SELECT count(*) FROM changed)::int AS count
  `;
  return result?.count ?? 0;
};

const markMissingUids = async (params: {
  db: typeof sql;
  folderId: string;
  uidValidity: string;
  lowUid: number;
  highUid: number;
  existingUids: number[];
}): Promise<number> => {
  const result = await params.db`
    WITH missing AS (
      UPDATE mail.remote_message_refs rmr
      SET stale_at = now()
      WHERE rmr.folder_id = ${params.folderId}::uuid
        AND rmr.uid_validity = ${params.uidValidity}::numeric
        AND rmr.uid BETWEEN ${params.lowUid}::numeric AND ${params.highUid}::numeric
        AND rmr.stale_at IS NULL
        AND NOT EXISTS (
          SELECT 1
          FROM jsonb_array_elements_text(${params.existingUids}::jsonb) AS remote(uid)
          WHERE remote.uid::numeric = rmr.uid
        )
      RETURNING rmr.id
    )
    UPDATE mail.message_placements mp
    SET deleted_at = now(), updated_at = now()
    FROM missing
    WHERE mp.remote_message_ref_id = missing.id
    RETURNING mp.remote_message_ref_id
  `;
  await keepLastKeptPlacements(
    params.db,
    result.map((row: { remote_message_ref_id: string }) => row.remote_message_ref_id),
  );
  return result.count;
};

const recordSyncFailure = async (params: {
  folderId: string;
  bindingId: string | null;
  secretRevision: number | null;
  fence: FenceClaim | null;
  error: unknown;
}): Promise<void> => {
  const code = normalizeSyncErrorCode(params.error);
  const authFailure = isProviderAuthenticationFailure(params.error, code);
  const message = providerErrorMessage(params.error, "Mail synchronization failed");
  await sql
    .begin(async (tx) => {
      const [folder] = await tx<{ remote_resource_id: string; mailbox_id: string }[]>`
      SELECT f.remote_resource_id, rr.mailbox_id
      FROM mail.folders f
      JOIN mail.remote_resources rr ON rr.id = f.remote_resource_id
      WHERE f.id = ${params.folderId}::uuid
        AND (
          ${params.fence?.token ?? null}::bigint IS NULL
          OR (
            rr.current_fence_token = ${params.fence?.token ?? null}::bigint
            AND rr.sync_generation = ${params.fence?.generation ?? null}::bigint
          )
        )
      FOR UPDATE OF rr
    `;
      if (!folder) return;
      if (params.bindingId) {
        await tx`
        UPDATE mail.provider_bindings pb
        SET
          state = CASE WHEN ${authFailure} THEN 'degraded' ELSE state END,
          last_error_code = ${code},
          last_error_message = ${message}
        FROM mail.provider_connections pc
        WHERE pb.id = ${params.bindingId}::uuid
          AND pc.id = pb.connection_id
          AND pb.state <> 'revoked'
          AND (
            ${params.secretRevision}::integer IS NULL
            OR (
              pc.secret_revision = ${params.secretRevision}::integer
              AND pb.verified_secret_revision = ${params.secretRevision}::integer
            )
          )
      `;
        if (authFailure) {
          await tx`
          UPDATE mail.provider_connections pc
          SET status = 'degraded', last_error_code = ${code}, last_error_message = ${message}
          FROM mail.provider_bindings pb
          WHERE pb.id = ${params.bindingId}::uuid
            AND pc.id = pb.connection_id
            AND pc.status <> 'revoked'
            AND (
              ${params.secretRevision}::integer IS NULL
              OR (
                pc.secret_revision = ${params.secretRevision}::integer
                AND pb.verified_secret_revision = ${params.secretRevision}::integer
              )
            )
        `;
        }
      }
      const [alternative] = await tx<{ exists: boolean }[]>`
      SELECT EXISTS (
        SELECT 1
        FROM mail.provider_bindings pb
        JOIN mail.provider_connections pc ON pc.id = pb.connection_id
        WHERE pb.remote_resource_id = ${folder.remote_resource_id}::uuid
          AND pb.state = 'active'
          AND pb.verified_scope_fingerprint = (
            SELECT scope_fingerprint FROM mail.remote_resources WHERE id = ${folder.remote_resource_id}::uuid
          )
          AND pb.verified_secret_revision = pc.secret_revision
          AND pc.status = 'active'
          AND pc.encrypted_secret IS NOT NULL
          AND (
            ${params.bindingId}::uuid IS NULL
            OR pb.id <> ${params.bindingId}::uuid
            OR ${params.secretRevision}::integer IS NULL
            OR pc.secret_revision <> ${params.secretRevision}::integer
          )
      ) AS exists
    `;
      if (alternative?.exists) return;
      await tx`
      UPDATE mail.remote_resources
      SET
        status = ${authFailure || code === "NO_SYNC_BINDING" ? "connection_required" : "degraded"},
        last_error_code = ${code},
        last_error_message = ${message}
      WHERE id = ${folder.remote_resource_id}::uuid
    `;
      // Pausing does not fence a running sync; a late failure must not hide the pause. A refused
      // login leaves no binding to sync with, so a sync that finds none keeps the login's reason:
      // sends wait for a new login only while the mailbox says it needs one.
      const keepsLoginRequest = !authFailure && code === "NO_SYNC_BINDING";
      await tx`
      UPDATE mail.mailboxes
      SET
        health = CASE
          WHEN sync_enabled = false THEN 'paused'
          WHEN health = 'auth_required' AND ${keepsLoginRequest} THEN health
          ELSE ${authFailure ? "auth_required" : code === "NO_SYNC_BINDING" ? "connection_required" : "degraded"}
        END,
        health_reason = CASE
          WHEN sync_enabled = false THEN 'Synchronization paused by a mailbox administrator'
          WHEN health = 'auth_required' AND ${keepsLoginRequest} THEN health_reason
          ELSE ${message}
        END
      WHERE id = ${folder.mailbox_id}::uuid
    `;
    })
    .catch(() => undefined);
};

type SyncRuntime = Awaited<ReturnType<typeof loadResolvedRuntime>>;
type FolderStatus = Awaited<ReturnType<typeof imapSmtpConnector.getFolderStatus>>;
type EnvelopeBatch = Awaited<ReturnType<typeof imapSmtpConnector.fetchEnvelopeBatch>>;
type ReconcileWindow = {
  low: number;
  high: number;
  uids: number[];
  /** Remote flag state for the window, so reconciliation also works without CONDSTORE. */
  flags: FlagChange[];
  /** Envelopes for window UIDs that have no live local reference; re-imported through the backfill path. */
  imports: ConnectorEnvelope[];
  /** The window ends a walk through the folder's UIDs up to its newest one. */
  completesWalk?: boolean;
};

/** The remote mailbox a folder belongs to; a folder's never changes. */
const loadFolderRemoteResource = async (folderId: string): Promise<string | null> => {
  const [folder] = await sql<{ remote_resource_id: string }[]>`
    SELECT remote_resource_id FROM mail.folders WHERE id = ${folderId}::uuid
  `;
  return folder?.remote_resource_id ?? null;
};

const loadSyncFolder = async (folderId: string): Promise<FolderSyncRow | null> => {
  const [folder] = await sql<FolderSyncRow[]>`
    SELECT
      f.id AS folder_id,
      rr.mailbox_id,
      rr.id AS remote_resource_id,
      rr.sync_generation,
      f.envelope_cursor,
      f.role,
      (
        EXISTS (
          SELECT 1
          FROM mail.folder_role_overrides override
          WHERE override.mailbox_id = rr.mailbox_id AND override.role = 'drafts' AND override.folder_id = f.id
        )
        OR (
          f.role = 'drafts'
          AND NOT EXISTS (
            SELECT 1 FROM mail.folder_role_overrides override WHERE override.mailbox_id = rr.mailbox_id AND override.role = 'drafts'
          )
        )
      ) AS is_drafts
    FROM mail.folders f
    JOIN mail.remote_resources rr ON rr.id = f.remote_resource_id
    JOIN mail.mailboxes m ON m.id = rr.mailbox_id
    WHERE f.id = ${folderId}::uuid
      AND f.selected_for_sync = true
      AND f.discovery_state = 'active'
      AND f.sync_status <> 'excluded'
      AND m.sync_enabled = true
      AND m.deleted_at IS NULL
  `;
  return folder ?? null;
};

const fetchEnvelopeStep = async (params: {
  cursor: EnvelopeCursor;
  currentHighUid: number;
  runtime: SyncRuntime;
  folderPath: string;
  folderId: string;
  uidValidity: string;
  signal: AbortSignal;
}): Promise<{ batch: EnvelopeBatch | null; kind: "incremental" | "backfill" | null }> => {
  const { cursor } = params;
  if (cursor.incrementalNextHigh == null && params.currentHighUid > cursor.highestSeenUid) {
    cursor.incrementalTargetHigh = params.currentHighUid;
    cursor.incrementalNextHigh = params.currentHighUid;
  }
  if (cursor.incrementalNextHigh != null) {
    const lowUid = cursor.highestSeenUid + 1;
    const batch = await imapSmtpConnector.fetchEnvelopeBatch(
      params.runtime,
      {
        folderPath: params.folderPath,
        folderStableKey: params.folderId,
        uidValidity: params.uidValidity,
        highUid: cursor.incrementalNextHigh,
        lowUid,
        limit: ENVELOPE_BATCH_SIZE,
      },
      params.signal,
    );
    if (batch.nextHighUid == null || batch.nextHighUid < lowUid) {
      cursor.highestSeenUid = cursor.incrementalTargetHigh ?? params.currentHighUid;
      cursor.incrementalNextHigh = null;
      cursor.incrementalTargetHigh = null;
    } else {
      cursor.incrementalNextHigh = batch.nextHighUid;
    }
    return { batch, kind: "incremental" };
  }
  if (!cursor.backfillComplete && cursor.backfillNextHigh != null) {
    const batch = await imapSmtpConnector.fetchEnvelopeBatch(
      params.runtime,
      {
        folderPath: params.folderPath,
        folderStableKey: params.folderId,
        uidValidity: params.uidValidity,
        highUid: cursor.backfillNextHigh,
        limit: ENVELOPE_BATCH_SIZE,
      },
      params.signal,
    );
    cursor.backfillNextHigh = batch.nextHighUid;
    cursor.backfillComplete = batch.nextHighUid == null;
    return { batch, kind: "backfill" };
  }
  return { batch: null, kind: null };
};

const fetchFlagStep = async (params: {
  cursor: EnvelopeCursor;
  currentHighUid: number;
  runtime: SyncRuntime;
  folderPath: string;
  uidValidity: string;
  highestModseq: string | null;
  signal: AbortSignal;
}): Promise<FlagChange[]> => {
  const { cursor } = params;
  // A walk with nothing left to read ends before anything else, also one an earlier version
  // opened on an empty folder and never closed: it would otherwise ask for a batch forever.
  if (cursor.flagNextLow != null && (cursor.flagMaxUid == null || cursor.flagNextLow > cursor.flagMaxUid)) endFlagWalk(cursor);
  if (!params.highestModseq) {
    // Without a modification sequence, reconcile windows carry the flags; an open walk stops.
    if (cursor.flagNextLow != null) endFlagWalk(cursor, { reached: false });
    return [];
  }
  if (!cursor.highestModseq) {
    cursor.highestModseq = params.highestModseq;
    return [];
  }
  if (BigInt(params.highestModseq) <= BigInt(cursor.highestModseq)) return [];
  if (!cursor.flagTargetModseq) {
    // An empty folder has no flags to walk: it takes the new modification sequence at once.
    if (params.currentHighUid < 1) {
      cursor.highestModseq = params.highestModseq;
      return [];
    }
    cursor.flagTargetModseq = params.highestModseq;
    cursor.flagNextLow = 1;
    cursor.flagMaxUid = params.currentHighUid;
  }
  // A walk with nothing left to read never reaches the provider.
  if (cursor.flagNextLow == null || cursor.flagMaxUid == null || cursor.flagNextLow > cursor.flagMaxUid) {
    endFlagWalk(cursor);
    return [];
  }

  const highUid = Math.min(cursor.flagMaxUid, cursor.flagNextLow + FLAG_WINDOW_SIZE - 1);
  const changes = await imapSmtpConnector.fetchFlagChanges(
    params.runtime,
    params.folderPath,
    params.uidValidity,
    cursor.highestModseq,
    cursor.flagNextLow,
    highUid,
    params.signal,
  );
  cursor.flagNextLow = highUid + 1;
  if (cursor.flagNextLow > cursor.flagMaxUid) endFlagWalk(cursor);
  return changes;
};

/**
 * Clears the walk's fields. A walk that `reached` its end, the default, means Mail holds every flag
 * change up to its target.
 */
const endFlagWalk = (cursor: EnvelopeCursor, options: { reached?: boolean } = {}): void => {
  if (options.reached !== false && cursor.flagTargetModseq) cursor.highestModseq = cursor.flagTargetModseq;
  cursor.flagTargetModseq = null;
  cursor.flagNextLow = null;
  cursor.flagMaxUid = null;
};

/**
 * One UID window of the folder: the remote flags, the UIDs the provider still lists, and the
 * envelopes of listed UIDs Mail has no live local record for. A window with more of those gaps
 * than one envelope batch carries ends at the last gap it imports, so the next window continues
 * behind it instead of repeating it.
 */
const fetchReconcileWindow = async (params: {
  low: number;
  high: number;
  newestFirst: boolean;
  currentHighUid: number;
  remoteMessages: number;
  runtime: SyncRuntime;
  folderPath: string;
  folderId: string;
  uidValidity: string;
  draftsFolder: boolean;
  fetchedUids: ReadonlySet<number>;
  signal: AbortSignal;
}): Promise<ReconcileWindow> => {
  const flags = await imapSmtpConnector.fetchUidWindow(
    params.runtime,
    params.folderPath,
    params.uidValidity,
    params.low,
    params.high,
    params.signal,
  );
  // A window that spans the whole folder and still reports nothing contradicts
  // the folder status: never let that silence retire local messages.
  if (flags.length === 0 && params.remoteMessages > 0 && params.low === 1 && params.high >= params.currentHighUid) {
    throw Object.assign(new Error("Reconciliation window reported no remote messages while the folder is not empty"), {
      code: "RECONCILE_WINDOW_UNTRUSTED",
    });
  }
  const imports = await fetchReconcileImports({
    // The Drafts folder imports its drafts; every other folder never fetches them. This batch
    // imports the UIDs its envelope step fetched already; see fetchReconcileStep.
    uids: (params.draftsFolder ? flags : flags.filter((entry) => !isProviderDraft(entry)))
      .map((entry) => entry.uid)
      .filter((uid) => !params.fetchedUids.has(uid)),
    newestFirst: params.newestFirst,
    runtime: params.runtime,
    folderPath: params.folderPath,
    folderId: params.folderId,
    uidValidity: params.uidValidity,
    // A draft never gets a message reference, so a walk hands every draft to the draft projection
    // again, which re-checks one without a usable modseq. A newest-first window only looks for
    // removed messages, so it fetches just the drafts Mail does not track yet.
    trackedDrafts: params.draftsFolder && params.newestFirst,
    signal: params.signal,
  });
  const low = imports.truncated && params.newestFirst ? imports.uids[0]! : params.low;
  const high = imports.truncated && !params.newestFirst ? imports.uids.at(-1)! : params.high;
  const covered = flags.filter((entry) => entry.uid >= low && entry.uid <= high);
  return { low, high, uids: covered.map((entry) => entry.uid), flags: covered, imports: imports.messages };
};

// A finished folder walks its whole UID range again this often; see fetchReconcileStep.
const FULL_RECONCILE_INTERVAL_MS = 6 * 60 * 60_000;

export const fetchReconcileStep = async (params: {
  cursor: EnvelopeCursor;
  currentHighUid: number;
  remoteMessages: number;
  /** STATUS HIGHESTMODSEQ; without it, no flag change reaches Mail between reconcile windows. */
  highestModseq: string | null;
  runtime: SyncRuntime;
  folderPath: string;
  folderId: string;
  uidValidity: string;
  /** The Drafts folder imports its drafts; every other folder never fetches them. */
  draftsFolder: boolean;
  /**
   * UIDs this batch imports from its envelope step: they have no local record until the batch
   * commits. Outside Drafts that leaves out the drafts it skips: should another client send one
   * meanwhile, the window finds it without its draft flag and imports it.
   */
  fetchedUids: ReadonlySet<number>;
  signal: AbortSignal;
}): Promise<ReconcileWindow | null> => {
  const { cursor } = params;
  const due =
    cursor.backfillComplete &&
    (!cursor.lastFullReconcileAt || Date.now() - new Date(cursor.lastFullReconcileAt).getTime() >= FULL_RECONCILE_INTERVAL_MS);
  if (due || cursor.reconcileNextLow != null) {
    const low = cursor.reconcileNextLow ?? 1;
    if (low > params.currentHighUid) {
      cursor.reconcileNextLow = null;
      cursor.lastFullReconcileAt = new Date().toISOString();
      return null;
    }
    const window = await fetchReconcileWindow({
      ...params,
      low,
      high: Math.min(params.currentHighUid, low + RECONCILE_WINDOW_SIZE - 1),
      newestFirst: false,
    });
    cursor.reconcileNextLow = window.high < params.currentHighUid ? window.high + 1 : null;
    if (cursor.reconcileNextLow == null) cursor.lastFullReconcileAt = new Date().toISOString();
    return { ...window, completesWalk: cursor.reconcileNextLow == null };
  }
  // Newest first, one window per batch. While messages are known to have left the folder, the
  // windows search for them until the counts match. A server without CONDSTORE reports flag
  // changes no other way, so once backfill finished every sync reconciles the newest window, where
  // most changes happen, and a continuation batch then reconciles the next older window: the
  // older windows take turns. Mail keeps no flags of drafts, so the Drafts folder needs no sweep.
  let high: number;
  if (cursor.vanishedSearch) {
    if (cursor.sweepNextHigh == null) return null;
    high = Math.min(cursor.sweepNextHigh, cursor.highestSeenUid);
  } else if (cursor.backfillComplete && params.highestModseq == null && !params.draftsFolder) {
    high = cursor.sweepOlderDue ? Math.min(cursor.sweepNextHigh ?? 0, cursor.highestSeenUid) : cursor.highestSeenUid;
  } else {
    cursor.sweepOlderDue = false;
    return null;
  }
  if (high < 1) {
    cursor.sweepNextHigh = null;
    cursor.sweepOlderDue = false;
    return null;
  }
  const low = await newestFirstWindowLow({
    folderId: params.folderId,
    uidValidity: params.uidValidity,
    draftsFolder: params.draftsFolder,
    high,
    remoteMessages: params.remoteMessages,
    skippedDrafts: params.draftsFolder ? 0 : (cursor.remoteUncounted ?? 0),
  });
  const window = await fetchReconcileWindow({ ...params, low, high, newestFirst: true });
  if (cursor.vanishedSearch || cursor.sweepOlderDue || window.low === 1) {
    cursor.sweepNextHigh = window.low > 1 ? window.low - 1 : null;
    cursor.sweepOlderDue = false;
  } else {
    // The newest window: the older windows' turn continues below it.
    if (cursor.sweepNextHigh == null || cursor.sweepNextHigh >= window.low) cursor.sweepNextHigh = window.low - 1;
    cursor.sweepOlderDue = true;
  }
  return window;
};

/**
 * Low UID of the newest-first window that ends at `high`: the window reaches down to the
 * RECONCILE_WINDOW_SIZE-th live local UID, or to the first UID when fewer are left. A window
 * spans messages rather than UIDs, so a folder whose UIDs are spread thin, such as an Inbox that
 * is emptied regularly, needs no more windows than its message count requires.
 *
 * The provider also lists the messages Mail keeps no record of: the drafts it skips outside the
 * Drafts folder, and any other surplus of the remote count. While either reaches a window's size,
 * a window spans RECONCILE_WINDOW_SIZE UIDs instead, so one window never lists much more than two
 * windows' worth of messages.
 */
const newestFirstWindowLow = async (params: {
  folderId: string;
  uidValidity: string;
  draftsFolder: boolean;
  high: number;
  remoteMessages: number;
  skippedDrafts: number;
}): Promise<number> => {
  const local = await countLiveUids(sql, params.folderId, params.uidValidity, params.draftsFolder, Number.MAX_SAFE_INTEGER);
  if (Math.max(params.skippedDrafts, params.remoteMessages - local) >= RECONCILE_WINDOW_SIZE) {
    return Math.max(1, params.high - RECONCILE_WINDOW_SIZE + 1);
  }
  const [row] = params.draftsFolder
    ? await sql<{ uid: string }[]>`
        SELECT live.uid::text AS uid
        FROM (
          SELECT DISTINCT snapshot.uid
          FROM mail.draft_provider_snapshots snapshot
          WHERE snapshot.folder_id = ${params.folderId}::uuid
            AND snapshot.uid_validity = ${params.uidValidity}::numeric
            AND snapshot.uid <= ${params.high}::numeric
            AND snapshot.state IN ('active', 'appending', 'external', 'importing', 'retiring')
        ) AS live
        ORDER BY live.uid DESC
        OFFSET ${RECONCILE_WINDOW_SIZE - 1}
        LIMIT 1
      `
    : await sql<{ uid: string }[]>`
        SELECT rmr.uid::text AS uid
        FROM mail.remote_message_refs rmr
        WHERE rmr.folder_id = ${params.folderId}::uuid
          AND rmr.uid_validity = ${params.uidValidity}::numeric
          AND rmr.stale_at IS NULL
          AND rmr.uid <= ${params.high}::numeric
        ORDER BY rmr.uid DESC
        OFFSET ${RECONCILE_WINDOW_SIZE - 1}
        LIMIT 1
      `;
  return row ? Number(row.uid) : 1;
};

// UIDs the provider still lists but that have no live local record: a gap left
// by a lost batch or a wrongly retired message. Re-import them through the same
// envelope path backfill uses, at most one envelope batch at a time, starting at
// the side the window walks from.
const fetchReconcileImports = async (params: {
  uids: number[];
  newestFirst: boolean;
  runtime: SyncRuntime;
  folderPath: string;
  folderId: string;
  uidValidity: string;
  /** Whether a draft snapshot in the folder counts as a live local record. */
  trackedDrafts: boolean;
  signal: AbortSignal;
}): Promise<{ messages: ConnectorEnvelope[]; uids: number[]; truncated: boolean }> => {
  if (params.uids.length === 0) return { messages: [], uids: [], truncated: false };
  const missing = await sql<{ uid: string }[]>`
    SELECT remote.uid
    FROM jsonb_array_elements_text(${params.uids}::jsonb) AS remote(uid)
    WHERE NOT EXISTS (
      SELECT 1
      FROM mail.remote_message_refs rmr
      WHERE NOT ${params.trackedDrafts}::boolean
        AND rmr.folder_id = ${params.folderId}::uuid
        AND rmr.uid_validity = ${params.uidValidity}::numeric
        AND rmr.uid = remote.uid::numeric
        AND rmr.stale_at IS NULL
    )
    AND NOT EXISTS (
      SELECT 1
      FROM mail.draft_provider_snapshots snapshot
      WHERE ${params.trackedDrafts}::boolean
        AND snapshot.folder_id = ${params.folderId}::uuid
        AND snapshot.uid_validity = ${params.uidValidity}::numeric
        AND snapshot.uid = remote.uid::numeric
    )
    ORDER BY CASE WHEN ${params.newestFirst}::boolean THEN -remote.uid::numeric ELSE remote.uid::numeric END
    LIMIT ${ENVELOPE_BATCH_SIZE + 1}
  `;
  if (missing.length === 0) return { messages: [], uids: [], truncated: false };
  const truncated = missing.length > ENVELOPE_BATCH_SIZE;
  const uids = missing
    .slice(0, ENVELOPE_BATCH_SIZE)
    .map((row) => Number(row.uid))
    .sort((left, right) => left - right);
  const batch = await imapSmtpConnector.fetchEnvelopeBatch(
    params.runtime,
    {
      folderPath: params.folderPath,
      folderStableKey: params.folderId,
      uidValidity: params.uidValidity,
      highUid: uids.at(-1)!,
      lowUid: uids[0]!,
      limit: ENVELOPE_BATCH_SIZE,
      uids,
    },
    params.signal,
  );
  return { messages: batch.messages, uids, truncated };
};

/**
 * Live local UIDs of the folder: message references, or in the Drafts folder the drafts Mail
 * tracks there, in the states a reconcile window can retire. A retiring draft is still on the
 * server until Mail removes it.
 */
const countLiveUids = async (
  db: typeof sql,
  folderId: string,
  uidValidity: string,
  draftsFolder: boolean,
  maxUid: number,
): Promise<number> => {
  const [row] = draftsFolder
    ? await db<{ count: number }[]>`
        SELECT count(DISTINCT uid)::int AS count
        FROM mail.draft_provider_snapshots
        WHERE folder_id = ${folderId}::uuid
          AND uid_validity = ${uidValidity}::numeric
          AND uid <= ${maxUid}::numeric
          AND state IN ('active', 'appending', 'external', 'importing', 'retiring')
      `
    : await db<{ count: number }[]>`
        SELECT count(*)::int AS count
        FROM mail.remote_message_refs
        WHERE folder_id = ${folderId}::uuid
          AND uid_validity = ${uidValidity}::numeric
          AND uid <= ${maxUid}::numeric
          AND stale_at IS NULL
      `;
  return row?.count ?? 0;
};

/**
 * An IMAP server reports a removed message only to a client that has the folder open, so the
 * folder's message count shows that messages left it: a delete or a move in another client.
 * Once every UID is imported, the live local UIDs plus the drafts Mail skips outside the Drafts
 * folder match STATUS MESSAGES up to the folder's offset. More local UIDs start a newest-first
 * search through the reconcile windows, which ends as soon as the counts match again.
 *
 * Only a recount changes the skipped drafts, and only the counts themselves move the offset:
 * a higher remote count lowers it at once, a difference a complete search leaves raises it. A
 * message that leaves while a search runs, or before the next count check, is no such
 * difference: a search that retired a message and still leaves one searches again, so only a
 * search that found nothing to retire raises the offset. Should a removal still race such a
 * search, the next full reconciliation retires the message and lowers the offset again.
 *
 * New mail Mail has not imported yet is in this batch's count but not in Mail's, so a folder that
 * receives mail before every sync is compared with the count of the batch that imported the UIDs
 * up to highestSeenUid. That count is at most one batch old and can only show fewer removals than
 * happened; Mail's own changes since can make it look lower, so it never lowers the offset.
 */
const checkVanishedMessages = async (params: {
  cursor: EnvelopeCursor;
  status: Pick<FolderStatus, "uidValidity" | "uidNext" | "messages">;
  folderId: string;
  draftsFolder: boolean;
  countDrafts: (maxUid: number) => Promise<number>;
}): Promise<void> => {
  const { cursor, status } = params;
  if (!cursor.backfillComplete || cursor.incrementalNextHigh != null || cursor.reconcileNextLow != null) return;
  const current = status.uidNext - 1 === cursor.highestSeenUid;
  const messages = current ? status.messages : cursor.countedMessages;
  if (messages == null) return;
  const local = await countLiveUids(sql, params.folderId, status.uidValidity, params.draftsFolder, cursor.highestSeenUid);
  const offset = cursor.countOffset ?? 0;
  let uncounted = params.draftsFolder ? 0 : (cursor.remoteUncounted ?? 0);
  let gap = local + uncounted - messages;
  let draftsCounted = params.draftsFolder;
  if (gap !== offset && !params.draftsFolder && !(cursor.vanishedSearch && cursor.sweepNextHigh != null)) {
    // A skipped draft may have left or lost its flag: count the drafts before the counts decide.
    // Without that count the search still runs; it only costs more windows.
    const counted = await params.countDrafts(cursor.highestSeenUid).catch((error: unknown) => {
      log.warn("Mail could not count a folder's drafts and searches it for removed messages", {
        folderId: params.folderId,
        code: providerErrorCode(error, "DRAFT_COUNT_FAILED"),
        ...databaseFailure(error),
      });
      return null;
    });
    if (counted != null) uncounted = counted;
    draftsCounted = counted != null;
    gap = local + uncounted - messages;
  }
  cursor.remoteUncounted = uncounted;
  // The provider lists more messages than Mail counts: the folder's count runs that much higher.
  if (gap < offset && current) cursor.countOffset = gap;
  if (gap <= offset) {
    cursor.vanishedSearch = false;
    return;
  }
  if (cursor.vanishedSearch && cursor.sweepNextHigh != null) return;
  // A search that retired a message and still leaves a difference missed a message that left
  // meanwhile, in a window it had already searched or after it ended: it searches again.
  if (!cursor.vanishedSearch || cursor.searchRetired) {
    cursor.vanishedSearch = true;
    cursor.searchRetired = false;
    cursor.sweepNextHigh = cursor.highestSeenUid;
    cursor.sweepOlderDue = false;
    return;
  }
  // Every window was searched, none retired a message, and the counts still differ: this server
  // counts differently. A draft count the server refused may still include drafts that left, so
  // the offset then takes over the skipped drafts instead of counting on them.
  if (draftsCounted) {
    cursor.countOffset = gap;
  } else {
    cursor.countOffset = local - messages;
    cursor.remoteUncounted = 0;
  }
  cursor.vanishedSearch = false;
};

/**
 * A folder whose STATUS shows nothing Mail does not hold yet: no new UID, the same CONDSTORE
 * modification sequence and message count, and no import, flag walk, reconciliation or search
 * under way or due. A batch would only confirm what is stored, so the check claims no fence and
 * commits nothing. A server without CONDSTORE reports flag changes only through reconciliation
 * windows, and the Drafts folder records its projection on every batch, so neither ever counts
 * as unchanged. The count comparison runs on a copy of the cursor, as the batch would.
 */
const mayBeUnchangedFolder = (cursor: EnvelopeCursor, draftsFolder: boolean): boolean =>
  !draftsFolder &&
  cursor.highestModseq != null &&
  cursor.backfillComplete &&
  cursor.incrementalNextHigh == null &&
  cursor.flagNextLow == null &&
  cursor.flagTargetModseq == null &&
  cursor.reconcileNextLow == null &&
  cursor.vanishedSearch !== true &&
  cursor.sweepOlderDue !== true &&
  cursor.lastFullReconcileAt != null &&
  Date.now() - new Date(cursor.lastFullReconcileAt).getTime() < FULL_RECONCILE_INTERVAL_MS;

/** STATUS of a folder `mayBeUnchangedFolder` admits matches its cursor; see there. */
const isUnchangedFolder = async (params: {
  cursor: EnvelopeCursor;
  status: FolderStatus;
  folderId: string;
  countDrafts: (maxUid: number) => Promise<number>;
}): Promise<boolean> => {
  const { cursor, status } = params;
  if (
    status.highestModseq == null ||
    cursor.highestModseq == null ||
    BigInt(status.highestModseq) !== BigInt(cursor.highestModseq) ||
    cursor.uidValidity !== status.uidValidity ||
    cursor.highestSeenUid !== status.uidNext - 1 ||
    cursor.countedMessages !== status.messages
  ) {
    return false;
  }
  const checked = structuredClone(cursor);
  await checkVanishedMessages({
    cursor: checked,
    status,
    folderId: params.folderId,
    draftsFolder: false,
    countDrafts: params.countDrafts,
  });
  return Bun.deepEquals(checked, cursor);
};

/**
 * Confirms that an unchanged folder's stored state is what a commit would leave: the cursor the
 * check started from, the provider UID state, an active binding and connection at the selected
 * credential revision without errors, and settled resource and mailbox health. Anything else
 * takes a full batch, which records it. The resource's sync time moves on at most once a minute.
 */
const confirmUnchangedFolder = async (params: {
  folderId: string;
  bindingId: string;
  secretRevision: number;
  cursor: EnvelopeCursor;
  status: FolderStatus;
}): Promise<boolean> => {
  const [row] = await sql<{ settled: number }[]>`
    WITH settled AS MATERIALIZED (
      SELECT resource.id
      FROM mail.folders folder
      JOIN mail.remote_resources resource ON resource.id = folder.remote_resource_id
      JOIN mail.mailboxes mailbox ON mailbox.id = resource.mailbox_id
      JOIN mail.binding_folder_refs ref ON ref.folder_id = folder.id AND ref.binding_id = ${params.bindingId}::uuid
      JOIN mail.provider_bindings binding ON binding.id = ref.binding_id AND binding.remote_resource_id = resource.id
      JOIN mail.provider_connections connection ON connection.id = binding.connection_id
      WHERE folder.id = ${params.folderId}::uuid
        AND folder.envelope_cursor = ${params.cursor}::jsonb
        AND folder.sync_status = 'current'
        AND (ref.uid_validity, ref.uid_next, ref.highest_modseq) IS NOT DISTINCT FROM
          (${params.status.uidValidity}::numeric, ${params.status.uidNext}::numeric, ${params.status.highestModseq}::numeric)
        AND binding.state = 'active'
        AND binding.verified_secret_revision = ${params.secretRevision}
        AND binding.verified_scope_fingerprint = resource.scope_fingerprint
        AND binding.last_error_code IS NULL
        AND binding.last_error_message IS NULL
        AND connection.status = 'active'
        AND connection.secret_revision = ${params.secretRevision}
        AND connection.last_error_code IS NULL
        AND connection.last_error_message IS NULL
        AND resource.status = 'active'
        AND resource.last_error_code IS NULL
        AND resource.last_error_message IS NULL
        AND folder.sync_recovery_pending IS FALSE
        AND mailbox.sync_enabled = true
        AND mailbox.deleted_at IS NULL
        AND mailbox.health = 'active'
        AND mailbox.health_reason IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM mail.provider_bindings other WHERE other.remote_resource_id = resource.id AND other.state = 'degraded'
        )
    ), refreshed AS (
      UPDATE mail.remote_resources resource
      SET last_sync_at = now()
      FROM settled
      WHERE resource.id = settled.id
        AND (resource.last_sync_at IS NULL OR resource.last_sync_at < now() - interval '1 minute')
    )
    SELECT count(*)::int AS settled FROM settled
  `;
  return (row?.settled ?? 0) > 0;
};

const reconcileWindowStart = (uid: number): number => {
  const boundedUid = Math.max(1, Number.isSafeInteger(uid) ? uid : 1);
  return Math.floor((boundedUid - 1) / RECONCILE_WINDOW_SIZE) * RECONCILE_WINDOW_SIZE + 1;
};

/**
 * A message the sync skipped as a draft has no local reference. When the provider reports it
 * without `\Draft` at the same UID, the folder reconciles from that UID's window to import it.
 */
const reconcileRevealedDrafts = async (params: {
  db: typeof sql;
  folderId: string;
  uidValidity: string;
  changes: FlagChange[];
  cursor: EnvelopeCursor;
}): Promise<void> => {
  const uids = params.changes.filter((change) => !isProviderDraft(change)).map((change) => change.uid);
  if (uids.length === 0) return;
  const [revealed] = await params.db<{ uid: string | null }[]>`
    SELECT min(remote.uid::numeric)::text AS uid
    FROM jsonb_array_elements_text(${uids}::jsonb) AS remote(uid)
    WHERE NOT EXISTS (
      SELECT 1
      FROM mail.remote_message_refs ref
      WHERE ref.folder_id = ${params.folderId}::uuid
        AND ref.uid_validity = ${params.uidValidity}::numeric
        AND ref.uid = remote.uid::numeric
        AND ref.stale_at IS NULL
    )
  `;
  if (revealed?.uid == null) return;
  const start = reconcileWindowStart(Number(revealed.uid));
  params.cursor.reconcileNextLow = Math.min(params.cursor.reconcileNextLow ?? start, start);
};

export const commitSyncBatch = async (params: {
  db?: typeof sql;
  /** The commit reads the Drafts role itself, with the locked folder. */
  folder: Omit<FolderSyncRow, "is_drafts">;
  folderId: string;
  bindingId: string;
  secretRevision: number;
  fence: FenceClaim;
  status: FolderStatus;
  beforeCursor: EnvelopeCursor | null;
  cursor: EnvelopeCursor;
  uidValidityChanged: boolean;
  envelopeBatch: EnvelopeBatch | null;
  envelopeKind: "incremental" | "backfill" | null;
  flagChanges: FlagChange[];
  reconcileWindow: ReconcileWindow | null;
}): Promise<{
  hydratedIds: string[];
  draftImportSnapshotIds: string[];
  draftExportSnapshotIds: string[];
  flagsUpdated: number;
  removed: number;
  liveInvalidated: boolean;
}> => {
  const result = await (params.db ?? sql).begin(async (tx) => {
    const [resource] = await tx<{ id: string; recovering: boolean }[]>`
      SELECT id, (last_error_code IS NOT NULL OR last_error_message IS NOT NULL) AS recovering
      FROM mail.remote_resources
      WHERE id = ${params.folder.remote_resource_id}::uuid
        AND current_fence_token = ${params.fence.token}
        AND sync_generation = ${params.fence.generation}
        AND sync_run_id = ${params.fence.runId}::uuid AND sync_run_binding_id = ${params.bindingId}::uuid
        AND (sync_run_folder_id IS NULL OR sync_run_folder_id = ${params.folderId}::uuid)
        AND EXISTS (
          SELECT 1
          FROM mail.mailboxes m
          WHERE m.id = ${params.folder.mailbox_id}::uuid
            AND m.sync_enabled = true
            AND m.deleted_at IS NULL
        )
      FOR UPDATE
    `;
    if (!resource) throw Object.assign(new Error("Stale mail sync fence"), { code: "STALE_SYNC_FENCE" });
    // The Drafts role is read again with the locked folder: an administrator may have moved it
    // while the batch read the provider. Only a folder predating the recovery flag needs
    // its history once. Expiration of a successful run can never revive an old failure.
    const [lockedFolder] = await tx<{ id: string; reconcile_next_low: string | null; is_drafts: boolean; recovering: boolean }[]>`
      SELECT
        f.id,
        (EXISTS (
          SELECT 1 FROM mail.provider_bindings binding
          JOIN mail.provider_connections connection ON connection.id = binding.connection_id
          WHERE binding.id = ${params.bindingId}::uuid
            AND (binding.last_error_code IS NOT NULL OR binding.last_error_message IS NOT NULL
              OR connection.last_error_code IS NOT NULL OR connection.last_error_message IS NOT NULL)
        ) OR COALESCE(f.sync_recovery_pending, (
          SELECT terminal.state = 'failed' AND NOT EXISTS (
            SELECT 1 FROM mail.sync_runs completed
            WHERE completed.remote_resource_id = ${params.folder.remote_resource_id}::uuid AND completed.state = 'completed'
              AND completed.stats ->> 'folderId' = ${params.folderId}
              AND (completed.started_at, completed.id) > (terminal.started_at, terminal.id)
          ) FROM mail.sync_runs terminal
          WHERE terminal.remote_resource_id = ${params.folder.remote_resource_id}::uuid
            AND terminal.stats ->> 'folderId' = ${params.folderId}
            AND terminal.state <> 'completed' AND terminal.state <> 'running'
          ORDER BY terminal.started_at DESC, terminal.id DESC LIMIT 1
        ), false)) AS recovering,
        f.envelope_cursor ->> 'reconcileNextLow' AS reconcile_next_low,
        (
          EXISTS (
            SELECT 1
            FROM mail.folder_role_overrides override
            WHERE override.mailbox_id = ${params.folder.mailbox_id}::uuid AND override.role = 'drafts' AND override.folder_id = f.id
          )
          OR (
            f.role = 'drafts'
            AND NOT EXISTS (
              SELECT 1
              FROM mail.folder_role_overrides override
              WHERE override.mailbox_id = ${params.folder.mailbox_id}::uuid AND override.role = 'drafts'
            )
          )
        ) AS is_drafts
      FROM mail.folders f
      WHERE f.id = ${params.folderId}::uuid
      FOR UPDATE
    `;
    if (!lockedFolder) throw new Error("Folder disappeared during sync");
    // A reconcile request (push EXPUNGE, reconnect) may have rewound the stored
    // cursor while this batch ran; the batch result must not overwrite it.
    const storedReconcileLow = lockedFolder.reconcile_next_low == null ? null : Number(lockedFolder.reconcile_next_low);
    if (storedReconcileLow != null && storedReconcileLow !== (params.beforeCursor?.reconcileNextLow ?? null)) {
      params.cursor.reconcileNextLow = Math.min(storedReconcileLow, params.cursor.reconcileNextLow ?? storedReconcileLow);
    }
    const isDraftFolder = lockedFolder.is_drafts;
    if (params.uidValidityChanged && !isDraftFolder) {
      const hidden = await tx<{ remote_message_ref_id: string }[]>`
        WITH stale AS (
          UPDATE mail.remote_message_refs
          SET stale_at = now()
          WHERE folder_id = ${params.folderId}::uuid AND stale_at IS NULL
            AND uid_validity IS NOT NULL
          RETURNING id
        )
        UPDATE mail.message_placements mp
        SET deleted_at = now(), updated_at = now()
        FROM stale
        WHERE mp.remote_message_ref_id = stale.id
        RETURNING mp.remote_message_ref_id
      `;
      await keepLastKeptPlacements(
        tx,
        hidden.map((row) => row.remote_message_ref_id),
      );
    }

    const hydratedIds: string[] = [];
    let draftImportSnapshotIds: string[] = [];
    let draftExportSnapshotIds: string[] = [];
    let draftRemoved = 0;
    if (isDraftFolder) {
      const projection = await recordDraftFolderSyncInTransaction({
        db: tx,
        mailboxId: params.folder.mailbox_id,
        remoteResourceId: params.folder.remote_resource_id,
        bindingId: params.bindingId,
        folderId: params.folderId,
        uidValidity: params.status.uidValidity,
        uidValidityChanged: params.uidValidityChanged,
        envelopes: [...(params.envelopeBatch?.messages ?? []), ...(params.reconcileWindow?.imports ?? [])],
        reconcileWindow: params.reconcileWindow,
      });
      draftImportSnapshotIds = projection.importSnapshotIds;
      draftExportSnapshotIds = projection.exportSnapshotIds;
      draftRemoved = projection.removed;
    } else {
      for (const message of params.envelopeBatch?.messages ?? []) {
        if (isProviderDraft(message)) {
          // The folder's message count includes it; see checkVanishedMessages.
          params.cursor.remoteUncounted = (params.cursor.remoteUncounted ?? 0) + 1;
          continue;
        }
        hydratedIds.push(
          await ingestEnvelope({
            db: tx,
            mailboxId: params.folder.mailbox_id,
            remoteResourceId: params.folder.remote_resource_id,
            folderId: params.folderId,
            message,
            captureWorkflowTriggers: params.envelopeKind === "incremental",
          }),
        );
      }
      for (const message of params.reconcileWindow?.imports ?? []) {
        if (isProviderDraft(message)) continue;
        hydratedIds.push(
          await ingestEnvelope({
            db: tx,
            mailboxId: params.folder.mailbox_id,
            remoteResourceId: params.folder.remote_resource_id,
            folderId: params.folderId,
            message,
            captureWorkflowTriggers: false,
          }),
        );
      }
    }
    const flagsUpdated = isDraftFolder
      ? 0
      : await applyFlagChanges({
          db: tx,
          folderId: params.folderId,
          uidValidity: params.status.uidValidity,
          changes: [...params.flagChanges, ...(params.reconcileWindow?.flags ?? [])],
        });
    if (!isDraftFolder) {
      await reconcileRevealedDrafts({
        db: tx,
        folderId: params.folderId,
        uidValidity: params.status.uidValidity,
        changes: params.flagChanges,
        cursor: params.cursor,
      });
    }
    const removed = isDraftFolder
      ? draftRemoved
      : params.reconcileWindow
        ? await markMissingUids({
            db: tx,
            folderId: params.folderId,
            uidValidity: params.status.uidValidity,
            lowUid: params.reconcileWindow.low,
            highUid: params.reconcileWindow.high,
            existingUids: params.reconcileWindow.uids,
          })
        : 0;
    if (params.cursor.vanishedSearch && removed > 0) params.cursor.searchRetired = true;
    // A completed walk leaves Mail's messages in line with the provider's, but for removals while
    // it ran, so the gap it leaves is at most the folder's offset. An offset above it holds a
    // message removed during an earlier search, and a removal right after this walk would hide
    // behind it.
    if (
      params.reconcileWindow?.completesWalk &&
      params.cursor.backfillComplete &&
      params.status.uidNext - 1 === params.cursor.highestSeenUid
    ) {
      const local = await countLiveUids(tx, params.folderId, params.status.uidValidity, isDraftFolder, params.cursor.highestSeenUid);
      const gap = local + (isDraftFolder ? 0 : (params.cursor.remoteUncounted ?? 0)) - params.status.messages;
      if (gap < (params.cursor.countOffset ?? 0)) params.cursor.countOffset = gap;
    }
    await tx`
      UPDATE mail.folders
      SET
        envelope_cursor = ${params.cursor}::jsonb,
        sync_recovery_pending = false,
        sync_status = ${params.cursor.backfillComplete ? "current" : "syncing"},
        last_reconciled_at = CASE WHEN ${params.reconcileWindow != null} THEN now() ELSE last_reconciled_at END,
        last_sync_snapshot = (
          SELECT jsonb_build_object('startedAt', sync_run_started_at, 'uidValidity', ${params.status.uidValidity}::text,
            'statusHighUid', ${Math.max(0, params.status.uidNext - 1)}::bigint, 'statusModseq', ${params.status.highestModseq}::text)
          FROM mail.remote_resources WHERE id = ${params.folder.remote_resource_id}::uuid
        )
      WHERE id = ${params.folderId}::uuid
    `;
    await tx`
      UPDATE mail.binding_folder_refs
      SET
        uid_validity = ${params.status.uidValidity}::numeric,
        uid_next = ${params.status.uidNext}::numeric,
        highest_modseq = ${params.status.highestModseq}::numeric,
        last_verified_at = now()
      WHERE binding_id = ${params.bindingId}::uuid AND folder_id = ${params.folderId}::uuid
        AND (uid_validity, uid_next, highest_modseq) IS DISTINCT FROM
          (${params.status.uidValidity}::numeric, ${params.status.uidNext}::numeric, ${params.status.highestModseq}::numeric)
    `;
    const [binding] = await tx<{ connection_id: string }[]>`
      UPDATE mail.provider_bindings
      SET last_used_at = now(), last_error_code = NULL, last_error_message = NULL
      WHERE id = ${params.bindingId}::uuid
        AND state = 'active'
        AND verified_secret_revision = ${params.secretRevision}
        AND verified_scope_fingerprint = (
          SELECT scope_fingerprint FROM mail.remote_resources WHERE id = ${params.folder.remote_resource_id}::uuid
        )
      RETURNING connection_id
    `;
    if (!binding) throw Object.assign(new Error("Sync binding changed before commit"), { code: "STALE_SYNC_BINDING" });
    const [connection] = await tx<{ id: string; recovering: boolean }[]>`
      WITH eligible AS MATERIALIZED (
        SELECT id, (last_error_code IS NOT NULL OR last_error_message IS NOT NULL) AS recovering
        FROM mail.provider_connections
        WHERE id = ${binding.connection_id}::uuid
          AND status = 'active' AND secret_revision = ${params.secretRevision}
        FOR NO KEY UPDATE
      ), cleared AS (
        UPDATE mail.provider_connections connection
        SET last_error_code = NULL, last_error_message = NULL
        FROM eligible
        WHERE connection.id = eligible.id
          AND (connection.last_error_code IS NOT NULL OR connection.last_error_message IS NOT NULL)
      )
      SELECT id, recovering FROM eligible
    `;
    if (!connection) throw Object.assign(new Error("Sync credentials changed before commit"), { code: "STALE_SYNC_BINDING" });
    const changed =
      hydratedIds.length > 0 ||
      draftImportSnapshotIds.length > 0 ||
      draftExportSnapshotIds.length > 0 ||
      flagsUpdated > 0 ||
      removed > 0 ||
      params.uidValidityChanged;
    // Keep one successful recovery even if it changed no mail, so failures have a visible resolution.
    if (changed || resource.recovering || lockedFolder.recovering || connection.recovering)
      await recordSyncSuccess(tx, params.folder.remote_resource_id, params.fence.runId, {
        envelopeKind: params.envelopeKind,
        imported: hydratedIds.length,
        draftImportsQueued: draftImportSnapshotIds.length,
        draftExportsQueued: draftExportSnapshotIds.length,
        flagsUpdated,
        removed,
        // Diagnostic provider state; command progress uses the bounded folder checkpoint.
        statusHighUid: Math.max(0, params.status.uidNext - 1),
        statusModseq: params.status.highestModseq,
      });
    await tx`
      UPDATE mail.remote_resources
      SET status = 'active', last_sync_at = now(), last_error_code = NULL, last_error_message = NULL,
        sync_run_id = NULL, sync_run_binding_id = NULL, sync_run_kind = NULL,
        sync_run_folder_id = NULL, sync_run_started_at = NULL
      WHERE id = ${params.folder.remote_resource_id}::uuid
    `;
    await tx`
      WITH desired AS MATERIALIZED (
        SELECT id,
        CASE
          WHEN sync_enabled = false THEN 'paused'
          WHEN EXISTS (
            SELECT 1
            FROM mail.provider_bindings binding
            JOIN mail.remote_resources resource ON resource.id = binding.remote_resource_id
            WHERE resource.mailbox_id = ${params.folder.mailbox_id}::uuid AND binding.state = 'degraded'
          ) THEN 'degraded'
          ELSE ${params.cursor.backfillComplete ? "active" : "bootstrapping"}
        END AS health,
        CASE
          WHEN sync_enabled = false THEN 'Synchronization paused by a mailbox administrator'
          WHEN EXISTS (
            SELECT 1
            FROM mail.provider_bindings binding
            JOIN mail.remote_resources resource ON resource.id = binding.remote_resource_id
            WHERE resource.mailbox_id = ${params.folder.mailbox_id}::uuid AND binding.state = 'degraded'
          ) THEN 'One or more provider bindings require attention'
          ELSE ${params.cursor.backfillComplete ? null : "Historical synchronization in progress"}
        END AS health_reason
        FROM mail.mailboxes WHERE id = ${params.folder.mailbox_id}::uuid
        FOR NO KEY UPDATE
      )
      UPDATE mail.mailboxes mailbox
      SET health = desired.health, health_reason = desired.health_reason
      FROM desired
      WHERE mailbox.id = desired.id
        AND (mailbox.health, mailbox.health_reason) IS DISTINCT FROM (desired.health, desired.health_reason)
    `;
    // Persist the wake with the envelopes. A crash after commit cannot leave new mail waiting
    // for the minute scheduler; the hydration publisher reconciles outstanding generations.
    if (hydratedIds.length > 0) {
      await requestMailboxHydration(tx, params.folder.mailbox_id, {
        // Finish the envelope/flag continuation before promoting its bodies. Historical
        // imports and later body batches must not acquire an arrival sync's priority.
        foreground: params.envelopeKind === "incremental" && params.cursor.incrementalNextHigh == null && params.cursor.flagNextLow == null,
      });
    }
    const liveInvalidated = hydratedIds.length > 0 || flagsUpdated > 0 || removed > 0;
    if (liveInvalidated) {
      await enqueueMailInvalidation(tx, { mailboxId: params.folder.mailbox_id });
    }
    return { hydratedIds, draftImportSnapshotIds, draftExportSnapshotIds, flagsUpdated, removed, liveInvalidated };
  });
  if (result.liveInvalidated) mailLive.wake();
  return result;
};

/**
 * Works on one folder under a provider lease its caller holds: one batch of the folder, or only a
 * STATUS when that shows nothing new. A failure is recorded for the folder, its binding and the
 * mailbox before it is thrown. `mailboxId` is `null` when the folder is no longer synchronized; the
 * batch then did not reach the provider. `paced`: the caller already waited for the mailbox's slot.
 * `asking` runs before the batch connects to the mail server, which may take long to answer.
 */
const runFolderBatch = async (
  lease: HeldSyncLease,
  resource: string,
  folderId: string,
  options: { paced?: boolean; asking?: (() => void) | null } = {},
): Promise<{ batch: SyncBatchResult; mailboxId: string | null }> => {
  let mailboxId: string | null = null;
  let selectedBindingId: string | null = null;
  let selectedSecretRevision: number | null = null;
  let activeFence: FenceClaim | null = null;
  // An unchanged folder claims no fence. Until the batch claims one, a failure claims it to
  // record the failed run, as a batch that claimed it before reading the provider does.
  const failedRun: { claimFence: (() => Promise<FenceClaim>) | null } = { claimFence: null };
  try {
    const batch = await withLeaseHeartbeat<SyncBatchResult>({
      intervalMs: SYNC_LEASE_LOOK_MS,
      heartbeat: () => lease.confirm("during background work"),
      work: async (_assertLeaseActive, signal) => {
        const folder = await loadSyncFolder(folderId);
        if (!folder || folder.remote_resource_id !== resource) return emptyBatch();
        mailboxId = folder.mailbox_id;
        if (!options.paced) await waitForMailProviderSlot(folder.remote_resource_id, signal);
        const execution = await resolveMailExecution({
          mailboxId: folder.mailbox_id,
          operation: "backgroundSync",
          folderRequirements: [{ folderId, rights: ["read"] }],
        });
        if (!execution.ok || !execution.data.bindingId || !execution.data.connectionId) {
          throw Object.assign(new Error("No eligible sync binding"), { code: "NO_SYNC_BINDING" });
        }
        const secretRevision = execution.data.secretRevision;
        if (secretRevision == null) {
          throw Object.assign(new Error("Selected sync binding has no credential revision"), { code: "CREDENTIAL_REVISION_MISSING" });
        }
        selectedBindingId = execution.data.bindingId;
        selectedSecretRevision = secretRevision;
        const folderExecution = execution.data.folders[folderId];
        if (!folderExecution) throw Object.assign(new Error("Selected sync binding has no folder locator"), { code: "NO_FOLDER_LOCATOR" });
        const bindingId = execution.data.bindingId;
        const runtimeSnapshot = await loadResolvedRuntimeSnapshot(execution.data.connectionId, secretRevision);
        // The batch's provider reads share one IMAP connection, and the next batch of this account in
        // this process, such as the next folder of the same minute, may take it over.
        const reuseKey = `${execution.data.connectionId}:${secretRevision}`;
        options.asking?.();
        return imapSmtpConnector.withSession(
          runtimeSnapshot.runtime,
          async (runtime) => {
            const beforeCursor = parseCursor(folder.envelope_cursor);
            const draftsFolder = folder.is_drafts;
            const readStatus = async (): Promise<FolderStatus> => {
              const status = await imapSmtpConnector.getFolderStatus(runtime, folderExecution.path, signal);
              await lease.confirm("after status refresh");
              return status;
            };
            const draftCounter = (uidValidity: string) => (maxUid: number) =>
              imapSmtpConnector.countDraftMessages(runtime, folderExecution.path, uidValidity, maxUid, signal);
            // Most checks of a quiet folder find nothing new. Such a check reads STATUS first and ends
            // before it claims a fence or records a run. A waiting sync command needs a fresh
            // folder checkpoint, so its folder takes the fenced commit path.
            if (beforeCursor && mayBeUnchangedFolder(beforeCursor, draftsFolder) && !(await folderSyncAwaited(folderId))) {
              failedRun.claimFence = () => claimFence(folder.remote_resource_id, bindingId, "incremental", folderId);
              const status = await readStatus();
              if (
                (await isUnchangedFolder({ cursor: beforeCursor, status, folderId, countDrafts: draftCounter(status.uidValidity) })) &&
                (await confirmUnchangedFolder({ folderId, bindingId, secretRevision, cursor: beforeCursor, status }))
              ) {
                return { ...emptyBatch(), unchanged: true };
              }
              failedRun.claimFence = null;
            }
            const fence = await claimFence(folder.remote_resource_id, bindingId, "incremental", folderId);
            activeFence = fence;
            // A rebuild or transport change reset the folder after the batch read it; the next batch
            // starts from the reset cursor.
            if (fence.generation !== Number(folder.sync_generation)) {
              throw Object.assign(new Error("Mail folder was reset during sync"), { code: "STALE_SYNC_FENCE" });
            }
            // Read after the claim: a completed run covers what the provider held when it started.
            const status = await readStatus();
            const currentHighUid = Math.max(0, status.uidNext - 1);
            const uidValidityChanged = Boolean(beforeCursor && beforeCursor.uidValidity !== status.uidValidity);
            const countDrafts = draftCounter(status.uidValidity);
            const cursor =
              !beforeCursor || uidValidityChanged
                ? initialCursor(status.uidValidity, currentHighUid, status.highestModseq)
                : structuredClone(beforeCursor);

            await checkVanishedMessages({ cursor, status, folderId, draftsFolder, countDrafts });

            const envelope = await fetchEnvelopeStep({
              cursor,
              currentHighUid,
              runtime,
              folderPath: folderExecution.path,
              folderId,
              uidValidity: status.uidValidity,
              signal,
            });
            const envelopeBatch = envelope.batch;
            if (envelopeBatch) await lease.confirm("after envelope fetch");
            // Once this batch commits, Mail holds every UID this count covers; see checkVanishedMessages.
            cursor.countedMessages = cursor.backfillComplete && cursor.highestSeenUid === currentHighUid ? status.messages : null;

            const flagChanges = await fetchFlagStep({
              cursor,
              currentHighUid,
              runtime,
              folderPath: folderExecution.path,
              uidValidity: status.uidValidity,
              highestModseq: status.highestModseq,
              signal,
            });
            if (flagChanges.length > 0) await lease.confirm("after flag fetch");

            const reconcileWindow = await fetchReconcileStep({
              cursor,
              currentHighUid,
              remoteMessages: status.messages,
              highestModseq: status.highestModseq,
              runtime,
              folderPath: folderExecution.path,
              folderId,
              uidValidity: status.uidValidity,
              draftsFolder,
              fetchedUids: new Set(
                (envelopeBatch?.messages ?? [])
                  .filter((message) => draftsFolder || !isProviderDraft(message))
                  .map((message) => Number(message.remoteRef.uid)),
              ),
              signal,
            });
            if (reconcileWindow) await lease.confirm("after UID reconciliation");

            await lease.confirm("before commit");
            const result = await commitSyncBatch({
              folder,
              folderId,
              bindingId,
              secretRevision,
              fence,
              status,
              beforeCursor,
              cursor,
              uidValidityChanged,
              envelopeBatch,
              envelopeKind: envelope.kind,
              flagChanges,
              reconcileWindow,
            });

            await enqueueDraftImports(result.draftImportSnapshotIds);
            await Promise.all(result.draftExportSnapshotIds.map((snapshotId) => enqueueDraftProjectionSnapshot(snapshotId)));
            // A sweep that started before this batch ends at its own target; mail that arrived after
            // it is next, without waiting for the next scheduled sync.
            const newMailPending = cursor.incrementalNextHigh != null || cursor.highestSeenUid < currentHighUid;
            const hasMore =
              newMailPending ||
              !cursor.backfillComplete ||
              cursor.flagNextLow != null ||
              cursor.reconcileNextLow != null ||
              (cursor.vanishedSearch === true && cursor.sweepNextHigh != null) ||
              cursor.sweepOlderDue === true;
            return {
              hasMore,
              syncPending: newMailPending || cursor.flagNextLow != null,
              imported: result.hydratedIds.length,
              uidValidityReset: uidValidityChanged,
              draftImportsQueued: result.draftImportSnapshotIds.length,
              draftExportsQueued: result.draftExportSnapshotIds.length,
              flagsUpdated: result.flagsUpdated,
              removed: result.removed,
            };
          },
          {
            reuseKey,
            // Only the next folder check of this account takes a kept connection over. While a send,
            // a command or other work already waits for the account, the check keeps none, so it adds
            // no idle connection at the provider next to that work.
            keep: async () => !(await providerLeaseWaitedForByOtherWork(folder.remote_resource_id)),
          },
        );
      },
    });
    return { batch, mailboxId };
  } catch (error) {
    await recordProviderFailure(resource, error);
    const code = normalizeSyncErrorCode(error);
    // A failure while the quiet check reads STATUS records state only under the fence it claims
    // now; without one, another batch may own the folder.
    let fenced = failedRun.claimFence === null;
    if (
      failedRun.claimFence &&
      code !== "SYNC_LEASE_LOST" &&
      code !== "SYNC_JOB_LEASE_LOST" &&
      (await mailProviderOperationMutex()
        .extend(lease.lock, { ttlMs: SYNC_LEASE_MS })
        .catch(() => false))
    ) {
      const fence = await failedRun.claimFence().catch(() => null);
      if (fence) {
        activeFence = fence;
        fenced = true;
      }
    }
    if (activeFence)
      await closeSyncClaim(sql, resource, activeFence, { state: "failed", code, message: "Mail synchronization failed" }).catch((cause) =>
        log.error("Failed to close the sync claim", { error: cause }),
      );
    if (
      fenced &&
      code !== "MAIL_RATE_LIMITED" &&
      code !== "SYNC_LEASE_LOST" &&
      code !== "SYNC_JOB_LEASE_LOST" &&
      code !== "STALE_SYNC_FENCE" &&
      code !== "STALE_SYNC_BINDING" &&
      code !== "MAILBOX_TRANSPORT_CHANGED"
    ) {
      await recordSyncFailure({
        folderId,
        bindingId: selectedBindingId,
        secretRevision: selectedSecretRevision,
        fence: activeFence,
        error,
      });
    }
    throw error;
  }
};

/**
 * Imports one batch of the folder. Syncs and background work take turns with commands of the
 * same mailbox. A sync that checks for new mail gets a head start over background work; a batch
 * that continues with older mail is `background` work. The first batch after the provider pushed
 * a change ranks as a `command`, see `pushedSyncKey`.
 */
export const syncFolderBatch = async (
  folderId: string,
  jobHeartbeat: () => Promise<void>,
  priority: ProviderLeasePriority = "sync",
  options: { remoteResourceId?: string; park?: (left: string | null) => string } = {},
): Promise<SyncBatchResult> => {
  // A job that knows its folder's remote mailbox asks for the lease before it reads the folder,
  // so a turn that finds the lease busy costs no database statement. The batch reads the folder
  // under the lease either way.
  const preloaded = options.remoteResourceId ? null : await loadSyncFolder(folderId);
  const resource = preloaded ? preloaded.remote_resource_id : options.remoteResourceId;
  if (!resource) return emptyBatch();

  const waiter = folderSyncWaiter(folderId);
  const askedAt = leaseClock();
  const turn = await acquireProviderLease({
    resource,
    waiter,
    priority,
    ttlMs: SYNC_LEASE_MS,
    ...(options.park ? { park: options.park } : {}),
  });
  if (!turn.lock) throw Object.assign(leaseUnavailable(turn, "Mail sync resource is busy"), { parked: turn.parked, left: turn.left });
  await countServedFolderTurn(resource);
  let result: Awaited<ReturnType<typeof runFolderBatch>>;
  let next: { waiter: string; priority: ProviderLeasePriority } | undefined;
  try {
    // Losing this only costs an additional check.
    await dropDueFolder(resource, folderId).catch(() => undefined);
    result = await runFolderBatch(holdSyncLease(turn.lock, askedAt, jobHeartbeat), resource, folderId);
    const { batch } = result;
    // Reserve the turn for the continuation runSyncFolderJob resubmits for a request made while
    // this batch ran, with the rank that continuation asks with.
    const requested =
      !(batch.hasMore && batch.syncPending) && Number(await redis.send("EXISTS", [syncRequestKey(folderId)]).catch(() => 0)) > 0;
    const pushed = requested && Number(await redis.send("EXISTS", [pushedSyncKey(folderId)]).catch(() => 0)) > 0;
    if (batch.hasMore || requested)
      next = { waiter, priority: pushed ? "command" : batch.syncPending || requested ? "sync" : "background" };
  } finally {
    await releaseProviderLease(turn.lock, next);
  }
  // Only a batch that worked on its folder reached the provider; one whose folder was gone did not.
  if (result.mailboxId) await recordProviderReachable(resource);
  // The immediate wake follows lease release; the recovery publisher can race this release,
  // in which case the hydration job resubmits through normal provider contention.
  if (result.mailboxId && result.batch.imported > 0) await wakeMailboxHydration(result.mailboxId);
  return result.batch;
};

/**
 * The error of a turn that did not get the provider lease: `PROVIDER_UNREACHABLE` while the
 * mailbox's provider breaker is open, which ends the job's turn without counting as done, and
 * otherwise `SYNC_BUSY`, routine contention that retries soon.
 */
const leaseUnavailable = (turn: { retryAfterMs: number; unreachableForMs: number | null }, busyMessage: string): Error =>
  turn.unreachableForMs !== null
    ? Object.assign(new Error("The mail server did not answer recent connection attempts; Mail tries again later"), {
        code: "PROVIDER_UNREACHABLE",
        retryAfterMs: turn.unreachableForMs,
      })
    : Object.assign(new Error(busyMessage), { code: "SYNC_BUSY", retryAfterMs: turn.retryAfterMs });

const normalizeSyncErrorCode = (error: unknown): string => {
  return providerErrorCode(error, "MAIL_SYNC_FAILED");
};

// The JMAP account scan shares this stall budget: as many bucket restarts, then this long a pause.
export const SYNC_FOLDER_MAX_ATTEMPTS = 5;
// Data the database rejects fails the same way on every attempt. The folder waits as long as an
// errored binding waits for its next verification instead of repeating the failure every minute.
export const SYNC_FOLDER_DATA_ERROR_RECHECK_MS = 15 * 60_000;

// A sync requested while the folder's job runs joins that job and keeps its input. This marker
// lets the job's next batch rank as a folder sync again, or gives the request a batch of its own
// when the job would end. A request counts this long: it outlasts a long batch and a few retries.
export const FOLDER_SYNC_REQUEST_MS = 10 * 60_000;
const syncRequestKey = (folderId: string): string => `mail:sync-requested:${folderId}`;
// The provider announced new mail in the folder, usually the Inbox, and a person may be waiting
// for it. Set with the request marker above, which the job reads on each turn; the job
// reads this one only when a request joined, so busy turns cost nothing more. The folder's next
// batch then ranks as a command instead of waiting behind every folder check of the mailbox.
// Folder syncs still get every other turn: the lease alternates commands with other work. Each
// folder has one job, so a provider that pushes without pause takes at most every other turn, and
// a person's command waits for at most one such batch and one further turn of other work. Only
// that first batch ranks so; its continuations rank as before.
const pushedSyncKey = (folderId: string): string => `mail:sync-pushed:${folderId}`;
// A waiting sync settles on the folder checkpoint (requestedSyncProgress), so its next batch
// commits a fresh checkpoint even when STATUS is unchanged; history still omits empty successes.
const awaitedSyncKey = (folderId: string): string => `mail:sync-awaited:${folderId}`;
const folderSyncAwaited = async (folderId: string): Promise<boolean> =>
  Number(await redis.send("EXISTS", [awaitedSyncKey(folderId)]).catch(() => 1)) > 0;
// When the folder's job last gave up, as long as a request counts. A job can give up before it
// records a run, for example when no binding may read the folder, so its runs cannot say so.
const syncGaveUpKey = (folderId: string): string => `mail:sync-gave-up:${folderId}`;

/** The sync of the folders gave up; a sync request that waits for one of them learns when. */
const markFoldersDegraded = async (folderIds: string[]): Promise<void> => {
  try {
    // Database time, like the request time it is compared with.
    const folders = await sql<{ id: string; gave_up_at: Date }[]>`
      UPDATE mail.folders SET sync_status = 'degraded'
      WHERE id = ANY(${toPgUuidArray(folderIds)}::uuid[]) AND sync_status <> 'excluded'
      RETURNING id, now() AS gave_up_at
    `;
    await Promise.all(
      folders.map((folder) =>
        redis.send("SET", [syncGaveUpKey(folder.id), String(folder.gave_up_at.getTime()), "PX", String(FOLDER_SYNC_REQUEST_MS)]),
      ),
    );
  } catch (cause) {
    log.error("Failed to mark Mail folders as degraded", { folderIds, error: cause });
  }
};

// The folder has a job of its own: it imports older mail, waits after a failure, waits for the
// lease, or answers a request. The scheduler then asks that job, as a person's request does,
// instead of having the mailbox check look at the folder too, so a pause after a failure stays one.
// A job removes the mark in the step in which it finds no further request. It outlasts the longest
// pause, SYNC_FOLDER_DATA_ERROR_RECHECK_MS; one that is lost only costs an additional check.
const folderJobKey = (folderId: string): string => `mail:sync-job:${folderId}`;
const FOLDER_JOB_MARK_MS = 20 * 60_000;
/** The folder's own job in the provider lease line. */
const folderSyncWaiter = (folderId: string): string => `sync-folder:${folderId}`;

// KEYS: request marker, job mark. Removes the mark unless a request came. Returns 1 when it did.
const closeFolderJobScript = `
  if redis.call("EXISTS", KEYS[1]) == 1 then return 0 end
  redis.call("DEL", KEYS[2])
  return 1
`;

/** Ends the folder's job; false when a sync was requested meanwhile, so the job has to go on. */
const closeFolderJob = async (folderId: string): Promise<boolean> =>
  Number(await redis.send("EVAL", [closeFolderJobScript, "2", syncRequestKey(folderId), folderJobKey(folderId)])) === 1;

// A job that found no further request ends within milliseconds, but its key stays taken until the
// broker confirms the end.
const FOLDER_JOB_END_MS = 5_000;
const FOLDER_JOB_END_LOOK_MS = 50;

/** Submits a job again until the one that is ending under the same key is gone, or for as long as `submit` returns true. */
const submitAfterEnd = (submit: () => Promise<boolean>): Promise<void> | null =>
  syncTasks.run(async () => {
    const deadline = performance.now() + FOLDER_JOB_END_MS;
    do await Bun.sleep(FOLDER_JOB_END_LOOK_MS);
    while ((await submit()) && performance.now() < deadline);
  });

const submitFolderJob = async (input: SyncFolderJobInput, delayMs?: number): Promise<{ duplicate: boolean }> =>
  syncFolderJob().submit({ coalesce: true, key: `folder:${input.folderId}`, input, ...(delayMs ? { delayMs } : {}) });

/** Queues the folder's own job; one that is queued or running already keeps its input. */
const queueFolderJob = async (input: SyncFolderJobInput, delayMs?: number): Promise<{ ending: boolean }> => {
  const mark = await redis.send("SET", [folderJobKey(input.folderId), "1", "PX", String(FOLDER_JOB_MARK_MS), "GET"]);
  const { duplicate } = await submitFolderJob(input, delayMs);
  return { ending: duplicate && mark === null };
};

/**
 * Queues a job for a sync request. One that comes while the folder's last job ends, after that
 * job's final look for requests, joined a job that no longer sees it: it asks again until that job
 * is gone, without keeping the caller waiting. A job of a Mail process on an earlier version has no
 * mark either and looks for the request itself.
 */
const requestFolderJob = async (input: SyncFolderJobInput): Promise<void> => {
  if (!(await queueFolderJob(input)).ending) return;
  const again = submitAfterEnd(async () => (await submitFolderJob(input)).duplicate);
  void again?.catch((error) =>
    log.warn("A Mail folder sync request waits for the next scheduled check", { ...input, code: normalizeSyncErrorCode(error) }),
  );
};

/**
 * `backfill` marks a continuation that only imports older mail or reconciliation windows.
 * `pushed` carries a push the job took up across the turns that find the lease busy.
 * `remoteResourceId` is the folder's remote mailbox: a job learns it in its first turn and carries it,
 * so its later turns ask for the lease without a database statement. `checkFailed`: the check of the
 * mailbox already failed for the folder, which counts as the first attempt.
 */
type SyncFolderJobInput = { folderId: string; backfill?: boolean; remoteResourceId?: string; pushed?: boolean; checkFailed?: boolean };

/** The input a parked folder job left, or `null` when it is not one. */
const parkedFolderSyncInput = (left: string | null): SyncFolderJobInput | null => {
  if (!left) return null;
  try {
    const input: unknown = JSON.parse(left);
    return input && typeof input === "object" && typeof (input as SyncFolderJobInput).folderId === "string"
      ? (input as SyncFolderJobInput)
      : null;
  } catch {
    return null;
  }
};

/** Starts the check of a mailbox that parked, before its own job in the queue comes. */
const wakeParkedFolderCheck = async (left: string): Promise<void> => {
  const parsed = folderCheckInputSchema.safeParse(JSON.parse(left));
  if (!parsed.success) return;
  const submitted = syncTasks.run(() => submitWaitingFolderCheck(parsed.data));
  if (!submitted) throw new Error("Mail is stopping");
  await submitted;
};

// The checks that wait while this process probes the mail server of another mailbox, by remote
// mailbox. The next one starts when the probe has ended. This only makes them faster: each has a job
// in the queue that comes by itself, also when this process ends.
const checksBehindProbe = new Map<string, FolderCheckInput>();
const PROBE_LOOK_MS = 100;
let probeLook: ReturnType<typeof setInterval> | undefined;

const stopProbeLook = (): void => {
  clearInterval(probeLook);
  probeLook = undefined;
};

const startWaitingCheck = async (input: FolderCheckInput): Promise<void> => {
  try {
    await submitWaitingFolderCheck(input);
  } catch (error) {
    log.warn("A waiting Mail folder check starts a few seconds later", {
      remoteResourceId: input.remoteResourceId,
      code: normalizeSyncErrorCode(error),
    });
  }
};

const startNextCheckBehindProbe = (): void => {
  const [input] = checksBehindProbe.values();
  if (!input) return stopProbeLook();
  if (providerProbeFree() && syncTasks.run(() => startWaitingCheck(input))) checksBehindProbe.delete(input.remoteResourceId);
};

const waitBehindProbe = (input: FolderCheckInput): void => {
  checksBehindProbe.set(input.remoteResourceId, input);
  // runtime-timer: runs only while a check waits; the callback submits through a task tracker, which quiesce gates.
  probeLook ??= setInterval(startNextCheckBehindProbe, PROBE_LOOK_MS);
};

/** A process that stops gives the checks that wait for its probe to the others at once. */
const giveBackChecksBehindProbe = async (): Promise<void> => {
  stopProbeLook();
  const waiting = [...checksBehindProbe.values()];
  checksBehindProbe.clear();
  await Promise.all(waiting.map(startWaitingCheck));
};

/**
 * Starts a parked folder job, folder check, or JMAP account job, again with the input it left. A
 * process that stops queues nothing, and the waiter parks again until another release or the
 * scheduler wakes it. The one handler the lease line calls for every parked waiter.
 */
const wakeParkedFolderSync = async (waiter: string, left: string): Promise<void> => {
  if (waiter.startsWith(JMAP_ACCOUNT_WAITER_PREFIX)) {
    const account = parkedJmapAccountInput(left);
    if (account && !(await submitJmapAccountJob(account))) throw new Error("Mail is stopping");
    return;
  }
  if (waiter.startsWith(FOLDER_CHECK_WAITER_PREFIX)) return wakeParkedFolderCheck(left);
  const input = waiter.startsWith("sync-folder:") ? parkedFolderSyncInput(left) : null;
  if (!input) return;
  const submitted = syncTasks.run(() => syncFolderJob().submit({ coalesce: true, key: `folder:${input.folderId}`, input }));
  if (!submitted) throw new Error("Mail is stopping");
  // A repeated wake of a job that is already queued or running starts nothing.
  if (!(await submitted).duplicate) countFolderSyncTrigger("woken");
};
onParkedProviderWaiterWake(wakeParkedFolderSync);

/** Delivery of a provider sync job: the folder job's, which the JMAP account job shares. */
export const SYNC_FOLDER_DELIVERY = {
  ackWaitMs: 3 * 60_000,
  maxAttempts: SYNC_FOLDER_MAX_ATTEMPTS,
  backoffMs: [5_000, 10_000, 20_000, 40_000],
} as const;

const syncFolderJob = lazySync((sync) =>
  sync.job<SyncFolderJobInput>({
    id: "mail:sync-folder",
    delivery: { ...SYNC_FOLDER_DELIVERY, backoffMs: [...SYNC_FOLDER_DELIVERY.backoffMs] },
  }),
);

/**
 * `mail:sync-jmap-account` (jmap-account-job.ts): one job per JMAP account. `phase` is only the
 * lease rank the next turn asks with, `delta` as a folder sync and `scan` as background work; the
 * stored checkpoint decides what the turn does. No secret, Session or message ID goes in.
 */
export const jmapAccountJobInputSchema = z.strictObject({ remoteResourceId: z.uuid(), phase: z.enum(["delta", "scan"]) });
export type JmapAccountJobInput = z.infer<typeof jmapAccountJobInputSchema>;
export const JMAP_ACCOUNT_WAITER_PREFIX = "sync-jmap-account:";
export const jmapAccountWaiter = (remoteResourceId: string): string => `${JMAP_ACCOUNT_WAITER_PREFIX}${remoteResourceId}`;
export const jmapAccountJob = lazySync((sync) =>
  sync.job<JmapAccountJobInput>({
    id: "mail:sync-jmap-account",
    delivery: { ...SYNC_FOLDER_DELIVERY, backoffMs: [...SYNC_FOLDER_DELIVERY.backoffMs] },
  }),
);

/** The input a parked account job left, or `null` when it is not one. */
export const parkedJmapAccountInput = (left: string | null): JmapAccountJobInput | null => {
  if (!left) return null;
  try {
    const input = jmapAccountJobInputSchema.safeParse(JSON.parse(left));
    return input.success ? input.data : null;
  } catch {
    return null;
  }
};

/**
 * Queues the account's job, one queued or running per account. Returns false while Mail stops or
 * is quiesced: it then queues nothing, as for folder syncs.
 */
export const submitJmapAccountJob = async (input: JmapAccountJobInput): Promise<boolean> => {
  const parsed = jmapAccountJobInputSchema.parse(input);
  const submitted = syncTasks.run(() =>
    jmapAccountJob().submit({ coalesce: true, key: `account:${parsed.remoteResourceId}`, input: parsed }),
  );
  if (!submitted) return false;
  await submitted;
  return true;
};

/** Runs one `mail:sync-folder` attempt in a folder place and returns its counted outcome. */
const runSyncFolderJobOutcome = async (
  ctx: Pick<JobContext<SyncFolderJobInput>, "input" | "heartbeat" | "resubmit">,
): Promise<SyncBatchResult | { deferred: string }> => {
  const place = await waitForFolderPlace(() => ctx.heartbeat());
  try {
    return await runSyncFolderAttempt(ctx);
  } finally {
    place.leave();
  }
};

const runSyncFolderAttempt = async (
  ctx: Pick<JobContext<SyncFolderJobInput>, "input" | "heartbeat" | "resubmit">,
): Promise<SyncBatchResult | { deferred: string }> => {
  const { folderId } = ctx.input;
  let backfill = ctx.input.backfill === true;
  let pushed = ctx.input.pushed === true;
  let carried: { remoteResourceId?: string } = ctx.input.remoteResourceId ? { remoteResourceId: ctx.input.remoteResourceId } : {};
  try {
    await redis.send("SET", [folderJobKey(folderId), "1", "PX", String(FOLDER_JOB_MARK_MS)]);
    // The first turn reads which remote mailbox the folder belongs to, as each turn did before;
    // every later turn carries it.
    if (!carried.remoteResourceId) {
      const remoteResourceId = await loadFolderRemoteResource(folderId);
      if (remoteResourceId) carried = { remoteResourceId };
    }
    // A sync requested meanwhile joined this job. Its next batch checks for new mail before it
    // continues with older mail, so it ranks as a folder sync.
    if ((await redis.send("GETDEL", [syncRequestKey(folderId)])) != null) {
      backfill = false;
      if ((await redis.send("GETDEL", [pushedSyncKey(folderId)])) != null) pushed = true;
    }
    // A job that finds the lease held parks with its input, unless it does not know its remote
    // mailbox: the release that makes it next in line starts it again (wakeParkedFolderSync).
    // An input left by an earlier job of the folder that parked joins this one's.
    const park = carried.remoteResourceId
      ? (left: string | null): string => {
          const earlier = parkedFolderSyncInput(left);
          if (earlier?.pushed) pushed = true;
          if (earlier && earlier.backfill !== true) backfill = false;
          return JSON.stringify({ folderId, backfill, ...(pushed ? { pushed } : {}), ...carried } satisfies SyncFolderJobInput);
        }
      : undefined;
    const data = await syncFolderBatch(folderId, () => ctx.heartbeat(), pushed ? "command" : backfill ? "background" : "sync", {
      ...carried,
      ...(park ? { park } : {}),
    });
    countFolderBatch(data.unchanged ? "unchanged" : "committed");
    if (data.hasMore) {
      countFolderSyncTrigger("continuation");
      ctx.resubmit({ delayMs: 0, input: { folderId, backfill: !data.syncPending, ...carried } });
    }
    // A sync requested while this batch ran may have come after the batch checked for new mail.
    else if (!(await closeFolderJob(folderId))) ctx.resubmit({ delayMs: 0, input: { folderId, ...carried } });
    return data;
  } catch (error) {
    const code = normalizeSyncErrorCode(error);
    // A turn that did not park may still have taken over what an earlier job of the folder left
    // when it parked; its push and new-mail check go on with this job.
    const left = parkedFolderSyncInput((error as { left?: string | null } | null)?.left ?? null);
    if (left?.pushed) pushed = true;
    if (left && left.backfill !== true) backfill = false;
    if (code === "MAILBOX_TRANSPORT_CHANGED") {
      countFolderBatch("deferred");
      if (!(await closeFolderJob(folderId))) ctx.resubmit({ delayMs: 0, input: { folderId, ...carried } });
      return { deferred: code };
    }
    if (code === "MAIL_RATE_LIMITED") {
      countFolderBatch("deferred");
      countFolderSyncTrigger("rate_limited");
      ctx.resubmit({ delayMs: retryAfterMs(error, 5_000), input: { folderId, backfill, ...(pushed ? { pushed } : {}), ...carried } });
      return { deferred: code };
    }
    // The mail server did not answer recent connection attempts, and its breaker keeps the job from
    // trying again yet. The turn is neither done nor a failed attempt: the folder shows that its
    // sync gave up, so a sync someone waits for ends, and the scheduler queues the folder again once
    // the breaker's window ends. Retrying here would only ask the breaker again. A push the job took
    // up keeps its rank as for a busy lease: the job comes back once, when the window ends.
    if (code === "PROVIDER_UNREACHABLE") {
      countFolderBatch("unreachable");
      await markFoldersDegraded([folderId]);
      if (pushed) ctx.resubmit({ delayMs: providerBusyRetryAfterMs(error), input: { folderId, backfill, pushed, ...carried } });
      else if (!(await closeFolderJob(folderId))) ctx.resubmit({ delayMs: 0, input: { folderId, ...carried } });
      return { deferred: code };
    }
    // A sibling job holds the remote resource: routine contention, not a failed attempt. A job
    // that parked ends; a wake that came while it still ran started no new job, so it goes on.
    if (code === "SYNC_BUSY") {
      countFolderBatch("deferred");
      countFolderSyncTrigger("busy");
      const input = { folderId, backfill, ...(pushed ? { pushed } : {}), ...carried };
      if (!(error as { parked?: boolean }).parked) ctx.resubmit({ delayMs: providerBusyRetryAfterMs(error), input });
      else if (carried.remoteResourceId && (await providerLeaseWaiterWoken(carried.remoteResourceId, folderSyncWaiter(folderId))))
        ctx.resubmit({ delayMs: 0, input });
      return { deferred: code };
    }
    countFolderBatch("failed");
    // The failed run and the resource error are already recorded; retries and dead letters
    // would only repeat them, because the scheduler queues a degraded folder again.
    if (isPermanentDataError(error)) {
      await markFoldersDegraded([ctx.input.folderId]);
      log.error("Mail folder sync stopped on data the database rejected", {
        folderId: ctx.input.folderId,
        error,
        recheckInMs: SYNC_FOLDER_DATA_ERROR_RECHECK_MS,
      });
      ctx.resubmit({ delayMs: SYNC_FOLDER_DATA_ERROR_RECHECK_MS });
      return { deferred: code };
    }
    throw error;
  }
};

/**
 * Allows tests to drive the job's failure handling without its tracing wrapper. A turn that found
 * the lease busy and asked for no continuation parked (`acquireProviderLease`).
 */
export const runSyncFolderJob = (
  ctx: Pick<JobContext<SyncFolderJobInput>, "input" | "heartbeat" | "resubmit">,
): Promise<SyncBatchResult | { deferred: string }> => runSyncFolderJobOutcome(ctx);
/** Classify every counted effect, including draft projections, before suppressing a run span. */
export const summarizeSyncFolderOutcome = (result: SyncBatchResult | { deferred: string }) => {
  if ("deferred" in result) {
    return result.deferred === "SYNC_BUSY" || result.deferred === "MAIL_RATE_LIMITED" || result.deferred === "MAILBOX_TRANSPORT_CHANGED"
      ? null
      : result;
  }
  return result.imported > 0 ||
    result.uidValidityReset ||
    result.draftImportsQueued > 0 ||
    result.draftExportsQueued > 0 ||
    result.flagsUpdated > 0 ||
    result.removed > 0 ||
    result.hasMore
    ? result
    : null;
};
const tracedSyncFolderJob = trace.backgroundJob("mail:sync-folder", runSyncFolderJobOutcome, summarizeSyncFolderOutcome);

/** Retries a failed `mail:sync-folder` attempt or gives up after the last one; exported for tests. */
export const onSyncFolderJobError = async ({
  context,
  error,
}: {
  context: Pick<JobContext<SyncFolderJobInput>, "input" | "attempt">;
  error: Error;
}): Promise<JobFailureDecision> => {
  const attempt = context.attempt + (context.input.checkFailed ? 1 : 0);
  if (attempt < SYNC_FOLDER_MAX_ATTEMPTS)
    return { action: "retry", ...(context.input.checkFailed ? { delayMs: SYNC_FOLDER_DELIVERY.backoffMs[attempt - 1] } : {}) };
  // The log must not depend on the database: in an outage, which is when folder syncs exhaust their
  // retries, the degraded mark fails or waits for a connection. A hook that throws, or waits past
  // the delivery's ack wait, lets the job dead-letter as "max attempts exhausted" without its
  // decision, so the mark must not throw either.
  log.error("Mail folder sync exhausted retries", {
    folderId: context.input.folderId,
    attempt,
    code: normalizeSyncErrorCode(error),
  });
  await redis.del(folderJobKey(context.input.folderId)).catch(() => undefined);
  await markFoldersDegraded([context.input.folderId]).catch(() => undefined);
  return { action: "dead_letter", reason: errorText(error) };
};

let syncFolderJobWorker: Worker | undefined;
const startSyncFolderJob = async (): Promise<void> => {
  syncFolderJobWorker = await syncFolderJob().process(
    { concurrency: MAIL_PROVIDER_JOB_CONCURRENCY, onError: onSyncFolderJobError },
    tracedSyncFolderJob,
  );
};

/**
 * `mail:check-folders`: one job per remote mailbox works on all its folders that are due
 * (folder-check-queue.ts) under one provider lease. Each folder gets the whole turn that a job of its
 * own would give it: ask, and import what is new. `oneFolder` ends the job's first turn after one
 * folder, the Inbox. A job of its own, so a Mail process on an earlier version never gets one.
 */
const folderCheckInputSchema = z.strictObject({
  remoteResourceId: z.uuid(),
  checkId: z.string(),
  oneFolder: z.boolean().optional(),
  /** The wait this job ends (`noteFolderCheckWait`). */
  wait: z.string().optional(),
});
type FolderCheckInput = z.infer<typeof folderCheckInputSchema>;

const folderCheckJob = lazySync((sync) =>
  sync.job<FolderCheckInput>({
    id: "mail:check-folders",
    // The delivery lasts as long as the lease and is renewed with it. When a process stops, the
    // check goes on as soon as the lease it left behind has run out.
    delivery: { ...SYNC_FOLDER_DELIVERY, ackWaitMs: SYNC_LEASE_MS, backoffMs: [...SYNC_FOLDER_DELIVERY.backoffMs] },
  }),
);

/** Queues the check of a mailbox; one that is queued or running under the same id goes on instead. */
const submitFolderCheck = (input: FolderCheckInput): Promise<{ duplicate: boolean }> =>
  folderCheckJob().submit({ coalesce: true, key: `folders:${input.remoteResourceId}:${input.checkId}`, input });

/**
 * Queues a job that ends the wait it names. It has a key of its own beside the job that already waits
 * in the queue: an earlier start cannot move that one forward. The one that comes second ends at once.
 */
const submitWaitingFolderCheck = (input: FolderCheckInput, delayMs?: number): Promise<{ duplicate: boolean }> =>
  folderCheckJob().submit({ key: `folders:${input.remoteResourceId}:${input.wait}`, input, ...(delayMs ? { delayMs } : {}) });

/**
 * Mailboxes that one process checks at once. A check in its job slot works on a folder, waits for the
 * pacer, which lets a mailbox start five operations a second, or waits for one of the places in which
 * a process works on folders (folder-places.ts); then every place is at work. A check whose mailbox
 * other work holds keeps no slot, however many such mailboxes there are: it parks, as folder jobs do.
 */
export const FOLDER_CHECK_CONCURRENCY = 16;
// A check gives its job slot to the next mailbox after this long, so slow or very large mailboxes
// take turns with the others, and other background work of the mailbox goes first. A mailbox of a
// hundred quiet folders gets through in one turn.
const FOLDER_CHECK_TURN_MS = 20_000;
// A check that waits comes back by itself after this long, with up to as much again at random. Who it
// waits for usually starts it sooner: the release of the mailbox, or the end of this process's probe.
// But whoever would do that may be gone, so no wait depends on it alone.
const FOLDER_CHECK_ASK_MS = 2_000;
const folderCheckAskMs = (): number => FOLDER_CHECK_ASK_MS * (1 + Math.random());
// A check that waits inside its job, for a place, says this often that it is alive. It counts as gone
// when it said nothing for much longer. Most waits end before the first of these, so they cost the
// queue nothing. A longer one has a job in the queue, which comes first after the short time and then
// after one to two seconds. In another process it stands in line for a place as well, for up to as
// long, and the check goes on where the place comes first. When the check is gone, the job goes on.
const FOLDER_CHECK_ALIVE_EVERY_MS = 500;
const FOLDER_CHECK_ALIVE_MS = 3_000;
const folderCheckPlaceAskMs = (): number => folderCheckAskMs() / 2;
// The waits of the checks that wait inside a job of this process.
const waitsInside = new Set<string>();
// After a folder that did not show that the mail server is back, other mailboxes probe theirs first.
const FOLDER_CHECK_PROBE_DELAY_MS = 250;
const folderCheckWaiter = (remoteResourceId: string): string => `${FOLDER_CHECK_WAITER_PREFIX}${remoteResourceId}`;

type FolderCheckSummary = Pick<SyncBatchResult, "imported" | "flagsUpdated" | "removed" | "draftImportsQueued" | "draftExportsQueued"> & {
  /** Folders checked in this turn, and how many of them failed, or were given up with their mail server. */
  folders: number;
  failed: number;
  unreachable: number;
};

/**
 * Gives one due folder its turn under the check's lease. What does not end with it goes on in a job
 * of the folder's own: older mail, further windows, and every retry after a failure, so each folder
 * fails, waits and gives up on its own. Only a lost lease ends the check.
 *
 * A folder counts at once, not at the end of the check: it closes the breaker, so other mailboxes
 * may probe and a later timeout starts with the first pause again. Returns whether it did.
 */
const checkDueFolder = async (
  lease: HeldSyncLease,
  resource: string,
  folderId: string,
  summary: FolderCheckSummary,
  asking: (() => void) | null,
): Promise<boolean> => {
  summary.folders += 1;
  await countServedFolderTurn(resource);
  try {
    const { batch, mailboxId } = await runFolderBatch(lease, resource, folderId, { paced: true, asking });
    if (mailboxId) await recordProviderReachable(resource);
    countFolderBatch(batch.unchanged ? "unchanged" : "committed");
    for (const effect of ["imported", "flagsUpdated", "removed", "draftImportsQueued", "draftExportsQueued"] as const)
      summary[effect] += batch[effect];
    if (batch.hasMore) {
      countFolderSyncTrigger("continuation");
      await requestFolderJob({ folderId, backfill: !batch.syncPending, remoteResourceId: resource });
    }
    if (mailboxId && batch.imported > 0) await wakeMailboxHydration(mailboxId);
    return mailboxId !== null;
  } catch (error) {
    const code = normalizeSyncErrorCode(error);
    if (code === "SYNC_LEASE_LOST" || code === "SYNC_JOB_LEASE_LOST") throw error;
    await lease.confirm("after a failed folder check");
    if (code === "MAILBOX_TRANSPORT_CHANGED") {
      countFolderBatch("deferred");
      return false;
    }
    if (code === "MAIL_RATE_LIMITED") {
      countFolderBatch("deferred");
      countFolderSyncTrigger("rate_limited");
      await queueFolderJob({ folderId, remoteResourceId: resource }, retryAfterMs(error, 5_000));
      return false;
    }
    countFolderBatch("failed");
    summary.failed += 1;
    if (isPermanentDataError(error)) {
      await markFoldersDegraded([folderId]);
      log.error("Mail folder sync stopped on data the database rejected", {
        folderId,
        error,
        recheckInMs: SYNC_FOLDER_DATA_ERROR_RECHECK_MS,
      });
      await queueFolderJob({ folderId, remoteResourceId: resource }, SYNC_FOLDER_DATA_ERROR_RECHECK_MS);
      return false;
    }
    log.warn("Mail folder check failed; the folder tries again on its own", { folderId, code });
    await queueFolderJob({ folderId, remoteResourceId: resource, checkFailed: true }, SYNC_FOLDER_DELIVERY.backoffMs[0]);
    return false;
  }
};

/**
 * Runs one turn of a `mail:check-folders` job; exported so tests can drive it.
 *
 * For each folder, the check holds the lease, waits for the mailbox's next slot, takes a place, and
 * then asks and imports. If no place is free, it gives the lease back and waits for one without it.
 * With the place it asks for the lease again. When other work has the lease, the check leaves its
 * place, parks in the mailbox's line and ends; the release that makes it next in line starts it again.
 *
 * Whatever a check waits for, a job in the queue comes back for it by itself after a few seconds. A
 * release, or the end of a probe, starts it sooner; that process may end before it does. The queue
 * says which of the two goes on with the check (`claimFolderCheck`).
 *
 * In that line it has the place that a job of its next folder would have, so it waits for other work
 * as long as folder jobs do. Between two folders only a command goes first.
 */
export const runFolderCheckJob = async (
  ctx: Pick<JobContext<FolderCheckInput>, "input" | "attempt" | "heartbeat" | "resubmit">,
): Promise<FolderCheckSummary> => {
  const { remoteResourceId: resource, checkId, oneFolder } = ctx.input;
  const input: FolderCheckInput = { remoteResourceId: resource, checkId, ...(oneFolder ? { oneFolder } : {}) };
  const summary: FolderCheckSummary = {
    folders: 0,
    failed: 0,
    unreachable: 0,
    imported: 0,
    flagsUpdated: 0,
    removed: 0,
    draftImportsQueued: 0,
    draftExportsQueued: 0,
  };
  const waiter = folderCheckWaiter(resource);
  /** Ends the job when no folder is left, and otherwise this turn. */
  const end = async (next: { delayMs: number; oneFolder?: boolean } = { delayMs: 0 }): Promise<FolderCheckSummary> => {
    if (!(await closeFolderCheck(resource, checkId)))
      ctx.resubmit({
        delayMs: next.delayMs,
        input: { remoteResourceId: resource, checkId, ...(next.oneFolder ? { oneFolder: true } : {}) },
      });
    return summary;
  };
  /** Ends this turn; the job in the queue comes back by itself for the wait `id`. */
  const comeBack = (id: string, delayMs: number): FolderCheckSummary => {
    ctx.resubmit({ delayMs, input: { ...input, wait: id } });
    return summary;
  };
  /**
   * Waits inside the job. The broker would miss a process that ends meanwhile only after the whole
   * delivery, so a longer wait has a second job in the queue, which goes on with the check when
   * another process has a place first, or when this one is no longer alive. `mine` is false when it did.
   */
  const waitInside = async <T>(wait: () => Promise<T>): Promise<{ value: T; mine: boolean }> => {
    let id: string | undefined;
    let queued = false;
    const tell = async (): Promise<void> => {
      if (id !== undefined && queued) {
        await noteFolderCheckWait(resource, id, { aliveForMs: FOLDER_CHECK_ALIVE_MS, renew: true });
        return;
      }
      const next = crypto.randomUUID();
      await noteFolderCheckWait(resource, next, { aliveForMs: FOLDER_CHECK_ALIVE_MS });
      if (id !== undefined) waitsInside.delete(id);
      id = next;
      waitsInside.add(next);
      await submitWaitingFolderCheck({ ...input, wait: next }, FOLDER_CHECK_ALIVE_EVERY_MS);
      queued = true;
    };
    let told = Promise.resolve();
    // runtime-timer: belongs to a job already in flight; quiesce drains that job, so it must keep running.
    const alive = setInterval(() => {
      told = told.then(tell).catch(() => undefined);
    }, FOLDER_CHECK_ALIVE_EVERY_MS);
    try {
      const value = await wait();
      clearInterval(alive);
      await told;
      return { value, mine: id === undefined || (await claimFolderCheck(resource, id, { inside: true })) === "mine" };
    } finally {
      clearInterval(alive);
      if (id !== undefined) waitsInside.delete(id);
    }
  };
  const lineUp = async (): Promise<void> => {
    const since = await nextFolderDueSince(resource);
    if (since !== null) await placeInProviderLeaseLine(resource, waiter, since);
  };
  let turnEndsAt: number | null = null;
  // The check waited for a slot of the mailbox that no folder has used yet.
  let paced = false;
  // Other work kept the check from its next folder.
  let kept = false;
  let place: FolderPlace | null = null;
  // A job that the broker delivers again goes on in any case: it had taken the check over before.
  const again = ctx.attempt > 1;
  const wait = again ? undefined : ctx.input.wait;
  let inboxDone: (() => void) | null = null;
  try {
    let claim = await claimFolderCheck(resource, wait, { inside: again });
    if (claim === "waiting" && wait !== undefined) {
      // The check waits for a place in another process, or in this one, where it is in line already.
      if (!waitsInside.has(wait)) place = await folderPlaceWithin(folderCheckPlaceAskMs(), oneFolder);
      if (!place) return comeBack(wait, folderCheckPlaceAskMs());
      claim = await claimFolderCheck(resource, wait, { inside: true });
    }
    if (claim !== "mine") return summary;
    checksBehindProbe.delete(resource);
    // The Inboxes of all mailboxes go first. A check that is there for one lets the others go on when it
    // asks the mail server, or when it ends, for example because other work has its mailbox.
    if (oneFolder) inboxDone = startInboxCheck();
    // Whoever has a place already waits for nobody: the Inbox checks may need that place.
    if (!oneFolder && !place && !(await waitInside(waitForInboxChecks)).mine) return summary;
    // Another job of the mailbox, an earlier delivery of this one, or the folders' own jobs may have
    // done everything.
    if (await closeFolderCheck(resource, checkId)) {
      await leaveProviderLeaseLine(resource, waiter);
      return summary;
    }
    await lineUp();
    for (;;) {
      const askedAt = leaseClock();
      const waitId = crypto.randomUUID();
      let noted = false;
      const turn = await acquireProviderLease({
        resource,
        waiter,
        priority: "sync",
        ttlMs: SYNC_LEASE_MS,
        recordTurn: false,
        park: async () => {
          noted = await noteFolderCheckWait(resource, waitId);
          return JSON.stringify({ ...input, wait: waitId } satisfies FolderCheckInput);
        },
      });
      if (!turn.lock) {
        place?.leave();
        place = null;
        if (turn.unreachableForMs !== null) {
          // The mail server did not answer recent connection attempts. Every folder still due shows
          // that its sync gave up, and the scheduler asks again once the breaker's window ends.
          await leaveProviderLeaseLine(resource, waiter);
          const folderIds = await dropDueFolders(resource);
          summary.unreachable = folderIds.length;
          for (const _folderId of folderIds) countFolderBatch("unreachable");
          if (folderIds.length > 0) await markFoldersDegraded(folderIds);
          return await end();
        }
        if (turn.parked) {
          if (turn.behindParked) await wakeFreeProviderLease(resource);
          // Those before it take the mailbox, whose release starts the check, or their place runs out.
          return comeBack(waitId, turn.aheadForMs > 0 ? Math.min(turn.aheadForMs + 1, folderCheckAskMs()) : folderCheckAskMs());
        }
        await noteFolderCheckWait(resource, waitId);
        if (turn.behindProbe) {
          await stepOutOfProviderLeaseLine(resource, waiter);
          waitBehindProbe({ ...input, wait: waitId });
        }
        return comeBack(waitId, folderCheckAskMs());
      }
      if (noted) await claimFolderCheck(resource, waitId, { inside: true });
      if (turn.left !== null) kept = true;
      turnEndsAt ??= performance.now() + FOLDER_CHECK_TURN_MS;
      // A check that waited for its mailbox and still needs a place keeps its turn until the place
      // comes: a command that asks again at once would otherwise take the mailbox each time.
      const reserved = kept;

      const lease = holdSyncLease(turn.lock, askedAt, () => ctx.heartbeat());
      let probing = probesProvider(turn.lock);
      // "done": no folder is left. "place": all places are taken. "again": a command of the mailbox
      // goes first. "turn": other work and other mailboxes go first, or the check failed.
      let ended: "done" | "place" | "again" | "turn" = "turn";
      try {
        for (;;) {
          await lease.confirm("before a folder check");
          // While Mail stops or is quiesced, the tracker takes nothing more: the folders left wait for
          // the job's next turn, in any process. A folder that got no place is taken again here.
          const folderId = await (syncTasks.run(() => takeDueFolder(resource)) ?? null);
          if (!folderId) {
            ended = "done";
            break;
          }
          if (!paced) await waitForMailProviderSlot(resource);
          paced = true;
          place ??= tryFolderPlace();
          if (!place) {
            ended = "place";
            break;
          }
          paced = false;
          kept = false;
          await recordProviderTurn(resource, waiter, "sync");
          const answered = await checkDueFolder(lease, resource, folderId, summary, inboxDone);
          place.leave();
          place = null;
          await lease.confirm("after a folder check");
          await finishDueFolder(resource, folderId);
          await lineUp();
          // The mail server stopped answering: the next try for the lease gives up the folders left.
          if (summary.failed > 0 && (await providerBreakerOpenForMs(resource)) > 0) {
            ended = "again";
            break;
          }
          // The folder did not show that the mail server is back. One process probes one mailbox at a
          // time, so the check lines up again behind the other mailboxes that wait to probe.
          if (answered) probing = false;
          if (probing || oneFolder || performance.now() >= turnEndsAt) break;
          // A send, a move, or a folder with pushed mail goes first, after one folder.
          if (await providerLeaseGoesToCommand(resource, waiter)) {
            ended = "again";
            break;
          }
        }
        if (ended === "done") await leaveProviderLeaseLine(resource, waiter, { wake: false });
        if (ended === "turn" || (ended === "place" && !reserved)) await stepOutOfProviderLeaseLine(resource, waiter);
      } finally {
        const next = ended === "again" || (ended === "place" && reserved);
        await releaseProviderLease(turn.lock, next ? { waiter, priority: "sync" } : undefined);
      }
      if (ended === "place") {
        if (reserved) await keepProviderLeaseTurn(resource, waiter);
        const beat = async (): Promise<void> => {
          await ctx.heartbeat();
          if (reserved) await keepProviderLeaseTurn(resource, waiter);
        };
        const waited = await waitInside(() => waitForFolderPlace(beat, reserved || oneFolder === true));
        place = waited.value;
        if (!waited.mine) return summary;
      } else if (ended !== "again") return await end({ delayMs: probing ? FOLDER_CHECK_PROBE_DELAY_MS : 0 });
    }
  } finally {
    inboxDone?.();
    place?.leave();
  }
};

/** A turn that only found unchanged folders, or had to wait, is routine. */
export const summarizeFolderCheck = (summary: FolderCheckSummary): FolderCheckSummary | null => {
  const { folders: _folders, ...effects } = summary;
  return Object.values(effects).some((count) => count > 0) ? summary : null;
};
const tracedFolderCheckJob = trace.backgroundJob("mail:check-folders", runFolderCheckJob, summarizeFolderCheck);

let folderCheckJobWorker: Worker | undefined;
const startFolderCheckJob = async (): Promise<void> => {
  folderCheckJobWorker = await folderCheckJob().process(
    {
      concurrency: FOLDER_CHECK_CONCURRENCY,
      onError: async ({ context, error }) => {
        if (context.attempt < SYNC_FOLDER_MAX_ATTEMPTS) return { action: "retry" };
        // The folders stay due; the scheduler's next run starts a new job for them.
        log.error("Mail folder check exhausted retries", {
          remoteResourceId: context.input.remoteResourceId,
          attempt: context.attempt,
          code: normalizeSyncErrorCode(error),
        });
        return { action: "dead_letter", reason: errorText(error) };
      },
    },
    tracedFolderCheckJob,
  );
};

/**
 * Has the due folders checked, one job per remote mailbox. A folder that has a job of its own is
 * asked for there instead (`folderJobKey`).
 */
const submitFolderChecks = async (folders: ReadonlyArray<{ id: string; remote_resource_id: string; inbox: boolean }>): Promise<void> => {
  if (folders.length === 0) return;
  await (syncTasks.run(async () => {
    const jobs = await redis.mget(...folders.map((folder) => folderJobKey(folder.id))).catch(() => []);
    const checks = new Map<string, Array<{ id: string; inbox: boolean }>>();
    for (const [index, folder] of folders.entries()) {
      if (jobs[index] != null) {
        await submitSyncFolderJob(folder.id, "scheduled", false, false, folder.remote_resource_id);
        continue;
      }
      countFolderSyncTrigger("scheduled");
      const due = checks.get(folder.remote_resource_id) ?? [];
      due.push(folder);
      checks.set(folder.remote_resource_id, due);
    }
    const submit = async (remoteResourceId: string, due: Array<{ id: string }>, oneFolder: boolean): Promise<void> => {
      if (due.length === 0) return;
      const checkId = await addDueFolders(
        remoteResourceId,
        due.map((folder) => folder.id),
      );
      await submitFolderCheck({ remoteResourceId, checkId, ...(oneFolder ? { oneFolder } : {}) });
    };
    // With more mailboxes than places, every Inbox still goes first: the other folders follow once
    // each mailbox has its job for the Inbox queued, and that job ends its first turn after it.
    const inboxesFirst = checks.size > FOLDER_CHECK_CONCURRENCY;
    if (inboxesFirst)
      for (const [resource, due] of checks)
        await submit(
          resource,
          due.filter((folder) => folder.inbox),
          true,
        );
    for (const [resource, due] of checks) await submit(resource, inboxesFirst ? due.filter((folder) => !folder.inbox) : due, false);
  }) ?? Promise.resolve());
};

// An open reader may hold an envelope-only snapshot of a message in this batch.
// One invalidation per affected conversation, committed after the whole batch,
// lets it show the body or a terminal failure (a retryable failure stays
// pending) and keeps a bulk backfill at one workspace refresh per batch.
const invalidateSettledConversations = async (mailboxId: string, messageIds: ReadonlySet<string>): Promise<void> => {
  if (messageIds.size === 0) return;
  try {
    const invalidated = await sql.begin(async (tx) => {
      const conversations = await tx<{ conversation_id: string }[]>`
        SELECT DISTINCT link.conversation_id
        FROM mail.conversation_messages link
        JOIN mail.message_contents message ON message.id = link.message_id
        WHERE link.message_id = ANY(${toPgUuidArray([...messageIds])}::uuid[])
          AND (message.hydration_status = 'complete' OR (message.hydration_status = 'failed' AND message.hydration_attempt >= 5))
      `;
      for (const conversation of conversations) {
        await enqueueMailInvalidation(tx, { mailboxId, conversationId: conversation.conversation_id });
      }
      return conversations.length;
    });
    if (invalidated > 0) mailLive.wake();
  } catch (error) {
    log.warn("Mail hydration live invalidation failed", { mailboxId, code: normalizeSyncErrorCode(error) });
  }
};

/**
 * A hydration job either works through one mailbox (`mailboxId`) or fetches one requested
 * message (`messageId`). A mailbox job hydrates one source batch per run and then queues again
 * behind every other mailbox's job, so the worker's places take turns between mailboxes
 * instead of draining one mailbox's backlog first.
 */
type HydrationInput =
  | { mailboxId: string; generation?: string; retryBodies?: boolean; foregroundBodies?: boolean; probe?: HydrationProbe }
  | { messageId: string };

type HydrationTarget = {
  id: string;
  hydration_attempt: number;
  mailbox_id: string;
  folder_id: string;
  remote_resource_id: string;
  /** A JMAP reference: the batch loads sources for the whole account by Email ID, not by UID. */
  jmap: boolean;
};

type HydrationBatch = {
  hydrated: boolean;
  settled: number;
  stopped: boolean;
  missingFromUid: number | null;
  targetError: unknown;
  /** The JMAP provider lacked a source; only an account delta can show whether the Email is gone. */
  accountDeltaRequired?: boolean;
};

/**
 * Whether a JMAP reference in this folder can be fetched now: the folder is readable through the
 * resource's active binding (JMAP has no UIDVALIDITY). The one condition the request target, the
 * due mailboxes share. The bounded candidate probe applies the same binding
 * condition in its source join. Callers keep IMAP references out
 * of it, so it never runs for them.
 */
const jmapReferenceReady = (folderId: Bun.SQL.Query<unknown>): Bun.SQL.Query<unknown> => sql`EXISTS (
  SELECT 1
  FROM mail.binding_folder_refs bfr
  JOIN mail.provider_bindings binding ON binding.id = bfr.binding_id AND binding.state = 'active'
  WHERE bfr.folder_id = ${folderId} AND bfr.remote_folder_id IS NOT NULL AND 'read' = ANY(bfr.effective_rights)
)`;

const requestedHydrationTarget = async (messageId: string): Promise<HydrationTarget | "unsupported" | null> => {
  // IMAP references come first, as before, and never run the JMAP check. A ready JMAP reference is
  // a target; a JMAP-only message without one is unsupported for now and stops visibly.
  const [target] = await sql<(Omit<HydrationTarget, "jmap"> & { remote_id: string | null; jmap_ready: boolean })[]>`
    SELECT mc.id, mc.hydration_attempt, mc.mailbox_id, rmr.folder_id, f.remote_resource_id, rmr.remote_id,
      CASE WHEN rmr.remote_id IS NULL THEN false ELSE ${jmapReferenceReady(sql`rmr.folder_id`)} END AS jmap_ready
    FROM mail.message_contents mc
    JOIN mail.remote_message_refs rmr ON rmr.message_id = mc.id AND rmr.stale_at IS NULL
    JOIN mail.folders f
      ON f.id = rmr.folder_id
     AND f.selected_for_sync = true
     AND f.discovery_state = 'active'
     AND f.sync_status <> 'excluded'
    JOIN mail.mailboxes mailbox
      ON mailbox.id = mc.mailbox_id
     AND mailbox.sync_enabled = true
     AND mailbox.deleted_at IS NULL
    WHERE mc.id = ${messageId}::uuid
      AND mc.hydration_status <> 'complete'
      AND mc.hydration_attempt < 5
    ORDER BY (rmr.uid_validity IS NOT NULL) DESC, jmap_ready DESC, f.role = 'inbox' DESC, rmr.last_seen_at DESC
    LIMIT 1
  `;
  if (!target) return null;
  if (target.remote_id !== null && !target.jmap_ready) return "unsupported";
  return {
    id: target.id,
    hydration_attempt: target.hydration_attempt,
    mailbox_id: target.mailbox_id,
    folder_id: target.folder_id,
    remote_resource_id: target.remote_resource_id,
    jmap: target.remote_id !== null,
  };
};

const HYDRATION_JOB_HEARTBEAT_MS = 60_000;

const jmapRateLimited = (retryAfterMs: number): Error =>
  Object.assign(new Error("JMAP provider rate limited body downloads"), { code: "MAIL_RATE_LIMITED", retryAfterMs });

// A failure that ends the batch without an attempt. A rate limit waits for its Retry-After like an
// IMAP throttle and sets the account's cooldown, which the account job and the next batch wait
// for. A refused login or account is recorded as the account job records it, for the binding and
// credentials the batch used (`context`, null before the loader read them). Any other failure ends
// the batch, which runs again with the next turn.
const stopJmapBatch = async (
  resource: string,
  context: JmapAccountFailureContext | null,
  error: unknown,
  assertProviderLeaseActive: () => Promise<void>,
): Promise<never> => {
  const failure = classifyJmapSourceFailure(error, Date.now());
  if (failure.kind === "rate_limited") throw jmapRateLimited(await extendJmapCooldown(resource, failure.retryAfterMs));
  const account = classifyJmapFailure(error, Date.now());
  if (context && (account?.kind === "auth_required" || account?.kind === "access_denied")) {
    await assertProviderLeaseActive();
    await recordJmapAccountFailure(context, { kind: account.kind });
  }
  throw error;
};

/**
 * Fill a JMAP source batch from the mailbox discovery window, never from an unbounded rights
 * search. A direct body request has no saved window: take one batch-sized prefix per status
 * before checking attempts and readability, and include the requested body independently.
 * Older readable bodies remain reachable through the shared durable discovery cursor.
 */
export const jmapHydrationCandidatesQuery = (
  db: typeof sql,
  params: {
    mailboxId: string;
    remoteResourceId: string;
    bindingId: string;
    targetId: string;
    takesRetries: boolean;
    limit: number;
    candidateIds?: string[];
  },
) => {
  const pending = params.candidateIds
    ? db`SELECT mc.id, mc.size_bytes, mc.hydration_attempt, mc.internal_date, mc.hydration_status FROM mail.message_contents mc
        WHERE mc.mailbox_id = ${params.mailboxId}::uuid AND mc.id = ANY(${toPgUuidArray(params.candidateIds)}::uuid[])`
    : directHydrationPrefixQuery(db, params.mailboxId);
  return db<{ id: string; email_id: string; size_bytes: string | number }[]>`
    WITH pending AS MATERIALIZED (${pending}), candidates AS (
      SELECT id, size_bytes, hydration_attempt, internal_date FROM pending
      WHERE hydration_status IN ('envelope', 'headers', 'body', 'failed')
        AND hydration_attempt < 5 AND (hydration_attempt = 0 OR ${params.takesRetries})
      UNION
      SELECT mc.id, mc.size_bytes, mc.hydration_attempt, mc.internal_date
      FROM mail.message_contents mc
      WHERE mc.id = ${params.targetId}::uuid
        AND mc.mailbox_id = ${params.mailboxId}::uuid
        AND mc.hydration_status <> 'complete' AND mc.hydration_attempt < 5
        AND (mc.hydration_status <> 'hydrating' OR mc.hydration_claimed_at < now() - interval '15 minutes')
    )
    SELECT mc.id, ref.email_id, mc.size_bytes
    FROM candidates mc
    CROSS JOIN LATERAL (
      SELECT rmr.remote_id AS email_id
      FROM mail.remote_message_refs rmr
      JOIN mail.folders f ON f.id = rmr.folder_id
        AND f.remote_resource_id = ${params.remoteResourceId}::uuid
        AND f.selected_for_sync = true AND f.discovery_state = 'active' AND f.sync_status <> 'excluded'
      JOIN mail.binding_folder_refs bfr ON bfr.folder_id = rmr.folder_id
        AND bfr.binding_id = ${params.bindingId}::uuid
        AND bfr.remote_folder_id IS NOT NULL AND 'read' = ANY(bfr.effective_rights)
      WHERE rmr.message_id = mc.id AND rmr.stale_at IS NULL AND rmr.remote_id IS NOT NULL
      ORDER BY rmr.remote_id LIMIT 1
    ) ref
    ORDER BY (mc.id = ${params.targetId}::uuid) DESC, mc.hydration_attempt > 0, mc.internal_date DESC, mc.id
    LIMIT ${params.limit}
  `;
};

/**
 * One JMAP source batch under the hydration lease. It takes the account's pending bodies by Email
 * ID, each Email once whatever its folders, and asks for their blob IDs, which live only in this
 * batch. Sources stream one by one into the same parser as IMAP sources. A missing source counts
 * an attempt and asks for an account delta; a failure of the account or the connection counts
 * none and ends the batch; a message the provider refuses counts an attempt (see
 * `classifyJmapSourceFailure`).
 */
const hydrateJmapSourceBatch = async (params: {
  input: HydrationInput;
  message: HydrationTarget;
  candidateIds?: string[];
  turn: Parameters<typeof providerLeaseWaitedFor>[0];
  signal: AbortSignal;
  assertJobLeaseActive: () => Promise<void>;
  assertProviderLeaseActive: () => Promise<void>;
  setActiveClaim: (claim: { messageId: string; claimId: string } | null) => void;
  onMissingSources: () => void;
  transport?: JmapTransportDependencies;
}): Promise<HydrationBatch> => {
  const { message, signal } = params;
  const resource = message.remote_resource_id;
  const none: HydrationBatch = { hydrated: false, settled: 0, stopped: false, missingFromUid: null, targetError: null };
  const transportFence = await loadMailboxTransportFence(message.remote_resource_id);
  if (!transportFence) {
    throw Object.assign(new Error("Mailbox transport changed before hydration"), { code: "MAILBOX_TRANSPORT_CHANGED" });
  }
  await waitForMailProviderSlot(message.remote_resource_id, signal);
  let context: JmapAccountFailureContext | null = null;
  const loaded = await loadJmapAccountAccess({
    remoteResourceId: resource,
    signal,
    transport: params.transport,
    onRead: (read) => {
      context = { remoteResourceId: resource, ...read };
    },
  }).catch((error: unknown) => stopJmapBatch(resource, context, error, params.assertProviderLeaseActive));
  if (loaded.status !== "ready") {
    const error = Object.assign(new Error("JMAP account is unavailable for body hydration"), {
      code: "JMAP_ACCOUNT_UNAVAILABLE",
      reason: loaded.reason,
    });
    log.warn("JMAP account is unavailable for body hydration", {
      remoteResourceId: message.remote_resource_id,
      code: error.code,
      reason: error.reason,
    });
    throw error;
  }
  const { access } = loaded;
  const candidates = await jmapHydrationCandidatesQuery(sql, {
    mailboxId: message.mailbox_id,
    remoteResourceId: message.remote_resource_id,
    bindingId: access.bindingId,
    targetId: message.id,
    candidateIds: params.candidateIds,
    // A mailbox job's batch led by a fresh body takes only fresh ones, as for IMAP.
    takesRetries: "messageId" in params.input || message.hydration_attempt > 0,
    limit: HYDRATION_BATCH_SIZE,
  });
  // One message per Email ID; a second one would be an identity conflict, which ingest reports.
  const byEmail = new Map<string, (typeof candidates)[number]>();
  for (const candidate of candidates) if (!byEmail.has(candidate.email_id)) byEmail.set(candidate.email_id, candidate);
  if (byEmail.size === 0) return none;

  let hydrated = false;
  let targetError: unknown = null;
  let stopped = false;
  // The failure that ends this batch after the sources before it were recorded.
  let ending: { error: unknown } | null = null;
  const settled = new Set<string>();
  const missing: string[] = [];
  await params.assertProviderLeaseActive();
  await assertMailboxTransportFence(transportFence);
  try {
    const sources = await readJmapEmailBlobs(
      access.session,
      access.authorization,
      access.accountId,
      [...byEmail.keys()],
      signal,
      params.transport,
    ).catch((error: unknown) => stopJmapBatch(resource, context, error, params.assertProviderLeaseActive));
    for (const emailId of sources.notFoundIds) {
      const candidate = byEmail.get(emailId);
      if (candidate) missing.push(candidate.id);
    }
    const blobs = new Map(sources.objects.map((source) => [source.id, source]));
    for (const candidate of byEmail.values()) {
      const blob = blobs.get(candidate.email_id);
      if (!blob) continue;
      await params.assertJobLeaseActive();
      await params.assertProviderLeaseActive();
      await assertMailboxTransportFence(transportFence);
      const claimId = randomUUID();
      params.setActiveClaim({ messageId: candidate.id, claimId });
      const outcome = await hydrateJmapSource({
        session: access.session,
        authorization: access.authorization,
        accountId: access.accountId,
        messageId: candidate.id,
        blobId: blob.blobId,
        size: blob.size,
        sizeBytes: Number(candidate.size_bytes),
        claimId,
        transportFence,
        signal,
        transport: params.transport,
      }).finally(() => params.setActiveClaim(null));
      if (outcome.kind === "hydrated") {
        if (outcome.result.status !== "already_complete") settled.add(outcome.result.canonicalMessageId ?? candidate.id);
        hydrated = true;
        await params.assertProviderLeaseActive();
        await assertMailboxTransportFence(transportFence);
      } else if (outcome.kind === "failed") {
        const code = normalizeSyncErrorCode(outcome.error);
        // The claim was restored or the turn is gone: the rest of the batch waits for the next turn.
        if (
          [
            "SYNC_LEASE_LOST",
            "SYNC_JOB_LEASE_LOST",
            "MAILBOX_TRANSPORT_CHANGED",
            JMAP_HYDRATION_INTERRUPTED,
            MAIL_STORAGE_UNAVAILABLE,
          ].includes(code)
        ) {
          throw outcome.error;
        }
        if (code !== "HYDRATION_NOT_CLAIMED") {
          settled.add(candidate.id);
          log.warn("Mail message hydration failed within a JMAP source batch", {
            messageId: candidate.id,
            code,
            ...databaseErrorFacts(outcome.error),
          });
          if (candidate.id === message.id && "messageId" in params.input) targetError = outcome.error;
        }
        // A server failure or a broken connection counted this message's attempt and ends the batch.
        if (endsJmapBatch(outcome.error)) {
          ending = { error: outcome.error };
          break;
        }
      } else if (classifyJmapSourceFailure(outcome.error, Date.now()).kind === "missing") {
        missing.push(candidate.id);
      } else {
        ending = { error: outcome.error };
        break;
      }
      // A folder sync or command ahead of this batch's place waits for this body only.
      if (await providerLeaseWaitedFor(params.turn, { yieldToForeground: true })) {
        stopped = true;
        break;
      }
    }
    // The provider answered, unlike a batch that found no body to fetch or ended with its failure.
    if (!ending) await recordProviderReachable(message.remote_resource_id);
    // Missing sources found before a failure count too.
    if (missing.length > 0) {
      await params.assertProviderLeaseActive();
      for (const messageId of await recordMissingMessageSources(missing, transportFence)) settled.add(messageId);
      params.onMissingSources();
    }
  } finally {
    await invalidateSettledConversations(message.mailbox_id, settled);
  }
  if (ending) await stopJmapBatch(resource, context, ending.error, params.assertProviderLeaseActive);
  await params.assertProviderLeaseActive();
  await assertMailboxTransportFence(transportFence);
  return { hydrated, settled: settled.size, stopped, missingFromUid: null, targetError, accountDeltaRequired: missing.length > 0 };
};

export const hydrateMessageBatch = async (
  ctx: Pick<JobContext<HydrationInput>, "input" | "heartbeat" | "resubmit">,
  /** The JMAP fixture's transport in tests; production uses HTTPS. */
  options: { jmapTransport?: JmapTransportDependencies } = {},
): Promise<{ hydrated: boolean; empty?: boolean; accountDeltaRequired?: true }> => {
  let activeClaim: { messageId: string; claimId: string } | null = null;
  return withLeaseHeartbeat({
    intervalMs: HYDRATION_JOB_HEARTBEAT_MS,
    heartbeat: async () => {
      try {
        await ctx.heartbeat();
      } catch (cause) {
        throw Object.assign(new Error("Mail hydration job lease was lost"), { code: "SYNC_JOB_LEASE_LOST", cause });
      }
      if (!activeClaim) return;
      await sql`
        UPDATE mail.message_contents
        SET hydration_claimed_at = now()
        WHERE id = ${activeClaim.messageId}::uuid
          AND hydration_status = 'hydrating'
          AND hydration_claim_id = ${activeClaim.claimId}::uuid
      `;
    },
    work: async (assertJobLeaseActive, jobSignal) => {
      let probe: HydrationProbe = "mailboxId" in ctx.input ? (ctx.input.probe ?? { retry: false }) : { retry: false };
      let { cursor, arrivals } = hydrationProbeTurn(probe);
      // An initial fresh pass is also an arrival turn. Saved deep progress must never
      // consume the foreground request reserved for the next arrival batch.
      let foregroundTurn = arrivals || ("mailboxId" in ctx.input && ctx.input.probe === undefined);
      let foregroundConsumed = false;
      let window: Awaited<ReturnType<typeof hydrationCandidatesQuery>> = [];
      if ("mailboxId" in ctx.input) {
        // Scan at most one existing reconciliation window (5,000 rows) per delivery, in
        // envelope-sized I/O windows. Half the job heartbeat interval (60 s) leaves room
        // for its next heartbeat; cursor continuations yield to the other mailboxes.
        const deadline = performance.now() + HYDRATION_JOB_HEARTBEAT_MS / 2;
        let reservedRows = 0;
        while (reservedRows < RECONCILE_WINDOW_SIZE && performance.now() < deadline) {
          jobSignal.throwIfAborted();
          // A retry-led batch ends its retry pass, preserving the earlier one-batch policy.
          // Pending arrivals still get their fresh pass, without retrying the batch's
          // remaining bodies again immediately on the next deep turn.
          if (cursor.retry && ctx.input.retryBodies === false) {
            // This policy ended the pass, rather than proving the backlog empty.
            if (!probe.arrivals) return { hydrated: false };
            probe = { ...cursor, arrivals: probe.arrivals };
            ({ cursor, arrivals } = hydrationProbeTurn(probe));
            foregroundTurn = true;
          }
          window = await hydrationCandidatesQuery(sql, ctx.input.mailboxId, cursor);
          // Reserve the entire window, including a short window at the fresh/retry boundary.
          reservedRows += HYDRATION_PROBE_SIZE;
          if (window.some((row) => row.folder_id !== null && row.remote_resource_id !== null)) break;
          const last = window.at(-1);
          if (last) cursor = { ...cursor, after: hydrationPosition(last) };
          // A short window also proves exhaustion, without a separate empty query.
          if (window.length < HYDRATION_PROBE_SIZE) {
            foregroundConsumed ||= foregroundTurn;
            if (arrivals) {
              // This new-arrival pass is covered; continue the saved deep scan within the same budget.
              probe = { retry: probe.retry, ...(probe.after ? { after: probe.after } : {}) };
              ({ cursor, arrivals } = hydrationProbeTurn(probe));
              foregroundTurn = false;
            } else if (!cursor.retry && ctx.input.retryBodies !== false) {
              cursor = { retry: true };
              foregroundTurn = false;
            } else if (probe.arrivals) {
              // Keep the exhausted deep boundary while checking arrivals, so their fresh
              // pass cannot start the same deep retry scan from the top again.
              probe = { ...cursor, arrivals: probe.arrivals };
              ({ cursor, arrivals } = hydrationProbeTurn(probe));
              foregroundTurn = true;
            } else return { hydrated: false, ...(cursor.retry ? { empty: true } : {}) };
          }
          window = [];
        }
        if (window.length === 0) {
          ctx.resubmit({
            delayMs: 0,
            input: {
              ...ctx.input,
              foregroundBodies: foregroundConsumed ? false : ctx.input.foregroundBodies,
              probe: advanceHydrationProbe(probe, cursor, arrivals),
            },
          });
          return { hydrated: false };
        }
      }
      const candidate = window.find((row) => row.folder_id !== null && row.remote_resource_id !== null);
      const message: HydrationTarget | "unsupported" | null =
        "mailboxId" in ctx.input
          ? candidate?.folder_id && candidate.remote_resource_id
            ? {
                ...candidate,
                folder_id: candidate.folder_id,
                remote_resource_id: candidate.remote_resource_id,
                jmap: candidate.jmap === true,
              }
            : null
          : await requestedHydrationTarget(ctx.input.messageId);
      if (message === "unsupported") {
        if ("messageId" in ctx.input) {
          await sql`
            UPDATE mail.message_contents message
            SET hydration_status = 'failed', hydration_error_code = 'REMOTE_MESSAGE_PROTOCOL_UNSUPPORTED'
            WHERE message.id = ${ctx.input.messageId}::uuid
              AND message.hydration_status IN ('envelope', 'headers', 'failed')
              AND EXISTS (SELECT 1 FROM mail.remote_message_refs ref
                WHERE ref.message_id = message.id AND ref.stale_at IS NULL AND ref.remote_id IS NOT NULL)
              AND NOT EXISTS (SELECT 1 FROM mail.remote_message_refs ref
                WHERE ref.message_id = message.id AND ref.stale_at IS NULL AND ref.uid_validity IS NOT NULL)
          `;
        }
        return { hydrated: false };
      }
      if (!message) return { hydrated: false };
      // The JMAP account's rate-limit cooldown holds the batch back before it takes the lease.
      if (message.jmap) {
        const coolingMs = await jmapCooldownMs(message.remote_resource_id);
        if (coolingMs > 0) throw jmapRateLimited(coolingMs);
      }
      // Only the first batch of a completed incremental arrival shares sync priority.
      // Backfill, later body batches and retries retain background rank, so importing old
      // mail cannot repeatedly displace envelope continuations and commands.
      // An explicitly requested body (for example by a workflow) ranks with commands.
      // A mailbox's bodies age: on an account with hundreds of folders the line of folder syncs is
      // longer than their head start, so without aging a body waits about a full round of them.
      const turn = await acquireProviderLease({
        resource: message.remote_resource_id,
        waiter: `hydrate:${hydrationJobKey(ctx.input)}`,
        priority:
          "messageId" in ctx.input
            ? "command"
            : foregroundTurn && !foregroundConsumed && ctx.input.foregroundBodies && message.hydration_attempt === 0
              ? "sync"
              : "background",
        ttlMs: SYNC_LEASE_MS,
        ages: "mailboxId" in ctx.input,
      });
      if (!turn.lock)
        throw Object.assign(new Error("Mail remote resource is busy"), { code: "SYNC_BUSY", retryAfterMs: turn.retryAfterMs });
      const { lock } = turn;
      let batch: HydrationBatch;
      let accountDeltaRequired = false;
      const batchStarted = performance.now();
      try {
        if ("mailboxId" in ctx.input && ctx.input.generation) {
          await recordHydrationLeaseWait({ mailbox_id: ctx.input.mailboxId, job_id: ctx.input.generation }).catch(() => {
            log.warn("Mail hydration lease timing could not be recorded", { mailboxId: message.mailbox_id });
          });
        }
        batch = await withLeaseHeartbeat<HydrationBatch>({
          intervalMs: 30_000,
          heartbeat: () => extendSyncLease(lock, "during message hydration"),
          work: async (assertProviderLeaseActive, providerSignal) => {
            const signal = AbortSignal.any([jobSignal, providerSignal]);
            if (message.jmap) {
              return hydrateJmapSourceBatch({
                input: ctx.input,
                message,
                candidateIds: "mailboxId" in ctx.input ? window.map((row) => row.id) : undefined,
                turn,
                signal,
                assertJobLeaseActive,
                assertProviderLeaseActive,
                setActiveClaim: (claim) => {
                  activeClaim = claim;
                },
                onMissingSources: () => {
                  accountDeltaRequired = true;
                },
                transport: options.jmapTransport,
              });
            }
            const execution = await resolveMailExecution({
              mailboxId: message.mailbox_id,
              operation: "backgroundSync",
              folderRequirements: [{ folderId: message.folder_id, rights: ["read"] }],
            });
            if (!execution.ok || !execution.data.bindingId || !execution.data.connectionId) {
              throw Object.assign(new Error("No hydration binding"), { code: "NO_HYDRATION_BINDING" });
            }
            const folder = execution.data.folders[message.folder_id];
            if (!folder) throw Object.assign(new Error("No hydration folder locator"), { code: "NO_FOLDER_LOCATOR" });
            const runtime = await loadResolvedRuntime(execution.data.connectionId, execution.data.secretRevision);
            const transportFence = await loadMailboxTransportFence(message.remote_resource_id);
            if (!transportFence) {
              throw Object.assign(new Error("Mailbox transport changed before hydration"), { code: "MAILBOX_TRANSPORT_CHANGED" });
            }
            await waitForMailProviderSlot(message.remote_resource_id, signal);
            // A mailbox job's batch led by a fresh body takes only fresh ones, so a body that was
            // already tried is retried only by a batch that starts from it, after every fresh one.
            const takesRetries = "messageId" in ctx.input || message.hydration_attempt > 0;
            const candidates = await imapHydrationCandidatesQuery(sql, {
              mailboxId: message.mailbox_id,
              folderId: message.folder_id,
              bindingId: execution.data.bindingId,
              targetId: message.id,
              takesRetries,
              candidateIds:
                "mailboxId" in ctx.input ? window.filter((row) => row.folder_id === message.folder_id).map((row) => row.id) : undefined,
            });
            if (candidates.length === 0) return { hydrated: false, settled: 0, stopped: false, missingFromUid: null, targetError: null };

            let hydrated = false;
            // Only a job for one requested message fails with its message and retries; a mailbox job
            // has recorded the failure on the message and moves on to the next fresh body.
            let targetError: unknown = null;
            const settled = new Set<string>();
            const delivered = new Set<string>();
            let stoppedAfter: string | null = null;
            let missing: typeof candidates = [];
            await assertProviderLeaseActive();
            await assertMailboxTransportFence(transportFence);
            try {
              await imapSmtpConnector.downloadSourceBatch(
                runtime,
                folder.path,
                candidates.map((candidate) => ({
                  key: candidate.id,
                  uidValidity: String(candidate.uid_validity),
                  uid: Number(candidate.uid),
                })),
                async (source) => {
                  delivered.add(source.key);
                  await assertJobLeaseActive();
                  await assertProviderLeaseActive();
                  await assertMailboxTransportFence(transportFence);
                  const claimId = randomUUID();
                  activeClaim = { messageId: source.key, claimId };
                  try {
                    const result = await hydrateMessageFromSource({
                      messageId: source.key,
                      source: source.stream,
                      expectedSize: source.expectedSize,
                      signal,
                      claimId,
                      transportFence,
                    });
                    if (result.status !== "already_complete") settled.add(result.canonicalMessageId ?? source.key);
                    const available =
                      result.status === "hydrated" || result.status === "already_complete" || result.status === "deduplicated";
                    hydrated ||= available;
                    await assertProviderLeaseActive();
                    await assertMailboxTransportFence(transportFence);
                  } catch (error) {
                    const code = normalizeSyncErrorCode(error);
                    if (
                      code === MAIL_STORAGE_UNAVAILABLE ||
                      code === "SYNC_LEASE_LOST" ||
                      code === "SYNC_JOB_LEASE_LOST" ||
                      code === "MAILBOX_TRANSPORT_CHANGED"
                    )
                      throw error;
                    if (code !== "HYDRATION_NOT_CLAIMED") {
                      settled.add(source.key);
                      log.warn("Mail message hydration failed within a source batch", {
                        messageId: source.key,
                        code,
                        ...databaseErrorFacts(error),
                      });
                      if (source.key === message.id && "messageId" in ctx.input) targetError = error;
                    }
                  } finally {
                    activeClaim = null;
                  }
                  // A folder sync or command ahead of this batch's place waits for this body,
                  // instead of waiting for the rest of the batch.
                  if (await providerLeaseWaitedFor(turn, { yieldToForeground: true })) {
                    stoppedAfter = source.key;
                    return "stop";
                  }
                },
                signal,
              );
              // The provider answered, unlike a batch that found no body to fetch and did not connect.
              await recordProviderReachable(message.remote_resource_id);
              // The live connection returned no source for these UIDs. Each such fetch uses one
              // attempt, so a message the provider keeps listing without a source ends as failed.
              // Sources arrive in request order, so only candidates through the last source were requested.
              const requested =
                stoppedAfter === null
                  ? candidates
                  : candidates.slice(0, candidates.findIndex((candidate) => candidate.id === stoppedAfter) + 1);
              missing = requested.filter((candidate) => !delivered.has(candidate.id));
              if (missing.length > 0) {
                await assertProviderLeaseActive();
                const recorded = await recordMissingMessageSources(
                  missing.map((candidate) => candidate.id),
                  transportFence,
                );
                for (const messageId of recorded) settled.add(messageId);
              }
            } finally {
              await invalidateSettledConversations(message.mailbox_id, settled);
            }
            await assertProviderLeaseActive();
            await assertMailboxTransportFence(transportFence);
            const missingUids = missing.map((candidate) => Number(candidate.uid));
            return {
              hydrated,
              settled: settled.size,
              stopped: stoppedAfter !== null,
              missingFromUid: missingUids.length > 0 ? Math.min(...missingUids) : null,
              targetError,
            };
          },
        });
      } catch (error) {
        const code = normalizeSyncErrorCode(error);
        if (code === MAIL_STORAGE_UNAVAILABLE) throw error;
        await recordProviderFailure(message.remote_resource_id, error);
        if (
          "mailboxId" in ctx.input &&
          !arrivals &&
          probe.arrivals &&
          code !== "SYNC_JOB_LEASE_LOST" &&
          code !== "SYNC_LEASE_LOST" &&
          code !== "MAILBOX_TRANSPORT_CHANGED"
        ) {
          // A failed deep batch must still hand off its pending arrivals once. Arrival
          // failures keep the existing backoff. Lease-loss and transport-change errors
          // do not forward this continuation; the worker handles their completion.
          ctx.resubmit({
            delayMs: 0,
            input: {
              ...ctx.input,
              retryBodies: false,
              foregroundBodies: foregroundConsumed ? false : ctx.input.foregroundBodies,
              probe: advanceHydrationProbe(probe, cursor, false),
            },
          });
        }
        throw error;
      } finally {
        const batchMs = performance.now() - batchStarted;
        await releaseProviderLease(lock);
        // Missing sources stay recorded even if a later download or the requested body fails.
        // Submit after release, including the exceptional exit, before that error reaches the job.
        if (accountDeltaRequired) {
          await submitJmapAccountJob({ remoteResourceId: message.remote_resource_id, phase: "delta" }).catch((error: unknown) => {
            log.warn("Mail could not queue a JMAP account delta after a missing source", {
              remoteResourceId: message.remote_resource_id,
              code: normalizeSyncErrorCode(error),
            });
          });
        }
        if ("mailboxId" in ctx.input && ctx.input.generation) {
          await recordHydrationBatchTime(message.mailbox_id, batchMs).catch(() => {
            log.warn("Mail hydration batch timing could not be recorded", { mailboxId: message.mailbox_id });
          });
        }
      }
      // Folder reconciliation retires the references of messages the provider deleted.
      if (batch.missingFromUid !== null) await enqueueFolderReconciliation(message.folder_id, batch.missingFromUid);
      if (batch.targetError) throw batch.targetError;
      // A fresh or interrupted batch continues behind waiting provider work. An arrival batch
      // returns to the saved deep scan even if its source was gone by the time it took the lease.
      // A retry-led batch ends the retry pass; any pending arrival scan can still continue.
      if (
        "mailboxId" in ctx.input &&
        candidate &&
        (batch.settled > 0 || batch.stopped || arrivals || probe.arrivals) &&
        (!cursor.retry || probe.arrivals)
      ) {
        // Arrival batches never consume the deep scan's retry intent. Alternating the two
        // cursors bounds latency for new mail while guaranteeing progress through unreadable rows.
        const nextProbe = advanceHydrationProbe(probe, { retry: cursor.retry, after: hydrationPosition(candidate) }, arrivals);
        ctx.resubmit({
          delayMs: 0,
          input: {
            ...ctx.input,
            retryBodies: arrivals ? ctx.input.retryBodies : false,
            foregroundBodies: foregroundConsumed || foregroundTurn ? false : ctx.input.foregroundBodies,
            probe: nextProbe,
          },
        });
      }
      // The JMAP account job runs the delta that shows whether a missing Email is gone. A lost
      // submission only waits for the account's next turn: the missing source is recorded.
      if (batch.accountDeltaRequired) return { hydrated: batch.hydrated, accountDeltaRequired: true };
      return { hydrated: batch.hydrated };
    },
  });
};

const HYDRATION_MAX_ATTEMPTS = 5;
const hydrationJob = lazySync((sync) =>
  sync.job<HydrationInput>({
    id: "mail:hydrate-message",
    delivery: { ackWaitMs: 5 * 60_000, maxAttempts: HYDRATION_MAX_ATTEMPTS, backoffMs: [10_000, 20_000, 40_000, 80_000] },
  }),
);
let hydrationJobWorker: Worker | undefined;
const startHydrationJob = async (): Promise<void> => {
  hydrationJobWorker = await hydrationJob().process({ concurrency: MAIL_PROVIDER_JOB_CONCURRENCY }, async (ctx) => {
    const work =
      "mailboxId" in ctx.input && ctx.input.generation ? { mailbox_id: ctx.input.mailboxId, job_id: ctx.input.generation } : null;
    const deliveryId = `${ctx.jobId}:${ctx.attempt}`;
    const begun = work ? await beginMailboxHydration(work, deliveryId) : null;
    if (work && !begun) return; // Retired generation redelivered after a crash.
    let more = false;
    let continuation: { probe?: HydrationProbe; retryBodies?: boolean; foregroundBodies?: boolean } | undefined;
    let retrying = false;
    let empty = false;
    try {
      const result = await hydrateMessageBatch({
        ...ctx,
        input: "mailboxId" in ctx.input && begun ? { ...ctx.input, ...begun } : ctx.input,
        resubmit: (options) => {
          if (work) {
            more = true;
            if (options?.input && "mailboxId" in options.input) continuation = options.input;
          } else ctx.resubmit(options);
        },
      });
      empty = result.empty === true;
    } catch (error) {
      const code = normalizeSyncErrorCode(error);
      if (code === "SYNC_JOB_LEASE_LOST") {
        // Leave the durable generation for its redelivery, rather than retiring another
        // worker's job after this delivery lost its lease.
        retrying = true;
        throw error;
      }
      if (code === "MAILBOX_TRANSPORT_CHANGED") return;
      if (code === "MAIL_RATE_LIMITED" || code === "SYNC_BUSY") {
        retrying = true;
        ctx.resubmit({ delayMs: code === "MAIL_RATE_LIMITED" ? retryAfterMs(error, 10_000) : providerBusyRetryAfterMs(error) });
        return;
      }
      // Message failures are durable and bounded by their five hydration attempts. The next
      // scheduled pass retries them; a request made during this failed batch still gets a turn.
      if ("mailboxId" in ctx.input) {
        log.warn("Mail mailbox hydration failed", { mailboxId: ctx.input.mailboxId, code, ...databaseErrorFacts(error) });
        return;
      }
      if (ctx.attempt >= HYDRATION_MAX_ATTEMPTS) {
        log.error("Mail message hydration exhausted retries", {
          messageId: ctx.input.messageId,
          failureCount: ctx.failureCount,
          code,
          ...databaseErrorFacts(error),
        });
      }
      throw error;
    } finally {
      if (work && !retrying) {
        // Rights/selection changes do not request hydration themselves. Recheck empty
        // mailboxes at the existing folder-data-error cadence, rather than every minute.
        await finishMailboxHydration(work, more, deliveryId, {
          ...continuation,
          quietForMs: empty ? SYNC_FOLDER_DATA_ERROR_RECHECK_MS : undefined,
        });
        await publishMailboxHydration(work.mailbox_id);
      }
    }
  });
};

// Publication only: the durable request was already committed by the domain writer. Repeated
// passes use the same generation key, so broker retries cannot grow the queue per mailbox.
const publishMailboxHydration = async (mailboxId?: string): Promise<void> => {
  await publishPendingHydrationWork(
    (work) => {
      const input = { mailboxId: work.mailbox_id, generation: work.job_id };
      return hydrationJob().submit({ coalesce: true, key: hydrationJobKey(input), input });
    },
    mailboxId,
    () => hydrationPublicationStopped,
  );
};
let hydrationPublicationStopped = false;
let hydrationPublisherTimer: ReturnType<typeof setInterval> | undefined;
const startHydrationPublisher = (): void => {
  if (hydrationPublisherTimer) return;
  hydrationPublicationStopped = false;
  let publishing = false;
  const publish = (): void => {
    if (publishing) return;
    publishing = true;
    const task = syncTasks.run(() => publishMailboxHydration());
    void (task ?? Promise.resolve())
      .catch((error) => {
        log.warn("Mail hydration publication failed", { code: normalizeSyncErrorCode(error) });
      })
      .finally(() => {
        publishing = false;
      });
  };
  // runtime-timer: the callback runs through a task tracker, which quiesce gates.
  hydrationPublisherTimer = setInterval(publish, 1_000);
  hydrationPublisherTimer.unref();
  publish();
};
const stopHydrationPublisher = (): void => {
  hydrationPublicationStopped = true;
  clearInterval(hydrationPublisherTimer);
  hydrationPublisherTimer = undefined;
};

/**
 * Publishes the mailbox's committed hydration request now, as after an IMAP folder batch. A lost
 * publication only delays it: the hydration publisher finds the committed request.
 */
export const wakeMailboxHydration = async (mailboxId: string): Promise<void> => {
  await (syncTasks.run(() => publishMailboxHydration(mailboxId)) ?? Promise.resolve());
};

/** Queues one message's body on its own, for a caller that waits for exactly that message. */
export const enqueueMessageHydration = async (messageId: string): Promise<void> => {
  await submitHydrationJob({ messageId });
};

/**
 * Whether a job queued for this message's body can fetch it: a live copy in a synced folder of a
 * synced mailbox, for a JMAP copy one whose folder is readable through the active binding.
 */
export const canHydrateMessage = async (messageId: string): Promise<boolean> => {
  const target = await requestedHydrationTarget(messageId);
  return target !== null && target !== "unsupported";
};

/** Hydrates every pending body of the mailbox, one batch per turn of the shared worker. */
export const enqueueMailboxHydration = async (mailboxId: string): Promise<void> => {
  await submitHydrationJob({ mailboxId });
};

/** Starts only the hydration worker and its submissions, without the Mail schedulers, for integration tests. */
export const startHydrationRuntime = async (): Promise<void> => {
  syncTasks.open();
  await startHydrationJob();
  startHydrationPublisher();
};

export const stopHydrationRuntime = async (): Promise<void> => {
  stopHydrationPublisher();
  await stopRuntimeJobs(syncTasks, hydrationJobWorker ? [hydrationJobWorker] : []);
  hydrationJobWorker = undefined;
};

/** Starts only the folder workers and their submissions, without the Mail schedulers, for integration tests. */
export const startFolderSyncRuntime = async (): Promise<void> => {
  syncTasks.open();
  await startSyncFolderJob();
  await startFolderCheckJob();
};

export const stopFolderSyncRuntime = async (): Promise<void> => {
  folderCheckJobWorker?.stop();
  await giveBackChecksBehindProbe();
  await stopRuntimeJobs(
    syncTasks,
    [folderCheckJobWorker, syncFolderJobWorker].filter((worker): worker is Worker => worker !== undefined),
  );
  folderCheckJobWorker = undefined;
  syncFolderJobWorker = undefined;
};

// One rediscovery attempt must fit the job's delivery window, which is also the
// 300-second wait documented for `cld mail rediscover`. Heartbeats keep a working
// attempt's leases alive inside that window; they must never keep a stuck
// attempt, its provider lease, and the job's worker slot alive indefinitely.
const REDISCOVERY_DEADLINE_MS = 5 * 60_000;

const rediscoveryTimeout = (deadlineMs: number): Error =>
  Object.assign(new Error(`Provider rediscovery did not finish within ${deadlineMs / 1_000} seconds and was cancelled`), {
    code: "PROVIDER_REDISCOVERY_TIMEOUT",
  });

export const executeBindingRediscovery = async (
  bindingId: string,
  allowCredentialRevision: boolean,
  jobHeartbeat: () => Promise<void>,
  deadlineMs = REDISCOVERY_DEADLINE_MS,
): Promise<BindingRediscoveryResult> => {
  const [binding] = await sql<{ remote_resource_id: string }[]>`
    SELECT remote_resource_id
    FROM mail.provider_bindings
    WHERE id = ${bindingId}::uuid
      AND (state IN ('active', 'degraded') OR (${allowCredentialRevision} AND state = 'pending'))
  `;
  if (!binding) throw Object.assign(new Error("Provider binding is unavailable for rediscovery"), { code: "BINDING_UNAVAILABLE" });
  // Rediscovery decides which folders sync at all, so it ranks with folder syncs.
  const turn = await acquireProviderLease({
    resource: binding.remote_resource_id,
    waiter: `rediscover:${bindingId}`,
    priority: "sync",
    ttlMs: SYNC_LEASE_MS,
  });
  if (!turn.lock) throw leaseUnavailable(turn, "Mail remote resource is busy");
  const { lock } = turn;
  let result: BindingRediscoveryResult;
  try {
    result = await withLeaseHeartbeat({
      intervalMs: 30_000,
      heartbeat: async () => {
        await extendSyncLease(lock, "during provider rediscovery");
        await jobHeartbeat();
      },
      deadline: { ms: deadlineMs, error: () => rediscoveryTimeout(deadlineMs) },
      work: async (_assertLeaseActive, signal) => {
        await waitForMailProviderSlot(binding.remote_resource_id, signal);
        return rediscoverProviderBinding({ bindingId, allowCredentialRevision, signal });
      },
    });
  } catch (error) {
    await recordProviderFailure(binding.remote_resource_id, error);
    throw error;
  } finally {
    await releaseProviderLease(lock);
  }
  await recordProviderReachable(binding.remote_resource_id);
  return result;
};

const REDISCOVERY_MAX_ATTEMPTS = 5;
type RediscoveryJobInput = { bindingId: string; allowCredentialRevision: boolean };
const rediscoveryJob = lazySync((sync) =>
  sync.job<RediscoveryJobInput>({
    id: "mail:rediscover-binding",
    delivery: { ackWaitMs: REDISCOVERY_DEADLINE_MS, maxAttempts: REDISCOVERY_MAX_ATTEMPTS, backoffMs: [15_000, 30_000, 60_000, 120_000] },
  }),
);

/** Runs one `mail:rediscover-binding` attempt; exported so tests can drive its failure handling. */
export const runRediscoveryJob = async (
  ctx: Pick<JobContext<RediscoveryJobInput>, "input" | "heartbeat" | "resubmit" | "attempt" | "failureCount">,
): Promise<void> => {
  try {
    await executeBindingRediscovery(ctx.input.bindingId, ctx.input.allowCredentialRevision, () => ctx.heartbeat());
  } catch (error) {
    const code = normalizeSyncErrorCode(error);
    if (code === "MAILBOX_TRANSPORT_CHANGED") return;
    // The binding was deleted or left the states rediscovery serves after the job was queued.
    // Nothing is left to rediscover, so the job ends: a retry would fail the same way and its
    // dead letter would keep Mail unhealthy. A person's rediscovery still reports the error.
    if (code === "BINDING_UNAVAILABLE") {
      log.debug("Mail provider rediscovery ended because its binding is unavailable", { bindingId: ctx.input.bindingId });
      return;
    }
    // The binding's provider did not answer recent connection attempts. The rediscovery ends
    // without trying it: the scheduler queues it again once the breaker's window ends, and a
    // person's rediscovery ends the window first.
    if (code === "PROVIDER_UNREACHABLE") {
      log.debug("Mail provider rediscovery skipped while the provider is unreachable", {
        bindingId: ctx.input.bindingId,
        retryAfterMs: retryAfterMs(error, 0),
      });
      return;
    }
    if (code === "MAIL_RATE_LIMITED") {
      ctx.resubmit({ delayMs: retryAfterMs(error, 15_000) });
      return;
    }
    if (code === "SYNC_BUSY") {
      ctx.resubmit({ delayMs: providerBusyRetryAfterMs(error) });
      return;
    }
    if (ctx.attempt >= REDISCOVERY_MAX_ATTEMPTS) {
      log.error("Mail provider rediscovery exhausted retries", { bindingId: ctx.input.bindingId, failureCount: ctx.failureCount, code });
    } else if (code === "PROVIDER_REDISCOVERY_TIMEOUT") {
      log.warn("Mail provider rediscovery was cancelled at its deadline and will retry", {
        bindingId: ctx.input.bindingId,
        attempt: ctx.attempt,
        maxAttempts: REDISCOVERY_MAX_ATTEMPTS,
      });
    }
    throw error;
  }
};

let rediscoveryJobWorker: Worker | undefined;
const startRediscoveryJob = async (): Promise<void> => {
  rediscoveryJobWorker = await rediscoveryJob().process({ concurrency: MAIL_PROVIDER_JOB_CONCURRENCY }, runRediscoveryJob);
};

// Slightly longer than a minute, so a listener's minute check and the scheduler's tick do not
// both run when their timers drift apart.
const RECENT_REQUEST_MS = 75_000;
const recentRequestKey = (folderId: string): string => `mail:sync-recent:${folderId}`;

/** `remoteResourceId`, when the caller knows it, spares a new job its first database read. */
const submitSyncFolderJob = async (
  folderId: string,
  trigger: FolderSyncTrigger,
  awaited = false,
  pushed = false,
  remoteResourceId?: string,
): Promise<boolean> => {
  if (!remoteResourceId) {
    const [folder] = await sql<{ remote_resource_id: string }[]>`
      SELECT f.remote_resource_id FROM mail.folders f
      JOIN mail.remote_resources resource ON resource.id = f.remote_resource_id
      WHERE f.id = ${folderId}::uuid AND resource.connector_kind = 'imap_smtp'
    `;
    if (!folder) return false;
    remoteResourceId = folder.remote_resource_id;
  }
  countFolderSyncTrigger(trigger);
  // Recorded even while this process stops and queues nothing: another one's scheduled sync of the
  // folder then records the run the command waits for.
  if (awaited) await redis.send("SET", [awaitedSyncKey(folderId), "1", "PX", String(FOLDER_SYNC_REQUEST_MS)]);
  const submission = syncTasks.run(async () => {
    // Before the request marker, so a job that reads the request also finds the push.
    if (pushed) await redis.send("SET", [pushedSyncKey(folderId), "1", "PX", String(FOLDER_SYNC_REQUEST_MS)]);
    await redis.send("SET", [syncRequestKey(folderId), "1", "PX", String(FOLDER_SYNC_REQUEST_MS)]);
    await requestFolderJob({ folderId, ...(remoteResourceId ? { remoteResourceId } : {}) });
    // Only a submitted request stands in for the scheduled sync.
    if (trigger !== "scheduled") await redis.send("SET", [recentRequestKey(folderId), "1", "PX", String(RECENT_REQUEST_MS)]);
  });
  // An eligible IMAP request retains its legacy acknowledgement even while this replica
  // accepts no tasks: the wait marker above lets another replica's scheduled sync finish it.
  await submission;
  return true;
};

const submitHydrationJob = async (input: HydrationInput, resume = false): Promise<void> => {
  await (syncTasks.run(async () => {
    if ("mailboxId" in input) {
      await requestMailboxHydration(sql, input.mailboxId, { retry: true, resume });
      await publishMailboxHydration(input.mailboxId);
    } else await hydrationJob().submit({ coalesce: true, key: hydrationJobKey(input), input });
  }) ?? Promise.resolve());
};

const submitRediscoveryJob = async (bindingId: string, allowCredentialRevision: boolean): Promise<void> => {
  await (syncTasks.run(() =>
    rediscoveryJob().submit({ coalesce: true, key: `binding:${bindingId}`, input: { bindingId, allowCredentialRevision } }),
  ) ?? Promise.resolve());
};

let mailSchedulerWorker: Worker | undefined;

/**
 * Queues the coalesced hydration job of every mailbox with a body left to fetch, including
 * retries of bodies that were already tried. Returns how many mailboxes it queued.
 */
export const submitDueHydrationWork = async (): Promise<number> => {
  // The status condition repeats the predicate of `message_contents_hydration_queue_idx`, so each
  // mailbox costs one index probe instead of a scan of every pending body in the installation.
  // An IMAP reference counts as before; a JMAP one only while it is ready, so a mailbox whose bodies
  // no batch can fetch gets no job every minute. The JMAP check never runs for IMAP references.
  const mailboxes = await sql<{ id: string }[]>`
    SELECT mailbox.id
    FROM mail.mailboxes mailbox
    WHERE mailbox.sync_enabled = true
      AND mailbox.deleted_at IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM mail.hydration_work work WHERE work.mailbox_id = mailbox.id
          AND work.job_id IS NULL AND (work.probe->>'quietUntil')::timestamptz > clock_timestamp()
      )
      AND EXISTS (
        SELECT 1
        FROM mail.message_contents mc
        WHERE mc.mailbox_id = mailbox.id
          AND (mc.hydration_status IN ('envelope', 'headers', 'body') OR (mc.hydration_status = 'failed' AND mc.hydration_attempt < 5))
          AND mc.hydration_attempt < 5
          AND EXISTS (
            SELECT 1
            FROM mail.remote_message_refs remote_ref
            WHERE remote_ref.message_id = mc.id
              AND remote_ref.stale_at IS NULL
              AND CASE
                WHEN remote_ref.remote_id IS NULL THEN remote_ref.uid_validity IS NOT NULL
                ELSE ${jmapReferenceReady(sql`remote_ref.folder_id`)}
              END
          )
      )
    ORDER BY mailbox.id
    LIMIT 500
  `;
  for (const mailbox of mailboxes) {
    // Republish for recovery without restarting an active cursor or creating trailing work.
    await submitHydrationJob({ mailboxId: mailbox.id }, true);
  }
  return mailboxes.length;
};

/**
 * Releases the body downloads a stopped worker left claimed, such as one killed by a restart, so
 * their bodies are fetched again; one on its last attempt shows as failed. Queues the affected
 * mailboxes and returns how many downloads it released.
 */
export const recoverInterruptedHydrations = async (): Promise<number> => {
  const released = await releaseExpiredHydrationClaims();
  const byMailbox = Map.groupBy(released, (message) => message.mailbox_id);
  for (const [mailboxId, messages] of byMailbox) {
    // A reader open on a message that has no attempt left shows the failure instead of loading.
    await invalidateSettledConversations(mailboxId, new Set(messages.map((message) => message.id)));
    await submitHydrationJob({ mailboxId });
  }
  if (released.length > 0) log.warn("Mail released interrupted body downloads", { released: released.length, mailboxes: byMailbox.size });
  return released.length;
};

// Each minute queues at most this many folder syncs. Every Inbox goes first; the other folders
// take the remaining places in turn by folder id, so with more eligible folders every folder
// still gets a sync every few minutes. While every eligible folder fits in one run, a folder whose
// sync was requested otherwise within RECENT_REQUEST_MS needs none: that request runs the same
// coalesced job. An IMAP push listener requests its folder every minute, so the folder is its
// listener's while the listener works.
const DUE_FOLDER_SYNCS_PER_RUN = 500;
const DUE_FOLDER_CURSOR_KEY = "mail:sync-due:folder-cursor";

// The folder batches that took a mailbox's lease in a minute: what its lease serves. While folder
// jobs of the mailbox still wait, a scheduler run adds no more than the last minute served
// beyond them, so a mailbox with more folders than its lease serves in a minute checks its other
// folders in turn instead of keeping them all waiting and asking for the lease.
const servedTurnsKey = (resource: string, minute: number): string => `mail:sync-served:{${resource}}:${minute}`;
const SERVED_TURNS_TTL_MS = 3 * 60_000;
const dueFolderCursorKey = (resource: string): string => `${DUE_FOLDER_CURSOR_KEY}:{${resource}}`;

const countServedFolderTurn = async (resource: string): Promise<void> => {
  const key = servedTurnsKey(resource, Math.floor(Date.now() / 60_000));
  await redis
    .send("INCR", [key])
    .then(() => redis.send("PEXPIRE", [key, String(SERVED_TURNS_TTL_MS)]))
    .catch(() => undefined);
};

/**
 * The other folders of each mailbox this run may add, taken in turn by folder id after the ones
 * the last run took. While folder jobs of the mailbox wait, as many as its lease served in the last
 * full minute beyond those that wait. While none waits, twice what it served, so a mailbox finds
 * out what its lease can serve without asking all its folders at once. At least one per run, so
 * each folder gets its turn even under a lasting backlog. Without a measured minute, for example
 * after a restart, every folder.
 */
const boundDueFolders = async <F extends { id: string; remote_resource_id: string; inbox: boolean }>(folders: F[]): Promise<F[]> => {
  const byResource = new Map<string, F[]>();
  for (const folder of folders) {
    if (folder.inbox) continue;
    const group = byResource.get(folder.remote_resource_id) ?? [];
    group.push(folder);
    byResource.set(folder.remote_resource_id, group);
  }
  const lastMinute = Math.floor(Date.now() / 60_000) - 1;
  const left = new Set<string>();
  for (const [resource, group] of byResource) {
    const served = Number(await redis.get(servedTurnsKey(resource, lastMinute)).catch(() => null)) || 0;
    const waiting = (await providerLeaseWaiterCount(resource, "sync-folder:")) + (await dueFolderCount(resource));
    if (served === 0 && waiting === 0) continue;
    // At least one: under a lasting backlog each folder still gets its turn within as many runs.
    const room = Math.max(1, waiting > 0 ? served - waiting : 2 * served);
    if (room >= group.length) continue;
    const after = (await redis.get(dueFolderCursorKey(resource)).catch(() => null)) ?? "";
    const ordered = group.toSorted((a, b) => a.id.localeCompare(b.id));
    const start = ordered.findIndex((folder) => folder.id > after);
    const turn = start < 0 ? ordered : [...ordered.slice(start), ...ordered.slice(0, start)];
    const taken = turn.slice(0, room);
    for (const folder of turn.slice(room)) left.add(folder.id);
    const last = taken.at(-1);
    if (last) await redis.set(dueFolderCursorKey(resource), last.id).catch(() => undefined);
  }
  return folders.filter((folder) => !left.has(folder.id));
};

/**
 * The rows whose remote mailbox's provider breaker is closed. One Valkey call per mailbox, sent
 * together so the client pipelines them.
 */
const withoutUnreachableResources = async <F extends { remote_resource_id: string }>(rows: F[]): Promise<F[]> => {
  const resources = [...new Set(rows.map((row) => row.remote_resource_id))];
  const openFor = await Promise.all(resources.map((resource) => providerBreakerOpenForMs(resource)));
  const unreachable = new Set(resources.filter((_resource, index) => openFor[index]! > 0));
  return unreachable.size === 0 ? rows : rows.filter((row) => !unreachable.has(row.remote_resource_id));
};

/**
 * Queues every eligible Inbox, then the next eligible folders after the one the previous run
 * stopped at, wrapping around to the first folder. Returns the queued folder ids in that order.
 */
export const submitDueFolderSyncs = async (limit = DUE_FOLDER_SYNCS_PER_RUN): Promise<string[]> => {
  const after = (await redis.get(DUE_FOLDER_CURSOR_KEY)) ?? "00000000-0000-0000-0000-000000000000";
  const folders = await sql<{ id: string; remote_resource_id: string; inbox: boolean }[]>`
    SELECT f.id, f.remote_resource_id, f.role = 'inbox' AS inbox
    FROM mail.folders f
    JOIN mail.remote_resources rr ON rr.id = f.remote_resource_id
    JOIN mail.mailboxes m ON m.id = rr.mailbox_id
    WHERE rr.connector_kind = 'imap_smtp'
      AND f.selected_for_sync = true
      AND f.discovery_state = 'active'
      AND f.sync_status <> 'excluded'
      AND m.sync_enabled = true
      AND m.deleted_at IS NULL
      AND EXISTS (
        SELECT 1
        FROM mail.provider_bindings pb
        JOIN mail.provider_connections pc ON pc.id = pb.connection_id
        WHERE pb.remote_resource_id = rr.id
          AND pb.state = 'active'
          AND pb.verified_scope_fingerprint = rr.scope_fingerprint
          AND pb.verified_secret_revision = pc.secret_revision
          AND pc.status = 'active'
          AND pc.encrypted_secret IS NOT NULL
      )
    ORDER BY f.role <> 'inbox', f.id <= ${after}::uuid, f.id
    LIMIT ${limit}
  `;
  const last = folders.at(-1);
  if (last) await redis.set(DUE_FOLDER_CURSOR_KEY, last.id);
  // Only a run that reaches every eligible folder skips one: the next run reaches it again. A
  // run at the limit takes folders in turn, and a skipped turn would wait for the next round.
  const recent =
    folders.length > 0 && folders.length < limit
      ? await redis.mget(...folders.map((folder) => recentRequestKey(folder.id))).catch(() => [])
      : [];
  const unrequested = folders.filter((_folder, index) => recent[index] == null);
  // A mailbox whose mail server did not answer recent connection attempts gets no check until its
  // provider breaker's window ends: each check would only find the breaker open.
  const reachable = await withoutUnreachableResources(unrequested);
  // Likewise only a run that reaches every eligible folder bounds a mailbox: within a page, its
  // turn would keep landing on the same folders.
  const due = folders.length < limit ? await boundDueFolders(reachable) : reachable;
  await submitFolderChecks(due);
  // A release wakes the parked folder job next in line. One that did not, because its process
  // stopped or the lease ran out, is woken here: at most one turn per mailbox and run. A mailbox
  // whose breaker is open is left alone; its jobs would only find the breaker.
  for (const { remote_resource_id: resource } of await withoutUnreachableResources(
    [...new Set(folders.map((folder) => folder.remote_resource_id))].map((remote_resource_id) => ({ remote_resource_id })),
  ))
    await wakeParkedProviderWaiter(resource);
  return due.map((folder) => folder.id);
};

const submitDueWork = async (): Promise<{
  bindings: number;
  folders: number;
  hydrationMailboxes: number;
  draftExports: number;
  draftImports: number;
}> => {
  const dueBindings = await sql<{ id: string; remote_resource_id: string }[]>`
    SELECT binding.id, binding.remote_resource_id
    FROM mail.provider_bindings binding
    JOIN mail.remote_resources resource ON resource.id = binding.remote_resource_id
    JOIN mail.mailboxes mailbox ON mailbox.id = resource.mailbox_id
    JOIN mail.provider_connections connection ON connection.id = binding.connection_id
    WHERE binding.state IN ('active', 'degraded')
      AND connection.status IN ('active', 'degraded')
      AND connection.encrypted_secret IS NOT NULL
      AND mailbox.sync_enabled = true
      AND mailbox.deleted_at IS NULL
      AND (
        binding.last_verified_at IS NULL
        OR binding.last_verified_at < now() - interval '15 minutes'
      )
      AND (
        binding.last_error_code IS NULL
        OR binding.updated_at < now() - interval '15 minutes'
      )
    ORDER BY binding.last_verified_at NULLS FIRST, binding.id
    LIMIT 100
  `;
  // A binding whose mail server did not answer recent connection attempts is verified once its
  // provider breaker's window ends; a rediscovery queued earlier would only find the breaker open.
  const bindings = await withoutUnreachableResources(dueBindings);
  for (const binding of bindings) {
    await submitRediscoveryJob(binding.id, false);
  }

  const folders = await submitDueFolderSyncs();
  const hydrationMailboxes = await submitDueHydrationWork();
  const draftProjection = await submitDueDraftProjectionWork();
  return {
    bindings: bindings.length,
    folders: folders.length,
    hydrationMailboxes,
    draftExports: draftProjection.exports,
    draftImports: draftProjection.imports,
  };
};

/** `awaited`: a sync command waits for a fresh committed checkpoint from each folder. */
export const enqueueMailboxSync = async (
  mailboxId: string,
  options: { trigger?: FolderSyncTrigger; awaited?: boolean } = {},
): Promise<number> => {
  const folders = await sql<{ id: string; remote_resource_id: string }[]>`
    SELECT f.id, f.remote_resource_id
    FROM mail.folders f
    JOIN mail.remote_resources rr ON rr.id = f.remote_resource_id
    JOIN mail.mailboxes m ON m.id = rr.mailbox_id
    WHERE rr.mailbox_id = ${mailboxId}::uuid
      AND rr.connector_kind = 'imap_smtp'
      AND f.selected_for_sync = true
      AND f.discovery_state = 'active'
      AND f.sync_status <> 'excluded'
      AND m.sync_enabled = true
      AND m.deleted_at IS NULL
    ORDER BY CASE f.role WHEN 'inbox' THEN 0 ELSE 1 END, f.id
  `;
  for (const folder of folders) {
    await submitSyncFolderJob(folder.id, options.trigger ?? "mailbox", options.awaited, false, folder.remote_resource_id);
  }
  return folders.length;
};

/**
 * `awaited`: a sync command waits for the folder, so it records a completed run. `pushed`: the
 * provider reported a change of the folder, so its next batch ranks as a command (`pushedSyncKey`).
 * A known IMAP `remoteResourceId` avoids a lookup. Returns whether this is an eligible IMAP request,
 * including one acknowledged while this replica stops and another replica can synchronize it.
 */
export const enqueueFolderSync = async (
  folderId: string,
  options: { trigger?: FolderSyncTrigger; awaited?: boolean; pushed?: boolean; remoteResourceId?: string } = {},
): Promise<boolean> => {
  return submitSyncFolderJob(folderId, options.trigger ?? "command", options.awaited, options.pushed, options.remoteResourceId);
};

/**
 * How far each sync request of a mailbox has come, across the mailbox's synchronized folders or
 * for one of them, by request ID. A request counts from `since`. A batch that started after it saw
 * every message delivered before it, and, with CONDSTORE, every flag change made before it. A
 * folder has synced once Mail holds that state: its cursor reached the batch's highest UID and
 * modification sequence. Older mail may still be importing. A folder that has not synced has
 * failed once its job gave up after the request.
 */
export const requestedSyncProgress = async (params: {
  mailboxId: string;
  requests: Array<{ id: string; folderId: string | null; since: Date }>;
}): Promise<Map<string, { folders: number; synced: number; failed: number }>> => {
  if (params.requests.length === 0) return new Map();
  // One checkpoint per folder, independent of history volume and retention.
  const rows = await sql<{ id: string; folders: number; pending: string }[]>`
    WITH requests AS (
      SELECT id, "folderId" AS folder_id, since
      FROM jsonb_to_recordset(${params.requests}::jsonb) AS request(id text, "folderId" text, since timestamptz)
    ),
    folders AS (
      -- When the latest batch started whose provider state Mail holds.
      SELECT
        f.id::text AS id,
        CASE WHEN f.last_sync_snapshot ->> 'uidValidity' = f.envelope_cursor ->> 'uidValidity'
            AND (f.envelope_cursor ->> 'highestSeenUid')::bigint >= (f.last_sync_snapshot ->> 'statusHighUid')::bigint
            AND (f.last_sync_snapshot ->> 'statusModseq' IS NULL
              OR (f.envelope_cursor ->> 'highestModseq')::numeric >= (f.last_sync_snapshot ->> 'statusModseq')::numeric)
          THEN (f.last_sync_snapshot ->> 'startedAt')::timestamptz END AS synced_since
      FROM mail.folders f
      JOIN mail.remote_resources rr ON rr.id = f.remote_resource_id
      WHERE rr.mailbox_id = ${params.mailboxId}::uuid
        AND f.selected_for_sync = true
        AND f.discovery_state = 'active'
        AND f.sync_status <> 'excluded'
    )
    SELECT
      request.id,
      count(folder.id)::int AS folders,
      COALESCE(
        string_agg(folder.id, ',') FILTER (WHERE folder.synced_since IS NULL OR folder.synced_since < request.since),
        ''
      ) AS pending
    FROM requests request
    LEFT JOIN folders folder ON request.folder_id IS NULL OR folder.id = request.folder_id
    GROUP BY request.id
  `;
  const progress = new Map(
    rows.map((row) => [row.id, { folders: row.folders, pending: row.pending === "" ? [] : row.pending.split(",") }]),
  );
  const pendingFolders = [...new Set([...progress.values()].flatMap((request) => request.pending))];
  const gaveUp = pendingFolders.length > 0 ? await redis.mget(...pendingFolders.map(syncGaveUpKey)) : [];
  const gaveUpAt = new Map<string, number>();
  pendingFolders.forEach((folderId, index) => {
    const at = gaveUp[index];
    if (at != null) gaveUpAt.set(folderId, Number(at));
  });
  return new Map(
    params.requests.map((request) => {
      const { folders, pending } = progress.get(request.id) ?? { folders: 0, pending: [] };
      const failed = pending.filter((folderId) => (gaveUpAt.get(folderId) ?? -1) >= request.since.getTime()).length;
      return [request.id, { folders, synced: folders - pending.length, failed }];
    }),
  );
};

/** `pushed`: as for `enqueueFolderSync`, the provider reported the change. */
export const enqueueFolderReconciliation = async (folderId: string, fromUid: number, options: { pushed?: boolean } = {}): Promise<void> => {
  const windowStart = reconcileWindowStart(fromUid);
  // Only a cursor rewind: a running sync batch may hold the provider mutex, and
  // the request must survive that contention.
  await sql`
    UPDATE mail.folders
    SET
      envelope_cursor = jsonb_set(
        envelope_cursor,
        '{reconcileNextLow}',
        to_jsonb(
          LEAST(
            COALESCE((envelope_cursor ->> 'reconcileNextLow')::numeric, ${windowStart}::numeric),
            ${windowStart}::numeric
          )
        ),
        true
      )
    WHERE id = ${folderId}::uuid
      AND selected_for_sync = true
      AND discovery_state = 'active'
      AND sync_status <> 'excluded'
      AND envelope_cursor ->> 'version' = '1'
  `;
  await submitSyncFolderJob(folderId, "reconcile", false, options.pushed);
};

export const enqueueBindingRediscovery = async (bindingId: string, allowCredentialRevision = false): Promise<void> => {
  await submitRediscoveryJob(bindingId, allowCredentialRevision);
};

const mailRuntimeLifecycle = createRuntimeLifecycle({
  start: async () => {
    syncTasks.open();
    startFolderSyncActivityReport();
    await startSyncFolderJob();
    await startFolderCheckJob();
    await startHydrationJob();
    startHydrationPublisher();
    await startRediscoveryJob();
    await startDraftProjectionRuntime();

    await mailScheduler().create({
      id: "mail:sync-due",
      cron: "* * * * *",
      misfire: "latest",
      meta: { appId: "mail", family: "mail:sync", label: "Mail synchronization" },
      // Draft scheduling also retires MIME state and may queue effects outside the returned counts.
      // Keep ordinary tracing until its result accounts for every effect.
      process: async () => {
        await submitDueWork();
      },
    });
    // Once per hydration claim lifetime: a claim expires 15 minutes after its last renewal.
    await mailScheduler().create({
      id: "mail:hydration-recovery",
      cron: "*/15 * * * *",
      misfire: "latest",
      meta: { appId: "mail", family: "mail:sync", label: "Mail interrupted body download recovery" },
      process: trace.backgroundSchedule("mail", "mail:hydration-recovery", recoverInterruptedHydrations, (released) =>
        released > 0 ? { released } : null,
      ),
    });
    await mailScheduler().create({
      id: "mail:snooze-wake",
      cron: "* * * * *",
      misfire: "latest",
      meta: { appId: "mail", family: "mail:collaboration", label: "Mail snooze wake-up" },
      process: async () => {
        await releaseDueSnoozes();
      },
    });
    await mailScheduler().create({
      id: "mail:blob-upload-cleanup",
      cron: "17 * * * *",
      meta: { appId: "mail", family: "mail:storage", label: "Mail blob upload cleanup" },
      process: async () => {
        await deleteAbandonedDraftAttachmentUploads();
        await deleteAbandonedBlobUploads();
        await deleteOrphanedBlobs();
        await deleteUnusedMailboxLogoVersions({ limit: 1000 });
        const cleanup = await collectMailObjects();
        if (cleanup.failed) throw new Error("Mail object cleanup deferred after a storage error");
      },
    });
    await mailScheduler().create({
      id: "mail:attachment-link-cleanup",
      cron: "29 * * * *",
      meta: { appId: "mail", family: "mail:storage", label: "Mail attachment link cleanup" },
      process: async () => {
        await cleanupPublicAttachmentLinks();
      },
    });
    await mailScheduler().create({
      id: "mail:runtime-history-cleanup",
      cron: "* * * * *",
      meta: { appId: "mail", family: "mail:runtime", label: "Mail runtime history cleanup" },
      process: async () => {
        // Retry busy/interrupted background builds without holding up this sweep or Mail startup.
        void buildRuntimeHistoryIndexes();
        await cleanupMailRuntimeHistory();
      },
    });
    await mailScheduler().create({
      id: "mail:object-transfer",
      cron: "* * * * *",
      misfire: "latest",
      meta: { appId: "mail", family: "mail:storage", label: "Mail file copy and verification" },
      process: async (ctx) => {
        const batch = await runMailTransferBatch({ signal: ctx.signal, heartbeat: () => ctx.heartbeat() });
        if (batch.failed) throw new Error("Mail file transfer paused. Inspect the Mail storage report before resuming.");
      },
    });
    await mailScheduler().create({
      id: "mail:storage-usage",
      cron: "23 * * * *",
      meta: { appId: "mail", family: "mail:storage", label: "Mail storage usage reconciliation" },
      process: async () => {
        await reconcileMailStorageUsage();
      },
    });
    await mailScheduler().create({
      id: "mail:draft-document-reconcile",
      cron: "13 * * * *",
      misfire: "latest",
      meta: { appId: "mail", family: "mail:drafts", label: "Mail draft document recovery" },
      process: async (ctx) => {
        await retryPendingDraftSendCloses(ctx.signal);
        await draftDocumentSnapshots.reconcile({ signal: ctx.signal, heartbeat: () => ctx.heartbeat() });
      },
    });
    mailSchedulerWorker = await mailScheduler().process();
    await submitDueWork();
  },
  stop: async () => {
    stopHydrationPublisher();
    stopFolderSyncActivityReport();
    for (const worker of [rediscoveryJobWorker, folderCheckJobWorker, syncFolderJobWorker, hydrationJobWorker]) worker?.stop();
    await giveBackChecksBehindProbe();
    syncTasks.close();
    try {
      await stopRuntimeResources([
        () =>
          mailSchedulerWorker?.drain().then(() => {
            mailSchedulerWorker = undefined;
          }),
        () => stopDraftProjectionRuntime(),
        () =>
          stopRuntimeJobs(
            syncTasks,
            [rediscoveryJobWorker, folderCheckJobWorker, syncFolderJobWorker, hydrationJobWorker].filter(
              (worker): worker is Worker => worker !== undefined,
            ),
          ),
      ]);
    } finally {
      // A batch that finished while the workers drained may have kept its connection.
      await closeReusableImapSessions();
    }
  },
});

export const mailRuntime = {
  start: mailRuntimeLifecycle.start,
  stop: mailRuntimeLifecycle.stop,
};
