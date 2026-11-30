import { describe, expect, it } from "bun:test";
import { createRoot } from "solid-js";
import { optimistic } from "./optimistic";

type Task = { id: string; title: string; done: boolean; revision: number };
const deferred = <T = void>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const task = (overrides: Partial<Task> = {}): Task => ({ id: "a", title: "Write", done: false, revision: 1, ...overrides });

const setup = (options: { ttlMs?: number; revision?: boolean } = {}) => {
  let time = 1_000;
  const errors: { message: string; key: string; patch: unknown; retry: () => unknown }[] = [];
  const overlay = createRoot(() =>
    optimistic.create<Task>({
      key: (item) => item.id,
      now: () => time,
      ttlMs: options.ttlMs ?? 30_000,
      ...(options.revision ? { revision: (item: Partial<Task>) => item.revision } : {}),
      onError: (error, failure) => errors.push({ message: error.message, key: failure.key, patch: failure.patch, retry: failure.retry }),
    }),
  );
  return { overlay, errors, advance: (ms: number) => (time += ms) };
};

describe("optimistic", () => {
  it("shows a change at once and keeps it after the save until a snapshot confirms it", async () => {
    const { overlay } = setup();
    const answer = deferred<void>();
    const change = overlay.change("a", { done: true }, () => answer.promise);
    expect(overlay.item(task())).toEqual(task({ done: true }));
    expect(overlay.pending("a")).toBe(true);
    answer.resolve();
    expect(await change.done).toBe("saved");
    expect(overlay.pending("a")).toBe(false);
    // A refetch that started before the save still answers with the old state: no flash back.
    expect(overlay.item(task())).toEqual(task({ done: true }));
    expect(overlay.item(task({ done: true }))).toEqual(task({ done: true }));
    // Confirmed: the snapshot rules again, also when it changes later.
    expect(overlay.item(task({ done: false, revision: 2 }))).toEqual(task({ done: false, revision: 2 }));
  });

  it("rolls a failed change back and reports it with a retry, never silently", async () => {
    const { overlay, errors } = setup();
    let calls = 0;
    const change = overlay.change("a", { done: true }, async () => {
      calls++;
      if (calls === 1) throw new Error("Server said no");
    });
    expect(await change.done).toBe("failed");
    expect(overlay.item(task())).toEqual(task());
    expect(errors.map(({ message, key, patch }) => ({ message, key, patch }))).toEqual([
      { message: "Server said no", key: "a", patch: { done: true } },
    ]);
    const retried = errors[0]!.retry() as ReturnType<typeof overlay.change>;
    expect(overlay.item(task())).toEqual(task({ done: true }));
    expect(await retried.done).toBe("saved");
    expect(calls).toBe(2);
  });

  it("an older change that fails never takes back a newer choice on the same item", async () => {
    const { overlay, errors } = setup();
    const first = deferred<void>();
    const order: string[] = [];
    const older = overlay.change("a", { done: true, title: "Older" }, async () => {
      order.push("older");
      await first.promise;
    });
    const newer = overlay.change("a", { done: false }, async () => {
      order.push("newer");
    });
    expect(overlay.item(task({ done: true }))).toEqual(task({ done: false, title: "Older" }));
    await flush();
    // Changes to one item reach the server in the order the person made them.
    expect(order).toEqual(["older"]);
    first.reject(new Error("conflict"));
    expect(await older.done).toBe("failed");
    // The title belonged to the failed change only; done belongs to the newer one.
    expect(overlay.item(task({ done: true }))).toEqual(task({ done: false }));
    expect(await newer.done).toBe("saved");
    expect(order).toEqual(["older", "newer"]);
    expect(errors).toHaveLength(1);
  });

  it("a newer change that fails or is cancelled shows the earlier accepted value again, not the stale snapshot", async () => {
    const { overlay, errors } = setup();
    expect(await overlay.change("a", { done: true }, async () => {}).done).toBe("saved");
    // The refetch has not arrived: the snapshot still says not done.
    const failing = overlay.change("a", { done: false, title: "Newer" }, async () => {
      throw new Error("refused");
    });
    expect(overlay.item(task())).toEqual(task({ done: false, title: "Newer" }));
    expect(await failing.done).toBe("failed");
    expect(overlay.item(task())).toEqual(task({ done: true }));
    expect(errors).toHaveLength(1);

    const held = deferred<void>();
    const cancelled = overlay.change("a", { done: false }, () => held.promise);
    expect(overlay.item(task()).done).toBe(false);
    cancelled.cancel();
    expect(overlay.item(task()).done).toBe(true);
    held.resolve();
    expect(await cancelled.done).toBe("cancelled");
    expect(overlay.item(task()).done).toBe(true);
    // Once the snapshot confirms the accepted value, the snapshot rules again.
    expect(overlay.item(task({ done: true }))).toEqual(task({ done: true }));
    expect(overlay.item(task({ done: false, revision: 3 }))).toEqual(task({ done: false, revision: 3 }));
  });

  it("an earlier saved value beneath a running change ends when the snapshot confirms it", async () => {
    const { overlay } = setup();
    await overlay.change("a", { done: true }, async () => {}).done;
    const held = deferred<void>();
    const running = overlay.change("a", { done: false }, () => held.promise);
    // The refetch confirms the first change while the second still runs: the second still shows.
    expect(overlay.item(task({ done: true })).done).toBe(false);
    held.reject(new Error("refused"));
    expect(await running.done).toBe("failed");
    // Nothing is left beneath: the snapshot, which already confirmed the first change, shows.
    expect(overlay.item(task({ done: true })).done).toBe(true);
    expect(overlay.item(task({ done: false })).done).toBe(false);
  });

  it("cancel takes a change back without an error, also one still waiting for its turn", async () => {
    const { overlay, errors } = setup();
    const running = deferred<void>();
    let signal: AbortSignal | undefined;
    let waitingRan = false;
    const first = overlay.change("a", { done: true }, (abort) => {
      signal = abort;
      return running.promise;
    });
    const waiting = overlay.change("a", { title: "Later" }, async () => {
      waitingRan = true;
    });
    waiting.cancel();
    first.cancel();
    expect(signal?.aborted).toBe(true);
    expect(overlay.item(task())).toEqual(task());
    expect(overlay.pending("a")).toBe(false);
    running.resolve();
    expect(await first.done).toBe("cancelled");
    expect(await waiting.done).toBe("cancelled");
    expect(waitingRan).toBe(false);
    expect(errors).toEqual([]);
    // After the answer, cancel changes nothing.
    const saved = overlay.change("a", { done: true }, async () => {});
    expect(await saved.done).toBe("saved");
    saved.cancel();
    expect(overlay.item(task())).toEqual(task({ done: true }));
  });

  it("a saved change that no snapshot confirms ends after its lifetime", async () => {
    const { overlay, advance } = setup({ ttlMs: 5_000 });
    expect(await overlay.change("a", { done: true }, async () => {}).done).toBe("saved");
    advance(4_999);
    expect(overlay.item(task()).done).toBe(true);
    advance(1);
    expect(overlay.item(task()).done).toBe(false);
  });

  it("the server's answer replaces the patch, and its revision ends the change", async () => {
    const { overlay } = setup({ revision: true });
    const change = overlay.change("a", { title: "  Spaced  " }, async () => ({ title: "Spaced", revision: 4 }));
    expect(overlay.item(task()).title).toBe("  Spaced  ");
    expect(await change.done).toBe("saved");
    expect(overlay.item(task()).title).toBe("Spaced");
    // Someone renamed it again since: the newer revision wins over the saved change.
    expect(overlay.item(task({ title: "Renamed", revision: 4 }))).toEqual(task({ title: "Renamed", revision: 4 }));
  });

  it("apply keeps the snapshot's order and items without changes", () => {
    const { overlay } = setup();
    overlay.change("b", { done: true }, () => new Promise(() => {}));
    const items = [task(), task({ id: "b" }), task({ id: "c" })];
    const shown = overlay.apply(items);
    expect(shown.map((item) => [item.id, item.done])).toEqual([
      ["a", false],
      ["b", true],
      ["c", false],
    ]);
    expect(shown[0]).toBe(items[0]!);
  });

  it("structural equality confirms arrays and plain objects", async () => {
    type Tagged = { id: string; tags: string[]; meta: { color: string } };
    const overlay = createRoot(() => optimistic.create<Tagged>({ key: (item) => item.id, onError: () => {} }));
    await overlay.change("t", { tags: ["x"], meta: { color: "red" } }, async () => {}).done;
    expect(overlay.item({ id: "t", tags: ["x"], meta: { color: "red" } })).toEqual({ id: "t", tags: ["x"], meta: { color: "red" } });
    // Confirmed above, so the next snapshot rules.
    expect(overlay.item({ id: "t", tags: [], meta: { color: "blue" } })).toEqual({ id: "t", tags: [], meta: { color: "blue" } });
  });
});
