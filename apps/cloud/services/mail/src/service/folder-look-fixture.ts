import { afterAll, beforeAll, spyOn } from "bun:test";
import { Readable } from "node:stream";
import { sql } from "@k2b/cloud";
import { type ConnectorVerification, type ProviderConnectionInput, unavailableProviderLimitSnapshot } from "../contracts";
import { newShortId } from "../lib/short-id";
import type { MailRequestContext } from "./auth";
import { sha256Json } from "./canonical";
import { type ConnectorEnvelope, imapSmtpConnector } from "./connectors";
import { connectPastLooks, readFolderStatuses } from "./connectors/imap-smtp";
import { createMailbox } from "./mailboxes";
import { createProviderConnection } from "./provider-connections";

const CAPABILITIES = {
  idle: true,
  condstore: true,
  qresync: false,
  move: true,
  uidplus: true,
  namespace: true,
  listExtended: true,
  specialUse: true,
  acl: true,
  notify: false,
  quota: false,
  gmailExtensions: false,
};

const verification = (account: string, listStatus = true, condstore = true): ConnectorVerification => ({
  authenticatedPrincipal: account,
  serverIdentity: { serverInfo: { name: "fixture" }, advertisedCapabilities: ["IMAP4REV1", ...(listStatus ? ["LIST-STATUS"] : [])] },
  capabilities: { ...CAPABILITIES, condstore },
  limits: unavailableProviderLimitSnapshot(),
  accounts: [{ id: account, name: account, locator: {}, namespaces: [{ kind: "personal", prefix: "", delimiter: "/" }] }],
});

const connectionInput = (account: string): ProviderConnectionInput => ({
  name: "Folder looks",
  email: account,
  username: account,
  imap: { host: "imap.example.test", port: 993, tlsMode: "implicit" },
  smtp: { host: "smtp.example.test", port: 587, tlsMode: "starttls" },
  secret: { kind: "password", password: "fixture-secret" },
});

const UID_VALIDITY = "10";

const sourceOf = (messageId: string): Buffer =>
  Buffer.from(`Message-ID: ${messageId}\r\nFrom: sender@example.test\r\nSubject: Test\r\n\r\nText`);

type StoredFolder = { modseq: number; entries: Map<number, { messageId: string; flags: string[]; modseq: number }>; nextUid: number };
type StatusRead = { account: string; path: string; look: boolean };

export type CheckedMailbox = {
  account: string;
  mailboxId: string;
  resourceId: string;
  bindingId: string;
  connectionId: string;
  /** Folder ids by path; `INBOX` first, then `Folder-1` and so on. */
  folders: Map<string, string>;
};

/**
 * Mailboxes on in-memory IMAP accounts for tests that check many folders. Every folder is stored as
 * a finished sync leaves it, so its next check reads STATUS only and finds it unchanged until the
 * test delivers a message or changes a flag there.
 */
export const useCheckedMailboxes = () => {
  const suffix = crypto.randomUUID().slice(0, 8);
  const accounts = new Map<string, Map<string, StoredFolder>>();
  const mailboxIds: string[] = [];
  const spies: Array<{ mockRestore(): void }> = [];
  let userId = "";
  const state = {
    /** Every STATUS the server was asked for, in order. */
    statuses: [] as StatusRead[],
    /** How long the server takes for an answer. */
    answerMs: 1,
    /** How long the server takes for the common command; `null` as long as for any answer. */
    listMs: null as number | null,
    /** How many connections the server allows an account, with one for push already open. */
    connectionLimit: Number.POSITIVE_INFINITY,
    /** How many connections the servers refused. */
    refused: 0,
    /** The servers answer the status of all folders with one command. Set before `connect`. */
    listStatus: true,
    /** The servers have no CONDSTORE: a STATUS names no HIGHESTMODSEQ. Set before `connect`. */
    withoutCondstore: false,
    /** Runs before the server answers a STATUS; it may throw what the server or the connection fails with. */
    onStatus: null as ((account: string, path: string) => Promise<void> | void) | null,
    /** Runs when the server has answered a look and before the look gets the answer. */
    onAnswered: null as ((account: string) => Promise<void> | void) | null,
    context: undefined as unknown as MailRequestContext,
  };

  const folderOf = (account: string, path: string): StoredFolder => {
    const folder = accounts.get(account)?.get(path);
    if (!folder) throw Object.assign(new Error(`No folder ${path}`), { responseStatus: "NO" });
    return folder;
  };

  const connections = new Map<string, number>();
  /** Opens a connection of the account, or refuses it as a server at its limit does. */
  const openConnection = async (account: string): Promise<void> => {
    const open = connections.get(account) ?? 1;
    if (open >= state.connectionLimit) {
      state.refused += 1;
      throw Object.assign(new Error("Command failed"), {
        authenticationFailed: true,
        serverResponseCode: "UNAVAILABLE",
        responseText: "Maximum number of connections exceeded",
      });
    }
    connections.set(account, open + 1);
  };
  const closeConnection = (account: string): void => void connections.set(account, connections.get(account)! - 1);

  const envelope = (account: string, path: string, folderStableKey: string, uid: number): ConnectorEnvelope => {
    const message = folderOf(account, path).entries.get(uid)!;
    return {
      remoteRef: { kind: "imap", folderStableKey, uidValidity: UID_VALIDITY, uid: String(uid), modseq: null },
      providerMessageId: null,
      providerThreadId: null,
      messageId: message.messageId,
      inReplyTo: null,
      references: [],
      subject: message.messageId,
      sentAt: new Date(Date.UTC(2026, 0, 1)),
      internalDate: new Date(Date.UTC(2026, 0, 1)),
      sizeBytes: sourceOf(message.messageId).length,
      flags: message.flags,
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

  /** Adds folders to the account and to Mail, each as synchronized while it was empty. */
  const addFolders = async (mailbox: CheckedMailbox, paths: string[]): Promise<void> => {
    const cursor = {
      version: 1,
      uidValidity: UID_VALIDITY,
      highestSeenUid: 0,
      backfillComplete: true,
      highestModseq: state.withoutCondstore ? null : "1",
      countedMessages: 0,
      remoteUncounted: 0,
      vanishedSearch: false,
      countOffset: 0,
      lastFullReconcileAt: new Date().toISOString(),
    };
    for (const path of paths) {
      accounts.get(mailbox.account)!.set(path, { modseq: 1, nextUid: 1, entries: new Map() });
      const [folder] = await sql<{ id: string }[]>`
        INSERT INTO mail.folders (short_id, remote_resource_id, stable_key, name, role, envelope_cursor, sync_status)
        VALUES (
          ${newShortId()}, ${mailbox.resourceId}::uuid, ${`${path}:${UID_VALIDITY}`}, ${path}, ${path === "INBOX" ? "inbox" : path === "Drafts" ? "drafts" : "other"},
          ${cursor}::jsonb, 'current'
        )
        RETURNING id
      `;
      await sql`
        INSERT INTO mail.binding_folder_refs (
          binding_id, folder_id, remote_path, uid_validity, uid_next, highest_modseq, effective_rights, rights_source, last_verified_at
        ) VALUES (
          ${mailbox.bindingId}::uuid, ${folder!.id}::uuid, ${path}, ${UID_VALIDITY}::numeric, 1, 1,
          ARRAY['read', 'write_flags', 'insert', 'move', 'delete_messages']::text[], 'acl', now()
        )
      `;
      mailbox.folders.set(path, folder!.id);
    }
  };

  /** A mailbox with an Inbox and as many other folders as needed to have `folders` in all. */
  const connect = async (label: string, options: { folders: number; drafts?: boolean }): Promise<CheckedMailbox> => {
    const account = `${label}-${suffix}@example.test`;
    accounts.set(account, new Map());
    const created = await createMailbox(state.context, { name: `Folder looks ${label} ${suffix}` });
    if (!created.ok) throw new Error(created.error.message);
    mailboxIds.push(created.data.id);
    const verify = spyOn(imapSmtpConnector, "verify").mockResolvedValue(verification(account, state.listStatus, !state.withoutCondstore));
    const connection = await createProviderConnection({
      context: state.context,
      mailboxId: created.data.id,
      input: connectionInput(account),
    }).finally(() => verify.mockRestore());
    if (!connection.ok) throw new Error(connection.error.message);
    const scope = sha256Json({ account });
    const [resource] = await sql<{ id: string }[]>`
      INSERT INTO mail.remote_resources (mailbox_id, remote_locator, server_identity, scope_fingerprint, status, last_sync_at)
      VALUES (${created.data.id}::uuid, ${{ accountId: account }}::jsonb, '{}'::jsonb, ${scope}, 'active', now())
      RETURNING id
    `;
    const [binding] = await sql<{ id: string }[]>`
      INSERT INTO mail.provider_bindings (
        remote_resource_id, connection_id, state, authenticated_principal, remote_locator,
        capabilities, rights, verification_evidence, verified_scope_fingerprint, verified_secret_revision, last_verified_at
      ) VALUES (
        ${resource!.id}::uuid, ${connection.data.connection.id}::uuid, 'active', ${account},
        ${{ accountId: account }}::jsonb, ${CAPABILITIES}::jsonb, '{}'::jsonb, '{}'::jsonb, ${scope}, 1, now()
      )
      RETURNING id
    `;
    const mailbox: CheckedMailbox = {
      account,
      mailboxId: created.data.id,
      resourceId: resource!.id,
      bindingId: binding!.id,
      connectionId: connection.data.connection.id,
      folders: new Map(),
    };
    await addFolders(mailbox, [
      "INBOX",
      ...(options.drafts ? ["Drafts"] : []),
      ...Array.from({ length: options.folders - (options.drafts ? 2 : 1) }, (_, index) => `Folder-${index + 1}`),
    ]);
    await sql`UPDATE mail.mailboxes SET health = 'active', health_reason = NULL WHERE id = ${created.data.id}::uuid`;
    return mailbox;
  };

  beforeAll(async () => {
    const uid = `mail-folder-look-${suffix}`;
    const [user] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name, admin)
      VALUES (${uid}, 'local', 'user', ${uid}, false)
      RETURNING id
    `;
    userId = user!.id;
    state.context = {
      actor: {
        kind: "user",
        user: {
          id: userId,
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
      accessSubject: { type: "user", userId },
      requestId: uid,
    };
    spies.push(
      spyOn(imapSmtpConnector, "getFolderStatus").mockImplementation(async (config, path) => {
        await connectPastLooks(() => openConnection(config.username));
        try {
          state.statuses.push({ account: config.username, path, look: false });
          await state.onStatus?.(config.username, path);
          await Bun.sleep(state.answerMs);
        } finally {
          closeConnection(config.username);
        }
        const folder = folderOf(config.username, path);
        return {
          uidValidity: UID_VALIDITY,
          uidNext: folder.nextUid,
          highestModseq: state.withoutCondstore ? null : String(folder.modseq),
          messages: folder.entries.size,
        };
      }),
      spyOn(imapSmtpConnector, "getFolderStatuses").mockImplementation(async (config, paths, signal) => {
        await openConnection(config.username);
        // An aborted look loses its connection, as the connector closes it.
        const closed = Promise.withResolvers<never>();
        closed.promise.catch(() => undefined);
        const abort = () => closed.reject(signal?.reason);
        signal?.addEventListener("abort", abort, { once: true });
        if (signal?.aborted) abort();
        const list = async () => {
          await Promise.race([Bun.sleep(state.listMs ?? state.answerMs), closed.promise]);
          const listed = [];
          for (const path of accounts.get(config.username)!.keys()) {
            state.statuses.push({ account: config.username, path, look: true });
            const folder = folderOf(config.username, path);
            const status = {
              path,
              uidValidity: BigInt(UID_VALIDITY),
              uidNext: folder.nextUid,
              ...(state.withoutCondstore ? {} : { highestModseq: BigInt(folder.modseq) }),
              messages: folder.entries.size,
            };
            try {
              await state.onStatus?.(config.username, path);
              listed.push({ path, status });
            } catch (error) {
              // Anything but a refusal of the folder breaks the connection.
              if ((error as { responseStatus?: unknown }).responseStatus === undefined) throw error;
              listed.push({ path });
            }
          }
          await state.onAnswered?.(config.username);
          return listed;
        };
        const client = { capabilities: new Map(state.listStatus ? [["LIST-STATUS", true]] : []), close: () => undefined, list };
        try {
          return await Promise.race([readFolderStatuses(client as never, paths), closed.promise]);
        } finally {
          closeConnection(config.username);
        }
      }),
      spyOn(imapSmtpConnector, "countDraftMessages").mockResolvedValue(0),
      spyOn(imapSmtpConnector, "fetchEnvelopeBatch").mockImplementation(async (config, request) => {
        await Bun.sleep(state.answerMs);
        const uids = [...folderOf(config.username, request.folderPath).entries.keys()]
          .filter((uid) => (request.uids ? request.uids.includes(uid) : uid >= (request.lowUid ?? 1) && uid <= request.highUid))
          .sort((left, right) => right - left);
        return {
          messages: uids.slice(0, request.limit).map((uid) => envelope(config.username, request.folderPath, request.folderStableKey, uid)),
          nextHighUid: uids[request.limit] ?? null,
        };
      }),
      spyOn(imapSmtpConnector, "fetchFlagChanges").mockImplementation(async (config, path, _uidValidity, since, low, high) => {
        await Bun.sleep(state.answerMs);
        return [...folderOf(config.username, path).entries]
          .filter(([uid, message]) => uid >= low && uid <= high && message.modseq > Number(since))
          .map(([uid, message]) => ({ uid, modseq: String(message.modseq), flags: message.flags, labels: [] }));
      }),
      spyOn(imapSmtpConnector, "fetchUidWindow").mockImplementation(async (config, path, _uidValidity, low, high) => {
        await Bun.sleep(state.answerMs);
        return [...folderOf(config.username, path).entries]
          .filter(([uid]) => uid >= low && uid <= high)
          .map(([uid, message]) => ({ uid, modseq: null, flags: message.flags, labels: [] }));
      }),
      spyOn(imapSmtpConnector, "fetchSmallSources").mockImplementation(async (config, path, request, deliver) => {
        await Bun.sleep(state.answerMs);
        for (const { uid } of request.messages) {
          const message = folderOf(config.username, path).entries.get(uid);
          if (message) deliver(uid, sourceOf(message.messageId));
        }
      }),
      spyOn(imapSmtpConnector, "downloadSourceBatch").mockImplementation(async (config, path, requests, consume) => {
        await Bun.sleep(state.answerMs);
        for (const request of requests) {
          const message = folderOf(config.username, path).entries.get(request.uid);
          if (!message) continue;
          const source = sourceOf(message.messageId);
          if ((await consume({ ...request, expectedSize: source.length, stream: Readable.from([source]) })) === "stop") return;
        }
      }),
    );
  });

  afterAll(async () => {
    for (const spy of spies) spy.mockRestore();
    for (const mailboxId of mailboxIds) {
      const access = await sql<{ access_id: string }[]>`SELECT access_id FROM mail.mailbox_access WHERE mailbox_id = ${mailboxId}::uuid`;
      await sql`DELETE FROM mail.mailboxes WHERE id = ${mailboxId}::uuid`;
      for (const { access_id } of access) await sql`DELETE FROM auth.access WHERE id = ${access_id}::uuid`;
    }
    if (userId) await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
  }, 30_000);

  return Object.assign(state, {
    connect,
    verification,
    connectionInput,
    addFolders,
    /** Puts a new message into a folder on the server and returns its Message-ID. */
    deliver: (mailbox: CheckedMailbox, path: string): string => {
      const folder = folderOf(mailbox.account, path);
      const messageId = `<${path}-${folder.nextUid}-${mailbox.account}>`;
      folder.modseq += 1;
      folder.entries.set(folder.nextUid, { messageId, flags: [], modseq: folder.modseq });
      folder.nextUid += 1;
      return messageId;
    },
    /** Removes every message of a folder on the server, as another mail program does. */
    removeAll: (mailbox: CheckedMailbox, path: string): void => {
      const folder = folderOf(mailbox.account, path);
      folder.modseq += 1;
      folder.entries.clear();
    },
    /** How many connections the account has open, with one for push. */
    connections: (mailbox: CheckedMailbox): number => connections.get(mailbox.account) ?? 1,
    /** The Message-IDs the server holds in the folder. */
    onServer: (mailbox: CheckedMailbox, path: string): string[] =>
      [...folderOf(mailbox.account, path).entries.values()].map((message) => message.messageId),
    /** Marks every message of a folder as read on the server, as another mail program does. */
    markRead: (mailbox: CheckedMailbox, path: string): void => {
      const folder = folderOf(mailbox.account, path);
      folder.modseq += 1;
      for (const message of folder.entries.values()) Object.assign(message, { flags: ["\\Seen"], modseq: folder.modseq });
    },
    /** How many messages of the folder Mail shows as read. */
    storedRead: async (mailbox: CheckedMailbox, path: string): Promise<number> => {
      const [row] = await sql<{ count: number }[]>`
        SELECT count(*)::int AS count FROM mail.message_placements
        WHERE folder_id = ${mailbox.folders.get(path)!}::uuid AND '\\Seen' = ANY(flags)
      `;
      return row!.count;
    },
    /** The Message-IDs Mail holds in the folder. */
    stored: async (mailbox: CheckedMailbox, path: string): Promise<string[]> => {
      const rows = await sql<{ message_id: string }[]>`
        SELECT content.message_id
        FROM mail.remote_message_refs ref
        JOIN mail.message_contents content ON content.id = ref.message_id
        WHERE ref.folder_id = ${mailbox.folders.get(path)!}::uuid AND ref.stale_at IS NULL
        ORDER BY ref.uid
      `;
      return rows.map((row) => row.message_id);
    },
    /** The folders of the mailbox the server was asked about, in order. */
    checked: (mailbox: CheckedMailbox): string[] =>
      state.statuses.filter((status) => status.account === mailbox.account).map((status) => status.path),
  });
};
