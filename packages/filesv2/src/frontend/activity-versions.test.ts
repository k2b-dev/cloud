import { expect, test } from "bun:test";
import { entry, hidden } from "../../test/history-fixtures";
import type { ActivityEntry, ActivitySide } from "../activity-contracts";
import type { FileEntry, FileVersion } from "../contracts";
import { activityVersion, isCurrentChange, isVersionChange, takeWritten } from "./activity-versions";
import { historyRows } from "./history-actions";

const file: FileEntry = {
  name: "Notes.txt",
  path: "Notes.txt",
  directory: false,
  size: 24,
  modified: "2026-10-20T12:30:00.000Z",
  revision: "current",
};
const versions: FileVersion[] = [
  { id: "v2", created: "2026-10-19T10:00:00.000Z", size: 20, pinned: false, comment: null, author: null },
  { id: "v1", created: "2026-10-18T10:00:00.000Z", size: 10, pinned: false, comment: null, author: null },
];
const side: Extract<ActivitySide, { visibility: "full" }> = {
  visibility: "full",
  source: "current",
  name: file.name,
  path: file.path,
  root: "cloud",
  baseId: "binding",
  publicBaseId: "cloud:groups:team",
  itemId: "item",
  directory: false,
  size: 24,
  revision: "current",
};
const change = (patch: Partial<ActivityEntry> = {}) => entry({ action: "file.overwrite", after: side, ...patch });

test("only a completed change producing the current revision offers the previous version", () => {
  expect(activityVersion(change(), file, versions)).toEqual({ current: 3, restorable: 2 });
  expect(activityVersion(change({ state: "pending" }), file, versions)).toBeNull();
  expect(activityVersion(change({ after: { ...side, revision: "older" } }), file, versions)).toBeNull();
  expect(activityVersion(change({ after: hidden }), file, versions)).toBeNull();
  expect(activityVersion(change({ action: "item.move" }), file, versions)).toBeNull();
});

test("saved versions use their exact IDs, never a revision or a date guess", () => {
  expect(activityVersion(change({ after: { ...side, versionId: "v1", revision: null } }), file, versions)).toEqual({
    current: 1,
    restorable: null,
  });
  expect(activityVersion(change({ after: { ...side, revision: "v1" } }), file, versions)).toBeNull();
  expect(activityVersion(change({ after: { ...side, versionId: "gone", revision: null } }), file, versions)).toBeNull();
});

test("read-only files and missing saved content never offer a restore", () => {
  expect(activityVersion(change(), { ...file, actions: { write: false, move: false, share: false } }, versions)).toEqual({
    current: 3,
    restorable: null,
  });
  expect(activityVersion(change(), file, [])).toEqual({ current: 1, restorable: null });
});

test("of saves in a row, every version takes its own save and the earlier ones that led to it", () => {
  const save = (revision: string, minute: number) =>
    change({ action: "file.edit", via: "office", time: `2026-10-20T12:${minute}:00.000Z`, after: { ...side, revision } });
  const saves = [save("current", 30), save("lost", 25), save("v2", 20), save("v1", 10)];
  const [group, ...others] = historyRows(saves, { batches: false });
  expect([group!.kind, others.length]).toEqual(["saves", 0]);
  const revisions = (row: ReturnType<typeof takeWritten>) => row?.taken.entries.map((one) => (one.after as typeof side).revision);

  const first = takeWritten(group!, (one) => isVersionChange(one, versions[1]!));
  const second = takeWritten(first!.rest!, (one) => isVersionChange(one, versions[0]!));
  const last = takeWritten(second!.rest!, (one) => isCurrentChange(one, file));
  expect([first, second, last].map(revisions)).toEqual([["v1"], ["v2"], ["current", "lost"]]);
  expect([first, second, last].map((row) => row!.taken.kind)).toEqual(["single", "single", "saves"]);
  expect(last!.rest).toBeNull();
  // Filegate versions carry an ID of their own: nothing is guessed from the time or the order.
  expect(takeWritten(group!, (one) => isVersionChange(one, { id: "20261020T121000Z" }))).toBeNull();
});
