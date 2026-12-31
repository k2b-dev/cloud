import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { type ServiceAccount, serviceAccounts } from "@k2b/cloud/services";
import { suiteFor } from "../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../scripts/fixtures/test-short-id";
import "../../../../../scripts/fixtures/authorization-preload";
import { noteAuthors } from "./service/activity";
import { listPages } from "./service/page-list";
import { type Ask, accountWorld, must, type Notebook, type Person } from "./service-accounts.test-fixture";

const suite = suiteFor("database", "nats", "valkey");
setDefaultTimeout(120_000);

suite("Who stands in a history of Notebooks", () => {
  const world = accountWorld();
  let anna: Person;
  let bea: Person;
  let book: Notebook;
  /** `Backup script` has all rights of Anna, `Reporter` has rights of its own. */
  let program: Ask;
  let own: Ask;
  let accounts: Record<"program" | "own", ServiceAccount>;

  beforeAll(async () => {
    await world.open();
    anna = await world.addPerson("Anna");
    bea = await world.addPerson("Bea");
    book = await world.addNotebook(anna, "Handbook", "alpha beta gamma delta");
    expect(
      (await anna.api(`/${book.shortId}/access`, "POST", { principal: { type: "user", userId: bea.id }, permission: "write" })).status,
    ).toBe(200);
    accounts = {
      program: await world.addAccount("owner", { person: anna, notebook: book, name: "Backup script" }),
      own: await world.addAccount("own", { person: anna, notebook: book, name: "Reporter" }),
    };
    expect((await world.share(anna, book, accounts.own.id, "write")).status).toBe(200);
    program = (await world.signIn(accounts.program, anna)).api!;
    own = (await world.signIn(accounts.own, anna)).api!;
  });
  afterAll(() => world.close());

  const json = async <T>(response: Response): Promise<T> => {
    const text = await response.text();
    if (response.status !== 200) throw new Error(`${response.status} ${text}`);
    return JSON.parse(text) as T;
  };
  const addPage = async (by: Ask, text = "alpha beta gamma delta") =>
    (await json<{ id: string }>(await by(`/${book.shortId}/notes`, "POST", { contentMd: `# Page\n\n${text}\n` }))).id;
  const edit = async (by: Ask, page: string, text: string) =>
    json(await by(`/${book.shortId}/notes/${page}/content`, "PATCH", { operations: [{ kind: "append", content: `${text}\n` }] }));
  type Who = { kind?: string; displayName: string };
  const activity = async (reader: Ask, page: string) =>
    (await json<{ data: { action: string; actor: Who }[] }>(await reader(`/overview/activity?note=${page}`))).data;
  const names = (rows: { actor: Who }[]) => [...new Set(rows.map(({ actor }) => actor.displayName))].sort();

  test("a change by a program of Anna reads Anna via its name, also after a rename and once the account is gone", async () => {
    const helper = await world.addAccount("own", { person: anna, notebook: book, name: "Night job" });
    expect((await world.share(anna, book, helper.id, "write")).status).toBe(200);
    const night = (await world.signIn(helper, anna)).api!;
    const page = await addPage(anna.api);
    await edit(program, page, "from the backup");
    const pageId = (await sql<{ id: string }[]>`SELECT id FROM notebooks.notes WHERE short_id = ${page}`)[0]!.id;
    // A new version is stored only some minutes after the last one.
    await sql`UPDATE notebooks.note_versions SET created_at = created_at - interval '10 minutes' WHERE note_id = ${pageId}::uuid`;
    await edit(night, page, "from the night job");

    const everywhere = async () => {
      const versions = await json<unknown>(await bea.api(`/${book.shortId}/notes/${page}/versions`));
      const list = await listPages({
        notebookId: book.id,
        userId: bea.id,
        favorite: undefined,
        tag: null,
        search: null,
        sort: "editor",
        offset: 0,
        limit: 50,
        locale: "en",
      });
      return {
        activity: names(await activity(bea.api, page)),
        authors: JSON.stringify(await noteAuthors({ noteId: pageId, locale: "en" })),
        versions: JSON.stringify(versions),
        list: JSON.stringify(list),
      };
    };
    const before = await everywhere();
    expect(before.activity).toEqual(["Anna", "Anna via Backup script", "Anna via Night job"]);
    for (const text of [before.authors, before.versions, before.list]) expect(text).toContain("Anna via Night job");

    await sql`UPDATE auth.service_accounts SET name = 'Evening job' WHERE id = ${helper.id}::uuid`;
    const renamed = await everywhere();
    expect(renamed.activity).toEqual(["Anna", "Anna via Backup script", "Anna via Evening job"]);
    for (const text of [renamed.authors, renamed.versions, renamed.list]) expect(text).not.toContain("Night job");

    must(await serviceAccounts.delete({ id: helper.id }));
    expect(await everywhere()).toEqual(renamed);
  });

  test("an entry of a sentence keeps the name of an account that got access, changed and is gone", async () => {
    const page = await addPage(anna.api);
    const helper = await world.addAccount("of the organization", { person: anna, notebook: book, name: `Importer ${page}` });
    expect((await world.share(anna, book, helper.id, "write")).status).toBe(200);
    await edit((await world.signIn(helper, anna)).api!, page, "imported");
    must(await serviceAccounts.delete({ id: helper.id }));
    expect(names(await activity(bea.api, page))).toEqual(["Anna", `Importer ${page}`]);
  });

  test("the notebook that a program makes for Anna says who made it", async () => {
    const made = await json<{ id: string }>(await program("/", "POST", { name: "Made by a program" }));
    try {
      const { data } = await json<{ data: { action: string; actor: Who }[] }>(await anna.api(`/overview/activity?notebook=${made.id}`));
      expect(names(data)).toEqual(["Anna via Backup script"]);
    } finally {
      expect((await anna.api(`/${made.id}`, "DELETE")).status).toBe(200);
    }
  });

  test("the page discussion names the program, and Anna goes on in the browser with what it wrote", async () => {
    const page = await addPage(anna.api);
    const discussion = `/${book.shortId}/notes/${page}/comments`;
    type Comment = { id: string; authorDisplayName: string; content: string; canEdit: boolean };
    const written = await json<Comment>(await program(discussion, "POST", { content: "Backup done" }));
    expect(written).toMatchObject({ authorDisplayName: "Anna via Backup script", canEdit: true });
    const seenBy = async (reader: Ask) => (await json<{ items: Comment[] }>(await reader(`${discussion}/page`))).items;
    expect(await seenBy(bea.api)).toMatchObject([{ authorDisplayName: "Anna via Backup script", canEdit: false }]);
    expect(await json<Comment>(await anna.api(`${discussion}/${written.id}`, "PATCH", { content: "Backup checked" }))).toMatchObject({
      content: "Backup checked",
      authorDisplayName: "Anna via Backup script",
    });
    expect((await bea.api(`${discussion}/${written.id}`, "PATCH", { content: "No" })).status).toBe(403);
    expect((await own(`${discussion}/${written.id}`, "PATCH", { content: "No" })).status).toBe(403);
    expect((await own(discussion, "POST", { content: "No" })).status).toBe(403);
    expect((await anna.api(`${discussion}/${written.id}`, "DELETE")).status).toBe(200);
  });

  test("an old comment shows the name stored with it only when Cloud no longer knows who wrote it", async () => {
    const page = await addPage(anna.api);
    const [note] = await sql<{ id: string }[]>`SELECT id FROM notebooks.notes WHERE short_id = ${page}`;
    const cara = await world.addPerson("Cara");
    for (const [author, name] of [
      [anna.id, "Anna before"],
      [cara.id, "Cara before"],
    ])
      await sql`INSERT INTO notebooks.note_comments (short_id, note_id, author_user_id, author_display_name, content)
        VALUES (${testShortId()}, ${note!.id}::uuid, ${author}::uuid, ${name}, 'Hello')`;
    const shown = async () =>
      (await json<{ items: { authorDisplayName: string }[] }>(await bea.api(`/${book.shortId}/notes/${page}/comments/page`))).items
        .map(({ authorDisplayName }) => authorDisplayName)
        .sort();
    expect(await shown()).toEqual(["Anna", "Cara"]);
    await sql`DELETE FROM auth.users WHERE id = ${cara.id}::uuid`;
    expect(await shown()).toEqual(["Anna", "Cara before"]);
  });

  type Remark = {
    id: string;
    body: string;
    author: { name: string };
    canEdit: boolean;
    state: string;
    stateBy: { name: string } | null;
    suggestionState: string | null;
    suggestionStateBy: { name: string } | null;
    replies: { id: string; author: { name: string }; canEdit: boolean; suggestionStateBy: { name: string } | null }[];
  };
  const remarks = (page: string) => `/notes/${page}/annotations`;
  const remark = async (reader: Ask, page: string, id: string) => json<Remark>(await reader(`${remarks(page)}/${id}`));

  test("a comment, a reply and a decision name who acted, and what a program with all her rights wrote belongs to Anna", async () => {
    const page = await addPage(anna.api);
    const wish = { quote: "beta", body: "Say it in Greek", suggestion: "βήτα", idempotencyKey: "wish-1" };
    const { id } = await json<Remark>(await program(remarks(page), "POST", wish));
    // Repeated in the browser it is the same request, not a second comment.
    expect((await json<Remark>(await anna.api(remarks(page), "POST", wish))).id).toBe(id);
    expect(await remark(anna.api, page, id)).toMatchObject({ author: { name: "Anna via Backup script" }, canEdit: true });
    expect(await remark(bea.api, page, id)).toMatchObject({ author: { name: "Anna via Backup script" }, canEdit: false });
    expect(await remark(own, page, id)).toMatchObject({ canEdit: false });
    expect((await own(`${remarks(page)}/${id}`, "PATCH", { body: "No" })).status).toBe(403);
    await json(await anna.api(`${remarks(page)}/${id}`, "PATCH", { body: "In Greek, please", suggestion: "βήτα" }));

    const answer = await json<{ id: string }>(
      await own(`${remarks(page)}/${id}/replies`, "POST", { body: "Fine", idempotencyKey: "fine-1" }),
    );
    expect(await remark(bea.api, page, id)).toMatchObject({ replies: [{ id: answer.id, author: { name: "Anna via Reporter" } }] });
    // An account with rights of its own is its own author, for Anna too.
    for (const other of [anna.api, program, bea.api])
      expect((await other(`${remarks(page)}/${id}/replies/${answer.id}`, "PATCH", { body: "No" })).status).toBe(403);
    await json(await own(`${remarks(page)}/${id}/replies/${answer.id}`, "PATCH", { body: "Fine with me" }));

    // Accepting is one operation, whether Anna or her program repeats it, and either of them undoes it.
    const accept = { operationId: crypto.randomUUID() };
    await json(await program(`${remarks(page)}/${id}/accept`, "POST", accept));
    await json(await anna.api(`${remarks(page)}/${id}/accept`, "POST", accept));
    expect((await own(`${remarks(page)}/${id}/accept`, "POST", accept)).status).toBe(409);
    expect(await remark(bea.api, page, id)).toMatchObject({
      state: "accepted",
      suggestionState: "accepted",
      suggestionStateBy: { name: "Anna via Backup script" },
    });
    const text = async () => (await json<{ contentMd: string }>(await bea.api(`/${book.shortId}/notes/${page}/content`))).contentMd;
    expect(await text()).toContain("alpha βήτα gamma");
    await json(await anna.api(`${remarks(page)}/${id}/undo-accept`, "POST", { operationId: crypto.randomUUID() }));
    expect(await text()).toContain("alpha beta gamma");

    await json(await own(`${remarks(page)}/${id}/reject`, "POST", {}));
    expect(await remark(bea.api, page, id)).toMatchObject({
      suggestionState: "rejected",
      suggestionStateBy: { name: "Anna via Reporter" },
    });
    await json(await program(`${remarks(page)}/${id}/resolve`, "POST", { resolved: true }));
    expect(await remark(bea.api, page, id)).toMatchObject({ state: "resolved", stateBy: { name: "Anna via Backup script" } });
    await json(await own(`${remarks(page)}/${id}/resolve`, "POST", { resolved: false }));
    expect(await remark(bea.api, page, id)).toMatchObject({ state: "open" });
  });

  test("an own account takes back only its own decisions about a suggestion, everyone else with Edit every one", async () => {
    const page = await addPage(anna.api);
    const wish = { quote: "beta", body: "Say it in Greek", suggestion: "βήτα", idempotencyKey: "decide-1" };
    const { id } = await json<Remark>(await anna.api(remarks(page), "POST", wish));
    const text = async () => (await json<{ contentMd: string }>(await bea.api(`/${book.shortId}/notes/${page}/content`))).contentMd;
    const decide = (who: Ask, action: "accept" | "undo-accept", operationId: string = crypto.randomUUID()) =>
      who(`${remarks(page)}/${id}/${action}`, "POST", { operationId });
    const reject = (who: Ask, rejected: boolean) => who(`${remarks(page)}/${id}/reject`, "POST", { rejected });
    const signedIn = async (sort: "of a notebook" | "of the organization") => {
      const account = await world.addAccount(sort, { person: anna, notebook: book, name: `${sort} ${page}` });
      expect((await world.share(anna, book, account.id, "write")).status).toBe(200);
      return (await world.signIn(account, anna)).api!;
    };
    const keyOfNotebook = await signedIn("of a notebook");
    const ofOrganization = await signedIn("of the organization");
    const reporter = await world.signIn(accounts.own, anna);

    for (const [decider, undoer] of [
      [anna.api, keyOfNotebook],
      [program, bea.api],
      [keyOfNotebook, ofOrganization],
    ] as const) {
      await json(await decide(decider, "accept"));
      const refused = crypto.randomUUID();
      expect((await decide(own, "undo-accept", refused)).status).toBe(403);
      const input = { noteId: page, annotationId: id, operationId: refused };
      // Nobody is asked to approve what would be refused.
      expect(await reporter.review("annotation.undo-accept", input)).toBe(403);
      expect(await reporter.run("actions", "annotation.undo-accept", input)).toMatchObject({ status: 403 });
      expect(await sql`SELECT id FROM notebooks.annotation_operations WHERE id = ${refused}::uuid`).toHaveLength(0);
      expect(await text()).toContain("alpha βήτα gamma");
      expect(await remark(bea.api, page, id)).toMatchObject({ state: "accepted", suggestionState: "accepted" });
      await json(await decide(undoer, "undo-accept"));
      expect(await text()).toContain("alpha beta gamma");

      await json(await reject(decider, true));
      expect((await reject(own, false)).status).toBe(403);
      // Whoever approves the call first gets the same answer.
      const call = { noteId: page, annotationId: id };
      expect(await reporter.review("annotation.reject", { ...call, rejected: false })).toBe(403);
      expect(await reporter.review("annotation.reject", { ...call, rejected: true })).toBe(200);
      expect(await remark(bea.api, page, id)).toMatchObject({ suggestionState: "rejected" });
      await json(await reject(undoer, false));
    }
    for (const undoer of [own, anna.api]) {
      await json(await decide(own, "accept"));
      expect(await text()).toContain("alpha βήτα gamma");
      const operationId = crypto.randomUUID();
      const undone = await json<unknown>(await decide(undoer, "undo-accept", operationId));
      expect(await text()).toContain("alpha beta gamma");
      // The same request once more gets the same answer.
      expect(await json<unknown>(await decide(undoer, "undo-accept", operationId))).toEqual(undone);
      await json(await reject(own, true));
      await json(await reject(undoer, false));
      expect(await remark(bea.api, page, id)).toMatchObject({ suggestionState: "open" });
    }
  });

  test("a comment keeps the name of its account once that is gone, and the stored name once its person is gone too", async () => {
    const page = await addPage(anna.api);
    const dora = await world.addPerson("Dora");
    await json(await anna.api(`/${book.shortId}/access`, "POST", { principal: { type: "user", userId: dora.id }, permission: "admin" }));
    const helper = await world.addAccount("own", { person: dora, notebook: book, name: "Draft checker" });
    expect((await world.share(dora, book, helper.id, "write")).status).toBe(200);
    const checker = (await world.signIn(helper, dora)).api!;
    const { id } = await json<Remark>(await checker(remarks(page), "POST", { quote: "gamma", body: "Really?", idempotencyKey: "really" }));
    const author = async () => (await remark(bea.api, page, id)).author.name;
    expect(await author()).toBe("Dora via Draft checker");
    must(await serviceAccounts.delete({ id: helper.id }));
    expect(await author()).toBe("Dora via Draft checker");
    await sql`DELETE FROM auth.users WHERE id = ${dora.id}::uuid`;
    expect(await author()).toBe("Draft checker");
  });
});
