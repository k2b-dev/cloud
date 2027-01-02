import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Runs `--check` against a local stand-in for GitHub. The fake `gh` names one test job and, like the newer `gh`, refuses
 * to print a response with colors. The API redirects a log to a storage of another origin, as GitHub does.
 */
const check = async (log: string | null, runs = ["7", "8", "9"]) => {
  const directory = mkdtempSync(join(tmpdir(), "test-weights-logs-"));
  const asked: { server: string; authorization: string | null }[] = [];
  const serve = (server: string, answer: () => Response) =>
    Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) => {
        asked.push({ server, authorization: request.headers.get("authorization") });
        return answer();
      },
    });
  const storage = serve("storage", () => new Response(log));
  const api = serve("api", () =>
    log === null ? new Response("Gone", { status: 410 }) : Response.redirect(new URL("/log", storage.url).href, 302),
  );
  try {
    for (const name of ["gh", "gh-agent"]) {
      const path = join(directory, name);
      writeFileSync(
        path,
        `#!/usr/bin/env bash
case "$*" in
  "auth token") echo made-up-token ;;
  *"/logs") echo "the response contains terminal escape sequences; pass --allow-escape-sequences to output it anyway" >&2; exit 1 ;;
  *) printf '{"id":1,"name":"unit (1)","conclusion":"success"}\\n{"id":2,"name":"unit (2)","conclusion":"success"}\\n' ;;
esac
`,
      );
      chmodSync(path, 0o755);
    }
    const child = Bun.spawn([process.execPath, join(import.meta.dir, "test-weights.ts"), "--check", "--mode", "unit", "--run", ...runs], {
      env: { ...process.env, PATH: `${directory}:${process.env.PATH}`, GITHUB_API_URL: api.url.origin },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [errors, code] = await Promise.all([new Response(child.stderr).text(), child.exited]);
    return { errors, code, asked };
  } finally {
    api.stop(true);
    storage.stop(true);
    rmSync(directory, { recursive: true });
  }
};

test("reads a log with colors, and does not send the token on to where the log is stored", async () => {
  const { errors, code, asked } = await check("2026-12-26T03:20:36.1Z \u001b[36;1mcolored\u001b[0m\n=== made-up suite: 4.2s\n");
  expect({ errors, code }).toEqual({ errors: "", code: 0 });
  const signedIn = { server: "api", authorization: "Bearer made-up-token" };
  const redirected = { server: "storage", authorization: null };
  expect(asked).toEqual(Array.from({ length: 6 }, () => [signedIn, redirected]).flat());
});

test("a comparison needs three runs that measured the tests, and says so instead of finding nothing", async () => {
  const { errors, code } = await check("=== made-up suite: 4.2s\n", ["7", "8"]);
  expect(code).toBe(1);
  expect(errors).toBe(
    "::warning title=Test weights not compared::2 of the selected runs measured unit suites; a comparison needs 3\ntest-weights: no mode was measured by 3 of the selected runs\n",
  );
});

test("names the reason once and what to do when no log can be read", async () => {
  const { errors, code } = await check(null);
  expect(code).toBe(1);
  expect(errors).toBe(
    "test-weights: none of 6 job logs could be read: the log download failed: HTTP 410. Check that gh or gh-agent is signed in and may read the Actions of k2b-dev/cloud, or select newer runs with --run.\n",
  );
});
