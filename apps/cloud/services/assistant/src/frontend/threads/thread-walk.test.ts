import { describe, expect, test } from "bun:test";
import { keepTab, stepInWalk, stepTab, type ThreadTabs, type ThreadWalk, walkThreads } from "./thread-walk";

const list = (ids: string, { open = null as string | null, more = false, name = "all" } = {}) => ({
  list: name,
  open,
  ids: [...ids],
  more,
});
/** Opens a thread in the list and then shows each later state of the list, as the page does. */
const walk = (...states: ReturnType<typeof list>[]) => states.reduce<ThreadWalk | undefined>(walkThreads, undefined)!;
/** Every thread that the same key reaches, one press after the other. */
const reached = (from: ThreadWalk, step: 1 | -1) => {
  const out: string[] = [];
  for (let now = from, next = stepInWalk(now, step); next; next = stepInWalk(now, step)) {
    if (next === "next page") return `${out.join("")}…`;
    if (out.length > 20) throw new Error("The way never ends");
    out.push(next.id);
    now = walkThreads(now, { ...now, open: next.id });
  }
  return out.join("");
};

describe("the order of the walk", () => {
  test("it goes through the list and ends at the first and the last thread", () => {
    const at = walk(list("abcd"), list("abcd", { open: "b" }));
    expect(reached(at, 1)).toBe("cd");
    expect(reached(at, -1)).toBe("a");
    expect(stepInWalk(walk(list("")), 1)).toBeNull();
  });

  test("a thread that changes its group keeps its place as long as one is open", () => {
    const answered = walk(list("abcd"), list("abcd", { open: "a" }), list("bcda", { open: "a" }));
    expect(reached(answered, 1)).toBe("bcd");
    expect(stepInWalk(answered, -1)).toBeNull();
    // Closed and opened again, the walk has the order of the list.
    const again = [list("bcda"), list("bcda", { open: "a" })].reduce(walkThreads, answered);
    expect(stepInWalk(again, 1)).toBeNull();
    expect(reached(again, -1)).toBe("dcb");
  });

  test("a new thread comes on top, wherever the list shows it", () => {
    for (const ids of ["nabc", "anbc", "abcn"]) {
      const at = walk(list("abc"), list("abc", { open: "b" }), list(ids, { open: "b" }));
      expect(reached(at, -1), ids).toBe("an");
      expect(reached(at, 1), ids).toBe("c");
    }
  });

  test("a thread that is gone is skipped, also the open one, and keeps its place for its return", () => {
    const opened = [list("abcd"), list("abcd", { open: "b" })];
    expect(reached(walk(...opened, list("abd", { open: "b" })), 1)).toBe("d");
    const openIsGone = walk(...opened, list("acd", { open: "b" }));
    expect([reached(openIsGone, -1), reached(openIsGone, 1)]).toEqual(["a", "cd"]);
    expect(reached(walk(...opened, list("abd", { open: "b" }), list("abcd", { open: "b" })), 1)).toBe("cd");
  });

  test("the threads of the next page come at the end, and a new one that comes with them on top", () => {
    const first = [list("abc", { more: true }), list("abc", { open: "c", more: true })];
    expect(stepInWalk(walk(...first), 1)).toBe("next page");
    const loaded = walk(...first, list("nabcde", { open: "c", more: true }));
    expect(reached(loaded, 1)).toBe("de…");
    expect(reached(loaded, -1)).toBe("ban");
    expect(reached(walk(...first, list("nabcde", { open: "c", more: true }), list("nabcdef", { open: "e" })), 1)).toBe("f");
  });

  test("another filter or search is another list", () => {
    const other = walk(list("abcd"), list("abcd", { open: "b" }), list("db", { open: "b", name: "open" }));
    expect([reached(other, -1), stepInWalk(other, 1)]).toEqual(["d", null]);
  });

  test("from a thread that the list does not have, the way down leads to the first one", () => {
    for (const at of [walk(list("abc", { open: "z" })), walk(list("abc"), list("abc", { open: "z" }))]) {
      expect(stepInWalk(at, 1)).toEqual({ id: "a" });
      expect(stepInWalk(at, -1)).toBeNull();
    }
  });
});

describe("the tab that moves along", () => {
  const steps = (start: ThreadTabs, ...to: string[]) => {
    let from = start.tabs.at(-1)!;
    return to.reduce((tabs, next) => {
      const moved = stepTab(tabs, from, next);
      from = next;
      return moved;
    }, start);
  };
  const opened: ThreadTabs = { tabs: ["a"], travelling: null };

  test("the first step opens a tab, and each later one uses it again", () => {
    expect(steps(opened, "b")).toEqual({ tabs: ["a", "b"], travelling: "b" });
    expect(steps(opened, "b", "c", "d")).toEqual({ tabs: ["a", "d"], travelling: "d" });
  });

  test("a click or a letter in the thread keeps its tab, and the next step opens another one beside it", () => {
    expect(stepTab(keepTab(steps(opened, "b")), "b", "c")).toEqual({ tabs: ["a", "b", "c"], travelling: "c" });
    expect(stepTab({ tabs: ["a", "b", "x"], travelling: null }, "a", "c").tabs).toEqual(["a", "c", "b", "x"]);
  });

  test("a thread that has a tab keeps it, and the travelling tab waits for the next step", () => {
    const back = steps(opened, "b", "a");
    expect(back).toEqual({ tabs: ["a", "b"], travelling: "b" });
    expect(stepTab(back, "a", "c")).toEqual({ tabs: ["a", "c"], travelling: "c" });
  });

  test("a travelling tab that was closed is no tab any more", () => {
    expect(stepTab({ tabs: ["a"], travelling: "b" }, "a", "c")).toEqual({ tabs: ["a", "c"], travelling: "c" });
  });
});
