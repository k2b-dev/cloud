import { afterEach, expect, spyOn, test } from "bun:test";
import type { AiSkill, AiSkillAccess } from "@k2b/cloud/ai";
import { createRoot } from "solid-js";
import { delegateEvents, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../../../packages/ui/test/dom";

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
  delegateEvents(["click", "input", "change"]);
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
  const manualOnly = h.root.querySelector<HTMLInputElement>('section[aria-labelledby="gs-use"] input[role="switch"]')!;
  expect(manualOnly.checked).toBe(false);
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
  expect(h.root.querySelector('[data-k2-part="Loading"]')).toBeNull();
  await Bun.sleep(50);
  expect(getSkill).not.toHaveBeenCalled();
  expect(h.text()).toContain("Manage access");
});

test("the list of who has access marks a paused entry instead of naming a level it does not give", () => {
  const entry = (id: string, displayName: string) => ({
    id,
    shortId: id,
    principal: { type: "service_account" as const, serviceAccountId: `00000000-0000-4000-8000-0000000000${id}` },
    permission: "write" as const,
    displayName,
    createdAt: new Date(0).toISOString(),
  });
  const access = [entry("01", "Month end"), { ...entry("02", "Night run"), atRest: true as const }];
  const h = mount({ skillId: "SkL123", seed: { skill: stored(), access, projects: [] }, onSaved: () => {}, onDeleted: () => {} });
  const list = h.root.querySelector('[role="list"][aria-label="Access"]')!;
  const row = (name: string) =>
    [...list.querySelectorAll('[data-k2-part="Row"]')].find((item) => item.textContent?.includes(name))?.textContent;
  expect(row("Month end")).toContain("Can edit");
  expect(row("Night run")).toContain("Paused: this entry gives no access now.");
  expect(row("Night run")).not.toContain("Can edit");
});

test("who has access to a Skill is one row each with what it is and its level, and showing them reads nothing", async () => {
  const entry = (id: string, principal: AiSkillAccess["principal"], permission: AiSkillAccess["permission"], displayName?: string) => ({
    id,
    shortId: id,
    principal,
    permission,
    displayName,
    createdAt: new Date(0).toISOString(),
  });
  const access: AiSkillAccess[] = [
    entry("a1", { type: "user", userId: "u1" }, "admin", "Ella Bender"),
    entry("a2", { type: "group", groupId: "g1" }, "write", "Workshop"),
    { ...entry("a3", { type: "service_account", serviceAccountId: "s1" }, "write", "Offer agent"), serviceAccountOwner: "organization" },
    entry("a4", { type: "authenticated" }, "read"),
  ];
  const reads = [spyOn(assistantApi, "getSkill"), spyOn(assistantApi, "listSkillAccess"), spyOn(assistantApi, "linkedSkillProjects")];
  cleanups.push(() => {
    for (const spy of reads) spy.mockRestore();
  });
  const h = mount({
    skillId: "SkL123",
    seed: { skill: stored(), access, projects: [{ id: "Prj1", name: "Old project" }] },
    onSaved: () => {},
    onDeleted: () => {},
  });
  const list = h.root.querySelector('[role="list"][aria-label="Access"]')!;
  const rows = [...list.querySelectorAll('[data-k2-part="Row"]')].map((row) =>
    [...row.querySelectorAll(".k2-row-title, .k2-row-l2, .k2-row-end")].map((part) => part.textContent?.trim()),
  );
  expect(rows).toEqual([
    ["Ella Bender", "Person", "Can manage"],
    ["Workshop", "Group", "Can edit"],
    ["Offer agent", "Service account", "Can edit"],
    ["All signed-in people", "Can view"],
  ]);
  expect(h.text()).toContain("Old project");
  await Bun.sleep(50);
  for (const spy of reads) expect(spy).not.toHaveBeenCalled();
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
  expect(h.root.querySelector('input:not([role="switch"])')).toBeNull();
  expect(h.text()).toContain("Write release notes.");
  expect(h.text()).toContain("From app Mail");
  expect(h.text()).not.toContain("Manage access");
  const use = h.root.querySelector<HTMLInputElement>('section[aria-labelledby="gs-use"] input[role="switch"]')!;
  expect(use.checked).toBe(true);
  use.click();
  await waitFor(() => setSkillEnabled.mock.calls.length === 1);
  expect(setSkillEnabled.mock.calls[0]).toEqual(["SkL123", false]);
  expect(h.document.querySelector('[data-k2-part="UnsavedBar"]')).toBeNull();
});

/** A promise and its settle functions, to answer a request when the test says. */
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
const typeInto = (field: HTMLTextAreaElement, value: string) => {
  field.value = value;
  field.dispatchEvent(new Event("input", { bubbles: true }));
};
const saveButton = (h: ReturnType<typeof mount>) =>
  [...h.document.querySelectorAll<HTMLButtonElement>('[data-k2-part="UnsavedBar"] button')].find(
    (button) => button.textContent?.trim() === "Save",
  );

test("a read that left before a save never takes the Skill back to its older revision", async () => {
  const read = deferred<AiSkill>();
  const getSkill = spyOn(assistantApi, "getSkill").mockImplementation(() => read.promise);
  const listSkillAccess = spyOn(assistantApi, "listSkillAccess").mockResolvedValue([]);
  const linkedSkillProjects = spyOn(assistantApi, "linkedSkillProjects").mockResolvedValue([]);
  const updateSkill = spyOn(assistantApi, "updateSkill").mockImplementation(async (_id, revision, input) =>
    stored({ ...input, extraFrontmatter: input.extraFrontmatter ?? {}, references: input.references ?? [], revision: revision + 1 }),
  );
  cleanups.push(() => {
    for (const spy of [getSkill, listSkillAccess, linkedSkillProjects, updateSkill]) spy.mockRestore();
  });
  // the Skill just created: its seed has no grants yet, so the editor reads them
  const h = mount({ skillId: "SkL123", seed: { skill: stored(), access: null, projects: null }, onSaved: () => {}, onDeleted: () => {} });
  await waitFor(() => getSkill.mock.calls.length === 1);
  typeInto(h.root.querySelector("textarea")!, "Write short release notes.");
  await waitFor(() => saveButton(h) !== undefined);
  saveButton(h)!.click();
  await waitFor(() => updateSkill.mock.calls.length === 1);
  await waitFor(() => saveButton(h) === undefined);
  // the read answers now, with revision 1
  read.resolve(stored());
  await Bun.sleep(30);
  typeInto(h.root.querySelector("textarea")!, "Write very short release notes.");
  await waitFor(() => saveButton(h) !== undefined);
  saveButton(h)!.click();
  await waitFor(() => updateSkill.mock.calls.length === 2);
  expect(updateSkill.mock.calls[1]?.slice(0, 2)).toEqual(["SkL123", 2]);
});

test("grants that could not be read say so in place, with a retry that reads them again", async () => {
  let fail = true;
  const getSkill = spyOn(assistantApi, "getSkill").mockResolvedValue(stored());
  const listSkillAccess = spyOn(assistantApi, "listSkillAccess").mockImplementation(async () => {
    if (fail) throw new Error("offline");
    return [];
  });
  const linkedSkillProjects = spyOn(assistantApi, "linkedSkillProjects").mockResolvedValue([]);
  cleanups.push(() => {
    for (const spy of [getSkill, listSkillAccess, linkedSkillProjects]) spy.mockRestore();
  });
  const h = mount({ skillId: "SkL123", seed: { skill: stored(), access: null, projects: null }, onSaved: () => {}, onDeleted: () => {} });
  await waitFor(() => h.text().includes("Could not load access"));
  expect(h.text()).not.toContain("Manage access");
  // the Skill itself stays as it was
  expect([...h.root.querySelectorAll<HTMLInputElement>("input")].some((field) => field.value === "release-notes")).toBe(true);
  fail = false;
  [...h.root.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.trim() === "Retry")!.click();
  await waitFor(() => h.text().includes("Manage access"));
  expect(h.text()).not.toContain("Could not load access");
});

test("a newer revision read while the draft has changes stays the server's: the save meets the conflict, never writes over it", async () => {
  const read = deferred<AiSkill>();
  const getSkill = spyOn(assistantApi, "getSkill").mockImplementation(() => read.promise);
  const listSkillAccess = spyOn(assistantApi, "listSkillAccess").mockResolvedValue([]);
  const linkedSkillProjects = spyOn(assistantApi, "linkedSkillProjects").mockResolvedValue([]);
  const updateSkill = spyOn(assistantApi, "updateSkill").mockImplementation(async (_id, revision) => {
    if (revision !== 3) throw new Error("The skill changed meanwhile.");
    return stored({ revision: 4 });
  });
  cleanups.push(() => {
    for (const spy of [getSkill, listSkillAccess, linkedSkillProjects, updateSkill]) spy.mockRestore();
  });
  const h = mount({
    skillId: "SkL123",
    seed: { skill: stored({ revision: 2 }), access: null, projects: null },
    onSaved: () => {},
    onDeleted: () => {},
  });
  await waitFor(() => getSkill.mock.calls.length === 1);
  typeInto(h.root.querySelector("textarea")!, "My change.");
  await waitFor(() => saveButton(h) !== undefined);
  // someone else saved revision 3 meanwhile
  read.resolve(stored({ revision: 3, description: "Their change." }));
  await Bun.sleep(30);
  expect(h.root.querySelector("textarea")!.value).toBe("My change.");
  saveButton(h)!.click();
  await waitFor(() => updateSkill.mock.calls.length === 1);
  await Bun.sleep(30);
  expect(updateSkill.mock.calls.map((call) => call[1])).toEqual([2]);
  expect(h.root.querySelector("textarea")!.value).toBe("My change.");
  expect(h.document.querySelector('[data-k2-part="UnsavedBar"]')?.hasAttribute("data-failed")).toBe(true);
});

test("a newer revision read while the draft is clean becomes the draft's, and the next save writes against it", async () => {
  const getSkill = spyOn(assistantApi, "getSkill").mockResolvedValue(stored({ revision: 3, description: "Their change." }));
  const listSkillAccess = spyOn(assistantApi, "listSkillAccess").mockResolvedValue([]);
  const linkedSkillProjects = spyOn(assistantApi, "linkedSkillProjects").mockResolvedValue([]);
  const updateSkill = spyOn(assistantApi, "updateSkill").mockImplementation(async (_id, revision, input) =>
    stored({ ...input, extraFrontmatter: input.extraFrontmatter ?? {}, references: input.references ?? [], revision: revision + 1 }),
  );
  cleanups.push(() => {
    for (const spy of [getSkill, listSkillAccess, linkedSkillProjects, updateSkill]) spy.mockRestore();
  });
  const h = mount({
    skillId: "SkL123",
    seed: { skill: stored({ revision: 2 }), access: null, projects: null },
    onSaved: () => {},
    onDeleted: () => {},
  });
  await waitFor(() => h.root.querySelector("textarea")?.value === "Their change.");
  expect(saveButton(h)).toBeUndefined();
  typeInto(h.root.querySelector("textarea")!, "My change.");
  await waitFor(() => saveButton(h) !== undefined);
  saveButton(h)!.click();
  await waitFor(() => updateSkill.mock.calls.length === 1);
  expect(updateSkill.mock.calls[0]?.[1]).toBe(3);
});

test("a retry while its read runs starts no second read", async () => {
  let attempt = 0;
  const pending = deferred<[]>();
  const getSkill = spyOn(assistantApi, "getSkill").mockResolvedValue(stored());
  const listSkillAccess = spyOn(assistantApi, "listSkillAccess").mockImplementation(() => {
    attempt++;
    return attempt === 1 ? Promise.reject(new Error("offline")) : pending.promise;
  });
  const linkedSkillProjects = spyOn(assistantApi, "linkedSkillProjects").mockResolvedValue([]);
  cleanups.push(() => {
    for (const spy of [getSkill, listSkillAccess, linkedSkillProjects]) spy.mockRestore();
  });
  const h = mount({ skillId: "SkL123", seed: { skill: stored(), access: null, projects: null }, onSaved: () => {}, onDeleted: () => {} });
  await waitFor(() => h.text().includes("Could not load access"));
  const retry = [...h.root.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.trim() === "Retry")!;
  retry.click();
  retry.click();
  await Bun.sleep(30);
  expect(getSkill.mock.calls.length).toBe(2);
  expect(listSkillAccess.mock.calls.length).toBe(2);
  pending.resolve([]);
  await waitFor(() => h.text().includes("Manage access"));
});

test("grants that cannot be read again say so beside those already shown", async () => {
  let fail = false;
  const getSkill = spyOn(assistantApi, "getSkill").mockResolvedValue(stored());
  const listSkillAccess = spyOn(assistantApi, "listSkillAccess").mockImplementation(async () => {
    if (fail) throw new Error("offline");
    return [];
  });
  const linkedSkillProjects = spyOn(assistantApi, "linkedSkillProjects").mockResolvedValue([]);
  cleanups.push(() => {
    for (const spy of [getSkill, listSkillAccess, linkedSkillProjects]) spy.mockRestore();
  });
  const h = mount({ skillId: "SkL123", seed: { skill: stored(), access: [], projects: [] }, onSaved: () => {}, onDeleted: () => {} });
  fail = true;
  [...h.root.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.includes("Manage access"))!.click();
  await waitFor(() => h.text().includes("Could not load access"));
  expect(h.root.querySelector("#gs-access")).not.toBeNull();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  // the grants read before stay, with the way to read them again
  expect(h.text()).toContain("Manage access");
  expect([...h.root.querySelectorAll<HTMLButtonElement>("button")].some((button) => button.textContent?.trim() === "Retry")).toBe(true);
});
