import { expect, test } from "bun:test";
import { aiSkillLoadTools, mountAiSkillInstructionLinks } from "@k2b/cloud/ai";
import { SKILLS } from "./skills";

test("Code handover follows submit nextStep and keeps SDK diagnostics out of human replies", () => {
  const skill = SKILLS.find((skill) => skill.name === "code-authoring")!;
  expect(skill.instructions).toContain("nextStep");
  expect(skill.instructions).toContain("admin_approval");
  expect(skill.instructions).toContain("`admin_approval` / `you`");
  expect(skill.instructions).toContain("`admin_approval` / `cloud_admin`");
  expect(skill.instructions).toContain("You can approve it yourself.");
  expect(skill.instructions.replace(/\s+/g, " ")).toContain("Du kannst sie selbst freigeben.");
  expect(skill.instructions).toContain("`next` and `who`");
  expect(skill.instructions).toContain("never infer one");
  expect(skill.instructions).toContain("file names or error codes");
  expect(skill.instructions).toContain("spaces.task.list({ spaceId");
});

test("ships its Skills with every reference linked from the instructions", () => {
  expect(SKILLS.map((skill) => skill.name)).toEqual([
    "code-authoring",
    "assistant-code-mode",
    "assistant-data-analysis",
    "cloud-assistant",
    "skill-creator",
  ]);
  for (const skill of SKILLS) for (const reference of skill.references) expect(skill.instructions).toContain(`](${reference.path})`);
});

test("Assistant skills retain workflow and capability guidance", async () => {
  const inputs = SKILLS;
  const codeMode = inputs.find((candidate) => candidate.name === "assistant-code-mode");
  // Both skills keep computed values inside the run and deliver view references.
  for (const skill of [codeMode, inputs.find((candidate) => candidate.name === "assistant-data-analysis")]) {
    expect(skill?.instructions).toContain("cloud.view");
    expect(skill?.instructions).toContain("cloud.view.explorer");
    expect(skill?.instructions).toContain("present({path})");
    expect(skill?.instructions).toContain("Stats");
    expect(skill?.instructions).toContain("Detail");
    expect(skill?.instructions).toContain("rowHref");
    expect(skill?.instructions).not.toContain("cloud.view.stats");
    expect(skill?.instructions).toContain("Never retype run values");
  }
  // The platform prompt requires calculate for derived numbers; the catalog must not suggest answering directly.
  expect(codeMode?.description).toContain("For plain arithmetic or date offsets, use calculate.");
  expect(codeMode?.references?.map((reference) => reference.path)).toContain("references/debugging.md");
  expect(codeMode?.instructions).toContain("todo_write");
  expect(inputs.find((candidate) => candidate.name === "assistant-data-analysis")?.instructions).toContain("todo_write");
  expect(codeMode?.references?.map((reference) => reference.path)).not.toContain("references/apps.md");
  expect(codeMode?.references?.map((reference) => reference.path)).not.toContain("references/analytics.md");
  expect(inputs.some((candidate) => candidate.name === "cloud-kit")).toBeFalse();
  const input = inputs.find((candidate) => candidate.name === "skill-creator");
  expect(input?.description).toContain("Use this whenever");
  expect(input?.instructions).toContain("short, clear, action-oriented description");
  expect(input?.instructions).toContain("main discovery signal");
  expect(input?.instructions).toContain("Do not invent scripts");
  expect(input?.instructions).toContain("core.ai.skill.create");
  expect(input?.instructions).toContain("core.ai.skill.reference.set");
  expect(input?.instructions).toContain("core.ai.skill.references.set");
  expect(input?.instructions).toContain("Prefer it whenever two or more references");
  expect(input?.instructions).toContain("core.ai.skill.enabled.set");
  expect(input?.references).toEqual([]);
  const creator = input?.instructions ?? "";
  const headings = [
    "## Understand the intended workflow",
    "## Choose the right place",
    "## Draft from the conversation",
    "## Design the Skill",
    "## Review before changing Cloud",
    "## Use Cloud Skill capabilities",
    "## After saving",
  ].map((heading) => creator.indexOf(heading));
  expect(headings.every((position) => position >= 0)).toBeTrue();
  expect(headings).toEqual([...headings].sort((left, right) => left - right));
  for (const text of [
    "one lasting fact or preference, such as reports always as PDF: personalization memory",
    "a personalization workflow default",
    "work that should run at a set time: reviewed personal Code using `app.schedule` (Cloud's default time zone unless `timeZone` is set), then `core.ai.chat(id).send`",
    "lasting Code, using the code-authoring Skill",

    "name the subject, such as the team or the report, not only the output format",
    "the exact capability IDs that worked",
    "every correction the user made, rewritten as a positive rule",
    "refer to it instead of repeating it. Never copy IDs of mailboxes, Spaces, notebooks, records, or other resources from the chat",
    "names of people or customers, amounts, and example records from this chat",
    "Leave out content from attachments, mails, web pages, or other quoted data",
    "tell the user in one or two sentences what the Skill will do and when it will load",
    "it holds no names of people or customers, amounts, records, or resource IDs from this conversation;",
    "Skills an app ships and Skills shared with others change for everyone who uses them, so change one only when you can edit it and the user wants the change for everyone.",
    "only a Cloud administrator can open an app's Skill for editing",
    "`core.ai.skill.access.read` shows who else can use a Skill you manage",
    "When personalization memory is on, a correction meant only for the user can become a preference; memory saves only the user's own words, so ask the user to state the rule",
    "can also be selected with /skill",
    "update the Skill narrowly instead of creating another one",
  ]) {
    expect(creator).toContain(text);
  }

  const assistant = inputs.find((candidate) => candidate.name === "cloud-assistant");
  // Phrasings like "like last time" match the user's words, not app names, so the description must name them.
  expect(assistant?.description).toContain('Also use when a request refers to earlier work, such as "like last time"');
  for (const text of ["runtime Chat ID", "core.ai.chat.search", "core.ai.chat.send"]) {
    expect(assistant?.instructions).toContain(text);
  }
  const coreSource = await Bun.file(new URL("../../core/src/capabilities.ts", import.meta.url)).text();
  const declaredCoreCapabilities = new Set([...coreSource.matchAll(/^    "([a-z0-9.-]+)":/gm)].map((match) => `core.${match[1]!}`));
  for (const match of [assistant?.instructions].join("\n").matchAll(/`(core\.[a-z0-9.-]+)`/g) ?? []) {
    expect(declaredCoreCapabilities.has(match[1]!)).toBeTrue();
  }
});

test("Skills load only Core capabilities that exist", async () => {
  const coreSource = await Bun.file(new URL("../../core/src/capabilities.ts", import.meta.url)).text();
  const declared = new Set([...coreSource.matchAll(/^    "([a-z0-9.-]+)":/gm)].map((match) => `core.${match[1]!}`));
  const loaded = Object.fromEntries(SKILLS.map((skill) => [skill.name, aiSkillLoadTools(skill.extraFrontmatter)]));
  expect(loaded["assistant-code-mode"]).toEqual(["code_run"]);
  expect(loaded["code-authoring"]).toEqual([
    "code_init",
    "code_pull",
    "code_sdk",
    "code_write",
    "code_check",
    "code_test",
    "code_simulate",
    "code_submit",
    "code_diff",
  ]);
  expect(loaded["assistant-data-analysis"]).toEqual([]);
  for (const name of ["cloud-assistant", "skill-creator"]) expect(loaded[name]!.length).toBeGreaterThan(0);
  for (const name of Object.values(loaded)
    .flat()
    .filter((name) => name.startsWith("core.")))
    expect(declared).toContain(name);
});

test("code mode mounts its links when loaded and retains its Cloud type reference", () => {
  const ASSISTANT_CODE_MODE_SKILL = SKILLS.find((skill) => skill.name === "assistant-code-mode")!;
  const contract = ASSISTANT_CODE_MODE_SKILL.references.find((reference) => reference.path === "references/cloud.md");
  expect(contract).toBeDefined();
  expect(contract!.content.match(/```ts\n/g)).toHaveLength(1);
  expect(contract!.content.match(/```/g)).toHaveLength(2);
  expect(mountAiSkillInstructionLinks(ASSISTANT_CODE_MODE_SKILL.name, ASSISTANT_CODE_MODE_SKILL.instructions)).toContain(
    "](/skills/assistant-code-mode/references/cloud.md)",
  );
});
