import { describe, expect, test } from "bun:test";
import type { DraftFolderItem, ScheduledSendPage } from "../../contracts";
import type { ConversationViewCounts } from "../../service/messages";
import {
  type MailListRemoval,
  mailListPageKeys,
  mailListPagesReach,
  mailListPageWithout,
  mailListRowKey,
  mailRemovalCoversRow,
  projectMailCounts,
  projectMailList,
} from "./mail-list-projection";
import { mailTestFolder, mailTestRow } from "./mail-list-test-fixtures";

const items = [mailTestRow("one"), mailTestRow("two"), mailTestRow("three")];
const removal = (index: number, phase: MailListRemoval["phase"]): MailListRemoval => ({
  rowKey: items[index]!.id,
  conversationId: items[index]!.id,
  scope: "inbox",
  item: items[index]!,
  before: items.slice(0, index).map(mailListRowKey),
  sourceFolderIds: ["inbox"],
  destinationFolderId: "trash",
  phase,
});
const viewCounts: ConversationViewCounts = {
  needs_action: 3,
  mine: 0,
  unassigned: 0,
  waiting: 0,
  done: 0,
  snoozed: 0,
  send_problems: 0,
  recently_active: 0,
  kept: 0,
};
const folders = [
  mailTestFolder("inbox"),
  mailTestFolder("sent", { displayNeutral: true }),
  mailTestFolder("trash", { displayNeutral: true }),
  mailTestFolder("archive"),
  mailTestFolder("private", { effectiveDisplay: "folder_only" }),
];
const counts = (overrides: Partial<Parameters<typeof projectMailCounts>[0]> = {}) =>
  projectMailCounts({
    items,
    shown: items,
    folders,
    viewCounts,
    activeView: "needs_action",
    listMode: "conversations",
    now: Date.parse("2026-10-14T10:00:00.000Z"),
    currentUserId: "user",
    removals: [],
    scope: "inbox",
    ...overrides,
  });

describe("Mail list projection", () => {
  test("leaving stays inert in place; hidden filters only its scope and keeps other row identities", () => {
    const leaving = projectMailList({ items, removals: [removal(1, "leaving")], scope: "inbox" });
    expect(leaving.items).toEqual(items);
    expect([...leaving.leavingKeys]).toEqual(["two"]);
    const hidden = projectMailList({ items, removals: [removal(1, "hidden")], scope: "inbox" });
    expect(hidden.items).toEqual([items[0]!, items[2]!]);
    expect(hidden.items[0]).toBe(items[0]);
    expect(projectMailList({ items, removals: [removal(1, "hidden")], scope: "search" }).items).toEqual(items);
  });
  test("held rows return after the nearest surviving predecessor, once, in original bulk order", () => {
    expect(projectMailList({ items: [items[0]!], removals: [removal(1, "held"), removal(2, "held")], scope: "inbox" }).items).toEqual(
      items,
    );
    expect(projectMailList({ items, removals: [removal(1, "held")], scope: "inbox" }).items[1]).toBe(items[1]);
    expect(projectMailList({ items: [items[2]!], removals: [removal(1, "held")], scope: "inbox" }).items).toEqual([items[1]!, items[2]!]);
  });
  test("message rows have independent keys within one conversation", () => {
    const a = mailTestRow("a", { selectionKind: "message", conversationId: "one" });
    const b = mailTestRow("b", { selectionKind: "message", conversationId: "one" });
    expect(mailListRowKey(a)).toBe("message:a");
    expect(
      projectMailList({ items: [a, b], removals: [{ ...removal(0, "hidden"), rowKey: mailListRowKey(a), item: a }], scope: "inbox" }).items,
    ).toEqual([b]);
  });
  test("counts lower only until the snapshot removed the row; held mirrors that, scoped and deduplicated", () => {
    const pending = counts({ removals: [removal(1, "leaving"), removal(1, "hidden")] });
    expect(pending.folders[0]?.unread).toBe(2);
    expect(pending.folders[1]).toBe(folders[1]);
    expect(pending.viewCounts.needs_action).toBe(2);
    expect(counts({ items: [items[0]!, items[2]!], removals: [removal(1, "hidden")] }).folders).toBe(folders);
    expect(counts({ items: [items[0]!, items[2]!], removals: [removal(1, "held")] }).viewCounts.needs_action).toBe(4);
    expect(counts({ removals: [removal(1, "hidden")], scope: "search" }).viewCounts).toBe(viewCounts);
  });
  test("read and unread patches change only the submitted folders; clamps and preserves unchanged inputs", () => {
    expect(counts().folders).toBe(folders);
    expect(counts().viewCounts).toBe(viewCounts);
    expect(counts({ shown: items.map((item) => ({ ...item, unread: false })) }).folders[0]?.unread).toBe(0);
    const read = mailTestRow("read", { unread: false, unreadFolderIds: [], activeFolderIds: ["inbox", "sent"] });
    expect(
      counts({ items: [read], shown: [{ ...read, unread: true }] })
        .folders.slice(0, 2)
        .map((folder) => folder.unread),
    ).toEqual([4, 4]);
    expect(counts({ listMode: "messages", removals: [removal(0, "hidden")] }).viewCounts).toBe(viewCounts);
  });
  test("a pending read followed by a removal does not lower the same folder badge twice", () => {
    const changed = counts({ shown: [{ ...items[0]!, unread: false }, ...items.slice(1)], removals: [removal(0, "hidden")] });
    expect(changed.folders[0]?.unread).toBe(2);
  });
  test("a new message escapes pending removal in both phases and receives no removal count delta", () => {
    const next = { ...items[0]!, latestMessageAt: "2026-10-04T10:00:00.000Z", revision: 2 };
    for (const phase of ["hidden", "leaving", "held"] as const) {
      const pending = removal(0, phase);
      expect(mailRemovalCoversRow(pending, next)).toBe(false);
      const projected = projectMailList({ items: [next], removals: [pending], scope: "inbox" });
      expect(projected.items).toEqual([next]);
      expect(projected.leavingKeys.size).toBe(0);
      const result = counts({ items: [next], shown: [next], removals: [pending] });
      expect(result.folders).toBe(folders);
      expect(result.viewCounts).toBe(viewCounts);
    }
    expect(mailRemovalCoversRow(removal(0, "hidden"), { ...items[0]!, revision: 100 })).toBe(true);
    expect(mailRemovalCoversRow(removal(0, "hidden"), { ...next, selectionKind: "message" })).toBe(true);
  });
  test("Inbox Delete adjusts only proven work views, preserving Recently active's Trash membership", () => {
    const before = {
      ...viewCounts,
      needs_action: 3,
      unassigned: 3,
      waiting: 3,
      done: 3,
      mine: 3,
      recently_active: 3,
      kept: 3,
      send_problems: 3,
    };
    expect(counts({ activeView: null, viewCounts: before, removals: [removal(0, "hidden")] }).viewCounts).toEqual({
      ...before,
      needs_action: 2,
      unassigned: 2,
    });
    expect(counts({ activeView: "needs_action", viewCounts: before, removals: [removal(0, "hidden")] }).viewCounts.needs_action).toBe(2);
    expect(
      counts({ activeView: null, viewCounts: before, removals: [removal(0, "hidden"), removal(0, "hidden")] }).viewCounts.unassigned,
    ).toBe(2);
  });
  test("archiving to an Everywhere folder preserves all work view counts", () => {
    expect(counts({ activeView: null, removals: [{ ...removal(0, "hidden"), destinationFolderId: "archive" }] }).viewCounts).toBe(
      viewCounts,
    );
  });
  test("snoozed removal lowers Later only for Trash, and Recently active too for an isolated folder", () => {
    const row = { ...items[0]!, snoozedUntil: "2026-10-15T10:00:00.000Z" };
    const before = { ...viewCounts, snoozed: 3, recently_active: 3, needs_action: 3, unassigned: 3 };
    const pending = { ...removal(0, "hidden"), item: row };
    expect(counts({ activeView: null, items: [row], shown: [row], viewCounts: before, removals: [pending] }).viewCounts).toEqual({
      ...before,
      snoozed: 2,
    });
    expect(
      counts({
        activeView: null,
        items: [row],
        shown: [row],
        viewCounts: before,
        removals: [{ ...pending, destinationFolderId: "private" }],
      }).viewCounts,
    ).toEqual({ ...before, snoozed: 2, recently_active: 2 });
  });
  test("Undo-held missing rows add proven work view counts back, once per conversation", () => {
    const before = { ...viewCounts, needs_action: 2, unassigned: 2, recently_active: 2 };
    expect(
      counts({
        activeView: null,
        items: [],
        shown: [],
        viewCounts: before,
        removals: [{ ...removal(0, "held"), destinationFolderId: "private" }],
      }).viewCounts,
    ).toEqual({ ...before, needs_action: 3, unassigned: 3, recently_active: 3 });
  });
  test("unknown and empty placements, unknown destinations and extra visible copies do not infer work deltas", () => {
    for (const activeFolderIds of [[], ["unknown"], ["inbox", "sent"]]) {
      const row = { ...items[0]!, activeFolderIds };
      expect(counts({ activeView: null, items: [row], shown: [row], removals: [{ ...removal(0, "hidden"), item: row }] }).viewCounts).toBe(
        viewCounts,
      );
    }
    for (const destinationFolderId of [null, "unknown"]) {
      expect(counts({ activeView: null, removals: [{ ...removal(0, "hidden"), destinationFolderId }] }).viewCounts).toBe(viewCounts);
    }
  });
  test("status, assignment and snooze expiry agree with work view predicates", () => {
    const before = { ...viewCounts, needs_action: 5, waiting: 5, mine: 5, unassigned: 5, done: 5, snoozed: 5, recently_active: 5 };
    for (const [overrides, changed] of [
      [{ workStatus: "waiting", assigneeUserIds: ["user"] }, ["waiting", "mine", "recently_active"]],
      [{ workStatus: "done", assigneeUserIds: ["user"] }, ["done", "recently_active"]],
      [{ workStatus: null }, ["recently_active"]],
      [{ snoozedUntil: "2026-10-13T10:00:00.000Z" }, ["needs_action", "unassigned", "recently_active"]],
    ] satisfies [Partial<(typeof items)[number]>, string[]][]) {
      const row = { ...items[0]!, ...overrides };
      const result = counts({
        activeView: null,
        items: [row],
        shown: [row],
        viewCounts: before,
        removals: [{ ...removal(0, "hidden"), item: row, destinationFolderId: "private" }],
      });
      // Mine keeps isolated folders; unlike the aggregated work views, assignment alone includes the copy.
      const expected = { ...before };
      for (const view of ["needs_action", "waiting", "mine", "unassigned", "done", "snoozed", "recently_active"] as const) {
        if (changed.includes(view) && view !== "mine") expected[view] -= 1;
      }
      expect(result.viewCounts).toEqual(expected);
    }
    const assigned = { ...items[0]!, assigneeUserIds: ["user"] };
    expect(
      counts({
        activeView: null,
        items: [assigned],
        shown: [assigned],
        viewCounts: before,
        removals: [{ ...removal(0, "hidden"), item: assigned }],
      }).viewCounts.mine,
    ).toBe(4);
  });
  test("Assigned to me's group counts follow the rows that leave the list, by the group each was in", () => {
    const mine = [mailTestRow("one", { workStatus: "needs_action" }), mailTestRow("two", { workStatus: "waiting" })];
    const leaving = (item: (typeof mine)[number]): MailListRemoval => ({
      ...removal(0, "leaving"),
      rowKey: item.id,
      conversationId: item.id,
      item,
    });
    const groups = { needsAction: 4, waiting: 2 };
    const project = (removals: MailListRemoval[]) =>
      counts({ items: mine, shown: mine, activeView: "mine", assignedGroups: groups, removals }).assignedGroups;
    expect(project([])).toBe(groups);
    expect(project([leaving(mine[1]!)])).toEqual({ needsAction: 4, waiting: 1 });
    expect(project([leaving(mine[0]!), leaving(mine[1]!)])).toEqual({ needsAction: 3, waiting: 1 });
    expect(counts().assignedGroups).toBeNull();
  });
});

describe("the later list pages a live change keeps", () => {
  const draft = (n: number, subject = `Entwurf ${n}`): DraftFolderItem => ({
    id: `Drf${String(n).padStart(3, "0")}`,
    conversationId: null,
    intent: "new",
    subject,
    to: [],
    cc: [],
    bcc: [],
    revision: 1,
    attachmentCount: 0,
    bodyPreview: "",
    suggestion: false,
    createdByDisplayName: "Mira Solberg",
    updatedAt: "2026-10-03T10:00:00.000Z",
  });
  const draftsList = (items: DraftFolderItem[]) => ({
    activeView: null,
    listItems: [],
    scheduledMode: false,
    scheduledPage: null,
    draftsMode: true,
    draftsPage: { items, nextCursor: items.at(-1)?.id ?? null, total: 120 },
  });
  const rows = (...ids: string[]) => ({
    activeView: "needs_action" as const,
    listItems: ids.map((id) => mailTestRow(id)),
    scheduledMode: false,
    scheduledPage: null,
    draftsMode: false,
    draftsPage: null,
  });
  const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => draft(from + index));

  // 120 drafts, 50 to a page; draft 75, edited elsewhere, comes first. Page 1 now ends at draft 49, so a bridge page
  // brings drafts 50 to 100 without 75. The kept page 2 still holds the old draft 75, which must not come back.
  test("Drafts keep their later pages without a draft the fresh pages hold, so its old copy does not come back", () => {
    const edited = draft(75, "Entwurf 75, geändert");
    const fresh = [draftsList([edited, ...range(1, 49)]), draftsList([...range(50, 74), ...range(76, 100)])];
    const held = [draftsList(range(51, 100)), draftsList(range(101, 120))];

    expect(mailListPageKeys(fresh[0]!)).toHaveLength(50);
    expect(mailListPagesReach(fresh, held, false)).toBe(true);
    const shown = new Set(fresh.flatMap(mailListPageKeys));
    const kept = held.map((list) => mailListPageWithout(list, shown));
    const all = [...fresh, ...kept].flatMap((list) => list.draftsPage!.items);
    expect(all.filter((item) => item.id === "Drf075")).toEqual([edited]);
    expect(all).toHaveLength(120);
    expect(kept[0]!.draftsPage!.items).toEqual([]);
    expect(kept[1]!.draftsPage!.items).toEqual(range(101, 120));
  });

  test("fresh pages reach the held ones only where the last fresh row stands, unchanged, in one of them", () => {
    // more new rows than a page, and "d" of the held page moved up into the bridge: the bridge ends before "b" and "c"
    expect(mailListPagesReach([rows("d", "n1"), rows("n2", "a")], [rows("c", "d"), rows("e", "f")], false)).toBe(false);
    expect(mailListPagesReach([rows("new", "a"), rows("b", "c")], [rows("c", "d"), rows("e", "f")], false)).toBe(true);
    // a held page that lost all its rows to earlier fresh pages does not count
    expect(mailListPagesReach([rows("new", "a"), rows("b", "c")], [rows(), rows("c", "d")], false)).toBe(true);
    // the fresh pages end where the held pages start
    expect(mailListPagesReach([rows("n1", "n2"), rows("a", "b")], [rows("c", "d")], true)).toBe(true);
  });

  // A colleague archives "a" on page 1 while the person reads far down: every later row moves up by one, and the bridge
  // ends on the first row of the third held page. The held pages stay, so the list keeps the place far down.
  test("a conversation that went from page 1 keeps every held page", () => {
    const held = [rows("c", "d"), rows("e", "f"), rows("g", "h")];
    expect(mailListPagesReach([rows("b", "c"), rows("d", "e")], held, false)).toBe(true);
  });

  // "c" of a held page changed (a new message) and came up to the bridge's last place: its key stands in a held page,
  // but not as it was, so the old first page's rows between the bridge and the held pages would be lost.
  test("a changed row that moved up to the bridge's end drops the held pages", () => {
    const moved = { ...rows("n3"), listItems: [mailTestRow("n3"), mailTestRow("c", { revision: 2 })] };
    expect(mailListPagesReach([rows("n1", "n2"), moved], [rows("c", "d"), rows("e", "f"), rows("g", "h")], false)).toBe(false);
  });

  // Recent activity sorts by the conversation's last change: a comment on "c" of a held page moves it up to the
  // bridge's last place with the same revision, so "c" stands there as it stood, yet "a" and "b" of the old first page
  // fall between the bridge and the held pages.
  test("in Recent activity, fresh pages that do not join the held ones drop them, whatever revision their last row has", () => {
    const recent = (...ids: string[]) => ({ ...rows(...ids), activeView: "recently_active" as const });
    const held = [recent("c", "d"), recent("e", "f")];
    expect(mailListPagesReach([recent("n1", "n2"), recent("n3", "c")], held, false)).toBe(false);
    expect(mailListPagesReach([rows("n1", "n2"), rows("n3", "c")], [rows("c", "d"), rows("e", "f")], false)).toBe(true);
    expect(mailListPagesReach([recent("n1", "n2"), recent("a", "b")], held, true)).toBe(true);
  });

  test("a draft at the bridge's end reaches the held pages only with the change it had there", () => {
    const held = [draftsList(range(51, 100)), draftsList(range(101, 120))];
    const edited = { ...draft(60), updatedAt: "2026-10-04T10:00:00.000Z" };
    expect(mailListPagesReach([draftsList(range(1, 50)), draftsList([...range(51, 59), draft(60)])], held, false)).toBe(true);
    expect(mailListPagesReach([draftsList(range(1, 50)), draftsList([...range(51, 59), edited])], held, false)).toBe(false);
  });

  test("a scheduled message at the bridge's end reaches the held pages only at the time it had there", () => {
    const send = (n: number, scheduledAt = "2026-10-05T09:00:00.000Z"): ScheduledSendPage["items"][number] => ({
      id: `Snd${n}`,
      commandId: `00000000-0000-4000-8000-00000000000${n}`,
      draftId: `DrS${n}`,
      conversationId: null,
      intent: "new",
      to: [],
      cc: [],
      bcc: [],
      subject: `Termin ${n}`,
      bodyPreview: "",
      scheduledAt,
      nextAttemptAt: null,
      state: "scheduled",
      attempt: 0,
      lastErrorCode: null,
      lastError: null,
      scheduledBy: { kind: "user", displayName: "Mira Solberg" },
      createdAt: "2026-10-03T09:00:00.000Z",
    });
    const scheduled = (...items: ScheduledSendPage["items"]) => ({
      activeView: null,
      listItems: [],
      scheduledMode: true,
      scheduledPage: { items, nextCursor: items.at(-1)?.id ?? null, total: 6 },
      draftsMode: false,
      draftsPage: null,
    });
    const held = [scheduled(send(3), send(4)), scheduled(send(5), send(6))];
    expect(mailListPagesReach([scheduled(send(0), send(1)), scheduled(send(2), send(3))], held, false)).toBe(true);
    const moved = send(3, "2026-10-04T09:00:00.000Z");
    expect(mailListPagesReach([scheduled(send(0), send(1)), scheduled(send(2), moved)], held, false)).toBe(false);
  });
});
