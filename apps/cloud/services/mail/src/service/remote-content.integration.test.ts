import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { newShortId } from "../lib/short-id";
import { grantMailboxAccess, revokeMailboxAccess, withOneAccessRead } from "./access";
import type { MailRequestContext } from "./auth";
import { createMailbox } from "./mailboxes";
import {
  __test,
  createRemoteContentRule,
  deleteRemoteContentRule,
  listRemoteContentRules,
  loadRemoteImage,
  resolveMessagesRemoteContent,
} from "./remote-content";

const suite = suiteFor("database", "nats");

const contextFor = (user: { id: string; uid: string }): MailRequestContext => ({
  actor: {
    kind: "user",
    user: {
      id: user.id,
      uid: user.uid,
      provider: "local",
      profile: "user",
      displayName: user.uid,
      givenName: user.uid,
      sn: "Test",
      mail: `${user.uid}@example.com`,
      roles: ["user"],
      memberofGroupIds: [],
      memberofGroups: [],
    } as never,
  },
  accessSubject: { type: "user", userId: user.id },
  requestId: `mail-remote-content-${user.uid}`,
});

suite("mail remote content rules", () => {
  const userIds: string[] = [];
  const accessIds: string[] = [];
  let mailboxId = "";
  let ownerContext: MailRequestContext;
  let readerContext: MailRequestContext;
  let outsiderContext: MailRequestContext;

  beforeAll(async () => {
    const suffix = crypto.randomUUID().slice(0, 8);
    const createUser = async (role: string) => {
      const uid = `mail-remote-content-${role}-${suffix}`;
      const [row] = await sql<{ id: string }[]>`
        INSERT INTO auth.users (uid, provider, profile, display_name, admin)
        VALUES (${uid}, 'local', 'user', ${uid}, false)
        RETURNING id
      `;
      if (!row) throw new Error(`Failed to create ${role} user`);
      userIds.push(row.id);
      return { id: row.id, uid };
    };
    const owner = await createUser("owner");
    const reader = await createUser("reader");
    const outsider = await createUser("outsider");
    ownerContext = contextFor(owner);
    readerContext = contextFor(reader);
    outsiderContext = contextFor(outsider);

    const mailbox = await createMailbox(ownerContext, { name: `Remote content ${suffix}` });
    if (!mailbox.ok) throw new Error(mailbox.error.message);
    mailboxId = mailbox.data.id;
    const access = await grantMailboxAccess({
      context: ownerContext,
      mailboxId,
      principal: { type: "user", userId: reader.id },
      permission: "read",
    });
    if (!access.ok) throw new Error(access.error.message);
    accessIds.push(access.data.id);
  });

  afterAll(async () => {
    if (mailboxId) {
      const mailboxAccess = await sql<{ access_id: string }[]>`
        SELECT access_id FROM mail.mailbox_access WHERE mailbox_id = ${mailboxId}::uuid
      `;
      accessIds.push(...mailboxAccess.map((row) => row.access_id));
      await sql`DELETE FROM mail.mailboxes WHERE id = ${mailboxId}::uuid`;
    }
    if (accessIds.length > 0) {
      await sql`DELETE FROM auth.access WHERE id IN (SELECT value::uuid FROM jsonb_array_elements_text(${[...new Set(accessIds)]}::jsonb))`;
    }
    if (userIds.length > 0) {
      await sql`DELETE FROM auth.users WHERE id IN (SELECT value::uuid FROM jsonb_array_elements_text(${userIds}::jsonb))`;
    }
  });

  test("rule writes use the original mailbox and recheck a warmed grant on the transaction", async () => {
    const context = withOneAccessRead(readerContext);
    const params = { context, mailboxId, input: { scope: "domain" as const, value: "example.org" } };
    const pending = createRemoteContentRule(params);
    params.mailboxId = crypto.randomUUID();
    const result = await pending;
    if (!result.ok) throw new Error(result.error.message);
    expect(result.data.mailboxId).toBe(mailboxId);
    const ruleId = result.data.id;
    try {
      await sql`UPDATE auth.access SET permission='none' WHERE id=${accessIds[0]}::uuid`;
      expect(await createRemoteContentRule({ ...params, mailboxId })).toMatchObject({ ok: false, error: { status: 403 } });
      expect(await deleteRemoteContentRule({ context, mailboxId, ruleId })).toMatchObject({ ok: false, error: { status: 403 } });
    } finally {
      await sql`UPDATE auth.access SET permission='read' WHERE id=${accessIds[0]}::uuid`;
    }
    const removal = { context, mailboxId, ruleId };
    const deleting = deleteRemoteContentRule(removal);
    removal.mailboxId = crypto.randomUUID();
    expect(await deleting).toMatchObject({ ok: true, data: { id: ruleId } });
  });

  test("scopes rules to the current principal while allowing read collaborators", async () => {
    const created = await createRemoteContentRule({
      context: readerContext,
      mailboxId,
      input: { scope: "sender", value: " Sender@Example.com " },
    });
    expect(created.ok).toBeTrue();
    if (!created.ok) return;
    expect(created.data.value).toBe("sender@example.com");

    const repeated = await createRemoteContentRule({
      context: readerContext,
      mailboxId,
      input: { scope: "sender", value: "sender@example.com" },
    });
    expect(repeated.ok && repeated.data.id).toBe(created.data.id);

    const readerRules = await listRemoteContentRules(readerContext, mailboxId);
    const ownerRules = await listRemoteContentRules(ownerContext, mailboxId);
    const outsiderRules = await listRemoteContentRules(outsiderContext, mailboxId);
    expect(readerRules.ok && readerRules.data.map((rule) => rule.id)).toEqual([created.data.id]);
    expect(ownerRules.ok && ownerRules.data).toEqual([]);
    expect(outsiderRules.ok).toBeFalse();

    const message = { id: crypto.randomUUID(), from: [{ address: "sender@example.com" }] };
    const readerMetadata = await resolveMessagesRemoteContent({ context: readerContext, mailboxId, messages: [message] });
    const ownerMetadata = await resolveMessagesRemoteContent({ context: ownerContext, mailboxId, messages: [message] });
    expect(readerMetadata.ok && readerMetadata.data.get(message.id)?.allowedByRule).toBeTrue();
    expect(ownerMetadata.ok && ownerMetadata.data.get(message.id)?.allowedByRule).toBeFalse();
    // The reader sees the rule that allows the images, to revoke it in place; the owner never sees another reader's rule.
    expect(readerMetadata.ok && readerMetadata.data.get(message.id)?.allowRules).toEqual([
      { id: created.data.id, scope: "sender", value: "sender@example.com" },
    ]);
    expect(ownerMetadata.ok && ownerMetadata.data.get(message.id)?.allowRules).toEqual([]);
    expect((await resolveMessagesRemoteContent({ context: outsiderContext, mailboxId, messages: [message] })).ok).toBeFalse();

    expect((await deleteRemoteContentRule({ context: ownerContext, mailboxId, ruleId: created.data.id })).ok).toBeFalse();
    expect((await deleteRemoteContentRule({ context: readerContext, mailboxId, ruleId: created.data.id })).ok).toBeTrue();

    const readerAccessId = accessIds[0];
    if (!readerAccessId) throw new Error("Reader access id is missing");
    expect((await revokeMailboxAccess({ context: ownerContext, mailboxId, accessId: readerAccessId })).ok).toBeTrue();
    expect((await listRemoteContentRules(readerContext, mailboxId)).ok).toBeFalse();
  });

  test("an image fetched while the grant is revoked never reaches the reader", async () => {
    const messageId = crypto.randomUUID();
    const imageId = crypto.randomUUID();
    await sql`INSERT INTO mail.message_contents(short_id,id,mailbox_id,subject,normalized_subject,internal_date,size_bytes,content_hash,hydration_status)
      VALUES (${newShortId()},${messageId}::uuid,${mailboxId}::uuid,'Image','image','2026-09-10T00:00:00Z',1,${"a".repeat(64)},'complete')`;
    await sql`INSERT INTO mail.message_remote_images(id,message_id,position,source_url,source_host)
      VALUES(${imageId}::uuid,${messageId}::uuid,0,'https://images.example/image.gif','images.example')`;
    const grant = await grantMailboxAccess({
      context: ownerContext,
      mailboxId,
      principal: outsiderContext.accessSubject,
      permission: "read",
    });
    if (!grant.ok) throw new Error(grant.error.message);
    accessIds.push(grant.data.id);
    const fetchImage = spyOn(__test, "requestRemoteImage").mockImplementationOnce(async () => {
      await sql`DELETE FROM mail.mailbox_access WHERE access_id=${grant.data.id}::uuid`;
      return { bytes: new TextEncoder().encode("GIF89a"), contentType: "image/gif" };
    });
    try {
      expect(await loadRemoteImage({ context: withOneAccessRead(outsiderContext), mailboxId, messageId, imageId })).toMatchObject({
        ok: false,
        error: { status: 403 },
      });
      expect(fetchImage).toHaveBeenCalledTimes(1);
    } finally {
      fetchImage.mockRestore();
    }
  });

  test("checks mailbox access before resolving a remote image and blocks private targets", async () => {
    const messageId = crypto.randomUUID();
    const imageId = crypto.randomUUID();
    await sql`
      INSERT INTO mail.message_contents (short_id,
        id, mailbox_id, subject, normalized_subject, internal_date, size_bytes, content_hash, hydration_status
      ) VALUES (${newShortId()},
        ${messageId}::uuid, ${mailboxId}::uuid, 'Remote image', 'remote image', now(), 1,
        ${crypto.randomUUID().replaceAll("-", "").padEnd(64, "0")}, 'complete'
      )
    `;
    await sql`
      INSERT INTO mail.message_remote_images (id, message_id, position, source_url, source_host)
      VALUES (${imageId}::uuid, ${messageId}::uuid, 0, 'http://127.0.0.1/tracker.png', '127.0.0.1')
    `;

    const outsider = await loadRemoteImage({ context: outsiderContext, mailboxId, messageId, imageId });
    const owner = await loadRemoteImage({ context: ownerContext, mailboxId, messageId, imageId });
    expect(outsider.ok).toBeFalse();
    expect(owner.ok).toBeFalse();
    expect(!owner.ok && owner.error.message).not.toContain("127.0.0.1");
  });
});
