import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { Readable } from "node:stream";
import { sql } from "@k2b/cloud";
import type { CapabilityExecutionContext } from "@k2b/cloud/contracts";
import * as htmlToText from "html-to-text";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { base64Lines, buildMimeMessage, type MimePart, serveSource } from "../../test/fixtures/mime-message";
import { mailCapabilities } from "../capabilities";
import { type ConnectorVerification, unavailableProviderLimitSnapshot } from "../contracts";
import { newShortId } from "../lib/short-id";
import { withAuthority } from "../permissions.test-fixture";
import * as arrivalText from "./arrival-text";
import type { KilledTurn } from "./arrival-text.test-fixture";
import { createPublicAttachmentLink } from "./attachment-links";
import type { MailRequestContext } from "./auth";
import { sha256Json } from "./canonical";
import { createActorCommand } from "./commands";
import { type ConnectorEnvelope, imapSmtpConnector, MAX_IMAP_LITERAL_BYTES } from "./connectors";
import { mergeConversations } from "./conversations";
import { prepareDraftSeed } from "./drafts";
import * as inlineStyles from "./email-inline-style-policy";
import { createMailbox } from "./mailboxes";
import * as messageBlobs from "./message-blobs";
import { requestMessageBody } from "./message-body-request";
import { hydrateMessageFromSource, readMessageText, recordMissingMessageSources } from "./message-hydration";
import { openMessageSource } from "./message-inspector";
import * as textProjection from "./message-text-projection";
import { getMessage, openAttachment } from "./messages";
import { materializeOutboundMessage } from "./outbound-message-projection";
import { outboundDraftSnapshotSchema } from "./outbound-mime";
import { createProviderConnection } from "./provider-connections";
import { acquireProviderLease, releaseProviderLease } from "./provider-operation-lock";
import * as receivedEvent from "./received-event";
import { hydrateMessageBatch, runSyncFolderJob, syncFolderBatch } from "./sync-runtime";

const DATE = new Date("2026-11-01T12:00:00Z");
const noHeartbeat = async (): Promise<void> => undefined;

const verification = (account: string): ConnectorVerification => ({
  authenticatedPrincipal: account,
  serverIdentity: { serverInfo: { name: "fixture" } },
  capabilities: {
    idle: true,
    condstore: true,
    qresync: true,
    move: true,
    uidplus: true,
    namespace: true,
    listExtended: true,
    specialUse: true,
    acl: true,
    notify: false,
    quota: false,
    gmailExtensions: false,
  },
  limits: unavailableProviderLimitSnapshot(),
  accounts: [{ id: account, name: account, locator: {}, namespaces: [{ kind: "personal", prefix: "", delimiter: "/" }] }],
});

/** HTML of exactly `bytes` bytes that shows one line. */
const htmlOf = (label: string, bytes: number): string => {
  const [start, end] = [`<p>HTML of ${label}</p><!--`, "-->"];
  return `${start}${"x".repeat(bytes - start.length - end.length)}${end}`;
};

/** `padding`: so many bytes of its file are only announced. */
type Mail = { envelope: Omit<ConnectorEnvelope, "remoteRef">; source: Buffer; padding?: number };
/** `gone`: the UIDs that left the folder on the server. */
type Folder = { id: string; path: string; mails: Mail[]; gone: Set<number> };
type Fixture = {
  account: string;
  mailboxId: string;
  resourceId: string;
  folders: Record<"INBOX" | "All" | "Archive" | "Sent" | "Junk" | "Trash", Folder>;
};
type SourceStep = (uid: number, source: Buffer) => void;

suiteFor(
  "database",
  "nats",
  "valkey",
)("text of arriving mail", () => {
  const suffix = crypto.randomUUID().slice(0, 8);
  const fixtures: Fixture[] = [];
  const spies: { mockRestore(): void }[] = [];
  let userId = "";
  let context: MailRequestContext;
  /** Every UID the turns asked the server a text for, in order. */
  let requested: number[] = [];
  /** The pieces that the jobs asked for, and what the server does before it answers one. */
  let pieces: { uid: number; start: number; maxBytes: number }[] = [];
  /** What the server does before it answers a request for the text of one large message. */
  let beforeEnds: ((request: { uid: number }, signal?: AbortSignal) => Promise<void>) | null = null;
  let beforePiece: ((piece: { uid: number; start: number }) => Promise<void>) | null = null;
  /** How the server answers the one command for small sources; the default delivers all of them. */
  let answer: ((deliver: SourceStep, sources: Map<number, Buffer>, signal?: AbortSignal) => Promise<void>) | null = null;

  const folderOf = (account: string, path: string): Folder => {
    const folder = Object.values(fixtures.find((fixture) => fixture.account === account)?.folders ?? {}).find(
      (entry) => entry.path === path,
    );
    if (!folder) throw new Error("Missing fixture folder");
    return folder;
  };

  const createFixture = async (label: string): Promise<Fixture> => {
    const account = `${label}-${suffix}@example.test`;
    if (fixtures.some((fixture) => fixture.account === account)) throw new Error(`Two fixtures are named ${label}`);
    const mailbox = await createMailbox(context, { name: `Arrival ${label} ${suffix}` });
    if (!mailbox.ok) throw new Error(mailbox.error.message);
    const verify = spyOn(imapSmtpConnector, "verify").mockResolvedValue(verification(account));
    const connection = await createProviderConnection({
      context,
      mailboxId: mailbox.data.id,
      input: {
        name: label,
        email: account,
        username: account,
        imap: { host: "imap.example.test", port: 993, tlsMode: "implicit" },
        smtp: { host: "smtp.example.test", port: 587, tlsMode: "starttls" },
        secret: { kind: "password", password: "fixture-secret" },
      },
    }).finally(() => verify.mockRestore());
    if (!connection.ok) throw new Error(connection.error.message);
    const scope = sha256Json({ account });
    const [resource] = await sql<{ id: string }[]>`
      INSERT INTO mail.remote_resources (mailbox_id, remote_locator, server_identity, scope_fingerprint, status)
      VALUES (${mailbox.data.id}::uuid, ${{ accountId: account }}::jsonb, '{}'::jsonb, ${scope}, 'active') RETURNING id
    `;
    const [binding] = await sql<{ id: string }[]>`
      INSERT INTO mail.provider_bindings (remote_resource_id, connection_id, state, authenticated_principal, remote_locator,
        capabilities, rights, verification_evidence, verified_scope_fingerprint, verified_secret_revision, last_verified_at)
      VALUES (${resource!.id}::uuid, ${connection.data.connection.id}::uuid, 'active', ${account}, ${{ accountId: account }}::jsonb,
        ${verification(account).capabilities}::jsonb, '{}'::jsonb, '{}'::jsonb, ${scope}, 1, now()) RETURNING id
    `;
    const folder = async (path: string, role: string): Promise<Folder> => {
      const [row] = await sql<{ id: string }[]>`
        INSERT INTO mail.folders (short_id, remote_resource_id, stable_key, name, role)
        VALUES (${newShortId()}, ${resource!.id}::uuid, ${`${path}:10`}, ${path}, ${role}) RETURNING id
      `;
      await sql`
        INSERT INTO mail.binding_folder_refs (binding_id, folder_id, remote_path, uid_validity, uid_next, highest_modseq, effective_rights, rights_source, last_verified_at)
        VALUES (${binding!.id}::uuid, ${row!.id}::uuid, ${path}, 10, 1, 1, ARRAY['read', 'write_flags', 'insert', 'move', 'delete_messages']::text[], 'acl', now())
      `;
      return { id: row!.id, path, mails: [], gone: new Set() };
    };
    const fixture: Fixture = {
      account,
      mailboxId: mailbox.data.id,
      resourceId: resource!.id,
      folders: {
        INBOX: await folder("INBOX", "inbox"),
        All: await folder("All", "all"),
        Archive: await folder("Archive", "archive"),
        Sent: await folder("Sent", "sent"),
        Junk: await folder("Junk", "junk"),
        Trash: await folder("Trash", "trash"),
      },
    };
    fixtures.push(fixture);
    // The first sync of an empty folder records its cursor, so later messages arrive as new mail.
    for (const { id } of Object.values(fixture.folders)) await syncFolderBatch(id, noHeartbeat);
    return fixture;
  };

  const mail = (
    label: string,
    options: {
      messageId?: string | null;
      subject?: string;
      body?: string;
      from?: string;
      answers?: string;
      size?: number;
      /** The body is this HTML instead of a plain text. */
      html?: string;
      structure?: Record<string, unknown>;
    } = {},
  ): Mail => {
    const messageId = options.messageId === undefined ? `<${label}-${suffix}@example.test>` : options.messageId;
    const subject = options.subject ?? `Subject ${label}`;
    const from = options.from ?? "sender@example.test";
    const source = Buffer.from(
      [
        ...(messageId ? [`Message-ID: ${messageId}`] : []),
        `From: ${from}`,
        "To: owner@example.test",
        `Subject: ${subject}`,
        "Date: Sun, 01 Nov 2026 12:00:00 +0000",
        ...(options.answers ? [`In-Reply-To: ${options.answers}`] : []),
        ...(options.html === undefined ? [] : ["Content-Type: text/html; charset=utf-8"]),
        "",
        options.html ?? options.body ?? `Text of ${label}`,
      ].join("\r\n"),
    );
    return {
      source,
      envelope: {
        providerMessageId: null,
        providerThreadId: null,
        messageId,
        inReplyTo: options.answers ?? null,
        references: [],
        subject,
        sentAt: DATE,
        internalDate: DATE,
        sizeBytes: options.size ?? source.length,
        flags: [],
        labels: [],
        addresses: {
          from: [{ name: null, address: from }],
          replyTo: [],
          to: [{ name: null, address: "owner@example.test" }],
          cc: [],
          bcc: [],
        },
        mimeStructure:
          options.structure ??
          (options.html === undefined
            ? { type: "text/plain", part: "1", size: source.length }
            : { type: "text/html", part: "1", size: options.html.length }),
      },
    };
  };

  /** A message above 1 MB: a text and a file of `fileBytes`, generated. */
  const largeMail = (
    label: string,
    options: {
      text?: string;
      html?: string;
      files?: string[];
      fileBytes?: number;
      size?: number;
      structure?: Record<string, unknown>;
    } = {},
  ): Mail => {
    const messageId = `<${label}-${suffix}@example.test>`;
    const files = (options.files ?? [`${label}.pdf`]).map(
      (filename): MimePart => ({
        type: "application/pdf",
        disposition: "attachment",
        filename,
        encoding: "base64",
        content: base64Lines(Buffer.alloc(options.fileBytes ?? 900_000, label)),
      }),
    );
    const text: MimePart = {
      type: "text/plain",
      parameters: { charset: "utf-8" },
      encoding: "8bit",
      content: options.text ?? `Text of ${label}`,
    };
    const texts: MimePart[] = [text, ...(options.html === undefined ? [] : [{ ...text, type: "text/html", content: options.html }])];
    const built = buildMimeMessage(
      [`Message-ID: ${messageId}`, "From: sender@example.test", "To: owner@example.test", `Subject: Subject ${label}`],
      { type: "multipart/mixed", parameters: { boundary: "large" }, children: [...texts, ...files] },
    );
    const padding = (options.size ?? built.source.length) - built.source.length;
    const listed = (built.structure.childNodes as Record<string, unknown>[])[texts.length];
    listed!.size = Number(listed!.size) + padding;
    return {
      source: built.source,
      padding,
      envelope: {
        ...mail(label).envelope,
        sizeBytes: built.source.length + padding,
        mimeStructure: options.structure ?? built.structure,
      },
    };
  };
  const runJob = (fixture: Fixture, attempt = 1) =>
    hydrateMessageBatch({ input: { mailboxId: fixture.mailboxId }, heartbeat: async () => undefined, resubmit: () => undefined, attempt });
  const attachmentsOf = async (messageId: string) => [
    ...(await sql<{ id: string; short_id: string; filename: string; loaded: boolean; status: string }[]>`
      SELECT attachment.id, attachment.short_id, attachment.filename, blob.complete AS loaded, part.hydration_status AS status
      FROM mail.attachments attachment JOIN mail.message_parts part ON part.id = attachment.part_id
      JOIN mail.message_part_blobs blob ON blob.id = attachment.blob_id
      WHERE attachment.message_id = ${messageId}::uuid
      ORDER BY part.part_path
    `),
  ];

  type Stored = {
    id: string;
    short_id: string;
    message_id: string | null;
    hydration_status: string;
    hydration_attempt: number;
    plain_text: string | null;
    work_status: string | null;
    placements: number;
  };
  const stored = async (fixture: Fixture): Promise<Stored[]> => [
    ...(await sql<Stored[]>`
      SELECT message.id, message.short_id, message.message_id, message.hydration_status, message.hydration_attempt, message.plain_text,
        conversation.work_status,
        (SELECT count(*)::int FROM mail.message_placements placement WHERE placement.message_id = message.id AND placement.deleted_at IS NULL) AS placements
      FROM mail.message_contents message
      LEFT JOIN mail.conversation_messages link ON link.message_id = message.id
      LEFT JOIN mail.conversations conversation ON conversation.id = link.conversation_id
      WHERE message.mailbox_id = ${fixture.mailboxId}::uuid
      ORDER BY message.message_id, message.created_at, message.id
    `),
  ];
  /** The public message IDs that `message.received` events of this mailbox name. */
  const received = async (fixture: Fixture): Promise<string[]> =>
    (
      await sql<{ id: string }[]>`
        SELECT payload->'subject'->>'id' AS id FROM events.outbox
        WHERE app_id = 'mail' AND kind = 'event' AND payload->'place'->>'id' = (SELECT short_id FROM mail.mailboxes WHERE id = ${fixture.mailboxId}::uuid)
        ORDER BY seq
      `
    ).map((row) => row.id);
  const hydrationRequested = async (fixture: Fixture): Promise<boolean> =>
    (await sql`SELECT 1 FROM mail.hydration_work WHERE mailbox_id = ${fixture.mailboxId}::uuid AND job_id IS NOT NULL`).length > 0;
  const arrive = async (folder: Folder, ...mails: Mail[]) => {
    folder.mails.push(...mails);
    return syncFolderBatch(folder.id, noHeartbeat);
  };
  const settle = async (folder: Folder): Promise<void> => {
    for (let turn = 0; turn < 5; turn += 1) if (!(await syncFolderBatch(folder.id, noHeartbeat)).hasMore) return;
    throw new Error("The folder did not settle");
  };
  /** Another program moves or deletes a message: the folder syncs until Mail has noticed. */
  const leave = async (folder: Folder, uid: number): Promise<void> => {
    folder.gone.add(uid);
    await settle(folder);
  };
  /** Mail finds a message that is no new mail: it reads the folder for the first time, or it missed the message there. */
  const imports = {
    "read for the first time": async (folder: Folder, found: Mail): Promise<void> => {
      folder.mails.push(found);
      await sql`UPDATE mail.folders SET envelope_cursor = '{}'::jsonb WHERE id = ${folder.id}::uuid`;
      await settle(folder);
    },
    "that catches up": async (folder: Folder, found: Mail): Promise<void> => {
      folder.mails.push(found);
      const cursor = { highestSeenUid: folder.mails.length, reconcileNextLow: 1 };
      await sql`UPDATE mail.folders SET envelope_cursor = envelope_cursor || ${cursor}::jsonb WHERE id = ${folder.id}::uuid`;
      await settle(folder);
    },
  };
  /** Mail stops right after the commit of this step, before it looks at the events that wait. */
  const stoppedAfter = async <T>(step: () => Promise<T>): Promise<T> => {
    const stopped = spyOn(receivedEvent, "startWaitingReceivedEvents").mockResolvedValue(undefined);
    return step().finally(() => stopped.mockRestore());
  };
  const giveUp = async (fixture: Fixture, id: string): Promise<void> => {
    for (let attempt = 0; attempt < 5; attempt += 1)
      await recordMissingMessageSources([id], { remoteResourceId: fixture.resourceId, generation: 1 });
  };
  /** What the hydration job does with a message that appeared without its text. */
  const loadLater = (fixture: Fixture, id: string, source: Buffer) =>
    hydrateMessageFromSource({
      messageId: id,
      source: Readable.from([source]),
      transportFence: { remoteResourceId: fixture.resourceId, generation: 1 },
    });
  /** What the hydration job of the previous release leaves behind. It knows no mark and starts no event. */
  const loadAsBefore = async (id: string, source: Buffer): Promise<void> => {
    const hash = createHash("sha256").update(source).digest("hex");
    await sql.begin(async (tx) => {
      const [known] = await tx<{ id: string }[]>`
        SELECT known.id FROM mail.message_contents known
        JOIN mail.conversation_messages known_link ON known_link.message_id = known.id
        JOIN mail.conversation_messages link ON link.conversation_id = known_link.conversation_id AND link.message_id = ${id}::uuid
        WHERE known.source_hash = ${hash} AND known.hydration_status = 'complete' AND known.id <> ${id}::uuid
        ORDER BY known.created_at, known.id LIMIT 1
      `;
      if (known) {
        await tx`UPDATE mail.message_placements SET message_id = ${known.id}::uuid WHERE message_id = ${id}::uuid`;
        await tx`UPDATE mail.remote_message_refs SET message_id = ${known.id}::uuid WHERE message_id = ${id}::uuid`;
        await tx`DELETE FROM mail.message_contents WHERE id = ${id}::uuid`;
        return;
      }
      await tx`
        UPDATE mail.message_contents
        SET hydration_status = 'complete', hydration_attempt = 1, hydrated_at = now(), plain_text = 'Text', source_hash = ${hash}
        WHERE id = ${id}::uuid AND hydration_status = 'envelope'
      `;
    });
  };
  /** The stored rows of a move: the copies are gone, and the message lies in this folder. */
  let movedUid = 0;
  const move = async (messageId: string, to: Folder): Promise<void> => {
    await sql.begin(async (tx) => {
      await tx`UPDATE mail.remote_message_refs SET stale_at = now() WHERE message_id = ${messageId}::uuid AND stale_at IS NULL`;
      await tx`UPDATE mail.message_placements SET deleted_at = now() WHERE message_id = ${messageId}::uuid AND deleted_at IS NULL`;
      movedUid += 1;
      const [ref] = await tx<{ id: string }[]>`
        INSERT INTO mail.remote_message_refs (folder_id, message_id, uid_validity, uid)
        VALUES (${to.id}::uuid, ${messageId}::uuid, 9, ${movedUid}) RETURNING id
      `;
      await tx`
        INSERT INTO mail.message_placements (remote_message_ref_id, folder_id, message_id)
        VALUES (${ref!.id}::uuid, ${to.id}::uuid, ${messageId}::uuid)
      `;
    });
  };
  /** Runs the step while another transaction holds the row of the folder. */
  const whileFolderIsHeld = async (folder: Folder, step: () => Promise<unknown>): Promise<void> => {
    const held = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const holding = sql.begin(async (tx) => {
      await tx`SELECT id FROM mail.folders WHERE id = ${folder.id}::uuid FOR UPDATE`;
      held.resolve();
      await release.promise;
    });
    await Promise.race([held.promise, holding]);
    // The step runs beside the transaction, not in it.
    const running = step();
    await Promise.race([Bun.sleep(30), running.catch(() => undefined)]);
    release.resolve();
    await holding;
    await running;
  };

  beforeAll(async () => {
    const uid = `mail-arrival-${suffix}`;
    const [user] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name, admin) VALUES (${uid}, 'local', 'user', ${uid}, false) RETURNING id
    `;
    userId = user!.id;
    context = {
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
        const { mails, gone } = folderOf(config.username, path);
        return { uidValidity: "10", uidNext: mails.length + 1, highestModseq: "1", messages: mails.length - gone.size };
      }),
      spyOn(imapSmtpConnector, "countDraftMessages").mockResolvedValue(0),
      spyOn(imapSmtpConnector, "fetchUidWindow").mockImplementation(async (config, path, _uidValidity, low, high) => {
        const { mails, gone } = folderOf(config.username, path);
        return mails
          .map((_mail, index) => index + 1)
          .filter((uid) => uid >= low && uid <= high && !gone.has(uid))
          .map((uid) => ({ uid, modseq: null, flags: [], labels: [] }));
      }),
      spyOn(imapSmtpConnector, "fetchEnvelopeBatch").mockImplementation(async (config, request) => ({
        messages: folderOf(config.username, request.folderPath)
          .mails.map(
            ({ envelope }, index): ConnectorEnvelope => ({
              ...envelope,
              remoteRef: {
                kind: "imap",
                folderStableKey: request.folderStableKey,
                uidValidity: "10",
                uid: String(index + 1),
                modseq: null,
              },
            }),
          )
          .filter(({ remoteRef }) => Number(remoteRef.uid) >= (request.lowUid ?? 1) && Number(remoteRef.uid) <= request.highUid)
          .filter(({ remoteRef }) => !folderOf(config.username, request.folderPath).gone.has(Number(remoteRef.uid)))
          .filter(({ remoteRef }) => request.uids?.includes(Number(remoteRef.uid)) ?? true)
          .toReversed(),
        nextHighUid: null,
      })),
      spyOn(imapSmtpConnector, "fetchSmallSources").mockImplementation(async (config, path, request, deliver, signal) => {
        const { mails } = folderOf(config.username, path);
        const sources = new Map(request.messages.map(({ uid }) => [uid, mails[uid - 1]!.source]));
        requested.push(...sources.keys());
        if (answer) return answer(deliver, sources, signal);
        for (const [uid, source] of sources) deliver(uid, source);
      }),
      spyOn(imapSmtpConnector, "fetchMessageEnds").mockImplementation(async (config, path, request, signal) => {
        await beforeEnds?.(request, signal);
        const found = folderOf(config.username, path).mails[request.uid - 1];
        return found ? serveSource(found.source, found.padding).ends(request) : null;
      }),
      spyOn(imapSmtpConnector, "downloadSourceBatch").mockImplementation(async (config, path, requests, consume) => {
        for (const request of requests) {
          const { source } = folderOf(config.username, path).mails[request.uid - 1]!;
          if ((await consume({ ...request, expectedSize: source.length, stream: Readable.from([source]) })) === "stop") return;
        }
      }),
      spyOn(imapSmtpConnector, "fetchSourcePiece").mockImplementation(async (config, path, request) => {
        pieces.push({ uid: request.uid, start: request.start, maxBytes: request.maxBytes });
        await beforePiece?.(request);
        const source = folderOf(config.username, path).mails[request.uid - 1]?.source;
        return source ? { bytes: source.subarray(request.start, request.start + request.maxBytes), size: source.length } : null;
      }),
    );
  });

  afterEach(() => {
    answer = null;
    requested = [];
    beforeEnds = null;
    beforePiece = null;
    pieces = [];
  });

  afterAll(async () => {
    for (const spy of spies) spy.mockRestore();
    for (const { mailboxId } of fixtures) {
      const access = await sql<{ access_id: string }[]>`SELECT access_id FROM mail.mailbox_access WHERE mailbox_id = ${mailboxId}::uuid`;
      await sql`DELETE FROM mail.mailboxes WHERE id = ${mailboxId}::uuid`;
      for (const { access_id } of access) await sql`DELETE FROM auth.access WHERE id = ${access_id}::uuid`;
    }
    if (userId) await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
  });

  test("twenty new messages appear with their text, status and one event each, in one commit", async () => {
    const fixture = await createFixture("together");
    const mails = Array.from({ length: 20 }, (_, index) => mail(`together-${String(index).padStart(2, "0")}`));
    // Another connection sees either nothing or everything.
    const seen = new Set<string>();
    let watching = true;
    const watch = (async () => {
      while (watching) {
        const events = await received(fixture);
        const rows = await stored(fixture);
        seen.add(`${rows.length}/${rows.filter((row) => row.hydration_status === "complete").length}`);
        if (rows.length === 0 && events.length > 0) seen.add("event before its message");
      }
    })();
    expect(await arrive(fixture.folders.INBOX, ...mails)).toMatchObject({ imported: 20, withoutText: 0, hasMore: false });
    watching = false;
    await watch;
    expect([...seen].filter((state) => state !== "0/0" && state !== "20/20")).toEqual([]);
    const rows = await stored(fixture);
    expect(rows.map((row) => row.plain_text?.trim())).toEqual(
      mails.map((_, index) => `Text of together-${String(index).padStart(2, "0")}`),
    );
    expect(rows.every((row) => row.work_status === "needs_action" && row.placements === 1 && row.hydration_attempt === 1)).toBe(true);
    expect((await received(fixture)).toSorted()).toEqual(rows.map((row) => row.short_id).toSorted());
    expect(await hydrationRequested(fixture)).toBe(false);
    // Nothing is fetched or published again.
    await syncFolderBatch(fixture.folders.INBOX.id, noHeartbeat);
    expect(requested).toHaveLength(20);
    expect(await received(fixture)).toHaveLength(20);
  });

  test("more than twenty at once show senders and subjects first", async () => {
    const fixture = await createFixture("many");
    const mails = Array.from({ length: 21 }, (_, index) => mail(`many-${index}`));
    expect(await arrive(fixture.folders.INBOX, ...mails)).toMatchObject({ imported: 21, withoutText: 21 });
    expect(requested).toEqual([]);
    expect((await stored(fixture)).every((row) => row.hydration_status === "envelope" && row.placements === 1)).toBe(true);
    // Their events wait for the texts.
    expect(await received(fixture)).toEqual([]);
    expect(await hydrationRequested(fixture)).toBe(true);
  });

  test("a message above 1 MB waits for its text alone, and Sent mail is left to the job", async () => {
    const fixture = await createFixture("large");
    expect(await arrive(fixture.folders.INBOX, mail("large", { size: 1024 * 1024 + 1 }), mail("small"))).toMatchObject({ withoutText: 1 });
    expect((await stored(fixture)).map((row) => row.hydration_status)).toEqual(["envelope", "complete"]);
    expect(await arrive(fixture.folders.Sent, mail("sent"))).toMatchObject({ withoutText: 1 });
    expect(requested).toEqual([2]);
  });

  test("a large message appears with its text, and its attachment follows under the same ID", async () => {
    const fixture = await createFixture("first-text");
    expect(await arrive(fixture.folders.INBOX, largeMail("first-text"))).toMatchObject({
      imported: 1,
      withoutText: 0,
      attachmentsFollow: 1,
    });
    const [first] = await stored(fixture);
    expect(first).toMatchObject({ hydration_status: "body", hydration_attempt: 0, work_status: "needs_action" });
    expect(first!.plain_text?.trim()).toBe("Text of first-text");
    expect(await received(fixture)).toEqual([first!.short_id]);
    expect(await hydrationRequested(fixture)).toBe(true);
    const [pending] = await attachmentsOf(first!.id);
    expect(pending).toMatchObject({ filename: "first-text.pdf", loaded: false, status: "pending" });
    const read = () => getMessage({ context, mailboxId: fixture.mailboxId, messageId: first!.id });
    expect(await read()).toMatchObject({
      ok: true,
      data: { hydrationStatus: "body", attachmentsState: "loading", attachments: [{ id: pending!.id }] },
    });

    // Cleanup leaves what the message waits with.
    await sql`UPDATE mail.message_part_blobs SET created_at = created_at - interval '10 days' WHERE complete`;
    await messageBlobs.deleteAbandonedBlobUploads();
    await messageBlobs.deleteOrphanedBlobs();
    expect(await attachmentsOf(first!.id)).toHaveLength(1);

    // Someone finishes the conversation while the attachment loads: it stays finished.
    await sql`UPDATE mail.conversations SET work_status = 'done' WHERE id = (SELECT conversation_id FROM mail.conversation_messages WHERE message_id = ${first!.id}::uuid)`;
    expect(await runJob(fixture)).toMatchObject({ hydrated: true });
    expect(await stored(fixture)).toMatchObject([
      { id: first!.id, hydration_status: "complete", hydration_attempt: 1, work_status: "done" },
    ]);
    expect(await attachmentsOf(first!.id)).toMatchObject([
      { id: pending!.id, short_id: pending!.short_id, loaded: true, status: "complete" },
    ]);
    expect(await read()).toMatchObject({ ok: true, data: { hydrationStatus: "complete", attachmentsState: "complete" } });
    expect(await received(fixture)).toHaveLength(1);
  });

  test("a large message without any text stays the same once its attachment is there", async () => {
    const fixture = await createFixture("no-text");
    expect(await arrive(fixture.folders.INBOX, largeMail("no-text", { text: "" }))).toMatchObject({ withoutText: 0, attachmentsFollow: 1 });
    expect(await stored(fixture)).toMatchObject([{ hydration_status: "body", plain_text: "" }]);
    expect(await runJob(fixture)).toMatchObject({ hydrated: true });
    expect(await stored(fixture)).toMatchObject([{ hydration_status: "complete", plain_text: "" }]);
  });

  test("nothing goes out without an attachment that still loads", async () => {
    const fixture = await createFixture("held");
    await arrive(fixture.folders.INBOX, largeMail("held"));
    const [message] = await stored(fixture);
    const [attachment] = await attachmentsOf(message!.id);
    const parent = { context, mailboxId: fixture.mailboxId, messageId: message!.id };
    const loading = { ok: false, error: { code: "ATTACHMENTS_LOADING", status: 409 } };
    const [mailbox] = await sql<{ short_id: string }[]>`SELECT short_id FROM mail.mailboxes WHERE id = ${fixture.mailboxId}::uuid`;
    expect(mailbox).toBeTruthy();
    const identity = crypto.randomUUID();
    await sql`
      INSERT INTO mail.sender_identities (id, short_id, mailbox_id, label, from_address, status, is_default)
      VALUES (${identity}::uuid, ${newShortId()}, ${fixture.mailboxId}::uuid, 'Sender', ${fixture.account}, 'verified', true)
    `;
    const [conversation] = await sql<
      { conversation_id: string }[]
    >`SELECT conversation_id FROM mail.conversation_messages WHERE message_id = ${message!.id}::uuid`;
    const forward = (includeSourceAttachments: boolean) =>
      prepareDraftSeed({
        context,
        mailboxId: fixture.mailboxId,
        origin: {
          kind: "compose",
          input: {
            senderIdentityId: identity,
            to: [],
            cc: [],
            bcc: [],
            subject: "Fwd: held",
            body: "",
            conversationId: conversation!.conversation_id,
            intent: "forward",
            sourceMessageId: message!.id,
            includeSourceAttachments,
            quoteSource: null,
          },
        },
      });
    const derive = (includeAttachments: boolean) =>
      prepareDraftSeed({
        context,
        mailboxId: fixture.mailboxId,
        origin: { kind: "derive", messageId: message!.id, input: { kind: "edit_as_new", senderIdentityId: identity, includeAttachments } },
      });
    expect(await openAttachment({ ...parent, attachmentId: attachment!.id })).toMatchObject(loading);
    expect(await openMessageSource(parent)).toMatchObject(loading);
    expect(await forward(true)).toMatchObject(loading);
    expect(await derive(true)).toMatchObject(loading);
    expect(
      await createPublicAttachmentLink({
        context,
        mailboxId: fixture.mailboxId,
        sourceKind: "message",
        sourceId: message!.id,
        attachmentId: attachment!.id,
        input: { expiresAt: new Date(DATE.getTime() + 86_400_000 * 3650).toISOString() },
      }),
    ).toMatchObject(loading);
    expect(await forward(false)).toMatchObject({ ok: true, data: { attachments: [] } });

    await runJob(fixture);
    expect(await forward(true)).toMatchObject({ ok: true, data: { attachments: [{ filename: "held.pdf" }] } });
    expect(await openAttachment({ ...parent, attachmentId: attachment!.id })).toMatchObject({ ok: true });
  });

  test("an agent reads the text at once and learns that the attachment still loads", async () => {
    const fixture = await createFixture("agent");
    await arrive(fixture.folders.INBOX, largeMail("agent"));
    const [message] = await stored(fixture);
    const [attachment] = await attachmentsOf(message!.id);
    const agent = withAuthority({
      actor: { kind: "user", user: { id: userId } },
      accessSubject: { type: "user", userId },
      user: { id: userId },
      locale: "en",
      requestId: "arrival-agent",
      origin: "assistant",
      signal: new AbortController().signal,
      target: { type: "mail.message", id: message!.short_id },
    } as CapabilityExecutionContext);
    const queries = mailCapabilities.queries;
    const file = { id: attachment!.short_id };
    const loading = { ok: false, error: { code: "ATTACHMENTS_LOADING", status: 409 } };

    expect(await queries["message.read"].run({ id: message!.short_id, waitForText: true }, agent)).toMatchObject({
      ok: true,
      data: {
        data: {
          hydrationStatus: "body",
          attachmentsState: "loading",
          text: expect.stringContaining("Text of agent"),
          attachments: [{ id: attachment!.short_id, filename: "agent.pdf" }],
        },
      },
    });
    expect(await queries["attachment.read"].run(file, agent)).toMatchObject({
      ok: true,
      data: { data: { state: "loading", extraction: { status: "pending", errorCode: null } } },
    });
    expect(await queries["attachment.content.read"].run(file, agent)).toMatchObject(loading);
    expect(await queries["attachment.text.read"].run({ ...file, offset: 0, length: 1_000 }, agent)).toMatchObject(loading);

    // A file that waits for a person, and one that Mail never loads, are not "pending".
    for (const [state, error, code] of [
      ["failed", "MAIL_SYNC_FAILED", "ATTACHMENTS_LOAD_FAILED"],
      ["too_large", "MESSAGE_TOO_LARGE", "ATTACHMENTS_TOO_LARGE"],
    ] as const) {
      await sql`UPDATE mail.message_contents SET hydration_status = 'failed', hydration_attempt = 5, hydration_error_code = ${error}
        WHERE id = ${message!.id}::uuid`;
      expect(await queries["attachment.read"].run(file, agent)).toMatchObject({
        ok: true,
        data: { data: { state, extraction: { status: "failed", available: false, errorCode: code } } },
      });
      expect(await queries["attachment.content.read"].run(file, agent)).toMatchObject({ ok: false, error: { code } });
      const advice = {
        failed: { en: "Load the attachments again", de: "Lade die Anhänge in Mail erneut" },
        too_large: { en: "never loads them", de: "lädt sie nie" },
      }[state];
      for (const locale of ["en", "de"] as const) {
        const waited = await queries["message.read"].run({ id: message!.short_id, waitForHydration: true }, { ...agent, locale });
        expect(waited).toMatchObject({ ok: false, error: { code: "MAIL_MESSAGE_HYDRATION_FAILED" } });
        const text = waited.ok ? "" : waited.error.message;
        expect(text).toContain(advice[locale]);
        expect(text).toContain(
          locale === "en" ? "Its text can be read without waitForHydration" : "Ihr Text lässt sich ohne waitForHydration lesen",
        );
      }
    }
    await sql`UPDATE mail.message_contents SET hydration_status = 'body', hydration_attempt = 0, hydration_error_code = NULL
      WHERE id = ${message!.id}::uuid`;

    await runJob(fixture);
    expect(await queries["attachment.read"].run(file, agent)).toMatchObject({ ok: true, data: { data: { state: "complete" } } });
    expect(await queries["message.read"].run({ id: message!.short_id, waitForHydration: true }, agent)).toMatchObject({
      ok: true,
      data: { data: { hydrationStatus: "complete", attachmentsState: "complete", attachments: [{ id: attachment!.short_id }] } },
    });
    expect(await queries["attachment.text.read"].run({ ...file, offset: 0, length: 1_000 }, agent)).not.toMatchObject(loading);
  });

  test("a large message without its structure is loaded as a whole", async () => {
    const fixture = await createFixture("unstructured");
    const large = largeMail("unstructured", { structure: {} });
    expect(await arrive(fixture.folders.INBOX, large)).toMatchObject({ withoutText: 1, attachmentsFollow: 0 });
    const [message] = await stored(fixture);
    expect(message).toMatchObject({ hydration_status: "envelope", plain_text: null });
    // Its attachments are unknown, which a reader must not take for "none".
    expect(await getMessage({ context, mailboxId: fixture.mailboxId, messageId: message!.id })).toMatchObject({
      ok: true,
      data: { hydrationStatus: "envelope", attachmentsState: "loading", attachments: [] },
    });
    await runJob(fixture);
    expect((await stored(fixture))[0]).toMatchObject({ hydration_status: "complete" });
    expect((await stored(fixture))[0]!.plain_text?.trim()).toBe("Text of unstructured");
    expect(await attachmentsOf(message!.id)).toMatchObject([{ filename: "unstructured.pdf", loaded: true }]);
    const original = await openMessageSource({ context, mailboxId: fixture.mailboxId, messageId: message!.id });
    expect(original).toMatchObject({ ok: true, data: { total: large.source.length } });
  });

  test("a message above the limit shows its text and is never downloaded", async () => {
    const fixture = await createFixture("too-large");
    const size = MAX_IMAP_LITERAL_BYTES + 1;
    expect(await arrive(fixture.folders.INBOX, largeMail("too-large", { size }))).toMatchObject({ withoutText: 0, attachmentsFollow: 0 });
    const [message] = await stored(fixture);
    expect(message).toMatchObject({ hydration_status: "failed", hydration_attempt: 5, work_status: "needs_action" });
    expect(message!.plain_text?.trim()).toBe("Text of too-large");
    const parent = { context, mailboxId: fixture.mailboxId, messageId: message!.id };
    expect(await getMessage(parent)).toMatchObject({ ok: true, data: { hydrationStatus: "body", attachmentsState: "too_large" } });
    const [attachment] = await attachmentsOf(message!.id);
    expect(await openAttachment({ ...parent, attachmentId: attachment!.id })).toMatchObject({
      ok: false,
      error: { code: "ATTACHMENTS_TOO_LARGE" },
    });
    expect(await hydrationRequested(fixture)).toBe(false);
    expect(await requestMessageBody({ ...parent, retry: true })).toMatchObject({ ok: true, data: { state: "unavailable" } });
    await runJob(fixture);
    expect(pieces).toEqual([]);

    // One that appeared without its text gets it from the job, and nothing more.
    const older = await createFixture("too-large-later");
    const parts = spyOn(imapSmtpConnector, "fetchMessageEnds").mockResolvedValueOnce(null);
    await arrive(older.folders.INBOX, largeMail("too-large-later", { size }));
    expect(parts).toHaveBeenCalled();
    expect(await stored(older)).toMatchObject([{ hydration_status: "envelope", plain_text: null }]);
    await runJob(older);
    expect(await stored(older)).toMatchObject([{ hydration_status: "failed", hydration_attempt: 5 }]);
    expect((await stored(older))[0]!.plain_text?.trim()).toBe("Text of too-large-later");
    expect(pieces).toEqual([]);
  });

  test("the texts of several large messages come before the first attachment", async () => {
    const fixture = await createFixture("several");
    const mails = [largeMail("several-1"), largeMail("several-2"), largeMail("several-3")];
    const parts = spyOn(imapSmtpConnector, "fetchMessageEnds")
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null);
    expect(await arrive(fixture.folders.INBOX, ...mails)).toMatchObject({ withoutText: 3 });
    expect(parts).toHaveBeenCalled();
    let texts: (string | null)[] | undefined;
    beforePiece = async () => {
      texts ??= (await stored(fixture)).map((row) => row.plain_text?.trim() ?? null);
    };
    await runJob(fixture);
    expect(texts).toEqual(["Text of several-1", "Text of several-2", "Text of several-3"]);
    expect((await stored(fixture)).filter((row) => row.hydration_status === "complete")).toHaveLength(1);
    expect(new Set(pieces.map((piece) => piece.uid)).size).toBe(1);
  });

  const providerErrors = {
    "closes the connection": () => Object.assign(new Error("Connection not available"), { code: "NoConnection" }),
    "does not answer": () => Object.assign(new Error("Socket timeout"), { code: "ETIMEOUT" }),
    "refuses the command": () => Object.assign(new Error("Command failed"), { responseStatus: "NO" }),
  };
  for (const [failure, error] of Object.entries(providerErrors)) {
    test(`a server that ${failure} for the text parts alone holds back no message`, async () => {
      const label = `parts-${Object.keys(providerErrors).indexOf(failure)}`;
      const fixture = await createFixture(label);
      let asked = 0;
      beforeEnds = async () => {
        asked += 1;
        throw error();
      };
      answer = async () => undefined;
      const mails = [largeMail(`${label}-large-1`), largeMail(`${label}-large-2`), mail(`${label}-small-1`), mail(`${label}-small-2`)];
      // The folder sync reads first texts too, and all four appear.
      expect(await arrive(fixture.folders.INBOX, ...mails)).toMatchObject({ imported: 4, withoutText: 4 });
      expect(asked).toBeGreaterThan(0);
      for (let jobs = 0; jobs < 3; jobs += 1) await runJob(fixture);
      const messages = await stored(fixture);
      expect(messages.map((message) => message.hydration_status)).toEqual(["complete", "complete", "complete", "complete"]);
      expect(messages.map((message) => message.hydration_attempt)).toEqual([1, 1, 1, 1]);
      expect(messages[0]!.plain_text?.trim()).toBe(`Text of ${label}-large-1`);
    });
  }

  test("a server that never answers for the text loses its turn after 15 seconds", async () => {
    const fixture = await createFixture("silent");
    spyOn(imapSmtpConnector, "fetchMessageEnds").mockResolvedValueOnce(null);
    await arrive(fixture.folders.INBOX, largeMail("silent"));
    let gaveUp = false;
    beforeEnds = async (_request, signal) => {
      await new Promise((resolve) => signal!.addEventListener("abort", resolve, { once: true }));
      gaveUp = true;
      signal!.throwIfAborted();
    };
    // Those 15 seconds pass at once here. Another limit would keep this test waiting.
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const clock = spyOn(AbortSignal, "timeout").mockImplementation((ms) => timeout(ms === 15_000 ? 10 : ms));
    try {
      expect(await runJob(fixture)).toMatchObject({ hydrated: true });
    } finally {
      clock.mockRestore();
    }
    expect(gaveUp).toBe(true);
    expect(await stored(fixture)).toMatchObject([{ hydration_status: "complete", hydration_attempt: 1 }]);
  });

  test("an attachment ID never moves to another file", async () => {
    const fixture = await createFixture("moved-id");
    // What the whole message has in place of the file that was listed first.
    const changes = {
      name: sql`filename = 'other.pdf'`,
      type: sql`content_type = 'image/png'`,
      size: sql`size_bytes = size_bytes / 2`,
      "content ID": sql`content_id = '<other@example.test>'`,
    };
    for (const [index, [name, change]] of Object.entries(changes).entries()) {
      await arrive(fixture.folders.INBOX, largeMail(`moved-${index}`, { files: ["a.pdf", "b.pdf"] }));
      const message = (await stored(fixture)).find((row) => row.message_id?.includes(`moved-${index}`))!;
      expect(message.hydration_status).toBe("body");
      const before = await attachmentsOf(message.id);
      expect(before).toHaveLength(2);
      await sql`UPDATE mail.attachments SET ${change} WHERE id = ${before[0]!.id}::uuid`;
      await runJob(fixture);
      const after = await attachmentsOf(message.id);
      expect(after.map((attachment) => attachment.filename)).toEqual(["a.pdf", "b.pdf"]);
      // One that differs makes the place of every other one uncertain.
      const ids = new Set(before.flatMap((attachment) => [attachment.id, attachment.short_id]));
      for (const attachment of after) expect([name, ids.has(attachment.id), ids.has(attachment.short_id)]).toEqual([name, false, false]);
      const parent = { context, mailboxId: fixture.mailboxId, messageId: message.id };
      for (const { id } of before)
        expect(await openAttachment({ ...parent, attachmentId: id })).toMatchObject({ ok: false, error: { status: 404 } });
    }
  });

  test("a connection that breaks once for the text parts leaves the text ahead of the attachment", async () => {
    const fixture = await createFixture("parts-once");
    let failures = 1;
    beforeEnds = async () => {
      if (failures === 0) return;
      failures -= 1;
      throw providerErrors["closes the connection"]();
    };
    expect(await arrive(fixture.folders.INBOX, largeMail("parts-once"))).toMatchObject({ withoutText: 1 });
    let early: string | null | undefined;
    beforePiece = async () => {
      early ??= (await stored(fixture))[0]!.plain_text;
    };
    await runJob(fixture);
    expect(early?.trim()).toBe("Text of parts-once");
    expect(await stored(fixture)).toMatchObject([{ hydration_status: "complete" }]);
  });

  test("a message above the limit counts each failed attempt to fetch its text, and gets it when one works", async () => {
    const size = MAX_IMAP_LITERAL_BYTES + 1;
    const broken = await createFixture("limit-broken");
    const once = await createFixture("limit-once");
    beforeEnds = async () => {
      throw providerErrors["closes the connection"]();
    };
    for (const fixture of [broken, once]) {
      await arrive(fixture.folders.INBOX, largeMail(fixture.account.split("@")[0]!, { size }), mail(`${fixture.account}-small`));
      await runJob(fixture);
      const [large] = (await stored(fixture)).filter((message) => message.message_id?.startsWith("<limit"));
      expect(large).toMatchObject({ hydration_attempt: 1, plain_text: null });
    }
    for (let attempt = 2; attempt <= 5; attempt += 1) await runJob(broken);
    const messages = await stored(broken);
    const given = messages.find((message) => message.hydration_status !== "complete")!;
    expect(given).toMatchObject({ hydration_status: "failed", hydration_attempt: 5 });
    expect(await getMessage({ context, mailboxId: broken.mailboxId, messageId: given.id })).toMatchObject({
      ok: true,
      data: { attachmentsState: "too_large" },
    });
    // A job that this step ended twice fetches no text and still counts.
    await runJob(once, 3);
    expect((await stored(once)).map((message) => message.hydration_attempt).toSorted()).toEqual([1, 2]);
    beforeEnds = null;
    await runJob(once);
    expect((await stored(once)).map((message) => message.plain_text?.trim()).toSorted()).toEqual(
      [`Text of ${once.account}-small`, `Text of ${once.account.split("@")[0]}`].toSorted(),
    );
    expect(pieces).toEqual([]);
  });

  test("a text that ends the job or its turn does not hold back the message", async () => {
    // Its process stopped twice: the third delivery goes straight to the whole message.
    const stopped = await createFixture("parts-stopped");
    beforeEnds = async () => {
      throw Object.assign(new Error("Mail sync lease was lost"), { code: "SYNC_LEASE_LOST" });
    };
    const { INBOX } = stopped.folders;
    INBOX.mails.push(largeMail("parts-stopped"));
    const asked = spyOn(imapSmtpConnector, "fetchMessageEnds");
    asked.mockClear();
    const ctx = { input: { folderId: INBOX.id }, heartbeat: async () => undefined, resubmit: () => undefined };
    expect(await runSyncFolderJob({ ...ctx, attempt: 3 })).toMatchObject({ imported: 1, withoutText: 1 });
    expect(asked).not.toHaveBeenCalled();
    // A turn that is lost during this step counts, as one that is lost during a download does.
    await expect(runJob(stopped)).rejects.toMatchObject({ code: "SYNC_LEASE_LOST" });
    expect(await stored(stopped)).toMatchObject([{ hydration_attempt: 1, plain_text: null }]);
    asked.mockClear();
    await runJob(stopped, 3);
    expect(asked).not.toHaveBeenCalled();
    expect(await stored(stopped)).toMatchObject([{ hydration_status: "complete" }]);
  });

  test("a piece that fails is loaded again, not the whole message", async () => {
    const fixture = await createFixture("piece");
    const large = largeMail("piece", { fileBytes: 3_000_000 });
    await arrive(fixture.folders.INBOX, large);
    let failures = 1;
    beforePiece = async ({ start }) => {
      if (start === 0 || failures === 0) return;
      failures -= 1;
      throw Object.assign(new Error("Connection not available"), { code: "NoConnection" });
    };
    expect(await runJob(fixture)).toMatchObject({ hydrated: true });
    expect(failures).toBe(0);
    expect(pieces.filter((piece) => piece.start === 0)).toHaveLength(1);
    const [message] = await stored(fixture);
    expect(message).toMatchObject({ hydration_status: "complete", hydration_attempt: 1 });
    const [source] = await sql<{ source_hash: string }[]>`SELECT source_hash FROM mail.message_contents WHERE id = ${message!.id}::uuid`;
    expect(source!.source_hash).toBe(createHash("sha256").update(large.source).digest("hex"));
  });

  test("attachments that failed say so, keep the text, and can be loaded again", async () => {
    const fixture = await createFixture("failed");
    await arrive(fixture.folders.INBOX, largeMail("failed"));
    const [message] = await stored(fixture);
    const parent = { context, mailboxId: fixture.mailboxId, messageId: message!.id };
    await sql`UPDATE mail.message_contents SET hydration_attempt = 4 WHERE id = ${message!.id}::uuid`;
    await recordMissingMessageSources([message!.id], { remoteResourceId: fixture.resourceId, generation: 1 });
    expect((await stored(fixture))[0]).toMatchObject({ hydration_status: "failed", hydration_attempt: 5, work_status: "needs_action" });
    expect(await getMessage(parent)).toMatchObject({ ok: true, data: { hydrationStatus: "body", attachmentsState: "failed" } });
    const [attachment] = await attachmentsOf(message!.id);
    expect(await openAttachment({ ...parent, attachmentId: attachment!.id })).toMatchObject({
      ok: false,
      error: { code: "ATTACHMENTS_LOAD_FAILED" },
    });
    expect(await requestMessageBody({ ...parent, retry: false })).toMatchObject({ ok: true, data: { state: "loaded" } });
    expect(await requestMessageBody({ ...parent, retry: true })).toMatchObject({ ok: true, data: { state: "requested" } });
    expect(await getMessage(parent)).toMatchObject({ ok: true, data: { hydrationStatus: "body", attachmentsState: "loading" } });
    await runJob(fixture);
    expect(await getMessage(parent)).toMatchObject({
      ok: true,
      data: { attachmentsState: "complete", attachments: [{ id: attachment!.id }] },
    });
  });

  test("a person's action gets the mailbox between two pieces, and the download goes on where it was", async () => {
    const fixture = await createFixture("turns");
    await arrive(fixture.folders.INBOX, largeMail("turns", { fileBytes: 3_000_000 }));
    const waiter = `command:${crypto.randomUUID()}`;
    const lineUp = () => acquireProviderLease({ resource: fixture.resourceId, waiter, priority: "command", ttlMs: 10_000 });
    const loading = Promise.withResolvers<void>();
    beforePiece = async ({ start }) => {
      if (start > 0) return;
      expect((await lineUp()).lock).toBeFalsy();
      loading.resolve();
    };
    const job = runJob(fixture);
    await loading.promise;
    let action = await lineUp();
    while (!action.lock) {
      await Bun.sleep(20);
      action = await lineUp();
    }
    const before = pieces.length;
    expect((await stored(fixture))[0]).toMatchObject({ hydration_status: "hydrating" });
    expect(await getMessage({ context, mailboxId: fixture.mailboxId, messageId: (await stored(fixture))[0]!.id })).toMatchObject({
      ok: true,
      data: { hydrationStatus: "body", attachmentsState: "loading" },
    });
    await Bun.sleep(300);
    // The download waits for its turn.
    expect(pieces).toHaveLength(before);
    await releaseProviderLease(action.lock);
    expect(await job).toMatchObject({ hydrated: true });
    expect(pieces.filter((piece) => piece.start === 0)).toHaveLength(1);
    expect((await stored(fixture))[0]).toMatchObject({ hydration_status: "complete", hydration_attempt: 1 });
    // The lease is free again.
    const after = await lineUp();
    expect(after.lock).toBeTruthy();
    if (after.lock) await releaseProviderLease(after.lock);
  });

  test("a large copy of a known message shows no second text", async () => {
    const fixture = await createFixture("copy");
    const large = largeMail("copy");
    await arrive(fixture.folders.INBOX, large);
    await runJob(fixture);
    await arrive(fixture.folders.Archive, large);
    expect((await stored(fixture)).filter((row) => row.plain_text !== null)).toHaveLength(1);
    await runJob(fixture);
    expect(await stored(fixture)).toMatchObject([{ hydration_status: "complete", placements: 2 }]);
  });

  const HTML_LIMIT = 256 * 1024;
  /** Runs the hydration job until every message has its text. */
  const loadAll = async (fixture: Fixture): Promise<Stored[]> => {
    for (let jobs = 0; jobs < 5 && (await stored(fixture)).some((row) => row.hydration_status !== "complete"); jobs += 1)
      await runJob(fixture);
    return stored(fixture);
  };

  test("a message with more than 256 KB of HTML appears first, takes no room from the others, and gets its text next", async () => {
    const fixture = await createFixture("html");
    // The newest message is counted first, so the eight that would fill the room arrive last.
    const others = [mail("html-0", { html: htmlOf("html-0", HTML_LIMIT) }), mail("html-1")];
    const above = Array.from({ length: 8 }, (_, index) =>
      mail(`html-${index + 2}`, { html: htmlOf(`html-${index + 2}`, HTML_LIMIT + 1), size: 1024 * 1024 }),
    );
    expect(await arrive(fixture.folders.INBOX, ...others, ...above)).toMatchObject({ imported: 10, withoutText: 8 });
    expect(requested.toSorted((left, right) => left - right)).toEqual([1, 2]);
    const rows = await stored(fixture);
    expect(rows.map((row) => [row.hydration_status, row.hydration_attempt, row.placements])).toEqual([
      ...others.map(() => ["complete", 1, 1]),
      ...above.map(() => ["envelope", 0, 1]),
    ]);
    const complete = rows.filter((row) => row.hydration_status === "complete");
    expect((await received(fixture)).toSorted()).toEqual(complete.map((row) => row.short_id).toSorted());
    expect(await hydrationRequested(fixture)).toBe(true);

    const loaded = await loadAll(fixture);
    expect(loaded.map((row) => [row.id, row.hydration_status, row.hydration_attempt, row.plain_text?.trim()])).toEqual(
      rows.map((row, index) => [row.id, "complete", 1, index === 1 ? "Text of html-1" : `HTML of html-${index}`]),
    );
    expect((await received(fixture)).toSorted()).toEqual(rows.map((row) => row.short_id).toSorted());
  });

  test("the same holds for a large message whose text comes before its attachment", async () => {
    const fixture = await createFixture("html-large");
    const asked: number[] = [];
    beforeEnds = async ({ uid }) => void asked.push(uid);
    const mails = [HTML_LIMIT + 1, HTML_LIMIT, undefined].map((bytes, index) =>
      largeMail(`html-large-${index}`, bytes === undefined ? {} : { html: htmlOf(`html-large-${index}`, bytes) }),
    );
    expect(await arrive(fixture.folders.INBOX, ...mails)).toMatchObject({ imported: 3, withoutText: 1, attachmentsFollow: 2 });
    expect(asked.toSorted()).toEqual([2, 3]);
    const rows = await stored(fixture);
    expect(rows.map((row) => [row.hydration_status, row.hydration_attempt, row.placements])).toEqual([
      ["envelope", 0, 1],
      ["body", 0, 1],
      ["body", 0, 1],
    ]);
    expect((await received(fixture)).toSorted()).toEqual([rows[1]!.short_id, rows[2]!.short_id].toSorted());

    const loaded = await loadAll(fixture);
    expect(loaded.map((row) => [row.id, row.hydration_attempt, row.plain_text?.trim().split(/\n+/u)])).toEqual([
      [rows[0]!.id, 1, ["Text of html-large-0", "HTML of html-large-0"]],
      [rows[1]!.id, 1, ["Text of html-large-1", "HTML of html-large-1"]],
      [rows[2]!.id, 1, ["Text of html-large-2"]],
    ]);
    expect((await received(fixture)).toSorted()).toEqual(rows.map((row) => row.short_id).toSorted());
  });

  test("several HTML parts count together, and a part without a size counts as the whole message", async () => {
    const fixture = await createFixture("html-parts");
    const html = (size?: number) => ({ type: "text/html", ...(size === undefined ? {} : { size }) });
    const parts = (...childNodes: Record<string, unknown>[]) => ({ type: "multipart/mixed", childNodes });
    const announced = (label: string, size: number, structure: Record<string, unknown>) => mail(label, { size, structure });
    expect(
      await arrive(
        fixture.folders.INBOX,
        announced("html-parts-1", HTML_LIMIT * 2, parts(html(HTML_LIMIT / 2), html(HTML_LIMIT / 2))),
        announced("html-parts-2", HTML_LIMIT * 2, parts(html(HTML_LIMIT / 2), html(HTML_LIMIT / 2 + 1))),
        announced("html-parts-3", HTML_LIMIT, parts({ type: "text/plain", size: 10 }, html())),
        announced("html-parts-4", HTML_LIMIT + 1, parts({ type: "text/plain", size: 10 }, html())),
        announced("html-parts-5", HTML_LIMIT * 2, parts({ type: "text/plain", size: HTML_LIMIT * 2 })),
      ),
    ).toMatchObject({ imported: 5, withoutText: 2 });
    expect(requested.toSorted()).toEqual([1, 3, 5]);
    expect((await loadAll(fixture)).map((row) => [row.hydration_attempt, row.plain_text?.trim()])).toEqual(
      [1, 2, 3, 4, 5].map((index) => [1, `Text of html-parts-${index}`]),
    );
  });

  /** Six small messages, of which four are read at once, and two large ones, which are read one after the other. */
  const readAtOnce = {
    small: (label: string) =>
      Array.from({ length: 6 }, (_, index) => mail(`${label}-${index}`, { html: htmlOf(`${label}-${index}`, 1_000) })),
    large: (label: string) =>
      Array.from({ length: 2 }, (_, index) => largeMail(`${label}-${index}`, { html: htmlOf(`${label}-${index}`, 1_000) })),
  };
  for (const [size, mails] of Object.entries(readAtOnce)) {
    test.each(["the parser converts", "the text is taken from", "Mail stores", "Mail cleans"] as const)(
      `no further step for the text of ${size} messages begins once the three seconds end while %s the first HTML`,
      async (moment) => {
        const label = `clock-${size}-${moment.split(" ").at(-1)}`;
        const fixture = await createFixture(label);
        let now = performance.now();
        const steps = { begun: 0, parsed: 0, derived: 0, kept: 0, cleaned: 0 };
        const timeEnds = (at: typeof moment): void => {
          if (at === moment) now += arrivalText.ARRIVAL_TEXT_WAIT_MS;
        };
        // Mail begins a large message with its command, and a small one by storing its source, whose size it does not name.
        beforeEnds = async () => {
          steps.begun += 1;
        };
        const { htmlToText: parse } = htmlToText;
        const { allowedEmailInlineStyles } = inlineStyles;
        const { deriveMessageText } = textProjection;
        const { storeReadableBlob } = messageBlobs;
        let arrived: Awaited<ReturnType<typeof arrive>>;
        const mocks = [
          spyOn(performance, "now").mockImplementation(() => now),
          spyOn(htmlToText, "htmlToText").mockImplementation((...input) => {
            steps.parsed += 1;
            timeEnds("the parser converts");
            return parse(...input);
          }),
          spyOn(textProjection, "deriveMessageText").mockImplementation((...input) => {
            steps.derived += 1;
            timeEnds("the text is taken from");
            return deriveMessageText(...input);
          }),
          spyOn(messageBlobs, "storeReadableBlob").mockImplementation(async (stream, expectedSize, signal) => {
            if (expectedSize === undefined) steps.begun += 1;
            const blob = await storeReadableBlob(stream, expectedSize, signal);
            // Only the HTML is that long. The parser puts a line break between it and the text before.
            if ((expectedSize ?? 0) >= 1_000) {
              steps.kept += 1;
              timeEnds("Mail stores");
            }
            return blob;
          }),
          // The cleaning asks for these styles first.
          spyOn(inlineStyles, "allowedEmailInlineStyles").mockImplementation((...input) => {
            steps.cleaned += 1;
            timeEnds("Mail cleans");
            return allowedEmailInlineStyles(...input);
          }),
        ];
        try {
          const all = mails(label);
          arrived = await arrive(fixture.folders.INBOX, ...all);
          expect(arrived.imported).toBe(all.length);
          // A step that began before the time was over may still bring its text.
          expect(arrived.withoutText).toBeGreaterThanOrEqual(moment === "Mail cleans" ? all.length - 1 : all.length);
        } finally {
          for (const mock of mocks) mock.mockRestore();
        }
        // Four small messages are read at once and may be further than the first. No step begins after it.
        expect(steps.begun).toBe(size === "small" ? 4 : 1);
        if (moment === "the parser converts") expect(steps).toMatchObject({ parsed: 1, derived: 0, kept: 0 });
        if (moment === "the text is taken from") expect(steps.derived).toBe(1);
        if (moment === "Mail stores") expect(steps.kept).toBeGreaterThan(0);
        expect(steps.cleaned).toBe(moment === "Mail cleans" ? 1 : 0);
        expect(await received(fixture)).toHaveLength(arrived.imported - arrived.withoutText);

        const loaded = await loadAll(fixture);
        expect(loaded.map((row) => [row.hydration_status, row.hydration_attempt, row.placements])).toEqual(
          loaded.map(() => ["complete", 1, 1]),
        );
        expect(loaded.map((row) => row.plain_text?.trim().split(/\n+/u).at(-1))).toEqual(
          loaded.map((_, index) => `HTML of ${label}-${index}`),
        );
        expect((await received(fixture)).toSorted()).toEqual(loaded.map((row) => row.short_id).toSorted());
      },
    );
  }

  test("the parts of one message are converted one by one, and none after the time is over", async () => {
    const source = buildMimeMessage(["From: sender@example.test", "To: owner@example.test"], {
      type: "multipart/mixed",
      parameters: { boundary: "parts" },
      children: [
        { type: "text/plain", content: "Before" },
        ...["one", "two", "three"].map((label): MimePart => ({ type: "text/html", content: htmlOf(label, 100) })),
      ],
    });
    const { htmlToText: parse } = htmlToText;
    let converted = 0;
    const parser = spyOn(htmlToText, "htmlToText").mockImplementation((...input) => {
      converted += 1;
      return parse(...input);
    });
    const read = (mayConvert?: () => boolean) =>
      readMessageText({ source: Readable.from([source.source]), mimeStructure: source.structure, mayConvert });
    try {
      await expect(read(() => converted < 2)).rejects.toMatchObject({ code: "TEXT_READ_STOPPED" });
      expect(converted).toBe(2);
      const [whole, asked] = [await read(), await read(() => true)];
      expect(whole.plainText.trim().split(/\n+/u)).toEqual(["Before", "HTML of one", "HTML of two", "HTML of three"]);
      expect([asked.plainText, asked.sanitizedHtml]).toEqual([whole.plainText, whole.sanitizedHtml]);
    } finally {
      parser.mockRestore();
    }
  });

  test("texts that do not come within three seconds leave their messages visible", async () => {
    const fixture = await createFixture("slow");
    const closed = Promise.withResolvers<void>();
    answer = async (deliver, sources, signal) => {
      deliver(1, sources.get(1)!);
      await new Promise((resolve) => signal!.addEventListener("abort", resolve, { once: true }));
      closed.resolve();
      throw Object.assign(new Error("Connection not available"), { code: "NoConnection" });
    };
    const started = performance.now();
    expect(await arrive(fixture.folders.INBOX, mail("slow-1"), mail("slow-2"))).toMatchObject({ imported: 2, withoutText: 1 });
    const elapsed = performance.now() - started;
    expect(elapsed).toBeGreaterThan(arrivalText.ARRIVAL_TEXT_WAIT_MS - 100);
    expect(elapsed).toBeLessThan(arrivalText.ARRIVAL_TEXT_WAIT_MS + 1_500);
    await closed.promise;
    expect(await stored(fixture)).toMatchObject([
      { hydration_status: "complete", placements: 1 },
      { hydration_status: "envelope", hydration_attempt: 0, placements: 1 },
    ]);
    expect(await received(fixture)).toHaveLength(1);
    expect(await hydrationRequested(fixture)).toBe(true);
  });

  test("a person's action that waits ends the wait for texts", async () => {
    const fixture = await createFixture("action");
    const waiter = `command:${crypto.randomUUID()}`;
    const lineUp = () => acquireProviderLease({ resource: fixture.resourceId, waiter, priority: "command", ttlMs: 10_000 });
    answer = async (deliver, sources, signal) => {
      deliver(1, sources.get(1)!);
      // Time to read the first text before the action comes.
      await Bun.sleep(300);
      expect((await lineUp()).lock).toBeFalsy();
      await new Promise((resolve) => signal!.addEventListener("abort", resolve, { once: true }));
      throw Object.assign(new Error("Connection not available"), { code: "NoConnection" });
    };
    const started = performance.now();
    expect(await arrive(fixture.folders.INBOX, mail("action-1"), mail("action-2"))).toMatchObject({ imported: 2, withoutText: 1 });
    expect(performance.now() - started).toBeLessThan(2_000);
    const action = await lineUp();
    expect(action.lock).toBeTruthy();
    // An action that already waits when the messages are found is not held up at all.
    requested = [];
    const next = `command:${crypto.randomUUID()}`;
    expect(
      (await acquireProviderLease({ resource: fixture.resourceId, waiter: next, priority: "command", ttlMs: 10_000 })).lock,
    ).toBeFalsy();
    const texts = await arrivalText.loadArrivalTexts({
      runtime: {} as never,
      remoteResourceId: fixture.resourceId,
      mailboxId: fixture.mailboxId,
      folderId: fixture.folders.INBOX.id,
      folderPath: "INBOX",
      uidValidity: "10",
      messages: [
        { ...mail("action-3").envelope, remoteRef: { kind: "imap", folderStableKey: "INBOX", uidValidity: "10", uid: "3", modseq: null } },
      ],
      knownSince: performance.now(),
      signal: new AbortController().signal,
    });
    expect(texts.size).toBe(0);
    expect(requested).toEqual([]);
    await releaseProviderLease(action.lock!);
  });

  test.each([
    ["gone from the server", async (deliver: SourceStep, sources: Map<number, Buffer>) => deliver(1, sources.get(1)!)],
    [
      "cut off with the connection",
      async (deliver: SourceStep, sources: Map<number, Buffer>) => {
        deliver(1, sources.get(1)!);
        throw Object.assign(new Error("Connection reset"), { code: "ECONNRESET" });
      },
    ],
  ])("a message %s appears without its text, and the other one is complete", async (_label, step) => {
    const fixture = await createFixture(`partial-${crypto.randomUUID().slice(0, 4)}`);
    answer = step;
    expect(await arrive(fixture.folders.INBOX, mail("partial-1"), mail("partial-2"))).toMatchObject({ imported: 2, withoutText: 1 });
    const rows = await stored(fixture);
    expect(rows.map((row) => [row.hydration_status, row.placements])).toEqual([
      ["complete", 1],
      ["envelope", 1],
    ]);
    expect(await received(fixture)).toEqual([rows[0]!.short_id]);
    expect(await hydrationRequested(fixture)).toBe(true);
  });

  test("a text the database refuses leaves its message visible and the others complete", async () => {
    const fixture = await createFixture("damaged");
    const real = arrivalText.loadArrivalTexts;
    const damaged = spyOn(arrivalText, "loadArrivalTexts").mockImplementation(async (params) => {
      const texts = new Map(await real(params));
      const text = texts.get("1");
      if (!text?.source) throw new Error("The small message arrives whole");
      texts.set("1", { ...text, source: { ...text.source, id: crypto.randomUUID() } });
      return texts;
    });
    try {
      expect(await arrive(fixture.folders.INBOX, mail("damaged-1"), mail("damaged-2"))).toMatchObject({ imported: 2, withoutText: 1 });
    } finally {
      damaged.mockRestore();
    }
    expect(await stored(fixture)).toMatchObject([
      { hydration_status: "envelope", hydration_attempt: 0, placements: 1 },
      { hydration_status: "complete", placements: 1 },
    ]);
    expect(await received(fixture)).toHaveLength(1);
  });

  test("a turn that breaks off before its commit leaves nothing, and the next one stores all once", async () => {
    const fixture = await createFixture("broken-off");
    const store = spyOn(arrivalText, "storeArrivalTexts").mockRejectedValueOnce(new Error("The process stopped"));
    try {
      await expect(arrive(fixture.folders.INBOX, mail("broken-off"))).rejects.toThrow("The process stopped");
    } finally {
      store.mockRestore();
    }
    expect(await stored(fixture)).toHaveLength(0);
    expect(await received(fixture)).toEqual([]);
    expect(await syncFolderBatch(fixture.folders.INBOX.id, noHeartbeat)).toMatchObject({ imported: 1, withoutText: 0 });
    expect(requested).toEqual([1, 1]);
    expect(await stored(fixture)).toMatchObject([{ hydration_status: "complete", placements: 1 }]);
    expect(await received(fixture)).toHaveLength(1);
  });

  test("a message moved by another program keeps its text and starts no second event", async () => {
    const fixture = await createFixture("moved");
    const moved = mail("moved");
    await arrive(fixture.folders.INBOX, moved);
    expect(await arrive(fixture.folders.Archive, moved)).toMatchObject({ imported: 1 });
    expect(requested).toEqual([1]);
    expect(await stored(fixture)).toMatchObject([{ hydration_status: "complete", placements: 2 }]);
    expect(await received(fixture)).toHaveLength(1);
  });

  type Place = "INBOX" | "Archive" | "Sent" | "All" | "Junk" | "Trash";
  const isNormal = (place: Place): boolean => place === "INBOX" || place === "Archive" || place === "Sent";
  const at = (message: Mail, minute: number): Mail => ({
    ...message,
    envelope: { ...message.envelope, internalDate: new Date(DATE.getTime() + minute * 60_000) },
  });
  /**
   * Only the text shows that two of these are the same. Mail without a subject gets a conversation
   * of its own, so its copies stay apart. Answers with one subject share theirs and are merged.
   */
  const identities = {
    apart: { messageId: null, subject: "" },
    merged: { messageId: null, subject: "Re: Copy" },
  } as const;

  test.each(["INBOX", "Archive", "All", "Junk", "Trash"] as const)(
    "a message in the Inbox and its copy in %s that arrive with their text start one event",
    async (place) => {
      for (const kind of ["apart", "merged"] as const) {
        for (const order of [["INBOX", place] as const, [place, "INBOX"] as const]) {
          const fixture = await createFixture(`pair-${crypto.randomUUID().slice(0, 6)}`);
          const same = mail("pair", identities[kind]);
          for (const [index, folder] of order.entries()) await arrive(fixture.folders[folder], at(same, index));
          const rows = await stored(fixture);
          expect(rows).toHaveLength(kind === "merged" ? 1 : 2);
          const events = await received(fixture);
          expect(events).toHaveLength(1);
          expect(rows.map((row) => row.short_id)).toContain(events[0]!);
        }
      }
    },
  );

  test("a copy of mail from before the update starts no event, also when the old one was moved to Trash since", async () => {
    for (const kind of ["apart", "merged"] as const) {
      const fixture = await createFixture(`earlier-${kind}`);
      const { INBOX, Trash } = fixture.folders;
      const old = mail("earlier", identities[kind]);
      await arrive(INBOX, old);
      const before = await received(fixture);
      const [row] = await stored(fixture);
      await sql`UPDATE mail.remote_message_refs SET received_event_started = NULL WHERE message_id = ${row!.id}::uuid`;
      await move(row!.id, Trash);
      await arrive(INBOX, at(old, 1));
      // The same with a text that comes late.
      answer = async () => undefined;
      await arrive(INBOX, at(old, 2));
      for (const { id } of await withoutText(fixture)) await loadLater(fixture, id, old.source);
      answer = null;
      expect(await received(fixture)).toEqual(before);
    }
  });

  test.each(["read for the first time", "that catches up"] as const)(
    "a message that waits for its text starts its event, also when its copy from a folder %s has its text first",
    async (found) => {
      for (const kind of ["apart", "merged"] as const) {
        for (const another of [false, true]) {
          const fixture = await createFixture(`import-${crypto.randomUUID().slice(0, 6)}`);
          const { INBOX, Archive, Sent } = fixture.folders;
          const same = mail("import", identities[kind]);
          answer = async () => undefined;
          await arrive(INBOX, same);
          const [waiting] = await stored(fixture);
          await imports[found](Archive, at(same, 1));
          const copy = (await stored(fixture)).find((row) => row.id !== waiting!.id);
          expect(copy).toMatchObject({ hydration_status: "envelope" });
          await loadLater(fixture, copy!.id, same.source);
          answer = null;
          // A third copy that is new mail takes nothing from the message that still waits.
          if (another) await arrive(Sent, at(same, 2));
          await loadLater(fixture, waiting!.id, same.source);
          await arrive(INBOX, at(same, 3));
          const events = await received(fixture);
          expect({ kind, another, events: events.length }).toEqual({ kind, another, events: 1 });
          expect((await stored(fixture)).map((row) => row.short_id)).toContain(events[0]!);
        }
      }
    },
  );

  /** Every event names a message that exists, and none names the same one twice. */
  const expectSound = async (fixture: Fixture, step = ""): Promise<string[]> => {
    const events = await received(fixture);
    const ids = new Set((await stored(fixture)).map((row) => row.short_id));
    expect({ step, gone: events.filter((id) => !ids.has(id)) }).toEqual({ step, gone: [] });
    expect({ step, events: new Set(events).size }).toEqual({ step, events: events.length });
    return events;
  };
  const withoutText = async (fixture: Fixture): Promise<Stored[]> =>
    (await stored(fixture)).filter((row) => row.hydration_status === "envelope");

  test("a copy from a server that takes five seconds for a text starts no second event", async () => {
    const fixture = await createFixture("five-seconds");
    const { INBOX } = fixture.folders;
    const same = mail("slow", identities.merged);
    await arrive(INBOX, same);
    const first = await received(fixture);
    answer = async (deliver, sources, signal) => {
      await Bun.sleep(5_000); // fixed wait: this server takes longer than Mail waits for a text
      if (!signal?.aborted) for (const [uid, source] of sources) deliver(uid, source);
    };
    await arrive(INBOX, at(same, 1), at(mail("slow-other"), 2));
    // Both are in the list, as before. Only agents wait.
    expect(await withoutText(fixture)).toHaveLength(2);
    expect(await received(fixture)).toEqual(first);
    await loadAll(fixture);
    const rows = await stored(fixture);
    expect(rows).toHaveLength(2);
    expect((await expectSound(fixture)).toSorted()).toEqual(rows.map((row) => row.short_id).toSorted());
  });

  test("twenty-five messages at once start one event each, and the copy among them none", async () => {
    const fixture = await createFixture("twentyfive");
    const { INBOX } = fixture.folders;
    const same = mail("twentyfive", identities.merged);
    await arrive(INBOX, same);
    const many = Array.from({ length: 24 }, (_, index) => at(mail(`twentyfive-${index}`), index));
    await arrive(INBOX, ...many.slice(0, 12), at(same, 30), ...many.slice(12));
    expect(await stored(fixture)).toHaveLength(26);
    expect(await received(fixture)).toHaveLength(1);
    await loadAll(fixture);
    expect(await stored(fixture)).toHaveLength(25);
    expect(await expectSound(fixture)).toHaveLength(25);
  });

  /** A large message that Mail knows as a copy only by its whole source. */
  const largeCopy = (label: string): Mail => {
    const large = largeMail(label);
    return { ...large, envelope: { ...large.envelope, messageId: null, subject: "Re: Large copy" } };
  };

  test("a large message starts its event with its text, and a copy of it starts none", async () => {
    const fixture = await createFixture("large-copy");
    const { INBOX } = fixture.folders;
    const large = largeCopy("large-copy");
    await arrive(INBOX, large);
    const events = await received(fixture);
    expect(events).toHaveLength(1);
    await loadAll(fixture);
    await arrive(INBOX, at(large, 1));
    expect(await stored(fixture)).toHaveLength(2);
    expect(await received(fixture)).toEqual(events);
    await loadAll(fixture);
    expect(await stored(fixture)).toMatchObject([{ short_id: events[0], hydration_status: "complete" }]);
    expect(await received(fixture)).toEqual(events);
  });

  test("an event goes on naming its message when the copy is complete first", async () => {
    const fixture = await createFixture("large-order");
    const { INBOX } = fixture.folders;
    const large = largeCopy("large-order");
    await arrive(INBOX, large);
    const [first] = await stored(fixture);
    await arrive(INBOX, at(large, 1));
    const second = (await stored(fixture)).find((row) => row.id !== first!.id)!;
    await loadLater(fixture, second.id, large.source);
    expect(await received(fixture)).toEqual([first!.short_id]);
    await loadLater(fixture, first!.id, large.source);
    expect(await stored(fixture)).toMatchObject([{ id: second.id, short_id: first!.short_id }]);
    expect(await received(fixture)).toEqual([first!.short_id]);
  });

  test("two large copies that arrive together start one event", async () => {
    const fixture = await createFixture("large-pair");
    const large = largeCopy("large-pair");
    await arrive(fixture.folders.INBOX, large, at(large, 1));
    expect(await received(fixture)).toEqual([]);
    await loadAll(fixture);
    expect(await stored(fixture)).toHaveLength(1);
    expect(await expectSound(fixture)).toHaveLength(1);
  });

  test.each(["Junk", "Trash"] as const)(
    "a message whose copy lay in %s first starts one event, also when a third copy arrives",
    async (place) => {
      for (const late of [false, true]) {
        const fixture = await createFixture(`third-${place.toLowerCase()}-${late}`);
        const { folders } = fixture;
        const same = mail("third", identities.merged);
        const counts: number[] = [];
        for (const [index, folder] of ([place, "INBOX", "Archive", "INBOX"] as const).entries()) {
          answer = late ? async () => undefined : null;
          await arrive(folders[folder], at(same, index));
          if (late) await loadAll(fixture);
          counts.push((await expectSound(fixture)).length);
        }
        expect(counts).toEqual([0, 1, 1, 1]);
        expect(await stored(fixture)).toHaveLength(1);
      }
    },
  );

  test.each([
    ["the same Message-ID", { messageId: "<reused@example.test>" }],
    ["no Message-ID and the same subject", { messageId: null, subject: "Same subject" }],
    ["no Message-ID and no subject", { messageId: null, subject: "" }],
  ])("a message with %s that appears without its text starts one event, whatever comes next", async (_label, options) => {
    for (const next of ["loaded", "loaded by the previous release", "given up"] as const) {
      for (const place of ["Trash", "Junk", "INBOX"] as const) {
        const fixture = await createFixture(`late-${crypto.randomUUID().slice(0, 6)}`);
        const { INBOX } = fixture.folders;
        const late = mail("late", { ...options, body: "Another text" });
        await arrive(INBOX, mail("first", options));
        answer = async () => undefined;
        await arrive(INBOX, late);
        answer = null;
        const [row] = await withoutText(fixture);
        expect(await received(fixture)).toHaveLength(1);
        if (place !== "INBOX") await move(row!.id, fixture.folders[place]);
        // Mail stops before it starts the event, and nothing but the database is left.
        await stoppedAfter(() =>
          whileFolderIsHeld(INBOX, async () => {
            if (next === "loaded") await loadLater(fixture, row!.id, late.source);
            else if (next === "loaded by the previous release") await loadAsBefore(row!.id, late.source);
            else await giveUp(fixture, row!.id);
          }),
        );
        // This release starts the event in the same commit as the text.
        expect((await received(fixture)).slice(1)).toEqual(next === "loaded" ? [row!.short_id] : []);
        for (let start = 0; start < 2; start += 1) {
          await Promise.all([receivedEvent.startWaitingReceivedEvents(), receivedEvent.startWaitingReceivedEvents(fixture.mailboxId)]);
          expect((await received(fixture)).slice(1)).toEqual([row!.short_id]);
        }
      }
    }
  });

  test("the event of a message starts as soon as Mail gives up on its text", async () => {
    const fixture = await createFixture("never");
    answer = async () => undefined;
    await arrive(fixture.folders.INBOX, mail("never"));
    const [row] = await stored(fixture);
    expect(await received(fixture)).toEqual([]);
    await giveUp(fixture, row!.id);
    expect(await received(fixture)).toEqual([row!.short_id]);
    // A person loads it again.
    await sql`UPDATE mail.message_contents SET hydration_status = 'envelope', hydration_attempt = 0 WHERE id = ${row!.id}::uuid`;
    await loadAll(fixture);
    expect(await received(fixture)).toEqual([row!.short_id]);
  });

  test("the event of a message starts when it is moved or deleted before its text arrives, and only once", async () => {
    for (const place of ["Archive", "Trash", null] as const) {
      const fixture = await createFixture(`left-${place}`);
      const { folders } = fixture;
      const left = mail("left");
      answer = async () => undefined;
      await arrive(folders.INBOX, left);
      const [row] = await stored(fixture);
      expect(await received(fixture)).toEqual([]);
      await leave(folders.INBOX, 1);
      expect(await received(fixture)).toEqual([row!.short_id]);
      if (place) {
        await arrive(folders[place], left);
        await loadAll(fixture);
      }
      await receivedEvent.startWaitingReceivedEvents();
      expect(await stored(fixture)).toHaveLength(1);
      expect(await received(fixture)).toEqual([row!.short_id]);
    }
  });

  test("no event waits longer than an hour, also when Mail cannot even try to load the text", async () => {
    const fixture = await createFixture("hour");
    answer = async () => undefined;
    await arrive(fixture.folders.INBOX, mail("hour"));
    await sql`UPDATE mail.mailboxes SET sync_enabled = false WHERE id = ${fixture.mailboxId}::uuid`;
    const [row] = await stored(fixture);
    const aged = (minutes: number) => sql`
      UPDATE mail.remote_message_refs SET first_seen_at = now() - make_interval(mins => ${minutes}) WHERE message_id = ${row!.id}::uuid
    `;
    await aged(50);
    await receivedEvent.startWaitingReceivedEvents();
    expect(await received(fixture)).toEqual([]);
    await aged(70);
    await receivedEvent.startWaitingReceivedEvents();
    expect(await received(fixture)).toEqual([row!.short_id]);
  });

  test("a message that waited in All Mail starts its event once its text shows that it is no copy", async () => {
    const fixture = await createFixture("waiting");
    const { All, Archive, INBOX } = fixture.folders;
    const message = mail("waiting");
    answer = async () => undefined;
    await arrive(All, message);
    await move((await stored(fixture))[0]!.id, Archive);
    await arrive(All, message);
    await arrive(INBOX, message);
    expect(await received(fixture)).toEqual([]);
    await loadAll(fixture);
    const rows = await stored(fixture);
    expect(rows).toHaveLength(1);
    expect(await received(fixture)).toEqual([rows[0]!.short_id]);
  });

  test("whatever happens to it, a received message starts one event, and one from Junk or Trash starts none", async () => {
    // A small generator with a fixed seed: every run plays the same sequences.
    let state = 12;
    const random = (): number => {
      state = (state + 0x6d2b79f5) | 0;
      let value = Math.imul(state ^ (state >>> 15), 1 | state);
      value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
      return ((value ^ (value >>> 14)) >>> 0) / 2 ** 32;
    };
    const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)]!;
    const places = ["INBOX", "INBOX", "Archive", "Sent", "All", "Junk", "Trash"] as const;
    type Arrival = "with text" | "without text" | keyof typeof imports;
    const importing = ["read for the first time", "that catches up"] as const;
    const ways: Arrival[] = ["with text", "with text", "without text", "without text", ...importing];
    for (let round = 0; round < 30; round += 1) {
      const fixture = await createFixture(`random-${round}`);
      const { folders } = fixture;
      const kind = pick(["recognized", "apart", "merged", "same Message-ID"] as const);
      const steps: string[] = [`${round}: ${kind}`];
      const arrivals: { place: Place; content: string; mail: string; uid: number; isNew: boolean }[] = [];
      const sources = new Map<string, Buffer>();
      /** Events of messages that had no text then. Nothing shows whether such a message is a copy. */
      const inDoubt = new Set<string>();
      let known = 0;
      const noteEvents = async (): Promise<string[]> => {
        const events = await expectSound(fixture, steps.join(", "));
        const unread = new Set((await stored(fixture)).filter((row) => row.hydration_status !== "complete").map((row) => row.short_id));
        for (const id of events.slice(known)) if (unread.has(id)) inDoubt.add(id);
        known = events.length;
        return events;
      };
      /** Every message that arrives is the same, except for "same Message-ID". */
      const next = (): { message: Mail; content: string } => {
        const label = `random-${round}`;
        if (kind === "recognized") return { message: at(mail(label), arrivals.length), content: "one" };
        if (kind !== "same Message-ID") return { message: at(mail(label, identities[kind]), arrivals.length), content: "one" };
        const body = `Text ${"x".repeat(arrivals.length + 1)}`;
        return { message: at(mail(label, { body }), arrivals.length), content: body };
      };
      const appear = async (place: Place, { message, content }: ReturnType<typeof next>, how: Arrival): Promise<void> => {
        const isNew = how === "with text" || how === "without text";
        answer = how === "with text" ? null : async () => undefined;
        const before = new Set((await stored(fixture)).map((row) => row.id));
        await (isNew ? arrive(folders[place], message) : imports[how](folders[place], message));
        answer = null;
        // Mail recognizes a copy by its Message-ID, and a moved one without it by its subject and date.
        const known = { recognized: content, "same Message-ID": content, merged: message.envelope.internalDate.toISOString() };
        arrivals.push({
          place,
          content,
          mail: kind === "apart" ? String(arrivals.length) : known[kind],
          uid: folders[place].mails.length,
          isNew,
        });
        for (const row of await stored(fixture)) if (!before.has(row.id)) sources.set(row.id, message.source);
      };
      const act = async (): Promise<void> => {
        // Mail loads a text only from a copy that still lies somewhere.
        const waiting = (await withoutText(fixture)).filter((row) => row.placements > 0);
        const present = arrivals.filter(({ place, uid }) => !folders[place].gone.has(uid));
        const action = arrivals.length === 0 ? 0 : random();
        if (action < 0.45) {
          const [place, how] = [pick(places), pick(ways)];
          steps.push(`${place} ${how}`);
          return appear(place, next(), how);
        }
        if (action < 0.65 && waiting.length > 0) {
          const row = pick(waiting);
          const how = pick(["new", "new", "previous release", "given up"] as const);
          steps.push(`text: ${how}`);
          if (how === "given up") return giveUp(fixture, row.id);
          if (how === "previous release") return loadAsBefore(row.id, sources.get(row.id)!);
          await loadLater(fixture, row.id, sources.get(row.id)!);
          return;
        }
        if (action < 0.85 && present.length > 0) {
          const from = pick(present);
          const [message, to, arrivesFirst] = [folders[from.place].mails[from.uid - 1]!, pick([...places, null]), random() < 0.5];
          const how = pick(ways);
          steps.push(`${from.place} ${to ? `moved to ${to} ${how}${arrivesFirst ? ", seen there first" : ""}` : "deleted"}`);
          const arriveThere = async () => {
            if (to) await appear(to, { message, content: from.content }, how);
          };
          if (arrivesFirst) await arriveThere();
          await leave(folders[from.place], from.uid);
          if (!arrivesFirst) await arriveThere();
          return;
        }
        const row = pick(await stored(fixture));
        const [owes] = await sql`SELECT 1 FROM mail.message_contents WHERE id = ${row.id}::uuid AND receipt_pending`;
        if (owes) return;
        const there = pick(["Trash", "Junk", "Archive"] as const);
        steps.push(`moved by Mail to ${there}`);
        await move(row.id, folders[there]);
      };
      // Half of the rounds begin with an event that waits while Mail imports a copy from another folder.
      if (random() < 0.5) {
        const [place, from, how] = [pick(["INBOX", "Sent"] as const), pick(["Archive", "Junk", "All"] as const), pick(importing)];
        steps.push(`${place} without text, ${from} ${how}`);
        await appear(place, next(), "without text");
        await appear(from, next(), how);
        await noteEvents();
      }
      const length = 3 + Math.floor(random() * 5);
      for (let step = 0; step < length; step += 1) {
        const stops = random() < 0.4;
        await (stops ? stoppedAfter(act) : act());
        if (stops) steps.push("stopped");
        if (random() < 0.5) {
          steps.push("started");
          await receivedEvent.startWaitingReceivedEvents();
        }
        await noteEvents();
      }
      // The last texts come in any order, and some never come.
      const last = (await withoutText(fixture)).filter(({ placements }) => placements > 0).map((row) => ({ row, turn: random() }));
      for (const { row } of last.sort((left, right) => left.turn - right.turn)) {
        const end = random() < 0.7 ? "loaded" : "given up";
        steps.push(`at the end ${end}`);
        if (end === "loaded") await loadLater(fixture, row.id, sources.get(row.id)!);
        else await giveUp(fixture, row.id);
        await noteEvents();
      }
      await receivedEvent.startWaitingReceivedEvents();

      const sequence = steps.join(", ");
      const events = await noteEvents();
      const waiting = await sql`
        SELECT 1 FROM mail.remote_message_refs copy JOIN mail.folders folder ON folder.id = copy.folder_id
        WHERE folder.remote_resource_id = ${fixture.resourceId}::uuid AND copy.received_event_started IS FALSE
      `;
      expect({ sequence, waiting: waiting.length }).toEqual({ sequence, waiting: 0 });
      // The first folder outside All Mail decides for all copies that Mail recognizes.
      const filed = arrivals.filter(({ place }) => place !== "All");
      const first = filed.filter((arrival) => filed.find(({ mail }) => mail === arrival.mail) === arrival);
      const contentsOf = (copies: typeof arrivals) =>
        new Set(copies.filter(({ place, isNew }) => isNew && isNormal(place)).map(({ content }) => content)).size;
      // A copy takes the event away only if Mail imported it before the message was anywhere in the mailbox.
      const wasImportedFirst = ({ content }: (typeof arrivals)[number]): boolean => {
        const copy = arrivals.find((arrival) => arrival.content === content)!;
        return !copy.isNew && (isNormal(copy.place) || copy.place === "All");
      };
      const least = contentsOf(first.filter((arrival) => !wasImportedFirst(arrival)));
      // Without a Message-ID, Mail does not recognize every message that somebody moves out of Junk or Trash.
      const most = contentsOf(kind === "recognized" || kind === "same Message-ID" ? first : filed);
      const isRight = events.length >= least && events.length <= (most === 0 ? 0 : most + inDoubt.size);
      expect({ sequence, isRight, events: events.length, least, most, inDoubt: inDoubt.size }).toMatchObject({ isRight: true });
    }
  }, 180_000);

  test("a message that is first in All Mail starts its event with its copy in the Inbox", async () => {
    const fixture = await createFixture("all-mail");
    const message = mail("all-mail");
    await arrive(fixture.folders.All, message);
    expect(await stored(fixture)).toMatchObject([{ hydration_status: "complete" }]);
    expect(await received(fixture)).toEqual([]);
    await arrive(fixture.folders.INBOX, message);
    expect(await received(fixture)).toHaveLength(1);
  });

  test.each(["Junk", "Trash"] as const)(
    "a message in All Mail keeps its event when Mail finds its copy in %s, unless it recognizes that copy at once",
    async (place) => {
      for (const how of ["with text", "without text", "read for the first time", "that catches up"] as const) {
        for (const isRecognized of [false, true]) {
          const fixture = await createFixture(`kept-${crypto.randomUUID().slice(0, 6)}`);
          const { folders } = fixture;
          const same = mail("kept", isRecognized ? {} : identities.merged);
          answer = async () => undefined;
          await arrive(folders.All, same);
          await loadAll(fixture);
          if (how === "with text") answer = null;
          await (how === "with text" || how === "without text"
            ? arrive(folders[place], at(same, 1))
            : imports[how](folders[place], at(same, 1)));
          await loadAll(fixture);
          answer = null;
          expect(await stored(fixture)).toHaveLength(1);
          expect(await received(fixture)).toEqual([]);
          await arrive(folders.INBOX, same);
          expect({ how, isRecognized, events: (await expectSound(fixture)).length }).toEqual({
            how,
            isRecognized,
            events: isRecognized ? 0 : 1,
          });
        }
      }
    },
  );

  test("an answer reopens the finished conversation in the step that shows it with its text", async () => {
    const fixture = await createFixture("answer");
    await arrive(fixture.folders.INBOX, mail("question"));
    await sql`UPDATE mail.conversations SET work_status = 'done' WHERE mailbox_id = ${fixture.mailboxId}::uuid`;
    const answer = mail("answer", { subject: "Re: Subject question", answers: `<question-${suffix}@example.test>` });
    answer.envelope.internalDate = new Date(DATE.getTime() + 60_000);
    expect(await arrive(fixture.folders.INBOX, answer)).toMatchObject({ imported: 1, withoutText: 0 });
    expect((await stored(fixture)).map((row) => row.work_status)).toEqual(["needs_action", "needs_action"]);
    expect(
      await sql`SELECT 1 FROM mail.activity_events WHERE mailbox_id = ${fixture.mailboxId}::uuid AND action = 'conversation.work_state_changed'`,
    ).toHaveLength(1);
  });

  test("arriving, sending, moving, marking as read, late texts and merges never lock one another out", async () => {
    const fixture = await createFixture("locks");
    const { INBOX, Archive } = fixture.folders;
    const [database] = await sql<{ name: string }[]>`SELECT current_database() AS name`;
    const deadlocks = async (): Promise<number> => {
      await sql`SELECT pg_stat_clear_snapshot()`;
      return Number(
        (await sql<{ deadlocks: string }[]>`SELECT deadlocks FROM pg_stat_database WHERE datname = ${database!.name}`)[0]!.deadlocks,
      );
    };
    const before = await deadlocks();
    const conversationOf = async (messageId: string) => {
      const [row] = await sql<{ id: string; revision: number }[]>`
        SELECT conversation.id, conversation.revision FROM mail.message_contents message
        JOIN mail.conversation_messages link ON link.message_id = message.id
        JOIN mail.conversations conversation ON conversation.id = link.conversation_id
        WHERE message.mailbox_id = ${fixture.mailboxId}::uuid AND message.message_id = ${messageId}
      `;
      return row!;
    };
    const command = async (input: Parameters<typeof createActorCommand>[0]["input"]): Promise<void> => {
      const result = await createActorCommand({ context, mailboxId: fixture.mailboxId, enqueue: false, input });
      if (!result.ok) throw new Error(`${input.kind}: ${result.error.message}`);
    };
    for (let round = 0; round < 30; round += 1) {
      const name = (label: string) => `locks-${round}-${label}`;
      const idOf = (label: string) => `<${name(label)}-${suffix}@example.test>`;
      const reply = (label: string, to: string) => mail(name(label), { answers: idOf(to), subject: `Re: Subject ${name(to)}` });
      const late = reply("late", "second");
      answer = async (deliver, sources) => {
        for (const [uid, source] of sources) if (source !== late.source) deliver(uid, source);
      };
      await arrive(INBOX, mail(name("first")), mail(name("second")), late);
      const known = new Map((await stored(fixture)).map((row) => [row.message_id, row]));
      const [first, second] = [await conversationOf(idOf("first")), await conversationOf(idOf("second"))];
      const wait = () => Bun.sleep((round * 7) % 40);
      const [arrived] = await Promise.all([
        // Both conversations get answers in the order that is not the one of their IDs in half of the rounds.
        arrive(INBOX, ...(first.id < second.id ? ["second", "first"] : ["first", "second"]).map((to) => reply(`answer-${to}`, to))),
        wait().then(() =>
          command({
            kind: "set_flags",
            idempotencyKey: crypto.randomUUID(),
            messageId: known.get(idOf("first"))!.id,
            folderId: INBOX.id,
            flags: ["\\Seen"],
          }),
        ),
        wait().then(() =>
          command({
            kind: "move",
            idempotencyKey: crypto.randomUUID(),
            messageId: known.get(idOf("second"))!.id,
            sourceFolderId: INBOX.id,
            destinationFolderId: Archive.id,
          }),
        ),
        wait().then(() => loadLater(fixture, known.get(idOf("late"))!.id, late.source)),
        wait().then(() =>
          sql.begin(async (tx) => {
            await tx`SELECT id FROM mail.mailboxes WHERE id = ${fixture.mailboxId}::uuid FOR UPDATE`;
            await materializeOutboundMessage({
              db: tx,
              mailboxId: fixture.mailboxId,
              outboxId: crypto.randomUUID(),
              stableMessageId: idOf("sent"),
              conversationId: first.id,
              snapshot: outboundDraftSnapshotSchema.parse({
                format: "plain",
                revision: 1,
                from: { name: "Owner", address: "owner@example.test" },
                replyTo: null,
                envelopeFrom: null,
                to: [{ name: null, address: "sender@example.test" }],
                cc: [],
                bcc: [],
                subject: `Re: Subject ${name("first")}`,
                body: "Sent",
                inReplyTo: idOf("first"),
              }),
              inlineLogoBlobId: null,
              internalDate: DATE,
              byteLength: 100,
            });
          }),
        ),
        wait().then(async () => {
          for (let attempt = 0; attempt < 50; attempt += 1) {
            const [target, source] = [await conversationOf(idOf("first")), await conversationOf(idOf("second"))];
            const merged = await mergeConversations({
              context,
              mailboxId: fixture.mailboxId,
              targetConversationId: target.id,
              input: {
                sourceConversationId: source.id,
                expectedTargetRevision: Number(target.revision),
                expectedSourceRevision: Number(source.revision),
                confirm: true,
              },
            });
            if (merged.ok) return;
            if (merged.error.code !== "CONFLICT") throw new Error(merged.error.message);
          }
          throw new Error("The merge never found a quiet moment");
        }),
      ]);
      expect(arrived).toMatchObject({ imported: 2, withoutText: 0 });
    }
    const rows = (await stored(fixture)).filter((row) => row.hydration_status !== "body");
    expect(rows).toHaveLength(150);
    expect(rows.every((row) => row.hydration_status === "complete")).toBe(true);
    expect((await received(fixture)).toSorted()).toEqual(rows.map((row) => row.short_id).toSorted());
    expect(await deadlocks()).toBe(before);
  }, 60_000);

  for (const stopAt of ["fetch", "read", "transaction", "committed"] as const) {
    test(`a process killed at "${stopAt}" loses no message and repeats none`, async () => {
      const fixture = await createFixture(`killed-${stopAt}`);
      const mails = [mail(`killed-${stopAt}-1`), mail(`killed-${stopAt}-2`)];
      const turn: KilledTurn = {
        stopAt,
        databaseUrl: process.env.DATABASE_URL!,
        namespace: process.env.SYNC_NAMESPACE!,
        folderId: fixture.folders.INBOX.id,
        folderStableKey: "INBOX:10",
        mails: mails.map(({ envelope: { internalDate, sentAt: _sentAt, ...envelope }, source }) => ({
          envelope,
          date: internalDate.toISOString(),
          source: source.toString("base64"),
        })),
      };
      const root = resolve(import.meta.dir, "../../../../../..");
      const child = Bun.spawn([process.execPath, "--no-env-file", "test", resolve(import.meta.dir, "arrival-text.test-fixture.ts")], {
        cwd: root,
        env: { ...process.env, MAIL_ARRIVAL_KILLED_TURN: JSON.stringify(turn) },
        stdout: "pipe",
        stderr: "pipe",
      });
      const errors = new Response(child.stderr).text();
      let output = "";
      try {
        for await (const chunk of child.stdout) {
          output += Buffer.from(chunk).toString();
          if (output.includes("REACHED")) break;
        }
      } finally {
        child.kill("SIGKILL");
        await child.exited;
      }
      expect(output.includes("REACHED"), output.includes("REACHED") ? "" : `${output}\n${await errors}`).toBe(true);
      const lease = /^LEASE (.+)$/m.exec(output)?.[1];
      await releaseProviderLease(
        JSON.parse(lease!, (_key, value) => (typeof value === "string" && /^\d+n$/.test(value) ? BigInt(value.slice(0, -1)) : value)),
      );

      const committed = stopAt === "committed";
      expect((await stored(fixture)).map((row) => row.hydration_status)).toEqual(committed ? ["complete", "complete"] : []);
      expect(await received(fixture)).toHaveLength(committed ? 2 : 0);
      expect(await arrive(fixture.folders.INBOX, ...mails)).toMatchObject({ imported: committed ? 0 : 2, withoutText: 0 });
      expect(requested).toHaveLength(committed ? 0 : 2);
      const rows = await stored(fixture);
      expect(rows).toMatchObject([
        { hydration_status: "complete", placements: 1 },
        { hydration_status: "complete", placements: 1 },
      ]);
      expect((await received(fixture)).toSorted()).toEqual(rows.map((row) => row.short_id).toSorted());
    }, 60_000);
  }
});
