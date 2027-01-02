import { expect, test } from "bun:test";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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

/**
 * Refreshes the weights in a made-up repository with one suite of each kind, which weighs 1 s. Every run measured 30 s
 * for its unit and integration suites; only the runs in `webkit` measured the browser suite too, as nightly runs do.
 */
const refresh = async (webkit: string[], args: string[]) => {
  const root = mkdtempSync(join(tmpdir(), "test-weights-refresh-"));
  const api = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => {
      const suite = { 1: "workspace root scripts", 2: "app src/a.integration.test.ts", 3: "app src/a.browser.test.ts" }[
        /jobs\/(\d)\/logs$/.exec(request.url)?.[1] ?? ""
      ];
      return new Response(`=== ${suite}: 30.0s\n`);
    },
  });
  try {
    // The script writes next to itself, so it runs as a copy.
    cpSync(import.meta.dir, join(root, "scripts"), { recursive: true });
    mkdirSync(join(root, "packages/ui/test"), { recursive: true });
    cpSync(join(import.meta.dir, "../packages/ui/test/browser-budget.ts"), join(root, "packages/ui/test/browser-budget.ts"));
    symlinkSync(join(import.meta.dir, "../node_modules"), join(root, "node_modules"));
    writeFileSync(join(root, "package.json"), '{"workspaces":{"packages":["app"]}}');
    mkdirSync(join(root, "app/src"), { recursive: true });
    mkdirSync(join(root, "tests"));
    writeFileSync(join(root, "app/package.json"), '{"name":"app"}');
    // The runner knows both kinds by what they import, so the paths must not stand here in one piece.
    const imports = (...path: string[]) => `import "../../${path.join("/")}";\n`;
    writeFileSync(join(root, "app/src/a.integration.test.ts"), imports("scripts", "fixtures", "test-infra"));
    writeFileSync(join(root, "app/src/a.browser.test.ts"), imports("packages", "ui", "test", "browser"));
    const table = join(root, "scripts/test-weights.json");
    writeFileSync(
      table,
      JSON.stringify({
        unit: { "workspace root scripts": 1 },
        integration: { "app src/a.integration.test.ts": 1 },
        browser: { "app src/a.browser.test.ts": 1 },
      }),
    );
    mkdirSync(join(root, "bin"));
    for (const name of ["gh", "gh-agent"]) {
      const path = join(root, "bin", name);
      writeFileSync(
        path,
        `#!/usr/bin/env bash
if [[ "$*" == "auth token" ]]; then echo made-up-token; exit; fi
printf '{"id":1,"name":"unit (1)","conclusion":"success"}\\n{"id":2,"name":"integration (1)","conclusion":"success"}\\n'
run="\${3#*/runs/}"
if [[ " ${webkit.join(" ")} " == *" \${run%%/*} "* ]]; then printf '{"id":3,"name":"webkit / webkit (1)","conclusion":"success"}\\n'; fi
`,
      );
      chmodSync(path, 0o755);
    }
    const child = Bun.spawn([process.execPath, join(root, "scripts/test-weights.ts"), ...args], {
      env: { ...process.env, PATH: `${join(root, "bin")}:${process.env.PATH}`, GITHUB_API_URL: api.url.origin },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [errors, code] = await Promise.all([new Response(child.stderr).text(), child.exited]);
    const weights: Record<string, Record<string, number>> = JSON.parse(readFileSync(table, "utf8"));
    const seconds = Object.fromEntries(Object.entries(weights).map(([mode, suites]) => [mode, Object.values(suites)]));
    return { errors, code, seconds };
  } finally {
    api.stop(true);
    rmSync(root, { recursive: true });
  }
};

test("the command of the nightly issue refreshes only what three of its runs measured (#7841)", async () => {
  const command = ["--run", "11", "12", "13", "31", "32", "33"];
  for (const webkit of [[], ["31"], ["31", "32"]])
    expect(await refresh(webkit, command)).toEqual({
      errors: `test-weights: the browser weights stay as they are: ${webkit.length} of the selected runs measured browser suites; a refresh needs 3\n`,
      code: 0,
      seconds: { unit: [30], integration: [30], browser: [1] },
    });
  expect(await refresh(["31", "32", "33"], command)).toEqual({
    errors: "",
    code: 0,
    seconds: { unit: [30], integration: [30], browser: [30] },
  });
});

test("a refresh from too few runs writes nothing and says why; a named mode takes the runs it gets", async () => {
  const few = await refresh(["31"], ["--run", "31"]);
  expect(few.code).toBe(1);
  expect(few.errors).toEndWith("test-weights: no mode was measured by 3 of the selected runs\n");
  expect(few.seconds).toEqual({ unit: [1], integration: [1], browser: [1] });
  expect(await refresh(["31"], ["--mode", "browser", "--run", "31"])).toEqual({
    errors: "",
    code: 0,
    seconds: { unit: [1], integration: [1], browser: [30] },
  });
});
