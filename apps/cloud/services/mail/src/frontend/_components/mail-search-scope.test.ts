import { expect, test } from "bun:test";
import { SEARCH_SCOPE_FILTERS } from "@k2b/cloud/browser/search";
import { mailSearchFilters } from "./mail-search-scope";

const boxes = (count: number) => Array.from({ length: count }, (_, index) => ({ id: `Box${index}`, name: `Postfach ${index}` }));
const ids = (filters: ReturnType<typeof mailSearchFilters>) => filters.map((chip) => chip.ref.id);

test("the search offers the sidebar's mailboxes in its order, as mailbox refs named for the person", () => {
  const filters = mailSearchFilters(boxes(3), { mailboxId: "Box1", mailboxName: "Postfach 1 (neu)" });
  expect(filters).toEqual([
    { ref: { type: "mail.mailbox", id: "Box0" }, label: "Postfach 0" },
    { ref: { type: "mail.mailbox", id: "Box1" }, label: "Postfach 1 (neu)" },
    { ref: { type: "mail.mailbox", id: "Box2" }, label: "Postfach 2" },
  ]);
});

test("the open mailbox is always a chip: first when it is hidden or beyond the row, and the row stays bounded", () => {
  const hidden = mailSearchFilters(boxes(3), { mailboxId: "Hidden", mailboxName: "Versteckt" });
  expect(ids(hidden)).toEqual(["Hidden", "Box0", "Box1", "Box2"]);
  const far = mailSearchFilters(boxes(30), { mailboxId: "Box20", mailboxName: "Postfach 20" });
  expect(far).toHaveLength(SEARCH_SCOPE_FILTERS);
  expect(ids(far)[0]).toBe("Box20");
  const near = mailSearchFilters(boxes(30), { mailboxId: "Box3", mailboxName: "Postfach 3" });
  expect(near).toHaveLength(SEARCH_SCOPE_FILTERS);
  expect(ids(near).slice(0, 5)).toEqual(["Box0", "Box1", "Box2", "Box3", "Box4"]);
  expect(new Set(ids(near)).size).toBe(SEARCH_SCOPE_FILTERS);
});
