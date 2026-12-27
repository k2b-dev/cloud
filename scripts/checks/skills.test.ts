import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rule } from "./skills";

const run = async (skills: Record<string, string>) => {
  const root = await mkdtemp(join(tmpdir(), "cloud-skills-"));
  try {
    for (const [name, source] of Object.entries(skills)) {
      await mkdir(join(root, "skills", name), { recursive: true });
      await writeFile(join(root, "skills", name, "SKILL.md"), source);
    }
    const findings = await rule.run({ workspaceRoot: root, fix: false, flags: new Set() });
    const found = (name: string) =>
      findings.filter(({ file }) => file?.startsWith(join(root, "skills", name))).map(({ message }) => message);
    return Object.fromEntries(Object.keys(skills).map((name) => [name, found(name)]));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};
const source = (name: string, more = "", body = "Text.") =>
  `---\nname: ${name}\ndescription: >\n  ${"What this skill is for. ".repeat(5)}\n${more}---\n\n${body}\n`;
const internal = "metadata:\n  internal: true\n";

test("verify-cloud is the internal skill, and it must say so itself", async () => {
  expect(await run({ "verify-cloud": source("verify-cloud", internal) })).toEqual({ "verify-cloud": [] });
  expect(await run({ "verify-cloud": source("verify-cloud", "", "metadata:\n  internal: true") })).toEqual({
    "verify-cloud": ["Internal skill needs `metadata: internal: true`, or it is offered to everyone who installs the skills."],
  });
});

test("an internal skill stays short and names only files that exist", async () => {
  const body = `${"line\n".repeat(200)}skills/verify-cloud/steps/gone.ts`;
  const { "verify-cloud": found } = await run({ "verify-cloud": source("verify-cloud", internal, body) });
  expect(found).toEqual([
    expect.stringMatching(/^Internal skill is \d+ lines \(max 180\)\.$/),
    "Cites 'skills/verify-cloud/steps/gone.ts', which does not exist.",
  ]);
});

test("no other skill can be internal, and no unknown skill gets in", async () => {
  const found = await run({
    stdlib: source("stdlib", internal),
    "cloud-ui": source("cloud-ui", internal),
    other: source("other", internal),
  });
  expect(found.stdlib).toContain("Frontmatter must contain only 'name' and 'description'.");
  expect(found["cloud-ui"]).toContain("Published skill needs valid cloud-ui frontmatter and a useful description.");
  expect(found.other).toEqual(["Unexpected skill folder found (skill set is strict)."]);
});
