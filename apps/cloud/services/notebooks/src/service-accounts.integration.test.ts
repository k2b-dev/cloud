import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "@k2b/cloud";
import { serviceAccounts } from "@k2b/cloud/services";
import { useRegisteredTestApp } from "@k2b/cloud/services/identity/application.test-fixture";
import { inLockOrder } from "../../../../../scripts/fixtures/lock-order";
import { suiteFor } from "../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../scripts/fixtures/test-short-id";
import "../../../../../scripts/fixtures/authorization-preload";
import { installFirstPartyModules } from "../../../cli/test/fixtures/first-party";
import { notebooksService } from "./service";
import { readableNotebookPrincipals } from "./service/access";
import { resolveNoteQuery } from "./service/note-query";
import {
  type Ask,
  accountsAt,
  accountWorld,
  type Level,
  must,
  type Notebook,
  type Person,
  type Program,
  type Sort,
} from "./service-accounts.test-fixture";

const suite = suiteFor("database", "nats", "valkey");
setDefaultTimeout(120_000);

suite("What service accounts reach in Notebooks", () => {
  useRegisteredTestApp("notebooks");
  const world = accountWorld();
  const word = `Ledger${crypto.randomUUID().slice(0, 8)}`;
  let anna: Person;
  let bea: Person;
  /** Home and Away get the level under test. Everybody reads Public, everybody edits Common, only Anna reaches Shut. */
  let books: Record<"home" | "away" | "open" | "common" | "shut", Notebook>;

  beforeAll(async () => {
    await world.open();
    anna = await world.addPerson("Anna");
    bea = await world.addPerson("Bea");
    const add = (name: string) => world.addNotebook(anna, `${name} ${word}`, word);
    books = {
      home: await add("Home"),
      away: await add("Away"),
      open: await add("Public"),
      common: await add("Common"),
      shut: await add("Shut"),
    };
    for (const [book, permission] of [
      [books.open, "read"],
      [books.common, "write"],
    ] as const)
      expect((await anna.api(`/${book.shortId}/access`, "POST", { principal: { type: "public" }, permission })).status).toBe(200);
    const all = Object.values(books);
    for (const from of all)
      for (const to of all)
        if (from !== to)
          await sql`INSERT INTO notebooks.note_links (source_note_id, target_note_id) VALUES (${from.noteId}::uuid, ${to.noteId}::uuid) ON CONFLICT DO NOTHING`;
  });
  afterAll(() => world.close());

  /** The notebooks that an answer gives away, by the name or the title of a page, or the status of a refusal. */
  const named = (value: unknown) => {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    return Object.values(books)
      .filter(({ name }) => text.includes(name))
      .map(({ name }) => name.split(" ")[0])
      .join(" ");
  };
  const ask = async (program: Program, path: string) => {
    if (!program.api) return "no key";
    const response = await program.api(path);
    const text = await response.text();
    return response.status === 200 ? named(text) : `${response.status} ${named(text)}`.trim();
  };
  const total = async (program: Program, path: string) => {
    if (!program.api) return "no key";
    const body = (await (await program.api(path)).json()) as { pagination: { total: number } };
    return body.pagination.total;
  };
  const run = async (program: Program, name: string, input: unknown) => {
    const result = await program.run("queries", name, input);
    return result.ok ? named(result.text) : `${result.status} ${named(result.text)}`.trim();
  };
  const queryIn = async (program: Program, book: Notebook) => {
    const { account } = program;
    const result = await resolveNoteQuery({
      userId: account.access === "owner" ? anna.id : null,
      serviceAccountId: account.access === "owner" ? null : account.id,
      notebookId: book.id,
      notebookShortId: book.shortId,
      noteId: book.noteId,
      query: {
        source: "notes",
        scope: "notebook",
        match: "all",
        where: [],
        sort: { field: "$title", direction: "asc" },
        columns: ["$title"],
        limit: 25,
        line: 1,
      },
    } as Parameters<typeof resolveNoteQuery>[0]);
    return named(result);
  };
  const lists = async (program: Program) => {
    const { home, shut } = books;
    const everyNote = Object.values(books)
      .map(({ note }) => note)
      .join(",");
    return {
      "the notebooks": await ask(program, `/?q=${word}`),
      "how many notebooks": await total(program, `/?q=${word}`),
      search: await ask(program, `/search?q=${word}`),
      "how many hits": await total(program, `/search?q=${word}`),
      activity: await ask(program, "/overview/activity?limit=100"),
      backlinks: await ask(program, `/${home.shortId}/notes/${home.note}/backlinks`),
      "linked notes": await ask(program, `/${home.shortId}/notes/${home.note}/links?ids=${everyNote}`),
      graph: await ask(program, `/${home.shortId}/graph`),
      "a closed notebook": await ask(program, `/${shut.shortId}`),
      "a closed page": await ask(program, `/notes/${shut.note}`),
      "the PDF of a closed page": program.api
        ? await program
            .api(`/${shut.shortId}/notes/${shut.note}/pdf`, "POST", { markdown: "# Shut" })
            .then(async (response) => `${response.status} ${named(await response.text())}`.trim())
        : "no key",
      "a query at home": await queryIn(program, home),
      "a query in a closed notebook": await queryIn(program, shut),
      "capability notebook.list": await run(program, "notebook.list", { query: word }),
      "capability notebook.search": await run(program, "notebook.search", { query: word, tags: [], limit: 20 }),
      "capability note.search": await run(program, "note.search", { query: word, tags: [], limit: 20 }),
      "capability note.links": await run(program, "note.links", { noteId: home.note, direction: "all" }),
      "capability note.read of a closed page": await run(program, "note.read", { id: shut.note }),
    };
  };
  /** What people without an entry of their own get, and what an entry at Home and Away adds. */
  const expected = (sort: Sort, level: Level | "none") => {
    const code = sort === "Code";
    const reads = level !== "none";
    const across = reads ? "Home Away Public Common" : "Public Common";
    const linked = "Away Public Common";
    const http = <T>(answer: T) => (code ? "no key" : answer);
    return {
      "the notebooks": http(across),
      "how many notebooks": http(reads ? 4 : 2),
      search: http(across),
      "how many hits": http(reads ? 4 : 2),
      activity: http(across),
      backlinks: http(reads ? linked : "403"),
      "linked notes": http(reads ? linked : "403"),
      graph: http(reads ? "Home" : "403"),
      "a closed notebook": http("403"),
      "a closed page": http("403"),
      "the PDF of a closed page": http("403"),
      "a query at home": reads ? "Home" : "",
      "a query in a closed notebook": "",
      "capability notebook.list": across,
      "capability notebook.search": across,
      "capability note.search": across,
      "capability note.links": reads ? linked : "404",
      "capability note.read of a closed page": "404",
    };
  };

  const own: Sort[] = ["own", "of a notebook", "of the organization", "Code"];
  const levels: (Level | "none")[] = ["none", "read", "write"];
  for (const sort of own)
    test(`an account ${sort} finds what was shared with it and what is public, and nothing else`, async () => {
      for (const level of levels) {
        const account = await world.addAccount(sort, { person: anna, notebook: books.home });
        if (level !== "none")
          for (const book of [books.home, books.away]) expect((await world.share(anna, book, account.id, level)).status).toBe(200);
        // A sign-in that only reads sees the same: what it may read does not depend on what it may change.
        // Code has no key, so each of its calls names a limit.
        for (const scopes of [...(sort === "Code" ? [] : [null]), ["notebooks:read"], ["read"], ["read", "write"]])
          expect({ level, scopes, ...(await lists(await world.signIn(account, anna, scopes))) }).toEqual({
            level,
            scopes,
            ...expected(sort, level),
          });
      }
    });

  test("a program with all rights of Anna finds what she finds, also with a sign-in that only reads", async () => {
    const account = await world.addAccount("owner", { person: anna, notebook: books.home });
    for (const scopes of [null, ["notebooks:read"]]) {
      const program = await world.signIn(account, anna, scopes);
      expect(await lists(program)).toMatchObject({
        "the notebooks": "Home Away Public Common Shut",
        "how many notebooks": 5,
        search: "Home Away Public Common Shut",
        backlinks: "Away Public Common Shut",
        "a closed notebook": "Shut",
        "capability notebook.search": "Home Away Public Common Shut",
        "capability note.links": "Away Public Common Shut",
      });
    }
    const beas = await world.addAccount("owner", { person: bea, notebook: books.home });
    expect(await ask(await world.signIn(beas, bea), `/?q=${word}`)).toBe("Public Common");
  });

  test("a sign-in that does not reach Notebooks gets a refusal in every list, not an empty one", async () => {
    for (const sort of ["owner", "own", "of a notebook", "of the organization"] as const) {
      const account = await world.addAccount(sort, { person: anna, notebook: books.home });
      if (sort !== "owner") await world.share(anna, books.home, account.id, "write");
      for (const scopes of [[], ["mail:read"]]) {
        const program = await world.signIn(account, anna, scopes);
        for (const path of [
          "/",
          `/search?q=${word}`,
          "/overview/activity",
          `/${books.home.shortId}/notes/${books.home.note}/backlinks`,
          `/${books.home.shortId}/notes/${books.home.note}/links?ids=${books.away.note}`,
        ])
          expect({ sort, scopes, path, answer: await ask(program, path) }).toEqual({ sort, scopes, path, answer: "403" });
        expect(await run(program, "notebook.list", { query: word })).toBe("403");
      }
    }
  });

  test("the lower of the shared access and the sign-in counts for every change", async () => {
    const { home } = books;
    const attempt = async (program: Program, level: string) => {
      const status = async (path: string, method = "GET", body?: unknown) => (await program.api!(path, method, body)).status === 200;
      const page = await program.api!(`/${home.shortId}/notes`, "POST", { contentMd: "# Draft\n" });
      const draft = page.status === 200 ? ((await page.json()) as { id: string }).id : null;
      return {
        level,
        read: await status(`/${home.shortId}/notes/${home.note}`),
        create: draft !== null,
        edit: await status(`/${home.shortId}/notes/${home.note}/content`, "PATCH", { operations: [{ kind: "append", content: "line\n" }] }),
        manage: await status(`/${home.shortId}/access`),
      };
    };
    for (const sort of ["own", "of a notebook", "of the organization"] as const) {
      const highest = sort === "own" ? "write" : "admin";
      const account = await world.addAccount(sort, { person: anna, notebook: home });
      expect((await world.share(anna, home, account.id, highest)).status).toBe(200);
      const changes = { read: true, create: true, edit: true };
      expect(await attempt(await world.signIn(account, anna), sort)).toEqual({ level: sort, ...changes, manage: highest === "admin" });
      expect(await attempt(await world.signIn(account, anna, ["read", "write"]), sort)).toEqual({ level: sort, ...changes, manage: false });
      for (const scopes of [["notebooks:read"], ["read"]])
        expect(await attempt(await world.signIn(account, anna, scopes), sort)).toEqual({
          level: sort,
          read: true,
          create: false,
          edit: false,
          manage: false,
        });
    }
  });

  test("a sign-in that may read and write cannot delete a notebook", async () => {
    const doomed = await world.addNotebook(anna, `Doomed ${word}`);
    const program = await world.addAccount("owner", { person: anna, notebook: doomed });
    const keyed = await world.addAccount("of a notebook", { person: anna, notebook: doomed });
    expect((await world.share(anna, doomed, keyed.id, "admin")).status).toBe(200);
    for (const account of [program, keyed])
      expect((await (await world.signIn(account, anna, ["read", "write"])).api!(`/${doomed.shortId}`, "DELETE")).status).toBe(403);
    expect((await (await world.signIn(keyed, anna)).api!(`/${doomed.shortId}`, "DELETE")).status).toBe(200);
  });

  test("an account of Anna gets no further than Edit, and the account of a notebook manages only its own", async () => {
    const { home, away } = books;
    const own = await world.addAccount("own", { person: anna, notebook: home });
    expect((await world.share(anna, home, own.id, "admin")).status).toBe(400);
    const keyed = await world.addAccount("of a notebook", { person: anna, notebook: home });
    expect((await world.share(anna, away, keyed.id, "admin")).status).toBe(403);
    expect((await world.share(anna, home, keyed.id, "admin")).status).toBe(200);
  });

  test("the favorites and the recent notes of Anna stay hers, also in a public notebook that her own account reads", async () => {
    const { open } = books;
    const at = (path: string) => `/${open.shortId}${path}`;
    const favorite = at(`/notes/${open.note}/favorite`);
    expect((await anna.api(favorite, "PUT", { favorite: true })).status).toBe(200);
    const own = await world.signIn(await world.addAccount("own", { person: anna, notebook: open }), anna);
    const allRights = await world.signIn(await world.addAccount("owner", { person: anna, notebook: open }), anna);
    for (const path of [
      "/favorites",
      "/tree/list?view=favorites",
      "/tree/list?view=recents",
      "/note-list?page=1&favorite=yes&sort=title&direction=asc",
      "/workspace-state",
    ]) {
      const hers = await anna.api(at(path));
      expect({ path, status: hers.status, found: (await hers.text()).includes(open.note) }).toEqual({ path, status: 200, found: true });
      expect({ path, answer: await ask(own, at(path)) }).toEqual({ path, answer: "403" });
    }
    expect(await run(own, "recent", {})).toBe("403");
    expect((await allRights.run("queries", "recent", {})).ok).toBe(true);
    // Both read the notes of the notebook, and only Anna sees her mark on one.
    const marked = async (api: Ask) => {
      const levels = await api(at("/tree/levels?levels=:0:50"));
      const text = await levels.text();
      return { status: levels.status, note: text.includes(open.note), favorite: text.includes('"favorite":true') };
    };
    expect(await marked(anna.api)).toEqual({ status: 200, note: true, favorite: true });
    expect(await marked(own.api!)).toEqual({ status: 200, note: true, favorite: false });
  });

  test("only Anna adds her account; for Bea, who manages the notebook too, it does not exist", async () => {
    const { home } = books;
    const book = await world.addNotebook(bea, `Together ${word}`);
    const added = await bea.api(`/${book.shortId}/access`, "POST", { principal: { type: "user", userId: anna.id }, permission: "admin" });
    expect(added.status).toBe(200);
    const account = await world.addAccount("own", { person: anna, notebook: home });
    const allRights = await world.addAccount("owner", { person: anna, notebook: home });
    const refused = async (by: Person, id: string, permission: Level) => {
      const answer = await world.share(by, book, id, permission);
      return { status: answer.status, body: await answer.json() };
    };
    const unknown = await refused(bea, crypto.randomUUID(), "read");
    expect(unknown).toMatchObject({ status: 403, body: { code: "ACCOUNT_NOT_AVAILABLE" } });
    for (const id of [account.id, allRights.id])
      for (const permission of ["read", "write", "admin"] as const) expect(await refused(bea, id, permission)).toEqual(unknown);
    expect(await refused(anna, allRights.id, "read")).toMatchObject({ status: 403, body: { code: "ACCOUNT_USES_RIGHTS_OF_ITS_PERSON" } });

    expect((await world.share(anna, book, account.id, "read")).status).toBe(200);
    const entries = (await (await bea.api(`/${book.shortId}/access`)).json()) as {
      id: string;
      principal: { serviceAccountId?: string };
      serviceAccountOwnerName?: string;
    }[];
    const entry = entries.find(({ principal }) => principal.serviceAccountId === account.id);
    expect(entry?.serviceAccountOwnerName).toBe("Anna");
    // Bea can still take the entry away.
    expect((await bea.api(`/${book.shortId}/access/${entry?.id}`, "DELETE")).status).toBe(200);
    expect(await refused(bea, account.id, "read")).toEqual(unknown);
  });

  test("in the terminal too, only Anna adds her account, and Bea reads the same refusal as for an unknown ID", async () => {
    const book = await world.addNotebook(bea, `Terminal ${word}`);
    const added = await bea.api(`/${book.shortId}/access`, "POST", { principal: { type: "user", userId: anna.id }, permission: "admin" });
    expect(added.status).toBe(200);
    const account = await world.addAccount("own", { person: anna, notebook: book });
    const keys = { anna: await world.personalKey(anna, book), bea: await world.personalKey(bea, book) };
    const entry = new URL("../../../cli/src/index.ts", import.meta.url).pathname;
    const home = await mkdtemp(join(tmpdir(), "cld-notebooks-own-"));
    const server = world.serve();
    const access = async (by: keyof typeof keys, ...args: string[]) => {
      const child = Bun.spawn({
        cmd: [
          process.execPath,
          "run",
          entry,
          "--server",
          `http://127.0.0.1:${server.port}`,
          "--token",
          keys[by],
          "notebooks",
          "access",
          ...args,
        ],
        cwd: home,
        env: { ...process.env, CLD_LOCALE: "en", HOME: home, XDG_CONFIG_HOME: home },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
      const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
      return { code, out, err };
    };
    const grant = (by: keyof typeof keys, id: string) =>
      access(by, "grant", book.shortId, "--service-account", id, "--permission", "write");
    try {
      await installFirstPartyModules(home, ["notebooks"]);
      const [foreign, unknown] = [await grant("bea", account.id), await grant("bea", crypto.randomUUID())];
      expect(foreign).toEqual(unknown);
      expect(foreign.code).not.toBe(0);
      expect(foreign.err).toContain("Only the person who owns an account can add it");
      expect(await accountEntries(bea, book)).toEqual([]);

      expect(await grant("anna", account.id)).toMatchObject({ code: 0, err: "" });
      expect((await access("bea", "list", book.shortId)).out).toMatch(/OWNER[\s\S]*Backup script.*Anna.*write/);
    } finally {
      await server.stop(true);
      await rm(home, { recursive: true, force: true });
    }
  });

  test("the account of a notebook reads a second notebook that was shared with it, and no third", async () => {
    const { home, away } = books;
    const account = await world.addAccount("of a notebook", { person: anna, notebook: home });
    expect((await world.share(anna, home, account.id, "read")).status).toBe(200);
    const program = await world.signIn(account, anna);
    expect(await ask(program, `/${away.shortId}`)).toBe("403");
    expect(await ask(program, `/?q=${word}`)).toBe("Home Public Common");
    expect((await world.share(anna, away, account.id, "read")).status).toBe(200);
    expect(await ask(program, `/${away.shortId}`)).toBe("Away");
    expect(await ask(program, `/?q=${word}`)).toBe("Home Away Public Common");
    expect(await ask(program, `/${books.shut.shortId}`)).toBe("403");
  });

  type Listed = { id: string; name: string; level: string | null };
  const accountsOf = async (by: Person, notebook: Notebook) => {
    const response = await by.api(accountsAt(notebook));
    expect(response.status).toBe(200);
    return ((await response.json()) as { items: Listed[] }).items;
  };
  /** An account with a key, made as the settings of the notebook do it. */
  const createAccount = async (by: Person, notebook: Notebook, name: string, level: Level) => {
    const response = await by.api(accountsAt(notebook), "POST", { name, level, key: { expiresAt: null } });
    expect(response.status).toBe(201);
    const { account, key } = (await response.json()) as { account: { id: string }; key: { token: string } };
    world.made(account.id);
    return { id: account.id, api: world.withKey(key.token) };
  };
  type Entry = { id: string; principal: { serviceAccountId?: string }; displayName?: string };
  const accountEntries = async (by: Person, notebook: Notebook, query = "") =>
    ((await (await by.api(`/${notebook.shortId}/access${query}`)).json()) as Entry[]).filter(({ principal }) => principal.serviceAccountId);

  test("each account of a notebook has its own level there, and only a person who manages the notebook sees and changes them", async () => {
    const book = await world.addNotebook(anna, `Accounts ${word}`);
    const [ben, admin] = [await world.addPerson("Ben"), await world.addPerson("Ada", true)];
    expect(
      (await anna.api(`/${book.shortId}/access`, "POST", { principal: { type: "user", userId: ben.id }, permission: "write" })).status,
    ).toBe(200);
    const made = {
      read: await createAccount(anna, book, "Lobby screen", "read"),
      write: await createAccount(anna, book, "Import", "write"),
      admin: await createAccount(anna, book, "Backup", "admin"),
    };
    const reaches = async (api: Ask, at: Notebook) => {
      const read = await api(`/${at.shortId}`);
      const page = await api(`/${at.shortId}/notes`, "POST", { contentMd: "# Draft\n" });
      return [read.status, page.status, (await api(`/${at.shortId}/access`)).status];
    };
    expect(await reaches(made.read.api, book)).toEqual([200, 403, 403]);
    expect(await reaches(made.write.api, book)).toEqual([200, 200, 403]);
    expect(await reaches(made.admin.api, book)).toEqual([200, 200, 200]);
    for (const { api } of Object.values(made)) expect(await reaches(api, books.shut)).toEqual([403, 403, 403]);
    // An administrator of Cloud manages every notebook, as for its access.
    for (const person of [anna, admin])
      expect((await accountsOf(person, book)).map(({ name, level }) => `${name}: ${level}`).sort()).toEqual([
        "Backup: admin",
        "Import: write",
        "Lobby screen: read",
      ]);

    const path = `${accountsAt(book)}/${made.read.id}`;
    for (const [who, api, status] of [
      ["somebody with Edit", ben.api, 403],
      ["somebody without access", bea.api, 404],
      ["an account that edits", made.write.api, 403],
      ["an account that manages", made.admin.api, 403],
    ] as const)
      for (const [at, method, body] of [
        [accountsAt(book), "GET", undefined],
        [accountsAt(book), "POST", { name: "Mine", level: "read", key: null }],
        [path, "PATCH", { level: "admin" }],
        [path, "DELETE", undefined],
      ] as const)
        expect({ who, method, status: (await api(at, method, body)).status }).toEqual({ who, method, status });

    expect((await anna.api(path, "PATCH", { level: "write" })).status).toBe(200);
    expect(await reaches(made.read.api, book)).toEqual([200, 200, 403]);
    expect((await anna.api(path, "DELETE")).status).toBe(200);
    expect((await made.read.api(`/${book.shortId}`)).status).toBe(401);
    expect((await accountEntries(anna, book)).map(({ principal }) => principal.serviceAccountId)).not.toContain(made.read.id);
  });

  test("the list of access leaves out the accounts of the notebook when asked, and never those from elsewhere", async () => {
    const book = await world.addNotebook(anna, `Listed ${word}`);
    await createAccount(anna, book, "Lobby screen", "read");
    const neighbour = await world.addAccount("of a notebook", { person: anna, notebook: books.home, name: "Neighbour" });
    const own = await world.addAccount("own", { person: anna, notebook: book, name: "Wall screen" });
    for (const { id } of [neighbour, own]) expect((await world.share(anna, book, id, "read")).status).toBe(200);
    expect(await accountEntries(anna, book)).toHaveLength(3);
    const ids = (await accountEntries(anna, book, "?ownAccounts=false")).map(({ principal }) => principal.serviceAccountId);
    expect(ids.sort()).toEqual([neighbour.id, own.id].sort());
  });

  test("an account with two entries from before shows the higher one, and a change or the end applies to both", async () => {
    const book = await world.addNotebook(anna, `Twice ${word}`);
    const { id, api } = await createAccount(anna, book, "Import", "write");
    const second = async () => {
      const [entry] = await sql<{ id: string }[]>`
        INSERT INTO auth.access (service_account_id, permission) VALUES (${id}::uuid, 'admin') RETURNING id`;
      await sql`INSERT INTO notebooks.notebook_access (notebook_id, access_id) VALUES (${book.id}::uuid, ${entry!.id}::uuid)`;
    };
    const levels = async () => (await accountsOf(anna, book)).map(({ level }) => level);
    await second();
    expect(await levels()).toEqual(["admin"]);
    expect((await anna.api(`${accountsAt(book)}/${id}`, "PATCH", { level: "read" })).status).toBe(200);
    expect(await levels()).toEqual(["read"]);
    expect((await api(`/${book.shortId}/notes`, "POST", { contentMd: "# Draft\n" })).status).toBe(403);
    await second();
    expect((await anna.api(`${accountsAt(book)}/${id}`, "DELETE")).status).toBe(200);
    expect(await accountEntries(anna, book)).toEqual([]);
    expect(await sql`SELECT 1 FROM auth.access WHERE service_account_id = ${id}::uuid`).toHaveLength(0);
  });

  test("the routes of the API keys from before answer with the commands that took their place", async () => {
    const key = await createAccount(anna, books.home, "Old script", "read");
    for (const api of [anna.api, key.api])
      for (const [method, path] of [
        ["GET", ""],
        ["POST", ""],
        ["DELETE", "/key001"],
      ] as const) {
        const answer = await api(`/${books.home.shortId}/api-keys${path}`, method);
        expect(answer.status).toBe(410);
        const { code, message } = (await answer.json()) as { code: string; message: string };
        expect(code).toBe("API_KEYS_MOVED");
        expect(message).toContain(`cld service-accounts ls notebooks.notebook ${books.home.shortId}`);
      }
  });

  test("a notebook made from a template has no accounts", async () => {
    const [template] = (await (await anna.api("/templates")).json()) as { id: string }[];
    const response = await anna.api(`/templates/${template!.id}`, "POST", {});
    expect(response.status).toBe(201);
    const made = { shortId: ((await response.json()) as { id: string }).id } as Notebook;
    try {
      expect(await accountsOf(anna, made)).toEqual([]);
      expect(await accountEntries(anna, made)).toEqual([]);
    } finally {
      expect((await anna.api(`/${made.shortId}`, "DELETE")).status).toBe(200);
    }
  });

  test("what everybody may edit, only a person and an account of the organization change", async () => {
    const book = await world.addNotebook(anna, `Everybody ${word}`);
    const everybody = await anna.api(`/${book.shortId}/access`, "POST", { principal: { type: "public" }, permission: "write" });
    expect(everybody.status).toBe(200);
    for (const [sort, status] of [
      ["own", 403],
      ["of a notebook", 403],
      ["of the organization", 200],
    ] as const) {
      const account = await world.addAccount(sort, { person: anna, notebook: books.shut });
      const api = (await world.signIn(account, anna)).api!;
      expect({ sort, status: (await api(`/${book.shortId}`)).status }).toEqual({ sort, status: 200 });
      expect({ sort, status: (await api(`/${book.shortId}/notes`, "POST", { contentMd: "# Draft\n" })).status }).toEqual({ sort, status });
    }
    // The lists of the other tests count what is public.
    const { id } = (await everybody.json()) as { id: string };
    expect((await anna.api(`/${book.shortId}/access/${id}`, "DELETE")).status).toBe(200);
  });

  test("no account with rights of its own creates, copies or imports a notebook", async () => {
    const { home } = books;
    const templates = (await (await anna.api("/templates")).json()) as { id: string }[];
    expect(templates.length).toBeGreaterThan(0);
    for (const sort of ["own", "of a notebook", "of the organization"] as const) {
      const account = await world.addAccount(sort, { person: anna, notebook: home });
      await world.share(anna, home, account.id, "write");
      const api = (await world.signIn(account, anna)).api!;
      expect({ sort, status: (await api("/", "POST", { name: "Made by a program" })).status }).toEqual({ sort, status: 403 });
      expect({ sort, status: (await api(`/templates/${templates[0]!.id}`, "POST", {})).status }).toEqual({ sort, status: 403 });
    }
  });

  test("an account of Anna stops as soon as she no longer manages the notebook, and goes on when she does again", async () => {
    const { home } = books;
    const book = await world.addNotebook(bea, `Shared ${word}`, word);
    const entryOf = async (body: unknown) => {
      const response = await bea.api(`/${book.shortId}/access`, "POST", body);
      expect(response.status).toBe(200);
      return ((await response.json()) as { id: string }).id;
    };
    const annas = await entryOf({ principal: { type: "user", userId: anna.id }, permission: "write" });
    const annaGets = async (permission: Level) =>
      expect((await bea.api(`/${book.shortId}/access/${annas}`, "PATCH", { permission })).status).toBe(200);
    const account = await world.addAccount("own", { person: anna, notebook: home });
    // It gets access through Anna, so she cannot add it before she manages the notebook herself.
    const early = await world.share(anna, book, account.id, "write");
    expect({ status: early.status, body: await early.json() }).toMatchObject({ status: 403 });
    await annaGets("admin");
    expect((await world.share(anna, book, account.id, "write")).status).toBe(200);
    const program = await world.signIn(account, anna);
    const principal = { type: "service_account", serviceAccountId: account.id } as const;
    const state = async () => ({
      notebook: await ask(program, `/${book.shortId}`).then((answer) => answer !== "403"),
      list: await total(program, `/?q=${encodeURIComponent(book.name)}`),
      search: await total(program, `/search?q=${word}&notebook=${book.shortId}`).catch(() => 0),
      query: (await run(program, "notebook.read", { id: book.shortId })) !== "404",
      live: (await readableNotebookPrincipals(book.id, [principal])).length,
      atRest: ((await (await bea.api(`/${book.shortId}/access`)).json()) as { principal: { serviceAccountId?: string }; atRest?: true }[])
        .filter((entry) => entry.principal.serviceAccountId === account.id)
        .map((entry) => entry.atRest ?? false),
    });
    const works = { notebook: true, list: 1, search: 1, query: true, live: 1, atRest: [false] };
    const stopped = { notebook: false, list: 0, search: 0, query: false, live: 0, atRest: [true] };
    expect(await state()).toEqual(works);
    await annaGets("write");
    expect(await state()).toEqual(stopped);
    await annaGets("admin");
    expect(await state()).toEqual(works);

    // When Anna manages the notebook in another way, she shares it again, and the same entry goes on.
    await annaGets("write");
    const byBea = await world.share(bea, book, account.id, "write");
    expect({ status: byBea.status, body: await byBea.json() }).toMatchObject({ status: 403, body: { code: "ACCOUNT_NOT_AVAILABLE" } });
    const throughGroup = await entryOf({ principal: { type: "group", groupId: await world.addGroup(anna) }, permission: "admin" });
    expect(await state()).toEqual(stopped);
    expect((await world.share(anna, book, account.id, "write")).status).toBe(200);
    expect(await state()).toEqual(works);

    // The entry of the account goes with the entry on which it rests.
    expect((await bea.api(`/${book.shortId}/access/${throughGroup}`, "DELETE")).status).toBe(200);
    const gone = { ...stopped, atRest: [] };
    expect(await state()).toEqual(gone);
    await annaGets("admin");
    expect(await state()).toEqual(gone);
    expect((await world.share(anna, book, account.id, "read")).status).toBe(200);
    expect(await state()).toEqual(works);
    expect((await world.share(anna, book, account.id, "read")).status).toBe(409);
  });

  test("the account that an app signs in with sees only what is public", async () => {
    const appId = `demo-${crypto.randomUUID().slice(0, 8)}`;
    const account = must(
      await serviceAccounts.createResourceBound({ name: "Demo app", appId, resourceType: "cloud.app", resourceId: appId }),
    );
    let entry: string | undefined;
    try {
      const refused = await world.share(anna, books.home, account.id, "write");
      expect({ status: refused.status, body: await refused.json() }).toMatchObject({
        status: 403,
        body: { code: "ACCOUNT_ONLY_SIGNS_APP_IN" },
      });
      // Written past the route: also an entry in the database gives it nothing.
      const [row] = await sql<{ id: string }[]>`
        INSERT INTO auth.access (service_account_id, permission) VALUES (${account.id}::uuid, 'write') RETURNING id`;
      entry = row!.id;
      await sql`INSERT INTO notebooks.notebook_access (notebook_id, access_id) VALUES (${books.home.id}::uuid, ${entry}::uuid)`;
      for (const scopes of [["read"], ["read", "write"]])
        expect({ scopes, ...(await lists(await world.signIn(account, anna, scopes))) }).toEqual({
          scopes,
          ...expected("of the organization", "none"),
        });
      expect(await readableNotebookPrincipals(books.home.id, [{ type: "service_account", serviceAccountId: account.id }])).toEqual([]);
    } finally {
      if (entry) await sql`DELETE FROM auth.access WHERE id = ${entry}::uuid`;
      await sql`DELETE FROM auth.service_accounts WHERE id = ${account.id}::uuid`;
    }
  });

  test("a notebook takes its access and its accounts with it", async () => {
    const book = await world.addNotebook(anna, `Brief ${word}`);
    const other = await world.addNotebook(anna, `Lasting ${word}`);
    const accounts = [];
    for (const name of ["Brief key", "Second key"])
      accounts.push(await world.addAccount("of a notebook", { person: anna, notebook: book, name }));
    const visitor = await world.addAccount("own", { person: anna, notebook: other });
    for (const account of [...accounts, visitor]) expect((await world.share(anna, book, account.id, "write")).status).toBe(200);
    expect((await world.share(anna, other, visitor.id, "read")).status).toBe(200);
    const entries = await sql<{ id: string }[]>`SELECT access_id AS id FROM notebooks.notebook_access WHERE notebook_id = ${book.id}::uuid`;
    expect(entries).toHaveLength(4);
    expect((await anna.api(`/${book.shortId}`, "DELETE")).status).toBe(200);
    for (const { id } of entries) expect(await sql`SELECT 1 FROM auth.access WHERE id = ${id}::uuid`).toHaveLength(0);
    for (const { id } of accounts) expect(await serviceAccounts.getActive({ id })).toBeNull();
    const still = await (await world.signIn(visitor, anna)).api!(`/${other.shortId}`);
    expect({ status: still.status, name: ((await still.json()) as { name: string }).name }).toEqual({ status: 200, name: other.name });
    expect(await notebooksService.notebook.remove({ id: book.id })).toMatchObject({ ok: false, status: 404 });
  });

  test("an ID in other letters deletes no notebook and ends no account", async () => {
    const book = await world.addNotebook(anna, `Letters ${word}`);
    // It starts with a letter, so the other case is another ID.
    const shortId = testShortId();
    await sql`UPDATE notebooks.notebooks SET short_id = ${shortId} WHERE id = ${book.id}::uuid`;
    const account = await world.addAccount("of a notebook", { person: anna, notebook: { ...book, shortId } });
    expect((await world.share(anna, { shortId }, account.id, "read")).status).toBe(200);
    for (const other of [shortId.toUpperCase(), book.id, book.id.toUpperCase()])
      expect((await anna.api(`/${other}`, "DELETE")).status).toBeOneOf([400, 404]);
    expect(await ask(await world.signIn(account, anna), `/${shortId}`)).toBe("");
    expect(await serviceAccounts.getActive({ id: account.id })).not.toBeNull();
    expect((await anna.api(`/${shortId}`, "DELETE")).status).toBe(200);
    expect(await serviceAccounts.getActive({ id: account.id })).toBeNull();
  });

  test("a change of the notebook that the database ends for a lock asks to try again and saves nothing", async () => {
    const book = await world.addNotebook(anna, `Busy ${word}`);
    const post = (path: string, body: unknown) => () => anna.api(path, "POST", body);
    const changes: Record<string, [table: string, event: string, row: string, change: () => Promise<Response>]> = {
      "the name": ["notebooks", "UPDATE", "NEW.id", () => anna.api(`/${book.shortId}`, "PATCH", { name: "Changed" })],
      "a template": [
        "page_templates",
        "INSERT",
        "NEW.notebook_id",
        post(`/${book.shortId}/page-templates`, { name: "Weekly", noteId: book.note }),
      ],
      "a share": [
        "notebook_access",
        "INSERT",
        "NEW.notebook_id",
        post(`/${book.shortId}/access`, { principal: { type: "public" }, permission: "read" }),
      ],
      "an account": [
        "notebook_access",
        "INSERT",
        "NEW.notebook_id",
        async () => {
          const response = await anna.api(accountsAt(book), "POST", { name: "Backup", level: "read", key: null });
          if (response.ok) world.made(((await response.clone().json()) as { account: { id: string } }).account.id);
          return response;
        },
      ],
      "the look of a box": [
        "callout_looks",
        "INSERT",
        "NEW.notebook_id",
        () => anna.api(`/${book.shortId}/callouts/recipe`, "PATCH", { icon: "chef-hat" }),
      ],
      "the deletion": ["notebooks", "DELETE", "OLD.id", () => anna.api(`/${book.shortId}`, "DELETE")],
    };
    const stored = async () => {
      const [row] = await sql`SELECT (SELECT jsonb_agg(to_jsonb(n)) FROM notebooks.notebooks n WHERE id = ${book.id}::uuid) AS notebook,
        (SELECT count(*)::int FROM notebooks.notebook_access WHERE notebook_id = ${book.id}::uuid) AS access,
        (SELECT count(*)::int FROM notebooks.page_templates WHERE notebook_id = ${book.id}::uuid) AS templates,
        (SELECT count(*)::int FROM notebooks.callout_looks WHERE notebook_id = ${book.id}::uuid) AS looks,
        (SELECT count(*)::int FROM auth.service_accounts WHERE owned_by_type = 'notebooks.notebook' AND owned_by_id = ${book.shortId}) AS accounts`;
      return row;
    };
    const before = await stored();
    await sql`CREATE FUNCTION notebooks.test_lock_conflict() RETURNS trigger AS $$ BEGIN
      RAISE EXCEPTION 'deadlock detected' USING ERRCODE = '40P01'; END $$ LANGUAGE plpgsql`.simple();
    try {
      for (const [name, [table, event, row, change]] of Object.entries(changes)) {
        await sql.unsafe(`CREATE TRIGGER test_lock_conflict BEFORE ${event} ON notebooks.${table}
          FOR EACH ROW WHEN (${row} = '${book.id}') EXECUTE FUNCTION notebooks.test_lock_conflict()`);
        try {
          expect({ name, status: (await change()).status }).toEqual({ name, status: 409 });
        } finally {
          await sql.unsafe(`DROP TRIGGER test_lock_conflict ON notebooks.${table}`);
        }
        expect(await stored()).toEqual(before);
      }
    } finally {
      await sql`DROP FUNCTION notebooks.test_lock_conflict()`;
    }
    for (const [, , , change] of Object.values(changes)) expect((await change()).ok).toBe(true);
  });

  test("a notebook from a template that the database ends for a lock asks to try again and leaves nothing behind", async () => {
    const [template] = (await (await anna.api("/templates")).json()) as { id: string }[];
    const create = () => anna.api(`/templates/${template!.id}`, "POST", { name: `From a template ${word}` });
    const made = () => sql`SELECT 1 FROM notebooks.notebooks WHERE created_by = ${anna.id}::uuid AND name = ${`From a template ${word}`}`;
    await sql`CREATE FUNCTION notebooks.test_template_conflict() RETURNS trigger AS $$ BEGIN
      RAISE EXCEPTION 'deadlock detected' USING ERRCODE = '40P01'; END $$ LANGUAGE plpgsql`.simple();
    try {
      // Its start page is set at the end, when the notebook and its notes are there already.
      await sql.unsafe(`CREATE TRIGGER test_template_conflict BEFORE UPDATE ON notebooks.notebooks FOR EACH ROW
        WHEN (NEW.created_by = '${anna.id}' AND NEW.homepage_note_id IS NOT NULL) EXECUTE FUNCTION notebooks.test_template_conflict()`);
      const refused = await create();
      expect({ status: refused.status, body: await refused.json() }).toMatchObject({
        status: 409,
        body: { code: "CONFLICT", retryable: true },
      });
      expect(await made()).toHaveLength(0);
    } finally {
      await sql`DROP FUNCTION notebooks.test_template_conflict() CASCADE`;
    }
    const created = await create();
    expect(created.status).toBe(201);
    expect((await anna.api(`/${((await created.json()) as { id: string }).id}`, "DELETE")).status).toBe(200);
  });

  test("a change of access while the notebook is deleted never fails with an error of the database and leaves no entry", async () => {
    const changes = {
      share: (book: Notebook, account: string) => () => world.share(anna, book, account, "read"),
      change: (book: Notebook, _: string, entry: string) => () =>
        anna.api(`/${book.shortId}/access/${entry}`, "PATCH", { permission: "write" }),
      "take away": (book: Notebook, _: string, entry: string) => () => anna.api(`/${book.shortId}/access/${entry}`, "DELETE"),
    };
    for (const [name, change] of Object.entries(changes))
      for (const first of ["the deletion", "the change"]) {
        const book = await world.addNotebook(anna, `Contested ${word}`);
        // The deletion ends this account, and the change holds it.
        const account = await world.addAccount("of a notebook", { person: anna, notebook: book });
        const shared = name === "share" ? null : await world.share(anna, book, account.id, "read");
        const entry = shared ? ((await shared.json()) as { id: string }).id : "";
        const remove = () => anna.api(`/${book.shortId}`, "DELETE");
        const other = change(book, account.id, entry);
        const answers = await inLockOrder(
          (holder) => holder`SELECT 1 FROM notebooks.notebooks WHERE id = ${book.id}::uuid FOR UPDATE`,
          first === "the deletion" ? [remove, other] : [other, remove],
        );
        for (const { status } of answers)
          expect({ name, first, status, known: [200, 404, 409].includes(status) }).toMatchObject({ known: true });
        // Whoever was told to try again can do so.
        const removed = answers[first === "the deletion" ? 0 : 1]!;
        if (removed.status === 409) expect((await remove()).status).toBe(200);
        expect(await sql`SELECT 1 FROM notebooks.notebook_access WHERE notebook_id = ${book.id}::uuid`).toHaveLength(0);
        expect(await sql`SELECT 1 FROM auth.access WHERE service_account_id = ${account.id}::uuid`).toHaveLength(0);
        expect((await other()).status).toBeOneOf([403, 404]);
      }
  });
});
