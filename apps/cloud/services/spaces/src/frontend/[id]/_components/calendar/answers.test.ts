import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { createAnswers } from "./answers";

beforeEach(() => void jest.useFakeTimers());
afterEach(() => void jest.useRealTimers());

/** Lets everything run that waits for nothing but promises. */
const settle = async () => {
  for (let turn = 0; turn < 20; turn++) await Promise.resolve();
};
/** A server whose reads give what it holds as they begin. */
const server = () => {
  const answers = createAnswers();
  const state = { holds: "before", loads: 0 };
  const shown: string[] = [];
  const read = (until: Promise<void> = Promise.resolve()) =>
    answers
      .read(async () => {
        state.loads++;
        const { holds } = state;
        await until;
        return holds;
      })
      .then((holds) => void shown.push(holds));
  const send = (name: string) => {
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    let late = false;
    const over = answers
      .send(async (isLate) => {
        await promise;
        late = isLate();
        shown.push(name);
      })
      .catch(() => void shown.push(`${name} failed`));
    return { answer: resolve, fail: () => reject(new Error("The connection was lost")), over, isLate: () => late };
  };
  return { state, shown, read, send };
};

test("a read shows nothing before the answer, and then what the server has by that time", async () => {
  for (const end of ["answer", "fail"] as const) {
    const { state, shown, read, send } = server();
    const loaded = Promise.withResolvers<void>();
    // One is under way when the change is sent, and one begins while it is on its way.
    const reads = [read(loaded.promise)];
    const move = send("move");
    reads.push(read());
    state.holds = "moved, and changed by someone else";
    loaded.resolve();
    await settle();
    expect(shown).toEqual([]);
    move[end]();
    await Promise.all([move.over, ...reads]);
    expect(shown).toEqual([end === "answer" ? "move" : "move failed", state.holds, state.holds]);
    // The one that had begun ran again, the other one once.
    expect([state.loads, move.isLate()]).toEqual([3, false]);
  }
});

test("changes one after another and beside each other: every read ends, and runs again at most once for each of them", async () => {
  const { state, shown, read, send } = server();
  const [first, beside] = [send("first"), send("beside")];
  const reads = Array.from({ length: 5 }, () => read());
  first.answer();
  await first.over;
  const second = send("second");
  beside.answer();
  await settle();
  expect(shown).toEqual(["first", "beside"]);
  second.answer();
  await Promise.all([second.over, ...reads]);
  expect(shown).toEqual(["first", "beside", "second", ...reads.map(() => "before")]);
  expect(state.loads).toBeLessThanOrEqual(2 * reads.length);
  await read();
  expect(shown.length).toBe(9);
});

test("a read waits five seconds for an answer, and the change is told that it was not waited for", async () => {
  const { shown, read, send } = server();
  const move = send("move");
  const waiting = read();
  jest.advanceTimersByTime(4999);
  await settle();
  expect(shown).toEqual([]);
  jest.advanceTimersByTime(1);
  await waiting;
  // The next read does not wait again.
  await read();
  expect(shown).toEqual(["before", "before"]);
  move.answer();
  await move.over;
  expect(move.isLate()).toBe(true);
  // Nobody read during this one.
  const slow = send("slow");
  jest.advanceTimersByTime(9000);
  slow.answer();
  await slow.over;
  expect(slow.isLate()).toBe(false);
});
