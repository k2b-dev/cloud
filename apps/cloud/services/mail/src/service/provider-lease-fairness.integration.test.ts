import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { redis, sql } from "@k2b/cloud";
import type { JobContext } from "@k2b/sync";
import { atDelivery } from "../../../../../../scripts/fixtures/nats-delivery";
import { getProcessNats } from "../../../../../../scripts/fixtures/platform";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { reviewedDraftContentHash } from "../../test/fixtures/send-content";
import { type ConnectorVerification, type RemoteFolder, unavailableProviderLimitSnapshot } from "../contracts";
import { newShortId } from "../lib/short-id";
import { grantMailboxAccess } from "./access";
import type { MailRequestContext } from "./auth";
import { rediscoverProviderBinding } from "./bindings";
import { sha256Json } from "./canonical";
import * as commandAuthorization from "./command-authorization";
import {
  enqueueMailCommand,
  MOVE_SET_ADMISSION_MS,
  runMailboxCommandsJob,
  startCommandWorkers,
  stopCommandWorkers,
} from "./command-runtime";
import { createActorCommand, createMailCommand } from "./commands";
import { type ConnectorEnvelope, imapSmtpConnector, type RemoteMessageState } from "./connectors";
import { keepConversation } from "./conversation-keeps";
import { createDraft } from "./drafts";
import { getMailboxOperationalHealth } from "./health";
import * as hydrationWork from "./hydration-work";
import { applyImapPushHints, type ImapPushBindingPlan } from "./imap-push-runtime";
import { createMailbox, updateMailbox } from "./mailboxes";
import { runMaintenanceJob, startMaintenanceRuntime, stopMaintenanceRuntime, submitDueMaintenanceCommands } from "./maintenance-runtime";
import { requestMessageBody } from "./message-body-request";
import { createProviderConnection } from "./provider-connections";
import * as providerLeases from "./provider-operation-lock";
import {
  acquireProviderLease,
  MAIL_PROVIDER_JOB_CONCURRENCY,
  MAIL_PROVIDER_OPERATION_LEASE_MS,
  mailProviderOperationMutex,
  onParkedProviderWaiterWake,
  type ProviderLeasePriority,
  type ProviderLeaseTurn,
  providerBreakerOpenForMs,
  providerBusyRetryAfterMs,
  providerLeaseWaitedFor,
  recordProviderFailure,
  recordProviderReachable,
  releaseProviderLease,
} from "./provider-operation-lock";
import * as syncRuntime from "./sync-runtime";
import {
  enqueueFolderSync,
  enqueueMailboxHydration,
  FOLDER_SYNC_REQUEST_MS,
  hydrateMessageBatch,
  onSyncFolderJobError,
  runSyncFolderJob,
  startHydrationRuntime,
  stopHydrationRuntime,
  syncFolderBatch,
} from "./sync-runtime";

const suite = suiteFor("database", "nats", "valkey");

const INBOX = "INBOX";
const ARCHIVE = "Archive";
const SENT = "Sent";
const FOLDER_RIGHTS = ["read", "write_flags", "insert", "move", "delete_messages"];

// Every provider round trip of this fixture takes this long, like a remote IMAP server.
const ROUND_TRIP_MS = 15;
// A move takes this much longer per message it carries.
const MOVE_MS_PER_MESSAGE = 5;
// A host that does not answer lets each connection attempt wait this long, like the connectors'
// 15-second connection timeout, before the attempt fails.
const UNREACHABLE_TIMEOUT_MS = 5_000;

// Both entry points share body hydration: 11 fixed statements per turn, then
// 26 per body after #5522 bundled blob/projection writes (previously 46).
// Includes transport fencing, individual commits, conversation state and live invalidation.
// The text of a new message also starts its received event, which takes the two statements of an
// app event. Mail that is not new, or whose event has started, costs nothing extra.
const HYDRATION_SQL_STATEMENTS = { perTurn: 11, perBody: 26, perStartedEvent: 2 };

const connectTimeout = () => Object.assign(new Error("Failed to establish connection in required time"), { code: "CONNECT_TIMEOUT" });

type StoredMessage = { messageId: string; subject: string; internalDate: Date };
// `modseq` grows with every change, like HIGHESTMODSEQ on a server with CONDSTORE.
type StoredFolder = { uidValidity: string; nextUid: number; modseq: number; entries: Map<number, StoredMessage> };
type Account = { label: string; condstore: boolean; uidplus: boolean; folders: Map<string, StoredFolder> };

type Mailbox = {
  account: string;
  mailboxId: string;
  identityId: string;
  bindingId: string;
  remoteResourceId: string;
  folderId: (path: string) => string;
};

const verification = (account: string, condstore: boolean): ConnectorVerification => ({
  authenticatedPrincipal: account,
  serverIdentity: { serverInfo: { name: "fixture" } },
  capabilities: {
    idle: true,
    condstore,
    qresync: false,
    move: true,
    uidplus: true,
    namespace: true,
    listExtended: true,
    specialUse: true,
    acl: false,
    notify: false,
    quota: false,
    gmailExtensions: false,
  },
  limits: unavailableProviderLimitSnapshot(),
  accounts: [{ id: account, name: account, locator: {}, namespaces: [{ kind: "personal", prefix: "", delimiter: "/" }] }],
});

const sourceOf = (message: StoredMessage): string =>
  [
    `Message-ID: ${message.messageId}`,
    "From: sender@example.test",
    "To: owner@example.test",
    `Subject: ${message.subject}`,
    `Date: ${message.internalDate.toUTCString()}`,
    "",
    `Body of ${message.subject}`,
  ].join("\r\n");

const waitFor = async (ready: () => Promise<boolean>, what: string, timeoutMs = 60_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!(await ready())) {
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${what}`);
    await Bun.sleep(25);
  }
};

type SyncFolderJobInput = { folderId: string; backfill?: boolean; remoteResourceId?: string; pushed?: boolean };

// A folder job that finds the lease held parks, and a release wakes it by queueing it again. No
// worker runs folder jobs here: each wake is kept by folder, the last one only, as coalescing
// keeps one job per folder, and the helpers below run the woken job.
const wakes = new Map<string, SyncFolderJobInput>();
const wakeListeners = new Map<string, Array<(input: SyncFolderJobInput) => void>>();
onParkedProviderWaiterWake(async (waiter, left) => {
  if (!waiter.startsWith("sync-folder:")) return;
  const input = JSON.parse(left) as SyncFolderJobInput;
  const listeners = wakeListeners.get(input.folderId);
  wakeListeners.delete(input.folderId);
  if (listeners) for (const listener of listeners) listener(input);
  else wakes.set(input.folderId, input);
});
/** The input of the folder's next wake. */
const nextWake = (folderId: string): Promise<SyncFolderJobInput> => {
  const woken = wakes.get(folderId);
  wakes.delete(folderId);
  if (woken) return Promise.resolve(woken);
  return new Promise((resolve) => wakeListeners.set(folderId, [...(wakeListeners.get(folderId) ?? []), resolve]));
};
/** Whether a job turn that asked for no continuation parked. */
const parkedTurn = (result: Awaited<ReturnType<typeof runSyncFolderJob>>, next: unknown): boolean =>
  next === null && "deferred" in result && result.deferred === "SYNC_BUSY";

/**
 * Runs one `mail:sync-folder` job the way its worker does: a resubmitted job runs again after its
 * delay, and a parked one when a release wakes it, until it finishes, or with `oneBatch` until one
 * batch got the provider lease. Returns
 * how long that took, recording each attempt's times and outcome when `turns` is passed, and the
 * start of the first turn that got the lease when `timing` is passed.
 */
const runFolderSyncJob = async (
  folderId: string,
  options: { input?: SyncFolderJobInput; oneBatch?: boolean; turns?: string[]; timing?: { firstLeaseTurnMs?: number } } = {},
): Promise<number> => {
  const startedAt = performance.now();
  let input: SyncFolderJobInput = options.input ?? { folderId };
  for (let run = 0; run < 200; run += 1) {
    let next: number | null = null;
    const ctx: Pick<JobContext<SyncFolderJobInput>, "input" | "heartbeat" | "resubmit"> = {
      input,
      heartbeat: async () => undefined,
      resubmit: (resubmit) => {
        next = resubmit?.delayMs ?? 0;
        if (resubmit?.input) input = resubmit.input;
      },
    };
    const start = Math.round(performance.now() - startedAt);
    const parked = parkedTurn(await runSyncFolderJob(ctx), next);
    if (!parked && (next === null || next === 0) && options.timing && options.timing.firstLeaseTurnMs === undefined) {
      options.timing.firstLeaseTurnMs = start;
    }
    if (options.turns) {
      const end = Math.round(performance.now() - startedAt);
      const outcome = parked ? "parked" : next === null ? "done" : next === 0 ? "batch" : `busy, again in ${next} ms`;
      options.turns.push(`${start}-${end} ms ${outcome}`);
    }
    // A batch that ran continues at once; one that found the provider lease busy waits for its turn.
    if (parked) {
      input = await nextWake(folderId);
      continue;
    }
    if (next === null || (options.oneBatch && next === 0)) return performance.now() - startedAt;
    await Bun.sleep(next);
  }
  throw new Error("The folder sync job did not finish");
};

/**
 * Runs `mail:sync-folder` jobs on as many places as the job's worker has in one process. Each
 * place takes the next due job in the order the jobs were queued; a job that asks to run again
 * after a delay is due again then, behind the others. A job that fails ends, because the worker
 * retries it only after its backoff. `submit` resolves once the job ended.
 */
const syncFolderWorker = (places = MAIL_PROVIDER_JOB_CONCURRENCY) => {
  type QueuedJob = { input: SyncFolderJobInput; dueAt: number; ended: () => void };
  const queue: QueuedJob[] = [];
  // The jobs of this worker that parked, by folder: each ends once its woken job ends. Wakes of
  // earlier tests' jobs are theirs.
  const parkedEnds = new Map<string, Array<() => void>>();
  wakes.clear();
  let stopped = false;
  const runPlace = async (): Promise<void> => {
    while (!stopped) {
      // A release queues the woken job, which any worker runs, as the job queue does, also one
      // that parked on an earlier worker.
      for (const [folderId, input] of wakes) {
        wakes.delete(folderId);
        const ends = parkedEnds.get(folderId) ?? [];
        parkedEnds.delete(folderId);
        queue.push({ input, dueAt: performance.now(), ended: () => ends.forEach((end) => end()) });
      }
      const index = queue.findIndex((job) => job.dueAt <= performance.now());
      if (index < 0) {
        await Bun.sleep(5);
        continue;
      }
      const [job] = queue.splice(index, 1);
      let delayMs: number | null = null;
      let parked = false;
      try {
        const result = await runSyncFolderJob({
          input: job!.input,
          heartbeat: async () => undefined,
          resubmit: (resubmit) => {
            delayMs = resubmit?.delayMs ?? 0;
            if (resubmit?.input) job!.input = resubmit.input;
          },
        });
        parked = parkedTurn(result, delayMs);
      } catch {
        delayMs = null;
      }
      // A parked job is due again once a release wakes it.
      if (parked) parkedEnds.set(job!.input.folderId, [...(parkedEnds.get(job!.input.folderId) ?? []), job!.ended]);
      else if (delayMs === null) job!.ended();
      else queue.push({ ...job!, dueAt: performance.now() + delayMs });
    }
  };
  const running = Array.from({ length: places }, () => runPlace());
  return {
    submit: (folderId: string): Promise<void> => {
      const ended = Promise.withResolvers<void>();
      queue.push({ input: { folderId }, dueAt: performance.now(), ended: ended.resolve });
      return ended.promise;
    },
    stop: async (): Promise<void> => {
      stopped = true;
      await Promise.all(running);
    },
  };
};

/**
 * Runs `mail:sync-folder` job turns until one batch got the provider lease, as `runFolderSyncJob`
 * does; returns the continuation that batch asked for.
 */
const syncFolderTurn = async (
  folderId: string,
  input: SyncFolderJobInput = { folderId },
): Promise<{ delayMs: number; input: SyncFolderJobInput } | null> => {
  for (let turn = 0; turn < 50; turn += 1) {
    const turnResult: { next: { delayMs: number; input: SyncFolderJobInput } | null } = { next: null };
    const result = await runSyncFolderJob({
      input,
      heartbeat: async () => undefined,
      resubmit: (resubmit) => {
        turnResult.next = { delayMs: resubmit?.delayMs ?? 0, input: resubmit?.input ?? input };
      },
    });
    const { next } = turnResult;
    if (parkedTurn(result, next)) {
      input = await nextWake(folderId);
      continue;
    }
    // A turn that found the lease busy, for example during body downloads, waits a few seconds.
    if (!next || next.delayMs === 0 || next.delayMs > 10_000) return next;
    await Bun.sleep(next.delayMs);
  }
  throw new Error("The folder sync job never got the provider lease");
};

type MaintenanceJobInput = { commandId: string; continuationAttempt?: number } | { mailboxId: string };

/** Runs one turn of a `mail:execute-maintenance-command` job; returns the continuation it asked for. */
const maintenanceTurn = async (input: MaintenanceJobInput): Promise<{ delayMs: number; input: MaintenanceJobInput } | null> => {
  let next: { delayMs: number; input: MaintenanceJobInput } | null = null;
  await runMaintenanceJob({
    input,
    attempt: 1,
    heartbeat: async () => undefined,
    resubmit: (resubmit) => {
      next = { delayMs: resubmit?.delayMs ?? 0, input: resubmit?.input ?? input };
    },
  });
  return next;
};

/** Runs a maintenance job the way its worker does, turn after turn, until it ends. */
const runMaintenanceUntilDone = async (input: MaintenanceJobInput): Promise<void> => {
  let current: MaintenanceJobInput = input;
  for (let turn = 0; turn < 200; turn += 1) {
    const next = await maintenanceTurn(current);
    if (!next) return;
    await Bun.sleep(next.delayMs);
    current = next.input;
  }
  throw new Error("The maintenance job did not finish");
};

suite("mail provider lease fairness", () => {
  const suffix = crypto.randomUUID().slice(0, 8);
  const accounts = new Map<string, Account>();
  const mailboxIds: string[] = [];
  const spies: Array<{ mockRestore(): void }> = [];
  // Every source download in call order, by mailbox label.
  const downloads: string[] = [];
  // How many bodies each source batch handed over before it ended, by mailbox label.
  const consumedPerBatch: Array<{ label: string; count: number }> = [];
  // Each body of a source batch takes this long to download, like large messages.
  let bodyDownloadMs = 0;
  const sends: string[] = [];
  // Every CHANGEDSINCE flag window, by mailbox label.
  const flagWindows: string[] = [];
  // Every UID MOVE, by mailbox label, with its destination and the number of messages it carried.
  const moveSets: Array<{ label: string; to: string; uids: number; at: number }> = [];
  // Messages the server refuses to move, by Message-ID, and messages another client deletes while a
  // move runs, by Message-ID or, for one of two messages that share it, by subject.
  const refusedMoves = new Set<string>();
  const vanishingMoves = new Set<string>();
  // Messages whose move the server carries out before the connection drops, by Message-ID.
  const droppedMoves = new Set<string>();
  // Runs once right after the next folder STATUS; the batch goes on with that STATUS.
  let afterStatus: ((account: string, path: string) => Promise<void>) | null = null;
  // Accounts whose server times out on STATUS.
  const failingStatus = new Set<string>();
  // Accounts whose host does not answer, every connection attempt to one, by account, and the most
  // attempts that waited for their timeout at once since the count was last reset.
  const unreachable = new Set<string>();
  const unreachableAttempts: string[] = [];
  let unreachableWaiting = 0;
  let mostUnreachableWaiting = 0;
  let hydrationStarted = false;
  const ensureHydrationRuntime = async (): Promise<void> => {
    if (hydrationStarted) return;
    hydrationStarted = true;
    // Earlier tests drive syncs directly without a hydration worker. Their durable wakes are
    // outside this test's workload; each runtime test explicitly queues its own mailbox below.
    for (const mailboxId of mailboxIds) await sql`DELETE FROM mail.hydration_work WHERE mailbox_id = ${mailboxId}::uuid`;
    await startHydrationRuntime();
  };
  let userId = "";
  let context: MailRequestContext;

  const folderOf = (account: string, path: string): StoredFolder => {
    const folder = accounts.get(account)?.folders.get(path);
    if (!folder) throw Object.assign(new Error(`No folder ${path}`), { responseStatus: "NO" });
    return folder;
  };

  const store = (account: string, path: string, message: StoredMessage): number => {
    const folder = folderOf(account, path);
    const uid = folder.nextUid++;
    folder.entries.set(uid, message);
    folder.modseq += 1;
    return uid;
  };

  const highestModseq = (account: string, folder: StoredFolder): string | null =>
    accounts.get(account)?.condstore ? String(folder.modseq) : null;

  const deliver = (mailbox: Mailbox, count: number, label: string): string[] => {
    const messageIds: string[] = [];
    for (let index = 0; index < count; index += 1) {
      const messageId = `<${label}-${index}-${suffix}@example.test>`;
      store(mailbox.account, INBOX, {
        messageId,
        subject: `${label} ${index}`,
        internalDate: new Date(Date.UTC(2026, 0, 1) + index * 60_000),
      });
      messageIds.push(messageId);
    }
    return messageIds;
  };

  const envelopeOf = (account: string, path: string, folderStableKey: string, uid: number): ConnectorEnvelope => {
    const folder = folderOf(account, path);
    const message = folder.entries.get(uid)!;
    return {
      remoteRef: { kind: "imap", folderStableKey, uidValidity: folder.uidValidity, uid: String(uid), modseq: null },
      providerMessageId: null,
      providerThreadId: null,
      messageId: message.messageId,
      inReplyTo: null,
      references: [],
      subject: message.subject,
      sentAt: message.internalDate,
      internalDate: message.internalDate,
      sizeBytes: Buffer.byteLength(sourceOf(message)),
      flags: [],
      labels: [],
      addresses: {
        from: [{ name: null, address: "sender@example.test" }],
        replyTo: [],
        to: [{ name: null, address: account }],
        cc: [],
        bcc: [],
      },
      mimeStructure: {},
    };
  };

  const remoteFolders = (account: string): RemoteFolder[] =>
    [...accounts.get(account)!.folders.keys()].map((path) => {
      const folder = folderOf(account, path);
      return {
        stableKey: `${path}:${folder.uidValidity}`,
        path,
        name: path,
        delimiter: "/",
        parentPath: null,
        role: path === INBOX ? "inbox" : path === SENT ? "sent" : path === ARCHIVE ? "archive" : "other",
        subscribed: true,
        selectable: true,
        uidValidity: folder.uidValidity,
        uidNext: String(folder.nextUid),
        highestModseq: highestModseq(account, folder),
        rights: FOLDER_RIGHTS,
        rightsSource: "select",
      };
    });

  /**
   * A mailbox on its own in-memory IMAP account, with INBOX, Archive, and Sent discovered and INBOX
   * synced. `firstInboxUid` gives INBOX the UID history of an older account.
   */
  const connect = async (
    label: string,
    options: { condstore?: boolean; firstInboxUid?: number; uidplus?: boolean; extraFolders?: number } = {},
  ): Promise<Mailbox> => {
    const account = `${label}-${suffix}@example.test`;
    const condstore = options.condstore ?? false;
    accounts.set(account, {
      label,
      condstore,
      uidplus: options.uidplus ?? true,
      folders: new Map(
        [INBOX, ARCHIVE, SENT, ...Array.from({ length: options.extraFolders ?? 0 }, (_, index) => `Folder-${index}`)].map((path, index) => [
          path,
          {
            uidValidity: String(10 + index),
            nextUid: path === INBOX ? (options.firstInboxUid ?? 1) : 1,
            modseq: 1,
            entries: new Map(),
          },
        ]),
      ),
    });
    const mailbox = await createMailbox(context, { name: `Lease ${label} ${suffix}` });
    if (!mailbox.ok) throw new Error(mailbox.error.message);
    mailboxIds.push(mailbox.data.id);
    const verify = spyOn(imapSmtpConnector, "verify").mockResolvedValue(verification(account, condstore));
    const discover = spyOn(imapSmtpConnector, "discoverFolders").mockImplementation(async () => remoteFolders(account));
    let bindingId = "";
    try {
      const connection = await createProviderConnection({
        context,
        mailboxId: mailbox.data.id,
        input: {
          name: `Lease ${label}`,
          email: account,
          username: account,
          imap: { host: "imap.example.test", port: 993, tlsMode: "implicit" },
          smtp: { host: "smtp.example.test", port: 587, tlsMode: "starttls" },
          secret: { kind: "password", password: "fixture-secret" },
        },
      });
      if (!connection.ok) throw new Error(connection.error.message);
      const folders = remoteFolders(account);
      const evidence = {
        version: 1,
        serverKey: sha256Json({ host: "imap.example.test", port: 993, tlsMode: "implicit", serverInfo: { name: "fixture" } }),
        accountId: account,
        namespaces: [{ kind: "personal", prefix: "", delimiter: "/" }],
        folders: folders.map((folder) => ({
          relativePath: folder.path,
          parentRelativePath: folder.parentPath,
          name: folder.name,
          role: folder.role,
          remotePath: folder.path,
          delimiter: folder.delimiter,
          selectable: folder.selectable,
          subscribed: folder.subscribed,
          uidValidity: folder.uidValidity,
          uidNext: folder.uidNext,
          highestModseq: folder.highestModseq,
          rights: folder.rights,
          rightsSource: folder.rightsSource,
        })),
      };
      const scope = sha256Json(evidence);
      const [resource] = await sql<{ id: string }[]>`
        INSERT INTO mail.remote_resources (mailbox_id, remote_locator, server_identity, scope_fingerprint, status, discovery_generation)
        VALUES (${mailbox.data.id}::uuid, ${{ accountId: account }}::jsonb, '{}'::jsonb, ${scope}, 'active', 0)
        RETURNING id
      `;
      const [binding] = await sql<{ id: string }[]>`
        INSERT INTO mail.provider_bindings (
          remote_resource_id, connection_id, state, authenticated_principal, remote_locator,
          capabilities, rights, verification_evidence, verified_scope_fingerprint, verified_secret_revision, last_verified_at
        ) VALUES (
          ${resource!.id}::uuid, ${connection.data.connection.id}::uuid, 'active', ${account},
          ${{ accountId: account }}::jsonb, ${verification(account, condstore).capabilities}::jsonb, '{}'::jsonb,
          ${evidence}::jsonb, ${scope}, 1, now()
        ) RETURNING id
      `;
      bindingId = binding!.id;
      await rediscoverProviderBinding({ bindingId });
    } finally {
      discover.mockRestore();
      verify.mockRestore();
    }
    const folders = await sql<{ id: string; remote_path: string }[]>`
      SELECT folder_id AS id, remote_path FROM mail.binding_folder_refs WHERE binding_id = ${bindingId}::uuid
    `;
    const [remoteResource] = await sql<{ id: string }[]>`
      SELECT id FROM mail.remote_resources WHERE mailbox_id = ${mailbox.data.id}::uuid
    `;
    const folderId = (path: string): string => {
      const found = folders.find((entry) => entry.remote_path === path);
      if (!found) throw new Error(`Folder ${path} was not discovered`);
      return found.id;
    };
    const [identity] = await sql<{ id: string }[]>`
      INSERT INTO mail.sender_identities (
        short_id, mailbox_id, label, display_name, from_address, automation_policy, is_default, status, sent_folder_id
      ) VALUES (
        ${newShortId()}, ${mailbox.data.id}::uuid, 'Owner', 'Owner', ${account}, 'mailbox', true, 'verified', ${folderId(SENT)}::uuid
      )
      RETURNING id
    `;
    await sql`
      INSERT INTO mail.sender_identity_bindings (sender_identity_id, binding_id, provider_principal, verified_at, saves_sent_automatically)
      VALUES (${identity!.id}::uuid, ${bindingId}::uuid, ${account}, now(), false)
    `;
    const connected = {
      account,
      mailboxId: mailbox.data.id,
      identityId: identity!.id,
      bindingId,
      remoteResourceId: remoteResource!.id,
      folderId,
    };
    // The first sync of the empty INBOX records its cursor, so later messages arrive as new mail.
    // It imports nothing and queues no body downloads, so nothing else holds the new mailbox's
    // provider lease and the batches run directly.
    for (let batch = 0; batch < 20; batch += 1) {
      if (!(await syncFolderBatch(folderId(INBOX), async () => undefined)).hasMore) break;
    }
    return connected;
  };

  /**
   * Delivers messages and imports their envelopes with INBOX's sync job, which waits for the
   * provider lease like its worker does, for example while the mailbox's bodies download.
   */
  const deliverAndSync = async (mailbox: Mailbox, count: number, label: string): Promise<string[]> => {
    const messageIds = deliver(mailbox, count, label);
    await runFolderSyncJob(mailbox.folderId(INBOX));
    return messageIds;
  };

  const imported = async (mailbox: Mailbox, messageId: string): Promise<boolean> => {
    const [message] = await sql<{ id: string }[]>`
      SELECT id FROM mail.message_contents WHERE mailbox_id = ${mailbox.mailboxId}::uuid AND message_id = ${messageId}
    `;
    return Boolean(message);
  };

  /**
   * Queues one move per message, by default from INBOX to Archive, as a bulk move in the web UI
   * does. With `startTogether` the mailbox's job starts once every move is queued.
   */
  const queueMoves = async (
    mailbox: Mailbox,
    messageIds: string[],
    label: string,
    options: { from?: string; to?: string; startTogether?: boolean; enqueue?: boolean } = {},
  ): Promise<string[]> => {
    const messages = await sql<{ id: string }[]>`
      SELECT id FROM mail.message_contents
      WHERE mailbox_id = ${mailbox.mailboxId}::uuid AND message_id IN ${sql(messageIds)}
      ORDER BY internal_date DESC
    `;
    expect(messages).toHaveLength(messageIds.length);
    const commandIds: string[] = [];
    for (const [index, message] of messages.entries()) {
      const command = await createActorCommand({
        context,
        mailboxId: mailbox.mailboxId,
        enqueue: !options.startTogether && options.enqueue !== false,
        input: {
          kind: "move",
          messageId: message.id,
          sourceFolderId: mailbox.folderId(options.from ?? INBOX),
          destinationFolderId: mailbox.folderId(options.to ?? ARCHIVE),
          idempotencyKey: `${label}-${index}-${suffix}`,
        },
      });
      if (!command.ok) throw new Error(JSON.stringify(command.error));
      commandIds.push(command.data.id);
    }
    if (options.startTogether && options.enqueue !== false && commandIds[0]) await enqueueMailCommand(commandIds[0], "move");
    return commandIds;
  };

  const commandStates = async (commandIds: string[]): Promise<Record<string, number>> => {
    const rows = await sql<{ state: string; count: number }[]>`
      SELECT state, count(*)::int AS count FROM mail.commands WHERE id IN ${sql(commandIds)} GROUP BY state
    `;
    return Object.fromEntries(rows.map((row) => [row.state, row.count]));
  };

  const pending = async (commandIds: string[]): Promise<number> => {
    const states = await commandStates(commandIds);
    return (states.queued ?? 0) + (states.executing ?? 0) + (states.ambiguous ?? 0);
  };

  const confirmed = async (commandIds: string[]): Promise<number> => (await commandStates(commandIds)).confirmed ?? 0;

  let slowCommandTrigger = 0;
  /**
   * Lets every update of the mailbox's `mail.commands` rows that matches `when` take `seconds`
   * longer, like a slow database. Returns a function that removes it again.
   */
  const slowCommandUpdates = async (mailbox: Mailbox, seconds: number, when = "true"): Promise<() => Promise<void>> => {
    const name = `test_slow_commands_${suffix}_${++slowCommandTrigger}`;
    // One transaction each, so a failed step leaves neither the function nor the trigger behind.
    await sql.begin(async (tx) => {
      await tx.unsafe(`
        CREATE FUNCTION mail.${name}() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          PERFORM pg_sleep(${seconds});
          RETURN NEW;
        END;
        $$
      `);
      await tx.unsafe(`
        CREATE TRIGGER ${name} BEFORE UPDATE ON mail.commands
        FOR EACH ROW WHEN (OLD.mailbox_id = '${mailbox.mailboxId}'::uuid AND (${when}))
        EXECUTE FUNCTION mail.${name}()
      `);
    });
    return async () => {
      await sql.begin(async (tx) => {
        await tx.unsafe(`DROP TRIGGER ${name} ON mail.commands`);
        await tx.unsafe(`DROP FUNCTION mail.${name}()`);
      });
    };
  };

  /** Count matching statements, independently of the database's wall-clock latency. */
  const countStatements = async (mailbox: Mailbox, table: "commands" | "message_placements", condition: string) => {
    const name = `test_statement_${suffix}_${++slowCommandTrigger}`;
    const key = table === "commands" ? "id" : "remote_message_ref_id";
    const mailboxCondition =
      table === "commands"
        ? `new_row.mailbox_id = '${mailbox.mailboxId}'::uuid`
        : `EXISTS (SELECT 1 FROM mail.message_contents content WHERE content.id = new_row.message_id AND content.mailbox_id = '${mailbox.mailboxId}'::uuid)`;
    await sql.begin(async (tx) => {
      await tx.unsafe(`CREATE SEQUENCE mail.${name}`);
      await tx.unsafe(`CREATE FUNCTION mail.${name}() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF EXISTS (SELECT 1 FROM old_rows old_row JOIN new_rows new_row USING (${key})
            WHERE ${mailboxCondition} AND (${condition})) THEN
            PERFORM nextval('mail.${name}');
          END IF;
          RETURN NULL;
        END;
        $$`);
      await tx.unsafe(`CREATE TRIGGER ${name} AFTER UPDATE ON mail.${table}
        REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT
        EXECUTE FUNCTION mail.${name}()`);
    });
    return {
      count: async (): Promise<number> => {
        const [row] = await sql.unsafe<{ count: number }[]>(
          `SELECT CASE WHEN is_called THEN last_value ELSE 0 END::int AS count FROM mail.${name}`,
        );
        return row!.count;
      },
      remove: async () => {
        await sql.begin(async (tx) => {
          await tx.unsafe(`DROP TRIGGER ${name} ON mail.${table}`);
          await tx.unsafe(`DROP FUNCTION mail.${name}()`);
          await tx.unsafe(`DROP SEQUENCE mail.${name}`);
        });
      },
    };
  };

  /** Drive one real command-job turn without involving the broker's retry scheduling. */
  const commandTurn = async (mailbox: Mailbox): Promise<void> => {
    await runMailboxCommandsJob({ input: { mailboxId: mailbox.mailboxId }, heartbeat: async () => undefined, resubmit: () => undefined });
  };

  /** Register an Inbox waiter while another operation holds the real provider lease. */
  const waitForInboxLease = async (mailbox: Mailbox): Promise<void> => {
    let code: unknown;
    try {
      await syncFolderBatch(mailbox.folderId(INBOX), async () => undefined);
    } catch (error) {
      code = error instanceof Error && "code" in error ? error.code : undefined;
    }
    expect(code).toBe("SYNC_BUSY");
  };

  /** Record ordering at the lease boundary, including requests that find it busy. */
  const traceLease = (mailbox: Mailbox) => {
    const events: Array<{ kind: "busy" | "acquired"; waiter: string; priority: ProviderLeasePriority }> = [];
    const acquire = providerLeases.acquireProviderLease;
    const spy = spyOn(providerLeases, "acquireProviderLease").mockImplementation(async (params) => {
      const turn = await acquire(params);
      if (params.resource === mailbox.remoteResourceId) events.push({ kind: turn.lock ? "acquired" : "busy", ...params });
      return turn;
    });
    return { events, restore: () => spy.mockRestore() };
  };

  /** Hold a real provider turn until its competitor has joined the lease line. */
  const pauseArchive = (mailbox: Mailbox) => {
    const resume = Promise.withResolvers<void>();
    const pause = { reached: false, release: resume.resolve };
    afterStatus = async (account, path) => {
      if (account !== mailbox.account || path !== ARCHIVE) return;
      afterStatus = null;
      pause.reached = true;
      await resume.promise;
    };
    return pause;
  };

  beforeAll(async () => {
    const uid = `mail-lease-fairness-${suffix}`;
    const [user] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name, admin)
      VALUES (${uid}, 'local', 'user', ${uid}, false)
      RETURNING id
    `;
    if (!user) throw new Error("Failed to create the lease fairness test user");
    userId = user.id;
    context = {
      actor: {
        kind: "user",
        user: {
          id: user.id,
          uid,
          provider: "local",
          profile: "user",
          displayName: uid,
          givenName: "Mail",
          sn: "Test",
          mail: `${uid}@example.test`,
          roles: ["user"],
          memberofGroupIds: [],
          memberofGroups: [],
        } as never,
      },
      accessSubject: { type: "user", userId: user.id },
      requestId: `mail-lease-fairness-${suffix}`,
    };

    spies.push(
      spyOn(imapSmtpConnector, "getFolderStatus").mockImplementation(async (config, path) => {
        if (unreachable.has(config.username)) {
          unreachableAttempts.push(config.username);
          unreachableWaiting += 1;
          mostUnreachableWaiting = Math.max(mostUnreachableWaiting, unreachableWaiting);
          try {
            await Bun.sleep(UNREACHABLE_TIMEOUT_MS);
          } finally {
            unreachableWaiting -= 1;
          }
          throw connectTimeout();
        }
        await Bun.sleep(ROUND_TRIP_MS);
        if (failingStatus.has(config.username)) throw new Error("Connection timed out");
        const folder = folderOf(config.username, path);
        const status = {
          uidValidity: folder.uidValidity,
          uidNext: folder.nextUid,
          highestModseq: highestModseq(config.username, folder),
          messages: folder.entries.size,
        };
        const hook = afterStatus;
        if (hook) await hook(config.username, path);
        return status;
      }),
      // The fixture's folders hold no provider drafts.
      spyOn(imapSmtpConnector, "countDraftMessages").mockImplementation(async () => {
        await Bun.sleep(ROUND_TRIP_MS);
        return 0;
      }),
      spyOn(imapSmtpConnector, "fetchEnvelopeBatch").mockImplementation(async (config, request) => {
        // Archive holds a large backlog of old mail, and each batch of it takes a while.
        await Bun.sleep(request.folderPath === ARCHIVE ? 20 * ROUND_TRIP_MS : ROUND_TRIP_MS);
        const folder = folderOf(config.username, request.folderPath);
        const low = request.lowUid ?? 1;
        const uids = [...folder.entries.keys()]
          .filter((uid) => (request.uids ? request.uids.includes(uid) : uid >= low && uid <= request.highUid))
          .sort((left, right) => right - left);
        const selected = uids.slice(0, request.limit);
        const remaining = uids.slice(request.limit);
        return {
          messages: selected.map((uid) => envelopeOf(config.username, request.folderPath, request.folderStableKey, uid)),
          nextHighUid: remaining.length > 0 ? remaining[0]! : null,
        };
      }),
      spyOn(imapSmtpConnector, "fetchFlagChanges").mockImplementation(async (config) => {
        await Bun.sleep(ROUND_TRIP_MS);
        flagWindows.push(accounts.get(config.username)?.label ?? config.username);
        return [];
      }),
      spyOn(imapSmtpConnector, "fetchUidWindow").mockImplementation(async (config, path, _uidValidity, low, high) => {
        await Bun.sleep(ROUND_TRIP_MS);
        return [...folderOf(config.username, path).entries.keys()]
          .filter((uid) => uid >= low && uid <= high)
          .sort((left, right) => left - right)
          .map((uid) => ({ uid, modseq: null, flags: [], labels: [] }));
      }),
      spyOn(imapSmtpConnector, "getMessageState").mockImplementation(async (config, target) => {
        await Bun.sleep(ROUND_TRIP_MS);
        const message = folderOf(config.username, target.folderPath).entries.get(target.uid);
        return { exists: Boolean(message), flags: [], keywords: [], messageId: message?.messageId ?? null, modseq: null };
      }),
      spyOn(imapSmtpConnector, "findMessageById").mockImplementation(async (config, path, messageId) => {
        await Bun.sleep(ROUND_TRIP_MS);
        return [...folderOf(config.username, path).entries.entries()]
          .filter(([, message]) => message.messageId.toLowerCase() === messageId.trim().toLowerCase())
          .map(([uid]) => uid);
      }),
      spyOn(imapSmtpConnector, "getMessageStates").mockImplementation(async (config, messages) => {
        await Bun.sleep(ROUND_TRIP_MS);
        const folder = folderOf(config.username, messages.folderPath);
        const states = new Map<number, RemoteMessageState>();
        for (const uid of messages.uids) {
          const message = folder.entries.get(uid);
          if (message) states.set(uid, { exists: true, flags: [], keywords: [], messageId: message.messageId, modseq: null });
        }
        return states;
      }),
      spyOn(imapSmtpConnector, "moveMessages").mockImplementation(async (config, messages, destinationPath) => {
        const account = accounts.get(config.username)!;
        // Like a server that moves message after message.
        await Bun.sleep(ROUND_TRIP_MS + messages.uids.length * MOVE_MS_PER_MESSAGE);
        moveSets.push({ label: account.label, to: destinationPath, uids: messages.uids.length, at: performance.now() });
        const source = folderOf(config.username, messages.folderPath);
        const destinationUids = new Map<number, number>();
        let connectionDrops = false;
        for (const uid of messages.uids) {
          const message = source.entries.get(uid);
          if (message && droppedMoves.has(message.messageId)) connectionDrops = true;
          // Another client deletes this message just before the server takes the move.
          const vanishes = message && (vanishingMoves.has(message.messageId) || vanishingMoves.has(message.subject));
          if (message && vanishes) source.entries.delete(uid);
          if (!message || refusedMoves.has(message.messageId) || vanishes) continue;
          source.entries.delete(uid);
          source.modseq += 1;
          destinationUids.set(uid, store(config.username, destinationPath, message));
        }
        if (connectionDrops) throw new Error("Connection closed");
        const completed = messages.uids.every((uid) => !source.entries.has(uid));
        // Without UIDPLUS the server reports no COPYUID, and imapflow drops it when the server refuses the move.
        if (!account.uidplus || !completed) return { completed, destinationUidValidity: null, destinationUids: new Map() };
        return { completed, destinationUidValidity: folderOf(config.username, destinationPath).uidValidity, destinationUids };
      }),
      // This server leaves every text to the hydration job, whose batches these tests watch.
      spyOn(imapSmtpConnector, "fetchSmallSources").mockResolvedValue(undefined),
      spyOn(imapSmtpConnector, "downloadSourceBatch").mockImplementation(async (config, path, requests, consume) => {
        const label = accounts.get(config.username)?.label ?? config.username;
        downloads.push(label);
        let count = 0;
        // A batch of bodies takes a while, like a large download.
        await Bun.sleep(20 * ROUND_TRIP_MS);
        for (const request of requests) {
          const message = folderOf(config.username, path).entries.get(request.uid);
          if (!message) continue;
          const source = sourceOf(message);
          if (bodyDownloadMs > 0) await Bun.sleep(bodyDownloadMs);
          count += 1;
          if ((await consume({ ...request, expectedSize: Buffer.byteLength(source), stream: Readable.from([source]) })) === "stop") break;
        }
        consumedPerBatch.push({ label, count });
      }),
      spyOn(imapSmtpConnector, "sendSource").mockImplementation(async (config, request) => {
        await Bun.sleep(ROUND_TRIP_MS);
        sends.push(accounts.get(config.username)?.label ?? config.username);
        return { accepted: request.recipients, rejected: [], response: "250 2.0.0 OK", messageId: request.messageId };
      }),
      spyOn(imapSmtpConnector, "appendSource").mockImplementation(async (config, path, source) => {
        await Bun.sleep(ROUND_TRIP_MS);
        const chunks: Buffer[] = [];
        for await (const chunk of source) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
        const messageId = /^Message-ID:\s*(.+)$/im.exec(Buffer.concat(chunks).toString("utf8"))?.[1]?.trim() ?? "";
        const uid = store(config.username, path, { messageId, subject: "Sent", internalDate: new Date() });
        return { uidValidity: folderOf(config.username, path).uidValidity, uid };
      }),
    );
    await startCommandWorkers();
  });

  afterAll(async () => {
    await stopCommandWorkers();
    if (hydrationStarted) await stopHydrationRuntime();
    for (const spy of spies) spy.mockRestore();
    for (const mailboxId of mailboxIds) {
      const access = await sql<{ access_id: string }[]>`SELECT access_id FROM mail.mailbox_access WHERE mailbox_id = ${mailboxId}::uuid`;
      await sql`DELETE FROM mail.mailboxes WHERE id = ${mailboxId}::uuid`;
      for (const { access_id } of access) await sql`DELETE FROM auth.access WHERE id = ${access_id}::uuid`;
    }
    if (userId) await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
  }, 30_000);

  test("coalesced IMAP push submission uses its known resource without SQL", async () => {
    const mailbox = await connect("push-no-sql");
    const plan: ImapPushBindingPlan = {
      bindingId: mailbox.bindingId,
      remoteResourceId: mailbox.remoteResourceId,
      folderId: mailbox.folderId(INBOX),
      folderPath: INBOX,
      // The hint only needs identity/fencing; no connection is opened in this guard.
      mailboxId: mailbox.mailboxId,
      connectionId: crypto.randomUUID(),
      secretRevision: 1,
      imapHost: "mail.example.invalid",
      uidValidity: "1",
      highestModseq: null,
      capabilities: { idle: true, condstore: true, qresync: false, notify: false },
    };
    // Run first so the hydration worker has no queued jobs from earlier cases.
    // Drain command workers too before the meter rebinds the process SQL pool.
    await stopCommandWorkers();
    const publish = hydrationWork.publishPendingHydrationWork;
    const background = spyOn(hydrationWork, "publishPendingHydrationWork").mockImplementation((submit, mailboxId, stopped) =>
      mailboxId === undefined ? Promise.resolve() : publish(submit, mailboxId, stopped),
    );
    try {
      await ensureHydrationRuntime();
      expect(
        background.mock.calls.some(([, mailboxId]) => mailboxId === undefined),
        "the background publisher was gated",
      ).toBeTrue();
      const meter = await meterSql();
      try {
        const hints = Array.from({ length: 10 }, () => ({
          type: "folder_changed" as const,
          cause: "exists" as const,
          folderPath: INBOX,
          uid: null,
          modseq: null,
        }));
        const statements = await meter.during(async () => {
          await applyImapPushHints({
            expected: plan,
            hints,
            announced: true,
            assertLeaseActive: async () => undefined,
            loadPlan: async () => plan,
            enqueueFolder: async (folderId, options) => {
              await enqueueFolderSync(folderId, { ...options, trigger: "push" });
            },
            enqueueReconciliation: async () => {
              throw new Error("ordinary arrivals need no reconciliation");
            },
            enqueueRediscovery: async () => {
              throw new Error("ordinary arrivals need no discovery");
            },
            loadReconnectBudget: async () => {
              throw new Error("ordinary arrivals need no budget read");
            },
          });
        });
        expect(statements, "one coalesced push submit must not look up the known IMAP resource").toEqual([]);
        expect(await redis.get(`mail:sync-requested:${plan.folderId}`), "the guard really submitted").toBe("1");
      } finally {
        await meter.close();
      }
    } finally {
      try {
        await stopHydrationRuntime();
      } finally {
        hydrationStarted = false;
        background.mockRestore();
        await startCommandWorkers();
      }
    }
  });

  test("a command gets a turn within two sync batches on a continuously syncing mailbox with many folders", async () => {
    const mailbox = await connect("many-folders", { extraFolders: 60 });
    const messages = await deliverAndSync(mailbox, 151, "many-folders");
    const paths = [...accounts.get(mailbox.account)!.folders.keys()];
    // Start with incremental cursors in every folder, like a mailbox already in use.
    for (const path of paths) {
      if (path !== INBOX) await syncFolderBatch(mailbox.folderId(path), async () => undefined);
    }
    const starts: number[] = [];
    const completions: number[] = [];
    const requested = new Set<string>();
    let commandAskedAt: number | undefined;
    let holder = "";
    const acquire = providerLeases.acquireProviderLease;
    const leaseRequests = spyOn(providerLeases, "acquireProviderLease").mockImplementation(async (params) => {
      if (params.resource === mailbox.remoteResourceId) {
        requested.add(params.waiter);
        if (params.priority === "command") commandAskedAt ??= performance.now();
      }
      const turn = await acquire(params);
      if (params.resource === mailbox.remoteResourceId && turn.lock) holder = params.waiter;
      return turn;
    });
    afterStatus = async (account) => {
      // Moves also read STATUS for their destination baseline; only sync holders start a batch.
      if (account !== mailbox.account || !holder.startsWith("sync-folder:")) return;
      starts.push(performance.now());
      // A short remote batch, with enough round trips for the other folders to line up.
      await Bun.sleep(4 * ROUND_TRIP_MS);
    };
    let stopped = false;
    const loops = paths.map(async (path) => {
      while (!stopped) {
        try {
          await syncFolderBatch(mailbox.folderId(path), async () => undefined);
          completions.push(performance.now());
        } catch (error) {
          if (!(error instanceof Error) || !("code" in error) || error.code !== "SYNC_BUSY") throw error;
          await Bun.sleep(providerBusyRetryAfterMs(error));
        }
      }
    });
    const settledLoops = Promise.allSettled(loops);
    let first: string[] = [];
    let backlog: string[] = [];
    try {
      await waitFor(async () => requested.size === paths.length && starts.length >= 2, "all folders to compete for the lease");
      first = await queueMoves(mailbox, [messages[0]!], "many-folders-first");
      // One running batch + one further batch + the line's retry (at most 4.5 s), with host slack.
      await waitFor(async () => (await confirmed(first)) === 1, "the command turn under continuous folder syncs", 8_000);
      expect(commandAskedAt).toBeDefined();
      const firstMove = moveSets.find((entry) => entry.label === "many-folders")!;
      expect(firstMove.at - commandAskedAt!).toBeLessThan(8_000);
      expect(starts.filter((at) => at >= commandAskedAt! && at <= firstMove.at).length).toBeLessThanOrEqual(2);

      backlog = await queueMoves(mailbox, messages.slice(1), "many-folders-backlog", { startTogether: true });
      const beforeBacklog = starts.at(-1)!;
      await waitFor(async () => (await confirmed(backlog)) > 0, "the move backlog to start");
      const backlogStartedAt = moveSets.find((entry) => entry.label === "many-folders" && entry.at > firstMove.at)!.at;
      await waitFor(
        async () => completions.some((at) => at > backlogStartedAt) && (await pending(backlog)) > 0,
        "a sync batch to complete while commands remain queued",
      );
      await waitFor(async () => (await confirmed(backlog)) === 150, "the backlog to drain while syncs continue");
      const sets = moveSets.filter((entry) => entry.label === "many-folders" && entry.at > firstMove.at);
      expect(sets.length).toBeGreaterThanOrEqual(3);
      await waitFor(async () => starts.at(-1)! > sets.at(-1)!.at, "the sync after the last move set");
      const syncs = starts.filter((at) => at >= beforeBacklog);
      for (let index = 1; index < syncs.length; index += 1) {
        expect(sets.filter((entry) => entry.at > syncs[index - 1]! && entry.at < syncs[index]!).length).toBeLessThanOrEqual(1);
      }
    } finally {
      stopped = true;
      const ended = await settledLoops;
      afterStatus = null;
      leaseRequests.mockRestore();
      // A failed reproduction must not leave commands competing with later tests.
      const queued = [...first, ...backlog];
      if (queued.length) await waitFor(async () => (await pending(queued)) === 0, "the test's remaining commands to finish");
      for (const result of ended) if (result.status === "rejected") throw result.reason;
    }
  }, 120_000);

  /** All waiters retry at the line's delay; old command places model an existing backlog. */
  const checkTurnBound = async (waitingPriority: "sync" | "command", competing: string[]): Promise<void> => {
    const resource = crypto.randomUUID();
    const priority = waitingPriority === "command" ? "sync" : "command";
    const take = (waiter: string, kind: ProviderLeasePriority) =>
      acquireProviderLease({ resource, waiter, priority: kind, ttlMs: MAIL_PROVIDER_OPERATION_LEASE_MS });
    const holder = await take("holder", priority);
    if (!holder.lock) throw new Error("Initial holder did not acquire the lease");
    let stopped = false;
    let acquired = false;
    const turns: string[] = [];
    const running: Promise<void>[] = [];
    try {
      const initial: ProviderLeaseTurn[] = [];
      for (const waiter of competing) initial.push(await take(waiter, priority));
      if (priority === "command") {
        // Earlier commands retain places older than the sync/command head-start difference.
        const places = `mail:provider-lease-line:{${resource}}:places`;
        for (const waiter of competing) await redis.send("ZINCRBY", [places, "-45000", waiter]);
      }
      let waiting = await take("later", waitingPriority);
      expect(waiting.lock).toBeNull();
      running.push(
        ...competing.map(async (waiter, index) => {
          let turn = initial[index]!;
          while (!stopped) {
            if (turn.lock) {
              try {
                turns.push(waiter);
                await Bun.sleep(50);
              } finally {
                await releaseProviderLease(turn.lock);
              }
            } else await Bun.sleep(turn.retryAfterMs);
            if (!stopped) {
              turn = await take(waiter, priority);
              if (stopped && turn.lock) await releaseProviderLease(turn.lock);
            }
          }
        }),
      );
      running.push(
        (async () => {
          while (!stopped && !waiting.lock) {
            await Bun.sleep(waiting.retryAfterMs);
            if (!stopped) waiting = await take("later", waitingPriority);
          }
          if (waiting.lock) {
            acquired = true;
            await releaseProviderLease(waiting.lock);
          }
        })(),
      );
      await Bun.sleep(50);
      await releaseProviderLease(holder.lock);
      await waitFor(async () => acquired || turns.length > 1, "the later waiter or two competing turns", 10_000);
      expect(turns.length).toBeLessThanOrEqual(1);
      expect(acquired).toBe(true);
    } finally {
      stopped = true;
      await releaseProviderLease(holder.lock);
      await Promise.all(running);
    }
  };

  test("a command behind forty sync waiters waits for at most one further sync turn", async () => {
    await checkTurnBound(
      "command",
      Array.from({ length: 40 }, (_, index) => `sync-folder:${index}`),
    );
  }, 20_000);

  test("a folder sync behind old command and outbox places waits for at most one command turn", async () => {
    await checkTurnBound("sync", ["commands:mailbox", ...Array.from({ length: 5 }, (_, index) => `outbox:${index}`)]);
  }, 20_000);

  test("a seeded mixed lease line always has exactly one present waiter first", async () => {
    const resource = crypto.randomUUID();
    const prefix = `mail:provider-lease-line:{${resource}}`;
    const waiters = new Map<string, ProviderLeasePriority>();
    let seed = 1268;
    const next = (size: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % size;
    };
    const take = (waiter: string, priority: ProviderLeasePriority) =>
      acquireProviderLease({ resource, waiter, priority, ttlMs: MAIL_PROVIDER_OPERATION_LEASE_MS, keepPlace: true });
    try {
      for (let step = 0; step < 100; step += 1) {
        const waiter = `waiter:${next(9)}`;
        const action = next(4);
        if (action === 0 && waiters.size > 1 && waiters.has(waiter)) {
          // Expired jobs leave their places through the line's normal gone cleanup.
          await redis.send("ZADD", [`${prefix}:present`, String(Date.now() - 2 * MAIL_PROVIDER_OPERATION_LEASE_MS), waiter]);
          waiters.delete(waiter);
        } else {
          const priority = (["sync", "command", "background"] as const)[next(3)]!;
          waiters.set(waiter, priority);
        }
        // Register joins and priority changes while the lease is occupied, without recording a turn.
        const held = await mailProviderOperationMutex().acquire({ resource, ttlMs: MAIL_PROVIDER_OPERATION_LEASE_MS });
        if (!held) throw new Error("The mixed sequence leaked a lease");
        try {
          for (const [name, priority] of waiters) expect((await take(name, priority)).lock).toBeNull();
        } finally {
          await releaseProviderLease(held);
        }
        const turn: unknown = await redis.send("HMGET", [`${prefix}:turn`, "waiter", "priority"]);
        if (!Array.isArray(turn)) throw new Error("Invalid turn snapshot");
        const restoreTurn = async () => {
          await redis.send("DEL", [`${prefix}:turn`]);
          if (turn[0]) await redis.send("HSET", [`${prefix}:turn`, "waiter", String(turn[0]), "priority", String(turn[1])]);
        };
        const winners: string[] = [];
        for (const [name, priority] of waiters) {
          // Each candidate sees the same free-lease order. A successful probe must not change the
          // next candidate's last turn or remove its own place (keepPlace also exercises barriers).
          await restoreTurn();
          const candidate = await take(name, priority);
          if (candidate.lock) {
            winners.push(name);
            await releaseProviderLease(candidate.lock);
          }
        }
        expect(winners).toHaveLength(1);
        await restoreTurn();
        const winner = winners[0]!;
        const actual = await take(winner, waiters.get(winner)!);
        expect(actual.lock).not.toBeNull();
        if (actual.lock) await releaseProviderLease(actual.lock);
      }
    } finally {
      await redis.send(
        "DEL",
        ["places", "present", "priorities", "turn"].map((key) => `${prefix}:${key}`),
      );
    }
  }, 20_000);

  test("new mail arrives within one folder sync while a few hundred moves drain, and other mailboxes keep working", async () => {
    // An older account on a server with CONDSTORE: every move raises INBOX's HIGHESTMODSEQ, so each
    // sync also checks flags across five UID windows.
    const busy = await connect("busy", { condstore: true, firstInboxUid: 20_001 });
    const other = await connect("other");
    const backlog = await deliverAndSync(busy, 300, "backlog");
    const [otherMessage] = await deliverAndSync(other, 1, "other");
    const draft = await createDraft({
      context,
      mailboxId: other.mailboxId,
      input: {
        quoteSource: null,
        senderIdentityId: other.identityId,
        to: [{ name: "Customer", address: "customer@example.test" }],
        cc: [],
        bcc: [],
        subject: "Meeting on Monday",
        body: "See you on Monday.",
        format: "plain",
        intent: "new",
      },
    });
    if (!draft.ok) throw new Error(JSON.stringify(draft.error));

    const moves = await queueMoves(busy, backlog, "bulk-move", { startTogether: true });
    await waitFor(async () => (await confirmed(moves)) >= 3, "the bulk move to start");

    // Another mailbox's move and send run while the backlog drains.
    const startedAt = performance.now();
    const [otherMove] = await queueMoves(other, [otherMessage!], "other-move");
    const [current] = await sql<{ revision: number }[]>`SELECT revision::int FROM mail.drafts WHERE id = ${draft.data.id}::uuid`;
    const send = await createActorCommand({
      context,
      mailboxId: other.mailboxId,
      input: {
        kind: "send",
        draftId: draft.data.id,
        expectedDraftRevision: current!.revision,
        expectedContentHash: await reviewedDraftContentHash(context, other.mailboxId, draft.data.id, current!.revision),
        senderIdentityId: other.identityId,
        undoSeconds: 0,
        idempotencyKey: `other-send-${suffix}`,
      },
    });
    if (!send.ok) throw new Error(`${send.error.code}: ${send.error.message}`);
    await waitFor(
      async () => (await confirmed([otherMove!])) === 1 && sends.includes("other"),
      "the other mailbox's move and send",
      10_000,
    );
    expect(performance.now() - startedAt).toBeLessThan(5_000);

    // New mail for the busy mailbox comes in with each folder sync, not after the backlog. Several
    // rounds, because a sync that only gets in when it happens to try between two turns can be lucky once.
    for (let round = 0; round < 3; round += 1) {
      const [newMail] = deliver(busy, 1, `new-mail-${round}`);
      const windowsBefore = flagWindows.filter((label) => label === "busy").length;
      const turns: string[] = [];
      const roundStartedAt = performance.now();
      const syncMs = await runFolderSyncJob(busy.folderId(INBOX), { turns });
      expect(await imported(busy, newMail!)).toBe(true);
      expect(flagWindows.filter((label) => label === "busy").length - windowsBefore).toBeGreaterThanOrEqual(5);
      // The turns show whether the sync waited for its own retries, for move sets taken while it was
      // in line, or for something else holding the lease, so a CI failure shows which path happened (#913).
      if (syncMs >= 5_000) {
        const uidMoves = moveSets
          .filter((entry) => entry.label === "busy" && entry.at >= roundStartedAt)
          .map((entry) => `${Math.round(entry.at - roundStartedAt)} ms ${entry.uids} UIDs`);
        console.error(`Round ${round}: sync took ${Math.round(syncMs)} ms; turns: ${turns.join(", ")}; UID MOVEs: ${uidMoves.join(", ")}`);
      }
      expect(syncMs).toBeLessThan(5_000);
      // The first sync waited for at most the set of moves in progress, not for the backlog.
      if (round === 0) expect(await pending(moves)).toBeGreaterThan(0);
    }

    // The backlog keeps draining after the syncs took their turns.
    await waitFor(async () => (await pending(moves)) === 0, "the bulk move to finish");
    expect(await confirmed(moves)).toBe(300);
  }, 120_000);

  /** The message's commands by Message-ID, with their outcome. */
  const outcomes = async (commandIds: string[]): Promise<Map<string, { state: string; code: string | null }>> => {
    const rows = await sql<{ message_id: string; state: string; code: string | null }[]>`
      SELECT content.message_id, command.state, command.last_error_code AS code
      FROM mail.commands command
      JOIN mail.remote_message_refs ref ON ref.id = (command.target->>'remoteMessageRefId')::uuid
      JOIN mail.message_contents content ON content.id = ref.message_id
      WHERE command.id IN ${sql(commandIds)}
    `;
    return new Map(rows.map((row) => [row.message_id, { state: row.state, code: row.code }]));
  };

  /** How many of the messages have a current placement in the folder. */
  const placedIn = async (mailbox: Mailbox, path: string, messageIds: string[]): Promise<number> => {
    const [row] = await sql<{ count: number }[]>`
      SELECT count(*)::int AS count
      FROM mail.message_placements placement
      JOIN mail.message_contents content ON content.id = placement.message_id
      WHERE placement.folder_id = ${mailbox.folderId(path)}::uuid
        AND placement.deleted_at IS NULL
        AND content.message_id IN ${sql(messageIds)}
    `;
    return row?.count ?? 0;
  };

  test("300 moves drain in a handful of set moves with one command each, and moving them back works", async () => {
    const mailbox = await connect("sets");
    const messageIds = await deliverAndSync(mailbox, 300, "set");
    const sets = () => moveSets.filter((entry) => entry.label === "sets").map((entry) => entry.uids);

    const moves = await queueMoves(mailbox, messageIds, "set-move", { startTogether: true });
    await waitFor(async () => (await confirmed(moves)) === 300, "the moves to Archive");
    expect(sets().every((count) => count <= 50)).toBe(true);
    expect(sets().reduce((sum, count) => sum + count, 0)).toBe(300);
    expect(sets().length).toBeLessThan(60);
    // Every message keeps its own command and its own execution activity.
    const [activity] = await sql<{ commands: number; events: number }[]>`
      SELECT count(DISTINCT command_id)::int AS commands, count(*)::int AS events
      FROM mail.activity_events
      WHERE command_id IN ${sql(moves)} AND action = 'command.execute'
    `;
    expect(activity).toEqual({ commands: 300, events: 300 });
    // COPYUID tells each message's new UID, so Archive shows them without waiting for its folder sync.
    expect(await placedIn(mailbox, ARCHIVE, messageIds)).toBe(300);
    expect(await placedIn(mailbox, INBOX, messageIds)).toBe(0);

    // Moving messages back, as an undo does, finds each one at its new place.
    const undone = messageIds.slice(0, 100);
    const back = await queueMoves(mailbox, undone, "set-back", { from: ARCHIVE, to: INBOX, startTogether: true });
    await waitFor(async () => (await confirmed(back)) === 100, "the moves back to INBOX");
    expect(await placedIn(mailbox, INBOX, undone)).toBe(100);
    expect(await placedIn(mailbox, ARCHIVE, messageIds)).toBe(200);
    expect(folderOf(mailbox.account, INBOX).entries.size).toBe(100);
  }, 120_000);

  test("a folder sync waits for at most one move set's two seconds while every move's database work is slow", async () => {
    const mailbox = await connect("slow-moves", { condstore: false });
    const messageIds = await deliverAndSync(mailbox, 150, "slow-moves");
    // Each move's own statements take 50 ms longer: its claim, its effect marker, and its outcome.
    // The set's shared statements, such as the heartbeat of all its commands, stay one statement each,
    // as on a slow database, instead of paying the delay once per row. Without a time budget, a set of
    // 50 moves would hold the lease about 50 × 150 ms ≈ 8 s.
    const removeSlowUpdates = await slowCommandUpdates(
      mailbox,
      0.05,
      "OLD.state IS DISTINCT FROM NEW.state OR OLD.provider_effect_attempt IS DISTINCT FROM NEW.provider_effect_attempt",
    );
    let moves: string[] = [];
    try {
      moves = await queueMoves(mailbox, messageIds, "slow-moves", { startTogether: true });
      // The head is claimed before the lease; a second executing move proves the set holds it.
      await waitFor(async () => ((await commandStates(moves)).executing ?? 0) >= 2, "the slow move set to start");
      const [newMail] = deliver(mailbox, 1, "slow-moves-new");
      const turns: string[] = [];
      const timing: { firstLeaseTurnMs?: number } = {};
      const startedAt = performance.now();
      await runFolderSyncJob(mailbox.folderId(INBOX), { turns, timing });
      const leaseWaitMs = timing.firstLeaseTurnMs ?? Number.POSITIVE_INFINITY;
      // The sync gets the lease after the set in progress, not after a further set. Count the sets
      // instead of milliseconds: on a loaded host one set's slow statements alone can take over 5 s (#1492).
      const setsBeforeTurn = moveSets.filter((entry) => entry.label === "slow-moves" && entry.at < startedAt + leaseWaitMs);
      if (setsBeforeTurn.length > 1) {
        const uidMoves = setsBeforeTurn.map((entry) => `${Math.round(entry.at - startedAt)} ms ${entry.uids} UIDs`);
        console.error(`Sync waited ${Math.round(leaseWaitMs)} ms; turns: ${turns.join(", ")}; UID MOVEs: ${uidMoves.join(", ")}`);
      }
      expect(setsBeforeTurn.length).toBeLessThanOrEqual(1);
      expect(await imported(mailbox, newMail!)).toBe(true);
    } finally {
      await removeSlowUpdates();
    }
    await waitFor(async () => (await pending(moves)) === 0, "all slow moves to finish", 90_000);
    expect(await confirmed(moves)).toBe(150);
    const activity = await sql<{ command_id: string; events: number }[]>`
      SELECT command_id, count(*)::int AS events FROM mail.activity_events
      WHERE command_id IN ${sql(moves)} AND action = 'command.execute'
      GROUP BY command_id ORDER BY command_id
    `;
    expect(activity).toEqual(moves.toSorted().map((command_id) => ({ command_id, events: 1 })));
    const sets = moveSets.filter((entry) => entry.label === "slow-moves").map((entry) => entry.uids);
    expect(sets.every((count) => count <= 50)).toBe(true);
    expect(sets.reduce((sum, count) => sum + count, 0)).toBe(150);
    expect(sets[0]).toBeLessThan(50);
    const queued = await sql<{ id: string }[]>`SELECT id FROM mail.commands WHERE id IN ${sql(moves)} ORDER BY queue_position`;
    const finished = await sql<
      { id: string }[]
    >`SELECT id FROM mail.commands WHERE id IN ${sql(moves)} ORDER BY finished_at, queue_position`;
    expect(finished).toEqual(queued);
    expect(await placedIn(mailbox, ARCHIVE, messageIds)).toBe(150);
    expect(await placedIn(mailbox, INBOX, messageIds)).toBe(0);
  }, 120_000);

  test("a move set marks and settles in three statements regardless of its member count", async () => {
    const mailbox = await connect("slow-statements");
    const messageIds = await deliverAndSync(mailbox, 150, "slow-statements");
    const commands = await countStatements(
      mailbox,
      "commands",
      "old_row.provider_effect_attempt IS DISTINCT FROM new_row.provider_effect_attempt OR (old_row.state = 'executing' AND new_row.state = 'confirmed')",
    );
    let placements: Awaited<ReturnType<typeof countStatements>> | undefined;
    // Freeze admission time so each full set contains 50 moves regardless of runner load.
    // The separate left-out case advances this clock to exercise the admission deadline.
    const clock = spyOn(performance, "now").mockReturnValue(0);
    let moves: string[] = [];
    try {
      placements = await countStatements(mailbox, "message_placements", "old_row.deleted_at IS NULL AND new_row.deleted_at IS NOT NULL");
      moves = await queueMoves(mailbox, messageIds, "slow-statements", { enqueue: false });
      await commandTurn(mailbox);
      await commandTurn(mailbox);
      await commandTurn(mailbox);
      // One marker and one confirmation statement, plus one source deletion, per set.
      // Per-message marking/settlement would charge 150 statements instead of three.
      expect(moveSets.filter((entry) => entry.label === "slow-statements").map((entry) => entry.uids)).toEqual([50, 50, 50]);
      expect(await commands.count()).toBe(6);
      expect(await placements.count()).toBe(3);
    } finally {
      clock.mockRestore();
      try {
        await commands.remove();
      } finally {
        await placements?.remove();
      }
    }
    expect(await confirmed(moves)).toBe(150);
    const activity = await sql<{ command_id: string; events: number }[]>`
      SELECT command_id, count(*)::int AS events FROM mail.activity_events
      WHERE command_id IN ${sql(moves)} AND action = 'command.execute'
      GROUP BY command_id ORDER BY command_id
    `;
    expect(activity).toEqual(moves.toSorted().map((command_id) => ({ command_id, events: 1 })));
    const sets = moveSets.filter((entry) => entry.label === "slow-statements").map((entry) => entry.uids);
    expect(sets.every((count) => count <= 50)).toBe(true);
    expect(sets.reduce((sum, count) => sum + count, 0)).toBe(150);
    const queued = await sql<{ id: string }[]>`SELECT id FROM mail.commands WHERE id IN ${sql(moves)} ORDER BY queue_position`;
    const finished = await sql<
      { id: string }[]
    >`SELECT id FROM mail.commands WHERE id IN ${sql(moves)} ORDER BY finished_at, queue_position`;
    expect(finished).toEqual(queued);
    expect(await placedIn(mailbox, ARCHIVE, messageIds)).toBe(150);
    expect(await placedIn(mailbox, INBOX, messageIds)).toBe(0);
  }, 120_000);

  test("a move set member whose access is revoked after admission fails before the provider while its siblings confirm", async () => {
    const mailbox = await connect("set-revoked");
    const messageIds = await deliverAndSync(mailbox, 3, "set-revoked");
    const [user] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name, admin)
      VALUES (${`set-revoked-${suffix}`}, 'local', 'user', 'Revoked set member', false) RETURNING id`;
    if (!user || context.actor.kind !== "user") throw new Error("Missing revoked member user");
    const memberContext: MailRequestContext = {
      ...context,
      actor: { ...context.actor, user: { ...context.actor.user, id: user.id } },
      accessSubject: { type: "user", userId: user.id },
    };
    const grant = await grantMailboxAccess({
      context,
      mailboxId: mailbox.mailboxId,
      principal: { type: "user", userId: user.id },
      permission: "write",
    });
    if (!grant.ok) throw new Error(grant.error.message);
    const [message] = await sql<{ id: string }[]>`SELECT id FROM mail.message_contents
      WHERE mailbox_id = ${mailbox.mailboxId}::uuid AND message_id = ${messageIds[0]!}`;
    const revoked = await createActorCommand({
      context: memberContext,
      mailboxId: mailbox.mailboxId,
      enqueue: false,
      input: {
        kind: "move",
        messageId: message!.id,
        sourceFolderId: mailbox.folderId(INBOX),
        destinationFolderId: mailbox.folderId(ARCHIVE),
        idempotencyKey: `set-revoked-${suffix}`,
      },
    });
    if (!revoked.ok) throw new Error(revoked.error.message);
    afterStatus = async (account, path) => {
      if (account !== mailbox.account || path !== ARCHIVE) return;
      afterStatus = null;
      await sql`UPDATE auth.users SET account_expires = now() - interval '1 minute' WHERE id = ${user.id}::uuid`;
    };
    try {
      const siblings = await queueMoves(mailbox, messageIds.slice(1), "set-revoked-siblings", { startTogether: true });
      await waitFor(async () => (await pending([revoked.data.id, ...siblings])) === 0, "the revoked set member and siblings");
      const [row] =
        await sql`SELECT state, last_error_code, provider_effect_started_at FROM mail.commands WHERE id = ${revoked.data.id}::uuid`;
      expect(row).toMatchObject({ state: "failed", last_error_code: "ACCESS_REVOKED", provider_effect_started_at: null });
      expect(await confirmed(siblings)).toBe(2);
      expect(moveSets.filter((entry) => entry.label === "set-revoked").map((entry) => entry.uids)).toEqual([2]);
      expect(await placedIn(mailbox, INBOX, [messageIds[0]!])).toBe(1);
      expect(await placedIn(mailbox, ARCHIVE, messageIds.slice(1))).toBe(2);
      expect([...folderOf(mailbox.account, INBOX).entries.values()].map((message) => message.messageId)).toEqual([messageIds[0]!]);
    } finally {
      afterStatus = null;
      await sql`DELETE FROM mail.mailbox_access WHERE access_id = ${grant.data.id}::uuid`;
      await sql`DELETE FROM auth.access WHERE id = ${grant.data.id}::uuid`;
      await sql`DELETE FROM auth.users WHERE id = ${user.id}::uuid`;
    }
  }, 60_000);

  test.each([true, false])(
    "a kept move set preserves one destination placement per message with COPYUID=%s",
    async (uidplus) => {
      const label = `set-kept-${uidplus}`;
      const mailbox = await connect(label, { uidplus });
      // IMAP UIDs are unsigned 32-bit values, so the set projection of COPYUID must also handle values above
      // INT_MAX. Without COPYUID, the Archive sync below walks its UID range, so it keeps low UIDs.
      if (uidplus) folderOf(mailbox.account, ARCHIVE).nextUid = 4_000_000_000;
      const messageIds = await deliverAndSync(mailbox, 3, label);
      const messages = await sql<{ id: string }[]>`SELECT id FROM mail.message_contents
      WHERE mailbox_id = ${mailbox.mailboxId}::uuid AND message_id IN ${sql(messageIds)}`;
      // The sync already linked each message to its conversation; keep those.
      const conversations = await sql<{ conversation_id: string }[]>`SELECT DISTINCT conversation_id FROM mail.conversation_messages
      WHERE message_id IN ${sql(messages.map((message) => message.id))}`;
      expect(conversations.length).toBeGreaterThan(0);
      for (const { conversation_id } of conversations) {
        expect((await keepConversation({ context, mailboxId: mailbox.mailboxId, conversationId: conversation_id })).ok).toBe(true);
      }
      const moves = await queueMoves(mailbox, messageIds, label, { startTogether: true });
      await waitFor(async () => (await pending(moves)) === 0, "the kept set to finish");
      expect(await confirmed(moves)).toBe(3);
      expect(moveSets.filter((entry) => entry.label === label).map((entry) => entry.uids)).toEqual([3]);
      const placements = () => sql<{ message_id: string; folder_id: string; stale: boolean }[]>`
      SELECT placement.message_id, placement.folder_id, ref.stale_at IS NOT NULL AS stale
      FROM mail.message_placements placement JOIN mail.remote_message_refs ref ON ref.id = placement.remote_message_ref_id
      WHERE placement.message_id IN ${sql(messages.map((message) => message.id))} AND placement.deleted_at IS NULL
      ORDER BY placement.message_id`;
      // As for a lone kept move: COPYUID projects the new ref; otherwise the stale kept copy shows in Archive.
      expect(await placements()).toEqual(
        messages
          .map((message) => ({ message_id: message.id, folder_id: mailbox.folderId(ARCHIVE), stale: !uidplus }))
          .toSorted((a, b) => a.message_id.localeCompare(b.message_id)),
      );
      if (!uidplus) {
        await runFolderSyncJob(mailbox.folderId(ARCHIVE));
        expect(await placements()).toEqual(
          messages
            .map((message) => ({ message_id: message.id, folder_id: mailbox.folderId(ARCHIVE), stale: false }))
            .toSorted((a, b) => a.message_id.localeCompare(b.message_id)),
        );
      }
      expect(await placedIn(mailbox, INBOX, messageIds)).toBe(0);
    },
    60_000,
  );

  test("a move a set leaves out stays queued as it was and runs with the next set", async () => {
    const mailbox = await connect("left-out");
    const messageIds = await deliverAndSync(mailbox, 5, "left-out");
    let now = 0;
    const clock = spyOn(performance, "now").mockImplementation(() => now);
    const authorize = commandAuthorization.commandStillAuthorized;
    const authorization = spyOn(commandAuthorization, "commandStillAuthorized").mockImplementation(async (...args) => {
      const allowed = await authorize(...args);
      // Preparation checks access once per admitted move, outside the effect transaction.
      if (args[0].mailbox_id === mailbox.mailboxId && args[2] === undefined) now += MOVE_SET_ADMISSION_MS / 2;
      return allowed;
    });
    type CommandSnapshot = { state: string; attempt: number; queue_position: string; last_error_code: string | null };
    const snapshot: CommandSnapshot[] = [];
    let moves: string[] = [];
    afterStatus = async (account, path) => {
      if (account !== mailbox.account || path !== ARCHIVE) return;
      afterStatus = null;
      snapshot.push(
        ...(await sql<CommandSnapshot[]>`
        SELECT state, attempt, queue_position::text AS queue_position, last_error_code FROM mail.commands
        WHERE mailbox_id = ${mailbox.mailboxId}::uuid AND kind = 'move' ORDER BY mail.commands.queue_position
      `),
      );
    };
    try {
      moves = await queueMoves(mailbox, messageIds, "left-out", { startTogether: true });
      await waitFor(async () => (await pending(moves)) === 0, "the moves left out to finish");
      const commands = await sql<CommandSnapshot[]>`
        SELECT state, attempt, queue_position::text AS queue_position, last_error_code FROM mail.commands
        WHERE id IN ${sql(moves)} ORDER BY mail.commands.queue_position
      `;
      // Initial state and attempt are known; queue positions never change, so reading them after draining is race-free.
      const initial = commands.map(({ queue_position }) => ({ state: "queued", attempt: 0, queue_position, last_error_code: null }));
      expect(snapshot).toEqual(initial.map((command, index) => (index < 2 ? { ...command, state: "executing", attempt: 1 } : command)));
      expect(commands).toEqual(initial.map((command) => ({ ...command, state: "confirmed", attempt: 1 })));
      const activity = await sql<{ command_id: string; events: number }[]>`
        SELECT command_id, count(*)::int AS events FROM mail.activity_events
        WHERE command_id IN ${sql(moves)} AND action = 'command.execute'
        GROUP BY command_id ORDER BY command_id
      `;
      expect(activity).toEqual(moves.toSorted().map((command_id) => ({ command_id, events: 1 })));
      const queued = await sql<{ id: string }[]>`SELECT id FROM mail.commands WHERE id IN ${sql(moves)} ORDER BY queue_position`;
      const finished = await sql<
        { id: string }[]
      >`SELECT id FROM mail.commands WHERE id IN ${sql(moves)} ORDER BY finished_at, queue_position`;
      expect(finished).toEqual(queued);
      expect(moveSets.filter((entry) => entry.label === "left-out").map((entry) => entry.uids)).toEqual([2, 2, 1]);
    } finally {
      afterStatus = null;
      authorization.mockRestore();
      clock.mockRestore();
    }
  }, 120_000);

  test("a set move that partly fails proves each moved message and leaves the others where they are", async () => {
    const mailbox = await connect("partial");
    const messageIds = await deliverAndSync(mailbox, 7, "partial");
    const [gone, refusedFirst, refusedSecond, vanished, ...movable] = messageIds;
    // One message disappeared from the server before its turn, the server refuses to move two
    // others, and another client deletes one while the move runs.
    const inbox = folderOf(mailbox.account, INBOX);
    for (const [uid, message] of inbox.entries) if (message.messageId === gone) inbox.entries.delete(uid);
    refusedMoves.add(refusedFirst!);
    refusedMoves.add(refusedSecond!);
    vanishingMoves.add(vanished!);
    try {
      const moves = await queueMoves(mailbox, messageIds, "partial-move", { startTogether: true });
      await waitFor(async () => (await pending(moves)) === 0, "the partly failing moves");
      const results = await outcomes(moves);
      expect(results.get(gone!)).toEqual({ state: "failed", code: "REMOTE_MESSAGE_MISSING" });
      expect(results.get(refusedFirst!)).toEqual({ state: "needs_attention", code: "REMOTE_MOVE_FAILED" });
      expect(results.get(refusedSecond!)).toEqual({ state: "needs_attention", code: "REMOTE_MOVE_FAILED" });
      // The refused MOVE reported no new UIDs, so each message gone from the source is looked up in
      // the destination: the moved ones are found, the deleted one is not.
      for (const messageId of movable) expect(results.get(messageId)).toEqual({ state: "reconciled", code: null });
      expect(results.get(vanished!)).toEqual({ state: "needs_attention", code: "AMBIGUOUS_MUTATION" });
      // One UID MOVE carried the six messages the server still had.
      expect(moveSets.filter((entry) => entry.label === "partial").map((entry) => entry.uids)).toEqual([6]);
      expect(await placedIn(mailbox, INBOX, [refusedFirst!, refusedSecond!])).toBe(2);
      await runFolderSyncJob(mailbox.folderId(ARCHIVE));
      expect(await placedIn(mailbox, ARCHIVE, movable)).toBe(3);
    } finally {
      refusedMoves.clear();
      vanishingMoves.clear();
    }
  }, 60_000);

  test("two messages with the same Message-ID move in separate sets, so an unclear move proves each on its own", async () => {
    const mailbox = await connect("same-id");
    // A mailing list copy and a direct copy of one mail: two messages that share their Message-ID.
    const messageId = `<same-id-${suffix}@example.test>`;
    store(mailbox.account, INBOX, { messageId, subject: "direct copy", internalDate: new Date(Date.UTC(2026, 0, 2)) });
    store(mailbox.account, INBOX, { messageId, subject: "list copy", internalDate: new Date(Date.UTC(2026, 0, 1)) });
    await deliverAndSync(mailbox, 0, "same-id");
    // The server moves the direct copy, another client deletes the list copy, and the connection
    // drops before either move is confirmed.
    vanishingMoves.add("list copy");
    droppedMoves.add(messageId);
    try {
      // One move per message, newest first: the direct copy, then the list copy.
      const [directMove, listMove] = await queueMoves(mailbox, [messageId, messageId], "same-id-move", { startTogether: true });
      const moves = [directMove!, listMove!];
      await waitFor(async () => (await pending(moves)) === 0, "the unclear moves");
      expect(moveSets.filter((entry) => entry.label === "same-id").map((entry) => entry.uids)).toEqual([1, 1]);
      const rows = await sql<{ id: string; state: string; code: string | null }[]>`
        SELECT id, state, last_error_code AS code FROM mail.commands WHERE id IN ${sql(moves)}
      `;
      const outcome = new Map(rows.map((row) => [row.id, { state: row.state, code: row.code }]));
      // The direct copy is found in Archive. The list copy is not, although Archive has a message with its Message-ID.
      expect(outcome.get(directMove!)).toEqual({ state: "reconciled", code: null });
      expect(outcome.get(listMove!)).toEqual({ state: "needs_attention", code: "AMBIGUOUS_MUTATION" });
      expect(folderOf(mailbox.account, ARCHIVE).entries.size).toBe(1);
    } finally {
      vanishingMoves.clear();
      droppedMoves.clear();
    }
  }, 60_000);

  test("without UIDPLUS, moved messages appear in the destination with its next folder sync", async () => {
    const mailbox = await connect("no-uidplus", { uidplus: false });
    await sql`
      UPDATE mail.provider_bindings SET capabilities = capabilities || '{"uidplus": false}'::jsonb WHERE id = ${mailbox.bindingId}::uuid
    `;
    const messageIds = await deliverAndSync(mailbox, 3, "no-uidplus");
    const moves = await queueMoves(mailbox, messageIds, "no-uidplus-move", { startTogether: true });
    await waitFor(async () => (await confirmed(moves)) === 3, "the moves without UIDPLUS");
    expect(moveSets.filter((entry) => entry.label === "no-uidplus").map((entry) => entry.uids)).toEqual([3]);
    // Without COPYUID the new UIDs are unknown, so the destination's folder sync places the messages.
    expect(await placedIn(mailbox, INBOX, messageIds)).toBe(0);
    expect(await placedIn(mailbox, ARCHIVE, messageIds)).toBe(0);
    await runFolderSyncJob(mailbox.folderId(ARCHIVE));
    expect(await placedIn(mailbox, ARCHIVE, messageIds)).toBe(3);
  }, 60_000);

  test("without MOVE and UIDPLUS, every move of a set fails before the provider changes anything", async () => {
    const mailbox = await connect("unsafe");
    await sql`
      UPDATE mail.provider_bindings
      SET capabilities = capabilities || '{"move": false, "uidplus": false}'::jsonb
      WHERE id = ${mailbox.bindingId}::uuid
    `;
    const messageIds = await deliverAndSync(mailbox, 3, "unsafe");
    const moves = await queueMoves(mailbox, messageIds, "unsafe-move", { startTogether: true });
    await waitFor(async () => (await pending(moves)) === 0, "the refused moves");
    const rows = await sql<{ state: string; code: string | null; effect: Date | null }[]>`
      SELECT state, last_error_code AS code, provider_effect_started_at AS effect FROM mail.commands WHERE id IN ${sql(moves)}
    `;
    expect(rows).toEqual(Array.from({ length: 3 }, () => ({ state: "failed", code: "SAFE_MOVE_UNSUPPORTED", effect: null })));
    expect(moveSets.filter((entry) => entry.label === "unsafe")).toEqual([]);
    expect(await placedIn(mailbox, INBOX, messageIds)).toBe(3);
  }, 60_000);

  test("a folder that backfills old mail holds back neither new mail in another folder nor the mailbox's commands", async () => {
    const mailbox = await connect("backfilling");
    const [toArchive] = await deliverAndSync(mailbox, 1, "to-archive");
    // Ten envelope batches of old mail wait in Archive; its sync goes on batch after batch.
    for (let index = 0; index < 2_000; index += 1) {
      store(mailbox.account, ARCHIVE, {
        messageId: `<archived-${index}-${suffix}@example.test>`,
        subject: `Archived ${index}`,
        internalDate: new Date(Date.UTC(2025, 0, 1) + index * 60_000),
      });
    }
    const lease = traceLease(mailbox);
    const first = pauseArchive(mailbox);
    let second: ReturnType<typeof pauseArchive> | undefined;
    let backfill = syncFolderTurn(mailbox.folderId(ARCHIVE));
    try {
      await waitFor(async () => first.reached, "the Archive to hold the provider lease");
      const [newMail] = deliver(mailbox, 1, "during-backfill");
      await waitForInboxLease(mailbox);
      const requested = lease.events.length;
      first.release();
      const next = await backfill;
      expect(next?.input.backfill).toBe(true);
      // The real release registered Archive's continuation. Run the Inbox retry now,
      // rather than testing whether the host schedules a worker before presence expires.
      await syncFolderBatch(mailbox.folderId(INBOX), async () => undefined);
      expect(lease.events.slice(requested).find((event) => event.kind === "acquired")?.waiter).toBe(
        `sync-folder:${mailbox.folderId(INBOX)}`,
      );
      expect(await imported(mailbox, newMail!)).toBe(true);

      second = pauseArchive(mailbox);
      backfill = syncFolderTurn(mailbox.folderId(ARCHIVE), next!.input);
      await waitFor(async () => second!.reached, "the Archive background turn");
      const [move] = await queueMoves(mailbox, [toArchive!], "during-backfill-move", { enqueue: false });
      await commandTurn(mailbox);
      expect(lease.events.at(-1)?.kind).toBe("busy");
      expect(lease.events.at(-1)?.priority).toBe("command");
      expect(await confirmed([move!])).toBe(0);
      const commandRequested = lease.events.length;
      second.release();
      const remaining = await backfill;
      expect(remaining?.input.backfill).toBe(true);
      await commandTurn(mailbox);
      expect(lease.events.slice(commandRequested).find((event) => event.kind === "acquired")?.priority).toBe("command");
      expect(await confirmed([move!])).toBe(1);
      // Backfill remains unfinished when the foreground work completes, then drains normally.
      await runFolderSyncJob(mailbox.folderId(ARCHIVE), { input: remaining!.input });
    } finally {
      first.release();
      second?.release();
      afterStatus = null;
      await Promise.allSettled([backfill]);
      lease.restore();
    }
  }, 120_000);

  test("a body batch that yields to a folder sync queues its remaining bodies even if the first body was already complete", async () => {
    const mailbox = await connect("yielded-body");
    await deliverAndSync(mailbox, 21, "yielded-bodies");
    const waiter = {
      resource: mailbox.remoteResourceId,
      waiter: `sync:${mailbox.folderId(INBOX)}`,
      priority: "sync" as const,
      ttlMs: MAIL_PROVIDER_OPERATION_LEASE_MS,
    };
    const resubmitted: Array<{ delayMs?: number } | undefined> = [];
    let handedOver = 0;
    spyOn(imapSmtpConnector, "downloadSourceBatch").mockImplementationOnce(async (config, path, requests, consume) => {
      expect(requests).toHaveLength(20);
      const first = requests[0]!;
      // Another hydration completed this body after the batch selected its candidates.
      await sql`UPDATE mail.message_contents SET hydration_status = 'complete' WHERE id = ${first.key}::uuid`;
      const waiting = await acquireProviderLease(waiter);
      try {
        expect(waiting.lock).toBeNull();
      } finally {
        if (waiting.lock) await releaseProviderLease(waiting.lock);
      }
      for (const request of requests) {
        const source = sourceOf(folderOf(config.username, path).entries.get(request.uid)!);
        handedOver += 1;
        const result = await consume({ ...request, expectedSize: Buffer.byteLength(source), stream: Readable.from([source]) });
        expect(result).toBe("stop");
        if (result === "stop") break;
      }
    });
    try {
      await hydrateMessageBatch({
        input: { mailboxId: mailbox.mailboxId },
        heartbeat: async () => undefined,
        resubmit: (options) => {
          resubmitted.push(options);
        },
      });
      expect(handedOver).toBe(1);
      expect(resubmitted).toHaveLength(1);
      expect(resubmitted[0]).toMatchObject({
        delayMs: 0,
        input: { mailboxId: mailbox.mailboxId, retryBodies: false, probe: { retry: false, after: {} } },
      });
    } finally {
      // Take the waiting sync's turn to remove its place from the provider lease line.
      const waiting = await acquireProviderLease(waiter);
      if (waiting.lock) await releaseProviderLease(waiting.lock);
    }
  }, 30_000);

  test.each([
    [1, "new"],
    [20, "new"],
    [20, "old"],
    [20, "announced"],
  ] as const)("a readable hydration batch of %s %s bodies keeps its SQL cost pinned", async (count, age) => {
    const mailbox = await connect(`hydration-sql-${count}-${age}`);
    await deliverAndSync(mailbox, count, `hydration-sql-${count}-${age}`);
    if (age !== "new")
      await sql`UPDATE mail.remote_message_refs copy SET received_event_started = ${age === "old" ? null : true}::boolean
        FROM mail.message_contents message WHERE message.id = copy.message_id AND message.mailbox_id = ${mailbox.mailboxId}::uuid`;
    // Drain queued command deliveries before the meter rebinds the shared SQL
    // pool: their idle/retry polls are unrelated to this hydration turn.
    await stopCommandWorkers();
    try {
      const meter = await meterSql();
      try {
        const statements = await meter.during(async () => {
          expect(
            await hydrateMessageBatch({
              input: { mailboxId: mailbox.mailboxId, retryBodies: false },
              heartbeat: async () => {},
              resubmit: () => {},
            }),
          ).toEqual({ hydrated: true });
        });
        console.info("IMAP_HYDRATION_READABLE_STATEMENTS", count, statements.length);
        expect(statements, JSON.stringify(statements)).toHaveLength(
          HYDRATION_SQL_STATEMENTS.perTurn +
            (HYDRATION_SQL_STATEMENTS.perBody + (age === "new" ? HYDRATION_SQL_STATEMENTS.perStartedEvent : 0)) * count,
        );
      } finally {
        await meter.close();
      }
    } finally {
      await startCommandWorkers();
    }
  });

  test.each([1, 20])("a direct hydration batch of %s bodies keeps its SQL cost pinned", async (count) => {
    const mailbox = await connect(`direct-hydration-sql-${count}`);
    await deliverAndSync(mailbox, count, `direct-hydration-sql-${count}`);
    const [target] = await sql<{ id: string }[]>`SELECT id FROM mail.message_contents
      WHERE mailbox_id = ${mailbox.mailboxId}::uuid ORDER BY internal_date, id DESC LIMIT 1`;
    if (!target) throw new Error("Missing direct hydration target");
    // Direct requests use the same process-wide meter and need the same drain.
    await stopCommandWorkers();
    try {
      const meter = await meterSql();
      try {
        const statements = await meter.during(async () => {
          expect(await hydrateMessageBatch({ input: { messageId: target.id }, heartbeat: async () => {}, resubmit: () => {} })).toEqual({
            hydrated: true,
          });
        });
        console.info("IMAP_DIRECT_HYDRATION_STATEMENTS", count, statements.length);
        expect(statements, JSON.stringify(statements)).toHaveLength(
          HYDRATION_SQL_STATEMENTS.perTurn + (HYDRATION_SQL_STATEMENTS.perBody + HYDRATION_SQL_STATEMENTS.perStartedEvent) * count,
        );
        expect(consumedPerBatch.at(-1)?.count, "the direct request fills its bounded batch").toBe(count);
      } finally {
        await meter.close();
      }
    } finally {
      await startCommandWorkers();
    }
  });

  test("a first-attempt body keeps the lease ahead of a sync arriving one second later, and yields after one body", async () => {
    const mailbox = await connect("body-not-background");
    await deliverAndSync(mailbox, 21, "fresh-bodies");
    const resource = mailbox.remoteResourceId;
    const holder = await mailProviderOperationMutex().acquire({ resource, ttlMs: MAIL_PROVIDER_OPERATION_LEASE_MS });
    if (!holder) throw new Error("Could not hold the fixture provider lease");
    const sync = { resource, waiter: "later-sync", priority: "sync" as const, ttlMs: MAIL_PROVIDER_OPERATION_LEASE_MS };
    const places = `mail:provider-lease-line:{${resource}}:places`;
    const heartbeat = async (): Promise<void> => undefined;
    try {
      await expect(
        hydrateMessageBatch({ input: { mailboxId: mailbox.mailboxId, foregroundBodies: true }, heartbeat, resubmit: () => undefined }),
      ).rejects.toMatchObject({ code: "SYNC_BUSY" });
      // Redis owns lease time. Move just this fixture's place back exactly one second rather
      // than sleeping: a later sync previously overtook it for the full 60-second head start.
      await redis.send("ZINCRBY", [places, "-1000", `hydrate:mailbox:${mailbox.mailboxId}`]);
      const waiting = await acquireProviderLease(sync);
      expect(waiting.lock).toBeNull();
      if (waiting.lock) await releaseProviderLease(waiting.lock);
      await releaseProviderLease(holder);
      const overtaking = await acquireProviderLease(sync);
      try {
        expect(overtaking.lock).toBeNull();
      } finally {
        if (overtaking.lock) await releaseProviderLease(overtaking.lock);
      }
      const before = consumedPerBatch.length;
      let continued = false;
      await hydrateMessageBatch({
        input: { mailboxId: mailbox.mailboxId, foregroundBodies: true },
        heartbeat,
        resubmit: () => {
          continued = true;
        },
      });
      expect(consumedPerBatch.slice(before)).toEqual([{ label: "body-not-background", count: 1 }]);
      expect(continued).toBe(true);
      // Equal-ranked envelope work still gets a turn after one body, preserving arrival sync.
      const next = await acquireProviderLease(sync);
      expect(next.lock).not.toBeNull();
      if (next.lock) await releaseProviderLease(next.lock);
    } finally {
      await releaseProviderLease(holder);
      const waiting = await acquireProviderLease(sync);
      if (waiting.lock) await releaseProviderLease(waiting.lock);
    }
  });

  test("a hydration repair of one message takes the next turn ahead of 354 waiting folder checks", async () => {
    const mailbox = await connect("repair-body");
    const [header] = await deliverAndSync(mailbox, 1, "repair-body");
    const [message] = await sql<{ id: string }[]>`
      UPDATE mail.message_contents SET hydration_status = 'failed', hydration_attempt = 5, hydration_error_code = 'HYDRATION_INTERRUPTED'
      WHERE mailbox_id = ${mailbox.mailboxId}::uuid AND message_id = ${header!}
      RETURNING id
    `;
    // Record the hydration jobs the repair queues instead of letting a worker run them.
    const queued: Array<{ messageId: string } | { mailboxId: string }> = [];
    const messageJobs = spyOn(syncRuntime, "enqueueMessageHydration").mockImplementation(async (messageId) => {
      queued.push({ messageId });
    });
    const mailboxJobs = spyOn(syncRuntime, "enqueueMailboxHydration").mockImplementation(async (mailboxId) => {
      queued.push({ mailboxId });
    });
    try {
      const repair = await createMailCommand({
        context,
        mailboxId: mailbox.mailboxId,
        input: { kind: "hydrate_missing", idempotencyKey: `repair-body-${suffix}` },
        enqueue: false,
      });
      if (!repair.ok) throw new Error(JSON.stringify(repair.error));
      await runMaintenanceUntilDone({ commandId: repair.data.id });
    } finally {
      messageJobs.mockRestore();
      mailboxJobs.mockRestore();
    }
    // The repaired body's own job; before the fix the repair queued only the mailbox's job.
    const job = queued.find((input) => "messageId" in input) ?? queued[0];
    expect(job).toEqual({ messageId: message!.id });

    const resource = mailbox.remoteResourceId;
    const take = (waiter: string, priority: ProviderLeasePriority) =>
      acquireProviderLease({ resource, waiter, priority, ttlMs: MAIL_PROVIDER_OPERATION_LEASE_MS });
    const heartbeat = async (): Promise<void> => undefined;
    // A folder check holds the lease and one per folder of a 354-folder account waits for it.
    const holder = await take("sync-folder:holder", "sync");
    if (!holder.lock) throw new Error("The folder check did not take the provider lease");
    const folderChecks = Array.from({ length: 354 }, (_, index) => `sync-folder:${index}`);
    try {
      for (const waiter of folderChecks) expect((await take(waiter, "sync")).lock).toBeNull();
      await expect(hydrateMessageBatch({ input: job!, heartbeat, resubmit: () => undefined })).rejects.toMatchObject({
        code: "SYNC_BUSY",
      });
      await releaseProviderLease(holder.lock);
      // The folder check first in line asks for the free lease and is refused: the repair is next.
      const first = await take(folderChecks[0]!, "sync");
      if (first.lock) await releaseProviderLease(first.lock);
      expect(first.lock).toBeNull();
      const before = downloads.length;
      await hydrateMessageBatch({ input: job!, heartbeat, resubmit: () => undefined });
      expect(downloads.slice(before)).toEqual(["repair-body"]);
      const [repaired] = await sql<{ hydration_status: string }[]>`
        SELECT hydration_status FROM mail.message_contents WHERE id = ${message!.id}::uuid
      `;
      expect(repaired?.hydration_status).toBe("complete");
      // The folder checks go on in their order right after it.
      const next = await take(folderChecks[0]!, "sync");
      expect(next.lock).not.toBeNull();
      if (next.lock) await releaseProviderLease(next.lock);
    } finally {
      await releaseProviderLease(holder.lock);
      await redis.send(
        "DEL",
        ["places", "present", "priorities", "turn"].map((key) => `mail:provider-lease-line:{${resource}}:${key}`),
      );
    }
  });

  test("a large hydration repair gives the newest twelve bodies their own jobs, also when it runs again", async () => {
    const mailbox = await connect("repair-many");
    await deliverAndSync(mailbox, 14, "repair-many");
    const failed = await sql<{ id: string }[]>`
      UPDATE mail.message_contents SET hydration_status = 'failed', hydration_attempt = 5, hydration_error_code = 'HYDRATION_INTERRUPTED'
      WHERE mailbox_id = ${mailbox.mailboxId}::uuid
      RETURNING id
    `;
    expect(failed).toHaveLength(14);
    const newest = await sql<{ id: string }[]>`
      SELECT id FROM mail.message_contents WHERE mailbox_id = ${mailbox.mailboxId}::uuid ORDER BY internal_date DESC, id DESC LIMIT 12
    `;
    const repairOnce = async (key: string): Promise<Array<{ messageId: string } | { mailboxId: string }>> => {
      const queued: Array<{ messageId: string } | { mailboxId: string }> = [];
      const messageJobs = spyOn(syncRuntime, "enqueueMessageHydration").mockImplementation(async (messageId) => {
        queued.push({ messageId });
      });
      const mailboxJobs = spyOn(syncRuntime, "enqueueMailboxHydration").mockImplementation(async (mailboxId) => {
        queued.push({ mailboxId });
      });
      try {
        const repair = await createMailCommand({
          context,
          mailboxId: mailbox.mailboxId,
          input: { kind: "hydrate_missing", idempotencyKey: `${key}-${suffix}` },
          enqueue: false,
        });
        if (!repair.ok) throw new Error(JSON.stringify(repair.error));
        await runMaintenanceUntilDone({ commandId: repair.data.id });
      } finally {
        messageJobs.mockRestore();
        mailboxJobs.mockRestore();
      }
      return queued;
    };
    // More would hold back the mailbox's later commands, which share the command class.
    const expected = [...newest.map((row) => ({ messageId: row.id })), { mailboxId: mailbox.mailboxId }];
    expect(await repairOnce("repair-many-first")).toEqual(expected);
    // A second run finds nothing left to reset and still queues the same bodies.
    expect(await repairOnce("repair-many-again")).toEqual(expected);
  });

  test("an opened message's body takes the next turn after the holder, ahead of twenty waiting folder checks", async () => {
    const mailbox = await connect("open-body");
    const [header] = await deliverAndSync(mailbox, 1, "open-body");
    const [message] = await sql<{ id: string; hydration_status: string }[]>`
      SELECT id, hydration_status FROM mail.message_contents WHERE mailbox_id = ${mailbox.mailboxId}::uuid AND message_id = ${header!}
    `;
    expect(message?.hydration_status).toBe("envelope");
    const resource = mailbox.remoteResourceId;
    const take = (waiter: string, priority: ProviderLeasePriority) =>
      acquireProviderLease({ resource, waiter, priority, ttlMs: MAIL_PROVIDER_OPERATION_LEASE_MS });
    const heartbeat = async (): Promise<void> => undefined;
    // A folder check holds the lease, and twenty more wait for it, as on a mailbox with many folders.
    const holder = await take("sync-folder:holder", "sync");
    if (!holder.lock) throw new Error("The folder check did not take the provider lease");
    const folderChecks = Array.from({ length: 20 }, (_, index) => `sync-folder:${index}`);
    try {
      for (const waiter of folderChecks) expect((await take(waiter, "sync")).lock).toBeNull();
      // The reader asks through the route's service; the job it queues then asks for the lease.
      const requested = await requestMessageBody({ context, mailboxId: mailbox.mailboxId, messageId: message!.id, retry: false });
      expect(requested).toMatchObject({ ok: true, data: { state: "requested" } });
      await expect(hydrateMessageBatch({ input: { messageId: message!.id }, heartbeat, resubmit: () => undefined })).rejects.toMatchObject({
        code: "SYNC_BUSY",
      });

      await releaseProviderLease(holder.lock);
      // Every folder check asks first for the free lease, and none gets it: the body is next.
      for (const waiter of folderChecks) {
        const turn = await take(waiter, "sync");
        if (turn.lock) await releaseProviderLease(turn.lock);
        expect({ waiter, lock: Boolean(turn.lock) }).toEqual({ waiter, lock: false });
      }
      const before = downloads.length;
      await hydrateMessageBatch({ input: { messageId: message!.id }, heartbeat, resubmit: () => undefined });
      expect(downloads.slice(before)).toEqual(["open-body"]);
      const [hydrated] = await sql<{ hydration_status: string }[]>`
        SELECT hydration_status FROM mail.message_contents WHERE id = ${message!.id}::uuid
      `;
      expect(hydrated?.hydration_status).toBe("complete");
      // The folder checks go on in their order right after the body.
      const next = await take(folderChecks[0]!, "sync");
      expect(next.lock).not.toBeNull();
      if (next.lock) await releaseProviderLease(next.lock);
    } finally {
      await releaseProviderLease(holder.lock);
      await redis.send(
        "DEL",
        ["places", "present", "priorities", "turn"].map((key) => `mail:provider-lease-line:{${resource}}:${key}`),
      );
    }
  });

  test("one message that failed to load leaves the mailbox active, and its other messages and new mail still load", async () => {
    const mailbox = await connect("one-failed-body");
    const headers = await deliverAndSync(mailbox, 3, "one-failed-body");
    const rows = await sql<{ id: string; message_id: string }[]>`
      SELECT id, message_id FROM mail.message_contents WHERE mailbox_id = ${mailbox.mailboxId}::uuid AND message_id IN ${sql(headers)}
    `;
    const failed = rows.find((row) => row.message_id === headers[0])!.id;
    // The message used up its attempts, as a body the provider never delivers does.
    await sql`
      UPDATE mail.message_contents SET hydration_status = 'failed', hydration_attempt = 5, hydration_error_code = 'MIME_HYDRATION_FAILED'
      WHERE id = ${failed}::uuid
    `;
    const heartbeat = async (): Promise<void> => undefined;
    const statuses = async () =>
      Object.fromEntries(
        (
          await sql<{ id: string; hydration_status: string }[]>`
            SELECT id, hydration_status FROM mail.message_contents WHERE id IN ${sql(rows.map((row) => row.id))}
          `
        ).map((row) => [row.id, row.hydration_status]),
      );
    // Each batch takes one body and asks to continue; two bodies are left to load.
    for (let batch = 0; batch < rows.length; batch += 1) {
      let more = false;
      await hydrateMessageBatch({
        input: { mailboxId: mailbox.mailboxId },
        heartbeat,
        resubmit: () => {
          more = true;
        },
      });
      if (!more) break;
    }
    expect(await statuses()).toEqual(Object.fromEntries(rows.map((row) => [row.id, row.id === failed ? "failed" : "complete"])));

    const health = await getMailboxOperationalHealth(context, mailbox.mailboxId);
    expect(health).toMatchObject({ ok: true, data: { health: "active", healthReason: null, hydration: { failed: 1 } } });
    const [stored] = await sql<{ health: string }[]>`SELECT health FROM mail.mailboxes WHERE id = ${mailbox.mailboxId}::uuid`;
    expect(stored?.health).toBe("active");
    // Folder syncs go on: new mail arrives in the same mailbox.
    const [later] = await deliverAndSync(mailbox, 1, "after-one-failed-body");
    expect(await imported(mailbox, later!)).toBe(true);
  });

  test("a mailbox's body that waited longer than the folder syncs' head start takes the next turn, and folder syncs go on", async () => {
    const mailbox = await connect("aged-bodies");
    await deliverAndSync(mailbox, 3, "aged-bodies");
    const resource = mailbox.remoteResourceId;
    const entered = `mail:provider-lease-line:{${resource}}:entered`;
    const hydrationWaiter = `hydrate:mailbox:${mailbox.mailboxId}`;
    const take = (waiter: string, priority: ProviderLeasePriority) =>
      acquireProviderLease({ resource, waiter, priority, ttlMs: MAIL_PROVIDER_OPERATION_LEASE_MS });
    const heartbeat = async (): Promise<void> => undefined;
    const batch = (resubmit: () => void = () => undefined) =>
      hydrateMessageBatch({ input: { mailboxId: mailbox.mailboxId }, heartbeat, resubmit });
    // A folder sync holds the lease and one per folder of a 354-folder account waits for it.
    let holder = await take("sync-folder:holder", "sync");
    const folderSyncs = Array.from({ length: 354 }, (_, index) => `sync-folder:${index}`);
    const turns: string[] = [];
    try {
      if (!holder.lock) throw new Error("The folder sync did not take the provider lease");
      for (const waiter of folderSyncs) expect((await take(waiter, "sync")).lock).toBeNull();
      await expect(batch()).rejects.toMatchObject({ code: "SYNC_BUSY" });

      // Before it has waited the head start, the folder sync first in line goes first.
      await releaseProviderLease(holder.lock);
      holder = await take(folderSyncs[0]!, "sync");
      expect(holder.lock).not.toBeNull();
      turns.push(folderSyncs[0]!);

      // Redis owns lease time: move the body's first ask back by the head start instead of waiting it.
      await redis.send("HINCRBY", [entered, hydrationWaiter, "-60000"]);
      await expect(batch()).rejects.toMatchObject({ code: "SYNC_BUSY" });
      await releaseProviderLease(holder.lock!);
      // The next folder sync asks for the free lease and is refused: the aged body is next.
      const refused = await take(folderSyncs[1]!, "sync");
      if (refused.lock) await releaseProviderLease(refused.lock);
      expect(refused.lock).toBeNull();
      const before = downloads.length;
      let more = false;
      await batch(() => {
        more = true;
      });
      turns.push(hydrationWaiter);
      // One body, then the turn goes back to the folder syncs that wait.
      expect(downloads.slice(before)).toEqual(["aged-bodies"]);
      expect(more).toBe(true);

      // The body's next batch lines up anew and does not take a second turn in a row.
      await expect(batch()).rejects.toMatchObject({ code: "SYNC_BUSY" });
      holder = await take(folderSyncs[1]!, "sync");
      expect(holder.lock).not.toBeNull();
      turns.push(folderSyncs[1]!);
      expect(turns).toEqual([folderSyncs[0]!, hydrationWaiter, folderSyncs[1]!]);
    } finally {
      if (holder.lock) await releaseProviderLease(holder.lock);
      await redis.send(
        "DEL",
        ["places", "present", "priorities", "turn", "entered"].map((key) => `mail:provider-lease-line:{${resource}}:${key}`),
      );
    }
  });

  test("an aging waiter's wait counts from its first ask, also when it asks with another priority meanwhile", async () => {
    const resource = crypto.randomUUID();
    const prefix = `mail:provider-lease-line:{${resource}}`;
    const ask = (waiter: string, priority: ProviderLeasePriority) =>
      acquireProviderLease({ resource, waiter, priority, ttlMs: MAIL_PROVIDER_OPERATION_LEASE_MS, ages: true });
    const ranks = async (waiter: string) => String(await redis.send("HGET", [`${prefix}:priorities`, waiter]));
    const held = await mailProviderOperationMutex().acquire({ resource, ttlMs: MAIL_PROVIDER_OPERATION_LEASE_MS });
    if (!held) throw new Error("Could not hold the provider lease");
    try {
      // A sync head start that the place keeps is no wait: switching to background does not age.
      expect((await ask("from-sync", "sync")).lock).toBeNull();
      expect((await ask("from-sync", "background")).lock).toBeNull();
      expect(await ranks("from-sync")).toBe("background");
      // A waiter that waited the aging time ranks as a command, whichever priority it asks with now.
      expect((await ask("to-sync", "background")).lock).toBeNull();
      await redis.send("HINCRBY", [`${prefix}:entered`, "to-sync", "-60000"]);
      expect((await ask("to-sync", "sync")).lock).toBeNull();
      expect(await ranks("to-sync")).toBe("command");
    } finally {
      await releaseProviderLease(held);
      await redis.send(
        "DEL",
        ["places", "present", "priorities", "turn", "entered"].map((key) => `${prefix}:${key}`),
      );
    }
  });

  test("a later command ends a first-attempt batch and takes the lease before its next generation", async () => {
    const mailbox = await connect("body-before-command");
    await deliverAndSync(mailbox, 21, "command-during-bodies");
    const command = {
      resource: mailbox.remoteResourceId,
      waiter: "command-during-bodies",
      priority: "command" as const,
      ttlMs: MAIL_PROVIDER_OPERATION_LEASE_MS,
    };
    let consumed = 0;
    let more = false;
    spyOn(imapSmtpConnector, "downloadSourceBatch").mockImplementationOnce(async (config, path, requests, consume) => {
      const waiting = await acquireProviderLease(command);
      try {
        expect(waiting.lock).toBeNull();
      } finally {
        if (waiting.lock) await releaseProviderLease(waiting.lock);
      }
      for (const request of requests) {
        const source = sourceOf(folderOf(config.username, path).entries.get(request.uid)!);
        consumed += 1;
        if ((await consume({ ...request, expectedSize: Buffer.byteLength(source), stream: Readable.from([source]) })) === "stop") break;
      }
    });
    const nextInput = { mailboxId: mailbox.mailboxId, generation: randomUUID(), foregroundBodies: true };
    const heartbeat = async (): Promise<void> => undefined;
    try {
      await hydrateMessageBatch({
        input: { mailboxId: mailbox.mailboxId, generation: randomUUID(), foregroundBodies: true },
        heartbeat,
        resubmit: () => {
          more = true;
        },
      });
      expect(consumed).toBe(1);
      expect(more).toBe(true);
      // A new generation is a new turn, while a busy retry retains that generation's place.
      // Reusing the first generation's waiter would bypass command/other alternation.
      await expect(hydrateMessageBatch({ input: nextInput, heartbeat, resubmit: () => undefined })).rejects.toMatchObject({
        code: "SYNC_BUSY",
      });
      const next = await acquireProviderLease(command);
      expect(next.lock).not.toBeNull();
      if (next.lock) await releaseProviderLease(next.lock);
      await hydrateMessageBatch({ input: nextInput, heartbeat, resubmit: () => undefined });
    } finally {
      const waiting = await acquireProviderLease(command);
      if (waiting.lock) await releaseProviderLease(waiting.lock);
    }
  });

  test("a lost hydration job heartbeat cancels its source transfer before claiming another body", async () => {
    const mailbox = await connect("lost-body-job");
    await deliverAndSync(mailbox, 1, "lost-job-body");
    let cancelled = false;
    let heartbeats = 0;
    spyOn(imapSmtpConnector, "downloadSourceBatch").mockImplementationOnce(async (config, path, requests, consume, signal) => {
      const observeAbort = (): void => {
        cancelled = true;
      };
      signal?.addEventListener("abort", observeAbort, { once: true });
      const first = requests[0]!;
      const source = sourceOf(folderOf(config.username, path).entries.get(first.uid)!);
      const stream = Readable.from([source]);
      try {
        await consume({ ...first, expectedSize: Buffer.byteLength(source), stream });
      } finally {
        signal?.removeEventListener("abort", observeAbort);
        stream.destroy();
      }
    });
    await expect(
      hydrateMessageBatch({
        input: { mailboxId: mailbox.mailboxId },
        heartbeat: async () => {
          heartbeats += 1;
          if (heartbeats > 1) throw Object.assign(new Error("Fixture job lease lost"), { code: "SYNC_JOB_LEASE_LOST" });
        },
        resubmit: () => undefined,
      }),
    ).rejects.toMatchObject({ code: "SYNC_JOB_LEASE_LOST" });
    expect(cancelled).toBe(true);
    const [message] = await sql<{ hydration_status: string; hydration_attempt: number }[]>`
      SELECT hydration_status, hydration_attempt FROM mail.message_contents WHERE mailbox_id = ${mailbox.mailboxId}::uuid
    `;
    expect(message).toEqual({ hydration_status: "envelope", hydration_attempt: 0 });
  });

  test("a mailbox's body hydration cannot keep its folder sync from bringing in new mail", async () => {
    bodyDownloadMs = 300;
    try {
      const mailbox = await connect("hydrating");
      // 200 bodies are ten hydration batches; each batch takes longer than the sync's budget.
      await deliverAndSync(mailbox, 200, "bodies");
      downloads.length = 0;
      await ensureHydrationRuntime();
      await enqueueMailboxHydration(mailbox.mailboxId);
      await waitFor(async () => downloads.filter((label) => label === "hydrating").length >= 2, "hydration to start");

      const batchesBeforeSync = consumedPerBatch.length;
      const [newMail] = deliver(mailbox, 1, "during-hydration");
      const syncMs = await runFolderSyncJob(mailbox.folderId(INBOX));
      expect(await imported(mailbox, newMail!)).toBe(true);
      expect(syncMs).toBeLessThan(5_000);
      const [unhydrated] = await sql<{ count: number }[]>`
        SELECT count(*)::int AS count FROM mail.message_contents
        WHERE mailbox_id = ${mailbox.mailboxId}::uuid AND hydration_status <> 'complete'
      `;
      expect(unhydrated?.count).toBeGreaterThan(20);
      // The batch the sync arrived during ended early.
      expect(
        consumedPerBatch.slice(batchesBeforeSync).some((batch) => batch.label === "hydrating" && batch.count > 0 && batch.count < 20),
      ).toBe(true);
      // Hydration takes its turns again once the sync is done.
      const before = downloads.length;
      await waitFor(async () => downloads.length > before, "hydration to continue");
    } finally {
      bodyDownloadMs = 0;
    }
  }, 120_000);

  /** Runs one `mail:sync-folder` job turn and returns the continuation it asked for, or "parked". */
  const oneFolderTurn = async (input: SyncFolderJobInput): Promise<SyncFolderJobInput | "parked" | null> => {
    const turnResult: { next: SyncFolderJobInput | null } = { next: null };
    const result = await runSyncFolderJob({
      input,
      heartbeat: async () => undefined,
      resubmit: (resubmit) => {
        turnResult.next = resubmit?.input ?? input;
      },
    });
    return parkedTurn(result, turnResult.next) ? "parked" : turnResult.next;
  };

  test("an Inbox sync the server pushed takes the next turn ahead of twenty waiting folder checks, and they go on after it", async () => {
    // The listener's job runs as the worker would; it needs the request markers of a running Mail.
    await ensureHydrationRuntime();
    const mailbox = await connect("pushed");
    const inbox = mailbox.folderId(INBOX);
    const resource = mailbox.remoteResourceId;
    const take = (waiter: string, priority: ProviderLeasePriority) =>
      acquireProviderLease({ resource, waiter, priority, ttlMs: MAIL_PROVIDER_OPERATION_LEASE_MS });
    // A folder check holds the lease, and twenty more wait for it, as on a mailbox with many folders.
    const holder = await take("sync-folder:holder", "sync");
    if (!holder.lock) throw new Error("The folder check did not take the provider lease");
    const folderChecks = Array.from({ length: 20 }, (_, index) => `sync-folder:${index}`);
    try {
      for (const waiter of folderChecks) expect((await take(waiter, "sync")).lock).toBeNull();
      // New mail arrives and IDLE reports it; the Inbox's job asks, finds the lease held, and parks.
      const [newMail] = deliver(mailbox, 1, "pushed");
      await enqueueFolderSync(inbox, { trigger: "push", pushed: true });
      expect(await oneFolderTurn({ folderId: inbox })).toBe("parked");

      // The holder's release wakes it with what it left, push included.
      await releaseProviderLease(holder.lock);
      const waiting = await nextWake(inbox);
      expect(waiting).toEqual({ folderId: inbox, backfill: false, pushed: true, remoteResourceId: resource });
      // Every folder check asks first for the free lease, and none gets it: the pushed sync is next.
      // Before the fix it waited behind all of them, like any folder check.
      for (const waiter of folderChecks) {
        const turn = await take(waiter, "sync");
        if (turn.lock) await releaseProviderLease(turn.lock);
        expect({ waiter, lock: Boolean(turn.lock) }).toEqual({ waiter, lock: false });
      }
      expect(await oneFolderTurn(waiting)).toBeNull();
      expect(await imported(mailbox, newMail!)).toBe(true);
      // The folder checks go on in their order right after it.
      const next = await take(folderChecks[0]!, "sync");
      expect(next.lock).not.toBeNull();
      if (next.lock) await releaseProviderLease(next.lock);
    } finally {
      await releaseProviderLease(holder.lock);
      await redis.send(
        "DEL",
        ["places", "present", "priorities", "turn"].map((key) => `mail:provider-lease-line:{${resource}}:${key}`),
      );
    }
  });

  test("an Inbox the server pushes to without pause takes every other turn, and the folder checks get the rest", async () => {
    await ensureHydrationRuntime();
    const mailbox = await connect("pushed-storm");
    const inbox = mailbox.folderId(INBOX);
    const resource = mailbox.remoteResourceId;
    const take = (waiter: string, priority: ProviderLeasePriority) =>
      acquireProviderLease({ resource, waiter, priority, ttlMs: MAIL_PROVIDER_OPERATION_LEASE_MS });
    const folderChecks = Array.from({ length: 6 }, (_, index) => `sync-folder:${index}`);
    const holder = await take("sync-folder:holder", "sync");
    if (!holder.lock) throw new Error("The folder check did not take the provider lease");
    try {
      for (const waiter of folderChecks) expect((await take(waiter, "sync")).lock).toBeNull();
      // Each pushed batch sees one more message arrive and be pushed while it runs.
      const pushes: string[] = [];
      const pushDuringStatus = () => {
        afterStatus = async (account, path) => {
          if (account !== mailbox.account || path !== INBOX) return;
          afterStatus = null;
          pushes.push(deliver(mailbox, 1, `pushed-storm-${pushes.length}`)[0]!);
          await enqueueFolderSync(inbox, { trigger: "push", pushed: true });
          // The waiting checks ask again while the batch holds the lease, as their jobs would, so
          // none of them is passed over for being away when the lease comes free.
          for (const waiter of folderChecks) expect((await take(waiter, "sync")).lock).toBeNull();
        };
      };
      await enqueueFolderSync(inbox, { trigger: "push", pushed: true });
      expect(await oneFolderTurn({ folderId: inbox })).toBe("parked");
      await releaseProviderLease(holder.lock);
      let inboxJob: SyncFolderJobInput | "parked" | null = await nextWake(inbox);
      const order: string[] = [];
      for (let round = 0; round < 3; round += 1) {
        // The pushed batch runs and keeps the turn for the push that came meanwhile.
        pushDuringStatus();
        try {
          if (!inboxJob || inboxJob === "parked") throw new Error("The Inbox's job did not continue");
          inboxJob = await oneFolderTurn(inboxJob);
        } finally {
          afterStatus = null;
        }
        expect(inboxJob).toEqual({ folderId: inbox, remoteResourceId: resource });
        order.push("inbox");
        // Still, the folder check first in line goes next, then the Inbox again.
        for (const waiter of folderChecks) {
          const turn = await take(waiter, "sync");
          if (!turn.lock) continue;
          order.push(waiter);
          folderChecks.splice(folderChecks.indexOf(waiter), 1);
          await releaseProviderLease(turn.lock);
          break;
        }
      }
      expect(order).toEqual(["inbox", "sync-folder:0", "inbox", "sync-folder:1", "inbox", "sync-folder:2"]);
      for (const messageId of pushes.slice(0, 2)) expect(await imported(mailbox, messageId)).toBe(true);
    } finally {
      afterStatus = null;
      await releaseProviderLease(holder.lock);
      await redis.send(
        "DEL",
        ["places", "present", "priorities", "turn"].map((key) => `mail:provider-lease-line:{${resource}}:${key}`),
      );
    }
  });

  test("folder jobs of a mailbox whose lease is held ask once each, and each release wakes the next one", async () => {
    const mailbox = await connect("parked-folders", { extraFolders: 30 });
    // A different mailbox may leave a wake while this test's virtual worker
    // runs. Its free lease must not contribute a batch to our mailbox's counts.
    const other = await connect("parked-folders-other");
    const otherFolder = other.folderId(INBOX);
    const otherHolder = await acquireProviderLease({
      resource: other.remoteResourceId,
      waiter: `commands:${other.mailboxId}`,
      priority: "command",
      ttlMs: MAIL_PROVIDER_OPERATION_LEASE_MS,
    });
    if (!otherHolder.lock) throw new Error("The other mailbox could not take its provider lease");
    try {
      expect(await oneFolderTurn({ folderId: otherFolder })).toBe("parked");
    } finally {
      await releaseProviderLease(otherHolder.lock);
    }
    const otherWake = wakes.get(otherFolder);
    expect(otherWake).toBeDefined();
    const resource = mailbox.remoteResourceId;
    const folders = Array.from({ length: 30 }, (_, index) => mailbox.folderId(`Folder-${index}`));
    const holder = await acquireProviderLease({
      resource,
      waiter: `commands:${mailbox.mailboxId}`,
      priority: "command",
      ttlMs: MAIL_PROVIDER_OPERATION_LEASE_MS,
    });
    if (!holder.lock) throw new Error("The test could not take the provider lease");
    // The worker on a test clock: a job is due at a virtual time, again after the delay it asks
    // for, and at once when a release wakes it. No turn waits in real time.
    const due: Array<{ at: number; input: SyncFolderJobInput }> = folders.map((folderId) => ({ at: 0, input: { folderId } }));
    let clock = 0;
    let woken = 0;
    const runUntil = async (end: number): Promise<{ busy: number; batches: number }> => {
      const counts = { busy: 0, batches: 0 };
      for (;;) {
        for (const [folderId, input] of wakes) {
          if (!folders.includes(folderId)) continue;
          wakes.delete(folderId);
          woken += 1;
          due.push({ at: clock, input });
        }
        due.sort((left, right) => left.at - right.at);
        const job = due[0];
        if (!job || job.at > end) return counts;
        due.shift();
        clock = job.at;
        const turn: { next: { delayMs?: number; input?: SyncFolderJobInput } | null } = { next: null };
        const result = await runSyncFolderJob({
          input: job.input,
          heartbeat: async () => undefined,
          resubmit: (resubmit) => {
            turn.next = resubmit ?? {};
          },
        });
        if ("deferred" in result && result.deferred === "SYNC_BUSY") counts.busy += 1;
        else counts.batches += 1;
        if (turn.next) due.push({ at: clock + (turn.next.delayMs ?? 0), input: turn.next.input ?? job.input });
      }
    };
    try {
      // A minute in which a command holds the lease: every folder job asks once and parks.
      // Polling, each asked every few seconds, more than fifteen times a minute.
      const held = await runUntil(60_000);
      expect(held).toEqual({ busy: folders.length, batches: 0 });
      expect(woken).toBe(0);

      // Each release wakes the folder job next in line, and that one gets the lease at once.
      await releaseProviderLease(holder.lock);
      const drained = await runUntil(Number.POSITIVE_INFINITY);
      expect(drained.busy).toBe(0);
      expect(drained.batches).toBeGreaterThanOrEqual(folders.length);
      expect(woken).toBe(folders.length);
      expect(wakes.get(otherFolder)).toEqual(otherWake);
    } finally {
      wakes.delete(otherFolder);
      await releaseProviderLease(holder.lock);
      await redis.send(
        "DEL",
        [resource, other.remoteResourceId].flatMap((id) =>
          ["places", "present", "priorities", "turn", "parked", "woken"].map((key) => `mail:provider-lease-line:{${id}}:${key}`),
        ),
      );
    }
  });

  test("a folder check keeps no IMAP connection while a send waits for the mailbox, and the send goes next", async () => {
    const mailbox = await connect("check-before-send");
    const inbox = mailbox.folderId(INBOX);
    await runFolderSyncJob(inbox);
    const kept: boolean[] = [];
    let sendArrives = false;
    const send = { waiter: `outbox:${randomUUID()}`, priority: "command" as const };
    const session = spyOn(imapSmtpConnector, "withSession").mockImplementation(async (config, fn, options) => {
      // Other mailboxes may still have background work; only observe this check.
      if (config.username !== mailbox.account) return fn(config);
      const result = await fn(config);
      // A send lines up while the check still holds the mailbox's lease.
      if (sendArrives) {
        const turn = await acquireProviderLease({ resource: mailbox.remoteResourceId, ...send, ttlMs: MAIL_PROVIDER_OPERATION_LEASE_MS });
        expect(turn.lock).toBeNull();
      }
      if (options?.keep) kept.push(await options.keep());
      return result;
    });
    try {
      // With nobody waiting, a check may keep its connection for the account's next check.
      await syncFolderBatch(inbox, async () => undefined);
      sendArrives = true;
      await syncFolderBatch(inbox, async () => undefined);
    } finally {
      session.mockRestore();
    }
    expect(kept).toEqual([true, false]);
    // The check never held anything back: the send takes the lease right after it.
    const turn = await acquireProviderLease({ resource: mailbox.remoteResourceId, ...send, ttlMs: MAIL_PROVIDER_OPERATION_LEASE_MS });
    expect(turn.lock).not.toBeNull();
    if (turn.lock) await releaseProviderLease(turn.lock);
  });

  test("the next in line asks again within a quarter second, so a released lease does not sit idle", async () => {
    const resource = randomUUID();
    const holder = await acquireProviderLease({ resource, waiter: "outbox:holder", priority: "command", ttlMs: 60_000 });
    if (!holder.lock) throw new Error("The test could not take the provider lease");
    try {
      const head = await acquireProviderLease({ resource, waiter: "sync-folder:head", priority: "sync", ttlMs: 60_000 });
      const second = await acquireProviderLease({ resource, waiter: "sync-folder:second", priority: "sync", ttlMs: 60_000 });
      expect(head.lock).toBeNull();
      expect(second.lock).toBeNull();
      // Each place waits a quarter second more, so a waiter asks again before its turn comes.
      // Before, the head waited a second or more and the next places up to four.
      expect(head.retryAfterMs).toBeLessThanOrEqual(350);
      expect(second.retryAfterMs).toBeGreaterThanOrEqual(500);
      expect(second.retryAfterMs).toBeLessThanOrEqual(600);
    } finally {
      await releaseProviderLease(holder.lock);
    }
    const turn = await acquireProviderLease({ resource, waiter: "sync-folder:head", priority: "sync", ttlMs: 60_000 });
    expect(turn.lock).not.toBeNull();
    if (turn.lock) await releaseProviderLease(turn.lock);
  });

  test("a sync requested for a folder that backfills old mail goes before the mailbox's commands", async () => {
    await ensureHydrationRuntime();
    const mailbox = await connect("requested");
    // Four sets of moves, so the sync can only go before the last ones by going first.
    const backlog = await deliverAndSync(mailbox, 200, "requested-backlog");
    for (let index = 0; index < 2_000; index += 1) {
      store(mailbox.account, ARCHIVE, {
        messageId: `<requested-archived-${index}-${suffix}@example.test>`,
        subject: `Archived ${index}`,
        internalDate: new Date(Date.UTC(2025, 0, 1) + index * 60_000),
      });
    }
    // Archive's job has started importing old mail; its next batch would be background work. The
    // import above queued the mailbox's body downloads, so the batch waits for the provider lease
    // like the job does.
    const archive = mailbox.folderId(ARCHIVE);
    expect(await syncFolderTurn(archive)).toEqual({
      delayMs: 0,
      input: { folderId: archive, backfill: true, remoteResourceId: mailbox.remoteResourceId },
    });
    const moves = await queueMoves(mailbox, backlog, "requested-move", { startTogether: true });
    await waitFor(async () => (await confirmed(moves)) >= 3, "the moves to start");

    // A requested sync joins that job; its next batch ranks as a folder sync and goes first.
    await enqueueFolderSync(mailbox.folderId(ARCHIVE));
    const batchMs = await runFolderSyncJob(mailbox.folderId(ARCHIVE), {
      input: { folderId: mailbox.folderId(ARCHIVE), backfill: true },
      oneBatch: true,
    });
    expect(batchMs).toBeLessThan(5_000);
    const remaining = await pending(moves);
    expect(remaining).toBeGreaterThan(50);
    await waitFor(async () => (await pending(moves)) < remaining, "the moves to continue");
  }, 120_000);

  /**
   * A sync command as `cld mail sync --wait` creates it, or without `wait` as `cld mail sync` and
   * Sync now in Mail settings do, run by the test.
   */
  const requestSync = async (mailbox: Mailbox, key: string, options: { path?: string; wait?: boolean } = {}): Promise<string> => {
    const wait = options.wait ?? true;
    const command = await createMailCommand({
      context,
      mailboxId: mailbox.mailboxId,
      input: options.path
        ? { kind: "sync_folder", folderId: mailbox.folderId(options.path), wait, idempotencyKey: `${key}-${suffix}` }
        : { kind: "sync_mailbox", wait, idempotencyKey: `${key}-${suffix}` },
      enqueue: false,
    });
    if (!command.ok) throw new Error(JSON.stringify(command.error));
    return command.data.id;
  };

  /** A waited sync after its first turn queued the folder syncs and handed the wait to its mailbox's checker. */
  const startWaitedSync = async (mailbox: Mailbox, key: string, path?: string): Promise<string> => {
    const commandId = await requestSync(mailbox, key, { path });
    expect(await maintenanceTurn({ commandId })).toBeNull();
    expect((await commandOutcome(commandId)).state).toBe("executing");
    return commandId;
  };

  /** One turn of the mailbox's sync checker; returns its continuation while a sync still waits. */
  const checkTurn = (mailbox: Mailbox) => maintenanceTurn({ mailboxId: mailbox.mailboxId });
  const stillWaiting = (mailbox: Mailbox) => ({ delayMs: 1_000, input: { mailboxId: mailbox.mailboxId } });

  const commandOutcome = async (commandId: string): Promise<{ state: string; code: string | null; result: unknown }> => {
    const [row] = await sql<{ state: string; code: string | null; result: unknown }[]>`
      SELECT state, last_error_code AS code, result FROM mail.commands WHERE id = ${commandId}::uuid
    `;
    return { state: row!.state, code: row!.code, result: typeof row!.result === "string" ? JSON.parse(row!.result) : row!.result };
  };

  test("a waited mailbox sync finishes once every folder brought in its new mail, while a backfill and body downloads go on", async () => {
    await ensureHydrationRuntime();
    const mailbox = await connect("waited");
    // 200 bodies to download, and ten envelope batches of old mail in Archive.
    await deliverAndSync(mailbox, 200, "waited-bodies");
    for (let index = 0; index < 2_000; index += 1) {
      store(mailbox.account, ARCHIVE, {
        messageId: `<waited-archived-${index}-${suffix}@example.test>`,
        subject: `Archived ${index}`,
        internalDate: new Date(Date.UTC(2025, 0, 1) + index * 60_000),
      });
    }
    await enqueueMailboxHydration(mailbox.mailboxId);
    await waitFor(async () => downloads.filter((label) => label === "waited").length >= 2, "hydration to start");
    let backfillDone = false;
    const backfill = runFolderSyncJob(mailbox.folderId(ARCHIVE)).then(() => {
      backfillDone = true;
    });
    await waitFor(async () => {
      const [count] = await sql<{ count: number }[]>`
        SELECT count(*)::int AS count FROM mail.message_contents WHERE mailbox_id = ${mailbox.mailboxId}::uuid
      `;
      return (count?.count ?? 0) >= 400;
    }, "the Archive backfill to start");

    const [newMail] = deliver(mailbox, 1, "waited-new");
    const sentMessageId = `<waited-sent-${suffix}@example.test>`;
    store(mailbox.account, SENT, { messageId: sentMessageId, subject: "Sent elsewhere", internalDate: new Date() });
    // Queueing the folder syncs does not finish the command: it waits for them.
    const commandId = await startWaitedSync(mailbox, "waited-sync");
    expect(await commandOutcome(commandId)).toMatchObject({ state: "executing", result: { queuedFolders: 3 } });
    expect(await checkTurn(mailbox)).toEqual(stillWaiting(mailbox));

    // The worker runs the queued INBOX and Sent jobs; Archive's request joined its running backfill.
    await Promise.all([
      runMaintenanceUntilDone({ mailboxId: mailbox.mailboxId }),
      runFolderSyncJob(mailbox.folderId(INBOX)),
      runFolderSyncJob(mailbox.folderId(SENT)),
    ]);
    expect(await commandOutcome(commandId)).toEqual({ state: "confirmed", code: null, result: { queuedFolders: 3 } });
    expect(await imported(mailbox, newMail!)).toBe(true);
    expect(await imported(mailbox, sentMessageId)).toBe(true);
    // The sync took its turns ahead of the backlog: most old mail and many bodies are still to come.
    expect(backfillDone).toBe(false);
    const [backlog] = await sql<{ archived: number; unhydrated: number }[]>`
      SELECT
        count(*) FILTER (WHERE message_id LIKE ${`<waited-archived-%`})::int AS archived,
        count(*) FILTER (WHERE message_id LIKE ${`<waited-bodies-%`} AND hydration_status <> 'complete')::int AS unhydrated
      FROM mail.message_contents
      WHERE mailbox_id = ${mailbox.mailboxId}::uuid
    `;
    expect(backlog?.archived).toBeLessThan(1_200);
    expect(backlog?.unhydrated).toBeGreaterThan(50);
    await backfill;
  }, 120_000);

  test("a sync requested while a folder's last batch runs gets a batch of its own", async () => {
    await ensureHydrationRuntime();
    const mailbox = await connect("late-request");
    const lateMail: string[] = [];
    // The mail arrives and its sync is requested after the running batch checked the folder.
    afterStatus = async (account, path) => {
      if (account !== mailbox.account || path !== INBOX) return;
      afterStatus = null;
      lateMail.push(...deliver(mailbox, 1, "late-request"));
      await enqueueFolderSync(mailbox.folderId(INBOX));
    };
    try {
      await runFolderSyncJob(mailbox.folderId(INBOX));
    } finally {
      afterStatus = null;
    }
    expect(lateMail).toHaveLength(1);
    expect(await imported(mailbox, lateMail[0]!)).toBe(true);
  }, 60_000);

  test("a waited sync does not finish with an import that started before the request", async () => {
    await ensureHydrationRuntime();
    const mailbox = await connect("sweeping");
    const inbox = mailbox.folderId(INBOX);
    // 300 new messages take two envelope batches; the first one ran before the request.
    deliver(mailbox, 300, "sweeping");
    expect((await syncFolderBatch(inbox, async () => undefined)).syncPending).toBe(true);
    const [lateMail] = deliver(mailbox, 1, "sweeping-late");
    const commandId = await startWaitedSync(mailbox, "sweeping-sync", INBOX);

    // The next batch ends that import at the UID it started with, below the late mail, and goes on.
    const continuation = await syncFolderTurn(inbox);
    expect(continuation).toEqual({ delayMs: 0, input: { folderId: inbox, backfill: false, remoteResourceId: mailbox.remoteResourceId } });
    expect(await imported(mailbox, lateMail!)).toBe(false);
    expect(await checkTurn(mailbox)).toEqual(stillWaiting(mailbox));

    await runFolderSyncJob(inbox, { input: continuation!.input });
    expect(await imported(mailbox, lateMail!)).toBe(true);
    expect(await checkTurn(mailbox)).toBeNull();
    expect(await commandOutcome(commandId)).toMatchObject({ state: "confirmed", code: null });
  }, 60_000);

  test("a waited sync on a CONDSTORE server finishes once Mail holds the changes made before the request", async () => {
    await ensureHydrationRuntime();
    // High UIDs, so one check of every message's flags takes two batches.
    const mailbox = await connect("modseq", { condstore: true, firstInboxUid: 9_000 });
    const inbox = mailbox.folderId(INBOX);
    deliver(mailbox, 2, "modseq");
    await runFolderSyncJob(inbox);
    // New mail changes the folder; the flag check that follows is half done before the request.
    deliver(mailbox, 1, "modseq-checked");
    expect(await syncFolderTurn(inbox)).toEqual({
      delayMs: 0,
      input: { folderId: inbox, backfill: false, remoteResourceId: mailbox.remoteResourceId },
    });
    const [lateMail] = deliver(mailbox, 1, "modseq-late");
    const commandId = await startWaitedSync(mailbox, "modseq-sync", INBOX);

    // The next batch brings in the late mail and ends the flag check that started before it.
    expect(await syncFolderTurn(inbox)).toBeNull();
    expect(await imported(mailbox, lateMail!)).toBe(true);
    expect(await checkTurn(mailbox)).toEqual(stillWaiting(mailbox));

    // The next scheduled sync checks the flags again and finishes the request.
    await runFolderSyncJob(inbox);
    expect(await checkTurn(mailbox)).toBeNull();
    expect(await commandOutcome(commandId)).toMatchObject({ state: "confirmed", code: null });
  }, 60_000);

  test("a waited sync ends when its request runs out, fails once a folder's sync gives up, and waits again when retried", async () => {
    await ensureHydrationRuntime();
    const mailbox = await connect("failing");
    const inbox = mailbox.folderId(INBOX);

    // A request whose folder sync never ran ends once the request runs out.
    const expiring = await startWaitedSync(mailbox, "expiring-sync", SENT);
    expect(await checkTurn(mailbox)).toEqual(stillWaiting(mailbox));
    await sql`
      UPDATE mail.commands
      SET started_at = now() - (${FOLDER_SYNC_REQUEST_MS + 1_000}::int * interval '1 millisecond')
      WHERE id = ${expiring}::uuid
    `;
    expect(await checkTurn(mailbox)).toBeNull();
    expect(await commandOutcome(expiring)).toMatchObject({ state: "failed", code: "SYNC_TIMEOUT" });

    // An earlier sync of INBOX gave up.
    await sql`UPDATE mail.folders SET sync_status = 'degraded' WHERE id = ${inbox}::uuid`;
    const failing = await startWaitedSync(mailbox, "failing-sync");

    // A failed attempt with retries left keeps the command waiting, also in a degraded folder.
    failingStatus.add(mailbox.account);
    try {
      await expect(syncFolderTurn(inbox)).rejects.toThrow("Connection timed out");
    } finally {
      failingStatus.delete(mailbox.account);
    }
    expect(await checkTurn(mailbox)).toEqual(stillWaiting(mailbox));

    // Mail that Postgres cannot store fails the same way on every attempt, so the job gives up. That
    // ends the wait while Archive and Sent have not synced yet.
    const unstorable = store(mailbox.account, INBOX, {
      messageId: `<failing-unstorable-${suffix}@example.test>`,
      subject: "Re\u0000port",
      internalDate: new Date(),
    });
    expect(await syncFolderTurn(inbox)).toEqual({ delayMs: 15 * 60_000, input: { folderId: inbox } });
    expect(await checkTurn(mailbox)).toBeNull();
    expect(await commandOutcome(failing)).toMatchObject({ state: "failed", code: "SYNC_FAILED" });

    // A retry waits for a sync of its own instead of ending on the runs of the failed attempt.
    const retry = await createMailCommand({
      context,
      mailboxId: mailbox.mailboxId,
      input: { kind: "retry_command", commandId: failing, idempotencyKey: `failing-retry-${suffix}` },
      enqueue: false,
    });
    if (!retry.ok) throw new Error(JSON.stringify(retry.error));
    expect(await maintenanceTurn({ commandId: retry.data.id })).toBeNull();
    expect(await maintenanceTurn({ commandId: failing })).toBeNull();
    expect(await commandOutcome(failing)).toMatchObject({ state: "executing", result: { queuedFolders: 3 } });
    expect(await checkTurn(mailbox)).toEqual(stillWaiting(mailbox));
    folderOf(mailbox.account, INBOX).entries.delete(unstorable);
    await Promise.all([runFolderSyncJob(inbox), runFolderSyncJob(mailbox.folderId(ARCHIVE)), runFolderSyncJob(mailbox.folderId(SENT))]);
    expect(await checkTurn(mailbox)).toBeNull();
    expect(await commandOutcome(failing)).toEqual({ state: "confirmed", code: null, result: { queuedFolders: 3 } });
  }, 60_000);

  test("a waited sync fails once a folder's job gives up after the request, also on a batch that started before it or never reached the provider", async () => {
    await ensureHydrationRuntime();
    const mailbox = await connect("gave-up");
    const inbox = mailbox.folderId(INBOX);
    const archive = mailbox.folderId(ARCHIVE);

    // The request comes while a batch runs that then stops on mail Postgres cannot store.
    store(mailbox.account, INBOX, {
      messageId: `<gave-up-unstorable-${suffix}@example.test>`,
      subject: "Re\u0000port",
      internalDate: new Date(),
    });
    const late: { commandId?: string } = {};
    afterStatus = async (account, path) => {
      if (account !== mailbox.account || path !== INBOX) return;
      afterStatus = null;
      late.commandId = await startWaitedSync(mailbox, "gave-up-late", INBOX);
    };
    try {
      expect(await syncFolderTurn(inbox)).toEqual({ delayMs: 15 * 60_000, input: { folderId: inbox } });
    } finally {
      afterStatus = null;
    }
    expect(await checkTurn(mailbox)).toBeNull();
    expect(await commandOutcome(late.commandId!)).toMatchObject({ state: "failed", code: "SYNC_FAILED" });

    // No binding may read Archive any more, so its job fails before it records a run and gives up
    // after its last attempt. That ends a waited mailbox sync while INBOX and Sent have not synced.
    await sql`UPDATE mail.binding_folder_refs SET effective_rights = '{}' WHERE folder_id = ${archive}::uuid`;
    const commandId = await startWaitedSync(mailbox, "gave-up-unreadable");
    const failure = await runSyncFolderJob({
      input: { folderId: archive },
      heartbeat: async () => undefined,
      resubmit: () => undefined,
    }).then(
      () => null,
      (error: Error) => error,
    );
    expect(failure).toMatchObject({ code: "NO_SYNC_BINDING" });
    expect(await onSyncFolderJobError({ context: { input: { folderId: archive }, attempt: 4 }, error: failure! })).toEqual({
      action: "retry",
    });
    expect(await checkTurn(mailbox)).toEqual(stillWaiting(mailbox));
    expect(await onSyncFolderJobError({ context: { input: { folderId: archive }, attempt: 5 }, error: failure! })).toMatchObject({
      action: "dead_letter",
    });
    expect(await checkTurn(mailbox)).toBeNull();
    expect(await commandOutcome(commandId)).toMatchObject({ state: "failed", code: "SYNC_FAILED", result: { queuedFolders: 3 } });
  }, 60_000);

  test("a folder sync that gives up while the database cannot take its degraded mark is still logged and dead-lettered", async () => {
    const mailbox = await connect("gave-up-outage");
    const archive = mailbox.folderId(ARCHIVE);
    const status = async () =>
      (await sql<{ sync_status: string }[]>`SELECT sync_status FROM mail.folders WHERE id = ${archive}::uuid`)[0]?.sync_status;
    const errors = spyOn(console, "error").mockImplementation(() => {});
    // An open transaction holds the folder row, so the degraded mark waits as a write does while
    // the database is unavailable.
    let release = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let holding = () => {};
    const held = new Promise<void>((resolve) => {
      holding = resolve;
    });
    const lock = sql.begin(async (tx) => {
      await tx`SELECT id FROM mail.folders WHERE id = ${archive}::uuid FOR UPDATE`;
      holding();
      await released;
    });
    const failure = Object.assign(new Error("Connection to the database closed"), { code: "ERR_POSTGRES_CONNECTION_CLOSED" });
    let decision: Promise<unknown> | undefined;
    try {
      await held;
      decision = onSyncFolderJobError({ context: { input: { folderId: archive }, attempt: 5 }, error: failure });
      // The line is written while the mark still waits; before the fix it came only after the mark.
      await waitFor(
        async () =>
          errors.mock.calls.some(
            (call) =>
              call[1] === "Mail folder sync exhausted retries" &&
              JSON.stringify(call[2]) === JSON.stringify({ folderId: archive, attempt: 5, code: "ERR_POSTGRES_CONNECTION_CLOSED" }),
          ),
        "the exhausted-retries log line while the degraded mark waits",
        10_000,
      );
      expect(await status()).not.toBe("degraded");
    } finally {
      release();
      await lock;
      errors.mockRestore();
    }
    // Once the database takes the mark, the hook answers without throwing.
    expect(await decision).toEqual({ action: "dead_letter", reason: "Connection to the database closed" });
    expect(await status()).toBe("degraded");
    // A mark the database rejects, here for an ID it cannot cast, does not make the hook throw.
    expect(await onSyncFolderJobError({ context: { input: { folderId: "not-a-folder" }, attempt: 5 }, error: failure })).toEqual({
      action: "dead_letter",
      reason: "Connection to the database closed",
    });
  });

  test("a waited sync whose mailbox is paused meanwhile ends with the reason, like a request that finds it paused", async () => {
    const mailbox = await connect("paused");
    const commandId = await startWaitedSync(mailbox, "paused-sync");
    expect(await checkTurn(mailbox)).toEqual(stillWaiting(mailbox));

    const paused = await updateMailbox({ context, mailboxId: mailbox.mailboxId, syncEnabled: false });
    if (!paused.ok) throw new Error(JSON.stringify(paused.error));
    expect(await checkTurn(mailbox)).toBeNull();
    expect(await commandOutcome(commandId)).toEqual({
      state: "confirmed",
      code: null,
      result: { queuedFolders: 3, reason: "Mailbox transport is paused" },
    });
  }, 60_000);

  test("a sync that does not ask to wait is confirmed once its folder syncs are queued", async () => {
    const mailbox = await connect("unwaited");
    const mailboxSync = await requestSync(mailbox, "unwaited-sync", { wait: false });
    expect(await maintenanceTurn({ commandId: mailboxSync })).toBeNull();
    expect(await commandOutcome(mailboxSync)).toEqual({ state: "confirmed", code: null, result: { queuedFolders: 3 } });
    const folderSync = await requestSync(mailbox, "unwaited-folder-sync", { path: INBOX, wait: false });
    expect(await maintenanceTurn({ commandId: folderSync })).toBeNull();
    expect(await commandOutcome(folderSync)).toEqual({
      state: "confirmed",
      code: null,
      result: { folderId: mailbox.folderId(INBOX), queued: true },
    });
    // Nothing waits, so the mailbox's checker has nothing to do.
    expect(await checkTurn(mailbox)).toBeNull();
  }, 60_000);

  test("waited syncs of one mailbox share its checker, and each waits for a batch after its own request", async () => {
    const mailbox = await connect("shared-check");
    const inbox = mailbox.folderId(INBOX);
    const first = await startWaitedSync(mailbox, "shared-first", INBOX);
    await runFolderSyncJob(inbox);
    // Mail arrives and a second sync is requested after that batch started, so it does not count.
    const [lateMail] = deliver(mailbox, 1, "shared-late");
    const second = await startWaitedSync(mailbox, "shared-second", INBOX);

    // One turn of the checker ends the first request and keeps waiting for the second.
    expect(await checkTurn(mailbox)).toEqual(stillWaiting(mailbox));
    expect(await commandOutcome(first)).toMatchObject({ state: "confirmed", code: null });
    expect(await commandOutcome(second)).toMatchObject({ state: "executing" });

    await runFolderSyncJob(inbox);
    expect(await imported(mailbox, lateMail!)).toBe(true);
    expect(await checkTurn(mailbox)).toBeNull();
    expect(await commandOutcome(second)).toEqual({
      state: "confirmed",
      code: null,
      result: { folderId: inbox, queued: true },
    });
  }, 60_000);

  test("the mailbox's checker job ends its waiting syncs on its own", async () => {
    const mailbox = await connect("checker-job");
    await startMaintenanceRuntime();
    try {
      const mailboxSync = await startWaitedSync(mailbox, "checker-job-mailbox");
      const folderSync = await startWaitedSync(mailbox, "checker-job-folder", INBOX);
      await Promise.all([INBOX, ARCHIVE, SENT].map((path) => runFolderSyncJob(mailbox.folderId(path))));
      await waitFor(
        async () => (await commandOutcome(mailboxSync)).state !== "executing" && (await commandOutcome(folderSync)).state !== "executing",
        "the checker to end both syncs",
        15_000,
      );
      expect(await commandOutcome(mailboxSync)).toMatchObject({ state: "confirmed", code: null });
      expect(await commandOutcome(folderSync)).toMatchObject({ state: "confirmed", code: null });
    } finally {
      await stopMaintenanceRuntime();
    }
  }, 60_000);

  test("the commands-due schedule starts a missing checker and leaves a waiting sync to it instead of running it anew", async () => {
    const mailbox = await connect("away");
    // No maintenance worker runs, so the two requests wait without a checker.
    const synced = await startWaitedSync(mailbox, "away-synced", INBOX);
    const expired = await startWaitedSync(mailbox, "away-expired", SENT);
    await runFolderSyncJob(mailbox.folderId(INBOX));
    // The workers were away for longer than a request counts.
    await sql`
      UPDATE mail.commands
      SET
        started_at = now() - (${FOLDER_SYNC_REQUEST_MS + 60_000}::int * interval '1 millisecond'),
        worker_heartbeat_at = now() - (${FOLDER_SYNC_REQUEST_MS + 60_000}::int * interval '1 millisecond')
      WHERE id = ${expired}::uuid
    `;
    await startMaintenanceRuntime();
    try {
      await submitDueMaintenanceCommands();
      await waitFor(
        async () => (await commandOutcome(synced)).state !== "executing" && (await commandOutcome(expired)).state !== "executing",
        "the checker to end both syncs",
        15_000,
      );
      expect(await commandOutcome(synced)).toMatchObject({ state: "confirmed", code: null });
      // Run anew, the request would have waited again for a sync of Sent.
      expect(await commandOutcome(expired)).toMatchObject({ state: "failed", code: "SYNC_TIMEOUT" });
    } finally {
      await stopMaintenanceRuntime();
    }
  }, 60_000);

  test("a folder sync keeps its turn between its batches, so a command that asks in between waits for it", async () => {
    // On a CONDSTORE server with this UID history, new mail also brings five flag windows to check,
    // one batch each.
    const mailbox = await connect("sync-turn", { condstore: true, firstInboxUid: 20_001 });
    const folderId = mailbox.folderId(INBOX);
    const [newMail] = deliver(mailbox, 1, "sync-turn");
    let batch = await syncFolderBatch(folderId, async () => undefined);
    expect(batch.hasMore).toBe(true);

    // The mailbox's command job asks between two batches of the sync, while nobody holds the lease.
    const takeCommandTurn = () =>
      acquireProviderLease({
        resource: mailbox.remoteResourceId,
        waiter: `commands:${mailbox.mailboxId}`,
        priority: "command",
        ttlMs: MAIL_PROVIDER_OPERATION_LEASE_MS,
      });
    let command = await takeCommandTurn();
    if (command.lock) await releaseProviderLease(command.lock);
    expect(command.lock).toBeNull();

    // Each next batch gets the lease at once; a batch that found it busy would throw SYNC_BUSY.
    for (let turn = 0; batch.hasMore && turn < 20; turn += 1) {
      batch = await syncFolderBatch(folderId, async () => undefined, batch.syncPending ? "sync" : "background");
    }
    expect(batch.hasMore).toBe(false);
    expect(await imported(mailbox, newMail!)).toBe(true);

    // Then the command takes its turn.
    for (let turn = 0; !command.lock && turn < 10; turn += 1) {
      await Bun.sleep(command.retryAfterMs);
      command = await takeCommandTurn();
    }
    expect(command.lock).not.toBeNull();
    if (command.lock) await releaseProviderLease(command.lock);
  });

  test("a sync requested while a folder's last batch runs keeps the turn for its own batch, so a command that asks in between waits for it", async () => {
    await ensureHydrationRuntime();
    const mailbox = await connect("request-turn");
    const inbox = mailbox.folderId(INBOX);
    let lateId = "";
    // The request arrives after the running batch checked the folder, so it needs its own batch.
    afterStatus = async (account, path) => {
      if (account !== mailbox.account || path !== INBOX) return;
      afterStatus = null;
      lateId = deliver(mailbox, 1, "request-turn")[0]!;
      await enqueueFolderSync(inbox);
    };
    let continuation: { delayMs: number; input: SyncFolderJobInput } | null;
    try {
      continuation = await syncFolderTurn(inbox);
    } finally {
      afterStatus = null;
    }
    expect(continuation).toEqual({ delayMs: 0, input: { folderId: inbox, remoteResourceId: mailbox.remoteResourceId } });

    const takeCommandTurn = () =>
      acquireProviderLease({
        resource: mailbox.remoteResourceId,
        waiter: `commands:${mailbox.mailboxId}`,
        priority: "command",
        ttlMs: MAIL_PROVIDER_OPERATION_LEASE_MS,
      });
    let command = await takeCommandTurn();
    if (command.lock) await releaseProviderLease(command.lock);
    expect(command.lock).toBeNull();

    // Run the continuation once: finding the lease busy would resubmit with a delay.
    const turnResult: { next: { delayMs: number; input: SyncFolderJobInput } | null } = { next: null };
    await runSyncFolderJob({
      input: continuation!.input,
      heartbeat: async () => undefined,
      resubmit: (resubmit) => {
        turnResult.next = { delayMs: resubmit?.delayMs ?? 0, input: resubmit?.input ?? continuation!.input };
      },
    });
    expect(turnResult.next).toBeNull();
    expect(await imported(mailbox, lateId)).toBe(true);

    for (let turn = 0; !command.lock && turn < 10; turn += 1) {
      await Bun.sleep(command.retryAfterMs);
      command = await takeCommandTurn();
    }
    expect(command.lock).not.toBeNull();
    if (command.lock) await releaseProviderLease(command.lock);
  });

  test("a body batch ends its turn for a folder sync or command that starts waiting, not for background work of its rank", async () => {
    for (const priority of ["sync", "command"] as const) {
      const resource = crypto.randomUUID();
      const turn = await acquireProviderLease({
        resource,
        waiter: "body-batch",
        priority: "background",
        ttlMs: MAIL_PROVIDER_OPERATION_LEASE_MS,
      });
      expect(turn.lock).not.toBeNull();
      if (!turn.lock) throw new Error("The body batch did not take the provider lease");
      try {
        expect(await providerLeaseWaitedFor(turn)).toBe(false);
        if (priority === "sync") {
          // A later background waiter has no head start over the body batch.
          const background = await acquireProviderLease({
            resource,
            waiter: "backfill",
            priority: "background",
            ttlMs: MAIL_PROVIDER_OPERATION_LEASE_MS,
          });
          try {
            expect(background.lock).toBeNull();
            expect(await providerLeaseWaitedFor(turn)).toBe(false);
          } finally {
            if (background.lock) await releaseProviderLease(background.lock);
          }
        }
        const waiter = await acquireProviderLease({ resource, waiter: priority, priority, ttlMs: MAIL_PROVIDER_OPERATION_LEASE_MS });
        try {
          expect(waiter.lock).toBeNull();
          expect(await providerLeaseWaitedFor(turn)).toBe(true);
        } finally {
          if (waiter.lock) await releaseProviderLease(waiter.lock);
        }
      } finally {
        await releaseProviderLease(turn.lock);
      }
    }
  });

  test("a waiter that comes back late does not keep a free provider lease from the others and keeps its place", async () => {
    const resource = crypto.randomUUID();
    const take = (waiter: string, priority: "sync" | "command") =>
      acquireProviderLease({ resource, waiter, priority, ttlMs: MAIL_PROVIDER_OPERATION_LEASE_MS });
    const held = await mailProviderOperationMutex().acquire({ resource, ttlMs: MAIL_PROVIDER_OPERATION_LEASE_MS });
    expect(held).not.toBeNull();
    // A folder sync is next in line, but its job does not come back for a long time.
    expect((await take("late-sync", "sync")).lock).toBeNull();
    const startedAt = performance.now();
    let command = await take("waiting-command", "command");
    expect(command.lock).toBeNull();
    await mailProviderOperationMutex().release(held!);

    // The command keeps trying when it is told to and gets the free lease once the sync is overdue.
    while (!command.lock) {
      await Bun.sleep(command.retryAfterMs);
      command = await take("waiting-command", "command");
    }
    expect(performance.now() - startedAt).toBeLessThan(6_000);

    // Away for longer than ten seconds, the folder sync still goes before a later one.
    await Bun.sleep(Math.max(0, 11_000 - (performance.now() - startedAt)));
    expect((await take("later-sync", "sync")).lock).toBeNull();
    await mailProviderOperationMutex().release(command.lock);
    const back = await take("late-sync", "sync");
    expect(back.lock).not.toBeNull();
    await mailProviderOperationMutex().release(back.lock!);
  }, 30_000);

  test("folder rediscovery from Mail settings waits for its turn on a busy provider lease instead of backing off", async () => {
    const mailbox = await connect("rediscovery");
    const held = await mailProviderOperationMutex().acquire({
      resource: mailbox.remoteResourceId,
      ttlMs: MAIL_PROVIDER_OPERATION_LEASE_MS,
    });
    expect(held).not.toBeNull();
    const command = await createMailCommand({
      context,
      mailboxId: mailbox.mailboxId,
      input: { kind: "discover_folders", bindingId: mailbox.bindingId, idempotencyKey: `rediscovery-${suffix}` },
      enqueue: false,
    });
    if (!command.ok) throw new Error(JSON.stringify(command.error));
    const input = { commandId: command.data.id, continuationAttempt: 3 };
    type Resubmitted = { delayMs: number; input?: MaintenanceJobInput };
    const runJob = async (): Promise<Resubmitted | null> => {
      let resubmitted: Resubmitted | null = null;
      await runMaintenanceJob({
        input,
        attempt: 1,
        heartbeat: async () => undefined,
        resubmit: (options) => {
          resubmitted = { delayMs: options?.delayMs ?? 0, input: options?.input };
        },
      });
      return resubmitted;
    };

    // Busy: the job tries again when the lease line says, and waiting is not a failed attempt.
    const busy = await runJob();
    expect(busy?.delayMs).toBeLessThanOrEqual(4_500);
    expect(busy?.input).toBeUndefined();
    const [queued] = await sql<{ state: string; last_error_code: string }[]>`
      SELECT state, last_error_code FROM mail.commands WHERE id = ${command.data.id}::uuid
    `;
    expect(queued).toEqual({ state: "queued", last_error_code: "SYNC_BUSY" });

    await mailProviderOperationMutex().release(held!);
    const verify = spyOn(imapSmtpConnector, "verify").mockResolvedValue(verification(mailbox.account, false));
    const discover = spyOn(imapSmtpConnector, "discoverFolders").mockImplementation(async () => remoteFolders(mailbox.account));
    try {
      expect(await runJob()).toBeNull();
    } finally {
      discover.mockRestore();
      verify.mockRestore();
    }
    const [done] = await sql<{ state: string }[]>`SELECT state FROM mail.commands WHERE id = ${command.data.id}::uuid`;
    expect(done?.state).toBe("confirmed");
  }, 60_000);

  test("a mailbox's command job looks once more for new commands before it ends", async () => {
    const mailbox = await connect("idle");
    const runTurn = async (idle: boolean): Promise<{ delayMs: number; input?: unknown } | null> => {
      let resubmitted: { delayMs: number; input?: unknown } | null = null;
      await runMailboxCommandsJob({
        input: { mailboxId: mailbox.mailboxId, idle },
        heartbeat: async () => undefined,
        resubmit: (options) => {
          resubmitted = { delayMs: options?.delayMs ?? 0, input: options?.input };
        },
      });
      return resubmitted;
    };
    expect(await runTurn(false)).toEqual({ delayMs: 2_000, input: { mailboxId: mailbox.mailboxId, idle: true } });
    expect(await runTurn(true)).toBeNull();
  }, 60_000);

  test("a mailbox's command job that a stopping worker has received but not begun still runs, once and in order", async () => {
    const mailbox = await connect("stop-received");
    const [first, second, third] = await deliverAndSync(mailbox, 3, "stop-received");
    // One destination for each message the server moved, in order.
    const moved = () => moveSets.filter((entry) => entry.label === "stop-received").flatMap(({ to, uids }) => Array<string>(uids).fill(to));
    const stopped = Promise.withResolvers<void>();
    const release = atDelivery(
      getProcessNats(),
      (message) => message.string().includes(mailbox.mailboxId),
      () => stopped.resolve(stopCommandWorkers()),
    );
    let queued: string[];
    try {
      // Workers that start now stop in the tick in which they receive this mailbox's job.
      await stopCommandWorkers();
      await startCommandWorkers();
      queued = [
        ...(await queueMoves(mailbox, [first!], "stop-received-first", { enqueue: false })),
        ...(await queueMoves(mailbox, [second!], "stop-received-second", { to: SENT })),
      ];
      await stopped.promise;
    } finally {
      release();
      await startCommandWorkers();
    }

    // The next change does not wait until NATS delivers the received job again, which takes three minutes.
    queued.push(...(await queueMoves(mailbox, [third!], "stop-received-third", { to: SENT })));
    await waitFor(async () => (await confirmed(queued)) === 3, "the mailbox's changes after the restart", 10_000);
    // Moves to the same folder that wait together may share one set.
    expect(moved()).toEqual([ARCHIVE, SENT, SENT]);
  }, 60_000);

  test("mailboxes of a provider host that stops answering hold back no other mailbox's sync, also when they try the host again", async () => {
    const onDeadHost: Mailbox[] = [];
    for (let index = 0; index < MAIL_PROVIDER_JOB_CONCURRENCY; index += 1) onDeadHost.push(await connect(`dead-host-${index}`));
    const healthy = await connect("beside-dead-host");
    const deadFolders = onDeadHost.flatMap((mailbox) => [INBOX, ARCHIVE, SENT].map((path) => mailbox.folderId(path)));
    for (const mailbox of onDeadHost) unreachable.add(mailbox.account);
    const worker = syncFolderWorker();
    // New mail of the healthy mailbox arrives with one batch, without waiting for a place that a
    // connection attempt to the dead host holds.
    const syncHealthy = async (label: string): Promise<void> => {
      const [newMail] = deliver(healthy, 1, label);
      const startedAt = performance.now();
      await worker.submit(healthy.folderId(INBOX));
      expect(performance.now() - startedAt).toBeLessThan(UNREACHABLE_TIMEOUT_MS / 2);
      expect(await imported(healthy, newMail!)).toBe(true);
    };
    try {
      // Every mailbox on the host runs into the connection timeout once.
      for (const folderId of deadFolders) void worker.submit(folderId);
      const resourceIds = onDeadHost.map((mailbox) => mailbox.remoteResourceId);
      await waitFor(
        async () => {
          const [timedOut] = await sql<{ count: number }[]>`
            SELECT count(DISTINCT remote_resource_id)::int AS count FROM mail.sync_runs
            WHERE remote_resource_id IN ${sql(resourceIds)} AND error_code = 'CONNECT_TIMEOUT'
          `;
          return timedOut?.count === onDeadHost.length;
        },
        "every mailbox on the dead host to time out",
        4 * UNREACHABLE_TIMEOUT_MS,
      );

      // Syncs queued while the mailboxes pause, such as a push's, end at once without connecting
      // and without holding a place.
      const attemptsBefore = unreachableAttempts.length;
      await Promise.all(deadFolders.map((folderId) => worker.submit(folderId)));
      await syncHealthy("during-pause");
      expect(unreachableAttempts.length).toBe(attemptsBefore);

      // After their pauses, the next scheduled syncs try the host again, one mailbox at a time.
      // The test ends each pause instead of waiting for it: the breaker keeps the window it
      // remembers, as when its time has passed.
      mostUnreachableWaiting = 0;
      for (const resource of resourceIds) {
        await redis.send("HSET", [`mail:provider-lease-line:{${resource}}:breaker`, "until", String(Date.now() - 1)]);
      }
      for (const folderId of deadFolders) void worker.submit(folderId);
      await waitFor(
        async () => unreachableAttempts.length > attemptsBefore,
        "a sync to try the dead host again",
        2 * UNREACHABLE_TIMEOUT_MS,
      );
      await syncHealthy("during-probes");
      await waitFor(
        async () => unreachableAttempts.length > attemptsBefore + 1,
        "a sync of another mailbox to try the dead host",
        3 * UNREACHABLE_TIMEOUT_MS,
      );
      expect(mostUnreachableWaiting).toBe(1);
    } finally {
      for (const mailbox of onDeadHost) unreachable.delete(mailbox.account);
      await worker.stop();
      // This test runs no minute scheduler, whose wake a line needs when the jobs ahead in it never
      // come back, as the stopped worker's jobs do not. Removing their entries stands in for that
      // wake, so the recovery below shows what a push does, not how long the scheduler takes.
      // Their breakers stay as they are.
      for (const mailbox of onDeadHost) {
        await redis.send(
          "DEL",
          ["places", "present", "priorities", "turn", "parked", "woken", "entered"].map(
            (key) => `mail:provider-lease-line:{${mailbox.remoteResourceId}}:${key}`,
          ),
        );
      }
    }

    // IMAP push reaches the host again during a pause: it closes the breaker, and the sync it
    // queues runs at once instead of after the pause.
    const recovered = onDeadHost[0]!;
    expect(await recordProviderFailure(recovered.remoteResourceId, connectTimeout())).toBeGreaterThanOrEqual(15_000);
    const [afterOutage] = deliver(recovered, 1, "after-outage");
    const recovery = syncFolderWorker();
    try {
      await recovery.submit(recovered.folderId(INBOX));
      expect(await imported(recovered, afterOutage!)).toBe(false);
      await recordProviderReachable(recovered.remoteResourceId);
      const reachableAt = performance.now();
      await recovery.submit(recovered.folderId(INBOX));
      expect(performance.now() - reachableAt).toBeLessThan(6_000);
      expect(await imported(recovered, afterOutage!)).toBe(true);
    } finally {
      await recovery.stop();
    }
  }, 90_000);

  test("a mailbox that may probe its provider parks no waiter, and a provider that answers again wakes the waiter parked before", async () => {
    const resource = crypto.randomUUID();
    const breaker = `mail:provider-lease-line:{${resource}}:breaker`;
    const ask = (waiter: string, park?: boolean) =>
      acquireProviderLease({
        resource,
        waiter,
        priority: "sync",
        ttlMs: MAIL_PROVIDER_OPERATION_LEASE_MS,
        ...(park ? { park: () => JSON.stringify({ folderId: waiter }) } : {}),
      });
    const woken: string[] = [];
    const productionWaker = onParkedProviderWaiterWake(async (waiter) => {
      woken.push(waiter);
    });
    // Work that holds the lease without a turn in line, such as a lifecycle change.
    const holder = await mailProviderOperationMutex().acquire({ resource, ttlMs: MAIL_PROVIDER_OPERATION_LEASE_MS });
    if (!holder) throw new Error("The test could not take the provider lease");
    try {
      // The breaker's window ended: the waiter next in line may probe the provider. It finds the
      // lease held and keeps asking; the folder sync behind it asks again too instead of parking.
      // Parked, it would later take the lease on the breaker state it saw before it parked, and
      // its failed try would free this process's probe for another mailbox.
      await redis.send("HSET", [breaker, "window", "15000", "until", String(Date.now() - 1)]);
      expect(await ask("commands:first")).toMatchObject({ lock: null });
      expect(await ask("sync-folder:behind", true)).toMatchObject({ lock: null, parked: false });

      // Without a breaker, a folder sync that finds the lease held parks.
      await redis.send("DEL", [breaker]);
      // The waiters that asked before have gone, as jobs that ended.
      for (const key of ["places", "present"]) {
        await redis.send("ZREM", [`mail:provider-lease-line:{${resource}}:${key}`, "commands:first", "sync-folder:behind"]);
      }
      expect(await ask("sync-folder:parked", true)).toMatchObject({ lock: null, parked: true });
      // The provider stops answering, and the lease ends without a release that wakes it.
      await recordProviderFailure(resource, connectTimeout());
      await mailProviderOperationMutex().release(holder);
      expect(woken).toEqual([]);
      // IMAP push reaches the provider again: the parked waiter goes on now, not with the scheduler.
      await recordProviderReachable(resource);
      expect(woken).toEqual(["sync-folder:parked"]);

      // A waiter that entered the line before the breaker opened does not park after it: no
      // release may end that wait. Here the breaker opens between its ask and its parking.
      const late = await mailProviderOperationMutex().acquire({ resource, ttlMs: MAIL_PROVIDER_OPERATION_LEASE_MS });
      if (!late) throw new Error("The test could not take the provider lease again");
      try {
        const opened = await acquireProviderLease({
          resource,
          waiter: "sync-folder:late",
          priority: "sync",
          ttlMs: MAIL_PROVIDER_OPERATION_LEASE_MS,
          park: (left) => {
            // Sent on the same connection before the parking, so Valkey runs it first.
            void redis.send("HSET", [breaker, "window", "15000", "until", String(Date.now() + 15_000)]);
            return JSON.stringify({ folderId: "late", left });
          },
        });
        expect(opened).toMatchObject({ lock: null, parked: false });
      } finally {
        await mailProviderOperationMutex()
          .release(late)
          .catch(() => false);
      }
    } finally {
      onParkedProviderWaiterWake(productionWaker);
      await mailProviderOperationMutex()
        .release(holder)
        .catch(() => false);
      await redis.send(
        "DEL",
        ["places", "present", "priorities", "turn", "parked", "woken", "breaker", "entered"].map(
          (key) => `mail:provider-lease-line:{${resource}}:${key}`,
        ),
      );
    }
  });

  test("the provider breaker pauses for one connection timeout, doubles up to fifteen minutes, and its waiters notice when the provider answers", async () => {
    const resource = crypto.randomUUID();
    const take = (waiter = "first") =>
      acquireProviderLease({ resource, waiter, priority: "sync", ttlMs: MAIL_PROVIDER_OPERATION_LEASE_MS });
    // A refused command and a dropped connection fail fast and open nothing.
    expect(await recordProviderFailure(resource, Object.assign(new Error("Mailbox does not exist"), { responseStatus: "NO" }))).toBeNull();
    expect(
      await recordProviderFailure(resource, Object.assign(new Error("Connection not available"), { code: "NoConnection" })),
    ).toBeNull();
    const free = await take();
    expect(free.lock).not.toBeNull();
    await releaseProviderLease(free.lock!);

    // Before, the window stopped growing at one minute, so a server that drops every connection
    // attempt was tried again every minute for as long as it stayed unreachable.
    for (const windowMs of [15_000, 30_000, 60_000, 120_000, 240_000, 480_000, 900_000, 900_000]) {
      // Up to a quarter of the window is added at random.
      const pauseMs = await recordProviderFailure(resource, connectTimeout());
      expect(pauseMs).toBeGreaterThanOrEqual(windowMs);
      expect(pauseMs).toBeLessThanOrEqual(windowMs * 1.25);
      expect(await providerBreakerOpenForMs(resource)).toBeGreaterThan(windowMs - 1_000);
      const turn = await take();
      expect(turn.lock).toBeNull();
      // The turn says the provider is unreachable, not busy, and for how long.
      if (turn.lock === null) expect(turn.unreachableForMs).toBeGreaterThan(windowMs - 1_000);
      // A waiter that keeps waiting asks again within the lease line's longest retry, not only when the pause ends.
      expect(turn.retryAfterMs).toBeLessThanOrEqual(4_500);
    }

    // Once the provider answers again, the waiter takes the lease at its next try, and the next
    // timeout pauses for one connection timeout again.
    await recordProviderReachable(resource);
    expect(await providerBreakerOpenForMs(resource)).toBe(0);
    const reachable = await take();
    expect(reachable.lock).not.toBeNull();
    await releaseProviderLease(reachable.lock!);
    expect(await recordProviderFailure(resource, connectTimeout())).toBeLessThanOrEqual(15_000 * 1.25);
    await recordProviderReachable(resource);
  });
});
