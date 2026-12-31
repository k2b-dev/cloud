import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { sql } from "@k2b/cloud";
import { useRegisteredTestApp } from "@k2b/cloud/services/identity/application.test-fixture";
import { withAdminOAuth } from "../../../../../../scripts/fixtures/admin-oauth";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import "../../../../../../scripts/fixtures/authorization-preload";
import { testShortId } from "../../../../../../scripts/fixtures/test-short-id";
import { installFirstPartyModules } from "../../../../cli/test/fixtures/first-party";
import { attachment, lines, multipart, noise, text } from "../../test/fixtures/built-messages";
import { makeCompact, storeCompactForm } from "../../test/fixtures/compact-message";
import { sha256, storedFile } from "../../test/fixtures/stored-files";
import routes from "../api";
import { MESSAGE_HYDRATION_ELIGIBILITY_QUERY } from "../message-repair-indexes";
import { grantMailboxAccess, withOneAccessRead } from "./access";
import type { MailRequestContext } from "./auth";
import { takeApart } from "./compact-source";
import { createMailbox } from "./mailboxes";
import * as blobs from "./message-blobs";
import { hydrateMessageFromSource } from "./message-hydration";
import { inspectMessage, openMessageSource, previewMessageSource, recheckMessageSource } from "./message-inspector";
import { openMessageSourceBytes } from "./message-source";
import { repairMailboxMessageTexts, repairMessageText } from "./message-text-repair";
import { createAttachmentStream, getMessage } from "./messages";

const MIB = 1024 * 1024;
const SENDER = "ada@sender.example";
const cliHome = await mkdtemp(join(tmpdir(), "cld-mail-source-"));
afterAll(() => rm(cliHome, { recursive: true, force: true }));

suiteFor(
  "database",
  "nats",
  "valkey",
)("reading the original of a message from either form", () => {
  useRegisteredTestApp("mail");
  let owner: MailRequestContext;
  let reader: MailRequestContext;
  let readerAccessId: string;
  let mailboxId: string;
  const refused = { ok: false, error: { code: "MESSAGE_SOURCE_UNBUILDABLE", status: 409 } };

  const createUser = async (name: string): Promise<MailRequestContext> => {
    const uid = `mail-source-${name}-${crypto.randomUUID()}`;
    const [user] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name)
      VALUES (${uid}, 'local', 'user', ${name}) RETURNING id`;
    if (!user) throw new Error("Missing fixture user");
    return {
      actor: {
        kind: "user",
        user: {
          id: user.id,
          uid,
          provider: "local",
          profile: "user",
          displayName: name,
          givenname: name,
          sn: "Test",
          mail: `${name}@receiver.example`,
          roles: ["user"],
          avatarHash: null,
          ipa: null,
          accountExpires: null,
          lastLoginLocal: null,
          memberofGroupIds: [],
          memberofGroup: [],
          manages: [],
          managesGroupIds: [],
        },
      },
      accessSubject: { type: "user", userId: user.id },
      requestId: uid,
    };
  };
  const addMessage = async (raw: Buffer, mailbox = mailboxId) => {
    const [message] = await sql<{ id: string; short_id: string }[]>`
      INSERT INTO mail.message_contents (short_id, mailbox_id, message_id, subject, internal_date, size_bytes, content_hash, hydration_status)
      VALUES (${testShortId()}, ${mailbox}::uuid, ${`<${crypto.randomUUID()}@sender.example>`}, 'Plan', ${new Date("2026-12-01T10:00:00Z")},
        ${raw.length}, ${sha256(Buffer.from(crypto.randomUUID()))}, 'headers') RETURNING id, short_id`;
    if (!message) throw new Error("Missing fixture message");
    await sql`INSERT INTO mail.message_addresses (message_id, role, position, email, normalized_email) VALUES (${message.id}::uuid, 'from', 0, ${SENDER}, ${SENDER})`;
    expect(await hydrateMessageFromSource({ messageId: message.id, source: Readable.from([raw]) })).toMatchObject({ status: "hydrated" });
    return { id: message.id, shortId: message.short_id };
  };
  /** A message with one large and one small attachment. Every seed gives other files. */
  const planned = (seed: number, size = 3 * MIB + 17) => {
    const files = [noise(size, seed), noise(20_000, seed + 1)];
    return { files, raw: multipart([text, ...files.map((file, index) => attachment(lines(file), "base64", `plan-${index}.bin`))]) };
  };
  const bytesOf = async (stream: AsyncIterable<Uint8Array>) => {
    const chunks: Uint8Array[] = [];
    for await (const chunk of stream) chunks.push(chunk);
    return Buffer.concat(chunks);
  };
  const open = async (messageId: string, context = reader) => {
    const opened = await openMessageSource({ context, mailboxId, messageId });
    if (!opened.ok) throw new Error(opened.error.message);
    return opened.data;
  };
  /** Downloads a range with the checks that the API makes before every block. */
  const download = async (
    messageId: string,
    range: { start?: number; endExclusive?: number } = {},
    beforeBlock?: () => Promise<unknown>,
  ) => {
    const { blobId, ...source } = await open(messageId);
    const { start = 0, endExclusive = source.total } = range;
    let blocks = 0;
    return createAttachmentStream({
      ...source,
      blobId,
      start,
      endExclusive,
      assertCurrentAccess: async (last) => {
        if (blocks++ > 0) await beforeBlock?.();
        await recheckMessageSource({ context: reader, mailboxId, messageId }, blobId, last);
      },
    });
  };
  /** What arrived before a download ended or broke off. */
  const receive = async (stream: ReadableStream<Uint8Array>) => {
    const chunks: Uint8Array[] = [];
    try {
      for await (const chunk of stream) chunks.push(chunk);
      return { bytes: Buffer.concat(chunks), error: null };
    } catch (error) {
      return { bytes: Buffer.concat(chunks), error: error as Error };
    }
  };
  /** Another content of the same length, as a disk or a person outside Mail could leave it. */
  const damageFile = (file: Buffer) => sql`
    UPDATE mail.message_part_chunks SET bytes = set_byte(bytes, octet_length(bytes) - 1, get_byte(bytes, octet_length(bytes) - 1) # 1)
    WHERE position = 0 AND blob_id = (SELECT id FROM mail.message_part_blobs WHERE content_hash = ${sha256(file)})`;

  beforeAll(async () => {
    owner = await createUser("owner");
    reader = await createUser("reader");
    const mailbox = await createMailbox(owner, { name: "Originals" });
    if (!mailbox.ok) throw new Error(mailbox.error.message);
    mailboxId = mailbox.data.id;
    const access = await grantMailboxAccess({
      context: owner,
      mailboxId,
      principal: { type: "user", userId: reader.accessSubject.type === "user" ? reader.accessSubject.userId : "" },
      permission: "read",
    });
    if (!access.ok) throw new Error(access.error.message);
    readerAccessId = access.data.id;
    // The Mail preload drops the whole database after this file.
  });

  test("inspector, preview, download and every range are the same for both forms", async () => {
    const { raw } = planned(1);
    const message = await addMessage(raw);
    const params = { context: reader, mailboxId, messageId: message.id };
    const readAll = async () => {
      const inspected = await inspectMessage(params);
      const preview = await previewMessageSource(params);
      const opened = await openMessageSource(params);
      if (!inspected.ok || !preview.ok || !opened.ok) throw new Error("The original cannot be read");
      const { total, contentHash, contentType, filename } = opened.data;
      const ranges = [
        [0, raw.length],
        [0, 1],
        [100, MIB],
        [MIB - 1, MIB + 1],
        [2 * MIB, raw.length],
        [raw.length - 1, raw.length],
      ] as const;
      for (const [start, endExclusive] of ranges) {
        const { bytes, error } = await receive(await download(message.id, { start, endExclusive }));
        expect(error).toBeNull();
        expect(bytes.equals(raw.subarray(start, endExclusive))).toBe(true);
      }
      return { inspected: inspected.data, preview: preview.data, opened: { total, contentHash, contentType, filename } };
    };
    const complete = await readAll();
    expect((await makeCompact(message.id)).parts).toBe(2);
    expect((await open(message.id)).blobId).toStartWith("compact:");
    const compact = await readAll();
    expect(compact).toEqual(complete);
    // Nothing can be cut out of this form, so it has several pieces and the first bytes hold only a part of the first one.
    const whole = await takeApart(storedFile(raw).read, new Map());
    expect(whole.pieces.length).toBeGreaterThan(2);
    await storeCompactForm(message.id, whole);
    expect(await readAll()).toEqual(complete);
    expect(compact.inspected.source).toEqual({ available: true, exact: true, byteLength: raw.length, contentHash: sha256(raw) });
    expect(compact.inspected.headers.find(({ name }) => name === "Subject")?.value).toBe("Plan");
    expect(compact.opened).toMatchObject({ total: raw.length, contentHash: sha256(raw), contentType: "message/rfc822" });
  }, 60_000);

  test("reads headers without the attachments, and a preview without the files after it", async () => {
    const { raw } = planned(3, 6 * MIB);
    const message = await addMessage(raw);
    await makeCompact(message.id);
    const reading = spyOn(blobs, "createBlobReadable");
    try {
      const source = await openMessageSourceBytes(message.id);
      await source?.prefix(2 * MIB, true);
      expect(reading).not.toHaveBeenCalled();
    } finally {
      reading.mockRestore();
    }
  });

  for (const read of [inspectMessage, previewMessageSource]) {
    test(`${read.name} denies access that was revoked while it read a compact form`, async () => {
      const message = await addMessage(planned(read === inspectMessage ? 5 : 7, 10_000).raw);
      await makeCompact(message.id);
      const files = blobs.messageAttachmentFiles;
      const reading = spyOn(blobs, "messageAttachmentFiles").mockImplementationOnce(async (id) => {
        await sql`UPDATE auth.access SET permission = 'none' WHERE id = ${readerAccessId}::uuid`;
        return files(id);
      });
      try {
        expect(await read({ context: withOneAccessRead(reader), mailboxId, messageId: message.id })).toMatchObject({
          ok: false,
          error: { status: 403 },
        });
        expect(reading).toHaveBeenCalledTimes(1);
      } finally {
        reading.mockRestore();
        await sql`UPDATE auth.access SET permission = 'read' WHERE id = ${readerAccessId}::uuid`;
      }
    });
  }

  for (const form of ["complete", "compact"]) {
    test(`a person without access, a revoked one and a security rule are refused (${form})`, async () => {
      const { raw } = planned(form === "compact" ? 11 : 9);
      const message = await addMessage(raw);
      if (form === "compact") await makeCompact(message.id);
      const params = { mailboxId, messageId: message.id };
      const stranger = await createUser("stranger");
      const reads = [inspectMessage, previewMessageSource, openMessageSource];
      for (const read of reads) expect((await read({ context: stranger, ...params })).ok).toBe(false);

      const revoked = await receive(
        await download(message.id, {}, () => sql`UPDATE auth.access SET permission = 'none' WHERE id = ${readerAccessId}::uuid`),
      );
      try {
        expect(revoked.error).toMatchObject({ code: "ACCESS_REVOKED" });
        expect(revoked.bytes.length).toBe(MIB);
        for (const read of reads) expect((await read({ context: reader, ...params })).ok).toBe(false);
      } finally {
        await sql`UPDATE auth.access SET permission = 'read' WHERE id = ${readerAccessId}::uuid`;
      }

      // The rule arrives during the download: its last block stays away.
      const ruled = await receive(
        await download(
          message.id,
          {},
          () => sql`INSERT INTO mail.security_policies (disposition, target, value) VALUES ('deny', 'sender_address', ${SENDER})
            ON CONFLICT DO NOTHING`,
        ),
      );
      try {
        expect(ruled.error).toMatchObject({ code: "ACCESS_REVOKED" });
        expect(ruled.bytes.length).toBeLessThan(raw.length);
        expect(await inspectMessage({ context: reader, ...params })).toMatchObject({ ok: true });
        for (const read of [previewMessageSource, openMessageSource])
          expect(await read({ context: reader, ...params })).toMatchObject({
            ok: false,
            error: { code: "ATTACHMENTS_BLOCKED", status: 403 },
          });
      } finally {
        await sql`DELETE FROM mail.security_policies WHERE value = ${SENDER}`;
      }
    }, 30_000);
  }

  // Marked as damaged and moved to object storage: see message-source-objects.integration.test.ts.
  const changes = {
    "the message is deleted": (id: string) => sql`DELETE FROM mail.message_contents WHERE id = ${id}::uuid`,
    "another original takes its place": async (id: string) => {
      const other = await blobs.storeReadableBlob(Readable.from([noise(1000, 91)]));
      await sql`UPDATE mail.message_contents SET source_blob_id = ${other.id}::uuid WHERE id = ${id}::uuid`;
    },
    "the original is gone": (id: string) =>
      sql.begin(async (tx) => {
        await tx`UPDATE mail.message_contents SET source_blob_id = NULL WHERE id = ${id}::uuid`;
        await tx`DELETE FROM mail.message_compact_sources WHERE message_id = ${id}::uuid`;
      }),
    "a stored file is incomplete": (id: string) => sql`UPDATE mail.message_part_blobs SET complete = false
      WHERE id IN (SELECT source_blob_id FROM mail.message_contents WHERE id = ${id}::uuid
        UNION SELECT blob_id FROM mail.attachments WHERE message_id = ${id}::uuid)`,
  };
  for (const [form, seed] of [
    ["complete", 41],
    ["compact", 61],
  ] as const) {
    test(`a running download stops before its next block when what it reads changes (${form})`, async () => {
      const removed = { "an attachment is gone": (id: string) => sql`DELETE FROM mail.attachments WHERE message_id = ${id}::uuid` };
      for (const [index, [name, change]] of Object.entries(form === "compact" ? { ...changes, ...removed } : changes).entries()) {
        const { raw } = planned(seed + index * 2);
        const message = await addMessage(raw);
        if (form === "compact") await makeCompact(message.id);
        let changed = false;
        const { bytes, error } = await receive(
          await download(message.id, {}, async () => {
            if (!changed) await change(message.id);
            changed = true;
          }),
        );
        expect({ name, error, received: bytes.length }).toMatchObject({ name, error: { code: "ACCESS_REVOKED" }, received: MIB });
      }
    }, 30_000);
  }

  test("the complete original counts while a message has both forms", async () => {
    const { raw } = planned(13, 10_000);
    const message = await addMessage(raw);
    await makeCompact(message.id, { keepComplete: true });
    const [stored] = await sql<
      { source_blob_id: string }[]
    >`SELECT source_blob_id FROM mail.message_contents WHERE id = ${message.id}::uuid`;
    expect((await open(message.id)).blobId).toBe(stored!.source_blob_id);
    await sql`UPDATE mail.message_contents SET source_blob_id = NULL WHERE id = ${message.id}::uuid`;
    expect((await open(message.id)).blobId).toBe(`compact:${sha256(raw)}`);
  });

  test("a form that names a file of another message or mailbox is refused, although Mail stores that file", async () => {
    const other = await createMailbox(owner, { name: "Other mailbox" });
    if (!other.ok) throw new Error(other.error.message);
    const secret = planned(15, 40_000);
    const elsewhere = await addMessage(secret.raw, other.data.id);
    const neighbour = await addMessage(planned(17, 40_000).raw);
    const message = await addMessage(multipart([text]));
    // Exactly the form that the other message would have, with a hash that fits: only the owner of the file is wrong.
    const forged = await takeApart(
      async function* () {
        yield secret.raw;
      },
      new Map(secret.files.map((file) => [sha256(file), storedFile(file)])),
    );
    expect(forged.parts).toBe(2);
    await storeCompactForm(message.id, forged);
    await sql`UPDATE mail.message_contents SET source_hash = ${forged.sha256} WHERE id = ${message.id}::uuid`;
    const params = { context: reader, mailboxId, messageId: message.id };
    const expectRefused = async () => {
      expect(await openMessageSource(params)).toMatchObject(refused);
      expect(await previewMessageSource(params)).toMatchObject(refused);
      const source = await openMessageSourceBytes(message.id);
      await expect(bytesOf(source!.read())).rejects.toMatchObject({ code: "MESSAGE_SOURCE_UNBUILDABLE" });
    };
    await expectRefused();
    // Nor does it help when a second message of the same mailbox has the file.
    await sql`UPDATE mail.attachments SET blob_id = (SELECT id FROM mail.message_part_blobs WHERE content_hash = ${sha256(secret.files[0]!)})
      WHERE message_id = ${neighbour.id}::uuid`;
    await expectRefused();
    expect((await openMessageSource({ context: owner, mailboxId: other.data.id, messageId: elsewhere.id })).ok).toBe(true);
  });

  test("a form of another original is refused", async () => {
    const message = await addMessage(planned(19, 10_000).raw);
    await makeCompact(message.id);
    await sql`UPDATE mail.message_contents SET source_hash = ${"0".repeat(64)} WHERE id = ${message.id}::uuid`;
    expect(await openMessageSource({ context: reader, mailboxId, messageId: message.id })).toMatchObject(refused);
  });

  test("without one of its files, the original is refused and everything else stays readable", async () => {
    const { raw, files } = planned(21, 50_000);
    const message = await addMessage(raw);
    await makeCompact(message.id);
    await sql`DELETE FROM mail.attachments WHERE message_id = ${message.id}::uuid
      AND blob_id = (SELECT id FROM mail.message_part_blobs WHERE content_hash = ${sha256(files[1]!)})`;
    const params = { context: reader, mailboxId, messageId: message.id };
    expect(await openMessageSource(params)).toMatchObject(refused);
    expect(await previewMessageSource(params)).toMatchObject(refused);
    const inspected = await inspectMessage(params);
    if (!inspected.ok) throw new Error(inspected.error.message);
    expect(inspected.data.source).toEqual({
      available: false,
      exact: false,
      byteLength: raw.length,
      contentHash: sha256(raw),
      unbuildable: true,
    });
    expect(inspected.data.headers.find(({ name }) => name === "Subject")?.value).toBe("Plan");
    expect(await getMessage(params)).toMatchObject({ ok: true, data: { hydrationStatus: "complete" } });
    const read = await getMessage(params);
    expect(read.ok && read.data.plainText).toContain("the plan is attached.");
  });

  test("a download breaks off when a file was changed, also when it goes on after a break", async () => {
    const { raw, files } = planned(23);
    const message = await addMessage(raw);
    await makeCompact(message.id);
    await damageFile(files[1]!);
    const broken = await receive(await download(message.id));
    expect(broken.error?.message).toContain("cannot be built");
    // The last block never leaves, so what arrived is shorter than the length that the answer named.
    expect(broken.bytes.length).toBe(Math.floor(raw.length / MIB) * MIB);
    const resumed = await receive(await download(message.id, { start: broken.bytes.length }));
    expect(resumed.error?.message).toContain("cannot be built");
    expect(resumed.bytes.length).toBe(0);
  }, 30_000);

  test("repairs a missing text from a compact form, and says so when it cannot", async () => {
    const { files } = planned(25, 50_000);
    const html = { headers: ["Content-Type: text/html; charset=utf-8"], body: "<p>The plan is attached.</p>" };
    const source = multipart([html, attachment(lines(files[0]!))]);
    const message = await addMessage(source);
    await makeCompact(message.id);
    const legacy = () =>
      sql`UPDATE mail.message_contents SET plain_text = NULL, hydration_status = 'complete', hydration_error_code = NULL
        WHERE id = ${message.id}::uuid`;
    const eligible = async () => (await sql.unsafe<{ exists: boolean }[]>(MESSAGE_HYDRATION_ELIGIBILITY_QUERY, [mailboxId]))[0]?.exists;
    const textOf = async () => {
      const read = await getMessage({ context: reader, mailboxId, messageId: message.id });
      if (!read.ok) throw new Error(read.error.message);
      return read.data;
    };
    await legacy();
    expect(await eligible()).toBe(true);
    expect(await repairMessageText({ messageId: message.id })).toBe("repaired");
    expect((await textOf()).plainText).toContain("The plan is attached.");
    expect(await eligible()).toBe(false);

    await sql`DELETE FROM mail.attachments WHERE message_id = ${message.id}::uuid`;
    await legacy();
    expect(await repairMessageText({ messageId: message.id })).toBe("failed");
    expect(await textOf()).toMatchObject({ hydrationStatus: "complete", hydrationErrorCode: "MIME_TEXT_REPAIR_FAILED" });
    // Without any original there is nothing to repair from.
    await legacy();
    await sql`DELETE FROM mail.message_compact_sources WHERE message_id = ${message.id}::uuid`;
    expect(await eligible()).toBe(false);
    expect(await repairMessageText({ messageId: message.id })).not.toBe("repaired");
  });

  test("a deleted message takes its compact form along", async () => {
    const message = await addMessage(planned(27, 10_000).raw);
    await makeCompact(message.id);
    const pieces = async () =>
      (
        await sql<
          { count: number }[]
        >`SELECT count(*)::int AS count FROM mail.message_compact_sources WHERE message_id = ${message.id}::uuid`
      )[0]?.count;
    expect(await pieces()).toBe(1);
    await sql`DELETE FROM mail.message_contents WHERE id = ${message.id}::uuid`;
    expect(await pieces()).toBe(0);
  });

  test(
    "a fetch, curl and cld never keep a file that broke off",
    () =>
      withAdminOAuth(
        async ({ userId, readHeaders }) => {
          const access = await grantMailboxAccess({
            context: owner,
            mailboxId,
            principal: { type: "user", userId },
            permission: "read",
          });
          if (!access.ok) throw new Error(access.error.message);
          const [mailbox] = await sql<{ short_id: string }[]>`SELECT short_id FROM mail.mailboxes WHERE id = ${mailboxId}::uuid`;
          const { raw, files } = planned(29);
          const message = await addMessage(raw);
          await makeCompact(message.id);
          await installFirstPartyModules(cliHome, ["mail"]);
          const server = Bun.serve({
            hostname: "127.0.0.1",
            port: 0,
            fetch: (request) => {
              const url = new URL(request.url);
              url.pathname = url.pathname.replace(/^\/api\/mail/, "");
              return routes.fetch(new Request(url, request));
            },
          });
          const origin = `http://127.0.0.1:${server.port}`;
          const url = `${origin}/api/mail/mailboxes/${mailbox!.short_id}/messages/${message.shortId}/source`;
          const run = async (cmd: string[]) => {
            const child = Bun.spawn({
              cmd,
              cwd: cliHome,
              env: { ...process.env, CLD_LOCALE: "en", HOME: cliHome, XDG_CONFIG_HOME: cliHome },
              stdin: "ignore",
              stdout: "pipe",
              stderr: "pipe",
            });
            const [code, stdout, stderr] = await Promise.all([
              child.exited,
              new Response(child.stdout).text(),
              new Response(child.stderr).text(),
            ]);
            return { code, output: stdout + stderr };
          };
          const token = readHeaders.authorization!.replace("Bearer ", "");
          const cld = (out: string) =>
            run([
              process.execPath,
              "run",
              new URL("../../../../cli/src/index.ts", import.meta.url).pathname,
              "--server",
              origin,
              "--token",
              token,
              "mail",
              "message",
              "source",
              message.shortId,
              "--mailbox",
              mailbox!.short_id,
              "--out",
              join(cliHome, out),
            ]);
          const curl = (out: string) =>
            run(["curl", "--silent", "--show-error", "-H", `authorization: ${readHeaders.authorization}`, "-o", join(cliHome, out), url]);
          try {
            expect(await cld("whole.eml")).toMatchObject({ code: 0 });
            expect((await readFile(join(cliHome, "whole.eml"))).equals(raw)).toBe(true);

            await damageFile(files[0]!);
            const response = await fetch(url, { headers: readHeaders });
            expect(response.status).toBe(200);
            // The status is sent already. Only a reset connection tells the other side that the file is not complete.
            await expect(response.arrayBuffer()).rejects.toThrow("closed unexpectedly");
            // 18: the body ended too early. 56: the connection was reset.
            expect([18, 56]).toContain((await curl("curl.eml")).code);
            expect((await cld("broken.eml")).code).not.toBe(0);
            expect((await readdir(cliHome)).filter((name) => name.startsWith("broken"))).toEqual([]);

            await sql`DELETE FROM mail.attachments WHERE message_id = ${message.id}::uuid`;
            const missing = await fetch(url, { headers: readHeaders });
            expect(missing.status).toBe(409);
            expect(await missing.json()).toMatchObject({ code: "MESSAGE_SOURCE_UNBUILDABLE" });
            const explained = await cld("missing.eml");
            expect(explained.code).not.toBe(0);
            expect(explained.output).toContain("cannot be built");
            const localized = await fetch(url, { headers: { ...readHeaders, "accept-language": "de" } });
            expect(JSON.stringify(await localized.json())).toContain("Original");
          } finally {
            await server.stop(true);
          }
        },
        { admin: false },
      ),
    120_000,
  );

  test("a mailbox repair finds messages that have only a compact form", async () => {
    const mailbox = await createMailbox(owner, { name: "Compact texts" });
    if (!mailbox.ok) throw new Error(mailbox.error.message);
    const html = { headers: ["Content-Type: text/html; charset=utf-8"], body: "<p>Only as a page.</p>" };
    const message = await addMessage(multipart([html]), mailbox.data.id);
    await makeCompact(message.id);
    await sql`UPDATE mail.message_contents SET plain_text = NULL WHERE id = ${message.id}::uuid`;
    await repairMailboxMessageTexts({ mailboxId: mailbox.data.id, heartbeat: async () => undefined });
    const [row] = await sql<{ plain_text: string }[]>`SELECT plain_text FROM mail.message_contents WHERE id = ${message.id}::uuid`;
    expect(row?.plain_text).toContain("Only as a page.");
  });
});
