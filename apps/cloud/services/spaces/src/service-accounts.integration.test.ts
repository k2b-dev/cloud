import { afterAll, beforeAll, describe, expect } from "bun:test";
import { sql } from "@k2b/cloud";
import type { CapabilityExecutionContext, User } from "@k2b/cloud/contracts";
import type { RequestAuthority } from "@k2b/cloud/server";
import { type ServiceAccount, serviceAccounts } from "@k2b/cloud/services";
import type { ServiceError } from "@k2b/stdlib";
import { insertCodeAccount } from "../../../../../scripts/fixtures/code-account";
import { asCore, bindProcessApplicationId, clearProcessApplicationId } from "../../../../../scripts/fixtures/platform";
import { initializeTestPlatform, testFor, testInfra, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { bindTransactionPoolGuard, expectNoSecondPoolConnection } from "../../../../../scripts/fixtures/transaction-pool-guard";
import { spacesCapabilities } from "./capabilities";
import { ItemFilterSchema, MAX_ITEM_REACTION_EMOJI } from "./contracts";
import { newShortId } from "./lib/short-id";
import { spacePermissions, spaceRule } from "./permissions";
import { loadPwaTask } from "./pwa/task";
import { spacesService } from "./service";
import {
  getActorsSpacePermissions,
  grantSpaceAccess,
  listSpaceAccess,
  revokeSpaceAccess,
  type SpaceAccessCaller,
  updateSpaceAccessPermission,
} from "./service/access";
import * as activity from "./service/activity";
import * as comments from "./service/comments";
import { loadOverviewCounts, loadOverviewWork, loadSpacesSidebar } from "./service/overview";
import { actingAccount, readerOf } from "./service/people";
import * as reactions from "./service/reactions";
import * as taskWork from "./service/task-work";
import * as wormholes from "./service/wormholes";

const accountTest = testFor("database", "nats", "valkey");
type Answer<T> = { ok: true; data: T } | { ok: false; error: ServiceError | string; status?: number };
const must = <T>(result: Answer<T>): T => {
  if (!result.ok) throw new Error(typeof result.error === "string" ? result.error : result.error.message);
  return result.data;
};
/** A refusal is its HTTP status. */
const status = (result: { ok: boolean; error?: ServiceError | string; status?: number }): number =>
  result.ok ? 200 : (result.status ?? (typeof result.error === "object" ? result.error.status : 500));

type Level = "none" | "read" | "write" | "admin";
type SignIn = { scopes: string[]; unscoped?: true };
const EVERYTHING: SignIn = { scopes: [], unscoped: true };
const LEVELS = ["none", "read", "write", "admin"] as const;
const dateConfig = { locale: "en", timeZone: "UTC" };

const userOf = (name: string): User => ({
  id: crypto.randomUUID(),
  uid: `spaces-accounts-${name.toLowerCase()}-${crypto.randomUUID().slice(0, 8)}`,
  roles: ["user"],
  provider: "local",
  profile: "user",
  givenname: name,
  sn: "Test",
  displayName: `${name} Test`,
  mail: null,
  avatarHash: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
  ipa: null,
});

const browserOf = (user: User): RequestAuthority => ({
  actor: { kind: "user", user },
  accessSubject: { type: "user", userId: user.id },
  credentialKind: "session",
  scopes: [],
});
const programOf = (account: ServiceAccount, person: User | null, signIn: SignIn = EVERYTHING): RequestAuthority => {
  const owner = account.access === "owner" ? person : null;
  return {
    actor: { kind: "service_account", serviceAccount: account, delegatedUser: owner, credentialId: crypto.randomUUID(), ...signIn },
    accessSubject: owner
      ? { type: "user", userId: owner.id, delegatedByServiceAccountId: account.id }
      : { type: "service_account", serviceAccountId: account.id },
    credentialKind: "api_key",
    scopes: signIn.scopes,
  };
};

describe("Service accounts in Spaces", () => {
  const anna = userOf("Anna");
  const ben = userOf("Ben");
  const cleo = userOf("Cleo");
  const manager = browserOf(anna);
  let database: Awaited<ReturnType<typeof useMigratedDatabase>> | undefined;
  /** A Space that nobody but Anna reaches. Its title and the title of its task must appear nowhere else. */
  let shut: Awaited<ReturnType<typeof fixture>>;

  beforeAll(async () => {
    if (!testInfra.database || !testInfra.nats || !testInfra.valkey) return;
    database = await useMigratedDatabase("spaces_accounts");
    // Only the application itself can end its objects.
    await initializeTestPlatform("spaces");
    clearProcessApplicationId();
    bindProcessApplicationId("spaces");
    for (const user of [anna, ben, cleo])
      await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name)
        VALUES (${user.id}::uuid, ${user.uid}, 'local', 'user', ${user.displayName})`;
    shut = await fixture("Shut");
  }, 120_000);
  afterAll(async () => {
    if (!database) return;
    clearProcessApplicationId();
    await database.drop();
  });

  const fixture = async (name: string) => {
    const space = must(
      await spacesService.space.create({
        data: { name, color: "#6366f1" },
        creatorId: anna.id,
        actor: { kind: "user", id: anna.id },
        locale: "en",
      }),
    );
    const detail = (await spacesService.space.getDetail({ id: space.id }))!;
    const [named] = await sql<{ short_id: string }[]>`SELECT short_id FROM spaces.spaces WHERE id = ${space.id}::uuid`;
    const columnId = detail.columns.find((column) => !column.isDone)!.id;
    const add = async (title: string, event = false) => {
      const [row] = await sql<{ id: string; short_id: string }[]>`
        INSERT INTO spaces.items (short_id, space_id, column_id, title, starts_at, ends_at)
        VALUES (${newShortId()}, ${space.id}::uuid, ${columnId}::uuid, ${title},
          CASE WHEN ${event} THEN now() + interval '1 hour' END, CASE WHEN ${event} THEN now() + interval '2 hours' END)
        RETURNING id, short_id`;
      return { id: row!.id, shortId: row!.short_id };
    };
    return {
      id: space.id,
      shortId: named!.short_id,
      name,
      columnId,
      add,
      task: await add(`${name} task`),
      event: await add(`${name} event`, true),
    };
  };
  type Fixture = Awaited<ReturnType<typeof fixture>>;
  type Principal = Parameters<typeof grantSpaceAccess>[0]["principal"];
  const share = async (space: Fixture, principal: Principal, permission: Level, caller: SpaceAccessCaller = manager) =>
    permission === "none" ? null : must(await grantSpaceAccess({ spaceId: space.id, principal, permission, caller }));
  const accountPrincipal = (account: { id: string }) => ({ type: "service_account" as const, serviceAccountId: account.id });

  const contextOf = (authority: RequestAuthority, space?: Fixture): CapabilityExecutionContext => ({
    actor: authority.actor,
    accessSubject: authority.accessSubject,
    authority,
    user: authority.actor.kind === "user" ? authority.actor.user : authority.actor.delegatedUser,
    locale: "en",
    requestId: crypto.randomUUID(),
    idempotencyKey: crypto.randomUUID(),
    origin: "app",
    signal: new AbortController().signal,
    ...(space ? { target: { type: "spaces.space", id: space.shortId } } : {}),
  });
  const query = async (name: keyof typeof spacesCapabilities.queries, input: unknown, authority: RequestAuthority) => {
    const definition = spacesCapabilities.queries[name] as unknown as {
      input: { parse: (value: unknown) => unknown };
      run: (input: unknown, context: CapabilityExecutionContext) => Promise<Answer<{ data: unknown }>>;
    };
    const answer = await definition.run(definition.input.parse(input), contextOf(authority));
    // The address of a calendar is in no answer of a capability, whoever asks. Code has no other way to Spaces.
    expect(JSON.stringify(answer)).not.toMatch(/icalToken|ical_token|calendar\/ical\//);
    return answer;
  };
  const act = async (name: keyof typeof spacesCapabilities.actions, input: unknown, authority: RequestAuthority, space: Fixture) => {
    const definition = spacesCapabilities.actions[name] as unknown as {
      input: { parse: (value: unknown) => unknown };
      run: (input: unknown, context: CapabilityExecutionContext) => Promise<Answer<{ data: unknown }>>;
    };
    return definition.run(definition.input.parse(input), contextOf(authority, space));
  };

  /** What one caller gets for each thing somebody can do in Spaces. Every line is a request of its own. */
  const answers = async (open: Fixture, caller: RequestAuthority) => {
    const holds = (text: string) => [...(text.includes(open.name) ? ["open"] : []), ...(text.includes(shut.name) ? ["shut"] : [])];
    const lists = async (name: keyof typeof spacesCapabilities.queries, input: unknown) => {
      const result = await query(name, input, caller);
      return result.ok ? holds(JSON.stringify(result.data.data)) : status(result);
    };
    const now = Date.now();
    const agenda = { from: new Date(now - 3_600_000).toISOString(), to: new Date(now + 86_400_000).toISOString() };
    const permissions = spacePermissions(caller);
    const reader = readerOf(caller.accessSubject, "en");
    const [live] = await getActorsSpacePermissions(open.id, [{ actor: caller.actor, subject: caller.accessSubject }]);
    const [closed] = await getActorsSpacePermissions(shut.id, [{ actor: caller.actor, subject: caller.accessSubject }]);
    const claimId = crypto.randomUUID();
    const claimed = await act("task.claim", { itemId: open.task.shortId, claimId }, caller, open);
    const mine = claimed.ok ? holds(JSON.stringify(await loadOverviewWork({ reader, view: "mine", dateConfig }))) : null;
    const today = await query("today", {}, caller);
    const counted = today.ok ? (today.data.data as { openTasks: number }).openTasks : status(today);
    if (claimed.ok) must(await act("task.release", { itemId: open.task.shortId, claimId }, caller, open));
    const doomed = await open.add(`${open.name} doomed`);
    const made = `${open.name} made`;
    const got = {
      list: await lists("space.list", {}),
      search: await lists("space.search", { query: "", tags: [], limit: 20 }),
      items: await lists("item.search", { query: "task", tags: [], limit: 20 }),
      focus: await lists("task.focus", {}),
      agenda: await lists("event.agenda", agenda),
      containers: await lists("space.containers", {}),
      activity: holds(JSON.stringify((await activity.list({ subject: caller.accessSubject, locale: "en" })).items)),
      sidebar: holds(JSON.stringify(await loadSpacesSidebar({ reader, dateConfig }))),
      space: status(await query("space.read", { id: open.shortId }, caller)),
      task: status(await query("item.read", { id: open.task.shortId }, caller)),
      shutSpace: status(await query("space.read", { id: shut.shortId }, caller)),
      shutTask: status(await query("item.read", { id: shut.task.shortId }, caller)),
      live,
      shutLive: closed,
      level: await permissions.level(spaceRule, open.id),
      claim: status(claimed),
      mine,
      counted,
      create: status(await act("task.create", { title: made, columnId: await columnOf(open) }, caller, open)),
      comment: status(await act("comment.create", { itemId: open.task.shortId, content: "Noted" }, caller, open)),
      react: status(await act("reaction.add", { itemId: open.task.shortId, emoji: "👍" }, caller, open)),
      remove: status(await act("item.delete", { itemId: doomed.shortId }, caller, open)),
      access: status(
        await grantSpaceAccess({ spaceId: open.id, principal: { type: "authenticated" }, permission: "read", caller }).then(
          async (made) => {
            if (made.ok) must(await revokeSpaceAccess({ spaceId: open.id, accessId: made.data.id, caller: manager }));
            return made;
          },
        ),
      ),
      wormholes: status(await wormholes.listDestinations({ sourceSpaceId: open.id, actor: { authority: caller, permissions } })),
    };
    // What this caller leaves behind, the next one would count.
    await sql`DELETE FROM spaces.items WHERE id = ${doomed.id}::uuid OR (space_id = ${open.id}::uuid AND title = ${made})`;
    return got;
  };
  const columnOf = async (space: Fixture) =>
    (await sql<{ short_id: string }[]>`SELECT short_id FROM spaces.columns WHERE id = ${space.columnId}::uuid`)[0]!.short_id;

  type Answers = Awaited<ReturnType<typeof answers>>;
  const stranger: Answers = {
    list: [],
    search: [],
    items: [],
    focus: [],
    agenda: [],
    containers: [],
    activity: [],
    sidebar: [],
    space: 404,
    task: 404,
    shutSpace: 404,
    shutTask: 404,
    live: "none",
    shutLive: "none",
    level: "none",
    claim: 404,
    mine: null,
    counted: 0,
    create: 404,
    comment: 404,
    react: 404,
    remove: 404,
    access: 403,
    wormholes: 403,
  };
  const reads: Answers = {
    ...stranger,
    list: ["open"],
    search: ["open"],
    items: ["open"],
    focus: ["open"],
    agenda: ["open"],
    containers: ["open"],
    // The task and the event of the shared Space.
    counted: 2,
    activity: ["open"],
    sidebar: ["open"],
    space: 200,
    task: 200,
    live: "read",
    level: "read",
  };
  const writes: Answers = {
    ...reads,
    live: "write",
    level: "write",
    claim: 200,
    mine: ["open"],
    create: 200,
    comment: 200,
    react: 200,
    remove: 200,
  };
  const manages: Answers = { ...writes, live: "admin", level: "admin", access: 200, wormholes: 200 };
  const asPerson: Record<Level, Answers> = { none: stranger, read: reads, write: writes, admin: manages };

  let names = 0;
  /** Every sort of account that has rights of its own. `open` is the Space that the test shares with it. */
  const sorts = {
    own: async () => must(await asCore(() => serviceAccounts.createOwnOfPerson({ name: `Own ${++names}`, userId: anna.id }))),
    "the Space": async (open: Fixture) =>
      must(
        await serviceAccounts.createResourceBound({
          name: `Key ${++names}`,
          appId: "spaces",
          resourceType: "space",
          resourceId: open.shortId,
        }),
      ),
    "another Space": async () =>
      must(
        await serviceAccounts.createResourceBound({
          name: `Key ${++names}`,
          appId: "spaces",
          resourceType: "space",
          resourceId: shut.shortId,
        }),
      ),
    organization: async () => must(await serviceAccounts.createStandalone({ name: `Import ${++names}` })),
    code: async (open: Fixture) => {
      const { id } = await insertCodeAccount(`spaces.space:${open.shortId}`, { title: "Entry form" });
      return (await serviceAccounts.get({ id }))!;
    },
  };
  type Sort = keyof typeof sorts;
  const program = async (person: User, name = `Script ${++names}`) =>
    must(await asCore(() => serviceAccounts.createUserDelegated({ name, delegatedUserId: person.id })));
  /** Only an account of the Space itself or of the organization may manage it. */
  const mayManage = (sort: Sort) => sort === "the Space" || sort === "organization";

  for (const by of ["the browser", "a program with all their rights"])
    accountTest(
      `a person gets with ${by} what the entries of a Space say`,
      async () => {
        for (const level of LEVELS) {
          const person = userOf("Reader");
          await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name)
            VALUES (${person.id}::uuid, ${person.uid}, 'local', 'user', ${person.displayName})`;
          const open = await fixture(`Open ${level}`);
          await share(open, { type: "user", userId: person.id }, level);
          const caller = by === "the browser" ? browserOf(person) : programOf(await program(person), person);
          expect(await answers(open, caller)).toEqual(asPerson[level]);
        }
      },
      120_000,
    );

  for (const sort of Object.keys(sorts) as Sort[])
    accountTest(
      `an account of the sort "${sort}" gets what the entries of a Space say, like a person`,
      async () => {
        for (const level of LEVELS) {
          const open = await fixture(`Open ${level}`);
          const account = await sorts[sort](open);
          if (level === "admin" && !mayManage(sort)) {
            expect(
              await grantSpaceAccess({ spaceId: open.id, principal: accountPrincipal(account), permission: level, caller: manager }),
            ).toMatchObject({ ok: false });
            continue;
          }
          await share(open, accountPrincipal(account), level);
          expect(await answers(open, programOf(account, null))).toEqual(asPerson[level]);
        }
      },
      120_000,
    );

  accountTest(
    "a public entry with Edit lets people and accounts of the organization write, an account of a Space, an own account and Code only read, and one for everyone signed in means people only",
    async () => {
      const open = await fixture("Public");
      const entry = (await share(open, { type: "public" }, "write"))!;
      const all = [...(Object.keys(sorts) as Sort[]), "program" as const];
      const callers = await Promise.all(
        all.map(async (sort) => (sort === "program" ? programOf(await program(ben), ben) : programOf(await sorts[sort](open), null))),
      );
      for (const [index, caller] of callers.entries()) {
        const sort = all[index]!;
        const expected = sort === "program" || sort === "organization" ? writes : reads;
        expect({ sort, ...(await answers(open, caller)) }).toEqual({ sort, ...expected });
      }
      must(await revokeSpaceAccess({ spaceId: open.id, accessId: entry.id, caller: manager }));
      await share(open, { type: "authenticated" }, "write");
      for (const [index, caller] of callers.entries()) {
        const sort = all[index]!;
        const seen = await answers(open, caller);
        const expected = sort === "program" ? "write" : "none";
        expect({ sort, level: seen.level, list: seen.list, comment: seen.comment }).toEqual({
          sort,
          level: expected,
          list: asPerson[expected].list,
          comment: asPerson[expected].comment,
        });
      }
      must(await spacesService.space.remove({ id: open.id }));
    },
    120_000,
  );

  accountTest(
    "the account with which an application signs in gets only what is public, also in a Space whose entry names it",
    async () => {
      const app = "greenhouse";
      const account = must(
        await serviceAccounts.createResourceBound({ name: "Greenhouse", appId: app, resourceType: "cloud.app", resourceId: app }),
      );
      const caller = programOf(account, null);
      const named = await fixture("Entry");
      expect(
        await grantSpaceAccess({ spaceId: named.id, principal: accountPrincipal(account), permission: "write", caller: manager }),
      ).toMatchObject({ ok: false, error: { code: "ACCOUNT_ONLY_SIGNS_APP_IN", status: 403 } });
      // The service refuses such an entry, so this one is written directly.
      await sql`WITH entry AS (
          INSERT INTO auth.access (service_account_id, permission) VALUES (${account.id}::uuid, 'write') RETURNING id
        ) INSERT INTO spaces.space_access (space_id, access_id) SELECT ${named.id}::uuid, id FROM entry`;
      expect(await answers(named, caller)).toEqual(stranger);
      const open = await fixture("Meadow");
      await share(open, { type: "public" }, "write");
      expect(await answers(open, caller)).toEqual(writes);
      expect(await answers(named, caller)).toMatchObject({
        list: [],
        search: [],
        items: [],
        activity: [],
        sidebar: [],
        task: 404,
        level: "none",
      });
      must(await spacesService.space.remove({ id: open.id }));
    },
    60_000,
  );

  accountTest(
    "the lower of access and sign-in counts for every account and for the program of a person",
    async () => {
      for (const [scopes, level] of [
        [["read"], "read"],
        [["spaces:read"], "read"],
        [["read", "write"], "write"],
        [["spaces:read", "spaces:write"], "write"],
        [["files:read"], "none"],
        [[], "none"],
      ] as const)
        for (const sort of ["program", "own", "the Space", "organization", "code"] as const) {
          const open = await fixture(`Limited ${level}`);
          const person = userOf("Limited");
          await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name)
            VALUES (${person.id}::uuid, ${person.uid}, 'local', 'user', ${person.displayName})`;
          const account = sort === "program" ? await program(person) : await sorts[sort](open);
          await share(
            open,
            sort === "program" ? { type: "user", userId: person.id } : accountPrincipal(account),
            sort === "own" || sort === "code" ? "write" : "admin",
          );
          const seen = await answers(open, programOf(account, person, { scopes: [...scopes] }));
          const expected = asPerson[level];
          // A sign-in that may not read at all is refused by the lists; the API refuses its other reads in the same way.
          const refused = level === "none" ? { list: 403, focus: 403, agenda: 403, containers: 403, counted: 403 } : {};
          const { activity: _activity, sidebar: _sidebar, ...rest } = seen;
          const { activity: _a, sidebar: _s, ...wanted } = expected;
          expect({ sort, scopes, ...rest }).toEqual({ sort, scopes, ...wanted, ...refused });
        }
    },
    240_000,
  );

  accountTest("an own account and an account of a Space create no Space, and name none through the end of a wormhole", async () => {
    const open = await fixture("Source");
    const key = await sorts["the Space"](open);
    await share(open, accountPrincipal(key), "admin");
    const [target] = await sql<{ id: string }[]>`SELECT id FROM spaces.columns WHERE space_id = ${shut.id}::uuid LIMIT 1`;
    must(
      await wormholes.create({
        sourceSpaceId: open.id,
        data: { targetColumnId: target!.id, color: "#6366f1" } as Parameters<typeof wormholes.create>[0]["data"],
        actor: { authority: manager, permissions: spacePermissions(manager) },
      }),
    );
    const authority = programOf(key, null);
    const actor = { authority, permissions: spacePermissions(authority) };
    expect(must(await wormholes.listDestinations({ sourceSpaceId: open.id, actor }))).toEqual([]);
    expect(JSON.stringify(must(await wormholes.listConfigured({ sourceSpaceId: open.id, actor })))).not.toContain(shut.name);
    expect(
      must(
        await wormholes.listDestinations({ sourceSpaceId: open.id, actor: { authority: manager, permissions: spacePermissions(manager) } }),
      ).length,
    ).toBeGreaterThan(0);
  });

  const work = (space: Fixture, authority: RequestAuthority, itemId = space.task.id) => ({
    itemId,
    spaceId: space.id,
    actor: actingAccount(authority),
    authority,
  });
  const assignees = async (itemId: string) =>
    sql<{ user_id: string | null; service_account_id: string | null }[]>`
      SELECT user_id, service_account_id FROM spaces.item_assignees WHERE item_id = ${itemId}::uuid`;
  const mineOf = async (authority: RequestAuthority) => {
    const reader = readerOf(authority.accessSubject, "en");
    const listed = await loadOverviewWork({ reader, view: "mine", dateConfig });
    expect(listed.counts.mine).toBe((await loadOverviewCounts({ reader, dateConfig })).mine);
    return listed.items.map((item) => item.title);
  };

  accountTest(
    "a task that the person or their program took belongs to both, and to nobody else",
    async () => {
      const script = await program(ben, "Backup script");
      const own = must(await asCore(() => serviceAccounts.createOwnOfPerson({ name: "Alone", userId: ben.id })));
      const browser = browserOf(ben);
      const byProgram = programOf(script, ben);
      const alone = programOf(own, null);
      const someone = browserOf(cleo);
      for (const [begins, goesOn] of [
        [byProgram, browser],
        [browser, byProgram],
      ] as const) {
        const open = await fixture(`Work ${++names}`);
        await share(open, { type: "user", userId: ben.id }, "admin");
        await share(open, { type: "user", userId: cleo.id }, "write");
        await share(open, accountPrincipal(own), "write", browser);
        const claimId = crypto.randomUUID();
        must(await taskWork.change({ ...work(open, begins), operation: "claim", claimId }));
        expect(await assignees(open.task.id)).toEqual([{ user_id: ben.id, service_account_id: null }]);
        for (const caller of [browser, byProgram]) expect(await mineOf(caller)).toContain(`${open.name} task`);
        for (const caller of [alone, someone]) expect(await mineOf(caller)).toEqual([]);
        // The same claim sent again from the other side is the same claim.
        must(await taskWork.change({ ...work(open, goesOn), operation: "claim", claimId }));
        for (const caller of [alone, someone]) {
          expect(await taskWork.change({ ...work(open, caller), operation: "claim", claimId })).toMatchObject({ ok: false, status: 409 });
          expect(await taskWork.change({ ...work(open, caller), operation: "progress", claimId, content: "Not mine" })).toMatchObject({
            ok: false,
            status: 409,
          });
          expect(await taskWork.change({ ...work(open, caller), operation: "release", claimId })).toMatchObject({ ok: false, status: 409 });
        }
        must(await taskWork.change({ ...work(open, goesOn), operation: "progress", claimId, content: "Half done" }));
        const shown = (await spacesService.item.get({ id: open.task.id, viewer: readerOf(someone.accessSubject, "en") }))!;
        expect(shown.claim).toMatchObject({
          id: claimId,
          actor: { kind: "user", id: ben.id },
          displayName: begins === byProgram ? "Ben Test via Backup script" : "Ben Test",
        });
        must(await taskWork.change({ ...work(open, goesOn), operation: "release", claimId }));
        expect(await assignees(open.task.id)).toHaveLength(1);
        const filtered = async (caller: RequestAuthority) =>
          (
            await spacesService.item.listFiltered({
              spaceId: open.id,
              viewer: readerOf(caller.accessSubject, "en"),
              filter: ItemFilterSchema.parse({ type: "task", assignedTo: "me" }),
            })
          ).items.length;
        expect([await filtered(browser), await filtered(byProgram), await filtered(alone), await filtered(someone)]).toEqual([1, 1, 0, 0]);

        // Somebody else ends the claim only with `force`, and then the person is no longer assigned.
        const again = crypto.randomUUID();
        must(await taskWork.change({ ...work(open, begins), operation: "claim", claimId: again }));
        expect(await taskWork.change({ ...work(open, someone), operation: "release", claimId: again })).toMatchObject({
          ok: false,
          status: 409,
        });
        must(await taskWork.change({ ...work(open, someone), operation: "release", claimId: again, force: true }));
        expect(await assignees(open.task.id)).toEqual([]);
        // Whoever takes the person off the task ends the claim of the program too.
        const third = crypto.randomUUID();
        must(await taskWork.change({ ...work(open, begins), operation: "claim", claimId: third }));
        const taken = await spacesService.item.setAssignees({
          id: open.task.id,
          userIds: [],
          claimId: third,
          force: true,
          actor: { kind: "user", id: cleo.id },
        });
        expect(taken).toMatchObject({ ok: true });
        expect((await taskWork.read(open.task.id)).claim).toBeNull();
      }
    },
    120_000,
  );

  accountTest("an opened and a changed task name who holds it in the language of the reader", async () => {
    const open = await fixture("Held");
    await share(open, { type: "user", userId: ben.id }, "write");
    const script = programOf(await program(ben, "Backup script"), ben);
    must(await taskWork.change({ ...work(open, script), operation: "claim", claimId: crypto.randomUUID() }));
    const { id } = open.task;
    // A name is read over a connection of its own, so never while the change still holds one.
    const unguard = bindTransactionPoolGuard();
    for (const [locale, name] of [
      ["en", "Ben Test via Backup script"],
      ["de", "Ben Test über Backup script"],
    ] as const) {
      const actor = { kind: "user" as const, id: anna.id };
      const opened = {
        viewer: await spacesService.item.get({ id, viewer: readerOf(manager.accessSubject, locale) }),
        language: await spacesService.item.get({ id, locale }),
        phone: await loadPwaTask({
          spaceShortId: open.shortId,
          taskShortId: open.task.shortId,
          permissions: spacePermissions(manager),
          locale,
        }),
        updated: must(await spacesService.item.update({ id, data: { priority: "high" }, actor, locale })),
        moved: must(await spacesService.item.move({ id, columnId: open.columnId, actor, locale })),
        reopened: must(await spacesService.item.setCompleted({ id, completed: false, actor, locale })),
      };
      for (const [way, task] of Object.entries(opened)) expect({ way, name: task?.claim?.displayName }).toEqual({ way, name });
    }
    unguard();
    expectNoSecondPoolConnection();
  });

  accountTest("an own account claims, comments and reacts for itself", async () => {
    const open = await fixture("Alone");
    const own = await sorts.own();
    await share(open, accountPrincipal(own), "write");
    const caller = programOf(own, null);
    const claimId = crypto.randomUUID();
    must(await taskWork.change({ ...work(open, caller), operation: "claim", claimId }));
    expect(await assignees(open.task.id)).toEqual([{ user_id: null, service_account_id: own.id }]);
    expect(await mineOf(caller)).toEqual(["Alone task"]);
    expect(await mineOf(manager)).not.toContain("Alone task");
    expect(await taskWork.change({ ...work(open, manager), operation: "release", claimId })).toMatchObject({ ok: false, status: 409 });
  });

  accountTest(
    "a comment sent twice stands once, and either side edits and deletes it",
    async () => {
      const open = await fixture("Comments");
      await share(open, { type: "user", userId: ben.id }, "admin");
      const own = must(await asCore(() => serviceAccounts.createOwnOfPerson({ name: "Commenter", userId: ben.id })));
      const script = await program(ben, "Comment script");
      const other = await program(ben, "Second script");
      const writes = [browserOf(ben), programOf(script, ben), programOf(other, ben)];
      const outsiders = [browserOf(cleo), manager, programOf(own, null)];
      const as = (authority: RequestAuthority) => ({ author: actingAccount(authority), reader: readerOf(authority.accessSubject, "en") });
      for (const first of writes) {
        const task = await open.add("Discussed");
        const request = { requestId: crypto.randomUUID(), itemId: task.id, content: "Checked the backup" };
        const made = await Promise.all([first, ...writes].map((authority) => comments.create({ ...request, ...as(authority) })));
        expect(new Set(made.map((result) => must(result).id)).size).toBe(1);
        for (const outsider of outsiders)
          expect(await comments.create({ ...request, ...as(outsider) })).toMatchObject({ ok: false, status: 409 });
        const { items, total } = await comments.list({ itemId: task.id, reader: as(browserOf(cleo)).reader });
        expect([total, items.length]).toEqual([1, 1]);
        const id = items[0]!.id;
        for (const outsider of outsiders) {
          expect(await comments.get({ id, reader: as(outsider).reader })).toMatchObject({ canEdit: false, canDelete: false });
          expect(await comments.update({ id, content: "Changed", ...as(outsider) })).toMatchObject({ ok: false, status: 403 });
          expect(await comments.remove({ id, ...as(outsider) })).toMatchObject({ ok: false, status: 403 });
        }
        for (const authority of writes)
          expect(must(await comments.update({ id, content: `By ${as(authority).author.id}`, ...as(authority) }))).toMatchObject({
            canEdit: true,
            userId: ben.id,
          });
        must(await comments.remove({ id, ...as(writes[(writes.indexOf(first) + 1) % writes.length]!) }));
        expect(await comments.get({ id, reader: null })).toBeNull();
      }
    },
    120_000,
  );

  accountTest("a person and their programs react as one, also where both reacted before", async () => {
    const open = await fixture("Reactions");
    const script = programOf(await program(ben, "Reacting script"), ben);
    const browser = browserOf(ben);
    const own = programOf(must(await asCore(() => serviceAccounts.createOwnOfPerson({ name: "Own reactor", userId: ben.id }))), null);
    const as = (authority: RequestAuthority) => ({ actor: actingAccount(authority), reader: readerOf(authority.accessSubject, "en") });
    const react = (authority: RequestAuthority, emoji = "👍") => ({ itemId: open.task.id, spaceId: open.id, emoji, ...as(authority) });
    must(await reactions.add(react(script)));
    must(await reactions.add(react(browser)));
    must(await reactions.add(react(own)));
    const seen = async (authority: RequestAuthority) =>
      (await reactions.listForItem(open.task.id, as(authority).reader)).map(({ emoji, count, own: mine }) => ({ emoji, count, mine }));
    for (const authority of [browser, script, own]) expect(await seen(authority)).toEqual([{ emoji: "👍", count: 2, mine: true }]);
    expect(await seen(manager)).toEqual([{ emoji: "👍", count: 2, mine: false }]);
    // Both rows can stand from before. They count as one, and taking the reaction back takes both.
    await sql`INSERT INTO spaces.item_reactions (item_id, emoji, user_id) VALUES (${open.task.id}::uuid, '👍', ${ben.id}::uuid)`;
    expect(await seen(browser)).toEqual([{ emoji: "👍", count: 2, mine: true }]);
    must(await reactions.remove(react(browser)));
    for (const authority of [browser, script]) expect(await seen(authority)).toEqual([{ emoji: "👍", count: 1, mine: false }]);
    expect(await seen(own)).toEqual([{ emoji: "👍", count: 1, mine: true }]);
  });

  accountTest("a reaction on a task where somebody else reacted reads the names after its transaction", async () => {
    const open = await fixture("Reacted");
    await share(open, { type: "user", userId: ben.id }, "write");
    const react = (authority: RequestAuthority) => ({
      itemId: open.task.id,
      spaceId: open.id,
      emoji: "👍",
      actor: actingAccount(authority),
      reader: readerOf(authority.accessSubject, "en"),
    });
    const bens = { emoji: "👍", people: [expect.objectContaining({ displayName: "Ben Test" })] };
    must(await reactions.add(react(browserOf(ben))));
    // A name is read over a connection of its own, so never while the change still holds one.
    const unguard = bindTransactionPoolGuard();
    for (const [change, count, own] of [
      [reactions.add, 2, true],
      [reactions.add, 2, true],
      [reactions.remove, 1, false],
      [reactions.remove, 1, false],
    ] as const)
      expect(must(await change(react(manager))).reactions).toEqual([{ ...bens, count, own }]);
    unguard();
    expectNoSecondPoolConnection();
  });

  accountTest("a reaction that nobody sees any more takes no place among the different emoji", async () => {
    const open = await fixture("Crowded");
    const dora = userOf("Dora");
    await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name)
      VALUES (${dora.id}::uuid, ${dora.uid}, 'local', 'user', ${dora.displayName})`;
    const [left, last, tooMany, ...others] = [..."🎉🚀🐙👍👀🔥🌱🌵🍀🍁🍄🍇🍉🍋🍌🍍🍎🍐🍑🍒🍓🍔"].slice(0, MAX_ITEM_REACTION_EMOJI + 2);
    const reader = readerOf(manager.accessSubject, "en");
    const react = async (authority: RequestAuthority, emoji: string) =>
      reactions.add({ itemId: open.task.id, spaceId: open.id, emoji, actor: actingAccount(authority), reader });
    must(await react(programOf(await program(dora), dora), left!));
    for (const emoji of others) must(await react(manager, emoji));
    expect(await react(manager, last!)).toMatchObject({ ok: false, error: { code: "REACTION_LIMIT_REACHED" } });
    // The program and its reaction leave together with the person.
    await sql`DELETE FROM auth.users WHERE id = ${dora.id}::uuid`;
    expect((await reactions.listForItem(open.task.id, reader)).map(({ emoji }) => emoji)).toEqual(others);
    expect(must(await react(manager, last!)).reactions).toHaveLength(MAX_ITEM_REACTION_EMOJI);
    expect(await react(manager, tooMany!)).toMatchObject({ ok: false, error: { code: "REACTION_LIMIT_REACHED" } });
  });

  accountTest(
    "histories, comments and reactions name an account after it was renamed and after it was deleted",
    async () => {
      const open = await fixture("Named");
      const script = await program(ben, "First name");
      await share(open, { type: "user", userId: ben.id }, "write");
      const key = await sorts.organization();
      await share(open, accountPrincipal(key), "write");
      const callers = [programOf(script, ben), programOf(key, null)];
      const claimId = crypto.randomUUID();
      must(await taskWork.change({ ...work(open, callers[1]!), operation: "claim", claimId }));
      must(await taskWork.change({ ...work(open, callers[0]!), operation: "release", claimId, force: true }));
      for (const authority of callers) {
        const [author, reader] = [actingAccount(authority), readerOf(authority.accessSubject, "en")];
        must(await comments.create({ itemId: open.task.id, author, reader, content: "Kept" }));
        must(await reactions.add({ itemId: open.task.id, spaceId: open.id, emoji: "👍", actor: author, reader }));
      }
      must(await spacesService.item.setAssignees({ id: open.task.id, userIds: [key.id], actor: { kind: "user", id: anna.id } }));
      const reader = readerOf(manager.accessSubject, "en");
      const shown = async () => {
        const entries = (
          await activity.list({ subject: manager.accessSubject, spaceId: open.id, itemId: open.task.id, changes: true, locale: "en" })
        ).items;
        return {
          actors: entries
            .filter((entry) => entry.action === "comment.created")
            .map((entry) => entry.actor.displayName)
            .sort(),
          takenFrom: entries.find((entry) => entry.action === "task.taken_over")?.metadata.fromName,
          assigned: [...(await activity.assigneeNames(entries, "en")).values()],
          comments: (await comments.list({ itemId: open.task.id, reader })).items.map((comment) => comment.userName).sort(),
          reactions: (await reactions.listForItem(open.task.id, reader))
            .flatMap(({ people }) => people.map((person) => person.displayName))
            .sort(),
        };
      };
      const expected = (scriptName: string, keyName: string) => {
        const both = [`Ben Test via ${scriptName}`, keyName].sort();
        return { actors: both, takenFrom: keyName, assigned: [keyName], comments: both, reactions: both };
      };
      expect(await shown()).toEqual(expected("First name", key.name));
      await sql`UPDATE auth.service_accounts SET name = 'Second name' WHERE id = ${script.id}::uuid`;
      expect(await shown()).toEqual(expected("Second name", key.name));
      for (const account of [script, key]) await sql`DELETE FROM auth.service_accounts WHERE id = ${account.id}::uuid`;
      expect(await shown()).toEqual(expected("Second name", key.name));
    },
    60_000,
  );

  accountTest(
    "the share with an own account is paused while the entry of its person gives no Manage, and goes with that entry",
    async () => {
      const open = await fixture("Shared");
      const bens = (await share(open, { type: "user", userId: ben.id }, "admin"))!;
      const own = must(await asCore(() => serviceAccounts.createOwnOfPerson({ name: "Ben's sync", userId: ben.id })));
      const principal = accountPrincipal(own);
      const first = (await share(open, principal, "write", browserOf(ben)))!;
      expect(first).not.toHaveProperty("atRest");
      const entry = async () => (await listSpaceAccess(open.id)).find((row) => row.principal.type === "service_account")!;
      const reached = () => spacePermissions(programOf(own, null)).level(spaceRule, open.id);
      expect(await reached()).toBe("write");

      must(await updateSpaceAccessPermission({ spaceId: open.id, accessId: bens.id, permission: "write", caller: manager }));
      expect(await entry()).toMatchObject({ id: first.id, atRest: true });
      expect(await reached()).toBe("none");
      expect(await answers(open, programOf(own, null))).toEqual(stranger);
      must(await updateSpaceAccessPermission({ spaceId: open.id, accessId: bens.id, permission: "admin", caller: manager }));
      expect(await reached()).toBe("write");

      // The entry on which the share rests goes away and takes the share with it. Ben manages the Space again by another one.
      must(await revokeSpaceAccess({ spaceId: open.id, accessId: bens.id, caller: manager }));
      expect(await entry()).toBeUndefined();
      expect(await reached()).toBe("none");
      await share(open, { type: "user", userId: ben.id }, "admin");
      expect(await reached()).toBe("none");
      const again = (await share(open, principal, "read", browserOf(ben)))!;
      expect(again).toMatchObject({ permission: "read" });
      expect(again).not.toHaveProperty("atRest");
      expect((await listSpaceAccess(open.id)).filter((row) => row.principal.type === "service_account")).toHaveLength(1);
      expect(await grantSpaceAccess({ spaceId: open.id, principal, permission: "write", caller: browserOf(ben) })).toMatchObject({
        ok: false,
        error: { status: 409 },
      });
      expect(await reached()).toBe("read");
    },
    60_000,
  );

  accountTest("a Space takes its access and its accounts with it, and an account from elsewhere stays", async () => {
    const open = await fixture("Ending");
    const key = await sorts["the Space"](open);
    const organization = await sorts.organization();
    await share(open, accountPrincipal(key), "admin");
    await share(open, accountPrincipal(organization), "write");
    const entries = await sql<{ id: string }[]>`SELECT access_id AS id FROM spaces.space_access WHERE space_id = ${open.id}::uuid`;
    expect(entries.length).toBeGreaterThanOrEqual(3);
    must(await spacesService.space.remove({ id: open.id }));
    expect(await sql`SELECT 1 FROM auth.access WHERE id IN ${sql(entries.map(({ id }) => id))}`).toHaveLength(0);
    expect(await serviceAccounts.get({ id: key.id })).toBeNull();
    expect(await serviceAccounts.get({ id: organization.id })).not.toBeNull();
  });

  accountTest("nobody is offered an own account, not even its person, and an assigned one stays", async () => {
    const open = await fixture("Offered");
    await share(open, { type: "user", userId: ben.id }, "admin");
    const own = must(await asCore(() => serviceAccounts.createOwnOfPerson({ name: "Hidden helper", userId: ben.id })));
    const key = await sorts["the Space"](open);
    const organization = await sorts.organization();
    const code = await sorts.code(open);
    for (const account of [key, organization, code]) await share(open, accountPrincipal(account), "write");
    await share(open, accountPrincipal(own), "write", browserOf(ben));
    const offered = async (search?: string) =>
      (await spacesService.item.listAssignableUsers({ spaceId: open.id, search, limit: 50 })).map(({ id }) => id);
    const all = await offered();
    expect(all).toContain(key.id);
    expect(all).toContain(organization.id);
    expect(all).not.toContain(own.id);
    expect(all).not.toContain(code.id);
    expect(await offered("Hidden")).toEqual([]);
    // Taking a task assigns the account. Everyone who sees the task reads its name, and saving the list keeps it.
    must(await taskWork.change({ ...work(open, programOf(own, null)), operation: "claim", claimId: crypto.randomUUID() }));
    const seen = (await spacesService.item.get({ id: open.task.id, viewer: readerOf(browserOf(cleo).accessSubject, "en") }))!;
    expect(seen.assignees?.map(({ displayName }) => displayName)).toEqual(["Hidden helper"]);
    must(await spacesService.item.setAssignees({ id: open.task.id, userIds: [own.id, ben.id], actor: { kind: "user", id: anna.id } }));
    expect((await assignees(open.task.id)).length).toBe(2);
  });
});
