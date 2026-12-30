import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { Readable } from "node:stream";
import { sql } from "@k2b/cloud";
import { serviceAccountCredentials, serviceAccounts } from "@k2b/cloud/services";
import { toPgUuidArray } from "@k2b/cloud/services/postgres";
import type { FetchMessageObject } from "imapflow";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { type ConnectorVerification, unavailableProviderLimitSnapshot } from "../contracts";
import { newShortId } from "../lib/short-id";
import type { MailRequestContext } from "./auth";
import { sha256Json, sha256Text } from "./canonical";
import { type ConnectorEnvelope, imapSmtpConnector } from "./connectors";
import { downloadSelectedSources } from "./connectors/imap-smtp";
import type { HydrationProbe } from "./hydration-candidates";
import * as hydrationWork from "./hydration-work";
import { createMailbox } from "./mailboxes";
import { readStoredBlobPrefix } from "./message-blobs";
import { requestMessageBody } from "./message-body-request";
import * as hydration from "./message-hydration";
import { MESSAGE_TEXT_REPAIR_FAILED } from "./message-text-projection";
import { getMailboxOperations } from "./operations";
import { getOperatorActionEligibility } from "./operator-actions";
import { createProviderConnection } from "./provider-connections";
import * as providerLeases from "./provider-operation-lock";
import { mailProviderOperationMutex, type ProviderLeasePriority } from "./provider-operation-lock";
import * as syncRuntime from "./sync-runtime";
import {
  enqueueMailboxHydration,
  enqueueMessageHydration,
  hydrateMessageBatch,
  recoverInterruptedHydrations,
  SYNC_FOLDER_DATA_ERROR_RECHECK_MS,
  startHydrationRuntime,
  stopHydrationRuntime,
  submitDueHydrationWork,
  syncFolderBatch,
} from "./sync-runtime";

const suite = suiteFor("database", "nats", "valkey");

const noHeartbeat = async (): Promise<void> => undefined;
const messageMetadata = (uid: number): FetchMessageObject => ({ uid, seq: 1 });

const fixtureVerification = (account: string): ConnectorVerification => ({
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

// A hydration job that fails retries after 10 s at the earliest. Waiting less proves that new mail
// did not wait for such a retry.
const BEFORE_FIRST_RETRY_MS = 8_000;

const waitFor = async (ready: () => Promise<boolean>, timeoutMs = 20_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!(await ready())) {
    if (Date.now() >= deadline) throw new Error("Timed out waiting for message hydration");
    await Bun.sleep(20);
  }
};

const sourceFor = (messageId: string, html?: string): string =>
  [
    `Message-ID: <${messageId}@hydration.test>`,
    "From: sender@example.test",
    "To: owner@example.test",
    "Subject: Hydration scheduling",
    "Date: Thu, 01 Jan 2026 00:00:00 GMT",
    ...(html ? ["Content-Type: text/html; charset=utf-8"] : []),
    "",
    html ?? `Body of ${messageId}`,
  ].join("\r\n");

type SyncFixture = { label: string; account: string; mailboxId: string; resourceId: string; bindingId: string; folderId: string };

type HydrationState = { hydration_status: string; hydration_attempt: number; hydration_error_code: string | null };

suite("mail body hydration scheduling", () => {
  const suffix = crypto.randomUUID().slice(0, 8);
  const mailboxIds: string[] = [];
  let userId = "";
  let ownerContext: MailRequestContext;
  // The provider's INBOX per account, and the mailbox label of every source download in call order.
  const inboxes = new Map<string, ConnectorEnvelope[]>();
  const labels = new Map<string, string>();
  // Messages the provider expunged after their envelope was imported: FETCH returns no source.
  const expunged = new Set<string>();
  // Messages the provider lists and answers with metadata, but never delivers a source for.
  const phantoms = new Set<string>();
  // Messages whose source stream breaks off mid-transfer.
  const broken = new Set<string>();
  // Accounts whose next source download fails before the first message.
  const unreachable = new Set<string>();
  // Accounts whose next source batch disconnects after delivering its first message.
  const disconnectAfterFirst = new Set<string>();
  // Accounts whose provider throttles every source FETCH but still lists the messages.
  const throttled = new Set<string>();
  // Accounts whose source downloads do not answer until the test releases them.
  const hanging = new Map<string, Promise<void>>();
  const downloads: string[] = [];
  // Every message requested from the provider, in request order.
  const fetched: string[] = [];
  const sources = new Map<string, string>();
  let downloadGate: Promise<void> = Promise.resolve();
  const spies: Array<{ mockRestore(): void }> = [];

  const createSyncedMailbox = async (label: string): Promise<SyncFixture> => {
    const account = `${label}-${suffix}@example.test`;
    const mailbox = await createMailbox(ownerContext, { name: `Hydration ${label} ${suffix}` });
    if (!mailbox.ok) throw new Error(mailbox.error.message);
    mailboxIds.push(mailbox.data.id);
    const verify = spyOn(imapSmtpConnector, "verify").mockResolvedValue(fixtureVerification(account));
    let connectionId = "";
    try {
      const connection = await createProviderConnection({
        context: ownerContext,
        mailboxId: mailbox.data.id,
        input: {
          name: `Hydration ${label}`,
          email: account,
          username: account,
          imap: { host: "imap.example.test", port: 993, tlsMode: "implicit" },
          smtp: { host: "smtp.example.test", port: 587, tlsMode: "starttls" },
          secret: { kind: "password", password: "fixture-secret" },
        },
      });
      if (!connection.ok) throw new Error(connection.error.message);
      connectionId = connection.data.connection.id;
    } finally {
      verify.mockRestore();
    }
    const scope = sha256Json({ account });
    const [resource] = await sql<{ id: string }[]>`
      INSERT INTO mail.remote_resources (mailbox_id, remote_locator, server_identity, scope_fingerprint, status)
      VALUES (${mailbox.data.id}::uuid, ${{ accountId: account }}::jsonb, '{}'::jsonb, ${scope}, 'active')
      RETURNING id
    `;
    const [binding] = await sql<{ id: string }[]>`
      INSERT INTO mail.provider_bindings (
        remote_resource_id, connection_id, state, authenticated_principal, remote_locator,
        capabilities, rights, verification_evidence, verified_scope_fingerprint, verified_secret_revision, last_verified_at
      ) VALUES (
        ${resource!.id}::uuid, ${connectionId}::uuid, 'active', ${account},
        ${{ accountId: account }}::jsonb, ${fixtureVerification(account).capabilities}::jsonb, '{}'::jsonb,
        '{}'::jsonb, ${scope}, 1, now()
      ) RETURNING id
    `;
    const [folder] = await sql<{ id: string }[]>`
      INSERT INTO mail.folders (short_id, remote_resource_id, stable_key, name, role)
      VALUES (${newShortId()}, ${resource!.id}::uuid, 'INBOX:10', 'INBOX', 'inbox')
      RETURNING id
    `;
    await sql`
      INSERT INTO mail.binding_folder_refs (
        binding_id, folder_id, remote_path, uid_validity, uid_next, highest_modseq, effective_rights, rights_source, last_verified_at
      ) VALUES (
        ${binding!.id}::uuid, ${folder!.id}::uuid, 'INBOX', 10, 1, 1, ARRAY['read']::text[], 'acl', now()
      )
    `;
    inboxes.set(account, []);
    labels.set(account, label);
    const fixture = { label, account, mailboxId: mailbox.data.id, resourceId: resource!.id, bindingId: binding!.id, folderId: folder!.id };
    // The first sync of the empty INBOX records its cursor, so later messages arrive as new mail.
    await syncFolderBatch(fixture.folderId, noHeartbeat);
    return fixture;
  };

  // Delivers new messages to the provider INBOX and runs one folder sync, which imports their envelopes.
  const deliver = async (fixture: SyncFixture, count: number): Promise<void> => {
    const inbox = inboxes.get(fixture.account)!;
    for (let index = 0; index < count; index += 1) {
      const uid = inbox.length + 1;
      inbox.push({
        remoteRef: { kind: "imap", folderStableKey: fixture.folderId, uidValidity: "10", uid: String(uid), modseq: null },
        providerMessageId: null,
        providerThreadId: null,
        messageId: `<${fixture.label}-${uid}-${suffix}@example.test>`,
        inReplyTo: null,
        references: [],
        subject: `${fixture.label} ${uid}`,
        sentAt: new Date("2026-01-01T00:00:00Z"),
        internalDate: new Date(Date.UTC(2026, 0, 1) + uid * 60_000),
        sizeBytes: 256,
        flags: [],
        labels: [],
        addresses: {
          from: [{ name: null, address: "sender@example.test" }],
          replyTo: [],
          to: [{ name: null, address: fixture.account }],
          cc: [],
          bcc: [],
        },
        mimeStructure: {},
      });
    }
    // Await directly so a rejection retains its error code and stack in CI output.
    expect(await syncFolderBatch(fixture.folderId, noHeartbeat)).toMatchObject({ imported: count, hasMore: false });
  };

  // Holds every source download until `work` has finished, so the test can shape the provider first.
  const withDownloadsHeld = async (work: () => Promise<void>): Promise<void> => {
    let release = (): void => undefined;
    downloadGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      await work();
    } finally {
      release();
    }
  };

  const newestMessageId = async (fixture: SyncFixture): Promise<string> => {
    const [newest] = await sql<{ id: string }[]>`
      SELECT id FROM mail.message_contents WHERE mailbox_id = ${fixture.mailboxId}::uuid ORDER BY internal_date DESC LIMIT 1
    `;
    return newest!.id;
  };

  const hydrationState = async (messageId: string): Promise<HydrationState | undefined> => {
    const [state] = await sql<HydrationState[]>`
      SELECT hydration_status, hydration_attempt, hydration_error_code FROM mail.message_contents WHERE id = ${messageId}::uuid
    `;
    return state;
  };

  const unhydrated = async (fixtures: SyncFixture[]): Promise<number> => {
    const [row] = await sql<{ count: number }[]>`
      SELECT count(*)::int AS count
      FROM mail.message_contents
      WHERE mailbox_id = ANY(${toPgUuidArray(fixtures.map((fixture) => fixture.mailboxId))}::uuid[])
        AND hydration_status <> 'complete'
    `;
    return row?.count ?? 0;
  };

  beforeAll(async () => {
    const uid = `mail-hydration-${suffix}`;
    const [user] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name, admin)
      VALUES (${uid}, 'local', 'user', ${uid}, false)
      RETURNING id
    `;
    if (!user) throw new Error("Failed to create the hydration test user");
    userId = user.id;
    ownerContext = {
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
      requestId: `mail-hydration-${suffix}`,
    };

    spies.push(
      spyOn(imapSmtpConnector, "getFolderStatus").mockImplementation(async (config) => {
        const messages = inboxes.get(config.username)?.length ?? 0;
        return { uidValidity: "10", uidNext: messages + 1, highestModseq: "1", messages };
      }),
      spyOn(imapSmtpConnector, "fetchEnvelopeBatch").mockImplementation(async (config, request) => {
        const lowUid = request.lowUid ?? 1;
        const messages = (inboxes.get(config.username) ?? [])
          .filter((message) => Number(message.remoteRef.uid) >= lowUid && Number(message.remoteRef.uid) <= request.highUid)
          .toReversed()
          .slice(0, request.limit);
        return { messages, nextHighUid: null };
      }),
      // This server leaves every text to the hydration job, whose batches these tests watch.
      spyOn(imapSmtpConnector, "fetchSmallSources").mockResolvedValue(undefined),
      spyOn(imapSmtpConnector, "downloadSourceBatch").mockImplementation(async (config, folderPath, requests, consume) => {
        downloads.push(labels.get(config.username) ?? config.username);
        await downloadGate;
        await hanging.get(config.username);
        if (throttled.has(config.username)) {
          // ImapFlow answers a download whose FETCH stayed throttled with {}, while SEARCH still lists the message.
          const throttledClient = {
            usable: true,
            mailbox: { uidValidity: BigInt(requests[0]?.uidValidity ?? "10") } as never,
            download: async () => ({}),
            search: async () => requests.map((request) => request.uid),
            fetchOne: async (): Promise<false> => false,
          };
          return downloadSelectedSources(throttledClient, requests, consume);
        }
        if (unreachable.delete(config.username)) {
          throw Object.assign(new Error("Connection not available"), { code: "NoConnection" });
        }
        for (const request of requests) {
          fetched.push(request.key);
          if (expunged.has(request.key)) continue;
          if (phantoms.has(request.key)) {
            await downloadSelectedSources(
              {
                usable: true,
                mailbox: {
                  path: folderPath,
                  delimiter: "/",
                  flags: new Set<string>(),
                  uidValidity: BigInt(request.uidValidity),
                  uidNext: request.uid + 1,
                  exists: 1,
                },
                download: async () => ({}),
                search: async () => [request.uid],
                fetchOne: async () => messageMetadata(request.uid),
              },
              [request],
              consume,
            );
            continue;
          }
          const source = sources.get(request.key) ?? sourceFor(request.key);
          const stream = broken.has(request.key)
            ? new Readable({
                read() {
                  this.destroy(Object.assign(new Error("Connection reset while streaming the source"), { code: "ECONNRESET" }));
                },
              })
            : Readable.from([source]);
          if ((await consume({ ...request, expectedSize: Buffer.byteLength(source), stream })) === "stop") break;
          if (disconnectAfterFirst.delete(config.username)) {
            throw Object.assign(new Error("Connection lost after the first source"), { code: "NoConnection" });
          }
        }
      }),
    );
    await startHydrationRuntime();
  });

  afterAll(async () => {
    await stopHydrationRuntime();
    for (const spy of spies) spy.mockRestore();
    for (const mailboxId of mailboxIds) {
      const access = await sql<{ access_id: string }[]>`
        SELECT access_id FROM mail.mailbox_access WHERE mailbox_id = ${mailboxId}::uuid
      `;
      await sql`DELETE FROM mail.mailboxes WHERE id = ${mailboxId}::uuid`;
      for (const { access_id } of access) await sql`DELETE FROM auth.access WHERE id = ${access_id}::uuid`;
    }
    if (userId) await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
  });

  test("Read retries hydrate the provider copy and repair local text without changing decisions or access", async () => {
    const fixture = await createSyncedMailbox("read-retry");
    const account = await serviceAccounts.createUserDelegated({ name: "Personal API keys", delegatedUserId: userId });
    if (!account.ok || ownerContext.actor.kind !== "user") throw new Error("Missing delegated reader");
    await stopHydrationRuntime();
    const enqueue = spyOn(syncRuntime, "enqueueMessageHydration").mockResolvedValue(undefined);
    try {
      const read = await serviceAccountCredentials.createApiToken({
        serviceAccountId: account.data.id,
        name: "Hydration reader",
        scopes: ["read"],
      });
      if (!read.ok) throw new Error(read.error.message);
      const context: MailRequestContext = {
        accessSubject: ownerContext.accessSubject,
        actor: {
          kind: "service_account",
          serviceAccount: account.data,
          delegatedUser: ownerContext.actor.user,
          credentialId: read.data.credential.id,
          scopes: ["read"],
        },
      };
      await deliver(fixture, 1);
      const messageId = await newestMessageId(fixture);
      const source = sourceFor(messageId, "<p>Original body</p>");
      sources.set(messageId, source);
      await sql`UPDATE mail.message_contents SET hydration_status='failed', hydration_attempt=3, hydration_error_code='BODY_FETCH_FAILED'
        WHERE id=${messageId}::uuid`;
      await sql`UPDATE mail.conversation_messages SET status_covered=true WHERE message_id=${messageId}::uuid`;
      await sql`UPDATE mail.conversations SET work_status='done' WHERE mailbox_id=${fixture.mailboxId}::uuid`;
      const state = () => sql`SELECT m.id,m.mailbox_id,m.message_id,m.subject,m.content_hash,m.size_bytes,
        c.id AS conversation_id,c.work_status,c.snoozed_until,link.status_covered,
        (SELECT jsonb_agg(a ORDER BY a.id) FROM auth.access a JOIN mail.mailbox_access ma ON ma.access_id=a.id WHERE ma.mailbox_id=m.mailbox_id) AS grants,
        (SELECT jsonb_agg(cmd ORDER BY cmd.id) FROM mail.commands cmd WHERE cmd.mailbox_id=m.mailbox_id) AS commands
        FROM mail.message_contents m JOIN mail.conversation_messages link ON link.message_id=m.id
        JOIN mail.conversations c ON c.id=link.conversation_id WHERE m.id=${messageId}::uuid`;
      const before = await state();
      expect(before[0]).toMatchObject({ work_status: "done", status_covered: true, commands: null });
      const retry = () => requestMessageBody({ context, mailboxId: fixture.mailboxId, messageId, retry: true });
      expect(await retry()).toMatchObject({ ok: true, data: { state: "requested" } });
      expect(enqueue.mock.calls).toEqual([[messageId]]);
      // Run the captured job to completion without a competing scheduled mailbox pass.
      const result = await hydrateMessageBatch({ input: { messageId }, heartbeat: noHeartbeat, resubmit: () => {} });
      expect(result.hydrated).toBe(true);
      expect(await state()).toEqual(before);
      const projection = () => sql<{ source_blob_id: string; source_hash: string; plain_text: string }[]>`
        SELECT source_blob_id,source_hash,plain_text,hydration_status,hydration_error_code
        FROM mail.message_contents WHERE id=${messageId}::uuid`;
      const [loaded] = await projection();
      expect(loaded).toMatchObject({
        source_hash: sha256Text(source),
        plain_text: "Original body",
        hydration_status: "complete",
        hydration_error_code: null,
      });
      const stored = await readStoredBlobPrefix(loaded!.source_blob_id, Buffer.byteLength(source));
      expect(stored.truncated).toBe(false);
      expect(Buffer.from(stored.bytes).toString()).toBe(source);

      await sql`UPDATE mail.message_contents SET plain_text=NULL, hydration_error_code=${MESSAGE_TEXT_REPAIR_FAILED}
        WHERE id=${messageId}::uuid`;
      expect(await retry()).toMatchObject({ ok: true, data: { state: "loaded" } });
      expect((await projection())[0]).toEqual(loaded);
      expect(await state()).toEqual(before);
      expect(enqueue).toHaveBeenCalledTimes(1);
      expect(fetched.filter((id) => id === messageId)).toEqual([messageId]);
    } finally {
      enqueue.mockRestore();
      await sql`DELETE FROM auth.service_accounts WHERE id=${account.data.id}::uuid`;
      await startHydrationRuntime();
    }
  }, 30_000);

  test.each([false, true])("new mail arriving after a claimed job's last body check gets its own turn (failed batch: %s)", async (fail) => {
    const fixture = await createSyncedMailbox(`trailing-${fail}`);
    const finish = hydrationWork.finishMailboxHydration;
    let reached = false;
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const finishing = spyOn(hydrationWork, "finishMailboxHydration").mockImplementation(async (work, more, deliveryId, continuation) => {
      if (work.mailbox_id === fixture.mailboxId && !reached) {
        reached = true;
        // The provider lease is free and the pending-body query has already returned. The old
        // NATS key is still claimed, exactly where a plain coalesced submission loses the wake.
        await gate;
      }
      await finish(work, more, deliveryId, continuation);
    });
    try {
      await withDownloadsHeld(async () => {
        await deliver(fixture, 1);
        if (fail) broken.add(await newestMessageId(fixture));
      });
      await waitFor(async () => reached);
      await deliver(fixture, 1);
      const fresh = await newestMessageId(fixture);
      const [pending] = await sql<{ requested: boolean }[]>`
        SELECT requested_again_at IS NOT NULL AS requested FROM mail.hydration_work WHERE mailbox_id = ${fixture.mailboxId}::uuid
      `;
      expect(pending?.requested).toBe(true);
      expect((await hydrationState(fresh))?.hydration_status).toBe("envelope");
      release();
      // There is no sync-due scheduler in this runtime. The request must survive without a tick.
      await waitFor(async () => (await hydrationState(fresh))?.hydration_status === "complete", BEFORE_FIRST_RETRY_MS);
      expect((await hydrationState(fresh))?.hydration_attempt).toBe(1);
    } finally {
      release();
      finishing.mockRestore();
    }
  });

  test.each(["rights", "selection"] as const)(
    "bounded windows reach older readable bodies behind folders excluded by %s",
    async (excludedBy) => {
      const fixture = await createSyncedMailbox(`cursor-${excludedBy}`);
      await stopHydrationRuntime();
      let older = "";
      let hiddenIds: string[] = [];
      try {
        await deliver(fixture, 61);
        const rows = await sql<
          { id: string }[]
        >`SELECT id FROM mail.message_contents WHERE mailbox_id = ${fixture.mailboxId}::uuid ORDER BY internal_date DESC`;
        older = rows.at(-1)!.id;
        hiddenIds = rows.slice(0, -1).map((row) => row.id);
        const [hidden] = await sql<
          { id: string }[]
        >`INSERT INTO mail.folders (short_id, remote_resource_id, stable_key, name, selected_for_sync)
        VALUES (${newShortId()}, ${fixture.resourceId}::uuid, 'Hidden:10', 'Hidden', ${excludedBy !== "selection"}) RETURNING id`;
        await sql`INSERT INTO mail.binding_folder_refs (binding_id, folder_id, remote_path, uid_validity, effective_rights)
        VALUES (${fixture.bindingId}::uuid, ${hidden!.id}::uuid, 'Hidden', 10, ${excludedBy === "rights" ? [] : ["read"]}::text[])`;
        await sql`UPDATE mail.remote_message_refs SET folder_id = ${hidden!.id}::uuid
        WHERE message_id = ANY(${toPgUuidArray(hiddenIds)}::uuid[])`;
      } finally {
        await startHydrationRuntime();
      }
      await waitFor(async () => (await hydrationState(older))?.hydration_status === "complete");
      expect(fetched.filter((id) => hiddenIds.includes(id))).toEqual([]);
      expect((await hydrationState(hiddenIds[0]!))?.hydration_attempt).toBe(0);
      // Another requirement starts at the top after eligibility changes; no minute tick is running.
      await sql`UPDATE mail.remote_message_refs SET folder_id = ${fixture.folderId}::uuid
      WHERE message_id = ANY(${toPgUuidArray(hiddenIds)}::uuid[])`;
      await enqueueMailboxHydration(fixture.mailboxId);
      await waitFor(async () => (await unhydrated([fixture])) === 0);
    },
  );

  test("unreadable backlog: one delivery bounds SQL per 1,000 rows and the next minute tick stays quiet", async () => {
    const fixture = await createSyncedMailbox("empty-probe-pass");
    await stopHydrationRuntime();
    let disabled: { id: string }[] = [];
    try {
      // The scheduler is global; earlier cases retain their own unfinished mailbox fixtures.
      disabled = await sql<{ id: string }[]>`UPDATE mail.mailboxes SET sync_enabled = false
        WHERE id = ANY(${toPgUuidArray(mailboxIds)}::uuid[]) AND id <> ${fixture.mailboxId}::uuid AND sync_enabled
        RETURNING id`;
      await deliver(fixture, 1);
      await sql`INSERT INTO mail.message_contents (mailbox_id, short_id, subject, internal_date, size_bytes, content_hash, hydration_status)
        SELECT ${fixture.mailboxId}::uuid, 'Q' || lpad(item::text, 5, '0'), 'Unselected source',
          '2026-01-01T00:00:00Z'::timestamptz - item * interval '1 minute', 256,
          md5(${fixture.mailboxId} || item::text) || md5(item::text), 'envelope' FROM generate_series(1, 999) item`;
      await sql`INSERT INTO mail.remote_message_refs (folder_id, message_id, uid_validity, uid)
        SELECT ${fixture.folderId}::uuid, id, 10, row_number() OVER (ORDER BY internal_date DESC) + 1
        FROM mail.message_contents WHERE mailbox_id = ${fixture.mailboxId}::uuid AND subject = 'Unselected source'`;
      await sql`UPDATE mail.folders SET selected_for_sync = false WHERE id = ${fixture.folderId}::uuid`;
      // Exhausted rows in non-failed statuses also belong to the raw indexed prefix.
      await sql`UPDATE mail.message_contents SET hydration_attempt = 5
        WHERE mailbox_id = ${fixture.mailboxId}::uuid AND id IN (SELECT message_id FROM mail.remote_message_refs
          WHERE folder_id = ${fixture.folderId}::uuid AND mod(uid, 4) = 0)`;
      await hydrationWork.requestMailboxHydration(sql, fixture.mailboxId, { retry: true });
      const meter = await meterSql();
      let deliveries = 0;
      let count = 0;
      try {
        for (; deliveries < 120; deliveries++) {
          const [work] = await sql<hydrationWork.MailboxHydrationWork[]>`SELECT mailbox_id, job_id FROM mail.hydration_work
            WHERE mailbox_id = ${fixture.mailboxId}::uuid AND job_id IS NOT NULL`;
          if (!work) break;
          const statements = await meter.during(async () => {
            const begun = await hydrationWork.beginMailboxHydration(work, `empty-${deliveries}`);
            if (!begun) throw new Error("empty pass generation missing");
            let continuation: { probe?: import("./hydration-candidates").HydrationProbe; retryBodies?: boolean } | undefined;
            const result = await hydrateMessageBatch({
              input: { mailboxId: fixture.mailboxId, generation: work.job_id, ...begun },
              heartbeat: noHeartbeat,
              resubmit: (options) => {
                if (options?.input && "mailboxId" in options.input) continuation = options.input;
              },
            });
            await hydrationWork.finishMailboxHydration(work, continuation !== undefined, `empty-${deliveries}`, {
              ...continuation,
              quietForMs: result.empty ? SYNC_FOLDER_DATA_ERROR_RECHECK_MS : undefined,
            });
          });
          count += statements.length;
        }
      } finally {
        await meter.close();
      }
      console.info("IMAP_UNREADABLE_1000", { rows: 1_000, deliveries, statements: count });
      expect(deliveries, "scan several bounded windows inside one delivery").toBe(1);
      expect(count, "one full fresh+retry pass of 1,000 unreadable rows").toBe(14);
      const quietMeter = await meterSql();
      try {
        const statements = await quietMeter.during(async () => {
          expect(await submitDueHydrationWork(), "next minute: a completed empty pass stays quiet").toBe(0);
        });
        expect(statements, "idle tick has no generation writes or publications").toHaveLength(1);
      } finally {
        await quietMeter.close();
      }
      await sql`UPDATE mail.hydration_work SET probe = jsonb_set(probe, '{quietUntil}', to_jsonb('2026-01-01T00:00:00Z'::text))
        WHERE mailbox_id = ${fixture.mailboxId}::uuid`;
      expect(await submitDueHydrationWork(), "bounded expiry: rights changes will be discovered").toBe(1);
    } finally {
      await sql`UPDATE mail.mailboxes SET sync_enabled = true WHERE id = ANY(${toPgUuidArray(disabled.map((row) => row.id))}::uuid[])`;
      await startHydrationRuntime();
    }
  });

  test("the worker persists empty-pass quiet and a real request wakes it", async () => {
    const fixture = await createSyncedMailbox("empty-worker-pass");
    await stopHydrationRuntime();
    try {
      await deliver(fixture, 1);
      await sql`UPDATE mail.folders SET selected_for_sync = false WHERE id = ${fixture.folderId}::uuid`;
      await hydrationWork.requestMailboxHydration(sql, fixture.mailboxId, { retry: true });
    } finally {
      await startHydrationRuntime();
    }
    await waitFor(async () => {
      const [row] = await sql<{ quiet: boolean }[]>`SELECT job_id IS NULL AND probe->>'quietUntil' IS NOT NULL AS quiet
        FROM mail.hydration_work WHERE mailbox_id = ${fixture.mailboxId}::uuid`;
      return row?.quiet === true;
    });
    await sql`UPDATE mail.folders SET selected_for_sync = true WHERE id = ${fixture.folderId}::uuid`;
    await enqueueMailboxHydration(fixture.mailboxId);
    await waitFor(async () => (await unhydrated([fixture])) === 0);
  });

  test("continuous arrivals do not rewind a deep scan or starve an older retry body", async () => {
    const fixture = await createSyncedMailbox("continuous-arrivals");
    await stopHydrationRuntime();
    try {
      await deliver(fixture, 1);
      const retryId = await newestMessageId(fixture);
      await sql`UPDATE mail.message_contents SET hydration_status = 'failed', hydration_attempt = 1,
        internal_date = '2020-01-01T00:00:00Z'::timestamptz WHERE id = ${retryId}::uuid`;
      // More than one delivery's 5,000-row window, with no readable source for these bodies.
      await sql`INSERT INTO mail.message_contents (mailbox_id, short_id, subject, internal_date, size_bytes, content_hash, hydration_status)
        SELECT ${fixture.mailboxId}::uuid, 'R' || lpad(item::text, 5, '0'), 'Unreadable prefix',
          '2025-12-31T00:00:00Z'::timestamptz - item * interval '1 second', 256,
          md5(${fixture.mailboxId} || item::text) || md5(item::text), 'envelope' FROM generate_series(1, 6000) item`;
      await hydrationWork.requestMailboxHydration(sql, fixture.mailboxId, { retry: true });
      const turn = async (label: string) => {
        const [work] = await sql<hydrationWork.MailboxHydrationWork[]>`SELECT mailbox_id, job_id FROM mail.hydration_work
          WHERE mailbox_id = ${fixture.mailboxId}::uuid AND job_id IS NOT NULL`;
        if (!work) throw new Error("continuous-arrival generation missing");
        const begun = await hydrationWork.beginMailboxHydration(work, label);
        if (!begun) throw new Error("continuous-arrival delivery missing");
        let continuation: { probe?: import("./hydration-candidates").HydrationProbe; retryBodies?: boolean } | undefined;
        await hydrateMessageBatch({
          input: { mailboxId: fixture.mailboxId, generation: work.job_id, ...begun },
          heartbeat: noHeartbeat,
          resubmit: (options) => {
            if (options?.input && "mailboxId" in options.input) continuation = options.input;
          },
        });
        await hydrationWork.finishMailboxHydration(work, continuation !== undefined, label, continuation);
        return continuation;
      };
      const first = await turn("initial-deep-scan");
      expect(first?.probe?.after).toBeDefined();
      expect(first?.retryBodies).not.toBe(false);
      const arrivals: string[] = [];
      // Two passes over 6,001 rows require three deep scan turns, interleaved with
      // three arrival turns; two extra turns allow their phase/batch boundary.
      for (let index = 0; index < 8 && (await hydrationState(retryId))?.hydration_status !== "complete"; index++) {
        await deliver(fixture, 1);
        arrivals.push(await newestMessageId(fixture));
        await turn(`arrival-${index}`);
      }
      expect(await hydrationState(retryId)).toMatchObject({ hydration_status: "complete", hydration_attempt: 2 });
      expect(arrivals.length).toBeGreaterThan(0);
      const [ready] = await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM mail.message_contents
        WHERE id = ANY(${toPgUuidArray(arrivals)}::uuid[]) AND hydration_status = 'complete'`;
      expect(ready?.count).toBeGreaterThan(0);
    } finally {
      await startHydrationRuntime();
    }
  });

  test("a foreground request waits through the guaranteed deep turn and promotes its arrival batch", async () => {
    const fixture = await createSyncedMailbox("deep-foreground");
    await stopHydrationRuntime();
    const acquire = providerLeases.acquireProviderLease;
    const priorities: ProviderLeasePriority[] = [];
    const leases = spyOn(providerLeases, "acquireProviderLease").mockImplementation(async (request) => {
      const turn = await acquire(request);
      if (turn.lock && request.resource === fixture.resourceId && request.waiter.startsWith("hydrate:")) priorities.push(request.priority);
      return turn;
    });
    try {
      await deliver(fixture, 2);
      const [newest, oldest] = await sql<{ id: string; date: string }[]>`SELECT id, internal_date::text AS date
        FROM mail.message_contents WHERE mailbox_id = ${fixture.mailboxId}::uuid ORDER BY internal_date DESC`;
      if (!newest || !oldest) throw new Error("priority fixture bodies missing");
      const work = await hydrationWork.requestMailboxHydration(sql, fixture.mailboxId);
      await hydrationWork.beginMailboxHydration(work, "previous-arrival");
      await hydrationWork.finishMailboxHydration(work, true, "previous-arrival", {
        probe: { retry: false, after: newest, arrivals: {}, deepNext: true },
      });
      await hydrationWork.requestMailboxHydration(sql, fixture.mailboxId, { foreground: true });
      for (const delivery of ["deep", "arrival"]) {
        const [next] = await sql<hydrationWork.MailboxHydrationWork[]>`SELECT mailbox_id, job_id FROM mail.hydration_work
          WHERE mailbox_id = ${fixture.mailboxId}::uuid`;
        if (!next) throw new Error("priority continuation missing");
        const begun = await hydrationWork.beginMailboxHydration(next, delivery);
        if (!begun) throw new Error("priority delivery missing");
        let continuation: { probe?: HydrationProbe; retryBodies?: boolean; foregroundBodies?: boolean } | undefined;
        await hydrateMessageBatch({
          input: { mailboxId: fixture.mailboxId, generation: next.job_id, ...begun },
          heartbeat: noHeartbeat,
          resubmit: (options) => {
            if (options?.input && "mailboxId" in options.input) continuation = options.input;
          },
        });
        await hydrationWork.finishMailboxHydration(next, continuation !== undefined, delivery, continuation);
        if (delivery === "deep") {
          expect(await hydrationState(oldest.id)).toMatchObject({ hydration_status: "complete" });
          expect(await hydrationState(newest.id)).toMatchObject({ hydration_status: "envelope" });
        }
      }
      expect(priorities).toEqual(["background", "sync"]);
      expect(await hydrationState(newest.id)).toMatchObject({ hydration_status: "complete" });
    } finally {
      leases.mockRestore();
      await startHydrationRuntime();
    }
  });

  test.each(["batch", "scan budget"] as const)(
    "an empty foreground arrival cannot promote a later background request after a deep %s",
    async (continuationKind) => {
      const fixture = await createSyncedMailbox(`empty-foreground-${continuationKind}`);
      await stopHydrationRuntime();
      const acquire = providerLeases.acquireProviderLease;
      const priorities: ProviderLeasePriority[] = [];
      const leases = spyOn(providerLeases, "acquireProviderLease").mockImplementation(async (request) => {
        const turn = await acquire(request);
        if (turn.lock && request.resource === fixture.resourceId && request.waiter.startsWith("hydrate:"))
          priorities.push(request.priority);
        return turn;
      });
      try {
        await deliver(fixture, 2);
        const [newest, oldest] = await sql<{ id: string }[]>`SELECT id FROM mail.message_contents
          WHERE mailbox_id = ${fixture.mailboxId}::uuid ORDER BY internal_date DESC`;
        if (!newest || !oldest) throw new Error("foreground fixture bodies missing");
        // A command already loaded the arrival; a later background page exposes it again.
        await sql`UPDATE mail.message_contents SET hydration_status = 'complete' WHERE id = ${newest.id}::uuid`;
        if (continuationKind === "scan budget") {
          await sql`UPDATE mail.message_contents SET hydration_attempt = 1,
            internal_date = '2020-01-01T00:00:00Z'::timestamptz WHERE id = ${oldest.id}::uuid`;
          await sql`INSERT INTO mail.message_contents (mailbox_id, short_id, subject, internal_date, size_bytes, content_hash, hydration_status)
            SELECT ${fixture.mailboxId}::uuid, 'E' || lpad(item::text, 5, '0'), 'Unreadable prefix',
              '2025-12-31T00:00:00Z'::timestamptz - item * interval '1 second', 256,
              md5(${fixture.mailboxId} || item::text) || md5(item::text), 'envelope' FROM generate_series(1, 6000) item`;
        }
        const work = await hydrationWork.requestMailboxHydration(sql, fixture.mailboxId);
        await hydrationWork.beginMailboxHydration(work, "previous-arrival");
        await hydrationWork.finishMailboxHydration(work, true, "previous-arrival", {
          probe: { retry: continuationKind === "scan budget", arrivals: { after: { date: "2019-01-01T00:00:00Z", id: newest.id } } },
          retryBodies: true,
          foregroundBodies: true,
        });
        const turn = async (label: string) => {
          const [next] = await sql<hydrationWork.MailboxHydrationWork[]>`SELECT mailbox_id, job_id FROM mail.hydration_work
            WHERE mailbox_id = ${fixture.mailboxId}::uuid AND job_id IS NOT NULL`;
          if (!next) throw new Error("foreground continuation missing");
          const begun = await hydrationWork.beginMailboxHydration(next, label);
          if (!begun) throw new Error("foreground delivery missing");
          let continuation: { probe?: HydrationProbe; retryBodies?: boolean; foregroundBodies?: boolean } | undefined;
          await hydrateMessageBatch({
            input: { mailboxId: fixture.mailboxId, generation: next.job_id, ...begun },
            heartbeat: noHeartbeat,
            resubmit: (options) => {
              if (options?.input && "mailboxId" in options.input) continuation = options.input;
            },
          });
          await hydrationWork.finishMailboxHydration(next, continuation !== undefined, label, continuation);
          return continuation;
        };
        expect(await turn("empty-arrival-and-deep")).toBeDefined();
        // Stand in for a backfill page's committed envelope, without incremental foreground intent.
        await sql`UPDATE mail.message_contents SET hydration_status = 'envelope' WHERE id = ${newest.id}::uuid`;
        await hydrationWork.requestMailboxHydration(sql, fixture.mailboxId);
        await turn("background-request");
        expect(await hydrationState(newest.id)).toMatchObject({ hydration_status: "complete" });
        expect(priorities).toEqual(continuationKind === "batch" ? ["background", "background"] : ["background"]);
      } finally {
        leases.mockRestore();
        await startHydrationRuntime();
      }
    },
  );

  test.each([false, true])(
    "a retry batch with pending arrivals consumes only one attempt per body in its pass (provider interruption: %s)",
    async (providerThrow) => {
      const fixture = await createSyncedMailbox(`retry-once-with-arrivals-${providerThrow}`);
      await stopHydrationRuntime();
      const failedIds: string[] = [];
      try {
        await deliver(fixture, 4);
        const rows = await sql<{ id: string }[]>`UPDATE mail.message_contents SET hydration_status = 'failed', hydration_attempt = 1
        WHERE mailbox_id = ${fixture.mailboxId}::uuid RETURNING id`;
        for (const row of rows) {
          failedIds.push(row.id);
          broken.add(row.id);
        }
        if (providerThrow) disconnectAfterFirst.add(fixture.account);
        let continuation: { probe?: HydrationProbe; retryBodies?: boolean; foregroundBodies?: boolean } | undefined = {
          retryBodies: true,
          probe: { retry: true, arrivals: {}, deepNext: true },
        };
        for (let delivery = 0; continuation && delivery < 4; delivery++) {
          const input = { mailboxId: fixture.mailboxId, ...continuation };
          continuation = undefined;
          let result: Awaited<ReturnType<typeof hydrateMessageBatch>> | undefined;
          let error: unknown;
          try {
            result = await hydrateMessageBatch({
              input,
              heartbeat: noHeartbeat,
              resubmit: (options) => {
                if (options?.input && "mailboxId" in options.input) continuation = options.input;
              },
            });
          } catch (caught) {
            error = caught;
          }
          if (providerThrow && delivery === 0) {
            expect(error).toMatchObject({ code: "NoConnection" });
            expect(continuation).toBeDefined();
          } else if (error) throw error;
          expect(result?.empty, "Ending a retry batch does not prove the pending backlog empty").not.toBe(true);
        }
        expect(continuation).toBeUndefined();
        const states = await sql<{ hydration_attempt: number }[]>`SELECT hydration_attempt FROM mail.message_contents
        WHERE mailbox_id = ${fixture.mailboxId}::uuid ORDER BY id`;
        expect(states.map((row) => row.hydration_attempt).sort()).toEqual(providerThrow ? [1, 1, 1, 2] : [2, 2, 2, 2]);
      } finally {
        disconnectAfterFirst.delete(fixture.account);
        for (const id of failedIds) broken.delete(id);
        await startHydrationRuntime();
      }
    },
  );

  test.each(["unclaimed", "provider failure"] as const)(
    "a deep batch with %s still continues its pending arrival without a tick",
    async (failure) => {
      const fixture = await createSyncedMailbox(`deep-empty-${failure}`);
      await stopHydrationRuntime();
      try {
        await deliver(fixture, 2);
        const [newest] = await sql<{ id: string; date: string }[]>`SELECT id, internal_date::text AS date
        FROM mail.message_contents WHERE mailbox_id = ${fixture.mailboxId}::uuid ORDER BY internal_date DESC`;
        if (!newest) throw new Error("arrival body missing");
        const claiming =
          failure === "unclaimed"
            ? spyOn(hydration, "hydrateMessageFromSource").mockRejectedValueOnce(
                Object.assign(new Error("Claim taken by another worker"), { code: "HYDRATION_NOT_CLAIMED" }),
              )
            : null;
        if (failure === "provider failure") unreachable.add(fixture.account);
        let continuation: { probe?: HydrationProbe; retryBodies?: boolean; foregroundBodies?: boolean } | undefined;
        let error: unknown;
        try {
          await hydrateMessageBatch({
            input: {
              mailboxId: fixture.mailboxId,
              foregroundBodies: true,
              probe: { retry: false, after: newest, arrivals: {}, deepNext: true },
            },
            heartbeat: noHeartbeat,
            resubmit: (options) => {
              if (options?.input && "mailboxId" in options.input) continuation = options.input;
            },
          });
        } catch (caught) {
          error = caught;
        } finally {
          claiming?.mockRestore();
        }
        if (failure === "provider failure") expect(error).toMatchObject({ code: "NoConnection" });
        else expect(error).toBeUndefined();
        if (!continuation) throw new Error("Pending arrival lost after deep batch");
        await hydrateMessageBatch({ input: { mailboxId: fixture.mailboxId, ...continuation }, heartbeat: noHeartbeat, resubmit: () => {} });
        expect(await hydrationState(newest.id)).toMatchObject({ hydration_status: "complete" });
      } finally {
        unreachable.delete(fixture.account);
        await startHydrationRuntime();
      }
    },
  );

  test("an exhausted deep retry pass checks arrivals without scanning retries from the top again", async () => {
    const fixture = await createSyncedMailbox("retry-scan-once");
    await stopHydrationRuntime();
    try {
      await sql`INSERT INTO mail.message_contents (mailbox_id, short_id, subject, internal_date, size_bytes, content_hash, hydration_status)
        SELECT ${fixture.mailboxId}::uuid, 'S' || lpad(item::text, 5, '0'), 'Unreadable prefix',
          '2025-12-31T00:00:00Z'::timestamptz - item * interval '1 second', 256,
          md5(${fixture.mailboxId} || item::text) || md5(item::text), 'envelope' FROM generate_series(1, 600) item`;
      const meter = await meterSql();
      try {
        const statements = await meter.during(async () => {
          expect(
            await hydrateMessageBatch({
              input: {
                mailboxId: fixture.mailboxId,
                retryBodies: true,
                probe: {
                  retry: true,
                  after: { date: "2020-01-01T00:00:00Z", id: fixture.mailboxId },
                  arrivals: {},
                  deepNext: true,
                },
              },
              heartbeat: noHeartbeat,
              resubmit: () => {
                throw new Error("An exhausted pass needs no continuation");
              },
            }),
          ).toEqual({ hydrated: false, empty: true });
        });
        // Deep exhaustion + four fresh arrival windows + one exhausted deep boundary.
        expect(statements).toHaveLength(6);
      } finally {
        await meter.close();
      }
    } finally {
      await startHydrationRuntime();
    }
  });

  test("distributed folders: a mailbox turn still fills its twenty-body source batch", async () => {
    const fixture = await createSyncedMailbox("distributed-probe");
    await stopHydrationRuntime();
    try {
      await deliver(fixture, 80);
      for (let index = 1; index < 4; index++) {
        const [folder] = await sql<
          { id: string }[]
        >`INSERT INTO mail.folders (short_id, remote_resource_id, stable_key, name, discovery_state)
          VALUES (${newShortId()}, ${fixture.resourceId}::uuid, ${`Distributed:${index}`}, ${`Distributed ${index}`}, 'active') RETURNING id`;
        if (!folder) throw new Error("distributed folder missing");
        await sql`INSERT INTO mail.binding_folder_refs (binding_id, folder_id, remote_path, uid_validity, effective_rights)
          VALUES (${fixture.bindingId}::uuid, ${folder.id}::uuid, ${`Distributed ${index}`}, 10, ARRAY['read']::text[])`;
        await sql`UPDATE mail.remote_message_refs SET folder_id = ${folder.id}::uuid
          WHERE folder_id = ${fixture.folderId}::uuid AND mod(uid, 4) = ${index}`;
      }
      const before = fetched.length;
      await hydrateMessageBatch({ input: { mailboxId: fixture.mailboxId }, heartbeat: noHeartbeat, resubmit: () => undefined });
      expect(fetched.length - before, "four folders share the newest candidates without shrinking the body batch").toBe(20);
    } finally {
      await startHydrationRuntime();
    }
    await waitFor(async () => (await unhydrated([fixture])) === 0);
  });

  test("the minute scheduler preserves an active cursor instead of restarting its unreadable prefix", async () => {
    const fixture = await createSyncedMailbox("cursor-minute-tick");
    await stopHydrationRuntime();
    try {
      await deliver(fixture, 1);
      const [work] = await sql<hydrationWork.MailboxHydrationWork[]>`SELECT mailbox_id, job_id FROM mail.hydration_work
        WHERE mailbox_id = ${fixture.mailboxId}::uuid`;
      if (!work) throw new Error("missing durable generation");
      await hydrationWork.beginMailboxHydration(work, "fixture");
      const probe = { retry: false, after: { date: "2026-01-01 10:00:00+00", id: crypto.randomUUID() } };
      await hydrationWork.finishMailboxHydration(work, true, "fixture", { probe });
      const before =
        await sql`SELECT job_id, probe, requested_again_at FROM mail.hydration_work WHERE mailbox_id = ${fixture.mailboxId}::uuid`;
      await submitDueHydrationWork();
      expect(
        await sql`SELECT job_id, probe, requested_again_at FROM mail.hydration_work WHERE mailbox_id = ${fixture.mailboxId}::uuid`,
      ).toEqual(before);
      // Actual new work still starts at the top, unlike the timer.
      await enqueueMailboxHydration(fixture.mailboxId);
    } finally {
      await startHydrationRuntime();
    }
    await waitFor(async () => (await unhydrated([fixture])) === 0);
  });

  test("four occupied provider workers leave the next mailbox queued, then serve it when one place is free", async () => {
    const occupied: SyncFixture[] = [];
    const releases: Array<() => void> = [];
    for (let index = 0; index < 4; index += 1) {
      const fixture = await createSyncedMailbox(`occupied-${index}`);
      occupied.push(fixture);
      hanging.set(
        fixture.account,
        new Promise<void>((resolve) => {
          releases.push(resolve);
        }),
      );
    }
    const next = await createSyncedMailbox("after-four");
    try {
      for (const fixture of occupied) await deliver(fixture, 1);
      await waitFor(async () => occupied.every((fixture) => downloads.includes(fixture.label)));
      await deliver(next, 1);
      const [queued] = await sql<{ started_at: Date | null }[]>`
        SELECT started_at FROM mail.hydration_work WHERE mailbox_id = ${next.mailboxId}::uuid
      `;
      expect(queued?.started_at).toBeNull();
      // Give just this queued fixture a known queue age, without a wall-clock sleep.
      await sql`UPDATE mail.hydration_work SET queued_at = clock_timestamp() - interval '3 seconds' WHERE mailbox_id = ${next.mailboxId}::uuid`;
      // Many requests while queued merge into the same durable generation.
      const [before] = await sql<{ job_id: string }[]>`SELECT job_id FROM mail.hydration_work WHERE mailbox_id = ${next.mailboxId}::uuid`;
      for (let index = 0; index < 8; index += 1) await enqueueMailboxHydration(next.mailboxId);
      const pending = await sql<{ job_id: string }[]>`SELECT job_id FROM mail.hydration_work WHERE mailbox_id = ${next.mailboxId}::uuid`;
      expect(pending).toEqual([before!]);
      releases[0]!();
      await waitFor(async () => (await unhydrated([next])) === 0, BEFORE_FIRST_RETRY_MS);
      expect(await unhydrated(occupied.slice(1))).toBe(3);
      await waitFor(async () => {
        const [timing] = await sql<{ batch_finished_at: Date | null }[]>`
          SELECT batch_finished_at FROM mail.hydration_work WHERE mailbox_id = ${next.mailboxId}::uuid
        `;
        return timing?.batch_finished_at != null;
      });
      const operations = await getMailboxOperations(ownerContext, next.mailboxId);
      expect(operations.ok).toBe(true);
      if (!operations.ok) throw new Error(operations.error.message);
      const timing = operations.data.coverage.hydration.timing;
      expect(timing).toBeDefined();
      if (!timing) throw new Error("Hydration operator timing was omitted");
      // Check the measured primitives directly, without an asymmetric nested matcher.
      expect(typeof timing.queueWaitMs).toBe("number");
      expect(timing.queueWaitMs).toBeGreaterThanOrEqual(3_000);
      expect(typeof timing.leaseWaitMs).toBe("number");
      expect(timing.leaseWaitMs).toBeGreaterThanOrEqual(0);
      expect(timing.batchMs).toBeGreaterThan(0);
      expect(typeof timing.batchFinishedAt).toBe("string");
    } finally {
      for (const release of releases) release();
      for (const fixture of occupied) hanging.delete(fixture.account);
    }
    await waitFor(async () => (await unhydrated(occupied)) === 0);
  });

  test("only the first batch of incremental arrivals gets sync priority; body backlog stays background", async () => {
    const fixture = await createSyncedMailbox("bounded-arrival-priority");
    const acquire = providerLeases.acquireProviderLease;
    const priorities: ProviderLeasePriority[] = [];
    const leases = spyOn(providerLeases, "acquireProviderLease").mockImplementation(async (request) => {
      const turn = await acquire(request);
      if (turn.lock && request.resource === fixture.resourceId && request.waiter.startsWith("hydrate:")) priorities.push(request.priority);
      return turn;
    });
    try {
      await deliver(fixture, 41);
      await waitFor(async () => (await unhydrated([fixture])) === 0);
      // The final body commits before invalidation and provider-lease release. This next
      // arrival starts a separate idle turn, so wait for the generation to finish too.
      await waitFor(async () => {
        const [work] = await sql<{ job_id: string | null }[]>`
          SELECT job_id FROM mail.hydration_work WHERE mailbox_id = ${fixture.mailboxId}::uuid
        `;
        return work?.job_id === null;
      });
      expect(priorities).toEqual(["sync", "background", "background"]);
      await deliver(fixture, 1);
      await waitFor(async () => (await unhydrated([fixture])) === 0);
      expect(priorities).toEqual(["sync", "background", "background", "sync"]);
    } finally {
      leases.mockRestore();
    }
  });

  test("an envelope commit persists a hydration wake even when the publishing process stops", async () => {
    const fixture = await createSyncedMailbox("durable-wake");
    // The domain writer can commit while the hydration process is stopped. Its durable wake
    // must be enough to resume after restart, without another sync or minute scheduler.
    await stopHydrationRuntime();
    try {
      await deliver(fixture, 1);
      const [pending] = await sql<{ published_at: Date | null; job_id: string | null }[]>`
        SELECT published_at, job_id FROM mail.hydration_work WHERE mailbox_id = ${fixture.mailboxId}::uuid
      `;
      expect(pending?.job_id).toBeString();
      expect(pending?.published_at).toBeNull();
      expect(await unhydrated([fixture])).toBe(1);
    } finally {
      await startHydrationRuntime();
    }
    // The publisher recovers the persisted wake; sync-due is absent.
    await waitFor(async () => (await unhydrated([fixture])) === 0, BEFORE_FIRST_RETRY_MS);
  });

  test("new mail in a small mailbox waits for one batch of another mailbox's backlog, not for the whole backlog", async () => {
    const blocker = await createSyncedMailbox("blocker");
    const big = await createSyncedMailbox("big");
    const small = await createSyncedMailbox("small");
    // The blocker's message is not imported by a sync, so only the explicit request below queues it.
    const [blockerMessage] = await sql<{ id: string }[]>`
      INSERT INTO mail.message_contents (short_id, mailbox_id, message_id, subject, internal_date, size_bytes, content_hash, hydration_status)
      VALUES (
        ${newShortId()}, ${blocker.mailboxId}::uuid, ${`<blocker-${suffix}@example.test>`}, 'Blocker', now(), 256,
        ${sha256Json({ fixture: "hydration-blocker", suffix })}, 'envelope'
      )
      RETURNING id
    `;
    await sql`
      INSERT INTO mail.remote_message_refs (folder_id, message_id, uid_validity, uid)
      VALUES (${blocker.folderId}::uuid, ${blockerMessage!.id}::uuid, 10, 1)
    `;
    downloads.length = 0;
    // Every download waits until each mailbox has queued its work.
    await withDownloadsHeld(async () => {
      await enqueueMessageHydration(blockerMessage!.id);
      // 60 bodies are three source batches of 20.
      await deliver(big, 60);
      await deliver(small, 1);
    });
    await waitFor(async () => (await unhydrated([blocker, big, small])) === 0);
    // Mailboxes take turns one batch at a time: the small mailbox's new message does not wait for the big mailbox's backlog.
    expect(downloads.filter((label) => label === "big")).toHaveLength(3);
    expect(downloads.indexOf("small")).toBeLessThan(downloads.lastIndexOf("big"));
  });

  test("hydration of new mail starts after the folder sync that imported it released the provider lease", async () => {
    const fixture = await createSyncedMailbox("new-mail");
    const mutex = mailProviderOperationMutex();
    const acquire = mutex.acquire.bind(mutex);
    const outcomes: string[] = [];
    const acquisitions = spyOn(mutex, "acquire").mockImplementation(async (options) => {
      const lock = await acquire(options);
      if (options.resource === fixture.resourceId) outcomes.push(lock ? "acquired" : "busy");
      return lock;
    });
    try {
      // One folder sync imports several new messages at once, as after a push notification for a burst of mail.
      await deliver(fixture, 10);
      await waitFor(async () => (await unhydrated([fixture])) === 0);
    } finally {
      acquisitions.mockRestore();
    }
    // The sync's lease is acquired first, then hydration's. The recovery publisher may
    // try before sync releases the lease; that attempt must stay busy and retry.
    expect(outcomes[0]).toBe("acquired");
    expect(outcomes.filter((outcome) => outcome === "acquired")).toEqual(["acquired", "acquired"]);
  });

  test("a message the provider no longer has neither fails nor holds back the rest of its mailbox", async () => {
    const fixture = await createSyncedMailbox("expunged");
    await withDownloadsHeld(async () => {
      await deliver(fixture, 3);
      // Another client expunges the newest message before its body is fetched.
      expunged.add(await newestMessageId(fixture));
    });
    // Folder reconciliation, which owns retiring the vanished reference, is asked to cover its UID.
    const reconcileRequested = async (): Promise<boolean> => {
      const [folder] = await sql<{ reconcile_next_low: string | null }[]>`
        SELECT envelope_cursor ->> 'reconcileNextLow' AS reconcile_next_low FROM mail.folders WHERE id = ${fixture.folderId}::uuid
      `;
      return folder?.reconcile_next_low === "1";
    };
    await waitFor(async () => (await unhydrated([fixture])) === 1 && (await reconcileRequested()));
    const states = await sql<{ hydration_status: string; hydration_attempt: number }[]>`
      SELECT hydration_status, hydration_attempt
      FROM mail.message_contents
      WHERE mailbox_id = ${fixture.mailboxId}::uuid
      ORDER BY internal_date DESC
    `;
    // The fetch without a source used one attempt, but the message did not fail.
    expect(states).toEqual([
      { hydration_status: "envelope", hydration_attempt: 1 },
      { hydration_status: "complete", hydration_attempt: 1 },
      { hydration_status: "complete", hydration_attempt: 1 },
    ]);
  });

  test("a throttled source download uses no hydration attempt and succeeds after the provider recovers", async () => {
    const fixture = await createSyncedMailbox("throttled-source");
    const sentinel = await createSyncedMailbox("sentinel-throttled-source");
    throttled.add(fixture.account);
    try {
      await deliver(fixture, 1);
      const messageId = await newestMessageId(fixture);
      await waitFor(async () => downloads.includes(fixture.label));
      // A sentinel round lets the rejected batch finish before checking its durable state.
      await deliver(sentinel, 1);
      await waitFor(async () => (await unhydrated([sentinel])) === 0);
      expect(await hydrationState(messageId)).toEqual({ hydration_status: "envelope", hydration_attempt: 0, hydration_error_code: null });
      throttled.delete(fixture.account);
      await enqueueMessageHydration(messageId);
      await waitFor(async () => (await hydrationState(messageId))?.hydration_status === "complete");
      expect(await hydrationState(messageId)).toEqual({ hydration_status: "complete", hydration_attempt: 1, hydration_error_code: null });
    } finally {
      throttled.delete(fixture.account);
    }
  });

  test("a body that fails neither holds back the mailbox's next new mail nor is retried back to back", async () => {
    const fixture = await createSyncedMailbox("failing-body");
    const sentinel = await createSyncedMailbox("sentinel-body");
    let failing = "";
    await withDownloadsHeld(async () => {
      await deliver(fixture, 1);
      failing = await newestMessageId(fixture);
      broken.add(failing);
    });
    await waitFor(async () => (await hydrationState(failing))?.hydration_status === "failed");
    // A whole sentinel round gives the failing batch time to end, so the next sync queues a job of its own.
    await deliver(sentinel, 1);
    await waitFor(async () => (await unhydrated([sentinel])) === 0);
    await deliver(fixture, 1);
    const fresh = await newestMessageId(fixture);
    await waitFor(async () => (await hydrationState(fresh))?.hydration_status === "complete", BEFORE_FIRST_RETRY_MS);
    // Another sentinel round: jobs start in the order they were queued, so a job that queued itself
    // again for the failed body would have fetched it by now.
    await deliver(sentinel, 1);
    await waitFor(async () => (await unhydrated([sentinel])) === 0);
    expect(await hydrationState(failing)).toEqual({ hydration_status: "failed", hydration_attempt: 1, hydration_error_code: "ECONNRESET" });
    expect(fetched.filter((messageId) => messageId === failing || messageId === fresh)).toEqual([failing, fresh]);
  });

  test("a batch that fails at the provider does not hold back the next sync's new mail", async () => {
    const fixture = await createSyncedMailbox("provider-failure");
    const sentinel = await createSyncedMailbox("sentinel-provider");
    unreachable.add(fixture.account);
    await deliver(fixture, 1);
    await waitFor(async () => !unreachable.has(fixture.account));
    // A whole sentinel round gives the failed batch time to end, so the next sync queues a job of its own.
    await deliver(sentinel, 1);
    await waitFor(async () => (await unhydrated([sentinel])) === 0);
    await deliver(fixture, 1);
    await waitFor(async () => (await unhydrated([fixture])) === 0, BEFORE_FIRST_RETRY_MS);
  });

  test("a provider that does not answer holds back only its own mailbox's bodies", async () => {
    const stalled = await createSyncedMailbox("stalled");
    const other = await createSyncedMailbox("other");
    let answer = (): void => undefined;
    hanging.set(
      stalled.account,
      new Promise<void>((resolve) => {
        answer = resolve;
      }),
    );
    try {
      await deliver(stalled, 1);
      await waitFor(async () => downloads.includes("stalled"));
      await deliver(other, 1);
      await waitFor(async () => (await unhydrated([other])) === 0, BEFORE_FIRST_RETRY_MS);
      expect(await unhydrated([stalled])).toBe(1);
    } finally {
      answer();
      hanging.delete(stalled.account);
    }
    await waitFor(async () => (await unhydrated([stalled])) === 0);
  });

  test("a body download a stopped worker left claimed is fetched again, and one on its last attempt fails", async () => {
    const fixture = await createSyncedMailbox("interrupted");
    // A worker claimed these bodies and stopped before it saved, for example killed by a restart.
    // It last renewed the claims an hour ago; the third claim belongs to a download still running.
    const insertClaimed = async (uid: number, attempt: number, claimedAgo: string): Promise<string> => {
      const [message] = await sql<{ id: string }[]>`
        INSERT INTO mail.message_contents (
          short_id, mailbox_id, message_id, subject, internal_date, size_bytes, content_hash,
          hydration_status, hydration_attempt, hydration_claim_id, hydration_claimed_at
        )
        VALUES (
          ${newShortId()}, ${fixture.mailboxId}::uuid, ${`<interrupted-${uid}-${suffix}@example.test>`}, 'Interrupted', now(), 256,
          ${sha256Json({ fixture: "hydration-interrupted", uid, suffix })}, 'hydrating', ${attempt}, gen_random_uuid(),
          now() - ${claimedAgo}::interval
        )
        RETURNING id
      `;
      await sql`
        INSERT INTO mail.remote_message_refs (folder_id, message_id, uid_validity, uid)
        VALUES (${fixture.folderId}::uuid, ${message!.id}::uuid, 10, ${uid})
      `;
      return message!.id;
    };
    const retried = await insertClaimed(1, 1, "1 hour");
    const exhausted = await insertClaimed(2, 5, "1 hour");
    const running = await insertClaimed(3, 1, "0 seconds");
    // Nothing else in the mailbox is pending, so no batch would come across these claims, but the
    // operator's hydration repair is offered for them.
    await expect(
      getOperatorActionEligibility({
        mailboxId: fixture.mailboxId,
        input: { kind: "hydrate_missing", idempotencyKey: `interrupted-${suffix}` },
      }),
    ).resolves.toMatchObject({ eligible: true });
    expect(await recoverInterruptedHydrations()).toBeGreaterThanOrEqual(2);
    await waitFor(async () => (await hydrationState(retried))?.hydration_status === "complete");
    expect(await hydrationState(retried)).toEqual({ hydration_status: "complete", hydration_attempt: 2, hydration_error_code: null });
    expect(await hydrationState(exhausted)).toEqual({
      hydration_status: "failed",
      hydration_attempt: 5,
      hydration_error_code: "HYDRATION_INTERRUPTED",
    });
    expect(await hydrationState(running)).toEqual({ hydration_status: "hydrating", hydration_attempt: 1, hydration_error_code: null });
    expect(fetched).not.toContain(exhausted);
    expect(fetched).not.toContain(running);
  });

  test("a message the provider lists but never delivers does not hold back the mailbox's other folders", async () => {
    const fixture = await createSyncedMailbox("phantom");
    // An older missing body in a second folder of the same mailbox.
    const [archive] = await sql<{ id: string }[]>`
      INSERT INTO mail.folders (short_id, remote_resource_id, stable_key, name, role)
      VALUES (${newShortId()}, ${fixture.resourceId}::uuid, 'Archive:10', 'Archive', 'archive')
      RETURNING id
    `;
    await sql`
      INSERT INTO mail.binding_folder_refs (
        binding_id, folder_id, remote_path, uid_validity, uid_next, highest_modseq, effective_rights, rights_source, last_verified_at
      ) VALUES (
        ${fixture.bindingId}::uuid, ${archive!.id}::uuid, 'Archive', 10, 2, 1, ARRAY['read']::text[], 'acl', now()
      )
    `;
    const [archived] = await sql<{ id: string }[]>`
      INSERT INTO mail.message_contents (short_id, mailbox_id, message_id, subject, internal_date, size_bytes, content_hash, hydration_status)
      VALUES (
        ${newShortId()}, ${fixture.mailboxId}::uuid, ${`<archived-${suffix}@example.test>`}, 'Archived', '2025-06-01T00:00:00Z', 256,
        ${sha256Json({ fixture: "hydration-archived", suffix })}, 'envelope'
      )
      RETURNING id
    `;
    await sql`
      INSERT INTO mail.remote_message_refs (folder_id, message_id, uid_validity, uid)
      VALUES (${archive!.id}::uuid, ${archived!.id}::uuid, 10, 1)
    `;
    let phantom = "";
    await withDownloadsHeld(async () => {
      await deliver(fixture, 1);
      // The provider keeps listing the new message but answers its FETCH without a source, and no
      // folder reconciliation runs here that could retire it.
      phantom = await newestMessageId(fixture);
      phantoms.add(phantom);
    });
    await waitFor(async () => (await hydrationState(archived!.id))?.hydration_status === "complete");
    expect(await hydrationState(phantom)).toEqual({
      hydration_status: "envelope",
      hydration_attempt: 1,
      hydration_error_code: "MESSAGE_SOURCE_MISSING",
    });
    // Only the `mail:sync-due` tick retries it; the fifth fetch without a source fails it for good.
    await waitFor(async () => {
      if ((await hydrationState(phantom))?.hydration_status === "failed") return true;
      await submitDueHydrationWork();
      return false;
    });
    expect(fetched.filter((messageId) => messageId === phantom)).toHaveLength(5);
    expect(await hydrationState(phantom)).toEqual({
      hydration_status: "failed",
      hydration_attempt: 5,
      hydration_error_code: "MESSAGE_SOURCE_MISSING",
    });
  });
});
