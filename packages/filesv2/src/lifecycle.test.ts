import { expect, test } from "bun:test";
import { runFilesMaintenance } from "./lifecycle";

const input = { signal: new AbortController().signal, heartbeat: async () => {} };
const maintenance = {
  processed: 2,
  archived: 1,
  pending: 0,
  activityChecked: 2,
  activityPurged: 0,
  shareAccessRolledUp: 0,
  shareAccessPurged: 0,
};
const homes = { processed: 1, done: 1, pending: 0, failed: 0, nextCursor: null };
const objects = { deleted: 1, kept: 0, failed: 0 };
const sweep = async () => objects;
test("maintenance still reconciles homes after a failure and preserves the first error", async () => {
  const original = new Error("maintenance failed");
  let reconciled = false;
  await expect(
    runFilesMaintenance(
      input,
      {
        maintain: async () => {
          throw original;
        },
        reconcileUserHomes: async () => {
          reconciled = true;
          throw new Error("reconcile failed");
        },
      },
      sweep,
    ),
  ).rejects.toBe(original);
  expect(reconciled).toBe(true);
});
test("successful maintenance exposes reconciliation failures and combines successful results", async () => {
  const failure = new Error("reconcile failed");
  await expect(
    runFilesMaintenance(
      input,
      {
        maintain: async () => maintenance,
        reconcileUserHomes: async () => {
          throw failure;
        },
      },
      sweep,
    ),
  ).rejects.toBe(failure);
  expect(await runFilesMaintenance(input, { maintain: async () => maintenance, reconcileUserHomes: async () => homes }, sweep)).toEqual({
    ...maintenance,
    homes,
    objects,
  });
});
test("a failed object deletion sweep leaves directory maintenance running", async () => {
  const result = await runFilesMaintenance(
    input,
    { maintain: async () => maintenance, reconcileUserHomes: async () => homes },
    async () => {
      throw new Error("object store unreachable");
    },
  );
  expect(result).toEqual({ ...maintenance, homes, objects: null });
});
