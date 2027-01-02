import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { serviceAccounts } from "@k2b/cloud/services";
import { inLockOrder } from "../../../../../scripts/fixtures/lock-order";
import { suiteFor } from "../../../../../scripts/fixtures/test-infra";
import "../../../../../scripts/fixtures/authorization-preload";
import { notebooksService } from "./service";
import { readableNotebookPrincipals } from "./service/access";
import { resolveNoteQuery } from "./service/note-query";
import { accountWorld, type Level, must, type Notebook, type Person, type Program, type Sort } from "./service-accounts.test-fixture";

const suite = suiteFor("database", "nats", "valkey");
setDefaultTimeout(120_000);

suite("What service accounts reach in Notebooks", () => {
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
    // Named by its short ID, as Cloud names a notebook, it is the same notebook.
    const named = must(
      await serviceAccounts.createResourceBound({
        name: "Named by short ID",
        appId: "notebooks",
        resourceType: "notebook",
        resourceId: home.shortId,
      }),
    );
    try {
      expect((await world.share(anna, away, named.id, "admin")).status).toBe(403);
      expect((await world.share(anna, home, named.id, "admin")).status).toBe(200);
    } finally {
      await sql`DELETE FROM auth.service_accounts WHERE id = ${named.id}::uuid`;
    }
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
    for (const resourceId of [book.id, book.shortId])
      accounts.push(
        must(await serviceAccounts.createResourceBound({ name: "Brief key", appId: "notebooks", resourceType: "notebook", resourceId })),
      );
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
