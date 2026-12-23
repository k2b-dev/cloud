import { expect, test } from "bun:test";
import { createRoot, createSignal } from "solid-js";
import { createDomTestHarness } from "../../test/dom";
import { createDraft } from "./draft";

const setup = createDomTestHarness();
const { createSettings, describeChanges } = await import("./settings");
setup.cleanup();

test("one review precedes writes, retry skips saved parts, discard keeps saved fields", async () => {
  const dom = createDomTestHarness();
  try {
    await createRoot(async (dispose) => {
      const settings = createSettings();
      const draft = createDraft({ name: "North", password: "" });
      const [role, setRole] = createSignal("edit");
      const calls: string[] = [];
      let fail = true;
      settings.add({
        changes: () => describeChanges(draft, { name: "Name" }),
        invalid: () => !draft.value().name,
        discard: draft.discard,
        save: async () => {
          calls.push("name");
          draft.saved(draft.value());
        },
      });
      settings.add({
        changes: () => (role() === "edit" ? [] : ["Sam · Edit → None"]),
        review: () => ({ title: "Remove Sam?", body: "Sam loses access.", confirm: "Remove", cancel: "Back" }),
        discard: () => setRole("edit"),
        save: async () => {
          calls.push("role");
          if (fail) throw new Error("Offline");
          setRole("edit");
        },
      });
      draft.set("name", "");
      draft.set("password", "sensitive");
      setRole("none");
      expect(await settings.save()).toBe(false);
      expect(settings.question()).toBeUndefined();
      draft.set("name", "East");
      expect(settings.changes()).toEqual(["Name · North → East", "Sam · Edit → None"]);
      const cancelled = settings.save();
      settings.answer(false);
      expect(await cancelled).toBe(false);
      expect(calls).toEqual([]);
      const first = settings.save();
      expect(await settings.save()).toBe(false);
      settings.answer(true);
      expect(await first).toBe(false);
      expect(settings.changes()).toEqual(["Sam · Edit → None"]);
      expect(settings.error()).toContain("Sam");
      fail = false;
      const second = settings.save();
      settings.answer(true);
      expect(await second).toBe(true);
      expect(calls).toEqual(["name", "role", "role"]);
      draft.set("name", "West");
      settings.discard();
      expect(draft.value().name).toBe("East");
      dispose();
    });
  } finally {
    dom.cleanup();
  }
});

test("a failed permission check blocks the whole save and exposes the conflict", async () => {
  await createRoot(async (dispose) => {
    const settings = createSettings();
    let writes = 0;
    for (const name of ["Field", "Access"])
      settings.add({
        changes: () => [name],
        verify: async () => {
          if (name === "Access") throw new Error("Permissions changed");
        },
        discard: () => {},
        save: async () => {
          writes++;
        },
      });
    expect(await settings.save()).toBe(false);
    expect(writes).toBe(0);
    expect(settings.error()).toEqual("Permissions changed");
    dispose();
  });
});

test("a category removed during verification cannot save through an identical replacement", async () => {
  await createRoot(async (dispose) => {
    const settings = createSettings();
    const writes: string[] = [];
    const mount = (name: string) =>
      createRoot((unmount) => {
        settings.add({
          changes: () => ["Access changed"],
          verify: async () => {},
          discard: () => {},
          save: async () => {
            writes.push(name);
          },
        });
        return unmount;
      });
    const remove = mount("original");
    const pending = settings.save();
    expect(settings.busy()).toBe(true);
    remove();
    const removeReplacement = mount("replacement");
    expect(await pending).toBe(false);
    expect(writes).toEqual([]);
    expect(settings.changes()).toEqual(["Access changed"]);
    removeReplacement();
    expect(settings.dirty()).toBe(false);
    dispose();
  });
});
