import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { measureSingleConnectionSql } from "../../../../../scripts/fixtures/single-connection-sql";
import { databaseSuite, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import {
  type AgentThread,
  type AgentThreadFilter,
  type AgentThreadsAnswer,
  AgentThreadsQuerySchema,
  mergeAgentThreads,
} from "../../contracts/agent-threads";
import type { Principal } from "../../contracts/shared";
import { sql } from "../../runtime/clients";
import type { RequestAuthority } from "../../server/middleware/auth";
import { settleBackgroundIndexBuilds } from "../../services/concurrent-index";
import { createAiShortId } from "../short-id";
import { listAgentThreads } from "./agent-threads";
import { addThreads, type PreparedJob, type PreparedThread } from "./agent-threads.test-fixture";
import { asAccount, inBrowser, inEveryWay, WAYS, type Way } from "./chat-access.test-fixture";
import type { Agent } from "./contracts";
import { JOB_STATES } from "./job-states";
import { changeJobState, finishJob } from "./jobs";
import { prepareJobs } from "./jobs.test-fixture";

/** A Tuesday, at noon in Berlin. */
const NOW = new Date("2026-06-16T10:00:00.000Z");
const WORDS = { locale: "en", timeZone: "Europe/Berlin", now: NOW };
const today = (time: string) => `2026-06-16T${time}:00Z`;
const YESTERDAY = "2026-06-15T09:00:00Z";

databaseSuite()("the list of the threads of an agent", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  const jobs = prepareJobs();
  const { agents } = jobs;
  let anna: string;
  let ben: string;
  let asAnna: RequestAuthority;
  beforeAll(async () => {
    database = await useMigratedDatabase("agent_threads");
    anna = await agents.addPerson("Anna");
    ben = await agents.addPerson("Ben");
    asAnna = await inBrowser(anna);
  }, 60_000);
  afterAll(async () => {
    await settleBackgroundIndexBuilds();
    await database?.drop();
  }, 60_000);

  const forPeople = (...people: string[]) => ({
    grants: people.map((userId) => ({ principal: { type: "user", userId } satisfies Principal, level: "read" as const })),
  });
  type Options = Partial<Parameters<typeof listAgentThreads>[2]>;
  const read = async (authority: RequestAuthority | null, agent: Agent, options: Options = {}): Promise<AgentThreadsAnswer> => {
    const answer = await listAgentThreads(authority, agent.shortId, { ...WORDS, ...options });
    if (!answer.ok) throw new Error(answer.error.message);
    return answer.data;
  };
  const nextOf = (page: AgentThreadsAnswer) => AgentThreadsQuerySchema.parse({ cursor: page.nextCursor }).cursor!;
  const titles = (threads: readonly AgentThread[]) => threads.map(({ title }) => title);
  const add = (agent: Agent, threads: Omit<PreparedThread, "agentId">[]) =>
    addThreads(threads.map((thread) => ({ agentId: agent.id, ...thread })));

  describe("the state of a thread", () => {
    test("an open job comes before an ended one: first waiting, then running, then the queue", async () => {
      const agent = await agents.addTeam(forPeople(anna));
      const rank = ["waiting", "running", "queued"] as const;
      // Every set of states, whichever job of it is the newest.
      const mixtures = Array.from({ length: 2 ** JOB_STATES.length - 1 }, (_, index) =>
        JOB_STATES.filter((_, bit) => (index + 1) & (1 << bit)),
      );
      const turned = mixtures.flatMap((states) => states.map((_, by) => [...states.slice(by), ...states.slice(0, by)]));
      const expected = new Map<string, string>();
      const ids = await add(
        agent,
        turned.map((states) => ({
          title: states.join(" "),
          jobs: states.map((state, index): PreparedJob => ({ state, at: today(`08:0${index}`) })),
        })),
      );
      // Without an open one the last in the row has ended last.
      for (const [index, states] of turned.entries())
        expected.set(ids[index]!, rank.find((state) => states.includes(state)) ?? states.at(-1)!);
      const page = await read(asAnna, agent, { limit: 1000 });
      expect(page.threads).toHaveLength(turned.length);
      expect(Object.fromEntries(page.threads.map(({ id, state }) => [id, state]))).toEqual(Object.fromEntries(expected));
      for (const { state, group } of page.threads) expect(group).toBe(rank.find((open) => open === state) ?? "ended");
      // The filters count what the rows say.
      const count = (...states: string[]) => page.threads.filter(({ state }) => states.includes(state)).length;
      expect(page.overview?.counts).toEqual({
        all: turned.length,
        open: count("waiting"),
        running: count("running", "queued"),
        failed: count("failed"),
        archived: 0,
      });
      for (const filter of ["open", "running", "failed"] as const)
        expect((await read(asAnna, agent, { filter, limit: 1000 })).threads).toHaveLength(page.overview!.counts[filter]);
    }, 30_000);

    test("a thread without a job counts as done below the day of its last message", async () => {
      const agent = await agents.addTeam(forPeople(anna));
      await add(agent, [{ title: "From before", at: YESTERDAY }]);
      const page = await read(asAnna, agent);
      expect(page.threads).toMatchObject([{ state: "done", group: "ended", day: "2026-06-15", text: null }]);
      expect(page.overview).toMatchObject({ changedToday: 0, doneToday: 0, lastDay: "2026-06-15" });
    });
  });

  test("a row says what a person needs to know, in their language", async () => {
    const agent = await agents.addTeam(forPeople(anna));
    await add(agent, [
      {
        title: "Invoice",
        about: "Example Ltd",
        jobs: [{ state: "done", at: today("09:30"), text: "\n## **Booked** on [account 7](/a)\nMore" }],
      },
      { title: "Offer", jobs: [{ state: "failed", at: today("09:20"), reason: "context_full" }] },
      { title: "Letter", jobs: [{ state: "stopped", at: today("09:10") }] },
      { title: "Report", jobs: [{ state: "waiting", at: YESTERDAY }] },
    ]);
    const english = await read(asAnna, agent);
    expect(english.threads).toEqual([
      expect.objectContaining({ title: "Report", state: "waiting", text: null, group: "waiting", day: "2026-06-15" }),
      expect.objectContaining({
        title: "Invoice",
        about: "Example Ltd",
        text: "Booked on account 7",
        changedAt: "2026-06-16T09:30:00.000000Z",
      }),
      expect.objectContaining({ title: "Offer", state: "failed", text: expect.stringContaining("too long for the model") }),
      expect.objectContaining({ title: "Letter", state: "stopped", text: null }),
    ]);
    const german = await read(asAnna, agent, { locale: "de" });
    expect(german.threads.find(({ title }) => title === "Offer")?.text).toMatch(/^Dieser Chat/);
    // Only public ids leave the server.
    const [inner] = await sql<
      { ids: string[] }[]
    >`SELECT array_agg(id::text) AS ids FROM ai.conversations WHERE agent_id = ${agent.id}::uuid`;
    for (const id of [agent.id, ...inner!.ids]) expect(JSON.stringify(english)).not.toContain(id);
  });

  test("a running thread says what it does now, and a waiting one what waits", async () => {
    const agent = await agents.addTeam(forPeople(anna));
    const [running, planned, waiting, lapsed] = await Promise.all([
      jobs.add({ agentId: agent.id, state: "running" }),
      jobs.add({ agentId: agent.id, state: "running" }),
      jobs.add({ agentId: agent.id, state: "waiting" }),
      jobs.add({ agentId: agent.id, state: "waiting" }),
    ]);
    const tool = JSON.stringify([{ kind: "tool", name: "mail.search", status: "running", presentation: { title: "Searches the mail" } }]);
    for (const job of [running!, planned!])
      await sql`UPDATE ai.turns SET live_blocks = ${tool}::text::jsonb WHERE id = ${await jobs.addTurn(job)}::uuid`;
    const plan = { todoPlan: { todos: [{ content: "Compares the prices", status: "in_progress" }] } };
    await sql`INSERT INTO ai.messages (short_id, conversation_id, seq, role, message, meta)
      VALUES (${createAiShortId()}, ${planned!.conversationId}::uuid, 1, 'assistant', '{}'::jsonb, ${JSON.stringify(plan)}::text::jsonb)`;
    const ask = async (job: typeof waiting, expires: string) => {
      const [request] = await sql<
        { id: string }[]
      >`INSERT INTO approvals.requests (app_id, action, requester_kind, requester_ref, requester_app_id, subject_id,
          approver_user_id, assurance, sentence, args_digest, review_digest, expires_at)
        VALUES ('mail', 'mail.send', 'assistant_turn', ${crypto.randomUUID()}, 'assistant', ${anna}::uuid, ${anna}::uuid, 'standard',
          ${"Send the offer to Clara?\nDetails"}, 'a', 'b', now() + ${expires}::interval) RETURNING id`;
      await sql`INSERT INTO ai.pending_actions (turn_id, conversation_id, call_id, kind, tool_name, args, approval_scope, approval_id)
        VALUES (${await jobs.addTurn(job!)}::uuid, ${job!.conversationId}::uuid, 'call', 'approval', 'mail.send', '{}', 'example', ${request!.id}::uuid)`;
    };
    await ask(waiting, "1 hour");
    await ask(lapsed, "-1 hour");
    const page = await read(asAnna, agent);
    const texts = (state: string) => page.threads.flatMap((thread) => (thread.state === state ? [thread.text] : [])).sort();
    expect(texts("running")).toEqual(["Compares the prices", "Searches the mail"]);
    expect(texts("waiting")).toEqual(["Send the offer to Clara?", null]);
  });

  describe("who sees the threads", () => {
    const refusal = async (authority: RequestAuthority | null, agentId: string) => {
      const answer = await listAgentThreads(authority, agentId, WORDS);
      if (answer.ok) throw new Error("The list opened");
      return answer.error;
    };

    test("everybody who may use the agent, in every way, and everybody else gets the answer for no agent at all", async () => {
      const clara = await agents.addPerson("Clara");
      const own = await agents.addPersonal(anna);
      const team = await agents.addTeam({
        grants: [
          { principal: { type: "user", userId: anna }, level: "admin" },
          { principal: { type: "user", userId: ben }, level: "read" },
        ],
      });
      for (const agent of [own, team])
        await add(agent, [
          { title: "Open", jobs: [{ state: "waiting", at: today("08:00") }] },
          { title: "Archived", archived: true, jobs: [{ state: "done", at: YESTERDAY }] },
        ]);
      const nobody = await refusal(asAnna, "missing");
      expect(nobody.status).toBe(404);

      const reads = async (authority: RequestAuthority, agent: Agent) => {
        const { threads, overview, groups } = await read(authority, agent);
        expect({ titles: titles(threads), counts: overview?.counts, groups }).toEqual({
          titles: ["Open"],
          counts: { all: 1, open: 1, running: 0, failed: 0, archived: 1 },
          groups: { waiting: 1 },
        });
        expect(titles((await read(authority, agent, { filter: "archived" })).threads)).toEqual(["Archived"]);
      };
      const ways = await inEveryWay(anna, own.accountId);
      for (const way of Object.keys(WAYS) as Way[]) for (const agent of [own, team]) await reads(ways[way], agent);
      await reads(await inBrowser(ben), team);
      expect(await refusal(await inBrowser(ben), own.shortId)).toEqual(nobody);
      for (const stranger of [await inBrowser(clara), await asAccount(team.accountId), null])
        expect(await refusal(stranger, own.shortId)).toEqual(nobody);
      for (const way of Object.values(await inEveryWay(clara, (await agents.addPersonal(clara)).accountId)))
        for (const agent of [own, team]) expect(await refusal(way, agent.shortId)).toEqual(nobody);

      // Access that ends while the list is open.
      const asBen = await inBrowser(ben);
      const first = await read(asBen, team, { limit: 1, filter: "all" });
      expect(first.threads).toHaveLength(1);
      await sql`DELETE FROM auth.access WHERE user_id = ${ben}::uuid`;
      expect(await refusal(asBen, team.shortId)).toEqual(nobody);
    }, 30_000);

    test("an agent with private chats has no threads, and a private chat never becomes one", async () => {
      const support = await agents.addPrivateChats(forPeople(anna));
      await add(support, [{ title: "Private", at: today("08:00"), privateTo: anna }]);
      expect(await refusal(asAnna, support.shortId)).toMatchObject({ status: 400 });
      expect((await refusal(await inBrowser(ben), support.shortId)).status).toBe(404);
    });
  });

  describe("the pages", () => {
    /** Reads to the end, and runs `between` after each page. */
    const walk = async (
      agent: Agent,
      limit: number,
      options: Options = {},
      between: (page: number) => Promise<unknown> = async () => {},
    ) => {
      const pages = [await read(asAnna, agent, { ...options, limit })];
      while (pages.at(-1)!.nextCursor) {
        await between(pages.length);
        pages.push(await read(asAnna, agent, { ...options, limit, cursor: nextOf(pages.at(-1)!) }));
        if (pages.length > 100) throw new Error("The pages have no end");
      }
      return pages;
    };
    const mixed = (count: number) =>
      Array.from({ length: count }, (_, index): Omit<PreparedThread, "agentId"> => {
        const state = JOB_STATES[index % JOB_STATES.length]!;
        // Some share their time, so only the id orders them.
        return { title: `Thread ${index}`, jobs: [{ state, at: `2026-06-${10 + (index % 5)}T0${index % 7}:00:00Z` }] };
      });

    test("the pages together are the list, each thread once and in its order", async () => {
      const agent = await agents.addTeam(forPeople(anna));
      await add(agent, mixed(60));
      const whole = await read(asAnna, agent, { limit: 1000 });
      expect(whole.nextCursor).toBeNull();
      expect(whole.threads).toHaveLength(60);
      for (const limit of [1, 7, 59, 60]) {
        const pages = await walk(agent, limit);
        expect(pages.flatMap(({ threads }) => threads)).toEqual(whole.threads);
        expect(mergeAgentThreads(pages)).toEqual({ threads: whole.threads, groups: whole.groups });
        expect(pages.filter(({ overview }) => overview)).toHaveLength(1);
      }
      expect(Object.values(whole.groups).reduce((sum, count) => sum + count, 0)).toBe(60);
    }, 30_000);

    test("a thread that changes its state between two pages is there once, wherever it goes", async () => {
      const agent = await agents.addTeam(forPeople(anna));
      // Four of each, the first one the newest, and all older than the walk.
      const ids = await add(
        agent,
        (["waiting", "running", "queued", "done"] as const).flatMap((state) =>
          [1, 2, 3, 4].map((number) => ({ title: `${state} ${number}`, jobs: [{ state, at: `2026-06-15T09:0${9 - number}:00Z` }] })),
        ),
      );
      const jobOf = async (title: string) => {
        const [job] = await sql<
          { id: string; conversation: string }[]
        >`SELECT job.id, job.conversation_id AS conversation FROM ai.agent_jobs job
          JOIN ai.conversations chat ON chat.id = job.conversation_id WHERE chat.agent_id = ${agent.id}::uuid AND chat.title = ${title}`;
        return job!;
      };
      const move = async (title: string, from: "waiting" | "running" | "queued", to: "waiting" | "running" | "queued") => {
        const { id } = await jobOf(title);
        if (!(await sql.begin((tx) => changeJobState(tx, id, from, to)))) throw new Error(`${title} did not change`);
      };
      const loaded: string[][] = [];
      const pages = await walk(agent, 5, {}, async (page) => {
        if (page > 1) return;
        const first = await read(asAnna, agent, { limit: 5 });
        loaded.push(first.threads.map(({ group }) => group));
        // Loaded ones go down, and ones that are not loaded go up past the end of the page.
        await move("waiting 1", "waiting", "queued");
        await move("waiting 2", "waiting", "queued");
        await move("queued 1", "queued", "running");
        await move("running 3", "running", "waiting");
        const { id } = await jobOf("running 2");
        await sql.begin((tx) => finishJob(tx, id, { state: "done", result: { text: "Ready" } }));
        // A new thread, a new job in one that was done, a new pin that means nothing at a team, and a new name.
        await jobs.add({ agentId: agent.id, state: "queued" });
        await jobs.add({ agentId: agent.id, conversationId: (await jobOf("done 3")).conversation, state: "running" });
        await sql`UPDATE ai.conversations SET title = 'done 2, renamed', updated_at = now() WHERE id = ${(await jobOf("done 2")).conversation}::uuid`;
      });
      // The situation is real: the first page ended among the running ones.
      expect(loaded).toEqual([["waiting", "waiting", "waiting", "waiting", "running"]]);
      expect(pages.length).toBeGreaterThan(2);
      const { threads } = mergeAgentThreads(pages);
      const now = await read(asAnna, agent, { limit: 1000 });
      expect(threads).toEqual(now.threads);
      expect(threads).toHaveLength(ids.length + 1);
      expect(new Set(threads.map(({ id }) => id)).size).toBe(threads.length);
      expect(titles(threads)).toContain("done 2, renamed");
      // Without the changed ones the walk alone would have missed some: later pages bring them.
      expect(pages[1]!.threads.length).toBeGreaterThan(5);
    }, 30_000);

    test("a change whose transaction ends only after the next page was read still arrives", async () => {
      const agent = await agents.addTeam(forPeople(anna));
      await add(
        agent,
        Array.from({ length: 6 }, (_, index) => ({ title: `Thread ${index}`, jobs: [{ state: "queued", at: today(`07:0${index}`) }] })),
      );
      const [late] = await sql<
        { id: string }[]
      >`SELECT job.id FROM ai.agent_jobs job JOIN ai.conversations chat ON chat.id = job.conversation_id
        WHERE chat.agent_id = ${agent.id}::uuid AND chat.title = 'Thread 0'`;
      const [changed, go] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
      const write = sql.begin(async (tx) => {
        await changeJobState(tx, late!.id, "queued", "running");
        changed.resolve();
        await go.promise;
      });
      await changed.promise;
      const first = await read(asAnna, agent, { limit: 2 });
      expect(titles(first.threads)).toEqual(["Thread 5", "Thread 4"]);
      go.resolve();
      await write;
      const second = await read(asAnna, agent, { limit: 2, cursor: nextOf(first) });
      const third = await read(asAnna, agent, { limit: 10, cursor: nextOf(second) });
      const { threads } = mergeAgentThreads([first, second, third]);
      expect(titles(threads)).toEqual(["Thread 0", "Thread 5", "Thread 4", "Thread 3", "Thread 2", "Thread 1"]);
    });

    test("a cursor that nobody gave out is refused", () => {
      for (const cursor of ["", "x", "{}", JSON.stringify({ firstAt: "2026-02-30T00:00:00.000000Z" })])
        expect(AgentThreadsQuerySchema.safeParse({ cursor }).success).toBe(false);
      expect(AgentThreadsQuerySchema.parse({})).toEqual({ filter: "all", search: "" });
    });
  });

  test("the search finds the title, the thing and the short text of a result, and takes % and _ as they are", async () => {
    const agent = await agents.addTeam(forPeople(anna));
    await add(agent, [
      { title: "Discount 100%", at: today("09:00") },
      { title: "Discount 1000", at: today("08:59") },
      { title: "a_b", at: today("08:58") },
      { title: "axb", at: today("08:57") },
      { title: "Path C:\\temp", at: today("08:56") },
      { title: "Plain", about: "Meyer Example Ltd", at: today("08:55") },
      { title: "Result", jobs: [{ state: "done", at: today("08:54"), text: "Ordered oak\nand in the second line: walnut" }] },
      { title: "Failure", jobs: [{ state: "failed", at: today("08:53") }] },
    ]);
    const find = async (search: string, filter?: AgentThreadFilter) =>
      titles((await read(asAnna, agent, { search, ...(filter ? { filter } : {}) })).threads);
    expect(await find("100%")).toEqual(["Discount 100%"]);
    expect(await find("a_b")).toEqual(["a_b"]);
    expect(await find("c:\\t")).toEqual(["Path C:\\temp"]);
    expect(await find("MEYER")).toEqual(["Plain"]);
    expect(await find("  ORDERED oak ")).toEqual(["Result"]);
    expect(await find("walnut")).toEqual([]);
    expect(await find("i", "failed")).toEqual(["Failure"]);
    // The numbers at the filters do not follow the search.
    expect((await read(asAnna, agent, { search: "nothing" })).overview?.counts).toMatchObject({ all: 8, failed: 1 });
  });

  test("pinned threads stand on top at a personal agent only, and archived ones have a list of their own", async () => {
    const own = await agents.addPersonal(anna);
    const team = await agents.addTeam(forPeople(anna));
    const threads = [
      { title: "Waits", jobs: [{ state: "waiting" as const, at: today("09:00") }] },
      { title: "Pinned", pinned: true, jobs: [{ state: "failed" as const, at: YESTERDAY }] },
      { title: "Gone", archived: true, at: YESTERDAY },
    ];
    for (const agent of [own, team]) await add(agent, threads);
    const [mine, ours] = [await read(asAnna, own), await read(asAnna, team)];
    expect(mine.threads.map(({ title, group, pinned }) => [title, group, pinned])).toEqual([
      ["Pinned", "pinned", true],
      ["Waits", "waiting", false],
    ]);
    expect(ours.threads.map(({ title, group, pinned }) => [title, group, pinned])).toEqual([
      ["Waits", "waiting", false],
      ["Pinned", "ended", true],
    ]);
    expect([mine.overview?.personal, ours.overview?.personal]).toEqual([true, false]);
    // The mark keeps its state, so the filter and its number agree.
    expect(mine.overview?.counts).toEqual({ all: 2, open: 1, running: 0, failed: 1, archived: 1 });
    expect(titles((await read(asAnna, own, { filter: "failed" })).threads)).toEqual(["Pinned"]);
    expect((await read(asAnna, own, { filter: "archived" })).threads).toMatchObject([{ title: "Gone", archived: true, group: "ended" }]);
  });

  describe("the numbers above the list", () => {
    test("today is the day of the person, and it changes at their midnight", async () => {
      const agent = await agents.addTeam(forPeople(anna));
      // 23:30 in Berlin on Monday, and half an hour after its midnight.
      await add(agent, [
        { title: "Late", jobs: [{ state: "done", at: "2026-06-15T21:30:00Z" }] },
        { title: "Early", jobs: [{ state: "done", at: "2026-06-15T22:30:00Z" }] },
      ]);
      const day = async (timeZone: string, now = NOW) => {
        const { overview, threads } = await read(asAnna, agent, { timeZone, now });
        return { today: overview!.today, changed: overview!.changedToday, days: threads.map(({ title, day }) => `${title} ${day}`) };
      };
      expect(await day("Europe/Berlin")).toEqual({ today: "2026-06-16", changed: 1, days: ["Early 2026-06-16", "Late 2026-06-15"] });
      expect(await day("UTC")).toEqual({ today: "2026-06-16", changed: 0, days: ["Early 2026-06-15", "Late 2026-06-15"] });
      expect(await day("Pacific/Kiritimati")).toMatchObject({
        today: "2026-06-17",
        changed: 0,
        days: ["Early 2026-06-16", "Late 2026-06-16"],
      });
      // The same threads, one second before and at midnight in Berlin.
      expect(await day("Europe/Berlin", new Date("2026-06-15T21:59:59Z"))).toMatchObject({ today: "2026-06-15" });
      expect(await day("Europe/Berlin", new Date("2026-06-15T22:00:00Z"))).toMatchObject({ today: "2026-06-16" });
    });

    test("14 working days end today, and a past day keeps its number when something changes later", async () => {
      const agent = await agents.addTeam(forPeople(anna));
      await add(agent, [
        { title: "One", jobs: [{ state: "done", at: "2026-06-12T08:00:00Z" }] },
        // Begun on Friday, ended today: it counts on both days, and once on each.
        {
          title: "Two",
          jobs: [
            { state: "done", at: today("08:00"), createdAt: "2026-06-12T08:00:00Z" },
            { state: "done", at: today("08:30") },
          ],
        },
        { title: "On a Saturday", at: "2026-06-13T08:00:00Z" },
        { title: "Archived", archived: true, jobs: [{ state: "done", at: today("08:00") }] },
      ]);
      const { overview } = await read(asAnna, agent);
      expect(overview).toMatchObject({ changedToday: 1, doneToday: 1, costToday: null });
      expect(overview!.days).toHaveLength(14);
      expect(overview!.days.at(-1)).toEqual({ day: "2026-06-16", threads: 1 });
      expect(overview!.days[0]).toEqual({ day: "2026-05-28", threads: 0 });
      expect(overview!.days.filter(({ threads }) => threads)).toEqual([
        { day: "2026-06-12", threads: 2 },
        { day: "2026-06-16", threads: 1 },
      ]);
      // On a Sunday the last bar is the one of Friday.
      expect((await read(asAnna, agent, { now: new Date("2026-06-14T10:00:00Z") })).overview!.days.at(-1)).toEqual({
        day: "2026-06-12",
        threads: 2,
      });
    });

    test("the costs are those of today in the threads of this agent", async () => {
      const [agent, other] = [await agents.addTeam(forPeople(anna)), await agents.addTeam(forPeople(anna))];
      const [mine, foreign] = [(await add(agent, [{ at: today("08:00") }]))[0]!, (await add(other, [{ at: today("08:00") }]))[0]!];
      const call = (chat: string, at: string, cost: number | null) => sql`
        INSERT INTO ai.inference_calls (id, model_profile_id, started_at, kind, task, provider_model, conversation_id, cost, lease_expires_at, status)
        SELECT gen_random_uuid(), 'example', ${at}::timestamptz, 'chat', 'chat', 'example', id, ${cost}::numeric, now(), 'completed'
        FROM ai.conversations WHERE short_id = ${chat}`;
      expect((await read(asAnna, agent)).overview?.costToday).toBeNull();
      await call(mine, "2026-06-15T22:00:00Z", 0.5);
      await call(mine, today("09:00"), 0.35);
      await call(mine, today("09:01"), null);
      await call(mine, "2026-06-15T21:59:59Z", 8);
      await call(mine, "2026-06-16T22:00:00Z", 16);
      await call(foreign, today("09:00"), 32);
      expect((await read(asAnna, agent)).overview?.costToday).toEqual({ amount: 0.85, currency: "EUR" });
    });
  });

  test("the number of queries does not grow with the threads", async () => {
    const agent = await agents.addTeam(forPeople(anna));
    const count = async () => (await measureSingleConnectionSql(() => read(asAnna, agent))).length;
    await add(agent, [{ jobs: [{ state: "waiting", at: today("08:00") }] }]);
    const one = await count();
    await add(
      agent,
      Array.from({ length: 120 }, (_, index) => ({ jobs: [{ state: index % 2 ? "waiting" : "running", at: today("08:00") }] })),
    );
    expect(await count()).toBe(one);
    expect(one).toBe(5);
  }, 30_000);
});
