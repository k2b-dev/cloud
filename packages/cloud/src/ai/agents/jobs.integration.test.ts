import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { SQL, TransactionSQL } from "bun";
import { databaseSuite, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { sql } from "../../runtime/clients";
import type { SignInLimit } from "../../server/middleware/auth";
import { settleBackgroundIndexBuilds } from "../../services/concurrent-index";
import { drainQueuedMessages, enqueueChatMessage, listQueuedMessages } from "../message-queue";
import { migrateCloudAi } from "../migrate";
import { aiConversations } from "../store";
import { migrateCloudAgents } from "./agents-migrate";
import { AGENT_RESOURCE_TYPE } from "./contracts";
import { JOB_ENDS, JOB_STATES, type JobState } from "./job-states";
import {
  changeJobState,
  createJob,
  finishJob,
  JOB_RESULT_MAX_BYTES,
  type Job,
  type JobEnd,
  JobKeyConflict,
  listOpenJobs,
  type NewJob,
  readJob,
} from "./jobs";
import { prepareJobs } from "./jobs.test-fixture";

type Statement = { execute(): Promise<unknown> };
/** What the database says to a statement: `accepted`, or the code with the constraint or the words of the rule. */
const answer = (statement: Statement) =>
  statement.execute().then(
    () => "accepted",
    (error: { errno?: string; constraint?: string; message: string }) => `${error.errno} ${error.constraint ?? error.message}`,
  );
const KEPT = "23514 A job keeps everything except its state, its result and its end";
const STARTS = "23514 A new job starts at queued";
const GIVER = "23514 A job is given by a person or a service account that exists";
const STAYS = "23514 A job ends only with its chat or its agent";
const CHAT_KEPT = "23514 A chat that has an agent keeps it and its id";

/** #7321, written down a second time: a state without a row here fails the first test. */
const ALLOWED: Record<string, readonly JobState[]> = {
  queued: ["running", "failed", "stopped"],
  running: ["queued", "waiting", "done", "failed", "stopped"],
  waiting: ["queued", "failed", "stopped"],
  done: [],
  failed: [],
  stopped: [],
};
const PAIRS = JOB_STATES.flatMap((from) => JOB_STATES.map((to) => ({ from, to, allowed: ALLOWED[from]?.includes(to) ?? false })));
const ENDS: Record<JobEnd["state"], JobEnd> = {
  done: { state: "done", result: { text: "Paid" } },
  failed: { state: "failed", reason: "time_limit" },
  stopped: { state: "stopped", reason: "user" },
};
const isEnd = (state: JobState): state is JobEnd["state"] => JOB_ENDS.includes(state);

/**
 * Runs `second` while `first` has written and not committed, and ends the first one once the second waits for it: with a
 * commit, or with `undo` by taking everything back.
 */
const atTheSameMoment = async <T>(
  first: (tx: TransactionSQL) => Promise<T>,
  second: (tx: TransactionSQL) => Promise<T>,
  { undo = false } = {},
) => {
  const [written, waits] = [Promise.withResolvers<T>(), Promise.withResolvers<void>()];
  const taken = new Error("Taken back");
  const one = sql
    .begin(async (tx) => {
      written.resolve(await first(tx));
      await waits.promise;
      if (undo) throw taken;
    })
    .catch((error: unknown) => {
      written.reject(error);
      if (error !== taken) throw error;
    });
  const result = await written.promise;
  const session = Promise.withResolvers<number>();
  let over = false;
  const other = Promise.allSettled([
    sql.begin(async (tx) => {
      const [own] = await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      session.resolve(own!.pid);
      return second(tx);
    }),
  ]).finally(() => {
    over = true;
  });
  const pid = await session.promise;
  while (!over && !(await sql`SELECT 1 FROM pg_locks WHERE pid = ${pid} AND NOT granted`).length);
  const waited = !over;
  waits.resolve();
  await one;
  const [late] = await other;
  expect(waited, "the second one waits for the first").toBe(true);
  return { first: result, second: late };
};

databaseSuite()("jobs of agents", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  const jobs = prepareJobs();
  const { agents } = jobs;
  beforeAll(async () => {
    database = await useMigratedDatabase("agent_jobs");
  });
  afterEach(() => jobs.cleanUp());
  afterAll(async () => {
    await settleBackgroundIndexBuilds();
    await database?.drop();
  }, 60_000);

  const read = (id: string) => sql.begin((tx) => readJob(tx, id));
  /** The row as it stands, with every column. */
  const row = async (id: string) => (await sql`SELECT to_jsonb(job) AS row FROM ai.agent_jobs job WHERE id = ${id}::uuid`.values())[0]?.[0];
  const set = (id: string, values: string) => answer(sql.unsafe(`UPDATE ai.agent_jobs SET ${values} WHERE id = '${id}'`));
  const create = (input: NewJob) => sql.begin((tx) => createJob(tx, input));
  const newJob = async (input: Partial<NewJob> = {}): Promise<NewJob> => {
    const agentId = input.agentId ?? (await agents.addTeam()).id;
    return {
      source: "message",
      sourceId: null,
      key: "example-key",
      ceiling: null,
      content: [{ type: "text", text: "Check the offer" }],
      files: [{ path: "offer.pdf", version: 1 }],
      ...input,
      agentId,
      conversationId: input.conversationId ?? (await jobs.addChat(agentId)),
      givenBy: input.givenBy ?? { kind: "person", id: await agents.addPerson() },
    };
  };
  const conflict = async (input: NewJob) => {
    const error = await create(input).then(
      () => null,
      (thrown: unknown) => thrown,
    );
    if (!(error instanceof JobKeyConflict)) throw new Error(`Expected a conflict, got ${error}`);
    return error.jobId;
  };

  test("the table of states has a row for every state, and only the three ends have none that follows", () => {
    expect(Object.keys(ALLOWED)).toEqual([...JOB_STATES]);
    expect(JOB_ENDS).toEqual(["done", "failed", "stopped"]);
  });

  test("the functions make exactly the changes of the table", async () => {
    const agentId = (await agents.addTeam()).id;
    for (const { from, to, allowed } of PAIRS) {
      const job = await jobs.add({ state: from, agentId });
      const before = await row(job.id);
      if (isEnd(to)) {
        const ended = await sql.begin((tx) => finishJob(tx, job.id, ENDS[to]));
        expect(ended?.state, `${from} to ${to}`).toBe(allowed ? to : undefined);
      } else {
        const changed = await sql
          .begin((tx) => changeJobState(tx, job.id, from, to))
          .then(
            (result) => result?.state,
            (error: Error) => error.message,
          );
        expect(changed, `${from} to ${to}`).toBe(allowed ? to : `A job cannot go from ${from} to ${to}`);
      }
      const after = await read(job.id);
      expect(after?.state).toBe(allowed ? to : from);
      expect(after?.finishedAt !== null, `${from} to ${to}`).toBe(isEnd(after!.state));
      if (!allowed) expect(await row(job.id)).toEqual(before);
    }
  });

  test("plain SQL makes exactly the changes of the table", async () => {
    const agentId = (await agents.addTeam()).id;
    for (const { from, to, allowed } of PAIRS) {
      const job = await jobs.add({ state: from, agentId });
      const before = await row(job.id);
      const said =
        await answer(sql`UPDATE ai.agent_jobs SET state = ${to}, result = ${to === "done" ? '{"text":"Other"}' : null}::text::jsonb,
        reason = ${to === "failed" || to === "stopped" ? "other" : null} WHERE id = ${job.id}::uuid`);
      expect(said, `${from} to ${to}`).toBe(allowed ? "accepted" : `23514 A job cannot go from ${from} to ${to}`);
      if (!allowed) expect(await row(job.id)).toEqual(before);
    }
    const job = await jobs.add();
    for (const state of ["paused", ""])
      expect(await answer(sql`UPDATE ai.agent_jobs SET state = ${state} WHERE id = ${job.id}::uuid`)).toBe(
        `23514 A job cannot go from queued to ${state}`,
      );
    expect(await answer(sql`UPDATE ai.agent_jobs SET state = NULL WHERE id = ${job.id}::uuid`)).toStartWith("23514 ");
  });

  test("a job starts at queued, whoever writes it", async () => {
    const job = await jobs.add();
    for (const state of JOB_STATES)
      expect(
        await answer(sql`INSERT INTO ai.agent_jobs (agent_id, conversation_id, source, key, input_hash, given_by_kind, given_by_id, state)
          VALUES (${job.agentId}::uuid, ${job.conversationId}::uuid, 'message', ${state}, ${job.inputHash}, 'person', ${job.givenBy.id}::uuid, ${state})`),
        state,
      ).toBe(state === "queued" ? "accepted" : STARTS);
  });

  test("nothing but the state, the result and the end ever changes, also in an ended job", async () => {
    const other = await jobs.add({ source: "trigger", sourceId: "other", ceiling: { kind: "api_key", scopes: ["read"] } });
    const values: Record<string, string> = {
      id: crypto.randomUUID(),
      agent_id: other.agentId,
      conversation_id: other.conversationId,
      source: "plugin",
      source_id: "other",
      key: "other",
      input_hash: "0".repeat(64),
      ceiling: '{"kind":"oauth","scopes":["admin"]}',
      given_by_kind: "service_account",
      given_by_id: other.givenBy.id,
      created_at: "2020-01-01T00:00:00Z",
      state_changed_at: "2020-01-01T00:00:00Z",
    };
    const mayChange = ["state", "result", "reason", "finished_at"];
    // A new column is protected too, and needs a value here.
    const columns = await sql<{ name: string; type: string }[]>`SELECT attname AS name, format_type(atttypid, atttypmod) AS type
      FROM pg_attribute WHERE attrelid = 'ai.agent_jobs'::regclass AND attnum > 0 AND NOT attisdropped`;
    expect(columns.map(({ name }) => name).sort()).toEqual([...Object.keys(values), ...mayChange].sort());

    for (const state of JOB_STATES) {
      const job = await jobs.add({ state, ceiling: { kind: "oauth", scopes: [] } });
      const before = await row(job.id);
      for (const { name, type } of columns) {
        if (mayChange.includes(name)) continue;
        const change = `${name} = '${values[name]}'::${type}`;
        expect(await set(job.id, change), `${name} at ${state}`).toBe(KEPT);
        // Nor beside an allowed change.
        expect(await set(job.id, `${change}, state = 'stopped', reason = 'user'`), `${name} at ${state}`).toBe(KEPT);
      }
      expect(await set(job.id, "ceiling = NULL"), state).toBe(KEPT);
      if (isEnd(state))
        for (const change of ['result = \'{"text":"Other"}\'', "reason = 'other'", "finished_at = now()", "finished_at = NULL"])
          expect(await set(job.id, change), `${change} at ${state}`).toBe(`23514 A job cannot go from ${state} to ${state}`);
      expect(await row(job.id)).toEqual(before);
    }
  });

  test("the database sets the time of the end, and an end needs its result or its reason", async () => {
    const running = await jobs.add({ state: "running" });
    expect(await set(running.id, "state = 'waiting', finished_at = now()")).toBe("accepted");
    expect((await read(running.id))?.finishedAt).toBeNull();
    for (const time of ["NULL", "'2020-01-01'"]) {
      const job = await jobs.add({ state: "running" });
      expect(await set(job.id, `state = 'stopped', reason = 'user', finished_at = ${time}`)).toBe("accepted");
      expect((await read(job.id))!.finishedAt!.getTime()).toBeGreaterThanOrEqual(job.createdAt.getTime());
    }

    const job = await jobs.add({ state: "running" });
    const result = `'{"text":"Example"}'`;
    for (const [values, said] of [
      ["state = 'done'", "ai_agent_jobs_result_check"],
      [`state = 'failed', reason = 'failed', result = ${result}`, "ai_agent_jobs_result_check"],
      [`state = 'waiting', result = ${result}`, "ai_agent_jobs_result_check"],
      ["state = 'failed'", "ai_agent_jobs_reason_check"],
      [`state = 'done', result = ${result}, reason = 'failed'`, "ai_agent_jobs_reason_check"],
      ["state = 'waiting', reason = 'failed'", "ai_agent_jobs_reason_check"],
      ["state = 'failed', reason = 'Connection to 10.0.0.1 refused'", "ai_agent_jobs_reason_code_check"],
      ["state = 'failed', reason = ''", "ai_agent_jobs_reason_code_check"],
      ["state = 'done', result = 'null'", "ai_agent_jobs_result_form_check"],
    ] as const)
      expect(await set(job.id, values), values).toBe(`23514 ${said}`);

    const room = JOB_RESULT_MAX_BYTES - Buffer.byteLength('{"text": ""}');
    const finish = (text: string) => sql.begin((tx) => finishJob(tx, job.id, { state: "done", result: { text } }));
    await expect(finish("x".repeat(room + 1))).rejects.toMatchObject({ constraint: "ai_agent_jobs_result_form_check" });
    expect((await read(job.id))?.state).toBe("running");
    expect((await finish("x".repeat(room)))?.result?.text).toHaveLength(room);
  });

  test("each change of the state brings its time, nothing else moves it, and nobody writes it by hand", async () => {
    const job = await jobs.add();
    const times = async () => {
      const [found] = await sql<{ changed: string; created: string; finished: string | null }[]>`SELECT state_changed_at::text AS changed,
        created_at::text AS created, finished_at::text AS finished FROM ai.agent_jobs WHERE id = ${job.id}::uuid`;
      return found!;
    };
    const byHand = ["state_changed_at = now() + interval '1 hour'", "state_changed_at = '2020-01-01'", "state_changed_at = NULL"];
    const first = await times();
    expect(first.changed).toBe(first.created);

    let last = first.changed;
    const steps = ["running", "waiting", "queued", "running", "done"] as const;
    for (const [index, state] of steps.entries()) {
      for (const change of byHand) {
        expect(await set(job.id, change), `${change} before ${state}`).toBe(KEPT);
        expect(await set(job.id, `${change}, state = '${state}'`), `${change} with ${state}`).toBe(KEPT);
      }
      // A change that the database refuses, and one that finds the job in another state.
      expect(await set(job.id, `state = '${steps[index - 1] ?? "queued"}'`)).toStartWith("23514 ");
      expect(await sql.begin((tx) => changeJobState(tx, job.id, "failed", "queued"))).toBeNull();
      expect((await times()).changed, `before ${state}`).toBe(last);

      if (state === "done") await sql.begin((tx) => finishJob(tx, job.id, ENDS.done));
      else await sql.begin((tx) => changeJobState(tx, job.id, index ? steps[index - 1]! : "queued", state));
      const now = await times();
      const [later] = await sql<{ later: boolean }[]>`SELECT ${now.changed}::timestamptz > ${last}::timestamptz AS later`;
      expect(later?.later, `the time of ${state}`).toBe(true);
      expect(now).toEqual({ changed: now.changed, created: first.created, finished: state === "done" ? now.changed : null });
      last = now.changed;
    }
    for (const change of byHand) expect(await set(job.id, change), `${change} at the end`).toBe(KEPT);

    // Nor does a new job bring a time of its own.
    const [made] = await sql`INSERT INTO ai.agent_jobs
      (agent_id, conversation_id, source, key, input_hash, given_by_kind, given_by_id, state_changed_at)
      VALUES (${job.agentId}::uuid, ${job.conversationId}::uuid, 'message', 'other', ${job.inputHash}, 'person', ${job.givenBy.id}::uuid,
        '2020-01-01') RETURNING state_changed_at = created_at AS same`;
    expect(made.same).toBe(true);
  });

  test("the limit of the sign-in is stored as it is, and one that nobody understands is refused", async () => {
    const limits: (SignInLimit | null)[] = [null, { kind: "oauth", scopes: [] }, { kind: "api_key", scopes: ["mail:read", "read"] }];
    for (const ceiling of limits) expect((await read((await jobs.add({ ceiling })).id))?.ceiling).toEqual(ceiling);
    // The order of the scopes says nothing.
    const input = await newJob({ ceiling: { kind: "oauth", scopes: ["write", "read"] } });
    const { job } = await create(input);
    expect(job.ceiling).toEqual({ kind: "oauth", scopes: ["read", "write"] });
    expect(await create({ ...input, ceiling: { kind: "oauth", scopes: ["read", "write"] } })).toEqual({ job, created: false });

    const count = async () => (await sql`SELECT count(*)::int FROM ai.agent_jobs`.values())[0]?.[0];
    const before = await count();
    for (const text of [
      '{"kind":"session","scopes":[]}',
      '{"kind":"oauth"}',
      '{"kind":"oauth","scopes":null}',
      '{"kind":"oauth","scopes":["read","read"]}',
      '{"kind":"oauth","scopes":["read"],"until":"tomorrow"}',
      "{}",
      '"none"',
    ])
      await expect(create({ ...input, key: text.slice(0, 50), ceiling: JSON.parse(text) }), text).rejects.toThrow();
    expect(await count()).toBe(before);

    // JSON `null` would read as "no limit", and a form that somebody wrote past the function lets nobody read the job.
    const write = (ceiling: string, key: string) => sql`INSERT INTO ai.agent_jobs
      (agent_id, conversation_id, source, key, input_hash, ceiling, given_by_kind, given_by_id)
      VALUES (${job.agentId}::uuid, ${job.conversationId}::uuid, 'main', ${key}, ${job.inputHash}, ${ceiling}::text::jsonb, 'person',
        ${job.givenBy.id}::uuid) RETURNING id`;
    for (const ceiling of ["null", "[]", '"read"']) expect(await answer(write(ceiling, "a"))).toBe("23514 ai_agent_jobs_ceiling_check");
    const [strange] = await write('{"kind":"later"}', "b");
    await expect(read(strange.id)).rejects.toThrow();
  });

  test("the same key gives the same job, and with other content an error that names it", async () => {
    const input = await newJob();
    const { job, created } = await create(input);
    expect(created).toBe(true);
    expect(job).toMatchObject({
      state: "queued",
      source: "message",
      sourceId: null,
      givenBy: input.givenBy,
      result: null,
      finishedAt: null,
    });
    expect(await create(structuredClone(input))).toEqual({ job, created: false });

    const elsewhere = await jobs.addChat(input.agentId);
    for (const other of [
      { content: [{ type: "text", text: "Check the other offer" }] },
      { files: [{ path: "offer.pdf", version: 2 }] },
      { files: [] },
      { files: [{ path: "offer.pdf", version: 1, at: new Date(0) }] },
      { conversationId: elsewhere },
      { ceiling: { kind: "oauth", scopes: [] } },
      { ceiling: { kind: "api_key", scopes: [] } },
    ] satisfies Partial<NewJob>[])
      expect(await conflict({ ...input, ...other }), JSON.stringify(other)).toBe(job.id);
    // Two times are two contents, although a `Date` has no properties.
    const timed = { ...input, key: "timed", files: [{ at: new Date(0) }] };
    const first = await create(timed);
    expect(await conflict({ ...timed, files: [{ at: new Date(1) }] })).toBe(first.job.id);
  });

  test("the key still belongs to a job that has ended", async () => {
    for (const end of Object.values(ENDS)) {
      const input = await newJob();
      const { job } = await create(input);
      await sql.begin(async (tx) => {
        await changeJobState(tx, job.id, "queued", "running");
        await finishJob(tx, job.id, end);
      });
      const again = await create(input);
      expect(again).toEqual({ job: (await read(job.id))!, created: false });
      expect(again.job.state).toBe(end.state);
      expect(await conflict({ ...input, content: "Other" })).toBe(job.id);
    }
  });

  test("a key counts within its agent, its source and its giver", async () => {
    const input = await newJob();
    const helper = await agents.addTeam();
    const own = await create(input);
    const others = [
      // Another person in the same chat of a team, and an account.
      { givenBy: { kind: "person", id: await agents.addPerson() } },
      { givenBy: { kind: "service_account", id: helper.accountId } },
      { source: "main" },
      { source: "trigger", sourceId: "monday" },
      { source: "trigger", sourceId: "friday" },
      { source: "plugin", sourceId: "monday" },
      { agentId: helper.id, conversationId: await jobs.addChat(helper.id) },
    ] satisfies Partial<NewJob>[];
    const ids = [own.job.id];
    for (const other of others) {
      const { job, created } = await create({ ...input, ...other });
      expect(created, JSON.stringify(other)).toBe(true);
      expect(await create({ ...input, ...other })).toEqual({ job, created: false });
      ids.push(job.id);
    }
    expect(new Set(ids).size).toBe(others.length + 1);
    // Past the function too, also where the source has no id.
    expect(
      await answer(sql`INSERT INTO ai.agent_jobs (agent_id, conversation_id, source, key, input_hash, given_by_kind, given_by_id)
        SELECT agent_id, conversation_id, source, key, input_hash, given_by_kind, given_by_id FROM ai.agent_jobs WHERE id = ${own.job.id}::uuid`),
    ).toBe("23505 uniq_ai_agent_jobs_key");
  });

  test("two requests with the same key at the same moment give one job", async () => {
    const input = await newJob();
    const same = await atTheSameMoment(
      (tx) => createJob(tx, input),
      (tx) => createJob(tx, input),
    );
    expect(same.first.created).toBe(true);
    expect(same.second).toEqual({ status: "fulfilled", value: { job: same.first.job, created: false } });

    const other = { ...input, key: "other" };
    const { first, second } = await atTheSameMoment(
      (tx) => createJob(tx, other),
      (tx) => createJob(tx, { ...other, content: "Other" }),
    );
    expect(second).toMatchObject({ status: "rejected", reason: { name: "JobKeyConflict", jobId: first.job.id } });

    // Many at once, with two contents: one content wins, and everybody hears of the same job.
    const many = { ...input, key: "many" };
    const answers = await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        create({ ...many, content: index % 2 }).then(
          ({ job, created }) => ({ id: job.id, content: index % 2, created }),
          (error: JobKeyConflict) => ({ id: error.jobId, content: null, created: false }),
        ),
      ),
    );
    expect(new Set(answers.map(({ id }) => id)).size).toBe(1);
    expect(answers.filter(({ created }) => created)).toHaveLength(1);
    expect(answers.filter(({ content }) => content !== null)).toHaveLength(6);
    expect(new Set(answers.map(({ content }) => content).filter((content) => content !== null)).size).toBe(1);
  });

  test("a request that waits for one that is taken back creates the job itself", async () => {
    const input = await newJob();
    const { second } = await atTheSameMoment(
      (tx) => createJob(tx, input),
      (tx) => createJob(tx, input),
      { undo: true },
    );
    expect(second).toMatchObject({ status: "fulfilled", value: { created: true } });

    // With the chat its job goes, and nothing remains that the second request could get.
    const gone = await atTheSameMoment<unknown>(
      (tx) => tx`DELETE FROM ai.conversations WHERE id = ${input.conversationId}::uuid`.execute(),
      (tx) => createJob(tx, input),
    );
    expect(gone.second).toMatchObject({ status: "rejected", reason: { errno: "23503" } });
  });

  test("two workers that finish the same job at the same moment leave one result and one time", async () => {
    const job = await jobs.add({ state: "running" });
    const finish = (text: string) => (tx: TransactionSQL) => finishJob(tx, job.id, { state: "done", result: { text } });
    const { first, second } = await atTheSameMoment(finish("First"), finish("Second"));
    expect(first).toMatchObject({ state: "done", result: { text: "First" } });
    expect(second).toEqual({ status: "fulfilled", value: null });
    expect(await read(job.id)).toEqual(first);
    for (const end of Object.values(ENDS)) expect(await sql.begin((tx) => finishJob(tx, job.id, end))).toBeNull();
    expect(await read(job.id)).toEqual(first);

    // The end belongs to the transaction of the caller.
    const undone = await jobs.add({ state: "running" });
    await expect(
      sql.begin(async (tx) => {
        await finishJob(tx, undone.id, ENDS.done);
        throw new Error("Later step");
      }),
    ).rejects.toThrow("Later step");
    expect(await read(undone.id)).toEqual(undone);
  });

  test("of two that try the same change exactly one succeeds, and the other one learns it", async () => {
    const job = await jobs.add();
    const start = (tx: TransactionSQL) => changeJobState(tx, job.id, "queued", "running");
    const { first, second } = await atTheSameMoment(start, start);
    expect(first?.state).toBe("running");
    expect(second).toEqual({ status: "fulfilled", value: null });
    expect(await sql.begin((tx) => changeJobState(tx, crypto.randomUUID(), "queued", "running"))).toBeNull();
    expect(await sql.begin((tx) => finishJob(tx, crypto.randomUUID(), ENDS.stopped))).toBeNull();
    expect(await read(crypto.randomUUID())).toBeNull();
  });

  test("the open jobs of a chat are those that have not ended", async () => {
    const agentId = (await agents.addTeam()).id;
    const conversationId = await jobs.addChat(agentId);
    const added: Job[] = [];
    for (const state of JOB_STATES) added.push(await jobs.add({ state, agentId, conversationId }));
    await jobs.add();
    expect(await sql.begin((tx) => listOpenJobs(tx, conversationId))).toEqual(added.filter(({ state }) => !isEnd(state)));
  });

  test("a job stays when the person or the account that gave it is deleted", async () => {
    const person = await agents.addPerson();
    const helper = await agents.addTeam();
    for (const givenBy of [
      { kind: "person", id: person },
      { kind: "service_account", id: helper.accountId },
    ] as const) {
      const [open, ended] = [await jobs.add({ givenBy }), await jobs.add({ givenBy, state: "done" })];
      if (givenBy.kind === "person") await sql`DELETE FROM auth.users WHERE id = ${person}::uuid`;
      else await sql`DELETE FROM ai.agents WHERE id = ${helper.id}::uuid`;
      expect(await sql`SELECT 1 FROM auth.service_accounts WHERE id = ${givenBy.id}::uuid`).toHaveLength(0);
      for (const job of [open, ended]) expect(await read(job.id)).toEqual(job);
      // The open one goes on.
      expect((await sql.begin((tx) => finishJob(tx, open.id, ENDS.stopped)))?.givenBy).toEqual(givenBy);
      // Nobody who is gone gives a new one, and an id of the other sort is nobody.
      for (const kind of ["person", "service_account"] as const)
        await expect(jobs.add({ givenBy: { kind, id: givenBy.id } })).rejects.toThrow(GIVER.slice(6));
    }
  });

  test("somebody who is being deleted gives no job any more", async () => {
    const input = await newJob();
    const { second } = await atTheSameMoment(
      async (tx) => {
        await tx`DELETE FROM auth.users WHERE id = ${input.givenBy.id}::uuid`;
        return false;
      },
      async (tx) => (await createJob(tx, input)).created,
    );
    expect(second).toMatchObject({ status: "rejected", reason: { message: GIVER.slice(6) } });
  });

  test("a job ends with its chat and with its agent, and nobody deletes or replaces it before", async () => {
    const [inChat, ofAgent] = [await jobs.add({ state: "done" }), await jobs.add({ state: "running" })];
    const [message, turn] = [await jobs.addMessage(ofAgent), await jobs.addTurn(ofAgent)];
    await jobs.addMessage(inChat);
    await jobs.addTurn(inChat);
    for (const { id } of [inChat, ofAgent]) {
      expect(await answer(sql`DELETE FROM ai.agent_jobs WHERE id = ${id}::uuid`)).toBe(STAYS);
      expect(
        await answer(sql`WITH away AS (DELETE FROM ai.agent_jobs WHERE id = ${id}::uuid RETURNING *)
          INSERT INTO ai.agent_jobs (id, agent_id, conversation_id, source, key, input_hash, given_by_kind, given_by_id)
          SELECT id, agent_id, conversation_id, source, key, input_hash, given_by_kind, given_by_id FROM away`),
      ).toStartWith("23");
      expect(
        await answer(sql`WITH away AS (UPDATE ai.agent_jobs SET id = gen_random_uuid() WHERE id = ${id}::uuid RETURNING *)
          INSERT INTO ai.agent_jobs (id, agent_id, conversation_id, source, key, input_hash, given_by_kind, given_by_id)
          SELECT ${id}::uuid, agent_id, conversation_id, source, 'other', input_hash, given_by_kind, given_by_id FROM away`),
      ).toBe(KEPT);
    }
    expect([await read(inChat.id), await read(ofAgent.id)]).toEqual([inChat, ofAgent]);

    expect(await sql`DELETE FROM ai.conversations WHERE id = ${inChat.conversationId}::uuid RETURNING id`).toHaveLength(1);
    expect(await sql`DELETE FROM ai.agents WHERE id = ${ofAgent.agentId}::uuid RETURNING id`).toHaveLength(1);
    expect([await read(inChat.id), await read(ofAgent.id)]).toEqual([null, null]);
    // The chat goes with its agent, and with it its message and its turn.
    expect(await sql`SELECT id FROM ai.conversations WHERE id = ${ofAgent.conversationId}::uuid`.values()).toEqual([]);
    expect(await sql`SELECT id FROM ai.queued_messages WHERE id = ${message}::uuid`.values()).toEqual([]);
    expect(await sql`SELECT id FROM ai.turns WHERE id = ${turn}::uuid`.values()).toEqual([]);

    // A personal agent ends with its person, and its jobs with it.
    const anna = await agents.addPerson();
    const personal = await jobs.add({ agentId: (await agents.addPersonal(anna)).id, givenBy: { kind: "person", id: anna } });
    await sql`DELETE FROM auth.users WHERE id = ${anna}::uuid`;
    expect(await read(personal.id)).toBeNull();
  });

  test("a job and its chat belong to the same agent, whoever writes and also at the same moment", async () => {
    const FOREIGN = "23514 A job and its chat belong to the same agent";
    const [own, other] = [await agents.addTeam(), await agents.addTeam()];
    const [chat, ofOther, ofToday] = [await jobs.addChat(own.id), await jobs.addChat(other.id), await jobs.addChat()];
    const person = await agents.addPerson();
    const write = (db: SQL, conversationId: string) =>
      db`INSERT INTO ai.agent_jobs (agent_id, conversation_id, source, key, input_hash, given_by_kind, given_by_id)
        VALUES (${own.id}::uuid, ${conversationId}::uuid, 'message', ${crypto.randomUUID()}, ${"0".repeat(64)}, 'person', ${person}::uuid)`;
    const move = (db: SQL, conversationId: string, agentId: string | null) =>
      db`UPDATE ai.conversations SET agent_id = ${agentId}::uuid WHERE id = ${conversationId}::uuid`;

    for (const foreign of [ofOther, ofToday]) expect(await answer(write(sql, foreign))).toBe(FOREIGN);
    expect(await answer(write(sql, chat))).toBe("accepted");
    for (const agentId of [other.id, null]) expect(await answer(move(sql, chat, agentId))).toBe(CHAT_KEPT);
    expect(await answer(move(sql, chat, own.id))).toBe("accepted");
    for (const level of ["READ COMMITTED", "REPEATABLE READ"]) {
      const [early, late, given] = [await jobs.addChat(own.id), await jobs.addChat(own.id), await jobs.addChat()];
      const one = await sql.reserve();
      try {
        const begin = async () => {
          await one.unsafe(`BEGIN ISOLATION LEVEL ${level}`).simple();
          await one`SELECT 1`.simple();
        };
        // The job is there, and nobody else can see it yet.
        await begin();
        await write(one, early);
        expect(await answer(move(sql, early, other.id)), level).toBe(CHAT_KEPT);
        await one`COMMIT`.simple();
        // The change began before the job, and does not see it.
        await begin();
        await write(sql, late);
        expect(await answer(move(one, late, other.id)), level).toBe(CHAT_KEPT);
        await one`ROLLBACK`.simple();
        // The chat is just getting its agent.
        await begin();
        await move(one, given, own.id);
        expect(await answer(write(sql, given)), level).toBe(FOREIGN);
        await one`COMMIT`.simple();
        expect(await answer(write(sql, given)), level).toBe("accepted");
      } finally {
        await one`ROLLBACK`.simple();
        one.release();
      }
    }
    expect(
      await sql`SELECT count(*)::int FROM ai.agent_jobs job JOIN ai.conversations chat ON chat.id = job.conversation_id
        WHERE chat.agent_id IS DISTINCT FROM job.agent_id`.values(),
    ).toEqual([[0]]);
  });

  test("nothing takes the place of the chat or the agent of a job", async () => {
    const other = await agents.addTeam();
    const job = await jobs.add({ state: "waiting" });
    const links = [await jobs.addMessage(job), await jobs.addTurn(job)];
    const chat = job.conversationId;
    // A chat of today may change its id, as before. No job stands in it.
    const today = await jobs.addChat();
    const free = crypto.randomUUID();
    expect(await answer(sql`UPDATE ai.conversations SET id = ${free}::uuid WHERE id = ${today}::uuid`)).toBe("accepted");
    expect(await answer(sql`UPDATE ai.conversations SET id = ${today}::uuid WHERE id = ${free}::uuid`)).toBe("accepted");

    const ways = {
      moved: [sql`UPDATE ai.conversations SET id = ${free}::uuid WHERE id = ${chat}::uuid RETURNING id`, CHAT_KEPT],
      deleted: [sql`DELETE FROM ai.conversations WHERE id = ${chat}::uuid RETURNING id`, STAYS],
    } as const;
    for (const [how, [away, refusal]] of Object.entries(ways)) {
      const put = sql`INSERT INTO ai.conversations (id, short_id, title, agent_id)
        SELECT ${chat}::uuid, 'replaced', 'Example chat', ${other.id}::uuid FROM away`;
      expect(await answer(sql`WITH away AS (${away}) ${put}`), `${how}, then a new chat`).toBe(refusal);
      expect(await answer(sql`WITH away AS (${away}), put AS (${put} RETURNING id) SELECT id FROM put`), `${how}, both before`).toBe(
        refusal,
      );
      expect(
        await answer(sql`WITH away AS (${away}) UPDATE ai.conversations SET id = ${chat}::uuid
          WHERE id = ${today}::uuid AND (SELECT count(*) FROM away) = 1`),
        `${how}, then a chat of today`,
      ).toBe(refusal);
    }
    expect(
      await answer(sql`MERGE INTO ai.conversations chat USING (VALUES (1, ${chat}::uuid), (2, ${free}::uuid)) AS wanted(place, id) ON chat.id = wanted.id
        WHEN MATCHED THEN UPDATE SET id = ${free}::uuid
        WHEN NOT MATCHED THEN INSERT (id, short_id, title, agent_id) VALUES (${chat}::uuid, 'replaced', 'Example chat', ${other.id}::uuid)`),
    ).toBe(CHAT_KEPT);
    expect(await read(job.id)).toEqual(job);
    expect(await sql`SELECT agent_id FROM ai.conversations WHERE id = ${chat}::uuid`.values()).toEqual([[job.agentId]]);

    // An agent that takes the id of a deleted one gets neither its chats nor its jobs.
    const anna = await agents.addPerson();
    await sql`INSERT INTO auth.service_accounts
        (name, owned_by_user_id, account_access, managed_by_app, managed_for_type, managed_for_id)
      VALUES ('Example', ${anna}::uuid, 'owner', 'core', ${AGENT_RESOURCE_TYPE}, 'takes-id')`;
    await sql`WITH away AS (DELETE FROM ai.agents WHERE id = ${job.agentId}::uuid RETURNING id)
      INSERT INTO ai.agents (id, short_id, owner_user_id, is_default, account_id, name)
      SELECT away.id, 'takes-id', ${anna}::uuid, true, account.id, 'Example agent' FROM away, auth.service_accounts account
      WHERE account.managed_for_id = 'takes-id'`;
    expect(await sql`SELECT short_id FROM ai.agents WHERE id = ${job.agentId}::uuid`.values()).toEqual([["takes-id"]]);
    expect(await read(job.id)).toBeNull();
    expect(await sql`SELECT id FROM ai.conversations WHERE id = ${chat}::uuid`.values()).toEqual([]);
    expect(
      await sql`SELECT id FROM ai.queued_messages WHERE id = ${links[0]}::uuid UNION ALL SELECT id FROM ai.turns WHERE id = ${links[1]}::uuid`.values(),
    ).toEqual([]);
  });

  test("a new job changes nothing at its chat, tells nobody, and does not wait for somebody who uses the chat", async () => {
    const agentId = (await agents.addTeam()).id;
    const { id } = await aiConversations.createConversation({ ownerUserId: await agents.addPerson() });
    await sql`UPDATE ai.conversations SET agent_id = ${agentId}::uuid WHERE id = ${id}::uuid`;
    // `xmin` changes with every write of the row, also one that leaves all values as they are.
    const chat = async () => (await sql`SELECT xmin::text, to_jsonb(c) FROM ai.conversations c WHERE id = ${id}::uuid`.values())[0];
    const told = async () => (await sql`SELECT id::text FROM events.outbox ORDER BY 1`.values()).length;
    const [before, count] = [await chat(), await told()];
    const input = await newJob({ agentId, conversationId: id });
    const { job } = await create(input);
    await sql.begin((tx) => changeJobState(tx, job.id, "queued", "running"));
    await sql.begin((tx) => finishJob(tx, job.id, ENDS.done));
    expect(await chat()).toEqual(before);
    expect(await told()).toBe(count);

    const user = await sql.reserve();
    try {
      await user`BEGIN`.simple();
      await user`UPDATE ai.conversations SET title = 'Renamed', last_used_at = now() WHERE id = ${id}::uuid`;
      const meanwhile = await sql.begin(async (tx) => {
        await tx`SET LOCAL lock_timeout = '2s'`.simple();
        return createJob(tx, { ...input, key: "meanwhile" });
      });
      expect(meanwhile.created).toBe(true);
      await user`COMMIT`.simple();
    } finally {
      await user`ROLLBACK`.simple();
      user.release();
    }
    // What a person does there is told, so the count above would have seen it.
    expect(await told()).toBeGreaterThan(count);
    await sql`DELETE FROM ai.conversations WHERE id = ${id}::uuid`;
  });

  test("a message and a turn point only to a job of their own chat", async () => {
    const [job, other] = [await jobs.add({ state: "waiting" }), await jobs.add({ state: "waiting" })];
    const links = { queued_messages: await jobs.addMessage(job), turns: await jobs.addTurn(job) };
    for (const [table, id] of Object.entries(links)) {
      const change = (values: string) => answer(sql.unsafe(`UPDATE ai.${table} SET ${values} WHERE id = '${id}'`));
      expect(await sql.unsafe(`SELECT job_id FROM ai.${table} WHERE id = '${id}'`).values()).toEqual([[job.id]]);
      for (const values of [`job_id = '${other.id}'`, `job_id = '${crypto.randomUUID()}'`, `conversation_id = '${other.conversationId}'`])
        expect(await change(values), `${table}: ${values}`).toBe(`23503 ai_${table}_job_fkey`);
      expect(await change("job_id = NULL")).toBe("accepted");
      expect(await change(`job_id = '${job.id}'`)).toBe("accepted");
    }
    const elsewhere = { ...other, conversationId: job.conversationId };
    await expect(jobs.addMessage(elsewhere)).rejects.toMatchObject({ constraint: "ai_queued_messages_job_fkey" });
    await expect(jobs.addTurn(elsewhere)).rejects.toMatchObject({ constraint: "ai_turns_job_fkey" });
  });

  test("the prepared jobs stand in each state with a message and a turn, and leave nothing behind", async () => {
    const count = async () =>
      (
        await sql`SELECT (SELECT count(*)::int FROM ai.agent_jobs), (SELECT count(*)::int FROM ai.conversations),
          (SELECT count(*)::int FROM ai.queued_messages), (SELECT count(*)::int FROM ai.turns), (SELECT count(*)::int FROM ai.agents),
          (SELECT count(*)::int FROM auth.users), (SELECT count(*)::int FROM auth.service_accounts)`.values()
      )[0];
    const empty = await count();
    const mine = prepareJobs();
    for (const state of JOB_STATES) {
      const job = await mine.add({ state });
      expect(job.state).toBe(state);
      await mine.addMessage(job);
      await mine.addTurn(job);
    }
    expect((await count())?.slice(0, 5)).toEqual(empty!.slice(0, 5).map((value: number) => value + JOB_STATES.length));
    await mine.cleanUp();
    expect(await count()).toEqual(empty);
  });

  /** Everything that belongs to jobs, with the ids that change when it is made again. */
  const objects = (): Promise<string[][]> =>
    sql`SELECT 'relation' AS sort, oid::regclass::text AS name, oid::text || ' ' || relfilenode AS made FROM pg_class
        WHERE relnamespace = 'ai'::regnamespace AND relname ~ '(agent_job|_job$)'
      UNION ALL SELECT 'column', attrelid::regclass || '.' || attname, attnum::text FROM pg_attribute
        WHERE attrelid IN ('ai.turns'::regclass, 'ai.queued_messages'::regclass) AND attname = 'job_id'
      UNION ALL SELECT 'constraint', conname, oid::text || ' ' || xmin FROM pg_constraint
        WHERE connamespace = 'ai'::regnamespace AND conname ~ '(agent_job|_job_fkey)'
      UNION ALL SELECT 'trigger', tgname, oid::text || ' ' || xmin FROM pg_trigger WHERE NOT tgisinternal AND tgname ~ '^(agent_job|chat_agent)'
      UNION ALL SELECT 'function', proname, oid::text FROM pg_proc WHERE pronamespace = 'ai'::regnamespace AND proname ~ '(agent_job|chat_agent)'
      ORDER BY 1, 2`.values();
  const settled = async () => expect(await settleBackgroundIndexBuilds(20_000)).toBe(true);
  /** The database of cloud-v0.102.0 has neither the table nor the columns, also not those of the chat of an agent. */
  const dropJobs = async () => {
    await sql`DROP TRIGGER chat_agent_kept ON ai.conversations; ALTER TABLE ai.queued_messages DROP COLUMN job_id;
      ALTER TABLE ai.turns DROP COLUMN job_id; DROP TABLE ai.agent_jobs;
      DROP FUNCTION ai.check_agent_job_step(), ai.refuse_unknown_agent_job_giver(), ai.refuse_agent_job_delete(),
        ai.refuse_agent_job_in_foreign_chat(), ai.refuse_chat_agent_change();
      ALTER TABLE ai.conversations DROP COLUMN agent_id, DROP COLUMN private_to`.simple();
    expect(await objects()).toHaveLength(0);
  };
  const send = async (conversationId: string, text: string) => {
    const id = crypto.randomUUID();
    await enqueueChatMessage(
      id,
      {
        conversationId,
        modelId: "fixture",
        runConfig: { kind: "chat", input: text, toolSource: { kind: "none" } },
        userMessage: { role: "user", content: [{ type: "text", text }] },
      },
      [{ type: "text", text }],
    );
    return id;
  };

  test("a database of the newest release gets jobs, and an older Core starts beside them and sends messages as before", async () => {
    await settled();
    const fresh = (await objects()).map(([sort, name]) => [sort, name]);
    await dropJobs();

    const ownerUserId = await agents.addPerson();
    const chat = (await aiConversations.createConversation({ ownerUserId })).id;
    const early = await send(chat, "Before the update");

    await migrateCloudAgents();
    await settled();
    const made = await objects();
    expect(made.map(([sort, name]) => [sort, name])).toEqual(fresh);
    expect(await sql`SELECT job_id FROM ai.queued_messages WHERE id = ${early}::uuid`.values()).toEqual([[null]]);

    // The migration of chats, messages and turns is the same as in cloud-v0.102.0, so this is what its Core does at its start.
    const waiting = await jobs.add({ state: "waiting" });
    const turnOfJob = await jobs.addTurn(waiting);
    await migrateCloudAi();
    await settled();
    expect(await objects()).toEqual(made);
    expect(await read(waiting.id)).toEqual(waiting);
    expect(await sql`SELECT job_id FROM ai.turns WHERE id = ${turnOfJob}::uuid`.values()).toEqual([[waiting.id]]);

    // Its queue takes the message from before and one from after, in this order.
    const late = await send(chat, "After the update");
    const started: string[] = [];
    const push = async ({ turnId }: { turnId: string }) => void started.push(turnId);
    await drainQueuedMessages(push, chat);
    expect(started).toHaveLength(1);
    expect((await listQueuedMessages(chat)).map(({ id }) => id)).toEqual([late]);
    expect(await aiConversations.completeTurn({ conversationId: chat, turnId: started[0]!, status: "completed", error: null })).toBe(
      "completed",
    );
    await drainQueuedMessages(push, chat);
    expect(started).toHaveLength(2);
    expect(await sql`SELECT job_id FROM ai.turns WHERE conversation_id = ${chat}::uuid`.values()).toEqual([[null], [null]]);
    expect(await sql`DELETE FROM ai.conversations WHERE id = ${chat}::uuid RETURNING id`).toHaveLength(1);

    // A second start changes nothing. It also waits for nobody who writes in a chat meanwhile.
    const writer = await sql.reserve();
    try {
      await writer`BEGIN`.simple();
      await writer`LOCK TABLE ai.turns, ai.queued_messages, ai.conversations, ai.agent_jobs IN ROW EXCLUSIVE MODE`.simple();
      await migrateCloudAgents();
    } finally {
      await writer`ROLLBACK`.simple();
      writer.release();
    }
    await settled();
    expect(await objects()).toEqual(made);
  }, 90_000);

  test("after the update the next Core starts and chats go on, also beside a transaction that began before", async () => {
    await settled();
    await dropJobs();
    const chat = (await aiConversations.createConversation({ ownerUserId: await agents.addPerson() })).id;
    const dump = await sql.reserve();
    try {
      // It touches no chat. An index that is built next to live writes still waits for it, and holds its table meanwhile.
      // If something here waits for that, the database ends this transaction, and the COMMIT below fails.
      await dump`SET idle_in_transaction_session_timeout = '30s'`.simple();
      await dump`BEGIN ISOLATION LEVEL REPEATABLE READ`.simple();
      await dump`SELECT 1`.simple();
      await migrateCloudAgents();
      await migrateCloudAi();
      await migrateCloudAgents();
      const message = await send(chat, "During the start");
      expect((await listQueuedMessages(chat)).map(({ id }) => id)).toEqual([message]);
      await dump`COMMIT`.simple();
    } finally {
      await dump`ROLLBACK; RESET idle_in_transaction_session_timeout`.simple().catch(() => {});
      dump.release();
    }
    await settled();
  }, 90_000);

  test("only the table of chats gets indexes in the background, and no step that needs a lock comes after the start of their builds", async () => {
    await settled();
    // Without the tables of chats and agents each step has something to do, also one that asks the catalog first.
    await sql`DROP SCHEMA ai CASCADE`.simple();
    await migrateCloudAi();
    await settled();
    const indexes = async () =>
      (await sql`SELECT schemaname || '.' || tablename, indexname FROM pg_indexes ORDER BY 1, 2`.values()) as [
        table: string,
        name: string,
      ][];
    const before = await indexes();

    let [building, late] = [false, 0];
    // Notices the first question of a build, and every transaction of a step after it. It does not matter which one is faster.
    const watched = new Proxy(sql, {
      apply: (target, self, args) => {
        if (Array.isArray(args[0]) && args[0].join("").includes("pg_stat_progress_create_index")) building = true;
        return Reflect.apply(target, self, args);
      },
      get: (target, key) => {
        if (key === "begin")
          return (run: (tx: TransactionSQL) => Promise<unknown>) =>
            target.begin((tx) => {
              if (building) late += 1;
              return run(tx);
            });
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    await migrateCloudAgents(watched);
    await settled();
    expect(building).toBe(true);
    expect(late, "steps after the start of the builds").toBe(0);

    // The migration of chats changes its other tables at each start without asking the catalog, and would wait for a build there.
    // The indexes for what agents learned are no such builds: they are complete before the first one begins, as shown above.
    const [tables, names] = [new Set(before.map(([table]) => table)), new Set(before.map(([, name]) => name))];
    const added = (await indexes()).filter(([table, name]) => tables.has(table) && !names.has(name));
    expect(added).toEqual([
      ["ai.conversations", "idx_ai_conversations_agent"],
      ["ai.conversations", "idx_ai_conversations_private_to"],
      ["ai.memories", "idx_ai_memories_agent"],
      ["ai.memories", "uniq_ai_memories_agent_content_active"],
      ["ai.memory_learning_runs", "idx_ai_memory_learning_runs_agent_created"],
      ["ai.memory_workflow_evidence", "idx_ai_memory_workflow_evidence_agent"],
    ]);
  }, 90_000);
});
