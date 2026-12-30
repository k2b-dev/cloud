import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { PlaceLostError, receiveInto, transferRoom } from "./transfer-room";

const never = new AbortController().signal;
const bytes = (size: number) => new Uint8Array(size);
const open = () => {
  let sender: ReadableStreamDefaultController<Uint8Array> | undefined;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      sender = controller;
    },
  });
  return { body, send: (size: number) => sender!.enqueue(bytes(size)) };
};

test("a room gives out no more than its limit, and a place that is left is free again", () => {
  const room = transferRoom(10);
  const first = room.enter(6, "a");
  expect(first).not.toBeNull();
  expect(room.enter(6, "a")).toBeNull();
  expect(room.enter(6, "b")).toBeNull();
  first!.leave();
  first!.leave();
  expect(room.held()).toBe(0);
  expect(room.enter(10, "b")).not.toBeNull();
});

test("whoever holds the most gives up its slowest place to somebody who holds less", () => {
  const room = transferRoom(4);
  const many = Array.from({ length: 4 }, () => room.enter(1, "many")!);
  for (const [index, place] of many.entries()) place.progress(index === 2 ? 1 : 1000);
  expect(room.enter(1, "one")).not.toBeNull();
  expect(many.map((place) => place.taken.aborted)).toEqual([false, false, true, false]);
  expect(room.held()).toBe(4);
  // Now two places against three: a third would not be fairer.
  expect(room.enter(1, "one")).not.toBeNull();
  expect(room.enter(1, "one")).toBeNull();
  expect(room.enter(1, "many")).toBeNull();
});

test("a complete body keeps its place, and nobody loses one when that would not make enough room", () => {
  const room = transferRoom(4);
  const places = Array.from({ length: 4 }, () => room.enter(1, "many")!);
  for (const place of places) place.complete();
  expect(room.enter(1, "one")).toBeNull();
  const other = transferRoom(6);
  const small = Array.from({ length: 6 }, () => other.enter(1, "many")!);
  expect(other.enter(5, "one")).toBeNull();
  expect(small.some((place) => place.taken.aborted)).toBe(false);
});

test("a wait ends with a place or with its signal, and a small one passes a large one that does not fit yet", async () => {
  const room = transferRoom(10);
  const first = (await room.wait(8, 1000, never))!;
  const order: string[] = [];
  const large = room.wait(9, 1000, never).then((place) => {
    order.push("large");
    return place!;
  });
  const giveUp = new AbortController();
  const impatient = room.wait(9, 1000, giveUp.signal);
  giveUp.abort();
  expect(await impatient).toBeNull();
  const small = (await room.wait(2, 1000, never))!;
  first.leave();
  expect(order).toEqual([]);
  small.leave();
  (await large).leave();
  expect(room.held()).toBe(0);
});

test("a body arrives whole, or not at all when its size is wrong", async () => {
  const room = transferRoom(100);
  const read = (size: number, declared: number) =>
    receiveInto(room.enter(declared, "a")!, new Blob([bytes(size)]).stream(), declared, 1000);
  expect(await read(5, 5)).toEqual(bytes(5));
  expect(await read(4, 5)).toBeNull();
  expect(await read(6, 5)).toBeNull();
  expect(await receiveInto(room.enter(5, "a")!, null, 5, 1000)).toBeNull();
});

test("a body whose place is taken ends at once", async () => {
  const room = transferRoom(2);
  const slow = open();
  const place = room.enter(1, "many")!;
  room.enter(1, "many");
  const reading = receiveInto(place, slow.body, 1, 1000);
  room.enter(1, "one");
  await expect(reading).rejects.toBeInstanceOf(PlaceLostError);
});

const settled = async () => {
  for (let index = 0; index < 10; index++) await Promise.resolve();
};
/** What has been sent arrives, and then the time passes. */
const passed = async (ms: number) => {
  await settled();
  jest.advanceTimersByTime(ms);
  await settled();
};
describe("with a clock of its own", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  test("a body that brings nothing for ten seconds, or takes too long as a whole, loses its place", async () => {
    const room = transferRoom(100);
    const silent = open();
    const reading = receiveInto(room.enter(10, "a")!, silent.body, 10, 60_000);
    const lost = reading.catch((error: unknown) => error);
    silent.send(1);
    await passed(9_000);
    silent.send(1);
    await passed(9_000);
    await passed(1_000);
    expect(await lost).toMatchObject({ name: "PlaceLostError", message: expect.stringContaining("silent") });

    const dripping = open();
    const slow = receiveInto(transferRoom(100).enter(100, "a")!, dripping.body, 100, 60_000);
    const late = slow.catch((error: unknown) => error);
    for (let index = 0; index < 12; index++) {
      dripping.send(1);
      await passed(5_000);
    }
    expect(await late).toMatchObject({ name: "PlaceLostError", message: expect.stringContaining("slow") });
  });

  test("a body that crawls gives way to somebody who holds as much", async () => {
    const room = transferRoom(2 * 1024 ** 2);
    const crawling = room.enter(1024 ** 2, "a")!;
    const quick = room.enter(1024 ** 2, "b")!;
    await passed(10_000);
    crawling.progress(100);
    quick.progress(900 * 1024);
    expect(room.enter(1024 ** 2, "c")).not.toBeNull();
    expect([crawling.taken.aborted, quick.taken.aborted]).toEqual([true, false]);
    expect(room.enter(1024 ** 2, "d")).toBeNull();
  });
});
