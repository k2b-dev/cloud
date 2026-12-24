import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { rule } from "./ci-install";

const findings = async (steps: string, file = "ci.yml", dockerfiles: Record<string, string> = {}) => {
  const root = await mkdtemp(join(tmpdir(), "cloud-check-ci-install-"));
  try {
    const directory = join(root, ".github", "workflows");
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, file), `jobs:\n  test:\n    runs-on: ubuntu-24.04\n    steps:\n${steps}\n`);
    for (const [path, content] of Object.entries(dockerfiles)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), content);
    }
    const found = await rule.run({ workspaceRoot: root, fix: false, flags: new Set() });
    return found.map((finding) => `${relative(root, finding.file ?? "")}:${finding.line} ${finding.message}`);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};

test("flags a bare bun ci with its workflow and line", async () => {
  expect(await findings("      - run: bun ci")).toEqual([
    ".github/workflows/ci.yml:5 bun ci bypasses the bounded install and cache; use ./.github/actions/install",
  ]);
});

test("flags bun install inside a multi-line run", async () => {
  expect(await findings("      - run: |\n          echo installing\n          bun install --frozen-lockfile")).toEqual([
    ".github/workflows/ci.yml:7 bun install bypasses the bounded install and cache; use ./.github/actions/install",
  ]);
});

test("accepts the install action", async () => {
  expect(await findings("      - uses: ./.github/actions/install")).toEqual([]);
});

test("does not flag bun run or bunx", async () => {
  expect(await findings("      - run: |\n          bun run test\n          bunx biome ci .")).toEqual([]);
});

test("leaves release.yml alone, which installs from an older release commit", async () => {
  expect(await findings("      - run: bun ci", "release.yml")).toEqual([]);
});

test("flags direct installs in production, development and nested checker Dockerfiles", async () => {
  const found = await findings("      - uses: ./.github/actions/install", "ci.yml", {
    Dockerfile: "FROM oven/bun\nRUN bun install --frozen-lockfile\n",
    "Dockerfile.dev": "FROM oven/bun\nRUN bun ci\n",
    "apps/cloud/services/runner/checker.Dockerfile": "FROM oven/bun\nRUN echo setup && \\\n  bun install --ignore-scripts\n",
  });
  expect(found).toHaveLength(3);
  expect(found).toContainEqual(expect.stringContaining("Dockerfile:2 bun install bypasses the image install bound"));
  expect(found).toContainEqual(expect.stringContaining("Dockerfile.dev:2 bun ci bypasses the image install bound"));
  expect(found).toContainEqual(
    expect.stringContaining("apps/cloud/services/runner/checker.Dockerfile:2 bun install bypasses the image install bound"),
  );
});

test("flags exec-form and continued install commands", async () => {
  const found = await findings("      - uses: ./.github/actions/install", "ci.yml", {
    Dockerfile: 'FROM oven/bun\nRUN ["bun", "install", "--frozen-lockfile"]\nRUN bun \\\n install --ignore-scripts\n',
  });
  expect(found).toHaveLength(2);
});

test("accepts the shared image installer without flagging comments or build commands", async () => {
  expect(
    await findings("      - uses: ./.github/actions/install", "ci.yml", {
      "apps/cloud/docs/Dockerfile":
        "FROM oven/bun\nARG INSTALL_LIMIT_SECONDS\n# Old command: bun install\nCOPY scripts/ci-install.ts scripts/\nRUN bun scripts/ci-install.ts --image --ignore-scripts --filter @k2b/cloud-docs\nRUN bun run build\n",
    }),
  ).toEqual([]);
});

test.each([
  "RUN --mount=type=cache,target=/root/.bun bun install\n",
  "RUN --network=default bun ci\n",
  "RUN --mount=type=cache,target=/root/.bun <<EOF\nbun i\nEOF\n",
  "  RUN bun install --ignore-scripts\n",
  "RUN bun i --ignore-scripts\n",
  'RUN ["/usr/local/bin/bun", "install"]\n',
  'RUN ["sh", "-c", "bun install"]\n',
  "RUN <<EOF\nbun install --ignore-scripts\nEOF\n",
  "RUN <<'EOF'\n# bun i is a comment\necho 'bun install'\nbun ci\nEOF\n",
  "RUN sh <<EOF\nbun i\nEOF\n",
  "RUN echo setup && \\\n# comment inside the continuation\n  bun install\n",
  'RUN echo "<<EOF bun i"\nRUN bun install\n',
  "RUN echo ok # <<EOF bun i\nRUN bun install\n",
])("flags a literal install in this Docker RUN: %s", async (command) => {
  const found = await findings("      - uses: ./.github/actions/install", "ci.yml", { Dockerfile: `FROM oven/bun\n${command}` });
  expect(found).toHaveLength(1);
  expect(found[0]).toContain("bypasses the image install bound");
});

test.each([
  "RUN echo bun install\n",
  'RUN echo "bun i; bun install"\n',
  "RUN echo ready # bun install\n",
  "RUN echo ready && \\\n# bun install is not a command\n  echo done\n",
  "RUN cat <<EOF\nbun install\nEOF\n",
  'RUN ["echo", "bun", "install"]\n',
  "RUN $BUN install && npm install\n",
])("ignores comments, data and out-of-scope commands: %s", async (command) => {
  expect(await findings("      - uses: ./.github/actions/install", "ci.yml", { Dockerfile: `FROM oven/bun\n${command}` })).toEqual([]);
});

test("an image helper cannot silently lose its opt-in ARG declaration", async () => {
  const command = "RUN bun scripts/ci-install.ts --image --ignore-scripts\n";
  const missing = await findings("      - uses: ./.github/actions/install", "ci.yml", { Dockerfile: `FROM oven/bun\n${command}` });
  expect(missing).toEqual(["Dockerfile:2 image installer requires ARG INSTALL_LIMIT_SECONDS (empty by default for local builds)"]);
  expect(
    await findings("      - uses: ./.github/actions/install", "ci.yml", {
      Dockerfile: `FROM oven/bun\nARG INSTALL_LIMIT_SECONDS\n${command}`,
    }),
  ).toEqual([]);
});
