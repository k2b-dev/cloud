import { afterEach, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import { redis, sql } from "@k2b/cloud";
import { env } from "@k2b/cloud/config";
import { inLockOrder } from "../../../../../../scripts/fixtures/lock-order";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { app } from "../config";
import { resolveConversation } from "../conversation-entry";
import { readConversation } from "../service/access";
import { ChangesPageSchema, MemberPageSchema, MessagePageSchema, MessageViewSchema } from "../service/contracts";
import { chatLiveUpdates } from "../service/live-updates";
import { appendMessage, type MessageRow, projectMessage } from "../service/message-store";
import { messages } from "../service/messages";
import { value } from "../service/transaction-failure";
import { messagePreview } from "../system-messages";
import { authorizedConversation, messageFixtures, type Person } from "./messages.test-fixture";

setDefaultTimeout(120_000);
const waitFor = async <T>(name: string, operation: Promise<T>): Promise<T> => {
  let timer: Timer | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${name} did not finish within 5 seconds`)), 5_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};
const suite = suiteFor("database", "nats", "valkey");
suite("chat messages", () => {
  const f = messageFixtures();
  // The limiter weighs in the previous window; sends that straddle a window edge would make the limit tests flaky.
  const freezeAtWindowStart = () => setSystemTime(new Date(Math.ceil(Date.now() / 60_000) * 60_000 + 1_000));
  afterEach(() => {
    setSystemTime();
  });
  const send = (person: Person, shortId: string, clientId: string, body = "**Hello** 😀") =>
    f.request(person.headers, `/${shortId}/messages`, "POST", { clientId, body });
  const page = async (person: Person, shortId: string, query = "") => {
    const response = await f.request(person.headers, `/${shortId}/messages${query}`);
    expect(response.status).toBe(200);
    return MessagePageSchema.parse(await response.json());
  };
  const changes = async (person: Person, shortId: string, afterRev: number) => {
    const response = await f.request(person.headers, `/${shortId}/changes?afterRev=${afterRev}`);
    expect(response.status).toBe(200);
    return ChangesPageSchema.parse(await response.json());
  };
  const fill = async (person: Person, shortId: string, count: number) => {
    await sql.begin(async (db) => {
      await db`SELECT id FROM chat.conversations WHERE short_id = ${shortId} FOR UPDATE`;
      const allowed = await authorizedConversation({ ...person.context, conversationId: shortId, required: "write" }, db);
      if (!allowed.ok) throw new Error(allowed.error.message);
      for (let i = 0; i < count; i++)
        await appendMessage(db, allowed.data, person.context, { kind: "text", clientId: `fixture-${i}`, body: `Message ${i}` });
    });
  };
  const outbox = (shortId: string) => sql<
    { ordering_key: string; payload: unknown }[]
  >`SELECT ordering_key, payload FROM events.outbox WHERE app_id = 'chat'
    AND ordering_key IN (${"c:" + shortId}, ${"l:" + shortId}) ORDER BY seq`;

  test("a warm-cache send keeps its statement budget without a settings query", async () => {
    const meter = await meterSql();
    try {
      const owner = await f.person();
      const chat = await f.fixture(owner);
      await app.settings.get("chat.discoverable_authenticated");
      const statements = await meter.during(async () => {
        const result = await messages.send({
          ...value(await resolveConversation({ ...owner.context, conversationId: chat.shortId })),
          input: { clientId: "metered", body: "A metered message" },
        });
        expect(result.ok).toBeTrue();
      });
      expect(statements).toHaveLength(23);
      // Admission precedes rate limiting. The transaction reads the grants again after acquiring the lock.
      expect(statements.filter((statement) => statement.startsWith("SELECT s.position"))).toHaveLength(1);
      expect(
        statements.filter((statement) =>
          statement.startsWith("SELECT c.*, grants.member, grants.discovery FROM chat.conversations c CROSS JOIN LATERAL"),
        ),
      ).toHaveLength(1);
      expect(statements.filter((statement) => statement.includes("FROM settings.entries"))).toEqual([]);
    } finally {
      await meter.close();
    }
  });

  test("a sender who loses Write while waiting for the row lock cannot append", async () => {
    const owner = await f.person();
    const writer = await f.person();
    const chat = await f.fixture(owner, [{ person: writer, permission: "write" }]);
    const [result] = await inLockOrder(
      async (db) => {
        await db`SELECT id FROM chat.conversations WHERE id = ${chat.id}::uuid FOR UPDATE`;
        await db`UPDATE auth.access SET permission='read' WHERE id = ${chat.entries.get(writer.id)!}::uuid`;
      },
      [
        async () =>
          messages.send({
            ...value(await resolveConversation({ ...writer.context, conversationId: chat.shortId })),
            input: { clientId: "revoked", body: "No longer allowed" },
          }),
      ],
    );
    expect(result).toMatchObject({ ok: false, error: { status: 403 } });
    expect(await sql`SELECT id FROM chat.messages WHERE conversation_id = ${chat.id}::uuid`).toHaveLength(0);
  });

  test("an admitted snapshot needs no spare connection or settings cache inside its transaction", async () => {
    const owner = await f.person();
    const chat = await f.fixture(owner);
    const holders: Awaited<ReturnType<typeof sql.reserve>>[] = [];
    let open = false;
    const admission = value(await resolveConversation({ ...owner.context, conversationId: chat.shortId }));
    let lookup: ReturnType<typeof readConversation> | undefined;
    try {
      // Leave no spare global connection: a transaction must not borrow another on a cache miss.
      for (let i = 0; i < env.CLOUD_DATABASE_POOL_MAX; i++) holders.push(await sql.reserve());
      const db = holders[0]!;
      await db`BEGIN`;
      open = true;
      await db`SET LOCAL statement_timeout = 5000`;
      await db`SET LOCAL lock_timeout = 5000`;
      await redis.del("settings:chat.discoverable_authenticated");
      lookup = readConversation({ ...admission, required: "write" }, db);
      expect((await waitFor("Cold-cache permission lookup on its reserved transaction", lookup)).ok).toBeTrue();
    } finally {
      try {
        // Free spare reservations first so even the old global-pool read can finish after the named failure.
        for (const holder of holders.slice(1)) holder.release();
        await lookup?.catch(() => {});
        if (open) await holders[0]!`ROLLBACK`;
      } finally {
        holders[0]?.release();
      }
    }
  });

  test("50 parallel writers expose only gapless prefixes, and delta receives each once", async () => {
    const people = [];
    for (let i = 0; i < 50; i++) people.push(await f.person(`Writer ${i}`));
    const owner = people[0]!;
    const reader = { ...owner, headers: await f.credential(owner) };
    const chat = await f.fixture(
      owner,
      people.slice(1).map((person) => ({ person, permission: "write" })),
    );
    let finished = false;
    let snapshots = 0;
    const seen: string[] = [];
    const poller = (async () => {
      do {
        const snapshot = await page(reader, chat.shortId);
        expect(snapshot.items.map((m) => m.seq)).toEqual(Array.from({ length: snapshot.seqHead }, (_, i) => i + 1));
        expect(snapshot.rev).toBe(snapshot.seqHead);
        snapshots++;
      } while (!finished);
    })();
    const deltaReader = (async () => {
      let watermark = 0;
      do {
        const lastRead = finished;
        const delta = await changes(reader, chat.shortId, watermark);
        seen.push(...delta.messages.map((m) => m.id));
        watermark = delta.rev;
        if (lastRead && !delta.more) break;
      } while (true);
    })();
    const writing = Promise.all(people.map((p, i) => send(p, chat.shortId, `parallel-${i}`))).finally(() => {
      finished = true;
    });
    const [responses] = await Promise.all([writing, poller, deltaReader]);
    expect(responses.every((r) => r.status === 201)).toBeTrue();
    expect(snapshots).toBeGreaterThan(0);
    const final = await page(owner, chat.shortId);
    expect(final.items.map((m) => m.seq)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
    expect(new Set(final.items.map((m) => m.rev)).size).toBe(50);
    expect(seen).toHaveLength(50);
    expect(new Set(seen)).toEqual(new Set(final.items.map((m) => m.id)));
  });

  test("a send waits for an open writer, so no reader sees a later number first", async () => {
    const owner = await f.person();
    const other = await f.person();
    const chat = await f.fixture(owner, [{ person: other, permission: "write" }]);
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const firstAppended = Promise.withResolvers<void>();
    const first = sql.begin(async (db) => {
      await db`SET LOCAL statement_timeout = 5000`;
      await db`SET LOCAL lock_timeout = 5000`;
      await db`SELECT id FROM chat.conversations WHERE id = ${chat.id}::uuid FOR UPDATE`;
      const allowed = await authorizedConversation({ ...owner.context, conversationId: chat.shortId, required: "write" }, db);
      if (!allowed.ok) throw new Error(allowed.error.message);
      await appendMessage(db, allowed.data, owner.context, { kind: "text", clientId: "held", body: "First" });
      firstAppended.resolve();
      await held;
    });
    void first.catch(firstAppended.reject);
    let second: Promise<Response> | undefined;
    try {
      await waitFor("Held writer append", firstAppended.promise);
      let secondDone = false;
      second = Promise.resolve(send(other, chat.shortId, "waiting", "Second")).then((response) => {
        secondDone = true;
        return response;
      });
      // Observe rejection before the reads below can fail; the await after release still reports it.
      void second.catch(() => {});
      await Bun.sleep(300);
      // With numbers from a sequence instead of the row lock, the second send would already be visible as seq 2.
      expect(secondDone).toBeFalse();
      expect((await page(owner, chat.shortId)).items).toEqual([]);
      expect(await changes(owner, chat.shortId, 0)).toMatchObject({ rev: 0, messages: [] });
      release();
      await waitFor("Held writer commit", first);
      const response = await waitFor("Waiting writer response", second);
      expect(response.status).toBe(201);
      expect(MessageViewSchema.parse(await response.json()).seq).toBe(2);
      expect((await page(owner, chat.shortId)).items.map((m) => m.body)).toEqual(["First", "Second"]);
    } finally {
      release();
      await Promise.allSettled([first, ...(second ? [second] : [])]);
    }
  });

  test("50 concurrent retries create one row and return one ID", async () => {
    const person = await f.person();
    const owner = { ...person, headers: await f.credential(person, ["openid", "read", "write"]) };
    const chat = await f.fixture(owner);
    const responses = await Promise.all(Array.from({ length: 50 }, (_, i) => send(owner, chat.shortId, "shared", `Body ${i}`)));
    // Limits run before the lock, so retries racing the first send may spend the budget and get 429.
    expect(responses.filter((r) => r.status === 201)).toHaveLength(1);
    expect(responses.every((r) => [200, 201, 429].includes(r.status))).toBeTrue();
    const items = await Promise.all(responses.filter((r) => r.ok).map(async (r) => MessageViewSchema.parse(await r.json())));
    expect(new Set(items.map((m) => m.id)).size).toBe(1);
    expect((await page(owner, chat.shortId)).seqHead).toBe(1);
    await f.resetSendLimits([owner], chat.shortId);
    const retry = await send(owner, chat.shortId, "shared", "changed");
    expect(retry.status).toBe(200);
    expect(MessageViewSchema.parse(await retry.json()).id).toBe(items[0]!.id);
  });

  test("client IDs belong to the author; sending changes no participant row", async () => {
    const owner = await f.person();
    const other = await f.person();
    const chat = await f.fixture(owner, [{ person: other, permission: "write" }]);
    const participants = () =>
      sql<
        { row: unknown }[]
      >`SELECT to_jsonb(p) AS row FROM chat.participants p WHERE conversation_id = ${chat.id}::uuid ORDER BY principal_id`;
    const before = await participants();
    const results = await Promise.all([send(owner, chat.shortId, "same"), send(other, chat.shortId, "same")]);
    expect(results.map((r) => r.status)).toEqual([201, 201]);
    const ids = await Promise.all(results.map(async (r) => MessageViewSchema.parse(await r.json()).id));
    expect(new Set(ids).size).toBe(2);
    expect(await participants()).toEqual(before);
  });

  test("history pages both ways, remains stable across new messages, and resolves deep links", async () => {
    const owner = await f.person();
    const chat = await f.fixture(owner);
    await fill(owner, chat.shortId, 125);
    const latest = await page(owner, chat.shortId);
    expect(latest.seqHead).toBe(125);
    expect(latest.items.map((m) => m.seq)).toEqual(Array.from({ length: 50 }, (_, i) => 76 + i));
    const prior = await page(owner, chat.shortId, "?before=76");
    expect(prior.items.map((m) => m.seq)).toEqual(Array.from({ length: 50 }, (_, i) => 26 + i));
    const oldest = await page(owner, chat.shortId, "?after=0");
    expect(oldest.items.map((m) => m.seq)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
    expect((await send(owner, chat.shortId, "new-arrival")).status).toBe(201);
    expect((await page(owner, chat.shortId, "?before=76")).items).toEqual(prior.items);
    const first = await page(owner, chat.shortId, "?before=26");
    expect(first.items.map((m) => m.seq)).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
    expect([...first.items, ...prior.items, ...latest.items].map((m) => m.seq)).toEqual(Array.from({ length: 125 }, (_, i) => i + 1));
    const forward = [...first.items];
    let after = 25;
    while (after < 126) {
      const next = await page(owner, chat.shortId, `?after=${after}`);
      expect(next.items.length).toBeGreaterThan(0);
      forward.push(...next.items);
      after = next.items.at(-1)!.seq;
    }
    expect(forward.map((m) => m.seq)).toEqual(Array.from({ length: 126 }, (_, i) => i + 1));
    const anchor = latest.items[12]!;
    const response = await f.request(owner.headers, `/${chat.shortId}/messages/${anchor.id}`);
    expect(response.status).toBe(200);
    expect(MessageViewSchema.parse(await response.json())).toEqual(anchor);
    const another = await f.fixture(owner);
    expect((await f.request(owner.headers, `/${another.shortId}/messages/${anchor.id}`)).status).toBe(404);
  });

  test("delta pages 200 changes, reports state revisions, and rejects a future watermark", async () => {
    const owner = await f.person();
    const chat = await f.fixture(owner);
    await fill(owner, chat.shortId, 405);
    const first = await changes(owner, chat.shortId, 0);
    expect(first).toMatchObject({ rev: 200, more: true, conversation: { id: chat.shortId } });
    expect(first.messages).toHaveLength(200);
    const second = await changes(owner, chat.shortId, first.rev);
    expect(second).toMatchObject({ rev: 400, more: true, conversation: { id: chat.shortId } });
    expect(second.messages).toHaveLength(200);
    const third = await changes(owner, chat.shortId, second.rev);
    expect(third).toMatchObject({ rev: 405, more: false, conversation: { id: chat.shortId } });
    expect([...first.messages, ...second.messages, ...third.messages].map((m) => m.seq)).toEqual(
      Array.from({ length: 405 }, (_, i) => i + 1),
    );
    expect((await f.request(owner.headers, `/${chat.shortId}`, "PATCH", { name: "New name" })).status).toBe(200);
    const renamed = await changes(owner, chat.shortId, third.rev);
    expect(renamed.conversation?.name).toBe("New name");
    expect(renamed.messages[0]?.system).toEqual({ code: "details_changed", params: { name: "New name" } });
    expect((await changes(owner, chat.shortId, renamed.rev)).conversation).toBeNull();
    const future = await f.request({ ...owner.headers, "accept-language": "de" }, `/${chat.shortId}/changes?afterRev=99999`);
    expect(future.status).toBe(409);
    expect(await future.json()).toEqual({ code: "RESYNC_REQUIRED", message: "Der Chatverlauf hat sich geändert. Lade den Chat neu." });
  });

  test("each state operation writes its system line; no-ops and failures leave revisions unchanged", async () => {
    const owner = await f.person("Alex");
    const other = await f.person("Lea");
    const newcomer = await f.person("Tim");
    const chat = await f.create(owner, [other]);
    const path = `/${chat.shortId}`;
    const members = async () => MemberPageSchema.parse(await (await f.request(owner.headers, `${path}/members`)).json()).items;
    const entry = async (person: Person) =>
      (await members()).find((m) => m.principal.type === "user" && m.principal.userId === person.id)!.accessId;
    const head = async () => {
      const [row] = await sql<
        { seq_head: string; rev: string; changed_rev: string; last_activity_at: Date }[]
      >`SELECT seq_head, rev, changed_rev, last_activity_at FROM chat.conversations WHERE id = ${chat.id}::uuid`;
      return row!;
    };
    const initial = await head();
    expect(Number(initial.seq_head)).toBe(1);
    expect((await f.request(owner.headers, path, "PATCH", { name: "Work", purpose: "Planning" })).status).toBe(200);
    const renamed = await head();
    expect(Number(renamed.rev)).toBe(2);
    expect(Number(renamed.changed_rev)).toBe(2);
    expect((await f.request(owner.headers, path, "PATCH", { name: "Work" })).status).toBe(200);
    expect(await head()).toEqual(renamed);
    expect((await f.request(owner.headers, `${path}/members`, "POST", { members: [{ type: "user", userId: newcomer.id }] })).status).toBe(
      200,
    );
    const [part] = await sql<
      { joined_seq: string }[]
    >`SELECT joined_seq FROM chat.participants WHERE conversation_id = ${chat.id}::uuid AND principal_id = ${newcomer.id}::uuid`;
    expect(Number(part!.joined_seq)).toBe(2);
    const added = await head();
    expect((await f.request(owner.headers, `${path}/members`, "POST", { members: [{ type: "user", userId: newcomer.id }] })).status).toBe(
      200,
    );
    expect(await head()).toEqual(added);
    const newcomerAccess = await entry(newcomer);
    expect((await f.request(owner.headers, `${path}/members/${newcomerAccess}`, "PATCH", { permission: "write" })).status).toBe(200);
    expect(await head()).toEqual(added);
    expect((await f.request(owner.headers, `${path}/members/${newcomerAccess}`, "PATCH", { permission: "read" })).status).toBe(200);
    expect((await f.request(owner.headers, `${path}/members/${newcomerAccess}`, "DELETE")).status).toBe(200);
    const beforeFailure = await head();
    expect((await f.request(owner.headers, `${path}/members/${await entry(owner)}`, "DELETE")).status).toBe(409);
    expect(await head()).toEqual(beforeFailure);
    const successor = await entry(other);
    expect((await f.request(owner.headers, `${path}/leave`, "POST", { successor })).status).toBe(200);
    const lines = await page(other, chat.shortId);
    expect(lines.items.map((m) => m.system)).toEqual([
      { code: "conversation_created", params: {} },
      { code: "details_changed", params: { name: "Work", purpose: "Planning" } },
      { code: "members_added", params: { members: [{ id: newcomer.id, name: "Tim" }] } },
      { code: "permission_changed", params: { member: { id: newcomer.id, name: "Tim" }, permission: "read" } },
      { code: "member_removed", params: { member: { id: newcomer.id, name: "Tim" } } },
      { code: "member_left", params: { successor: { id: other.id, name: "Lea" } } },
    ]);
    expect(lines.items.every((m) => m.author.id === owner.id && m.author.name === "Alex")).toBeTrue();
    expect((await head()).last_activity_at).toEqual(initial.last_activity_at);
    const rows =
      await sql`SELECT * FROM chat.participants WHERE conversation_id = ${chat.id}::uuid AND principal_id IN (${owner.id}::uuid, ${newcomer.id}::uuid)`;
    expect(rows).toHaveLength(0);
    const english = await f.request({ ...other.headers, "accept-language": "en" }, `${path}/messages/${lines.items[0]!.id}`);
    const german = await f.request({ ...other.headers, "accept-language": "de" }, `${path}/messages/${lines.items[0]!.id}`);
    expect(MessageViewSchema.parse(await english.json()).systemText).toBe("Alex created the chat.");
    expect(MessageViewSchema.parse(await german.json()).systemText).toBe("Alex hat den Chat erstellt.");
  });

  test("sending publishes full message and summary atomically; failures publish nothing", async () => {
    const owner = await f.person("Alex");
    const reader = await f.person("Lea");
    const chat = await f.fixture(owner, [{ person: reader, permission: "read" }]);
    await sql`UPDATE chat.conversations SET last_activity_at = '2020-01-01' WHERE id = ${chat.id}::uuid`;
    const beforeRev = (await page(owner, chat.shortId)).rev;
    const response = await send(owner, chat.shortId, "live", "  Hello\n **world** 😀 ");
    expect(response.status).toBe(201);
    const message = MessageViewSchema.parse(await response.json());
    const delta = await changes(owner, chat.shortId, beforeRev);
    expect(delta.conversation).not.toBeNull();
    expect(delta.conversation!.lastActivityAt).toBe(message.createdAt);
    const rows = await sql<MessageRow[]>`SELECT * FROM chat.messages WHERE conversation_id = ${chat.id}::uuid`;
    // Live events carry no per-reader reactions.
    const { reactions: _shared, ...shared } = projectMessage(rows[0]!, chat.shortId);
    expect(await outbox(chat.shortId)).toEqual([
      { ordering_key: `c:${chat.shortId}`, payload: { v: 1, k: `c:${chat.shortId}`, d: { type: "message", message: shared } } },
      {
        ordering_key: `l:${chat.shortId}`,
        payload: {
          v: 1,
          k: `l:${chat.shortId}`,
          d: {
            type: "summary",
            thread: null,
            createdAt: message.createdAt,
            conversationId: chat.shortId,
            id: message.id,
            seq: 1,
            rev: 1,
            kind: "text",
            author: message.author,
            // The summary is a list line, so it is plain text; the full Markdown travels in the message event above.
            preview: "Hello world 😀",
            mention: false,
          },
        },
      },
    ]);
    const before = await outbox(chat.shortId);
    expect((await send(reader, chat.shortId, "rejected")).status).toBe(403);
    expect(await outbox(chat.shortId)).toEqual(before);
    await expect(
      sql.begin(async (db) => {
        await db`SELECT id FROM chat.conversations WHERE id = ${chat.id}::uuid FOR UPDATE`;
        const allowed = await authorizedConversation({ ...owner.context, conversationId: chat.shortId, required: "write" }, db);
        if (!allowed.ok) throw new Error(allowed.error.message);
        await appendMessage(db, allowed.data, owner.context, { kind: "text", clientId: "rollback", body: "Rollback" });
        throw new Error("deliberate rollback");
      }),
    ).rejects.toThrow("deliberate rollback");
    expect(await outbox(chat.shortId)).toEqual(before);
    const snapshot = await page(owner, chat.shortId);
    expect(snapshot.seqHead).toBe(1);
    const [head] = await sql<
      { rev: string; changed_rev: string; last_activity_at: Date }[]
    >`SELECT rev, changed_rev, last_activity_at FROM chat.conversations WHERE id = ${chat.id}::uuid`;
    expect(Number(head!.changed_rev)).toBe(Number(head!.rev));
    expect(head!.last_activity_at.getUTCFullYear()).toBeGreaterThan(2020);
  });

  test("text timestamps match activity exactly and never decrease in sequence", async () => {
    const owner = await f.person();
    const chat = await f.fixture(owner);
    for (let i = 0; i < 5; i++) {
      if (i === 3)
        await sql`UPDATE chat.conversations SET last_activity_at = clock_timestamp() + interval '1 hour' WHERE id = ${chat.id}::uuid`;
      expect((await send(owner, chat.shortId, `timestamp-${i}`)).status).toBe(201);
      const [row] = await sql<{ equal: boolean }[]>`SELECT m.created_at = c.last_activity_at AS equal
        FROM chat.messages m JOIN chat.conversations c ON c.id = m.conversation_id
        WHERE c.id = ${chat.id}::uuid AND m.seq = ${i + 1}`;
      expect(row!.equal).toBeTrue();
    }
    const rows = await sql<{ seq: string; ordered: boolean | null }[]>`SELECT seq,
      created_at >= lag(created_at) OVER (ORDER BY seq) AS ordered
      FROM chat.messages WHERE conversation_id = ${chat.id}::uuid ORDER BY seq`;
    expect(rows.map((row) => Number(row.seq))).toEqual([1, 2, 3, 4, 5]);
    expect(rows.every((row) => row.ordered !== false)).toBeTrue();
  });

  test("every membership mutation writes exact access, data and personal rows in order", async () => {
    const owner = await f.person();
    const member = await f.person();
    const newcomer = await f.person();
    const people = [owner, member, newcomer];
    const keys = people.map((p) => `p:${p.id}`);
    const read = (id: string) => sql<{ ordering_key: string; payload: unknown }[]>`
      SELECT ordering_key, payload FROM events.outbox WHERE app_id = 'chat'
      AND (ordering_key IN (${"c:" + id}, ${"l:" + id}) OR ordering_key IN ${sql(keys)}) ORDER BY seq
    `;
    const exact = async (chat: { id: string; shortId: string }, affected: string[]) => {
      const [last] = await sql<
        MessageRow[]
      >`SELECT * FROM chat.messages WHERE conversation_id = ${chat.id}::uuid ORDER BY seq DESC LIMIT 1`;
      if (!last) throw new Error("Missing mutation message");
      const { reactions: _message, ...message } = projectMessage(last, chat.shortId);
      const expected = chatLiveUpdates(
        chat.shortId,
        message,
        message.body === null ? null : messagePreview(message.body),
        affected,
      ).flatMap((row) => [
        ...(row.access ? [{ ordering_key: row.key, payload: { v: 1, k: row.key, a: true } }] : []),
        { ordering_key: row.key, payload: { v: 1, k: row.key, d: row.data } },
      ]);
      expect(await read(chat.shortId)).toEqual(expected);
    };
    const chat = await f.create(owner, [member]);
    await exact(chat, [owner.id, member.id]);
    const path = `/${chat.shortId}`;
    const memberAccess = async (person: Person) =>
      MemberPageSchema.parse(await (await f.request(owner.headers, `${path}/members`)).json()).items.find(
        (row) => row.principal.type === "user" && row.principal.userId === person.id,
      )!.accessId;
    const operations = [
      {
        run: () => f.request(owner.headers, `${path}/members`, "POST", { members: [{ type: "user", userId: newcomer.id }] }),
        affected: [newcomer.id],
      },
      {
        run: async () => f.request(owner.headers, `${path}/members/${await memberAccess(member)}`, "PATCH", { permission: "read" }),
        affected: [member.id],
      },
      { run: async () => f.request(owner.headers, `${path}/members/${await memberAccess(newcomer)}`, "DELETE"), affected: [newcomer.id] },
      { run: () => f.request(owner.headers, path, "PATCH", { name: "Live title" }), affected: [] },
      { run: () => send(owner, chat.shortId, "outbox-text"), affected: [] },
      {
        run: async () => f.request(owner.headers, `${path}/leave`, "POST", { successor: await memberAccess(member) }),
        affected: [owner.id, member.id],
      },
    ];
    for (const operation of operations) {
      await sql`DELETE FROM events.outbox WHERE app_id = 'chat' AND (ordering_key IN (${"c:" + chat.shortId}, ${"l:" + chat.shortId}) OR ordering_key IN ${sql(keys)})`;
      expect((await operation.run()).ok).toBeTrue();
      await exact(chat, operation.affected);
    }
    // Leaving while another manager remains hints only the leaving person.
    const second = await f.fixture(member, [{ person: newcomer, permission: "write" }]);
    await sql`DELETE FROM events.outbox WHERE app_id = 'chat' AND ordering_key IN ${sql(keys)}`;
    expect((await f.request(newcomer.headers, `/${second.shortId}/leave`, "POST", {})).status).toBe(200);
    await exact(second, [newcomer.id]);
  });

  for (const delegated of [false, true])
    for (const permission of ["none", "read", "write", "admin"] as const)
      test(`${delegated ? "delegated person" : "session"} ${permission}: permission on every message path`, async () => {
        const owner = await f.person();
        const caller = await f.person();
        const chat = await f.fixture(owner, permission === "none" ? [] : [{ person: caller, permission }]);
        const response = await send(owner, chat.shortId, "anchor");
        const anchor = MessageViewSchema.parse(await response.json());
        const headers = delegated ? await f.credential(caller) : caller.headers;
        for (const suffix of ["/messages", `/messages/${anchor.id}`, "/changes?afterRev=0"]) {
          expect((await f.request(headers, `/${chat.shortId}${suffix}`)).status).toBe(permission === "none" ? 404 : 200);
        }
        const posted = await f.request(headers, `/${chat.shortId}/messages`, "POST", { clientId: "new", body: "Delegated body" });
        expect(posted.status).toBe(delegated ? 403 : permission === "none" ? 404 : permission === "read" ? 403 : 201);
        if (posted.ok) {
          const message = MessageViewSchema.parse(await posted.json());
          expect(message.author).toEqual({ type: "user", id: caller.id, name: caller.name });
          const retry = await send(caller, chat.shortId, "new", "Different body");
          expect(retry.status).toBe(200);
          expect(MessageViewSchema.parse(await retry.json()).id).toBe(message.id);
        }
      });

  test("standalone service accounts have no membership on any message path", async () => {
    const owner = await f.person();
    const chat = await f.fixture(owner);
    const anchor = MessageViewSchema.parse(await (await send(owner, chat.shortId, "anchor")).json());
    const headers = await f.credential();
    for (const suffix of ["/messages", `/messages/${anchor.id}`, "/changes?afterRev=0"])
      expect((await f.request(headers, `/${chat.shortId}${suffix}`)).status).toBe(404);
    expect((await f.request(headers, `/${chat.shortId}/messages`, "POST", { clientId: "sa", body: "Hello" })).status).toBe(403);
  });

  test("11th send to one chat is limited; retries bypass the limit and add no outbox rows", async () => {
    const owner = await f.person();
    const chat = await f.fixture(owner);
    freezeAtWindowStart();
    for (let i = 0; i < 10; i++) expect((await send(owner, chat.shortId, `limit-${i}`)).status).toBe(201);
    const before = await outbox(chat.shortId);
    const response = await f.request({ ...owner.headers, "accept-language": "de" }, `/${chat.shortId}/messages`, "POST", {
      clientId: "limited",
      body: "Limited",
    });
    expect(response.status).toBe(429);
    expect(Number(response.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    expect(await response.json()).toEqual({
      code: "RATE_LIMITED",
      message: "Du sendest Nachrichten zu schnell. Versuche es später erneut.",
    });
    expect((await send(owner, chat.shortId, "limit-0", "new body")).status).toBe(200);
    expect(await outbox(chat.shortId)).toEqual(before);
  });

  test("61st send across chats is limited by the person's minute budget", async () => {
    const person = await f.person();
    const owner = { ...person, headers: await f.credential(person, ["openid", "read", "write"]) };
    const chats = [];
    for (let i = 0; i < 7; i++) chats.push(await f.fixture(owner));
    freezeAtWindowStart();
    for (let i = 0; i < 60; i++) expect((await send(owner, chats[i % chats.length]!.shortId, `global-${i}`)).status).toBe(201);
    const response = await send(owner, chats[0]!.shortId, "global-61");
    expect(response.status).toBe(429);
    expect(Number(response.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    expect(await response.json()).toMatchObject({ code: "RATE_LIMITED" });
  });
});
