import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { createSql, sql } from "@k2b/cloud";
import { accounts, audit, encryptSecret, serviceAccountCredentials, serviceAccounts, toPgTextArray } from "@k2b/cloud/services";
import { createTestBrowserSignIn } from "@k2b/cloud/services/session/session.test-fixture";
import { signedInLimit } from "../../../../../../scripts/fixtures/personal-api-keys";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { MAIL_ACTION_OUTCOME_TTL_MS, MAX_CONVERSATION_ACTION_MESSAGES } from "../command-outcomes";
import type { CommandState } from "../contracts";
import { newShortId } from "../lib/short-id";
import { grantMailboxAccess } from "./access";
import { auditActorFromRequest, type MailRequestContext } from "./auth";
import { commandStillAuthorized, type StoredCommandAuthorization } from "./command-authorization";
import { executeMutationCommand, finishUndoRequests, runMailboxCommandsJob } from "./command-runtime";
import { recordUndoRequests, resolveUndoRequests } from "./command-undo";
import { createActorCommands } from "./commands";
import { imapSmtpConnector } from "./connectors";
import { keepConversation } from "./conversation-keeps";
import { createMailbox } from "./mailboxes";
import { createConversationTriageCommands, undoConversationTriageCommands } from "./triage";

const suite = suiteFor("database", "nats");

suite("mail conversation action undo", () => {
  const suffix = crypto.randomUUID().slice(0, 8);
  let userId = "";
  let context: MailRequestContext;
  let mailboxId = "";
  let bindingId = "";
  let resourceId = "";
  let inboxId = "";
  let archiveId = "";
  let trashId = "";
  let reader: MailRequestContext;
  let readerId = "";
  let nextUid = 1;

  const addFolder = async (name: string, role: string) => {
    const [folder] = await sql<{ id: string }[]>`
      INSERT INTO mail.folders (short_id, remote_resource_id, stable_key, name, role, sync_status)
      VALUES (${newShortId()}, ${resourceId}::uuid, ${`${name}-${suffix}`}, ${name}, ${role}, 'current')
      RETURNING id
    `;
    await sql`
      INSERT INTO mail.binding_folder_refs (
        binding_id, folder_id, remote_path, uid_validity, uid_next, effective_rights, last_verified_at
      ) VALUES (
        ${bindingId}::uuid, ${folder!.id}::uuid, ${name}, 1, 2,
        ARRAY['read', 'write_flags', 'insert', 'move', 'delete_messages']::text[], now()
      )
    `;
    return folder!.id;
  };

  const addCopy = async (params: { messageId: string; folderId: string; uid: number; flags: string[] }) => {
    const [ref] = await sql<{ id: string }[]>`
      INSERT INTO mail.remote_message_refs (folder_id, message_id, uid_validity, uid)
      VALUES (${params.folderId}::uuid, ${params.messageId}::uuid, 1, ${params.uid})
      RETURNING id
    `;
    await sql`
      INSERT INTO mail.message_placements (remote_message_ref_id, folder_id, message_id, flags, keywords)
      VALUES (${ref!.id}::uuid, ${params.folderId}::uuid, ${params.messageId}::uuid, ${toPgTextArray(params.flags)}::text[], ARRAY[]::text[])
    `;
    return ref!.id;
  };

  const addConversation = async (subject: string, messageIds: string[]) => {
    const [conversation] = await sql<{ id: string }[]>`
      INSERT INTO mail.conversations (short_id, mailbox_id, subject, participant_summary, latest_message_at, work_status)
      VALUES (${newShortId()}, ${mailboxId}::uuid, ${subject}, 'customer@example.test', now(), 'needs_action')
      RETURNING id
    `;
    for (const [index, messageId] of messageIds.entries()) {
      await sql`
        INSERT INTO mail.conversation_messages (conversation_id, message_id, position, added_by)
        VALUES (${conversation!.id}::uuid, ${messageId}::uuid, ${index + 1}, 'headers')
      `;
    }
    return conversation!.id;
  };

  const addMessage = async (params: { folderId: string; subject: string; minutesAgo: number; uid?: number; flags?: string[] }) => {
    const [message] = await sql<{ id: string }[]>`
      INSERT INTO mail.message_contents (short_id,
        mailbox_id, message_id, subject, normalized_subject, internal_date, size_bytes, content_hash, hydration_status, plain_text
      ) VALUES (${newShortId()}, ${mailboxId}::uuid, ${`<${crypto.randomUUID()}@example.test>`}, ${params.subject},
        ${params.subject.toLowerCase()}, now() - make_interval(mins => ${params.minutesAgo}), 128,
        ${crypto.randomUUID().replaceAll("-", "").padEnd(64, "0")}, 'complete', ${params.subject})
      RETURNING id
    `;
    await addCopy({ messageId: message!.id, folderId: params.folderId, uid: params.uid ?? nextUid++, flags: params.flags ?? ["\\Seen"] });
    return message!.id;
  };

  beforeAll(async () => {
    const uid = `mail-conversation-action-undo-${suffix}`;
    const [user] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name, admin)
      VALUES (${uid}, 'local', 'user', 'Action Owner', false)
      RETURNING id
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
          displayName: "Action Owner",
          givenName: "Action",
          sn: "Owner",
          mail: `${uid}@example.test`,
          roles: ["user"],
          memberofGroupIds: [],
          memberofGroups: [],
        } as never,
      },
      accessSubject: { type: "user", userId },
      requestId: `mail-conversation-action-undo-${suffix}`,
    };
    const mailbox = await createMailbox(context, { name: `Conversation actions ${suffix}`, description: null });
    if (!mailbox.ok) throw new Error(mailbox.error.message);
    mailboxId = mailbox.data.id;

    const scope = "d".repeat(64);
    const [connection] = await sql<{ id: string }[]>`
      INSERT INTO mail.provider_connections (
        owner_mailbox_id, name, email, username, imap_host, imap_port, imap_tls_mode,
        smtp_host, smtp_port, smtp_tls_mode, secret_kind, encrypted_secret,
        authenticated_principal, capabilities, server_identity, last_verified_at
      ) VALUES (
        ${mailboxId}::uuid, 'IMAP', 'team@example.test', 'team@example.test',
        'imap.example.test', 993, 'implicit', 'smtp.example.test', 587, 'starttls',
        'password', ${await encryptSecret({ kind: "password", password: "conversation-actions-secret" })},
        'team@example.test', '{}'::jsonb, '{}'::jsonb, now()
      ) RETURNING id
    `;
    const [resource] = await sql<{ id: string }[]>`
      INSERT INTO mail.remote_resources (mailbox_id, remote_locator, server_identity, scope_fingerprint, status)
      VALUES (${mailboxId}::uuid, '{}'::jsonb, '{}'::jsonb, ${scope}, 'active')
      RETURNING id
    `;
    resourceId = resource!.id;
    const [binding] = await sql<{ id: string }[]>`
      INSERT INTO mail.provider_bindings (
        remote_resource_id, connection_id, state, remote_locator, capabilities, rights,
        verification_evidence, verified_scope_fingerprint, last_verified_at
      ) VALUES (
        ${resourceId}::uuid, ${connection!.id}::uuid, 'active', '{}'::jsonb, '{}'::jsonb,
        '{}'::jsonb, '{}'::jsonb, ${scope}, now()
      ) RETURNING id
    `;
    bindingId = binding!.id;
    inboxId = await addFolder("INBOX", "inbox");
    archiveId = await addFolder("Archive", "archive");
    trashId = await addFolder("Trash", "trash");
    const [readUser] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name, admin)
      VALUES (${`undo-reader-${suffix}`}, 'local', 'user', 'Undo Reader', false) RETURNING id
    `;
    readerId = readUser!.id;
    if (context.actor.kind !== "user") throw new Error("Fixture actor is not a user");
    reader = {
      ...context,
      actor: { kind: "user", user: { ...context.actor.user, id: readerId } },
      accessSubject: { type: "user", userId: readerId },
    };
    const grant = await grantMailboxAccess({ context, mailboxId, principal: reader.accessSubject, permission: "read" });
    if (!grant.ok) throw new Error(grant.error.message);
  });

  afterAll(async () => {
    if (mailboxId) {
      const access = await sql<{ access_id: string }[]>`SELECT access_id FROM mail.mailbox_access WHERE mailbox_id = ${mailboxId}::uuid`;
      await sql`DELETE FROM mail.mailboxes WHERE id = ${mailboxId}::uuid`;
      const accessIds = access.map((row) => row.access_id);
      if (accessIds.length > 0)
        await sql`DELETE FROM auth.access WHERE id IN (SELECT value::uuid FROM jsonb_array_elements_text(${accessIds}::jsonb))`;
    }
    if (userId) await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    if (readerId) await sql`DELETE FROM auth.users WHERE id = ${readerId}::uuid`;
  });

  const fixture = async (state: CommandState = "queued", sourceFolderId = inboxId, copies = 1, actor = context) => {
    const messageId = await addMessage({ folderId: sourceFolderId, subject: crypto.randomUUID(), minutesAgo: 1 });
    for (let index = 1; index < copies; index++) await addCopy({ messageId, folderId: sourceFolderId, uid: nextUid++, flags: [] });
    const conversationId = await addConversation("Undo action", [messageId]);
    const action = await createConversationTriageCommands({
      context: actor,
      mailboxId,
      conversationId,
      input: {
        kind: "move_to_folder",
        sourceFolderId,
        destinationFolderId: archiveId,
        idempotencyKey: crypto.randomUUID(),
        correlationId: crypto.randomUUID(),
      },
    });
    if (!action.ok) throw new Error(action.error.message);
    const command = action.data.commands[0]!;
    const [stored] = await sql<{ target: { remoteMessageRefId: string } }[]>`
      SELECT target FROM mail.commands WHERE id = ${command.id}::uuid
    `;
    for (const command of action.data.commands) {
      if (state !== "queued") await sql`UPDATE mail.commands SET state = ${state} WHERE id = ${command.id}::uuid`;
    }
    return {
      messageId,
      conversationId,
      commandId: command.id,
      commandIds: action.data.commands.map((command) => command.id),
      refId: stored!.target.remoteMessageRefId,
      correlationId: action.data.correlationId,
    };
  };
  type Fixture = Awaited<ReturnType<typeof fixture>>;
  const undo = (row: Fixture, commandIds = [row.commandId], actor = context) =>
    undoConversationTriageCommands({ context: actor, mailboxId, conversationId: row.conversationId, input: { commandIds } });
  const snapshot = async (commandId: string) => (await sql`SELECT * FROM mail.commands WHERE id = ${commandId}::uuid`)[0];
  const destinationCopy = async (row: Fixture) => {
    // The runtime stales the source and either projects COPYUID or waits for sync to find this copy.
    await sql`UPDATE mail.remote_message_refs SET stale_at = now() WHERE id = ${row.refId}::uuid`;
    await sql`UPDATE mail.message_placements SET deleted_at = now() WHERE remote_message_ref_id = ${row.refId}::uuid`;
    return addCopy({ messageId: row.messageId, folderId: archiveId, uid: nextUid++, flags: ["\\Seen"] });
  };
  const outcome = async (row: Fixture) => {
    const result = await undo(row);
    if (!result.ok) throw new Error(result.error.message);
    return result.data.commands[0]!;
  };

  const undoRecords = (row: Fixture) => sql<{ outcome: string | null; inverse_command_id: string | null }[]>`
    SELECT outcome, inverse_command_id FROM mail.command_undo_requests WHERE command_id = ${row.commandId}::uuid
  `;
  const inverseCommands = (row: Fixture) => sql<{ id: string }[]>`
    SELECT id FROM mail.commands WHERE mailbox_id = ${mailboxId}::uuid AND idempotency_key = ${`undo:${row.commandId}`}
  `;

  /** A new personal API key of this person, signed in. Each one has an account of its own. */
  const signInWithKey = async (id: string) => {
    const [user, browserSignIn] = [await accounts.users.get({ id }), await createTestBrowserSignIn(id)];
    if (!user) throw new Error("Missing person");
    const created = await serviceAccountCredentials.createUserApiToken({ user, browserSignIn, name: `Key ${crypto.randomUUID()}` });
    if (!created.ok) throw new Error(created.error.message);
    const authenticated = await serviceAccountCredentials.authenticateApiToken(created.data.token);
    if (!authenticated?.delegatedUser) throw new Error("The personal API key did not authenticate as its user");
    return {
      actor: {
        kind: "service_account",
        serviceAccount: authenticated.serviceAccount,
        delegatedUser: authenticated.delegatedUser,
        ...signedInLimit(authenticated.credential),
        credentialId: authenticated.credential.id,
        credentialExpiresAt: authenticated.credential.expiresAt,
      },
      accessSubject: { type: "user", userId: id },
      requestId: `undo-personal-key-${crypto.randomUUID()}`,
    } satisfies MailRequestContext;
  };

  test("the runtime turn finishes an Undo requested while the provider is moving the message", async () => {
    const row = await fixture();
    const waiting = await fixture("confirmed");
    await sql.begin((tx) => recordUndoRequests(tx, [waiting.commandId], context));
    const [message] = await sql<{ message_id: string }[]>`SELECT message_id FROM mail.message_contents WHERE id = ${row.messageId}::uuid`;
    const destinationUid = nextUid++;
    let moved = false;
    await sql`UPDATE mail.provider_bindings SET capabilities = '{"move": true}'::jsonb WHERE id = ${bindingId}::uuid`;
    const session = spyOn(imapSmtpConnector, "withSession").mockImplementation(async (config, work) => work(config));
    const status = spyOn(imapSmtpConnector, "getFolderStatus").mockResolvedValue({
      uidValidity: "1",
      uidNext: destinationUid,
      highestModseq: null,
      messages: 0,
    });
    const states = spyOn(imapSmtpConnector, "getMessageStates").mockImplementation(
      async (_, messages) =>
        new Map(
          moved
            ? []
            : messages.uids.map(
                (uid) =>
                  [
                    uid,
                    {
                      exists: true,
                      flags: ["\\Seen"],
                      keywords: [],
                      messageId: message!.message_id,
                      modseq: "1",
                    },
                  ] as const,
              ),
        ),
    );
    const move = spyOn(imapSmtpConnector, "moveMessages").mockImplementation(async (_, messages) => {
      expect((await snapshot(row.commandId)).state).toBe("executing");
      expect(await outcome(row)).toEqual({ id: row.commandId, outcome: "pending", inverse: null });
      expect(await undoRecords(row)).toEqual([{ outcome: null, inverse_command_id: null }]);
      moved = true;
      return { completed: true, destinationUidValidity: "1", destinationUids: new Map(messages.uids.map((uid) => [uid, destinationUid])) };
    });
    try {
      await runMailboxCommandsJob({ input: { mailboxId }, heartbeat: async () => {}, resubmit: () => {} });
      expect(move).toHaveBeenCalledTimes(1);
      expect((await snapshot(row.commandId)).state).toBe("confirmed");
      const inverses = await inverseCommands(row);
      expect(inverses).toHaveLength(1);
      const [copy] = await sql<{ id: string }[]>`
        SELECT id FROM mail.remote_message_refs WHERE connector_ref ->> 'commandId' = ${row.commandId}
      `;
      expect(copy).toBeDefined();
      expect(await snapshot(inverses[0]!.id)).toMatchObject({ state: "queued", target: { remoteMessageRefId: copy!.id } });
      expect(await undoRecords(row)).toEqual([{ outcome: "reversed", inverse_command_id: inverses[0]!.id }]);
      expect(
        await sql<{ attempted_at: Date | null }[]>`SELECT attempted_at FROM mail.command_undo_requests
        WHERE command_id = ${waiting.commandId}::uuid`,
      ).toEqual([{ attempted_at: null }]);
    } finally {
      move.mockRestore();
      states.mockRestore();
      status.mockRestore();
      session.mockRestore();
      await sql`UPDATE mail.provider_bindings SET capabilities = '{}'::jsonb WHERE id = ${bindingId}::uuid`;
    }
  });

  test("finishes a recorded executing Undo without another client request and pins the command-created copy", async () => {
    const row = await fixture("executing");
    expect(await outcome(row)).toEqual({ id: row.commandId, outcome: "pending", inverse: null });
    expect(await undoRecords(row)).toEqual([{ outcome: null, inverse_command_id: null }]);
    const refId = await destinationCopy(row);
    await sql`UPDATE mail.remote_message_refs SET connector_ref = ${{ source: "command", commandId: row.commandId }}::jsonb WHERE id = ${refId}::uuid`;
    await sql`UPDATE mail.message_placements SET updated_at = now() - interval '1 hour' WHERE remote_message_ref_id = ${refId}::uuid`;
    await addCopy({ messageId: row.messageId, folderId: archiveId, uid: nextUid++, flags: [] });
    await sql`UPDATE mail.commands SET state = 'confirmed', finished_at = now(), updated_at = now() WHERE id = ${row.commandId}::uuid`;
    await finishUndoRequests({ mailboxId });
    const inverses = await inverseCommands(row);
    expect(inverses).toHaveLength(1);
    expect(await snapshot(inverses[0]!.id)).toMatchObject({ state: "queued", target: { remoteMessageRefId: refId } });
    expect(await outcome(row)).toEqual({
      id: row.commandId,
      outcome: "reversed",
      inverse: { id: inverses[0]!.id, state: "queued", code: null },
    });
    expect(await inverseCommands(row)).toEqual(inverses);
  });

  test("a recorded Undo resolves not_applied when the executing original fails or is cancelled", async () => {
    for (const state of ["failed", "cancelled"]) {
      const row = await fixture("executing");
      expect((await outcome(row)).outcome).toBe("pending");
      await sql`UPDATE mail.command_undo_requests SET requested_at = now() - interval '1 hour' WHERE command_id = ${row.commandId}::uuid`;
      await sql`UPDATE mail.commands SET state = ${state}, finished_at = now() WHERE id = ${row.commandId}::uuid`;
      await finishUndoRequests({ mailboxId });
      expect(await undoRecords(row)).toEqual([{ outcome: "not_applied", inverse_command_id: null }]);
      expect(await inverseCommands(row)).toEqual([]);
      expect((await outcome(row)).outcome).toBe("not_applied");
    }
  });

  test("concurrent Undo clients and a resolver create one record and one inverse", async () => {
    const row = await fixture("confirmed");
    await destinationCopy(row);
    await sql.begin((tx) => recordUndoRequests(tx, [row.commandId], context));
    const [first, second] = await Promise.all([outcome(row), outcome(row), finishUndoRequests({ mailboxId })]);
    expect(first).toEqual(second);
    expect(first.outcome).toBe("reversed");
    expect(await undoRecords(row)).toEqual([{ outcome: "reversed", inverse_command_id: first.inverse!.id }]);
    expect(await inverseCommands(row)).toEqual([{ id: first.inverse!.id }]);
  });

  test("the sweep recovers a recorded Undo after the original already settled", async () => {
    const row = await fixture("confirmed");
    await destinationCopy(row);
    await sql.begin((tx) => recordUndoRequests(tx, [row.commandId], context));
    await finishUndoRequests({});
    const inverses = await inverseCommands(row);
    expect(inverses).toHaveLength(1);
    expect(await undoRecords(row)).toEqual([{ outcome: "reversed", inverse_command_id: inverses[0]!.id }]);
  });

  test("the sweep audits the inverse as the Undo requester with their request ID", async () => {
    const row = await fixture("executing");
    const requester = { ...context, requestId: `undo-request-${crypto.randomUUID()}` };
    const result = await undo(row, [row.commandId], requester);
    if (!result.ok) throw new Error(result.error.message);
    expect(result.data.commands[0]!.outcome).toBe("pending");
    await destinationCopy(row);
    await sql`UPDATE mail.commands SET state = 'confirmed', finished_at = now() WHERE id = ${row.commandId}::uuid`;
    await finishUndoRequests({});
    const [inverse] = await inverseCommands(row);
    expect(inverse).toBeDefined();
    const entries = await sql<{ actor_user_id: string; request_id: string }[]>`
      SELECT actor_user_id, request_id FROM audit.events
      WHERE action = 'mail.command.move.request' AND metadata ->> 'commandId' = ${inverse!.id}
    `;
    expect(entries).toEqual([{ actor_user_id: userId, request_id: requester.requestId }]);
  });

  test("Undo uses another personal API key of the person instead of the original command's revoked credential", async () => {
    const [originalContext, requester] = [await signInWithKey(userId), await signInWithKey(userId)];
    const { credentialId } = requester.actor;
    const { requestId } = requester;
    expect(requester.actor.serviceAccount.id).not.toBe(originalContext.actor.serviceAccount.id);
    const row = await fixture("executing", inboxId, 1, originalContext);
    const first = await undo(row, [row.commandId], originalContext);
    if (!first.ok) throw new Error(first.error.message);
    const [record] = await sql<{ requested_at: Date }[]>`
      SELECT requested_at FROM mail.command_undo_requests WHERE command_id = ${row.commandId}::uuid
    `;
    if (!originalContext.actor.delegatedUser) throw new Error("Missing person");
    const revoked = await serviceAccountCredentials.revokeForDelegatedUser({
      credentialId: originalContext.actor.credentialId,
      user: originalContext.actor.delegatedUser,
    });
    if (!revoked.ok) throw new Error(revoked.error.message);
    const refreshed = await undo(row, [row.commandId], requester);
    if (!refreshed.ok) throw new Error(refreshed.error.message);
    expect(refreshed.data.commands[0]!.outcome).toBe("pending");
    expect(
      await sql<
        { requested_at: Date; credential_id: string; request_id: string }[]
      >`SELECT requested_at, credential_id, request_id FROM mail.command_undo_requests
      WHERE command_id = ${row.commandId}::uuid`,
    ).toEqual([
      {
        requested_at: record!.requested_at,
        credential_id: credentialId,
        request_id: requestId,
      },
    ]);
    await destinationCopy(row);
    await sql`UPDATE mail.commands SET state = 'confirmed', finished_at = now() WHERE id = ${row.commandId}::uuid`;
    await finishUndoRequests({});
    const [inverse] = await inverseCommands(row);
    expect(inverse).toBeDefined();
    expect(await snapshot(inverse!.id)).toMatchObject({
      credential_id: credentialId,
      credential_scopes: requester.actor.scopes,
      actor_kind: "service_account",
      actor_id: requester.actor.serviceAccount.id,
      access_subject_kind: "user",
      access_subject_id: userId,
    });
    // Once resolved, a replay cannot replace the recorded requester.
    await sql.begin((tx) => recordUndoRequests(tx, [row.commandId], context));
    expect(
      await sql<{ credential_id: string; request_id: string }[]>`SELECT credential_id, request_id FROM mail.command_undo_requests
      WHERE command_id = ${row.commandId}::uuid`,
    ).toEqual([
      {
        credential_id: credentialId,
        request_id: requestId,
      },
    ]);
  });

  test("the browser and the API keys of one person repeat and undo each other's moves, another person's key does neither", async () => {
    const [first, second, stranger] = [await signInWithKey(userId), await signInWithKey(userId), await signInWithKey(readerId)];
    await sql`UPDATE auth.access SET permission = 'write' WHERE user_id = ${readerId}::uuid
      AND id IN (SELECT access_id FROM mail.mailbox_access WHERE mailbox_id = ${mailboxId}::uuid)`;
    try {
      const row = await fixture("queued", inboxId, 1, first);
      const [stored] = await sql<{ idempotency_key: string; correlation_id: string }[]>`
        SELECT idempotency_key, correlation_id FROM mail.commands WHERE id = ${row.commandId}::uuid`;
      const again = (context: MailRequestContext) =>
        createActorCommands({
          context,
          mailboxId,
          inputs: [
            {
              kind: "move",
              idempotencyKey: stored!.idempotency_key,
              correlationId: stored!.correlation_id,
              messageId: row.messageId,
              remoteMessageRefId: row.refId,
              sourceFolderId: inboxId,
              destinationFolderId: archiveId,
            },
          ],
        });
      for (const same of [second, context]) expect(await again(same)).toMatchObject({ ok: true, data: [{ id: row.commandId }] });
      expect(await again(stranger)).toMatchObject({ ok: false, error: { status: 409 } });
      // Whose a command is gives no right to the mailbox.
      const setAccess = (permission: "none" | "admin") => sql`UPDATE auth.access SET permission = ${permission}::auth.permission_level
        WHERE user_id = ${userId}::uuid AND id IN (SELECT access_id FROM mail.mailbox_access WHERE mailbox_id = ${mailboxId}::uuid)`;
      await setAccess("none");
      for (const same of [second, context]) expect((await again(same)).ok).toBe(false);
      await setAccess("admin");
      await serviceAccounts.setStatus({ id: first.actor.serviceAccount.id, status: "disabled" });
      expect(await undo(row, [row.commandId], stranger)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
      expect(await undo(row, [row.commandId], second)).toMatchObject({ ok: true, data: { commands: [{ outcome: "cancelled" }] } });
      const next = await fixture("queued", inboxId, 1, second);
      expect(await undo(next, [next.commandId], stranger)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
      expect(await undo(next, [next.commandId], context)).toMatchObject({ ok: true, data: { commands: [{ outcome: "cancelled" }] } });
    } finally {
      await sql`UPDATE auth.access SET permission = 'read' WHERE user_id = ${readerId}::uuid
        AND id IN (SELECT access_id FROM mail.mailbox_access WHERE mailbox_id = ${mailboxId}::uuid)`;
    }
  });

  const confirm = async (row: Fixture) => {
    await destinationCopy(row);
    await sql`UPDATE mail.commands SET state = 'confirmed', finished_at = now() WHERE id = ${row.commandId}::uuid`;
  };
  const endKey = async ({ actor }: Awaited<ReturnType<typeof signInWithKey>>) => {
    const ended = await serviceAccountCredentials.revokeForDelegatedUser({ credentialId: actor.credentialId, user: actor.delegatedUser });
    if (!ended.ok) throw new Error(ended.error.message);
  };

  for (const state of ["confirmed", "executing"] as const) {
    for (const asks of [
      "the same key",
      "another key",
      "another key after the first one has ended",
      "the browser",
      "the browser after the key has ended",
      "a key, of a move in the browser",
    ] as const) {
      test(`Undo of a move that is ${state} works with ${asks}, and names the account that asked`, async () => {
        const key = await signInWithKey(userId);
        const first = asks === "a key, of a move in the browser" ? context : key;
        const second = asks.startsWith("the browser") ? context : asks.startsWith("another key") ? await signInWithKey(userId) : key;
        const row = await fixture(state, inboxId, 1, first);
        if (state === "confirmed") await destinationCopy(row);
        if (asks.endsWith("has ended")) await endKey(key);
        const answer = await undo(row, [row.commandId], second);
        const expected = state === "confirmed" ? "reversed" : "pending";
        expect(answer).toMatchObject({ ok: true, data: { commands: [{ outcome: expected }] } });
        if (state === "executing") {
          await confirm(row);
          await finishUndoRequests({});
        }
        const [inverse, ...more] = await inverseCommands(row);
        expect(more).toEqual([]);
        expect(await undoRecords(row)).toEqual([{ outcome: "reversed", inverse_command_id: inverse!.id }]);
        const program = second.actor.kind === "service_account" ? second.actor : null;
        const accountId = program?.serviceAccount.id ?? userId;
        expect(await snapshot(inverse!.id)).toMatchObject({
          actor_kind: program ? "service_account" : "user",
          actor_id: accountId,
          initiator_actor_id: accountId,
          credential_id: program?.credentialId ?? null,
          access_subject_id: userId,
        });
        expect(
          await sql<{ actor_id: string }[]>`SELECT actor_id FROM mail.activity_events
            WHERE command_id = ${inverse!.id}::uuid AND action = 'command.move'`,
        ).toEqual([{ actor_id: accountId }]);
        // Who ordered the move stays beside it.
        expect((await snapshot(row.commandId))!.actor_id).toBe(
          first.actor.kind === "service_account" ? first.actor.serviceAccount.id : userId,
        );
        const [stored] = await sql<StoredCommandAuthorization[]>`SELECT * FROM mail.commands WHERE id = ${inverse!.id}::uuid`;
        expect(await commandStillAuthorized(stored!, "write")).toBe(true);
        // A run that is repeated finds the move of the asking account, and nothing moves twice.
        await sql`UPDATE mail.command_undo_requests SET outcome = NULL, inverse_command_id = NULL WHERE command_id = ${row.commandId}::uuid`;
        await finishUndoRequests({});
        expect(await undoRecords(row)).toEqual([{ outcome: "reversed", inverse_command_id: inverse!.id }]);
        expect(await inverseCommands(row)).toHaveLength(1);
      });
    }
  }

  test("two requests for the same Undo at the same moment move the message back once, whoever asks", async () => {
    const [first, second, third] = [await signInWithKey(userId), await signInWithKey(userId), await signInWithKey(userId)];
    const pairs: Record<string, [MailRequestContext, MailRequestContext, MailRequestContext]> = {
      "the browser twice": [context, context, context],
      "the key of the move twice": [first, first, first],
      "another key twice": [first, second, second],
      "the key of the move, then another key": [first, first, second],
      "another key, then the key of the move": [first, second, first],
      "two other keys": [first, second, third],
      "the browser twice, of a move of a key": [first, context, context],
      "the browser, then a key, of a move of another key": [first, context, second],
      "a key, then the browser, of a move in the browser": [context, second, context],
    };
    // A client of another process, with a pool of its own.
    const other = createSql({ max: 1 });
    try {
      for (const [who, [mover, asks, asksNext]] of Object.entries(pairs)) {
        const row = await fixture("confirmed", inboxId, 1, mover);
        await destinationCopy(row);
        await sql.begin((tx) => recordUndoRequests(tx, [row.commandId], asks));
        // The next request is stored, but not committed, while the move back already waits for it.
        let finished: Promise<unknown> | undefined;
        await other.begin(async (tx) => {
          const [session] = await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
          await recordUndoRequests(tx, [row.commandId], asksNext);
          finished = finishUndoRequests({ commandIds: [row.commandId] });
          for (let tries = 0; ; tries++) {
            const [waiting] = await sql`SELECT 1 FROM pg_stat_activity WHERE ${session!.pid}::int = ANY(pg_blocking_pids(pid))`;
            if (waiting) break;
            if (tries === 500) throw new Error("The move back did not wait for the request");
            await Bun.sleep(10);
          }
        });
        await finished;
        const inverses = await inverseCommands(row);
        expect(inverses, who).toHaveLength(1);
        expect(await undoRecords(row), who).toEqual([{ outcome: "reversed", inverse_command_id: inverses[0]!.id }]);
        expect((await snapshot(inverses[0]!.id))!.credential_id, who).toBe(
          asksNext.actor.kind === "service_account" ? (asksNext.actor.credentialId ?? null) : null,
        );
        for (const asker of [asks, asksNext])
          expect(await undo(row, [row.commandId], asker), who).toMatchObject({ ok: true, data: { commands: [{ outcome: "reversed" }] } });
      }
    } finally {
      await other.close();
    }
  });

  test("an Undo whose key is not found moves nothing and does not block the next request", async () => {
    const [first, second] = [await signInWithKey(userId), await signInWithKey(userId)];
    const row = await fixture("confirmed", inboxId, 1, first);
    await destinationCopy(row);
    const unknown = { ...second, actor: { ...second.actor, credentialId: crypto.randomUUID() } };
    expect(await undo(row, [row.commandId], unknown)).toMatchObject({ ok: true, data: { commands: [{ outcome: "pending" }] } });
    expect(await inverseCommands(row)).toEqual([]);
    expect(await undo(row, [row.commandId], context)).toMatchObject({ ok: true, data: { commands: [{ outcome: "reversed" }] } });
    expect(await inverseCommands(row)).toHaveLength(1);
  });

  test("a waiting Undo stops when the key that asked for it ends, expires or belongs to somebody else", async () => {
    await sql`UPDATE auth.access SET permission = 'write' WHERE user_id = ${readerId}::uuid
      AND id IN (SELECT access_id FROM mail.mailbox_access WHERE mailbox_id = ${mailboxId}::uuid)`;
    try {
      const first = await signInWithKey(userId);
      for (const why of ["ended", "expired", "stranger"] as const) {
        const row = await fixture("executing", inboxId, 1, first);
        const asking = await signInWithKey(why === "stranger" ? readerId : userId);
        if (why === "stranger") {
          expect(await undo(row, [row.commandId], asking)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
          // Also a stored request of another person does not run.
          await sql.begin((tx) => recordUndoRequests(tx, [row.commandId], asking));
        } else expect(await undo(row, [row.commandId], asking)).toMatchObject({ ok: true, data: { commands: [{ outcome: "pending" }] } });
        if (why === "ended") await endKey(asking);
        if (why === "expired")
          await sql`UPDATE auth.service_account_credentials SET expires_at = now() - interval '1 second'
            WHERE id = ${asking.actor.credentialId}::uuid`;
        await confirm(row);
        await finishUndoRequests({});
        expect(await undoRecords(row), why).toEqual([{ outcome: "unavailable", inverse_command_id: null }]);
        expect(await inverseCommands(row), why).toEqual([]);
      }
    } finally {
      await sql`UPDATE auth.access SET permission = 'read' WHERE user_id = ${readerId}::uuid
        AND id IN (SELECT access_id FROM mail.mailbox_access WHERE mailbox_id = ${mailboxId}::uuid)`;
    }
  });

  test("a queued move of an agent's key without scopes stays allowed, and an empty list still allows nothing", async () => {
    if (context.actor.kind !== "user") throw new Error("The test context must be a user");
    await sql`UPDATE auth.users SET admin = true WHERE id = ${userId}::uuid`;
    const created = await serviceAccountCredentials.createServiceAccountWithKey({
      owner: { type: "organization", actor: { ...context.actor.user, roles: ["user", "admin"] } },
      name: `Mail agent ${suffix}`,
    });
    await sql`UPDATE auth.users SET admin = false WHERE id = ${userId}::uuid`;
    if (!created.ok) throw new Error(created.error.message);
    const { credential } = created.data;
    const authenticated = await serviceAccountCredentials.authenticateApiToken(created.data.token);
    if (!authenticated) throw new Error("The key of the agent did not authenticate");
    const principal = { type: "service_account" as const, serviceAccountId: credential.serviceAccountId };
    const granted = await grantMailboxAccess({ context, mailboxId, principal, permission: "write" });
    if (!granted.ok) throw new Error(granted.error.message);
    const agent: MailRequestContext = {
      actor: {
        kind: "service_account",
        serviceAccount: authenticated.serviceAccount,
        delegatedUser: null,
        ...signedInLimit(authenticated.credential),
        credentialId: authenticated.credential.id,
        credentialExpiresAt: authenticated.credential.expiresAt,
      },
      accessSubject: principal,
      requestId: `agent-move-${suffix}`,
    };
    const row = await fixture("queued", inboxId, 1, agent);
    const stored = async () => {
      const [command] = await sql<StoredCommandAuthorization[]>`SELECT * FROM mail.commands WHERE id = ${row.commandId}::uuid`;
      return command!;
    };
    expect(await stored()).toMatchObject({ credential_id: credential.id, credential_scopes: [] });
    expect(await commandStillAuthorized(await stored(), "write")).toBe(true);
    expect(await commandStillAuthorized(await stored(), "admin")).toBe(false);
    // A key from before with an empty list stores the same command.
    await sql`UPDATE auth.service_account_credentials SET scopes = '{}' WHERE id = ${credential.id}::uuid`;
    expect(await commandStillAuthorized(await stored(), "write")).toBe(false);
  });

  test("a pending service-account Undo without a durable requester credential fails closed", async () => {
    if (context.actor.kind !== "user") throw new Error("The test context must be a user");
    const account = await serviceAccounts.createUserDelegated({
      name: `Missing undo credential ${suffix}`,
      delegatedUserId: context.actor.user.id,
    });
    if (!account.ok) throw new Error(account.error.message);
    const writable = await serviceAccountCredentials.createApiToken({
      serviceAccountId: account.data.id,
      name: "Write-only Undo control",
      scopes: ["write"],
    });
    if (!writable.ok) throw new Error(writable.error.message);
    const authenticated = await serviceAccountCredentials.authenticateApiToken(writable.data.token);
    if (!authenticated?.delegatedUser) throw new Error("The personal API key did not authenticate as its user");
    const requester: MailRequestContext = {
      actor: {
        kind: "service_account",
        serviceAccount: authenticated.serviceAccount,
        delegatedUser: authenticated.delegatedUser,
        ...signedInLimit(authenticated.credential),
        credentialId: authenticated.credential.id,
      },
      accessSubject: { type: "user", userId },
      requestId: `undo-missing-credential-${suffix}`,
    };
    const row = await fixture("confirmed", inboxId, 1, requester);
    await destinationCopy(row);
    if (requester.actor.kind !== "service_account") throw new Error("The test context must use a personal API key");
    requester.actor = { ...requester.actor, credentialId: undefined };
    const result = await undo(row, [row.commandId], requester);
    if (!result.ok) throw new Error(result.error.message);
    expect(result.data.commands[0]!.outcome).toBe("unavailable");
    expect(
      await sql<
        { credential_scopes: string[] | null; credential_id: string | null; credential_expires_at: Date | null }[]
      >`SELECT credential_scopes, credential_id, credential_expires_at
      FROM mail.command_undo_requests WHERE command_id = ${row.commandId}::uuid`,
    ).toEqual([
      {
        credential_scopes: null,
        credential_id: null,
        credential_expires_at: null,
      },
    ]);
    expect(await inverseCommands(row)).toEqual([]);
  });

  test("the sweep waits for a synced destination copy and resolves it after the copy appears", async () => {
    const row = await fixture("confirmed");
    expect((await outcome(row)).outcome).toBe("pending");
    await finishUndoRequests({});
    expect(await undoRecords(row)).toEqual([{ outcome: null, inverse_command_id: null }]);
    expect(await inverseCommands(row)).toEqual([]);
    await destinationCopy(row);
    await finishUndoRequests({});
    expect(await undoRecords(row)).toEqual([{ outcome: "reversed", inverse_command_id: (await inverseCommands(row))[0]!.id }]);
  });

  test("the global sweep gives a later ready Undo a turn after 500 missing-copy attempts", async () => {
    const template = await fixture("confirmed");
    const correlationId = crypto.randomUUID();
    // Clone the stored fixture in one statement instead of creating 500 conversations and commands through the API.
    await sql`
      WITH ids AS (
        SELECT gen_random_uuid() AS id FROM generate_series(1, ${MAX_CONVERSATION_ACTION_MESSAGES})
      ), commands AS (
        INSERT INTO mail.commands (
          id, mailbox_id, kind, state, actor_kind, actor_id, initiator_actor_kind, initiator_actor_id,
          access_subject_kind, access_subject_id, credential_scopes, target, payload, request_hash,
          idempotency_key, correlation_id, created_at, finished_at
        )
        SELECT ids.id, c.mailbox_id, c.kind, c.state, c.actor_kind, c.actor_id, c.initiator_actor_kind, c.initiator_actor_id,
          c.access_subject_kind, c.access_subject_id, c.credential_scopes, c.target, c.payload, c.request_hash,
          'sweep-wait:' || ids.id, ${correlationId}, c.created_at, now()
        FROM ids CROSS JOIN mail.commands c WHERE c.id = ${template.commandId}::uuid
        RETURNING id
      )
      INSERT INTO mail.command_undo_requests (command_id, requested_at, credential_scopes, audit_actor, request_id)
      SELECT id, now() - interval '2 minutes', ARRAY[]::text[], ${auditActorFromRequest(context)}::jsonb, ${context.requestId}
      FROM commands
    `;
    try {
      const ready = await fixture("confirmed");
      await destinationCopy(ready);
      await sql.begin((tx) => recordUndoRequests(tx, [ready.commandId], context));
      await finishUndoRequests({});
      expect(
        await sql<{ attempted: number; pending: number }[]>`
        SELECT count(request.attempted_at)::int AS attempted, count(*) FILTER (WHERE request.outcome IS NULL)::int AS pending
        FROM mail.command_undo_requests request JOIN mail.commands c ON c.id = request.command_id
        WHERE c.correlation_id = ${correlationId}
      `,
      ).toEqual([{ attempted: MAX_CONVERSATION_ACTION_MESSAGES, pending: MAX_CONVERSATION_ACTION_MESSAGES }]);
      expect(await inverseCommands(ready)).toEqual([]);
      await finishUndoRequests({});
      const [inverse] = await inverseCommands(ready);
      expect(inverse).toBeDefined();
      expect(await undoRecords(ready)).toEqual([{ outcome: "reversed", inverse_command_id: inverse!.id }]);
    } finally {
      await sql`DELETE FROM mail.commands WHERE correlation_id = ${correlationId}`;
    }
  }, 15_000);

  test("a thrown resolution attempt records attempted_at and retries without a partial inverse", async () => {
    const row = await fixture("confirmed");
    await destinationCopy(row);
    await sql.begin((tx) => recordUndoRequests(tx, [row.commandId], context));
    const writeAudit = spyOn(audit, "record").mockRejectedValueOnce(new Error("Undo audit temporarily unavailable"));
    try {
      expect(await resolveUndoRequests({ commandIds: [row.commandId] })).toEqual([]);
      expect(await undoRecords(row)).toEqual([{ outcome: null, inverse_command_id: null }]);
      expect(
        await sql<{ attempted: boolean }[]>`SELECT attempted_at IS NOT NULL AS attempted FROM mail.command_undo_requests
        WHERE command_id = ${row.commandId}::uuid`,
      ).toEqual([{ attempted: true }]);
      expect(await inverseCommands(row)).toEqual([]);
    } finally {
      writeAudit.mockRestore();
    }
    await finishUndoRequests({ commandIds: [row.commandId] });
    expect(await inverseCommands(row)).toHaveLength(1);
  });

  test("the sweep stops waiting for a copy 15 minutes after the first Undo request", async () => {
    const row = await fixture("confirmed");
    await sql`UPDATE mail.commands SET finished_at = now() - interval '1 hour' WHERE id = ${row.commandId}::uuid`;
    expect((await outcome(row)).outcome).toBe("pending");
    await finishUndoRequests({});
    expect(await undoRecords(row)).toEqual([{ outcome: null, inverse_command_id: null }]);
    await sql`UPDATE mail.command_undo_requests
      SET requested_at = now() - make_interval(secs => ${(MAIL_ACTION_OUTCOME_TTL_MS + 1_000) / 1_000})
      WHERE command_id = ${row.commandId}::uuid`;
    await finishUndoRequests({});
    expect(await undoRecords(row)).toEqual([{ outcome: "unavailable", inverse_command_id: null }]);
    expect(await inverseCommands(row)).toEqual([]);
    expect((await outcome(row)).outcome).toBe("unavailable");
  });

  test("does not create an inverse when the original settles with a copy after the Undo deadline", async () => {
    const row = await fixture("executing");
    expect((await outcome(row)).outcome).toBe("pending");
    await sql`UPDATE mail.command_undo_requests
      SET requested_at = now() - make_interval(secs => ${(MAIL_ACTION_OUTCOME_TTL_MS + 1_000) / 1_000})
      WHERE command_id = ${row.commandId}::uuid`;
    await destinationCopy(row);
    await sql`UPDATE mail.commands SET state = 'confirmed', finished_at = now() WHERE id = ${row.commandId}::uuid`;
    await finishUndoRequests({});
    expect(await undoRecords(row)).toEqual([{ outcome: "unavailable", inverse_command_id: null }]);
    expect(await inverseCommands(row)).toEqual([]);
  });

  test("refuses a recorded inverse when write access was revoked before settlement", async () => {
    const row = await fixture("executing");
    expect((await outcome(row)).outcome).toBe("pending");
    await destinationCopy(row);
    await sql`UPDATE mail.commands SET state = 'confirmed', finished_at = now() WHERE id = ${row.commandId}::uuid`;
    const grants = await sql<{ id: string; permission: string }[]>`
      SELECT a.id, a.permission FROM auth.access a JOIN mail.mailbox_access ma ON ma.access_id = a.id
      WHERE ma.mailbox_id = ${mailboxId}::uuid AND a.user_id = ${userId}::uuid
    `;
    expect(grants.length).toBeGreaterThan(0);
    try {
      for (const grant of grants) await sql`UPDATE auth.access SET permission = 'read' WHERE id = ${grant.id}::uuid`;
      await finishUndoRequests({ mailboxId });
      expect(await undoRecords(row)).toEqual([{ outcome: "unavailable", inverse_command_id: null }]);
      expect(await inverseCommands(row)).toEqual([]);
    } finally {
      for (const grant of grants) await sql`UPDATE auth.access SET permission = ${grant.permission} WHERE id = ${grant.id}::uuid`;
    }
  });

  test("cancels a queued move without changing its placement and prevents a later runtime claim", async () => {
    const row = await fixture();
    const placement = (await sql`SELECT * FROM mail.message_placements WHERE remote_message_ref_id = ${row.refId}::uuid`)[0];
    expect(await outcome(row)).toEqual({ id: row.commandId, outcome: "cancelled", inverse: null });
    expect(await snapshot(row.commandId)).toMatchObject({
      state: "cancelled",
      last_error_code: "UNDONE",
      last_error_message: "The action was undone before it ran",
      attempt: 0,
    });
    expect((await snapshot(row.commandId)).finished_at).not.toBeNull();
    expect((await sql`SELECT * FROM mail.message_placements WHERE remote_message_ref_id = ${row.refId}::uuid`)[0]).toEqual(placement);
    expect(await executeMutationCommand(row.commandId)).toBeNull();
    expect((await snapshot(row.commandId)).attempt).toBe(0);
    expect(
      await sql<
        { action: string; outcome: string; metadata: Record<string, unknown> }[]
      >`SELECT action, outcome, metadata FROM mail.activity_events
      WHERE command_id = ${row.commandId}::uuid AND action = 'command.execute'`,
    ).toEqual([{ action: "command.execute", outcome: "failed", metadata: { state: "cancelled", code: "UNDONE" } }]);
    expect(await outcome(row)).toEqual({ id: row.commandId, outcome: "not_applied", inverse: null });
  });

  test("reverses a confirmed move on the moved copy and replays the same inverse command", async () => {
    const row = await fixture("confirmed");
    const olderRefId = await addCopy({ messageId: row.messageId, folderId: archiveId, uid: nextUid++, flags: [] });
    await sql`UPDATE mail.message_placements SET updated_at = now() - interval '1 hour'
      WHERE remote_message_ref_id = ${olderRefId}::uuid`;
    const refId = await destinationCopy(row);
    const first = await outcome(row);
    expect(first.outcome).toBe("reversed");
    expect(first.inverse).toMatchObject({ state: "queued", code: null });
    expect(await snapshot(first.inverse!.id)).toMatchObject({
      kind: "move",
      idempotency_key: `undo:${row.commandId}`,
      correlation_id: row.correlationId,
      target: { remoteMessageRefId: refId, sourceFolderId: archiveId, destinationFolderId: inboxId },
    });
    expect(await outcome(row)).toEqual(first);
    expect(
      await sql<{ id: string }[]>`SELECT id FROM mail.commands WHERE mailbox_id = ${mailboxId}::uuid
      AND idempotency_key = ${`undo:${row.commandId}`}`,
    ).toEqual([{ id: first.inverse!.id }]);
  });

  test("a server-created inverse replays through the public actor command path", async () => {
    const row = await fixture("confirmed");
    const refId = await destinationCopy(row);
    const first = await outcome(row);
    expect(first.outcome).toBe("reversed");
    const replay = await createActorCommands({
      context,
      mailboxId,
      inputs: [
        {
          kind: "move",
          messageId: row.messageId,
          remoteMessageRefId: refId,
          sourceFolderId: archiveId,
          destinationFolderId: inboxId,
          idempotencyKey: `undo:${row.commandId}`,
        },
      ],
    });
    if (!replay.ok) throw new Error(replay.error.message);
    expect(replay.data.map((command) => command.id)).toEqual([first.inverse!.id]);
    expect(await inverseCommands(row)).toEqual([{ id: first.inverse!.id }]);
    const events = await sql<{ metadata: { undoOf: string; correlationId: string } }[]>`
      SELECT metadata FROM mail.activity_events WHERE command_id = ${first.inverse!.id}::uuid AND action = 'command.move'
    `;
    expect(events).toHaveLength(1);
    expect(events[0]!.metadata).toMatchObject({ undoOf: row.commandId, correlationId: row.correlationId });
  });

  test("pins two inverses of one message to distinct moved copies, including separate Undo requests", async () => {
    for (const separateRequests of [false, true]) {
      const row = await fixture("confirmed", inboxId, 2);
      expect(row.commandIds).toHaveLength(2);
      for (const id of row.commandIds) {
        const [original] = await sql<{ target: { remoteMessageRefId: string } }[]>`SELECT target FROM mail.commands WHERE id = ${id}::uuid`;
        await sql`UPDATE mail.remote_message_refs SET stale_at = now() WHERE id = ${original!.target.remoteMessageRefId}::uuid`;
        await sql`UPDATE mail.message_placements SET deleted_at = now() WHERE remote_message_ref_id = ${original!.target.remoteMessageRefId}::uuid`;
      }
      const refs = [
        await addCopy({ messageId: row.messageId, folderId: archiveId, uid: nextUid++, flags: [] }),
        await addCopy({ messageId: row.messageId, folderId: archiveId, uid: nextUid++, flags: [] }),
      ];
      const batches = separateRequests ? row.commandIds.map((id) => [id]) : [row.commandIds];
      const inverseRefs: string[] = [];
      for (const commandIds of batches) {
        const result = await undo(row, commandIds);
        if (!result.ok) throw new Error(result.error.message);
        expect(result.data.commands.every((command) => command.outcome === "reversed")).toBe(true);
        for (const command of result.data.commands) {
          const [inverse] = await sql<
            { target: { remoteMessageRefId: string } }[]
          >`SELECT target FROM mail.commands WHERE id = ${command.inverse!.id}::uuid`;
          inverseRefs.push(inverse!.target.remoteMessageRefId);
        }
      }
      expect(new Set(inverseRefs).size).toBe(2);
      expect(inverseRefs.sort()).toEqual(refs.sort());
    }
  });

  test("prefers the command-created moved copy over a newer unrelated destination copy", async () => {
    const row = await fixture("confirmed");
    const refId = await destinationCopy(row);
    await sql`UPDATE mail.remote_message_refs SET connector_ref = ${{ source: "command", commandId: row.commandId }}::jsonb WHERE id = ${refId}::uuid`;
    await sql`UPDATE mail.remote_message_refs SET first_seen_at = (
      SELECT created_at - interval '1 second' FROM mail.commands WHERE id = ${row.commandId}::uuid
    ) WHERE id = ${refId}::uuid`;
    await sql`UPDATE mail.message_placements SET updated_at = now() - interval '1 hour' WHERE remote_message_ref_id = ${refId}::uuid`;
    await addCopy({ messageId: row.messageId, folderId: archiveId, uid: nextUid++, flags: [] });
    const result = await outcome(row);
    expect(result.outcome).toBe("reversed");
    expect(await snapshot(result.inverse!.id)).toMatchObject({ target: { remoteMessageRefId: refId } });
  });

  test("does not use a non-command destination copy that predates the original move", async () => {
    const row = await fixture("confirmed");
    const oldCopy = await destinationCopy(row);
    await sql`UPDATE mail.remote_message_refs SET first_seen_at = (
      SELECT created_at - interval '1 second' FROM mail.commands WHERE id = ${row.commandId}::uuid
    ) WHERE id = ${oldCopy}::uuid`;
    expect((await outcome(row)).outcome).toBe("pending");
    expect(await inverseCommands(row)).toEqual([]);
    const syncedCopy = await addCopy({ messageId: row.messageId, folderId: archiveId, uid: nextUid++, flags: [] });
    await finishUndoRequests({});
    const [inverse] = await inverseCommands(row);
    expect(inverse).toBeDefined();
    expect(await snapshot(inverse!.id)).toMatchObject({ target: { remoteMessageRefId: syncedCopy } });
    expect(await undoRecords(row)).toEqual([{ outcome: "reversed", inverse_command_id: inverse!.id }]);
  });

  test("does not take a destination ref already targeted by another unfinished move", async () => {
    const row = await fixture("confirmed");
    const refId = await destinationCopy(row);
    const laterMove = await createActorCommands({
      context,
      mailboxId,
      inputs: [
        {
          kind: "move",
          messageId: row.messageId,
          remoteMessageRefId: refId,
          sourceFolderId: archiveId,
          destinationFolderId: trashId,
          idempotencyKey: crypto.randomUUID(),
        },
      ],
    });
    if (!laterMove.ok) throw new Error(laterMove.error.message);
    expect(await outcome(row)).toMatchObject({ outcome: "pending", inverse: null });
    const fallback = await addCopy({ messageId: row.messageId, folderId: archiveId, uid: nextUid++, flags: [] });
    const result = await outcome(row);
    expect(result.outcome).toBe("reversed");
    expect(await snapshot(result.inverse!.id)).toMatchObject({ target: { remoteMessageRefId: fallback } });
  });

  test("reserves command-created refs before assigning fallback refs to other original moves", async () => {
    const row = await fixture("confirmed", inboxId, 2);
    const refId = await destinationCopy(row);
    // The command ordered last owns the only projected copy; the first must fall back to the unrelated one.
    const lastCommandId = [...row.commandIds].sort().at(-1)!;
    await sql`UPDATE mail.remote_message_refs SET connector_ref = ${{ source: "command", commandId: lastCommandId }}::jsonb WHERE id = ${refId}::uuid`;
    const fallback = await addCopy({ messageId: row.messageId, folderId: archiveId, uid: nextUid++, flags: [] });
    await sql`UPDATE mail.message_placements SET updated_at = now() - interval '1 hour' WHERE remote_message_ref_id = ${fallback}::uuid`;
    const result = await undo(row, row.commandIds);
    if (!result.ok) throw new Error(result.error.message);
    for (const command of result.data.commands) {
      expect(command.outcome).toBe("reversed");
      expect(await snapshot(command.inverse!.id)).toMatchObject({
        target: { remoteMessageRefId: command.id === lastCommandId ? refId : fallback },
      });
    }
  });

  test("answers pending for an extra original move when all destination copies are already assigned", async () => {
    const row = await fixture("confirmed", inboxId, 2);
    await destinationCopy(row);
    const result = await undo(row, row.commandIds);
    if (!result.ok) throw new Error(result.error.message);
    expect(result.data.commands.map((command) => command.outcome).sort()).toEqual(["pending", "reversed"]);
    const pending = result.data.commands.find((command) => command.outcome === "pending")!;
    const retry = await undo(row, [pending.id]);
    if (!retry.ok) throw new Error(retry.error.message);
    expect(retry.data.commands[0]?.outcome).toBe("pending");
  });

  test("replays a completed inverse even after its source placement disappeared", async () => {
    const row = await fixture("confirmed");
    const refId = await destinationCopy(row);
    const first = await outcome(row);
    await sql`UPDATE mail.commands SET state = 'confirmed' WHERE id = ${first.inverse!.id}::uuid`;
    await sql`UPDATE mail.remote_message_refs SET stale_at = now() WHERE id = ${refId}::uuid`;
    await sql`UPDATE mail.message_placements SET deleted_at = now() WHERE remote_message_ref_id = ${refId}::uuid`;
    // Exercise resolver replay after expiry too, rather than only returning an already-finished record.
    await sql`UPDATE mail.command_undo_requests SET outcome = NULL, inverse_command_id = NULL, requested_at = now() - interval '1 hour'
      WHERE command_id = ${row.commandId}::uuid`;
    expect(await outcome(row)).toEqual({
      id: row.commandId,
      outcome: "reversed",
      inverse: { id: first.inverse!.id, state: "confirmed", code: null },
    });
  });

  test("records Undo for an executing move without changing the original", async () => {
    const row = await fixture("executing");
    const before = await snapshot(row.commandId);
    const events = await sql`SELECT * FROM mail.activity_events WHERE command_id = ${row.commandId}::uuid`;
    expect(await outcome(row)).toEqual({ id: row.commandId, outcome: "pending", inverse: null });
    expect(await snapshot(row.commandId)).toEqual(before);
    expect(await sql`SELECT * FROM mail.activity_events WHERE command_id = ${row.commandId}::uuid`).toEqual(events);
    expect(await undoRecords(row)).toEqual([{ outcome: null, inverse_command_id: null }]);
  });

  test("answers pending for an ambiguous move without changing it", async () => {
    const row = await fixture("ambiguous");
    const before = await snapshot(row.commandId);
    expect((await outcome(row)).outcome).toBe("pending");
    expect(await snapshot(row.commandId)).toEqual(before);
  });

  test("does not cancel a queued move whose provider effect already started", async () => {
    const row = await fixture();
    await sql`UPDATE mail.commands SET provider_effect_started_at = now(), provider_effect_attempt = 1, attempt = 1 WHERE id = ${row.commandId}::uuid`;
    const before = await snapshot(row.commandId);
    expect((await outcome(row)).outcome).toBe("pending");
    expect(await snapshot(row.commandId)).toEqual(before);
  });

  test("waits for the confirmed move's destination copy before queuing its inverse", async () => {
    const row = await fixture("confirmed");
    expect(await outcome(row)).toEqual({ id: row.commandId, outcome: "pending", inverse: null });
    await destinationCopy(row);
    expect((await outcome(row)).outcome).toBe("reversed");
  });

  test("reverses a reconciled move through the same actor command path", async () => {
    const row = await fixture("reconciled");
    await destinationCopy(row);
    expect((await outcome(row)).outcome).toBe("reversed");
  });

  test("answers not_applied for a failed move", async () => {
    const row = await fixture("failed");
    const before = await snapshot(row.commandId);
    expect(await outcome(row)).toEqual({ id: row.commandId, outcome: "not_applied", inverse: null });
    expect(await snapshot(row.commandId)).toEqual(before);
  });

  test("answers unavailable for a move that needs attention", async () => {
    const row = await fixture("needs_attention");
    const before = await snapshot(row.commandId);
    expect(await outcome(row)).toEqual({ id: row.commandId, outcome: "unavailable", inverse: null });
    expect(await snapshot(row.commandId)).toEqual(before);
  });

  test("answers unavailable when keeping the conversation refuses an inverse back into Trash", async () => {
    const row = await fixture("confirmed", trashId);
    await destinationCopy(row);
    const kept = await keepConversation({ context, mailboxId, conversationId: row.conversationId });
    if (!kept.ok) throw new Error(kept.error.message);
    expect(await outcome(row)).toEqual({ id: row.commandId, outcome: "unavailable", inverse: null });
    expect(await sql<{ id: string }[]>`SELECT id FROM mail.commands WHERE idempotency_key = ${`undo:${row.commandId}`}`).toEqual([]);
  });

  test("keeps Undo pending until provider folder rights allow the inverse again", async () => {
    const row = await fixture("confirmed");
    await destinationCopy(row);
    const [rights] = await sql<{ effective_rights: string[] }[]>`
      SELECT effective_rights FROM mail.binding_folder_refs WHERE binding_id = ${bindingId}::uuid AND folder_id = ${archiveId}::uuid
    `;
    try {
      await sql`UPDATE mail.binding_folder_refs SET effective_rights = ARRAY['read']::text[]
        WHERE binding_id = ${bindingId}::uuid AND folder_id = ${archiveId}::uuid`;
      expect(await outcome(row)).toEqual({ id: row.commandId, outcome: "pending", inverse: null });
      expect(await sql<{ id: string }[]>`SELECT id FROM mail.commands WHERE idempotency_key = ${`undo:${row.commandId}`}`).toEqual([]);
    } finally {
      await sql`UPDATE mail.binding_folder_refs SET effective_rights = ${toPgTextArray(rights!.effective_rights)}::text[]
        WHERE binding_id = ${bindingId}::uuid AND folder_id = ${archiveId}::uuid`;
    }
    await finishUndoRequests({});
    expect(await undoRecords(row)).toEqual([{ outcome: "reversed", inverse_command_id: (await inverseCommands(row))[0]!.id }]);
  });

  test("keeps Undo pending while the mailbox is paused or disconnected and reverses it after recovery", async () => {
    for (const health of ["paused", "auth_required"]) {
      const row = await fixture("confirmed");
      await destinationCopy(row);
      try {
        await sql`UPDATE mail.mailboxes SET health = ${health} WHERE id = ${mailboxId}::uuid`;
        expect((await outcome(row)).outcome).toBe("pending");
        await finishUndoRequests({});
        expect(await undoRecords(row)).toEqual([{ outcome: null, inverse_command_id: null }]);
        expect(await inverseCommands(row)).toEqual([]);
        expect(
          await sql<{ attempted: boolean }[]>`SELECT attempted_at IS NOT NULL AS attempted FROM mail.command_undo_requests
          WHERE command_id = ${row.commandId}::uuid`,
        ).toEqual([{ attempted: true }]);
      } finally {
        await sql`UPDATE mail.mailboxes SET health = 'active' WHERE id = ${mailboxId}::uuid`;
      }
      await finishUndoRequests({});
      expect(await undoRecords(row)).toEqual([{ outcome: "reversed", inverse_command_id: (await inverseCommands(row))[0]!.id }]);
    }
  });

  test("a transport refusal stays pending only until the first Undo request's deadline", async () => {
    const row = await fixture("confirmed");
    await destinationCopy(row);
    try {
      await sql`UPDATE mail.mailboxes SET health = 'auth_required' WHERE id = ${mailboxId}::uuid`;
      expect((await outcome(row)).outcome).toBe("pending");
      await sql`UPDATE mail.command_undo_requests SET requested_at = now() - interval '1 hour' WHERE command_id = ${row.commandId}::uuid`;
      await finishUndoRequests({});
      expect(await undoRecords(row)).toEqual([{ outcome: "unavailable", inverse_command_id: null }]);
      expect(await inverseCommands(row)).toEqual([]);
    } finally {
      await sql`UPDATE mail.mailboxes SET health = 'active' WHERE id = ${mailboxId}::uuid`;
    }
  });

  test("keeps successful inverses when another move in the request cannot be reversed", async () => {
    const refused = await fixture("confirmed", trashId);
    const reversible = await fixture("confirmed");
    const conversationId = await addConversation("Independent inverses", []);
    for (const row of [refused, reversible]) {
      await sql`UPDATE mail.conversation_messages SET conversation_id = ${conversationId}::uuid WHERE message_id = ${row.messageId}::uuid`;
      await destinationCopy(row);
    }
    const kept = await keepConversation({ context, mailboxId, conversationId });
    if (!kept.ok) throw new Error(kept.error.message);
    const result = await undo({ ...refused, conversationId }, [refused.commandId, reversible.commandId]);
    if (!result.ok) throw new Error(result.error.message);
    expect(result.data.commands.map((command) => command.outcome)).toEqual(["unavailable", "reversed"]);
    expect(await snapshot(result.data.commands[1]!.inverse!.id)).toMatchObject({ kind: "move", state: "queued" });
    expect(await sql<{ id: string }[]>`SELECT id FROM mail.commands WHERE idempotency_key = ${`undo:${refused.commandId}`}`).toEqual([]);
  });

  test("refuses a command from another conversation before cancelling any command", async () => {
    const row = await fixture();
    const other = await fixture();
    const before = await snapshot(row.commandId);
    const otherBefore = await snapshot(other.commandId);
    expect(await undo(row, [row.commandId, other.commandId])).toMatchObject({
      ok: false,
      error: { code: "NOT_FOUND", message: "Mail command not found" },
    });
    expect(await snapshot(row.commandId)).toEqual(before);
    expect(await snapshot(other.commandId)).toEqual(otherBefore);
  });

  test("refuses a command of another mailbox without changing it", async () => {
    const row = await fixture();
    const other = await createMailbox(context, { name: `Other undo mailbox ${suffix}` });
    if (!other.ok) throw new Error(other.error.message);
    try {
      await sql`UPDATE mail.commands SET mailbox_id = ${other.data.id}::uuid WHERE id = ${row.commandId}::uuid`;
      const before = await snapshot(row.commandId);
      expect(await undo(row)).toMatchObject({ ok: false, error: { code: "NOT_FOUND", message: "Mail command not found" } });
      expect(await snapshot(row.commandId)).toEqual(before);
    } finally {
      await sql`UPDATE mail.commands SET mailbox_id = ${mailboxId}::uuid WHERE id = ${row.commandId}::uuid`;
      const grants = await sql<
        { access_id: string }[]
      >`SELECT access_id FROM mail.mailbox_access WHERE mailbox_id = ${other.data.id}::uuid`;
      await sql`DELETE FROM mail.mailboxes WHERE id = ${other.data.id}::uuid`;
      for (const grant of grants) await sql`DELETE FROM auth.access WHERE id = ${grant.access_id}::uuid`;
    }
  });

  test("refuses a command created by another actor without changing it", async () => {
    const row = await fixture();
    await sql`UPDATE mail.commands SET actor_id = ${readerId}::uuid WHERE id = ${row.commandId}::uuid`;
    const before = await snapshot(row.commandId);
    expect(await undo(row)).toMatchObject({ ok: false, error: { code: "NOT_FOUND", message: "Mail command not found" } });
    expect(await snapshot(row.commandId)).toEqual(before);
  });

  test("refuses mark-read commands without changing their local projection", async () => {
    const row = await fixture();
    const read = await createConversationTriageCommands({
      context,
      mailboxId,
      conversationId: row.conversationId,
      input: {
        kind: "change_state",
        sourceFolderId: inboxId,
        idempotencyKey: crypto.randomUUID(),
        change: { addFlags: ["seen"], removeFlags: [], addKeywords: [], removeKeywords: [] },
      },
    });
    if (!read.ok) throw new Error(read.error.message);
    const commandId = read.data.commands[0]!.id;
    const before = await snapshot(commandId);
    const placement = (await sql`SELECT * FROM mail.message_placements WHERE remote_message_ref_id = ${row.refId}::uuid`)[0];
    expect(await undo(row, [commandId])).toMatchObject({ ok: false, error: { code: "NOT_FOUND", message: "Mail command not found" } });
    expect(await snapshot(commandId)).toEqual(before);
    expect((await sql`SELECT * FROM mail.message_placements WHERE remote_message_ref_id = ${row.refId}::uuid`)[0]).toEqual(placement);
  });

  test("refuses a read-only member without changing the command", async () => {
    const row = await fixture();
    const before = await snapshot(row.commandId);
    expect(await undo(row, [row.commandId], reader)).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    expect(await snapshot(row.commandId)).toEqual(before);
  });

  test("refuses unknown command IDs before cancelling a known command", async () => {
    const row = await fixture();
    const before = await snapshot(row.commandId);
    expect(await undo(row, [row.commandId, crypto.randomUUID()])).toMatchObject({
      ok: false,
      error: { code: "NOT_FOUND", message: "Mail command not found" },
    });
    expect(await snapshot(row.commandId)).toEqual(before);
  });

  test("preserves request order for mixed outcomes including repeated command IDs", async () => {
    const rows = await Promise.all([fixture("failed"), fixture("confirmed"), fixture(), fixture("executing")]);
    const conversationId = await addConversation("Mixed undo", []);
    for (const row of rows) {
      await sql`UPDATE mail.conversation_messages SET conversation_id = ${conversationId}::uuid
        WHERE message_id = ${row.messageId}::uuid`;
    }
    await destinationCopy(rows[1]!);
    const ids = [rows[3]!.commandId, rows[1]!.commandId, rows[2]!.commandId, rows[0]!.commandId, rows[2]!.commandId];
    const result = await undo({ ...rows[0]!, conversationId }, ids);
    if (!result.ok) throw new Error(result.error.message);
    expect(result.data.commands.map((command) => command.id)).toEqual(ids);
    expect(result.data.commands.map((command) => command.outcome)).toEqual([
      "pending",
      "reversed",
      "cancelled",
      "not_applied",
      "cancelled",
    ]);
  });
});
