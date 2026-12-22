import { afterEach, describe, expect, test } from "bun:test";
import { createRoot, createSignal } from "solid-js";
import { isServer } from "solid-js/web";
import { createTableLayout, type LayoutColumn, readTableLayout, type TableLayoutValue } from "../src/v2/table-layout";
import { createDomTestHarness } from "./dom";

const cell = (row: string) => row;
const name = { id: "name", title: "Customer name", cell, width: { min: 120, default: 200 } };
const owner = { id: "owner", title: "Owner", cell, from: 600, width: { min: 90, default: 120 } };
const state = { id: "state", title: "State", cell, drop: true, width: { fixed: 90 } };
const columns: LayoutColumn<string>[] = [name, owner, state];

describe("personal table columns", () => {
  if (isServer) {
    test.skip("runs in the browser-conditions process", () => {});
    return;
  }

  let dispose: () => void;
  let dom: ReturnType<typeof createDomTestHarness>;
  const setup = (run: () => void) => {
    dom = createDomTestHarness();
    createRoot((stop) => {
      dispose = stop;
      run();
    });
  };
  afterEach(async () => {
    dispose();
    await dom.cleanup();
  });

  test("a transient layout follows its own width and preserves explicit choices and the last visible column", () => {
    setup(() => {
      const layout = createTableLayout({ columns });
      const visible = () =>
        layout
          .columns()
          .filter((column) => layout.visible(column))
          .map((column) => column.id);
      expect(visible()).toEqual(["name", "owner", "state"]);
      layout.measure(480);
      expect(visible()).toEqual(["name", "state"]);
      expect(layout.visible(owner, 600)).toBe(true);
      layout.measure(479);
      layout.show("name", false);
      expect(visible()).toEqual(["name"]);
      layout.show("owner", true);
      layout.show("name", false);
      expect(visible()).toEqual(["owner"]);
      layout.show("owner", false);
      expect(visible()).toEqual(["owner"]);
      layout.measure(1000);
      expect(visible()).toEqual(["owner", "state"]);
      layout.show("name", true);
      expect(layout.value()).toEqual({ shown: ["owner"] });
      layout.reset();
      layout.measure(300);
      expect(visible()).toEqual(["name"]);
      expect(layout.unsaved()).toBe(false);
      expect(document.cookie).toBe("");
    });
  });

  test("controlled values only change through the owner, and column changes drop stale overrides", () => {
    setup(() => {
      const [value, setValue] = createSignal<TableLayoutValue>({ hidden: ["state"] });
      const [declared, setDeclared] = createSignal(columns);
      const updates: TableLayoutValue[] = [];
      const layout = createTableLayout({
        get columns() {
          return declared();
        },
        value,
        onChange: (next) => updates.push(next),
      });
      layout.resize(
        new Map([
          ["name", 111],
          ["owner", 193.7],
          ["state", 123],
          ["removed", 456],
        ]),
      );
      expect(updates).toEqual([{ widths: { name: 120, owner: 194 }, hidden: ["state"] }]);
      expect(layout.value()).toEqual({ hidden: ["state"] });
      setValue(updates[0]!);
      setDeclared([state, owner]);
      expect(layout.value()).toEqual({ widths: { owner: 194 }, hidden: ["state"] });
      setDeclared([{ ...state, hideable: false }, owner]);
      expect(layout.visible(state, 1)).toBe(true);
      layout.show("state", false);
      layout.show("removed", true);
      layout.resize(
        new Map([
          ["state", 140],
          ["removed", 100],
          ["owner", NaN],
        ]),
      );
      expect(updates).toHaveLength(1);
      layout.resize(new Map([["owner", null]]));
      expect(updates[1]).toEqual({});
      layout.reset();
      expect(updates[2]).toEqual({});
      expect(layout.unsaved()).toBe(false);
      expect(document.cookie).toBe("");
    });
  });

  test("returning to default removes the entry, and invalid cookie IDs remain local", () => {
    setup(() => {
      const layout = createTableLayout({ columns, key: "orders" });
      layout.resize(new Map([["name", 230]]));
      expect(readTableLayout(document.cookie, "orders")).toEqual({ widths: { name: 230 } });
      layout.resize(new Map([["name", 200]]));
      expect(readTableLayout(document.cookie, "orders")).toBeUndefined();
      expect(layout.unsaved()).toBe(false);
      // Check a retained sibling, independent of when the DOM implementation expires a deleted cookie.
      createTableLayout({ columns, key: "stock" }).resize(new Map([["owner", 150]]));
      const before = document.cookie;
      const invalid = createTableLayout({ columns: [name, { ...owner, id: "invalid id" }], key: "orders" });
      invalid.show("invalid id", true);
      expect(invalid.value()).toEqual({ shown: ["invalid id"] });
      expect(invalid.unsaved()).toBe(true);
      expect(document.cookie).toBe(before);
    });
  });

  test("the first client render uses only initial, writes merge valid siblings, and reset clears stale columns too", () => {
    setup(() => {
      const saved = { orders: { hidden: ["owner"] }, other: { shown: ["state"] }, bad: { text: "private" } };
      document.cookie = `k2_table_layouts=${encodeURIComponent(JSON.stringify(saved))}; path=/`;
      const layout = createTableLayout({ columns, key: "orders", initial: { hidden: ["state"] } });
      expect(layout.value()).toEqual({ hidden: ["state"] });
      layout.resize(
        new Map([
          ["name", 230],
          ["owner", 120],
        ]),
      );
      expect(layout.unsaved()).toBe(false);
      expect(readTableLayout(document.cookie, "orders")).toEqual({ widths: { name: 230 }, hidden: ["state"] });
      expect(readTableLayout(document.cookie, "other")).toEqual(saved.other);
      expect(decodeURIComponent(document.cookie)).not.toContain("private");
      expect(decodeURIComponent(document.cookie)).not.toContain(name.title);
      layout.resize(new Map([["name", null]]));
      layout.show("state", true);
      expect(readTableLayout(document.cookie, "orders")).toEqual({ shown: ["state"] });
      const changed = createTableLayout({ columns: [name], key: "orders", initial: readTableLayout(document.cookie, "orders") });
      expect(changed.value()).toEqual({});
      changed.reset();
      expect(readTableLayout(document.cookie, "orders")).toBeUndefined();
      expect(readTableLayout(document.cookie, "other")).toEqual(saved.other);
      createTableLayout({ columns, key: "other" }).reset();
      expect(readTableLayout(document.cookie, "other")).toBeUndefined();
    });
  });

  test("a full shared cookie keeps the previous table and the local edit until a retry fits", () => {
    setup(() => {
      const wide = Array.from({ length: 20 }, (_, i) => ({ ...name, id: `${"x".repeat(50)}${i}` }));
      const changes = new Map(wide.map(({ id }) => [id, 250]));
      const first = createTableLayout({ columns: wide, key: "first" });
      const second = createTableLayout({ columns: wide, key: "second" });
      first.resize(changes);
      expect(first.unsaved()).toBe(false);
      const before = document.cookie;
      second.resize(changes);
      expect(second.unsaved()).toBe(true);
      expect(second.value()).toEqual(first.value());
      expect(document.cookie).toBe(before);
      first.reset();
      second.retry();
      expect(second.unsaved()).toBe(false);
      expect(readTableLayout(document.cookie, "second")).toEqual(second.value());
    });
  });

  test("silent and throwing cookie failures keep edits usable and retryable", () => {
    setup(() => {
      const layout = createTableLayout({ columns, key: "orders" });
      Object.defineProperty(document, "cookie", { configurable: true, get: () => "", set: () => {} });
      layout.show("state", false);
      expect(layout.unsaved()).toBe(true);
      expect(layout.visible(state)).toBe(false);
      Object.defineProperty(document, "cookie", {
        configurable: true,
        get: () => {
          throw new Error("blocked");
        },
      });
      layout.resize(new Map([["name", 240]]));
      expect(layout.unsaved()).toBe(true);
      Reflect.deleteProperty(document, "cookie");
      layout.retry();
      expect(layout.unsaved()).toBe(false);
      expect(readTableLayout(document.cookie, "orders")).toEqual({ hidden: ["state"], widths: { name: 240 } });
      layout.resize(new Map([["name", 200]]));
      layout.show("state", false);
      expect(readTableLayout(document.cookie, "orders")).toEqual({ hidden: ["state"] });
      layout.reset();
      expect(readTableLayout(document.cookie, "orders")).toBeUndefined();
    });
  });
});
