import { afterAll, beforeEach, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { storage as objectStorage, sql } from "@k2b/cloud";
import { coreSettings } from "@k2b/cloud/services";
import { measureSingleConnectionSql } from "../../../../../../scripts/fixtures/single-connection-sql";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";
import { bytesOf, copyEntry, createFile, createFolder, namesIn, replaceFile, useObjectStorage } from "../api/entries.test-fixture";
import {
  activityOf,
  type Caller,
  createAccount,
  createPerson,
  createStorageOf,
  identify,
  listen,
  request,
  send,
} from "../api/storages.test-fixture";
import type { StorageCaller } from "../permissions";
import { ANSWER_MS, type ContentStore, contentKey, contentStore, PIECE_BYTES, PIECES_AHEAD, sweepContents } from "./contents";
import { contentsOf, incomingOf, memoryStore, queued, wait } from "./contents.test-fixture";
import { createFile as createFileIn, openFile, replaceFile as replaceFileIn } from "./files";
import { createFingerprint } from "./fingerprint";

if (testInfra.database && testInfra.nats && testInfra.valkey && testInfra.s3) {
  const database = await useMigratedDatabase("files_contents");
  afterAll(() => database.drop());
}
await import("../../../../../../scripts/fixtures/authorization-preload");

setDefaultTimeout(60_000);
const suite = suiteFor("s3", "database", "nats", "valkey");

const setUp = async () => {
  const owner = await createPerson();
  return { owner, caller: await identify(owner), storage: (await createStorageOf(owner)).id };
};
const signal = () => new AbortController().signal;
const sweep = (contents?: Parameters<typeof sweepContents>[1]) => sweepContents({ signal: signal() }, contents);
const download = (caller: Caller, id: string, headers: Record<string, string> = {}) =>
  request(caller, `/entries/${id}/content`, { headers });
const pattern = (size: number) => Uint8Array.from({ length: size }, (_, index) => (index * 7 + (index >> 12)) % 256);
/** The object storage of the tests with one part of it changed. */
const storeWith = (change: (file: ReturnType<ContentStore["file"]>) => Partial<ReturnType<ContentStore["file"]>>): ContentStore => ({
  file(key) {
    const file = contentStore.file(key);
    return {
      write: (data, options) => file.write(data, options),
      stat: (options) => file.stat(options),
      stream: (options) => file.stream(options),
      delete: (options) => file.delete(options),
      ...change(file),
    };
  },
});
/** A body that waits in the middle until something else has happened. */
const interrupted = (between: () => Promise<unknown>, end: "completes" | "breaks" = "completes") => {
  let cancelled = false;
  return {
    length: 8,
    body: new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(bytesOf("half"));
        await between();
        if (cancelled) return;
        if (end === "breaks") return controller.error(new Error("The connection broke"));
        controller.enqueue(bytesOf("half"));
        controller.close();
      },
      cancel() {
        cancelled = true;
      },
    }),
  };
};
/** A file whose content the object storage of a test only pretends to have. */
const versionOf = async (storage: string, size: number) => {
  const [id, version] = [crypto.randomUUID(), crypto.randomUUID()];
  await sql`
    WITH entry AS (
      INSERT INTO files.entries (id, storage_id, parent_id, name, version_id)
      VALUES (${id}::uuid, ${storage}::uuid, ${storage}::uuid, 'a.txt', ${version}::uuid)
    )
    INSERT INTO files.versions (entry_id, id, content_id, size, fingerprint)
    VALUES (${id}::uuid, ${version}::uuid, gen_random_uuid(), ${size}::bigint, sha256(''))`;
  return { id, version };
};
/** Runs the fixture of the same name until it dies. */
const killed = async (work: Record<string, unknown>) => {
  const child = Bun.spawn([process.execPath, `${import.meta.dir}/contents-killed.test-fixture.ts`, JSON.stringify(work)], {
    // The fixtures of the child take its database from here.
    env: { ...process.env, CLOUD_TEST_DATABASE_URL: process.env.DATABASE_URL },
    stdout: "pipe",
    stderr: "pipe",
  });
  await child.exited;
  expect({ signal: child.signalCode, error: child.signalCode ? "" : await new Response(child.stderr).text() }).toEqual({
    signal: "SIGKILL",
    error: "",
  });
};

suite("Contents of files", () => {
  useObjectStorage();
  beforeEach(async () => {
    await sql`DELETE FROM files.content_deletions`;
  });

  test("an uploaded file is in object storage exactly as it was sent, with the documented fingerprint", async () => {
    const { owner, storage } = await setUp();
    // Two parts of a fingerprint, so also two parts in object storage.
    for (const [name, content] of [
      ["empty", new Uint8Array()],
      ["small", bytesOf("some text")],
      ["large", pattern(9 * 1024 ** 2 + 5)],
    ] as const) {
      const file = await createFile(owner, storage, name, content);
      const expected = createFingerprint();
      expected.add(content);
      expect({ size: file.version!.size, fingerprint: file.version!.fingerprint }).toEqual(expected.finish());
      const answer = await download(owner, file.id);
      expect(answer.status).toBe(200);
      expect(answer.headers.get("content-length")).toBe(String(content.byteLength));
      expect(Bun.hash(await answer.arrayBuffer())).toBe(Bun.hash(content));
    }
    // Nothing waits for its deletion: each note was taken back with the version.
    expect(await queued()).toEqual([]);
  });

  test("a break at any step leaves no file, and what arrived is deleted a day later", async () => {
    const { owner, caller, storage } = await setUp();
    const abort = new AbortController();
    const cases: Record<string, { run: () => Promise<unknown>; code: string; stored: boolean }> = {
      "before the upload": {
        run: () =>
          createFileIn(
            caller,
            storage,
            { name: "x" },
            incomingOf("content"),
            storeWith(() => ({ write: () => Promise.reject(new Error("no answer")) })),
          ),
        code: "STORE_UNAVAILABLE",
        stored: false,
      },
      "the connection breaks in the middle": {
        run: () =>
          createFileIn(
            caller,
            storage,
            { name: "x" },
            interrupted(async () => {}, "breaks"),
          ),
        code: "INCOMPLETE",
        stored: false,
      },
      "the sender goes away in the middle": {
        run: () =>
          createFileIn(
            { ...caller, signal: abort.signal },
            storage,
            { name: "x" },
            interrupted(() => new Promise(() => {})),
            storeWith((file) => ({
              write(data, options) {
                const writing = file.write(data, options);
                abort.abort();
                return writing;
              },
            })),
          ),
        code: "INCOMPLETE",
        stored: false,
      },
      "less arrives than announced": {
        run: () => createFileIn(caller, storage, { name: "x" }, { ...incomingOf("content"), length: 100 }),
        code: "INCOMPLETE",
        stored: true,
      },
      "object storage has less than it got": {
        run: () =>
          createFileIn(
            caller,
            storage,
            { name: "x" },
            incomingOf("content"),
            storeWith((file) => ({ stat: async () => ({ ...(await file.stat()), size: 3 }) })),
          ),
        code: "INCOMPLETE",
        stored: true,
      },
      "object storage does not answer after the upload": {
        run: () =>
          createFileIn(
            caller,
            storage,
            { name: "x" },
            incomingOf("content"),
            storeWith(() => ({ stat: () => Promise.reject(new Error("no answer")) })),
          ),
        code: "STORE_UNAVAILABLE",
        stored: true,
      },
      "somebody takes the name meanwhile": {
        run: () =>
          createFileIn(
            caller,
            storage,
            { name: "taken" },
            interrupted(() => createFolder(owner, storage, "taken")),
          ),
        code: "NAME_TAKEN",
        stored: true,
      },
    };
    for (const [name, { run, code, stored }] of Object.entries(cases)) {
      const activity = (await activityOf(storage)).filter((row) => row.action === "file.created").length;
      expect({ name, result: await run() }).toMatchObject({ name, result: { ok: false, error: { code } } });
      expect((await namesIn(owner, storage)).filter((entry) => entry !== "taken")).toEqual([]);
      expect((await activityOf(storage)).filter((row) => row.action === "file.created")).toHaveLength(activity);
      const notes = await queued();
      expect(new Set(notes.map((note) => note.content_id)).size).toBe(1);
      const object = objectStorage.file(contentKey(notes[0]!.content_id));
      expect({ name, stored: await object.exists() }).toEqual({ name, stored });
      // Not at once: object storage may still be busy with a request that nobody waits for any more.
      expect(await sweep()).toEqual({ deleted: 0, kept: 0, failed: 0 });
      await wait(1);
      expect(await sweep()).toEqual({ deleted: 1, kept: 0, failed: 0 });
      expect(await object.exists()).toBeFalse();
      expect(await queued()).toEqual([]);
    }
  });

  test("an upload that takes longer than a day is refused, and its content is deleted although its first note is gone", async () => {
    const { owner, caller, storage } = await setUp();
    const file = await createFile(owner, storage, "a.txt", "one");
    // In the middle of the upload its note is due. Nothing is in object storage yet, so the run only removes the note.
    const slow = () =>
      interrupted(async () => {
        while ((await queued()).length === 0) await Bun.sleep(5);
        await wait(2);
        expect(await sweep()).toEqual({ deleted: 1, kept: 0, failed: 0 });
        expect(await queued()).toEqual([]);
      });
    const silent = storeWith(() => ({ stat: () => Promise.reject(new Error("no answer")) }));
    const uploads: Record<string, { run: () => Promise<unknown>; code: string }> = {
      create: { run: () => createFileIn(caller, storage, { name: "x" }, slow()), code: "EXPIRED" },
      replace: { run: () => replaceFileIn(caller, file.id, { version: file.version!.id }, slow()), code: "EXPIRED" },
      "end without an answer": { run: () => createFileIn(caller, storage, { name: "x" }, slow(), silent), code: "STORE_UNAVAILABLE" },
    };
    for (const [name, { run, code }] of Object.entries(uploads)) {
      expect({ name, result: await run() }).toMatchObject({ name, result: { ok: false, error: { code } } });
      expect(await namesIn(owner, storage)).toEqual(["a.txt"]);
      expect((await send(owner, "GET", `/entries/${file.id}`)).body).toEqual(file);
      const [note, ...others] = await queued();
      expect(others).toEqual([]);
      const object = objectStorage.file(contentKey(note!.content_id));
      expect(await object.exists()).toBeTrue();
      expect(await sweep()).toEqual({ deleted: 0, kept: 0, failed: 0 });
      await wait(1);
      expect(await sweep()).toEqual({ deleted: 1, kept: 0, failed: 0 });
      expect(await object.exists()).toBeFalse();
    }
  });

  test("an upload that takes nearly a day is stored, although the cleanup runs meanwhile", async () => {
    const { owner, caller, storage } = await setUp();
    const file = await createFile(owner, storage, "a.txt", "one");
    const late = storeWith((stored) => ({
      async stat() {
        const answer = await stored.stat();
        await sql`UPDATE files.content_deletions SET due_at = now() + interval '1 minute'`;
        expect(await sweep()).toEqual({ deleted: 0, kept: 0, failed: 0 });
        return answer;
      },
    }));
    const created = await createFileIn(caller, storage, { name: "b.txt" }, incomingOf("two"), late);
    const replaced = await replaceFileIn(caller, file.id, { version: file.version!.id }, incomingOf("three"), late);
    if (!created.ok || !replaced.ok) throw new Error("An upload was refused");
    expect(await queued()).toEqual([]);
    expect(await sweep()).toEqual({ deleted: 0, kept: 0, failed: 0 });
    expect(await (await download(owner, created.data.id)).text()).toBe("two");
    expect(await (await download(owner, file.id)).text()).toBe("three");
  });

  test("no version uses a content that the cleanup deletes, also when the cleanup never writes down that it did", async () => {
    const { owner, caller, storage } = await setUp();
    const file = await createFile(owner, storage, "a.txt", "one");
    // Each deletes the overdue content of an upload that has everything in object storage, but no version yet.
    const cleanups: Record<string, (ended: Promise<unknown>) => Promise<unknown>> = {
      "loses its connections to the database": () =>
        sweep({
          file: (key) => ({
            async delete() {
              await contentStore.file(key).delete();
              await sql`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()`;
            },
          }),
        }).catch(() => {}),
      "is killed": () => killed({}),
      "is still at it when the upload ends": async (ended) => {
        const gone = Promise.withResolvers<void>();
        const running = sweep({
          file: (key) => ({
            async delete() {
              await contentStore.file(key).delete();
              gone.resolve();
              await ended;
            },
          }),
        });
        await gone.promise;
        return { running };
      },
    };
    for (const [name, cleanup] of Object.entries(cleanups))
      for (const [kind, run] of [
        ["create", (store: ContentStore) => createFileIn(caller, storage, { name: "x" }, incomingOf("content"), store)],
        ["replace", (store: ContentStore) => replaceFileIn(caller, file.id, { version: file.version!.id }, incomingOf("content"), store)],
      ] as const) {
        const ended = Promise.withResolvers<void>();
        let object: ReturnType<typeof objectStorage.file> | undefined;
        let cleaning: unknown;
        const overdue = storeWith((stored) => ({
          async stat() {
            const answer = await stored.stat();
            object = objectStorage.file(contentKey((await queued())[0]!.content_id));
            await wait(2);
            cleaning = await cleanup(ended.promise);
            expect(await object.exists()).toBeFalse();
            return answer;
          },
        }));
        const result = await run(overdue);
        ended.resolve();
        await (cleaning as { running?: Promise<unknown> } | undefined)?.running;
        expect({ name, kind, result }).toMatchObject({ name, kind, result: { ok: false, error: { code: "EXPIRED" } } });
        expect(await namesIn(owner, storage)).toEqual(["a.txt"]);
        expect(await (await download(owner, file.id)).text()).toBe("one");
        // Whatever note is left, a later run finishes the work.
        await wait(2);
        expect(await sweep()).toMatchObject({ kept: 0, failed: 0 });
        expect(await queued()).toEqual([]);
      }
  });

  test("a content whose deletion has begun is not used, also when the deletion failed", async () => {
    const { owner, caller, storage } = await setUp();
    const begun = storeWith((file) => ({
      async stat() {
        await sql`UPDATE files.content_deletions SET attempts = 1, last_error = 'Error'`;
        return file.stat();
      },
    }));
    expect(await createFileIn(caller, storage, { name: "x" }, incomingOf("content"), begun)).toMatchObject({ error: { code: "EXPIRED" } });
    expect(await namesIn(owner, storage)).toEqual([]);
    await wait(1);
    expect(await sweep()).toEqual({ deleted: 1, kept: 0, failed: 0 });
  });

  test("a failure inside the transaction undoes everything, and the content is deleted", async () => {
    const { owner, caller, storage } = await setUp();
    const file = await createFile(owner, storage, "a.txt", "one");
    await sql.unsafe(`
      CREATE FUNCTION files.refuse_activity() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'broken'; END $$;
      CREATE TRIGGER refuse_activity BEFORE INSERT ON files.activity FOR EACH ROW EXECUTE FUNCTION files.refuse_activity();`);
    try {
      await expect(createFileIn(caller, storage, { name: "b.txt" }, incomingOf("two"))).rejects.toThrow("broken");
      await expect(replaceFileIn(caller, file.id, { version: file.version!.id }, incomingOf("two"))).rejects.toThrow("broken");
    } finally {
      await sql.unsafe("DROP FUNCTION files.refuse_activity() CASCADE");
    }
    expect(await namesIn(owner, storage)).toEqual(["a.txt"]);
    expect((await send(owner, "GET", `/entries/${file.id}`)).body).toEqual(file);
    expect(new Set((await queued()).map((note) => note.content_id)).size).toBe(2);
    await wait(1);
    expect(await sweep()).toMatchObject({ deleted: 2 });
  });

  test("a process that is killed after the upload leaves a note, and the content is deleted", async () => {
    const { owner, caller, storage } = await setUp();
    const { signal: _, ...known } = caller;
    await killed({ caller: known, folderId: storage });
    const [note] = await queued();
    const object = objectStorage.file(contentKey(note!.content_id));
    expect(await object.text()).toBe("never seen");
    expect(await namesIn(owner, storage)).toEqual([]);
    await wait(1);
    expect(await sweep()).toEqual({ deleted: 1, kept: 0, failed: 0 });
    expect(await object.exists()).toBeFalse();
  });

  test("a file is replaced only by somebody who has seen its current version", async () => {
    const { owner, caller, storage } = await setUp();
    const file = await createFile(owner, storage, "a.txt", "one");
    const second = await replaceFile(owner, file, "two");
    const late = await send(owner, "PUT", `/entries/${file.id}/content?version=${file.version!.id}`, bytesOf("three"));
    expect(late).toEqual({
      status: 409,
      body: { code: "VERSION_CONFLICT", message: expect.stringContaining("has changed"), current: second.version },
    });
    // Refused before the upload, so nothing waits for its deletion.
    expect(await queued()).toEqual([]);
    expect((await send(owner, "PUT", `/entries/${file.id}/content?version=no-id`, bytesOf("x"))).status).toBe(400);
    expect((await send(owner, "PUT", `/entries/${file.id}/content`, bytesOf("x"))).status).toBe(400);

    // Two at once, both of which have seen the current version: each upload waits until the other one has arrived too.
    let arrived = 0;
    const both = Promise.withResolvers<void>();
    const together = async () => {
      if (++arrived === 2) both.resolve();
      await both.promise;
    };
    const results = await Promise.all(
      [1, 2].map(() => replaceFileIn(caller, file.id, { version: second.version!.id }, interrupted(together))),
    );
    const winner = results.find((result) => result.ok);
    const loser = results.find((result) => !result.ok);
    expect(winner?.ok && winner.data.version!.id).toBeString();
    expect(loser).toMatchObject({ ok: false, error: { code: "VERSION_CONFLICT", params: { current: winner?.ok && winner.data.version } } });
    expect(await contentsOf(file.id)).toHaveLength(3);
    expect(new Set((await queued()).map((note) => note.content_id)).size).toBe(1);
    expect((await activityOf(storage)).filter((row) => row.action === "file.replaced")).toHaveLength(2);
  });

  test("a file that is too large is refused, with an announced length before anything is stored", async () => {
    const { owner, caller, storage } = await setUp();
    const limit = 32 * 1024 ** 2;
    const announced = await request(owner, `/entries/${storage}/files?name=big`, {
      method: "POST",
      headers: { "content-length": String(limit + 1) },
      body: "x",
    });
    expect({ status: announced.status, body: await announced.json() }).toEqual({
      status: 413,
      body: { code: "TOO_LARGE", message: expect.stringContaining("larger than 32 MB") },
    });
    expect(await queued()).toEqual([]);
    const silent = await createFileIn(caller, storage, { name: "big" }, { body: new Blob([pattern(limit + 1)]).stream(), length: null });
    expect(silent).toMatchObject({ ok: false, error: { code: "TOO_LARGE", status: 413 } });
    expect(
      await createFileIn(caller, storage, { name: "fits" }, { body: new Blob([pattern(limit)]).stream(), length: null }),
    ).toMatchObject({
      ok: true,
      data: { version: { size: limit } },
    });
    expect(await namesIn(owner, storage)).toEqual(["fits"]);
  });

  test("a permission that goes while the bytes arrive ends the upload without a file", async () => {
    const { owner, storage } = await setUp();
    for (const [level, code] of [
      [null, "NOT_FOUND"],
      ["read", "FORBIDDEN"],
    ] as const) {
      const writer = await createPerson();
      const granted = await send(owner, "POST", `/storages/${storage}/access`, { principal: writer.principal, permission: "write" });
      const path = `/storages/${storage}/access/${granted.body.id}`;
      const file = await createFile(owner, storage, `file ${code}`, "one");
      const withdraw = () => (level ? send(owner, "PATCH", path, { permission: level }) : send(owner, "DELETE", path));
      const restore = () =>
        level
          ? send(owner, "PATCH", path, { permission: "write" })
          : send(owner, "POST", `/storages/${storage}/access`, { principal: writer.principal, permission: "write" });
      const caller = await identify(writer);
      const before = await namesIn(owner, storage);
      expect(await createFileIn(caller, storage, { name: "new" }, interrupted(withdraw))).toMatchObject({ error: { code } });
      expect((await restore()).status).toBeLessThan(300);
      const [entry] = await sql<{ id: string }[]>`
        SELECT access_id AS id FROM files.storage_access link JOIN auth.access entry ON entry.id = link.access_id
        WHERE storage_id = ${storage}::uuid AND entry.user_id = ${writer.id}::uuid`;
      const again = `/storages/${storage}/access/${entry!.id}`;
      const replaced = await replaceFileIn(
        caller,
        file.id,
        { version: file.version!.id },
        interrupted(() => (level ? send(owner, "PATCH", again, { permission: level }) : send(owner, "DELETE", again))),
      );
      expect(replaced).toMatchObject({ error: { code } });
      expect(await namesIn(owner, storage)).toEqual(before);
      expect((await send(owner, "GET", `/entries/${file.id}`)).body).toEqual(file);
    }
  });

  test("a download is never a page of Cloud, whatever its name and content", async () => {
    const { owner, storage } = await setUp();
    for (const name of ["page.html", 'a "quoted" name.svg', "Übersicht 📄.txt", "it's (a) 100% *star*;.txt", "x\\y"]) {
      const file = await createFile(owner, storage, name, "<script>alert(1)</script>");
      const answer = await download(owner, file.id);
      const disposition = answer.headers.get("content-disposition")!;
      expect(disposition).toStartWith('attachment; filename="');
      expect(decodeURIComponent(disposition.split("filename*=UTF-8''")[1]!)).toBe(name);
      expect(Object.fromEntries(answer.headers)).toMatchObject({
        "content-type": "application/octet-stream",
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; sandbox",
        "cross-origin-resource-policy": "same-origin",
        "referrer-policy": "no-referrer",
        "cache-control": "private, no-store, no-transform",
        etag: `"${file.version!.id}"`,
      });
      expect(await answer.text()).toBe("<script>alert(1)</script>");
    }
  });

  test("a part of a file is read by its range", async () => {
    const { owner, storage } = await setUp();
    const file = await createFile(owner, storage, "digits", "0123456789");
    const ask = async (headers: Record<string, string>, id = file.id) => {
      const answer = await download(owner, id, headers);
      return [answer.status, answer.headers.get("content-range"), answer.headers.get("content-length"), await answer.text()];
    };
    expect(await ask({ range: "bytes=2-4" })).toEqual([206, "bytes 2-4/10", "3", "234"]);
    expect(await ask({ range: "bytes=7-" })).toEqual([206, "bytes 7-9/10", "3", "789"]);
    expect(await ask({ range: "bytes=-1" })).toEqual([206, "bytes 9-9/10", "1", "9"]);
    expect(await ask({ range: "bytes=10-" })).toEqual([416, "bytes */10", null, ""]);
    expect(await ask({ range: "bytes=0-1,3-4" })).toEqual([200, null, "10", "0123456789"]);
    expect(await ask({ range: "bytes=2-4", "if-range": `"${file.version!.id}"` })).toEqual([206, "bytes 2-4/10", "3", "234"]);
    // A download that goes on after somebody replaced the file starts from the beginning.
    await replaceFile(owner, file, "abcdefghij");
    expect(await ask({ range: "bytes=2-4", "if-range": `"${file.version!.id}"` })).toEqual([200, null, "10", "abcdefghij"]);
    const empty = await createFile(owner, storage, "empty", "");
    expect(await ask({}, empty.id)).toEqual([200, null, "0", ""]);
    expect(await ask({ range: "bytes=0-" }, empty.id)).toEqual([416, "bytes */0", null, ""]);
    const head = await request(owner, `/entries/${file.id}/content`, { method: "HEAD" });
    expect([head.status, head.headers.get("content-length"), await head.text()]).toEqual([200, "10", ""]);
  });

  test("no answer to anyone names an address of the object storage", async () => {
    const { owner, storage } = await setUp();
    const account = await createAccount();
    await send(owner, "POST", `/storages/${storage}/access`, { principal: account.principal, permission: "write" });
    const endpoint = new URL(process.env.CLOUD_TEST_S3_ENDPOINT!);
    for (const caller of [owner, account]) {
      const file = await createFile(caller, storage, `file of ${caller.name}`, "content");
      const [{ content_id: contentId } = { content_id: "" }] = await sql<{ content_id: string }[]>`
        SELECT content_id FROM files.versions WHERE entry_id = ${file.id}::uuid`;
      for (const path of [`/entries/${file.id}`, `/entries/${storage}/children`, `/entries/${file.id}/content`]) {
        const answer = await request(caller, path);
        expect(answer.status).toBe(200);
        const said = JSON.stringify([...answer.headers]) + (await answer.text());
        for (const secret of [endpoint.host, "X-Amz", contentId, process.env.CLOUD_TEST_S3_BUCKET!]) expect(said).not.toContain(secret);
      }
    }
  });

  test("an object storage that does not answer is an error before the first byte", async () => {
    const { owner, caller, storage } = await setUp();
    const file = await createFile(owner, storage, "a.txt", "one");
    await objectStorage.file(contentKey((await contentsOf(file.id))[0]!)).delete();
    const answer = await download(owner, file.id);
    expect({ status: answer.status, body: await answer.json() }).toEqual({
      status: 503,
      body: { code: "CONTENT_UNAVAILABLE", message: expect.stringContaining("does not answer") },
    });
    const opened = await openFile(caller, file.id);
    expect(opened.ok && (await opened.data.read({ start: 0, endExclusive: 3 }))).toMatchObject({ ok: false });
  });

  test("readers and senders that take their time hold no connection to the database", async () => {
    const { owner, caller, storage } = await setUp();
    const file = await createFile(owner, storage, "large", pattern(9 * 1024 ** 2));
    // With one connection for everything, a request that kept it would stop the next one.
    await measureSingleConnectionSql(async () => {
      const slow = Promise.withResolvers<void>();
      const upload = createFileIn(
        caller,
        storage,
        { name: "slow" },
        interrupted(() => slow.promise),
      );
      const readers = [];
      for (let index = 0; index < 3; index++) {
        const opened = await openFile(caller, file.id);
        if (!opened.ok) throw new Error("Opening failed");
        const content = await opened.data.read({ start: 0, endExclusive: 9 * 1024 ** 2 });
        if (!content.ok) throw new Error("Reading failed");
        const reader = content.data.getReader();
        await reader.read();
        readers.push(reader);
      }
      const [row] = await sql<{ open: number }[]>`
        SELECT COUNT(*)::int AS open FROM pg_stat_activity WHERE datname = current_database() AND state LIKE 'idle in transaction%'`;
      expect(row?.open).toBe(0);
      slow.resolve();
      expect((await upload).ok).toBeTrue();
      await Promise.all(readers.map((reader) => reader.cancel()));
    });
  });
});

suite("Contents that nobody needs", () => {
  useObjectStorage();
  beforeEach(async () => {
    await sql`DELETE FROM files.content_deletions`;
  });
  const drop = (id: string) => sql`DELETE FROM files.entries WHERE id = ${id}::uuid`;

  test("that delay is never less than a day, which a download that has begun relies on", async () => {
    await expect(coreSettings.set("storage.deleted_object_retention_days", 0)).rejects.toThrow("at least 1");
  });

  test("a content goes after the delay of the operator, and only when no version uses it", async () => {
    const { owner, storage } = await setUp();
    const file = await createFile(owner, storage, "a.txt", "one");
    const copy = await copyEntry(owner, file.id, { folderId: storage, name: "b.txt" });
    const [content] = await contentsOf(file.id);
    const object = objectStorage.file(contentKey(content!));

    await drop(file.id);
    expect(await queued()).toEqual([{ content_id: content!, due_at: null, attempts: 0, last_error: null }]);
    expect(await sweep()).toEqual({ deleted: 0, kept: 0, failed: 0 });
    // The date is fixed now: 30 days after the version went.
    const [row] = await sql<
      { days: number }[]
    >`SELECT (EXTRACT(EPOCH FROM due_at - queued_at) / 86400)::int AS days FROM files.content_deletions`;
    expect(row?.days).toBe(30);
    await wait(30);
    expect(await sweep()).toEqual({ deleted: 0, kept: 1, failed: 0 });
    expect(await object.text()).toBe("one");

    await drop(copy.id);
    await wait(29);
    expect(await sweep()).toEqual({ deleted: 0, kept: 0, failed: 0 });
    // Until here, a database restored from a backup finds everything it names.
    expect(await object.text()).toBe("one");
    await wait(1);
    expect(await sweep()).toEqual({ deleted: 1, kept: 0, failed: 0 });
    expect(await object.exists()).toBeFalse();
    expect(await queued()).toEqual([]);
  });

  test("a content that lost several versions waits for the last one", async () => {
    const { owner, storage } = await setUp();
    const file = await createFile(owner, storage, "a.txt", "one");
    const copy = await copyEntry(owner, file.id, { folderId: storage, name: "b.txt" });
    const { store, objects } = memoryStore();
    const [content] = await contentsOf(file.id);
    objects.set(contentKey(content!), new Uint8Array(3));
    await drop(file.id);
    await sweep(store);
    await wait(20);
    await drop(copy.id);
    // The first date has come, and the second one is not even set yet.
    await sql`UPDATE files.content_deletions SET due_at = now() WHERE due_at IS NOT NULL`;
    expect(await sweep(store)).toEqual({ deleted: 0, kept: 1, failed: 0 });
    expect(objects.size).toBe(1);
    await wait(30);
    expect(await sweep(store)).toEqual({ deleted: 1, kept: 0, failed: 0 });
    expect(objects.size).toBe(0);
  });

  test("a content that loses its last version while a run is on waits for the full delay", async () => {
    const { owner, storage } = await setUp();
    const file = await createFile(owner, storage, "a.txt", "one");
    const copy = await copyEntry(owner, file.id, { folderId: storage, name: "b.txt" });
    const { store, objects } = memoryStore();
    objects.set(contentKey((await contentsOf(file.id))[0]!), new Uint8Array(3));
    await drop(file.id);
    await sweep(store);
    await wait(30);
    // The run gives out dates first and reports before each batch. Between the two, the last version goes, without a date.
    expect(await sweepContents({ signal: signal(), heartbeat: () => drop(copy.id) }, store)).toEqual({ deleted: 0, kept: 1, failed: 0 });
    expect(objects.size).toBe(1);
    expect(await queued()).toMatchObject([{ due_at: null }]);
    await sweep(store);
    await wait(29);
    expect(await sweep(store)).toEqual({ deleted: 0, kept: 0, failed: 0 });
    await wait(1);
    expect(await sweep(store)).toEqual({ deleted: 1, kept: 0, failed: 0 });
    expect(objects.size).toBe(0);
  });

  const due = async (count: number) => {
    const ids = Array.from({ length: count }, () => crypto.randomUUID());
    await sql`INSERT INTO files.content_deletions (content_id, due_at) SELECT id, now() FROM UNNEST(${sql.array(ids, "uuid")}::uuid[]) id`;
    return ids;
  };

  test("a deletion that fails stays queued with its error, and each try waits longer", async () => {
    await due(1);
    const broken = { file: () => ({ delete: () => Promise.reject(new TypeError("no answer")) }) };
    for (const [index, minutes] of [1, 5, 30, 120, 720, 720].entries()) {
      expect(await sweep(broken)).toEqual({ deleted: 0, kept: 0, failed: 1 });
      const [row] = await sql<{ attempts: number; last_error: string; minutes: number }[]>`
        SELECT attempts, last_error, round(EXTRACT(EPOCH FROM due_at - now()) / 60)::int AS minutes FROM files.content_deletions`;
      expect(row).toEqual({ attempts: index + 1, last_error: "TypeError", minutes });
      expect(await sweep(broken)).toEqual({ deleted: 0, kept: 0, failed: 0 });
      await sql`UPDATE files.content_deletions SET due_at = now()`;
    }
    expect(await sweep()).toEqual({ deleted: 1, kept: 0, failed: 0 });
  });

  test("an aborted run leaves the rest as it was", async () => {
    await due(20);
    const stop = new AbortController();
    const stopping = {
      file: () => ({
        delete: async () => {
          stop.abort();
        },
      }),
    };
    expect(await sweepContents({ signal: stop.signal }, stopping)).toEqual({ deleted: 8, kept: 0, failed: 0 });
    const left = await queued();
    expect(left).toHaveLength(12);
    expect(left.every((row) => row.attempts === 0 && row.last_error === null)).toBeTrue();
    expect(await sweepContents({ signal: stop.signal }, stopping)).toEqual({ deleted: 0, kept: 0, failed: 0 });
  });

  test("no transaction is open while object storage deletes, and what was begun counts as tried", async () => {
    await due(9);
    const seen: unknown[] = [];
    const watched = {
      file: () => ({
        async delete() {
          const [row] = await sql`
            SELECT (SELECT COUNT(*)::int FROM pg_stat_activity WHERE datname = current_database() AND state LIKE 'idle in transaction%') AS open,
              (SELECT COUNT(*)::int FROM files.content_deletions WHERE attempts = 0) AS untouched`;
          seen.push({ ...row });
        },
      }),
    };
    expect(await sweep(watched)).toEqual({ deleted: 9, kept: 0, failed: 0 });
    expect(seen).toEqual([...Array(8).fill({ open: 0, untouched: 1 }), { open: 0, untouched: 0 }]);
  });

  test("two runs at the same time share the work", async () => {
    const ids = await due(250);
    const tried: string[] = [];
    const slow = {
      file: (key: string) => ({
        delete: async () => {
          tried.push(key);
          await Bun.sleep(1);
        },
      }),
    };
    const runs = await Promise.all([sweep(slow), sweep(slow)]);
    // One of them may find only locked rows and stop, so a third run takes what is left.
    const last = await sweep(slow);
    expect(runs[0].deleted + runs[1].deleted + last.deleted).toBe(250);
    expect(tried.sort()).toEqual(ids.map(contentKey).sort());
  });
});

suite("An object storage that takes long to answer", () => {
  let asked = Promise.withResolvers<void>();
  let answer = Promise.withResolvers<void>();
  const silent = Bun.serve({
    port: 0,
    async fetch() {
      asked.resolve();
      await answer.promise;
      return new Response(null, { status: 503 });
    },
  });
  silent.unref();
  afterAll(() => silent.stop(true));
  useObjectStorage({ "storage.endpoint": `http://127.0.0.1:${silent.port}` });

  test("no request that waits for it is cut off, and each gets its answer", async () => {
    const { owner, storage } = await setUp();
    const { id, version } = await versionOf(storage, 3);
    for (const [path, method, code] of [
      [`/entries/${id}/content`, "GET", "CONTENT_UNAVAILABLE"],
      [`/entries/${storage}/files?name=b.txt`, "POST", "STORE_UNAVAILABLE"],
      [`/entries/${id}/content?version=${version}`, "PUT", "STORE_UNAVAILABLE"],
    ] as const) {
      [asked, answer] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
      // How long the server lets the request be silent, as the route sets it. Its default is 10 seconds.
      let seconds = 10;
      const connection = {
        timeout(_request: Request, value: number) {
          seconds = value;
        },
      };
      const response = request(owner, path, { method, ...(method === "GET" ? {} : { body: new Blob(["abc"]) }) }, connection);
      await asked.promise;
      expect({ path, seconds }).toEqual({ path, seconds: 240 });
      answer.resolve();
      const { status, body } = await response.then(async (got) => ({ status: got.status, body: (await got.json()) as { code: string } }));
      expect({ path, status, code: body.code, seconds }).toEqual({ path, status: 503, code, seconds: 10 });
    }
  });
});

suite("An object storage that never answers", () => {
  // It accepts every connection. With an upload it goes along, so that the question after it is the first to wait.
  const asked: string[] = [];
  const silent = Bun.serve({
    port: 0,
    idleTimeout: 0,
    async fetch(request) {
      asked.push(request.method);
      if (request.method === "PUT") return new Response(null, { headers: { etag: '"1"' } });
      return new Promise<Response>(() => {});
    },
  });
  silent.unref();
  afterAll(() => silent.stop(true));
  useObjectStorage({ "storage.endpoint": `http://127.0.0.1:${silent.port}` });
  beforeEach(async () => {
    asked.length = 0;
    await sql`DELETE FROM files.content_deletions`;
  });
  const answerMs = 250;
  const impatient: ContentStore = { file: (key) => contentStore.file(key), answerMs };

  test("the limit lies between a slow answer and the end of the request", () => {
    expect(ANSWER_MS).toBeGreaterThan(15_000);
    expect(ANSWER_MS).toBeLessThanOrEqual(60_000);
    expect(contentStore.answerMs ?? ANSWER_MS).toBe(ANSWER_MS);
  });

  test("a download, whole or in part, ends with a message", async () => {
    const { caller, storage } = await setUp();
    const { id } = await versionOf(storage, 3);
    // Without a signal of the caller too, as for somebody who waits patiently.
    const { signal: _, ...alone } = caller;
    for (const reader of [caller, alone])
      for (const range of [
        { start: 0, endExclusive: 3 },
        { start: 1, endExclusive: 2 },
      ]) {
        const opened = await openFile(reader, id, impatient);
        if (!opened.ok) throw new Error("Opening failed");
        expect(await opened.data.read(range)).toMatchObject({ ok: false, error: { code: "CONTENT_UNAVAILABLE", status: 503 } });
      }
    expect(asked).toEqual(["GET", "GET", "GET", "GET"]);
  });

  test("an upload and a replacement that arrived completely end with a message, and leave a note", async () => {
    const { owner, caller, storage } = await setUp();
    const { id, version } = await versionOf(storage, 3);
    const refused = { ok: false, error: { code: "STORE_UNAVAILABLE", status: 503 } };
    expect(await createFileIn(caller, storage, { name: "b.txt" }, incomingOf("two"), impatient)).toMatchObject(refused);
    expect(await replaceFileIn(caller, id, { version }, incomingOf("two"), impatient)).toMatchObject(refused);
    expect(asked).toEqual(["PUT", "HEAD", "PUT", "HEAD"]);
    expect(await namesIn(owner, storage)).toEqual(["a.txt"]);
    expect(new Set((await queued()).map((note) => note.content_id)).size).toBe(2);
  });

  test("a deletion counts as failed and is tried again", async () => {
    await sql`INSERT INTO files.content_deletions (content_id, due_at) VALUES (gen_random_uuid(), now())`;
    expect(await sweep(impatient)).toEqual({ deleted: 0, kept: 0, failed: 1 });
    expect(asked).toEqual(["DELETE"]);
    expect(await queued()).toMatchObject([{ attempts: 1, last_error: "TimeoutError" }]);
  });
});

suite("A download in pieces", () => {
  // An object storage with one content, which can fail or fall silent in the middle of a later piece.
  const content = pattern(5 * PIECE_BYTES + 5);
  const asked: [number, number][] = [];
  let later: "comes" | "fails" | "falls silent" = "comes";
  const source = Bun.serve({
    port: 0,
    idleTimeout: 0,
    fetch(request) {
      const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(request.headers.get("range") ?? "") ?? [];
      const [start, endExclusive] = [Number(from), Number(to) + 1];
      asked.push([start, endExclusive]);
      const first = asked.length === 1;
      if (!first && later === "fails") return new Response(null, { status: 500 });
      const bytes = content.slice(start, endExclusive);
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (!first && later === "falls silent") {
            controller.enqueue(bytes.subarray(0, 1000));
            await new Promise((resolve) => request.signal.addEventListener("abort", resolve, { once: true }));
          } else controller.enqueue(bytes);
          controller.close();
        },
      });
      const headers = { "content-range": `bytes ${from}-${to}/${content.length}`, "content-length": String(bytes.length) };
      return new Response(body, { status: 206, headers });
    },
  });
  source.unref();
  afterAll(() => source.stop(true));
  useObjectStorage({ "storage.endpoint": `http://127.0.0.1:${source.port}` });
  beforeEach(() => {
    asked.length = 0;
    later = "comes";
  });
  const stored = async (size = content.length) => {
    const { owner, caller, storage } = await setUp();
    return { owner, caller, ...(await versionOf(storage, size)) };
  };
  const reading = async (caller: StorageCaller, id: string, contents: ContentStore, range = { start: 0, endExclusive: content.length }) => {
    const opened = await openFile(caller, id, contents);
    const read = opened.ok && (await opened.data.read(range));
    if (!read || !read.ok) throw new Error("Reading failed");
    return read.data;
  };
  const settled = async () => {
    for (let round = 0; source.pendingRequests > 0 && round < 100; round++) await Bun.sleep(20);
    return source.pendingRequests;
  };

  test("asks for every byte once, and for none too much", async () => {
    const { owner, id } = await stored();
    const piece = PIECE_BYTES;
    const cases: [string | undefined, [number, number][]][] = [
      [undefined, Array.from({ length: 6 }, (_, index) => [index * piece, Math.min((index + 1) * piece, content.length)])],
      [`bytes=0-${piece - 1}`, [[0, piece]]],
      [`bytes=7-${piece + 6}`, [[7, piece + 7]]],
      [
        `bytes=7-${piece + 7}`,
        [
          [7, piece + 7],
          [piece + 7, piece + 8],
        ],
      ],
      ["bytes=-1", [[content.length - 1, content.length]]],
    ];
    for (const [range, expected] of cases) {
      asked.length = 0;
      const answer = await download(owner, id, range ? { range } : {});
      const { status } = answer;
      const got = await answer.bytes();
      const [start, end] = [expected[0]![0], expected.at(-1)![1]];
      expect({
        range,
        status,
        asked: asked.toSorted(([a], [b]) => a - b),
        same: Bun.hash(got) === Bun.hash(content.subarray(start, end)),
      }).toEqual({
        range,
        status: range ? 206 : 200,
        asked: expected,
        same: true,
      });
    }
    asked.length = 0;
    await request(owner, `/entries/${id}/content`, { method: "HEAD" });
    const empty = await stored(0);
    expect(await (await download(empty.owner, empty.id)).text()).toBe("");
    expect(asked).toEqual([]);
  });

  test("a person may take longer than every limit, and no request to the object storage waits for them", async () => {
    const { caller, id } = await stored();
    // The limits of the platform for a request, which start at a minute, are here as short as the one of Files.
    const limit = 1_000;
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const minute = spyOn(AbortSignal, "timeout").mockImplementation((ms) => timeout(ms >= 60_000 ? limit : ms));
    try {
      const reader = (await reading(caller, id, { file: (key) => contentStore.file(key), answerMs: limit })).getReader();
      const parts: Uint8Array[] = [];
      for (;;) {
        expect(await settled()).toBe(0);
        // Only so many pieces are there before the person wants them.
        expect(asked.length).toBeLessThanOrEqual(parts.length + PIECES_AHEAD);
        // fixed wait: the person takes longer for each piece than any request may last.
        await Bun.sleep(1.2 * limit);
        const next = await reader.read();
        if (next.done) break;
        parts.push(next.value);
      }
      expect(Bun.hash(Buffer.concat(parts))).toBe(Bun.hash(content));
    } finally {
      minute.mockRestore();
    }
  });

  test("a person who goes ends the requests for the next pieces", async () => {
    const { caller, id } = await stored();
    later = "falls silent";
    const reader = (await reading(caller, id, contentStore)).getReader();
    await reader.read();
    for (let round = 0; asked.length < 1 + PIECES_AHEAD && round < 100; round++) await Bun.sleep(20);
    expect(source.pendingRequests).toBe(PIECES_AHEAD);
    await reader.cancel();
    expect({ left: await settled(), asked: asked.length }).toEqual({ left: 0, asked: 1 + PIECES_AHEAD });
  });

  test("an object storage that falls silent in the middle ends the download within the limit", async () => {
    const { caller, id } = await stored();
    later = "falls silent";
    const reader = (await reading(caller, id, { file: (key) => contentStore.file(key), answerMs: 500 })).getReader();
    expect((await reader.read()).value?.byteLength).toBe(PIECE_BYTES);
    await expect(reader.read()).rejects.toThrow("Object storage did not answer in time.");
    expect(await settled()).toBe(0);
  });

  test("a part of a file never looks like the whole", async () => {
    const { owner, id } = await stored();
    later = "fails";
    const server = listen();
    try {
      const answer = await fetch(new URL(`/api/files/entries/${id}/content`, server.url), { headers: owner.headers });
      expect(answer.status).toBe(200);
      await expect(answer.bytes()).rejects.toThrow();
    } finally {
      await server.stop(true);
    }
  });
});

suite("Connections to an object storage that never answers", () => {
  // It accepts every connection and says nothing, except for the methods in `answered`.
  const open = new Set<unknown>();
  const answered = new Set<string>();
  const asked: string[] = [];
  let heard = () => {};
  const silent = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open: (socket) => void open.add(socket),
      close: (socket) => void open.delete(socket),
      data(socket, data) {
        const method = /^([A-Z]+) \//.exec(data.toString("latin1"))?.[1];
        if (!method) return;
        asked.push(method);
        if (answered.has(method)) socket.end('HTTP/1.1 200 OK\r\nETag: "1"\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
        else heard();
      },
    },
  });
  silent.unref();
  afterAll(() => silent.stop(true));
  useObjectStorage({ "storage.endpoint": `http://127.0.0.1:${silent.port}` });
  const closed = async () => {
    for (let round = 0; open.size > 0 && round < 100; round++) await Bun.sleep(20);
    return open.size;
  };

  test("none is left when the wait ends, after the limit and after the sender has gone", async () => {
    const { caller, storage } = await setUp();
    const [id, version] = [crypto.randomUUID(), crypto.randomUUID()];
    await sql`
      WITH entry AS (
        INSERT INTO files.entries (id, storage_id, parent_id, name, version_id)
        VALUES (${id}::uuid, ${storage}::uuid, ${storage}::uuid, 'a.txt', ${version}::uuid)
      )
      INSERT INTO files.versions (entry_id, id, content_id, size, fingerprint) VALUES (${id}::uuid, ${version}::uuid, gen_random_uuid(), 3, sha256(''))`;
    type Run = (as: StorageCaller, contents: ContentStore) => Promise<unknown>;
    const read =
      (range: { start: number; endExclusive: number }): Run =>
      async (as, contents) => {
        const opened = await openFile(as, id, contents);
        return opened.ok ? opened.data.read(range) : opened;
      };
    const create: Run = (as, contents) => createFileIn(as, storage, { name: "b.txt" }, incomingOf("two"), contents);
    const replace: Run = (as, contents) => replaceFileIn(as, id, { version }, incomingOf("two"), contents);
    const requests: { name: string; method: string; run: Run }[] = [
      { name: "a download", method: "GET", run: read({ start: 0, endExclusive: 3 }) },
      { name: "a part of a file", method: "GET", run: read({ start: 1, endExclusive: 2 }) },
      { name: "the bytes of an upload", method: "PUT", run: create },
      { name: "the bytes of a replacement", method: "PUT", run: replace },
      { name: "the size after an upload", method: "HEAD", run: create },
      { name: "the size after a replacement", method: "HEAD", run: replace },
    ];
    // The platform limits the sending of bytes itself, with a minute. Here that minute is as short as the limit of Files.
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const minute = spyOn(AbortSignal, "timeout").mockImplementation((ms) => timeout(ms >= 60_000 ? ms / 240 : ms));
    try {
      for (const { name, method, run } of requests)
        for (const end of ["the limit", "the sender"]) {
          answered.clear();
          if (method === "HEAD") answered.add("PUT");
          asked.length = 0;
          const abort = new AbortController();
          let during = 0;
          heard = () => {
            during = open.size;
            if (end === "the sender") abort.abort();
          };
          const result = await run(
            { ...caller, signal: abort.signal },
            { file: (key) => contentStore.file(key), answerMs: end === "the limit" ? 250 : 60_000 },
          );
          expect({ name, end, result, method: asked.at(-1), during: during > 0, left: await closed() }).toMatchObject({
            name,
            end,
            result: { ok: false },
            method,
            during: true,
            left: 0,
          });
        }
      // More than the 256 requests that one process can have open: with those left over, nothing else would get out.
      asked.length = 0;
      heard = () => {};
      await sql`DELETE FROM files.content_deletions`;
      await sql`INSERT INTO files.content_deletions (content_id, due_at) SELECT gen_random_uuid(), now() FROM generate_series(1, 300)`;
      const contents = { file: (key: string) => contentStore.file(key), answerMs: 100 };
      expect(await sweep(contents)).toEqual({ deleted: 0, kept: 0, failed: 300 });
      expect(asked).toEqual(Array(300).fill("DELETE"));
      expect(await closed()).toBe(0);
    } finally {
      minute.mockRestore();
    }
  });
});
