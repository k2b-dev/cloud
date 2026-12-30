import { expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import type { AppEventEnvelope } from "@k2b/cloud/events";
import { appEventFromOutbox, appEventOutbox } from "../../../../../packages/cloud/src/events/app-event-delivery";
import { suiteFor } from "../../../../../scripts/fixtures/test-infra";
import { newShortId } from "../src/lib/short-id";
import { ingestEnvelope } from "../src/service/sync-runtime";

const at = new Date("2026-11-01T12:00:00Z");

suiteFor("database", "nats")("received mail while Cloud is updated", () => {
  test("no mail is lost and none is reported twice, with an older Core and with an event from before", async () => {
    const [mailbox] = await sql<{ id: string }[]>`
      INSERT INTO mail.mailboxes (short_id, name) VALUES (${newShortId()}, 'Update fixture') RETURNING id
    `;
    const [resource] = await sql<{ id: string }[]>`
      INSERT INTO mail.remote_resources (mailbox_id, remote_locator, server_identity, scope_fingerprint)
      VALUES (${mailbox!.id}::uuid, '{}'::jsonb, '{}'::jsonb, ${"f".repeat(64)}) RETURNING id
    `;
    const [folder] = await sql<{ id: string }[]>`
      INSERT INTO mail.folders (short_id, remote_resource_id, stable_key, name, role, sync_status)
      VALUES (${newShortId()}, ${resource!.id}::uuid, 'inbox', 'Inbox', 'inbox', 'current') RETURNING id
    `;
    const arrive = (uid: number) =>
      sql.begin((tx) =>
        ingestEnvelope({
          db: tx,
          mailboxId: mailbox!.id,
          remoteResourceId: resource!.id,
          folderId: folder!.id,
          captureWorkflowTriggers: true,
          message: {
            remoteRef: { kind: "imap", folderStableKey: "inbox", uidValidity: "1", uid: String(uid), modseq: "1" },
            providerMessageId: null,
            providerThreadId: null,
            messageId: `<update-${uid}@example.test>`,
            inReplyTo: null,
            references: [],
            subject: `Update ${uid}`,
            sentAt: at,
            internalDate: at,
            sizeBytes: 100,
            flags: [],
            labels: [],
            addresses: {
              from: [{ name: null, address: "sender@example.test" }],
              to: [{ name: null, address: "owner@example.test" }],
              cc: [],
              bcc: [],
              replyTo: [],
            },
            mimeStructure: { type: "text/plain", part: "1" },
          },
        }),
      );
    const waiting = async () => [
      ...(await sql<{ id: string; payload: AppEventEnvelope }[]>`
        SELECT id, payload FROM events.outbox WHERE app_id = 'mail' AND kind = 'event' ORDER BY seq
      `),
    ];
    await arrive(1);
    const moved = await arrive(2);
    const [first, second] = await waiting();
    // The previous release wrote the first one.
    await sql`UPDATE events.outbox SET payload = payload - 'group' WHERE id = ${first!.id}::uuid`;

    const sent: Pick<AppEventEnvelope, "id" | "group">[] = [];
    const outbox = appEventOutbox("mail", async (row) => {
      const { id, group } = appEventFromOutbox(row);
      sent.push({ id, group });
    });
    const due = () => sql`UPDATE events.outbox SET next_attempt_at = '2000-01-01T00:00:00Z', claimed_until = NULL WHERE app_id = 'mail'`;
    try {
      // An older Core has the table without the column that tells an application that groups are known.
      await sql`ALTER TABLE events.app_declarations RENAME COLUMN event_group TO event_group_later`;
      try {
        await outbox.reconcile();
        await due();
        await outbox.reconcile();
        expect(sent).toEqual([{ id: first!.id, group: undefined }]);
        expect((await waiting()).map((row) => row.id)).toEqual([second!.id]);
        // A person moves the mail while its event waits. The event still says what was true at the arrival.
        const [target] = await sql<{ id: string }[]>`
          INSERT INTO mail.conversations (short_id, mailbox_id, subject, latest_message_at)
          VALUES (${newShortId()}, ${mailbox!.id}::uuid, 'Moved', ${at}) RETURNING id
        `;
        await sql`UPDATE mail.conversation_messages SET conversation_id = ${target!.id}::uuid WHERE message_id = ${moved}::uuid`;
      } finally {
        await sql`ALTER TABLE events.app_declarations RENAME COLUMN event_group_later TO event_group`;
      }
      await due();
      await outbox.reconcile();
      await outbox.reconcile();
      expect(second!.payload.group?.type).toBe("mail.conversation");
      expect(sent.slice(1)).toEqual([{ id: second!.id, group: second!.payload.group }]);
      // A later turn over both mails reports nothing again.
      await arrive(1);
      await arrive(2);
      expect(await waiting()).toEqual([]);
    } finally {
      await outbox.stop();
    }
  });
});
