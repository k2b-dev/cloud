import { afterAll, beforeAll, expect, test } from "bun:test";
import { SQL } from "bun";
import { databaseSuite, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { sql } from "../../runtime/clients";
import * as localGroups from "../../services/accounts/local-groups";
import * as localUsers from "../../services/providers/local/users";
import { prepareAgents } from "./agents.test-fixture";

/** Two sessions with agents, people and entries of their own, so several lanes run beside each other. */
type Lane = {
  here: string;
  elsewhere: string;
  /** The entry that both transactions change. */
  entry: string;
  /** The entry of Anna. She manages the agent at the start of every pair. */
  anna: string;
  /** An entry with Use that a place can point to instead. */
  other: string;
  /** An entry of Clara with Manage. It can take the id of another one. */
  clara: string;
  holders: { anna: string; person: string; group: string; clara: string };
  sessions: [SQL, SQL];
  pids: [number, number];
};
const HOLDERS = ["person", "group"] as const;
type Holder = (typeof HOLDERS)[number];

/** Where the entry stands before the two begin, and with which level. */
const STARTS = [
  { place: "here", level: "read" },
  { place: "here", level: "admin" },
  { place: "elsewhere", level: "admin" },
  { place: "nowhere", level: "admin" },
] as const;
type Start = (typeof STARTS)[number];

const RAISE = "raise it";
const LOWER = "lower it";
const NEW_MANAGER = "give it a new id and put a manager under the old one";
const TAKE = "take Manage from Anna";
const REMOVE = "remove its person or group from Cloud";
/** Everything that can happen to an entry or to its place at an agent. */
const CHANGES: Record<string, (lane: Lane) => string> = {
  [RAISE]: ({ entry }) => `UPDATE auth.access SET permission = 'admin' WHERE id = '${entry}'`,
  [LOWER]: ({ entry }) => `UPDATE auth.access SET permission = 'read' WHERE id = '${entry}'`,
  "delete it": ({ entry }) => `DELETE FROM auth.access WHERE id = '${entry}'`,
  "turn it into one for all signed-in people": ({ entry }) =>
    `UPDATE auth.access SET user_id = NULL, group_id = NULL, authenticated_only = true, permission = 'read' WHERE id = '${entry}'`,
  "give it a new id": ({ entry }) => `UPDATE auth.access SET id = gen_random_uuid() WHERE id = '${entry}'`,
  [NEW_MANAGER]: ({ entry }) =>
    `WITH moved AS (UPDATE auth.access SET id = gen_random_uuid() WHERE id = '${entry}' RETURNING user_id, group_id)
      INSERT INTO auth.access (id, user_id, group_id, permission) SELECT '${entry}', user_id, group_id, 'admin' FROM moved`,
  "put a new manager under its id": ({ entry, holders }) =>
    `INSERT INTO auth.access (id, user_id, permission) VALUES ('${entry}', '${holders.clara}', 'admin')`,
  "put a new manager under its id, or raise it on the conflict": ({ entry, holders }) =>
    `INSERT INTO auth.access (id, user_id, permission) VALUES ('${entry}', '${holders.clara}', 'admin')
      ON CONFLICT (id) DO UPDATE SET permission = 'admin'`,
  "give its id to the entry of another manager": ({ entry, clara }) => `UPDATE auth.access SET id = '${entry}' WHERE id = '${clara}'`,
  [TAKE]: ({ anna }) => `UPDATE auth.access SET permission = 'read' WHERE id = '${anna}'`,
  "link it": ({ here, entry }) => `INSERT INTO ai.agent_access (agent_id, access_id, short_id) VALUES ('${here}', '${entry}', 'linked')`,
  "unlink it": ({ entry }) => `DELETE FROM ai.agent_access WHERE access_id = '${entry}'`,
  "move it to the other agent": ({ here, elsewhere, entry }) =>
    `UPDATE ai.agent_access SET agent_id = CASE agent_id WHEN '${here}' THEN '${elsewhere}'::uuid ELSE '${here}'::uuid END
      WHERE access_id = '${entry}'`,
  "point its place to another entry, or that place to it": ({ here, entry, other }) =>
    `UPDATE ai.agent_access SET access_id = CASE access_id WHEN '${entry}' THEN '${other}'::uuid ELSE '${entry}'::uuid END
      WHERE agent_id = '${here}' AND access_id IN ('${entry}', '${other}')`,
};
const NAMES = Object.keys(CHANGES);
/** Whether the change can bring a manager to the agent. Then the same transaction takes "Manage" from Anna. */
const bringsManager = (change: string, start: Start) =>
  [RAISE, NEW_MANAGER, "link it"].includes(change) ||
  /^(put|give its id) /.test(change) ||
  (start.place !== "here" && /^(move|point) /.test(change));

/** The second transaction writes while the first one is open. With an older view it can also write after that commit. */
const TIMES = [
  { level: "READ COMMITTED", late: false },
  { level: "REPEATABLE READ", late: false },
  { level: "REPEATABLE READ", late: true },
  { level: "SERIALIZABLE", late: false },
];

const LAST_MANAGER = "23514 ai_agent_access_last_manager";
const ANSWERS = [
  "accepted",
  LAST_MANAGER,
  // One of the two raises what the other one turned into an entry for all signed-in people.
  "23514 ai_agent_access_recipient",
  // Postgres itself: an entry with a place keeps its id, a place needs its entry, and an entry has one place at an agent.
  "23503 agent_access_access_id_fkey",
  "23505 agent_access_pkey",
  "23505 access_pkey",
  "40001",
  "40P01",
];
const answerOf = (run: Promise<unknown>) =>
  run.then(
    () => "accepted",
    (error: { errno?: string; constraint?: string }) => [error.errno, error.constraint].filter(Boolean).join(" "),
  );

databaseSuite()("two transactions change who manages an agent", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  const agents = prepareAgents();
  const lanes: Lane[] = [];
  beforeAll(async () => {
    database = await useMigratedDatabase("agent_manager_pairs");
    for (let index = 0; index < 4; index++) lanes.push(await addLane());
  });
  afterAll(async () => {
    for (const { sessions } of lanes) for (const session of sessions) await session.close();
    await agents.cleanUp();
    await database?.drop();
  });

  const addLane = async (): Promise<Lane> => {
    const sessions: [SQL, SQL] = [new SQL({ url: database.url, max: 1 }), new SQL({ url: database.url, max: 1 })];
    const pidOf = async (session: SQL) => (await session<{ pid: number }[]>`SELECT pg_backend_pid()::int AS pid`)[0]!.pid;
    return {
      here: (await agents.addTeam()).id,
      elsewhere: (await agents.addTeam()).id,
      entry: crypto.randomUUID(),
      anna: crypto.randomUUID(),
      other: crypto.randomUUID(),
      clara: crypto.randomUUID(),
      holders: { anna: crypto.randomUUID(), person: crypto.randomUUID(), group: crypto.randomUUID(), clara: crypto.randomUUID() },
      sessions,
      pids: [await pidOf(sessions[0]), await pidOf(sessions[1])],
    };
  };

  /** Puts everything of a lane back to its start, whatever the last pair left behind. */
  const prepare = (
    { here, elsewhere, entry, anna, other, clara, holders, sessions }: Lane,
    start: Start,
    holder: Holder,
    withClara = false,
  ) => {
    const place = (agent: string, id: string, name: string) => `('${agent}', '${id}', '${name}')`;
    const places = [place(here, anna, "anna")];
    if (withClara) places.push(place(here, clara, "clara"), place(elsewhere, clara, "clara"));
    if (start.place === "nowhere") places.push(place(here, other, "other"));
    else places.push(place(start.place === "here" ? here : elsewhere, entry, "entry"));
    // No trigger runs at the entries here: neither the rules, which would refuse to clear the last pair away, nor the events.
    return sessions[0]
      .unsafe(
        `BEGIN;
        SET LOCAL session_replication_role = replica;
        DELETE FROM ai.agent_access WHERE agent_id IN ('${here}', '${elsewhere}');
        DELETE FROM auth.access WHERE id IN ('${entry}', '${anna}', '${other}', '${clara}')
          OR user_id IN ('${holders.anna}', '${holders.person}', '${holders.clara}') OR group_id = '${holders.group}';
        SET LOCAL session_replication_role = origin;
        INSERT INTO auth.users (id, uid, provider, profile, display_name)
          SELECT id, 'pair-' || id, 'local', 'user', 'Example Person' 
            FROM unnest(ARRAY['${holders.anna}', '${holders.person}', '${holders.clara}']::uuid[]) id
          ON CONFLICT (id) DO NOTHING;
        INSERT INTO auth.groups (id, cn, name, provider) VALUES ('${holders.group}', 'pair-${holders.group}', 'pair-${holders.group}', 'local')
          ON CONFLICT (id) DO NOTHING;
        SET LOCAL session_replication_role = replica;
        INSERT INTO auth.access (id, user_id, group_id, permission) VALUES
          ('${anna}', '${holders.anna}', NULL, 'admin'), ('${other}', '${holders.person}', NULL, 'read'), ('${clara}', '${holders.clara}', NULL, 'admin'),
          ('${entry}', ${holder === "person" ? `'${holders.person}', NULL` : `NULL, '${holders.group}'`}, '${start.level}');
        INSERT INTO ai.agent_access (agent_id, access_id, short_id) VALUES ${places.join(", ")};
        COMMIT`,
      )
      .simple();
  };

  /** Resolves as soon as the run is over or somebody waits for one of the sessions. */
  const overOr = async (run: Promise<unknown>, isWaiting: () => Promise<boolean>) => {
    let over = false;
    const watched = run.finally(() => {
      over = true;
    });
    const deadline = performance.now() + 10_000;
    while (!over && !(await isWaiting())) if (performance.now() >= deadline) throw new Error("A change neither waited nor finished");
    if (over) await watched;
  };

  /** Runs both in this order and returns both answers. `between` runs while the first one is open, before or after the second one starts. */
  const inTurn = async (
    { sessions: [first, second], pids }: Lane,
    steps: [string, string],
    { level, late }: (typeof TIMES)[number],
    between?: { afterSecond: boolean; run: () => Promise<unknown> },
  ) => {
    for (const session of [first, second])
      await session.unsafe(`BEGIN ISOLATION LEVEL ${level}; SELECT 1 FROM auth.access LIMIT 1`).simple();
    const run = (session: SQL, step: string) => answerOf(session.unsafe(step).simple());
    const finish = async (session: SQL, answer: string) => {
      if (answer === "accepted") return answerOf(session`COMMIT`.simple());
      await session`ROLLBACK`.simple();
      return answer;
    };
    const answer = await run(first, steps[0]);
    if (late) return [await finish(first, answer), await finish(second, await run(second, steps[1]))];
    if (between && !between.afterSecond) await between.run();
    const running = run(second, steps[1]);
    await overOr(
      running,
      async () => (await sql<{ waits: boolean }[]>`SELECT cardinality(pg_blocking_pids(${pids[1]}::int)) > 0 AS waits`)[0]!.waits,
    );
    if (between?.afterSecond) await between.run();
    return [await finish(first, answer), await finish(second, await running)];
  };

  /** Gives every case to the next free lane. */
  const inLanes = async <T>(cases: readonly T[], run: (lane: Lane, turn: T) => Promise<unknown>) => {
    const open = cases.values();
    await Promise.all(
      lanes.map(async (lane) => {
        for (const turn of open) await run(lane, turn);
      }),
    );
  };
  const everyPair = NAMES.flatMap((one) => NAMES.map((two) => ({ one, two })));
  const managersOf = ({ here }: Lane) => sql`SELECT 1 FROM ai.agent_access link JOIN auth.access held ON held.id = link.access_id
    WHERE link.agent_id = ${here}::uuid AND held.permission = 'admin' AND (held.user_id IS NOT NULL OR held.group_id IS NOT NULL)`;

  test("whatever the two change, somebody still manages the agent", async () => {
    const wrong: string[] = [];
    // A removal is allowed to take the last manager, so it is only the first of the two here.
    const pairs = [...everyPair, ...NAMES.map((two) => ({ one: REMOVE, two }))];
    const cases = pairs.flatMap((pair) =>
      STARTS.flatMap((start) =>
        (start.level === "read" ? HOLDERS : HOLDERS.slice(0, 1)).flatMap((holder) =>
          TIMES.map((time) => ({ ...pair, start, holder, time })),
        ),
      ),
    );
    await inLanes(cases, async (lane, { one, two, start, holder, time }) => {
      await prepare(lane, start, holder);
      const step = (change: string) =>
        change === REMOVE
          ? `DELETE FROM auth.${holder === "person" ? "users" : "groups"} WHERE id = '${lane.holders[holder]}'`
          : [change, ...(bringsManager(change, start) ? [TAKE] : [])].map((name) => CHANGES[name]!(lane)).join("; ");
      const answers = await inTurn(lane, [step(one), step(two)], time);
      const managers = await managersOf(lane);
      if (managers.length === 0 || answers.some((answer) => !ANSWERS.includes(answer)))
        wrong.push(
          `${holder} with ${start.level} ${start.place}: ${one}, then ${two}, ${time.level}${time.late ? " after the commit" : ""}: ${answers.join(", ")}, ${managers.length} managers`,
        );
    });
    expect(wrong).toEqual([]);
  }, 180_000);

  test("while a third person manages the agent, nobody hears that a manager is missing", async () => {
    const wrong: string[] = [];
    const cases = everyPair.flatMap((pair) => TIMES.map((time) => ({ ...pair, time })));
    await inLanes(cases, async (lane, { one, two, time }) => {
      await prepare(lane, { place: "here", level: "admin" }, "person", true);
      const step = (change: string) => (change === TAKE ? [change] : [change, TAKE]).map((name) => CHANGES[name]!(lane)).join("; ");
      const answers = await inTurn(lane, [step(one), step(two)], time);
      const managers = await managersOf(lane);
      const refused = answers.some((answer) => answer === LAST_MANAGER || !ANSWERS.includes(answer));
      if (managers.length === 0 || refused)
        wrong.push(
          `${one}, then ${two}, ${time.level}${time.late ? " after the commit" : ""}: ${answers.join(", ")}, ${managers.length} managers`,
        );
    });
    expect(wrong).toEqual([]);
  }, 180_000);

  test("the removal of a person or a group goes through while two others change the agent, also of the last manager", async () => {
    // The removal is the first one that Postgres would end when it waits in a circle.
    for (const { sessions } of lanes) for (const session of sessions) await session`SET deadlock_timeout = '5s'`.simple();
    const wrong: string[] = [];
    const actor = { userId: crypto.randomUUID(), uid: "example-admin" };
    // A new entry for somebody who is being removed waits for the person, also when it stands at no agent.
    const changes = NAMES.filter((name) => name !== NEW_MANAGER);
    const cases = changes.flatMap((change) =>
      STARTS.filter(({ place }) => place === "here").flatMap((start) =>
        (["person", "group", "anna"] as const).flatMap((removed) =>
          [false, true].flatMap((afterSecond) => TIMES.slice(0, 2).map((time) => ({ change, start, removed, afterSecond, time }))),
        ),
      ),
    );
    await inLanes(cases, async (lane, { change, start, removed, afterSecond, time }) => {
      await prepare(lane, start, removed === "group" ? "group" : "person");
      const id = lane.holders[removed];
      let removal = Promise.resolve("not started");
      const answers = await inTurn(lane, [CHANGES[LOWER]!(lane), CHANGES[change]!(lane)], time, {
        afterSecond,
        run: async () => {
          const run: Promise<{ ok: boolean }> = removed === "group" ? localGroups.remove({ id }) : localUsers.remove({ id, actor });
          removal = answerOf(run.then((result) => (result.ok ? undefined : Promise.reject({ errno: JSON.stringify(result) }))));
          await overOr(removal, async () => {
            const waiting = await sql`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND state = 'active'
              AND pid <> ${lane.pids[1]}::int AND pg_blocking_pids(pid) && ARRAY[${lane.pids[0]}::int, ${lane.pids[1]}::int]`;
            return waiting.length > 0;
          });
        },
      });
      const said = await removal;
      if (said !== "accepted")
        wrong.push(
          `${said}: remove ${removed}, ${start.level} ${start.place}, ${LOWER}, then ${change}, asked ${afterSecond ? "after both" : "between them"}, ${time.level}: ${answers.join(", ")}`,
        );
    });
    expect(wrong).toEqual([]);
  }, 180_000);
});
