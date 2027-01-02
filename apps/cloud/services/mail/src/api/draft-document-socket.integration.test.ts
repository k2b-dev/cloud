import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { getProcessSync, sql } from "@k2b/cloud";
import { defineLive, subscribeIdentityAccessChanged } from "@k2b/cloud/events";
import { startLiveOutbox } from "@k2b/cloud/events/testing";
import { auth } from "@k2b/cloud/server";
import { fromBase64, MalformedSharedTextEventError, toBase64 } from "@k2b/cloud/shared-text";
import type { Result } from "@k2b/stdlib";
import { ConflictError, CursorMismatchError, RetentionGapError, StoreFullError, type TopicConfig } from "@k2b/sync";
import type { Server } from "bun";
import { Hono } from "hono";
import { websocket } from "hono/bun";
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from "y-protocols/awareness";
import * as Y from "yjs";
import { z } from "zod";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { prepareDraftSendBinding } from "../../test/fixtures/draft-send";
import { useRegisteredMailTestApp } from "../../test/fixtures/registered-app.test-fixture";
import { draftEditableContentInputSchema } from "../contracts";
import { createDraftRevisionUpdate, DRAFT_BODY, DRAFT_SUBJECT, readDraftDocument as readModel } from "../lib/draft-document";
import { spliceDraftText } from "../lib/draft-document-client";
import { type MailDraftDocumentMessage, mailDraftDocumentMessageSchema } from "../lib/draft-document-protocol";
import { newShortId } from "../lib/short-id";
import { grantMailboxAccess } from "../service/access";
import type { MailRequestContext } from "../service/auth";
import { createActorCommand } from "../service/commands";
import { reviewDraftComposeSafety } from "../service/compose-safety";
import { pruneDraftDocumentLog } from "../service/draft-document-log";
import { withDraftDocumentReplacement } from "../service/draft-document-replacement";
import { mailDraftRoom } from "../service/draft-document-room";
import {
  draftDocumentSnapshotStore,
  draftDocumentSnapshots,
  flushDraftDocumentSnapshot,
  stopDraftDocumentSnapshots,
} from "../service/draft-document-snapshots";
import * as draftDocumentService from "../service/draft-documents";
import { acceptDraftDocumentUpdate, mailDraftDocumentLog, readDraftDocument } from "../service/draft-documents";
import type { DraftTextChange } from "../service/draft-text-trace";
import { discardDraft, getDraft, MAX_DRAFT_RECOVERY_COPIES, recoverDraftDocumentRest } from "../service/drafts";
import { localizeMailError } from "../service/error-messages";
import { mailLive } from "../service/live";
import { createMailbox } from "../service/mailboxes";
import { cancelScheduledSend } from "../service/scheduled-sends";
import { respondDraftDocumentRead } from "./draft-document-read";
import { stopMailDraftConnections, upgradeMailDraftDocumentSocket } from "./draft-document-socket";
import type { MailApiContext } from "./public-resource-boundary";

// Bun accepts headers; lib.dom's global constructor omits Bun's options overload.
const BunWebSocket = WebSocket as unknown as new (url: string, options: Bun.WebSocketOptions) => WebSocket;

useRegisteredMailTestApp();
const suite = suiteFor("database", "nats");
const value = <T>(result: Result<T>): T => {
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
};
const decode = (bytes: Uint8Array) => {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, bytes);
    return readModel(doc);
  } finally {
    doc.destroy();
  }
};

suite("Mail document socket with real SQL, retained topic and WebSockets", () => {
  let server: Server<unknown>;
  let app: Hono<MailApiContext>;
  const startServer = () => {
    server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request, runtime) => app.fetch(request, runtime), websocket });
  };
  let context: MailRequestContext;
  let otherContext: MailRequestContext;
  let requestContext: MailRequestContext;
  let mailboxId: string;
  let identity: { id: string; short_id: string };
  let currentDraft: { id: string; short_id: string };
  let stopLive: (() => Promise<void>) | null = null;
  let authentication: { mockRestore(): void };
  let authenticationReads = 0;
  let activeSession: Awaited<ReturnType<typeof auth.session.authenticate>>;
  const sockets = new Set<WebSocket>();
  const token = "socket-fixture-browser-session";

  beforeAll(async () => {
    const uid = `mail-socket-${newShortId()}`;
    const [user] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name, mail)
      VALUES (${uid}, 'local', 'user', 'Socket Person', ${`${uid}@example.test`}) RETURNING id
    `;
    if (!user) throw new Error("Missing socket user");
    context = {
      actor: {
        kind: "user",
        user: {
          id: user.id,
          uid,
          provider: "local",
          profile: "user",
          roles: ["user"],
          displayName: "Socket Person",
          givenname: "Socket",
          sn: "Person",
          mail: `${uid}@example.test`,
          avatarHash: null,
          accountExpires: null,
          lastLoginLocal: null,
          ipa: null,
          memberofGroup: [],
          memberofGroupIds: [],
          manages: [],
          managesGroupIds: [],
        },
      },
      accessSubject: { type: "user", userId: user.id },
    };
    if (context.actor.kind !== "user") throw new Error("User fixture required");
    activeSession = {
      data: { userId: user.id, sid: "fixture", authEpoch: 0, expiresAt: "2100-01-01T00:00:00.000Z", kind: "web" },
      user: context.actor.user,
    };
    // Identity middleware is tested by Cloud. This fixture replaces ONLY credential verification;
    // cookie selection, socket transport, room admission, SQL snapshots and NATS remain real.
    authentication = spyOn(auth.session, "authenticate").mockImplementation(async (credential) => {
      authenticationReads++;
      return credential === token ? activeSession : null;
    });
    mailboxId = value(await createMailbox(context, { name: `Socket ${newShortId()}`, description: "Transport fixture" })).id;
    const otherUid = `mail-socket-${newShortId()}`;
    const [other] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name, mail)
      VALUES (${otherUid}, 'local', 'user', 'Other Socket Person', ${`${otherUid}@example.test`}) RETURNING id
    `;
    if (!other) throw new Error("Missing second socket user");
    otherContext = {
      actor: { kind: "user", user: { ...context.actor.user, id: other.id, uid: otherUid, displayName: "Other Socket Person" } },
      accessSubject: { type: "user", userId: other.id },
    };
    requestContext = context;
    value(await grantMailboxAccess({ context, mailboxId, principal: otherContext.accessSubject, permission: "write" }));
    const [sender] = await sql<{ id: string; short_id: string }[]>`
      INSERT INTO mail.sender_identities (short_id, mailbox_id, label, display_name, from_address, automation_policy, status)
      VALUES (${newShortId()}, ${mailboxId}::uuid, 'Sender', 'Sender', 'sender@example.test', 'disabled', 'verified') RETURNING id, short_id
    `;
    if (!sender) throw new Error("Missing socket sender");
    identity = sender;
    await prepareDraftSendBinding(mailboxId, identity.id);
    app = new Hono<MailApiContext>()
      .use("*", async (c, next) => {
        c.set("actor", requestContext.actor);
        c.set("accessSubject", requestContext.accessSubject);
        c.set("credentialKind", "session");
        c.set("internalMailboxId", mailboxId);
        c.set("internalDraftId", currentDraft.id);
        await next();
      })
      .get("/mailboxes/:mailboxId/drafts/:draftId/document/socket", upgradeMailDraftDocumentSocket);
    app.get("/mailboxes/:mailboxId/drafts/:draftId/document", (c) =>
      respondDraftDocumentRead(c, { context: requestContext, mailboxId, draftId: currentDraft.id, signal: c.req.raw.signal }),
    );
    startServer();
    await draftDocumentSnapshots.start();
    stopLive = await startLiveOutbox("mail");
  });
  /**
   * Opening and closing the SQL meter rebinds the platform's pool and cuts the connections of work in flight. A live
   * outbox pass cut after its publish keeps its rows claimed for 30 s, and every later access change of the mailbox
   * waits behind them (#3941). The outbox therefore stops around each rebind; its stop waits for the pass in flight.
   */
  const rebindWithoutLiveOutbox = async <T>(rebind: () => Promise<T>): Promise<T> => {
    await stopLive?.();
    try {
      const result = await rebind();
      // Nothing claims while the outbox is stopped: a claimed row here survived a cut pass and would hold the key.
      const claimed = await sql<{ id: string }[]>`SELECT id FROM events.outbox
        WHERE app_id = 'mail' AND kind = 'live' AND claimed_until > now()`;
      expect(claimed.map((row) => row.id)).toEqual([]);
      return result;
    } finally {
      stopLive = await startLiveOutbox("mail");
    }
  };
  afterEach(async () => {
    for (const socket of sockets) socket.close();
    sockets.clear();
    await stopMailDraftConnections();
  });
  afterAll(async () => {
    await stopMailDraftConnections();
    await stopDraftDocumentSnapshots();
    await stopLive?.();
    await server?.stop(true);
    authentication?.mockRestore();
    // A cancelled join must finish rollback before fixture deletion/pool close.
    // Report a leaked transaction here, instead of timing out in a later hook.
    expect(
      await sql`SELECT pid, state, left(query, 160) AS query FROM pg_stat_activity
      WHERE datname = current_database() AND state LIKE 'idle in transaction%'`,
    ).toHaveLength(0);
    if (mailboxId) {
      const access = await sql<{ access_id: string }[]>`SELECT access_id FROM mail.mailbox_access WHERE mailbox_id = ${mailboxId}::uuid`;
      await sql`DELETE FROM mail.mailboxes WHERE id = ${mailboxId}::uuid`;
      await sql`DELETE FROM auth.access WHERE id IN (SELECT value::uuid FROM jsonb_array_elements_text(${access.map((row) => row.access_id)}::jsonb))`;
    }
    if (context?.actor.kind === "user") await sql`DELETE FROM auth.users WHERE id = ${context.actor.user.id}::uuid`;
    if (otherContext?.actor.kind === "user") await sql`DELETE FROM auth.users WHERE id = ${otherContext.actor.user.id}::uuid`;
  });

  const draft = async () => {
    const content = draftEditableContentInputSchema.parse({
      quoteSource: null,
      senderIdentityId: identity.short_id,
      signatureTemplateId: null,
      to: [{ address: "recipient@example.test", name: null }],
      cc: [],
      bcc: [],
      subject: "Subject",
      body: "Original",
      format: "plain",
      priority: "normal",
      requestDeliveryReceipt: false,
      requestReadReceipt: false,
    });
    if (context.actor.kind !== "user") throw new Error("User fixture required");
    const [row] = await sql<{ id: string; short_id: string }[]>`
      INSERT INTO mail.drafts (short_id, mailbox_id, sender_identity_id, author_kind, author_id, last_editor_kind, last_editor_id,
        to_addresses, cc_addresses, bcc_addresses, subject, body_markdown, body_format, priority, request_delivery_receipt, request_read_receipt, edit_mode)
      VALUES (${newShortId()}, ${mailboxId}::uuid, ${identity.id}::uuid, 'user', ${context.actor.user.id}::uuid,
        'user', ${context.actor.user.id}::uuid, ${content.to}::jsonb, '[]'::jsonb, '[]'::jsonb, ${content.subject}, ${content.body},
        'plain', 'normal', false, false, 'shared') RETURNING id, short_id
    `;
    if (!row) throw new Error("Missing socket draft");
    currentDraft = row;
    return { ...row, content };
  };
  const read = () => readDraftDocument({ context, mailboxId, draftId: currentDraft.id }).then(value);
  const connect = async (
    cookie = `session_token=${token}`,
    expectedUserId = context.actor.kind === "user" ? context.actor.user.id : "",
  ) => {
    const query = new URLSearchParams({ expectedUserId });
    const socket = new BunWebSocket(
      `ws://127.0.0.1:${server.port}/mailboxes/Mail01/drafts/${currentDraft.short_id}/document/socket?${query}`,
      {
        headers: { Cookie: cookie },
      },
    );
    sockets.add(socket);
    const messages: MailDraftDocumentMessage[] = [];
    socket.addEventListener("message", (event) => messages.push(mailDraftDocumentMessageSchema.parse(JSON.parse(String(event.data)))));
    await new Promise<void>((resolve, reject) => {
      socket.onopen = () => resolve();
      socket.onerror = () => reject(new Error("Socket did not upgrade"));
    });
    const send = (packet: unknown) => socket.send(JSON.stringify(packet));
    const wait = async (predicate: (packet: MailDraftDocumentMessage) => boolean, timeout = 5000) => {
      const existing = messages.find(predicate);
      if (existing) return existing;
      return new Promise<MailDraftDocumentMessage>((resolve, reject) => {
        const cleanup = () => {
          clearTimeout(timer);
          socket.removeEventListener("message", check);
          socket.removeEventListener("close", ended);
        };
        const check = () => {
          const found = messages.find(predicate);
          if (found) {
            cleanup();
            resolve(found);
          }
        };
        const ended = () => {
          cleanup();
          reject(new Error(`Socket ended before expected packet: ${JSON.stringify(messages)}`));
        };
        const timer = setTimeout(() => {
          cleanup();
          reject(new Error(`Timed out waiting for packet: ${JSON.stringify(messages)}`));
        }, timeout);
        socket.addEventListener("message", check);
        socket.addEventListener("close", ended);
      });
    };
    const ready = async () => {
      send({ type: "replayRequest", payload: { docId: currentDraft.short_id, generation: null, fromCursor: null } });
      await wait((packet) => packet.type === "replayReady");
    };
    return { socket, messages, send, wait, ready };
  };

  const publish = (client: Awaited<ReturnType<typeof connect>>, base: Awaited<ReturnType<typeof read>>, update: Uint8Array) => {
    client.send({
      type: "syncPublish",
      payload: { docId: currentDraft.short_id, generation: base.generation, baseCursor: base.durable.cursor, payload: toBase64(update) },
    });
  };

  test("room joins and rejects a packet targeting another draft", async () => {
    await draft();
    const client = await connect();
    await client.ready();
    client.send({ type: "syncPublish", payload: { docId: newShortId(), generation: "1", baseCursor: null, payload: "AAA=" } });
    await client.wait((packet) => packet.type === "error");
    expect((await read()).durable.content.body).toBe("Original");
  });

  test("rejoining an idle draft after covered pruning preserves its revision and allows subsequent edits", async () => {
    const target = await draft();
    const base = await read();
    const first = await connect();
    await first.ready();
    first.socket.close();
    await stopMailDraftConnections();

    // Another document advances the GLOBAL stream. This draft has no missing
    // input: its unchanged SQL snapshot plus the idle proof cover the prefix.
    const other = await draft();
    const otherBase = await read();
    const topic = mailDraftDocumentLog.topic();
    const activity = await topic.publish({
      tenantId: other.id,
      data: { kind: "sync", payload: "AAA=", restoreRevision: otherBase.generation, originNodeId: "fixture", originPeerId: null },
    });
    await flushDraftDocumentSnapshot(other.id);
    await pruneDraftDocumentLog();
    expect(await mailDraftDocumentLog.firstSequence()).toBeGreaterThan(topic.cursorSequence(base.durable.cursor!) + 1);
    const [proof] = await sql`SELECT doc_idle_through FROM mail.drafts WHERE id=${target.id}::uuid`;
    expect(Number(proof?.doc_idle_through)).toBeGreaterThanOrEqual(topic.cursorSequence(activity.cursor));

    currentDraft = target;
    const client = await connect();
    client.send({
      type: "replayRequest",
      payload: { docId: target.short_id, generation: base.generation, fromCursor: base.durable.cursor },
    });
    const ready = await client.wait((packet) => packet.type === "replayReady");
    if (ready.type !== "replayReady") throw new Error("Missing replay boundary");
    expect(client.messages.filter((packet) => packet.type === "error")).toEqual([]);
    expect(value(await getDraft(context, mailboxId, target.id)).revision).toBe(base.revision);
    expect((await read()).historyComplete).toBe(true);

    const pending = await createDraftRevisionUpdate(
      base.fresh.state,
      { ...base.fresh.content, body: "Edited after reconnect" },
      { deadline: Date.now() + 5000 },
    );
    publish(client, { ...base, durable: { ...base.durable, cursor: ready.payload.cursor } }, pending);
    await client.wait(
      (packet) =>
        packet.type === "syncPush" && !packet.payload.snapshot && packet.payload.updates.some((u) => u.payload === toBase64(pending)),
    );
    await flushDraftDocumentSnapshot(target.id);
    expect(value(await getDraft(context, mailboxId, target.id))).toMatchObject({
      body: "Edited after reconnect",
      revision: base.revision + 1,
    });
    const [adopted] = await sql`SELECT adopted_at FROM mail.drafts WHERE id=${target.id}::uuid`;
    expect(adopted?.adopted_at).not.toBeNull();
  });

  /** An open shared reply: it holds its conversation's reply slot. */
  const replyDraft = async (thread?: { conversationId: string; messageId: string }) => {
    const target = await draft();
    if (thread) {
      await sql`UPDATE mail.drafts SET conversation_id = ${thread.conversationId}::uuid, source_message_id = ${thread.messageId}::uuid,
        intent = 'reply' WHERE id = ${target.id}::uuid`;
      return { ...target, ...thread };
    }
    const [message] = await sql<{ id: string }[]>`INSERT INTO mail.message_contents
      (short_id, mailbox_id, message_id, subject, internal_date, size_bytes, content_hash, hydration_status, plain_text)
      VALUES (${newShortId()}, ${mailboxId}::uuid, ${`<${crypto.randomUUID()}@example.test>`}, 'Subject', now(),
        1, ${crypto.randomUUID().replaceAll("-", "").padEnd(64, "0")}, 'complete', 'Question') RETURNING id`;
    const [conversation] = await sql<{ id: string }[]>`INSERT INTO mail.conversations
      (short_id, mailbox_id, subject, participant_summary, latest_message_at)
      VALUES (${newShortId()}, ${mailboxId}::uuid, 'Subject', 'recipient@example.test', now()) RETURNING id`;
    await sql`INSERT INTO mail.conversation_messages (conversation_id, message_id, position, added_by)
      VALUES (${conversation!.id}::uuid, ${message!.id}::uuid, 0, 'headers')`;
    await sql`UPDATE mail.drafts SET conversation_id = ${conversation!.id}::uuid, source_message_id = ${message!.id}::uuid, intent = 'reply'
      WHERE id = ${target.id}::uuid`;
    return { ...target, conversationId: conversation!.id, messageId: message!.id };
  };
  type TextTrace = { message: string; metadata: { before: number; after: number; changes: DraftTextChange[] } & Record<string, unknown> };
  /** What the log holds about this draft's text, oldest first. The logger writes in the background. */
  const textTrace = async (draftId: string, complete: (rows: TextTrace[]) => boolean) => {
    const load = () => sql<TextTrace[]>`
      SELECT message, metadata FROM logging.entries WHERE source = 'mail:draft-snapshots' AND metadata->>'draftId' = ${draftId}
      ORDER BY (metadata->>'revision')::int, created_at, id`;
    for (const deadline = performance.now() + 5000; ; await Bun.sleep(20)) {
      const rows = await load();
      if (complete(rows) || performance.now() > deadline) return rows;
    }
  };

  test("the log names who emptied a shared reply and how, and holds no part of the text", async () => {
    const target = await replyDraft();
    const base = await read();
    const previous = activeSession;
    if (!previous || context.actor.kind !== "user" || otherContext.actor.kind !== "user") throw new Error("Second session fixture missing");
    const colleague = otherContext.actor.user;
    const author = await connect();
    await author.ready();
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, base.fresh.state);
      const text = doc.getText(DRAFT_BODY);
      let cursor = base.durable.cursor;
      const change = async (source: string | undefined, edit: () => void, person = author) => {
        const before = Y.encodeStateVector(doc);
        doc.transact(edit);
        // A pure deletion leaves the state vector unchanged; its update still carries the delete set.
        const payload = toBase64(Y.encodeStateAsUpdate(doc, before));
        person.send({
          type: "syncPublish",
          payload: { docId: target.short_id, generation: base.generation, baseCursor: cursor, payload, source },
        });
        const echo = await person.wait(
          (packet) => packet.type === "syncPush" && !packet.payload.snapshot && packet.payload.updates.some((u) => u.payload === payload),
        );
        if (echo.type === "syncPush") cursor = echo.payload.updates.find((u) => u.payload === payload)?.cursor ?? cursor;
        expect(JSON.stringify(echo)).not.toContain("source");
      };
      await change("typing", () => text.insert(text.length, " with secret words"));
      requestContext = otherContext;
      activeSession = { ...previous, user: colleague, data: { ...previous.data, userId: colleague.id } };
      const other = await connect(`session_token=${token}`, colleague.id);
      await other.ready();
      await change("typing", () => text.insert(text.length, " of a colleague"), other);
      other.socket.close();
      requestContext = context;
      activeSession = previous;
      await change("replay", () => text.delete(0, text.length));
      await flushDraftDocumentSnapshot(target.id);
      expect(value(await getDraft(context, mailboxId, target.id)).body).toBe("");

      // The colleague who leaves makes Mail save at once, before or after the text is emptied. So there can be more than one entry.
      const joined = (rows: TextTrace[]) => rows.every(({ metadata }, i) => metadata.before === (rows[i - 1]?.metadata.after ?? 8));
      const entries = await textTrace(target.id, (rows) => joined(rows) && rows.at(-1)?.message === "Draft text emptied");
      expect(entries.map((entry) => entry.message)).toEqual([...entries.slice(1).map(() => "Draft text changed"), "Draft text emptied"]);
      for (const { metadata } of entries) expect(metadata).toMatchObject({ draftId: target.id, generation: base.generation });
      // Each entry starts where the one before it ended.
      expect(entries.map(({ metadata }) => metadata.before)).toEqual([8, ...entries.slice(0, -1).map(({ metadata }) => metadata.after)]);
      expect(entries.at(-1)?.metadata.after).toBe(0);
      const userId = context.actor.user.id;
      expect(entries.flatMap(({ metadata }) => metadata.changes)).toMatchObject([
        { source: "typing", by: "author", actorId: userId, inserted: 18, deleted: 0, before: 8, after: 26, emptied: false },
        { source: "typing", by: "other", actorId: colleague.id, inserted: 15, deleted: 0, before: 26, after: 41, emptied: false },
        { source: "replay", by: "author", actorId: userId, inserted: 0, deleted: 41, before: 41, after: 0, emptied: true },
      ]);

      // A save without a new change of the text adds nothing.
      await change("page", () => doc.getText(DRAFT_SUBJECT).insert(0, "Next "));
      await flushDraftDocumentSnapshot(target.id);
      const all = await textTrace(target.id, (rows) => rows.length >= entries.length);
      expect(all).toHaveLength(entries.length);
      for (const word of ["Original", "secret", "words", "colleague"]) expect(JSON.stringify(all)).not.toContain(word);
    } finally {
      requestContext = context;
      activeSession = previous;
      doc.destroy();
    }
  });

  test("a text the server replaces is logged as its own change, and one that was rolled back is not", async () => {
    const target = await draft();
    const base = await read();
    const empty = (fails: boolean) =>
      withDraftDocumentReplacement(target.id, async (db, replace) => {
        await db`SELECT id FROM mail.drafts WHERE id = ${target.id}::uuid FOR UPDATE`;
        if (!replace) throw new Error("Expected shared replacement admission");
        const cursor = await replace(base.generation);
        await db`UPDATE mail.drafts SET body_markdown = '', revision = revision + 1, doc_generation = doc_generation + 1,
          doc_cursor = ${cursor}, doc_seq = ${mailDraftDocumentLog.topic().cursorSequence(cursor)}, doc_state = NULL
          WHERE id = ${target.id}::uuid`;
        if (fails) throw new Error("Rolled back");
      });
    await expect(empty(true)).rejects.toThrow("Rolled back");
    await empty(false);

    const entries = await textTrace(target.id, (rows) => rows.length >= 1);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      message: "Draft text emptied",
      metadata: { before: 8, after: 0, changes: [{ source: "server", connectionId: null, inserted: 0, deleted: 8, emptied: true }] },
    });
  });

  /** A device's whole state with one unsent body, offered to Rest for the draft's open generation. */
  const keepDeviceInput = async (target: { id: string }, body: string) => {
    const base = await read();
    const typed = await createDraftRevisionUpdate(base.fresh.state, { ...base.fresh.content, body }, { deadline: Date.now() + 5000 });
    return recoverDraftDocumentRest({
      context,
      mailboxId,
      draftId: target.id,
      generation: base.generation,
      clientId: crypto.randomUUID(),
      state: Y.mergeUpdates([base.fresh.state, typed]),
    });
  };
  const copiesOf = (draftId: string) => sql`SELECT 1 FROM mail.draft_recovery_copies WHERE draft_id = ${draftId}::uuid`;

  test("device input whose base the log pruned is refused on every join; Rest keeps it as the open reply's recovery copy", async () => {
    const target = await replyDraft();
    const base = await read();
    // A remembered device stored this input against the base it saw and closed before its echo.
    const typed = await createDraftRevisionUpdate(
      base.fresh.state,
      { ...base.fresh.content, body: "Device Original" },
      { deadline: Date.now() + 5000 },
    );
    const deviceState = Y.mergeUpdates([base.fresh.state, typed]);

    // A peer keeps writing; its snapshot covers the log, and Mail prunes the covered prefix.
    const peer = await connect();
    await peer.ready();
    const peerUpdate = await createDraftRevisionUpdate(
      base.fresh.state,
      { ...base.fresh.content, body: "Original peer" },
      { deadline: Date.now() + 5000 },
    );
    publish(peer, base, peerUpdate);
    await peer.wait(
      (packet) =>
        packet.type === "syncPush" && !packet.payload.snapshot && packet.payload.updates.some((u) => u.payload === toBase64(peerUpdate)),
    );
    peer.socket.close();
    await stopMailDraftConnections();
    await flushDraftDocumentSnapshot(target.id);
    await pruneDraftDocumentLog();
    const topic = mailDraftDocumentLog.topic();
    expect(await mailDraftDocumentLog.firstSequence()).toBeGreaterThan(topic.cursorSequence(base.durable.cursor!) + 1);

    // Every reload opens the device's stored bytes again and publishes them against their stored base.
    for (let reload = 0; reload < 2; reload++) {
      const device = await connect();
      await device.ready();
      device.send({
        type: "syncPublish",
        payload: { docId: target.short_id, generation: base.generation, baseCursor: base.durable.cursor, payload: toBase64(deviceState) },
      });
      const refused = await device.wait((packet) => packet.type === "error");
      expect(refused.payload).toMatchObject({ code: "RESYNC_REQUIRED", reopen: true });
      await stopMailDraftConnections();
    }
    // Not a changed generation: the open draft only refused this input. The client must not wait for a reopen.
    const current = await read();
    expect(current).toMatchObject({ lifecycle: "draft", generation: base.generation, historyComplete: true, frozen: null });
    expect(current.durable.content.body).toBe("Original peer");

    const request = {
      context,
      mailboxId,
      draftId: target.id,
      generation: base.generation,
      clientId: crypto.randomUUID(),
      state: deviceState,
    };
    const kept = value(await recoverDraftDocumentRest(request));
    if (kept.status !== "kept") throw new Error("Expected the refused input to be kept");
    // The reply keeps its conversation slot; the input waits as its own recovery copy.
    expect(kept.draft.id).toBe(value(await getDraft(context, mailboxId, target.id)).id);
    expect(Buffer.from(kept.durableSourceState)).toEqual(Buffer.from(deviceState));
    const copies = () =>
      sql<{ body: string }[]>`SELECT content->>'body' AS body FROM mail.draft_recovery_copies WHERE draft_id = ${target.id}::uuid`;
    expect((await copies()).map((copy) => copy.body)).toEqual(["Device Original"]);
    expect(value(await recoverDraftDocumentRest(request))).toEqual(kept);
    expect(await copies()).toHaveLength(1);
    expect(value(await recoverDraftDocumentRest({ ...request, clientId: crypto.randomUUID(), state: current.durable.state })).status).toBe(
      "unchanged",
    );
    expect(await read()).toMatchObject({ generation: base.generation, revision: current.revision, historyComplete: true });

    // Without the stored input, a fresh join edits the open draft again.
    const fresh = await connect();
    await fresh.ready();
    const joined = fresh.messages.find((packet) => packet.type === "replayReady");
    if (joined?.type !== "replayReady") throw new Error("Missing replay boundary");
    const next = await read();
    const edit = await createDraftRevisionUpdate(
      next.fresh.state,
      { ...next.fresh.content, body: "Original peer, continued" },
      { deadline: Date.now() + 5000 },
    );
    publish(fresh, { ...next, durable: { ...next.durable, cursor: joined.payload.cursor } }, edit);
    await fresh.wait(
      (packet) =>
        packet.type === "syncPush" && !packet.payload.snapshot && packet.payload.updates.some((u) => u.payload === toBase64(edit)),
    );
    expect(fresh.messages.filter((packet) => packet.type === "error")).toEqual([]);
  });

  test("Rest keeps refused input on the open draft for every intent and refuses incomplete history", async () => {
    const quarantined = await replyDraft();
    await read(); // Seeds the shared document.
    await sql`UPDATE mail.drafts SET doc_history_complete = false WHERE id = ${quarantined.id}::uuid`;
    // read() requires complete history; the device still holds the generation it opened.
    const [{ generation } = { generation: "" }] = await sql<{ generation: string }[]>`SELECT doc_generation::text AS generation
      FROM mail.drafts WHERE id = ${quarantined.id}::uuid`;
    const refused = await recoverDraftDocumentRest({
      context,
      mailboxId,
      draftId: quarantined.id,
      generation,
      clientId: crypto.randomUUID(),
      state: (await sql<{ doc_state: Uint8Array }[]>`SELECT doc_state FROM mail.drafts WHERE id = ${quarantined.id}::uuid`)[0]!.doc_state,
    });
    expect(refused.ok).toBe(false);
    expect(await copiesOf(quarantined.id)).toHaveLength(0);

    // A new message keeps its refused input as its own copy too, not as a second full draft, and so does a second refusal.
    const compose = await draft();
    const drafts = async () => (await sql`SELECT 1 FROM mail.drafts WHERE mailbox_id = ${mailboxId}::uuid`).length;
    const before = await drafts();
    for (const body of ["Device compose", "Device compose again"]) {
      const kept = value(await keepDeviceInput(compose, body));
      expect(kept.status).toBe("kept");
      if (kept.status === "unchanged") throw new Error("Expected a recovery copy");
      expect(kept.draft.id).toBe(value(await getDraft(context, mailboxId, compose.id)).id);
    }
    expect(await copiesOf(compose.id)).toHaveLength(2);
    expect(await drafts()).toBe(before);
  });

  test("Rest stops at the listed recovery copies, and unchanged rests never count toward them", async () => {
    const target = await replyDraft();
    const base = await read();
    if (context.actor.kind !== "user") throw new Error("User fixture required");
    await sql`INSERT INTO mail.draft_document_rests (source_draft_id, generation, actor_kind, actor_id, client_id, source_state)
      SELECT ${target.id}::uuid, ${base.generation}::bigint, 'user', ${context.actor.user.id}::uuid, gen_random_uuid(), decode('00', 'hex')
      FROM generate_series(1, ${MAX_DRAFT_RECOVERY_COPIES})`;
    expect(value(await keepDeviceInput(target, "Below the limit")).status).toBe("kept");
    await sql`INSERT INTO mail.draft_recovery_copies (draft_id, base_revision, content, content_hash, creator_kind)
      SELECT ${target.id}::uuid, 1, '{}'::jsonb, lpad(to_hex(n), 64, '0'), 'system'
      FROM generate_series(1, ${MAX_DRAFT_RECOVERY_COPIES - 1}) AS n`;
    expect(await copiesOf(target.id)).toHaveLength(MAX_DRAFT_RECOVERY_COPIES);
    const full = await keepDeviceInput(target, "Beyond the limit");
    expect(full.ok).toBe(false);
    expect(await copiesOf(target.id)).toHaveLength(MAX_DRAFT_RECOVERY_COPIES);
  });

  test("input refused after another person scheduled the send becomes a separate new message", async () => {
    const target = await replyDraft();
    const base = await read();
    const typed = await createDraftRevisionUpdate(
      base.fresh.state,
      { ...base.fresh.content, body: "Device after send" },
      { deadline: Date.now() + 5000 },
    );
    const checked = value(await reviewDraftComposeSafety({ context, mailboxId, draftId: target.id, expectedRevision: base.revision }));
    const command = value(
      await createActorCommand({
        context: otherContext,
        mailboxId,
        enqueue: false,
        input: {
          kind: "send",
          draftId: target.id,
          senderIdentityId: identity.id,
          expectedDraftRevision: checked.revision,
          expectedContentHash: checked.contentHash,
          undoSeconds: 60,
          idempotencyKey: crypto.randomUUID(),
          safetyApproval: { revision: checked.revision, fingerprint: checked.fingerprint, warningIds: checked.warnings.map((w) => w.id) },
        },
      }),
    );
    try {
      const [scheduled] = await sql<{ state: string }[]>`SELECT state FROM mail.drafts WHERE id = ${target.id}::uuid`;
      expect(scheduled?.state).toBe("scheduled");
      const request = {
        context,
        mailboxId,
        draftId: target.id,
        generation: base.generation,
        clientId: crypto.randomUUID(),
        state: Y.mergeUpdates([base.fresh.state, typed]),
      };
      const rest = value(await recoverDraftDocumentRest(request));
      // The scheduled reply still holds its slot and cannot restore a copy; the text becomes its own message.
      if (rest.status !== "recovered") throw new Error(`Expected a new draft, got ${rest.status}`);
      expect(rest.draft).toMatchObject({ intent: "new", conversationId: null, body: "Device after send", state: "draft" });
      expect(rest.draft.id).not.toBe(target.id);
      expect(await copiesOf(target.id)).toHaveLength(0);
      expect(value(await recoverDraftDocumentRest(request))).toEqual(rest);
    } finally {
      const [outbox] = await sql<{ id: string }[]>`SELECT id FROM mail.outbox_submissions WHERE command_id=${command.id}::uuid`;
      value(await cancelScheduledSend({ context: otherContext, mailboxId, scheduledSendId: outbox!.id, input: { disposition: "draft" } }));
    }
  });

  /** A discarded reply R1; `rest` offers a device's unsent body against R1's last generation. */
  const discardedReply = async () => {
    const r1 = await replyDraft();
    const base = await read();
    value(await discardDraft({ context, mailboxId, draftId: r1.id, expectedRevision: base.revision }));
    const rest = async (body: string) => {
      const typed = await createDraftRevisionUpdate(base.fresh.state, { ...base.fresh.content, body }, { deadline: Date.now() + 5000 });
      return recoverDraftDocumentRest({
        context,
        mailboxId,
        draftId: r1.id,
        generation: base.generation,
        clientId: crypto.randomUUID(),
        state: Y.mergeUpdates([base.fresh.state, typed]),
      });
    };
    return { r1, rest };
  };

  test("input for a discarded reply becomes a new message while another person's scheduled reply holds the slot", async () => {
    const { r1, rest } = await discardedReply();
    const r2 = await replyDraft({ conversationId: r1.conversationId, messageId: r1.messageId });
    const r2base = await read();
    const checked = value(await reviewDraftComposeSafety({ context, mailboxId, draftId: r2.id, expectedRevision: r2base.revision }));
    const command = value(
      await createActorCommand({
        context: otherContext,
        mailboxId,
        enqueue: false,
        input: {
          kind: "send",
          draftId: r2.id,
          senderIdentityId: identity.id,
          expectedDraftRevision: checked.revision,
          expectedContentHash: checked.contentHash,
          undoSeconds: 60,
          idempotencyKey: crypto.randomUUID(),
          safetyApproval: { revision: checked.revision, fingerprint: checked.fingerprint, warningIds: checked.warnings.map((w) => w.id) },
        },
      }),
    );
    try {
      const outcome = value(await rest("Device input for R1"));
      // R2 holds the slot but cannot restore a copy; a mailbox-wide writer gets its own message instead.
      if (outcome.status !== "recovered") throw new Error(`Expected a new draft, got ${outcome.status}`);
      expect(outcome.draft).toMatchObject({ intent: "new", conversationId: null, body: "Device input for R1", state: "draft" });
      expect(await copiesOf(r2.id)).toHaveLength(0);
    } finally {
      const [outbox] = await sql<{ id: string }[]>`SELECT id FROM mail.outbox_submissions WHERE command_id=${command.id}::uuid`;
      value(await cancelScheduledSend({ context: otherContext, mailboxId, scheduledSendId: outbox!.id, input: { disposition: "draft" } }));
    }
  });

  test("input for a discarded reply becomes a copy of the open reply holding the slot, up to the listed copies", async () => {
    const { r1, rest } = await discardedReply();
    const r2 = await replyDraft({ conversationId: r1.conversationId, messageId: r1.messageId });
    await read(); // Seeds R2's shared document.
    await sql`INSERT INTO mail.draft_recovery_copies (draft_id, base_revision, content, content_hash, creator_kind)
      SELECT ${r2.id}::uuid, 1, '{}'::jsonb, lpad(to_hex(n), 64, '0'), 'system'
      FROM generate_series(1, ${MAX_DRAFT_RECOVERY_COPIES - 1}) AS n`;
    const kept = value(await rest("Device input for the open R2"));
    if (kept.status !== "kept") throw new Error(`Expected a recovery copy on R2, got ${kept.status}`);
    expect(kept.draft.id).toBe(value(await getDraft(context, mailboxId, r2.id)).id);
    expect(kept.draft.state).toBe("draft");
    expect(await copiesOf(r2.id)).toHaveLength(MAX_DRAFT_RECOVERY_COPIES);
    // The listed copies are full: further input must not become a copy the list cannot show.
    expect((await rest("Further device input for R2")).ok).toBe(false);
    expect(await copiesOf(r2.id)).toHaveLength(MAX_DRAFT_RECOVERY_COPIES);
  });

  test.each([
    ["retention gap", new RetentionGapError("s6t.fixture.1", "s6t.fixture.3"), "DRAFT_DOCUMENT_HISTORY_UNAVAILABLE", 409],
    ["foreign cursor", new CursorMismatchError("fixture"), "DRAFT_DOCUMENT_HISTORY_UNAVAILABLE", 409],
    [
      "invalid event",
      new MalformedSharedTextEventError("fixture", "s6t.fixture.2", "Invalid fixture event"),
      "DRAFT_DOCUMENT_INVALID_HISTORY",
      409,
    ],
    ["content contention", new ConflictError("Fixture concurrency"), "CONFLICT", 409],
    [
      "typed rejection",
      { code: "FIXTURE_DRAFT_REJECTION", status: 403, message: "Known fixture rejection" },
      "FIXTURE_DRAFT_REJECTION",
      403,
    ],
    ["transport failure", new Error("Fixture broker disconnected"), "DRAFT_DOCUMENT_READ_UNAVAILABLE", 503],
  ] as const)("document read classifies %s and leaves the draft unchanged", async (_reason, failure, code, status) => {
    const target = await draft();
    const base = await read();
    const topic = mailDraftDocumentLog.topic();
    const unavailable = spyOn(mailDraftDocumentLog, "topic").mockImplementation(
      () =>
        new Proxy(topic, {
          get(handle, property) {
            if (property === "latestCursor")
              return async () => {
                throw failure;
              };
            const member: unknown = Reflect.get(handle, property, handle);
            return typeof member === "function" ? member.bind(handle) : member;
          },
        }),
    );
    try {
      const result = await readDraftDocument({ context, mailboxId, draftId: target.id });
      expect(result).toMatchObject({ ok: false, error: { code, status } });
      if (result.ok) throw new Error("Read unexpectedly succeeded");
      if (code === "FIXTURE_DRAFT_REJECTION") {
        expect(result.error === failure).toBe(true);
      }
      if (code.startsWith("DRAFT_DOCUMENT_") || code === "CONFLICT") {
        expect(result.error.message).toContain("device");
        expect(localizeMailError(result.error, "de").message).toContain("Sichere den Text");
        expect(localizeMailError(result.error, "de").message).not.toContain("Stand hat sich geändert");
        const [mailbox] = await sql`SELECT short_id FROM mail.mailboxes WHERE id=${mailboxId}::uuid`;
        const response = await app.request(`/mailboxes/${mailbox!.short_id}/drafts/${target.short_id}/document`, {
          headers: { "x-cloud-locale": "de" },
        });
        expect(response.status).toBe(status);
        expect(await response.json()).toMatchObject({ code, message: localizeMailError(result.error, "de").message });
      }
    } finally {
      unavailable.mockRestore();
    }
    expect(await read()).toEqual(base);
    expect((await mailDraftDocumentLog.lifecycle!.get(target.id))?.value.state ?? "open").toBe("open");
    expect(await sql`SELECT 1 FROM mail.commands WHERE target->>'draftId'=${target.id}`).toHaveLength(0);
  });

  test("document read rolls back its first SQL seed after a history failure", async () => {
    const target = await draft();
    const before = await sql`SELECT * FROM mail.drafts WHERE id=${target.id}::uuid`;
    const topic = mailDraftDocumentLog.topic();
    let reads = 0;
    const unavailable = spyOn(mailDraftDocumentLog, "topic").mockImplementation(
      () =>
        new Proxy(topic, {
          get(handle, property) {
            if (property === "latestCursor")
              return async () => {
                if (++reads === 2) throw new RetentionGapError("s6t.fixture.1", "s6t.fixture.3");
                return handle.latestCursor({ tenantId: target.id });
              };
            const member: unknown = Reflect.get(handle, property, handle);
            return typeof member === "function" ? member.bind(handle) : member;
          },
        }),
    );
    try {
      expect(await readDraftDocument({ context, mailboxId, draftId: target.id })).toMatchObject({
        ok: false,
        error: { code: "DRAFT_DOCUMENT_HISTORY_UNAVAILABLE", status: 409 },
      });
    } finally {
      unavailable.mockRestore();
    }
    expect(reads).toBe(2);
    expect(await sql`SELECT * FROM mail.drafts WHERE id=${target.id}::uuid`).toEqual(before);
    expect(await sql`SELECT 1 FROM mail.draft_document_revisions WHERE draft_id=${target.id}::uuid`).toHaveLength(0);
    expect((await read()).historyComplete).toBe(true);
  });

  test("document read rejects unresolved Yjs dependencies with recovery guidance", async () => {
    const target = await draft();
    const base = await read();
    const peer = new Y.Doc();
    try {
      peer.getText("codemirror").insert(0, "missing");
      const vector = Y.encodeStateVector(peer);
      peer.getText("codemirror").insert(7, " dependent");
      const update = Y.encodeStateAsUpdate(peer, vector);
      await mailDraftDocumentLog.topic().publish({
        tenantId: target.id,
        data: {
          kind: "sync",
          payload: toBase64(update),
          restoreRevision: base.generation,
          originNodeId: "fixture",
          originPeerId: null,
        },
      });
      expect(await readDraftDocument({ context, mailboxId, draftId: target.id })).toMatchObject({
        ok: false,
        error: { code: "DRAFT_DOCUMENT_INVALID_HISTORY", status: 409 },
      });
      const [stored] = await sql`SELECT revision, doc_history_complete FROM mail.drafts WHERE id=${target.id}::uuid`;
      expect(Number(stored?.revision)).toBe(base.revision);
      expect(stored?.doc_history_complete).toBe(true);
    } finally {
      peer.destroy();
    }
  });

  test("undo continues the same generation and admits an edit while the thaw marker is retained", async () => {
    const created = await draft();
    const base = await read();
    const schedule = async () => {
      const current = await read();
      const checked = value(
        await reviewDraftComposeSafety({ context, mailboxId, draftId: created.id, expectedRevision: current.revision }),
      );
      return value(
        await createActorCommand({
          context,
          mailboxId,
          enqueue: false,
          input: {
            kind: "send",
            draftId: created.id,
            senderIdentityId: identity.id,
            expectedDraftRevision: checked.revision,
            expectedContentHash: checked.contentHash,
            undoSeconds: 60,
            idempotencyKey: crypto.randomUUID(),
            safetyApproval: { revision: checked.revision, fingerprint: checked.fingerprint, warningIds: checked.warnings.map((w) => w.id) },
          },
        }),
      );
    };
    const command = await schedule();
    const [outbox] = await sql<{ id: string }[]>`SELECT id FROM mail.outbox_submissions WHERE command_id=${command.id}::uuid`;
    if (!outbox) throw new Error("Missing send submission");
    value(await cancelScheduledSend({ context, mailboxId, scheduledSendId: outbox.id, input: { disposition: "draft" } }));
    const restored = await read();
    expect(restored.generation).toBe(base.generation);
    const topic = mailDraftDocumentLog.topic();
    const head = await topic.latestCursor({ tenantId: created.id });
    expect(head).not.toBeNull();
    const client = await connect();
    await client.ready();
    const update = await createDraftRevisionUpdate(
      restored.fresh.state,
      { ...restored.fresh.content, body: "Editing after undo" },
      {
        deadline: Date.now() + 10000,
      },
    );
    publish(client, restored, update);
    await client.wait((packet) => packet.type === "syncPush" && packet.payload.updates.some((u) => u.payload === toBase64(update)));
    expect(client.messages.filter((packet) => packet.type === "error")).toEqual([]);
    await flushDraftDocumentSnapshot(created.id);
    const next = await schedule();
    const [receipt] = await sql<{ state: Uint8Array; sent_state: Uint8Array }[]>`
      SELECT receipt.state, sent.state AS sent_state FROM mail.draft_document_freezes receipt
      JOIN mail.draft_document_sends sent ON sent.draft_id = receipt.draft_id AND sent.generation = receipt.generation
      WHERE sent.command_id = ${next.id}::uuid`;
    expect(receipt).toBeDefined();
    expect(receipt?.state).toEqual(receipt?.sent_state);
    if (!receipt) throw new Error("Missing second send receipt");
    expect(decode(receipt.state).body).toBe("Editing after undo");
  });

  test("a stalled device and a peer can apply small external edits to the same draft without SQL", async () => {
    const meter = await rebindWithoutLiveOutbox(() => meterSql());
    const busy = new Y.Doc(),
      peer = new Y.Doc();
    try {
      const target = await draft();
      const base = await read();
      Y.applyUpdate(busy, base.fresh.state);
      Y.applyUpdate(peer, base.fresh.state);
      const first = await connect();
      await first.ready();
      const second = await connect();
      await second.ready();
      const vector = Y.encodeStateVector(busy);
      // A scheduler pause after the initial clock read must not consume diff work.
      // Mock only synchronous device work; server deadlines keep their real clock.
      const readClock = Date.now.bind(Date);
      const start = readClock();
      const clock = spyOn(Date, "now")
        .mockReturnValueOnce(start)
        .mockReturnValue(start + 1000);
      try {
        expect(() => spliceDraftText(busy.getText(DRAFT_BODY), "Dear original")).not.toThrow();
      } finally {
        clock.mockRestore();
      }
      spliceDraftText(peer.getText(DRAFT_BODY), "Original\nRegards, Peer");
      const busyUpdate = Y.encodeStateAsUpdate(busy, vector);
      const peerUpdate = Y.encodeStateAsUpdate(peer, vector);
      const delivered = (update: Uint8Array) => (packet: MailDraftDocumentMessage) =>
        packet.type === "syncPush" && !packet.payload.snapshot && packet.payload.updates.some((u) => u.payload === toBase64(update));
      const statements = await meter.during(async () => {
        publish(first, base, busyUpdate);
        publish(second, base, peerUpdate);
        await Promise.all([
          first.wait(delivered(busyUpdate)),
          second.wait(delivered(busyUpdate)),
          first.wait(delivered(peerUpdate)),
          second.wait(delivered(peerUpdate)),
        ]);
      });
      expect(statements).toEqual([]);
      Y.applyUpdate(busy, peerUpdate);
      Y.applyUpdate(peer, busyUpdate);
      expect(readModel(busy).body).toBe("Dear original\nRegards, Peer");
      expect(readModel(peer)).toEqual(readModel(busy));
      expect([...first.messages, ...second.messages].filter((packet) => packet.type === "error")).toEqual([]);
      await flushDraftDocumentSnapshot(target.id);
      expect(value(await getDraft(context, mailboxId, target.id)).body).toBe(readModel(busy).body);
    } finally {
      for (const socket of sockets) socket.close();
      await stopMailDraftConnections();
      busy.destroy();
      peer.destroy();
      await rebindWithoutLiveOutbox(() => meter.close());
    }
  });

  test("SQL budget: real room edits, delivery to another socket and cursor updates each cost zero", async () => {
    const meter = await rebindWithoutLiveOutbox(() => meterSql());
    const doc = new Y.Doc();
    const awareness = new Awareness(doc);
    try {
      // Fixtures and join are deliberately outside the hot-path windows.
      const created = await draft();
      const base = await read();
      Y.applyUpdate(doc, base.fresh.state);
      const publisher = await connect();
      await publisher.ready();
      const receiver = await connect();
      await receiver.ready();
      const update = await createDraftRevisionUpdate(
        base.fresh.state,
        { ...base.fresh.content, body: "Metered edit" },
        { deadline: Date.now() + 10000 },
      );
      const delivered = (packet: MailDraftDocumentMessage) =>
        packet.type === "syncPush" && !packet.payload.snapshot && packet.payload.updates.some((u) => u.payload === toBase64(update));
      const statements = await meter.during(async () => {
        publish(publisher, base, update);
        await Promise.all([publisher.wait(delivered), receiver.wait(delivered)]);
      });
      expect({ perEdit: statements.length, perDelivery: statements.length, statements }).toEqual({
        perEdit: 0,
        perDelivery: 0,
        statements: [],
      });
      Y.applyUpdate(doc, update);
      const position = Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(doc.getText("codemirror"), 1));
      awareness.setLocalState({ cursor: { anchor: position, head: position } });
      const cursorStatements = await meter.during(async () => {
        publisher.send({
          type: "awarenessPublish",
          payload: {
            docId: created.short_id,
            generation: base.generation,
            payload: toBase64(encodeAwarenessUpdate(awareness, [doc.clientID])),
          },
        });
        await receiver.wait((packet) => packet.type === "awarenessPush" && packet.payload.updates.some((u) => u.payload !== "AA=="));
      });
      expect({ perAwareness: cursorStatements.length, statements: cursorStatements }).toEqual({ perAwareness: 0, statements: [] });
    } finally {
      for (const socket of sockets) socket.close();
      await stopMailDraftConnections();
      awareness.destroy();
      doc.destroy();
      await rebindWithoutLiveOutbox(() => meter.close());
    }
  });

  test("JetStream echo precedes lazy SQL and a snapshot projects body, headers, adoption and provider export", async () => {
    await draft();
    const base = await read();
    const client = await connect();
    await client.ready();
    const update = await createDraftRevisionUpdate(
      base.fresh.state,
      { ...base.fresh.content, body: "Human text", subject: "Lazy subject" },
      { deadline: Date.now() + 10000 },
    );
    publish(client, base, update);
    await client.wait(
      (packet) =>
        packet.type === "syncPush" && !packet.payload.snapshot && packet.payload.updates.some((u) => u.payload === toBase64(update)),
    );
    const [before] = await sql<
      { body_markdown: string; subject: string }[]
    >`SELECT body_markdown, subject FROM mail.drafts WHERE id = ${currentDraft.id}::uuid`;
    expect(before).toEqual({ body_markdown: "Original", subject: "Subject" });
    await flushDraftDocumentSnapshot(currentDraft.id);
    const [after] = await sql<
      { body_markdown: string; subject: string; adopted_at: Date | null }[]
    >`SELECT body_markdown, subject, adopted_at FROM mail.drafts WHERE id = ${currentDraft.id}::uuid`;
    expect(after?.body_markdown).toBe("Human text");
    expect(after?.subject).toBe("Lazy subject");
    expect(after?.adopted_at).not.toBeNull();
    const projections = await sql`SELECT id FROM mail.draft_provider_snapshots WHERE draft_id = ${currentDraft.id}::uuid`;
    expect(projections.length).toBeGreaterThan(0);
  });

  test("identity events skip another account and close this account's revoked session", async () => {
    if (otherContext.actor.kind !== "user" || context.actor.kind !== "user") throw new Error("User fixture required");
    const coreLive = defineLive({ appId: "core", event: z.object({ type: z.literal("identity.access.changed"), userId: z.string() }) });
    const stopCore = await startLiveOutbox("core");
    const previous = activeSession;
    let stopObserved = () => {};
    try {
      const deadline = Date.now() + 5000;
      while ((await sql`SELECT 1 FROM events.outbox WHERE app_id = 'core' AND kind = 'live' AND next_attempt_at <= now() LIMIT 1`).length) {
        if (Date.now() > deadline) throw new Error("Core fixture outbox did not drain");
        await Bun.sleep(10);
      }
      await draft();
      const client = await connect();
      await client.ready();
      const before = authenticationReads;
      const observed = Promise.withResolvers<void>();
      stopObserved = subscribeIdentityAccessChanged(() => observed.resolve(), { userId: otherContext.actor.user.id });
      await sql.begin((tx) =>
        coreLive.publish(tx, {
          key: "identity.scope-fixture",
          data: { type: "identity.access.changed", userId: otherContext.actor.kind === "user" ? otherContext.actor.user.id : "" },
        }),
      );
      coreLive.wake();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          observed.promise,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error("Core identity event was not delivered")), 5000);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
      expect(authenticationReads).toBe(before);
      activeSession = null;
      await sql.begin((tx) =>
        coreLive.publish(tx, {
          key: "identity.scope-fixture",
          data: { type: "identity.access.changed", userId: context.actor.kind === "user" ? context.actor.user.id : "" },
        }),
      );
      coreLive.wake();
      const message = await client.wait((packet) => packet.type === "error");
      expect(message.type === "error" && message.payload.code).toBe("SESSION_EXPIRED");
    } finally {
      activeSession = previous;
      stopObserved();
      await stopCore?.();
    }
  });

  test("event-only grant revocation closes an existing socket", async () => {
    await draft();
    const client = await connect();
    await client.ready();
    await sql`DELETE FROM mail.mailbox_access WHERE mailbox_id = ${mailboxId}::uuid AND access_id IN
      (SELECT id FROM auth.access WHERE user_id = ${context.accessSubject.type === "user" ? context.accessSubject.userId : ""}::uuid)`;
    mailLive.wake();
    const message = await client.wait((packet) => packet.type === "error");
    expect(message.type === "error" && message.payload.code).toBe("ACCESS_DENIED");
    // Restore fixture ownership for later tests, using the other manager.
    await sql`INSERT INTO mail.mailbox_access(mailbox_id, access_id)
      SELECT ${mailboxId}::uuid, id FROM auth.access WHERE user_id = ${context.accessSubject.type === "user" ? context.accessSubject.userId : ""}::uuid AND permission = 'admin'
      ON CONFLICT DO NOTHING`;
    mailLive.wake();
  });

  for (const change of ["assignment removed", "draft moved"])
    test(`assigned-only editor joins its conversation and closes when ${change}`, async () => {
      await draft();
      if (!activeSession || otherContext.actor.kind !== "user") throw new Error("Second session fixture missing");
      const previous = activeSession;
      const other = otherContext.actor.user;
      const [grant] = await sql<{ access_id: string }[]>`DELETE FROM mail.mailbox_access
        WHERE mailbox_id = ${mailboxId}::uuid AND access_id IN (SELECT id FROM auth.access WHERE user_id = ${other.id}::uuid)
        RETURNING access_id`;
      if (!grant) throw new Error("Missing fixture grant");
      const conversation = crypto.randomUUID(),
        targetConversation = crypto.randomUUID(),
        source = crypto.randomUUID();
      try {
        await sql`INSERT INTO mail.mailbox_assigned_access(mailbox_id, access_id) VALUES (${mailboxId}::uuid, ${grant.access_id}::uuid)`;
        await sql`INSERT INTO mail.conversations(id, short_id, mailbox_id, latest_message_at)
          VALUES (${conversation}::uuid, ${newShortId()}, ${mailboxId}::uuid, '2026-11-12T12:00:00Z')`;
        await sql`INSERT INTO mail.conversations(id, short_id, mailbox_id, latest_message_at)
          VALUES (${targetConversation}::uuid, ${newShortId()}, ${mailboxId}::uuid, '2026-11-12T12:00:00Z')`;
        await sql`INSERT INTO mail.message_contents(id, short_id, mailbox_id, subject, internal_date, content_hash)
          VALUES (${source}::uuid, ${newShortId()}, ${mailboxId}::uuid, 'Assigned draft', '2026-11-12T12:00:00Z', ${(change === "draft moved" ? "b" : "a").repeat(64)})`;
        await sql`INSERT INTO mail.conversation_messages(conversation_id, message_id, position) VALUES (${conversation}::uuid, ${source}::uuid, 0)`;
        await sql`UPDATE mail.drafts SET intent = 'reply', conversation_id = ${conversation}::uuid,
          source_message_id = ${source}::uuid WHERE id = ${currentDraft.id}::uuid`;
        requestContext = otherContext;
        activeSession = { ...previous, user: other, data: { ...previous.data, userId: other.id } };
        const denied = await connect(`session_token=${token}`, other.id);
        denied.send({ type: "replayRequest", payload: { docId: currentDraft.short_id, generation: null, fromCursor: null } });
        expect(await denied.wait((packet) => packet.type === "error")).toMatchObject({
          type: "error",
          payload: { code: "ACCESS_DENIED" },
        });
        await sql`INSERT INTO mail.conversation_assignees(conversation_id, user_id) VALUES (${conversation}::uuid, ${other.id}::uuid)`;
        // Join after fixture access events are published, so they cannot trigger the move hook.
        mailLive.wake();
        const deadline = Date.now() + 5000;
        while (
          (
            await sql`SELECT 1 FROM events.outbox WHERE app_id = 'mail' AND kind = 'live'
            AND ordering_key = ${mailboxId} AND payload->>'a' = 'true' LIMIT 1`
          ).length
        ) {
          if (Date.now() > deadline) throw new Error("Mail fixture access outbox did not drain");
          await Bun.sleep(10);
        }
        const allowed = await connect(`session_token=${token}`, other.id);
        await allowed.ready();
        const readBeforeMove = draftDocumentService.readDraftDocument;
        // Move between the room's initial access check and its transaction-bound read.
        const moveDuringRead =
          change === "draft moved"
            ? spyOn(draftDocumentService, "readDraftDocument").mockImplementationOnce(async (params) => {
                await sql`UPDATE mail.drafts SET conversation_id = ${targetConversation}::uuid WHERE id = ${currentDraft.id}::uuid`;
                return readBeforeMove(params);
              })
            : null;
        try {
          if (change === "assignment removed")
            await sql`DELETE FROM mail.conversation_assignees WHERE conversation_id = ${conversation}::uuid`;
          // A data-only invalidation cannot start the access check that runs the move hook.
          else await sql.begin((db) => mailLive.publish(db, { key: mailboxId, access: true }));
          mailLive.wake();
          expect(await allowed.wait((packet) => packet.type === "error")).toMatchObject({
            type: "error",
            payload: { code: "ACCESS_DENIED" },
          });
          if (moveDuringRead) expect(moveDuringRead).toHaveBeenCalledTimes(1);
        } finally {
          moveDuringRead?.mockRestore();
        }
      } finally {
        activeSession = previous;
        requestContext = context;
        await stopMailDraftConnections();
        await sql`DELETE FROM mail.mailbox_assigned_access WHERE mailbox_id = ${mailboxId}::uuid AND access_id = ${grant.access_id}::uuid`;
        await sql`INSERT INTO mail.mailbox_access(mailbox_id, access_id) VALUES (${mailboxId}::uuid, ${grant.access_id}::uuid)`;
      }
    });
  const persistedBody = async (client: Awaited<ReturnType<typeof connect>>, body: string) => {
    await client.wait((packet) => packet.type === "syncPush" && !packet.payload.snapshot);
    await flushDraftDocumentSnapshot(currentDraft.id);
    expect((await read()).durable.content.body).toBe(body);
  };

  test("bounded reconnect storm preserves every admitted edit and replayed input is idempotent", async () => {
    await draft();
    const initial = await read();
    const local = new Y.Doc();
    local.clientID = 101;
    Y.applyUpdate(local, initial.durable.state);
    try {
      let expected = "Original";
      for (let index = 0; index < 8; index++) {
        const client = await connect();
        await client.ready();
        const base = await read();
        Y.applyUpdate(local, base.durable.state);
        const text = ` [${index}]`;
        local.getText("codemirror").insert(local.getText("codemirror").length, text);
        expected += text;
        const update = Y.encodeStateAsUpdate(local);
        publish(client, base, update);
        await persistedBody(client, expected);
        // A lost response may make a tab resend the same admitted identities on reconnect.
        client.socket.close();
        await stopMailDraftConnections();
        const retried = value(
          await acceptDraftDocumentUpdate({
            context,
            mailboxId,
            draftId: currentDraft.id,
            generation: base.generation,
            baseCursor: base.durable.cursor,
            update,
          }),
        );
        expect(retried.status).toBe("accepted");
      }
      const final = await read();
      expect(final.durable.content.body).toBe(expected);
      expect(Buffer.from(final.fresh.state)).toEqual(Buffer.from(final.durable.state));
    } finally {
      local.destroy();
    }
  }, 30_000);

  test("full stream rejection exposes a stable retry error while the exact local input remains recoverable", async () => {
    await draft();
    const base = await read();
    const client = await connect();
    await client.ready();
    const local = new Y.Doc();
    local.clientID = 103;
    Y.applyUpdate(local, base.durable.state);
    local.getText("codemirror").insert(0, "Unsent ");
    const update = Y.encodeStateAsUpdate(local);
    // Sync creates a new handle per topic() call, including inside withStore().
    // Reject the real admission's publication, not an unused sibling handle.
    const rejected = new StoreFullError("Fixture: reject full stream");
    const sync = getProcessSync();
    const topic = sync.topic.bind(sync);
    let rejectedPublications = 0;
    const publications: { mockRestore(): void }[] = [];
    const handles = spyOn(sync, "topic").mockImplementation(<T>(config: TopicConfig) => {
      const handle = topic<T>(config);
      if (config.id === mailDraftDocumentLog.id) {
        const publish = handle.publish.bind(handle);
        publications.push(
          spyOn(handle, "publish").mockImplementation((input) => {
            if (input.tenantId === currentDraft.id && rejectedPublications === 0) {
              rejectedPublications++;
              return Promise.reject(rejected);
            }
            return publish(input);
          }),
        );
      }
      return handle;
    });
    try {
      try {
        publish(client, base, update);
        const error = await client.wait((packet) => packet.type === "error");
        expect(rejectedPublications).toBe(1);
        expect(error).toMatchObject({ type: "error", payload: { code: "STORAGE_EXHAUSTED" } });
        expect(error.type === "error" && error.payload.message).toContain("retry");
        expect(decode(Y.encodeStateAsUpdate(local)).body).toBe("Unsent Original");
        const unchanged = await read();
        expect(unchanged.durable.content.body).toBe("Original");
        expect(unchanged.durable.cursor).toBe(base.durable.cursor);
        expect(unchanged.fresh.content.body).toBe("Original");
        expect(client.messages.some((packet) => packet.type === "syncPush" && !packet.payload.snapshot)).toBe(false);
      } finally {
        handles.mockRestore();
        for (const publication of publications) publication.mockRestore();
      }
      const retry = await connect();
      await retry.ready();
      publish(retry, base, update);
      await persistedBody(retry, "Unsent Original");
      expect((await read()).durable.content.body).toBe("Unsent Original");
    } finally {
      local.destroy();
    }
  }, 15_000);

  test("socket server restart resynchronizes committed state and admits offline edits without loss", async () => {
    await draft();
    const base = await read();
    const client = await connect();
    await client.ready();
    const local = new Y.Doc();
    local.clientID = 102;
    Y.applyUpdate(local, base.durable.state);
    try {
      local.getText("codemirror").insert(8, " before");
      publish(client, base, Y.encodeStateAsUpdate(local));
      await persistedBody(client, "Original before");
      await stopMailDraftConnections();
      await server.stop(true);
      // Document service handles are transaction-scoped; shutdown leaves no cached document to reuse.
      local.getText("codemirror").insert(local.getText("codemirror").length, " offline");
      startServer();
      const restarted = await connect();
      await restarted.ready();
      const restored = await read();
      expect(restored.durable.content.body).toBe("Original before");
      Y.applyUpdate(local, restored.durable.state);
      publish(restarted, restored, Y.encodeStateAsUpdate(local));
      await persistedBody(restarted, "Original before offline");
      expect((await read()).fresh.content.body).toBe("Original before offline");
    } finally {
      local.destroy();
    }
  }, 15_000);

  test("reconnect after switching A to B refuses A's expected account before opening the document", async () => {
    await draft();
    const first = await connect();
    await first.ready();
    first.socket.close();
    await stopMailDraftConnections();
    const previous = activeSession;
    if (!previous || otherContext.actor.kind !== "user") throw new Error("Second session fixture missing");
    const other = otherContext.actor.user;
    requestContext = otherContext;
    activeSession = { ...previous, user: other, data: { ...previous.data, userId: other.id } };
    const reads = spyOn(draftDocumentService, "readDraftDocument");
    const writes = spyOn(draftDocumentService, "acceptDraftDocumentUpdate");
    try {
      // Same fixed URL that the provider retained from SSR A.
      await expect(connect()).rejects.toThrow("Socket did not upgrade");
      expect(reads).not.toHaveBeenCalled();
      expect(writes).not.toHaveBeenCalled();
      const url = `http://127.0.0.1:${server.port}/mailboxes/Mail01/drafts/${currentDraft.short_id}/document/socket`;
      for (const query of ["", `?expectedUserId=${context.actor.kind === "user" ? context.actor.user.id : ""}`]) {
        const refused = await fetch(`${url}${query}`, { headers: { Cookie: `session_token=${token}` } });
        expect(refused.status).toBe(403);
        expect(await refused.json()).toMatchObject({ code: "DRAFT_ACCOUNT_MISMATCH" });
      }
      const second = await connect(`session_token=${token}`, other.id);
      await second.ready(); // proves this was an identity mismatch, not missing domain permission
    } finally {
      reads.mockRestore();
      writes.mockRestore();
      activeSession = previous;
      requestContext = context;
    }
  });

  test("awareness uses broker-unique IDs and authenticated identity, then removes it on close", async () => {
    const created = await draft();
    const publisher = await connect();
    await publisher.ready();
    const receiver = await connect();
    await receiver.ready();
    const sourceDoc = new Y.Doc();
    sourceDoc.clientID = 333;
    const targetDoc = new Y.Doc();
    targetDoc.clientID = 444;
    const source = new Awareness(sourceDoc),
      target = new Awareness(targetDoc);
    try {
      source.setLocalState({ user: { userId: "victim", name: "Administrator", color: "red" }, cursor: null });
      publisher.send({
        type: "awarenessPublish",
        payload: { docId: created.short_id, generation: "1", payload: toBase64(encodeAwarenessUpdate(source, [sourceDoc.clientID])) },
      });
      const packet = await receiver.wait(
        (message) => message.type === "awarenessPush" && message.payload.updates.some((update) => update.payload !== "AA=="),
      );
      if (packet.type !== "awarenessPush") throw new Error("Awareness packet missing");
      const frame = packet.payload.updates[0]!;
      applyAwarenessUpdate(target, fromBase64(frame.payload), "remote");
      const allocated = [...target.getStates().keys()].find((id) => id >= 2 ** 32);
      expect(allocated).toBeDefined();
      if (allocated === undefined || context.actor.kind !== "user") throw new Error("Trusted allocation missing");
      expect(target.getStates().get(allocated)).toMatchObject({
        writerId: 333,
        user: { userId: context.actor.user.id, name: "Socket Person" },
        cursor: null,
      });
      expect(target.getStates().has(333)).toBe(false);
      publisher.socket.close();
      const removal = await receiver.wait(
        (message) =>
          message.type === "awarenessPush" &&
          message.payload.updates.some(
            (update) => update.originPeerId === frame.originPeerId && update.payload !== frame.payload && update.payload !== "AA==",
          ),
      );
      if (removal.type !== "awarenessPush") throw new Error("Awareness removal missing");
      applyAwarenessUpdate(target, fromBase64(removal.payload.updates[0]!.payload), "remote");
      expect(target.getStates().has(allocated)).toBe(false);
    } finally {
      source.destroy();
      target.destroy();
      sourceDoc.destroy();
      targetDoc.destroy();
    }
  });

  test("a cursor flood waits as one message, keeps the socket open and lets the edit through", async () => {
    const created = await draft();
    const base = await read();
    const client = await connect();
    await client.ready();
    const sourceDoc = new Y.Doc();
    sourceDoc.clientID = 555;
    const source = new Awareness(sourceDoc);
    try {
      const cursorMessage = () => {
        // Each state change raises the awareness clock, like every pointer move of a selection drag.
        source.setLocalState({ cursor: null });
        return {
          type: "awarenessPublish",
          payload: { docId: created.short_id, generation: base.generation, payload: toBase64(encodeAwarenessUpdate(source, [555])) },
        };
      };
      // Far more than the 200 queued messages a socket accepts, sent at once with one edit in the middle.
      for (let index = 0; index < 300; index++) client.send(cursorMessage());
      const bytes = await createDraftRevisionUpdate(
        base.fresh.state,
        { ...created.content, body: "Typed during a drag" },
        { deadline: Date.now() + 5000 },
      );
      client.send({
        type: "syncPublish",
        payload: { docId: created.short_id, generation: base.generation, baseCursor: base.fresh.cursor, payload: toBase64(bytes) },
      });
      for (let index = 0; index < 300; index++) client.send(cursorMessage());
      const echo = await client.wait((packet) => packet.type === "syncPush" && !packet.payload.snapshot);
      expect(echo.type === "syncPush" && echo.payload.updates[0]?.payload).toBe(toBase64(bytes));
      await persistedBody(client, "Typed during a drag");
      expect(client.messages.some((packet) => packet.type === "error" && packet.payload.code === "BACKPRESSURE")).toBe(false);
      expect(client.socket.readyState).toBe(WebSocket.OPEN);
    } finally {
      source.destroy();
      sourceDoc.destroy();
    }
  });

  test("app-session cookie uses the same trusted session and replay contract", async () => {
    await draft();
    const previous = activeSession;
    if (!previous) throw new Error("Session fixture missing");
    activeSession = { ...previous, data: { ...previous.data, kind: "app", deviceId: "fixture-phone" } };
    try {
      const client = await connect(`pwa_session=${token}`);
      await client.ready();
      expect(client.messages.at(-1)?.type).toBe("replayReady");
    } finally {
      activeSession = previous;
    }
  });

  test("retention recovery rebuilds the stored base at head and preserves the original before resync", async () => {
    await draft();
    const base = await read();
    const lost = await createDraftRevisionUpdate(
      base.fresh.state,
      { ...base.fresh.content, subject: "Lost header" },
      { deadline: Date.now() + 5000 },
    );
    const retained = await createDraftRevisionUpdate(
      base.fresh.state,
      { ...base.fresh.content, body: "Retained after gap" },
      { deadline: Date.now() + 5000 },
    );
    const topic = mailDraftDocumentLog.topic();
    const append = (update: Uint8Array) =>
      topic.publish({
        tenantId: currentDraft.id,
        data: { kind: "sync", payload: toBase64(update), restoreRevision: base.generation, originNodeId: "fixture", originPeerId: null },
      });
    const missing = await append(lost);
    const head = (await append(retained)).cursor;
    await topic.prune({ through: missing.cursor });
    // The platform room's native prune suite verifies that an uncovered join
    // calls adapter.recover. Exercise Mail's actual store with the real gap.
    let cause: unknown;
    try {
      for await (const _event of topic.replay({ tenantId: currentDraft.id, after: base.durable.cursor!, until: head })) {
        // Retention must reject this uncovered prefix before any event is read.
      }
    } catch (error) {
      cause = error;
    }
    expect(cause).toBeInstanceOf(RetentionGapError);
    if (!(cause instanceof RetentionGapError)) throw new Error("Native replay did not report the uncovered gap", { cause });
    await draftDocumentSnapshotStore.recover(currentDraft.id, cause, {});
    const [row] = await sql<
      { doc_state: Uint8Array; doc_cursor: string; doc_history_complete: boolean; body_markdown: string; revision: number }[]
    >`SELECT doc_state, doc_cursor, doc_history_complete, body_markdown, revision::int AS revision
      FROM mail.drafts WHERE id = ${currentDraft.id}::uuid`;
    expect(row).toMatchObject({ doc_cursor: head, doc_history_complete: false, body_markdown: "Original", revision: base.revision + 1 });
    expect(decode(row!.doc_state)).toMatchObject({ body: "Retained after gap", subject: "Subject" });
    const [original] = await sql<{ state: Uint8Array }[]>`SELECT state FROM mail.draft_document_revisions
      WHERE draft_id = ${currentDraft.id}::uuid AND revision = ${base.revision}`;
    expect(Buffer.from(original!.state)).toEqual(Buffer.from(base.durable.state));
    // Lost bytes remain lost: joining cannot make this draft editable or sendable.
    expect(value(await readDraftDocument({ context, mailboxId, draftId: currentDraft.id })).historyComplete).toBe(false);
    const client = await connect();
    client.send({ type: "replayRequest", payload: { docId: currentDraft.short_id, generation: null, fromCursor: null } });
    const message = await client.wait((packet) => packet.type === "error");
    expect(message.type === "error" && message.payload.code).toBe("RESYNC_REQUIRED");
    expect(client.messages.some((packet) => packet.type === "replayReady")).toBe(false);
  });

  test("malformed history recovery preserves valid updates, unresolved dependencies and the original base", async () => {
    await draft();
    const base = await read();
    const valid = await createDraftRevisionUpdate(
      base.fresh.state,
      { ...base.fresh.content, body: "Recovered valid text" },
      { deadline: Date.now() + 5000 },
    );
    const missing = new Y.Doc();
    missing.clientID = 991;
    missing.getText("codemirror").insert(0, "missing-parent");
    const vector = Y.encodeStateVector(missing);
    missing.getText("codemirror").insert(missing.getText("codemirror").length, "pending-child");
    const pending = Y.encodeStateAsUpdate(missing, vector);
    const topic = mailDraftDocumentLog.topic();
    const append = (payload: string) =>
      topic.publish({
        tenantId: currentDraft.id,
        data: {
          kind: "sync",
          payload,
          restoreRevision: base.generation,
          originNodeId: "fixture",
          originPeerId: null,
        },
      });
    try {
      await append(toBase64(valid));
      const poison = await append("AAAA");
      await append(toBase64(pending));
      await draftDocumentSnapshotStore.recover(
        currentDraft.id,
        new MalformedSharedTextEventError(currentDraft.id, poison.cursor, "fixture"),
        {},
      );
      const [row] = await sql<{ doc_state: Uint8Array; doc_history_complete: boolean; body_markdown: string }[]>`
        SELECT doc_state, doc_history_complete, body_markdown FROM mail.drafts WHERE id = ${currentDraft.id}::uuid`;
      expect(row?.doc_history_complete).toBe(false);
      expect(row?.body_markdown).toBe("Original");
      const recovered = new Y.Doc();
      try {
        Y.applyUpdate(recovered, row!.doc_state);
        expect(recovered.getText("codemirror").toString()).toBe("Recovered valid text");
        expect(recovered.store.pendingStructs).not.toBeNull();
        Y.applyUpdate(recovered, Y.encodeStateAsUpdate(missing));
        expect(recovered.store.pendingStructs).toBeNull();
        expect(recovered.getText("codemirror").toString()).toContain("pending-child");
      } finally {
        recovered.destroy();
      }
      const originals = await sql<{ state: Uint8Array }[]>`SELECT state FROM mail.draft_document_revisions
        WHERE draft_id = ${currentDraft.id}::uuid AND revision = ${base.revision}`;
      expect(Buffer.from(originals[0]!.state)).toEqual(Buffer.from(base.durable.state));
    } finally {
      missing.destroy();
    }
  });
  test("freeze survives pruning and a second live editor receives no edit ack", async () => {
    await draft();
    const base = await read();
    const publisher = await connect();
    await publisher.ready();
    const other = await connect();
    await other.ready();
    const frozen = await mailDraftRoom.freeze(currentDraft.id);
    if (!frozen) throw new Error("Missing frozen draft");
    await mailDraftDocumentLog.topic().prune({ through: frozen.cursor });
    const update = await createDraftRevisionUpdate(
      base.fresh.state,
      { ...base.fresh.content, body: "Must not be acknowledged" },
      { deadline: Date.now() + 10000 },
    );
    publish(other, base, update);
    const refused = await other.wait((packet) => packet.type === "error");
    expect(refused.type).toBe("error");
    if (refused.type !== "error") throw new Error("Missing refusal");
    expect(["DOCUMENT_FROZEN", "RESYNC_REQUIRED"]).toContain(refused.payload.code);
    expect((await mailDraftDocumentLog.lifecycle!.get(currentDraft.id))?.value.state).toBe("frozen");
    for (const client of [publisher, other])
      expect(
        client.messages.some(
          (packet) => packet.type === "syncPush" && packet.payload.updates.some((entry) => entry.payload === toBase64(update)),
        ),
      ).toBe(false);
    const persisted = await draftDocumentSnapshotStore.load(currentDraft.id, {});
    expect(decode(persisted!.state!).body).toBe("Original");
    await mailDraftRoom.thaw(currentDraft.id, { freezeCursor: frozen.cursor });
  });
});
