import { describe, expect, test } from "bun:test";
import type { Table } from "../../../engine/model";
import { recordsGate, refreshReason } from "../_frame/base-live";
import { latestSave } from "../config/latest-save";
import type { V2Display } from "./view-model";
import { movedValues } from "./view-records";
import { dayStart, momentOf, weekOf, weekWindow } from "./week";

const slots: Table = {
  name: "termine",
  label: "Termine",
  fields: [
    { name: "beginn", label: "Beginn", type: "date", time: true },
    { name: "ende", label: "Ende", type: "date", time: true },
    { name: "tag", label: "Tag", type: "date" },
  ],
  rules: {},
};
const display = (start: string, end: string | null): V2Display => ({
  title: null,
  facts: [],
  tiles: { picture: null, fields: [], choice: null, sum: null },
  calendar: { start, end, color: null },
});

describe("a moved calendar entry", () => {
  test("writes moments to the second and days in the person's zone, as the engine stores them", () => {
    const next = { start: new Date("2026-12-01T08:30:00.000Z"), end: new Date("2026-12-01T23:30:00.250Z") };
    expect(movedValues(slots, display("beginn", "ende"), next, "Europe/Berlin")).toEqual({
      beginn: "2026-12-01T08:30:00Z",
      ende: "2026-12-01T23:30:00Z",
    });
    // a day field takes the day in Berlin: 23:30 UTC is already the next day there
    expect(movedValues(slots, display("tag", null), { start: next.end, end: next.end }, "Europe/Berlin")).toEqual({ tag: "2026-12-02" });
    expect(momentOf(new Date("2026-12-01T08:30:00.999Z"))).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  });
});

describe("a calendar's week", () => {
  test("runs Monday to Monday in the person's zone, also over a change of the clocks", () => {
    expect(weekOf("2026-12-03")).toEqual({ start: "2026-11-30", end: "2026-12-06", after: "2026-12-07" });
    expect(dayStart("2026-11-30", "Europe/Berlin")).toBe("2026-11-29T23:00:00Z");
    expect(dayStart("2026-03-30", "Europe/Berlin")).toBe("2026-03-29T22:00:00Z");
    expect(weekWindow(slots, "beginn", weekOf("2026-03-29"), "Europe/Berlin")).toEqual({
      field: "beginn",
      from: "2026-03-22T23:00:00Z",
      until: "2026-03-29T22:00:00Z",
    });
    expect(weekWindow(slots, "tag", weekOf("2026-12-03"), "Europe/Berlin")).toEqual({
      field: "tag",
      from: "2026-11-30",
      until: "2026-12-07",
    });
  });
});

describe("a view's live changes", () => {
  const saved = { type: "v2.record.saved", table: "termine", record: 1, revision: 2 } as const;
  test("records of its table refresh what shows; the fields or a restore read the page again", () => {
    expect(refreshReason([saved], { records: "termine" })).toBe("records");
    expect(refreshReason([{ ...saved, type: "v2.record.deleted" }], { records: "termine" })).toBe("records");
    expect(refreshReason([{ ...saved, table: "kunden" }], { records: "termine" })).toBeUndefined();
    expect(refreshReason([saved], {})).toBeUndefined();
    expect(refreshReason([saved, { type: "v2.schema.changed", version: 3 }], { records: "termine", schemaChanges: true })).toBe("schema");
    expect(refreshReason([{ type: "v2.schema.changed", version: 3 }], { records: "termine" })).toBeUndefined();
    expect(refreshReason([saved, { type: "v2.base.restored", version: 4 }], { records: "termine" })).toBe("restore");
  });
});

describe("the display's saves", () => {
  test("run one at a time and end with the newest, also when an older answer comes late", async () => {
    const written: string[] = [];
    const answers: (() => void)[] = [];
    const save = latestSave(async (value: string) => {
      written.push(value);
      await new Promise<void>((resolve) => answers.push(resolve));
    });
    const first = save("a");
    void save("b");
    const last = save("c");
    // "a" is still running: neither "b" nor "c" starts before its answer
    expect(written).toEqual(["a"]);
    answers.shift()?.();
    // the next save starts within a few turns of the microtask queue, no timer involved
    for (let turn = 0; turn < 10; turn++) await Promise.resolve();
    // only the newest of those that waited is saved
    expect(written).toEqual(["a", "c"]);
    answers.shift()?.();
    await Promise.all([first, last]);
    expect(written).toEqual(["a", "c"]);
  });
});

describe("a burst of record changes", () => {
  const signal = new AbortController().signal;
  test("reads again at most twice, however many batches the live client hands over one after another", async () => {
    let reads = 0;
    let arrive = () => {};
    // the burst's other events arrive while the first batch gathers, as on a busy base
    const gate = recordsGate(
      async () => {
        reads++;
      },
      async () => arrive(),
    );
    const batches: number[][] = [];
    const receive = (count: number) => {
      for (let n = 0; n < count; n += 100) batches.push(Array.from({ length: Math.min(100, count - n) }, () => gate.receive()));
    };
    receive(100);
    arrive = () => {
      receive(900);
      arrive = () => {};
    };
    // the live client: one batch after the other, each awaited before the next
    for (let index = 0; index < batches.length; index++) await gate.apply(Math.max(...batches[index]!), signal);
    expect(batches).toHaveLength(10);
    expect(reads).toBe(1);
    // a change that arrives after the read began is read once more
    receive(1);
    await gate.apply(Math.max(...batches.at(-1)!), signal);
    expect(reads).toBe(2);
  });

  test("a screen that leaves while the burst gathers reads nothing", async () => {
    const left = new AbortController();
    let reads = 0;
    const gate = recordsGate(
      async () => {
        reads++;
      },
      async () => left.abort(),
    );
    await gate.apply(gate.receive(), left.signal);
    expect(reads).toBe(0);
  });

  test("a failed read covers nothing: the next batch reads again", async () => {
    let fail = true;
    let reads = 0;
    const gate = recordsGate(
      async () => {
        reads++;
        if (fail) throw new Error("base unavailable");
      },
      async () => {},
    );
    const first = gate.receive();
    await expect(gate.apply(first, signal)).rejects.toThrow("base unavailable");
    fail = false;
    await gate.apply(first, signal);
    expect(reads).toBe(2);
  });
});
