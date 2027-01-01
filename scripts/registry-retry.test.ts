import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { workspaceRoot } from "./workspace";

const script = join(workspaceRoot, ".github/registry-retry.sh");
const workflow = z.object({
  jobs: z.object({ merge: z.object({ steps: z.array(z.object({ id: z.string().optional(), run: z.string().optional() })) }) }),
});

const bash = (args: string[], input = "") => {
  const run = Bun.spawnSync(["bash", script, ...args], {
    stdin: Buffer.from(input),
    env: { ...process.env, REGISTRY_RETRY_PAUSE: "0" },
  });
  return { status: run.exitCode, stdout: run.stdout.toString(), stderr: run.stderr.toString() };
};

const manifest = "sha256:cad2d9cafd90137d8bde885209d36e04f3bd2fabf1ba32bd1f6796f232008988";
const layer = "sha256:e5816a81675e3ff54be30c4bd0268490cbe525cc63df6124e837d17ff00d70b2";
const manifestGone =
  "copy sha256:cad2d9cafd90137d8bde885209d36e04f3bd2fabf1ba32bd1f6796f232008988 from ghcr.io/k2b-dev/cloud-app-dashboard@sha256:c4203ce2b1b3c877332934cd25d8abe1579250c1c87c455a017acafbdb8f7ab1 to ghcr.io/k2b-dev/cloud-app-dashboard:sha-fe313838f3e6: httpReadSeeker: failed open: content at https://ghcr.io/v2/k2b-dev/cloud-app-dashboard/manifests/sha256:cad2d9cafd90137d8bde885209d36e04f3bd2fabf1ba32bd1f6796f232008988 not found: not found";
const authzd =
  'failed to push ghcr.io/k2b-dev/cloud-app-quotes: denied: permission_denied: unable to connect to authzd server: twirp error internal: failed to do request: Post "https://authzd-production.service.iad.github.net/twirp/authorizer.Authorizer/Authorize": gave up on retries after 2 attempt(s), status code: -1: Post "https://authzd-production.service.iad.github.net/twirp/authorizer.Authorizer/Authorize": attempt timeout: context deadline exceeded';
const layerHost = `failed to copy: httpReadSeeker: failed open: unexpected status from GET request to https://pkg-containers.githubusercontent.com/ghcrblobs03/blobs/${layer}: 503 Service Unavailable`;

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
  // Each of the next three lines was seen, the first two in older runs of Main (47324511368 and 47110414953),
  // the third with a registry that sends the download of a layer to a second address. Behind each stands one
  // that looks alike and must not run again.
  ["a manifest that was resolved by its digest is gone", "registry", manifestGone],
  ["a tag is not found", "none", manifestGone.replace(/manifests\/sha256:[0-9a-f]+/, "manifests/v1.0.0")],
  ["an unknown name is not found", "none", `ghcr.io/k2b-dev/cloud-app-nothing@${manifest}: not found`],
  ["GHCR cannot ask its permission service in time", "registry", authzd],
  ["the permission service refuses", "none", authzd.replaceAll("context deadline exceeded", "permission denied")],
  ["a refusal beside that line", "none", `${authzd}\nfailed to push ghcr.io/k2b-dev/cloud-core: denied: permission_denied: write_package`],
  ["a 403 beside that line", "none", `${authzd}\nunexpected status from HEAD request to https://ghcr.io/v2/x: 403 Forbidden`],
  ["the host of the layers got 503", "registry", layerHost],
  ["the host of the layers refuses", "none", layerHost.replace("503 Service Unavailable", "403 Forbidden")],
  ["the host of the layers has no such file", "none", layerHost.replace("503 Service Unavailable", "404 Not Found")],
  ["another host got 503", "none", layerHost.replace("pkg-containers.githubusercontent.com", "objects.githubusercontent.com")],
  [
    "the host of the layers ran into a time limit",
    "registry",
    'Get "https://pkg-containers.githubusercontent.com/ghcrblobs03/blobs": net/http: TLS handshake timeout',
  ],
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
    `echo x >> "$0"; if (( $(wc -l < "$0") <= $1 )); then echo partial; echo "$2" >&2; exit 7; fi; echo done`,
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
  // A caller reads stdout: nothing of the first attempt and no message of the script may be in it.
  expect([run.status, run.count, run.stdout]).toEqual([0, 2, "done\n"]);
  expect(run.stderr).toContain(unavailable);
  expect(run.stderr).toContain("Attempt 2 of 2");
});

test("there is never a third attempt", () => {
  const run = flaky(unavailable, 5);
  expect([run.status, run.count]).toEqual([7, 2]);
});

test("the step of the job merge reads its index also when the registry failed first", () => {
  const steps = workflow.parse(Bun.YAML.parse(readFileSync(join(workspaceRoot, ".github/workflows/build-images.yml"), "utf8")));
  const merge = steps.jobs.merge.steps.find((step) => step.id === "merge")!.run!;
  const dir = mkdtempSync(join(tmpdir(), "registry-retry-"));
  const digest = `sha256:${"a".repeat(64)}`;
  // The dry run, which the step captures, fails once. Then come the index and the upload.
  writeFileSync(
    join(dir, "docker"),
    `#!/bin/bash
echo "$*" >> "${dir}/calls"
if [[ $(wc -l < "${dir}/calls") == 1 ]]; then echo 'ERROR: unexpected status from HEAD request to https://ghcr.io/v2/x: 503 Service Unavailable' >&2; exit 1; fi
if [[ "$*" == *--dry-run* ]]; then echo '{"manifests":[{"platform":{"os":"linux","architecture":"amd64"}}]}'; exit 0; fi
while [[ "$1" != --metadata-file ]]; do shift; done
echo '{"containerimage.descriptor":{"digest":"${digest}"}}' > "$2"
`,
    { mode: 0o755 },
  );
  mkdirSync(join(dir, "digests"));
  writeFileSync(join(dir, "digests/amd64"), digest);
  const output = join(dir, "output");
  const run = Bun.spawnSync(["bash", "-c", merge.replaceAll("${{ matrix.image.image }}", "cloud-core")], {
    env: {
      ...process.env,
      PATH: `${dir}:${process.env.PATH}`,
      RUNNER_TEMP: dir,
      GITHUB_WORKSPACE: workspaceRoot,
      GITHUB_OUTPUT: output,
      IMAGE: "ghcr.io/k2b-dev/cloud-core",
      RELEASE: "sha-000000000000",
      EXTRA_TAGS: "[]",
      REGISTRY_RETRY_PAUSE: "0",
    },
  });
  const result = [run.exitCode, readFileSync(output, "utf8").split("\n")[0], run.stderr.toString().includes("Attempt 2 of 2")];
  rmSync(dir, { recursive: true, force: true });
  expect(result).toEqual([0, `digest=${digest}`, true]);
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
