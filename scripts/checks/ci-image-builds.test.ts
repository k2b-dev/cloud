import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { workspaceRoot } from "../workspace";
import { rule } from "./ci-image-builds";

const build = (file?: string, limit = "120") =>
  `      - uses: docker/build-push-action@0000000000000000000000000000000000000000\n        with:\n          context: .\n${file ? `          file: ${file}\n` : ""}          build-args: INSTALL_LIMIT_SECONDS=${limit}\n`;

const messages = async (steps: string, cacheTo?: string, releaseLimit = "120") => {
  const root = await mkdtemp(join(tmpdir(), "cloud-check-ci-image-builds-"));
  try {
    const directory = join(root, ".github", "workflows");
    await mkdir(directory, { recursive: true });
    await mkdir(join(root, "apps/cloud"), { recursive: true });
    await writeFile(join(root, "apps/cloud/Dockerfile"), "");
    await writeFile(join(directory, "ci.yml"), `jobs:\n  images:\n    runs-on: ubuntu-24.04\n    steps:\n${steps}`);
    if (cacheTo !== undefined) {
      await writeFile(
        join(directory, "build-images.yaml"),
        Bun.YAML.stringify({
          jobs: {
            images: {
              steps: [
                {
                  uses: "docker/build-push-action@0000000000000000000000000000000000000000",
                  with: { "cache-to": cacheTo, "build-args": `INSTALL_LIMIT_SECONDS=${releaseLimit}` },
                },
              ],
            },
          },
        }),
      );
    }
    return (await rule.run({ workspaceRoot: root, fix: false, flags: new Set() })).map((finding) => finding.message);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};

const all = [
  "apps/cloud/Dockerfile",
  "apps/cloud/docs/Dockerfile",
  "apps/cloud/pwas/pwa-auth/Dockerfile",
  "apps/notes/Dockerfile",
  "apps/cloud/services/runner/Dockerfile",
  "apps/speedtest/Dockerfile",
];

test("accepts a gate that builds every release Dockerfile", async () => {
  expect(await messages(all.map((file) => build(file)).join(""))).toEqual([]);
});

test("a step without file builds no Cloud image: the top folder has no Dockerfile", async () => {
  expect(await messages([build(), ...all.slice(1).map((file) => build(file))].join(""))).toEqual([
    "apps/cloud/Dockerfile builds a release image but no ci.yml job builds it; add a docker/build-push-action step",
  ]);
});

test("flags the website Dockerfile when no job builds it", async () => {
  expect(
    await messages(
      all
        .filter((file) => file !== "apps/cloud/docs/Dockerfile")
        .map((file) => build(file))
        .join(""),
    ),
  ).toEqual(["apps/cloud/docs/Dockerfile builds a release image but no ci.yml job builds it; add a docker/build-push-action step"]);
});

test("current workflows tolerate cache export failures", async () => {
  expect(await rule.run({ workspaceRoot, fix: false, flags: new Set() })).toEqual([]);
});

test.each([
  "type=gha,mode=max,scope=ci-website",
  "${{ inputs.push && format('type=registry,mode=max,ref=ghcr.io/{0}/cache', needs.list.outputs.owner) || '' }}",
  "type=gha,ignore-error=false",
  "type=gha,ignore-error=trueish",
  "type=gha,ignore-error=true\ntype=registry,ref=example/cache",
])("rejects a cache export without ignore-error=true: %s", async (cacheTo) => {
  expect(await messages(all.map((file) => build(file)).join(""), cacheTo)).toEqual([
    "images: every cache-to export must set ignore-error=true so a cache failure cannot fail the image build",
  ]);
});

test.each([
  "type=gha,mode=max,scope=ci-website,ignore-error=true",
  "${{ inputs.push && format('type=registry,mode=max,ignore-error=true,ref=ghcr.io/{0}/cache', needs.list.outputs.owner) || '' }}",
  "type=gha,ignore-error=true\ntype=registry,ignore-error=true,ref=example/cache\n",
  "",
])("accepts optional cache exports: %s", async (cacheTo) => {
  expect(await messages(all.map((file) => build(file)).join(""), cacheTo)).toEqual([]);
});

test.each(["", "300", "1200", "${{ env.INSTALL_LIMIT_SECONDS }}"])("requires the explicit CI install limit: %s", async (limit) => {
  expect(await messages([build(all[0], limit), ...all.slice(1).map((file) => build(file))].join(""))).toEqual([
    "images: image builds must explicitly pass INSTALL_LIMIT_SECONDS=120; local image builds remain unbounded",
  ]);
});

test("release image builds also require the opt-in", async () => {
  expect(await messages(all.map((file) => build(file)).join(""), "", "")).toEqual([
    "images: image builds must explicitly pass INSTALL_LIMIT_SECONDS=120; local image builds remain unbounded",
  ]);
});

test("a missing build-args field fails too", async () => {
  const first = build(all[0]).replace("          build-args: INSTALL_LIMIT_SECONDS=120\n", "");
  expect(await messages([first, ...all.slice(1).map((file) => build(file))].join(""))).toEqual([
    "images: image builds must explicitly pass INSTALL_LIMIT_SECONDS=120; local image builds remain unbounded",
  ]);
});

test("a later duplicate cannot disable the CI install bound", async () => {
  const first = build(all[0]).replace(
    "          build-args: INSTALL_LIMIT_SECONDS=120\n",
    "          build-args: |\n            INSTALL_LIMIT_SECONDS=120\n            INSTALL_LIMIT_SECONDS=\n",
  );
  expect(await messages([first, ...all.slice(1).map((file) => build(file))].join(""))).toEqual([
    "images: image builds must explicitly pass INSTALL_LIMIT_SECONDS=120; local image builds remain unbounded",
  ]);
});

const runBuild = (command: string) => `      - run: ${JSON.stringify(command)}\n`;

test.each([
  "docker build --file apps/cloud/Dockerfile .",
  "docker build --file apps/cloud/Dockerfile --build-arg INSTALL_LIMIT_SECONDS=300 .",
  "docker build --file apps/cloud/Dockerfile --build-arg INSTALL_LIMIT_SECONDS=120 --build-arg INSTALL_LIMIT_SECONDS= .",
  "for app in core mail; do\n  docker build --file apps/cloud/Dockerfile --build-arg APP_ID=$app \\\n    --tag cloud-$app:nightly .\ndone",
])("run-step image builds require the opt-in: %s", async (command) => {
  expect(await messages(all.map((file) => build(file)).join("") + runBuild(command))).toEqual([
    "images: docker build must explicitly pass --build-arg INSTALL_LIMIT_SECONDS=120; local image builds remain unbounded",
  ]);
});

test.each([
  "docker build --file apps/cloud/Dockerfile --build-arg INSTALL_LIMIT_SECONDS=120 .",
  'docker build --file="apps/cloud/Dockerfile" --build-arg="INSTALL_LIMIT_SECONDS=120" .',
  "docker buildx build -f apps/cloud/Dockerfile --build-arg 'INSTALL_LIMIT_SECONDS=120' .",
  "for app in core mail; do\n  docker build --file apps/cloud/Dockerfile --build-arg APP_ID=$app \\\n    --build-arg INSTALL_LIMIT_SECONDS=120 --tag cloud-$app:nightly .\ndone",
  "# docker build .\necho 'docker build .'",
  "docker build --build-arg INSTALL_LIMIT_SECONDS=120 --tag core apps/cloud",
  'docker build -f "$FOLDER/Dockerfile" --build-arg INSTALL_LIMIT_SECONDS=120 .',
  "docker build -f - --build-arg INSTALL_LIMIT_SECONDS=120 .",
])("accepts bounded run-step builds and ignores comments/data: %s", async (command) => {
  expect(await messages(all.map((file) => build(file)).join("") + runBuild(command))).toEqual([]);
});

test("each run-step image build needs its own bound", async () => {
  expect(
    await messages(
      all.map((file) => build(file)).join("") +
        runBuild("docker build -f apps/cloud/Dockerfile --build-arg INSTALL_LIMIT_SECONDS=120 .\ndocker build -f apps/cloud/Dockerfile ."),
    ),
  ).toHaveLength(1);
});

test.each([
  ["docker build --build-arg INSTALL_LIMIT_SECONDS=120 .", "Dockerfile"],
  ["docker build -f apps/cloud/Dockerfile.old --build-arg INSTALL_LIMIT_SECONDS=120 .", "apps/cloud/Dockerfile.old"],
])("a run-step build must reach a Dockerfile: %s", async (command, dockerfile) => {
  expect(await messages(all.map((file) => build(file)).join("") + runBuild(command))).toEqual([
    `images: docker build reads ${dockerfile}, which does not exist; name one with --file`,
  ]);
});
