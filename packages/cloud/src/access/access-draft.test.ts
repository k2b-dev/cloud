import { expect, test } from "bun:test";
import type { AccessEntry } from "../contracts/shared";
import {
  addPrincipal,
  applied,
  draftChanges,
  draftRows,
  emptyDraft,
  holdsBack,
  lastManagerKeys,
  removeRow,
  renewRow,
  restoreRow,
  saveOrder,
  seedAccessDraft,
  setLevel,
  takesAccess,
} from "./access-draft";

const entry = (id: string, userId: string, permission: AccessEntry["permission"], displayName: string): AccessEntry => ({
  id,
  principal: { type: "user", userId },
  permission,
  createdAt: "2026-11-03T00:00:00.000Z",
  displayName,
});
const mia = entry("11111111-1111-4111-8111-111111111111", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "admin", "Mia");
const lea = entry("22222222-2222-4222-8222-222222222222", "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "read", "Lea");
const tom = { type: "user" as const, userId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" };

test("stored and proposed group grants retain the explicit label while editing", () => {
  const principal = { type: "group" as const, groupId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd" };
  const group = { ...lea, principal, displayName: "büro Leitung", groupLabel: "büro Leitung" };
  const rows = draftRows(seedAccessDraft([group], [{ principal: tom, display: { displayName: "Tom" }, permission: "read" }]));
  expect(rows[0]?.display.groupLabel).toBe("büro Leitung");
  const proposed = draftRows(
    seedAccessDraft([mia], [{ principal, display: { displayName: "büro Leitung", groupLabel: "büro Leitung" }, permission: "read" }]),
  );
  expect(proposed[1]?.display.groupLabel).toBe("büro Leitung");
});

test("pending seeds preserve other scopes, stronger grants and explicit denials", () => {
  const scoped = { ...lea, id: "scoped", scope: "assigned", permission: "write" as const };
  const denied = { ...lea, id: "denied", permission: "none" as const };
  const pending = { principal: lea.principal, display: { displayName: "Lea" }, permission: "write" as const };
  const draft = seedAccessDraft([mia, scoped, denied], [pending, pending]);
  expect(draftChanges(draft)).toEqual([]);
  expect(draft.base).toEqual([mia, scoped, denied]);
  expect(draftRows(draft).find((row) => row.entry?.id === "scoped")?.next).toEqual({ permission: "write", scope: "assigned" });
  expect(draftChanges(seedAccessDraft([mia], [{ ...pending, principal: mia.principal, permission: "read" }]))).toEqual([]);
});

test("same principal with distinct pending scopes can be removed or saved independently", () => {
  const pending = { principal: tom, display: { displayName: "Tom" }, permission: "write" as const };
  let draft = seedAccessDraft([mia], [pending, { ...pending, scope: "assigned" }, pending]);
  expect(draftChanges(draft)).toHaveLength(2);
  const scoped = draftRows(draft).find((row) => row.next?.scope === "assigned")!;
  const removed = removeRow(draft, scoped);
  expect(draftChanges(removed)).toHaveLength(1);
  expect(draftChanges(removed)).toMatchObject([{ kind: "add", level: { permission: "write" } }]);
  const change = draftChanges(draft)[0]!;
  draft = applied(draft, change, { id: "saved", principal: tom, permission: "write", createdAt: "2026-12-05T00:00:00Z" });
  expect(draftChanges(draft)).toMatchObject([{ kind: "add", level: { permission: "write", scope: "assigned" } }]);
});

test("changing a proposed scope keeps row identity and never removes a sibling proposal", () => {
  const pending = { principal: tom, display: { displayName: "Tom" }, permission: "write" as const };
  let draft = seedAccessDraft([mia], [pending, { ...pending, scope: "assigned" }]);
  const scoped = draftRows(draft).find((row) => row.next?.scope === "assigned")!;
  draft = setLevel(draft, scoped, { permission: "read" });
  expect(new Set(draftRows(draft).map((row) => row.key)).size).toBe(3);
  expect(draftRows(draft).find((row) => row.key === scoped.key)?.next).toEqual({ permission: "read" });
  expect(draftChanges(removeRow(draft, draftRows(draft).find((row) => row.key === scoped.key)!))).toHaveLength(1);
});

test("nothing changes before saving, and every pending change is listed once", () => {
  let draft = emptyDraft([mia, lea]);
  expect(draftChanges(draft)).toEqual([]);
  const [, leaRow] = draftRows(draft);
  draft = setLevel(draft, leaRow!, { permission: "write" });
  draft = addPrincipal(draft, tom, { displayName: "Tom" }, { permission: "write" });
  draft = addPrincipal(draft, { type: "authenticated" }, { displayName: "" }, { permission: "read" });
  expect(draft.base).toEqual([mia, lea]);
  expect(draftChanges(draft).map((change) => [change.kind, change.row.display.displayName || change.row.principal.type])).toEqual([
    ["change", "Lea"],
    ["add", "Tom"],
    ["add", "authenticated"],
  ]);
  // Choosing the stored level again is no change.
  draft = setLevel(draft, draftRows(draft)[1]!, { permission: "read" });
  expect(draftChanges(draft).map((change) => change.kind)).toEqual(["add", "add"]);
});

test("removing marks a stored row, undo restores it, and removing an added row drops it", () => {
  let draft = removeRow(emptyDraft([mia, lea]), draftRows(emptyDraft([mia, lea]))[1]!);
  expect(draftRows(draft)[1]!.next).toBeNull();
  expect(draftChanges(draft)).toMatchObject([{ kind: "remove", from: { permission: "read" } }]);
  draft = restoreRow(draft, draftRows(draft)[1]!);
  expect(draftChanges(draft)).toEqual([]);
  draft = addPrincipal(draft, tom, { displayName: "Tom" }, { permission: "read" });
  draft = removeRow(draft, draftRows(draft)[2]!);
  expect(draftRows(draft)).toHaveLength(2);
  // Adding a removed principal again brings its stored row back.
  draft = removeRow(draft, draftRows(draft)[1]!);
  draft = addPrincipal(draft, lea.principal, { displayName: "Lea" }, { permission: "write" });
  expect(draftChanges(draft)).toMatchObject([{ kind: "change", to: { permission: "write" } }]);
});

test("the only manager after saving is protected, counted on the result and not on the stored list", () => {
  let draft = emptyDraft([mia, lea]);
  expect([...lastManagerKeys(draft)]).toEqual([`e:${mia.id}`]);
  draft = setLevel(draft, draftRows(draft)[1]!, { permission: "admin" });
  expect(lastManagerKeys(draft).size).toBe(0);
  // Signed-in people with Manage keep the resource manageable like a person.
  draft = addPrincipal(emptyDraft([mia]), { type: "authenticated" }, { displayName: "" }, { permission: "admin" });
  expect(lastManagerKeys(draft).size).toBe(0);
});

test("saving adds first and removes last; each saved change leaves only the open ones", () => {
  let draft = emptyDraft([mia, lea]);
  draft = removeRow(draft, draftRows(draft)[1]!);
  draft = setLevel(draft, draftRows(draft)[0]!, { permission: "write" });
  draft = addPrincipal(draft, tom, { displayName: "Tom" }, { permission: "admin" });
  const order = saveOrder(draftChanges(draft));
  expect(order.map((change) => change.kind)).toEqual(["add", "change", "remove"]);
  const saved: AccessEntry = { id: "33333333-3333-4333-8333-333333333333", principal: tom, permission: "admin", createdAt: "now" };
  draft = applied(draft, order[0]!, saved);
  expect(draftChanges(draft).map((change) => change.kind)).toEqual(["change", "remove"]);
  draft = applied(draft, order[1]!);
  expect(draft.base.find((stored) => stored.id === mia.id)?.permission).toBe("write");
  expect(draftChanges(draft).map((change) => change.kind)).toEqual(["remove"]);
  draft = applied(draft, order[2]!);
  expect(draftChanges(draft)).toEqual([]);
  expect(draft.base.map((stored) => stored.id)).toEqual([mia.id, saved.id]);
});

test("a handover of Manage raises the new manager before the old one steps down", () => {
  let draft = emptyDraft([mia, lea]);
  draft = setLevel(draft, draftRows(draft)[0]!, { permission: "read" });
  draft = setLevel(draft, draftRows(draft)[1]!, { permission: "admin" });
  expect(saveOrder(draftChanges(draft)).map((change) => change.row.display.displayName)).toEqual(["Lea", "Mia"]);
});

test("a stored denial stays a denial, so rules that let it shadow a grant still count managers right", () => {
  const miaDenied: AccessEntry = { ...mia, id: "44444444-4444-4444-8444-444444444444", permission: "none" };
  const bob = entry("55555555-5555-4555-8555-555555555555", "dddddddd-dddd-4ddd-8ddd-dddddddddddd", "admin", "Bob");
  const draft = emptyDraft([mia, miaDenied, bob]);
  expect(draftRows(draft)[1]!.next).toEqual({ permission: "none" });
  // Like Grids: a principal's denial hides that principal's grants.
  const unshadowed = (entries: readonly AccessEntry[]) => {
    const denied = new Set(entries.filter((stored) => stored.permission === "none").map((stored) => JSON.stringify(stored.principal)));
    return entries.filter((stored) => !denied.has(JSON.stringify(stored.principal)));
  };
  expect([...lastManagerKeys(draft, unshadowed)]).toEqual([`e:${bob.id}`]);
});

test("a principal with a grant and a denial keeps two rows, each with its own entry", () => {
  const miaDenied: AccessEntry = { ...mia, id: "66666666-6666-4666-8666-666666666666", permission: "none" };
  const rows = draftRows(emptyDraft([mia, miaDenied, lea]));
  expect(rows.map((row) => [row.entry?.id, row.next?.permission])).toEqual([
    [mia.id, "admin"],
    [miaDenied.id, "none"],
    [lea.id, "read"],
  ]);
  expect(new Set(rows.map((row) => row.key)).size).toBe(3);
  // Removing the denial touches only the denial.
  const draft = removeRow(emptyDraft([mia, miaDenied, lea]), rows[1]!);
  expect(draftChanges(draft).map((change) => [change.kind, change.row.entry?.id])).toEqual([["remove", miaDenied.id]]);
});

test("a removed denial saves before a level is lowered, so a handover of Manage never passes through no manager", () => {
  const bob = entry("77777777-7777-4777-8777-777777777777", "dddddddd-dddd-4ddd-8ddd-dddddddddddd", "admin", "Bob");
  const bobDenied: AccessEntry = { ...bob, id: "88888888-8888-4888-8888-888888888888", permission: "none" };
  let draft = emptyDraft([mia, bob, bobDenied]);
  draft = removeRow(draft, draftRows(draft)[2]!);
  draft = setLevel(draft, draftRows(draft)[0]!, { permission: "read" });
  expect(saveOrder(draftChanges(draft)).map((change) => [change.kind, change.row.entry?.id])).toEqual([
    ["remove", bobDenied.id],
    ["change", mia.id],
  ]);
});

test("a person's own service account is granted last, after the entry it may rest on was lowered or removed", () => {
  const account = { type: "service_account" as const, serviceAccountId: "99999999-9999-4999-8999-999999999999" };
  const display = { displayName: "Import", serviceAccountOwner: "person" as const, serviceAccountOwnerName: "Mia" };
  let draft = emptyDraft([mia, lea]);
  draft = addPrincipal(draft, account, display, { permission: "write" });
  draft = removeRow(draft, draftRows(draft)[0]!);
  draft = setLevel(draft, draftRows(draft)[1]!, { permission: "admin" });
  draft = addPrincipal(draft, tom, { displayName: "Tom" }, { permission: "read" });
  const order = saveOrder(draftChanges(draft));
  expect(order.map((change) => change.row.display.displayName)).toEqual(["Tom", "Lea", "Mia", "Import"]);
  expect(order.map(holdsBack)).toEqual([true, true, false, false]);

  const resting: AccessEntry = {
    id: "12121212-1212-4212-8212-121212121212",
    principal: account,
    permission: "write",
    createdAt: "now",
    atRest: true,
    ...display,
  };
  draft = emptyDraft([mia, resting]);
  draft = renewRow(draft, draftRows(draft)[1]!, { permission: "write" });
  draft = setLevel(draft, draftRows(draft)[0]!, { permission: "read" });
  expect(saveOrder(draftChanges(draft)).map((change) => change.kind)).toEqual(["change", "renew"]);
});

test("only changes that widen access go on once new access was refused; another scope at the same level does not count as wider", () => {
  const bob = entry("77777777-7777-4777-8777-777777777777", "dddddddd-dddd-4ddd-8ddd-dddddddddddd", "admin", "Bob");
  const bobDenied: AccessEntry = { ...bob, id: "88888888-8888-4888-8888-888888888888", permission: "none" };
  const of = (change: (draft: ReturnType<typeof emptyDraft>) => ReturnType<typeof emptyDraft>) =>
    draftChanges(change(emptyDraft([mia, lea, bobDenied]))).map(takesAccess);
  const row = (draft: ReturnType<typeof emptyDraft>, index: number) => draftRows(draft)[index]!;
  expect(of((draft) => addPrincipal(draft, tom, { displayName: "Tom" }, { permission: "read" }))).toEqual([false]);
  expect(of((draft) => setLevel(draft, row(draft, 1), { permission: "write" }))).toEqual([false]);
  expect(of((draft) => removeRow(draft, row(draft, 2)))).toEqual([false]);
  expect(of((draft) => setLevel(draft, row(draft, 1), { permission: "read", scope: "assigned" }))).toEqual([true]);
  expect(of((draft) => setLevel(draft, row(draft, 0), { permission: "read" }))).toEqual([true]);
  expect(of((draft) => removeRow(draft, row(draft, 1)))).toEqual([true]);
});
