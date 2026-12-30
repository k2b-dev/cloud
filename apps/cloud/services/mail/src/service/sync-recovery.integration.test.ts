import { afterAll, beforeAll, expect, jest, spyOn, test } from "bun:test";
import { connections, createSql, redis, sql } from "@k2b/cloud";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { initializeTestPlatform, suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { countPostgresRoundTrips } from "../../test/postgres-round-trips";
import { type ConnectorVerification, type ProviderConnectionInput, unavailableProviderLimitSnapshot } from "../contracts";
import { newShortId } from "../lib/short-id";
import type { MailRequestContext } from "./auth";
import { sha256Json } from "./canonical";
import { createMailCommand } from "./commands";
import type { ConnectorEnvelope } from "./connectors";
import { imapSmtpConnector } from "./connectors";
import { getMailboxOperationalHealth } from "./health";
import { loadImapPushPlan } from "./imap-push-runtime";
import { createMailbox, updateMailbox } from "./mailboxes";
import { executeMaintenanceCommand } from "./maintenance-runtime";
import { getMailboxOperations } from "./operations";
import { createProviderConnection, replaceProviderConnection } from "./provider-connections";
import {
  acquireProviderLease,
  MAIL_PROVIDER_OPERATION_LEASE_MS,
  onParkedProviderWaiterWake,
  providerBreakerOpenForMs,
  recordProviderReachable,
  releaseProviderLease,
  wakeParkedProviderWaiter,
} from "./provider-operation-lock";
import { takeFolderSyncActivity } from "./sync-activity";
import {
  claimFence,
  commitSyncBatch,
  enqueueFolderSync,
  requestedSyncProgress,
  runSyncFolderJob,
  submitDueFolderSyncs,
  syncFolderBatch,
} from "./sync-runtime";

const suite = suiteFor("database", "nats", "valkey");

const EMPTY_INBOX = { uidValidity: "10", uidNext: 1, highestModseq: "1", messages: 0 };
const connectTimeout = () => Object.assign(new Error("Failed to establish connection in required time"), { code: "CONNECT_TIMEOUT" });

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

const connectionInput = (account: string, password: string): ProviderConnectionInput => ({
  name: `Recovery ${account}`,
  email: account,
  username: account,
  imap: { host: "imap.example.test", port: 993, tlsMode: "implicit" },
  smtp: { host: "smtp.example.test", port: 587, tlsMode: "starttls" },
  secret: { kind: "password", password },
});

type SyncFixture = { mailboxId: string; connectionId: string; resourceId: string; bindingId: string; folderId: string; account: string };

suite("mail sync recovery", () => {
  const suffix = crypto.randomUUID().slice(0, 8);
  const mailboxIds: string[] = [];
  let userId = "";
  let ownerContext: MailRequestContext;

  const createSyncedMailbox = async (label: string): Promise<SyncFixture> => {
    const account = `${label}-${suffix}@example.test`;
    const mailbox = await createMailbox(ownerContext, { name: `Sync recovery ${label} ${suffix}` });
    if (!mailbox.ok) throw new Error(mailbox.error.message);
    mailboxIds.push(mailbox.data.id);
    const verify = spyOn(imapSmtpConnector, "verify").mockResolvedValue(fixtureVerification(account));
    let connectionId = "";
    try {
      const connection = await createProviderConnection({
        context: ownerContext,
        mailboxId: mailbox.data.id,
        input: connectionInput(account, "fixture-secret"),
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
    await sql`UPDATE mail.mailboxes SET health = 'active', health_reason = NULL WHERE id = ${mailbox.data.id}::uuid`;
    return { mailboxId: mailbox.data.id, connectionId, resourceId: resource!.id, bindingId: binding!.id, folderId: folder!.id, account };
  };

  const transportState = async (fixture: SyncFixture) => {
    const [state] = await sql<
      {
        resource_status: string;
        last_sync_at: Date | null;
        health: string;
        health_reason: string | null;
        binding_state: string;
        binding_verified_at: Date | null;
      }[]
    >`
      SELECT
        resource.status AS resource_status,
        resource.last_sync_at,
        mailbox.health,
        mailbox.health_reason,
        binding.state AS binding_state,
        binding.last_verified_at AS binding_verified_at
      FROM mail.remote_resources resource
      JOIN mail.mailboxes mailbox ON mailbox.id = resource.mailbox_id
      JOIN mail.provider_bindings binding ON binding.remote_resource_id = resource.id
      WHERE resource.id = ${fixture.resourceId}::uuid
    `;
    return state!;
  };

  // Runs a manual `sync folder` request the way the durable maintenance worker does.
  const requestFolderSync = async (fixture: SyncFixture, key: string): Promise<Record<string, unknown>> => {
    const command = await createMailCommand({
      context: ownerContext,
      mailboxId: fixture.mailboxId,
      input: { kind: "sync_folder", folderId: fixture.folderId, idempotencyKey: `${key}-${suffix}` },
      enqueue: false,
    });
    if (!command.ok) throw new Error(command.error.message);
    expect(await executeMaintenanceCommand(command.data.id)).toBe("confirmed");
    const [stored] = await sql<{ result: Record<string, unknown> | string }[]>`
      SELECT result FROM mail.commands WHERE id = ${command.data.id}::uuid
    `;
    return typeof stored?.result === "string" ? JSON.parse(stored.result) : (stored?.result ?? {});
  };

  const folderSyncStatus = async (fixture: SyncFixture): Promise<string | undefined> => {
    const [folder] = await sql<{ sync_status: string }[]>`SELECT sync_status FROM mail.folders WHERE id = ${fixture.folderId}::uuid`;
    return folder?.sync_status;
  };

  const degradeWithTimeout = async (fixture: SyncFixture): Promise<void> => {
    const status = spyOn(imapSmtpConnector, "getFolderStatus").mockRejectedValue(connectTimeout());
    try {
      await expect(syncFolderBatch(fixture.folderId, async () => undefined)).rejects.toMatchObject({ code: "CONNECT_TIMEOUT" });
    } finally {
      status.mockRestore();
    }
    expect(await transportState(fixture)).toMatchObject({
      resource_status: "degraded",
      health: "degraded",
      health_reason: "Failed to establish connection in required time",
      binding_state: "active",
    });
  };

  beforeAll(async () => {
    const uid = `mail-sync-recovery-${suffix}`;
    const [user] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name, admin)
      VALUES (${uid}, 'local', 'user', ${uid}, false)
      RETURNING id
    `;
    if (!user) throw new Error("Failed to create the sync recovery test user");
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
      requestId: `mail-sync-recovery-${suffix}`,
    };
  });

  afterAll(async () => {
    for (const mailboxId of mailboxIds) {
      const access = await sql<{ access_id: string }[]>`
        SELECT access_id FROM mail.mailbox_access WHERE mailbox_id = ${mailboxId}::uuid
      `;
      await sql`DELETE FROM mail.mailboxes WHERE id = ${mailboxId}::uuid`;
      for (const { access_id } of access) await sql`DELETE FROM auth.access WHERE id = ${access_id}::uuid`;
    }
    if (userId) await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
  });

  test("a sync timeout degrades the mailbox only until a sync after the provider answers again synchronizes it", async () => {
    const fixture = await createSyncedMailbox("timeout");
    const before = await transportState(fixture);
    await degradeWithTimeout(fixture);

    // The binding and its credential revision are still valid: push keeps listening.
    expect(await loadImapPushPlan(fixture.bindingId)).toMatchObject({ bindingId: fixture.bindingId, folderId: fixture.folderId });

    const status = spyOn(imapSmtpConnector, "getFolderStatus").mockResolvedValue(EMPTY_INBOX);
    try {
      // The timeout opened the mailbox's provider breaker: the next sync does not connect and says
      // so, until the breaker's window ends and a sync or IMAP push reaches the provider again, as here.
      await expect(syncFolderBatch(fixture.folderId, async () => undefined)).rejects.toMatchObject({ code: "PROVIDER_UNREACHABLE" });
      expect(status).not.toHaveBeenCalled();
      await recordProviderReachable(fixture.resourceId);
      await expect(syncFolderBatch(fixture.folderId, async () => undefined)).resolves.toMatchObject({ hasMore: false });
      expect(status).toHaveBeenCalledTimes(1);
    } finally {
      status.mockRestore();
    }

    const after = await transportState(fixture);
    expect(after).toMatchObject({ resource_status: "active", health: "active", health_reason: null, binding_state: "active" });
    expect(after.last_sync_at).not.toBeNull();
    // Recovery did not wait for a binding rediscovery.
    expect(after.binding_verified_at).toEqual(before.binding_verified_at);
    const runs = await sql<{ state: string; error_code: string | null }[]>`
      SELECT state, error_code FROM mail.sync_runs WHERE remote_resource_id = ${fixture.resourceId}::uuid ORDER BY started_at, id
    `;
    expect(runs).toEqual([
      { state: "failed", error_code: "CONNECT_TIMEOUT" },
      { state: "completed", error_code: null },
    ]);
  });

  test("a folder job that finds the mail server unreachable neither counts as done nor retries, and a manual sync tries it at once", async () => {
    const fixture = await createSyncedMailbox("unreachable");
    await degradeWithTimeout(fixture);
    const breakerWindow = async () =>
      Number(await redis.send("HGET", [`mail:provider-lease-line:{${fixture.resourceId}}:breaker`, "window"]));
    expect(await breakerWindow()).toBe(15_000);
    expect(await providerBreakerOpenForMs(fixture.resourceId)).toBeGreaterThan(0);
    takeFolderSyncActivity();

    const status = spyOn(imapSmtpConnector, "getFolderStatus").mockResolvedValue(EMPTY_INBOX);
    const resubmit = jest.fn();
    const meter = await meterSql();
    try {
      // Before, this turn found the lease "busy", resubmitted itself every few seconds, and settled
      // as a successful run 30 to 250 ms after a timeout, while nothing synchronized.
      const statements = await meter.during(() =>
        runSyncFolderJob({
          input: { folderId: fixture.folderId, remoteResourceId: fixture.resourceId },
          heartbeat: async () => undefined,
          resubmit,
        }),
      );
      // One statement: the folder records that its sync gave up, so a waiting sync request ends.
      expect(statements).toEqual([expect.stringContaining("UPDATE mail.folders SET sync_status = 'degraded'")]);
    } finally {
      await meter.close();
    }
    expect(status).not.toHaveBeenCalled();
    expect(resubmit).not.toHaveBeenCalled();
    expect(takeFolderSyncActivity().batches).toEqual({ unreachable: 1 });
    // A pushed change keeps its rank: its job comes back once, when the breaker's window ends.
    await runSyncFolderJob({
      input: { folderId: fixture.folderId, remoteResourceId: fixture.resourceId, pushed: true },
      heartbeat: async () => undefined,
      resubmit,
    });
    expect(resubmit).toHaveBeenCalledTimes(1);
    const [comeback] = resubmit.mock.calls[0] as [{ delayMs: number; input: Record<string, unknown> }];
    expect(comeback.input).toEqual({ folderId: fixture.folderId, backfill: false, remoteResourceId: fixture.resourceId, pushed: true });
    // When the breaker's window ends, not every few seconds.
    expect(comeback.delayMs).toBeGreaterThan(5_000);
    expect(status).not.toHaveBeenCalled();
    resubmit.mockClear();
    takeFolderSyncActivity();
    expect(await folderSyncStatus(fixture)).toBe("degraded");
    // The scheduler queues no check of the mailbox while its window is open.
    expect(await submitDueFolderSyncs(100_000)).not.toContain(fixture.folderId);

    // A person's sync tries the server at once: it closes the breaker before it queues the sync.
    expect(await requestFolderSync(fixture, "unreachable-sync")).toEqual({ folderId: fixture.folderId, queued: true });
    expect(await providerBreakerOpenForMs(fixture.resourceId)).toBe(0);
    // It keeps the window's length: a server that still does not answer waits the doubled window.
    expect(await breakerWindow()).toBe(15_000);
    // The sync runtime is not started here, so the manual sync queued no job and recorded no recent
    // request that would let the scheduler skip the folder.
    expect(await submitDueFolderSyncs(100_000)).toContain(fixture.folderId);
    try {
      await runSyncFolderJob({ input: { folderId: fixture.folderId }, heartbeat: async () => undefined, resubmit });
      expect(status).toHaveBeenCalledTimes(1);
    } finally {
      status.mockRestore();
    }
    expect(await transportState(fixture)).toMatchObject({ resource_status: "active", health: "active", health_reason: null });
    expect(await folderSyncStatus(fixture)).toBe("current");
  });

  test("a non-empty successful batch retains its completed history", async () => {
    const fixture = await createSyncedMailbox("changed-history");
    const status = spyOn(imapSmtpConnector, "getFolderStatus").mockResolvedValue({ ...EMPTY_INBOX, uidNext: 2, messages: 1 });
    const texts = spyOn(imapSmtpConnector, "fetchSmallSources").mockResolvedValue(undefined);
    const envelopes = spyOn(imapSmtpConnector, "fetchEnvelopeBatch").mockResolvedValue({
      messages: [
        {
          remoteRef: { kind: "imap", folderStableKey: "INBOX:10", uidValidity: "10", uid: "1", modseq: "1" },
          providerMessageId: null,
          providerThreadId: null,
          messageId: `<changed-${suffix}@example.test>`,
          inReplyTo: null,
          references: [],
          subject: "Changed batch",
          sentAt: null,
          internalDate: new Date("2026-07-01T10:00:00Z"),
          sizeBytes: 42,
          flags: [],
          labels: [],
          addresses: { from: [{ name: null, address: "sender@example.test" }], replyTo: [], to: [], cc: [], bcc: [] },
          mimeStructure: {},
        },
      ],
      nextHighUid: null,
    });
    const window = spyOn(imapSmtpConnector, "fetchUidWindow").mockResolvedValue([{ uid: 1, modseq: "1", flags: [], labels: [] }]);
    try {
      expect(await syncFolderBatch(fixture.folderId, async () => undefined)).toMatchObject({ imported: 1 });
      expect(
        await sql<{ state: string; imported: string }[]>`SELECT state, stats ->> 'imported' AS imported FROM mail.sync_runs
        WHERE remote_resource_id = ${fixture.resourceId}::uuid`,
      ).toEqual([{ state: "completed", imported: "1" }]);
    } finally {
      status.mockRestore();
      envelopes.mockRestore();
      texts.mockRestore();
      window.mockRestore();
    }
  });

  test("a degraded mailbox still waits for a changed credential to be verified again", async () => {
    const fixture = await createSyncedMailbox("credential");
    await degradeWithTimeout(fixture);

    const verify = spyOn(imapSmtpConnector, "verify").mockResolvedValue(fixtureVerification(fixture.account));
    try {
      const replaced = await replaceProviderConnection({
        context: ownerContext,
        connectionId: fixture.connectionId,
        input: connectionInput(fixture.account, "rotated-secret"),
      });
      if (!replaced.ok) throw new Error(replaced.error.message);
    } finally {
      verify.mockRestore();
    }
    // The provider answered the new connection's verification, so the pause after the timeout no
    // longer holds back the binding's verification that the change requires.
    const verification = await acquireProviderLease({
      resource: fixture.resourceId,
      waiter: "credential-verification",
      priority: "sync",
      ttlMs: MAIL_PROVIDER_OPERATION_LEASE_MS,
    });
    expect(verification.lock).not.toBeNull();
    await releaseProviderLease(verification.lock!);
    const reason = "Provider credentials changed; verify the remote resource again";
    expect(await transportState(fixture)).toMatchObject({
      resource_status: "connection_required",
      health: "connection_required",
      health_reason: reason,
      binding_state: "pending",
    });

    // The request names the prerequisite instead of queueing a sync that cannot run, and keeps the reason intact.
    expect(await requestFolderSync(fixture, "credential-sync")).toEqual({
      folderId: fixture.folderId,
      queued: false,
      reason: `Mailbox transport is unavailable: ${reason}`,
    });
    expect(await transportState(fixture)).toMatchObject({ health: "connection_required", health_reason: reason });
    await expect(claimFence(fixture.resourceId, fixture.bindingId, "incremental")).rejects.toMatchObject({
      code: "MAILBOX_TRANSPORT_CHANGED",
    });
    expect(await loadImapPushPlan(fixture.bindingId)).toBeNull();
  });

  test("a sync that fails after an administrator paused the mailbox leaves it paused", async () => {
    const fixture = await createSyncedMailbox("pause-race");
    // Pausing does not fence a sync that is already talking to the provider.
    const status = spyOn(imapSmtpConnector, "getFolderStatus").mockImplementation(async () => {
      const paused = await updateMailbox({ context: ownerContext, mailboxId: fixture.mailboxId, syncEnabled: false });
      if (!paused.ok) throw new Error(paused.error.message);
      throw connectTimeout();
    });
    try {
      await expect(syncFolderBatch(fixture.folderId, async () => undefined)).rejects.toMatchObject({ code: "CONNECT_TIMEOUT" });
    } finally {
      status.mockRestore();
    }

    expect(await transportState(fixture)).toMatchObject({
      health: "paused",
      health_reason: "Synchronization paused by a mailbox administrator",
    });
    expect(await requestFolderSync(fixture, "pause-race-sync")).toEqual({
      folderId: fixture.folderId,
      queued: false,
      reason: "Mailbox transport is paused",
    });
  });

  test("a batch the database rejects fails once and waits instead of retrying", async () => {
    const fixture = await createSyncedMailbox("rejected");
    const envelope = (subject: string): ConnectorEnvelope => ({
      remoteRef: { kind: "imap", folderStableKey: "INBOX:10", uidValidity: "10", uid: "1", modseq: null },
      providerMessageId: null,
      providerThreadId: null,
      messageId: `<rejected-${suffix}@example.test>`,
      inReplyTo: null,
      references: [],
      subject,
      sentAt: null,
      internalDate: new Date("2026-07-01T10:00:00.000Z"),
      sizeBytes: 42,
      flags: [],
      labels: [],
      addresses: { from: [{ name: null, address: "sender@example.test" }], replyTo: [], to: [], cc: [], bcc: [] },
      mimeStructure: {},
    });
    const runJob = async (subject: string) => {
      const status = spyOn(imapSmtpConnector, "getFolderStatus").mockResolvedValue({
        ...EMPTY_INBOX,
        uidNext: 2,
        highestModseq: null,
        messages: 1,
      });
      const texts = spyOn(imapSmtpConnector, "fetchSmallSources").mockResolvedValue(undefined);
      const envelopes = spyOn(imapSmtpConnector, "fetchEnvelopeBatch").mockResolvedValue({
        messages: [envelope(subject)],
        nextHighUid: null,
      });
      const window = spyOn(imapSmtpConnector, "fetchUidWindow").mockResolvedValue([{ uid: 1, modseq: null, flags: [], labels: [] }]);
      const resubmits: { delayMs?: number }[] = [];
      try {
        await runSyncFolderJob({
          input: { folderId: fixture.folderId },
          heartbeat: async () => undefined,
          resubmit: (options) => resubmits.push(options ?? {}),
        });
      } finally {
        status.mockRestore();
        envelopes.mockRestore();
        texts.mockRestore();
        window.mockRestore();
      }
      const [folder] = await sql<{ sync_status: string }[]>`SELECT sync_status FROM mail.folders WHERE id = ${fixture.folderId}::uuid`;
      return { resubmits, syncStatus: folder?.sync_status };
    };

    // A connector that hands over text Postgres cannot store fails the same way on every attempt.
    expect(await runJob("Re\u0000port")).toEqual({ resubmits: [{ delayMs: 15 * 60_000 }], syncStatus: "degraded" });
    expect(await transportState(fixture)).toMatchObject({ resource_status: "degraded", health: "degraded", binding_state: "active" });

    // The next attempt with storable data resumes the folder.
    expect(await runJob("Report")).toEqual({ resubmits: [], syncStatus: "current" });
    expect(await transportState(fixture)).toMatchObject({ resource_status: "active", health: "active" });
    const runs = await sql<{ state: string; error_code: string | null }[]>`
      SELECT state, error_code FROM mail.sync_runs WHERE remote_resource_id = ${fixture.resourceId}::uuid ORDER BY started_at, id
    `;
    expect(runs).toEqual([
      { state: "failed", error_code: "ERR_POSTGRES_SERVER_ERROR" },
      { state: "completed", error_code: null },
    ]);
  });

  test("a degraded mailbox stays paused after an administrator pauses synchronization", async () => {
    const fixture = await createSyncedMailbox("paused");
    await degradeWithTimeout(fixture);
    const paused = await updateMailbox({ context: ownerContext, mailboxId: fixture.mailboxId, syncEnabled: false });
    expect(paused.ok && paused.data.health).toBe("paused");

    expect(await requestFolderSync(fixture, "paused-sync")).toEqual({
      folderId: fixture.folderId,
      queued: false,
      reason: "Mailbox transport is paused",
    });
    await expect(claimFence(fixture.resourceId, fixture.bindingId, "incremental")).rejects.toMatchObject({
      code: "MAILBOX_TRANSPORT_CHANGED",
    });
    expect(await loadImapPushPlan(fixture.bindingId)).toBeNull();
  });
  test("a changed quiet folder claims its fence before the STATUS its run records, and a reset during the check wins", async () => {
    const fixture = await createSyncedMailbox("quiet-change");
    const warm = spyOn(imapSmtpConnector, "getFolderStatus").mockResolvedValue(EMPTY_INBOX);
    try {
      await syncFolderBatch(fixture.folderId, async () => undefined);
      await syncFolderBatch(fixture.folderId, async () => undefined);
    } finally {
      warm.mockRestore();
    }
    const runningRun = async () =>
      (
        await sql<{ count: number }[]>`
          SELECT count(*)::int AS count FROM mail.sync_activity WHERE remote_resource_id = ${fixture.resourceId}::uuid AND state = 'running'`
      )[0]!.count > 0;

    // The quiet check reads STATUS without a run; the batch then reads it again under its run,
    // so a sync command that started meanwhile is not confirmed by a STATUS from before it.
    const claimedAtStatus: boolean[] = [];
    const changed = spyOn(imapSmtpConnector, "getFolderStatus").mockImplementation(async () => {
      claimedAtStatus.push(await runningRun());
      return { ...EMPTY_INBOX, messages: 1 };
    });
    try {
      await syncFolderBatch(fixture.folderId, async () => undefined);
    } finally {
      changed.mockRestore();
    }
    expect(claimedAtStatus).toEqual([false, true]);

    // A rebuild while the quiet check reads STATUS resets the folder; the batch must not write
    // its old cursor over the reset.
    let reset = false;
    const rebuilt = spyOn(imapSmtpConnector, "getFolderStatus").mockImplementation(async () => {
      if (!reset) {
        reset = true;
        await sql`UPDATE mail.folders SET envelope_cursor = '{}'::jsonb, sync_status = 'rebuilding' WHERE id = ${fixture.folderId}::uuid`;
        await sql`UPDATE mail.remote_resources SET sync_generation = sync_generation + 1 WHERE id = ${fixture.resourceId}::uuid`;
      }
      return { ...EMPTY_INBOX, messages: 2 };
    });
    try {
      await expect(syncFolderBatch(fixture.folderId, async () => undefined)).rejects.toMatchObject({ code: "STALE_SYNC_FENCE" });
    } finally {
      rebuilt.mockRestore();
    }
    const [folder] = await sql<{ envelope_cursor: unknown; sync_status: string }[]>`
      SELECT envelope_cursor, sync_status FROM mail.folders WHERE id = ${fixture.folderId}::uuid`;
    expect(folder).toEqual({ envelope_cursor: {}, sync_status: "rebuilding" });

    // A quiet check that fails after the folder's binding changed claims no fence and leaves the
    // failure state to the batch that owns the folder now.
    const quiet = await createSyncedMailbox("quiet-failure");
    const warmQuiet = spyOn(imapSmtpConnector, "getFolderStatus").mockResolvedValue(EMPTY_INBOX);
    try {
      await syncFolderBatch(quiet.folderId, async () => undefined);
      await syncFolderBatch(quiet.folderId, async () => undefined);
    } finally {
      warmQuiet.mockRestore();
    }
    const failing = spyOn(imapSmtpConnector, "getFolderStatus").mockImplementation(async () => {
      await sql`UPDATE mail.provider_bindings SET state = 'pending' WHERE id = ${quiet.bindingId}::uuid`;
      throw connectTimeout();
    });
    try {
      await expect(syncFolderBatch(quiet.folderId, async () => undefined)).rejects.toMatchObject({ code: "CONNECT_TIMEOUT" });
    } finally {
      failing.mockRestore();
    }
    expect(await transportState(quiet)).toMatchObject({ resource_status: "active", health: "active", binding_state: "pending" });
    const [binding] = await sql<{ last_error_code: string | null }[]>`
      SELECT last_error_code FROM mail.provider_bindings WHERE id = ${quiet.bindingId}::uuid`;
    expect(binding?.last_error_code).toBeNull();
  });

  test("a folder job's turn that finds the lease held parks and runs no database statement", async () => {
    const fixture = await createSyncedMailbox("busy-turn");
    const holder = await acquireProviderLease({
      resource: fixture.resourceId,
      waiter: `outbox:${crypto.randomUUID()}`,
      priority: "command",
      ttlMs: MAIL_PROVIDER_OPERATION_LEASE_MS,
    });
    if (!holder.lock) throw new Error("The test could not take the provider lease");
    const parked = `mail:provider-lease-line:{${fixture.resourceId}}:parked`;
    const waiter = `sync-folder:${fixture.folderId}`;
    const counter = await countPostgresRoundTrips(connections().database.url);
    const originalUrl = connections().database.url;
    try {
      process.env.DATABASE_URL = counter.url;
      await initializeTestPlatform();
      const turn = async (input: { folderId: string; remoteResourceId?: string }) => {
        let resubmitted: { delayMs?: number; input?: unknown } | undefined;
        const before = counter.count();
        await runSyncFolderJob({ input, heartbeat: async () => undefined, resubmit: (options) => (resubmitted = options) });
        return { statements: counter.count() - before, resubmitted };
      };
      // The first turn reads the folder's remote mailbox once and parks with it, asking for no retry.
      const first = await turn({ folderId: fixture.folderId });
      expect(first.statements).toBe(1);
      expect(first.resubmitted).toBeUndefined();
      expect(JSON.parse(String(await redis.send("HGET", [parked, waiter])))).toMatchObject({ remoteResourceId: fixture.resourceId });
      // A later job of the folder that finds the lease held asks the lease line only.
      const later = await turn({ folderId: fixture.folderId, remoteResourceId: fixture.resourceId });
      expect(later.statements).toBe(0);
      expect(later.resubmitted).toBeUndefined();
    } finally {
      process.env.DATABASE_URL = originalUrl;
      await initializeTestPlatform();
      await counter.close();
      await releaseProviderLease(holder.lock);
    }
  });

  test("a pushed folder job parks as a command, keeps the push for the next job of the folder, and wakes without a statement", async () => {
    const fixture = await createSyncedMailbox("pushed-turn");
    const holder = await acquireProviderLease({
      resource: fixture.resourceId,
      waiter: `outbox:${crypto.randomUUID()}`,
      priority: "command",
      ttlMs: MAIL_PROVIDER_OPERATION_LEASE_MS,
    });
    if (!holder.lock) throw new Error("The test could not take the provider lease");
    const priorities = `mail:provider-lease-line:{${fixture.resourceId}}:priorities`;
    const woken: string[] = [];
    const productionWaker = onParkedProviderWaiterWake(async (_waiter, left) => {
      woken.push(left);
    });
    const meter = await meterSql();
    try {
      const turn = async (input: { folderId: string; remoteResourceId?: string; pushed?: boolean }) => {
        let resubmitted: { delayMs?: number; input?: unknown } | undefined;
        const statements = await meter.during(() =>
          runSyncFolderJob({ input, heartbeat: async () => undefined, resubmit: (options) => (resubmitted = options) }),
        );
        return { statements, resubmitted, priority: await redis.send("HGET", [priorities, `sync-folder:${fixture.folderId}`]) };
      };
      // A push as IMAP IDLE leaves it for the folder's job (enqueueFolderSync with `pushed`).
      for (const key of [`mail:sync-pushed:${fixture.folderId}`, `mail:sync-requested:${fixture.folderId}`]) {
        await redis.send("SET", [key, "1", "PX", "60000"]);
      }
      const left = {
        folderId: fixture.folderId,
        backfill: false,
        pushed: true,
        remoteResourceId: fixture.resourceId,
      };
      // The first turn reads the folder's remote mailbox, as every first turn does, and parks.
      const first = await turn({ folderId: fixture.folderId });
      expect(first.statements).toHaveLength(1);
      expect(first.priority).toBe("command");
      expect(first.resubmitted).toBeUndefined();
      // A scheduled job of the folder knows nothing of the push, yet keeps its rank and input.
      const later = await turn({ folderId: fixture.folderId, remoteResourceId: fixture.resourceId });
      expect(later.statements).toEqual([]);
      expect(later.priority).toBe("command");
      expect(later.resubmitted).toBeUndefined();
      // The holder's release wakes the parked job with the push it left, without a statement.
      expect(await meter.during(() => releaseProviderLease(holder.lock!))).toEqual([]);
      expect(woken.map((entry) => JSON.parse(entry))).toEqual([left]);
      // A wake whose job never ran, because its process stopped, leaves the waiter first in line
      // past the next scheduler run, whose wake repeats it instead of leaving the free lease to
      // nobody.
      const presentUntil = Number(
        await redis.send("ZSCORE", [`mail:provider-lease-line:{${fixture.resourceId}}:present`, `sync-folder:${fixture.folderId}`]),
      );
      expect(presentUntil - Date.now()).toBeGreaterThan(60_000);
      await wakeParkedProviderWaiter(fixture.resourceId);
      expect(woken.map((entry) => JSON.parse(entry))).toEqual([left, left]);
    } finally {
      onParkedProviderWaiterWake(productionWaker);
      await meter.close();
      await releaseProviderLease(holder.lock);
      await redis.send("DEL", [`mail:sync-pushed:${fixture.folderId}`, `mail:sync-requested:${fixture.folderId}`]);
    }
  });

  test("a folder job whose folder is gone leaves the provider breaker as it is", async () => {
    const fixture = await createSyncedMailbox("gone-folder");
    // The breaker's window ended: the next job probes the provider.
    const breaker = `mail:provider-lease-line:{${fixture.resourceId}}:breaker`;
    await redis.send("HSET", [breaker, "window", "5000", "until", String(Date.now() - 1_000)]);
    await redis.send("PEXPIRE", [breaker, "60000"]);
    try {
      await runSyncFolderJob({
        input: { folderId: crypto.randomUUID(), remoteResourceId: fixture.resourceId },
        heartbeat: async () => undefined,
        resubmit: () => undefined,
      });
      // It never reached the provider, so the breaker still waits for a real probe.
      expect(await redis.send("HGET", [breaker, "window"])).toBe("5000");
    } finally {
      await redis.send("DEL", [breaker]);
    }
  });

  /** Runs one `mail:sync-folder` job turn and returns whether it asked for a continuation. */
  const jobTurn = async (folderId: string): Promise<boolean> => {
    let continued = false;
    await runSyncFolderJob({
      input: { folderId },
      heartbeat: async () => undefined,
      resubmit: () => {
        continued = true;
      },
    });
    return continued;
  };
  const storedCursor = async (folderId: string) => {
    const [row] = await sql<{ envelope_cursor: Record<string, unknown> }[]>`
      SELECT envelope_cursor FROM mail.folders WHERE id = ${folderId}::uuid`;
    return row!.envelope_cursor;
  };
  const warmFolder = async (fixture: SyncFixture): Promise<void> => {
    const status = spyOn(imapSmtpConnector, "getFolderStatus").mockResolvedValue(EMPTY_INBOX);
    try {
      await syncFolderBatch(fixture.folderId, async () => undefined);
      await syncFolderBatch(fixture.folderId, async () => undefined);
    } finally {
      status.mockRestore();
    }
  };

  test("a flag walk never starts on an empty folder, and one left open there ends in one batch", async () => {
    const fixture = await createSyncedMailbox("empty-flag-walk");
    await warmFolder(fixture);
    const flagReads = spyOn(imapSmtpConnector, "fetchFlagChanges").mockResolvedValue([]);
    try {
      // A modification sequence bump on an empty folder needs no walk and no continuation.
      const bumped = spyOn(imapSmtpConnector, "getFolderStatus").mockResolvedValue({ ...EMPTY_INBOX, highestModseq: "5" });
      try {
        expect(await jobTurn(fixture.folderId)).toBe(false);
      } finally {
        bumped.mockRestore();
      }
      expect(await storedCursor(fixture.folderId)).toMatchObject({ highestModseq: "5", flagNextLow: null, flagMaxUid: null });

      // The cursors production holds from before: a walk over UIDs 1..0, with and without its
      // target. The next batch closes it and asks for no continuation; no migration is needed.
      for (const stuck of [
        { flagMaxUid: 0, flagNextLow: 1, flagTargetModseq: "8", highestModseq: "5" },
        { flagMaxUid: 0, flagNextLow: 1, flagTargetModseq: null, highestModseq: "8" },
      ]) {
        await sql`
          UPDATE mail.folders SET envelope_cursor = envelope_cursor || ${stuck}::jsonb WHERE id = ${fixture.folderId}::uuid`;
        const status = spyOn(imapSmtpConnector, "getFolderStatus").mockResolvedValue({ ...EMPTY_INBOX, highestModseq: "8" });
        try {
          expect(await jobTurn(fixture.folderId)).toBe(false);
        } finally {
          status.mockRestore();
        }
        expect(await storedCursor(fixture.folderId)).toMatchObject({
          highestModseq: "8",
          flagTargetModseq: null,
          flagNextLow: null,
          flagMaxUid: null,
        });
      }
      expect(flagReads).not.toHaveBeenCalled();
    } finally {
      flagReads.mockRestore();
    }
  });

  test("a flag walk over a folder ends after one batch per window", async () => {
    const fixture = await createSyncedMailbox("bounded-flag-walk");
    await warmFolder(fixture);
    // Mail holds UIDs up to 12,000; the provider's modification sequence moved on.
    await sql`
      UPDATE mail.folders
      SET envelope_cursor = envelope_cursor || '{"highestSeenUid": 12000, "countedMessages": 12000}'::jsonb
      WHERE id = ${fixture.folderId}::uuid`;
    const flagReads = spyOn(imapSmtpConnector, "fetchFlagChanges").mockResolvedValue([]);
    const status = spyOn(imapSmtpConnector, "getFolderStatus").mockResolvedValue({
      uidValidity: "10",
      uidNext: 12_001,
      highestModseq: "9",
      messages: 12_000,
    });
    try {
      let batches = 0;
      while (await jobTurn(fixture.folderId)) {
        batches += 1;
        if (batches > 10) throw new Error("The flag walk did not end");
      }
      // Three windows of 5,000 UIDs: two continuations, then the walk ends.
      expect(batches).toBe(2);
      expect(flagReads).toHaveBeenCalledTimes(3);
      expect(await storedCursor(fixture.folderId)).toMatchObject({ highestModseq: "9", flagNextLow: null, flagMaxUid: null });

      // A walk whose server stops reporting a modification sequence stops too, without claiming
      // the changes it did not read.
      status.mockResolvedValue({ uidValidity: "10", uidNext: 12_001, highestModseq: "12", messages: 12_000 });
      expect(await jobTurn(fixture.folderId)).toBe(true);
      // Without one, reconcile windows carry the flags instead.
      status.mockResolvedValue({ uidValidity: "10", uidNext: 12_001, highestModseq: null, messages: 12_000 });
      const windows = spyOn(imapSmtpConnector, "fetchUidWindow").mockResolvedValue([]);
      try {
        await syncFolderBatch(fixture.folderId, async () => undefined);
      } finally {
        windows.mockRestore();
      }
      expect(await storedCursor(fixture.folderId)).toMatchObject({ highestModseq: "9", flagNextLow: null, flagTargetModseq: null });
    } finally {
      status.mockRestore();
      flagReads.mockRestore();
    }
  });

  test("idle commits keep one folder checkpoint without history and preserve freshness and recovery", async () => {
    const fixture = await createSyncedMailbox("idle-writes");
    const status = spyOn(imapSmtpConnector, "getFolderStatus").mockResolvedValue(EMPTY_INBOX);
    try {
      await syncFolderBatch(fixture.folderId, async () => undefined);
      await syncFolderBatch(fixture.folderId, async () => undefined);
    } finally {
      status.mockRestore();
    }
    const [folder] = await sql<Parameters<typeof commitSyncBatch>[0]["folder"][]>`
      SELECT id AS folder_id, ${fixture.mailboxId}::uuid AS mailbox_id, remote_resource_id,
        0 AS sync_generation, envelope_cursor, role FROM mail.folders WHERE id = ${fixture.folderId}::uuid
    `;
    if (!folder || typeof folder.envelope_cursor === "string") throw new Error("Missing initialized folder cursor");
    const cursor = folder.envelope_cursor;
    await sql`CREATE TABLE mail.idle_write_probe (table_name text, operation text)`;
    await sql
      .unsafe(`CREATE FUNCTION mail.record_idle_write() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN INSERT INTO mail.idle_write_probe VALUES (TG_TABLE_NAME, TG_OP); RETURN NEW; END $$`)
      .simple();
    const tables = [
      "remote_resources",
      "sync_runs",
      "folders",
      "binding_folder_refs",
      "provider_bindings",
      "provider_connections",
      "mailboxes",
    ];
    for (const table of tables)
      await sql
        .unsafe(`CREATE TRIGGER idle_write_probe AFTER INSERT OR UPDATE OR DELETE ON mail.${table}
      FOR EACH ROW EXECUTE FUNCTION mail.record_idle_write()`)
        .simple();
    const counter = await countPostgresRoundTrips(connections().database.url);
    const measured = createSql({ url: counter.url, max: 1, tls: false });
    const commit = async (secretRevision = 1, afterClaim?: () => Promise<void>) => {
      const fence = await claimFence(fixture.resourceId, fixture.bindingId, "incremental", fixture.folderId, measured);
      await afterClaim?.();
      return commitSyncBatch({
        db: measured,
        folder,
        folderId: fixture.folderId,
        bindingId: fixture.bindingId,
        secretRevision,
        fence,
        status: EMPTY_INBOX,
        beforeCursor: cursor,
        cursor: structuredClone(cursor),
        uidValidityChanged: false,
        envelopeBatch: null,
        envelopeKind: null,
        flagChanges: [],
        reconcileWindow: null,
      });
    };
    try {
      await measured`SELECT 1`;
      await sql`UPDATE mail.remote_resources SET last_sync_at = '2026-01-01' WHERE id = ${fixture.resourceId}::uuid`;
      await sql`TRUNCATE mail.idle_write_probe`;
      const before = counter.count();
      await commit();
      const statements = counter.count() - before;
      const writes = await sql<{ table_name: string; count: number }[]>`
        SELECT table_name, count(*)::int AS count FROM mail.idle_write_probe GROUP BY table_name ORDER BY table_name
      `;
      console.info("idle sync run", { statements, writes });
      expect(statements).toBe(14); // Includes BEGIN/COMMIT for both fence claim and commit; the Drafts role rides on the folder lock.
      expect(writes).toEqual([
        { table_name: "folders", count: 1 },
        { table_name: "provider_bindings", count: 1 },
        { table_name: "remote_resources", count: 2 },
      ]);
      const health = await getMailboxOperationalHealth(ownerContext, fixture.mailboxId);
      const operations = await getMailboxOperations(ownerContext, fixture.mailboxId);
      const state = await transportState(fixture);
      expect(state.last_sync_at!.getTime()).toBeGreaterThan(new Date("2026-01-01").getTime());
      expect(health.ok).toBe(true);
      expect(operations.ok).toBe(true);
      if (health.ok) expect(JSON.stringify(health.data)).toContain(state.last_sync_at!.toISOString());
      if (operations.ok) expect(JSON.stringify(operations.data)).toContain(state.last_sync_at!.toISOString());
      expect(state.health).toBe("active");
      expect(await sql`SELECT id FROM mail.sync_runs WHERE remote_resource_id = ${fixture.resourceId}::uuid`).toHaveLength(0);
      const [checkpoint] = await sql<{ last_sync_snapshot: Record<string, unknown> }[]>`
        SELECT last_sync_snapshot FROM mail.folders WHERE id = ${fixture.folderId}::uuid`;
      expect(checkpoint?.last_sync_snapshot).toMatchObject({ uidValidity: "10", statusHighUid: 0, statusModseq: "1" });

      // Pruning history while a batch owns the resource cannot discard its start time.
      let reservation: string | undefined;
      await commit(1, async () => {
        await sql`DELETE FROM mail.sync_runs WHERE remote_resource_id = ${fixture.resourceId}::uuid`;
        const [claim] = await sql<{ started: string }[]>`
          SELECT to_jsonb(started_at) #>> '{}' AS started FROM mail.sync_activity
          WHERE remote_resource_id = ${fixture.resourceId}::uuid AND state = 'running'`;
        reservation = claim?.started;
      });
      expect(reservation).toBeDefined();
      const [preserved] = await sql`SELECT last_sync_snapshot FROM mail.folders WHERE id = ${fixture.folderId}::uuid`;
      expect(preserved?.last_sync_snapshot).toEqual({ ...checkpoint?.last_sync_snapshot, startedAt: reservation });

      // An upgraded folder starts with NULL; it remains pending until a new checkpoint commits.
      await sql`UPDATE mail.folders SET last_sync_snapshot = NULL WHERE id = ${fixture.folderId}::uuid`;
      const [upgradeRequest] = await sql<{ since: Date }[]>`SELECT clock_timestamp() AS since`;
      const upgradeProgress = () =>
        requestedSyncProgress({
          mailboxId: fixture.mailboxId,
          requests: [{ id: "upgrade", folderId: fixture.folderId, since: upgradeRequest!.since }],
        });
      expect((await upgradeProgress()).get("upgrade")).toEqual({ folders: 1, synced: 0, failed: 0 });
      await commit();
      expect((await upgradeProgress()).get("upgrade")).toEqual({ folders: 1, synced: 1, failed: 0 });

      // Count a whole warmed idle folder batch as well as the commit seam above.
      const originalUrl = connections().database.url;
      const idleStatus = spyOn(imapSmtpConnector, "getFolderStatus").mockResolvedValue(EMPTY_INBOX);
      try {
        process.env.DATABASE_URL = counter.url;
        await initializeTestPlatform();
        await sql`TRUNCATE mail.idle_write_probe`;
        const beforeBatch = counter.count();
        const batch = await syncFolderBatch(fixture.folderId, async () => undefined);
        const batchStatements = counter.count() - beforeBatch;
        const batchWrites = await sql<{ table_name: string; count: number }[]>`
          SELECT table_name, count(*)::int AS count FROM mail.idle_write_probe GROUP BY table_name ORDER BY table_name`;
        console.info("whole idle folder batch", { statements: batchStatements, writes: batchWrites });
        // An unchanged folder claims no fence and commits nothing: was 24 commands and five row writes.
        expect(batchStatements).toBe(7);
        expect(batch).toMatchObject({ unchanged: true, imported: 0, flagsUpdated: 0, removed: 0, hasMore: false });
        expect(batchWrites).toEqual([]);

        // Its sync time moves on at most once a minute, without a run.
        const runs = async () =>
          (
            await sql<
              { count: number }[]
            >`SELECT count(*)::int AS count FROM mail.sync_runs WHERE remote_resource_id = ${fixture.resourceId}::uuid`
          )[0]!.count;
        const runsBefore = await runs();
        await sql`UPDATE mail.remote_resources SET last_sync_at = now() - interval '2 minutes' WHERE id = ${fixture.resourceId}::uuid`;
        await sql`TRUNCATE mail.idle_write_probe`;
        const staleCheck = counter.count();
        expect(await syncFolderBatch(fixture.folderId, async () => undefined)).toMatchObject({ unchanged: true });
        console.info("idle folder batch with an old sync time", { statements: counter.count() - staleCheck });
        expect(await sql<{ table_name: string }[]>`SELECT table_name FROM mail.idle_write_probe`).toEqual([
          { table_name: "remote_resources" },
        ]);
        expect((await transportState(fixture)).last_sync_at!.getTime()).toBeGreaterThan(Date.now() - 30_000);
        expect(await runs()).toBe(runsBefore);

        // The process counts what asked for a sync and how each batch ended.
        takeFolderSyncActivity();
        await runSyncFolderJob({ input: { folderId: fixture.folderId }, heartbeat: async () => undefined, resubmit: () => undefined });
        expect(takeFolderSyncActivity()).toEqual({ triggers: {}, batches: { unchanged: 1 } });

        // A waiting sync command gets a checkpoint without an empty history row.
        const [request] = await sql<{ since: Date }[]>`SELECT clock_timestamp() AS since`;
        await enqueueFolderSync(fixture.folderId, { trigger: "maintenance", awaited: true });
        expect(await syncFolderBatch(fixture.folderId, async () => undefined)).not.toHaveProperty("unchanged");
        expect(await runs()).toBe(runsBefore);
        expect(
          (
            await requestedSyncProgress({
              mailboxId: fixture.mailboxId,
              requests: [{ id: "checkpoint", folderId: fixture.folderId, since: request!.since }],
            })
          ).get("checkpoint"),
        ).toEqual({ folders: 1, synced: 1, failed: 0 });
        expect(takeFolderSyncActivity().triggers).toEqual({ maintenance: 1 });
      } finally {
        idleStatus.mockRestore();
        process.env.DATABASE_URL = originalUrl;
        await initializeTestPlatform();
      }

      // A changed provider cursor, error and mailbox health must still write immediately.
      await sql`UPDATE mail.binding_folder_refs SET uid_next = 99 WHERE binding_id = ${fixture.bindingId}::uuid`;
      await sql`UPDATE mail.provider_connections SET last_error_code = 'OLD_FAILURE', last_error_message = 'old' WHERE id = ${fixture.connectionId}::uuid`;
      await sql`UPDATE mail.mailboxes SET health = 'degraded', health_reason = 'old' WHERE id = ${fixture.mailboxId}::uuid`;
      await sql`UPDATE mail.folders SET sync_status = 'syncing' WHERE id = ${fixture.folderId}::uuid`;
      await sql`TRUNCATE mail.idle_write_probe`;
      await commit();
      for (const table of ["binding_folder_refs", "provider_connections", "mailboxes", "folders"]) {
        expect(await sql`SELECT 1 FROM mail.idle_write_probe WHERE table_name = ${table}`).toHaveLength(1);
      }
      expect((await transportState(fixture)).health).toBe("active");
      expect(
        await sql<{ state: string }[]>`SELECT state FROM mail.sync_runs WHERE remote_resource_id = ${fixture.resourceId}::uuid`,
      ).toEqual([{ state: "completed" }]);

      // Each error owner can require one empty recovery; later empty commits leave no extra run.
      for (const [table, id] of [
        ["provider_bindings", fixture.bindingId],
        ["remote_resources", fixture.resourceId],
      ] as const) {
        await sql`DELETE FROM mail.sync_runs WHERE remote_resource_id = ${fixture.resourceId}::uuid`;
        await sql.unsafe(`UPDATE mail.${table} SET last_error_message = 'old' WHERE id = $1::uuid`, [id]);
        await commit();
        await commit();
        expect(
          await sql<{ state: string }[]>`SELECT state FROM mail.sync_runs WHERE remote_resource_id = ${fixture.resourceId}::uuid`,
        ).toEqual([{ state: "completed" }]);
      }
      // Only a folder predating the flag must recover from the last terminal run alone.
      await sql`UPDATE mail.folders SET sync_recovery_pending = NULL WHERE id = ${fixture.folderId}::uuid`;
      await sql`DELETE FROM mail.sync_runs WHERE remote_resource_id = ${fixture.resourceId}::uuid`;
      await sql`INSERT INTO mail.sync_runs (remote_resource_id, binding_id, fence_token, generation, kind, state, stats)
        VALUES (${fixture.resourceId}::uuid, ${fixture.bindingId}::uuid, 1, 1, 'incremental', 'failed',
          ${{ folderId: fixture.folderId }}::jsonb)`;
      const recoveredStatus = spyOn(imapSmtpConnector, "getFolderStatus").mockResolvedValue(EMPTY_INBOX);
      try {
        await syncFolderBatch(fixture.folderId, async () => undefined);
        await syncFolderBatch(fixture.folderId, async () => undefined);
      } finally {
        recoveredStatus.mockRestore();
      }
      expect(
        await sql<
          { state: string }[]
        >`SELECT state FROM mail.sync_runs WHERE remote_resource_id = ${fixture.resourceId}::uuid ORDER BY started_at, id`,
      ).toEqual([{ state: "failed" }, { state: "completed" }]);
      const [success] = await sql`SELECT cursor_before, cursor_after, stats FROM mail.sync_runs
        WHERE remote_resource_id = ${fixture.resourceId}::uuid AND state = 'completed'`;
      expect(success).toMatchObject({ cursor_before: {}, cursor_after: null, stats: { folderId: fixture.folderId } });
      // The three-day success expires before the thirty-day error. The folder remains healthy.
      await sql`DELETE FROM mail.sync_runs WHERE remote_resource_id = ${fixture.resourceId}::uuid AND state = 'completed'`;
      await commit();
      expect(
        await sql<{ state: string }[]>`SELECT state FROM mail.sync_runs WHERE remote_resource_id = ${fixture.resourceId}::uuid`,
      ).toEqual([{ state: "failed" }]);
      // FK checks and hydration hold KEY SHARE; idle metadata must remain compatible.
      await measured`SET lock_timeout = '2s'`;
      try {
        await sql.begin(async (locker) => {
          await locker`SELECT id FROM mail.mailboxes WHERE id = ${fixture.mailboxId}::uuid FOR KEY SHARE`;
          await locker`SELECT id FROM mail.provider_connections WHERE id = ${fixture.connectionId}::uuid FOR KEY SHARE`;
          await commit();
        });
      } finally {
        await measured`RESET lock_timeout`;
      }
      await expect(
        commit(1, async () => {
          await sql`UPDATE mail.provider_connections SET secret_revision = 2 WHERE id = ${fixture.connectionId}::uuid`;
        }),
      ).rejects.toMatchObject({ code: "STALE_SYNC_BINDING", message: "Sync credentials changed before commit" });
    } finally {
      await measured.close();
      await counter.close();
      for (const table of tables) await sql.unsafe(`DROP TRIGGER idle_write_probe ON mail.${table}`).simple();
      await sql`DROP FUNCTION mail.record_idle_write()`;
      await sql`DROP TABLE mail.idle_write_probe`;
    }
  });
});
