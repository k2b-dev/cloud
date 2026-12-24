import { expect, spyOn, test } from "bun:test";
import { Readable } from "node:stream";
import { sql } from "@k2b/cloud";
import { accounts, coreSettings } from "@k2b/cloud/services";
import { unwrap } from "@k2b/stdlib";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { useMailObjectStore } from "../../test/fixtures/mail-object-store";
import { logoPng } from "../../test/mailbox-logo-fixtures";
import * as objects from "./blob-objects";
import { objectFile } from "./blob-objects";
import { controlMailTransfer, runMailTransferBatch } from "./blob-transfer";
import { getMailboxComposeLogo, updateMailboxComposeLogo } from "./compose-templates";
import { createMailbox } from "./mailboxes";
import { getStoredBlob, readStoredBlobPrefix, storeReadableBlob } from "./message-blobs";
import { inspectMailObjects, manageMailObjects } from "./storage-admin";

suiteFor(
  "s3",
  "database",
  "nats",
  "valkey",
)("Copy and verify Mail files", () => {
  const bucket = useMailObjectStore();
  const state = async () => (await sql<{ state: string }[]>`SELECT state FROM mail.object_transfer`)[0]?.state;

  test("a bounded copy recovers after repair and verification quarantines missing or damaged objects", async () => {
    expect(await controlMailTransfer("copy")).toBe(false);
    const [row] = await sql<
      { id: string }[]
    >`INSERT INTO auth.users(uid,provider,profile,display_name) VALUES(${"mail-move-" + crypto.randomUUID()},'local','user','Test') RETURNING id`;
    const user = await accounts.users.get({ id: row!.id });
    if (!user) throw new Error("Missing test user");
    const context = { actor: { kind: "user" as const, user }, accessSubject: { type: "user" as const, userId: user.id } };
    const mailboxId = unwrap(await createMailbox(context, { name: "Legacy files" })).id;
    const logo = unwrap(await updateMailboxComposeLogo({ context, mailboxId, input: { content: logoPng().toString("base64") } }));
    const one = await storeReadableBlob(Readable.from(["first"]));
    const two = await storeReadableBlob(Readable.from([Buffer.alloc(1_048_579, 23)]));
    const empty = await storeReadableBlob(Readable.from([]));
    const [count] = await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM mail.outbox_submissions`;
    expect(await inspectMailObjects(context)).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    expect(await manageMailObjects(context, { operation: "activate", bucket, writersDrained: true })).toMatchObject({
      ok: false,
      error: { code: "FORBIDDEN" },
    });
    const [adminRow] = await sql<
      { id: string }[]
    >`INSERT INTO auth.users(uid,provider,profile,display_name,admin) VALUES(${"mail-admin-" + crypto.randomUUID()},'local','user','Test',true) RETURNING id`;
    const admin = await accounts.users.get({ id: adminRow!.id });
    if (!admin) throw new Error("Missing test admin");
    const operator = { actor: { kind: "user" as const, user: admin }, accessSubject: { type: "user" as const, userId: admin.id } };
    const check = unwrap(await manageMailObjects(operator, { operation: "check" }));
    expect(check).toMatchObject({ bucket, activeBucket: null, databaseOnly: 3, pendingLogos: 1, copyErrors: 0, supported: true });
    expect(await manageMailObjects(operator, { operation: "activate", bucket: crypto.randomUUID(), writersDrained: true })).toMatchObject({
      ok: false,
      error: { code: "CONFLICT" },
    });
    expect(unwrap(await manageMailObjects(operator, { operation: "activate", bucket, writersDrained: true })).activeBucket).toBe(bucket);
    expect(await controlMailTransfer("verify")).toBe(false);
    expect(await controlMailTransfer("copy")).toBe(true);
    expect(await controlMailTransfer("copy")).toBe(false);
    expect(await controlMailTransfer("pause")).toBe(true);
    expect((await runMailTransferBatch()).files).toBe(0);
    expect(await controlMailTransfer("resume")).toBe(true);
    await sql`UPDATE mail.message_part_blobs SET copy_claim=gen_random_uuid(),copy_after=now()+interval '1 hour' WHERE id=${one.id}::uuid`;
    await sql`DELETE FROM mail.message_part_chunks WHERE blob_id=${two.id}::uuid AND position=1`;
    const attempt = await runMailTransferBatch();
    expect(attempt.failed).toBe(true);
    expect(await state()).toBe("failed");
    expect(
      await sql`SELECT 1 FROM mail.message_part_blobs WHERE id=${two.id}::uuid AND copy_error='integrity' AND object_id IS NULL AND database_copy`,
    ).toHaveLength(1);
    expect((await getStoredBlob(one.id)).object).toBeUndefined();
    await sql`INSERT INTO mail.message_part_chunks(blob_id,position,bytes) VALUES(${two.id}::uuid,1,${Buffer.alloc(3, 23)})`;
    await sql`UPDATE mail.message_part_blobs SET copy_after=now()-interval '1 second' WHERE id=${one.id}::uuid`;
    expect(await controlMailTransfer("resume")).toBe(true);
    expect(await runMailTransferBatch({ limit: 1 })).toMatchObject({ files: 1, failed: false });
    expect(await state()).toBe("running");
    const workers = await Promise.all([runMailTransferBatch(), runMailTransferBatch()]);
    expect(workers.every((w) => !w.failed)).toBe(true);
    await runMailTransferBatch();
    expect(await state()).toBe("complete");
    for (const blob of [one, two, empty]) {
      const stored = await getStoredBlob(blob.id);
      expect(stored.contentHash).toBe(blob.contentHash);
      expect(stored.object).toBeDefined();
      expect(await sql`SELECT 1 FROM mail.message_part_chunks WHERE blob_id=${blob.id}::uuid`).toHaveLength(blob.chunkCount);
    }
    expect(unwrap(await getMailboxComposeLogo(context, mailboxId))).toEqual(logo);
    expect(
      await sql`SELECT 1 FROM mail.mailbox_logo_versions WHERE mailbox_id=${mailboxId}::uuid AND content IS NOT NULL AND blob_id IS NOT NULL`,
    ).toHaveLength(1);
    expect(await controlMailTransfer("copy")).toBe(true);
    expect((await runMailTransferBatch()).files).toBe(0);
    const object = (await getStoredBlob(one.id)).object!;
    const file = objectFile(object);
    // A lower storage budget prevents verification, but proves nothing about the bytes.
    await coreSettings.set("storage.max_object_bytes", 1);
    try {
      expect(await controlMailTransfer("verify")).toBe(true);
      expect((await runMailTransferBatch()).failed).toBe(true);
      expect(unwrap(await inspectMailObjects(operator))).toMatchObject({ copyErrors: 1, integrityErrors: 0 });
      expect((await getStoredBlob(one.id)).object).toEqual(object);
    } finally {
      await coreSettings.set("storage.max_object_bytes", objects.MAIL_OBJECT_LIMIT);
    }
    expect(await controlMailTransfer("resume")).toBe(true);
    expect((await runMailTransferBatch()).failed).toBe(false);
    expect(await state()).toBe("complete");
    const backup = await file.bytes();
    // Bad digest, over budget before the digest is ready, truncated or missing at open:
    // no key is usable again before a successful independent verification.
    for (const damaged of ["wrong", "first extra", "fir", null]) {
      if (damaged === null) await file.delete();
      else await file.write(damaged);
      expect(await controlMailTransfer("verify")).toBe(true);
      expect((await runMailTransferBatch()).failed).toBe(true);
      expect(await state()).toBe("failed");
      expect(unwrap(await inspectMailObjects(operator))).toMatchObject({
        copyErrors: 1,
        integrityErrors: 1,
        run: { operation: "verify", state: "failed" },
      });
      // A verified duplicate of the original bytes must not unquarantine
      // a damaged key or let new consumers attach to it.
      await expect(getStoredBlob(one.id)).rejects.toMatchObject({ code: "MAIL_STORAGE_UNAVAILABLE" });
      await expect(storeReadableBlob(Readable.from(["first"]))).rejects.toMatchObject({ code: "MAIL_STORAGE_UNAVAILABLE" });
      expect(unwrap(await inspectMailObjects(operator))).toMatchObject({ integrityErrors: 1 });
      await file.write(backup);
      expect(await controlMailTransfer("resume")).toBe(true);
      expect((await runMailTransferBatch()).failed).toBe(false);
      expect(await state()).toBe("complete");
      expect(Buffer.from((await readStoredBlobPrefix(one.id, 5)).bytes).toString()).toBe("first");
      expect(unwrap(await inspectMailObjects(operator))).toMatchObject({
        databaseOnly: 0,
        both: 3,
        objectsOnly: 1,
        copyErrors: 0,
        pendingLogos: 0,
        run: { operation: "verify", state: "complete", remaining: 0 },
      });
    }
    // An in-flight worker receives an error after another operator has
    // paused and resumed its run. The newer run must remain in charge.
    expect(await controlMailTransfer("verify")).toBe(true);
    const late = spyOn(objects, "verifyMailObject").mockImplementationOnce(async () => {
      await controlMailTransfer("pause");
      await controlMailTransfer("resume");
      throw new Error("interrupted read");
    });
    try {
      expect(await runMailTransferBatch({ limit: 1 })).toMatchObject({ files: 0, failed: false });
      expect(late).toHaveBeenCalledTimes(1);
    } finally {
      late.mockRestore();
    }
    expect(await state()).toBe("running");
    expect(unwrap(await inspectMailObjects(operator))).toMatchObject({ copyErrors: 0 });
    expect((await runMailTransferBatch()).files).toBe(4);
    expect(await state()).toBe("complete");
    await sql`UPDATE auth.users SET admin=false WHERE id=${admin.id}::uuid`;
    expect(await manageMailObjects(operator, { operation: "copy" })).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    expect(await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM mail.outbox_submissions`).toEqual([count!]);
  }, 90000);
});
