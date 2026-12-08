import { afterEach, beforeEach, expect, test } from "bun:test";
import { clearUserSessionStorage, watchUserSignOut } from "./user-storage";

const originals = {
  sessionStorage: Object.getOwnPropertyDescriptor(globalThis, "sessionStorage"),
  window: Object.getOwnPropertyDescriptor(globalThis, "window"),
};
let values = new Map<string, string>();
beforeEach(() => {
  values = new Map([
    ["cloud:user:ada:grids.form-attempt:frm_test", "Ada's answers"],
    ["cloud:user:ada:mail:draft", "Ada's draft"],
    ["cloud:user:ben:grids.form-attempt:frm_test", "Ben's answers"],
    ["grids.form-attempt:frm_test", "an anonymous visitor's answers"],
  ]);
  const storage: Storage = {
    get length() {
      return values.size;
    },
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
    clear: () => values.clear(),
    key: (index) => [...values.keys()][index] ?? null,
  };
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: storage });
  Object.defineProperty(globalThis, "window", { configurable: true, value: new EventTarget() });
});
afterEach(() => {
  for (const [name, original] of Object.entries(originals))
    if (original) Object.defineProperty(globalThis, name, original);
    else Reflect.deleteProperty(globalThis, name);
});

const remaining = () => [...values.keys()].sort();

test("the account's tab entries go, every other one stays", () => {
  clearUserSessionStorage("ada");
  expect(remaining()).toEqual(["cloud:user:ben:grids.form-attempt:frm_test", "grids.form-attempt:frm_test"]);
});

test("a sign-out in another tab clears the account's entries in this one, until the page stops watching", () => {
  const stop = watchUserSignOut();
  const storage = (key: string | null) => window.dispatchEvent(Object.assign(new Event("storage"), { key }));
  storage("cloud:user:ada:mail:draft");
  storage(null);
  expect(values.size).toBe(4);
  storage("cloud:user-epoch:ada");
  expect(remaining()).toEqual(["cloud:user:ben:grids.form-attempt:frm_test", "grids.form-attempt:frm_test"]);
  stop();
  storage("cloud:user-epoch:ben");
  expect(values.has("cloud:user:ben:grids.form-attempt:frm_test")).toBe(true);
});
