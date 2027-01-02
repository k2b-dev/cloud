// The service accounts of a Space through the routes that people and programs use.

import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { serviceAccountCredentials, serviceAccounts } from "@k2b/cloud/services";
import { useTestSettings } from "@k2b/cloud/services/settings/settings.test-fixture";
import { inLockOrder } from "../../../../../../scripts/fixtures/lock-order";
import { asCore } from "../../../../../../scripts/fixtures/platform";
import { initializeTestPlatform, suiteFor, testInfra, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../../scripts/fixtures/test-short-id";

const infra = testInfra.database && testInfra.nats && testInfra.valkey;
const database = infra ? await useMigratedDatabase("space_accounts") : null;
await import("../../../../../../scripts/fixtures/authorization-preload");
const { accountsAt, addPerson, addSpace, addTask, withKey } = await import("../service-accounts.test-fixture");
type Ask = import("../service-accounts.test-fixture").Ask;
type Level = import("../service-accounts.test-fixture").Level;
type Person = import("../service-accounts.test-fixture").Person;
type Space = import("../service-accounts.test-fixture").TestSpace;
type Task = import("../service-accounts.test-fixture").TestTask;
if (database) afterAll(() => database.drop());
setDefaultTimeout(60_000);

suiteFor(
  "database",
  "nats",
  "valkey",
)("the service accounts of a Space", () => {
  useTestSettings({ "security.rate_limit_per_second": 1000 });
  let anna: Person;
  let ben: Person;
  let bea: Person;
  let admin: Person;
  beforeAll(async () => {
    await initializeTestPlatform("spaces");
    [anna, ben, bea, admin] = [await addPerson("Anna"), await addPerson("Ben"), await addPerson("Bea"), await addPerson("Admin", true)];
  });

  const json = async <T>(response: Response, status = 200): Promise<T> => {
    const body = await response.text();
    expect({ status: response.status, body }).toEqual({ status, body });
    return JSON.parse(body) as T;
  };
  const createAccount = async (by: Person, space: Space, name: string, level: Level) => {
    const { account: made, key } = await json<{ account: { id: string }; key: { token: string } }>(
      await by.api(accountsAt(space), "POST", { name, level, key: { expiresAt: null } }),
      201,
    );
    return { id: made.id, api: withKey(key.token), token: key.token };
  };
  const accountsOf = async (by: Person, space: Space) =>
    (await json<{ items: { id: string; name: string; level: Level | null }[] }>(await by.api(accountsAt(space)))).items;
  type Entry = { id: string; principal: { serviceAccountId?: string }; permission: Level; displayName: string; atRest?: true };
  const entriesOf = async (by: Person, space: Space, query = "") =>
    (await json<Entry[]>(await by.api(`/${space.shortId}/access${query}`))).filter(({ principal }) => principal.serviceAccountId);
  const share = (by: Person, space: Space, principal: unknown, permission: Level) =>
    by.api(`/${space.shortId}/access`, "POST", { principal, permission });
  const account = (id: string) => ({ type: "service_account", serviceAccountId: id });
  const person = ({ id }: Person) => ({ type: "user", userId: id });
  const ownOf = async (owner: Person, name: string) => {
    const created = await asCore(() => serviceAccounts.createOwnOfPerson({ name, userId: owner.id }));
    if (!created.ok) throw new Error(created.error.message);
    return created.data.id;
  };
  const signInOf = async (serviceAccountId: string) => {
    const key = await asCore(() => serviceAccountCredentials.createApiToken({ serviceAccountId, name: "Key", scopes: null }));
    if (!key.ok) throw new Error(key.error.message);
    return withKey(key.data.token);
  };
  /** Reading the Space, changing a task, and reading who has access. */
  const reaches = async (api: Ask, space: Space, task: Task) => [
    (await api(`/${space.shortId}`)).status,
    (await api(`/${space.shortId}/items/${task.shortId}`, "PATCH", { priority: "high" })).status,
    (await api(`/${space.shortId}/access`)).status,
  ];

  test("somebody who manages the Space gives programs access, and nobody else sees or changes them", async () => {
    const [space, other] = [await addSpace(anna, "Launch"), await addSpace(anna, "Archive")];
    const [task, otherTask] = [await addTask(space, "Plan"), await addTask(other, "Sort")];
    await json(await share(anna, space, person(ben), "write"));
    const read = await createAccount(anna, space, "Lobby screen", "read");
    const write = await createAccount(anna, space, "Import", "write");
    const manage = await createAccount(anna, space, "Backup", "admin");
    expect(await reaches(read.api, space, task)).toEqual([200, 403, 403]);
    expect(await reaches(write.api, space, task)).toEqual([200, 200, 403]);
    expect(await reaches(manage.api, space, task)).toEqual([200, 200, 200]);
    for (const { api } of [read, write, manage]) expect(await reaches(api, other, otherTask)).toEqual([403, 403, 403]);
    expect((await accountsOf(anna, space)).map(({ name, level }) => `${name}: ${level}`).sort()).toEqual([
      "Backup: admin",
      "Import: write",
      "Lobby screen: read",
    ]);
    // Everybody with access of their own reads their names and levels, as for people and groups.
    const members = await json<{ displayName: string; permission: Level }[]>(await ben.api(`/${space.shortId}/access/members`));
    expect(members.map(({ displayName }) => displayName)).toEqual(expect.arrayContaining(["Backup", "Import", "Lobby screen"]));

    const path = `${accountsAt(space)}/${read.id}`;
    for (const [who, api, status] of [
      ["somebody with Write", ben.api, 403],
      ["somebody without access", bea.api, 404],
      ["an administrator of Cloud without access", admin.api, 404],
      ["an account that writes", write.api, 403],
      ["an account that manages", manage.api, 403],
    ] as const)
      for (const [at, method, body] of [
        [accountsAt(space), "GET", undefined],
        [accountsAt(space), "POST", { name: "Mine", level: "read", key: null }],
        [path, "PATCH", { level: "admin" }],
        [path, "DELETE", undefined],
      ] as const)
        expect({ who, method, status: (await api(at, method, body)).status }).toEqual({ who, method, status });

    await json(await anna.api(path, "PATCH", { level: "write" }));
    expect(await reaches(read.api, space, task)).toEqual([200, 200, 403]);
    await json(await anna.api(path, "DELETE"));
    expect((await read.api(`/${space.shortId}`)).status).toBe(401);
    expect((await entriesOf(anna, space)).map(({ principal }) => principal.serviceAccountId)).not.toContain(read.id);
  });

  test("a sign-in that may only read and write does not delete the Space or read who has access, also with an account that manages", async () => {
    const space = await addSpace(anna, "Scoped");
    const task = await addTask(space, "Plan");
    const { id, api } = await createAccount(anna, space, "Backup", "admin");
    await sql`UPDATE auth.service_account_credentials SET scopes = '{read,write}' WHERE service_account_id = ${id}::uuid`;
    expect(await reaches(api, space, task)).toEqual([200, 200, 403]);
    expect((await api(`/${space.shortId}`, "DELETE")).status).toBe(403);
    expect((await anna.api(`/${space.shortId}`)).status).toBe(200);
  });

  test("the list of access leaves out the accounts of the Space when asked, and never those from elsewhere", async () => {
    const [space, other] = [await addSpace(anna, "Listed"), await addSpace(anna, "Neighbour")];
    await createAccount(anna, space, "Lobby screen", "read");
    const neighbour = await createAccount(anna, other, "Neighbour", "read");
    const own = await ownOf(anna, "Wall screen");
    for (const id of [neighbour.id, own]) await json(await share(anna, space, account(id), "read"));
    expect(await entriesOf(anna, space)).toHaveLength(3);
    const ids = (await entriesOf(anna, space, "?ownAccounts=false")).map(({ principal }) => principal.serviceAccountId!);
    expect(ids.sort()).toEqual([neighbour.id, own].sort());
    // The settings show the accounts of the Space in a section of their own.
    const settings = await json<{ accessEntries: Entry[] }>(await anna.api(`/${space.shortId}/settings-context`));
    expect(settings.accessEntries.map(({ displayName }) => displayName)).not.toContain("Lobby screen");
    expect(settings.accessEntries.map(({ displayName }) => displayName)).toContain("Wall screen");
  });

  test("an account with rights of its own creates no Space", async () => {
    const own = await signInOf(await ownOf(anna, "Planner"));
    const ofSpace = await createAccount(anna, await addSpace(anna, "Home"), "Backup", "admin");
    const name = `Made ${crypto.randomUUID()}`;
    const made = () => sql`SELECT id FROM spaces.spaces WHERE name = ${name}`;
    for (const api of [own, ofSpace.api]) expect((await api("/", "POST", { name })).status).toBe(403);
    expect(await made()).toHaveLength(0);
    await json(await anna.api("/", "POST", { name }));
    expect(await made()).toHaveLength(1);
  });

  test("the addresses of the former API keys answer with the commands that took their place", async () => {
    const space = await addSpace(anna, "Moved");
    const key = await createAccount(anna, space, "Old script", "read");
    for (const api of [anna.api, key.api, withKey(key.token, { "accept-language": "de" })])
      for (const [method, path] of [
        ["GET", ""],
        ["POST", ""],
        ["DELETE", "/key001"],
      ] as const) {
        const { code, message } = await json<{ code: string; message: string }>(
          await api(`/${space.shortId}/api-keys${path}`, method),
          410,
        );
        expect(code).toBe("API_KEYS_MOVED");
        expect(message).toContain(`cld service-accounts ls spaces.space ${space.shortId}`);
        expect(message).toStartWith(api === anna.api || api === key.api ? "The API keys of a Space" : "Die API-Schlüssel eines Space");
      }
  });

  test("an own account of Anna reads and changes tasks and events, and rests while she does not manage the Space", async () => {
    const space = await addSpace(bea, "Together");
    const task = await addTask(space, "Plan");
    const annas = (await json<{ id: string }>(await share(bea, space, person(anna), "admin"))).id;
    const annaGets = async (permission: Level) => json(await bea.api(`/${space.shortId}/access/${annas}`, "PATCH", { permission }));
    const own = await ownOf(anna, "Anna's script");
    const api = await signInOf(own);
    expect((await share(bea, space, account(own), "write")).status).toBe(403);
    await json(await share(anna, space, account(own), "write"));

    const at = `/${space.shortId}/items`;
    const event = await json<{ id: string }>(
      await api(at, "POST", {
        columnId: space.column,
        title: "Kickoff",
        startsAt: "2027-02-01T09:00:00.000Z",
        endsAt: "2027-02-01T10:00:00.000Z",
      }),
    );
    for (const id of [event.id, task.shortId]) {
      await json(await api(`${at}/${id}`, "PATCH", { title: "Changed by the script" }));
      expect(await json(await api(`${at}/${id}`))).toMatchObject({ title: "Changed by the script" });
    }
    const states = async () => ({
      reached: await reaches(api, space, task),
      atRest: (await entriesOf(bea, space)).map((entry) => entry.atRest ?? false),
    });
    expect(await states()).toEqual({ reached: [200, 200, 403], atRest: [false] });
    await annaGets("write");
    expect(await states()).toEqual({ reached: [403, 403, 403], atRest: [true] });
    await annaGets("admin");
    expect(await states()).toEqual({ reached: [200, 200, 403], atRest: [false] });
    await json(await bea.api(`/${space.shortId}/access/${annas}`, "DELETE"));
    expect(await states()).toEqual({ reached: [403, 403, 403], atRest: [] });
  });

  test("a task is free while the account that holds it is disabled, and for good once it is deleted or taken off the task", async () => {
    const space = await addSpace(anna, "Held");
    const path = (task: Task, rest = "") => `/${space.shortId}/items/${task.shortId}${rest}`;
    const [first, second, third] = [
      await addTask(space, "Import the list"),
      await addTask(space, "Check the list"),
      await addTask(space, "Present the list"),
    ];
    const robot = await createAccount(anna, space, "Import", "write");
    for (const task of [first, second, third]) await json(await robot.api(path(task, "/claim"), "POST", { claimId: crypto.randomUUID() }));
    /** Who holds the task in the list and in its work, which tasks count as held, and what the history says of it. */
    const state = async (task: Task) => {
      const item = await json<{ claim: { actor: { id: string } } | null; assignees: { id: string }[] }>(await anna.api(path(task)));
      const work = await json<{ claim: { actor: { id: string } } | null }>(await anna.api(path(task, "/work")));
      const held = await json<{ items: { id: string }[] }>(
        await anna.api(`/${space.shortId}/items/filter`, "POST", { activity: "claimed" }),
      );
      const history = await json<{ data: { action: string; row: { details: string[] } }[] }>(await anna.api(path(task, "/activity")));
      expect(work.claim?.actor.id).toBe(item.claim?.actor.id);
      expect(held.items.some(({ id }) => id === task.shortId)).toBe(item.claim !== null);
      return {
        holder: item.claim?.actor.id ?? null,
        assigned: item.assignees.map(({ id }) => id),
        says: history.data.filter(({ action }) => action === "task.claimed").flatMap(({ row }) => row.details),
      };
    };
    const works = { holder: robot.id, assigned: [robot.id], says: [] };
    expect(await state(first)).toEqual(works);

    const enable = async (status: "active" | "disabled") => {
      const changed = await asCore(() => serviceAccounts.setStatus({ id: robot.id, status }));
      if (!changed.ok) throw new Error(changed.error.message);
    };
    await enable("disabled");
    const free = { holder: null, assigned: [robot.id], says: ["Free again: the service account is disabled"] };
    expect(await state(first)).toEqual(free);
    expect(await state(second)).toEqual(free);
    // A note of somebody else does not take the task.
    await json(await anna.api(path(first, "/progress"), "POST", { content: "Half of it is there" }));
    expect(await state(first)).toEqual(free);
    // Anna takes the account off one task and plans another one as an event. Only the first one is its task again.
    await json(await anna.api(path(second), "PATCH", { assigneeIds: [] }));
    await json(await anna.api(path(third), "PATCH", { startsAt: "2027-02-01T09:00:00.000Z", endsAt: "2027-02-01T10:00:00.000Z" }));
    await enable("active");
    expect(await state(first)).toEqual(works);
    expect(await state(second)).toEqual({ holder: null, assigned: [], says: [] });
    expect(await state(third)).toEqual({ holder: null, assigned: [robot.id], says: [] });

    await json(await anna.api(`${accountsAt(space)}/${robot.id}`, "DELETE"));
    expect(await state(first)).toEqual({
      holder: null,
      assigned: [],
      says: [expect.stringMatching(/^Free since .*\d.*: the service account was deleted$/)],
    });
    const claimId = crypto.randomUUID();
    await json(await anna.api(path(first, "/claim"), "POST", { claimId }));
    expect(await state(first)).toEqual({ holder: anna.id, assigned: [anna.id], says: [] });
  });

  test("an ID in other letters deletes no Space and ends no account", async () => {
    // It starts with a letter, so the other case is another ID.
    const space = await addSpace(anna, "Letters", { id: "7c1d9b2f-8e53-4a7c-8b4e-d2f3a5b7c9e1", shortId: testShortId() });
    const { id } = await createAccount(anna, space, "Backup", "read");
    for (const other of [space.shortId.toUpperCase(), space.id, space.id.toUpperCase()])
      expect((await anna.api(`/${other}`, "DELETE")).status).toBeOneOf([400, 404]);
    expect(await serviceAccounts.getActive({ id })).not.toBeNull();
    await json(await anna.api(`/${space.shortId}`, "DELETE"));
    expect(await serviceAccounts.getActive({ id })).toBeNull();
    expect(await sql`SELECT 1 FROM auth.access WHERE service_account_id = ${id}::uuid`).toHaveLength(0);
  });

  test("a change of the Space that the database ends for a lock asks to try again and saves nothing", async () => {
    const space = await addSpace(anna, "Busy");
    const at = `/${space.shortId}`;
    const template = await json<{ id: string }>(await anna.api(`${at}/templates`, "POST", { kind: "task", name: "Daily" }));
    const changes: Record<string, [table: string, event: string, row: string, change: () => Promise<Response>]> = {
      "the name": ["spaces", "UPDATE", "NEW.id", () => anna.api(at, "PATCH", { name: "Changed" })],
      "a share": ["space_access", "INSERT", "NEW.space_id", () => share(anna, space, { type: "public" }, "read")],
      "an account": [
        "space_access",
        "INSERT",
        "NEW.space_id",
        () => anna.api(accountsAt(space), "POST", { name: "Backup", level: "read", key: null }),
      ],
      "a status": ["columns", "INSERT", "NEW.space_id", () => anna.api(`${at}/columns`, "POST", { name: "Later" })],
      "a template": [
        "item_templates",
        "INSERT",
        "NEW.space_id",
        () => anna.api(`${at}/templates`, "POST", { kind: "task", name: "Weekly" }),
      ],
      "an edit of a template": [
        "item_templates",
        "UPDATE",
        "NEW.space_id",
        () => anna.api(`${at}/templates/${template.id}`, "PATCH", { name: "Every day" }),
      ],
      "the deletion": ["spaces", "DELETE", "OLD.id", () => anna.api(at, "DELETE")],
    };
    const stored = async () => {
      const [row] = await sql`SELECT (SELECT jsonb_agg(to_jsonb(s)) FROM spaces.spaces s WHERE id = ${space.id}::uuid) AS space,
        (SELECT count(*)::int FROM spaces.space_access WHERE space_id = ${space.id}::uuid) AS access,
        (SELECT count(*)::int FROM spaces.columns WHERE space_id = ${space.id}::uuid) AS columns,
        (SELECT jsonb_agg(name ORDER BY name) FROM spaces.item_templates WHERE space_id = ${space.id}::uuid) AS templates,
        (SELECT count(*)::int FROM auth.service_accounts WHERE owned_by_type = 'spaces.space' AND owned_by_id = ${space.shortId}) AS accounts`;
      return row;
    };
    const before = await stored();
    await sql`CREATE FUNCTION spaces.test_lock_conflict() RETURNS trigger AS $$ BEGIN
      RAISE EXCEPTION 'deadlock detected' USING ERRCODE = '40P01'; END $$ LANGUAGE plpgsql`.simple();
    try {
      for (const [name, [table, event, row, change]] of Object.entries(changes)) {
        await sql.unsafe(`CREATE TRIGGER test_lock_conflict BEFORE ${event} ON spaces.${table}
          FOR EACH ROW WHEN (${row} = '${space.id}') EXECUTE FUNCTION spaces.test_lock_conflict()`);
        try {
          expect({ name, status: (await change()).status }).toEqual({ name, status: 409 });
        } finally {
          await sql.unsafe(`DROP TRIGGER test_lock_conflict ON spaces.${table}`);
        }
        expect(await stored()).toEqual(before);
      }
    } finally {
      await sql`DROP FUNCTION spaces.test_lock_conflict()`;
    }
    for (const [name, [, , , change]] of Object.entries(changes)) expect({ name, ok: (await change()).ok }).toEqual({ name, ok: true });
  });

  test("a change of access while the Space is deleted never fails with an error of the database and leaves no entry", async () => {
    const changes = {
      share: (space: Space, id: string) => () => share(anna, space, account(id), "read"),
      change: (space: Space, _: string, entry: string) => () =>
        anna.api(`/${space.shortId}/access/${entry}`, "PATCH", { permission: "write" }),
      "take away": (space: Space, _: string, entry: string) => () => anna.api(`/${space.shortId}/access/${entry}`, "DELETE"),
    };
    for (const [name, change] of Object.entries(changes))
      for (const first of ["the deletion", "the change"]) {
        const space = await addSpace(anna, "Contested");
        // The deletion ends this account, and the change holds it.
        const { id } = await createAccount(anna, space, "Backup", "read");
        const [entry] = await entriesOf(anna, space);
        if (name === "share") await json(await anna.api(`/${space.shortId}/access/${entry!.id}`, "DELETE"));
        const remove = () => anna.api(`/${space.shortId}`, "DELETE");
        const other = change(space, id, entry!.id);
        const answers = await inLockOrder(
          (holder) => holder`SELECT 1 FROM spaces.spaces WHERE id = ${space.id}::uuid FOR UPDATE`,
          first === "the deletion" ? [remove, other] : [other, remove],
        );
        for (const { status } of answers)
          expect({ name, first, status, known: [200, 404, 409].includes(status) }).toMatchObject({ known: true });
        // Whoever was told to try again can do so.
        const removed = answers[first === "the deletion" ? 0 : 1]!;
        if (removed.status === 409) expect((await remove()).status).toBe(200);
        expect(await sql`SELECT 1 FROM spaces.space_access WHERE space_id = ${space.id}::uuid`).toHaveLength(0);
        expect(await sql`SELECT 1 FROM auth.access WHERE service_account_id = ${id}::uuid`).toHaveLength(0);
        expect((await other()).status).toBeOneOf([403, 404]);
      }
  });
});
