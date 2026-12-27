import { expect, test } from "bun:test";
import { type LeaveImportPlace, takeImportPlace } from "./import-places";
import { MAIL_PROVIDER_JOB_CONCURRENCY } from "./provider-operation-lock";

const never = new AbortController().signal;
const take = (options: { signal?: AbortSignal; urgent?: () => Promise<boolean> } = {}) =>
  takeImportPlace({ signal: options.signal ?? never, urgent: options.urgent ?? (async () => false) });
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

test("a batch that a person's action waits for goes before all others", async () => {
  const places = await takeAll();
  const got: string[] = [];
  const looked = Promise.withResolvers<void>();
  const patient = take().then((leave) => {
    got.push("patient");
    leave();
  });
  const urgent = take({
    urgent: async () => {
      looked.resolve();
      return true;
    },
  }).then((leave) => {
    got.push("urgent");
    leave();
  });
  await looked.promise;
  await Bun.sleep(1);
  places[0]!();
  await Promise.all([patient, urgent]);
  expect(got).toEqual(["urgent", "patient"]);
  for (const leave of places) leave();
  await expectAllFree();
});

test("a batch that lost its lease while it waits leaves the line", async () => {
  const places = await takeAll();
  const lost = new AbortController();
  const waiting = take({ signal: lost.signal });
  lost.abort(new Error("The lease was lost"));
  await expect(waiting).rejects.toThrow("The lease was lost");
  for (const leave of places) leave();
  await expectAllFree();
});
