/** How the nightly comparison waits for the images of its own commit, which the workflow "Main" may still be building. */

export const IMAGE_WAIT_MS = 25 * 60_000;
const POLL_MS = 20_000;
// GHCR can answer "not found" for a tag it accepted a moment ago, and the network can fail.
const PULLS_AFTER_SUCCESS = 5;

export type Build = { status: "pending" | "succeeded" | "failed" | "unknown"; reason: string };

/** Asks GitHub how the workflow "Main" stands for one commit. The repository is public, so this needs no new right. */
export const mainBuild = async (
  sha: string,
  token: string | undefined,
  request: (url: string, init: RequestInit) => Promise<Response> = fetch,
): Promise<Build> => {
  const unanswered = (why: string): Build => ({
    status: "unknown",
    reason: `GitHub does not say how the workflow Main stands for this commit (${why})`,
  });
  let runs: { status: string; conclusion: string | null; html_url: string }[];
  try {
    const response = await request(`https://api.github.com/repos/k2b-dev/cloud/actions/workflows/main.yml/runs?head_sha=${sha}`, {
      headers: { accept: "application/vnd.github+json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return unanswered(`HTTP ${response.status}`);
    const body = (await response.json()) as { workflow_runs?: typeof runs };
    if (!Array.isArray(body.workflow_runs)) return unanswered("unexpected answer");
    runs = body.workflow_runs;
  } catch (error) {
    return unanswered(error instanceof Error ? error.message : String(error));
  }
  const running = runs.find((run) => run.status !== "completed");
  if (running) return { status: "pending", reason: `the workflow Main is still building it (${running.html_url})` };
  const success = runs.find((run) => run.conclusion === "success");
  if (success)
    return { status: "succeeded", reason: `the registry does not hand it out although the workflow Main succeeded (${success.html_url})` };
  const [last] = runs;
  if (last) return { status: "failed", reason: `the workflow Main ended with ${last.conclusion} for this commit (${last.html_url})` };
  return { status: "unknown", reason: "GitHub shows no run of the workflow Main for this commit yet" };
};

/**
 * Pulls `image` until it arrives. It gives up at `deadline`, at once when the workflow that publishes it has failed,
 * and after a few more pulls when that workflow has succeeded. It never pulls anything else.
 */
export const waitForImage = async (
  image: string,
  options: {
    pull: () => Promise<unknown>;
    build: () => Promise<Build>;
    deadline: number;
    now: () => number;
    sleep: (ms: number) => Promise<unknown>;
    log: (line: string) => void;
    signal?: AbortSignal;
  },
) => {
  const { pull, build, deadline, now, sleep, log, signal } = options;
  let afterEnd = 0;
  for (;;) {
    let failure: string;
    try {
      await pull();
      return;
    } catch (error) {
      signal?.throwIfAborted();
      failure = (error instanceof Error ? error.message : String(error)).trim().replaceAll(/\s+/g, " ");
    }
    const { status, reason } = await build();
    afterEnd = status === "succeeded" || status === "failed" ? afterEnd + 1 : 0;
    // A failed run publishes nothing more. One more pull covers an image that arrived between the pull and the answer.
    const certain = (status === "failed" && afterEnd > 1) || (status === "succeeded" && afterEnd >= PULLS_AFTER_SUCCESS);
    const left = deadline - now();
    if (certain || left <= 0)
      throw new Error(
        `Cloud image ${image} did not arrive${certain ? "" : " in time"}, because ${reason}; no other image substituted (last pull: ${failure})`,
      );
    if (status === "failed") continue;
    log(`Waiting for ${image} (${Math.ceil(left / 60_000)} min left): ${reason}; last pull: ${failure}`);
    await sleep(Math.min(POLL_MS, left));
    signal?.throwIfAborted();
  }
};
