import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "@k2b/cloud";
import type { AuthContext } from "@k2b/cloud/server";
import { Hono } from "hono";
import { hc } from "hono/client";
import { z } from "zod";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import type { CloudCliContext, CloudCliFlags } from "../../../src/cli";
import serviceAccounts from "../../../src/cli/service-accounts";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("notice_boards");
  afterAll(() => database.drop());
}
await import("../../../../../scripts/fixtures/authorization-preload");
const { mountExample, ORIGIN, person, programOf, headersOf, share, useExampleApp } = await import("./cloud");
const { api } = await import("../src/api");
const { listBoards } = await import("../src/boards");
type Person = Awaited<ReturnType<typeof person>>;

const LEVELS = ["read", "write", "admin"] as const;
const Board = z.object({ id: z.uuid(), title: z.string(), notice: z.string(), writtenBy: z.string() });
const Made = z.object({ id: z.uuid() });
const Account = z.object({
  id: z.uuid(),
  name: z.string(),
  level: z.enum(LEVELS).nullable(),
  key: z.object({ id: z.uuid(), state: z.string(), expiresAt: z.string().nullable(), lastUsedAt: z.string().nullable() }).nullable(),
  managedBy: z.object({ appId: z.string() }).nullable(),
});
const Created = z.object({ account: Account, key: z.object({ id: z.uuid(), token: z.string() }) });

suiteFor(
  "database",
  "valkey",
  "nats",
)("the notice boards example", () => {
  useExampleApp();
  const { fetch, send } = mountExample(new Hono<AuthContext>().route("/api/notice-boards", api));
  let manager: Person;
  let editor: Person;
  beforeAll(async () => {
    manager = await person("Anna Muster");
    editor = await person("Ben Beispiel");
  });
  const answered = async <T>(schema: z.ZodType<T>, response: Response, status = 200): Promise<T> => {
    const body = await response.json();
    expect({ status: response.status, body }).toMatchObject({ status });
    return schema.parse(body);
  };
  const board = async (title: string) => {
    const made = await answered(Made, await send(manager.session, "POST", "/api/notice-boards/boards", { title }), 201);
    await share(made.id, editor, "write");
    return made;
  };
  const accountsAt = (boardId: string) => `/api/notice-boards/_cloud/service-accounts/board/${boardId}`;
  const create = async (boardId: string, name: string, level: (typeof LEVELS)[number]) =>
    answered(Created, await send(manager.session, "POST", accountsAt(boardId), { name, level, key: { expiresAt: null } }), 201);
  const list = async (boardId: string) =>
    (await answered(z.object({ items: z.array(Account) }), await send(manager.session, "GET", accountsAt(boardId)))).items;
  /** What this key can do at a board: read it, write its notice, delete it. */
  const reach = async (token: string, boardId: string) => {
    const read = await send({ bearer: token }, "GET", `/api/notice-boards/boards/${boardId}`);
    const write = await send({ bearer: token }, "PUT", `/api/notice-boards/boards/${boardId}/notice`, { notice: "From a program" });
    return [read.status, write.status];
  };
  /** Remembers the grants at a board. `left()` says later what the database still has of the board and of them. */
  const traces = async (boardId: string) => {
    const grants = await sql<{ id: string }[]>`SELECT access_id AS id FROM notice_boards.board_access WHERE board_id = ${boardId}::uuid`;
    expect(grants.length).toBeGreaterThan(2);
    const left = async () => {
      const [row] = await sql<{ boards: number; accounts: number; grants: number }[]>`SELECT
        (SELECT count(*)::int FROM notice_boards.boards WHERE id = ${boardId}::uuid) AS boards,
        (SELECT count(*)::int FROM auth.service_accounts WHERE owned_by_type = 'notice-boards.board' AND owned_by_id = ${boardId}) AS accounts,
        (SELECT count(*)::int FROM auth.access WHERE id IN ${sql(grants.map(({ id }) => id))}) AS grants`;
      return row;
    };
    return { left };
  };
  const nothing = { boards: 0, accounts: 0, grants: 0 };

  test("a key reaches exactly the board it was created at, each with its own account and its own level", async () => {
    const [kitchen, workshop] = [await board("Kitchen"), await board("Workshop")];
    const reader = await create(kitchen.id, "Wall screen", "read");
    const writer = await create(kitchen.id, "Website form", "write");
    const other = await create(workshop.id, "Website form", "admin");

    expect(await reach(reader.key.token, kitchen.id)).toEqual([200, 403]);
    expect(await reach(writer.key.token, kitchen.id)).toEqual([200, 200]);
    expect(await reach(other.key.token, workshop.id)).toEqual([200, 200]);
    for (const { key } of [reader, writer]) expect(await reach(key.token, workshop.id)).toEqual([404, 404]);
    expect(await reach(other.key.token, kitchen.id)).toEqual([404, 404]);

    // What a program writes carries the name of its own account.
    const written = await send(manager.session, "GET", `/api/notice-boards/boards/${kitchen.id}`);
    expect(await answered(Board, written)).toMatchObject({ notice: "From a program", writtenBy: "Website form" });
    expect(new Set([reader, writer, other].map(({ account }) => account.id)).size).toBe(3);
    const known = await list(kitchen.id);
    expect(known.map(({ name, level }) => [name, level]).sort()).toEqual([
      ["Board helper", "write"],
      ["Wall screen", "read"],
      ["Website form", "write"],
    ]);
    // Only a manager deletes a board, and no key of another board does.
    expect((await send({ bearer: writer.key.token }, "DELETE", `/api/notice-boards/boards/${kitchen.id}`)).status).toBe(403);
    expect((await send({ bearer: other.key.token }, "DELETE", `/api/notice-boards/boards/${kitchen.id}`)).status).toBe(404);
  });

  test("the account that the app keeps itself is shown and stays as the app wants it", async () => {
    const { id } = await board("Reception");
    const helper = (await list(id)).find(({ name }) => name === "Board helper");
    if (!helper) throw new Error("The account of the app is missing");
    expect(helper).toMatchObject({ key: null, managedBy: { appId: "notice-boards" } });
    const path = `${accountsAt(id)}/${helper.id}`;
    for (const [method, at, body] of [
      ["PATCH", path, { name: "Mine now" }],
      ["DELETE", path, undefined],
      ["POST", `${path}/key`, { expiresAt: null }],
    ] as const) {
      const refused = await send(manager.session, method, at, body);
      expect(z.object({ code: z.string() }).parse(await refused.json()).code).toBe("SERVICE_ACCOUNT_MANAGED");
    }
  });

  test("an editor, a stranger and a key see and change no accounts", async () => {
    const { id } = await board("Garden");
    const { account, key } = await create(id, "Import", "admin");
    const stranger = await person("Pia Probe");
    const asked = [
      ["GET", accountsAt(id), undefined],
      ["POST", accountsAt(id), { name: "Mine", level: "read", key: null }],
      ["PATCH", `${accountsAt(id)}/${account.id}`, { level: "read" }],
      ["DELETE", `${accountsAt(id)}/${account.id}`, undefined],
    ] as const;
    for (const [credential, status] of [
      [editor.session, 403],
      [stranger.session, 404],
      [{ bearer: key.token }, 403],
      [null, 401],
    ] as const)
      for (const [method, path, body] of asked)
        expect({ method, status: (await send(credential, method, path, body)).status }).toEqual({ method, status });
    expect((await list(id)).map(({ name }) => name).sort()).toEqual(["Board helper", "Import"]);
  });

  test("deleting the board ends every account of it, and no account of another board", async () => {
    const [gone, kept] = [await board("Summer party"), await board("Winter party")];
    const ended = await create(gone.id, "Guest list", "write");
    const works = await create(kept.id, "Guest list", "write");
    const { left } = await traces(gone.id);
    expect((await send(manager.session, "DELETE", `/api/notice-boards/boards/${gone.id}`)).status).toBe(200);
    expect(await left()).toEqual(nothing);
    expect(await reach(ended.key.token, gone.id)).toEqual([401, 401]);
    expect(await reach(works.key.token, kept.id)).toEqual([200, 200]);
    expect((await send(manager.session, "GET", accountsAt(gone.id))).status).toBe(404);
  });

  // The deletion waits for the account, the change of the account for the third request, and that one for the deletion.
  // PostgreSQL looks for such a circle once, a second after a request begins to wait. The change of the account has looked
  // before there is one, so the third request finds it, although it does nothing but wait for the board.
  test.each([
    ["changes the notice", "PUT", "/notice", { notice: "Closed on Monday" }],
    ["deletes the board too", "DELETE", "", undefined],
  ] as const)("three changes that block each other are answered with try again, the third one %s", async (_, method, path, body) => {
    const { id } = await board("Crossroads");
    const { account } = await create(id, "Website form", "read");
    const { left } = await traces(id);
    const at = `/api/notice-boards/boards/${id}`;
    const asked: Promise<Response>[] = [];
    const allWait = async (seconds: number) => {
      const deadline = performance.now() + 10_000;
      for (;;) {
        const [row] = await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock' AND clock_timestamp() - query_start > ${`${seconds}s`}::interval
          AND (${seconds}::float8 = 0 OR wait_event <> 'advisory')`;
        if (row?.count === asked.length) return;
        if (performance.now() > deadline) throw new Error(`${row?.count} of ${asked.length} requests wait for the board`);
        await Bun.sleep(10);
      }
    };
    const holder = await sql.reserve();
    try {
      // The change of the account has asked its first question and stops here, before it holds the account.
      await holder`SELECT pg_advisory_lock(hashtextextended('auth.service_accounts.change:' || lower(${account.id}), 0))`;
      asked.push(send(manager.session, "PATCH", `${accountsAt(id)}/${account.id}`, { level: "write" }));
      await allWait(0);
      await holder`BEGIN`;
      await holder`SELECT id FROM notice_boards.boards WHERE id = ${id}::uuid FOR UPDATE`;
      for (const [verb, to, sent] of [
        ["DELETE", at, undefined],
        [method, `${at}${path}`, body],
      ] as const) {
        asked.push(send(manager.session, verb, to, sent));
        await allWait(0);
      }
      // It goes on, holds the account and waits for the board behind the other two.
      await holder`SELECT pg_advisory_unlock_all()`;
      await allWait(1.2);
    } finally {
      await holder`ROLLBACK`;
      await holder`SELECT pg_advisory_unlock_all()`;
      holder.release();
    }
    const answers = await Promise.all(asked);
    const changed = answers[0]!;
    expect([200, 404, 409]).toContain(changed.status);
    if (changed.status === 200) expect(await changed.json()).toMatchObject({ id: account.id, level: "write" });
    const refused = answers.filter(({ status }) => status !== 200 && status !== 404);
    expect(refused.length).toBeGreaterThan(0);
    for (const answer of refused) {
      expect(answer.status).toBe(409);
      expect(await answer.json()).toMatchObject({ code: "CONFLICT", retryable: true });
    }
    // Nothing was saved for them, so a second try works.
    expect([200, 404]).toContain((await send(manager.session, "DELETE", at)).status);
    expect(await left()).toEqual(nothing);
  });

  test("a board that is deleted with its ID in capitals ends its accounts too, also at another board", async () => {
    const [gone, kept] = [await board("Summer party"), await board("Winter party")];
    const { account, key } = await create(gone.id, "Guest list", "write");
    await share(kept.id, { serviceAccountId: account.id }, "write");
    expect(await reach(key.token, kept.id)).toEqual([200, 200]);
    // PostgreSQL finds the board under both spellings.
    const capitals = `/api/notice-boards/boards/${gone.id.toUpperCase()}`;
    const shown = await answered(Board, await send(manager.session, "GET", capitals));
    expect((await send(manager.session, "DELETE", capitals)).status).toBe(200);
    for (const { id } of [gone, kept]) expect(await reach(key.token, id)).toEqual([401, 401]);
    expect(
      await sql`SELECT name FROM auth.service_accounts WHERE owned_by_type = 'notice-boards.board' AND owned_by_id = ${gone.id}`,
    ).toHaveLength(0);
    // The section asks for the accounts with the ID of this answer.
    expect(shown.id).toBe(gone.id);
  });

  test("the list of boards names only those that a person has access to", async () => {
    const { id } = await board("Rehearsal room");
    const [stranger, refused] = [await person("Pia Probe"), await person("Tom Test")];
    await share(id, refused, "none");
    const listed = async (who: Person) => (await listBoards({ type: "user", userId: who.id })).map((entry) => entry.id);
    for (const who of [manager, editor]) expect(await listed(who)).toContain(id);
    for (const who of [stranger, refused]) expect(await listed(who)).toEqual([]);
  });

  test("a program does no more than its sign-in allows, also for the person who manages the board", async () => {
    const { id } = await board("Harbour");
    const { key } = await create(id, "Wall screen", "write");
    const path = `/api/notice-boards/boards/${id}`;
    const asked = async (scope: string) => {
      const program = await programOf(manager, scope);
      const read = await send(program, "GET", path);
      const { level } = z.object({ level: z.enum(LEVELS) }).parse(await read.json());
      const write = await send(program, "PUT", `${path}/notice`, { notice: "From a program" });
      return { level, write: write.status, remove: (await send(program, "DELETE", path)).status };
    };
    expect(await asked("read write")).toEqual({ level: "write", write: 200, remove: 403 });
    expect(await asked("read")).toEqual({ level: "read", write: 403, remove: 403 });
    expect(await reach(key.token, id)).toEqual([200, 200]);
    expect(await asked("read write admin")).toEqual({ level: "admin", write: 200, remove: 200 });
    expect(await reach(key.token, id)).toEqual([401, 401]);
  });

  describe("cld service-accounts", () => {
    let folder: string;
    beforeAll(async () => {
      folder = await mkdtemp(join(tmpdir(), "notice-boards-"));
    });
    afterAll(() => rm(folder, { recursive: true, force: true }));

    /**
     * Runs the command as this person. `down` stands for a gateway that finds no running application, `scope` for a sign-in
     * with `cld login`, and `twice` for a connection that breaks before the answer: Bun then sends a deletion again.
     */
    const cld = async (
      who: Person,
      args: string[],
      flags: CloudCliFlags = {},
      { down = false, text = false, twice = false, scope }: { down?: boolean; text?: boolean; twice?: boolean; scope?: string } = {},
    ) => {
      const credential = scope ? await programOf(who, scope) : who.session;
      const printed: unknown[] = [];
      const errors: string[] = [];
      const answer = async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(String(input), ORIGIN);
        if (down && url.pathname.startsWith("/api/notice-boards/")) return new Response("<h1>Bad gateway</h1>", { status: 502 });
        const headers = new Headers(init?.headers);
        for (const [name, value] of Object.entries(headersOf(credential))) headers.set(name, value);
        if (twice && init?.method === "DELETE") await fetch(new Request(url, { ...init, headers }));
        return fetch(new Request(url, { ...init, headers }));
      };
      const ctx: CloudCliContext = {
        args,
        flags,
        options: { profile: "test", server: ORIGIN, token: "", output: text ? "text" : "json", locale: "en" },
        getDefault: async () => undefined,
        setDefault: async () => undefined,
        createApiClient: (path) => hc(new URL(path, ORIGIN).href, { fetch: Object.assign(answer, { preconnect: () => {} }) }),
        fetch: (path, init) => answer(path, init),
        readJson: async (response) => response.json(),
        print: (value = "") => void printed.push(value),
        write: async (value) => void printed.push(value),
        error: (value) => void errors.push(value),
        json: (value) => void printed.push(value),
        jsonLine: (value) => void printed.push(value),
        table: (rows) => void printed.push(...rows),
      };
      try {
        await serviceAccounts.run(ctx);
        return { printed, errors, refused: null };
      } catch (cause) {
        return { printed, errors, refused: cause instanceof Error ? cause.message : String(cause) };
      }
    };
    const TYPE = "notice-boards.board";

    test("creates, lists, changes, replaces the key and deletes, and each key works as it says", async () => {
      const [{ id }, other] = [await board("Command line"), await board("Another board")];
      const file = join(folder, "form.key");
      const added = await cld(manager, ["add", TYPE, id], { name: "Website form", level: "read", expires: "30d", out: file });
      expect(added.refused).toBeNull();
      const { account } = z.object({ account: Account }).parse(added.printed[0]);
      const first = (await readFile(file, "utf8")).trim();
      expect((await stat(file)).mode & 0o777).toBe(0o600);
      expect(JSON.stringify([added.printed, added.errors])).not.toContain(first);
      expect(await reach(first, id)).toEqual([200, 403]);

      expect((await cld(manager, ["set", TYPE, id, account.id], { level: "write" })).refused).toBeNull();
      expect(await reach(first, id)).toEqual([200, 200]);

      const replaced = await cld(manager, ["replace-key", TYPE, id, account.id], { yes: true });
      const { key } = Created.parse(replaced.printed[0]);
      expect(await reach(first, id)).toEqual([401, 401]);
      expect(await reach(key.token, id)).toEqual([200, 200]);
      expect(await reach(key.token, other.id)).toEqual([404, 404]);

      const listed = z.object({ items: z.array(Account) }).parse((await cld(manager, ["ls", TYPE, id])).printed[0]).items;
      expect(listed.map(({ name, level }) => [name, level]).sort()).toEqual([
        ["Board helper", "write"],
        ["Website form", "write"],
      ]);
      expect(listed.find(({ name }) => name === "Website form")?.key).toMatchObject({ id: key.id, state: "active" });

      expect((await cld(manager, ["rm", TYPE, id, account.id], { yes: true })).refused).toBeNull();
      expect(await reach(key.token, id)).toEqual([401, 401]);
      expect((await list(id)).map(({ name }) => name)).toEqual(["Board helper"]);

      const again = await cld(manager, ["add", TYPE, id], { name: "Wall screen", level: "read" });
      const { token } = Created.parse(again.printed[0]).key;
      expect(await reach(token, id)).toEqual([200, 403]);
      expect((await send(manager.session, "DELETE", `/api/notice-boards/boards/${id}`)).status).toBe(200);
      expect(await reach(token, id)).toEqual([401, 401]);
    });

    test("an account ID in capitals changes, gets a new key and is deleted like the stored one", async () => {
      const { id } = await board("Capitals");
      const { account, key } = await create(id, "Website form", "read");
      const capitals = account.id.toUpperCase();
      expect(capitals).not.toBe(account.id);
      expect((await cld(manager, ["set", TYPE, id, capitals], { level: "write" })).refused).toBeNull();
      const replaced = await cld(manager, ["replace-key", TYPE, id, capitals], { yes: true });
      expect(replaced.refused).toBeNull();
      const next = Created.parse(replaced.printed[0]).key.token;
      expect([await reach(key.token, id), await reach(next, id)]).toEqual([
        [401, 401],
        [200, 200],
      ]);
      expect(await cld(manager, ["rm", TYPE, id, capitals], { yes: true })).toEqual({
        printed: [{ id: account.id, deleted: true }],
        errors: [],
        refused: null,
      });
      expect(await reach(next, id)).toEqual([401, 401]);
      expect((await list(id)).map(({ name }) => name)).toEqual(["Board helper"]);
    });

    test("a deletion whose answer is lost says that the account is gone, and never that there was none", async () => {
      const { id } = await board("Lost answer");
      for (const text of [true, false]) {
        const { account } = await create(id, "Website form", "write");
        const removed = await cld(manager, ["rm", TYPE, id, account.id], { yes: true }, { twice: true, text });
        const gone =
          "The service account is gone already. This command deleted it and the answer got lost, or somebody else deleted it at the same time.";
        expect(removed).toEqual(
          text
            ? { printed: [gone], errors: [], refused: null }
            : { printed: [{ id: account.id, deleted: true }], errors: [gone], refused: null },
        );
        expect((await cld(manager, ["rm", TYPE, id, account.id], { yes: true })).refused).toBe(
          `This object has no service account with the ID "${account.id}".`,
        );
      }
      expect((await list(id)).map(({ name }) => name)).toEqual(["Board helper"]);
    });

    test("an ordinary sign-in reads which one the command needs, and that one works", async () => {
      const { id } = await board("Sign-in");
      const { account } = await create(id, "Website form", "write");
      const ordinary = "openid profile email offline_access read write";
      const words = `This sign-in cannot manage service accounts, because it does not have the scope "admin". If you manage the object, sign in with: cld login test --scope '${ordinary} admin'`;
      for (const who of [manager, editor])
        for (const [args, flags] of [
          [["ls", TYPE, id], {}],
          [["add", TYPE, id], { name: "Mine", level: "read" }],
          [["set", TYPE, id, account.id], { level: "read" }],
          [["replace-key", TYPE, id, account.id], { yes: true }],
          [["rm", TYPE, id, account.id], { yes: true }],
        ] as const)
          expect((await cld(who, [...args], { ...flags }, { scope: ordinary })).refused).toBe(words);
      expect((await cld(editor, ["ls", TYPE, id], {}, { scope: `${ordinary} admin` })).refused).toBe(
        "Only people who manage this object can see and change its service accounts.",
      );
      expect((await cld(manager, ["rm", TYPE, id, account.id], { yes: true }, { scope: `${ordinary} admin` })).refused).toBeNull();
    });

    test("says what is wrong: no right, no such type, a type without accounts, an app that does not answer", async () => {
      const { id } = await board("Refusals");
      const { account } = await create(id, "Website form", "write");
      const onlyManagers = "Only people who manage this object can see and change its service accounts.";
      expect((await cld(editor, ["ls", TYPE, id])).refused).toBe(onlyManagers);
      expect((await cld(editor, ["add", TYPE, id], { name: "Mine", level: "read", out: join(folder, "never.key") })).refused).toBe(
        onlyManagers,
      );
      expect(await stat(join(folder, "never.key")).catch(() => "no file")).toBe("no file");
      expect((await cld(editor, ["replace-key", TYPE, id, account.id], { yes: true })).refused).toBe(onlyManagers);
      expect((await cld(editor, ["rm", TYPE, id, account.id], { yes: true })).refused).toBe(onlyManagers);
      expect((await cld(manager, ["ls", "notice-boards.shelf", id])).refused).toContain(
        'No running application has the type "notice-boards.shelf"',
      );
      expect((await cld(manager, ["ls", "not-installed.book", "42"])).refused).toContain(
        'No running application has the type "not-installed.book"',
      );
      expect((await cld(manager, ["ls", "notice-boards.note", "1"])).refused).toBe(
        'Objects of the type "notice-boards.note" cannot have service accounts.',
      );
      const over =
        'The key would have ended already. Give --expires a later end: a number of days such as "90d", a date such as "2027-06-30", or "never".';
      for (const expires of ["2020-01-01", "0d"]) {
        expect((await cld(manager, ["add", TYPE, id], { name: "Late", level: "read", expires })).refused).toBe(over);
        expect((await cld(manager, ["replace-key", TYPE, id, account.id], { yes: true, expires })).refused).toBe(over);
      }
      expect((await cld(manager, ["ls", TYPE, id], {}, { down: true })).refused).toBe(
        `The application of "${TYPE}" does not answer at the moment. Try again shortly.`,
      );
      const helper = (await list(id)).find(({ managedBy }) => managedBy);
      expect((await cld(manager, ["rm", TYPE, id, helper?.id ?? ""], { yes: true })).refused).toBe(
        "Cloud or the application takes care of this service account, so it cannot be changed here.",
      );
      expect(await list(id)).toHaveLength(2);
    });
  });
});
