import { expect, test } from "bun:test";
import { orderSidebarSpaces, sidebarSpaceList } from "./spaces-navigation";

const spaces = [
  { id: "First01", name: "First", color: "#fff", openItemCount: 2 },
  { id: "Other01", name: "Other", color: "#000", openItemCount: 1 },
  { id: "Last001", name: "Last", color: "#111", openItemCount: 0 },
];

test("pins precede unpinned Spaces in stored order without changing the input", () => {
  expect(orderSidebarSpaces(spaces, ["Last001", "missing", "Other01"], []).map((space) => space.id)).toEqual([
    "Last001",
    "Other01",
    "First01",
  ]);
  expect(spaces.map((space) => space.id)).toEqual(["First01", "Other01", "Last001"]);
});

test("recently opened Spaces follow the pins, newest first, and the rest keep the server's order", () => {
  expect(orderSidebarSpaces(spaces, ["Last001"], ["Other01", "Last001"]).map((space) => space.id)).toEqual([
    "Last001",
    "Other01",
    "First01",
  ]);
});

// Thirty invented Spaces as the server lists them, by name: "Space 01" … "Space 30".
const many = Array.from({ length: 30 }, (_, index) => {
  const n = String(index + 1).padStart(2, "0");
  return { id: `Spc0${n}`, name: `Space ${n}`, color: "#3b82f6", openItemCount: index };
});
const ids = (list: { id: string }[]) => list.map((space) => space.id);

test("thirty Spaces show twenty, pinned and recent first, and count the ten others", () => {
  const list = sidebarSpaceList(many, { pinned: ["Spc029"], recent: ["Spc030", "Spc029"], unlisted: 0 });
  expect(list.shown).toHaveLength(20);
  expect(list.hidden).toBe(10);
  expect(ids(list.shown).slice(0, 3)).toEqual(["Spc029", "Spc030", "Spc001"]);
  expect(ids(list.shown)).not.toContain("Spc025");
});

test("the open Space shows even beyond the first twenty", () => {
  const list = sidebarSpaceList(many, { pinned: [], recent: [], currentId: "Spc025", unlisted: 0 });
  expect(list.shown).toHaveLength(20);
  expect(ids(list.shown).at(-1)).toBe("Spc025");
  expect(list.hidden).toBe(10);
});

// The server sends only what the sidebar shows (#4197): the first twenty by name, the pinned, the
// recent and the open Space. That list shows the same Spaces as the complete one and counts the same "+n more".
test("the bounded list the server sends shows and counts what the complete list does", () => {
  const options = { pinned: ["Spc029"], recent: ["Spc027"], currentId: "Spc025" };
  const sent = many.filter((space, index) => index < 20 || ["Spc029", "Spc027", "Spc025"].includes(space.id));
  const bounded = sidebarSpaceList(sent, { ...options, unlisted: many.length - sent.length });
  expect(bounded).toEqual(sidebarSpaceList(many, { ...options, unlisted: 0 }));
  expect(bounded.hidden).toBe(10);
});
