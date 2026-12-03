import { afterEach, expect, spyOn, test } from "bun:test";
import type { AiSkill } from "@k2b/cloud/ai";
import { createDomTestHarness } from "../../../ui/test/dom";

// A Skill link's dialog places the focus once its editor is read, never over a prompt that opened on top while it read:
// nested prompts share the native <dialog>, so only the dialog's own frame counts as its focus.
const bootstrap = createDomTestHarness();
const { openAssistantSkillLink } = await import("./skill-link-dialog");
const { dialogCore, prompts } = await import("@k2b/ui");
const { assistantApi } = await import("../api/client");
bootstrap.cleanup();

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
const waitFor = async (condition: () => boolean) => {
  for (let i = 0; i < 200; i++) {
    if (condition()) return;
    await Bun.sleep(10);
  }
  throw new Error(`Condition did not settle: ${condition}`);
};

const skill: AiSkill = {
  source: null,
  id: "SkL123",
  shortId: "SkL123",
  name: "release-notes",
  description: "Write release notes.",
  permission: "admin",
  enabled: true,
  manualOnly: false,
  revision: 1,
  referenceCount: 0,
  createdAt: new Date(0).toISOString(),
  updatedAt: new Date(0).toISOString(),
  instructions: "Summarize the changes.",
  extraFrontmatter: {},
  references: [],
};

test("a prompt that opens while the editor reads keeps its focus when the editor arrives", async () => {
  const dom = createDomTestHarness();
  dom.root.className = "k2b-ui";
  let release = () => {};
  const getSkill = spyOn(assistantApi, "getSkill").mockImplementation(
    () =>
      new Promise<AiSkill>((resolve) => {
        release = () => resolve(skill);
      }),
  );
  cleanups.push(async () => {
    while (dialogCore.isOpen()) dialogCore.close();
    getSkill.mockRestore();
    await dom.settlePopupTimers();
    dom.cleanup();
  });
  void openAssistantSkillLink("SkL123");
  await waitFor(() => getSkill.mock.calls.length === 1);
  // Another prompt on top, while the Skill is still read; the focus goes to it.
  void prompts.confirm("Wirklich?", { title: "Rückfrage" });
  await waitFor(() => dom.document.body.textContent?.includes("Wirklich?") === true);
  await Bun.sleep(50);
  const prompt = dom.document.activeElement;
  expect(prompt?.closest("[role=dialog], dialog")).not.toBeNull();
  release();
  await waitFor(() => [...dom.document.querySelectorAll<HTMLInputElement>("input")].some((field) => field.value === "release-notes"));
  await Bun.sleep(50);
  expect(dom.document.activeElement).toBe(prompt);
});
