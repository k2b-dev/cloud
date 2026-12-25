import { expect, test } from "bun:test";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { workspaceRoot } from "./workspace";

// Every place where an installation or a checkout keeps values nobody else may read.
const secrets = [
  ".env",
  ".env.local",
  "secrets/core.key",
  ".local/dev-app-keys/core.key",
  "apps/cloud/.env",
  "apps/cloud/.env.local",
  "apps/cloud/secrets/core.key",
  "apps/cloud/.local/nats/admin.seed",
  "apps/cloud/deploy/.env",
  "apps/cloud/deploy/.env.prod",
  "apps/cloud/deploy/secrets/core.key",
  "apps/cloud/deploy/.local/nats/admin.seed",
  "apps/cloud/docs/.env",
  "apps/cloud/services/mail/.env",
  "apps/cloud/services/mail/secrets/core.key",
  "packages/cloud/.env.production",
];
// Paths of the images that look like the ones above or like build output.
const sources = ["package.json", "apps/cloud/services/core/src/secrets.ts", "apps/cloud/docs/docs/en/build/index.md"];

const inCheckout = async (run: (root: string) => Promise<void>) => {
  const root = await mkdtemp(join(tmpdir(), "cloud-docker-context-"));
  try {
    for (const path of [...secrets, ...sources, "apps/cloud/deploy/compose.prod.yml"]) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), "planted");
    }
    for (const name of [".dockerignore", ".gitignore"]) await copyFile(join(workspaceRoot, name), join(root, name));
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};

const command = (cwd: string, args: string[], stdin?: string) => {
  const { exitCode, stdout, stderr } = Bun.spawnSync(args, { cwd, stdin: Buffer.from(stdin ?? ""), timeout: 60_000 });
  if (exitCode !== 0) throw new Error(`${args.join(" ")} failed: ${stderr}`);
  return stdout.toString();
};

test("git ignores the secrets of an installation in every folder", async () => {
  await inCheckout(async (root) => {
    command(root, ["git", "init", "--quiet"]);
    const files = command(root, ["git", "ls-files", "--others", "--exclude-standard"]).trim().split("\n");
    expect(files.sort()).toEqual([".dockerignore", ".gitignore", ...sources, "apps/cloud/deploy/compose.prod.yml"].sort());
  });
});

// A real build decides what reaches an image. CI always has Docker.
const docker = Boolean(process.env.CI) || Bun.spawnSync(["docker", "info"], { stdout: "ignore", stderr: "ignore" }).exitCode === 0;
test.skipIf(!docker)(
  "the build context of the images holds no secrets of an installation",
  async () => {
    await inCheckout(async (root) => {
      const out = join(root, "..", `${root.split("/").at(-1)}-image`);
      try {
        command(root, ["docker", "build", "--quiet", "--output", `type=local,dest=${out}`, "--file", "-", "."], "FROM scratch\nCOPY . /\n");
        const files = await Array.fromAsync(new Bun.Glob("**/*").scan({ cwd: out, dot: true, onlyFiles: true }));
        expect(files.sort()).toEqual([".dockerignore", ...sources].sort());
      } finally {
        await rm(out, { recursive: true, force: true });
      }
    });
  },
  70_000,
);
