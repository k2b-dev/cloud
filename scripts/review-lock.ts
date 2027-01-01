/**
 * The review lock of the merge queues: the one of main, and the one of each long-lived branch `line/<name>`. A pull
 * request lands only when the commit at its head has the successful status `review`, and `approval` too when it touches
 * a critical path. The software factory sets both.
 *
 *   bun scripts/review-lock.ts             checks the pull request that this queue run tests
 *   bun scripts/review-lock.ts --carried   also checks those ahead of it in the queue, which its commit contains
 *
 * ci.yml runs it only in the merge queue: before the tests, and again before `gate` turns green. The queue tests a
 * commit of its own, so the statuses are on the head commit of each pull request. The critical paths come from
 * `factory.json` on main. For a line, those of `factory.json` on that line count as well: the two lists add up, so a
 * line can add paths and never remove one of main. Both are read from the branches, so a pull request cannot loosen its
 * own check. Whatever this script cannot read counts as not allowed.
 *
 * The workflow and this script are those of the queue entry. That lets a revert of the lock land the normal way. It
 * also means the lock is no protection against somebody who may write here and removes it on purpose.
 */

/**
 * The queue's own branch: `gh-readonly-queue/`, the branch it lands on, the pull request and the commit below it. The
 * whole ref has to match, because the name of a branch may itself contain `/pr-12-`.
 */
const queueRef = /^refs\/heads\/gh-readonly-queue\/(main|line\/[a-z0-9-]+)\/pr-(\d+)-[0-9a-f]+$/;
/** The branch that Changesets rewrites on every push to main. `check-changeset.ts` compares its content. */
const releaseBranch = "changeset-release/main";
/** GitHub lists at most this many files of a pull request, without a word about the rest. */
const fileLimit = 3000;
const pageSize = 100;

export type Landing = {
  apiUrl: string;
  token: string;
  /** owner/name */
  repo: string;
  /** The queue's branch, such as refs/heads/gh-readonly-queue/main/pr-12-<sha>. */
  ref: string;
  /** The commit that the queue tests. */
  sha: string;
  carried: boolean;
  /** Pause before the second attempt of a request; the third waits twice as long. */
  retryMs?: number;
};

type Pull = { changed_files: number; head: { sha: string; ref: string; repo: { full_name: string } | null } };
type File = { filename: string; previous_filename?: string };
type Entry = { headCommit: { oid: string } | null; baseCommit: { oid: string } | null; pullRequest: { number: number } };
type Queue = { errors?: { message: string }[]; data?: { repository?: { mergeQueue?: { entries: { nodes: Entry[] } } | null } | null } };

const text = (error: unknown) => (error instanceof Error ? error.message : String(error));
const list = (names: string[]) => names.slice(0, 5).join(", ") + (names.length > 5 ? ` and ${names.length - 5} more` : "");

/** One answer of the GitHub API. A short failure is tried again, because it would throw a reviewed change out of the queue. */
const request = async <T>({ apiUrl, token, retryMs = 2000 }: Landing, path: string, body?: unknown): Promise<T> => {
  for (let attempt = 1; ; attempt++) {
    let problem: string;
    let status = 0;
    try {
      const response = await fetch(`${apiUrl}/${path}`, {
        method: body ? "POST" : "GET",
        headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json" },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(15_000),
      });
      if (response.ok) return (await response.json()) as T;
      status = response.status;
      problem = `HTTP ${status}`;
    } catch (error) {
      problem = text(error);
    }
    const final = status >= 400 && status < 500 && status !== 429;
    if (final || attempt === 3) throw new Error(`GitHub gave no answer for ${path} (${problem})`, { cause: status });
    await Bun.sleep(attempt * retryMs);
  }
};

/**
 * The critical paths that the content of a `factory.json` names; throws when it has no such list. The test selection
 * (scripts/affected-workspaces.ts) reads its lists here too and adds up the same two, the one of main and the one of a line.
 */
export const criticalGlobs = (content: string, source: string): Bun.Glob[] => {
  let critical: unknown;
  try {
    critical = JSON.parse(content).critical;
  } catch {
    // The check below reports a file that is no JSON object.
  }
  if (!Array.isArray(critical) || !critical.every((pattern) => typeof pattern === "string"))
    throw new Error(`${source} has no list "critical" of paths`);
  return critical.map((pattern) => new Bun.Glob(pattern));
};

export const isCritical = (path: string, critical: Bun.Glob[]): boolean => critical.some((glob) => glob.match(path));

/** The list on one branch. Every problem names the branch, so that the reader knows which list to repair. */
const criticalPaths = async (landing: Landing, branch: string): Promise<Bun.Glob[]> => {
  const file = await request<{ content?: string }>(landing, `repos/${landing.repo}/contents/factory.json?ref=refs/heads/${branch}`).catch(
    (error: Error) => {
      throw error.cause === 404 ? new Error(`${branch} has no factory.json, which names the critical paths`) : error;
    },
  );
  // Without a content the answer is no file; that is a missing list too.
  return criticalGlobs(Buffer.from(file.content ?? "", "base64").toString("utf8"), `factory.json on ${branch}`);
};

/** Why a change needs an approval, or nothing. A moved file counts with its old and its new name. */
const criticalReason = async (landing: Landing, number: number, changed: number, critical: Bun.Glob[]): Promise<string> => {
  const touched = new Set<string>();
  let listed = 0;
  for (let page = 1; page <= fileLimit / pageSize; page++) {
    const files = await request<File[]>(landing, `repos/${landing.repo}/pulls/${number}/files?per_page=${pageSize}&page=${page}`);
    listed += files.length;
    for (const { filename, previous_filename } of files)
      for (const name of [filename, previous_filename]) if (name && isCritical(name, critical)) touched.add(name);
    if (files.length < pageSize) break;
  }
  if (touched.size > 0) return `it touches critical paths: ${list([...touched])}`;
  // An unknown rest can hold a critical path. The negation also catches an answer without a number.
  return !(listed >= changed) ? `GitHub lists only ${listed} of its ${changed} files, so critical paths may be among the rest` : "";
};

/** What keeps one pull request from landing, or nothing. */
const finding = async (landing: Landing, branch: string, number: number, critical: Bun.Glob[]): Promise<string[]> => {
  const { repo } = landing;
  const { head, changed_files } = await request<Pull>(landing, `repos/${repo}/pulls/${number}`);
  // Only main releases, and a fork can use the same branch name, so the target and the repository count too.
  const release = branch === "main" && head.ref === releaseBranch && head.repo?.full_name === repo;
  const reason = release ? "it is the release pull request" : await criticalReason(landing, number, changed_files, critical);
  const { statuses } = await request<{ statuses: { context: string; state: string }[] }>(
    landing,
    `repos/${repo}/commits/${head.sha}/status?per_page=${pageSize}`,
  );
  const missing = [...(release ? [] : ["review"]), ...(reason ? ["approval"] : [])].filter(
    (name) => !statuses.some(({ context, state }) => context === name && state === "success"),
  );
  if (missing.length === 0) return [];
  const names = missing.map((name) => `"${name}"`).join(" and no successful status ");
  const why = missing.includes("approval") ? ` It needs an approval because ${reason}.` : "";
  return [`Pull request #${number} may not land: its commit ${head.sha.slice(0, 12)} has no successful status ${names}.${why}`];
};

/** The pull requests that the tested commit contains and the branch does not: this entry and those it is built on. */
const carriedPulls = async (landing: Landing, branch: string): Promise<number[]> => {
  const [owner, name] = landing.repo.split("/");
  const { data, errors } = await request<Queue>(landing, "graphql", {
    query: `query($owner:String!,$name:String!,$branch:String!){repository(owner:$owner,name:$name){mergeQueue(branch:$branch){
      entries(first:100){nodes{headCommit{oid} baseCommit{oid} pullRequest{number}}}}}}`,
    variables: { owner, name, branch },
  });
  if (errors) throw new Error(`GitHub did not show the merge queue (${errors.map(({ message }) => message).join("; ")})`);
  const byHead = new Map((data?.repository?.mergeQueue?.entries.nodes ?? []).map((entry) => [entry.headCommit?.oid, entry]));
  const numbers: number[] = [];
  let entry = byHead.get(landing.sha);
  while (entry) {
    byHead.delete(entry.headCommit?.oid);
    numbers.push(entry.pullRequest.number);
    entry = entry.baseCommit ? byHead.get(entry.baseCommit.oid) : undefined;
  }
  if (numbers.length === 0) throw new Error(`commit ${landing.sha.slice(0, 12)} is not in the merge queue any more`);
  return numbers;
};

/** Every reason why this commit may not land. Throws when GitHub does not tell. */
export const reviewLock = async (landing: Landing): Promise<string[]> => {
  const [, branch, own] = queueRef.exec(landing.ref) ?? [];
  if (!branch || !own) throw new Error(`${landing.ref || "this run"} is no branch of the merge queue`);
  const numbers = new Set([Number(own), ...(landing.carried ? await carriedPulls(landing, branch) : [])]);
  const critical: Bun.Glob[] = [];
  // One after the other, so that the message is about main when both lists are broken.
  for (const source of new Set(["main", branch])) critical.push(...(await criticalPaths(landing, source)));
  return (await Promise.all([...numbers].map((number) => finding(landing, branch, number, critical)))).flat();
};

if (import.meta.main) {
  const args = Bun.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log("usage: bun scripts/review-lock.ts [--carried]\n\nChecks in a merge queue run that every pull request in it was reviewed.");
    process.exit(0);
  }
  const env = (name: string) => process.env[name] ?? "";
  // The annotation shows on the page of the run. File names come from the pull request, so they must not end the line.
  const fail = (message: string) =>
    console.error(`::error title=Review lock::${message.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A")}`);
  try {
    const findings = await reviewLock({
      apiUrl: env("GITHUB_API_URL") || "https://api.github.com",
      token: env("GH_TOKEN"),
      repo: env("GITHUB_REPOSITORY"),
      ref: env("GITHUB_REF"),
      sha: env("GITHUB_SHA"),
      carried: args.includes("--carried"),
    });
    findings.forEach(fail);
    if (findings.length > 0) process.exit(1);
    console.log("Review lock: every pull request in this run has what it needs.");
  } catch (error) {
    fail(`The review lock could not check this run, so nothing lands: ${text(error)}. Queue the pull request again once this is fixed.`);
    process.exit(1);
  }
}
