import { expect, test } from "bun:test";
import { createMemo, createSignal, getOwner, onCleanup } from "solid-js";
import { safeProps } from "../src/v2/safe-props";

// A prop written as a condition makes a memo on every read; read outside any owner through `safeProps`, that memo lives
// in a root that ends at once, also when the read throws, so nothing stays subscribed.
test("a conditional prop that throws outside any owner leaves no subscription behind", () => {
  expect(getOwner()).toBeNull();
  const [source, setSource] = createSignal(0);
  let runs = 0;
  let ended = 0;
  const props = {
    get value() {
      // what the read made in its root ends with that root
      onCleanup(() => ended++);
      return createMemo(() => {
        runs++;
        if (source() >= 0) throw new Error("no value");
        return source();
      })();
    },
  };
  const safe = safeProps(props);
  expect(() => safe.value).toThrow("no value");
  expect(runs).toBe(1);
  expect(ended).toBe(1);
  setSource(1);
  expect(runs).toBe(1);
});

test("a conditional prop read outside any owner keeps no memo, and each read sees the prop as it is now", () => {
  const [mode, setMode] = createSignal(true);
  let runs = 0;
  const props = {
    get label() {
      return createMemo(() => {
        runs++;
        return mode() ? "an" : "aus";
      })();
    },
  };
  const safe = safeProps(props);
  expect(safe.label).toBe("an");
  setMode(false);
  expect(runs).toBe(1);
  expect(safe.label).toBe("aus");
  expect(runs).toBe(2);
});
