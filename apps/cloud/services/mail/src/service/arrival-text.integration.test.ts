import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { Readable } from "node:stream";
import { sql } from "@k2b/cloud";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { type ConnectorVerification, unavailableProviderLimitSnapshot } from "../contracts";
import { newShortId } from "../lib/short-id";
import * as arrivalText from "./arrival-text";
import type { KilledTurn } from "./arrival-text.test-fixture";
import type { MailRequestContext } from "./auth";
import { sha256Json } from "./canonical";
import { createActorCommand } from "./commands";
import { type ConnectorEnvelope, imapSmtpConnector } from "./connectors";
import { mergeConversations } from "./conversations";
import { createMailbox } from "./mailboxes";
import { hydrateMessageFromSource, recordMissingMessageSources } from "./message-hydration";
import { materializeOutboundMessage } from "./outbound-message-projection";
import { outboundDraftSnapshotSchema } from "./outbound-mime";
import { createProviderConnection } from "./provider-connections";
import { acquireProviderLease, releaseProviderLease } from "./provider-operation-lock";
import { publishOwedReceivedEvent, settleWaitingEvents } from "./received-event";
import { ingestEnvelope, syncFolderBatch } from "./sync-runtime";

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

type Mail = { envelope: Omit<ConnectorEnvelope, "remoteRef">; source: Buffer };
type Folder = { id: string; path: string; mails: Mail[] };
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
      return { id: row!.id, path, mails: [] };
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
        "",
        options.body ?? `Text of ${label}`,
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
        mimeStructure: { type: "text/plain", part: "1", size: source.length },
      },
    };
  };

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
      ORDER BY message.message_id, message.id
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
  /** What the hydration job does with a message that appeared without its text. */
  const loadLater = (fixture: Fixture, id: string, source: Buffer) =>
    hydrateMessageFromSource({
      messageId: id,
      source: Readable.from([source]),
      transportFence: { remoteResourceId: fixture.resourceId, generation: 1 },
    });
  /** What the hydration job of a release before the waiting events leaves behind: the text, and `receipt_pending` as it was. */
  const loadAsBefore = async (id: string, source: Buffer): Promise<void> => {
    await sql`
      UPDATE mail.message_contents
      SET hydration_status = 'complete', hydration_attempt = 1, hydrated_at = now(), plain_text = 'Text',
        source_hash = ${createHash("sha256").update(source).digest("hex")}
      WHERE id = ${id}::uuid AND hydration_status = 'envelope'
    `;
  };
  const waitingEvents = async (folder: Folder): Promise<string[]> =>
    (
      await sql<{ waiting: string[] | null }[]>`
        SELECT envelope_cursor->'waitingEvents' AS waiting FROM mail.folders WHERE id = ${folder.id}::uuid
      `
    )[0]?.waiting ?? [];
  /** A folder with a complete message and a possible copy of it, whose event waits for its text. */
  const possibleCopy = async (label: string, known: Mail, other: Mail) => {
    const fixture = await createFixture(label);
    await arrive(fixture.folders.INBOX, known);
    answer = async () => undefined;
    await arrive(fixture.folders.INBOX, other);
    answer = null;
    const waiting = (await stored(fixture)).find((row) => row.hydration_status === "envelope")!;
    expect(await received(fixture)).toHaveLength(1);
    expect(await waitingEvents(fixture.folders.INBOX)).toHaveLength(1);
    return { fixture, waiting };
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
        const messages = folderOf(config.username, path).mails.length;
        return { uidValidity: "10", uidNext: messages + 1, highestModseq: "1", messages };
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
    );
  });

  afterEach(() => {
    answer = null;
    requested = [];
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
    expect(await received(fixture)).toHaveLength(21);
    expect(await hydrationRequested(fixture)).toBe(true);
  });

  test("a message above 1 MB waits for its text alone, and Sent mail is left to the job", async () => {
    const fixture = await createFixture("large");
    expect(await arrive(fixture.folders.INBOX, mail("large", { size: 1024 * 1024 + 1 }), mail("small"))).toMatchObject({ withoutText: 1 });
    expect((await stored(fixture)).map((row) => row.hydration_status)).toEqual(["envelope", "complete"]);
    expect(await arrive(fixture.folders.Sent, mail("sent"))).toMatchObject({ withoutText: 1 });
    expect(requested).toEqual([2]);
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
    expect(await received(fixture)).toHaveLength(2);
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
    expect(await received(fixture)).toHaveLength(2);
    expect(await hydrationRequested(fixture)).toBe(true);
  });

  test("a text the database refuses leaves its message visible and the others complete", async () => {
    const fixture = await createFixture("damaged");
    const real = arrivalText.loadArrivalTexts;
    const damaged = spyOn(arrivalText, "loadArrivalTexts").mockImplementation(async (params) => {
      const texts = new Map(await real(params));
      const text = texts.get("1")!;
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
    expect(await received(fixture)).toHaveLength(2);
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

  test("a message recognized by its text starts no event, with its text and with a late one", async () => {
    // Without a Message-ID and with another arrival time, only the text shows that it is the same.
    const known = mail("copy", { messageId: null, subject: "Re: Copy" });
    const later: Mail = { ...known, envelope: { ...known.envelope, internalDate: new Date(DATE.getTime() + 60_000) } };
    for (const late of [false, true]) {
      const fixture = await createFixture(`copy-${late}`);
      await arrive(fixture.folders.INBOX, known);
      const before = await received(fixture);
      expect(before).toHaveLength(1);
      if (late) answer = async () => undefined;
      await arrive(fixture.folders.Archive, later);
      if (late) {
        const copy = (await stored(fixture)).find((row) => row.hydration_status === "envelope");
        expect(copy).toMatchObject({ placements: 1 });
        // The message is visible, and its event waits for the text.
        expect(await received(fixture)).toEqual(before);
        expect(await loadLater(fixture, copy!.id, later.source)).toMatchObject({ status: "deduplicated" });
        answer = null;
      }
      expect(await stored(fixture)).toMatchObject([{ hydration_status: "complete", placements: 2 }]);
      expect(await received(fixture)).toEqual(before);
    }
  });

  test("a possible copy that is a message of its own starts its event with its text, or once the text is given up", async () => {
    for (const givenUp of [false, true]) {
      const fixture = await createFixture(`own-${givenUp}`);
      answer = null;
      await arrive(fixture.folders.INBOX, mail("own", { messageId: `<reused-${givenUp}@example.test>` }));
      answer = async () => undefined;
      const other = mail("other", { messageId: `<reused-${givenUp}@example.test>`, body: "Another text" });
      await arrive(fixture.folders.INBOX, other);
      const waiting = (await stored(fixture)).find((row) => row.hydration_status === "envelope")!;
      expect(await received(fixture)).toHaveLength(1);
      if (givenUp) {
        for (let attempt = 0; attempt < 5; attempt += 1) {
          await recordMissingMessageSources([waiting.id], { remoteResourceId: fixture.resourceId, generation: 1 });
        }
      } else expect(await loadLater(fixture, waiting.id, other.source)).toMatchObject({ status: "hydrated" });
      expect((await received(fixture)).at(-1)).toBe(waiting.short_id);
      expect(await received(fixture)).toHaveLength(2);
    }
  });

  test.each([
    ["the same Message-ID", { messageId: "<reused-before@example.test>" }],
    ["no Message-ID and the same subject", { messageId: null, subject: "Same subject" }],
    ["no Message-ID and no subject", { messageId: null, subject: "" }],
  ])("a possible copy with %s whose text the previous release stored starts its event with a later sync", async (_label, options) => {
    const other = mail("before-2", { ...options, body: "Another text" });
    const { fixture, waiting } = await possibleCopy(`before-${crypto.randomUUID().slice(0, 4)}`, mail("before-1", options), other);
    const { INBOX } = fixture.folders;
    // While the text is missing, the event waits and the copy stays noted.
    await syncFolderBatch(INBOX.id, noHeartbeat);
    expect(await received(fixture)).toHaveLength(1);
    await loadAsBefore(waiting.id, other.source);
    expect(await received(fixture)).toHaveLength(1);
    for (let turn = 0; turn < 3; turn += 1) await syncFolderBatch(INBOX.id, noHeartbeat);
    expect((await received(fixture)).slice(1)).toEqual([waiting.short_id]);
    expect(await waitingEvents(INBOX)).toEqual([]);
    expect(await sql`SELECT 1 FROM mail.message_contents WHERE mailbox_id = ${fixture.mailboxId}::uuid AND receipt_pending`).toHaveLength(
      0,
    );
    // The settled folder is a quiet one again.
    expect(await syncFolderBatch(INBOX.id, noHeartbeat)).toMatchObject({ unchanged: true });
  });

  test("a possible copy that the previous release gave up starts its event with a later sync", async () => {
    const options = { messageId: "<reused-failed@example.test>" };
    const { fixture, waiting } = await possibleCopy("before-failed", mail("failed-1", options), mail("failed-2", options));
    await sql`UPDATE mail.message_contents SET hydration_status = 'failed', hydration_attempt = 5 WHERE id = ${waiting.id}::uuid`;
    await syncFolderBatch(fixture.folders.INBOX.id, noHeartbeat);
    expect((await received(fixture)).slice(1)).toEqual([waiting.short_id]);
  });

  test("a copy that the previous release recognized starts no event with a later sync", async () => {
    const known = mail("before-copy", { messageId: null, subject: "Copy" });
    const later: Mail = { ...known, envelope: { ...known.envelope, internalDate: new Date(DATE.getTime() + 60_000) } };
    for (const merged of [true, false]) {
      const { fixture, waiting } = await possibleCopy(`before-copy-${merged}`, known, later);
      const [first] = (await stored(fixture)).filter((row) => row.id !== waiting.id);
      if (merged) await mergeAsBefore(waiting.id, first!.id);
      // Two conversations keep both messages, with the same source.
      else await loadAsBefore(waiting.id, later.source);
      await syncFolderBatch(fixture.folders.INBOX.id, noHeartbeat);
      expect(await received(fixture)).toEqual([first!.short_id]);
      expect(await waitingEvents(fixture.folders.INBOX)).toEqual([]);
    }
  });

  /** What the hydration job of an earlier release does when it recognizes a copy: its own message, and the event it owes, are gone. */
  const mergeAsBefore = async (id: string, into: string): Promise<void> => {
    await sql`UPDATE mail.remote_message_refs SET message_id = ${into}::uuid WHERE message_id = ${id}::uuid`;
    await sql`UPDATE mail.message_placements SET message_id = ${into}::uuid WHERE message_id = ${id}::uuid`;
    await sql`DELETE FROM mail.message_contents WHERE id = ${id}::uuid`;
  };
  type Place = "INBOX" | "Archive" | "Sent" | "All" | "Junk" | "Trash";
  const at = (message: Mail, minute: number): Mail => ({
    ...message,
    envelope: { ...message.envelope, internalDate: new Date(DATE.getTime() + minute * 60_000) },
  });
  /** Mail without a subject gets a conversation of its own, so its copies stay apart. Answers with one subject share theirs and are merged. */
  const identities = {
    apart: { messageId: null, subject: "" },
    merged: { messageId: null, subject: "Re: Copy" },
  } as const;
  const places: Place[] = ["INBOX", "Archive", "Sent", "All", "Junk", "Trash"];
  const pairs = places.flatMap((place) =>
    (["before", "after"] as const).flatMap((order) =>
      (["apart", "merged"] as const).flatMap((kind) =>
        (["this release", "the previous release"] as const).map((job) => [place, order, kind, job] as const),
      ),
    ),
  );

  test.each(pairs)(
    "a waiting message in the Inbox and its copy in %s that came %s it, %s by %s, start one event",
    async (place, order, kind, job) => {
      const fixture = await createFixture(`pair-${crypto.randomUUID().slice(0, 6)}`);
      const { INBOX } = fixture.folders;
      const other = mail("pair", { ...identities[kind], body: "The same text" });
      // Another message with the same address fields makes the one in the Inbox wait.
      await arrive(INBOX, mail("first", { ...identities[kind], body: "Another text" }));
      expect(await received(fixture)).toHaveLength(1);
      const copyArrives = async () => {
        answer = null;
        const known = new Set((await stored(fixture)).map((row) => row.id));
        await arrive(fixture.folders[place], at(other, 1));
        const copy = (await stored(fixture)).find((row) => !known.has(row.id))!;
        if (copy.hydration_status !== "complete") await loadLater(fixture, copy.id, other.source);
        return copy;
      };
      let copy = order === "before" ? await copyArrives() : null;
      const known = new Set((await stored(fixture)).map((row) => row.id));
      answer = async () => undefined;
      await arrive(INBOX, at(other, 2));
      answer = null;
      const waiting = (await stored(fixture)).find((row) => !known.has(row.id))!;
      expect(waiting.hydration_status).toBe("envelope");
      copy ??= await copyArrives();

      if (job === "this release") {
        expect(await loadLater(fixture, waiting.id, other.source)).toMatchObject({
          status: kind === "merged" ? "deduplicated" : "hydrated",
        });
      } else if (kind === "merged") await mergeAsBefore(waiting.id, copy.id);
      else await loadAsBefore(waiting.id, other.source);
      for (let turn = 0; turn < 3; turn += 1) {
        for (const folder of [INBOX, fixture.folders[place]]) await syncFolderBatch(folder.id, noHeartbeat);
      }

      const events = await received(fixture);
      expect(events).toHaveLength(2);
      // The event names a message that exists.
      expect((await stored(fixture)).map((row) => row.short_id)).toContain(events[1]!);
      expect(await waitingEvents(INBOX)).toEqual([]);

      // Moved by a person to another folder and back, or found again there, it starts no other one.
      const [holder] = (await stored(fixture)).filter((row) => row.short_id === events[1]);
      for (const next of [fixture.folders.Archive, INBOX]) {
        await sql`UPDATE mail.remote_message_refs SET stale_at = now() WHERE message_id = ${holder!.id}::uuid`;
        const [ref] = await sql<{ id: string }[]>`
        INSERT INTO mail.remote_message_refs (folder_id, message_id, uid_validity, uid) VALUES (${next.id}::uuid, ${holder!.id}::uuid, 9, 1) RETURNING id
      `;
        await sql`INSERT INTO mail.message_placements (remote_message_ref_id, folder_id, message_id) VALUES (${ref!.id}::uuid, ${next.id}::uuid, ${holder!.id}::uuid)`;
        await sql.begin((tx) => publishOwedReceivedEvent(tx, holder!.id));
      }
      expect(await received(fixture)).toEqual(events);
    },
  );

  test.each(["Junk", "Trash"] as const)(
    "a message that another program moves to %s and back before its text came starts one event",
    async (place) => {
      for (const kind of ["apart", "merged"] as const) {
        const fixture = await createFixture(`back-${place}-${kind}`);
        const { INBOX } = fixture.folders;
        const moved = mail("back", { ...identities[kind], body: "The same text" });
        await arrive(INBOX, mail("first", { ...identities[kind], body: "Another text" }));
        answer = async () => undefined;
        await arrive(INBOX, moved);
        answer = null;
        const first = (await stored(fixture)).find((row) => row.hydration_status === "complete")!;
        const leave = (folder: Folder) => sql`
          WITH gone AS (
            UPDATE mail.remote_message_refs SET stale_at = now()
            WHERE folder_id = ${folder.id}::uuid AND message_id <> ${first.id}::uuid RETURNING id
          )
          UPDATE mail.message_placements SET deleted_at = now() FROM gone WHERE remote_message_ref_id = gone.id
        `;
        await arrive(fixture.folders[place], at(moved, 1));
        await leave(INBOX);
        await arrive(INBOX, at(moved, 2));
        await leave(fixture.folders[place]);
        // Only the message that is gone from the Inbox has no text, and nothing can load it any more.
        expect((await stored(fixture)).filter((row) => row.hydration_status === "envelope" && row.placements > 0)).toEqual([]);
        for (let turn = 0; turn < 3; turn += 1) {
          for (const folder of [INBOX, fixture.folders[place]]) await syncFolderBatch(folder.id, noHeartbeat);
        }
        const events = await received(fixture);
        expect(events).toHaveLength(2);
        expect((await stored(fixture)).map((row) => row.short_id)).toContain(events[1]!);
      }
    },
  );

  test.each(["INBOX", "Archive", "Sent"] as const)(
    "a waiting message in the Inbox and a new copy in %s that waits too start one event, whichever text comes first",
    async (place) => {
      for (const kind of ["apart", "merged"] as const) {
        for (const copyFirst of [false, true]) {
          const fixture = await createFixture(`both-${crypto.randomUUID().slice(0, 6)}`);
          const { INBOX } = fixture.folders;
          const both = mail("both", { ...identities[kind], body: "The same text" });
          await arrive(INBOX, mail("first", { ...identities[kind], body: "Another text" }));
          answer = async () => undefined;
          await arrive(INBOX, at(both, 1));
          const waiting = (await stored(fixture)).find((row) => row.hydration_status === "envelope")!;
          await arrive(fixture.folders[place], at(both, 2));
          answer = null;
          const copy = (await stored(fixture)).find((row) => row.hydration_status === "envelope" && row.id !== waiting.id)!;
          expect(await received(fixture)).toHaveLength(1);
          const order = copyFirst ? [copy, waiting] : [waiting, copy];
          for (const { id } of order) await loadLater(fixture, id, both.source);
          for (let turn = 0; turn < 3; turn += 1) {
            for (const folder of [INBOX, fixture.folders[place]]) await syncFolderBatch(folder.id, noHeartbeat);
          }
          expect((await received(fixture)).slice(1)).toEqual([order[0]!.short_id]);
          expect(await stored(fixture)).toHaveLength(kind === "merged" ? 2 : 3);
        }
      }
    },
  );

  test("accepted: a third copy after a merge into a message from Junk starts one more event", async () => {
    // Nothing stored tells that the message from Junk has started an event since.
    const fixture = await createFixture("accepted-third");
    const third = mail("third", identities.merged);
    await arrive(fixture.folders.Junk, third);
    await arrive(fixture.folders.INBOX, at(third, 1));
    expect(await received(fixture)).toHaveLength(1);
    await arrive(fixture.folders.Archive, at(third, 2));
    expect(await stored(fixture)).toMatchObject([{ placements: 3 }]);
    expect(await received(fixture)).toHaveLength(2);
  });

  test("accepted: a copy that an import brings into a normal folder counts as mail that Mail already has", async () => {
    for (const kind of ["apart", "merged"] as const) {
      const imported = at(mail("imported", { ...identities[kind], body: "The same text" }), 5);
      const { fixture, waiting } = await possibleCopy(
        `accepted-import-${kind}`,
        mail("first", { ...identities[kind], body: "Another text" }),
        at(imported, 1),
      );
      const { Archive, INBOX } = fixture.folders;
      const copy = await sql.begin((tx) =>
        ingestEnvelope({
          db: tx,
          mailboxId: fixture.mailboxId,
          remoteResourceId: fixture.resourceId,
          folderId: Archive.id,
          message: {
            ...imported.envelope,
            remoteRef: { kind: "imap", folderStableKey: "Archive:10", uidValidity: "10", uid: "1", modseq: null },
          },
          captureWorkflowTriggers: false,
        }),
      );
      await loadLater(fixture, copy, imported.source);
      await loadLater(fixture, waiting.id, imported.source);
      await syncFolderBatch(INBOX.id, noHeartbeat);
      expect(await received(fixture)).toHaveLength(1);
      expect(await stored(fixture)).toHaveLength(kind === "merged" ? 2 : 3);
    }
  });

  test("mail that only ever lay in Junk or Trash starts no event, also as two copies", async () => {
    for (const kind of ["apart", "merged"] as const) {
      const fixture = await createFixture(`unwanted-${kind}`);
      const unwanted = mail("unwanted", { ...identities[kind] });
      await arrive(fixture.folders.Junk, unwanted);
      answer = async () => undefined;
      await arrive(fixture.folders.Trash, at(unwanted, 1));
      answer = null;
      for (const row of await stored(fixture)) {
        if (row.hydration_status === "envelope") await loadLater(fixture, row.id, unwanted.source);
      }
      for (const folder of Object.values(fixture.folders)) await syncFolderBatch(folder.id, noHeartbeat);
      expect(await received(fixture)).toEqual([]);
      expect(await stored(fixture)).toHaveLength(kind === "merged" ? 1 : 2);
    }
  });

  test("a copy of mail from before the update starts no event, also when the old one was moved to Trash since", async () => {
    for (const kind of ["apart", "merged"] as const) {
      const fixture = await createFixture(`earlier-${kind}`);
      const { INBOX, Trash } = fixture.folders;
      const old = mail("earlier", { ...identities[kind] });
      await arrive(INBOX, old);
      const before = await received(fixture);
      const [message] = await stored(fixture);
      await sql`UPDATE mail.remote_message_refs SET stale_at = now() WHERE message_id = ${message!.id}::uuid`;
      const [ref] = await sql<{ id: string }[]>`
        INSERT INTO mail.remote_message_refs (folder_id, message_id, uid_validity, uid) VALUES (${Trash.id}::uuid, ${message!.id}::uuid, 9, 1) RETURNING id
      `;
      await sql`UPDATE mail.message_placements SET folder_id = ${Trash.id}::uuid, remote_message_ref_id = ${ref!.id}::uuid WHERE message_id = ${message!.id}::uuid`;
      for (const late of [false, true]) {
        const known = new Set((await stored(fixture)).map((row) => row.id));
        if (late) answer = async () => undefined;
        await arrive(INBOX, at(old, late ? 2 : 1));
        answer = null;
        const copy = (await stored(fixture)).find((row) => !known.has(row.id));
        if (late) await loadLater(fixture, copy!.id, old.source);
        await syncFolderBatch(INBOX.id, noHeartbeat);
        expect(await received(fixture)).toEqual(before);
      }
    }
  });

  test("messages that owe an event from before the update never start it with a sync", async () => {
    const options = { messageId: "<reused-old@example.test>" };
    const other = mail("old-2", options);
    const fixture = await createFixture("old");
    await arrive(fixture.folders.All, ...Array.from({ length: 5 }, (_, index) => mail(`old-all-${index}`)));
    await arrive(fixture.folders.INBOX, mail("old-inbox"));
    const [old] = await received(fixture);
    await sql`UPDATE mail.message_contents SET receipt_pending = true WHERE mailbox_id = ${fixture.mailboxId}::uuid`;
    // A new message whose event waits does not wake them either.
    await arrive(fixture.folders.INBOX, mail("old-1", options));
    answer = async () => undefined;
    await arrive(fixture.folders.INBOX, other);
    const waiting = (await stored(fixture)).find((row) => row.hydration_status === "envelope")!;
    await loadAsBefore(waiting.id, other.source);
    for (const folder of [fixture.folders.All, fixture.folders.INBOX, fixture.folders.INBOX]) await syncFolderBatch(folder.id, noHeartbeat);
    const events = await received(fixture);
    expect(events).toHaveLength(3);
    expect(events[0]).toBe(old!);
    expect(events[2]).toBe(waiting.short_id);
    expect(await sql`SELECT 1 FROM mail.message_contents WHERE mailbox_id = ${fixture.mailboxId}::uuid AND receipt_pending`).toHaveLength(
      6,
    );
  });

  test("a late event starts once when two transactions, the job and another copy meet", async () => {
    for (let round = 0; round < 10; round += 1) {
      const options = { messageId: `<reused-race-${round}@example.test>` };
      const other = mail("race-2", { ...options, body: "Another text" });
      const { fixture, waiting } = await possibleCopy(`race-${round}`, mail("race-1", options), other);
      const copies = await waitingEvents(fixture.folders.INBOX);
      // Half of the rounds find the text stored by the previous release, the others race the job of this one.
      if (round % 2 === 0) await loadAsBefore(waiting.id, other.source);
      const settle = () => sql.begin((tx) => settleWaitingEvents(tx, copies));
      await Promise.all([settle(), settle(), loadLater(fixture, waiting.id, other.source), arrive(fixture.folders.Archive, other)]);
      await syncFolderBatch(fixture.folders.INBOX.id, noHeartbeat);
      expect((await received(fixture)).filter((id) => id === waiting.short_id)).toHaveLength(1);
      expect(await received(fixture)).toHaveLength(2);
    }
  }, 60_000);

  test("a message that is first in All Mail starts its event with its copy in the Inbox", async () => {
    const fixture = await createFixture("all-mail");
    const message = mail("all-mail");
    await arrive(fixture.folders.All, message);
    expect(await stored(fixture)).toMatchObject([{ hydration_status: "complete" }]);
    expect(await received(fixture)).toEqual([]);
    await arrive(fixture.folders.INBOX, message);
    expect(await received(fixture)).toHaveLength(1);
  });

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
