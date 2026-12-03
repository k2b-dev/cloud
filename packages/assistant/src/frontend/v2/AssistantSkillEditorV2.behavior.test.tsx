import { afterEach, expect, spyOn, test } from "bun:test";
import type { AiSkill } from "@k2b/cloud/ai";
import { createRoot } from "solid-js";
import { delegateEvents, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../ui/test/dom";

// A Skill's editor on v2: an imported Skill lists the files it left out and saves its manual-only switch with its other
// frontmatter; a stored Skill shows the server's read at once; a Skill the person only reads shows text and one switch.
const bootstrap = createDomTestHarness();
const { createSkillEditor, SkillEditorView } = await import("./assistant-skill-editor.port");
const { LocaleProvider } = await import("@k2b/ui");
const { Canvas, Pane, UnsavedBar } = await import("@k2b/ui/v2");
const { assistantApi } = await import("../../api/client");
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

const stored = (extra: Partial<AiSkill> = {}): AiSkill => ({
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
  ...extra,
});

/** The editor and its bar, as the settings page places them. */
const mount = (options: Parameters<typeof createSkillEditor>[0]) => {
  const dom = createDomTestHarness();
  let dispose = () => {};
  createRoot((root) => {
    const editor = createSkillEditor(options);
    const stop = render(
      () => (
        <LocaleProvider locale="en">
          <Pane label="Skill">
            <Canvas label="Skill">
              <SkillEditorView editor={editor} />
            </Canvas>
            {editor.draft() ? <UnsavedBar draft={editor.draft()!} onSave={(value) => editor.save(value)} /> : null}
          </Pane>
        </LocaleProvider>
      ),
      dom.root,
    );
    dispose = () => {
      stop();
      root();
    };
  });
  delegateEvents(["click", "input"]);
  cleanups.push(async () => {
    dispose();
    await dom.settlePopupTimers();
    dom.cleanup();
  });
  return { ...dom, text: () => dom.document.body.textContent ?? "" };
};

test("an imported Skill lists the files it left out and saves its manual-only switch with its other frontmatter", async () => {
  const createSkill = spyOn(assistantApi, "createSkill").mockImplementation(async (input) =>
    stored({ ...input, extraFrontmatter: input.extraFrontmatter ?? {}, references: input.references ?? [], manualOnly: true }),
  );
  cleanups.push(() => createSkill.mockRestore());
  const saved: string[] = [];
  const h = mount({
    skillId: "new",
    imported: {
      name: "monthly-close",
      description: "Close the month from receipts.",
      instructions: "Reconcile every receipt.",
      extraFrontmatter: { license: "MIT" },
      references: [],
      skipped: ["LICENSE.txt", "scripts/"],
    },
    onSaved: (skill) => void saved.push(skill.name),
    onDeleted: () => {},
  });
  expect(h.text()).toContain("LICENSE.txt, scripts/");
  const manualOnly = h.root.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="Start only when selected"]')!;
  expect(manualOnly.getAttribute("aria-checked")).toBe("false");
  manualOnly.click();
  const save = () =>
    [...h.document.querySelectorAll<HTMLButtonElement>('[data-k2-part="UnsavedBar"] button')].find(
      (button) => button.textContent?.trim() === "Save",
    );
  await waitFor(() => save() !== undefined);
  save()!.click();
  await waitFor(() => createSkill.mock.calls.length === 1);
  expect(createSkill.mock.calls[0]?.[0].extraFrontmatter).toEqual({ license: "MIT", "disable-model-invocation": true });
  await waitFor(() => saved.length === 1);
});

test("a stored Skill's editor shows the server's read at once, with no read of its own", async () => {
  const getSkill = spyOn(assistantApi, "getSkill").mockResolvedValue(stored());
  cleanups.push(() => getSkill.mockRestore());
  const h = mount({ skillId: "SkL123", seed: { skill: stored(), access: [], projects: [] }, onSaved: () => {}, onDeleted: () => {} });
  expect([...h.root.querySelectorAll<HTMLInputElement>("input")].some((field) => field.value === "release-notes")).toBe(true);
  expect(h.text()).not.toContain("Loading skill");
  await Bun.sleep(50);
  expect(getSkill).not.toHaveBeenCalled();
  expect(h.text()).toContain("Manage access");
});

test("a Skill the person only reads shows its text and one switch that applies at once", async () => {
  const setSkillEnabled = spyOn(assistantApi, "setSkillEnabled").mockResolvedValue(undefined);
  cleanups.push(() => setSkillEnabled.mockRestore());
  const h = mount({
    skillId: "SkL123",
    seed: { skill: stored({ permission: "read", source: { appId: "mail", appName: "Mail" } }), access: null, projects: null },
    onSaved: () => {},
    onDeleted: () => {},
  });
  expect(h.root.querySelector("input")).toBeNull();
  expect(h.text()).toContain("Write release notes.");
  expect(h.text()).toContain("From app Mail");
  expect(h.text()).not.toContain("Manage access");
  const use = h.root.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="Use for me"]')!;
  expect(use.getAttribute("aria-checked")).toBe("true");
  use.click();
  await waitFor(() => setSkillEnabled.mock.calls.length === 1);
  expect(setSkillEnabled.mock.calls[0]).toEqual(["SkL123", false]);
  expect(h.document.querySelector('[data-k2-part="UnsavedBar"]')).toBeNull();
});
