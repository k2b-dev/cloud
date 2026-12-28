import { expect, test } from "bun:test";
import { type LeaveImportPlace, takeImportPlace, tryTakeImportPlace } from "./import-places";
import { MAIL_PROVIDER_JOB_CONCURRENCY } from "./provider-operation-lock";

const never = new AbortController().signal;
const take = (signal = never) => takeImportPlace({ signal });
const takeAll = (): Promise<LeaveImportPlace[]> => Promise.all(Array.from({ length: MAIL_PROVIDER_JOB_CONCURRENCY }, () => take()));
/** Every place is free: all can be taken, and one more has to wait. */
const expectAllFree = async (): Promise<void> => {
  const places = await takeAll();
  const more = take();
  let waits = true;
  void more.then(() => {
    waits = false;
  });
  await Bun.sleep(1);
  expect(waits).toBeTrue();
  for (const leave of places) leave();
  (await more)();
};

test("a place that becomes free goes to whoever waited longest", async () => {
  const places = await takeAll();
  const got: string[] = [];
  const wait = async (name: string) => {
    const leave = await take();
    got.push(name);
    return leave;
  };
  const first = wait("first");
  const second = wait("second");
  places[0]!();
  places[0]!();
  const leaveFirst = await first;
  await Bun.sleep(1);
  expect(got).toEqual(["first"]);
  leaveFirst();
  (await second)();
  for (const leave of places) leave();
  await expectAllFree();
});

test("a place is taken without waiting only when one is free", async () => {
  const places = await takeAll();
  expect(tryTakeImportPlace()).toBeNull();
  places[0]!();
  const leave = tryTakeImportPlace();
  expect(leave).not.toBeNull();
  leave!();
  for (const leaveOther of places) leaveOther();
  await expectAllFree();
});

test("a job that lost its delivery while it waits leaves the line", async () => {
  const places = await takeAll();
  const lost = new AbortController();
  const waiting = take(lost.signal);
  lost.abort(new Error("The delivery was lost"));
  await expect(waiting).rejects.toThrow("The delivery was lost");
  for (const leave of places) leave();
  await expectAllFree();
});
