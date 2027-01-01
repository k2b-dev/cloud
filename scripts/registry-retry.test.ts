import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { workspaceRoot } from "./workspace";

const script = join(workspaceRoot, ".github/registry-retry.sh");

const bash = (args: string[], input = "") => {
  const run = Bun.spawnSync(["bash", script, ...args], {
    stdin: Buffer.from(input),
    env: { ...process.env, REGISTRY_HOST: "ghcr.io", REGISTRY_RETRY_PAUSE: "0" },
  });
  return { status: run.exitCode, stdout: run.stdout.toString(), stderr: run.stderr.toString() };
};

const layer = "sha256:e5816a81675e3ff54be30c4bd0268490cbe525cc63df6124e837d17ff00d70b2";

// The answers as the tools printed them: the first three in Main on 2026-12-31, the others against a stand-in
// for the registry on a CI machine, written here with the address of the registry.
const answers: [string, "registry" | "cache" | "none", string][] = [
  [
    "a push lost a layer",
    "registry",
    `failed to push ghcr.io/k2b-dev/cloud-app-venue: errors:
unknown: blob unknown to registry - sha256:d578f9b706c9d51dbc55231149df048646a54875521afe2b60a3136a3280e124`,
  ],
  [
    "a login got 503",
    "registry",
    "Error response from daemon: login attempt to https://ghcr.io/v2/ failed with status: 503 Service Unavailable",
  ],
  [
    "a layer of the build cache is gone",
    "cache",
    `failed to compute cache key: failed to copy: httpReadSeeker: failed open: could not fetch content descriptor ${layer} (application/vnd.oci.image.layer.v1.tar+gzip) from remote: not found`,
  ],
  [
    "a login ran into its time limit",
    "registry",
    'Error response from daemon: Get "https://ghcr.io/v2/": context deadline exceeded (Client.Timeout exceeded while awaiting headers)',
  ],
  ["a login is refused", "none", "Error response from daemon: login attempt to https://ghcr.io/v2/ failed with status: 401 Unauthorized"],
  ["a broken Dockerfile", "none", "dockerfile parse error on line 2: unknown instruction: RUNN (did you mean RUN?)"],
  [
    "a red test inside a build, whatever it prints",
    "none",
    'process "/bin/sh -c echo \\"test failed: ghcr.io answered status: 503 Service Unavailable\\"; exit 1" did not complete successfully: exit code: 1',
  ],
  [
    "a file that the Dockerfile copies is missing",
    "none",
    'failed to compute cache key: failed to calculate checksum of ref 89anhzd72hkmxt2b886bkqb3d::yihd31mze2llw14xi29s5uyzx: "/nowhere": not found',
  ],
  ["a pull got 503", "registry", "Error response from daemon: received unexpected HTTP status: 503 Service Unavailable"],
  ["a push got 503 from BuildKit", "registry", "failed to push ghcr.io/k2b-dev/cloud-core: unavailable: unavailable"],
];

for (const [name, kind, answer] of answers)
  test(`${name}: ${kind}`, () => {
    expect(bash(["--kind"], answer).stdout.trim()).toBe(kind);
  });

/** A command that fails with `answer` until it has run `failures` times. */
const flaky = (answer: string, failures: number) => {
  const dir = mkdtempSync(join(tmpdir(), "registry-retry-"));
  const runs = join(dir, "runs");
  const result = bash([
    "bash",
    "-c",
    `echo x >> "$0"; if (( $(wc -l < "$0") <= $1 )); then echo "$2" >&2; exit 7; fi; echo done`,
    runs,
    String(failures),
    answer,
  ]);
  const count = Bun.spawnSync(["cat", runs]).stdout.toString().trim().split("\n").length;
  rmSync(dir, { recursive: true, force: true });
  return { ...result, count };
};

const unavailable = answers[1]![2];

test("a command runs once more after an error of the registry, and the first answer stays", () => {
  const run = flaky(unavailable, 1);
  expect([run.status, run.count, run.stdout.includes("done")]).toEqual([0, 2, true]);
  expect(run.stderr).toContain(unavailable);
  expect(run.stdout).toContain("Attempt 2 of 2");
});

test("there is never a third attempt", () => {
  const run = flaky(unavailable, 5);
  expect([run.status, run.count]).toEqual([7, 2]);
});

test("any other error ends the command at the first attempt with its own status", () => {
  const run = flaky("Error response from daemon: denied: permission_denied", 1);
  expect([run.status, run.count]).toEqual([7, 1]);
});

/** `--build` with a stand-in for `docker` that holds the record of a failed build. */
const build = (message: string) => {
  const dir = mkdtempSync(join(tmpdir(), "registry-retry-"));
  const output = join(dir, "output");
  writeFileSync(join(dir, "record.json"), JSON.stringify({ Status: "failed", Error: { Message: message } }));
  writeFileSync(join(dir, "docker"), `#!/bin/sh\n[ "$*" = "buildx history inspect --format json" ] && cat "${dir}/record.json"\n`, {
    mode: 0o755,
  });
  writeFileSync(output, "");
  const run = Bun.spawnSync(["bash", script, "--build"], {
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, GITHUB_OUTPUT: output, REGISTRY_RETRY_PAUSE: "0" },
  });
  const written = readFileSync(output, "utf8").trim();
  rmSync(dir, { recursive: true, force: true });
  return [run.exitCode, written];
};

test("a failed build runs again only for the registry, without the cache only when a layer of it is gone", () => {
  expect(build(answers[0]![2])).toEqual([0, ""]);
  expect(build(answers[2]![2])).toEqual([0, "cache=skip"]);
  expect(build('process "/bin/sh -c bun test" did not complete successfully: exit code: 1')).toEqual([1, ""]);
});
