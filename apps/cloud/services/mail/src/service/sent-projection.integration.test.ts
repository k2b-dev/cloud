import { afterAll, beforeAll, expect, setSystemTime, spyOn, test } from "bun:test";
import { Readable, Writable } from "node:stream";
import { createSql, sql } from "@k2b/cloud";
import { serviceAccountCredentials, serviceAccounts } from "@k2b/cloud/services";
import { useRegisteredTestApp } from "@k2b/cloud/services/identity/application.test-fixture";
import { toPgUuidArray } from "@k2b/cloud/services/postgres";
import { SharedTextBoundaryError } from "@k2b/cloud/shared-text";
import { ConflictError } from "@k2b/sync";
import { type FetchMessageObject, ImapFlow, type MessageAddressObject } from "imapflow";
import { type AddressObject, simpleParser } from "mailparser";
import * as Y from "yjs";
import { z } from "zod";
import { withAdminOAuth } from "../../../../../../scripts/fixtures/admin-oauth";
import { uniqueCallerAddress } from "../../../../../../scripts/fixtures/caller-address";
import { capabilityHttp } from "../../../../../../scripts/fixtures/capability-http";
import { personalApiKeys, signedInLimit } from "../../../../../../scripts/fixtures/personal-api-keys";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { bindTransactionPoolGuard } from "../../../../../../scripts/fixtures/transaction-pool-guard";
import "../../../../../../scripts/fixtures/authorization-preload";
import { reviewedDraftContentHash } from "../../test/fixtures/send-content";
import { logoPng } from "../../test/mailbox-logo-fixtures";
import mailApi from "../api";
import { mailCapabilities } from "../capabilities";
import { type ConnectorVerification, mailCommandSchema, type RemoteFolder, unavailableProviderLimitSnapshot } from "../contracts";
import { createDraftRevisionUpdate } from "../lib/draft-document";
import { newShortId } from "../lib/short-id";
import { grantMailboxAccess } from "./access";
import type { MailRequestContext } from "./auth";
import { rediscoverProviderBinding } from "./bindings";
import { sha256Json } from "./canonical";
import { executeOutboxSubmission, executeOutboxSubmissionWithHeartbeat, recoverStaleExecutions } from "./command-runtime";
import { createActorCommand, createMailCommand } from "./commands";
import {
  archiveComposeTemplate,
  createComposeTemplate,
  previewComposeDraft,
  removeMailboxComposeLogo,
  updateMailboxComposeLogo,
} from "./compose-templates";
import { imapSmtpConnector } from "./connectors";
import { mapFetchedEnvelope } from "./connectors/imap-smtp";
import { mergeConversations } from "./conversations";
import { pruneDraftDocumentLog } from "./draft-document-log";
import { withDraftDocumentReplacement } from "./draft-document-replacement";
import { mailDraftRoom } from "./draft-document-room";
import { retryPendingDraftSendCloses } from "./draft-document-send";
import { draftDocumentSnapshotStore } from "./draft-document-snapshots";
import { DRAFT_DOCUMENT_ACCESS_REFRESH_MS } from "./draft-document-socket-sql";
import { acceptDraftDocumentUpdate, mailDraftDocumentLog, readDraftDocument } from "./draft-documents";
import {
  enqueueDraftProjectionSnapshot,
  processImportSnapshot,
  queueDraftProjectionInTransaction,
  startDraftProjectionRuntime,
  stopDraftProjectionRuntime,
  submitDueDraftProjectionWork,
} from "./draft-provider-projection";
import { appendDraftAttachmentUpload, createDraftAttachmentUpload, finalizeDraftAttachmentUpload } from "./draft-uploads";
import * as draftValidation from "./draft-validation";
import { createDraft, discardDraft, getDraft, materializeDraftSeed, prepareDraftSeed, updateDraft } from "./drafts";
import { setFolderRole } from "./folders";
import { pauseDeletedMailboxExecution } from "./mailbox-lifecycle";
import { deleteUnusedMailboxLogoVersions, loadInlineLogoContent } from "./mailbox-logos";
import { createMailbox, deleteMailbox, restoreMailbox, updateMailbox } from "./mailboxes";
import { executeMaintenanceCommand } from "./maintenance-runtime";
import { createBlobReadable } from "./message-blobs";
import { listConversations, listFolders } from "./messages";
import { OUTBOX_MAX_ATTEMPTS } from "./outbound-delivery";
import { outboundDraftSnapshotSchema } from "./outbound-mime";
import { createProviderConnection } from "./provider-connections";
import * as replyBox from "./reply-draft-box";
import { cancelScheduledSend, cancelSendCommand, getDraftDelivery, getScheduledSend } from "./scheduled-sends";
import { verifySenderIdentity } from "./sender-identities";
import { enqueueFolderReconciliation, hydrateMessageBatch, ingestEnvelope, syncFolderBatch } from "./sync-runtime";
import { loadMailboxPageData, resolveWorkspaceRequest } from "./workspace";

// Keep the real connector operations for tests that fake only the wire transport.
const realAppendSource = imapSmtpConnector.appendSource;
const realFindMessageById = imapSmtpConnector.findMessageById;

const markComposeTemplateSegment = (source: string): string => `\u2063${source}\u2064`;

const suite = suiteFor("database", "nats", "valkey");

const OWNER = "owner@example.test";
const CUSTOMER = "customer@example.test";
const INBOX = "INBOX";
const SENT = "[Gmail]/Sent Mail";
const ALL = "[Gmail]/All Mail";
const DRAFTS = "[Gmail]/Drafts";
const FOLDER_RIGHTS = ["read", "write_flags", "insert", "move", "delete_messages"];

type ProviderKind = "gmail" | "imap";

type StoredMessage = {
  id: string;
  threadId: string;
  source: Buffer;
  messageId: string | null;
  internalDate: Date;
  flags: Map<string, Set<string>>;
};

type StoredFolder = { path: string; uidValidity: string; nextUid: number; entries: Map<number, StoredMessage> };

const readAll = async (stream: Readable): Promise<Buffer> => {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks);
};

const imapAddresses = (value: AddressObject | AddressObject[] | undefined): MessageAddressObject[] =>
  (Array.isArray(value) ? value : value ? [value] : [])
    .flatMap((entry) => entry.value)
    .map((entry) => ({ name: entry.name || undefined, address: entry.address }));

/**
 * An in-memory IMAP account. `gmail` behaves like Gmail: an SMTP submission is stored in
 * [Gmail]/Sent Mail, every message is also listed in [Gmail]/All Mail with the same
 * X-GM-MSGID, and deleting a draft removes it everywhere. `imap` stores nothing on submission.
 */
const createProvider = (kind: ProviderKind) => {
  const folders = new Map<string, StoredFolder>();
  let sequence = 0;
  const paths = kind === "gmail" ? [INBOX, SENT, ALL, DRAFTS] : [INBOX, "Sent", "Drafts"];
  for (const [index, path] of paths.entries())
    folders.set(path, { path, uidValidity: String(100 + index), nextUid: 1, entries: new Map() });
  const sentPath = kind === "gmail" ? SENT : "Sent";
  const draftsPath = kind === "gmail" ? DRAFTS : "Drafts";
  const appends: string[] = [];
  // Messages the provider stored but its search does not return yet, like Gmail right after SMTP.
  const unindexed = new Set<StoredMessage>();
  let indexNewMessagesLate = false;
  // Gmail stores what its own SMTP server sends; a mailbox can also send through another server.
  let storeSubmissions = kind === "gmail";
  // Searches that fail once the next SMTP submission went through, like a dropped IMAP connection.
  let searchFailuresAfterSubmission = 0;
  let failingSearches = 0;
  let searchFailureCode = "ECONNRESET";
  // The next SMTP submission fails: before the server received the message, or after it stored it.
  let submissionFailure: { error: Error; afterTransfer: boolean } | null = null;
  let duringNextSubmission: (() => Promise<void>) | null = null;
  let submissions = 0;
  let searches = 0;
  let sentLookups = 0;
  // Recipients the SMTP server refuses at RCPT while it accepts the others.
  const refusedRecipients = new Set<string>();
  // Runs while the next append to the Drafts folder is in flight, before the server stores the message.
  let duringNextDraftAppend: ((source: Buffer) => Promise<void>) | null = null;
  // Runs when the next status of the Drafts folder is read, as a draft export does right before it appends.
  let duringNextDraftsStatus: (() => Promise<void>) | null = null;

  const folder = (path: string): StoredFolder => {
    const found = folders.get(path);
    if (!found) throw Object.assign(new Error(`No folder ${path}`), { responseStatus: "NO" });
    return found;
  };
  const place = (message: StoredMessage, path: string, flags: string[]): number => {
    const target = folder(path);
    const uid = target.nextUid++;
    target.entries.set(uid, message);
    message.flags.set(path, new Set(flags));
    return uid;
  };
  const remove = (message: StoredMessage, path: string): void => {
    const target = folder(path);
    for (const [uid, entry] of target.entries) if (entry === message) target.entries.delete(uid);
    message.flags.delete(path);
  };
  const store = async (
    source: Buffer,
    path: string,
    flags: string[],
    internalDate = new Date(),
  ): Promise<{ message: StoredMessage; uid: number }> => {
    const parsed = await simpleParser(source);
    const parent = parsed.inReplyTo
      ? [...folders.values()].flatMap((entry) => [...entry.entries.values()]).find((entry) => entry.messageId === parsed.inReplyTo)
      : undefined;
    sequence += 1;
    const message: StoredMessage = {
      id: String(9_000_000 + sequence),
      threadId: parent?.threadId ?? String(8_000_000 + sequence),
      source,
      messageId: parsed.messageId ?? null,
      internalDate,
      flags: new Map(),
    };
    const uid = place(message, path, flags);
    if (kind === "gmail" && path !== ALL) place(message, ALL, flags);
    if (indexNewMessagesLate) unindexed.add(message);
    return { message, uid };
  };
  const labelsFor = (message: StoredMessage): string[] => {
    const labels: string[] = [];
    if (message.flags.has(INBOX)) labels.push("\\Inbox");
    if (message.flags.has(sentPath)) labels.push("\\Sent");
    if (message.flags.has(draftsPath)) labels.push("\\Draft");
    return labels;
  };
  const fetchObject = async (path: string, uid: number, message: StoredMessage): Promise<FetchMessageObject> => {
    const parsed = await simpleParser(message.source);
    const headerEnd = message.source.indexOf("\r\n\r\n");
    return {
      seq: uid,
      uid,
      flags: new Set(message.flags.get(path) ?? []),
      emailId: kind === "gmail" ? message.id : undefined,
      threadId: kind === "gmail" ? message.threadId : undefined,
      labels: kind === "gmail" ? new Set(labelsFor(message)) : undefined,
      internalDate: message.internalDate,
      size: message.source.byteLength,
      headers: message.source.subarray(0, headerEnd + 4),
      envelope: {
        date: parsed.date,
        subject: parsed.subject,
        messageId: parsed.messageId,
        inReplyTo: parsed.inReplyTo,
        from: imapAddresses(parsed.from),
        sender: imapAddresses(parsed.from),
        replyTo: imapAddresses(parsed.replyTo),
        to: imapAddresses(parsed.to),
        cc: imapAddresses(parsed.cc),
        bcc: imapAddresses(parsed.bcc),
      },
    } as FetchMessageObject;
  };

  const append: typeof imapSmtpConnector.appendSource = async (_config, path, source, _length, flags, internalDate) => {
    appends.push(path);
    const bytes = await readAll(source);
    const during = path === draftsPath ? duringNextDraftAppend : null;
    if (during) {
      duringNextDraftAppend = null;
      await during(bytes);
    }
    const stored = await store(bytes, path, flags ?? [], internalDate ?? undefined);
    return { uidValidity: folder(path).uidValidity, uid: stored.uid };
  };
  const find: typeof imapSmtpConnector.findMessageById = async (_config, path, messageId) => {
    searches += 1;
    if (path === sentPath) sentLookups += 1;
    if (failingSearches > 0) {
      failingSearches -= 1;
      throw Object.assign(new Error("Connection failed"), { code: searchFailureCode });
    }
    return [...folder(path).entries.entries()]
      .filter(([, message]) => !unindexed.has(message) && message.messageId?.toLowerCase() === messageId.trim().toLowerCase())
      .map(([uid]) => uid)
      .sort((left, right) => left - right);
  };

  const spies = [
    spyOn(imapSmtpConnector, "getFolderStatus").mockImplementation(async (_config, path) => {
      const during = path === draftsPath ? duringNextDraftsStatus : null;
      if (during) {
        duringNextDraftsStatus = null;
        await during();
      }
      const target = folder(path);
      return { uidValidity: target.uidValidity, uidNext: target.nextUid, highestModseq: null, messages: target.entries.size };
    }),
    spyOn(imapSmtpConnector, "fetchEnvelopeBatch").mockImplementation(async (_config, request) => {
      const target = folder(request.folderPath);
      const low = request.lowUid ?? 1;
      const uids = [...target.entries.keys()]
        .filter((uid) => (request.uids ? request.uids.includes(uid) : uid >= low && uid <= request.highUid))
        .sort((left, right) => right - left);
      const selected = uids.slice(0, request.limit);
      const remaining = uids.slice(request.limit);
      const messages = await Promise.all(
        selected.map(async (uid) => mapFetchedEnvelope(await fetchObject(request.folderPath, uid, target.entries.get(uid)!), request)),
      );
      return { messages, nextHighUid: remaining.length > 0 ? remaining[0]! : null };
    }),
    spyOn(imapSmtpConnector, "fetchFlagChanges").mockResolvedValue([]),
    spyOn(imapSmtpConnector, "fetchUidWindow").mockImplementation(async (_config, path, _uidValidity, low, high) =>
      [...folder(path).entries.entries()]
        .filter(([uid]) => uid >= low && uid <= high)
        .map(([uid, message]) => ({
          uid,
          modseq: null,
          flags: [...(message.flags.get(path) ?? [])].sort(),
          labels: kind === "gmail" ? labelsFor(message).sort() : [],
        }))
        .sort((left, right) => left.uid - right.uid),
    ),
    spyOn(imapSmtpConnector, "fetchSmallSources").mockImplementation(async (_config, path, request, deliver) => {
      for (const { uid } of request.messages) {
        const message = folder(path).entries.get(uid);
        if (message) deliver(uid, message.source);
      }
    }),
    spyOn(imapSmtpConnector, "downloadSourceBatch").mockImplementation(async (_config, path, requests, consume) => {
      for (const request of requests) {
        const message = folder(path).entries.get(request.uid);
        if (!message) continue;
        const stream = Readable.from([message.source]);
        if ((await consume({ ...request, expectedSize: message.source.byteLength, stream })) === "stop") break;
      }
    }),
    spyOn(imapSmtpConnector, "sendSource").mockImplementation(async (_config, request) => {
      const during = duringNextSubmission;
      duringNextSubmission = null;
      if (during) await during();
      const failure = submissionFailure;
      submissionFailure = null;
      if (failure && !failure.afterTransfer) throw failure.error;
      const source = await readAll(request.source);
      submissions += 1;
      if (storeSubmissions) await store(source, sentPath, ["\\Seen"]);
      if (failure) throw failure.error;
      failingSearches = searchFailuresAfterSubmission;
      searchFailuresAfterSubmission = 0;
      return {
        accepted: request.recipients.filter((recipient) => !refusedRecipients.has(recipient)),
        rejected: request.recipients.filter((recipient) => refusedRecipients.has(recipient)),
        response: "250 2.0.0 OK",
        messageId: request.messageId,
      };
    }),
    spyOn(imapSmtpConnector, "appendSource").mockImplementation(append),
    spyOn(imapSmtpConnector, "findMessageById").mockImplementation(find),
    spyOn(imapSmtpConnector, "getMessageState").mockImplementation(async (_config, target) => {
      const message = folder(target.folderPath).entries.get(target.uid);
      const flags = [...(message?.flags.get(target.folderPath) ?? [])];
      return { exists: Boolean(message), flags, keywords: [], messageId: message?.messageId ?? null, modseq: null };
    }),
    spyOn(imapSmtpConnector, "delete").mockImplementation(async (_config, target) => {
      const message = folder(target.folderPath).entries.get(target.uid);
      if (!message) return;
      // Gmail drops a deleted draft from every label; elsewhere only the folder copy goes.
      if (kind === "gmail" && (target.folderPath === draftsPath || target.folderPath === ALL)) {
        for (const path of [...message.flags.keys()]) remove(message, path);
      } else remove(message, target.folderPath);
    }),
  ];

  return {
    kind,
    paths,
    sentPath,
    draftsPath,
    appends,
    folder,
    deliver: (source: string) => store(Buffer.from(source), INBOX, []),
    // A draft another client saved, without the headers Mail writes into its own drafts.
    saveDraftElsewhere: (source: string) => store(Buffer.from(source), draftsPath, ["\\Draft", "\\Seen"]),
    storeIn: (path: string, source: string, flags: string[]) => store(Buffer.from(source), path, flags),
    // A message another client sent; a message to the own address is delivered to the Inbox too.
    storeSent: async (source: string, alsoInInbox: boolean) => {
      const { message } = await store(Buffer.from(source), sentPath, ["\\Seen"]);
      if (alsoInInbox) place(message, INBOX, []);
    },
    envelope: async (path: string, uid: number, folderStableKey: string) => {
      const message = folder(path).entries.get(uid);
      if (!message) throw new Error(`No message ${uid} in ${path}`);
      const request = { folderPath: path, folderStableKey, uidValidity: folder(path).uidValidity, highUid: uid, limit: 1 };
      return mapFetchedEnvelope(await fetchObject(path, uid, message), request);
    },
    indexNewMessagesLate: () => {
      indexNewMessagesLate = true;
    },
    indexEverything: () => {
      indexNewMessagesLate = false;
      unindexed.clear();
    },
    setStoresSubmissions: (stores: boolean) => {
      storeSubmissions = stores;
    },
    failSearchesAfterSubmission: (count: number) => {
      searchFailuresAfterSubmission = count;
    },
    failNextSearches: (count: number, code: string) => {
      failingSearches = count;
      searchFailureCode = code;
    },
    failNextSubmission: (code: string, afterTransfer: boolean, responseCode?: number) => {
      submissionFailure = {
        error: Object.assign(new Error(`SMTP failure ${code}`), { code, command: "CONN", ...(responseCode ? { responseCode } : {}) }),
        afterTransfer,
      };
    },
    refuseRecipient: (address: string) => {
      refusedRecipients.add(address);
    },
    duringNextDraftAppend: (work: (source: Buffer) => Promise<void>) => {
      duringNextDraftAppend = work;
    },
    duringNextDraftsStatus: (work: () => Promise<void>) => {
      duringNextDraftsStatus = work;
    },
    duringNextSubmission: (work: () => Promise<void>) => {
      duringNextSubmission = work;
    },
    submissions: () => submissions,
    searches: () => searches,
    sentLookups: () => sentLookups,
    messagesWithId: (path: string, messageId: string) =>
      [...folder(path).entries.values()].filter((message) => message.messageId?.toLowerCase() === messageId.toLowerCase()),
    useRealSentTransport: () => {
      spyOn(imapSmtpConnector, "appendSource").mockImplementation((config, path, ...args) =>
        (path === sentPath ? realAppendSource : append)(config, path, ...args),
      );
      spyOn(imapSmtpConnector, "findMessageById").mockImplementation((config, path, ...args) =>
        (path === sentPath ? realFindMessageById : find)(config, path, ...args),
      );
    },
    restore: () => {
      for (const spy of spies) spy.mockRestore();
    },
  };
};

type Provider = ReturnType<typeof createProvider>;

/** Real connector searches, streaming APPEND and shared-session lifecycle; only the wire is fake. */
const sentWire = (provider: Provider, dropAfterLookup = false) => {
  provider.useRealSentTransport();
  let connections = 0;
  const submissionsAtConnect: number[] = [];
  const connect = spyOn(ImapFlow.prototype, "connect").mockImplementation(async function (this: ImapFlow) {
    connections += 1;
    submissionsAtConnect.push(provider.submissions());
    if (dropAfterLookup && connections > 1) throw Object.assign(new Error("Connection dropped"), { code: "ECONNRESET" });
    const client = this;
    const chunks: Buffer[] = [];
    Object.assign(client, {
      usable: true,
      writeSocket: new Writable({
        write(chunk, _encoding, callback) {
          chunks.push(Buffer.from(chunk));
          callback();
        },
      }),
      async logout() {
        client.usable = false;
      },
      close() {
        client.usable = false;
      },
      async getMailboxLock(path: string) {
        expect(path).toBe(provider.sentPath);
        return { release() {} };
      },
      async search(query: { header: { "message-id": string } }) {
        if (dropAfterLookup) client.usable = false;
        return [...provider.folder(provider.sentPath).entries]
          .filter(([, message]) => message.messageId === query.header["message-id"])
          .map(([uid]) => uid);
      },
      async fetchOne(uid: number) {
        return { envelope: { messageId: provider.folder(provider.sentPath).entries.get(uid)?.messageId } };
      },
      async exec(command: string, _attributes: unknown[], options: { onPlusTag(): Promise<void> }) {
        expect(command).toBe("APPEND");
        await options.onPlusTag();
        const source = Buffer.concat(chunks).subarray(0, -2).toString();
        const { uid } = await provider.storeIn(provider.sentPath, source, ["\\Seen"]);
        return {
          response: {
            attributes: [
              { section: [{ value: "APPENDUID" }, { value: provider.folder(provider.sentPath).uidValidity }, { value: String(uid) }] },
            ],
          },
          next() {},
        };
      },
    });
  });
  return { connect, connections: () => connections, submissionsAtConnect };
};

const verification = (kind: ProviderKind): ConnectorVerification => ({
  authenticatedPrincipal: OWNER,
  serverIdentity: { serverInfo: { name: kind } },
  capabilities: {
    idle: true,
    condstore: false,
    qresync: false,
    move: true,
    uidplus: true,
    namespace: true,
    listExtended: true,
    specialUse: true,
    acl: false,
    notify: false,
    quota: false,
    gmailExtensions: kind === "gmail",
  },
  limits: unavailableProviderLimitSnapshot(),
  accounts: [{ id: OWNER, name: OWNER, locator: {}, namespaces: [{ kind: "personal", prefix: "", delimiter: "/" }] }],
});

const remoteFolders = (provider: Provider): RemoteFolder[] =>
  provider.paths.map((path) => {
    const stored = provider.folder(path);
    const role: RemoteFolder["role"] =
      path === INBOX
        ? "inbox"
        : path === provider.sentPath
          ? "sent"
          : path === provider.draftsPath
            ? "drafts"
            : path === ALL
              ? "all"
              : "other";
    return {
      stableKey: `${path}:${stored.uidValidity}`,
      path,
      name: path.split("/").at(-1) ?? path,
      delimiter: "/",
      parentPath: path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : null,
      role,
      subscribed: true,
      selectable: true,
      uidValidity: stored.uidValidity,
      uidNext: String(stored.nextUid),
      highestModseq: null,
      rights: FOLDER_RIGHTS,
      rightsSource: "select",
    };
  });

const inboundSource = (suffix: string, subject: string): string =>
  [
    `Message-ID: <inbound-${suffix}@example.test>`,
    `Date: ${new Date(Date.now() - 60_000).toUTCString()}`,
    `From: Customer <${CUSTOMER}>`,
    `To: Owner <${OWNER}>`,
    `Subject: ${subject}`,
    "Content-Type: text/plain; charset=utf-8",
    "",
    "Could you send the document?",
  ].join("\r\n");

const waitFor = async (ready: () => Promise<boolean>, what: string, timeoutMs = 60_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!(await ready())) {
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${what}`);
    await Bun.sleep(25);
  }
};

/**
 * The draft projection worker this suite runs exports, imports, and retires drafts under the same
 * provider lease as sync, hydration, and sends. Their jobs wait out that routine contention instead
 * of failing, and so do the direct calls here: a sync or hydration finds it as `SYNC_BUSY`, a send as
 * `REMOTE_RESOURCE_BUSY`, which the outbox job resubmits (#2522).
 */
const whenProviderFree = async <T>(work: () => Promise<T>, timeoutMs = 60_000): Promise<T> => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await work();
    } catch (error) {
      const busy = error instanceof Error && "code" in error && (error.code === "SYNC_BUSY" || error.code === "REMOTE_RESOURCE_BUSY");
      if (!busy || Date.now() >= deadline) throw error;
      await Bun.sleep(25);
    }
  }
};

suite("mail sent message projection", () => {
  useRegisteredTestApp("mail");
  const suffix = crypto.randomUUID().slice(0, 8);
  const userIds: string[] = [];
  const mailboxIds: string[] = [];
  let context: MailRequestContext;
  let gustav: MailRequestContext;
  let gustavId: string;

  beforeAll(async () => {
    const uid = `mail-sent-projection-${suffix}`;
    const [user] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name, admin)
      VALUES (${uid}, 'local', 'user', ${uid}, true)
      RETURNING id
    `;
    if (!user) throw new Error("Failed to create the sent projection test user");
    userIds.push(user.id);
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
          roles: ["admin", "user"],
          memberofGroupIds: [],
          memberofGroups: [],
        } as never,
      },
      accessSubject: { type: "user", userId: user.id },
      requestId: `mail-sent-projection-${suffix}`,
    };
    const [account] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind)
      VALUES ('Draft import suggestion test', 'agent') RETURNING id`;
    gustavId = account!.id;
    gustav = {
      actor: {
        kind: "service_account",
        serviceAccount: {
          id: gustavId,
          name: "Gustav",
          owner: { kind: "organization" },
          access: "own",
          managedBy: null,
          status: "active",
          appId: null,
          resourceType: null,
          resourceId: null,
          createdBy: null,
          createdAt: "2026-11-08T12:00:00.000Z",
        },
        delegatedUser: null,
        scopes: ["mail:write"],
        credentialId: null,
        credentialExpiresAt: null,
      },
      accessSubject: { type: "service_account", serviceAccountId: gustavId },
    };
    await startDraftProjectionRuntime();
  });

  afterAll(async () => {
    await stopDraftProjectionRuntime();
    for (const mailboxId of mailboxIds) {
      const access = await sql<{ access_id: string }[]>`SELECT access_id FROM mail.mailbox_access WHERE mailbox_id = ${mailboxId}::uuid`;
      await sql`DELETE FROM mail.mailboxes WHERE id = ${mailboxId}::uuid`;
      for (const { access_id } of access) await sql`DELETE FROM auth.access WHERE id = ${access_id}::uuid`;
    }
    await sql`DELETE FROM auth.service_accounts WHERE id = ${gustavId}::uuid`;
    for (const userId of userIds) await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
  });

  const connect = async (provider: Provider, realTransport = false, draftEditMode?: "lock" | "shared") => {
    // The wire fixture uses a public literal to avoid DNS while keeping endpoint policy real.
    const imapHost = realTransport ? "93.184.216.34" : `imap.${provider.kind}.example.test`;
    const mailbox = await createMailbox(context, { name: `Sent projection ${provider.kind} ${suffix}` });
    if (!mailbox.ok) throw new Error(mailbox.error.message);
    mailboxIds.push(mailbox.data.id);
    expect(mailbox.data.draftEditMode).toBe("shared");
    if (draftEditMode === "lock") {
      const mode = await updateMailbox({ context, mailboxId: mailbox.data.id, draftEditMode });
      if (!mode.ok) throw new Error(mode.error.message);
    }
    const verify = spyOn(imapSmtpConnector, "verify").mockResolvedValue(verification(provider.kind));
    const discover = spyOn(imapSmtpConnector, "discoverFolders").mockImplementation(async () => remoteFolders(provider));
    let bindingId = "";
    try {
      const connection = await createProviderConnection({
        context,
        mailboxId: mailbox.data.id,
        input: {
          name: `Sent projection ${provider.kind}`,
          email: OWNER,
          username: OWNER,
          imap: { host: imapHost, port: 993, tlsMode: "implicit" },
          smtp: { host: `smtp.${provider.kind}.example.test`, port: 587, tlsMode: "starttls" },
          secret: { kind: "password", password: "fixture-secret" },
        },
      });
      if (!connection.ok) throw new Error(connection.error.message);
      const folders = remoteFolders(provider);
      const evidence = {
        version: 1,
        serverKey: sha256Json({
          host: imapHost,
          port: 993,
          tlsMode: "implicit",
          serverInfo: { name: provider.kind },
        }),
        accountId: OWNER,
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
        VALUES (${mailbox.data.id}::uuid, ${{ accountId: OWNER }}::jsonb, '{}'::jsonb, ${scope}, 'active', 0)
        RETURNING id
      `;
      const [binding] = await sql<{ id: string }[]>`
        INSERT INTO mail.provider_bindings (
          remote_resource_id, connection_id, state, authenticated_principal, remote_locator,
          capabilities, rights, verification_evidence, verified_scope_fingerprint, verified_secret_revision, last_verified_at
        ) VALUES (
          ${resource!.id}::uuid, ${connection.data.connection.id}::uuid, 'active', ${OWNER},
          ${{ accountId: OWNER }}::jsonb, ${verification(provider.kind).capabilities}::jsonb, '{}'::jsonb,
          ${evidence}::jsonb, ${scope}, 1, now()
        ) RETURNING id
      `;
      bindingId = binding!.id;
      await rediscoverProviderBinding({ bindingId });
    } finally {
      discover.mockRestore();
      verify.mockRestore();
    }
    const folders = await sql<{ id: string; remote_path: string; role: string }[]>`
      SELECT folder.id, ref.remote_path, folder.role
      FROM mail.folders folder
      JOIN mail.binding_folder_refs ref ON ref.folder_id = folder.id
      WHERE ref.binding_id = ${bindingId}::uuid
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
        ${newShortId()}, ${mailbox.data.id}::uuid, 'Owner', 'Owner', ${OWNER}, 'mailbox', true, 'verified', ${folderId(provider.sentPath)}::uuid
      )
      RETURNING id
    `;
    await sql`
      INSERT INTO mail.sender_identity_bindings (sender_identity_id, binding_id, provider_principal, verified_at, saves_sent_automatically)
      VALUES (${identity!.id}::uuid, ${bindingId}::uuid, ${OWNER}, now(), false)
    `;
    const syncAll = async (): Promise<void> => {
      for (const path of provider.paths) {
        for (let batch = 0; batch < 20; batch += 1) {
          const result = await whenProviderFree(() => syncFolderBatch(folderId(path), async () => undefined));
          if (!result.hasMore) break;
        }
      }
    };
    return { mailboxId: mailbox.data.id, identityId: identity!.id, bindingId, folderId, syncAll };
  };

  type Connected = Awaited<ReturnType<typeof connect>>;

  // Hydrates every pending body in this process, so no hydration worker races the sync for the provider lease.
  const waitForHydration = async (mailbox: Connected): Promise<void> => {
    for (let batch = 0; batch < 20; batch += 1) {
      const result = await whenProviderFree(() =>
        hydrateMessageBatch({
          input: { mailboxId: mailbox.mailboxId },
          heartbeat: async () => undefined,
          resubmit: () => undefined,
        }),
      );
      if (!result.hydrated) return;
    }
  };

  const waitForDraftExport = (draftId: string, states: string[]) =>
    waitFor(
      async () => {
        const [snapshot] = await sql<{ state: string }[]>`
        SELECT state FROM mail.draft_provider_snapshots
        WHERE draft_id = ${draftId}::uuid AND direction = 'export'
        ORDER BY created_at DESC LIMIT 1
      `;
        return Boolean(snapshot && states.includes(snapshot.state));
      },
      `draft export ${states.join("/")}`,
    );

  const send = async (
    mailbox: Connected,
    draftId: string,
    revision: number,
    key: string,
    expectedState = "sent",
    options: { as?: MailRequestContext; previousEffect?: boolean } = {},
  ) => {
    const command = await createActorCommand({
      context: options.as ?? context,
      mailboxId: mailbox.mailboxId,
      input: {
        kind: "send",
        draftId,
        expectedDraftRevision: revision,
        expectedContentHash: await reviewedDraftContentHash(options.as ?? context, mailbox.mailboxId, draftId, revision),
        senderIdentityId: mailbox.identityId,
        undoSeconds: 0,
        idempotencyKey: `${key}-${suffix}`,
      },
      enqueue: false,
    });
    if (!command.ok) throw new Error(JSON.stringify(command.error));
    const [outbox] = await sql<{ id: string; stable_message_id: string; message_id: string }[]>`
      UPDATE mail.outbox_submissions
      SET scheduled_at = now() - interval '1 second', undo_until = NULL
      WHERE command_id = ${command.data.id}::uuid
      RETURNING id, stable_message_id, message_id
    `;
    if (options.previousEffect) {
      await sql`UPDATE mail.outbox_submissions SET attempt = 1 WHERE id = ${outbox!.id}::uuid`;
      await sql`UPDATE mail.commands SET attempt = 1, provider_effect_attempt = 1, provider_effect_started_at = now()
        WHERE id = ${command.data.id}::uuid`;
    }
    // The worker may still export the draft or retire an earlier one; the send waits its turn like the outbox job.
    expect(await whenProviderFree(() => executeOutboxSubmission(outbox!.id))).toBe(expectedState);
    return outbox!;
  };

  const sentProjection = async (mailbox: Connected, stableMessageId: string) => {
    const messages = await sql<{ id: string; sent_at: Date | null; conversation_id: string | null }[]>`
      SELECT message.id, message.sent_at, link.conversation_id
      FROM mail.message_contents message
      LEFT JOIN mail.conversation_messages link ON link.message_id = message.id
      WHERE message.mailbox_id = ${mailbox.mailboxId}::uuid AND lower(message.message_id) = lower(${stableMessageId})
    `;
    const placements = await sql<{ remote_path: string }[]>`
      SELECT ref.remote_path
      FROM mail.message_placements placement
      JOIN mail.message_contents message ON message.id = placement.message_id
      JOIN mail.binding_folder_refs ref ON ref.folder_id = placement.folder_id
      WHERE message.mailbox_id = ${mailbox.mailboxId}::uuid
        AND lower(message.message_id) = lower(${stableMessageId})
        AND placement.deleted_at IS NULL
      ORDER BY ref.remote_path
    `;
    return { messages, placements: placements.map((row) => row.remote_path) };
  };

  const conversationMessages = async (conversationId: string) =>
    sql<{ message_id: string | null; active_placements: number }[]>`
      SELECT
        message.message_id,
        (SELECT count(*)::int FROM mail.message_placements placement WHERE placement.message_id = message.id AND placement.deleted_at IS NULL) AS active_placements
      FROM mail.conversation_messages link
      JOIN mail.message_contents message ON message.id = link.message_id
      WHERE link.conversation_id = ${conversationId}::uuid
      ORDER BY message.internal_date, message.id
    `;

  const receive = async (provider: Provider, mailbox: Connected, key: string) => {
    const messageId = `<inbound-${key}-${suffix}@example.test>`;
    await provider.deliver(inboundSource(`${key}-${suffix}`, "Document request"));
    await mailbox.syncAll();
    await waitForHydration(mailbox);
    const [inbound] = await sql<{ id: string; conversation_id: string }[]>`
      SELECT message.id, link.conversation_id
      FROM mail.message_contents message
      JOIN mail.conversation_messages link ON link.message_id = message.id
      WHERE message.mailbox_id = ${mailbox.mailboxId}::uuid AND message.message_id = ${messageId}
    `;
    if (!inbound) throw new Error("The inbound fixture message was not imported");
    return { ...inbound, messageId };
  };

  const replyDraft = async (mailbox: Connected, inbound: { id: string; conversation_id: string }, as = context) => {
    const draft = await createDraft({
      context: as,
      mailboxId: mailbox.mailboxId,
      input: {
        quoteSource: null,
        senderIdentityId: mailbox.identityId,
        to: [{ name: "Customer", address: CUSTOMER }],
        cc: [],
        bcc: [],
        subject: "Re: Document request",
        body: "Here it is.",
        format: "plain",
        conversationId: inbound.conversation_id,
        intent: "reply",
        sourceMessageId: inbound.id,
      },
    });
    if (!draft.ok) throw new Error(JSON.stringify(draft.error));
    return draft.data;
  };

  test("reply eligibility is checked before any durable send or provider effect", async () => {
    const provider = createProvider("imap");
    const [account] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts(name,kind)
      VALUES('code:demo.item:reply-workload','code') RETURNING id`;
    if (!account) throw new Error("Missing workload fixture account");
    try {
      const mailbox = await connect(provider);
      const inbound = await receive(provider, mailbox, "reply-eligibility");
      const grant = await grantMailboxAccess({
        context,
        mailboxId: mailbox.mailboxId,
        principal: { type: "service_account", serviceAccountId: account.id },
        permission: "write",
      });
      if (!grant.ok) throw new Error(grant.error.message);
      const [source] = await sql<{ short_id: string }[]>`SELECT short_id FROM mail.message_contents WHERE id=${inbound.id}::uuid`;
      const [box] = await sql<{ short_id: string }[]>`SELECT short_id FROM mail.mailboxes WHERE id=${mailbox.mailboxId}::uuid`;
      const request: MailRequestContext = {
        accessSubject: { type: "service_account", serviceAccountId: account.id },
        actor: {
          kind: "service_account",
          delegatedUser: null,
          scopes: ["read", "write"],
          credentialExpiresAt: "2099-01-01T00:00:00Z",
          serviceAccount: {
            id: account.id,
            name: "code:demo.item:reply-workload",
            owner: { kind: "organization" },
            access: "own",
            managedBy: { appId: "core", for: { type: "core.code", id: "code" } },
            status: "active",
            appId: null,
            resourceType: null,
            resourceId: null,
            createdBy: null,
            createdAt: "2026-11-01T00:00:00Z",
          },
          delegation: {
            kind: "invocation",
            callingAppId: "core",
            credentialKind: "mandate",
            invocationId: "reply-fixture",
            mandateId: "reply-fixture",
            mandateRevision: 1,
            workloadType: "code.version",
            workloadId: "reply-fixture",
            workloadRun: "reply-fixture",
            workloadTrigger: {
              type: "mail.message.received",
              subject: { type: "mail.message", id: source!.short_id },
              place: { type: "mail.mailbox", id: box!.short_id },
            },
          },
        },
      };
      const draft = await replyDraft(mailbox, inbound, request);
      await sql`UPDATE mail.conversation_messages SET added_by='list' WHERE message_id=${inbound.id}::uuid`;
      const hash = await reviewedDraftContentHash(request, mailbox.mailboxId, draft.id, draft.revision);
      const result = await createActorCommand({
        context: request,
        mailboxId: mailbox.mailboxId,
        enqueue: false,
        input: {
          kind: "send",
          draftId: draft.id,
          expectedDraftRevision: draft.revision,
          expectedContentHash: hash,
          senderIdentityId: mailbox.identityId,
          undoSeconds: 0,
          idempotencyKey: `reply-eligibility-${suffix}`,
        },
      });
      expect(result).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
      expect(await sql`SELECT id FROM mail.outbox_submissions WHERE draft_id=${draft.id}::uuid`).toHaveLength(0);
      expect(await sql`SELECT id FROM mail.commands WHERE idempotency_key=${`reply-eligibility-${suffix}`}`).toHaveLength(0);
      expect(provider.submissions()).toBe(0);
      const [state] = await sql<
        { work_status: string }[]
      >`SELECT work_status FROM mail.conversations WHERE id=${inbound.conversation_id}::uuid`;
      expect(state?.work_status).toBe("needs_action");
      // A direct link retains the ordinary reply path through the real worker.
      await sql`UPDATE mail.conversation_messages SET added_by='headers' WHERE message_id=${inbound.id}::uuid`;
      await send(mailbox, draft.id, draft.revision, "reply-eligible", "sent", { as: request });
      expect(provider.submissions()).toBe(1);
    } finally {
      provider.restore();
      await sql`DELETE FROM auth.service_accounts WHERE id=${account.id}::uuid`;
    }
  });

  const sharedRoomDraft = async (mailbox: Connected) => {
    const created = await createDraft({
      context,
      mailboxId: mailbox.mailboxId,
      input: {
        quoteSource: null,
        senderIdentityId: mailbox.identityId,
        to: [{ address: CUSTOMER }],
        cc: [],
        bcc: [],
        subject: "Shared room exact send",
        body: "Committed shared text",
        format: "plain",
      },
    });
    if (!created.ok) throw new Error(created.error.message);
    await sql`UPDATE mail.drafts SET edit_mode = 'shared' WHERE id = ${created.data.id}::uuid`;
    const target = { context, mailboxId: mailbox.mailboxId, draftId: created.data.id };
    const initial = await readDraftDocument(target);
    if (!initial.ok) throw new Error(initial.error.message);
    return { target, initial: initial.data };
  };

  // The service ingress used by an already-authorized room socket: real
  // lifecycle-checked admission and broker publication, with no fresh SQL access
  // check. This reproduces the thaw-to-revocation window deterministically.
  const lateRoomEdit = async (draftId: string, body: string) => {
    const snapshot = await draftDocumentSnapshotStore.load(draftId, {});
    if (!snapshot?.state || context.actor.kind !== "user") throw new Error("Missing joined document");
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, snapshot.state);
      const head = await mailDraftDocumentLog.topic().latestCursor({ tenantId: draftId });
      if (head)
        await mailDraftDocumentLog.replay({
          docId: draftId,
          after: snapshot.cursor,
          until: head,
          doc,
          restoreRevision: snapshot.restoreRevision,
        });
      const vector = Y.encodeStateVector(doc);
      const text = doc.getText("codemirror");
      doc.transact(() => {
        text.delete(0, text.length);
        text.insert(0, body);
      });
      const documents = mailDraftDocumentLog.withStore({
        load: (id) => draftDocumentSnapshotStore.load(id, {}),
        save: async () => {
          throw new Error("Ingress must not save a SQL snapshot");
        },
      });
      const accepted = await documents.accept(draftId, {
        snapshot,
        actor: { kind: "user", id: context.actor.user.id },
        update: Y.encodeStateAsUpdate(doc, vector),
        baseCursor: head ?? snapshot.cursor,
        restoreRevision: snapshot.restoreRevision,
        originNodeId: "joined-before-revocation",
        originPeerId: "late-editor",
      });
      expect(accepted.status).toBe("accepted");
    } finally {
      doc.destroy();
    }
  };

  test("an unseeded import rollback retries as current content without blocking log pruning", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      // A covered event from another tenant makes advancing the global prefix observable.
      await mailDraftDocumentLog.topic().publish({
        tenantId: crypto.randomUUID(),
        data: {
          kind: "freeze",
          payload: "",
          originNodeId: "prune-fixture",
          originPeerId: null,
        },
      });
      const draft = await newDraft(mailbox, "Unseeded failed import");
      if (!draft.generation) throw new Error("Expected a shared draft generation");
      const copies = provider.folder(provider.draftsPath).entries;
      const original = [...copies.values()][0]!;
      // nextval survives rollback: fail once at the SQL write after replacement,
      // then let the import worker's normal retry commit.
      await sql`CREATE SEQUENCE mail.fixture_import_failure`;
      await sql.unsafe(`CREATE FUNCTION mail.fixture_fail_import() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.body_markdown = 'Retry imported content' AND nextval('mail.fixture_import_failure') = 1 THEN
            RAISE EXCEPTION 'Fixture failure after replacement';
          END IF;
          RETURN NEW;
        END $$`);
      await sql`CREATE TRIGGER fixture_fail_import BEFORE UPDATE OF body_markdown ON mail.drafts
        FOR EACH ROW EXECUTE FUNCTION mail.fixture_fail_import()`;
      copies.clear();
      await provider.saveDraftElsewhere(draftElsewhere(original.messageId!, draft.subject, "Retry imported content"));
      await mailbox.syncAll();
      await settleDraftImports(mailbox.mailboxId);
      expect(await mailboxDrafts(mailbox.mailboxId)).toEqual([
        expect.objectContaining({ id: draft.id, body: "Retry imported content", revision: "2", recoveries: 0 }),
      ]);
      expect((await sql<{ last_value: string }[]>`SELECT last_value FROM mail.fixture_import_failure`)[0]?.last_value).toBe("2");
      expect(await mailDraftDocumentLog.topic().latestCursor({ tenantId: draft.id })).toBeNull();
      const head = mailDraftDocumentLog.topic().cursorSequence(await mailDraftDocumentLog.topic().head());
      // Exercise real SQL coverage and broker cursors without deleting the
      // global prefix: later cases intentionally test replay without the policy.
      const topic = mailDraftDocumentLog.topic();
      const prune = spyOn(topic, "prune").mockResolvedValue({ purged: 0 });
      const topicHandle = spyOn(mailDraftDocumentLog, "topic").mockReturnValue(topic);
      try {
        expect((await pruneDraftDocumentLog())?.through).toBeGreaterThanOrEqual(head);
        expect(prune).toHaveBeenCalledWith({ through: mailDraftDocumentLog.topic().cursorAt(head) });
        const [coverage] = await sql<{ through: string }[]>`
          SELECT doc_idle_through::text AS through FROM mail.drafts WHERE id = ${draft.id}::uuid`;
        expect(Number(coverage?.through)).toBeGreaterThanOrEqual(head);
      } finally {
        topicHandle.mockRestore();
        prune.mockRestore();
      }
      const [stored] = await sql<{ state: Uint8Array | null; generation: string }[]>`
        SELECT doc_state AS state, doc_generation::text AS generation FROM mail.drafts WHERE id = ${draft.id}::uuid`;
      expect(stored).toEqual({ state: null, generation: draft.generation });
      const seeded = await readDraftDocument({ context, mailboxId: mailbox.mailboxId, draftId: draft.id });
      expect(seeded).toMatchObject({ ok: true, data: { fresh: { content: { body: "Retry imported content" } } } });
    } finally {
      await sql`DROP TRIGGER IF EXISTS fixture_fail_import ON mail.drafts`;
      await sql`DROP FUNCTION IF EXISTS mail.fixture_fail_import()`;
      await sql`DROP SEQUENCE IF EXISTS mail.fixture_import_failure`;
      provider.restore();
    }
  });

  test.each(["Undo", "definite failure"] as const)("external edits after shared send → %s import as current content", async (outcome) => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const { target, initial } = await sharedRoomDraft(mailbox);
      if (outcome === "Undo") {
        const command = await createActorCommand({
          context,
          mailboxId: mailbox.mailboxId,
          enqueue: false,
          input: {
            kind: "send",
            draftId: target.draftId,
            senderIdentityId: mailbox.identityId,
            expectedDraftRevision: initial.revision,
            expectedContentHash: await reviewedDraftContentHash(context, mailbox.mailboxId, target.draftId, initial.revision),
            undoSeconds: 60,
            idempotencyKey: `shared-import-undo-${suffix}`,
          },
        });
        if (!command.ok) throw new Error(command.error.message);
        expect((await cancelSendCommand({ context, mailboxId: mailbox.mailboxId, commandId: command.data.id })).ok).toBe(true);
      } else {
        provider.failNextSubmission("EREJECT", false, 550);
        await send(mailbox, target.draftId, initial.revision, "shared-import-failure", "failed");
      }
      await settleDraftImports(mailbox.mailboxId);
      await submitDueDraftProjectionWork();
      await settleDraftImports(mailbox.mailboxId);
      const [before] = await mailboxDrafts(mailbox.mailboxId);
      expect(before?.state).toBe("draft");
      const copies = provider.folder(provider.draftsPath).entries;
      const original = [...copies.values()][0]!;
      copies.clear();
      await provider.saveDraftElsewhere(draftElsewhere(original.messageId!, initial.fresh.content.subject, "Edited after send returned"));
      await mailbox.syncAll();
      await settleDraftImports(mailbox.mailboxId);
      expect(await mailboxDrafts(mailbox.mailboxId)).toEqual([
        expect.objectContaining({
          id: target.draftId,
          body: "Edited after send returned",
          revision: String(Number(before!.revision) + 1),
          recoveries: 0,
        }),
      ]);
    } finally {
      provider.restore();
    }
  });

  for (const outcome of ["accepted", "550", "no-recipients", "unknown"] as const) {
    test(`shared-room SMTP ${outcome} preserves the existing editing lifecycle`, async () => {
      const provider = createProvider("imap");
      try {
        const mailbox = await connect(provider);
        const { target, initial } = await sharedRoomDraft(mailbox);
        if (outcome === "550") provider.failNextSubmission("EREJECT", false, 550);
        if (outcome === "no-recipients") provider.refuseRecipient(CUSTOMER);
        if (outcome === "unknown") provider.failNextSubmission("ECONNRESET", true);
        const expected = outcome === "accepted" ? "sent" : outcome === "unknown" ? "unknown" : "failed";
        const outbox = await send(mailbox, target.draftId, initial.revision, `shared-room-${outcome}`, expected);
        const [saved] = await sql<{ close_pending: boolean; close_cursor: string | null }[]>`
          SELECT close_pending, close_cursor FROM mail.draft_document_sends WHERE draft_id = ${target.draftId}::uuid`;
        expect(saved?.close_pending).toBe(false);
        const lifecycle = (await mailDraftDocumentLog.lifecycle!.get(target.draftId))?.value;
        if (expected === "failed") {
          expect(lifecycle?.state).toBe("open");
          expect(saved?.close_cursor).toBeNull();
          const current = await readDraftDocument(target);
          if (!current.ok) throw new Error(current.error.message);
          const update = await createDraftRevisionUpdate(
            current.data.fresh.state,
            { ...current.data.fresh.content, body: "Editing continues in the same room" },
            { deadline: Date.now() + 10000 },
          );
          expect(
            (
              await acceptDraftDocumentUpdate({
                ...target,
                generation: current.data.generation,
                baseCursor: current.data.fresh.cursor,
                update,
              })
            ).ok,
          ).toBe(true);
          // Direct service admission prepares an export for reconciliation. Drain it
          // while this mailbox's connector fixture still owns the global spies.
          await submitDueDraftProjectionWork();
          await waitForDraftExport(target.draftId, ["active"]);
          await waitFor(async () => {
            const pending = await sql`SELECT id FROM mail.draft_provider_snapshots
              WHERE draft_id = ${target.draftId}::uuid AND direction = 'export'
                AND state IN ('prepared', 'appending', 'retiring')`;
            return pending.length === 0;
          }, "failed-send editing export drained before connector restore");
        } else {
          expect(lifecycle?.state).toBe("closed");
          expect(saved?.close_cursor).toBeString();
        }
        expect(provider.submissions()).toBe(outcome === "550" ? 0 : 1);
        expect(
          (
            await sql<{ draft_snapshot: { body: string } }[]>`SELECT draft_snapshot FROM mail.outbox_submissions
          WHERE id = ${outbox.id}::uuid`
          )[0]?.draft_snapshot.body,
        ).toBe("Committed shared text");
      } finally {
        provider.restore();
      }
    });
  }

  test("scheduled shared draft survives mailbox delete and restore, then edits and sends in the same generation", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const { target, initial } = await sharedRoomDraft(mailbox);
      const queued = await createActorCommand({
        context,
        mailboxId: mailbox.mailboxId,
        enqueue: false,
        input: {
          kind: "send",
          draftId: target.draftId,
          senderIdentityId: mailbox.identityId,
          expectedDraftRevision: initial.revision,
          expectedContentHash: await reviewedDraftContentHash(context, mailbox.mailboxId, target.draftId, initial.revision),
          scheduledAt: "2100-01-04T12:00:00.000Z",
          undoSeconds: 0,
          idempotencyKey: `shared-room-restore-${suffix}`,
        },
      });
      expect(queued.ok).toBe(true);
      expect((await deleteMailbox(context, mailbox.mailboxId)).ok).toBe(true);
      expect((await restoreMailbox(context, mailbox.mailboxId)).ok).toBe(true);
      expect((await updateMailbox({ context, mailboxId: mailbox.mailboxId, syncEnabled: true })).ok).toBe(true);
      const verify = spyOn(imapSmtpConnector, "verify").mockResolvedValue(verification(provider.kind));
      const discover = spyOn(imapSmtpConnector, "discoverFolders").mockImplementation(async () => remoteFolders(provider));
      try {
        await rediscoverProviderBinding({ bindingId: mailbox.bindingId });
      } finally {
        discover.mockRestore();
        verify.mockRestore();
      }
      const restored = await readDraftDocument(target);
      if (!restored.ok) throw new Error(restored.error.message);
      expect(restored.data.generation).toBe(initial.generation);
      const update = await createDraftRevisionUpdate(
        restored.data.fresh.state,
        { ...restored.data.fresh.content, body: "Edited after mailbox restore" },
        { deadline: Date.now() + 10000 },
      );
      expect(
        (
          await acceptDraftDocumentUpdate({
            ...target,
            generation: restored.data.generation,
            baseCursor: restored.data.fresh.cursor,
            update,
          })
        ).ok,
      ).toBe(true);
      const current = await readDraftDocument(target);
      if (!current.ok) throw new Error(current.error.message);
      const outbox = await send(mailbox, target.draftId, current.data.revision, "shared-room-restored-send");
      const [saved] = await sql<
        { draft_snapshot: { body: string } }[]
      >`SELECT draft_snapshot FROM mail.outbox_submissions WHERE id = ${outbox.id}::uuid`;
      expect(saved?.draft_snapshot.body).toBe("Edited after mailbox restore");
      expect(provider.submissions()).toBe(1);
      expect((await mailDraftDocumentLog.lifecycle!.get(target.draftId))?.value.state).toBe("closed");
    } finally {
      provider.restore();
    }
  });

  test.each([
    ["frozen", new SharedTextBoundaryError("DOCUMENT_FROZEN")],
    ["closed", new SharedTextBoundaryError("DOCUMENT_CLOSED")],
    ["generation", new SharedTextBoundaryError("GENERATION_CHANGED")],
    ["conflict", new ConflictError("Concurrent room boundary")],
    ["broker timeout", Object.assign(new Error("Broker request timed out"), { code: "TIMEOUT" })],
  ] as const)("shared-room dispatch retries a transient %s before SMTP, then sends once", async (_label, error) => {
    const provider = createProvider("imap");
    let freeze: ReturnType<typeof spyOn<typeof mailDraftRoom, "freeze">> | undefined;
    try {
      const mailbox = await connect(provider);
      const { target, initial } = await sharedRoomDraft(mailbox);
      const original = mailDraftRoom.freeze.bind(mailDraftRoom);
      let calls = 0;
      freeze = spyOn(mailDraftRoom, "freeze").mockImplementation((...args) => {
        // Command creation succeeds; only the fresh dispatch boundary fails.
        if (++calls === 2) return Promise.reject(error);
        return original(...args);
      });
      const outbox = await send(mailbox, target.draftId, initial.revision, `shared-room-retry-${_label}`, "scheduled");
      expect(provider.submissions()).toBe(0);
      const [retry] = await sql<{ state: string; command_state: string; last_error_code: string }[]>`
        SELECT submission.state, command.state AS command_state, submission.last_error_code
        FROM mail.outbox_submissions submission JOIN mail.commands command ON command.id = submission.command_id
        WHERE submission.id = ${outbox.id}::uuid`;
      expect(retry).toEqual({ state: "scheduled", command_state: "queued", last_error_code: "OUTBOX_PREDISPATCH_RETRY" });
      freeze.mockRestore();
      await sql`UPDATE mail.outbox_submissions SET scheduled_at = now() - interval '1 second' WHERE id = ${outbox.id}::uuid`;
      expect(await whenProviderFree(() => executeOutboxSubmission(outbox.id))).toBe("sent");
      expect(provider.submissions()).toBe(1);
      expect((await mailDraftDocumentLog.lifecycle!.get(target.draftId))?.value.state).toBe("closed");
    } finally {
      freeze?.mockRestore();
      provider.restore();
    }
  });

  test("two writers schedule the same revision in the repeated Berlin hour and deliver one message", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const uid = `send-collaborator-${suffix}`;
      const [user] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name)
        VALUES (${uid}, 'local', 'user', 'Send collaborator') RETURNING id`;
      if (!user || context.actor.kind !== "user") throw new Error("Missing send collaborator");
      userIds.push(user.id);
      const collaborator: MailRequestContext = {
        ...context,
        actor: { kind: "user", user: { ...context.actor.user, id: user.id, uid, roles: ["user"] } },
        accessSubject: { type: "user", userId: user.id },
      };
      const grant = await grantMailboxAccess({
        context,
        mailboxId: mailbox.mailboxId,
        principal: collaborator.accessSubject,
        permission: "write",
      });
      if (!grant.ok) throw new Error(grant.error.message);
      const { target, initial } = await sharedRoomDraft(mailbox);
      const writers = [context, collaborator];
      const reviews = await Promise.all(
        writers.map((actor) => reviewedDraftContentHash(actor, mailbox.mailboxId, target.draftId, initial.revision)),
      );
      expect(reviews[0]).toBe(reviews[1]);
      // Berlin has two 02:30s on this date. Both writers chose the second.
      const attempts = await Promise.all(
        writers.map((actor, i) =>
          createActorCommand({
            context: actor,
            mailboxId: mailbox.mailboxId,
            enqueue: false,
            input: {
              kind: "send",
              draftId: target.draftId,
              senderIdentityId: mailbox.identityId,
              expectedDraftRevision: initial.revision,
              expectedContentHash: reviews[i]!,
              scheduledAt: "2100-10-31T02:30:00+01:00",
              undoSeconds: 0,
              idempotencyKey: `race-${i}-${suffix}`,
            },
          }),
        ),
      );
      expect(attempts.filter((result) => result.ok)).toHaveLength(1);
      const outbox = await sql<
        { id: string; scheduled_at: Date }[]
      >`SELECT id,scheduled_at FROM mail.outbox_submissions WHERE draft_id=${target.draftId}::uuid`;
      expect(outbox).toHaveLength(1);
      expect(outbox[0]!.scheduled_at.toISOString()).toBe("2100-10-31T01:30:00.000Z");
      expect(provider.submissions()).toBe(0);
      await sql`UPDATE mail.outbox_submissions SET scheduled_at=now()-interval '1 second',undo_until=NULL WHERE id=${outbox[0]!.id}::uuid`;
      expect(await whenProviderFree(() => executeOutboxSubmission(outbox[0]!.id))).toBe("sent");
      expect(provider.submissions()).toBe(1);
    } finally {
      provider.restore();
    }
  });

  test("shared-room scheduled send verifies its immutable snapshot at dispatch days later", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const { target, initial } = await sharedRoomDraft(mailbox);
      const command = await createActorCommand({
        context,
        mailboxId: mailbox.mailboxId,
        enqueue: false,
        input: {
          kind: "send",
          draftId: target.draftId,
          senderIdentityId: mailbox.identityId,
          expectedDraftRevision: initial.revision,
          expectedContentHash: await reviewedDraftContentHash(context, mailbox.mailboxId, target.draftId, initial.revision),
          scheduledAt: "2100-01-04T12:00:00.000Z",
          undoSeconds: 0,
          idempotencyKey: `shared-room-later-${suffix}`,
        },
      });
      if (!command.ok) throw new Error(command.error.message);
      expect((await mailDraftDocumentLog.lifecycle!.get(target.draftId))?.value.state).toBe("open");
      const queued = await readDraftDocument(target);
      if (!queued.ok) throw new Error(queued.error.message);
      const update = await createDraftRevisionUpdate(
        queued.data.fresh.state,
        { ...queued.data.fresh.content, body: "Forbidden scheduled edit" },
        { deadline: Date.now() + 10000 },
      );
      expect(
        (await acceptDraftDocumentUpdate({ ...target, generation: queued.data.generation, baseCursor: queued.data.fresh.cursor, update }))
          .ok,
      ).toBe(false);
      // The SQL scheduler makes it due. The previous freeze has already been released;
      // simulate days of lease expiry without holding a token over the waiting period.
      setSystemTime(new Date(Date.now() + 3 * 24 * 60 * 60 * 1000));
      const [outbox] = await sql<{ id: string }[]>`UPDATE mail.outbox_submissions
        SET scheduled_at = now() - interval '1 second', undo_until = NULL WHERE command_id = ${command.data.id}::uuid RETURNING id`;
      expect(await whenProviderFree(() => executeOutboxSubmission(outbox!.id))).toBe("sent");
      expect((await mailDraftDocumentLog.lifecycle!.get(target.draftId))?.value.state).toBe("closed");
      const [snapshot] = await sql<{ draft_snapshot: { body: string } }[]>`SELECT draft_snapshot FROM mail.outbox_submissions
        WHERE id = ${outbox!.id}::uuid`;
      expect(snapshot?.draft_snapshot.body).toBe("Committed shared text");
    } finally {
      setSystemTime();
      provider.restore();
    }
  });

  test("shared-room accepted record survives a crash before close and retries idempotently", async () => {
    const provider = createProvider("imap");
    const close = spyOn(mailDraftRoom, "closeDocument").mockRejectedValue(new Error("Fixture crash before close"));
    try {
      const mailbox = await connect(provider);
      const { target, initial } = await sharedRoomDraft(mailbox);
      await send(mailbox, target.draftId, initial.revision, "shared-room-close-crash");
      const [pending] = await sql<
        { close_pending: boolean; close_freeze_cursor: string | null }[]
      >`SELECT close_pending, close_freeze_cursor
        FROM mail.draft_document_sends WHERE draft_id = ${target.draftId}::uuid`;
      expect(pending?.close_pending).toBe(true);
      expect(pending?.close_freeze_cursor).toBeString();
      close.mockRestore();
      await retryPendingDraftSendCloses();
      await retryPendingDraftSendCloses();
      expect((await mailDraftDocumentLog.lifecycle!.get(target.draftId))?.value.state).toBe("closed");
      expect(
        (
          await sql<{ close_pending: boolean }[]>`SELECT close_pending FROM mail.draft_document_sends
        WHERE draft_id = ${target.draftId}::uuid`
        )[0]?.close_pending,
      ).toBe(false);
    } finally {
      close.mockRestore();
      provider.restore();
    }
  });

  test("shared-room late admission after thaw refuses dispatch and immediately restores editing", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const { target, initial } = await sharedRoomDraft(mailbox);
      const command = await createActorCommand({
        context,
        mailboxId: mailbox.mailboxId,
        enqueue: false,
        input: {
          kind: "send",
          draftId: target.draftId,
          senderIdentityId: mailbox.identityId,
          expectedDraftRevision: initial.revision,
          expectedContentHash: await reviewedDraftContentHash(context, mailbox.mailboxId, target.draftId, initial.revision),
          undoSeconds: 60,
          idempotencyKey: `shared-room-mismatch-${suffix}`,
        },
      });
      if (!command.ok) throw new Error(command.error.message);
      // Command creation has thawed, but this joined writer has not yet
      // consumed Mail's asynchronous revocation hint.
      await lateRoomEdit(target.draftId, "Late admitted text after command thaw");
      const [outbox] = await sql<{ id: string }[]>`UPDATE mail.outbox_submissions
        SET scheduled_at = now() - interval '1 second', undo_until = NULL
        WHERE command_id = ${command.data.id}::uuid RETURNING id`;
      expect(await whenProviderFree(() => executeOutboxSubmission(outbox!.id))).toBe("failed");
      expect(provider.submissions()).toBe(0);
      expect((await sql<{ state: string }[]>`SELECT state FROM mail.drafts WHERE id = ${target.draftId}::uuid`)[0]?.state).toBe("draft");
      expect((await mailDraftDocumentLog.lifecycle!.get(target.draftId))?.value.state).toBe("open");
      const [failure] = await sql<
        { last_error_code: string }[]
      >`SELECT last_error_code FROM mail.outbox_submissions WHERE id = ${outbox!.id}::uuid`;
      expect(failure?.last_error_code).toBe("SEND_CONTENT_CHANGED");
      // No lease-expiry sleep: admission and a fresh successful freeze work now.
      await lateRoomEdit(target.draftId, "Editing resumed immediately");
      const resumed = await mailDraftRoom.freeze(target.draftId);
      expect(resumed?.text).toBe("Editing resumed immediately");
      if (!resumed) throw new Error("Missing resumed boundary");
      await mailDraftRoom.thaw(target.draftId, { freezeCursor: resumed.cursor });
      await retryPendingDraftSendCloses();
      expect(
        await sql`SELECT command_id FROM mail.draft_document_sends WHERE draft_id = ${target.draftId}::uuid AND close_pending`,
      ).toHaveLength(0);
      await submitDueDraftProjectionWork();
      await waitForDraftExport(target.draftId, ["active"]);
      await waitFor(
        async () =>
          (
            await sql`SELECT id FROM mail.draft_provider_snapshots
        WHERE draft_id = ${target.draftId}::uuid AND direction = 'export' AND state IN ('prepared', 'appending', 'retiring')`
          ).length === 0,
        "resumed editing export drained before connector restore",
      );
    } finally {
      provider.restore();
    }
  });

  test.each(["accepted", "unknown"] as const)(
    "shared-room %s tombstone drains a late edit and completes close after restart",
    async (outcome) => {
      const provider = createProvider("imap");
      let freeze: ReturnType<typeof spyOn<typeof mailDraftRoom, "freeze">> | undefined;
      try {
        const mailbox = await connect(provider);
        const { target, initial } = await sharedRoomDraft(mailbox);
        provider.duringNextSubmission(() => lateRoomEdit(target.draftId, "Late input while SMTP is running"));
        if (outcome === "unknown") provider.failNextSubmission("ECONNRESET", true);
        const original = mailDraftRoom.freeze.bind(mailDraftRoom);
        let calls = 0;
        freeze = spyOn(mailDraftRoom, "freeze").mockImplementation((...args) => {
          if (++calls >= 3) return Promise.reject(new Error("Crash after accepted record, before close freeze"));
          return original(...args);
        });
        const outbox = await send(
          mailbox,
          target.draftId,
          initial.revision,
          `shared-room-late-close-${outcome}`,
          outcome === "accepted" ? "sent" : "unknown",
        );
        expect(
          (
            await sql<
              { close_pending: boolean }[]
            >`SELECT close_pending FROM mail.draft_document_sends WHERE draft_id = ${target.draftId}::uuid`
          )[0]?.close_pending,
        ).toBe(true);
        freeze.mockRestore();
        await retryPendingDraftSendCloses();
        await retryPendingDraftSendCloses();
        expect((await mailDraftDocumentLog.lifecycle!.get(target.draftId))?.value.state).toBe("closed");
        expect(
          (
            await sql<
              { close_pending: boolean; last_error: string | null }[]
            >`SELECT close_pending, last_error FROM mail.draft_document_sends WHERE draft_id = ${target.draftId}::uuid`
          )[0],
        ).toEqual({ close_pending: false, last_error: null });
        const [sent] = await sql<{ body_markdown: string; snapshot: { body: string } }[]>`
        SELECT draft.body_markdown, submission.draft_snapshot AS snapshot FROM mail.drafts draft
        JOIN mail.outbox_submissions submission ON submission.draft_id = draft.id WHERE submission.id = ${outbox.id}::uuid`;
        expect(sent?.body_markdown).toBe("Committed shared text");
        expect(sent?.snapshot.body).toBe("Committed shared text");
        expect(provider.submissions()).toBe(1);
      } finally {
        freeze?.mockRestore();
        provider.restore();
      }
    },
  );

  test("shared-room expired close token reconciles against the committed sent state", async () => {
    const provider = createProvider("imap");
    const close = spyOn(mailDraftRoom, "closeDocument").mockRejectedValue(new Error("Fixture crash before close"));
    try {
      const mailbox = await connect(provider);
      const { target, initial } = await sharedRoomDraft(mailbox);
      await send(mailbox, target.draftId, initial.revision, "shared-room-expired-close");
      const [pending] = await sql<{ close_freeze_cursor: string }[]>`SELECT close_freeze_cursor FROM mail.draft_document_sends
        WHERE draft_id = ${target.draftId}::uuid`;
      close.mockRestore();
      // Another admission after expiry invalidates a token just as this thaw does.
      await mailDraftRoom.thaw(target.draftId, { freezeCursor: pending!.close_freeze_cursor });
      await retryPendingDraftSendCloses();
      const [reconciled] = await sql<{ close_pending: boolean; last_error: string | null }[]>`SELECT close_pending, last_error
        FROM mail.draft_document_sends WHERE draft_id = ${target.draftId}::uuid`;
      expect(reconciled).toEqual({ close_pending: false, last_error: null });
      expect((await sql<{ state: string }[]>`SELECT state FROM mail.drafts WHERE id = ${target.draftId}::uuid`)[0]?.state).toBe("sent");
    } finally {
      close.mockRestore();
      provider.restore();
    }
  });

  test("shared-room slow SMTP carries no freeze token across the provider call", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const { target, initial } = await sharedRoomDraft(mailbox);
      provider.duringNextSubmission(async () => {
        expect((await mailDraftDocumentLog.lifecycle!.get(target.draftId))?.value.state).toBe("open");
        setSystemTime(new Date(Date.now() + 61_000));
      });
      try {
        await send(mailbox, target.draftId, initial.revision, "shared-room-slow-smtp");
      } finally {
        setSystemTime();
      }
      expect((await mailDraftDocumentLog.lifecycle!.get(target.draftId))?.value.state).toBe("closed");
    } finally {
      setSystemTime();
      provider.restore();
    }
  });

  test("a reply sent through Gmail shows in Sent at once and stays one message after the sync", async () => {
    const provider = createProvider("gmail");
    try {
      const mailbox = await connect(provider);
      const inbound = await receive(provider, mailbox, "gmail");
      const draft = await replyDraft(mailbox, inbound);
      await waitForDraftExport(draft.id, ["active"]);
      // Gmail lists the projected draft in All Mail too; the sync must not turn it into a message.
      expect(provider.folder(ALL).entries.size).toBe(2);
      await mailbox.syncAll();
      await waitForHydration(mailbox);
      expect(await conversationMessages(inbound.conversation_id)).toEqual([{ message_id: inbound.messageId, active_placements: 2 }]);

      const outbox = await send(mailbox, draft.id, draft.revision, "gmail-reply");
      // Gmail stored the submission itself; Mail found that copy instead of adding its own.
      expect(provider.appends).toEqual([DRAFTS]);
      expect(provider.messagesWithId(SENT, outbox.stable_message_id)).toHaveLength(1);
      const beforeSync = await sentProjection(mailbox, outbox.stable_message_id);
      expect(beforeSync.placements).toEqual([SENT]);
      expect(beforeSync.messages[0]!.sent_at).not.toBeNull();

      await submitDueDraftProjectionWork();
      await waitForDraftExport(draft.id, ["retired"]);
      await mailbox.syncAll();
      await waitForHydration(mailbox);
      for (const path of provider.paths) await enqueueFolderReconciliation(mailbox.folderId(path), 1);
      await mailbox.syncAll();
      await waitForHydration(mailbox);

      const projection = await sentProjection(mailbox, outbox.stable_message_id);
      expect(projection.messages).toHaveLength(1);
      expect(projection.messages[0]!.id).toBe(outbox.message_id);
      expect(projection.messages[0]!.sent_at).not.toBeNull();
      expect(projection.messages[0]!.conversation_id).toBe(inbound.conversation_id);
      expect(projection.placements).toEqual([ALL, SENT]);
      expect(await conversationMessages(inbound.conversation_id)).toEqual([
        { message_id: inbound.messageId, active_placements: 2 },
        { message_id: outbox.stable_message_id, active_placements: 2 },
      ]);
      const [hydrated] = await sql<{ hydration_status: string }[]>`
        SELECT hydration_status FROM mail.message_contents WHERE id = ${outbox.message_id}::uuid
      `;
      expect(hydrated?.hydration_status).toBe("complete");
    } finally {
      provider.restore();
    }
  });

  test("when Gmail's search lags behind, Mail waits for Gmail's copy instead of adding a second one", async () => {
    const provider = createProvider("gmail");
    try {
      const mailbox = await connect(provider);
      const inbound = await receive(provider, mailbox, "gmail-lag");
      const draft = await replyDraft(mailbox, inbound);
      await waitForDraftExport(draft.id, ["active"]);
      provider.indexNewMessagesLate();
      const outbox = await send(mailbox, draft.id, draft.revision, "gmail-lag", "sent_sync_pending");
      expect(provider.appends.filter((path) => path === SENT)).toEqual([]);

      provider.indexEverything();
      const [mark] = await sql<{ at: Date }[]>`SELECT clock_timestamp() AS at`;
      expect(await executeOutboxSubmission(outbox.id)).toBe("sent");
      expect(provider.appends.filter((path) => path === SENT)).toEqual([]);
      // The later attempt placed the message, so open views of its conversation refresh.
      const [invalidations] = await sql<{ count: number }[]>`
        SELECT count(*)::int AS count
        FROM events.outbox
        WHERE app_id = 'mail' AND created_at >= ${mark!.at}
          AND payload -> 'd' ->> 'conversationId' = (SELECT short_id FROM mail.conversations WHERE id = ${inbound.conversation_id}::uuid)
      `;
      expect(invalidations?.count).toBe(1);
      expect(provider.messagesWithId(SENT, outbox.stable_message_id)).toHaveLength(1);
      const projection = await sentProjection(mailbox, outbox.stable_message_id);
      expect(projection.placements).toEqual([SENT]);
      expect(projection.messages[0]!.sent_at).not.toBeNull();
    } finally {
      provider.restore();
    }
  });

  test("a message sent through a server that keeps no copy is appended to Sent exactly once", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const draft = await createDraft({
        context,
        mailboxId: mailbox.mailboxId,
        input: {
          quoteSource: null,
          senderIdentityId: mailbox.identityId,
          to: [{ name: "Customer", address: CUSTOMER }],
          cc: [],
          bcc: [],
          subject: "Quarterly report",
          body: "The report is ready.",
          format: "plain",
        },
      });
      if (!draft.ok) throw new Error(JSON.stringify(draft.error));
      await waitForDraftExport(draft.data.id, ["active"]);
      const outbox = await send(mailbox, draft.data.id, draft.data.revision, "imap-new");
      expect(provider.appends).toEqual(["Drafts", "Sent"]);
      expect(provider.messagesWithId("Sent", outbox.stable_message_id)).toHaveLength(1);
      expect((await sentProjection(mailbox, outbox.stable_message_id)).placements).toEqual(["Sent"]);

      await submitDueDraftProjectionWork();
      await waitForDraftExport(draft.data.id, ["retired"]);
      await mailbox.syncAll();
      await waitForHydration(mailbox);
      expect(provider.appends).toEqual(["Drafts", "Sent"]);
      const projection = await sentProjection(mailbox, outbox.stable_message_id);
      expect(projection.messages).toHaveLength(1);
      expect(projection.messages[0]!.id).toBe(outbox.message_id);
      expect(projection.messages[0]!.sent_at).not.toBeNull();
      expect(projection.placements).toEqual(["Sent"]);
      expect(await conversationMessages(projection.messages[0]!.conversation_id!)).toEqual([
        { message_id: outbox.stable_message_id, active_placements: 1 },
      ]);
    } finally {
      provider.restore();
    }
  });

  const newDraft = async (mailbox: Connected, subject: string, as = context) => {
    const draft = await createDraft({
      context: as,
      mailboxId: mailbox.mailboxId,
      input: {
        quoteSource: null,
        senderIdentityId: mailbox.identityId,
        to: [{ name: "Customer", address: CUSTOMER }],
        cc: [],
        bcc: [],
        subject,
        body: "The report is ready.",
        format: "plain",
      },
    });
    if (!draft.ok) throw new Error(JSON.stringify(draft.error));
    await waitForDraftExport(draft.data.id, ["active"]);
    return draft.data;
  };

  /**
   * Runs `start` with `connections` database connections, all of them taken: the mailboxes are locked from outside the
   * pool until each connection holds a transaction that waits for one of them. From there on, a transaction that needs
   * another connection of the pool never ends (#3263).
   */
  const withFullPool = async (connections: number, mailboxes: Connected[], start: () => Promise<unknown>[]): Promise<void> => {
    const pool = createSql({ max: connections });
    const outside = createSql({ max: 2 });
    const restore = bindTransactionPoolGuard(pool);
    const ids = toPgUuidArray(mailboxes.map((mailbox) => mailbox.mailboxId));
    let running: Promise<unknown>[] = [];
    try {
      await outside.begin(async (holder) => {
        await holder`SELECT id FROM mail.mailboxes WHERE id = ANY(${ids}::uuid[]) ORDER BY id FOR UPDATE`;
        await holder`SELECT id FROM mail.remote_resources WHERE mailbox_id = ANY(${ids}::uuid[]) ORDER BY id FOR UPDATE`;
        const failures: unknown[] = [];
        running = start();
        for (const work of running) work.catch((error: unknown) => failures.push(error));
        await waitFor(async () => {
          if (failures.length > 0) throw failures[0];
          // Not on `holder`: inside a transaction, Postgres keeps answering with the first picture.
          const [activity] = await outside<{ waiting: number }[]>`
            SELECT count(*)::int AS waiting FROM pg_stat_activity
            WHERE datname = current_database() AND pid <> pg_backend_pid() AND wait_event_type = 'Lock'
          `;
          return activity!.waiting >= connections;
        }, "every connection to wait for a mailbox");
      });
      await Promise.all(running);
    } finally {
      await Promise.allSettled(running);
      restore();
      await Promise.all([pool.close(), outside.close()]);
    }
  };

  test.each([2, 3])("syncs and sends at the same time all finish with %i database connections", async (connections) => {
    const provider = createProvider("imap");
    try {
      const prepared: { mailbox: Connected; draft: Awaited<ReturnType<typeof newDraft>>; key: string }[] = [];
      for (const key of ["first", "second", "third"]) {
        const mailbox = await connect(provider);
        const draft = await newDraft(mailbox, `Busy database ${key} ${connections}`);
        await settleDraftImports(mailbox.mailboxId);
        prepared.push({ mailbox, draft, key: `busy-${key}-${connections}` });
      }
      const mailboxes = prepared.map(({ mailbox }) => mailbox);
      const inbound = `busy-${connections}-${suffix}`;
      await provider.deliver(inboundSource(inbound, "Arrives while the database is busy"));

      await withFullPool(connections, mailboxes, () =>
        prepared.flatMap(({ mailbox, draft, key }) => [
          whenProviderFree(() => syncFolderBatch(mailbox.folderId(INBOX), async () => undefined)),
          send(mailbox, draft.id, draft.revision, key),
        ]),
      );

      expect(provider.submissions()).toBe(prepared.length);
      const imported = await sql<{ mailbox_id: string }[]>`
        SELECT mailbox_id FROM mail.message_contents
        WHERE message_id = ${`<inbound-${inbound}@example.test>`}
      `;
      expect(imported.map((row) => row.mailbox_id).sort()).toEqual(mailboxes.map((mailbox) => mailbox.mailboxId).sort());
    } finally {
      provider.restore();
    }
  });

  test("two sender addresses checked at the same time both finish with two database connections", async () => {
    const provider = createProvider("imap");
    const deliver = spyOn(imapSmtpConnector, "send").mockImplementation(async (_connection, request) => ({
      accepted: request.to.map((recipient) => recipient.address),
      rejected: [],
      response: "250 accepted",
      messageId: request.messageId,
    }));
    try {
      const mailboxes = [await connect(provider), await connect(provider)];
      await withFullPool(2, mailboxes, () =>
        mailboxes.map(async (mailbox) => {
          const verified = await verifySenderIdentity({
            context,
            mailboxId: mailbox.mailboxId,
            senderIdentityId: mailbox.identityId,
            bindingId: mailbox.bindingId,
            verificationRecipient: OWNER,
            savesSentAutomatically: true,
          });
          if (!verified.ok) throw new Error(verified.error.message);
        }),
      );
      expect(deliver).toHaveBeenCalledTimes(2);
    } finally {
      deliver.mockRestore();
      provider.restore();
    }
  });

  test("two forwards started at the same time both finish with two database connections", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const source = await receive(provider, mailbox, "busy-forward");

      const drafts: string[] = [];
      await withFullPool(2, [mailbox], () =>
        ["Anna", "Ben"].map(async (name) => {
          const draft = await createDraft({
            context,
            mailboxId: mailbox.mailboxId,
            input: {
              quoteSource: null,
              conversationId: source.conversation_id,
              intent: "forward",
              sourceMessageId: source.id,
              senderIdentityId: mailbox.identityId,
              to: [{ name, address: CUSTOMER }],
              cc: [],
              bcc: [],
              subject: "Fwd: Document request",
              body: "For you.",
              format: "plain",
            },
          });
          if (!draft.ok) throw new Error(draft.error.message);
          drafts.push(draft.data.id);
        }),
      );
      expect(drafts).toHaveLength(2);
      // The worker's exports would otherwise reach the mail server of the next test.
      for (const id of drafts) await waitForDraftExport(id, ["active"]);
    } finally {
      provider.restore();
    }
  });

  test("a completed append counts as the Sent copy even before the server's search lists it", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const draft = await newDraft(mailbox, "Search lag");
      provider.indexNewMessagesLate();
      const outbox = await send(mailbox, draft.id, draft.revision, "imap-lag");
      expect(provider.appends).toEqual(["Drafts", "Sent"]);
      expect((await sentProjection(mailbox, outbox.stable_message_id)).placements).toEqual([]);

      provider.indexEverything();
      await mailbox.syncAll();
      await waitForHydration(mailbox);
      expect(provider.appends).toEqual(["Drafts", "Sent"]);
      const projection = await sentProjection(mailbox, outbox.stable_message_id);
      expect(projection.messages.map((message) => message.id)).toEqual([outbox.message_id]);
      expect(projection.placements).toEqual(["Sent"]);
    } finally {
      provider.restore();
    }
  });

  test("when Gmail keeps no copy of a submission, Mail appends one on the last attempt only", async () => {
    const provider = createProvider("gmail");
    try {
      const mailbox = await connect(provider);
      const draft = await newDraft(mailbox, "Other relay");
      provider.setStoresSubmissions(false);
      const outbox = await send(mailbox, draft.id, draft.revision, "gmail-relay", "sent_sync_pending");
      const states: (string | null)[] = [];
      while (states.at(-1) !== "sent" && states.length < 4) states.push(await executeOutboxSubmission(outbox.id));
      expect(states).toEqual(["sent_sync_pending", "sent_sync_pending", "sent_sync_pending", "sent"]);
      expect(provider.appends.filter((path) => path === SENT)).toEqual([SENT]);
      expect((await sentProjection(mailbox, outbox.stable_message_id)).placements).toEqual([SENT]);
    } finally {
      provider.restore();
    }
  });

  test("a provider that saves sent mail itself gets no second copy and its copy shows in Sent at once", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      await sql`
        UPDATE mail.sender_identity_bindings SET saves_sent_automatically = true
        WHERE sender_identity_id = ${mailbox.identityId}::uuid
      `;
      const draft = await newDraft(mailbox, "Provider copy");
      provider.setStoresSubmissions(true);
      const outbox = await send(mailbox, draft.id, draft.revision, "imap-provider-saves");
      expect(provider.appends).toEqual(["Drafts"]);
      expect(provider.messagesWithId("Sent", outbox.stable_message_id)).toHaveLength(1);
      const projection = await sentProjection(mailbox, outbox.stable_message_id);
      expect(projection.placements).toEqual(["Sent"]);
      expect(projection.messages[0]!.sent_at).not.toBeNull();
    } finally {
      provider.restore();
    }
  });

  test("a fresh send uses one real IMAP connection for Sent and one SMTP submission", async () => {
    const provider = createProvider("imap");
    let wire: ReturnType<typeof sentWire> | undefined;
    try {
      const mailbox = await connect(provider, true);
      const draft = await newDraft(mailbox, "One send session");
      wire = sentWire(provider);
      const outbox = await send(mailbox, draft.id, draft.revision, "one-send-session");
      expect(wire.connections()).toBe(1);
      expect(wire.submissionsAtConnect).toEqual([1]);
      expect(provider.submissions()).toBe(1);
      expect(provider.messagesWithId("Sent", outbox.stable_message_id)).toHaveLength(1);
      expect(await delivery(outbox.id)).toMatchObject({ state: "sent", command_state: "confirmed" });
    } finally {
      wire?.connect.mockRestore();
      provider.restore();
    }
  });

  test("a dropped Sent session after SMTP keeps the delivery confirmed and never resends", async () => {
    const provider = createProvider("imap");
    let wire: ReturnType<typeof sentWire> | undefined;
    try {
      const mailbox = await connect(provider, true);
      const draft = await newDraft(mailbox, "Sent session dropped");
      wire = sentWire(provider, true);
      const outbox = await send(mailbox, draft.id, draft.revision, "sent-session-dropped", "sent_sync_pending");
      expect(wire.connections()).toBeGreaterThan(1);
      expect(provider.submissions()).toBe(1);
      expect(await delivery(outbox.id)).toMatchObject({ state: "sent_sync_pending", command_state: "confirmed", draft_state: "sent" });
      expect(provider.messagesWithId("Sent", outbox.stable_message_id)).toHaveLength(0);
    } finally {
      wire?.connect.mockRestore();
      provider.restore();
    }
  });

  for (const refunded of [false, true]) {
    test(`a ${refunded ? "refunded first attempt" : "retry"} with provider-effect evidence checks Sent before SMTP and reconciles its earlier copy`, async () => {
      const provider = createProvider("imap");
      try {
        const mailbox = await connect(provider);
        const draft = await newDraft(mailbox, "Earlier provider effect");
        // The first attempt reaches beginProviderEffect, but its SMTP connection fails before transfer.
        provider.failNextSubmission("ESOCKET", false);
        const outbox = await send(mailbox, draft.id, draft.revision, "earlier-effect", "scheduled");
        const [command] = await sql<{ provider_effect_attempt: number | null }[]>`
        SELECT provider_effect_attempt FROM mail.commands
        WHERE id = (SELECT command_id FROM mail.outbox_submissions WHERE id = ${outbox.id}::uuid)
      `;
        expect(command?.provider_effect_attempt).toBe(1);
        if (refunded) {
          // A refunded counter alone is not proof that a send never reached a provider effect.
          await sql`UPDATE mail.outbox_submissions SET attempt = 0 WHERE id = ${outbox.id}::uuid`;
          await sql`UPDATE mail.commands SET attempt = 0
          WHERE id = (SELECT command_id FROM mail.outbox_submissions WHERE id = ${outbox.id}::uuid)`;
        }
        // A provider copy appears before retry. Its stable Message-ID proves the earlier send.
        await provider.storeSent(
          `Message-ID: ${outbox.stable_message_id}\r\nDate: Sun, 01 Nov 2026 12:00:00 +0000\r\n\r\nEarlier copy`,
          false,
        );
        const searches = provider.searches();
        expect(await sendRetryNow(outbox.id)).toBe("reconciled_accepted");
        expect(provider.searches() - searches).toBe(1);
        expect(provider.submissions()).toBe(0);
        expect(await delivery(outbox.id)).toMatchObject({ state: "reconciled_accepted", command_state: "reconciled" });
      } finally {
        provider.restore();
      }
    });
  }

  test("an IMAP failure after SMTP accepted the message keeps the send confirmed and stores the copy later", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const draft = await newDraft(mailbox, "Dropped connection");
      provider.failSearchesAfterSubmission(1);
      const outbox = await send(mailbox, draft.id, draft.revision, "imap-dropped", "sent_sync_pending");
      const [command] = await sql<{ state: string }[]>`
        SELECT command.state
        FROM mail.outbox_submissions outbox
        JOIN mail.commands command ON command.id = outbox.command_id
        WHERE outbox.id = ${outbox.id}::uuid
      `;
      expect(command?.state).toBe("confirmed");
      expect(provider.appends).toEqual(["Drafts"]);

      expect(await executeOutboxSubmission(outbox.id)).toBe("sent");
      expect(provider.appends).toEqual(["Drafts", "Sent"]);
      expect((await sentProjection(mailbox, outbox.stable_message_id)).placements).toEqual(["Sent"]);
    } finally {
      provider.restore();
    }
  });

  const delivery = async (outboxId: string) => {
    const [row] = await sql<{ state: string; last_error_code: string | null; command_state: string; draft_state: string }[]>`
      SELECT outbox.state, outbox.last_error_code, command.state AS command_state, draft.state AS draft_state
      FROM mail.outbox_submissions outbox
      JOIN mail.commands command ON command.id = outbox.command_id
      JOIN mail.drafts draft ON draft.id = outbox.draft_id
      WHERE outbox.id = ${outboxId}::uuid
    `;
    return row;
  };

  const sendRetryNow = async (outboxId: string) => {
    await sql`UPDATE mail.outbox_submissions SET scheduled_at = now() - interval '1 second' WHERE id = ${outboxId}::uuid`;
    return executeOutboxSubmission(outboxId);
  };

  test("a send whose SMTP server cannot be reached is retried, and one that fails otherwise before transfer goes back to drafts", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const draft = await newDraft(mailbox, "SMTP unreachable");
      provider.failNextSubmission("ESOCKET", false);
      const outbox = await send(mailbox, draft.id, draft.revision, "smtp-unreachable", "scheduled");
      expect(await delivery(outbox.id)).toEqual({
        state: "scheduled",
        last_error_code: "OUTBOX_PREDISPATCH_RETRY",
        command_state: "queued",
        draft_state: "scheduled",
      });
      expect(await sendRetryNow(outbox.id)).toBe("sent");
      expect(provider.submissions()).toBe(1);
      expect(provider.messagesWithId("Sent", outbox.stable_message_id)).toHaveLength(1);

      // A worker lease lost while SMTP still connects is retried like the same loss before dispatch.
      const interrupted = await newDraft(mailbox, "Lease lost");
      provider.failNextSubmission("COMMAND_JOB_LEASE_LOST", false);
      const leaseLost = await send(mailbox, interrupted.id, interrupted.revision, "smtp-lease-lost", "scheduled");
      expect(await delivery(leaseLost.id)).toMatchObject({ state: "scheduled", last_error_code: "OUTBOX_PREDISPATCH_RETRY" });
      expect(await sendRetryNow(leaseLost.id)).toBe("sent");
      expect(provider.submissions()).toBe(2);

      const rejected = await newDraft(mailbox, "SMTP certificate");
      provider.failNextSubmission("ETLS", false);
      const failed = await send(mailbox, rejected.id, rejected.revision, "smtp-certificate", "failed");
      expect(await delivery(failed.id)).toEqual({
        state: "failed",
        last_error_code: "ETLS",
        command_state: "failed",
        draft_state: "draft",
      });
      expect(provider.submissions()).toBe(2);
    } finally {
      provider.restore();
    }
  });

  test("an SMTP rejection never sends twice and always ends visible: 4xx retries for about an hour, other 5xx fail at once", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const counters = async (outboxId: string) => {
        const [row] = await sql<{ outbox_attempt: number; command_attempt: number; retries: number | null; delay_seconds: number }[]>`
          SELECT outbox.attempt AS outbox_attempt, command.attempt AS command_attempt,
            (command.transport_metadata ->> 'smtpTransientRetries')::int AS retries,
            round(EXTRACT(EPOCH FROM (outbox.scheduled_at - now())))::int AS delay_seconds
          FROM mail.outbox_submissions outbox JOIN mail.commands command ON command.id = outbox.command_id
          WHERE outbox.id = ${outboxId}::uuid`;
        return row!;
      };
      // A temporary rejection at the end of DATA: the server took the bytes but accepted nothing.
      const draft = await newDraft(mailbox, "SMTP temporarily rejected");
      provider.failNextSubmission("EMESSAGE", true, 451);
      const outbox = await send(mailbox, draft.id, draft.revision, "smtp-4xx", "scheduled");
      expect(await delivery(outbox.id)).toEqual({
        state: "scheduled",
        last_error_code: "SMTP_TRANSIENT_REJECTION",
        command_state: "queued",
        draft_state: "scheduled",
      });
      expect(await counters(outbox.id)).toMatchObject({ outbox_attempt: 0, command_attempt: 1, retries: 1, delay_seconds: 30 });
      // More rejections than the general attempt budget keep the send waiting with a growing pause.
      // They give the outbox attempt back, so later steps keep their budget; the command's attempt
      // still counts, so no claim reuses the attempt its effect marker covers.
      for (let rejection = 2; rejection <= 7; rejection += 1) {
        provider.failNextSubmission("EMESSAGE", true, 451);
        expect(await sendRetryNow(outbox.id)).toBe("scheduled");
      }
      expect(await counters(outbox.id)).toMatchObject({ outbox_attempt: 0, command_attempt: 7, retries: 7, delay_seconds: 900 });
      expect(provider.submissions()).toBe(7);

      // A rejection after the hour returns the message to the drafts.
      await sql`
        UPDATE mail.commands command
        SET transport_metadata = transport_metadata || jsonb_build_object('smtpTransientSince', (now() - interval '61 minutes')::text)
        FROM mail.outbox_submissions outbox
        WHERE outbox.id = ${outbox.id}::uuid AND command.id = outbox.command_id`;
      provider.failNextSubmission("EMESSAGE", true, 451);
      await sendRetryNow(outbox.id);
      expect(provider.submissions()).toBe(8);
      expect(await delivery(outbox.id)).toMatchObject({ state: "failed", command_state: "failed", draft_state: "draft" });
      expect(await sendRetryNow(outbox.id)).toBeNull();
      expect(provider.submissions()).toBe(8);

      // A send that gets through after a rejection goes out once and keeps the full budget for its copy.
      const later = await newDraft(mailbox, "SMTP rejected once");
      provider.failNextSubmission("EMESSAGE", true, 421);
      const retried = await send(mailbox, later.id, later.revision, "smtp-4xx-once", "scheduled");
      expect(await sendRetryNow(retried.id)).toBe("sent");
      expect(provider.submissions()).toBe(10);
      expect(provider.messagesWithId("Sent", retried.stable_message_id)).toHaveLength(1);
      expect(await counters(retried.id)).toMatchObject({ outbox_attempt: 1, command_attempt: 2 });

      // A permanent rejection fails at once, without a second submission. A refused login (534/535)
      // waits for a new login instead; see the test after this one.
      for (const [code, responseCode, key] of [
        ["EENVELOPE", 550, "smtp-5xx"],
        ["EENVELOPE", 554, "smtp-554"],
      ] as const) {
        const rejected = await newDraft(mailbox, `SMTP ${responseCode}`);
        provider.failNextSubmission(code, false, responseCode);
        const failed = await send(mailbox, rejected.id, rejected.revision, key, "failed");
        expect(await delivery(failed.id)).toMatchObject({ state: "failed", command_state: "failed", draft_state: "draft" });
        expect(await sendRetryNow(failed.id)).toBeNull();
      }
      expect(provider.submissions()).toBe(10);
      expect(provider.messagesWithId("Sent", outbox.stable_message_id)).toHaveLength(0);
    } finally {
      provider.restore();
    }
  });

  test("a send whose IMAP server is unreachable before dispatch is retried instead of dropped", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const draft = await newDraft(mailbox, "IMAP unreachable");
      provider.failNextSearches(1, "CONNECT_TIMEOUT");
      const outbox = await send(mailbox, draft.id, draft.revision, "imap-unreachable", "scheduled", { previousEffect: true });
      expect(provider.submissions()).toBe(0);
      expect(await delivery(outbox.id)).toEqual({
        state: "scheduled",
        last_error_code: "OUTBOX_PREDISPATCH_RETRY",
        command_state: "queued",
        draft_state: "scheduled",
      });
      expect(await sendRetryNow(outbox.id)).toBe("sent");
      expect(provider.submissions()).toBe(1);
      expect(provider.messagesWithId("Sent", outbox.stable_message_id)).toHaveLength(1);
    } finally {
      provider.restore();
    }
  });

  test("a send whose pre-dispatch Sent lookup is throttled is sent at once with exactly one Sent copy", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const draft = await newDraft(mailbox, "IMAP throttled");
      provider.failNextSearches(1, "ETHROTTLE");
      const outbox = await send(mailbox, draft.id, draft.revision, "imap-throttled", "sent", { previousEffect: true });
      expect(provider.submissions()).toBe(1);
      expect(await delivery(outbox.id)).toMatchObject({ state: "sent", last_error_code: null, command_state: "confirmed" });
      expect(provider.messagesWithId("Sent", outbox.stable_message_id)).toHaveLength(1);
      expect((await sentProjection(mailbox, outbox.stable_message_id)).placements).toEqual(["Sent"]);
    } finally {
      provider.restore();
    }
  });

  /** A program of the person, and a way to end its key. */
  const program = async () => {
    const account = await serviceAccounts.createUserDelegated({ name: "Newsletter", delegatedUserId: userIds[0]! });
    if (!account.ok) throw new Error(account.error.message);
    const key = await serviceAccountCredentials.createApiToken({ serviceAccountId: account.data.id, name: "Newsletter", scopes: null });
    if (!key.ok) throw new Error(key.error.message);
    const signedIn = await serviceAccountCredentials.authenticateApiToken(key.data.token);
    if (!signedIn?.delegatedUser) throw new Error("Missing the key of the program");
    const as: MailRequestContext = {
      actor: {
        kind: "service_account",
        serviceAccount: signedIn.serviceAccount,
        delegatedUser: signedIn.delegatedUser,
        ...signedInLimit(signedIn.credential),
        credentialId: signedIn.credential.id,
        credentialExpiresAt: signedIn.credential.expiresAt,
      },
      accessSubject: { type: "user", userId: signedIn.delegatedUser.id },
    };
    const endKey = () =>
      serviceAccountCredentials.revoke({
        credentialId: signedIn.credential.id,
        system: { service: "mail", reason: "Test of a send after an earlier attempt" },
      });
    return { as, endKey };
  };
  const sent = { state: "reconciled_accepted", last_error_code: null, command_state: "reconciled", draft_state: "sent" };

  for (const [what, copy, searchFails, state] of [
    ["is sent when its copy is in Sent", true, null, sent],
    [
      "goes back to the drafts when Sent has no copy",
      false,
      null,
      { state: "failed", last_error_code: "SIGN_IN_ENDED", command_state: "failed", draft_state: "draft" },
    ],
    [
      "stays unclear while Mail cannot look in Sent",
      true,
      "ECONNRESET",
      { state: "unknown", last_error_code: "ECONNRESET", command_state: "ambiguous", draft_state: "sent" },
    ],
    [
      "stays unclear while the provider limits the search",
      true,
      "ETHROTTLE",
      { state: "unknown", last_error_code: "ETHROTTLE", command_state: "ambiguous", draft_state: "sent" },
    ],
  ] as const)
    test(`a send whose key ended after an earlier attempt ${what}, and goes out at most once`, async () => {
      const provider = createProvider("imap");
      try {
        const mailbox = await connect(provider);
        const { as, endKey } = await program();
        const draft = await newDraft(mailbox, `Earlier attempt ${what}`, as);
        // The server took the message and then answered with a temporary rejection.
        provider.setStoresSubmissions(copy);
        provider.failNextSubmission("EMESSAGE", true, 451);
        const key = `earlier-attempt-${copy}-${searchFails}`;
        const outbox = await send(mailbox, draft.id, draft.revision, key, "scheduled", { as });
        expect(provider.sentLookups()).toBe(0);
        await endKey();
        if (searchFails) provider.failNextSearches(1, searchFails);
        expect(await whenProviderFree(() => sendRetryNow(outbox.id))).toBe(state.state);
        expect(provider.sentLookups()).toBe(1);
        expect(await delivery(outbox.id)).toEqual(state);
        if (searchFails) {
          // The next check can look, and settles it.
          expect(await whenProviderFree(() => executeOutboxSubmission(outbox.id))).toBe("reconciled_accepted");
          expect(await delivery(outbox.id)).toEqual(sent);
        }
        expect(provider.submissions()).toBe(1);
        expect(provider.messagesWithId("Sent", outbox.stable_message_id)).toHaveLength(copy ? 1 : 0);
      } finally {
        provider.restore();
      }
    });

  test("a send whose key ended goes back to the drafts at once when no attempt reached the mail server", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const { as, endKey } = await program();
      const draft = await newDraft(mailbox, "Nothing reached SMTP", as);
      const outbox = await schedule(mailbox, draft.id, draft.revision, "never-reached-smtp", as);
      // An attempt before this one stopped before SMTP.
      await sql`UPDATE mail.outbox_submissions SET attempt = 1 WHERE id = ${outbox.id}::uuid`;
      await endKey();
      provider.failNextSearches(1, "CONNECT_TIMEOUT");
      expect(await whenProviderFree(() => sendRetryNow(outbox.id))).toBe("failed");
      expect(await delivery(outbox.id)).toMatchObject({ last_error_code: "SIGN_IN_ENDED", draft_state: "draft" });
      expect(provider.submissions()).toBe(0);
    } finally {
      provider.restore();
    }
  });

  test("an unproven Gmail send is checked again and proven by the copy the Sent folder sync finds", async () => {
    const provider = createProvider("gmail");
    try {
      const mailbox = await connect(provider);
      const draft = await newDraft(mailbox, "Lost confirmation");
      provider.indexNewMessagesLate();
      // Gmail stored the message, but the connection dropped before its confirmation arrived.
      provider.failNextSubmission("ECONNECTION", true);
      const outbox = await send(mailbox, draft.id, draft.revision, "gmail-lost-confirmation", "unknown");
      const checks: (string | null)[] = [];
      while (checks.at(-1) !== "needs_attention" && checks.length < 5)
        checks.push(await whenProviderFree(() => executeOutboxSubmission(outbox.id)));
      // Gmail's search may list its copy only later, so Mail checks a few more times before it gives up.
      expect(checks).toEqual(["unknown", "unknown", "unknown", "needs_attention"]);

      await mailbox.syncAll();
      // The synced copy's body is hydrated here, so no hydration worker holds the provider lease the check needs.
      await waitForHydration(mailbox);
      expect(await delivery(outbox.id)).toMatchObject({ state: "unknown", command_state: "ambiguous" });
      // Replaced credentials no longer match the send's pinned binding; the synced copy needs none.
      await sql`
        UPDATE mail.provider_connections connection
        SET secret_revision = connection.secret_revision + 1
        FROM mail.outbox_submissions submission
        JOIN mail.provider_bindings binding ON binding.id = submission.selected_binding_id
        WHERE submission.id = ${outbox.id}::uuid AND connection.id = binding.connection_id
      `;
      expect(await whenProviderFree(() => executeOutboxSubmission(outbox.id))).toBe("reconciled_accepted");
      expect(await delivery(outbox.id)).toEqual({
        state: "reconciled_accepted",
        last_error_code: null,
        command_state: "reconciled",
        draft_state: "sent",
      });
      expect(provider.submissions()).toBe(1);
      expect(provider.messagesWithId(SENT, outbox.stable_message_id)).toHaveLength(1);
      expect(provider.appends.filter((path) => path === SENT)).toEqual([]);
    } finally {
      provider.restore();
    }
  });

  test(
    "issued personal credentials retain their raw facts from HTTP send admission through the worker",
    () =>
      withAdminOAuth(
        async ({ userId, sessionHeaders, writeHeaders }) => {
          const sessionToken = sessionHeaders.cookie?.replace("session_token=", "");
          if (!sessionToken) throw new Error("Missing fixture sign-in");
          const keys = await personalApiKeys(userId, sessionToken);
          const readCredential = await serviceAccountCredentials.authenticateApiToken(keys.read.authorization.replace("Bearer ", ""));
          if (!readCredential) throw new Error("Missing issued Read credential");
          const provider = createProvider("imap");
          // beforeAll already started both workers. A second start loses their handles and
          // leaves exports running in later tests, including the import SQL meter (#6460).
          let projectionPaused = false;
          const resumeProjection = async () => {
            if (!projectionPaused) return;
            projectionPaused = false;
            await startDraftProjectionRuntime();
          };
          try {
            const mailbox = await connect(provider, false, "lock");
            const grant = await grantMailboxAccess({
              context,
              mailboxId: mailbox.mailboxId,
              principal: { type: "user", userId },
              permission: "write",
            });
            if (!grant.ok) throw new Error(grant.error.message);
            const [publicMailbox] = await sql<
              { short_id: string }[]
            >`SELECT short_id FROM mail.mailboxes WHERE id = ${mailbox.mailboxId}::uuid`;
            const [identity] = await sql<
              { short_id: string }[]
            >`SELECT short_id FROM mail.sender_identities WHERE id = ${mailbox.identityId}::uuid`;
            if (!publicMailbox || !identity) throw new Error("Missing public fixture identifiers");
            for (const [tier, headers, rawScopes] of [
              ["full", keys.full, []],
              ["capability-full", keys.full, []],
              ["read", keys.read, ["read"]],
              ["write", keys.write, ["write"]],
              ["session", sessionHeaders, []],
              ["oauth", writeHeaders, []],
              ["queued-read", keys.write, ["write"]],
            ] as const) {
              await resumeProjection();
              const draft = await newDraft(mailbox, `Credential send ${tier}`);
              const [publicDraft] = await sql<{ short_id: string }[]>`SELECT short_id FROM mail.drafts WHERE id = ${draft.id}::uuid`;
              if (!publicDraft) throw new Error("Missing public draft");
              const state = () => sql`SELECT
            (SELECT count(*)::int FROM mail.commands WHERE mailbox_id = ${mailbox.mailboxId}::uuid) AS commands,
            (SELECT count(*)::int FROM mail.outbox_submissions WHERE draft_id = ${draft.id}::uuid) AS outbox,
            (SELECT count(*)::int FROM mail.message_contents WHERE mailbox_id = ${mailbox.mailboxId}::uuid) AS messages,
            (SELECT count(*)::int FROM events.outbox WHERE app_id = 'mail') AS events,
            (SELECT count(*)::int FROM audit.events WHERE outcome = 'allowed' AND action LIKE 'mail.%') AS audits`;
              const expectedContentHash = await reviewedDraftContentHash(context, mailbox.mailboxId, draft.id, draft.revision);
              projectionPaused = true;
              await stopDraftProjectionRuntime();
              const before = await state();
              const submissions = provider.submissions();
              const response =
                tier === "capability-full"
                  ? await capabilityHttp("mail", mailCapabilities).request("/api/capabilities/v1/actions/mail/draft.send", {
                      method: "POST",
                      headers: { ...headers, "content-type": "application/json", "idempotency-key": `credential-send-${tier}-${suffix}` },
                      body: JSON.stringify({
                        target: { type: "mail.mailbox", id: publicMailbox.short_id },
                        input: {
                          draftId: publicDraft.short_id,
                          expectedRevision: draft.revision,
                          expectedContentHash,
                          senderIdentityId: identity.short_id,
                          undoSeconds: 0,
                        },
                      }),
                    })
                  : await mailApi.request(`/mailboxes/${publicMailbox.short_id}/commands`, {
                      method: "POST",
                      headers: { ...headers, "content-type": "application/json", "x-forwarded-for": uniqueCallerAddress() },
                      body: JSON.stringify({
                        kind: "send",
                        draftId: publicDraft.short_id,
                        expectedDraftRevision: draft.revision,
                        expectedContentHash,
                        senderIdentityId: identity.short_id,
                        undoSeconds: 0,
                        idempotencyKey: `credential-send-${tier}-${suffix}`,
                      }),
                    });
              if (tier === "read") {
                expect(response.status).toBe(403);
                expect(await state()).toEqual(before);
                expect(provider.submissions()).toBe(submissions);
                continue;
              }
              expect({ status: response.status, error: response.ok ? null : await response.json() }).toMatchObject({ status: 200 });
              const result: unknown = await response.json();
              const commandId =
                tier === "capability-full"
                  ? z.object({ data: z.object({ commandId: z.string().uuid() }) }).parse(result).data.commandId
                  : mailCommandSchema.parse(result).id;
              const [stored] = await sql<
                { credential_scopes: string[] }[]
              >`SELECT credential_scopes FROM mail.commands WHERE id = ${commandId}::uuid`;
              expect(stored?.credential_scopes).toEqual([...rawScopes]);
              if (tier === "queued-read") {
                // A previously accepted Read-key command still faces the worker's current credential ceiling.
                await sql`UPDATE mail.commands SET credential_id = ${readCredential.credential.id}::uuid, credential_scopes = ARRAY['read']::text[] WHERE id = ${commandId}::uuid`;
              }
              const [outbox] = await sql<
                { id: string }[]
              >`UPDATE mail.outbox_submissions SET scheduled_at = now() - interval '1 second', undo_until = NULL
            WHERE command_id = ${commandId}::uuid RETURNING id`;
              if (!outbox) throw new Error("Missing accepted send");
              expect(await whenProviderFree(() => executeOutboxSubmission(outbox.id))).toBe(tier === "queued-read" ? "failed" : "sent");
              expect(provider.submissions()).toBe(submissions + (tier === "queued-read" ? 0 : 1));
              if (tier === "queued-read")
                expect(await delivery(outbox.id)).toMatchObject({ command_state: "failed", last_error_code: "ACCESS_REVOKED" });
              else
                expect(await delivery(outbox.id)).toMatchObject({
                  state: "sent",
                  command_state: "confirmed",
                  draft_state: "sent",
                  last_error_code: null,
                });
            }
          } finally {
            provider.restore();
            await sql`DELETE FROM auth.service_accounts WHERE id = ${keys.accountId}::uuid`;
            await resumeProjection();
          }
        },
        { admin: false },
      ),
    90_000,
  );

  /** Schedules a send for an hour from now; `sendRetryNow` makes it due. */
  const schedule = async (mailbox: Connected, draftId: string, revision: number, key: string, as = context) => {
    const command = await createActorCommand({
      context: as,
      mailboxId: mailbox.mailboxId,
      input: {
        kind: "send",
        draftId,
        expectedDraftRevision: revision,
        expectedContentHash: await reviewedDraftContentHash(as, mailbox.mailboxId, draftId, revision),
        senderIdentityId: mailbox.identityId,
        scheduledAt: new Date(Date.now() + 60 * 60_000).toISOString(),
        undoSeconds: 0,
        idempotencyKey: `${key}-${suffix}`,
      },
      enqueue: false,
    });
    if (!command.ok) throw new Error(JSON.stringify(command.error));
    // Without an undo window, the send is due at its scheduled time alone.
    const [outbox] = await sql<{ id: string; stable_message_id: string; message_id: string; command_id: string }[]>`
      UPDATE mail.outbox_submissions SET undo_until = NULL
      WHERE command_id = ${command.data.id}::uuid
      RETURNING id, stable_message_id, message_id, command_id
    `;
    return outbox!;
  };

  test.each(["shared", "lock"] as const)(
    "scheduled new, reply, forward and legacy sends keep frozen inline logo bytes across replacement and removal (%s)",
    async (draftEditMode) => {
      const provider = createProvider("imap");
      try {
        const mailbox = await connect(provider, false, draftEditMode);
        const inbound = await receive(provider, mailbox, "inline-logo");
        const original = logoPng();
        const replacement = logoPng(1, 1, 255);
        const signature = await createComposeTemplate({
          context,
          mailboxId: mailbox.mailboxId,
          input: {
            kind: "signature",
            scope: "mailbox",
            name: "Inline logo",
            shortcut: "inlinelogo",
            body: "Regards\n\n{{ mailbox.logo }}",
          },
        });
        if (!signature.ok) throw new Error(signature.error.message);
        for (const intent of ["new", "reply", "forward", "legacy"] as const) {
          const uploaded = await updateMailboxComposeLogo({
            context,
            mailboxId: mailbox.mailboxId,
            input: { content: original.toString("base64"), altText: "Frozen logo", displayWidth: 220 },
          });
          if (!uploaded.ok) throw new Error(uploaded.error.message);
          const draft = await createDraft({
            context,
            mailboxId: mailbox.mailboxId,
            input: {
              quoteSource: null,
              senderIdentityId: mailbox.identityId,
              subject: `Inline ${intent}`,
              to: [{ name: "Customer", address: CUSTOMER }],
              cc: [],
              bcc: [{ name: null, address: "audit@example.test" }],
              format: "markdown",
              body: intent === "legacy" ? `Answer\n\n${markComposeTemplateSegment(signature.data.body)}` : "Answer",
              signatureTemplateId: intent === "legacy" ? null : signature.data.id,
              ...(intent === "reply" || intent === "forward"
                ? { intent, conversationId: inbound.conversation_id, sourceMessageId: inbound.id }
                : {}),
            },
          });
          if (!draft.ok) throw new Error(draft.error.message);
          const preview = await previewComposeDraft({
            context,
            mailboxId: mailbox.mailboxId,
            input: {
              // Preview accepts editable content, not the full saved-draft response.
              draft: {
                quoteSource: null,
                senderIdentityId: draft.data.senderIdentityId,
                signatureTemplateId: draft.data.signatureTemplateId,
                to: draft.data.to,
                cc: draft.data.cc,
                bcc: draft.data.bcc,
                subject: draft.data.subject,
                body: draft.data.body,
                format: draft.data.format,
                priority: draft.data.priority,
                requestDeliveryReceipt: draft.data.requestDeliveryReceipt,
                requestReadReceipt: draft.data.requestReadReceipt,
              },
              conversationId: draft.data.conversationId,
            },
          });
          expect(preview).toMatchObject({ ok: true });
          if (preview.ok) expect(preview.data.html).toContain(`src="data:image/png;base64,${original.toString("base64")}"`);
          const outbox = await schedule(mailbox, draft.data.id, draft.data.revision, `inline-logo-${intent}`);
          const [frozen] = await sql<{ draft_snapshot: unknown; inline_logo_version_id: string | null }[]>`
          SELECT draft_snapshot, inline_logo_version_id FROM mail.outbox_submissions WHERE id = ${outbox.id}::uuid
        `;
          const snapshot = outboundDraftSnapshotSchema.parse(frozen?.draft_snapshot);
          const logo = snapshot.inlineLogo;
          expect(logo).not.toBeNull();
          if (!logo) throw new Error("Send did not freeze the logo");
          expect(frozen?.inline_logo_version_id).toBe(logo.versionId);
          expect(snapshot.renderedHtml).toContain(`src="cid:${logo.contentId}"`);
          expect(snapshot.renderedHtml).not.toContain('src="http');
          expect(snapshot.renderedHtml).not.toContain("data:image");
          expect(snapshot.renderedText).toContain("Frozen logo");
          const projectedAttachments = await sql<
            {
              content_id: string;
              disposition: string;
              content_type: string;
              checksum: string;
              size_bytes: string | number;
              blob_id: string;
              part_content_id: string;
              part_disposition: string;
              part_blob_id: string;
              part_size_bytes: string | number;
              hydration_status: string;
            }[]
          >`
          SELECT attachment.content_id, attachment.disposition, attachment.content_type,
            attachment.checksum, attachment.size_bytes, attachment.blob_id,
            part.content_id AS part_content_id, part.disposition AS part_disposition,
            part.blob_id AS part_blob_id, part.size_bytes AS part_size_bytes, part.hydration_status
          FROM mail.outbox_submissions outbox
          JOIN mail.attachments attachment ON attachment.message_id = outbox.message_id
          JOIN mail.message_parts part ON part.id = attachment.part_id
          WHERE outbox.id = ${outbox.id}::uuid
        `;
          expect(projectedAttachments).toHaveLength(1);
          const projectedLogo = projectedAttachments[0];
          if (!projectedLogo) throw new Error("Projected inline logo missing");
          expect(projectedLogo).toMatchObject({
            content_id: `<${logo.contentId}>`,
            disposition: "inline",
            content_type: logo.contentType,
            checksum: logo.sha256,
            part_content_id: `<${logo.contentId}>`,
            part_disposition: "inline",
            part_blob_id: projectedLogo.blob_id,
            hydration_status: "complete",
          });
          expect(Number(projectedLogo.size_bytes)).toBe(original.byteLength);
          expect(Number(projectedLogo.part_size_bytes)).toBe(original.byteLength);
          expect(await readAll(createBlobReadable(projectedLogo.blob_id))).toEqual(original);
          expect(
            await updateMailboxComposeLogo({
              context,
              mailboxId: mailbox.mailboxId,
              input: { content: replacement.toString("base64"), altText: "Replacement" },
            }),
          ).toMatchObject({ ok: true });
          expect(await loadInlineLogoContent(logo)).toEqual(original);
          expect(await removeMailboxComposeLogo({ context, mailboxId: mailbox.mailboxId })).toMatchObject({ ok: true });
          for (const state of ["scheduled", "undo_window", "sending", "accepted", "sent_sync_pending", "unknown", "needs_attention"]) {
            await sql`UPDATE mail.outbox_submissions SET state = ${state} WHERE id = ${outbox.id}::uuid`;
            await deleteUnusedMailboxLogoVersions({ mailboxId: mailbox.mailboxId, limit: 10 });
            expect(await loadInlineLogoContent(logo)).toEqual(original);
          }
          await expect(loadInlineLogoContent({ ...logo, sha256: "0".repeat(64) })).rejects.toMatchObject({
            code: "INLINE_LOGO_UNAVAILABLE",
          });
          await expect(loadInlineLogoContent({ ...logo, byteLength: logo.byteLength + 1 })).rejects.toMatchObject({
            code: "INLINE_LOGO_UNAVAILABLE",
          });
          await sql`UPDATE mail.outbox_submissions SET state = 'scheduled', scheduled_at = now() - interval '1 second', undo_until = NULL WHERE id = ${outbox.id}::uuid`;
          if (intent === "new") {
            provider.failNextSubmission("ESOCKET", false);
            expect(await executeOutboxSubmission(outbox.id)).toBe("scheduled");
            await deleteUnusedMailboxLogoVersions({ mailboxId: mailbox.mailboxId, limit: 10 });
            expect(await loadInlineLogoContent(logo)).toEqual(original);
            await sql`UPDATE mail.outbox_submissions SET scheduled_at = now() - interval '1 second' WHERE id = ${outbox.id}::uuid`;
          }
          expect(await executeOutboxSubmission(outbox.id)).toBe("sent");
          const stored = provider.messagesWithId(provider.sentPath, outbox.stable_message_id)[0];
          if (!stored) throw new Error("Sent copy missing");
          const mime = await simpleParser(stored.source, { skipImageLinks: true });
          expect(mime.html).toContain(`src="cid:${logo.contentId}"`);
          expect(mime.attachments).toHaveLength(1);
          expect(mime.attachments[0]).toMatchObject({
            content: original,
            contentType: "image/png",
            contentDisposition: "inline",
            contentId: `<${logo.contentId}>`,
          });
          // A pending Sent copy keeps the version even after a terminal delivery outcome.
          await sql`UPDATE mail.outbox_submissions SET sent_copy_pending = true WHERE id = ${outbox.id}::uuid`;
          expect(await deleteUnusedMailboxLogoVersions({ mailboxId: mailbox.mailboxId, limit: 10 })).toBe(0);
          await sql`UPDATE mail.outbox_submissions SET sent_copy_pending = false WHERE id = ${outbox.id}::uuid`;
          expect(await deleteUnusedMailboxLogoVersions({ mailboxId: mailbox.mailboxId, limit: 10 })).toBe(1);
          expect(await sql`SELECT id FROM mail.mailbox_logo_versions WHERE id = ${logo.versionId}::uuid`).toHaveLength(0);
          const [cleared] = await sql<
            { inline_logo_version_id: string | null }[]
          >`SELECT inline_logo_version_id FROM mail.outbox_submissions WHERE id = ${outbox.id}::uuid`;
          expect(cleared?.inline_logo_version_id).toBeNull();
          await expect(loadInlineLogoContent(logo)).rejects.toMatchObject({ code: "INLINE_LOGO_UNAVAILABLE" });
          expect(await readAll(createBlobReadable(projectedLogo.blob_id))).toEqual(original);
        }
      } finally {
        provider.restore();
      }
    },
  );

  test("derived seeds keep selectable signatures and reject another user's private signature", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const sourceDraft = await newDraft(mailbox, "Derived signature source");
      const sent = await send(mailbox, sourceDraft.id, sourceDraft.revision, "derived-signature-source");
      const chosen = await createComposeTemplate({
        context,
        mailboxId: mailbox.mailboxId,
        input: {
          kind: "signature",
          scope: "mailbox",
          name: "Derived choice",
          shortcut: "derivedchoice",
          body: "Derived {{ actor.display_name }}",
        },
      });
      const privateSignature = await createComposeTemplate({
        context,
        mailboxId: mailbox.mailboxId,
        input: {
          kind: "signature",
          scope: "private",
          name: "Private choice",
          shortcut: "derivedprivate",
          body: "Private {{ actor.display_name }}",
        },
      });
      if (!chosen.ok) throw new Error(chosen.error.message);
      if (!privateSignature.ok) throw new Error(privateSignature.error.message);
      const [user] = await sql<{ id: string }[]>`
        INSERT INTO auth.users (uid, provider, profile, display_name)
        VALUES (${`derived-collaborator-${suffix}`}, 'local', 'user', 'Derived collaborator') RETURNING id
      `;
      if (!user || context.actor.kind !== "user") throw new Error("Missing derived collaborator");
      userIds.push(user.id);
      const collaborator: MailRequestContext = {
        ...context,
        actor: { kind: "user", user: { ...context.actor.user, id: user.id, uid: `derived-collaborator-${suffix}`, roles: ["user"] } },
        accessSubject: { type: "user", userId: user.id },
      };
      const grant = await grantMailboxAccess({
        context,
        mailboxId: mailbox.mailboxId,
        principal: { type: "user", userId: user.id },
        permission: "write",
      });
      if (!grant.ok) throw new Error(grant.error.message);
      for (const kind of ["edit_as_new", "resend"] as const) {
        const origin = {
          kind: "derive" as const,
          messageId: sent.message_id,
          input: { kind, senderIdentityId: mailbox.identityId, includeAttachments: false },
        };
        const seed = await prepareDraftSeed({ context: collaborator, mailboxId: mailbox.mailboxId, origin });
        if (!seed.ok) throw new Error(seed.error.message);
        const created = await materializeDraftSeed({
          context: collaborator,
          mailboxId: mailbox.mailboxId,
          input: {
            origin,
            idempotencyKey: crypto.randomUUID(),
            draft: {
              ...seed.data.content,
              signatureTemplateId: chosen.data.id,
              body: `Answer\n\n${markComposeTemplateSegment(chosen.data.body)}`,
            },
          },
        });
        expect(created).toMatchObject({ ok: true, data: { body: "Answer", signatureTemplateId: chosen.data.id } });
        if (!created.ok) throw new Error(created.error.message);
        const [stored] = await sql<{ body: string; signature: string | null }[]>`
          SELECT body_markdown AS body, signature_template_id AS signature FROM mail.drafts WHERE id = ${created.data.id}::uuid
        `;
        expect(stored).toEqual({ body: "Answer", signature: chosen.data.id });
        const key = crypto.randomUUID();
        expect(
          await materializeDraftSeed({
            context: collaborator,
            mailboxId: mailbox.mailboxId,
            input: { origin, idempotencyKey: key, draft: { ...seed.data.content, signatureTemplateId: privateSignature.data.id } },
          }),
        ).toMatchObject({ ok: false, error: { status: 400, message: "The selected signature is not available" } });
        const [rejected] = await sql<{ count: number }[]>`
          SELECT COUNT(*)::int AS count FROM mail.drafts WHERE mailbox_id = ${mailbox.mailboxId}::uuid AND derivation_key = ${key}
        `;
        expect(rejected?.count).toBe(0);
      }
    } finally {
      provider.restore();
    }
  });

  test("send snapshots put the selected signature between body and reply or forwarded history", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const inbound = await receive(provider, mailbox, "signature-order");
      const signature = await createComposeTemplate({
        context,
        mailboxId: mailbox.mailboxId,
        input: {
          kind: "signature",
          scope: "private",
          name: "Send signature",
          shortcut: "sendsig",
          body: "Signed by {{ actor.display_name }}",
        },
      });
      if (!signature.ok) throw new Error(signature.error.message);
      for (const [index, history] of [
        "",
        "Ada wrote:\n> Original history",
        "---------- Forwarded message ----------\nOriginal history",
      ].entries()) {
        const draft = await createDraft({
          context,
          mailboxId: mailbox.mailboxId,
          input: {
            quoteSource: null,
            cc: [],
            bcc: [],
            subject: "Signature test",
            senderIdentityId: mailbox.identityId,
            signatureTemplateId: signature.data.id,
            to: [{ name: "Customer", address: CUSTOMER }],
            body: ["My answer", history].filter(Boolean).join("\n\n"),
            format: "markdown",
            ...(history
              ? {
                  intent: index === 1 ? ("reply" as const) : ("forward" as const),
                  conversationId: inbound.conversation_id,
                  sourceMessageId: inbound.id,
                }
              : {}),
          },
        });
        if (!draft.ok) throw new Error(draft.error.message);
        expect(draft.data.body).not.toContain("Signed by");
        const outbox = await schedule(mailbox, draft.data.id, draft.data.revision, `signature-order-${index}`);
        const [row] = await sql<
          { snapshot: unknown }[]
        >`SELECT draft_snapshot AS snapshot FROM mail.outbox_submissions WHERE id = ${outbox.id}::uuid`;
        const snapshot = outboundDraftSnapshotSchema.parse(row?.snapshot);
        const text = snapshot.renderedText ?? "";
        const html = snapshot.renderedHtml ?? "";
        expect(text).toContain(`Signed by mail-sent-projection-${suffix}`);
        expect(html).toContain('class="mail-signature"');
        for (const output of [text, html]) {
          expect(output.indexOf("My answer")).toBeLessThan(output.indexOf("Signed by"));
          if (history) expect(output.indexOf("Signed by")).toBeLessThan(output.indexOf("Original history"));
          expect(output.match(/Signed by/g)).toHaveLength(1);
        }
        // The snapshot assertion is complete; release the reply box before testing the next mode.
        const cancelled = await cancelScheduledSend({
          context,
          mailboxId: mailbox.mailboxId,
          scheduledSendId: outbox.id,
          input: { disposition: "discard" },
        });
        expect(cancelled.ok).toBe(true);
      }
    } finally {
      provider.restore();
    }
  });

  test.each(["shared", "lock"] as const)(
    "sending a never-saved legacy draft fills its in-body signature once (%s)",
    async (draftEditMode) => {
      const provider = createProvider("imap");
      try {
        const mailbox = await connect(provider, false, draftEditMode);
        const signature = await createComposeTemplate({
          context,
          mailboxId: mailbox.mailboxId,
          input: {
            kind: "signature",
            scope: "private",
            name: "Legacy signature",
            shortcut: "legacysig",
            body: "Legacy {{ actor.display_name }}",
          },
        });
        if (!signature.ok) throw new Error(signature.error.message);
        const body = `Answer\n\n${markComposeTemplateSegment(signature.data.body)}`;
        const draft = await createDraft({
          context,
          mailboxId: mailbox.mailboxId,
          input: {
            quoteSource: null,
            cc: [],
            bcc: [],
            subject: "Signature test",
            senderIdentityId: mailbox.identityId,
            signatureTemplateId: null,
            to: [{ name: null, address: CUSTOMER }],
            body,
            format: "markdown",
          },
        });
        if (!draft.ok) throw new Error(draft.error.message);
        const outbox = await schedule(mailbox, draft.data.id, draft.data.revision, "legacy-signature");
        const [row] = await sql<
          { snapshot: unknown }[]
        >`SELECT draft_snapshot AS snapshot FROM mail.outbox_submissions WHERE id = ${outbox.id}::uuid`;
        const snapshot = outboundDraftSnapshotSchema.parse(row?.snapshot);
        expect(snapshot.renderedText).toBe(`Answer\n\nLegacy mail-sent-projection-${suffix}`);
        expect(snapshot.renderedHtml?.match(/Legacy /g)).toHaveLength(1);
        const [stored] = await sql<
          { body: string; signature: string | null }[]
        >`SELECT body_markdown AS body, signature_template_id AS signature FROM mail.drafts WHERE id = ${draft.data.id}::uuid`;
        // Shared admission moves the recognized legacy segment into its canonical selection.
        expect(stored).toEqual(draftEditMode === "shared" ? { body: "Answer", signature: signature.data.id } : { body, signature: null });
      } finally {
        provider.restore();
      }
    },
  );

  test("archived selected signatures are omitted from the send snapshot", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const signature = await createComposeTemplate({
        context,
        mailboxId: mailbox.mailboxId,
        input: {
          kind: "signature",
          scope: "private",
          name: "Archived signature",
          shortcut: "archivedsig",
          body: "Archived signature",
        },
      });
      if (!signature.ok) throw new Error(signature.error.message);
      const draft = await createDraft({
        context,
        mailboxId: mailbox.mailboxId,
        input: {
          quoteSource: null,
          cc: [],
          bcc: [],
          subject: "Signature test",
          senderIdentityId: mailbox.identityId,
          signatureTemplateId: signature.data.id,
          to: [{ name: null, address: CUSTOMER }],
          body: "Answer",
          format: "plain",
        },
      });
      if (!draft.ok) throw new Error(draft.error.message);
      expect(
        (
          await archiveComposeTemplate({
            context,
            mailboxId: mailbox.mailboxId,
            templateId: signature.data.id,
            input: { expectedRevision: signature.data.revision },
          })
        ).ok,
      ).toBeTrue();
      const outbox = await schedule(mailbox, draft.data.id, draft.data.revision, "archived-signature");
      const [row] = await sql<
        { snapshot: unknown }[]
      >`SELECT draft_snapshot AS snapshot FROM mail.outbox_submissions WHERE id = ${outbox.id}::uuid`;
      const snapshot = outboundDraftSnapshotSchema.parse(row?.snapshot);
      expect(snapshot.renderedText).toBe("Answer");
      expect(snapshot.renderedHtml).toBeNull();
    } finally {
      provider.restore();
    }
  });

  /** Leaves the outbox as a worker does that claimed it eleven minutes ago and then stopped. */
  const stopWorkerAfterClaim = async (outboxId: string, state: "sending" | "unknown", effectStarted: boolean) => {
    await sql`
      UPDATE mail.outbox_submissions
      SET state = ${state}, attempt = attempt + 1, scheduled_at = now() - interval '11 minutes', undo_until = NULL
      WHERE id = ${outboxId}::uuid
    `;
    await sql`
      UPDATE mail.commands command
      SET
        state = 'executing',
        attempt = command.attempt + 1,
        started_at = now() - interval '11 minutes',
        worker_heartbeat_at = now() - interval '11 minutes',
        finished_at = NULL,
        provider_effect_started_at = CASE WHEN ${effectStarted} THEN now() - interval '11 minutes' ELSE command.provider_effect_started_at END,
        provider_effect_attempt = CASE WHEN ${effectStarted} THEN command.attempt + 1 ELSE command.provider_effect_attempt END
      FROM mail.outbox_submissions outbox
      WHERE outbox.id = ${outboxId}::uuid AND command.id = outbox.command_id
    `;
    if (state === "sending") {
      await sql`
        UPDATE mail.drafts draft SET state = 'sending'
        FROM mail.outbox_submissions outbox
        WHERE outbox.id = ${outboxId}::uuid AND draft.id = outbox.draft_id
      `;
    }
  };

  test("a send whose worker stopped before SMTP goes back to the queue, and one that reached SMTP is checked instead", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const unsent = await newDraft(mailbox, "Worker stopped early");
      const early = await schedule(mailbox, unsent.id, unsent.revision, "stopped-before-smtp");
      await stopWorkerAfterClaim(early.id, "sending", false);
      const dispatched = await newDraft(mailbox, "Worker stopped during SMTP");
      const late = await schedule(mailbox, dispatched.id, dispatched.revision, "stopped-during-smtp");
      await stopWorkerAfterClaim(late.id, "sending", true);

      await recoverStaleExecutions();
      // Nothing reached SMTP, so the message is still unsent and goes out on its next attempt.
      expect(await delivery(early.id)).toEqual({
        state: "scheduled",
        last_error_code: "WORKER_LEASE_EXPIRED",
        command_state: "queued",
        draft_state: "scheduled",
      });
      expect(await sendRetryNow(early.id)).toBe("sent");
      expect(provider.submissions()).toBe(1);
      // SMTP may have the other message already, so it is checked and never sent twice.
      expect(await delivery(late.id)).toMatchObject({
        state: "unknown",
        last_error_code: "WORKER_LEASE_EXPIRED",
        command_state: "ambiguous",
      });
    } finally {
      provider.restore();
    }
  });

  test("a send whose lease is lost after the Sent check and before SMTP goes back to the queue", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const draft = await newDraft(mailbox, "Lease lost before SMTP");
      const outbox = await schedule(mailbox, draft.id, draft.revision, "lease-lost-before-smtp");
      await sql`UPDATE mail.outbox_submissions SET scheduled_at = now() - interval '1 second' WHERE id = ${outbox.id}::uuid`;
      await sql`UPDATE mail.outbox_submissions SET attempt = 1 WHERE id = ${outbox.id}::uuid`;
      await sql`UPDATE mail.commands SET attempt = 1, provider_effect_attempt = 1, provider_effect_started_at = now()
        WHERE id = (SELECT command_id FROM mail.outbox_submissions WHERE id = ${outbox.id}::uuid)`;
      const searchesBefore = provider.searches();
      // The job's lease renews fine until the send has looked for an earlier copy in Sent.
      const leaseLost = executeOutboxSubmissionWithHeartbeat(outbox.id, async () => {
        if (provider.searches() > searchesBefore) {
          throw Object.assign(new Error("Mail outbox job lease was lost"), { code: "COMMAND_JOB_LEASE_LOST" });
        }
      });
      await expect(leaseLost).rejects.toMatchObject({ code: "COMMAND_JOB_LEASE_LOST" });
      expect(await delivery(outbox.id)).toEqual({
        state: "scheduled",
        last_error_code: "OUTBOX_PREDISPATCH_RETRY",
        command_state: "queued",
        draft_state: "scheduled",
      });
      expect(provider.submissions()).toBe(0);
      expect(await sendRetryNow(outbox.id)).toBe("sent");
      expect(provider.submissions()).toBe(1);
    } finally {
      provider.restore();
    }
  });

  test("an unproven send whose check stopped with its worker is checked again", async () => {
    const provider = createProvider("gmail");
    try {
      const mailbox = await connect(provider);
      const draft = await newDraft(mailbox, "Check interrupted");
      provider.indexNewMessagesLate();
      provider.failNextSubmission("ECONNECTION", true);
      const outbox = await send(mailbox, draft.id, draft.revision, "check-interrupted", "unknown");
      await stopWorkerAfterClaim(outbox.id, "unknown", true);
      expect(await executeOutboxSubmission(outbox.id)).toBeNull();

      await recoverStaleExecutions();
      expect(await delivery(outbox.id)).toMatchObject({ state: "unknown", command_state: "ambiguous" });
      provider.indexEverything();
      expect(await executeOutboxSubmission(outbox.id)).toBe("reconciled_accepted");
      expect(provider.submissions()).toBe(1);
    } finally {
      provider.restore();
    }
  });

  const MISTYPED = "custmer@example.test";

  /** A draft to the customer and to a mistyped address that SMTP refuses. */
  const partlyDeliverableDraft = async (mailbox: Connected, subject: string) => {
    const created = await createDraft({
      context,
      mailboxId: mailbox.mailboxId,
      input: {
        quoteSource: null,
        senderIdentityId: mailbox.identityId,
        to: [
          { name: "Customer", address: CUSTOMER },
          { name: "Typo", address: MISTYPED },
        ],
        cc: [],
        bcc: [],
        subject,
        body: "The report is ready.",
        format: "plain",
      },
    });
    if (!created.ok) throw new Error(JSON.stringify(created.error));
    await waitForDraftExport(created.data.id, ["active"]);
    return created.data;
  };

  test("a check whose worker stopped during the last attempt gives up without asking the provider again", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const draft = await newDraft(mailbox, "Last check interrupted");
      provider.failNextSubmission("ECONNECTION", true);
      const outbox = await send(mailbox, draft.id, draft.revision, "last-check-interrupted", "unknown");
      await sql`UPDATE mail.outbox_submissions SET attempt = ${OUTBOX_MAX_ATTEMPTS - 1} WHERE id = ${outbox.id}::uuid`;
      await stopWorkerAfterClaim(outbox.id, "unknown", true);
      await recoverStaleExecutions();

      const searches = provider.searches();
      expect(await executeOutboxSubmission(outbox.id)).toBe("needs_attention");
      expect(provider.searches()).toBe(searches);
      expect(await delivery(outbox.id)).toEqual({
        state: "needs_attention",
        last_error_code: "AMBIGUOUS_SMTP_OUTCOME",
        command_state: "needs_attention",
        draft_state: "sent",
      });
      expect(provider.submissions()).toBe(1);
    } finally {
      provider.restore();
    }
  });

  test("every settled send records one feed event in its conversation, with its outcome", async () => {
    const sentEvents = async (outboxId: string) =>
      sql<
        {
          conversation_id: string | null;
          outcome: string;
          metadata: { result: string; intent: string | null; code: string | null; outboundMessageId: string | null };
        }[]
      >`
        SELECT activity.conversation_id, activity.outcome, activity.metadata
        FROM mail.activity_events activity
        JOIN mail.outbox_submissions outbox ON outbox.command_id = activity.command_id
        WHERE outbox.id = ${outboxId}::uuid AND activity.action = 'message.sent'
      `;
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const inbound = await receive(provider, mailbox, "feed-reply");
      const reply = await replyDraft(mailbox, inbound);
      const sent = await send(mailbox, reply.id, reply.revision, "feed-reply");
      expect(await sentEvents(sent.id)).toEqual([
        {
          conversation_id: inbound.conversation_id,
          outcome: "confirmed",
          metadata: { result: "sent", intent: "reply", code: null, outboundMessageId: sent.message_id },
        },
      ]);

      // A new message names the conversation it started once it is sent.
      const fresh = await newDraft(mailbox, "Feed new message");
      const started = await send(mailbox, fresh.id, fresh.revision, "feed-new");
      const [newEvent] = await sentEvents(started.id);
      expect(newEvent?.metadata).toEqual({ result: "sent", intent: "new", code: null, outboundMessageId: started.message_id });
      expect(newEvent?.conversation_id).toBe((await sentProjection(mailbox, started.stable_message_id)).messages[0]!.conversation_id);
      expect(newEvent?.conversation_id).not.toBeNull();

      const rejected = await newDraft(mailbox, "Feed failed send");
      provider.failNextSubmission("ETLS", false);
      const failed = await send(mailbox, rejected.id, rejected.revision, "feed-failed", "failed");
      expect((await sentEvents(failed.id)).map((row) => [row.outcome, row.metadata.result, row.metadata.code])).toEqual([
        ["failed", "failed", "ETLS"],
      ]);

      const partly = await partlyDeliverableDraft(mailbox, "Feed partial send");
      provider.refuseRecipient(MISTYPED);
      const partial = await send(mailbox, partly.id, partly.revision, "feed-partial", "needs_attention");
      expect((await sentEvents(partial.id)).map((row) => [row.outcome, row.metadata.result])).toEqual([["failed", "partial"]]);
    } finally {
      provider.restore();
    }
  });

  test("a message only some recipients accept is stored in Sent and still needs attention", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const draft = await partlyDeliverableDraft(mailbox, "Partly delivered");
      provider.refuseRecipient(MISTYPED);
      const outbox = await send(mailbox, draft.id, draft.revision, "partial", "needs_attention");
      expect(await delivery(outbox.id)).toEqual({
        state: "needs_attention",
        last_error_code: "SMTP_PARTIAL_ACCEPTANCE",
        command_state: "needs_attention",
        draft_state: "sent",
      });
      expect(provider.messagesWithId("Sent", outbox.stable_message_id)).toHaveLength(1);
      const projection = await sentProjection(mailbox, outbox.stable_message_id);
      expect(projection.placements).toEqual(["Sent"]);
      expect(projection.messages[0]!.sent_at).not.toBeNull();
      const [accepted] = await sql<{ accepted_at: Date | null }[]>`
        SELECT accepted_at FROM mail.outbox_submissions WHERE id = ${outbox.id}::uuid
      `;
      expect(accepted?.accepted_at).not.toBeNull();
    } finally {
      provider.restore();
    }
  });

  const partialDelivery = {
    state: "needs_attention",
    last_error_code: "SMTP_PARTIAL_ACCEPTANCE",
    command_state: "needs_attention",
    draft_state: "sent",
  };

  test("a message only some recipients accept gets its Sent copy when storing it fails at first", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const draft = await partlyDeliverableDraft(mailbox, "Partly delivered, copy later");
      provider.refuseRecipient(MISTYPED);
      provider.failSearchesAfterSubmission(1);
      const outbox = await send(mailbox, draft.id, draft.revision, "partial-copy-later", "needs_attention");
      expect(provider.appends).toEqual(["Drafts"]);

      // The retry stores the copy and places it in Sent; the send still needs attention for the refused recipient.
      expect(await executeOutboxSubmission(outbox.id)).toBe("needs_attention");
      expect(provider.appends).toEqual(["Drafts", "Sent"]);
      expect(provider.messagesWithId("Sent", outbox.stable_message_id)).toHaveLength(1);
      expect((await sentProjection(mailbox, outbox.stable_message_id)).placements).toEqual(["Sent"]);
      expect(await delivery(outbox.id)).toEqual(partialDelivery);

      // Nothing is left to retry, so no later run stores a second copy or sends again.
      expect(await executeOutboxSubmission(outbox.id)).toBeNull();
      expect(provider.appends).toEqual(["Drafts", "Sent"]);
      expect(provider.submissions()).toBe(1);
    } finally {
      provider.restore();
    }
  });

  test("when Gmail's search lags behind a partly accepted send, Mail waits for Gmail's copy instead of adding one", async () => {
    const provider = createProvider("gmail");
    try {
      const mailbox = await connect(provider);
      const draft = await partlyDeliverableDraft(mailbox, "Partly delivered, Gmail lag");
      provider.refuseRecipient(MISTYPED);
      provider.indexNewMessagesLate();
      const outbox = await send(mailbox, draft.id, draft.revision, "partial-gmail-lag", "needs_attention");
      expect((await sentProjection(mailbox, outbox.stable_message_id)).placements).toEqual([]);

      provider.indexEverything();
      expect(await executeOutboxSubmission(outbox.id)).toBe("needs_attention");
      expect(provider.appends.filter((path) => path === SENT)).toEqual([]);
      expect(provider.messagesWithId(SENT, outbox.stable_message_id)).toHaveLength(1);
      expect((await sentProjection(mailbox, outbox.stable_message_id)).placements).toEqual([SENT]);
      expect(await delivery(outbox.id)).toEqual(partialDelivery);
      expect(await executeOutboxSubmission(outbox.id)).toBeNull();
    } finally {
      provider.restore();
    }
  });

  test("when Gmail keeps no copy of a partly accepted submission, Mail appends one on the last attempt only", async () => {
    const provider = createProvider("gmail");
    try {
      const mailbox = await connect(provider);
      const draft = await partlyDeliverableDraft(mailbox, "Partly delivered, other relay");
      provider.refuseRecipient(MISTYPED);
      provider.setStoresSubmissions(false);
      const outbox = await send(mailbox, draft.id, draft.revision, "partial-gmail-relay", "needs_attention");
      const states: (string | null)[] = [];
      for (let run = 0; run < OUTBOX_MAX_ATTEMPTS; run += 1) states.push(await executeOutboxSubmission(outbox.id));
      expect(states).toEqual([...Array<string>(OUTBOX_MAX_ATTEMPTS - 1).fill("needs_attention"), null]);
      expect(provider.appends.filter((path) => path === SENT)).toEqual([SENT]);
      expect((await sentProjection(mailbox, outbox.stable_message_id)).placements).toEqual([SENT]);
      expect(await delivery(outbox.id)).toEqual(partialDelivery);
      expect(provider.submissions()).toBe(1);
    } finally {
      provider.restore();
    }
  });

  test("the Sent copy of a partly accepted send is retried until the last attempt, and the send keeps its outcome", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const draft = await partlyDeliverableDraft(mailbox, "Partly delivered, Sent unavailable");
      provider.refuseRecipient(MISTYPED);
      // Every look into Sent fails: the one right after SMTP and each retry's.
      provider.failSearchesAfterSubmission(OUTBOX_MAX_ATTEMPTS);
      const outbox = await send(mailbox, draft.id, draft.revision, "partial-sent-unavailable", "needs_attention");
      const states: (string | null)[] = [];
      for (let run = 0; run < OUTBOX_MAX_ATTEMPTS; run += 1) states.push(await executeOutboxSubmission(outbox.id));
      expect(states).toEqual([...Array<string>(OUTBOX_MAX_ATTEMPTS - 1).fill("needs_attention"), null]);
      expect(provider.appends).toEqual(["Drafts"]);
      expect(await delivery(outbox.id)).toEqual(partialDelivery);
      expect(provider.submissions()).toBe(1);
    } finally {
      provider.restore();
    }
  });

  test("deleting the mailbox stops the Sent copy retry of a partly accepted send", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const draft = await partlyDeliverableDraft(mailbox, "Partly delivered, mailbox deleted");
      provider.refuseRecipient(MISTYPED);
      provider.failSearchesAfterSubmission(1);
      const outbox = await send(mailbox, draft.id, draft.revision, "partial-mailbox-deleted", "needs_attention");
      await pauseDeletedMailboxExecution(mailbox.mailboxId);
      expect(await executeOutboxSubmission(outbox.id)).toBeNull();
      expect(provider.appends).toEqual(["Drafts"]);
      expect(await delivery(outbox.id)).toEqual(partialDelivery);
    } finally {
      provider.restore();
    }
  });

  const copyRetry = async (outboxId: string) => {
    const [row] = await sql<{ attempt: number; sent_copy_pending: boolean }[]>`
      SELECT attempt, sent_copy_pending FROM mail.outbox_submissions WHERE id = ${outboxId}::uuid
    `;
    return row;
  };

  test("a message only some recipients accept on the last attempt still gets one more try at its Sent copy", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const draft = await partlyDeliverableDraft(mailbox, "Partly delivered on the last attempt");
      const outbox = await schedule(mailbox, draft.id, draft.revision, "partial-last-attempt");
      // The earlier attempts could not reach the provider, so SMTP answers on the last one.
      await sql`UPDATE mail.outbox_submissions SET attempt = ${OUTBOX_MAX_ATTEMPTS - 1} WHERE id = ${outbox.id}::uuid`;
      provider.refuseRecipient(MISTYPED);
      provider.failSearchesAfterSubmission(1);
      expect(await sendRetryNow(outbox.id)).toBe("needs_attention");
      expect(provider.appends).toEqual(["Drafts"]);

      // Like a message every recipient accepted, it gets one more try, which stores the copy.
      expect(await executeOutboxSubmission(outbox.id)).toBe("needs_attention");
      expect(provider.appends).toEqual(["Drafts", "Sent"]);
      expect((await sentProjection(mailbox, outbox.stable_message_id)).placements).toEqual(["Sent"]);
      expect(await delivery(outbox.id)).toEqual(partialDelivery);
      expect(await executeOutboxSubmission(outbox.id)).toBeNull();
      expect(provider.submissions()).toBe(1);
    } finally {
      provider.restore();
    }
  });

  test("an operator's reconcile of a partly accepted send checks it once from its recorded SMTP answer", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const draft = await partlyDeliverableDraft(mailbox, "Partly delivered, reconciled by an operator");
      provider.refuseRecipient(MISTYPED);
      provider.failSearchesAfterSubmission(1);
      const outbox = await send(mailbox, draft.id, draft.revision, "partial-operator-reconcile", "needs_attention");
      const [target] = await sql<{ command_id: string }[]>`
        SELECT command_id FROM mail.outbox_submissions WHERE id = ${outbox.id}::uuid
      `;
      const reconcile = await createMailCommand({
        context,
        mailboxId: mailbox.mailboxId,
        input: { kind: "reconcile_effect", commandId: target!.command_id, idempotencyKey: `operator-reconciles-partial-${suffix}` },
        enqueue: false,
      });
      if (!reconcile.ok) throw new Error(JSON.stringify(reconcile.error));
      expect(await executeMaintenanceCommand(reconcile.data.id, undefined, { enqueueWork: false })).toBe("confirmed");

      // The reconcile checks the send: the recorded SMTP answer settles its partial outcome again, its
      // copy is stored, and nothing is submitted a second time.
      expect(await delivery(outbox.id)).toMatchObject({ state: "unknown", command_state: "ambiguous" });
      expect(await executeOutboxSubmission(outbox.id)).toBe("needs_attention");
      expect(await delivery(outbox.id)).toMatchObject({ state: "needs_attention", last_error_code: "SMTP_PARTIAL_ACCEPTANCE" });
      expect(await copyRetry(outbox.id)).toMatchObject({ sent_copy_pending: false });
      expect(provider.submissions()).toBe(1);
      expect(provider.appends).toEqual(["Drafts", "Sent"]);
      expect(await executeOutboxSubmission(outbox.id)).toBeNull();
    } finally {
      provider.restore();
    }
  });

  test("an operator's reconcile of an unclear send checks Sent and settles it without sending again", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const draft = await newDraft(mailbox, "Unclear, then reconciled");
      // The connection dropped after the server received the message; Sent has no copy yet.
      provider.failNextSubmission("ECONNECTION", true);
      const outbox = await send(mailbox, draft.id, draft.revision, "operator-reconciles-unclear", "unknown");
      expect(await executeOutboxSubmission(outbox.id)).toBe("needs_attention");
      expect(await delivery(outbox.id)).toMatchObject({ last_error_code: "AMBIGUOUS_SMTP_OUTCOME", command_state: "needs_attention" });

      // The copy shows up later, for example after the server's own delay.
      await provider.storeSent(`Message-ID: ${outbox.stable_message_id}\r\nSubject: Unclear, then reconciled\r\n\r\nBody\r\n`, false);
      const [target] = await sql<{ command_id: string }[]>`
        SELECT command_id FROM mail.outbox_submissions WHERE id = ${outbox.id}::uuid
      `;
      const reconcile = await createMailCommand({
        context,
        mailboxId: mailbox.mailboxId,
        input: { kind: "reconcile_effect", commandId: target!.command_id, idempotencyKey: `operator-reconcile-of-unclear-${suffix}` },
        enqueue: false,
      });
      if (!reconcile.ok) throw new Error(JSON.stringify(reconcile.error));
      const attempts = () =>
        sql<{ outbox_attempt: number; command_attempt: number }[]>`
          SELECT outbox.attempt AS outbox_attempt, command.attempt AS command_attempt
          FROM mail.outbox_submissions outbox JOIN mail.commands command ON command.id = outbox.command_id
          WHERE outbox.id = ${outbox.id}::uuid`;
      // Its checks were used up, as for a provider that saves sent mail itself.
      await sql`UPDATE mail.outbox_submissions SET attempt = 5 WHERE id = ${outbox.id}::uuid`;
      const [before] = await attempts();
      expect(await executeMaintenanceCommand(reconcile.data.id, undefined, { enqueueWork: false })).toBe("confirmed");
      // The attempts fence the outbox worker, so a stale worker never matches the check's claim.
      expect(await attempts()).toEqual([before!]);

      expect(await executeOutboxSubmission(outbox.id)).toBe("reconciled_accepted");
      expect(await delivery(outbox.id)).toEqual({
        state: "reconciled_accepted",
        last_error_code: null,
        command_state: "reconciled",
        draft_state: "sent",
      });
      expect(provider.submissions()).toBe(1);
      // The feed reports each outcome once: unclear, which the check that gave up repeated (#2522), then sent.
      const feed = await sql<{ result: string }[]>`
        SELECT metadata ->> 'result' AS result FROM mail.activity_events
        WHERE target_id = ${outbox.id}::uuid AND action = 'message.sent'
        ORDER BY id
      `;
      expect(feed.map((row) => row.result)).toEqual(["unknown", "sent"]);
    } finally {
      provider.restore();
    }
  });

  test("a lost lease gives back only the attempt of a Sent copy retry that had not started", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const draft = await partlyDeliverableDraft(mailbox, "Partly delivered, lease lost during the copy");
      provider.refuseRecipient(MISTYPED);
      provider.failSearchesAfterSubmission(1);
      const outbox = await send(mailbox, draft.id, draft.revision, "partial-copy-lease-lost", "needs_attention");
      const leaseLost = () => Object.assign(new Error("Mail outbox job lease was lost"), { code: "COMMAND_JOB_LEASE_LOST" });
      /** Runs the retry with a job lease that is lost once the retry looked into Sent. */
      const loseLeaseAfterSearch = () => {
        const searches = provider.searches();
        return executeOutboxSubmissionWithHeartbeat(outbox.id, async () => {
          if (provider.searches() > searches) throw leaseLost();
        });
      };

      // The retry asked the provider before its lease was lost, so its attempt stays used.
      await expect(loseLeaseAfterSearch()).rejects.toMatchObject({ code: "COMMAND_JOB_LEASE_LOST" });
      expect(await copyRetry(outbox.id)).toEqual({ attempt: 2, sent_copy_pending: true });

      // Lost before the last retry began: nothing ran, so that retry is still to come.
      await sql`UPDATE mail.outbox_submissions SET attempt = ${OUTBOX_MAX_ATTEMPTS - 1} WHERE id = ${outbox.id}::uuid`;
      const searches = provider.searches();
      const unstarted = executeOutboxSubmissionWithHeartbeat(outbox.id, async () => {
        throw leaseLost();
      });
      await expect(unstarted).rejects.toMatchObject({ code: "COMMAND_JOB_LEASE_LOST" });
      expect(provider.searches()).toBe(searches);
      expect(await copyRetry(outbox.id)).toEqual({ attempt: OUTBOX_MAX_ATTEMPTS - 1, sent_copy_pending: true });

      // Lost during the last retry: the retry ends, and nothing asks the provider again.
      await expect(loseLeaseAfterSearch()).rejects.toMatchObject({ code: "COMMAND_JOB_LEASE_LOST" });
      expect(await copyRetry(outbox.id)).toEqual({ attempt: OUTBOX_MAX_ATTEMPTS, sent_copy_pending: false });
      const searchesAfterLastRetry = provider.searches();
      expect(await executeOutboxSubmission(outbox.id)).toBeNull();
      expect(provider.searches()).toBe(searchesAfterLastRetry);
      expect(provider.appends).toEqual(["Drafts"]);
      expect(await delivery(outbox.id)).toEqual(partialDelivery);
      expect(provider.submissions()).toBe(1);
    } finally {
      provider.restore();
    }
  });

  test("a partly accepted send whose lease is lost after SMTP answered keeps its partial outcome", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const draft = await partlyDeliverableDraft(mailbox, "Lease lost after a partial answer");
      provider.refuseRecipient(MISTYPED);
      // This server stores what it sends in Sent itself, so the copy is there right after SMTP.
      provider.setStoresSubmissions(true);
      const outbox = await schedule(mailbox, draft.id, draft.revision, "lease-lost-after-partial-answer");
      await sql`UPDATE mail.outbox_submissions SET scheduled_at = now() - interval '1 second' WHERE id = ${outbox.id}::uuid`;
      const leaseLost = executeOutboxSubmissionWithHeartbeat(outbox.id, async () => {
        if (provider.submissions() > 0) {
          throw Object.assign(new Error("Mail outbox job lease was lost"), { code: "COMMAND_JOB_LEASE_LOST" });
        }
      });
      await expect(leaseLost).rejects.toMatchObject({ code: "COMMAND_JOB_LEASE_LOST" });
      expect(await delivery(outbox.id)).toMatchObject({ state: "unknown", command_state: "ambiguous" });

      // The check finds the copy in Sent, and the recorded answer still says who did not get it.
      expect(await executeOutboxSubmission(outbox.id)).toBe("needs_attention");
      expect(await delivery(outbox.id)).toEqual({
        state: "needs_attention",
        last_error_code: "SMTP_PARTIAL_ACCEPTANCE",
        command_state: "needs_attention",
        draft_state: "sent",
      });
      expect(provider.messagesWithId("Sent", outbox.stable_message_id)).toHaveLength(1);
      expect(provider.submissions()).toBe(1);
    } finally {
      provider.restore();
    }
  });

  test("a send whose worker stopped after SMTP answered settles with that answer instead of staying unclear", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const partlyDraft = await partlyDeliverableDraft(mailbox, "Stopped after a partial answer");
      const partly = await schedule(mailbox, partlyDraft.id, partlyDraft.revision, "stopped-after-partial-answer");
      const fullDraft = await newDraft(mailbox, "Stopped after SMTP accepted");
      const full = await schedule(mailbox, fullDraft.id, fullDraft.revision, "stopped-after-acceptance");
      // SMTP answered and Mail recorded the answer; the worker stopped before the Sent copy was stored.
      for (const [outbox, rejected] of [
        [partly, [MISTYPED]],
        [full, []],
      ] as const) {
        await stopWorkerAfterClaim(outbox.id, "sending", true);
        await sql`
          UPDATE mail.outbox_submissions
          SET provider_response = ${{ accepted: [CUSTOMER], rejected, response: "250 2.0.0 OK", messageId: outbox.stable_message_id }}::jsonb
          WHERE id = ${outbox.id}::uuid
        `;
      }
      await recoverStaleExecutions();
      expect(await delivery(partly.id)).toMatchObject({ state: "unknown", command_state: "ambiguous" });

      // Only some recipients got the message, so it still needs attention for the others.
      expect(await executeOutboxSubmission(partly.id)).toBe("needs_attention");
      expect(await delivery(partly.id)).toEqual({
        state: "needs_attention",
        last_error_code: "SMTP_PARTIAL_ACCEPTANCE",
        command_state: "needs_attention",
        draft_state: "sent",
      });
      expect(provider.messagesWithId("Sent", partly.stable_message_id)).toHaveLength(1);
      expect(await executeOutboxSubmission(full.id)).toBe("sent");
      expect(await delivery(full.id)).toEqual({ state: "sent", last_error_code: null, command_state: "confirmed", draft_state: "sent" });
      expect(provider.messagesWithId("Sent", full.stable_message_id)).toHaveLength(1);
      expect(provider.submissions()).toBe(0);
    } finally {
      provider.restore();
    }
  });

  test("a scheduled send goes out after the mailbox's credentials were replaced and verified again", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const draft = await newDraft(mailbox, "Monday morning");
      const outbox = await schedule(mailbox, draft.id, draft.revision, "replaced-credentials");
      // The password was replaced; until the account is verified with it again, the send waits.
      await sql`
        UPDATE mail.provider_connections connection
        SET secret_revision = connection.secret_revision + 1
        FROM mail.provider_bindings binding
        WHERE binding.id = (SELECT selected_binding_id FROM mail.outbox_submissions WHERE id = ${outbox.id}::uuid)
          AND connection.id = binding.connection_id
      `;
      expect(await sendRetryNow(outbox.id)).toBe("scheduled");
      expect(await delivery(outbox.id)).toMatchObject({ state: "scheduled", last_error_code: "MAILBOX_AUTH_REQUIRED" });
      // The account was verified with the new password, but its sender not yet.
      await sql`
        UPDATE mail.provider_bindings binding
        SET verified_secret_revision = connection.secret_revision
        FROM mail.provider_connections connection
        WHERE binding.id = (SELECT selected_binding_id FROM mail.outbox_submissions WHERE id = ${outbox.id}::uuid)
          AND connection.id = binding.connection_id
      `;
      expect(await sendRetryNow(outbox.id)).toBe("scheduled");
      // Now the sender is verified with it too.
      await sql`
        UPDATE mail.sender_identity_bindings sender_binding
        SET verified_secret_revision = binding.verified_secret_revision
        FROM mail.provider_bindings binding
        WHERE sender_binding.sender_identity_id = ${mailbox.identityId}::uuid AND binding.id = sender_binding.binding_id
      `;
      expect(await sendRetryNow(outbox.id)).toBe("sent");
      expect(provider.submissions()).toBe(1);
    } finally {
      provider.restore();
    }
  });

  test("a send whose SMTP login is refused waits for a new login and goes out once the mailbox is signed in again", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      for (const [responseCode, key] of [
        [535, "smtp-login-refused"],
        [534, "smtp-login-elsewhere"],
      ] as const) {
        const draft = await newDraft(mailbox, `SMTP ${responseCode}`);
        provider.failNextSubmission("EAUTH", false, responseCode);
        const outbox = await send(mailbox, draft.id, draft.revision, key, "scheduled");
        // The mailbox shows that it needs a new login, as when IMAP refuses it, and the send waits.
        expect(await delivery(outbox.id)).toEqual({
          state: "scheduled",
          last_error_code: "MAILBOX_AUTH_REQUIRED",
          command_state: "queued",
          draft_state: "scheduled",
        });
        const [state] = await sql<{ health: string; connection_status: string; binding_state: string }[]>`
          SELECT mailbox.health, connection.status AS connection_status, binding.state AS binding_state
          FROM mail.outbox_submissions outbox
          JOIN mail.mailboxes mailbox ON mailbox.id = outbox.mailbox_id
          JOIN mail.provider_bindings binding ON binding.id = outbox.selected_binding_id
          JOIN mail.provider_connections connection ON connection.id = binding.connection_id
          WHERE outbox.id = ${outbox.id}::uuid
        `;
        expect(state).toEqual({ health: "auth_required", connection_status: "degraded", binding_state: "degraded" });
        // The refused attempt counts, so the next claim's attempt is not the one its effect marker
        // covers: a worker that stops before SMTP then is recovered as unsent, not as unclear.
        const [marker] = await sql<{ provider_effect_attempt: number | null; attempt: number }[]>`
          SELECT command.provider_effect_attempt, command.attempt
          FROM mail.outbox_submissions outbox JOIN mail.commands command ON command.id = outbox.command_id
          WHERE outbox.id = ${outbox.id}::uuid`;
        expect(marker).toEqual({ provider_effect_attempt: 1, attempt: 1 });
        // A folder sync queued before finds no binding; the mailbox still asks for the login.
        await expect(syncFolderBatch(mailbox.folderId(INBOX), async () => undefined)).rejects.toMatchObject({ code: "NO_SYNC_BINDING" });
        // So does a rediscovery that cannot reach the server.
        const unreachable = spyOn(imapSmtpConnector, "verify").mockRejectedValue(
          Object.assign(new Error("Failed to establish connection in required time"), { code: "CONNECT_TIMEOUT" }),
        );
        try {
          const [binding] = await sql<{ id: string }[]>`
            SELECT selected_binding_id AS id FROM mail.outbox_submissions WHERE id = ${outbox.id}::uuid`;
          await rediscoverProviderBinding({ bindingId: binding!.id }).catch(() => undefined);
        } finally {
          unreachable.mockRestore();
        }
        const [health] = await sql<{ health: string }[]>`SELECT health FROM mail.mailboxes WHERE id = ${mailbox.mailboxId}::uuid`;
        expect(health?.health).toBe("auth_required");
        expect(await sendRetryNow(outbox.id)).toBe("scheduled");
        expect(await delivery(outbox.id)).toMatchObject({ last_error_code: "MAILBOX_AUTH_REQUIRED" });

        // A new password, verified for the account and its sender, lets the send go out once.
        await sql`
          UPDATE mail.provider_connections connection
          SET secret_revision = connection.secret_revision + 1, status = 'active', last_error_code = NULL, last_error_message = NULL
          FROM mail.provider_bindings binding
          WHERE binding.id = (SELECT selected_binding_id FROM mail.outbox_submissions WHERE id = ${outbox.id}::uuid)
            AND connection.id = binding.connection_id
        `;
        await sql`
          UPDATE mail.provider_bindings binding
          SET state = 'active', verified_secret_revision = connection.secret_revision, last_error_code = NULL, last_error_message = NULL
          FROM mail.provider_connections connection
          WHERE binding.id = (SELECT selected_binding_id FROM mail.outbox_submissions WHERE id = ${outbox.id}::uuid)
            AND connection.id = binding.connection_id
        `;
        await sql`
          UPDATE mail.sender_identity_bindings sender_binding
          SET verified_secret_revision = binding.verified_secret_revision
          FROM mail.provider_bindings binding
          WHERE sender_binding.sender_identity_id = ${mailbox.identityId}::uuid AND binding.id = sender_binding.binding_id
        `;
        // The rediscovery after the new login makes the provider resource active again.
        await sql`
          UPDATE mail.remote_resources resource
          SET status = 'active', last_error_code = NULL, last_error_message = NULL
          FROM mail.provider_bindings binding
          WHERE binding.id = (SELECT selected_binding_id FROM mail.outbox_submissions WHERE id = ${outbox.id}::uuid)
            AND resource.id = binding.remote_resource_id
        `;
        await sql`UPDATE mail.mailboxes SET health = 'active', health_reason = NULL WHERE id = ${mailbox.mailboxId}::uuid`;
        const submitted = provider.submissions();
        expect(await sendRetryNow(outbox.id)).toBe("sent");
        expect(provider.submissions()).toBe(submitted + 1);
      }

      // Any other permanent rejection stays final.
      const rejected = await newDraft(mailbox, "SMTP 550");
      provider.failNextSubmission("EENVELOPE", false, 550);
      const failed = await send(mailbox, rejected.id, rejected.revision, "smtp-550", "failed");
      expect(await delivery(failed.id)).toMatchObject({ state: "failed", draft_state: "draft" });
    } finally {
      provider.restore();
    }
  });

  const loginWait = async (outboxId: string) => {
    const [row] = await sql<{ outbox_attempt: number; command_attempt: number; mime_blob_id: string | null; mailbox_short_id: string }[]>`
      SELECT
        outbox.attempt AS outbox_attempt,
        command.attempt AS command_attempt,
        outbox.mime_blob_id,
        mailbox.short_id AS mailbox_short_id
      FROM mail.outbox_submissions outbox
      JOIN mail.commands command ON command.id = outbox.command_id
      JOIN mail.mailboxes mailbox ON mailbox.id = outbox.mailbox_id
      WHERE outbox.id = ${outboxId}::uuid
    `;
    const notices = await sql<{ idempotency_key: string; target_href: string | null }[]>`
      SELECT idempotency_key, target_href
      FROM notifications.events
      WHERE definition_id = 'mail.sendWaitingForLogin' AND idempotency_key LIKE ${`%:${outboxId}`}
      ORDER BY created_at
    `;
    return { ...row!, notices: notices.map((notice) => ({ key: notice.idempotency_key, target: notice.target_href })) };
  };

  test("a scheduled send waits as long as its mailbox needs a new login, tells its author once, and goes out after the reconnect", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const draft = await newDraft(mailbox, "Due during an outage");
      const outbox = await schedule(mailbox, draft.id, draft.revision, "auth-required");
      // The draft's own page reads its send back: planned, and still to be called back.
      const planned = await getDraftDelivery({ context, mailboxId: mailbox.mailboxId, draftId: draft.id });
      expect(planned).toMatchObject({
        ok: true,
        data: { submissionId: outbox.id, scheduledAt: expect.any(String), undoUntil: null, waiting: true },
      });
      await sql`UPDATE mail.mailboxes SET health = 'auth_required' WHERE id = ${mailbox.mailboxId}::uuid`;
      // More looks than a send has attempts: waiting for the login uses none of them.
      for (let look = 0; look <= OUTBOX_MAX_ATTEMPTS; look += 1) expect(await sendRetryNow(outbox.id)).toBe("scheduled");
      expect(await delivery(outbox.id)).toEqual({
        state: "scheduled",
        last_error_code: "MAILBOX_AUTH_REQUIRED",
        command_state: "queued",
        draft_state: "scheduled",
      });
      const waiting = await loginWait(outbox.id);
      expect(waiting).toMatchObject({ outbox_attempt: 0, command_attempt: 0, mime_blob_id: null });
      expect(waiting.notices).toEqual([
        { key: `send-login:waiting:${outbox.id}`, target: `/app/mail/${waiting.mailbox_short_id}?scheduled=1` },
      ]);
      // Scheduled shows the wait and no retry time: the message goes out once the mailbox is signed in again.
      const scheduled = await getScheduledSend({ context, mailboxId: mailbox.mailboxId, scheduledSendId: outbox.id });
      expect(scheduled.ok && scheduled.data).toMatchObject({ nextAttemptAt: null, lastErrorCode: "MAILBOX_AUTH_REQUIRED" });
      expect(provider.submissions()).toBe(0);

      await sql`UPDATE mail.mailboxes SET health = 'active' WHERE id = ${mailbox.mailboxId}::uuid`;
      const reconnectedAt = Date.now() - 1_000;
      expect(await sendRetryNow(outbox.id)).toBe("sent");
      expect(provider.submissions()).toBe(1);
      // Like any scheduled message, it is dated when it went out.
      const [copy] = provider.messagesWithId("Sent", outbox.stable_message_id);
      if (!copy) throw new Error("The Sent copy is missing");
      expect((await simpleParser(copy.source)).date?.getTime()).toBeGreaterThanOrEqual(Math.floor(reconnectedAt / 1_000) * 1_000);
      expect((await loginWait(outbox.id)).notices).toHaveLength(1);
    } finally {
      provider.restore();
    }
  });

  test("a send whose mailbox is not signed in again within six days goes back to the drafts and tells its author", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const draft = await newDraft(mailbox, "Never reconnected");
      const outbox = await schedule(mailbox, draft.id, draft.revision, "auth-expired");
      await sql`UPDATE mail.mailboxes SET health = 'auth_required' WHERE id = ${mailbox.mailboxId}::uuid`;
      expect(await sendRetryNow(outbox.id)).toBe("scheduled");
      // As if the message was due six days and a minute ago.
      await sql.begin(async (tx) => {
        await tx`ALTER TABLE mail.outbox_submissions DISABLE TRIGGER outbox_requested_at_guard`;
        await tx`UPDATE mail.outbox_submissions SET requested_at = now() - interval '6 days 1 minute' WHERE id = ${outbox.id}::uuid`;
        await tx`ALTER TABLE mail.outbox_submissions ENABLE TRIGGER outbox_requested_at_guard`;
      });
      expect(await sendRetryNow(outbox.id)).toBe("failed");
      expect(await delivery(outbox.id)).toEqual({
        state: "failed",
        last_error_code: "MAILBOX_AUTH_REQUIRED",
        command_state: "failed",
        draft_state: "draft",
      });
      const returned = await loginWait(outbox.id);
      expect(returned.notices).toEqual([
        { key: `send-login:waiting:${outbox.id}`, target: `/app/mail/${returned.mailbox_short_id}?scheduled=1` },
        { key: `send-login:returned:${outbox.id}`, target: `/app/mail/${returned.mailbox_short_id}?view=send_problems` },
      ]);
      expect(provider.submissions()).toBe(0);
    } finally {
      provider.restore();
    }
  });

  test("a send whose mailbox is signed in again only after six days still goes back to the drafts", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const draft = await newDraft(mailbox, "Reconnected too late");
      const outbox = await schedule(mailbox, draft.id, draft.revision, "auth-reconnected-late");
      await sql`UPDATE mail.mailboxes SET health = 'auth_required' WHERE id = ${mailbox.mailboxId}::uuid`;
      expect(await sendRetryNow(outbox.id)).toBe("scheduled");
      // Nothing looked at the send for six days, such as while Mail's workers were stopped, and the
      // account was reconnected before the next look.
      await sql.begin(async (tx) => {
        await tx`ALTER TABLE mail.outbox_submissions DISABLE TRIGGER outbox_requested_at_guard`;
        await tx`UPDATE mail.outbox_submissions SET requested_at = now() - interval '6 days 1 minute' WHERE id = ${outbox.id}::uuid`;
        await tx`ALTER TABLE mail.outbox_submissions ENABLE TRIGGER outbox_requested_at_guard`;
      });
      await sql`UPDATE mail.mailboxes SET health = 'active' WHERE id = ${mailbox.mailboxId}::uuid`;
      expect(await sendRetryNow(outbox.id)).toBe("failed");
      expect(await delivery(outbox.id)).toEqual({
        state: "failed",
        last_error_code: "MAILBOX_AUTH_REQUIRED",
        command_state: "failed",
        draft_state: "draft",
      });
      expect((await loginWait(outbox.id)).notices.map((notice) => notice.key)).toEqual([
        `send-login:waiting:${outbox.id}`,
        `send-login:returned:${outbox.id}`,
      ]);
      expect(provider.submissions()).toBe(0);
    } finally {
      provider.restore();
    }
  });

  test("a send built before its wait for a new login is built again and dated when it goes out", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const draft = await newDraft(mailbox, "Built before the wait");
      const outbox = await schedule(mailbox, draft.id, draft.revision, "auth-built-before");
      // The first attempt builds the message, then cannot connect to SMTP before transfer.
      provider.failNextSubmission("ESOCKET", false);
      expect(await sendRetryNow(outbox.id)).toBe("scheduled");
      expect(await delivery(outbox.id)).toMatchObject({ last_error_code: "OUTBOX_PREDISPATCH_RETRY" });
      const [built] = await sql<{ mime_blob_id: string | null }[]>`
        SELECT mime_blob_id FROM mail.outbox_submissions WHERE id = ${outbox.id}::uuid
      `;
      expect(built?.mime_blob_id).not.toBeNull();
      // As if that attempt ran three days ago.
      await sql`UPDATE mail.outbox_submissions SET mime_date = mime_date - interval '3 days' WHERE id = ${outbox.id}::uuid`;

      await sql`UPDATE mail.mailboxes SET health = 'auth_required' WHERE id = ${mailbox.mailboxId}::uuid`;
      expect(await sendRetryNow(outbox.id)).toBe("scheduled");
      expect(await loginWait(outbox.id)).toMatchObject({ mime_blob_id: null });

      await sql`UPDATE mail.mailboxes SET health = 'active' WHERE id = ${mailbox.mailboxId}::uuid`;
      const reconnectedAt = Date.now() - 1_000;
      expect(await sendRetryNow(outbox.id)).toBe("sent");
      const [sent] = await sql<{ mime_date: Date }[]>`SELECT mime_date FROM mail.outbox_submissions WHERE id = ${outbox.id}::uuid`;
      expect(sent!.mime_date.getTime()).toBeGreaterThanOrEqual(reconnectedAt);
      const [copy] = provider.messagesWithId("Sent", outbox.stable_message_id);
      if (!copy) throw new Error("The Sent copy is missing");
      expect((await simpleParser(copy.source)).date?.getTime()).toBeGreaterThanOrEqual(Math.floor(reconnectedAt / 1_000) * 1_000);
      const projection = await sentProjection(mailbox, outbox.stable_message_id);
      expect(projection.messages[0]!.sent_at!.getTime()).toBeGreaterThanOrEqual(reconnectedAt);
    } finally {
      provider.restore();
    }
  });

  test("a scheduled message is dated when it goes out, not when it was scheduled", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const draft = await newDraft(mailbox, "Dated at dispatch");
      const outbox = await schedule(mailbox, draft.id, draft.revision, "dated-at-dispatch");
      // As if Send was chosen three days ago.
      await sql`
        UPDATE mail.outbox_submissions
        SET created_at = created_at - interval '3 days', mime_date = mime_date - interval '3 days'
        WHERE id = ${outbox.id}::uuid
      `;
      const dispatchedFrom = Date.now() - 1_000;
      expect(await sendRetryNow(outbox.id)).toBe("sent");
      const [copy] = provider.messagesWithId("Sent", outbox.stable_message_id);
      if (!copy) throw new Error("The Sent copy is missing");
      const parsed = await simpleParser(copy.source);
      expect(parsed.date?.getTime()).toBeGreaterThanOrEqual(Math.floor(dispatchedFrom / 1_000) * 1_000);
      expect(copy.internalDate.getTime()).toBeGreaterThanOrEqual(dispatchedFrom);
      const projection = await sentProjection(mailbox, outbox.stable_message_id);
      expect(projection.messages[0]!.sent_at!.getTime()).toBeGreaterThanOrEqual(dispatchedFrom);
    } finally {
      provider.restore();
    }
  });

  test.each(["shared", "lock"] as const)(
    "a draft with marks of a signature deleted by hand saves and sends its text as written (%s)",
    async (draftEditMode) => {
      const provider = createProvider("imap");
      try {
        const mailbox = await connect(provider, false, draftEditMode);
        // The start mark of a signature whose end was deleted, a complete signature, and a stray end mark.
        const body = `Thanks for waiting.\n\n\u2063Best regards\n\n${markComposeTemplateSegment("Sent by {{ actor.display_name }}")}\u2064`;
        const draft = await createDraft({
          context,
          mailboxId: mailbox.mailboxId,
          input: {
            quoteSource: null,
            senderIdentityId: mailbox.identityId,
            to: [{ name: "Customer", address: CUSTOMER }],
            cc: [],
            bcc: [],
            subject: "Leftover signature marks",
            body,
            format: "markdown",
          },
        });
        if (!draft.ok) throw new Error(JSON.stringify(draft.error));
        expect(draft.data.body).toBe(
          `Thanks for waiting.\n\nBest regards\n\n${markComposeTemplateSegment("Sent by {{ actor.display_name }}")}`,
        );
        await waitForDraftExport(draft.data.id, ["active"]);
        // Drafts saved before marks were cleaned up still hold them when they are sent.
        await sql`UPDATE mail.drafts SET body_markdown = ${body} WHERE id = ${draft.data.id}::uuid`;

        const outbox = await send(mailbox, draft.data.id, draft.data.revision, "leftover-signature-marks");
        const [copy] = provider.messagesWithId("Sent", outbox.stable_message_id);
        if (!copy) throw new Error("The Sent copy is missing");
        const parsed = await simpleParser(copy.source);
        expect(parsed.text?.trim()).toBe(`Thanks for waiting.\n\nBest regards\n\nSent by mail-sent-projection-${suffix}`);
        expect(`${parsed.text}${parsed.html}`).not.toMatch(/[\u2063\u2064]/);
        expect(parsed.html).toContain(`Sent by mail-sent-projection-${suffix}`);
      } finally {
        provider.restore();
      }
    },
  );

  test("rebuilding threads removes projected drafts an earlier sync imported as messages", async () => {
    const provider = createProvider("gmail");
    try {
      const mailbox = await connect(provider);
      const inbound = await receive(provider, mailbox, "gmail-repair");
      const draft = await replyDraft(mailbox, inbound);
      await waitForDraftExport(draft.id, ["active"]);
      const [snapshot] = await sql<{ stable_message_id: string }[]>`
        SELECT stable_message_id FROM mail.draft_provider_snapshots
        WHERE draft_id = ${draft.id}::uuid AND direction = 'export' AND state = 'active'
      `;
      // A sync before the \Draft guard imported Gmail's All Mail copy of the projected draft.
      const [allMailCopy] = [...provider.folder(ALL).entries.entries()].filter(
        ([, message]) => message.messageId === snapshot!.stable_message_id,
      );
      const envelope = await provider.envelope(ALL, allMailCopy![0], mailbox.folderId(ALL));
      expect(envelope.flags).toContain("\\Draft");
      const [resource] = await sql<{ id: string }[]>`
        SELECT remote_resource_id AS id FROM mail.folders WHERE id = ${mailbox.folderId(ALL)}::uuid
      `;
      const importCopy = (flags: string[], labels: string[]) =>
        ingestEnvelope({
          db: sql,
          mailboxId: mailbox.mailboxId,
          remoteResourceId: resource!.id,
          folderId: mailbox.folderId(ALL),
          message: { ...envelope, flags, labels },
        });
      const rebuildThreads = async (key: string) => {
        const rebuild = await createMailCommand({
          context,
          mailboxId: mailbox.mailboxId,
          input: { kind: "rebuild_threads", idempotencyKey: `repair-threads-${key}-${suffix}` },
          enqueue: false,
        });
        if (!rebuild.ok) throw new Error(JSON.stringify(rebuild.error));
        expect(await executeMaintenanceCommand(rebuild.data.id, undefined, { enqueueWork: false })).toBe("confirmed");
      };

      // Placed without the \Draft flag, the message is real mail that kept the draft's Message-ID,
      // even once the provider no longer lists it.
      await importCopy([], []);
      await sql`
        UPDATE mail.message_placements placement
        SET deleted_at = now()
        FROM mail.message_contents message
        WHERE message.id = placement.message_id
          AND message.mailbox_id = ${mailbox.mailboxId}::uuid
          AND message.message_id = ${snapshot!.stable_message_id}
      `;
      await rebuildThreads("sent-elsewhere");
      expect((await conversationMessages(inbound.conversation_id)).map((message) => message.message_id)).toEqual([
        inbound.messageId,
        snapshot!.stable_message_id,
      ]);

      await importCopy(envelope.flags, envelope.labels);
      // A draft copy someone referenced in a comment keeps that link.
      const [copy] = await sql<{ id: string }[]>`
        SELECT id FROM mail.message_contents
        WHERE mailbox_id = ${mailbox.mailboxId}::uuid AND message_id = ${snapshot!.stable_message_id}
      `;
      const [comment] = await sql<{ id: string }[]>`
        INSERT INTO mail.conversation_comments (short_id, conversation_id, author_kind, author_id, body_markdown, referenced_message_id)
        VALUES (${newShortId()}, ${inbound.conversation_id}::uuid, 'user', ${userIds[0]!}::uuid, 'See this copy', ${copy!.id}::uuid)
        RETURNING id
      `;
      await rebuildThreads("commented-copy");
      expect((await conversationMessages(inbound.conversation_id)).map((message) => message.message_id)).toEqual([
        inbound.messageId,
        snapshot!.stable_message_id,
      ]);
      await sql`DELETE FROM mail.conversation_comments WHERE id = ${comment!.id}::uuid`;

      await rebuildThreads("draft-copy");
      expect(await conversationMessages(inbound.conversation_id)).toEqual([{ message_id: inbound.messageId, active_placements: 2 }]);
      const [kept] = await sql<{ state: string }[]>`
        SELECT state FROM mail.drafts WHERE id = ${draft.id}::uuid
      `;
      expect(kept?.state).toBe("draft");
    } finally {
      provider.restore();
    }
  });

  test("a reply scheduled for later lets an answer that arrives first reopen the conversation", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const inbound = await receive(provider, mailbox, "scheduled");
      const draft = await replyDraft(mailbox, inbound);
      await waitForDraftExport(draft.id, ["active"]);
      const scheduledAt = new Date(Date.now() + 2 * 60 * 60_000);
      const command = await createActorCommand({
        context,
        mailboxId: mailbox.mailboxId,
        input: {
          kind: "send",
          draftId: draft.id,
          expectedDraftRevision: draft.revision,
          expectedContentHash: await reviewedDraftContentHash(context, mailbox.mailboxId, draft.id, draft.revision),
          senderIdentityId: mailbox.identityId,
          undoSeconds: 0,
          scheduledAt: scheduledAt.toISOString(),
          idempotencyKey: `scheduled-reply-${suffix}`,
        },
        enqueue: false,
      });
      if (!command.ok) throw new Error(JSON.stringify(command.error));
      const conversationState = async () => {
        const [state] = await sql<
          { work_status: string; snoozed_until: Date | null; latest_message_at: Date; participant_summary: string }[]
        >`
          SELECT work_status, snoozed_until, latest_message_at, participant_summary
          FROM mail.conversations
          WHERE id = ${inbound.conversation_id}::uuid
        `;
        if (!state) throw new Error("The conversation disappeared");
        return state;
      };
      // The scheduled reply has not reached anyone, so it does not date the conversation yet.
      expect((await conversationState()).latest_message_at.getTime()).toBeLessThan(Date.now());
      await sql`
        UPDATE mail.conversations
        SET work_status = 'waiting', snoozed_until = now() + interval '5 days'
        WHERE id = ${inbound.conversation_id}::uuid
      `;

      const answerId = `<answer-scheduled-${suffix}@example.test>`;
      await provider.deliver(
        [
          `Message-ID: ${answerId}`,
          `In-Reply-To: ${inbound.messageId}`,
          `References: ${inbound.messageId}`,
          `Date: ${new Date().toUTCString()}`,
          `From: Customer <${CUSTOMER}>`,
          `To: Owner <${OWNER}>`,
          "Subject: Re: Document request",
          "Content-Type: text/plain; charset=utf-8",
          "",
          "Never mind, I found it.",
        ].join("\r\n"),
      );
      await mailbox.syncAll();
      await waitForHydration(mailbox);
      const [answer] = await sql<{ conversation_id: string; internal_date: Date }[]>`
        SELECT link.conversation_id, message.internal_date
        FROM mail.message_contents message
        JOIN mail.conversation_messages link ON link.message_id = message.id
        WHERE message.mailbox_id = ${mailbox.mailboxId}::uuid AND message.message_id = ${answerId}
      `;
      expect(answer?.conversation_id).toBe(inbound.conversation_id);
      const reopened = await conversationState();
      expect(reopened.work_status).toBe("needs_action");
      expect(reopened.snoozed_until).toBeNull();
      expect(reopened.latest_message_at.getTime()).toBe(answer!.internal_date.getTime());
      expect(reopened.participant_summary).toBe("Customer");
      // The list previews the answer, not the reply that has not been sent yet.
      const needsAction = await listConversations({ context, mailboxId: mailbox.mailboxId, view: "needs_action" });
      if (!needsAction.ok) throw new Error(JSON.stringify(needsAction.error));
      const row = needsAction.data.items.find((item) => item.id === inbound.conversation_id);
      expect(row?.preview).toStartWith("Never mind, I found it.");

      // Once sent, the reply is the newest message, but it was written before the answer, so the
      // answer still needs action, also after the provider's copy of the reply is synchronized.
      const [outbox] = await sql<{ id: string; message_id: string }[]>`
        UPDATE mail.outbox_submissions
        SET scheduled_at = now() - interval '1 second', undo_until = NULL
        WHERE command_id = ${command.data.id}::uuid
        RETURNING id, message_id
      `;
      expect(await executeOutboxSubmission(outbox!.id)).toBe("sent");
      const [reply] = await sql<{ internal_date: Date }[]>`
        SELECT internal_date FROM mail.message_contents WHERE id = ${outbox!.message_id}::uuid
      `;
      const sent = await conversationState();
      expect(sent.work_status).toBe("needs_action");
      expect(sent.latest_message_at.getTime()).toBe(reply!.internal_date.getTime());
      await mailbox.syncAll();
      await waitForHydration(mailbox);
      const [sentCopy] = await sql<{ hydration_status: string }[]>`
        SELECT hydration_status FROM mail.message_contents WHERE id = ${outbox!.message_id}::uuid
      `;
      expect(sentCopy?.hydration_status).toBe("complete");
      expect((await conversationState()).work_status).toBe("needs_action");
    } finally {
      provider.restore();
    }
  });

  test("an answer that arrives after Send but loads only after the reply went out still needs action", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const inbound = await receive(provider, mailbox, "late-load");
      await sql`UPDATE mail.conversations SET work_status = 'done' WHERE id = ${inbound.conversation_id}::uuid`;
      const draft = await replyDraft(mailbox, inbound);
      await waitForDraftExport(draft.id, ["active"]);
      const command = await createActorCommand({
        context,
        mailboxId: mailbox.mailboxId,
        input: {
          kind: "send",
          draftId: draft.id,
          expectedDraftRevision: draft.revision,
          expectedContentHash: await reviewedDraftContentHash(context, mailbox.mailboxId, draft.id, draft.revision),
          senderIdentityId: mailbox.identityId,
          undoSeconds: 0,
          scheduledAt: new Date(Date.now() + 2 * 60 * 60_000).toISOString(),
          idempotencyKey: `late-load-reply-${suffix}`,
        },
        enqueue: false,
      });
      if (!command.ok) throw new Error(JSON.stringify(command.error));
      const workStatus = async () => {
        const [state] = await sql<{ work_status: string }[]>`
          SELECT work_status FROM mail.conversations WHERE id = ${inbound.conversation_id}::uuid
        `;
        return state?.work_status;
      };

      // The answer arrives while the reply waits for its send time, but its body loads only after
      // the reply went out, so the reply is the newer message by date.
      const answerId = `<answer-late-load-${suffix}@example.test>`;
      await provider.deliver(
        [
          `Message-ID: ${answerId}`,
          `In-Reply-To: ${inbound.messageId}`,
          `References: ${inbound.messageId}`,
          `Date: ${new Date().toUTCString()}`,
          `From: Customer <${CUSTOMER}>`,
          `To: Owner <${OWNER}>`,
          "Subject: Re: Document request",
          "Content-Type: text/plain; charset=utf-8",
          "",
          "One more question.",
        ].join("\r\n"),
      );
      await mailbox.syncAll();
      const [outbox] = await sql<{ id: string }[]>`
        UPDATE mail.outbox_submissions
        SET scheduled_at = now() - interval '1 second', undo_until = NULL
        WHERE command_id = ${command.data.id}::uuid
        RETURNING id
      `;
      expect(await executeOutboxSubmission(outbox!.id)).toBe("sent");
      await waitForHydration(mailbox);
      const [answer] = await sql<{ hydration_status: string }[]>`
        SELECT hydration_status FROM mail.message_contents
        WHERE mailbox_id = ${mailbox.mailboxId}::uuid AND message_id = ${answerId}
      `;
      expect(answer?.hydration_status).toBe("complete");
      expect(await workStatus()).toBe("needs_action");

      // The provider's copy of the reply does not answer it either.
      await mailbox.syncAll();
      await waitForHydration(mailbox);
      expect(await workStatus()).toBe("needs_action");
    } finally {
      provider.restore();
    }
  });

  test("merging or rebuilding threads keeps a reply scheduled for later out of the conversation's date", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const inbound = await receive(provider, mailbox, "merge-scheduled");
      const draft = await replyDraft(mailbox, inbound);
      await waitForDraftExport(draft.id, ["active"]);
      const command = await createActorCommand({
        context,
        mailboxId: mailbox.mailboxId,
        input: {
          kind: "send",
          draftId: draft.id,
          expectedDraftRevision: draft.revision,
          expectedContentHash: await reviewedDraftContentHash(context, mailbox.mailboxId, draft.id, draft.revision),
          senderIdentityId: mailbox.identityId,
          undoSeconds: 0,
          scheduledAt: new Date(Date.now() + 3 * 24 * 60 * 60_000).toISOString(),
          idempotencyKey: `merge-scheduled-reply-${suffix}`,
        },
        enqueue: false,
      });
      if (!command.ok) throw new Error(JSON.stringify(command.error));
      const otherMessageId = `<inbound-merge-other-${suffix}@example.test>`;
      await provider.deliver(inboundSource(`merge-other-${suffix}`, "Invoice question"));
      await mailbox.syncAll();
      await waitForHydration(mailbox);
      const [other] = await sql<{ conversation_id: string; internal_date: Date }[]>`
        SELECT link.conversation_id, message.internal_date
        FROM mail.message_contents message
        JOIN mail.conversation_messages link ON link.message_id = message.id
        WHERE message.mailbox_id = ${mailbox.mailboxId}::uuid AND message.message_id = ${otherMessageId}
      `;
      expect(other!.conversation_id).not.toBe(inbound.conversation_id);
      const revisions = await sql<{ id: string; revision: string | number }[]>`
        SELECT id, revision FROM mail.conversations
        WHERE id IN (${inbound.conversation_id}::uuid, ${other!.conversation_id}::uuid)
      `;
      const revisionOf = (id: string) => Number(revisions.find((row) => row.id === id)!.revision);
      const merged = await mergeConversations({
        context,
        mailboxId: mailbox.mailboxId,
        targetConversationId: inbound.conversation_id,
        input: {
          sourceConversationId: other!.conversation_id,
          expectedTargetRevision: revisionOf(inbound.conversation_id),
          expectedSourceRevision: revisionOf(other!.conversation_id),
          confirm: true,
        },
      });
      if (!merged.ok) throw new Error(JSON.stringify(merged.error));
      const [inboundDate] = await sql<{ internal_date: Date }[]>`
        SELECT internal_date FROM mail.message_contents WHERE id = ${inbound.id}::uuid
      `;
      const [target] = await sql<{ latest_message_at: Date; subject: string }[]>`
        SELECT latest_message_at, subject FROM mail.conversations WHERE id = ${inbound.conversation_id}::uuid
      `;
      const newestReceived = Math.max(inboundDate!.internal_date.getTime(), other!.internal_date.getTime());
      expect(target!.latest_message_at.getTime()).toBe(newestReceived);
      expect(target!.subject).not.toBe("Re: Document request");

      // An operator's thread rebuild follows the same rule.
      const rebuild = await createMailCommand({
        context,
        mailboxId: mailbox.mailboxId,
        input: { kind: "rebuild_threads", idempotencyKey: `merge-scheduled-rebuild-${suffix}` },
        enqueue: false,
      });
      if (!rebuild.ok) throw new Error(JSON.stringify(rebuild.error));
      expect(await executeMaintenanceCommand(rebuild.data.id, undefined, { enqueueWork: false })).toBe("confirmed");
      const [rebuilt] = await sql<{ latest_message_at: Date }[]>`
        SELECT latest_message_at FROM mail.conversations WHERE id = ${inbound.conversation_id}::uuid
      `;
      expect(rebuilt!.latest_message_at.getTime()).toBe(newestReceived);
    } finally {
      provider.restore();
    }
  });

  test("a reply waiting for another send attempt leaves the conversation's date until it is sent", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const inbound = await receive(provider, mailbox, "retried");
      const draft = await replyDraft(mailbox, inbound);
      await waitForDraftExport(draft.id, ["active"]);
      const command = await createActorCommand({
        context,
        mailboxId: mailbox.mailboxId,
        input: {
          kind: "send",
          draftId: draft.id,
          expectedDraftRevision: draft.revision,
          expectedContentHash: await reviewedDraftContentHash(context, mailbox.mailboxId, draft.id, draft.revision),
          senderIdentityId: mailbox.identityId,
          undoSeconds: 10,
          idempotencyKey: `retried-reply-${suffix}`,
        },
        enqueue: false,
      });
      if (!command.ok) throw new Error(JSON.stringify(command.error));
      // The send names the server's Undo deadline, and the draft's own page reads the same send back.
      const [queued] = await sql<{ id: string; undo_until: Date }[]>`
        SELECT id, undo_until FROM mail.outbox_submissions WHERE command_id = ${command.data.id}::uuid
      `;
      expect(command.data.result.undoUntil).toBe(queued!.undo_until.toISOString());
      expect(await getDraftDelivery({ context, mailboxId: mailbox.mailboxId, draftId: draft.id })).toEqual({
        ok: true,
        data: { submissionId: queued!.id, scheduledAt: null, undoUntil: queued!.undo_until.toISOString(), waiting: true },
      });
      const dates = async () => {
        const [row] = await sql<{ latest_message_at: Date; inbound_at: Date; reply_at: Date }[]>`
          SELECT conversation.latest_message_at, inbound.internal_date AS inbound_at, reply.internal_date AS reply_at
          FROM mail.conversations conversation
          JOIN mail.message_contents inbound ON inbound.id = ${inbound.id}::uuid
          JOIN mail.outbox_submissions outbox ON outbox.command_id = ${command.data.id}::uuid
          JOIN mail.message_contents reply ON reply.id = outbox.message_id
          WHERE conversation.id = ${inbound.conversation_id}::uuid
        `;
        if (!row) throw new Error("The conversation disappeared");
        return { latest: row.latest_message_at.getTime(), inbound: row.inbound_at.getTime(), reply: row.reply_at.getTime() };
      };
      // Right after Send, the reply dates the conversation.
      const sending = await dates();
      expect(sending.latest).toBe(sending.reply);

      const [outbox] = await sql<{ id: string }[]>`
        UPDATE mail.outbox_submissions
        SET scheduled_at = now() - interval '1 second', undo_until = now() - interval '1 second'
        WHERE command_id = ${command.data.id}::uuid
        RETURNING id
      `;
      const revision = async () => {
        const [row] = await sql<{ revision: string | number }[]>`
          SELECT revision FROM mail.conversations WHERE id = ${inbound.conversation_id}::uuid
        `;
        return Number(row!.revision);
      };
      const revisionBeforeRetry = await revision();
      provider.failNextSubmission("ESOCKET", false);
      expect(await executeOutboxSubmission(outbox!.id)).toBe("scheduled");
      const retrying = await dates();
      expect(retrying.latest).toBe(retrying.inbound);
      // The changed date is a new revision, so open views refresh the conversation.
      expect(await revision()).toBeGreaterThan(revisionBeforeRetry);

      expect(await sendRetryNow(outbox!.id)).toBe("sent");
      const sent = await dates();
      expect(sent.latest).toBe(sent.reply);
    } finally {
      provider.restore();
    }
  });

  test("a new message starts a conversation that waits for an answer", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const draft = await createDraft({
        context,
        mailboxId: mailbox.mailboxId,
        input: {
          quoteSource: null,
          senderIdentityId: mailbox.identityId,
          to: [{ name: "Customer", address: CUSTOMER }],
          cc: [],
          bcc: [],
          subject: "Announcement",
          body: "We are moving to a new office.",
          format: "plain",
          intent: "new",
        },
      });
      if (!draft.ok) throw new Error(JSON.stringify(draft.error));
      await waitForDraftExport(draft.data.id, ["active"]);
      const outbox = await send(mailbox, draft.data.id, draft.data.revision, "new-message");
      const [conversation] = await sql<{ work_status: string }[]>`
        SELECT conversation.work_status
        FROM mail.conversation_messages link
        JOIN mail.conversations conversation ON conversation.id = link.conversation_id
        WHERE link.message_id = ${outbox.message_id}::uuid
      `;
      expect(conversation?.work_status).toBe("waiting");
    } finally {
      provider.restore();
    }
  });

  test("a new message from another Gmail client waits for an answer whichever folder syncs first", async () => {
    const provider = createProvider("gmail");
    try {
      const mailbox = await connect(provider);
      const ownMessage = async (key: string, to: string, alsoInInbox: boolean) => {
        const messageId = `<own-${key}-${suffix}@example.test>`;
        await provider.storeSent(
          [
            `Message-ID: ${messageId}`,
            `Date: ${new Date().toUTCString()}`,
            `From: Owner <${OWNER}>`,
            `To: ${to}`,
            `Subject: Own message ${key}`,
            "Content-Type: text/plain; charset=utf-8",
            "",
            "Hello.",
          ].join("\r\n"),
          alsoInInbox,
        );
        return messageId;
      };
      const workStatus = async (messageId: string) => {
        const [conversation] = await sql<{ work_status: string }[]>`
          SELECT conversation.work_status
          FROM mail.message_contents message
          JOIN mail.conversation_messages link ON link.message_id = message.id
          JOIN mail.conversations conversation ON conversation.id = link.conversation_id
          WHERE message.mailbox_id = ${mailbox.mailboxId}::uuid AND message.message_id = ${messageId}
        `;
        return conversation?.work_status;
      };

      // All Mail lists the message with its Sent label before the Sent folder syncs.
      const announcement = await ownMessage("announcement", CUSTOMER, false);
      await whenProviderFree(() => syncFolderBatch(mailbox.folderId(ALL), async () => undefined));
      expect(await workStatus(announcement)).toBe("waiting");

      // A contact form that sends through the mailbox's own account to itself is in Sent and the Inbox.
      const contactForm = await ownMessage("contact-form", OWNER, true);
      await whenProviderFree(() => syncFolderBatch(mailbox.folderId(SENT), async () => undefined));
      expect(await workStatus(contactForm)).toBe("needs_action");

      // An operator's thread rebuild gives both messages the same start.
      for (const messageId of [announcement, contactForm]) {
        await sql`
          DELETE FROM mail.conversation_messages link
          USING mail.message_contents message
          WHERE link.message_id = message.id
            AND message.mailbox_id = ${mailbox.mailboxId}::uuid
            AND message.message_id = ${messageId}
        `;
      }
      const rebuild = await createMailCommand({
        context,
        mailboxId: mailbox.mailboxId,
        input: { kind: "rebuild_threads", idempotencyKey: `own-message-rebuild-${suffix}` },
        enqueue: false,
      });
      if (!rebuild.ok) throw new Error(JSON.stringify(rebuild.error));
      expect(await executeMaintenanceCommand(rebuild.data.id, undefined, { enqueueWork: false })).toBe("confirmed");
      expect(await workStatus(announcement)).toBe("waiting");
      expect(await workStatus(contactForm)).toBe("needs_action");
    } finally {
      provider.restore();
    }
  });

  test.each(["shared", "lock"] as const)(
    "a draft saved in another client stays one draft through every later sync of a server without CONDSTORE (%s)",
    async (draftEditMode) => {
      const provider = createProvider("imap");
      try {
        const mailbox = await connect(provider, false, draftEditMode);
        const externalDraft = (subject: string) =>
          [
            `Message-ID: <external-draft-${suffix}@example.test>`,
            `Date: ${new Date().toUTCString()}`,
            `From: Owner <${OWNER}>`,
            `To: Customer <${CUSTOMER}>`,
            `Subject: ${subject}`,
            "Content-Type: text/plain; charset=utf-8",
            "",
            "A note written in another client.",
          ].join("\r\n");
        await provider.saveDraftElsewhere(externalDraft("Started elsewhere"));
        const drafts = () =>
          sql<{ subject: string; revision: string }[]>`
          SELECT subject, revision::text FROM mail.drafts WHERE mailbox_id = ${mailbox.mailboxId}::uuid ORDER BY created_at
        `;
        const importsSettled = () =>
          waitFor(async () => {
            const [pending] = await sql<{ count: number }[]>`
            SELECT count(*)::int AS count FROM mail.draft_provider_snapshots
            WHERE mailbox_id = ${mailbox.mailboxId}::uuid AND direction = 'import' AND state IN ('external', 'importing')
          `;
            return pending?.count === 0;
          }, "draft imports");

        await mailbox.syncAll();
        await importsSettled();
        expect(await drafts()).toEqual([{ subject: "Started elsewhere", revision: "1" }]);
        const observations = async () => {
          const [row] = await sql<{ count: number }[]>`
          SELECT count(*)::int AS count FROM mail.draft_provider_snapshots
          WHERE mailbox_id = ${mailbox.mailboxId}::uuid AND direction = 'import'
        `;
          return row?.count ?? 0;
        };
        const observationsBefore = await observations();

        // Every six hours the Drafts folder is reconciled in full. Without MODSEQ, that cannot tell an
        // unchanged draft from an edited one, so each draft is downloaded and compared again.
        for (let round = 0; round < 2; round += 1) {
          await sql`
          UPDATE mail.folders
          SET envelope_cursor = jsonb_set(envelope_cursor, '{lastFullReconcileAt}', to_jsonb((now() - interval '7 hours')::text))
          WHERE id = ${mailbox.folderId(provider.draftsPath)}::uuid
        `;
          await mailbox.syncAll();
          await importsSettled();
        }
        // Seeing the same copy again leaves nothing behind, so the reconciliations do not pile up rows.
        expect(await observations()).toBe(observationsBefore);
        expect(await drafts()).toEqual([{ subject: "Started elsewhere", revision: "1" }]);

        // The other client saves an edit as a new message with the same Message-ID.
        provider.folder(provider.draftsPath).entries.clear();
        await provider.saveDraftElsewhere(externalDraft("Edited elsewhere"));
        await mailbox.syncAll();
        await importsSettled();
        expect(await drafts()).toEqual([{ subject: "Edited elsewhere", revision: "2" }]);
      } finally {
        provider.restore();
      }
    },
  );

  test("the Drafts folder lists and counts the drafts saved in Mail and in another client", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      await provider.saveDraftElsewhere(
        [
          `Message-ID: <listed-draft-${suffix}@example.test>`,
          `Date: ${new Date().toUTCString()}`,
          `From: Owner <${OWNER}>`,
          `To: Customer <${CUSTOMER}>`,
          "Subject: Written elsewhere",
          "Content-Type: text/plain; charset=utf-8",
          "",
          "Saved in another client.",
        ].join("\r\n"),
      );
      const invalidations = async () => {
        const [row] = await sql<{ count: number }[]>`
          SELECT count(*)::int AS count FROM events.outbox WHERE app_id = 'mail' AND ordering_key = ${mailbox.mailboxId}
        `;
        return row?.count ?? 0;
      };
      const invalidationsBefore = await invalidations();
      await mailbox.syncAll();
      await waitFor(async () => {
        const [imported] = await sql<{ count: number }[]>`
          SELECT count(*)::int AS count FROM mail.drafts WHERE mailbox_id = ${mailbox.mailboxId}::uuid
        `;
        return imported?.count === 1;
      }, "the imported draft");
      // An open Drafts folder refreshes live when a draft arrives from another client.
      expect(await invalidations()).toBeGreaterThan(invalidationsBefore);
      const created = await createDraft({
        context,
        mailboxId: mailbox.mailboxId,
        input: {
          quoteSource: null,
          senderIdentityId: mailbox.identityId,
          to: [{ name: "Customer", address: CUSTOMER }],
          cc: [],
          bcc: [],
          subject: "Written in Mail",
          body: "Saved in Mail.",
          format: "plain",
          conversationId: null,
          intent: "new",
          sourceMessageId: null,
        },
      });
      if (!created.ok) throw new Error(JSON.stringify(created.error));
      await waitForDraftExport(created.data.id, ["active"]);
      await mailbox.syncAll();

      const draftsFolderId = mailbox.folderId(provider.draftsPath);
      const folders = await listFolders(context, mailbox.mailboxId);
      if (!folders.ok) throw new Error(folders.error.message);
      expect(folders.data.find((folder) => folder.id === draftsFolderId)).toMatchObject({ role: "drafts", total: 2, unread: 0 });

      const [draftsFolder] = await sql<{ short_id: string }[]>`SELECT short_id FROM mail.folders WHERE id = ${draftsFolderId}::uuid`;
      const request = await resolveWorkspaceRequest(
        new URL(`https://cloud.example.test/app/mail/mailbox?folder=${draftsFolder!.short_id}`),
        mailbox.mailboxId,
      );
      if (!request) throw new Error("Workspace request did not resolve");
      const page = await loadMailboxPageData({ context, mailboxId: mailbox.mailboxId, ...request });
      if (!page.ok) throw new Error(page.error.message);
      expect(page.data.draftsMode).toBe(true);
      expect(page.data.draftsPage?.total).toBe(2);
      expect(page.data.draftsPage?.items.map((item) => item.subject).sort()).toEqual(["Written elsewhere", "Written in Mail"]);
      expect(page.data.listItems).toEqual([]);
    } finally {
      provider.restore();
    }
  });
  // Waits only for the projection jobs Mail submitted itself: work that would wait for the maintenance sweep fails the test.
  const settleDraftImports = (mailboxId: string) =>
    waitFor(
      async () => {
        const [pending] = await sql<{ count: number }[]>`
        SELECT count(*)::int AS count FROM mail.draft_provider_snapshots
        WHERE mailbox_id = ${mailboxId}::uuid
          AND state IN ('prepared', 'appending', 'retiring', 'external', 'importing')
      `;
        return pending?.count === 0;
      },
      "draft projection",
      20_000,
    );

  const draftElsewhere = (messageId: string, subject: string, body: string) =>
    [
      `Message-ID: ${messageId}`,
      `Date: ${new Date().toUTCString()}`,
      `From: Owner <${OWNER}>`,
      `To: Customer <${CUSTOMER}>`,
      `Subject: ${subject}`,
      "Content-Type: text/plain; charset=utf-8",
      "",
      body,
    ].join("\r\n");

  const mailboxDrafts = (mailboxId: string) =>
    sql<{ id: string; subject: string; body: string; revision: string; state: string; recoveries: number }[]>`
      SELECT
        draft.id,
        draft.subject,
        draft.body_markdown AS body,
        draft.revision::text,
        draft.state,
        (SELECT count(*)::int FROM mail.draft_recovery_copies recovery WHERE recovery.draft_id = draft.id) AS recoveries
      FROM mail.drafts draft
      WHERE draft.mailbox_id = ${mailboxId}::uuid
      ORDER BY draft.created_at
    `;

  const editInCloud = async (mailbox: Connected, draftId: string, expectedRevision: number, body: string) => {
    const updated = await updateDraft({
      context,
      mailboxId: mailbox.mailboxId,
      draftId,
      expectedRevision,
      input: {
        quoteSource: null,
        senderIdentityId: mailbox.identityId,
        to: [{ name: "Customer", address: CUSTOMER }],
        cc: [],
        bcc: [],
        subject: "Started elsewhere",
        body,
        format: "plain",
        priority: "normal",
        requestDeliveryReceipt: false,
        requestReadReceipt: false,
      },
    });
    if (!updated.ok) throw new Error(updated.error.message);
    return updated.data;
  };

  const suggestionForImport = async (mailbox: Connected) => {
    const grant = await grantMailboxAccess({ context, mailboxId: mailbox.mailboxId, principal: gustav.accessSubject, permission: "write" });
    if (!grant.ok) throw new Error(grant.error.message);
    const draft = await newDraft(mailbox, "Suggestion for another client", gustav);
    expect(draft.suggestion).toBeTrue();
    await settleDraftImports(mailbox.mailboxId);
    return draft;
  };

  for (const change of ["body", "attachment"] as const)
    test.each(["shared", "lock"] as const)(
      `a suggestion changed in another client's Drafts folder adopts on ${change} import (%s)`,
      async (draftEditMode) => {
        const provider = createProvider("imap");
        try {
          const mailbox = await connect(provider, false, draftEditMode);
          const draft = await suggestionForImport(mailbox);
          const copies = provider.folder(provider.draftsPath).entries;
          const original = [...copies.values()][0]!;
          const source = draftElsewhere(original.messageId!, draft.subject, "Edited in another client.");
          copies.clear();
          await provider.saveDraftElsewhere(
            change === "body"
              ? source
              : [
                  ...source.split("\r\n").slice(0, 5),
                  'Content-Type: multipart/mixed; boundary="external-edit"',
                  "",
                  "--external-edit",
                  "Content-Type: text/plain; charset=utf-8",
                  "",
                  draft.body,
                  "--external-edit",
                  "Content-Type: text/plain",
                  'Content-Disposition: attachment; filename="client.txt"',
                  "",
                  "Attached by another client",
                  "--external-edit--",
                  "",
                ].join("\r\n"),
          );
          await mailbox.syncAll();
          await settleDraftImports(mailbox.mailboxId);
          const current = await getDraft(context, mailbox.mailboxId, draft.id);
          if (!current.ok) throw new Error(current.error.message);
          expect(current.data.suggestion).toBeFalse();
          expect(current.data.revision).toBe(draft.revision + 1);
          if (change === "body") expect(current.data.body).toBe("Edited in another client.");
          else {
            expect(current.data.body).toBe(draft.body);
            expect(current.data.attachments.map((attachment) => attachment.filename)).toEqual(["client.txt"]);
          }
          const replacement = await updateDraft({
            context: gustav,
            mailboxId: mailbox.mailboxId,
            draftId: draft.id,
            expectedRevision: current.data.revision,
            input: {
              senderIdentityId: current.data.senderIdentityId,
              signatureTemplateId: current.data.signatureTemplateId,
              to: current.data.to,
              cc: current.data.cc,
              bcc: current.data.bcc,
              subject: current.data.subject,
              body: "Automatic replacement",
              format: current.data.format,
              priority: current.data.priority,
              requestDeliveryReceipt: current.data.requestDeliveryReceipt,
              requestReadReceipt: current.data.requestReadReceipt,
            },
          });
          expect(replacement).toMatchObject({ ok: false, error: { code: "DRAFT_ADOPTED" } });
          const retained = await getDraft(context, mailbox.mailboxId, draft.id);
          expect(retained).toMatchObject({ ok: true, data: { body: current.data.body, revision: current.data.revision } });
        } finally {
          provider.restore();
        }
      },
    );

  test("suggestion reconciliation, identical external replacement and export retries do not adopt", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const draft = await suggestionForImport(mailbox);
      const unchanged = async () => {
        const current = await getDraft(context, mailbox.mailboxId, draft.id);
        expect(current).toMatchObject({ ok: true, data: { suggestion: true, revision: draft.revision, body: draft.body } });
        const [row] = await sql<{ adopted_at: Date | null }[]>`SELECT adopted_at FROM mail.drafts WHERE id = ${draft.id}::uuid`;
        expect(row!.adopted_at).toBeNull();
      };
      // Force full reconciliation of Mail's own copy, then an identical replacement with no Cloud headers.
      await sql`UPDATE mail.folders SET envelope_cursor = jsonb_set(envelope_cursor, '{lastFullReconcileAt}',
        to_jsonb('2026-01-01T00:00:00Z'::text)) WHERE id = ${mailbox.folderId(provider.draftsPath)}::uuid`;
      await mailbox.syncAll();
      await settleDraftImports(mailbox.mailboxId);
      await unchanged();
      const copies = provider.folder(provider.draftsPath).entries;
      const original = [...copies.values()][0]!;
      copies.clear();
      await provider.saveDraftElsewhere(draftElsewhere(original.messageId!, draft.subject, draft.body));
      await mailbox.syncAll();
      await settleDraftImports(mailbox.mailboxId);
      await unchanged();
      // Re-deliver an export whose APPEND already succeeded, as after a lost completion acknowledgement.
      const [snapshot] = await sql<{ id: string }[]>`UPDATE mail.draft_provider_snapshots
        SET state = 'appending', completed_at = NULL WHERE draft_id = ${draft.id}::uuid
        AND direction = 'export' AND state = 'active' RETURNING id`;
      expect(snapshot).toBeDefined();
      await enqueueDraftProjectionSnapshot(snapshot!.id);
      await settleDraftImports(mailbox.mailboxId);
      await unchanged();
      expect(copies.size).toBe(1);
    } finally {
      provider.restore();
    }
  });

  test.each(["shared", "lock"] as const)(
    "an edit another client saves from a copy older than the Cloud edit stays a recovery copy, however often it saves again (%s)",
    async (draftEditMode) => {
      const provider = createProvider("imap");
      try {
        const mailbox = await connect(provider, false, draftEditMode);
        const messageId = `<stale-copy-${suffix}@example.test>`;
        const drafts = provider.folder(provider.draftsPath).entries;
        await provider.saveDraftElsewhere(draftElsewhere(messageId, "Started elsewhere", "Original text."));
        await mailbox.syncAll();
        await settleDraftImports(mailbox.mailboxId);
        const [imported] = await mailboxDrafts(mailbox.mailboxId);
        if (!imported) throw new Error("The external draft was not imported");

        // Mail replaces the copy in the Drafts folder with its own edit.
        const original = [...drafts.keys()];
        await editInCloud(mailbox, imported.id, 1, "Cloud edit.");
        await settleDraftImports(mailbox.mailboxId);
        expect(drafts.size).toBe(1);
        expect(drafts.has(original[0]!)).toBe(false);

        // The other client still shows the original and saves an edit of it, twice; each save replaces its previous one.
        const first = await provider.saveDraftElsewhere(draftElsewhere(messageId, "Started elsewhere", "Other client edit one."));
        await mailbox.syncAll();
        await settleDraftImports(mailbox.mailboxId);
        drafts.delete(first.uid);
        await provider.saveDraftElsewhere(draftElsewhere(messageId, "Started elsewhere", "Other client edit two."));
        await mailbox.syncAll();
        await settleDraftImports(mailbox.mailboxId);

        expect(await mailboxDrafts(mailbox.mailboxId)).toEqual([
          expect.objectContaining({ id: imported.id, body: "Cloud edit.", revision: "2", state: "draft", recoveries: 2 }),
        ]);
      } finally {
        provider.restore();
      }
    },
  );

  test("a draft whose text ends in a line break keeps its revision when the sync sees Mail's own copy", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const draft = await newDraft(mailbox, "Typing a new line");
      // Someone presses Enter at the end of the text; the composer saves while they keep typing.
      const typed = "Hi\n\n\nDas ist ein test\n";
      const saved = await editInCloud(mailbox, draft.id, draft.revision, typed);
      await settleDraftImports(mailbox.mailboxId);
      await mailbox.syncAll();
      await settleDraftImports(mailbox.mailboxId);

      expect(await mailboxDrafts(mailbox.mailboxId)).toEqual([
        expect.objectContaining({ id: draft.id, body: typed, revision: String(saved.revision), state: "draft", recoveries: 0 }),
      ]);
      // The composer's next save still holds the current revision.
      const next = await editInCloud(mailbox, draft.id, saved.revision, `${typed}weiter`);
      expect(next.revision).toBe(saved.revision + 1);
      await settleDraftImports(mailbox.mailboxId);
    } finally {
      provider.restore();
    }
  });

  test("replacement rollback before the first shared join preserves the lazy-seed baseline", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const draft = await newDraft(mailbox, "Unseeded replacement rollback");
      const generation = draft.generation;
      if (!generation) throw new Error("Shared draft generation is missing");
      await expect(
        withDraftDocumentReplacement(draft.id, async (db, replace) => {
          await db`SELECT id FROM mail.drafts WHERE id = ${draft.id}::uuid FOR UPDATE`;
          if (!replace) throw new Error("Expected shared replacement admission");
          await replace(generation);
          throw new Error("Fixture provider replacement rollback");
        }),
      ).rejects.toThrow("Fixture provider replacement rollback");
      const [stored] = await sql<{ state: Uint8Array | null; cursor: string | null; revision: number; generation: string }[]>`
        SELECT doc_state AS state, doc_cursor AS cursor, revision::int AS revision, doc_generation::text AS generation
        FROM mail.drafts WHERE id = ${draft.id}::uuid`;
      expect(stored).toEqual({ state: null, cursor: null, revision: draft.revision, generation });
      const current = await readDraftDocument({ context, mailboxId: mailbox.mailboxId, draftId: draft.id });
      if (!current.ok) throw new Error(current.error.message);
      expect(current.data.fresh.content.body).toBe(draft.body);
      expect(current.data.generation).toBe(generation);
    } finally {
      provider.restore();
    }
  });

  test.each([
    { state: "scheduled", changeWhileWaiting: false, name: "scheduled holder" },
    { state: "sending", changeWhileWaiting: false, name: "sending holder" },
    { state: "scheduled", changeWhileWaiting: true, name: "holder changes while waiting" },
  ] as const)(
    "a headerless provider import and reply creation take the slot before the row: $name",
    async ({ state, changeWhileWaiting }) => {
      const provider = createProvider("imap");
      const importAtCopyCheck = Promise.withResolvers<void>();
      const releaseImport = Promise.withResolvers<void>();
      const creatorOwnsSlot = Promise.withResolvers<void>();
      const importAtSlot = Promise.withResolvers<void>();
      const releaseCreator = Promise.withResolvers<void>();
      let restoreSlot = () => {};
      let importing: Promise<unknown> | undefined;
      let creating: Promise<unknown> | undefined;
      try {
        const mailbox = await connect(provider, false, "lock");
        const inbound = await receive(provider, mailbox, `provider-lock-${state}`);
        const draft = await replyDraft(mailbox, inbound);
        await waitForDraftExport(draft.id, ["active"]);
        await settleDraftImports(mailbox.mailboxId);
        // Run this import once ourselves: a worker retry must not hide a deadlock.
        await stopDraftProjectionRuntime();
        const original = [...provider.folder(provider.draftsPath).entries.values()][0]!;
        await provider.saveDraftElsewhere(
          draftElsewhere(original.messageId!, draft.subject, "External input while sending").replace(
            "Content-Type:",
            `In-Reply-To: ${inbound.messageId}\r\nContent-Type:`,
          ),
        );
        await mailbox.syncAll();
        const [snapshot] = await sql<{ id: string; draft_id: string }[]>`
          SELECT id, draft_id FROM mail.draft_provider_snapshots
          WHERE mailbox_id = ${mailbox.mailboxId}::uuid AND direction = 'import' AND state = 'external'
        `;
        if (!snapshot) throw new Error("Missing external provider draft observation");
        expect(snapshot.draft_id).toBe(draft.id);
        spyOn(imapSmtpConnector, "getMessageState").mockImplementationOnce(async (_config, target) => {
          const message = provider.folder(target.folderPath).entries.get(target.uid);
          const flags = [...(message?.flags.get(target.folderPath) ?? [])];
          importAtCopyCheck.resolve();
          await releaseImport.promise;
          return { exists: Boolean(message), flags, keywords: [], messageId: message?.messageId ?? null, modseq: null };
        });
        // Classification still sees an editable draft. Its state changes before
        // applyImportedDraft reads and locks it, as a concurrent send can do.
        importing = processImportSnapshot(snapshot.id, async () => {}).then(
          () => null,
          (error: unknown) => error,
        );
        await importAtCopyCheck.promise;
        await sql`UPDATE mail.drafts SET state = ${state} WHERE id = ${draft.id}::uuid`;
        const realSlot = replyBox.lockConversationReplyDraft;
        let calls = 0;
        const slot = spyOn(replyBox, "lockConversationReplyDraft").mockImplementation(async (db, conversationId) => {
          if (conversationId === inbound.conversation_id) {
            calls++;
            if (calls === 1) {
              // Pause real reply creation after its slot lock but before its row
              // lock. Both service paths still execute their real SQL and results.
              await db`SELECT pg_advisory_xact_lock(hashtextextended(${`mail:reply-draft:${conversationId}`}, 0))`;
              creatorOwnsSlot.resolve();
              await releaseCreator.promise;
            } else if (calls === 2) importAtSlot.resolve();
          }
          return realSlot(db, conversationId);
        });
        restoreSlot = () => slot.mockRestore();
        creating = replyDraft(mailbox, inbound).then(
          (value) => value,
          (error: unknown) => error,
        );
        await creatorOwnsSlot.promise;
        releaseImport.resolve();
        await importAtSlot.promise;
        if (changeWhileWaiting) await sql`UPDATE mail.drafts SET state = 'sending' WHERE id = ${draft.id}::uuid`;
        releaseCreator.resolve();
        if (changeWhileWaiting) {
          expect(await importing, "a changed context rolls back instead of acquiring another slot under its row lock").toMatchObject({
            code: "DRAFT_IMPORT_CONTEXT_CHANGED",
          });
          expect((await mailboxDrafts(mailbox.mailboxId))[0]?.recoveries).toBe(0);
          await processImportSnapshot(snapshot.id, async () => {});
        } else expect(await importing, "one provider attempt must commit without a deadlock").toBeNull();
        expect(await creating, "reply creation reuses the occupied slot without a database error").toMatchObject({ id: draft.id });
        expect(await mailboxDrafts(mailbox.mailboxId)).toEqual([
          expect.objectContaining({ id: draft.id, state: changeWhileWaiting ? "sending" : state, body: draft.body, recoveries: 1 }),
        ]);
        const [saved] = await sql<{ body: string; state: string; code: string }[]>`
          SELECT recovery.content->>'body' AS body, snapshot.state, snapshot.last_error_code AS code
          FROM mail.draft_provider_snapshots snapshot
          JOIN mail.draft_recovery_copies recovery ON recovery.draft_id = snapshot.draft_id
          WHERE snapshot.id = ${snapshot.id}::uuid`;
        expect(saved).toEqual({ body: "External input while sending", state: "conflict", code: "DRAFT_REPLY_BOX_OCCUPIED" });
      } finally {
        releaseImport.resolve();
        releaseCreator.resolve();
        await Promise.allSettled([...(importing ? [importing] : []), ...(creating ? [creating] : [])]);
        restoreSlot();
        await startDraftProjectionRuntime();
        provider.restore();
      }
    },
  );

  test("an editable reply scheduled while provider import waits is reclassified before taking its slot", async () => {
    const provider = createProvider("imap");
    let releaseWriter = async () => {};
    let importing: Promise<unknown> | undefined;
    try {
      const mailbox = await connect(provider, false, "lock");
      const inbound = await receive(provider, mailbox, "provider-scheduling-transition");
      const draft = await replyDraft(mailbox, inbound);
      await waitForDraftExport(draft.id, ["active"]);
      await settleDraftImports(mailbox.mailboxId);
      await stopDraftProjectionRuntime();
      const original = [...provider.folder(provider.draftsPath).entries.values()][0]!;
      await provider.saveDraftElsewhere(
        draftElsewhere(original.messageId!, draft.subject, "External input while scheduling").replace(
          "Content-Type:",
          `In-Reply-To: ${inbound.messageId}\r\nContent-Type:`,
        ),
      );
      await mailbox.syncAll();
      const [snapshot] = await sql<{ id: string }[]>`SELECT id FROM mail.draft_provider_snapshots
        WHERE mailbox_id = ${mailbox.mailboxId}::uuid AND direction = 'import' AND state = 'external'`;
      if (!snapshot) throw new Error("Missing external provider draft observation");
      const writer = await sql.reserve();
      releaseWriter = async () => {
        try {
          await writer<[]>`ROLLBACK`.simple();
        } finally {
          writer.release();
        }
      };
      await writer<[]>`BEGIN`.simple();
      const [backend] = await writer<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      if (!backend) throw new Error("Missing scheduling backend");
      await writer`SELECT id FROM mail.drafts WHERE id = ${draft.id}::uuid FOR UPDATE`;
      // Import observes the editable reply without a lock, then blocks on this
      // transaction's row lock. Schedule it only after import reaches the lock.
      importing = processImportSnapshot(snapshot.id, async () => {}).then(
        () => null,
        (error: unknown) => error,
      );
      await waitFor(async () => {
        const [blocked] = await sql<{ waiting: boolean }[]>`SELECT EXISTS (
          SELECT 1 FROM pg_stat_activity WHERE datname = current_database()
            AND ${backend.pid} = ANY(pg_blocking_pids(pid))
        ) AS waiting`;
        return blocked?.waiting === true;
      }, "provider import to reach the scheduled reply's row lock");
      await writer`UPDATE mail.drafts SET state = 'scheduled' WHERE id = ${draft.id}::uuid`;
      await writer<[]>`COMMIT`.simple();
      expect(await importing, "retry before acquiring a slot under the newly scheduled row").toMatchObject({
        code: "DRAFT_IMPORT_CONTEXT_CHANGED",
      });
      expect(await mailboxDrafts(mailbox.mailboxId)).toEqual([
        expect.objectContaining({ id: draft.id, state: "scheduled", body: draft.body, recoveries: 0 }),
      ]);
      await processImportSnapshot(snapshot.id, async () => {});
      expect(await mailboxDrafts(mailbox.mailboxId)).toEqual([
        expect.objectContaining({ id: draft.id, state: "scheduled", body: draft.body, recoveries: 1 }),
      ]);
      const copies = await sql<{ body: string }[]>`SELECT content->>'body' AS body FROM mail.draft_recovery_copies
        WHERE draft_id = ${draft.id}::uuid`;
      expect(copies).toEqual([{ body: "External input while scheduling" }]);
    } finally {
      await releaseWriter();
      if (importing) await importing;
      await startDraftProjectionRuntime();
      provider.restore();
    }
  });

  test.each([false, true])("a headerless provider import has a fixed SQL statement count: In-Reply-To=%s", async (inReplyTo) => {
    const provider = createProvider("imap");
    let closeMeter = async () => {};
    try {
      const mailbox = await connect(provider, false, "lock");
      const inbound = await receive(provider, mailbox, "provider-import-sql");
      const draft = await replyDraft(mailbox, inbound);
      await waitForDraftExport(draft.id, ["active"]);
      await settleDraftImports(mailbox.mailboxId);
      await stopDraftProjectionRuntime();
      const copies = provider.folder(provider.draftsPath).entries;
      const original = [...copies.values()][0]!;
      copies.clear();
      const source = draftElsewhere(original.messageId!, draft.subject, "External replacement");
      await provider.saveDraftElsewhere(
        inReplyTo ? source.replace("Content-Type:", `In-Reply-To: ${inbound.messageId}\r\nContent-Type:`) : source,
      );
      await mailbox.syncAll();
      const [snapshot] = await sql<{ id: string }[]>`SELECT id FROM mail.draft_provider_snapshots
        WHERE mailbox_id = ${mailbox.mailboxId}::uuid AND direction = 'import' AND state = 'external'`;
      if (!snapshot) throw new Error("Missing external provider draft observation");
      const meter = await meterSql();
      closeMeter = () => meter.close();
      const statements = await meter.during(() => processImportSnapshot(snapshot.id, async () => {}));
      // Complete one-source import, including MIME storage and BEGIN/COMMIT.
      // Single-chunk MIME storage now costs one statement instead of seven.
      // Both replacements reuse the pre-transaction editable/context read;
      // In-Reply-To must not cause another context lookup.
      expect(statements.length, JSON.stringify(statements)).toBe(38);
      expect(await mailboxDrafts(mailbox.mailboxId)).toEqual([
        expect.objectContaining({ id: draft.id, state: "draft", body: "External replacement", recoveries: 0 }),
      ]);
    } finally {
      await closeMeter();
      await startDraftProjectionRuntime();
      provider.restore();
    }
  });

  test("an external edit of a sent shared draft is retained as recovery without reopening its closed room", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const draft = await newDraft(mailbox, "Closed shared draft import");
      const original = [...provider.folder(provider.draftsPath).entries.values()][0]!;
      const source = original.source.toString("utf8");
      expect(source).toContain(draft.body);
      await send(mailbox, draft.id, draft.revision, "closed-shared-import");
      await settleDraftImports(mailbox.mailboxId);
      expect((await mailDraftDocumentLog.lifecycle!.get(draft.id))?.value.state).toBe("closed");
      await provider.saveDraftElsewhere(source.replace(draft.body, "Edited after send."));
      await mailbox.syncAll();
      await settleDraftImports(mailbox.mailboxId);
      expect(await mailboxDrafts(mailbox.mailboxId)).toEqual([
        expect.objectContaining({ id: draft.id, body: draft.body, state: "sent", recoveries: 1 }),
      ]);
      expect((await mailDraftDocumentLog.lifecycle!.get(draft.id))?.value.state).toBe("closed");
    } finally {
      provider.restore();
    }
  });

  test("shared provider replacement changes generation and rejects the previous document lineage", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const { target, initial } = await sharedRoomDraft(mailbox);
      await settleDraftImports(mailbox.mailboxId);
      const copies = provider.folder(provider.draftsPath).entries;
      const original = [...copies.values()][0]!;
      const stale = await createDraftRevisionUpdate(
        initial.fresh.state,
        { ...initial.fresh.content, body: "Stale room input" },
        { deadline: Date.now() + 10000 },
      );
      copies.clear();
      await provider.saveDraftElsewhere(draftElsewhere(original.messageId!, initial.fresh.content.subject, "Edited elsewhere."));
      await mailbox.syncAll();
      await settleDraftImports(mailbox.mailboxId);
      const current = await readDraftDocument(target);
      if (!current.ok) throw new Error(current.error.message);
      expect(current.data.generation).toBe((BigInt(initial.generation) + 1n).toString());
      expect(current.data.fresh.content.body).toBe("Edited elsewhere.");
      expect(current.data.durable.content).toEqual(current.data.fresh.content);
      const rejected = await acceptDraftDocumentUpdate({
        ...target,
        generation: initial.generation,
        baseCursor: initial.fresh.cursor,
        update: stale,
      });
      expect(rejected.ok).toBeFalse();
      expect(await getDraft(context, mailbox.mailboxId, target.draftId)).toMatchObject({
        ok: true,
        data: { body: "Edited elsewhere.", revision: initial.revision + 1 },
      });
    } finally {
      provider.restore();
    }
  });

  test("a stalled import replay aborts within admission and releases its SQL row lock", async () => {
    const provider = createProvider("imap");
    const release = Promise.withResolvers<void>();
    let restoreSpies = () => {};
    let failed: Promise<unknown> | undefined;
    let replayEntered = false;
    let mailboxId: string | undefined;
    try {
      const mailbox = await connect(provider);
      mailboxId = mailbox.mailboxId;
      const { target, initial } = await sharedRoomDraft(mailbox);
      await settleDraftImports(mailbox.mailboxId);
      const topic = mailDraftDocumentLog.topic();
      // A harmless thaw tail still needs classification before replacement.
      await topic.publish({
        tenantId: target.draftId,
        data: {
          kind: "freeze",
          room: { state: "open" },
          payload: "",
          restoreRevision: initial.generation,
          originNodeId: "stalled-replay-fixture",
          originPeerId: null,
        },
      });
      const failure = Promise.withResolvers<unknown>();
      failed = failure.promise;
      let admissionSignal: AbortSignal | undefined;
      let replaySignal: AbortSignal | undefined;
      const admit = mailDraftDocumentLog.admit.bind(mailDraftDocumentLog);
      const admission = spyOn(mailDraftDocumentLog, "admit").mockImplementation(async (docId, parent, run) => {
        try {
          return await admit(docId, parent, (signal) => {
            if (docId === target.draftId) admissionSignal = signal;
            return run(signal);
          });
        } catch (error) {
          if (docId === target.draftId) failure.resolve(error);
          throw error;
        }
      });
      const realReplay = topic.replay.bind(topic);
      const replay = spyOn(topic, "replay").mockImplementation(async function* (options) {
        if (options?.tenantId !== target.draftId) {
          yield* realReplay(options);
          return;
        }
        replayEntered = true;
        replaySignal = options.signal;
        // No broker response ever arrives. Only cancellation (or fixture
        // teardown on regression) can let the transaction finish.
        await new Promise<void>((resolve, reject) => {
          const abort = () => reject(options.signal?.reason);
          options.signal?.addEventListener("abort", abort, { once: true });
          void release.promise.then(() => {
            options.signal?.removeEventListener("abort", abort);
            resolve();
          });
          if (options.signal?.aborted) abort();
        });
      });
      const topicHandle = spyOn(mailDraftDocumentLog, "topic").mockReturnValue(topic);
      restoreSpies = () => {
        topicHandle.mockRestore();
        replay.mockRestore();
        admission.mockRestore();
      };
      let rejected = false;
      void failure.promise.then(() => {
        rejected = true;
      });
      const copies = provider.folder(provider.draftsPath).entries;
      const original = [...copies.values()][0]!;
      copies.clear();
      await provider.saveDraftElsewhere(draftElsewhere(original.messageId!, initial.fresh.content.subject, "Stalled external import"));
      await mailbox.syncAll();
      // The real admission owns a five-second bound. The existing SQL-access
      // budget also bounds this assertion without changing any suite timeout.
      await waitFor(async () => rejected, "import admission rejection and rollback", DRAFT_DOCUMENT_ACCESS_REFRESH_MS);
      expect(replayEntered).toBe(true);
      expect(replaySignal).toBe(admissionSignal);
      expect(replaySignal?.aborted).toBe(true);
      expect(await failure.promise).toBeInstanceOf(ConflictError);
      // Independent pooled transaction: NOWAIT fails immediately if the
      // cancelled import still owns the draft row.
      const locked = await sql.begin((db) => db`SELECT id FROM mail.drafts WHERE id = ${target.draftId}::uuid FOR UPDATE NOWAIT`);
      expect(locked).toHaveLength(1);
      expect(await mailboxDrafts(mailbox.mailboxId)).toEqual([
        expect.objectContaining({
          id: target.draftId,
          body: initial.durable.content.body,
          revision: String(initial.revision),
          recoveries: 0,
        }),
      ]);
    } finally {
      release.resolve();
      if (replayEntered) await failed;
      restoreSpies();
      if (mailboxId)
        await sql`UPDATE mail.draft_provider_snapshots SET state = 'needs_attention'
        WHERE mailbox_id = ${mailboxId}::uuid AND direction = 'import' AND state IN ('external', 'importing')`;
      provider.restore();
    }
  });

  test("provider replacement CAS preserves input arriving after import classification without admission", async () => {
    const provider = createProvider("imap");
    let restoreValidation = () => {};
    try {
      const mailbox = await connect(provider);
      const { target, initial } = await sharedRoomDraft(mailbox);
      await settleDraftImports(mailbox.mailboxId);
      const update = await createDraftRevisionUpdate(
        initial.fresh.state,
        { ...initial.fresh.content, body: "Room input won the race" },
        { deadline: Date.now() + 10000 },
      );
      const publicContent = draftValidation.publicDraftContent;
      let injected = false;
      const validation = spyOn(draftValidation, "publicDraftContent").mockImplementation(async (...args) => {
        if (!injected && args[1] === mailbox.mailboxId && args[2].body === "External racing replacement") {
          injected = true;
          // A stale/distributed writer deliberately bypasses admission after
          // classification, before replace can publish its generation marker.
          await mailDraftDocumentLog.topic().publish({
            tenantId: target.draftId,
            data: {
              kind: "sync",
              payload: Buffer.from(update).toString("base64"),
              restoreRevision: initial.generation,
              originNodeId: "writer-without-admission",
              originPeerId: "racing-editor",
            },
          });
        }
        return publicContent(...args);
      });
      restoreValidation = () => validation.mockRestore();
      const copies = provider.folder(provider.draftsPath).entries;
      const original = [...copies.values()][0]!;
      copies.clear();
      await provider.saveDraftElsewhere(draftElsewhere(original.messageId!, initial.fresh.content.subject, "External racing replacement"));
      await mailbox.syncAll();
      await settleDraftImports(mailbox.mailboxId);
      expect(injected).toBe(true);
      expect(await mailboxDrafts(mailbox.mailboxId)).toEqual([
        expect.objectContaining({
          id: target.draftId,
          body: initial.durable.content.body,
          revision: String(initial.revision),
          recoveries: 1,
        }),
      ]);
      const current = await readDraftDocument(target);
      expect(current).toMatchObject({
        ok: true,
        data: { generation: initial.generation, fresh: { content: { body: "Room input won the race" } } },
      });
      const [recovery] = await sql<
        { body: string }[]
      >`SELECT content->>'body' AS body FROM mail.draft_recovery_copies WHERE draft_id = ${target.draftId}::uuid`;
      expect(recovery?.body).toBe("External racing replacement");
    } finally {
      restoreValidation();
      provider.restore();
    }
  });

  test("an external replacement preserves unprojected shared room input and retains the external body as recovery", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const { target, initial } = await sharedRoomDraft(mailbox);
      await settleDraftImports(mailbox.mailboxId);
      const copies = provider.folder(provider.draftsPath).entries;
      const original = [...copies.values()][0]!;
      await lateRoomEdit(target.draftId, "Unprojected room text");
      const [before] = await sql<{ body: string; revision: number }[]>`
        SELECT body_markdown AS body, revision::int AS revision FROM mail.drafts WHERE id = ${target.draftId}::uuid`;
      expect(before).toEqual({ body: initial.durable.content.body, revision: initial.revision });
      copies.clear();
      await provider.saveDraftElsewhere(draftElsewhere(original.messageId!, initial.fresh.content.subject, "External replacement"));
      await mailbox.syncAll();
      await settleDraftImports(mailbox.mailboxId);
      const [preserved] = await mailboxDrafts(mailbox.mailboxId);
      expect(preserved).toMatchObject({ body: initial.durable.content.body, revision: String(initial.revision), recoveries: 1 });
      const [recovery] = await sql<{ body: string }[]>`
        SELECT content->>'body' AS body FROM mail.draft_recovery_copies WHERE draft_id = ${target.draftId}::uuid`;
      expect(recovery?.body).toBe("External replacement");
      const current = await readDraftDocument(target);
      if (!current.ok) throw new Error(current.error.message);
      expect(current.data.generation).toBe(initial.generation);
      expect(current.data.fresh.content.body).toBe("Unprojected room text");
    } finally {
      provider.restore();
    }
  });

  test("a foreign generation marker keeps an external replacement recoverable", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const { target, initial } = await sharedRoomDraft(mailbox);
      await settleDraftImports(mailbox.mailboxId);
      const copies = provider.folder(provider.draftsPath).entries;
      const original = [...copies.values()][0]!;
      await mailDraftDocumentLog.topic().publish({
        tenantId: target.draftId,
        data: {
          kind: "freeze",
          payload: "",
          restoreRevision: (BigInt(initial.generation) + 1n).toString(),
          originNodeId: "foreign-replacement",
          originPeerId: null,
        },
      });
      copies.clear();
      await provider.saveDraftElsewhere(draftElsewhere(original.messageId!, initial.fresh.content.subject, "External replacement"));
      await mailbox.syncAll();
      await settleDraftImports(mailbox.mailboxId);
      expect(await mailboxDrafts(mailbox.mailboxId)).toEqual([
        expect.objectContaining({
          id: target.draftId,
          body: initial.durable.content.body,
          revision: String(initial.revision),
          recoveries: 1,
        }),
      ]);
      const [recovery] = await sql<{ body: string }[]>`
        SELECT content->>'body' AS body FROM mail.draft_recovery_copies WHERE draft_id = ${target.draftId}::uuid`;
      expect(recovery?.body).toBe("External replacement");
    } finally {
      provider.restore();
    }
  });

  test.each(["shared", "lock"] as const)(
    "a client that edits the current copy updates the draft once, even when it stores the edit twice (%s)",
    async (draftEditMode) => {
      const provider = createProvider("imap");
      try {
        const mailbox = await connect(provider, false, draftEditMode);
        const messageId = `<double-save-${suffix}@example.test>`;
        const drafts = provider.folder(provider.draftsPath).entries;
        const original = await provider.saveDraftElsewhere(draftElsewhere(messageId, "Started elsewhere", "Original text."));
        await mailbox.syncAll();
        await settleDraftImports(mailbox.mailboxId);

        drafts.delete(original.uid);
        await provider.saveDraftElsewhere(draftElsewhere(messageId, "Started elsewhere", "Edited elsewhere."));
        await provider.saveDraftElsewhere(draftElsewhere(messageId, "Started elsewhere", "Edited elsewhere."));
        await mailbox.syncAll();
        await settleDraftImports(mailbox.mailboxId);

        expect(await mailboxDrafts(mailbox.mailboxId)).toEqual([
          expect.objectContaining({ body: "Edited elsewhere.", revision: "2", state: "draft", recoveries: 0 }),
        ]);
      } finally {
        provider.restore();
      }
    },
  );

  test.each(["shared", "lock"] as const)(
    "a draft another client saves keeps only complete signature segments (%s)",
    async (draftEditMode) => {
      const provider = createProvider("imap");
      try {
        const mailbox = await connect(provider, false, draftEditMode);
        const messageId = `<leftover-signature-marks-${suffix}@example.test>`;
        const drafts = provider.folder(provider.draftsPath).entries;
        const signature = markComposeTemplateSegment("Regards {{ actor.display_name }}");
        // The other client kept a start mark whose end was deleted, and an end mark whose start was deleted.
        const original = await provider.saveDraftElsewhere(
          draftElsewhere(messageId, "Started elsewhere", `Original\u2063 text. ${signature}\u2064`),
        );
        await mailbox.syncAll();
        await settleDraftImports(mailbox.mailboxId);
        expect(await mailboxDrafts(mailbox.mailboxId)).toEqual([
          expect.objectContaining({ body: `Original text. ${signature}`, revision: "1", recoveries: 0 }),
        ]);

        drafts.delete(original.uid);
        await provider.saveDraftElsewhere(draftElsewhere(messageId, "Started elsewhere", `\u2064Edited text. ${signature}\u2063`));
        await mailbox.syncAll();
        await settleDraftImports(mailbox.mailboxId);
        expect(await mailboxDrafts(mailbox.mailboxId)).toEqual([
          expect.objectContaining({ body: `Edited text. ${signature}`, revision: "2", recoveries: 0 }),
        ]);
      } finally {
        provider.restore();
      }
    },
  );

  test("a draft another client re-saved unchanged leaves the provider when discarded, and a later save from it starts a new draft", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const messageId = `<re-saved-${suffix}@example.test>`;
      const drafts = provider.folder(provider.draftsPath).entries;
      const original = await provider.saveDraftElsewhere(draftElsewhere(messageId, "Started elsewhere", "Original text."));
      await mailbox.syncAll();
      await settleDraftImports(mailbox.mailboxId);

      drafts.delete(original.uid);
      await provider.saveDraftElsewhere(draftElsewhere(messageId, "Started elsewhere", "Original text."));
      await mailbox.syncAll();
      await settleDraftImports(mailbox.mailboxId);
      const [draft] = await mailboxDrafts(mailbox.mailboxId);
      expect(draft).toEqual(expect.objectContaining({ body: "Original text.", revision: "1", state: "draft" }));

      const discarded = await discardDraft({ context, mailboxId: mailbox.mailboxId, draftId: draft!.id, expectedRevision: 1 });
      if (!discarded.ok) throw new Error(discarded.error.message);
      await settleDraftImports(mailbox.mailboxId);
      expect(drafts.size).toBe(0);

      // The other client still had the draft open and saves an edit.
      await provider.saveDraftElsewhere(draftElsewhere(messageId, "Started elsewhere", "Saved after the discard."));
      await mailbox.syncAll();
      await settleDraftImports(mailbox.mailboxId);
      expect(await mailboxDrafts(mailbox.mailboxId)).toEqual([
        expect.objectContaining({ id: draft!.id, state: "discarded", recoveries: 0 }),
        expect.objectContaining({ body: "Saved after the discard.", revision: "1", state: "draft" }),
      ]);
    } finally {
      provider.restore();
    }
  });

  test.each(["shared", "lock"] as const)(
    "an edit from another client imports into a draft whose attachment was uploaded in Mail (%s)",
    async (draftEditMode) => {
      const provider = createProvider("imap");
      try {
        const mailbox = await connect(provider, false, draftEditMode);
        const created = await createDraft({
          context,
          mailboxId: mailbox.mailboxId,
          input: {
            quoteSource: null,
            senderIdentityId: mailbox.identityId,
            to: [{ name: "Customer", address: CUSTOMER }],
            cc: [],
            bcc: [],
            subject: "With attachment",
            body: "Written in Mail.",
            format: "plain",
            conversationId: null,
            intent: "new",
            sourceMessageId: null,
          },
        });
        if (!created.ok) throw new Error(JSON.stringify(created.error));
        const upload = await createDraftAttachmentUpload({
          context,
          mailboxId: mailbox.mailboxId,
          draftId: created.data.id,
          input: { filename: "notes.txt", contentType: "text/plain", byteLength: 5 },
        });
        if (!upload.ok) throw new Error(upload.error.message);
        const appended = await appendDraftAttachmentUpload({
          context,
          mailboxId: mailbox.mailboxId,
          draftId: created.data.id,
          uploadId: upload.data.id,
          offset: 0,
          bytes: Buffer.from("notes"),
        });
        if (!appended.ok) throw new Error(appended.error.message);
        const attached = await finalizeDraftAttachmentUpload({
          context,
          mailboxId: mailbox.mailboxId,
          draftId: created.data.id,
          uploadId: upload.data.id,
          expectedRevision: created.data.revision,
        });
        if (!attached.ok) throw new Error(attached.error.message);
        await settleDraftImports(mailbox.mailboxId);
        const [exported] = await sql<{ stable_message_id: string; uid: string }[]>`
        SELECT stable_message_id, uid::text FROM mail.draft_provider_snapshots
        WHERE draft_id = ${created.data.id}::uuid AND direction = 'export' AND state = 'active'
      `;
        if (!exported) throw new Error("The draft was not exported");

        // The other client replaces Mail's copy with its own edit, without Mail's headers or the attachment.
        provider.folder(provider.draftsPath).entries.delete(Number(exported.uid));
        await provider.saveDraftElsewhere(draftElsewhere(exported.stable_message_id, "With attachment", "Edited elsewhere."));
        await mailbox.syncAll();
        await settleDraftImports(mailbox.mailboxId);

        expect(await mailboxDrafts(mailbox.mailboxId)).toEqual([
          expect.objectContaining({ id: created.data.id, body: "Edited elsewhere.", revision: String(attached.data.revision + 1) }),
        ]);
        const [attachments] = await sql<{ count: number }[]>`
        SELECT count(*)::int AS count FROM mail.draft_attachments WHERE draft_id = ${created.data.id}::uuid AND removed_at IS NULL
      `;
        expect(attachments?.count).toBe(0);
      } finally {
        provider.restore();
      }
    },
  );

  const providerDrafts = async (provider: Provider) =>
    Promise.all(
      [...provider.folder(provider.draftsPath).entries.values()].map(async (message) => {
        const parsed = await simpleParser(message.source);
        return {
          revision: String(parsed.headers.get("x-cloud-draft-revision") ?? ""),
          body: parsed.text?.trim() ?? "",
          attachments: parsed.attachments.map((attachment) => attachment.filename),
        };
      }),
    );

  // A change that wakes no export of its own, as when its wake fails and Mail leaves the export to the sweep.
  const changeDraftWithoutWake = async (draftId: string, body: string) => {
    await sql`UPDATE mail.drafts SET body_markdown = ${body}, revision = revision + 1 WHERE id = ${draftId}::uuid`;
  };
  const providerDraftAppends = (provider: Provider) => provider.appends.filter((path) => path === provider.draftsPath).length;

  test("an attachment finished in Mail reaches the provider's Drafts folder without the maintenance sweep", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const draft = await newDraft(mailbox, "Notes attached later");
      await settleDraftImports(mailbox.mailboxId);
      expect(await providerDrafts(provider)).toEqual([{ revision: String(draft.revision), body: "The report is ready.", attachments: [] }]);

      const upload = await createDraftAttachmentUpload({
        context,
        mailboxId: mailbox.mailboxId,
        draftId: draft.id,
        input: { filename: "notes.txt", contentType: "text/plain", byteLength: 5 },
      });
      if (!upload.ok) throw new Error(upload.error.message);
      const appended = await appendDraftAttachmentUpload({
        context,
        mailboxId: mailbox.mailboxId,
        draftId: draft.id,
        uploadId: upload.data.id,
        offset: 0,
        bytes: Buffer.from("notes"),
      });
      if (!appended.ok) throw new Error(appended.error.message);
      const attached = await finalizeDraftAttachmentUpload({
        context,
        mailboxId: mailbox.mailboxId,
        draftId: draft.id,
        uploadId: upload.data.id,
        expectedRevision: draft.revision,
      });
      if (!attached.ok) throw new Error(attached.error.message);
      await settleDraftImports(mailbox.mailboxId);

      expect(await providerDrafts(provider)).toEqual([
        { revision: String(attached.data.revision), body: "The report is ready.", attachments: ["notes.txt"] },
      ]);
    } finally {
      provider.restore();
    }
  });

  test("a draft that changes while its copy is appended gets its current revision exported without the maintenance sweep", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      let changed = false;
      provider.duringNextDraftAppend(async (source) => {
        const draftId = /^X-Cloud-Draft-ID: *(\S+)/im.exec(source.toString("utf8"))?.[1];
        if (!draftId) throw new Error("The appended draft carries no Cloud draft ID");
        await changeDraftWithoutWake(draftId, "Changed during the append.");
        changed = true;
      });
      const draft = await newDraft(mailbox, "Changed mid-append");
      await settleDraftImports(mailbox.mailboxId);

      expect(changed).toBe(true);
      expect(await providerDrafts(provider)).toEqual([
        { revision: String(draft.revision + 1), body: "Changed during the append.", attachments: [] },
      ]);
    } finally {
      provider.restore();
    }
  });

  test("a draft that changes just before its copy is appended gets its current revision exported without the maintenance sweep", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const draft = await newDraft(mailbox, "Changed before the append");
      await settleDraftImports(mailbox.mailboxId);
      // A save's export takes the provider, and a second change whose wake fails commits right before it appends.
      await changeDraftWithoutWake(draft.id, "Saved once more.");
      const queued = await sql.begin((tx) => queueDraftProjectionInTransaction({ db: tx, draftId: draft.id }));
      if (!queued) throw new Error("No export was queued for the saved revision");
      let changed = false;
      provider.duringNextDraftsStatus(async () => {
        await changeDraftWithoutWake(draft.id, "Changed before the append.");
        changed = true;
      });
      await enqueueDraftProjectionSnapshot(queued);
      await settleDraftImports(mailbox.mailboxId);

      expect(changed).toBe(true);
      expect(await providerDrafts(provider)).toEqual([
        { revision: String(draft.revision + 2), body: "Changed before the append.", attachments: [] },
      ]);
      // The outdated revision stopped before its append.
      expect(providerDraftAppends(provider)).toBe(2);
    } finally {
      provider.restore();
    }
  });

  test("a draft that changes before its queued export starts gets its current revision exported without the maintenance sweep", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const draft = await newDraft(mailbox, "Changed before the export");
      await settleDraftImports(mailbox.mailboxId);
      // A save's export waits in the queue while a second change whose wake fails commits.
      await changeDraftWithoutWake(draft.id, "Saved once more.");
      const queued = await sql.begin((tx) => queueDraftProjectionInTransaction({ db: tx, draftId: draft.id }));
      if (!queued) throw new Error("No export was queued for the saved revision");
      await changeDraftWithoutWake(draft.id, "Changed before the export started.");
      await enqueueDraftProjectionSnapshot(queued);
      await settleDraftImports(mailbox.mailboxId);

      expect(await providerDrafts(provider)).toEqual([
        { revision: String(draft.revision + 2), body: "Changed before the export started.", attachments: [] },
      ]);
      // The outdated revision never started its append.
      expect(providerDraftAppends(provider)).toBe(2);
    } finally {
      provider.restore();
    }
  });

  test("with Drafts mapped to another folder, the provider's own Drafts folder lists its messages", async () => {
    const provider = createProvider("imap");
    try {
      const mailbox = await connect(provider);
      const mapped = await setFolderRole({ context, mailboxId: mailbox.mailboxId, folderId: mailbox.folderId("Sent"), role: "drafts" });
      if (!mapped.ok) throw new Error(mapped.error.message);
      await provider.storeIn(provider.draftsPath, inboundSource(`kept-in-drafts-${suffix}`, "Kept in the old Drafts folder"), ["\\Seen"]);
      await mailbox.syncAll();
      await waitForHydration(mailbox);

      const folders = await listFolders(context, mailbox.mailboxId);
      if (!folders.ok) throw new Error(folders.error.message);
      expect(folders.data.find((folder) => folder.id === mailbox.folderId(provider.draftsPath))).toMatchObject({ total: 1 });

      const [providerDrafts] = await sql<{ short_id: string }[]>`
        SELECT short_id FROM mail.folders WHERE id = ${mailbox.folderId(provider.draftsPath)}::uuid
      `;
      const request = await resolveWorkspaceRequest(
        new URL(`https://cloud.example.test/app/mail/mailbox?folder=${providerDrafts!.short_id}`),
        mailbox.mailboxId,
      );
      if (!request) throw new Error("Workspace request did not resolve");
      const page = await loadMailboxPageData({ context, mailboxId: mailbox.mailboxId, ...request });
      if (!page.ok) throw new Error(page.error.message);
      expect(page.data.draftsMode).toBe(false);
      expect(page.data.listItems.map((item) => item.subject)).toEqual(["Kept in the old Drafts folder"]);
    } finally {
      provider.restore();
    }
  });
});
