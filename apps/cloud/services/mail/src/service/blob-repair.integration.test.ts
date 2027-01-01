import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { Readable } from "node:stream";
import { sql } from "@k2b/cloud";
import { accounts, coreSettings } from "@k2b/cloud/services";
import { unwrap } from "@k2b/stdlib";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { attachment, lines, multipart, noise, type Section, text } from "../../test/fixtures/built-messages";
import { makeCompact } from "../../test/fixtures/compact-message";
import { useMailObjectStore } from "../../test/fixtures/mail-object-store";
import { sha256 } from "../../test/fixtures/stored-files";
import { type ConnectorVerification, unavailableProviderLimitSnapshot } from "../contracts";
import { newShortId } from "../lib/short-id";
import { claimPublicAttachmentDownload, createPublicAttachmentLink, unlockPublicAttachmentLink } from "./attachment-links";
import type { MailRequestContext } from "./auth";
import { activateMailObjects } from "./blob-activation";
import * as objects from "./blob-objects";
import { controlMailTransfer, runMailTransferBatch } from "./blob-transfer";
import { sha256Json } from "./canonical";
import { type ConnectorEnvelope, imapSmtpConnector } from "./connectors";
import { appendDraftAttachmentUpload, createDraftAttachmentUpload, finalizeDraftAttachmentUpload } from "./draft-uploads";
import { createDraft } from "./drafts";
import { createMailbox } from "./mailboxes";
import { createAttachmentStream, createBlobReadable, getStoredBlob, storeReadableBlob } from "./message-blobs";
import { openMessageSource } from "./message-inspector";
import { openMessageSourceBytes } from "./message-source";
import { openAttachment } from "./messages";
import { createProviderConnection } from "./provider-connections";
import { hydrateMessageBatch, syncFolderBatch } from "./sync-runtime";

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

type Mailbox = { mailboxId: string; folderId: string; account: string };
type FileRow = { id: string; object_id: string; copy_error: string | null; copy_claim: string | null };

suiteFor(
  "s3",
  "database",
  "nats",
  "valkey",
)("a stored file that Mail marked as damaged", () => {
  const bucket = useMailObjectStore();
  let context: MailRequestContext;
  /** The messages that the mail server holds, by account. The position names the UID. */
  const inboxes = new Map<string, { envelope: ConnectorEnvelope; source: Buffer }[]>();
  const spies: { mockRestore(): void }[] = [];
  let seed = 100;
  /** A file that no other test stores. */
  const newFile = (bytes = 3000) => noise(bytes, ++seed);
  /** Stored while Mail still kept its files in the database. */
  const early = newFile();

  /**
   * The storage behind a server that answers for it. `refuse` is the status for a message with the text "unstorable",
   * `down` the status for everything. Of a message with the text "unreadable" it gives back other bytes than it got,
   * and with `spoils` of every file. `space` is how large a file may be: a larger one gets the status and the code
   * in `full`, or is cut short without a word when that is null.
   */
  const noFaults = { refuse: null, down: null, spoils: false, space: Number.POSITIVE_INFINITY, full: null };
  const faults: { refuse: number | null; down: number | null; spoils: boolean; space: number; full: string | null } = { ...noFaults };
  let front: ReturnType<typeof Bun.serve>;
  let direct = "";

  beforeAll(async () => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name)
      VALUES (${`mail-repair-${crypto.randomUUID()}`}, 'local', 'user', 'Reader') RETURNING id`;
    const user = await accounts.users.get({ id: row!.id });
    if (!user) throw new Error("Missing fixture user");
    context = { actor: { kind: "user", user }, accessSubject: { type: "user", userId: user.id } };
    await storeReadableBlob(Readable.from([early]));
    await activateMailObjects(bucket);
    spies.push(
      spyOn(imapSmtpConnector, "getFolderStatus").mockImplementation(async (config) => {
        const messages = inboxes.get(config.username)?.length ?? 0;
        return { uidValidity: "10", uidNext: messages + 1, highestModseq: "1", messages };
      }),
      spyOn(imapSmtpConnector, "fetchEnvelopeBatch").mockImplementation(async (config, request) => ({
        messages: (inboxes.get(config.username) ?? [])
          .map(({ envelope }) => envelope)
          .filter(({ remoteRef }) => Number(remoteRef.uid) >= (request.lowUid ?? 1) && Number(remoteRef.uid) <= request.highUid)
          .toReversed()
          .slice(0, request.limit),
        nextHighUid: null,
      })),
      // The server leaves every message to the jobs that these tests count.
      spyOn(imapSmtpConnector, "fetchSmallSources").mockResolvedValue(undefined),
      spyOn(imapSmtpConnector, "downloadSourceBatch").mockImplementation(async (config, _folder, requests, consume) => {
        for (const request of requests) {
          const source = inboxes.get(config.username)![request.uid - 1]!.source;
          if ((await consume({ ...request, expectedSize: source.length, stream: Readable.from([source]) })) === "stop") break;
        }
      }),
    );
    direct = await coreSettings.get<string>("storage.endpoint");
    const altered = new Set<string>();
    const uploaded = new Map<string, number>();
    front = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        if (faults.down !== null) return new Response(null, { status: faults.down });
        const url = new URL(request.url);
        const body = Buffer.from(await request.arrayBuffer());
        if (request.method === "PUT" && body.includes("unstorable") && faults.refuse !== null)
          return new Response("<Error><Code>Refused</Code></Error>", { status: faults.refuse });
        // A large file comes in parts, and the storage counts all of them once the file is complete.
        const upload = url.searchParams.get("uploadId") ?? "";
        const size = (uploaded.get(upload) ?? 0) + (request.method === "PUT" ? body.length : 0);
        if (upload && request.method === "PUT") uploaded.set(upload, size);
        else if (size > faults.space && ["PUT", "POST"].includes(request.method)) {
          const [status, code] = faults.full?.split(" ") ?? [];
          if (status) return new Response(`<Error><Code>${code}</Code></Error>`, { status: Number(status) });
          altered.add(url.pathname);
        }
        if (request.method === "PUT" && (faults.spoils || body.includes("unreadable"))) altered.add(url.pathname);
        const answer = await fetch(new URL(url.pathname + url.search, direct), {
          method: request.method,
          // The signature covers the host that the request was made for.
          headers: request.headers,
          body: body.length > 0 ? body : undefined,
        });
        if (request.method !== "GET" || !altered.has(url.pathname))
          return new Response(answer.body, { status: answer.status, headers: answer.headers });
        const bytes = Buffer.from(await answer.arrayBuffer());
        bytes[bytes.length - 1]! ^= 1;
        return new Response(bytes, { status: answer.status, headers: answer.headers });
      },
    });
  });
  beforeEach(() => Object.assign(faults, noFaults));
  afterAll(async () => {
    for (const spy of spies) spy.mockRestore();
    await front?.stop(true);
  });

  const newMailbox = async (): Promise<Mailbox> => {
    const account = `repair-${crypto.randomUUID()}@example.test`;
    const mailboxId = unwrap(await createMailbox(context, { name: account })).id;
    const verify = spyOn(imapSmtpConnector, "verify").mockResolvedValue(verification(account));
    const connection = unwrap(
      await createProviderConnection({
        context,
        mailboxId,
        input: {
          name: "Fixture",
          email: account,
          username: account,
          imap: { host: "imap.example.test", port: 993, tlsMode: "implicit" },
          smtp: { host: "smtp.example.test", port: 587, tlsMode: "starttls" },
          secret: { kind: "password", password: "fixture-secret" },
        },
      }).finally(() => verify.mockRestore()),
    );
    const scope = sha256Json({ account });
    const [resource] = await sql<{ id: string }[]>`
      INSERT INTO mail.remote_resources (mailbox_id, remote_locator, server_identity, scope_fingerprint, status)
      VALUES (${mailboxId}::uuid, ${{ accountId: account }}::jsonb, '{}'::jsonb, ${scope}, 'active') RETURNING id`;
    const [binding] = await sql<{ id: string }[]>`
      INSERT INTO mail.provider_bindings (remote_resource_id, connection_id, state, authenticated_principal, remote_locator,
        capabilities, rights, verification_evidence, verified_scope_fingerprint, verified_secret_revision, last_verified_at)
      VALUES (${resource!.id}::uuid, ${connection.connection.id}::uuid, 'active', ${account}, ${{ accountId: account }}::jsonb,
        ${verification(account).capabilities}::jsonb, '{}'::jsonb, '{}'::jsonb, ${scope}, 1, now()) RETURNING id`;
    const [folder] = await sql<{ id: string }[]>`
      INSERT INTO mail.folders (short_id, remote_resource_id, stable_key, name, role)
      VALUES (${newShortId()}, ${resource!.id}::uuid, 'INBOX:10', 'INBOX', 'inbox') RETURNING id`;
    await sql`
      INSERT INTO mail.binding_folder_refs (binding_id, folder_id, remote_path, uid_validity, uid_next, highest_modseq, effective_rights, rights_source, last_verified_at)
      VALUES (${binding!.id}::uuid, ${folder!.id}::uuid, 'INBOX', 10, 1, 1, ARRAY['read']::text[], 'acl', now())`;
    inboxes.set(account, []);
    // The first sync of an empty folder records its cursor, so later messages arrive as new mail.
    await syncFolderBatch(folder!.id, noHeartbeat);
    return { mailboxId, folderId: folder!.id, account };
  };

  const withFile = (file: Buffer, body: Section = text) => multipart([body, attachment(lines(file))]);
  const ordinary = (body: string) => multipart([{ ...text, body }]);

  /** Delivers messages and syncs the folder. Gives their IDs in the same order. */
  const arrive = async ({ account, folderId, mailboxId }: Mailbox, sources: Buffer[]): Promise<string[]> => {
    const inbox = inboxes.get(account)!;
    const names = sources.map(() => `<${crypto.randomUUID()}@sender.example>`);
    for (const [index, body] of sources.entries()) {
      const uid = inbox.length + 1;
      const messageId = names[index]!;
      const source = Buffer.concat([Buffer.from(`Message-ID: ${messageId}\r\n`), body]);
      const date = new Date(Date.UTC(2026, 10, 1) + uid * 60_000);
      const person = { name: null, address: "sender@example.test" };
      inbox.push({
        source,
        envelope: {
          remoteRef: { kind: "imap", folderStableKey: folderId, uidValidity: "10", uid: String(uid), modseq: null },
          providerMessageId: null,
          providerThreadId: null,
          messageId,
          inReplyTo: null,
          references: [],
          subject: `Message ${uid}`,
          sentAt: date,
          internalDate: date,
          sizeBytes: source.length,
          flags: [],
          labels: [],
          addresses: { from: [person], replyTo: [], to: [{ name: null, address: account }], cc: [], bcc: [] },
          mimeStructure: {},
        },
      });
    }
    expect(await syncFolderBatch(folderId, noHeartbeat)).toMatchObject({ imported: sources.length, hasMore: false });
    const rows = await sql<{ id: string; message_id: string }[]>`
      SELECT id, message_id FROM mail.message_contents WHERE mailbox_id = ${mailboxId}::uuid`;
    return names.map((name) => rows.find((row) => row.message_id === name)!.id);
  };
  const messageState = async (id: string) => {
    const [row] = await sql<{ status: string; attempt: number; code: string | null }[]>`
      SELECT hydration_status AS status, hydration_attempt AS attempt, hydration_error_code AS code
      FROM mail.message_contents WHERE id = ${id}::uuid`;
    return { ...row! };
  };
  const complete = { status: "complete", code: null };
  const incomplete = async ({ mailboxId }: Mailbox) =>
    (await sql`SELECT 1 FROM mail.message_contents WHERE mailbox_id = ${mailboxId}::uuid AND hydration_status <> 'complete'`).length;
  /** One job of a mailbox. A job that the storage stopped starts again, as the queue does it. */
  const runJob = ({ mailboxId }: Mailbox) =>
    hydrateMessageBatch({ input: { mailboxId }, heartbeat: noHeartbeat, resubmit: () => undefined }).then(
      () => null,
      (error: { code?: string }) => error.code ?? "error",
    );
  const runJobs = async (mailbox: Mailbox, limit: number) => {
    let jobs = 0;
    while (jobs < limit && (await incomplete(mailbox)) > 0) {
      await runJob(mailbox);
      jobs += 1;
    }
    return jobs;
  };

  const fileRow = async (content: Buffer): Promise<FileRow> => {
    const [row] = await sql<FileRow[]>`
      SELECT id, object_id, copy_error, copy_claim FROM mail.message_part_blobs WHERE content_hash = ${sha256(content)}`;
    return { ...row! };
  };
  const markDamaged = (content: Buffer) =>
    sql`UPDATE mail.message_part_blobs SET copy_error = 'integrity' WHERE content_hash = ${sha256(content)}`;
  /** Stores a file, spoils its object and marks it, as the operator's check does. */
  const damagedFile = async (content = newFile()) => {
    const blob = await storeReadableBlob(Readable.from([content]));
    await objects.objectFile(blob.object!).write(Buffer.alloc(content.length, 7));
    await markDamaged(content);
    return { content, blobId: blob.id, old: blob.object! };
  };
  /** A new copy that is written and read back, and that no row uses yet. */
  const newCopy = async (content: Buffer) => {
    const object = await objects.reserveObject(sql, bucket);
    return { object, digest: await objects.writeMailObject(object, Readable.from([content])) };
  };
  type Copy = Awaited<ReturnType<typeof newCopy>>;
  const publish = (copy: Copy) => sql.begin((tx) => objects.publishMailObject(tx, copy.object, copy.digest));
  const queued = async (...ids: string[]) => {
    const rows = await sql<{ id: string }[]>`SELECT object_id AS id FROM mail.object_cleanup`;
    return ids.map((id) => rows.some((row) => row.id === id));
  };
  const contentOf = async (blobId: string) => {
    const chunks: Uint8Array[] = [];
    for await (const chunk of createBlobReadable(blobId)) chunks.push(chunk);
    return Buffer.concat(chunks);
  };
  /** The row uses exactly `used`, which reads back as the file. Every other copy waits for its deletion. */
  const expectOneCopy = async (content: Buffer, used: objects.MailObject, others: objects.MailObject[]) => {
    const row = await fileRow(content);
    expect(row).toMatchObject({ object_id: used.id, copy_error: null });
    expect((await contentOf(row.id)).equals(content)).toBe(true);
    expect(await queued(used.id, ...others.map(({ id }) => id))).toEqual([false, ...others.map(() => true)]);
  };
  /** Runs `publish` up to its commit, and then `meanwhile`. `end` decides how the transaction ends. */
  const whilePublishing = async (copy: Copy, meanwhile: () => Promise<unknown>, end: "commit" | "crash" = "commit") => {
    const published = Promise.withResolvers<void>();
    const go = Promise.withResolvers<void>();
    const first = sql
      .begin(async (tx) => {
        const blob = await objects.publishMailObject(tx, copy.object, copy.digest);
        published.resolve();
        await go.promise;
        if (end === "crash") throw new Error("The process ended");
        return blob;
      })
      .catch((error: unknown) => {
        published.reject(error);
        return error;
      });
    await published.promise;
    try {
      await meanwhile();
    } finally {
      go.resolve();
    }
    return first;
  };
  /** Another statement of this database waits for a lock. Ends with the time limit of the test. */
  const someoneWaits = async () => {
    while (
      (
        await sql`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'
          AND query LIKE '%message_part_blobs%' AND pid <> pg_backend_pid()`
      ).length === 0
    )
      await Bun.sleep(5);
  };

  const downloaded = async (file: { blobId: string; total: number; chunkSize: number; chunkCount: number; object?: objects.MailObject }) =>
    Buffer.from(await new Response(createAttachmentStream({ ...file, start: 0, endExclusive: file.total })).bytes());

  test("a new message with the same file repairs it, and no message of the mailbox waits", async () => {
    const mailbox = await newMailbox();
    const { mailboxId } = mailbox;
    const file = newFile(100_000);
    const [older] = await arrive(mailbox, [withFile(file)]);
    await runJob(mailbox);
    expect(await messageState(older!)).toMatchObject(complete);
    const compactRaw = await contentOf(
      (
        await sql<{ id: string }[]>`
      SELECT source_blob_id AS id FROM mail.message_contents WHERE id = ${older!}::uuid`
      )[0]!.id,
    );
    // Without its complete original, the message needs the file for its download as well.
    expect((await makeCompact(older!)).parts).toBe(1);
    const [listed] = await sql<{ id: string }[]>`SELECT id FROM mail.attachments WHERE message_id = ${older!}::uuid`;
    const attachmentId = listed!.id;
    const shared = unwrap(
      await createPublicAttachmentLink({ context, mailboxId, sourceKind: "message", sourceId: older!, attachmentId, input: {} }),
    );
    const publicToken = new URL(shared.url).pathname.split("/").at(-1)!;
    const openShared = async () => {
      const { grantToken } = unwrap(await unlockPublicAttachmentLink(publicToken));
      return claimPublicAttachmentDownload({ publicToken, grantToken });
    };
    const params = { context, mailboxId, messageId: older! };

    const before = await fileRow(file);
    await objects.objectFile({ bucket, id: before.object_id }).write(Buffer.alloc(file.length, 7));
    await markDamaged(file);
    await expect(openAttachment({ ...params, attachmentId })).rejects.toMatchObject({ code: "MAIL_STORAGE_UNAVAILABLE" });
    expect(await openMessageSource(params)).toMatchObject({ ok: false, error: { code: "MESSAGE_SOURCE_UNBUILDABLE" } });
    expect(await openShared()).toMatchObject({ ok: false });

    const ids = await arrive(mailbox, [
      ...Array.from({ length: 22 }, (_, index) => ordinary(`Ordinary message ${index}`)),
      withFile(file, { ...text, body: "The same file again." }),
    ]);
    const jobs = await runJobs(mailbox, 30);
    const states = await Promise.all(ids.map(messageState));
    expect({ incomplete: await incomplete(mailbox), jobs }).toEqual({ incomplete: 0, jobs: 2 });
    for (const state of states) expect(state).toEqual({ ...complete, attempt: 1 });

    const after = await fileRow(file);
    expect(after.id).toBe(before.id);
    expect(after.object_id).not.toBe(before.object_id);
    await expectOneCopy(file, { bucket, id: after.object_id }, [{ bucket, id: before.object_id }]);
    // The older message has its file again, in every way that leads to it.
    expect((await downloaded(unwrap(await openAttachment({ ...params, attachmentId })))).equals(file)).toBe(true);
    expect((await downloaded(unwrap(await openShared()))).equals(file)).toBe(true);
    expect(unwrap(await openMessageSource(params)).total).toBe(compactRaw.length);
    const chunks: Uint8Array[] = [];
    for await (const chunk of (await openMessageSourceBytes(older!))!.read()) chunks.push(chunk);
    expect(Buffer.concat(chunks).equals(compactRaw)).toBe(true);
  }, 60_000);

  test("only the message whose new copy cannot be stored or checked counts an attempt", async () => {
    await coreSettings.set("storage.endpoint", front.url.origin);
    try {
      for (const [fault, refuse] of [
        ["unreadable", null],
        ["unstorable", 413],
        ["unstorable", 400],
      ] as const) {
        faults.refuse = refuse;
        const mailbox = await newMailbox();
        const ids = await arrive(mailbox, [ordinary("First"), ordinary(`This message is ${fault}`), ordinary("Last")]);
        expect(await runJob(mailbox)).toBeNull();
        expect(await Promise.all(ids.map(messageState))).toEqual([
          { ...complete, attempt: 1 },
          { status: "failed", attempt: 1, code: "MAIL_FILE_NOT_STORED" },
          { ...complete, attempt: 1 },
        ]);
      }
      // A file whose new copy reads back wrong stays marked and keeps its object.
      const content = Buffer.concat([Buffer.from("unreadable"), newFile()]);
      const blob = await storeReadableBlob(Readable.from(["unrelated"]));
      await sql`UPDATE mail.message_part_blobs SET content_hash = ${sha256(content)}, byte_length = ${content.length}, copy_error = 'integrity'
        WHERE id = ${blob.id}::uuid`;
      const copies = (await sql`SELECT 1 FROM mail.object_cleanup`).length;
      await expect(storeReadableBlob(Readable.from([content]))).rejects.toMatchObject({ code: "MAIL_FILE_NOT_STORED" });
      // Only the copy that failed waits for its deletion. The file that Mail stored to find out is gone.
      expect(await sql`SELECT 1 FROM mail.object_cleanup`).toHaveLength(copies + 1);
      expect(await fileRow(content)).toMatchObject({ object_id: blob.object!.id, copy_error: "integrity" });
      expect(await queued(blob.object!.id)).toEqual([false]);
      await sql`DELETE FROM mail.message_part_blobs WHERE id = ${blob.id}::uuid`;
      await objects.objectFile(blob.object!).delete();
    } finally {
      await coreSettings.set("storage.endpoint", direct);
    }
  }, 60_000);

  test("an almost full storage counts no attempt, and everything loads when there is space again", async () => {
    await coreSettings.set("storage.endpoint", front.url.origin);
    try {
      // Garage and MinIO refuse with different answers, and a storage that is broken cuts large files short.
      for (const full of ["403 AccessDenied", "400 XMinioAdminBucketQuotaExceeded", null]) {
        Object.assign(faults, { space: 15_000, full });
        const mailbox = await newMailbox();
        const [small, ...large] = await arrive(mailbox, [
          ordinary("This one fits"),
          ...Array.from({ length: 5 }, () => withFile(newFile(20_000))),
        ]);
        const waiting = await Promise.all(large.map(messageState));
        for (let job = 0; job < 6; job += 1) expect(await runJob(mailbox)).toBe("MAIL_STORAGE_UNAVAILABLE");
        expect(await Promise.all(large.map(messageState))).toEqual(waiting);
        Object.assign(faults, noFaults);
        expect(await runJob(mailbox)).toBeNull();
        for (const id of [small!, ...large]) expect(await messageState(id)).toEqual({ ...complete, attempt: 1 });
      }
      // A file that is sent in parts.
      Object.assign(faults, { space: 15 * 1024 * 1024, full: "403 AccessDenied" });
      const content = newFile(18 * 1024 * 1024);
      const store = () => storeReadableBlob(Readable.from([content]));
      await expect(store()).rejects.toMatchObject({ code: "MAIL_STORAGE_UNAVAILABLE" });
      Object.assign(faults, noFaults);
      expect((await store()).byteLength).toBe(content.length);
    } finally {
      await coreSettings.set("storage.endpoint", direct);
    }
  }, 60_000);

  test("a message with a file that is too large for the storage does not hold up the others", async () => {
    const tooLarge = async () => {
      const mailbox = await newMailbox();
      const ids = await arrive(mailbox, [ordinary("First"), withFile(newFile(20_000)), ordinary("Last")]);
      expect(await runJob(mailbox)).toBeNull();
      expect(await Promise.all(ids.map(messageState))).toEqual([
        { ...complete, attempt: 1 },
        { status: "failed", attempt: 1, code: "MAIL_FILE_NOT_STORED" },
        { ...complete, attempt: 1 },
      ]);
    };
    try {
      await coreSettings.set("storage.max_object_bytes", 15_000);
      await tooLarge();
      await coreSettings.set("storage.max_object_bytes", objects.MAIL_OBJECT_LIMIT);
      await coreSettings.set("storage.endpoint", front.url.origin);
      for (const full of ["413 TooLarge", "400 EntityTooLarge"]) {
        Object.assign(faults, { space: 15_000, full });
        await tooLarge();
      }
    } finally {
      await coreSettings.set("storage.max_object_bytes", objects.MAIL_OBJECT_LIMIT);
      await coreSettings.set("storage.endpoint", direct);
    }
  }, 60_000);

  test("while the storage is away, the mailbox waits and counts nothing, also with a marked file", async () => {
    const mailbox = await newMailbox();
    const { content, old } = await damagedFile();
    const ids = await arrive(mailbox, [ordinary("First"), withFile(content)]);
    const waiting = await Promise.all(ids.map(messageState));
    const unchanged = async () => {
      expect(await Promise.all(ids.map(messageState))).toEqual(waiting);
      expect(await fileRow(content)).toMatchObject({ object_id: old.id, copy_error: "integrity" });
    };
    try {
      await coreSettings.set("storage.endpoint", front.url.origin);
      // An outage, an overload, and a storage that refuses every file because of its keys or its bucket.
      for (const status of [500, 503, 429, 403, 404]) {
        faults.down = status;
        expect(await runJob(mailbox)).toBe("MAIL_STORAGE_UNAVAILABLE");
        await unchanged();
      }
      // A storage that answers and keeps no file.
      Object.assign(faults, { down: null, spoils: true });
      expect(await runJob(mailbox)).toBe("MAIL_STORAGE_UNAVAILABLE");
      await unchanged();
      // Nothing listens on this port.
      await coreSettings.set("storage.endpoint", "http://127.0.0.1:1");
      expect(await runJob(mailbox)).toBe("MAIL_STORAGE_UNAVAILABLE");
      await unchanged();
    } finally {
      await coreSettings.set("storage.endpoint", direct);
    }
    expect(await runJob(mailbox)).toBeNull();
    for (const id of ids) expect(await messageState(id)).toEqual({ ...complete, attempt: 1 });
    expect((await contentOf((await fileRow(content)).id)).equals(content)).toBe(true);
  }, 90_000);

  test("two copies at the same moment leave one in use", async () => {
    const { content, blobId, old } = await damagedFile();
    const [one, two] = [await newCopy(content), await newCopy(content)];
    let second: Promise<unknown> | undefined;
    const first = await whilePublishing(one, async () => {
      second = publish(two);
      await someoneWaits();
    });
    expect(first).toMatchObject({ id: blobId, object: one.object });
    expect(await second).toMatchObject({ id: blobId, object: one.object });
    await expectOneCopy(content, one.object, [two.object, old]);
  }, 30_000);

  test("a process that ends at any step leaves the old state or the new one", async () => {
    const { content, old } = await damagedFile();
    // After writing and reading back, before the switch.
    const abandoned = await newCopy(content);
    expect(await fileRow(content)).toMatchObject({ object_id: old.id, copy_error: "integrity" });
    expect(await queued(old.id, abandoned.object.id)).toEqual([false, true]);

    // In the switch, before its commit, while another message waits with its own copy.
    const [lost, next] = [await newCopy(content), await newCopy(content)];
    let second: Promise<unknown> | undefined;
    await whilePublishing(
      lost,
      async () => {
        second = publish(next);
        await someoneWaits();
      },
      "crash",
    );
    expect(await second).toMatchObject({ object: next.object });
    await expectOneCopy(content, next.object, [old, abandoned.object, lost.object]);

    // Right after the switch: the message comes again and finds the repaired file.
    const again = await newCopy(content);
    expect(await publish(again)).toMatchObject({ object: next.object });
    await expectOneCopy(content, next.object, [old, abandoned.object, lost.object, again.object]);
  }, 30_000);

  test("a file whose bytes are still in the database gets its first object and keeps its bytes", async () => {
    await markDamaged(early);
    const before = await fileRow(early);
    expect(before.object_id).toBeNull();
    const waiting = (await sql`SELECT 1 FROM mail.object_cleanup`).length;
    const { id, object } = await storeReadableBlob(Readable.from([early]));
    expect(id).toBe(before.id);
    await expectOneCopy(early, object!, []);
    expect(await sql`SELECT 1 FROM mail.object_cleanup`).toHaveLength(waiting);
    // With both copies, a damaged object changes and the bytes in the database stay.
    await markDamaged(early);
    const copy = await newCopy(early);
    expect(await publish(copy)).toMatchObject({ id, object: copy.object, chunkCount: 1 });
    await expectOneCopy(early, copy.object, [object!]);
    expect(
      await sql`SELECT 1 FROM mail.message_part_blobs blob JOIN mail.message_part_chunks chunk ON chunk.blob_id = blob.id
        WHERE blob.id = ${id}::uuid AND blob.database_copy`,
    ).toHaveLength(1);
  }, 30_000);

  test("a check that ends after the repair changes nothing about the new copy", async () => {
    // A check needs every file in object storage.
    await storeReadableBlob(Readable.from([early]));
    for (const result of ["damaged", "storage", "intact"] as const) {
      const { content, blobId, old } = await damagedFile();
      const copy = await newCopy(content);
      // The check takes the file that it has not seen for the longest time.
      await sql`UPDATE mail.message_part_blobs SET object_verified_at = '2020-01-01' WHERE id = ${blobId}::uuid`;
      expect(await controlMailTransfer("verify")).toBe(true);
      const late = spyOn(objects, "verifyMailObject").mockImplementationOnce(async (object, expected) => {
        expect(object).toEqual(old);
        expect((await fileRow(content)).copy_claim).not.toBeNull();
        await publish(copy);
        if (result === "damaged") throw Object.assign(new Error("Other bytes"), { code: "MAIL_BLOB_INCOMPLETE" });
        if (result === "storage") throw new Error("No answer");
        return { byteLength: expected.byteLength, contentHash: sha256(content) };
      });
      try {
        expect(await runMailTransferBatch({ limit: 1 })).toMatchObject({ files: 0, failed: false });
        expect(late).toHaveBeenCalledTimes(1);
      } finally {
        late.mockRestore();
      }
      await expectOneCopy(content, copy.object, [old]);
      expect((await fileRow(content)).copy_claim).toBeNull();
      // The check goes on with the other files and finds nothing wrong.
      while ((await sql`SELECT 1 FROM mail.object_transfer WHERE state = 'running'`).length > 0)
        expect((await runMailTransferBatch()).failed).toBe(false);
      await expectOneCopy(content, copy.object, [old]);
    }
  }, 60_000);

  test("the cleanup never takes a copy in use, and a copy that it took is not used", async () => {
    const { content, old } = await damagedFile();
    const overdue = (object: objects.MailObject) =>
      sql`UPDATE mail.object_cleanup SET due_at = now() - interval '1 hour' WHERE object_id = ${object.id}::uuid`;
    // The cleanup was faster than the message.
    const taken = await newCopy(content);
    await overdue(taken.object);
    expect(await objects.collectMailObjects()).toEqual({ removed: 1, failed: 0 });
    await expect(publish(taken)).rejects.toThrow("Mail object reservation expired");
    expect(await fileRow(content)).toMatchObject({ object_id: old.id, copy_error: "integrity" });
    expect(await queued(old.id)).toEqual([false]);

    const [copy, unused] = [await newCopy(content), await newCopy(content)];
    await overdue(unused.object);
    await whilePublishing(copy, async () => {
      expect(await objects.collectMailObjects()).toEqual({ removed: 1, failed: 0 });
    });
    expect(await objects.objectFile(unused.object).exists()).toBe(false);
    await expectOneCopy(content, copy.object, [old]);
    // The old object has the same time as every file that nobody uses any more.
    expect(
      await sql`SELECT 1 FROM mail.object_cleanup WHERE object_id = ${old.id}::uuid AND due_at - retired_at = interval '30 days'`,
    ).toHaveLength(1);
    expect(await objects.collectMailObjects()).toEqual({ removed: 0, failed: 0 });
    expect(await objects.objectFile(old).exists()).toBe(true);
    await overdue(old);
    expect(await objects.collectMailObjects()).toEqual({ removed: 1, failed: 0 });
    expect(await objects.objectFile(old).exists()).toBe(false);
    await expectOneCopy(content, copy.object, []);
  }, 30_000);

  test("a download that reads the old object ends with all its bytes", async () => {
    const content = newFile(3 * 1024 * 1024 + 5);
    const blob = await storeReadableBlob(Readable.from([content]));
    const reader = createBlobReadable(await getStoredBlob(blob.id));
    const chunks: Uint8Array[] = [];
    for await (const chunk of reader) {
      if (chunks.length === 0) {
        await markDamaged(content);
        await publish(await newCopy(content));
        expect((await getStoredBlob(blob.id)).object).not.toEqual(blob.object);
      }
      chunks.push(chunk);
    }
    expect(Buffer.concat(chunks).equals(content)).toBe(true);
  }, 30_000);

  test("a file without the mark keeps its object, its check and its other errors", async () => {
    const content = newFile();
    const { id, object } = await storeReadableBlob(Readable.from([content]));
    const claim = crypto.randomUUID();
    await sql`UPDATE mail.message_part_blobs SET copy_error = 'storage', copy_claim = ${claim}::uuid, copy_after = now() + interval '5 minutes'
      WHERE id = ${id}::uuid`;
    const copy = await newCopy(content);
    expect(await publish(copy)).toMatchObject({ id, object: object! });
    expect(await fileRow(content)).toEqual({ id, object_id: object!.id, copy_error: "storage", copy_claim: claim });
    expect(await queued(object!.id, copy.object.id)).toEqual([false, true]);
    await sql`UPDATE mail.message_part_blobs SET copy_error = NULL, copy_claim = NULL, copy_after = NULL WHERE id = ${id}::uuid`;
  }, 30_000);

  test("an attachment of a draft repairs the file too", async () => {
    const { content, old } = await damagedFile();
    const mailboxId = unwrap(await createMailbox(context, { name: "Drafts" })).id;
    const [sender] = await sql<{ id: string }[]>`
      INSERT INTO mail.sender_identities (short_id, mailbox_id, label, display_name, from_address, automation_policy, is_default, status)
      VALUES (${newShortId()}, ${mailboxId}::uuid, 'Writer', 'Writer', 'writer@example.test', 'disabled', true, 'verified') RETURNING id`;
    const draft = unwrap(
      await createDraft({
        context,
        mailboxId,
        input: {
          senderIdentityId: sender!.id,
          to: [{ address: "recipient@example.test" }],
          cc: [],
          bcc: [],
          subject: "File",
          body: "Attached",
          format: "plain",
          quoteSource: null,
        },
      }),
    );
    const upload = unwrap(
      await createDraftAttachmentUpload({
        context,
        mailboxId,
        draftId: draft.id,
        input: { filename: "plan.bin", contentType: "application/octet-stream", byteLength: content.length },
      }),
    );
    const target = { context, mailboxId, draftId: draft.id, uploadId: upload.id };
    unwrap(await appendDraftAttachmentUpload({ ...target, offset: 0, bytes: content }));
    expect(unwrap(await finalizeDraftAttachmentUpload({ ...target, expectedRevision: draft.revision })).attachments).toHaveLength(1);
    await expectOneCopy(content, { bucket, id: (await fileRow(content)).object_id }, [old]);
  }, 30_000);
});
