import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { lockCommands, workflowSchema } from "./checks/ci-gate";
import { type Landing, reviewLock } from "./review-lock";
import { workspaceRoot } from "./workspace";

/**
 * A GitHub API with recorded answers, cut to the fields the lock reads. The names, numbers and commits are made up.
 * The queue holds #11, then #12 on top of it, on top of main.
 */
const repo = "example/cloud";
const oid = (digit: string) => digit.repeat(40);
const main = oid("0");
const queued = { 11: oid("a"), 12: oid("b") };
const heads: Record<number, string> = { 11: oid("1"), 12: oid("2") };

type Reply = { status?: number; body: unknown };
const pull = (number: number, over: { ref?: string; from?: string | null; changed?: number } = {}) => ({
  number,
  changed_files: over.changed ?? 1,
  head: {
    ref: over.ref ?? `fix/change-${number}`,
    sha: heads[number],
    repo: over.from === null ? null : { full_name: over.from ?? repo },
  },
});
const statuses = (states: Record<string, string>) => ({
  state: "pending",
  statuses: Object.entries(states).map(([context, state]) => ({ context, state })),
});
const factory = (value: unknown) => ({ encoding: "base64", content: Buffer.from(JSON.stringify(value)).toString("base64") });
const queue = (entries: [number, string, string][]) => ({
  data: {
    repository: {
      mergeQueue: {
        entries: {
          nodes: [
            ...entries.map(([number, head, base]) => ({ headCommit: { oid: head }, baseCommit: { oid: base }, pullRequest: { number } })),
            // An entry that waits for its turn has no commit yet.
            { headCommit: null, baseCommit: null, pullRequest: { number: 13 } },
          ],
        },
      },
    },
  },
});

const path = {
  factory: `/repos/${repo}/contents/factory.json?ref=refs/heads/main`,
  lineFactory: `/repos/${repo}/contents/factory.json?ref=refs/heads/line/new-2-rights`,
  queue: "/graphql",
  pull: (number: number) => `/repos/${repo}/pulls/${number}`,
  files: (number: number, page = 1) => `/repos/${repo}/pulls/${number}/files?per_page=100&page=${page}`,
  statuses: (number: number) => `/repos/${repo}/commits/${heads[number]}/status?per_page=100`,
};

let answers: Record<string, Reply | ((body: unknown) => Reply)>;
let requests: { method: string; path: string }[];

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: async (request) => {
    const { pathname, search } = new URL(request.url);
    requests.push({ method: request.method, path: `${pathname}${search}` });
    const answer = answers[`${pathname}${search}`] ?? { status: 404, body: { message: "Not Found" } };
    const { status = 200, body } = typeof answer === "function" ? answer(request.body && (await request.json())) : answer;
    return Response.json(body, { status });
  },
});
afterAll(() => server.stop(true));

/** Both pull requests touch one uncritical file and have a review. */
beforeEach(() => {
  requests = [];
  answers = {
    [path.factory]: { body: factory({ critical: [".github/**", "services/{access,session}.ts", "**/migrate.ts"] }) },
    [path.queue]: {
      body: queue([
        [11, queued[11], main],
        [12, queued[12], queued[11]],
      ]),
    },
    ...Object.fromEntries(
      [11, 12].flatMap((number) => [
        [path.pull(number), { body: pull(number) }],
        [path.files(number), { body: [{ filename: "README.md", status: "modified" }] }],
        [path.statuses(number), { body: statuses({ review: "success" }) }],
      ]),
    ),
  };
});

const landing = (over: Partial<Landing> = {}): Landing => ({
  apiUrl: server.url.origin,
  token: "made-up",
  repo,
  ref: `refs/heads/gh-readonly-queue/main/pr-12-${queued[11]}`,
  sha: queued[12],
  carried: false,
  retryMs: 0,
  ...over,
});
const check = (over: Partial<Landing> = {}) => reviewLock(landing(over));
/** The branches whose list the lock asked for, in this order. */
const lists = () => requests.map((request) => request.path).filter((asked) => asked.includes("factory.json"));
const refusal = (number: number, names: string, why = "") =>
  `Pull request #${number} may not land: its commit ${heads[number]?.slice(0, 12)} has no successful status ${names}.${why}`;

test("a reviewed pull request lands, and the check only reads", async () => {
  expect(await check()).toEqual([]);
  expect(await check({ carried: true })).toEqual([]);
  expect(requests.filter(({ method, path: asked }) => method !== "GET" && asked !== path.queue)).toEqual([]);
});

test("a pull request without a successful review of its head commit is refused by name", async () => {
  const recorded: Record<string, string>[] = [
    {},
    { review: "pending" },
    { review: "failure" },
    { review: "error" },
    { approval: "success", gate: "success" },
  ];
  for (const states of recorded) {
    answers[path.statuses(12)] = { body: statuses(states) };
    expect(await check()).toEqual([refusal(12, '"review"')]);
  }
});

test("a review of the queue's own commit does not count, only one of the pull request's head commit", async () => {
  answers[`/repos/${repo}/commits/${queued[12]}/status?per_page=100`] = { body: statuses({ review: "success" }) };
  answers[path.statuses(12)] = { body: statuses({}) };
  expect(await check()).toEqual([refusal(12, '"review"')]);
});

test("a critical path needs an approval on top of the review", async () => {
  answers[path.files(12)] = { body: [{ filename: ".github/workflows/ci.yml" }] };
  const why = " It needs an approval because it touches critical paths: .github/workflows/ci.yml.";
  expect(await check()).toEqual([refusal(12, '"approval"', why)]);
  answers[path.statuses(12)] = { body: statuses({}) };
  expect(await check()).toEqual([refusal(12, '"review" and no successful status "approval"', why)]);
  answers[path.statuses(12)] = { body: statuses({ approval: "success" }) };
  expect(await check()).toEqual([refusal(12, '"review"')]);
  answers[path.statuses(12)] = { body: statuses({ review: "success", approval: "success" }) };
  expect(await check()).toEqual([]);
});

test("a renamed file counts with its old and its new name", async () => {
  for (const [file, critical] of [
    [{ filename: "services/names.ts", previous_filename: "services/access.ts", status: "renamed" }, "services/access.ts"],
    [{ filename: "db/migrate.ts", previous_filename: "db/start.ts", status: "renamed" }, "db/migrate.ts"],
  ] as const) {
    answers[path.files(12)] = { body: [file] };
    expect(await check()).toEqual([refusal(12, '"approval"', ` It needs an approval because it touches critical paths: ${critical}.`)]);
  }
});

test("a critical file on a later page of the file list counts", async () => {
  answers[path.pull(12)] = { body: pull(12, { changed: 101 }) };
  answers[path.files(12)] = { body: Array.from({ length: 100 }, (_, index) => ({ filename: `pictures/${index}.png` })) };
  answers[path.files(12, 2)] = { body: [{ filename: "migrate.ts" }] };
  expect(await check()).toEqual([refusal(12, '"approval"', " It needs an approval because it touches critical paths: migrate.ts.")]);
});

test("a change with more files than GitHub lists needs an approval, because the rest is unknown", async () => {
  answers[path.pull(12)] = { body: pull(12, { changed: 3001 }) };
  for (let page = 1; page <= 30; page++)
    answers[path.files(12, page)] = { body: Array.from({ length: 100 }, (_, index) => ({ filename: `pictures/${page}-${index}.png` })) };
  const why = " It needs an approval because GitHub lists only 3000 of its 3001 files, so critical paths may be among the rest.";
  expect(await check()).toEqual([refusal(12, '"approval"', why)]);
  expect(requests.map((request) => request.path)).not.toContain(path.files(12, 31));
});

test("factory.json names the lock, its workflow and itself; without the file nothing could land", async () => {
  const { critical } = JSON.parse(await readFile(join(workspaceRoot, "factory.json"), "utf8")) as { critical: string[] };
  answers[path.factory] = { body: factory({ critical }) };
  for (const filename of ["factory.json", ".github/workflows/ci.yml", "scripts/review-lock.ts"]) {
    answers[path.files(12)] = { body: [{ filename }] };
    expect(await check()).toEqual([refusal(12, '"approval"', ` It needs an approval because it touches critical paths: ${filename}.`)]);
  }
});

test("the critical paths come from main, also when the pull request changes the list", async () => {
  answers[path.files(12)] = { body: [{ filename: "factory.json" }, { filename: "services/session.ts" }] };
  answers[path.pull(12)] = { body: pull(12, { changed: 2 }) };
  expect(await check()).toEqual([
    refusal(12, '"approval"', " It needs an approval because it touches critical paths: services/session.ts."),
  ]);
  expect(lists()).toEqual([path.factory]);
});

test("the queue of main asks for exactly this, and for no list of a line", async () => {
  const own = [path.pull(12), path.files(12), path.statuses(12)];
  await check();
  expect(requests.map((request) => request.path)).toEqual([path.factory, ...own]);
  requests = [];
  await check({ carried: true });
  const both = [...own, path.pull(11), path.files(11), path.statuses(11)];
  expect(requests.slice(0, 2).map((request) => request.path)).toEqual([path.queue, path.factory]);
  expect(
    requests
      .slice(2)
      .map((request) => request.path)
      .sort(),
  ).toEqual(both.sort());
});

test("a pull request from a fork needs both like any other, even when the fork is gone", async () => {
  answers[path.files(12)] = { body: [{ filename: "migrate.ts" }] };
  const why = " It needs an approval because it touches critical paths: migrate.ts.";
  for (const from of ["somebody/cloud", null]) {
    answers[path.pull(12)] = { body: pull(12, { from }) };
    answers[path.statuses(12)] = { body: statuses({}) };
    expect(await check()).toEqual([refusal(12, '"review" and no successful status "approval"', why)]);
    answers[path.statuses(12)] = { body: statuses({ review: "success", approval: "success" }) };
    expect(await check()).toEqual([]);
  }
});

test("a pull request from Dependabot needs both like any other", async () => {
  answers[path.pull(12)] = { body: { ...pull(12, { ref: "dependabot/github_actions/actions-1" }), user: { login: "dependabot[bot]" } } };
  answers[path.files(12)] = { body: [{ filename: ".github/workflows/ci.yml" }] };
  answers[path.statuses(12)] = { body: statuses({}) };
  expect(await check()).toEqual([
    refusal(
      12,
      '"review" and no successful status "approval"',
      " It needs an approval because it touches critical paths: .github/workflows/ci.yml.",
    ),
  ]);
});

test("the release pull request needs an approval and no review; the branch name in a fork does not make one", async () => {
  answers[path.pull(12)] = { body: pull(12, { ref: "changeset-release/main" }) };
  answers[path.statuses(12)] = { body: statuses({ review: "success" }) };
  expect(await check()).toEqual([refusal(12, '"approval"', " It needs an approval because it is the release pull request.")]);
  answers[path.statuses(12)] = { body: statuses({ approval: "success" }) };
  expect(await check()).toEqual([]);
  answers[path.pull(12)] = { body: pull(12, { ref: "changeset-release/main", from: "somebody/cloud" }) };
  expect(await check()).toEqual([refusal(12, '"review"')]);
});

test("a green entry does not carry an unreviewed one ahead of it onto main", async () => {
  answers[path.statuses(11)] = { body: statuses({}) };
  // Before the tests an entry answers for itself: the one ahead fails on its own, and GitHub builds this one again.
  expect(await check()).toEqual([]);
  expect(await check({ carried: true })).toEqual([refusal(11, '"review"')]);
  // The one ahead does not contain the one behind it.
  answers[path.statuses(11)] = { body: statuses({ review: "success" }) };
  answers[path.statuses(12)] = { body: statuses({}) };
  const ahead = { ref: `refs/heads/gh-readonly-queue/main/pr-11-${main}`, sha: queued[11], carried: true };
  expect(await check(ahead)).toEqual([]);
});

describe("the queue of a line", () => {
  const line = `refs/heads/gh-readonly-queue/line/new-2-rights/pr-12-${queued[11]}`;
  const critical = (number: number, files: string) =>
    refusal(number, '"approval"', ` It needs an approval because it touches critical paths: ${files}.`);
  beforeEach(() => {
    answers[path.lineFactory] = { body: factory({ critical: ["agents/**", "**/migrate.ts"] }) };
  });
  /** Answers with the queue of the branch that the lock asks for. */
  const queues = (entries: Record<string, [number, string, string][]>) => {
    const asked: unknown[] = [];
    answers[path.queue] = (body) => {
      const { query, variables } = body as { query: string; variables: { branch: string } };
      // The name comes from the ref, so it never becomes part of the query itself.
      expect(query).not.toContain("new-2-rights");
      asked.push(variables);
      return { body: queue(entries[variables.branch] ?? []) };
    };
    return asked;
  };

  test("lands with the same statuses as the queue of main", async () => {
    queues({ "line/new-2-rights": [[12, queued[12], main]] });
    expect(await check({ ref: line })).toEqual([]);
    expect(await check({ ref: line, carried: true })).toEqual([]);
    answers[path.statuses(12)] = { body: statuses({}) };
    expect(await check({ ref: line })).toEqual([refusal(12, '"review"')]);
  });

  test("a path is critical when main, the line or both list it", async () => {
    for (const filename of ["services/session.ts", "agents/team.ts", "db/migrate.ts"]) {
      requests = [];
      answers[path.files(12)] = { body: [{ filename }] };
      answers[path.statuses(12)] = { body: statuses({ review: "success" }) };
      expect(await check({ ref: line })).toEqual([critical(12, filename)]);
      expect(lists()).toEqual([path.factory, path.lineFactory]);
      answers[path.statuses(12)] = { body: statuses({ review: "success", approval: "success" }) };
      expect(await check({ ref: line })).toEqual([]);
    }
    // The list of a line says nothing about main or another line.
    answers[path.files(12)] = { body: [{ filename: "agents/team.ts" }] };
    answers[path.statuses(12)] = { body: statuses({ review: "success" }) };
    expect(await check()).toEqual([]);
    answers[path.lineFactory.replace("new-2-rights", "other")] = { body: factory({ critical: [] }) };
    expect(await check({ ref: line.replace("new-2-rights", "other") })).toEqual([]);
  });

  test("an empty list on the line is allowed, and the one of main still counts", async () => {
    answers[path.lineFactory] = { body: factory({ critical: [] }) };
    expect(await check({ ref: line })).toEqual([]);
    answers[path.files(12)] = { body: [{ filename: "services/session.ts" }] };
    expect(await check({ ref: line })).toEqual([critical(12, "services/session.ts")]);
  });

  test("a pull request that changes the list of the line needs an approval, and only the list on the branch counts", async () => {
    // The real list, because it is factory.json on main that makes the file itself critical.
    answers[path.factory] = { body: factory(JSON.parse(await readFile(join(workspaceRoot, "factory.json"), "utf8"))) };
    // The commits of the pull request and of the queue hold a list too. Nobody may ask for it.
    for (const ref of [heads[12], queued[12], "refs/heads/fix/change-12", "refs/pull/12/head"])
      answers[path.factory.replace("refs/heads/main", String(ref))] = { body: factory({ critical: [] }) };
    answers[path.pull(12)] = { body: pull(12, { changed: 2 }) };

    // It empties the list: what the branch still lists stays critical.
    answers[path.files(12)] = { body: [{ filename: "factory.json" }, { filename: "agents/team.ts" }] };
    expect(await check({ ref: line })).toEqual([critical(12, "factory.json, agents/team.ts")]);
    // It adds "rooms/**" and touches such a file: the file does not count yet, but the list itself does.
    answers[path.files(12)] = { body: [{ filename: "factory.json" }, { filename: "rooms/doors.ts" }] };
    expect(await check({ ref: line })).toEqual([critical(12, "factory.json")]);
    expect(lists()).toEqual([path.factory, path.lineFactory, path.factory, path.lineFactory]);
  });

  test("an entry ahead in the queue is checked with the same two lists", async () => {
    const both: [number, string, string][] = [
      [11, queued[11], main],
      [12, queued[12], queued[11]],
    ];
    queues({ "line/new-2-rights": both });
    for (const filename of ["agents/team.ts", "services/session.ts"]) {
      requests = [];
      answers[path.files(11)] = { body: [{ filename }] };
      expect(await check({ ref: line })).toEqual([]);
      expect(await check({ ref: line, carried: true })).toEqual([critical(11, filename)]);
      expect(lists()).toEqual([path.factory, path.lineFactory, path.factory, path.lineFactory]);
    }
  });

  test("a path that an entry ahead adds to the list counts for the next one once it has landed", async () => {
    queues({
      "line/new-2-rights": [
        [11, queued[11], main],
        [12, queued[12], queued[11]],
      ],
    });
    answers[path.factory] = { body: factory({ critical: ["factory.json"] }) };
    answers[path.files(11)] = { body: [{ filename: "factory.json" }] };
    answers[path.files(12)] = { body: [{ filename: "rooms/doors.ts" }] };
    expect(await check({ ref: line, carried: true })).toEqual([critical(11, "factory.json")]);
    answers[path.lineFactory] = { body: factory({ critical: ["agents/**", "rooms/**"] }) };
    queues({ "line/new-2-rights": [[12, queued[12], queued[11]]] });
    expect(await check({ ref: line, carried: true })).toEqual([critical(12, "rooms/doors.ts")]);
  });

  test("a list that cannot be read stops the landing, and the message names its branch", async () => {
    const no = (asked: string, problem: string) => `GitHub gave no answer for ${asked.slice(1)} (${problem})`;
    const noList = 'factory.json on line/new-2-rights has no list "critical" of paths';
    const broken = (content: string): Reply => ({ body: { encoding: "base64", content: Buffer.from(content).toString("base64") } });
    // Even an approval does not help, because nobody knows what the list would say.
    answers[path.statuses(12)] = { body: statuses({ review: "success", approval: "success" }) };
    const replies: [Reply, string][] = [
      [{ status: 404, body: {} }, "line/new-2-rights has no factory.json, which names the critical paths"],
      [broken('{ "critical": ['), noList],
      [broken(""), noList],
      [{ body: [] }, noList],
      [{ body: factory(null) }, noList],
      [{ body: factory({ gh: "gh" }) }, noList],
      [{ body: factory({ critical: "**" }) }, noList],
      [{ body: factory({ critical: ["agents/**", 1] }) }, noList],
      [{ status: 503, body: {} }, no(path.lineFactory, "HTTP 503")],
      [{ status: 403, body: {} }, no(path.lineFactory, "HTTP 403")],
    ];
    for (const [reply, message] of replies) {
      answers[path.lineFactory] = reply;
      for (const carried of [false, true]) {
        queues({ "line/new-2-rights": [[12, queued[12], main]] });
        await expect(check({ ref: line, carried })).rejects.toThrow(new Error(message));
      }
      // The queue of main does not depend on the list of a line.
      expect(await check()).toEqual([]);
    }
  });

  test("when both lists are broken, the message is about main first", async () => {
    answers[path.lineFactory] = { body: factory({}) };
    const replies: [Reply, string][] = [
      [{ status: 404, body: {} }, "main has no factory.json, which names the critical paths"],
      [{ body: factory({}) }, 'factory.json on main has no list "critical" of paths'],
      [{ status: 503, body: {} }, `GitHub gave no answer for ${path.factory.slice(1)} (HTTP 503)`],
    ];
    for (const [reply, message] of replies) {
      answers[path.factory] = reply;
      await expect(check({ ref: line })).rejects.toThrow(new Error(message));
    }
    answers[path.factory] = { body: factory({ critical: [] }) };
    await expect(check({ ref: line })).rejects.toThrow(new Error('factory.json on line/new-2-rights has no list "critical" of paths'));
  });

  test("a run reads only the queue of its own branch, also for those ahead of it", async () => {
    answers[path.statuses(11)] = { body: statuses({}) };
    const both: [number, string, string][] = [
      [11, queued[11], main],
      [12, queued[12], queued[11]],
    ];
    const asked = queues({ "line/new-2-rights": both, main: [[12, queued[12], main]] });
    expect(await check({ ref: line, carried: true })).toEqual([refusal(11, '"review"')]);
    expect(await check({ carried: true })).toEqual([]);
    expect(asked).toEqual(["line/new-2-rights", "main"].map((branch) => ({ owner: "example", name: "cloud", branch })));
    // An entry that only the queue of another branch holds does not count.
    queues({ main: both });
    await expect(check({ ref: line, carried: true })).rejects.toThrow("is not in the merge queue any more");
  });

  test("the branch of the release pull request needs a review there, because only main releases", async () => {
    answers[path.pull(12)] = { body: pull(12, { ref: "changeset-release/main" }) };
    answers[path.statuses(12)] = { body: statuses({ approval: "success" }) };
    expect(await check()).toEqual([]);
    expect(await check({ ref: line })).toEqual([refusal(12, '"review"')]);
  });

  test("the queue of any other branch is refused before anything is asked", async () => {
    const names = [
      "release/1",
      "line",
      "line/",
      "line/A",
      "line/a_b",
      "line/a.b",
      "line/a/b",
      "line/ä",
      'line/a"',
      "main/a",
      "xline/a",
      "lines/a",
    ];
    // The name of a branch may look like an entry of another queue.
    names.push("line/a/pr-11-0", "main/pr-11-0", "line/a\nline/b");
    for (const name of names) {
      const ref = `refs/heads/gh-readonly-queue/${name}/pr-12-${queued[11]}`;
      await expect(check({ ref })).rejects.toThrow(`${ref} is no branch of the merge queue`);
    }
    for (const ref of ["", "refs/heads/line/a", "refs/pull/12/merge", `${line}/more`, `${line}\n`, `x${line}`])
      await expect(check({ ref })).rejects.toThrow("is no branch of the merge queue");
    expect(requests).toEqual([]);
  });
});

test("whatever cannot be read stops the landing in plain words", async () => {
  const no = (asked: string, problem: string) => `GitHub gave no answer for ${asked.slice(1)} (${problem})`;
  for (const [asked, reply, message] of [
    [path.factory, undefined, "main has no factory.json, which names the critical paths"],
    [path.factory, { body: factory({ gh: "gh" }) }, 'factory.json on main has no list "critical" of paths'],
    [path.factory, { body: factory({ critical: "**" }) }, 'factory.json on main has no list "critical" of paths'],
    [path.factory, { body: factory(null) }, 'factory.json on main has no list "critical" of paths'],
    [path.factory, { status: 503, body: {} }, no(path.factory, "HTTP 503")],
    [path.pull(12), { status: 500, body: {} }, no(path.pull(12), "HTTP 500")],
    [path.files(12), { status: 403, body: {} }, no(path.files(12), "HTTP 403")],
    [path.statuses(12), { status: 401, body: {} }, no(path.statuses(12), "HTTP 401")],
    [path.queue, { status: 502, body: {} }, no(path.queue, "HTTP 502")],
    [path.queue, { body: { data: null, errors: [{ message: "not allowed" }] } }, "GitHub did not show the merge queue (not allowed)"],
    [
      path.queue,
      { body: { data: { repository: { mergeQueue: null } } } },
      `commit ${queued[12].slice(0, 12)} is not in the merge queue any more`,
    ],
    [path.queue, { body: queue([[11, queued[11], main]]) }, `commit ${queued[12].slice(0, 12)} is not in the merge queue any more`],
  ] as const) {
    const recorded = answers[asked];
    if (!recorded) throw new Error(`No recorded answer for ${asked}`);
    if (reply) answers[asked] = reply;
    else delete answers[asked];
    await expect(check({ carried: true })).rejects.toThrow(message);
    answers[asked] = recorded;
  }
  await expect(check({ ref: "refs/heads/main" })).rejects.toThrow("refs/heads/main is no branch of the merge queue");
  await expect(check({ apiUrl: "http://127.0.0.1:1" })).rejects.toThrow("GitHub gave no answer for");
  expect(await check({ carried: true })).toEqual([]);
});

test("a short failure of GitHub is tried again, at most three times", async () => {
  let asked = 0;
  answers[path.pull(12)] = () => (++asked < 3 ? { status: 502, body: {} } : { body: pull(12) });
  expect(await check()).toEqual([]);
  expect(asked).toBe(3);
  asked = -1;
  await expect(check()).rejects.toThrow("HTTP 502");
  expect(asked).toBe(2);
});

test("the steps of ci.yml run the lock and fail with its message", async () => {
  const workflow = workflowSchema.parse(Bun.YAML.parse(await readFile(join(workspaceRoot, ".github/workflows/ci.yml"), "utf8")));
  /** Runs the lock step of this job like the runner does, with the environment that GitHub sets. */
  const run = async (job: keyof typeof lockCommands) => {
    const command = workflow.jobs[job]?.steps.find((step) => step.run === lockCommands[job])?.run;
    if (!command) throw new Error(`${job} has no lock step`);
    const { ref, sha, apiUrl } = landing();
    const child = Bun.spawn(["bash", "-e", "-c", command], {
      cwd: workspaceRoot,
      env: {
        PATH: process.env.PATH,
        GH_TOKEN: "made-up",
        GITHUB_API_URL: apiUrl,
        GITHUB_REPOSITORY: repo,
        GITHUB_REF: ref,
        GITHUB_SHA: sha,
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    return { code, output: `${stdout}${stderr}`.trim() };
  };
  const passed = { code: 0, output: "Review lock: every pull request in this run has what it needs." };
  expect(await run("changes")).toEqual(passed);
  expect(await run("gate")).toEqual(passed);

  answers[path.statuses(11)] = { body: statuses({}) };
  expect(await run("changes")).toEqual(passed);
  expect(await run("gate")).toEqual({ code: 1, output: `::error title=Review lock::${refusal(11, '"review"')}` });

  // A file name cannot end the line and start a workflow command of its own.
  answers[path.files(12)] = { body: [{ filename: ".github/a\n::notice::b" }] };
  const refused = await run("changes");
  expect(refused.code).toBe(1);
  expect(refused.output.split("\n")).toHaveLength(1);
  expect(refused.output).toEndWith("it touches critical paths: .github/a%0A::notice::b.");

  delete answers[path.factory];
  expect(await run("changes")).toEqual({
    code: 1,
    output:
      "::error title=Review lock::The review lock could not check this run, so nothing lands: main has no factory.json, which names the critical paths. Queue the pull request again once this is fixed.",
  });
});
