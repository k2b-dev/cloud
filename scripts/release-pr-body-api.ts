const readBudgetMs = 30_000;
const retryDelaysMs = [1_000, 2_000];
const transientStatuses = new Set([408, 429, 500, 502, 503, 504]);

const transientRead = (error: unknown): boolean => {
  // command() retains execFile's stderr as its cause. Never classify text from a PR's body as an HTTP error.
  const cause = error instanceof Error && error.cause !== undefined ? error.cause : error;
  if (typeof cause !== "object" || cause === null || !("stderr" in cause) || typeof cause.stderr !== "string") return false;
  const status = /\(HTTP (\d{3})\)/.exec(cause.stderr)?.[1];
  if (status) return transientStatuses.has(Number(status));
  return cause.stderr.trim() === "unexpected end of JSON input";
};

/** Retry only a transient GitHub read/decode failure, within the original single-read deadline. */
export const readReleasePrJson = async (
  endpoint: string,
  read: (timeoutMs: number) => Promise<string>,
  { now = () => performance.now(), wait = (ms: number) => Bun.sleep(ms) } = {},
): Promise<unknown> => {
  const deadline = now() + readBudgetMs;
  for (let attempt = 0; ; attempt++) {
    try {
      return JSON.parse(await read(Math.max(1, Math.ceil(deadline - now()))));
    } catch (error) {
      // A successful CLI invocation can also return an empty or truncated JSON document.
      if (!(error instanceof SyntaxError) && !transientRead(error)) throw error;
      const delay = retryDelaysMs[attempt];
      const unavailable = () =>
        new Error(`GitHub API unavailable: ${endpoint} after ${attempt + 1} read(s) within ${readBudgetMs} ms`, { cause: error });
      if (delay === undefined || now() + delay >= deadline) {
        throw unavailable();
      }
      await wait(delay);
      if (now() >= deadline) throw unavailable();
    }
  }
};
