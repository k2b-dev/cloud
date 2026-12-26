import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { rule } from "./old-paths";

test("reports files and texts that use the folders from before the move", async () => {
  const root = await mkdtemp(join(tmpdir(), "cloud-old-paths-rule-"));
  // Joined here, because the rule reads this file too.
  const old = (...parts: string[]) => parts.join("/");
  try {
    const files = {
      "package.json": JSON.stringify({ workspaces: { packages: ["apps/cloud/services/*", "packages/ui"] } }),
      "apps/cloud/services/mail/package.json": "{}",
      "packages/ui/package.json": "{}",
      "README.md": `\n[Mail](${old("packages", "mail")}/README.md)`,
      "notes.md": `${["docs", "site"].join("-")}/docs/en\n${old("pwas", "notes")}\n${old("packages", "cloud-cli")}`,
      "valid.md": `packages/ui apps/cloud/pwas/pwa-auth apps/cloud/services/mail ${old("packages", "mail-parser")} @k2b/cloud-${["docs", "site"].join("-")}`,
      "packages/ui/CHANGELOG.md": old("packages", "mail"),
      [old("packages", "mail", "src/new.ts")]: "export {};",
      "compose.yml": "services: {}",
      "deploy.md": `docker compose ${"-f"} compose.dev.yml ps\nseccomp=./${old("apps/cloud/services", "runner", "seccomp.json")}\ndocker compose -f compose.prod.yml pull\ndocker compose -f apps/cloud/compose.dev.yml ps`,
      "tests/screen.test.ts": `resolve(import.meta.dir, "${old("..", "styles.css")}")\nresolve(import.meta.dir, "${old("..", "packages/ui/styles.css")}")`,
      "packages/ui/styles.css": "",
      "packages/ui/src/look.test.ts": `"${old("..", "styles.css")}"`,
    };
    for (const [path, source] of Object.entries(files)) {
      const file = join(root, path);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, source);
    }
    for (const args of [
      ["init", "--quiet"],
      ["add", "-A"],
    ])
      expect(Bun.spawnSync(["git", ...args], { cwd: root }).exitCode).toBe(0);
    const findings = await rule.run({ workspaceRoot: root, fix: false, flags: new Set() });
    expect(findings.map(({ file, line, message }) => `${relative(root, file!)}:${line ?? ""} ${message}`).sort()).toEqual([
      `README.md:2 ${old("packages", "mail")} is now apps/cloud/services/mail`,
      "compose.yml: compose.yml belongs in apps/cloud, apps/cloud/deploy or scripts/fixtures",
      `deploy.md:1 compose ${"-f"} compose.dev.yml is now in apps/cloud or scripts/fixtures`,
      `deploy.md:2 ${old("apps/cloud/services", "runner", "seccomp.")} is now in apps/cloud/deploy`,
      `notes.md:1 ${["docs", "site"].join("-")} is now apps/cloud/docs`,
      `notes.md:2 pwas${"/"} is now apps/cloud/pwas or apps/notes`,
      `notes.md:3 ${old("packages", "cloud-cli")} is now apps/cloud/cli`,
      `${old("packages", "mail", "src/new.ts")}: ${old("packages", "mail")} is now apps/cloud/services/mail`,
      `tests/screen.test.ts:1 "${old("..", "styles.css")}" leads to no file; Cloud's shared stylesheet is packages/cloud/src/styles/global.css`,
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
