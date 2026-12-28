import { afterEach, describe, expect, jest, test } from "bun:test";
import {
  type FolderPlace,
  folderPlaceWithin,
  startInboxCheck,
  tryFolderPlace,
  waitForFolderPlace,
  waitForInboxChecks,
} from "./folder-places";
import { MAIL_PROVIDER_JOB_CONCURRENCY } from "./provider-operation-lock";

const quiet = async () => undefined;

describe("places for folders", () => {
  let held: FolderPlace[] = [];
  const takeAll = (): void => {
    held = Array.from({ length: MAIL_PROVIDER_JOB_CONCURRENCY }, () => tryFolderPlace()!);
  };
  afterEach(() => {
    jest.useRealTimers();
    for (const place of held) place.leave();
    held = [];
  });

  test("there are as many as folder jobs a process runs, and a place that is left twice is free once", () => {
    takeAll();
    expect(held.every(Boolean)).toBeTrue();
    expect(tryFolderPlace()).toBeNull();
    held[0]!.leave();
    held[0]!.leave();
    const again = tryFolderPlace();
    expect(again).not.toBeNull();
    expect(tryFolderPlace()).toBeNull();
    held.push(again!);
  });

  test("they go to whoever asked first, and nobody passes the line", async () => {
    takeAll();
    const order: string[] = [];
    const waiting = ["first", "second"].map(async (name) => {
      const place = await waitForFolderPlace(quiet);
      order.push(name);
      return place;
    });
    held[0]!.leave();
    // The place is handed on, so a check that comes now does not find it free.
    expect(tryFolderPlace()).toBeNull();
    const first = await waiting[0]!;
    expect(order).toEqual(["first"]);
    first.leave();
    held.push(await waiting[1]!);
    expect(order).toEqual(["first", "second"]);
  });

  test("who waits only for a while leaves the line, and the place goes to the one behind", async () => {
    jest.useFakeTimers();
    takeAll();
    const short = folderPlaceWithin(1_000);
    const long = waitForFolderPlace(quiet);
    jest.advanceTimersByTime(1_000);
    expect(await short).toBeNull();
    const inTime = folderPlaceWithin(1_000, true);
    held.pop()!.leave();
    held.push((await inTime)!);
    jest.advanceTimersByTime(1_000);
    held.pop()!.leave();
    held.push(await long);
    expect(tryFolderPlace()).toBeNull();
  });

  test("those that ask for the front of the line get the next places, in the order in which they came", async () => {
    takeAll();
    const order: string[] = [];
    const waiting = ["back", "front 1", "front 2", "front 3"].map(async (name) => {
      const place = await waitForFolderPlace(quiet, name !== "back");
      order.push(name);
      place.leave();
    });
    held.pop()!.leave();
    await Promise.all(waiting);
    expect(order).toEqual(["front 1", "front 2", "front 3", "back"]);
  });

  test("checks for other folders wait for the Inbox checks that started before, and only for those", async () => {
    const [first, second] = [startInboxCheck(), startInboxCheck()];
    let waited = false;
    const waiting = waitForInboxChecks().then(() => {
      waited = true;
    });
    const later = startInboxCheck();
    first();
    await Bun.sleep(1);
    expect(waited).toBeFalse();
    second();
    await waiting;
    later();
    await waitForInboxChecks();
  });

  test("a waiter keeps its job alive while it waits, and no longer", async () => {
    jest.useFakeTimers();
    takeAll();
    let beats = 0;
    const waiting = waitForFolderPlace(async () => {
      beats += 1;
      throw new Error("The delivery is gone");
    });
    jest.advanceTimersByTime(65_000);
    expect(beats).toBe(2);
    held[0]!.leave();
    held.push(await waiting);
    jest.advanceTimersByTime(60_000);
    expect(beats).toBe(2);
  });
});
