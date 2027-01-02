import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { sql } from "@k2b/cloud";
import type { AccessEntry } from "@k2b/cloud/contracts";
import { useRegisteredTestApp } from "@k2b/cloud/services/identity/application.test-fixture";
import { websocket } from "hono/bun";
import { suiteFor } from "../../../../../scripts/fixtures/test-infra";
import "../../../../../scripts/fixtures/authorization-preload";
import { notebooksService } from "./service";
import { removeNotebookAccess } from "./service/access";
import { type Ask, accountWorld, type Notebook, type Person, type Program, type Sort } from "./service-accounts.test-fixture";
import notebookSocket, { drainNotebookConnections } from "./ws";

const BunWebSocket = WebSocket as unknown as new (url: string, options: Bun.WebSocketOptions) => WebSocket;
const suite = suiteFor("database", "nats", "valkey");
setDefaultTimeout(120_000);

const SORTS: Sort[] = ["owner", "own", "of a notebook", "Code", "of the organization", "of an app"];
/** Only people manage a Code, so they alone see the title of its object. */
const TITLE = "Salaries of everyone";
type Caller = "browser" | "phone" | Sort;

suite("What Notebooks answers each sort of caller", () => {
  useRegisteredTestApp("notebooks");
  const world = accountWorld();
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: notebookSocket.fetch, websocket });
  let anna: Person;
  let bea: Person;
  let onPhone: Person;
  let book: Notebook;
  /** Each account belongs to Anna or has Edit in her notebook. Only the one with which an app signs in can have no access. */
  let programs: Record<Sort, Program>;

  const ok = async <T>(response: Response): Promise<T> => {
    const text = await response.text();
    if (!response.ok) throw new Error(`${response.status} ${text}`);
    return JSON.parse(text) as T;
  };
  /** Accounts of the organization need different names. */
  const nameOf = (sort: Sort, person = anna) => `${person.name}: ${sort}`;
  const programsOf = async (person: Person, notebook: Notebook) => {
    const entries = [];
    for (const sort of SORTS) {
      const account = await world.addAccount(sort, { person, notebook, name: nameOf(sort, person) });
      entries.push([
        sort,
        await world.signIn(
          sort === "Code" ? { ...account, title: TITLE } : account,
          person,
          sort === "of an app" ? ["read", "write"] : null,
        ),
      ]);
    }
    return Object.fromEntries(entries) as Record<Sort, Program>;
  };
  /** The same question for everyone, one after the other. Code has no key, so it asks no route. */
  const everyone = async <T>(ask: (api: Ask, caller: Caller) => Promise<T>, people = { browser: anna, phone: onPhone }, all = programs) => {
    const answers: Partial<Record<Caller, T | "no key">> = {
      browser: await ask(people.browser.api, "browser"),
      phone: await ask(people.phone.api, "phone"),
    };
    for (const sort of SORTS) answers[sort] = all[sort].api ? await ask(all[sort].api, sort) : "no key";
    return answers;
  };
  const everyoneThroughCore = async <T>(ask: (capabilities: Pick<Program, "run" | "review">) => Promise<T>) => {
    const answers: Partial<Record<Caller, T>> = {
      browser: await ask(world.throughCore(anna)),
      phone: await ask(world.throughCore(anna, "app")),
    };
    for (const sort of SORTS) answers[sort] = await ask(programs[sort]);
    return answers;
  };

  beforeAll(async () => {
    await world.open();
    anna = await world.addPerson("Anna");
    bea = await world.addPerson("Bea");
    onPhone = await world.onPhone(anna);
    book = await world.addNotebook(anna, "Handbook", "alpha beta gamma");
    programs = await programsOf(anna, book);
    for (const sort of SORTS)
      if (sort !== "owner" && sort !== "of an app") await ok(await world.share(anna, book, programs[sort].account.id, "write"));
  });
  afterAll(async () => {
    await drainNotebookConnections();
    await server.stop(true);
    await world.close();
  });

  test("only a person who signed in directly gets the document for the device on which they write", async () => {
    const path = (person: Person) => `/${book.shortId}/notes/${book.note}/document?expectedUserId=${person.id}`;
    expect(await everyone(async (api) => (await api(path(anna))).status)).toEqual({
      browser: 200,
      phone: 200,
      owner: 403,
      own: 403,
      "of a notebook": 403,
      Code: "no key",
      "of the organization": 403,
      "of an app": 403,
    });
    expect((await anna.api(path(bea))).status).toBe(403);
  });

  test("a live connection that a page opened for Anna ends for everyone who is not Anna herself", async () => {
    const open = await world.addNotebook(anna, "Notice board");
    const shared = await ok<{ id: string }>(
      await anna.api(`/${open.shortId}/access`, "POST", { principal: { type: "public" }, permission: "read" }),
    );
    /** The first answer after the browser asks for the notebook. */
    const connect = (headers: Record<string, string>, query: string) =>
      new Promise<string>((resolve, reject) => {
        const socket = new BunWebSocket(`ws://127.0.0.1:${server.port}/${query}`, { headers });
        socket.onopen = () => socket.send(JSON.stringify({ type: "notes.workspace.subscribe", payload: { notebookId: open.shortId } }));
        socket.onmessage = ({ data }) => {
          const { type, payload } = JSON.parse(String(data)) as { type: string; payload: { code?: string } };
          resolve(payload.code ?? type);
          socket.close();
        };
        socket.onclose = ({ code }) => reject(new Error(`Closed without an answer (${code})`));
      });
    const callers: [string, Record<string, string>][] = [
      ["nobody", {}],
      ["browser", anna.headers],
      ["phone", onPhone.headers],
      ...SORTS.flatMap((sort): [string, Record<string, string>][] => (programs[sort].headers ? [[sort, programs[sort].headers]] : [])),
    ];
    const answers = async (query: string) => {
      const entries: [string, string][] = [];
      for (const [caller, headers] of callers) entries.push([caller, await connect(headers, query)]);
      return Object.fromEntries(entries);
    };
    const ready = "notes.workspace.ready";
    expect(await answers(`?expectedUserId=${anna.id}`)).toEqual({
      nobody: "ACCESS_DENIED",
      browser: ready,
      phone: ready,
      owner: "ACCESS_DENIED",
      own: "ACCESS_DENIED",
      "of a notebook": "ACCESS_DENIED",
      "of the organization": "ACCESS_DENIED",
      "of an app": "ACCESS_DENIED",
    });
    expect(await connect(anna.headers, `?expectedUserId=${bea.id}`)).toBe("ACCESS_DENIED");
    expect(await connect(anna.headers, `?expectedUserId=${anna.id}&expectedUserId=${anna.id}`)).toBe("ACCESS_DENIED");
    expect((await anna.api(`/${open.shortId}/access/${shared.id}`, "DELETE")).status).toBe(200);
  });

  test("an administrator manages a notebook without access of their own and the settings, but not on the phone", async () => {
    const carla = await world.addPerson("Carla", true);
    const ofCarla = await programsOf(carla, book);
    const people = { browser: carla, phone: await world.onPhone(carla) };
    const share = async (api: Ask) => {
      const response = await api(`/${book.shortId}/access`, "POST", { principal: { type: "user", userId: bea.id }, permission: "read" });
      if (response.status !== 200) return response.status;
      const { id } = (await response.json()) as { id: string };
      return (await api(`/${book.shortId}/access/${id}`, "DELETE")).status;
    };
    const nobodyElse = { own: 403, "of a notebook": 403, Code: "no key", "of the organization": 403, "of an app": 403 } as const;
    expect(await everyone(share, people, ofCarla)).toEqual({ browser: 200, phone: 403, owner: 200, ...nobodyElse });
    // A key that is no setting of Notebooks: whoever may change settings reads that, and nothing changes.
    const change = async (api: Ask) => (await api("/admin/settings/app.name", "PUT", { value: "Other" })).status;
    expect(await everyone(change, people, ofCarla)).toEqual({ browser: 400, phone: 403, owner: 400, ...nobodyElse });
    expect((await anna.api("/admin/settings/app.name", "PUT", { value: "Other" })).status).toBe(403);
  });

  test("a page from a template names the caller, and for Code never the title of its object", async () => {
    const page = await ok<{ id: string }>(await anna.api(`/${book.shortId}/notes`, "POST", { contentMd: "# Log\n\nBy {{author}}\n" }));
    const template = await ok<{ id: string }>(await anna.api(`/${book.shortId}/page-templates`, "POST", { name: "Log", noteId: page.id }));
    const written = await everyoneThroughCore(async ({ run }) => {
      const made = await run("actions", "note.create", { templateId: template.id }, { type: "notebooks.notebook", id: book.shortId });
      if (!made.ok) return made.status;
      const note = await notebooksService.note.getWithContentByShortId({ shortId: made.data.id });
      return /By (.*)/.exec(note?.contentMd ?? "")?.[1];
    });
    expect(written).toEqual({
      browser: "Anna",
      phone: "Anna",
      owner: "Anna",
      own: nameOf("own"),
      "of a notebook": nameOf("of a notebook"),
      Code: programs.Code.account.name,
      "of the organization": nameOf("of the organization"),
      "of an app": 404,
    });
  });

  test("a comment stores the account with its own name, and for Code never the title of its object", async () => {
    const stored = await everyoneThroughCore(async ({ run }) => {
      const made = await run("actions", "annotation.create", { noteId: book.note, quote: "beta", body: "Really?" });
      if (!made.ok) return made.status;
      const [row] = await sql<{ author: string }[]>`
        SELECT author_kind || ' ' || author_name AS author FROM notebooks.annotations WHERE id = ${made.data.id}::uuid`;
      return row?.author;
    });
    expect(stored).toEqual({
      browser: "user Anna",
      phone: "user Anna",
      owner: `service_account ${nameOf("owner")}`,
      own: `service_account ${nameOf("own")}`,
      "of a notebook": `service_account ${nameOf("of a notebook")}`,
      Code: `service_account ${programs.Code.account.name}`,
      "of the organization": `service_account ${nameOf("of the organization")}`,
      "of an app": 404,
    });
  });

  test("everyone with Edit takes back a decision of Anna about a suggestion, except an account that she gave rights of its own", async () => {
    const remarks = `/notes/${book.note}/annotations`;
    const { id } = await ok<{ id: string }>(
      await anna.api(remarks, "POST", { quote: "gamma", body: "In Greek", suggestion: "γάμμα", idempotencyKey: "greek" }),
    );
    await ok(await anna.api(`${remarks}/${id}/reject`, "POST", {}));
    const input = { noteId: book.note, annotationId: id, rejected: false };
    expect(await everyoneThroughCore(({ review }) => review("annotation.reject", input))).toEqual({
      browser: 200,
      phone: 200,
      owner: 200,
      own: 403,
      "of a notebook": 200,
      Code: 200,
      "of the organization": 200,
      "of an app": 404,
    });
  });

  test("the list of access says whose each account is, and only one of the organization keeps a notebook manageable", async () => {
    const entries = await ok<AccessEntry[]>(await anna.api(`/${book.shortId}/access`));
    const shown = (sort: Sort) => {
      const entry = entries.find(
        ({ principal }) => principal.type === "service_account" && principal.serviceAccountId === programs[sort].account.id,
      );
      return [entry?.serviceAccountOwner, entry?.serviceAccountKind];
    };
    expect(
      Object.fromEntries((["own", "of a notebook", "Code", "of the organization"] as const).map((sort) => [sort, shown(sort)])),
    ).toEqual({
      own: ["person", undefined],
      "of a notebook": ["object", "resource_bound"],
      Code: ["code", "code"],
      "of the organization": ["organization", "agent"],
    });

    // Written past the route, which gives none of the others Manage. For an account that an app looks after, the database
    // itself refuses it.
    for (const sort of ["Code", "of an app"] as const)
      await expect(
        sql`INSERT INTO auth.access (service_account_id, permission) VALUES (${programs[sort].account.id}::uuid, 'admin')`.execute(),
      ).rejects.toMatchObject({ errno: "23514" });
    const left: Partial<Record<Sort, unknown>> = {};
    for (const sort of ["of a notebook", "of the organization"] as const) {
      const alone = await world.addNotebook(anna, `Alone ${sort}`);
      const [hers] = await sql<
        { id: string }[]
      >`SELECT access_id AS id FROM notebooks.notebook_access WHERE notebook_id = ${alone.id}::uuid`;
      const [entry] = await sql<{ id: string }[]>`
        INSERT INTO auth.access (service_account_id, permission) VALUES (${programs[sort].account.id}::uuid, 'admin') RETURNING id`;
      await sql`INSERT INTO notebooks.notebook_access (notebook_id, access_id) VALUES (${alone.id}::uuid, ${entry!.id}::uuid)`;
      const removed = await removeNotebookAccess(alone.id, hers!.id);
      left[sort] = removed.ok ? "removed" : removed.error.code;
    }
    expect(left).toEqual({
      "of a notebook": "LAST_MANAGER",
      "of the organization": "removed",
    });
  });
});
