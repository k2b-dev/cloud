import { expect, test } from "bun:test";
import { createRoot } from "solid-js";
import { createDraft, sameValue } from "./draft";

test("two form values are the same by content: a list or an object made anew with the same content is no change", () => {
  expect(sameValue("a", "a")).toBe(true);
  expect(sameValue(Number.NaN, Number.NaN)).toBe(true);
  expect(sameValue(["a", "b"], ["a", "b"])).toBe(true);
  expect(sameValue(["a", "b"], ["b", "a"])).toBe(false);
  expect(sameValue({ from: "08:00", to: "12:00" }, { to: "12:00", from: "08:00" })).toBe(true);
  expect(sameValue({ from: "08:00" }, { from: "08:00", to: undefined })).toBe(false);
  expect(sameValue(new Date("2026-11-28T08:00:00Z"), new Date("2026-11-28T08:00:00Z"))).toBe(true);
  expect(sameValue(0, false)).toBe(false);
  expect(sameValue(null, undefined)).toBe(false);
});

test("a draft counts the fields that differ from what is stored; changing one back is no change", () =>
  createRoot((dispose) => {
    const draft = createDraft({ name: "Mira", tone: "kurz", tags: ["a"] });
    expect(draft.changes()).toBe(0);
    draft.set("name", "Mira S.");
    draft.set("tags", ["a", "b"]);
    expect(draft.changes()).toBe(2);
    expect(draft.changed("name")).toBe(true);
    expect(draft.changed("tone")).toBe(false);
    draft.set("tags", ["a"]);
    expect(draft.changes()).toBe(1);
    draft.discard();
    expect(draft.dirty()).toBe(false);
    expect(draft.value().name).toBe("Mira");
    dispose();
  }));

test("after a save the stored values move on, and a field changed while the save ran keeps its change", () =>
  createRoot((dispose) => {
    const draft = createDraft({ name: "Mira", tone: "kurz" });
    draft.set("name", "Mira S.");
    const sent = draft.value();
    // the person goes on while the save runs
    draft.set("tone", "lang");
    draft.saved({ name: "Mira S.", tone: "kurz" }, sent);
    expect(draft.stored()).toEqual({ name: "Mira S.", tone: "kurz" });
    expect(draft.value()).toEqual({ name: "Mira S.", tone: "lang" });
    expect(draft.changes()).toBe(1);
    // the server stored a cleaned value: the form shows what is stored
    draft.set("name", "  Mira  ");
    draft.saved({ name: "Mira", tone: "lang" });
    expect(draft.value()).toEqual({ name: "Mira", tone: "lang" });
    expect(draft.dirty()).toBe(false);
    dispose();
  }));
