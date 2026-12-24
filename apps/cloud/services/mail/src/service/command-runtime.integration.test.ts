import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { serviceAccountCredentials } from "@k2b/cloud/services";
import { withAdminOAuth } from "../../../../../../scripts/fixtures/admin-oauth";
import { uniqueCallerAddress } from "../../../../../../scripts/fixtures/caller-address";
import { personalApiKeys } from "../../../../../../scripts/fixtures/personal-api-keys";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import "../../../../../../scripts/fixtures/authorization-preload";
import mailApi from "../api";
import { type ConnectorVerification, mailCommandSchema, unavailableProviderLimitSnapshot } from "../contracts";
import { newShortId } from "../lib/short-id";
import { grantMailboxAccess } from "./access";
import type { MailRequestContext } from "./auth";
import { rediscoverProviderBinding } from "./bindings";
import { sha256Json } from "./canonical";
import { executeMutationCommand, runMailboxCommandsJob } from "./command-runtime";
import { createActorCommand } from "./commands";
import { imapSmtpConnector } from "./connectors";
import { checkCommandKeepProtection } from "./conversation-keep-rules";
import { keepConversation, releaseConversationKeep } from "./conversation-keeps";
import { createMailbox } from "./mailboxes";
import { getMessage } from "./messages";
import { createProviderConnection } from "./provider-connections";
import { MAIL_PROVIDER_OPERATION_LEASE_MS, mailProviderOperationMutex, recordProviderReachable } from "./provider-operation-lock";

const suite = suiteFor("database", "nats", "valkey");

const contextFor = (user: { id: string; uid: string }): MailRequestContext => ({
  actor: {
    kind: "user",
    user: {
      id: user.id,
      uid: user.uid,
      provider: "local",
      profile: "user",
      displayName: user.uid,
      givenName: "Mail",
      sn: "Test",
      mail: `${user.uid}@example.com`,
      roles: ["admin", "user"],
      memberofGroupIds: [],
      memberofGroups: [],
      admin: true,
    } as never,
  },
  accessSubject: { type: "user", userId: user.id },
  requestId: `mail-command-runtime-${user.uid}`,
});

const FOLDER_RIGHTS = ["read", "write_flags", "insert", "move", "delete_messages"];

const remoteFolder = (path: string, uidValidity: string, role: "inbox" | "archive") => ({
  stableKey: `${path}:${uidValidity}`,
  path,
  name: path,
  delimiter: "/",
  parentPath: null,
  role,
  subscribed: true,
  selectable: true,
  uidValidity,
  uidNext: "1",
  highestModseq: "1",
  rights: FOLDER_RIGHTS,
  rightsSource: "acl" as const,
});

/** A provider that supports neither MOVE nor UIDPLUS cannot remove the source of a move. */
const fixtureVerification = (): ConnectorVerification => ({
  authenticatedPrincipal: "runtime@example.com",
  serverIdentity: { serverInfo: { name: "fixture" } },
  capabilities: {
    idle: true,
    condstore: false,
    qresync: false,
    move: false,
    uidplus: false,
    namespace: true,
    listExtended: true,
    specialUse: true,
    acl: true,
    notify: false,
    quota: false,
    gmailExtensions: false,
  },
  limits: unavailableProviderLimitSnapshot(),
  accounts: [
    {
      id: "runtime@example.com",
      name: "Runtime fixture",
      locator: {},
      namespaces: [{ kind: "personal", prefix: "", delimiter: "/" }],
    },
  ],
});

suite("mail command runtime provider safety", () => {
  const suffix = crypto.randomUUID().slice(0, 8);
  const userIds: string[] = [];
  let mailboxId = "";
  let bindingId = "";
  let inboxFolderId = "";
  let archiveFolderId = "";
  let adminContext: MailRequestContext;

  beforeAll(async () => {
    const uid = `mail-command-runtime-${suffix}`;
    const [admin] = await sql<{ id: string; uid: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name, admin)
      VALUES (${uid}, 'local', 'user', ${uid}, true)
      RETURNING id, uid
    `;
    if (!admin) throw new Error("Failed to create the command runtime test user");
    userIds.push(admin.id);
    adminContext = contextFor(admin);

    const mailbox = await createMailbox(adminContext, { name: `Runtime ${suffix}` });
    if (!mailbox.ok) throw new Error(mailbox.error.message);
    mailboxId = mailbox.data.id;

    const verify = spyOn(imapSmtpConnector, "verify").mockResolvedValue(fixtureVerification());
    const discover = spyOn(imapSmtpConnector, "discoverFolders").mockResolvedValue([
      remoteFolder("INBOX", "10", "inbox"),
      remoteFolder("Archive", "20", "archive"),
    ]);
    try {
      const connection = await createProviderConnection({
        context: adminContext,
        mailboxId,
        input: {
          name: `Runtime fixture ${suffix}`,
          email: "runtime@example.com",
          username: "runtime@example.com",
          imap: { host: "imap.example.com", port: 993, tlsMode: "implicit" },
          smtp: { host: "smtp.example.com", port: 587, tlsMode: "starttls" },
          secret: { kind: "password", password: "fixture-secret" },
        },
      });
      if (!connection.ok) throw new Error(connection.error.message);

      const serverKey = sha256Json({
        host: "imap.example.com",
        port: 993,
        tlsMode: "implicit",
        serverInfo: { name: "fixture" },
      });
      const folders = [remoteFolder("INBOX", "10", "inbox"), remoteFolder("Archive", "20", "archive")];
      const evidence = {
        version: 1,
        serverKey,
        accountId: "runtime@example.com",
        namespaces: [{ kind: "personal", prefix: "", delimiter: "/" }],
        folders: folders.map((folder) => ({
          relativePath: folder.path,
          parentRelativePath: null,
          name: folder.name,
          role: folder.role,
          remotePath: folder.path,
          delimiter: folder.delimiter,
          selectable: folder.selectable,
          subscribed: folder.subscribed,
          uidValidity: folder.uidValidity,
          uidNext: folder.uidNext,
          highestModseq: folder.highestModseq,
          rights: folder.rights,
          rightsSource: folder.rightsSource,
        })),
      };
      const scope = sha256Json(evidence);
      const [resource] = await sql<{ id: string }[]>`
        INSERT INTO mail.remote_resources (
          mailbox_id, remote_locator, server_identity, scope_fingerprint, status, discovery_generation
        )
        VALUES (${mailboxId}::uuid, ${{ accountId: "runtime@example.com" }}::jsonb, '{}'::jsonb, ${scope}, 'active', 0)
        RETURNING id
      `;
      const [binding] = await sql<{ id: string }[]>`
        INSERT INTO mail.provider_bindings (
          remote_resource_id, connection_id, state, authenticated_principal, remote_locator,
          capabilities, rights, verification_evidence, verified_scope_fingerprint,
          verified_secret_revision, last_verified_at
        )
        VALUES (
          ${resource!.id}::uuid, ${connection.data.connection.id}::uuid, 'active', 'runtime@example.com',
          ${{ accountId: "runtime@example.com" }}::jsonb,
          ${fixtureVerification().capabilities}::jsonb, '{}'::jsonb,
          ${evidence}::jsonb, ${scope}, 1, now()
        )
        RETURNING id
      `;
      bindingId = binding!.id;
      await rediscoverProviderBinding({ bindingId });
    } finally {
      discover.mockRestore();
      verify.mockRestore();
    }

    const [inbox] = await sql<{ id: string }[]>`
      SELECT folder.id
      FROM mail.folders folder
      JOIN mail.binding_folder_refs ref ON ref.folder_id = folder.id
      WHERE ref.binding_id = ${bindingId}::uuid AND ref.remote_path = 'INBOX'
    `;
    const [archive] = await sql<{ id: string }[]>`
      SELECT folder.id
      FROM mail.folders folder
      JOIN mail.binding_folder_refs ref ON ref.folder_id = folder.id
      WHERE ref.binding_id = ${bindingId}::uuid AND ref.remote_path = 'Archive'
    `;
    if (!inbox || !archive) throw new Error("Failed to discover the command runtime fixture folders");
    inboxFolderId = inbox.id;
    archiveFolderId = archive.id;
  });

  afterAll(async () => {
    if (mailboxId) {
      const access = await sql<{ access_id: string }[]>`
        SELECT access_id FROM mail.mailbox_access WHERE mailbox_id = ${mailboxId}::uuid
      `;
      await sql`DELETE FROM mail.mailboxes WHERE id = ${mailboxId}::uuid`;
      if (access.length > 0) {
        await sql`
          DELETE FROM auth.access
          WHERE id IN (SELECT value::uuid FROM jsonb_array_elements_text(${access.map((item) => item.access_id)}::jsonb))
        `;
      }
    }
    if (userIds.length > 0) {
      await sql`DELETE FROM auth.users WHERE id IN (SELECT value::uuid FROM jsonb_array_elements_text(${userIds}::jsonb))`;
    }
  });

  test("refuses a move when the provider cannot remove the source", async () => {
    const [message] = await sql<{ id: string }[]>`
      INSERT INTO mail.message_contents (short_id,
        mailbox_id, message_id, subject, internal_date, size_bytes, content_hash, hydration_status
      ) VALUES (${newShortId()},
        ${mailboxId}::uuid,
        ${`<unsafe-move-${suffix}@example.com>`},
        'Unsafe move',
        now(),
        1,
        ${sha256Json({ fixture: "unsafe-move", suffix })},
        'complete'
      ) RETURNING id
    `;
    const [remoteRef] = await sql<{ id: string }[]>`
      INSERT INTO mail.remote_message_refs (folder_id, message_id, uid_validity, uid)
      VALUES (${inboxFolderId}::uuid, ${message!.id}::uuid, 10, 424242)
      RETURNING id
    `;
    await sql`
      INSERT INTO mail.message_placements (remote_message_ref_id, folder_id, message_id)
      VALUES (${remoteRef!.id}::uuid, ${inboxFolderId}::uuid, ${message!.id}::uuid)
    `;

    const providerState = spyOn(imapSmtpConnector, "getMessageState").mockResolvedValue({
      exists: true,
      flags: [],
      keywords: [],
      messageId: `<unsafe-move-${suffix}@example.com>`,
      modseq: "1",
    });
    const move = spyOn(imapSmtpConnector, "moveMessages").mockRejectedValue(new Error("an unsafe move reached the provider"));
    const copy = spyOn(imapSmtpConnector, "copy").mockRejectedValue(new Error("an unsafe move reached the provider"));
    try {
      const command = await createActorCommand({
        context: adminContext,
        mailboxId,
        enqueue: false,
        input: {
          kind: "move",
          messageId: message!.id,
          sourceFolderId: inboxFolderId,
          destinationFolderId: archiveFolderId,
          idempotencyKey: `unsafe-move-${suffix}`,
        },
      });
      expect(command.ok).toBe(true);
      if (!command.ok) return;
      const outcome = await executeMutationCommand(command.data.id);
      expect(move).not.toHaveBeenCalled();
      expect(copy).not.toHaveBeenCalled();
      const [state] = await sql<{ state: string; last_error_code: string | null; provider_effect_started_at: Date | null }[]>`
        SELECT state, last_error_code, provider_effect_started_at FROM mail.commands WHERE id = ${command.data.id}::uuid
      `;
      expect({ outcome, code: state?.last_error_code }).toEqual({ outcome: "failed", code: "SAFE_MOVE_UNSUPPORTED" });
      expect(state?.provider_effect_started_at).toBeNull();
      const [placement] = await sql<{ folder_id: string; deleted_at: Date | null; stale_at: Date | null }[]>`
        SELECT placement.folder_id, placement.deleted_at, ref.stale_at
        FROM mail.message_placements placement
        JOIN mail.remote_message_refs ref ON ref.id = placement.remote_message_ref_id
        WHERE placement.remote_message_ref_id = ${remoteRef!.id}::uuid
      `;
      expect(placement).toEqual({ folder_id: inboxFolderId, deleted_at: null, stale_at: null });
    } finally {
      copy.mockRestore();
      move.mockRestore();
      providerState.mockRestore();
    }
  }, 15_000);
  const inboxMessage = async (key: string, uid: number) => {
    const rfcMessageId = `<${key}-${suffix}@example.com>`;
    const [message] = await sql<{ id: string }[]>`
      INSERT INTO mail.message_contents (short_id,
        mailbox_id, message_id, subject, internal_date, size_bytes, content_hash, hydration_status
      ) VALUES (${newShortId()},
        ${mailboxId}::uuid, ${rfcMessageId}, 'Delete fixture', now(), 1, ${sha256Json({ fixture: key, suffix })}, 'complete'
      ) RETURNING id
    `;
    const [remoteRef] = await sql<{ id: string }[]>`
      INSERT INTO mail.remote_message_refs (folder_id, message_id, uid_validity, uid)
      VALUES (${inboxFolderId}::uuid, ${message!.id}::uuid, 10, ${uid})
      RETURNING id
    `;
    await sql`
      INSERT INTO mail.message_placements (remote_message_ref_id, folder_id, message_id)
      VALUES (${remoteRef!.id}::uuid, ${inboxFolderId}::uuid, ${message!.id}::uuid)
    `;
    return { id: message!.id, rfcMessageId };
  };

  /**
   * A provider whose message exists until it is deleted; each queued failure rejects one state lookup first.
   * `whileDeleting` runs while the server deletes the message, after the command marked its effect.
   */
  const deletingProvider = (rfcMessageId: string, failures: Error[] = [], whileDeleting?: () => Promise<void>) => {
    let deleted = false;
    const state = spyOn(imapSmtpConnector, "getMessageState").mockImplementation(async () => {
      const failure = failures.shift();
      if (failure) throw failure;
      return { exists: !deleted, flags: [], keywords: [], messageId: rfcMessageId, modseq: "1" };
    });
    const remove = spyOn(imapSmtpConnector, "delete").mockImplementation(async () => {
      await whileDeleting?.();
      deleted = true;
    });
    return {
      state,
      remove,
      restore: () => {
        remove.mockRestore();
        state.mockRestore();
      },
    };
  };

  // Ends the pause of the mailbox's provider work that a timeout started, as IMAP push does when it
  // reaches the provider again.
  const endProviderPause = async (): Promise<void> => {
    const [resource] = await sql<{ id: string }[]>`
      SELECT remote_resource_id AS id FROM mail.provider_bindings WHERE id = ${bindingId}::uuid
    `;
    await recordProviderReachable(resource!.id);
  };

  const deleteCommand = async (messageId: string, key: string): Promise<string> => {
    const command = await createActorCommand({
      context: adminContext,
      mailboxId,
      enqueue: false,
      input: { kind: "delete", messageId, folderId: inboxFolderId, idempotencyKey: `${key}-${suffix}` },
    });
    if (!command.ok) throw new Error(JSON.stringify(command.error));
    return command.data.id;
  };

  const commandRow = async (commandId: string) => {
    const [row] = await sql<{ state: string; provider_effect_started_at: Date | null }[]>`
      SELECT state, provider_effect_started_at FROM mail.commands WHERE id = ${commandId}::uuid
    `;
    return row;
  };

  const threadMessage = async (messageId: string) => {
    const [conversation] = await sql<{ id: string }[]>`INSERT INTO mail.conversations (short_id, mailbox_id, subject, latest_message_at)
      VALUES (${newShortId()}, ${mailboxId}::uuid, 'Kept evidence', now()) RETURNING id`;
    await sql`INSERT INTO mail.conversation_messages (conversation_id, message_id, position) VALUES (${conversation!.id}::uuid, ${messageId}::uuid, 0)`;
    return conversation!.id;
  };

  test.each(["review", "changed"])("compares expressible precondition keywords against live %s labels", async (keyword) => {
    const message = await inboxMessage(`keyword-precondition-${keyword}`, keyword === "review" ? 424290 : 424291);
    const command = await createActorCommand({
      context: adminContext,
      mailboxId,
      enqueue: false,
      input: {
        kind: "delete",
        messageId: message.id,
        folderId: inboxFolderId,
        expectedRemoteState: { modseq: "1", flags: [], keywords: ["review"] },
        idempotencyKey: `keyword-precondition-${keyword}-${suffix}`,
      },
    });
    if (!command.ok) throw new Error(command.error.message);
    let deleted = false;
    const state = spyOn(imapSmtpConnector, "getMessageState").mockImplementation(async () => ({
      exists: !deleted,
      flags: [],
      keywords: ["\\Inbox", "\\Important", keyword],
      messageId: message.rfcMessageId,
      modseq: "1",
    }));
    const remove = spyOn(imapSmtpConnector, "delete").mockImplementation(async () => {
      deleted = true;
    });
    try {
      expect(await executeMutationCommand(command.data.id)).toBe(keyword === "review" ? "confirmed" : "failed");
      expect(remove).toHaveBeenCalledTimes(keyword === "review" ? 1 : 0);
      if (keyword === "changed") {
        const [row] = await sql<{ last_error_code: string }[]>`
          SELECT last_error_code FROM mail.commands WHERE id = ${command.data.id}::uuid
        `;
        expect(row?.last_error_code).toBe("REMOTE_STATE_CHANGED");
      }
    } finally {
      remove.mockRestore();
      state.mockRestore();
    }
  });

  test("kept conversation commands refuse deletion, deleted flags and effective trash/junk roles while allowing normal moves and copies", async () => {
    const message = await inboxMessage("keep-command", 424280);
    const conversationId = await threadMessage(message.id);
    const scope = { context: adminContext, mailboxId, conversationId };
    expect((await keepConversation(scope)).ok).toBeTrue();
    const create = (input: Parameters<typeof createActorCommand>[0]["input"]) =>
      createActorCommand({ context: adminContext, mailboxId, input, enqueue: false });
    const key = () => crypto.randomUUID();
    expect(await create({ kind: "delete", messageId: message.id, folderId: inboxFolderId, idempotencyKey: key() })).toMatchObject({
      ok: false,
      error: { code: "CONVERSATION_KEPT", status: 409 },
    });
    for (const flag of ["\\Deleted", "\\dElEtEd", "deleted"])
      expect(
        await create({ kind: "set_flags", messageId: message.id, folderId: inboxFolderId, flags: [flag], idempotencyKey: key() }),
      ).toMatchObject({ ok: false, error: { code: "CONVERSATION_KEPT" } });
    const move = { kind: "move" as const, messageId: message.id, sourceFolderId: inboxFolderId, destinationFolderId: archiveFolderId };
    expect((await create({ ...move, idempotencyKey: key() })).ok).toBeTrue();
    expect((await create({ ...move, kind: "copy", idempotencyKey: key() })).ok).toBeTrue();
    expect(
      (
        await create({
          kind: "set_flags",
          messageId: message.id,
          folderId: inboxFolderId,
          flags: ["\\Seen", "\\Flagged"],
          idempotencyKey: key(),
        })
      ).ok,
    ).toBeTrue();
    for (const role of ["trash", "junk"]) {
      await sql`INSERT INTO mail.folder_role_overrides (mailbox_id, role, folder_id) VALUES (${mailboxId}::uuid, ${role}, ${archiveFolderId}::uuid)`;
      try {
        expect(await create({ ...move, idempotencyKey: key() })).toMatchObject({ ok: false, error: { code: "CONVERSATION_KEPT" } });
      } finally {
        await sql`DELETE FROM mail.folder_role_overrides WHERE mailbox_id = ${mailboxId}::uuid AND role = ${role}`;
      }
    }
    // A folder must protect even a kept copy whose provider ref is already stale.
    const [ref] = await sql<{ id: string }[]>`INSERT INTO mail.remote_message_refs (folder_id, message_id, uid_validity, uid, stale_at)
      VALUES (${archiveFolderId}::uuid, ${message.id}::uuid, 20, 424280, now()) RETURNING id`;
    await sql`INSERT INTO mail.message_placements (remote_message_ref_id, folder_id, message_id) VALUES (${ref!.id}::uuid, ${archiveFolderId}::uuid, ${message.id}::uuid)`;
    expect(await create({ kind: "delete_folder", folderId: archiveFolderId, idempotencyKey: key() })).toMatchObject({
      ok: false,
      error: { code: "FOLDER_HAS_KEPT_CONVERSATIONS" },
    });
    expect(
      await sql.begin((db) =>
        checkCommandKeepProtection(db, {
          kind: "change_message_state",
          target: { remoteMessageRefId: ref!.id },
          payload: { addFlags: ["\\Deleted"] },
        }),
      ),
    ).toMatchObject({ ok: false, error: { code: "CONVERSATION_KEPT" } });
    await releaseConversationKeep(scope);
  });

  test("a delete accepted before the keep fails at runtime without reaching the provider", async () => {
    const message = await inboxMessage("keep-queued-delete", 424281);
    const conversationId = await threadMessage(message.id);
    const commandId = await deleteCommand(message.id, "keep-queued-delete");
    expect((await keepConversation({ context: adminContext, mailboxId, conversationId })).ok).toBeTrue();
    const provider = deletingProvider(message.rfcMessageId);
    try {
      expect(await executeMutationCommand(commandId)).toBe("failed");
      expect(provider.remove).not.toHaveBeenCalled();
      const [command] =
        await sql`SELECT state, last_error_code, provider_effect_started_at FROM mail.commands WHERE id = ${commandId}::uuid`;
      expect(command).toMatchObject({ state: "failed", last_error_code: "CONVERSATION_KEPT", provider_effect_started_at: null });
    } finally {
      provider.restore();
    }
  });

  test("queued folder deletion and deleted flags fail when a keep is added before execution", async () => {
    const message = await inboxMessage("keep-queued-folder", 424282);
    const conversationId = await threadMessage(message.id);
    const [ref] = await sql<{ id: string }[]>`INSERT INTO mail.remote_message_refs (folder_id, message_id, uid_validity, uid)
      VALUES (${archiveFolderId}::uuid, ${message.id}::uuid, 20, 424282) RETURNING id`;
    await sql`INSERT INTO mail.message_placements (remote_message_ref_id, folder_id, message_id) VALUES (${ref!.id}::uuid, ${archiveFolderId}::uuid, ${message.id}::uuid)`;
    const deletion = await createActorCommand({
      context: adminContext,
      mailboxId,
      enqueue: false,
      input: { kind: "delete_folder", folderId: archiveFolderId, idempotencyKey: `keep-queued-folder-${suffix}` },
    });
    const flags = await createActorCommand({
      context: adminContext,
      mailboxId,
      enqueue: false,
      input: {
        kind: "set_flags",
        messageId: message.id,
        folderId: inboxFolderId,
        flags: ["\\Deleted"],
        idempotencyKey: `keep-queued-flags-${suffix}`,
      },
    });
    if (!deletion.ok || !flags.ok) throw new Error("Failed to queue keep runtime fixtures");
    expect((await keepConversation({ context: adminContext, mailboxId, conversationId })).ok).toBeTrue();
    const provider = deletingProvider(message.rfcMessageId);
    try {
      for (const [command, code] of [
        [deletion.data, "FOLDER_HAS_KEPT_CONVERSATIONS"],
        [flags.data, "CONVERSATION_KEPT"],
      ] as const) {
        expect(await executeMutationCommand(command.id)).toBe("failed");
        const [state] = await sql`SELECT last_error_code, provider_effect_started_at FROM mail.commands WHERE id = ${command.id}::uuid`;
        expect(state).toMatchObject({ last_error_code: code, provider_effect_started_at: null });
      }
      expect(provider.state).not.toHaveBeenCalled();
      expect(provider.remove).not.toHaveBeenCalled();
    } finally {
      provider.restore();
    }
  });

  test("a delete the server finishes after someone kept the conversation leaves Cloud's copy in its folder", async () => {
    const message = await inboxMessage("keep-during-delete", 424283);
    const conversationId = await threadMessage(message.id);
    const scope = { context: adminContext, mailboxId, conversationId };
    const commandId = await deleteCommand(message.id, "keep-during-delete");
    const provider = deletingProvider(message.rfcMessageId, [], async () => {
      expect((await keepConversation(scope)).ok).toBeTrue();
    });
    try {
      expect(await executeMutationCommand(commandId)).toBe("confirmed");
      expect(provider.remove).toHaveBeenCalledTimes(1);
      expect(
        await sql<
          { folder_id: string }[]
        >`SELECT folder_id FROM mail.message_placements WHERE message_id = ${message.id}::uuid AND deleted_at IS NULL`,
      ).toEqual([{ folder_id: inboxFolderId }]);
      expect(await getMessage({ context: adminContext, mailboxId, messageId: message.id })).toMatchObject({
        ok: true,
        data: { deletedOnServer: true, remoteAvailable: false },
      });
    } finally {
      provider.restore();
      await releaseConversationKeep(scope);
    }
  });

  test("a delete that cannot reach the provider before its effect runs again once the provider is back", async () => {
    const message = await inboxMessage("unreachable-delete", 424250);
    const provider = deletingProvider(message.rfcMessageId, [
      Object.assign(new Error("Connection timed out"), { code: "CONNECT_TIMEOUT" }),
      Object.assign(new Error("Connection not available"), { code: "NoConnection" }),
    ]);
    try {
      const commandId = await deleteCommand(message.id, "unreachable-delete");
      // Neither failure reached the provider, so the delete waits for its next run instead of failing or needing attention.
      expect(await executeMutationCommand(commandId)).toBe("queued");
      expect(await commandRow(commandId)).toEqual({ state: "queued", provider_effect_started_at: null });
      // The timeout paused the mailbox's provider work: a run during the pause does not try the provider.
      expect(await executeMutationCommand(commandId)).toBe("queued");
      expect(provider.state).toHaveBeenCalledTimes(1);
      await endProviderPause();
      expect(await executeMutationCommand(commandId)).toBe("queued");
      expect(await commandRow(commandId)).toEqual({ state: "queued", provider_effect_started_at: null });
      expect(provider.remove).not.toHaveBeenCalled();
      expect(await executeMutationCommand(commandId)).toBe("confirmed");
      expect(provider.remove).toHaveBeenCalledTimes(1);
    } finally {
      provider.restore();
    }
  }, 15_000);

  test("a delete whose provider stays unreachable fails after its last attempt instead of waiting forever", async () => {
    const message = await inboxMessage("unreachable-delete-exhausted", 424252);
    const timeout = () => Object.assign(new Error("Connection timed out"), { code: "CONNECT_TIMEOUT" });
    const provider = deletingProvider(message.rfcMessageId, [timeout(), timeout(), timeout(), timeout(), timeout()]);
    try {
      const commandId = await deleteCommand(message.id, "unreachable-delete-exhausted");
      const states: (string | null)[] = [];
      for (let run = 0; run < 5; run += 1) {
        states.push(await executeMutationCommand(commandId));
        // Each run after the pause that the previous timeout started.
        await endProviderPause();
      }
      expect(states).toEqual(["queued", "queued", "queued", "queued", "failed"]);
      const [row] = await sql<{ attempt: number; last_error_code: string | null; provider_effect_started_at: Date | null }[]>`
        SELECT attempt, last_error_code, provider_effect_started_at FROM mail.commands WHERE id = ${commandId}::uuid
      `;
      expect(row).toEqual({ attempt: 5, last_error_code: "CONNECT_TIMEOUT", provider_effect_started_at: null });
      expect(provider.remove).not.toHaveBeenCalled();
    } finally {
      provider.restore();
    }
  }, 15_000);

  test("an ambiguous command whose provider effect never started runs fresh instead of needing attention", async () => {
    const message = await inboxMessage("unstarted-ambiguous-delete", 424251);
    const provider = deletingProvider(message.rfcMessageId);
    try {
      const commandId = await deleteCommand(message.id, "unstarted-ambiguous-delete");
      // As a worker that stopped, or an earlier version, left it after a connection failure before the effect.
      await sql`
        UPDATE mail.commands
        SET state = 'ambiguous', attempt = 1, last_error_code = 'NoConnection'
        WHERE id = ${commandId}::uuid
      `;
      expect(await executeMutationCommand(commandId)).toBe("confirmed");
      expect(provider.remove).toHaveBeenCalledTimes(1);
    } finally {
      provider.restore();
    }
  }, 15_000);

  /**
   * A provider that moves the message to Archive as UID 31; the fixture binding gains MOVE until `restore`.
   * Every provider step records the configuration it ran with, so a test sees whether the steps shared the
   * session `withSession` opened.
   */
  const movingProvider = async (
    rfcMessageId: string,
    options: { afterBaseline?: () => Promise<void>; afterMove?: Error; destination?: { uidValidity: string; uid: number } } = {},
  ) => {
    const destination = options.destination ?? { uidValidity: "20", uid: 31 };
    await sql`
      UPDATE mail.provider_bindings SET capabilities = capabilities || '{"move": true}'::jsonb WHERE id = ${bindingId}::uuid
    `;
    let moved = false;
    const configs: unknown[] = [];
    const session = spyOn(imapSmtpConnector, "withSession");
    const remoteState = () => ({ exists: !moved, flags: [], keywords: [], messageId: rfcMessageId, modseq: "1" });
    const state = spyOn(imapSmtpConnector, "getMessageState").mockImplementation(async (config) => {
      configs.push(config);
      return remoteState();
    });
    const states = spyOn(imapSmtpConnector, "getMessageStates").mockImplementation(async (config, messages) => {
      configs.push(config);
      if (moved && options.afterMove) throw options.afterMove;
      return new Map(moved ? [] : messages.uids.map((uid) => [uid, remoteState()] as const));
    });
    const status = spyOn(imapSmtpConnector, "getFolderStatus").mockImplementation(async (config) => {
      configs.push(config);
      await options.afterBaseline?.();
      return { uidValidity: destination.uidValidity, uidNext: 31, highestModseq: null, messages: 0 };
    });
    const find = spyOn(imapSmtpConnector, "findMessageById").mockImplementation(async (config) => {
      configs.push(config);
      return moved ? [destination.uid] : [];
    });
    const move = spyOn(imapSmtpConnector, "moveMessages").mockImplementation(async (config, messages) => {
      configs.push(config);
      moved = true;
      return { completed: true, destinationUidValidity: "20", destinationUids: new Map(messages.uids.map((uid) => [uid, 31])) };
    });
    return {
      move,
      states,
      /** The configuration each command run passed to `withSession`. */
      runs: () => session.mock.calls.map(([runtime]) => runtime),
      /** The configuration of every provider step, in order. */
      steps: () => configs,
      recover: () => {
        options.afterMove = undefined;
      },
      /** The provider recreates the destination with a new UIDVALIDITY, where the message got a low UID. */
      renumberDestination: () => {
        destination.uidValidity = "21";
        destination.uid = 1;
      },
      restore: async () => {
        move.mockRestore();
        find.mockRestore();
        status.mockRestore();
        states.mockRestore();
        state.mockRestore();
        session.mockRestore();
        await sql`
          UPDATE mail.provider_bindings SET capabilities = capabilities || '{"move": false}'::jsonb WHERE id = ${bindingId}::uuid
        `;
      },
    };
  };

  const moveCommand = async (messageId: string, key: string): Promise<string> => {
    const command = await createActorCommand({
      context: adminContext,
      mailboxId,
      enqueue: false,
      input: {
        kind: "move",
        messageId,
        sourceFolderId: inboxFolderId,
        destinationFolderId: archiveFolderId,
        idempotencyKey: `${key}-${suffix}`,
      },
    });
    if (!command.ok) throw new Error(JSON.stringify(command.error));
    return command.data.id;
  };

  test.each(["before", "after"])(
    "a move set throttled %s MOVE waits without claiming a final outcome",
    async (phase) => {
      // The job runs the mailbox's queue from its head, so commands that earlier tests left pending
      // must neither lead the turn nor join the set.
      await sql`DELETE FROM mail.commands WHERE mailbox_id = ${mailboxId}::uuid AND state IN ('queued', 'executing', 'ambiguous')`;
      const first = await inboxMessage(`throttled-set-${phase}-first`, phase === "before" ? 424300 : 424302);
      const second = await inboxMessage(`throttled-set-${phase}-second`, phase === "before" ? 424301 : 424303);
      const throttle = Object.assign(new Error("The provider may be limiting requests"), { code: "ETHROTTLE" });
      const provider = await movingProvider(first.rfcMessageId, { afterMove: throttle });
      const ids: string[] = [];
      try {
        ids.push(await moveCommand(first.id, `throttled-set-${phase}-first`));
        ids.push(await moveCommand(second.id, `throttled-set-${phase}-second`));
        if (phase === "before") provider.states.mockRejectedValue(throttle);
        else
          provider.states.mockResolvedValueOnce(
            new Map([
              [424302, { exists: true, flags: [], keywords: [], messageId: first.rfcMessageId, modseq: "1" }],
              [424303, { exists: true, flags: [], keywords: [], messageId: second.rfcMessageId, modseq: "1" }],
            ]),
          );
        await runMailboxCommandsJob({ input: { mailboxId }, heartbeat: async () => {}, resubmit: () => {} });
        expect(provider.states).toHaveBeenCalledTimes(phase === "before" ? 1 : 2);
        expect(provider.states.mock.calls[0]?.[1].uids).toHaveLength(2);
        expect(provider.move).toHaveBeenCalledTimes(phase === "before" ? 0 : 1);
        for (const id of ids) {
          const row = await commandRow(id);
          expect(row?.state).toBe(phase === "before" ? "queued" : "ambiguous");
          if (phase === "before") expect(row?.provider_effect_started_at).toBeNull();
          else expect(row?.provider_effect_started_at).not.toBeNull();
        }
      } finally {
        await provider.restore();
        // These deliberately unsettled commands must not join a later test's mailbox turn.
        for (const id of ids) await sql`DELETE FROM mail.commands WHERE id = ${id}::uuid`;
      }
    },
    15_000,
  );

  test("a state change throttled during its pre-check requeues without starting an effect", async () => {
    const message = await inboxMessage("throttled-state-precheck", 424304);
    const state = spyOn(imapSmtpConnector, "getMessageState").mockRejectedValue(
      Object.assign(new Error("The provider may be limiting requests"), { code: "ETHROTTLE" }),
    );
    const change = spyOn(imapSmtpConnector, "changeMessageState");
    try {
      const command = await createActorCommand({
        context: adminContext,
        mailboxId,
        enqueue: false,
        input: {
          kind: "change_message_state",
          messageId: message.id,
          folderId: inboxFolderId,
          change: { addFlags: ["seen"], removeFlags: [], addKeywords: [], removeKeywords: [] },
          idempotencyKey: `throttled-state-${suffix}`,
        },
      });
      if (!command.ok) throw new Error(command.error.message);
      expect(await executeMutationCommand(command.data.id)).toBe("queued");
      expect(await commandRow(command.data.id)).toEqual({ state: "queued", provider_effect_started_at: null });
      expect(change).not.toHaveBeenCalled();
      const [row] = await sql<{ last_error_code: string }[]>`SELECT last_error_code FROM mail.commands WHERE id = ${command.data.id}::uuid`;
      expect(row?.last_error_code).toBe("ETHROTTLE");
    } finally {
      change.mockRestore();
      state.mockRestore();
    }
  });

  test("a delete throttled during verification stays ambiguous", async () => {
    const message = await inboxMessage("throttled-delete-verification", 424305);
    const failures: Error[] = [];
    const provider = deletingProvider(message.rfcMessageId, failures, async () => {
      failures.push(Object.assign(new Error("The provider may be limiting requests"), { code: "ETHROTTLE" }));
    });
    try {
      const id = await deleteCommand(message.id, "throttled-delete-verification");
      expect(await executeMutationCommand(id)).toBe("ambiguous");
      expect((await commandRow(id))?.state).toBe("ambiguous");
      expect((await commandRow(id))?.provider_effect_started_at).not.toBeNull();
      expect(provider.remove).toHaveBeenCalledTimes(1);
      expect(provider.state).toHaveBeenCalledTimes(2);
    } finally {
      provider.restore();
    }
  });

  test("a move runs every provider step in one session", async () => {
    const message = await inboxMessage("one-session-move", 424260);
    const provider = await movingProvider(message.rfcMessageId);
    try {
      const commandId = await moveCommand(message.id, "one-session-move");
      expect(await executeMutationCommand(commandId)).toBe("confirmed");
      // The destination's UIDNEXT, the identity check, MOVE, and the source check share the session.
      expect(provider.steps()).toHaveLength(4);
      expect(new Set(provider.steps()).size).toBe(1);
      expect(provider.runs()).toHaveLength(1);
      expect(provider.steps()[0]).not.toBe(provider.runs()[0]);
      const [placement] = await sql<{ folder_id: string }[]>`
        SELECT folder_id FROM mail.message_placements WHERE message_id = ${message.id}::uuid AND deleted_at IS NULL
      `;
      expect(placement?.folder_id).toBe(archiveFolderId);
    } finally {
      await provider.restore();
    }
  }, 15_000);

  test(
    "issued personal credentials retain their raw facts from HTTP move admission through the worker",
    () =>
      withAdminOAuth(
        async ({ userId, sessionHeaders, writeHeaders }) => {
          const sessionToken = sessionHeaders.cookie?.replace("session_token=", "");
          if (!sessionToken) throw new Error("Missing fixture sign-in");
          const keys = await personalApiKeys(userId, sessionToken);
          const readCredential = await serviceAccountCredentials.authenticateApiToken(keys.read.authorization.replace("Bearer ", ""));
          if (!readCredential) throw new Error("Missing issued Read credential");
          const grant = await grantMailboxAccess({
            context: adminContext,
            mailboxId,
            principal: { type: "user", userId },
            permission: "write",
          });
          if (!grant.ok) throw new Error(grant.error.message);
          const [publicIds] = await sql<{ mailbox: string; inbox: string; archive: string }[]>`SELECT
        (SELECT short_id FROM mail.mailboxes WHERE id = ${mailboxId}::uuid) AS mailbox,
        (SELECT short_id FROM mail.folders WHERE id = ${inboxFolderId}::uuid) AS inbox,
        (SELECT short_id FROM mail.folders WHERE id = ${archiveFolderId}::uuid) AS archive`;
          if (!publicIds) throw new Error("Missing public fixture identifiers");
          try {
            for (const [index, [tier, headers, rawScopes]] of (
              [
                ["full", keys.full, []],
                ["read", keys.read, ["read"]],
                ["write", keys.write, ["write"]],
                ["session", sessionHeaders, []],
                ["oauth", writeHeaders, []],
                ["queued-read", keys.write, ["write"]],
              ] as const
            ).entries()) {
              const message = await inboxMessage(`credential-move-${tier}`, 424270 + index);
              const [publicMessage] = await sql<
                { short_id: string }[]
              >`SELECT short_id FROM mail.message_contents WHERE id = ${message.id}::uuid`;
              if (!publicMessage) throw new Error("Missing public message");
              const provider = await movingProvider(message.rfcMessageId);
              try {
                const state = () => sql`SELECT
              (SELECT count(*)::int FROM mail.commands WHERE mailbox_id = ${mailboxId}::uuid) AS commands,
              (SELECT jsonb_agg(p) FROM mail.message_placements p WHERE message_id = ${message.id}::uuid) AS placements,
              (SELECT count(*)::int FROM events.outbox WHERE app_id = 'mail') AS outbox,
              (SELECT count(*)::int FROM audit.events WHERE outcome = 'allowed' AND action LIKE 'mail.%') AS audits`;
                const before = await state();
                const response = await mailApi.request(`/mailboxes/${publicIds.mailbox}/commands`, {
                  method: "POST",
                  headers: { ...headers, "content-type": "application/json", "x-forwarded-for": uniqueCallerAddress() },
                  body: JSON.stringify({
                    kind: "move",
                    messageId: publicMessage.short_id,
                    sourceFolderId: publicIds.inbox,
                    destinationFolderId: publicIds.archive,
                    idempotencyKey: `credential-move-${tier}-${suffix}`,
                  }),
                });
                if (tier === "read") {
                  expect(response.status).toBe(403);
                  expect(await state()).toEqual(before);
                  expect(provider.move).not.toHaveBeenCalled();
                  continue;
                }
                expect({ status: response.status, error: response.ok ? null : await response.json() }).toMatchObject({ status: 200 });
                const command = mailCommandSchema.parse(await response.json());
                const [stored] = await sql<
                  { credential_scopes: string[] }[]
                >`SELECT credential_scopes FROM mail.commands WHERE id = ${command.id}::uuid`;
                expect(stored?.credential_scopes).toEqual([...rawScopes]);
                if (tier === "queued-read") {
                  await sql`UPDATE mail.commands SET credential_id = ${readCredential.credential.id}::uuid, credential_scopes = ARRAY['read']::text[] WHERE id = ${command.id}::uuid`;
                }
                expect(await executeMutationCommand(command.id)).toBe(tier === "queued-read" ? "failed" : "confirmed");
                expect(provider.move).toHaveBeenCalledTimes(tier === "queued-read" ? 0 : 1);
                if (tier === "queued-read") {
                  const [failure] = await sql<
                    { last_error_code: string }[]
                  >`SELECT last_error_code FROM mail.commands WHERE id = ${command.id}::uuid`;
                  expect(failure).toEqual({ last_error_code: "ACCESS_REVOKED" });
                }
              } finally {
                await provider.restore();
              }
            }
          } finally {
            await sql`DELETE FROM auth.service_accounts WHERE id = ${keys.accountId}::uuid`;
          }
        },
        { admin: false },
      ),
    60_000,
  );

  test("a move whose access is revoked between the steps of its session stops before the provider changes anything", async () => {
    const message = await inboxMessage("revoked-mid-session-move", 424261);
    const provider = await movingProvider(message.rfcMessageId, {
      afterBaseline: async () => {
        await sql`UPDATE auth.users SET account_expires = now() - interval '1 minute' WHERE id = ${userIds[0]!}::uuid`;
      },
    });
    try {
      const commandId = await moveCommand(message.id, "revoked-mid-session-move");
      expect(await executeMutationCommand(commandId)).toBe("failed");
      expect(provider.move).not.toHaveBeenCalled();
      const [row] = await sql<{ last_error_code: string | null; provider_effect_started_at: Date | null }[]>`
        SELECT last_error_code, provider_effect_started_at FROM mail.commands WHERE id = ${commandId}::uuid
      `;
      expect(row).toEqual({ last_error_code: "ACCESS_REVOKED", provider_effect_started_at: null });
    } finally {
      await sql`UPDATE auth.users SET account_expires = NULL WHERE id = ${userIds[0]!}::uuid`;
      await provider.restore();
    }
  }, 15_000);

  test("a move whose session drops after MOVE stays ambiguous until the next run proves it", async () => {
    const message = await inboxMessage("dropped-session-move", 424262);
    const provider = await movingProvider(message.rfcMessageId, {
      afterMove: Object.assign(new Error("Connection not available"), { code: "NoConnection" }),
    });
    try {
      const commandId = await moveCommand(message.id, "dropped-session-move");
      // The source check after MOVE failed, so the outcome is unknown and the move must not run again.
      expect(await executeMutationCommand(commandId)).toBe("ambiguous");
      expect(provider.move).toHaveBeenCalledTimes(1);
      expect((await commandRow(commandId))?.provider_effect_started_at).not.toBeNull();
      provider.recover();
      // Reconciliation checks the source and searches the destination over one new session.
      expect(await executeMutationCommand(commandId)).toBe("reconciled");
      expect(provider.move).toHaveBeenCalledTimes(1);
      expect(provider.runs()).toHaveLength(2);
      expect(new Set(provider.steps().slice(4)).size).toBe(1);
      expect(provider.steps()[4]).not.toBe(provider.steps()[0]);
    } finally {
      await provider.restore();
    }
  }, 15_000);

  test("a Trash move the server made before the keep still reconciles, and Cloud's copy waits in the destination", async () => {
    const message = await inboxMessage("keep-ambiguous-trash", 424284);
    const conversationId = await threadMessage(message.id);
    const scope = { context: adminContext, mailboxId, conversationId };
    await sql`INSERT INTO mail.folder_role_overrides (mailbox_id, role, folder_id) VALUES (${mailboxId}::uuid, 'trash', ${archiveFolderId}::uuid)`;
    const provider = await movingProvider(message.rfcMessageId, {
      afterMove: Object.assign(new Error("Connection not available"), { code: "NoConnection" }),
    });
    try {
      const commandId = await moveCommand(message.id, "keep-ambiguous-trash");
      expect(await executeMutationCommand(commandId)).toBe("ambiguous");
      expect((await keepConversation(scope)).ok).toBeTrue();
      provider.recover();
      // Reconciling only reads the server, so the keep does not turn a finished move into a failure.
      expect(await executeMutationCommand(commandId)).toBe("reconciled");
      // The destination copy has no known UID until the folder sync finds it; Cloud's copy shows there meanwhile.
      expect(
        await sql<{ folder_id: string; stale: boolean }[]>`
          SELECT placement.folder_id, ref.stale_at IS NOT NULL AS stale
          FROM mail.message_placements placement
          JOIN mail.remote_message_refs ref ON ref.id = placement.remote_message_ref_id
          WHERE placement.message_id = ${message.id}::uuid AND placement.deleted_at IS NULL
        `,
      ).toEqual([{ folder_id: archiveFolderId, stale: true }]);
    } finally {
      await provider.restore();
      await sql`DELETE FROM mail.folder_role_overrides WHERE mailbox_id = ${mailboxId}::uuid AND role = 'trash'`;
      await releaseConversationKeep(scope);
    }
  }, 15_000);

  test("a move whose destination got a new UIDVALIDITY before reconciliation still finds its message", async () => {
    const message = await inboxMessage("renumbered-destination-move", 424263);
    const provider = await movingProvider(message.rfcMessageId, {
      afterMove: Object.assign(new Error("Connection not available"), { code: "NoConnection" }),
    });
    try {
      const commandId = await moveCommand(message.id, "renumbered-destination-move");
      expect(await executeMutationCommand(commandId)).toBe("ambiguous");
      provider.recover();
      // UID 1 lies below the UIDNEXT recorded before the move, but in an older generation of the folder.
      provider.renumberDestination();
      expect(await executeMutationCommand(commandId)).toBe("reconciled");
      expect(provider.move).toHaveBeenCalledTimes(1);
    } finally {
      await provider.restore();
    }
  }, 15_000);

  test("keeps an ambiguous command ambiguous when the remote resource is busy", async () => {
    const [message] = await sql<{ id: string }[]>`
      INSERT INTO mail.message_contents (short_id,
        mailbox_id, message_id, subject, internal_date, size_bytes, content_hash, hydration_status
      ) VALUES (${newShortId()},
        ${mailboxId}::uuid,
        ${`<busy-requeue-${suffix}@example.com>`},
        'Busy requeue',
        now(),
        1,
        ${sha256Json({ fixture: "busy-requeue", suffix })},
        'complete'
      ) RETURNING id
    `;
    const [remoteRef] = await sql<{ id: string }[]>`
      INSERT INTO mail.remote_message_refs (folder_id, message_id, uid_validity, uid)
      VALUES (${inboxFolderId}::uuid, ${message!.id}::uuid, 10, 424243)
      RETURNING id
    `;
    await sql`
      INSERT INTO mail.message_placements (remote_message_ref_id, folder_id, message_id)
      VALUES (${remoteRef!.id}::uuid, ${inboxFolderId}::uuid, ${message!.id}::uuid)
    `;
    const [ambiguous] = await sql<{ id: string }[]>`
      INSERT INTO mail.commands (
        mailbox_id, kind, state, actor_kind, actor_id, idempotency_key, request_hash,
        target, payload, selected_binding_id, selected_secret_revision, rights_snapshot,
        attempt, access_subject_kind, access_subject_id, credential_scopes
      ) VALUES (
        ${mailboxId}::uuid, 'set_flags', 'ambiguous', 'user', ${userIds[0]}::uuid,
        ${`busy-requeue-${suffix}`}, ${sha256Json({ fixture: "busy-requeue-command", suffix })},
        ${{ remoteMessageRefId: remoteRef!.id, folderId: inboxFolderId }}::jsonb,
        ${{ flags: ["\\Seen"] }}::jsonb,
        ${bindingId}::uuid, 1, ${{ folders: { [inboxFolderId]: ["write_flags"] } }}::jsonb,
        1, 'user', ${userIds[0]}::uuid, ARRAY[]::text[]
      ) RETURNING id
    `;
    const [resource] = await sql<{ id: string }[]>`
      SELECT remote_resource_id AS id FROM mail.provider_bindings WHERE id = ${bindingId}::uuid
    `;
    const held = await mailProviderOperationMutex().acquire({
      resource: resource!.id,
      ttlMs: MAIL_PROVIDER_OPERATION_LEASE_MS,
    });
    expect(held).not.toBeNull();
    if (!held) return;
    try {
      // A requeue that never reached the provider must not turn reconciliation into a fresh replay.
      expect(await executeMutationCommand(ambiguous!.id)).toBe("ambiguous");
      const [state] = await sql<{ state: string; attempt: number; last_error_code: string | null }[]>`
        SELECT state, attempt, last_error_code FROM mail.commands WHERE id = ${ambiguous!.id}::uuid
      `;
      expect(state).toEqual({ state: "ambiguous", attempt: 1, last_error_code: "REMOTE_RESOURCE_BUSY" });
    } finally {
      await mailProviderOperationMutex().release(held);
    }
  }, 15_000);
});
