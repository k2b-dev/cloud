import { expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("links every skill into both homes, but none that is marked internal", () => {
  const root = mkdtempSync(join(tmpdir(), "cloud-install-skills-"));
  try {
    const skill = (dir: string, frontmatter: string, body = "") => {
      mkdirSync(join(root, "repo", dir), { recursive: true });
      writeFileSync(join(root, "repo", dir, "SKILL.md"), `---\nname: x\ndescription: x\n${frontmatter}---\n\n${body}\n`);
    };
    skill("skills/writes-about-it", "", "metadata:\n  internal: true");
    skill("skills/for-this-repository", "metadata:\n  internal: true\n");
    skill("packages/ui/skills/shipped", "");
    mkdirSync(join(root, "repo/scripts"));
    cpSync(join(import.meta.dir, "install-skills.sh"), join(root, "repo/scripts/install-skills.sh"));
    const homes = { AGENTS_HOME: join(root, "agents"), CLAUDE_HOME: join(root, "claude") };
    const run = Bun.spawnSync(["bash", join(root, "repo/scripts/install-skills.sh")], { env: { ...process.env, ...homes } });
    expect(run.stderr.toString()).toBe("");
    expect(run.exitCode).toBe(0);
    for (const home of Object.values(homes)) {
      expect(readdirSync(join(home, "skills")).sort()).toEqual(["shipped", "writes-about-it"]);
      expect(readlinkSync(join(home, "skills/shipped"))).toEndWith("/repo/packages/ui/skills/shipped");
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
