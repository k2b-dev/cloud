import { afterEach, expect, test } from "bun:test";
import { createRoot, createSignal } from "solid-js";
import { createStore } from "solid-js/store";
import { createTableDraft, type TableEditor, type TableSaveResult } from "../src/v2/table-draft";

type Row = { title: string; version: { revision: number } };
const original = (): Row => ({ title: "North", version: { revision: 1 } });
const messages = () => ({
  invalidNumber: "Number",
  invalidScale: ({ places }: { places: number }) => `Limit ${places}`,
  outOfRange: "Range",
  invalidDate: "Date",
  invalidOption: "Choice",
  conflict: "Changed",
  unknown: "Refresh",
});
const text = (save: Extract<TableEditor<Row>, { input: "text" }>["save"]): TableEditor<Row> => ({
  input: "text",
  value: (row) => row.title,
  save,
});

let dispose: () => void;
afterEach(() => dispose());

function setup(field: TableEditor<Row>, initial = original(), locale = "de-DE") {
  return createRoot((stop) => {
    dispose = stop;
    const [row, setRow] = createSignal<Row | undefined>(initial);
    const [editor, setEditor] = createSignal<TableEditor<Row> | undefined>(field);
    const [lock, setLock] = createSignal<string>();
    const draft = createTableDraft<Row>({
      row: (id) => (id === "a" ? row() : undefined),
      editor: (id) => (id === "b" ? editor() : undefined),
      readOnlyReason: lock,
      locale: () => locale,
      messages,
    });
    const open = () => draft.open("a", "b");
    return { draft, open, setRow, setEditor, setLock };
  });
}

test("one cell owns the raw text, unchanged values close without a write, and pending saves cannot overlap", async () => {
  const pending = Promise.withResolvers<TableSaveResult>();
  const writes: string[] = [];
  const { draft, open, setRow } = setup(
    text(async (_, value) => {
      writes.push(value);
      return pending.promise;
    }),
  );
  expect(draft.open("missing", "b")).toBe(false);
  expect(open()).toBe(true);
  expect(draft.active()).toEqual({ rowId: "a", columnId: "b", initial: "North" });
  draft.change("South");
  expect(open()).toBe(false);
  draft.change("North");
  expect(draft.dirty()).toBe(false);
  expect(await draft.save()).toBe(true);
  expect(draft.active()).toBeUndefined();
  expect(writes).toEqual([]);

  open();
  draft.change(" South\nEast ");
  const saving = draft.save();
  expect(draft.busy()).toBe(true);
  draft.discard();
  draft.change("ignored");
  expect(await draft.save()).toBe(false);
  expect(writes).toEqual([" South\nEast "]);
  setRow({ title: " South\nEast ", version: { revision: 2 } });
  pending.resolve();
  expect(await saving).toBe(true);
  expect(draft.active()).toBeUndefined();
  expect(draft.busy()).toBe(false);
});

test("a replacement or an in-place revision change cannot silently rebase a draft", async () => {
  const row = original();
  const writes: Row[] = [];
  const { draft, open, setRow } = setup(
    text(async (saved) => {
      writes.push(saved);
    }),
    row,
  );
  open();
  draft.change("South");
  row.version.revision++;
  expect(await draft.save()).toBe(false);
  expect(draft.problem()?.kind).toBe("conflict");
  expect(draft.raw()).toBe("South");
  draft.discard();
  open();
  draft.change("East");
  setRow({ ...row, version: { revision: 3 } });
  expect(draft.readonly()).toBe(true);
  expect(writes).toEqual([]);
  draft.discard();
  open();
  draft.change("West");
  const saving = draft.save();
  setRow(original());
  expect(await saving).toBe(true);
  expect(writes[0]?.version.revision).toBe(3);
});

test("an equal refresh is safe and the original revision stays immutable across an async save", async () => {
  const [row, update] = createStore(original());
  const writes: number[] = [];
  const { draft, open, setRow } = setup(
    text(async (saved) => {
      await Promise.resolve();
      writes.push(saved.version.revision);
    }),
    row,
  );
  open();
  draft.change("South");
  update("version", "revision", 2);
  expect(draft.problem()?.kind).toBe("conflict");
  draft.discard();
  open();
  const replacement = { ...original(), version: { revision: 2 } };
  setRow(replacement);
  draft.change("West");
  const saving = draft.save();
  update("version", "revision", 3);
  replacement.version.revision++;
  expect(await saving).toBe(true);
  expect(writes).toEqual([2]);
});

test("row and cell locks prohibit opening and preserve a copyable draft when write access ends", async () => {
  const [reason, lock] = createSignal<string | undefined>("Cell locked");
  const { draft, open, setLock } = setup({ ...text(async () => {}), readOnlyReason: reason });
  expect(open()).toBe(false);
  lock("");
  expect(open()).toBe(false);
  lock(undefined);
  setLock("Row locked");
  expect(open()).toBe(false);
  setLock(undefined);
  open();
  draft.change("Copy me");
  lock("Cell locked");
  expect(draft.problem()).toEqual({ kind: "blocked", message: "Cell locked" });
  lock(undefined);
  draft.change("ignored");
  expect(draft.raw()).toBe("Copy me");
  expect(await draft.save()).toBe(false);
});

for (const loss of ["row", "field", "write", "dispose"] as const) {
  test(`losing ${loss} during a save cancels it and ignores late replies`, async () => {
    const pending = Promise.withResolvers<TableSaveResult>();
    const signals: AbortSignal[] = [];
    const field = text(async (_, __, { signal }) => {
      signals.push(signal);
      return pending.promise;
    });
    const same = original();
    const { draft, open, setRow, setEditor, setLock } = setup(field, same);
    open();
    draft.change("Sensitive");
    const saving = draft.save();
    if (loss === "row") setRow(undefined);
    if (loss === "field") setEditor(undefined);
    if (loss === "write") setLock("Read only");
    if (loss === "dispose") dispose();
    expect(signals[0]?.aborted).toBe(true);
    expect(draft.busy()).toBe(false);
    if (loss === "write") {
      expect(draft.raw()).toBe("Sensitive");
      expect(draft.readonly()).toBe(true);
      setRow(undefined);
    }
    expect(draft.active()).toBeUndefined();
    expect(draft.raw()).toBe("");
    expect(draft.problem()).toBeUndefined();
    if (loss !== "dispose") {
      // Aborting a request cannot tell us whether the server already wrote it. Restoring the same local
      // result after a filter or permission change must not make its old revision writable again.
      setRow(same);
      setEditor(field);
      setLock(undefined);
      expect(open()).toBe(true);
      expect(draft.problem()).toEqual({ kind: "blocked", message: "Refresh" });
      expect(draft.readonly()).toBe(true);
      draft.discard();
      setRow(original());
      open();
      draft.change("New draft");
    }
    if (loss === "row") pending.resolve();
    else pending.reject(new Error("late"));
    expect(await saving).toBe(false);
    expect(draft.raw()).toBe(loss === "dispose" ? "" : "New draft");
    expect(draft.problem()).toBeUndefined();
  });
}

test("invalid requires correction, retry requires another explicit save, and conflicts block the draft", async () => {
  const writes: string[] = [];
  const { draft, open } = setup(
    text(async (_, value) => {
      writes.push(value);
      if (writes.length === 1) return { kind: "invalid", message: "Taken" };
      if (writes.length === 2) return { kind: "retry", message: "Offline" };
      return { kind: "conflict", message: "Current value is East" };
    }),
  );
  open();
  draft.change("South");
  expect(await draft.save()).toBe(false);
  expect(draft.problem()?.message).toBe("Taken");
  draft.change("South");
  expect(await draft.save()).toBe(false);
  expect(writes).toEqual(["South"]);
  draft.change("West");
  expect(await draft.save()).toBe(false);
  expect(draft.problem()?.kind).toBe("retry");
  expect(writes).toEqual(["South", "West"]);
  expect(await draft.save()).toBe(false);
  expect(draft.problem()?.message).toBe("Current value is East");
  expect(draft.readonly()).toBe(true);
  expect(await draft.save()).toBe(false);
  expect(writes).toEqual(["South", "West", "West"]);
});

test("a stale conflict cannot be shown as current or retried with the same revision", async () => {
  let writes = 0;
  const { draft, open, setRow } = setup(
    text(async () => {
      writes++;
      return { kind: "conflict", message: "Another person saved first" };
    }),
  );
  open();
  draft.change("South");
  expect(await draft.save()).toBe(false);
  expect(draft.current()).toBeUndefined();
  draft.discard();
  open();
  expect(draft.readonly()).toBe(true);
  draft.change("West");
  expect(await draft.save()).toBe(false);
  expect(writes).toBe(1);
  draft.discard();
  setRow({ title: "East", version: { revision: 2 } });
  open();
  expect(draft.raw()).toBe("East");
  expect(draft.readonly()).toBe(false);
});

test("a rejection stays blocked across discard and a temporary filter until a fresh read", async () => {
  let count = 0;
  const same = original();
  const { draft, open, setRow } = setup(
    text(async () => {
      count++;
      throw new Error("private diagnostic");
    }),
    same,
  );
  open();
  draft.change("West");
  expect(await draft.save()).toBe(false);
  expect(draft.problem()).toEqual({ kind: "blocked", message: "Refresh" });
  expect(draft.raw()).toBe("West");
  draft.discard();
  setRow(undefined);
  setRow(same);
  open();
  expect(draft.readonly()).toBe(true);
  draft.change("West");
  expect(await draft.save()).toBe(false);
  expect(count).toBe(1);
  draft.discard();
  setRow(original());
  open();
  expect(draft.readonly()).toBe(false);
});

test("localized decimals round-trip without grouping, formatting writes or domain limits", async () => {
  const writes: number[] = [];
  const { draft, open } = setup({
    input: "number",
    unit: "€",
    value: () => 1234.5,
    validate: (value, row) => (value === row.version.revision ? "Reserved" : undefined),
    save: async (_, value) => {
      writes.push(value);
    },
  });
  open();
  expect(draft.raw()).toBe("1234,5");
  draft.change("1234,500");
  expect(draft.dirty()).toBe(false);
  expect(await draft.save()).toBe(true);
  open();
  for (const raw of ["", " ", "-", "1.234", "1.234,56", "1,23,4", "0x10", "1e9", "Infinity", "9".repeat(310)]) {
    draft.change(raw);
    expect(await draft.save()).toBe(false);
    expect(draft.problem()?.message).toBe("Number");
    expect(draft.raw()).toBe(raw);
  }
  draft.change("1");
  expect(await draft.save()).toBe(false);
  expect(draft.problem()?.message).toBe("Reserved");
  draft.change("-123456789,12345");
  expect(await draft.save()).toBe(true);
  expect(writes).toEqual([-123456789.12345]);
});

test("scaled amounts keep every cent through formatting, validation and saving, including at the safe integer limit", async () => {
  const validated: number[] = [];
  const writes: number[] = [];
  const { draft, open } = setup({
    input: "number",
    scale: 2,
    value: () => Number.MAX_SAFE_INTEGER,
    validate: (value) => {
      validated.push(value);
      return undefined;
    },
    save: async (_, value) => {
      writes.push(value);
    },
  });
  expect(open()).toBe(true);
  expect(draft.raw()).toBe("90071992547409,91");
  draft.change("+090071992547409,91");
  expect(draft.dirty()).toBe(false);
  expect(await draft.save()).toBe(true);
  expect(writes).toEqual([]);
  open();
  for (const raw of ["90071992547409,92", "-90071992547409,92", "0,001", "0,010", "999999999999999999999999,01", "12.34", "0x1", ""]) {
    draft.change(raw);
    expect(await draft.save()).toBe(false);
    expect(draft.raw()).toBe(raw);
    expect(draft.problem()?.kind).toBe("invalid");
  }
  expect(validated).toEqual([]);
  for (const raw of ["-90071992547409,91", "-0,01", "5", "1,2", "0"]) {
    open();
    draft.change(raw);
    expect(await draft.save()).toBe(true);
  }
  expect(validated).toEqual([-Number.MAX_SAFE_INTEGER, -1, 500, 120, 0]);
  expect(writes).toEqual(validated);
});

test("scale zero rejects fractions and a draft cannot be reinterpreted in a different unit", async () => {
  const writes: number[] = [];
  const field = {
    input: "number",
    scale: 0,
    value: () => 10,
    save: async (_, value) => {
      writes.push(value);
    },
  } satisfies TableEditor<Row>;
  const { draft, open, setEditor } = setup(field);
  open();
  expect(draft.raw()).toBe("10");
  draft.change("11,0");
  expect(await draft.save()).toBe(false);
  expect(draft.problem()?.message).toBe("Limit 0");
  draft.change("11");
  setEditor({ ...field, scale: 2 });
  expect(draft.problem()?.kind).toBe("conflict");
  expect(draft.raw()).toBe("11");
  expect(await draft.save()).toBe(false);
  expect(writes).toEqual([]);
  draft.discard();
  open();
  expect(draft.raw()).toBe("0,10");
  draft.change("11");
  expect(await draft.save()).toBe(true);
  expect(writes).toEqual([1100]);
});

test("the smallest localized negative fraction round-trips with twelve decimal places", async () => {
  const saved: number[] = [];
  const { draft, open } = setup(
    {
      input: "number",
      scale: 12,
      value: () => -1,
      save: async (_, value) => {
        saved.push(value);
      },
    },
    original(),
    "ar-EG",
  );
  expect(open()).toBe(true);
  expect(draft.raw()).toContain("٠٫٠٠٠٠٠٠٠٠٠٠٠١");
  draft.change(draft.raw().replace("١", "٥"));
  expect(await draft.save()).toBe(true);
  expect(saved).toEqual([-5]);
});

test("nullable numbers without scale keep decimal values and do not infer zero when cleared", async () => {
  const saved: (number | null)[] = [];
  const { draft, open } = setup({
    input: "number",
    nullable: true,
    value: () => (saved.length ? (saved.at(-1) ?? null) : -1.25),
    save: async (_, value) => {
      saved.push(value);
    },
  });
  open();
  expect(draft.raw()).toBe("-1,25");
  draft.change("");
  expect(await draft.save()).toBe(true);
  open();
  expect(draft.raw()).toBe("");
  draft.change("0,545");
  expect(await draft.save()).toBe(true);
  expect(saved).toEqual([null, 0.545]);
});

test("a blank nullable number is null, distinct from zero and invalid text", async () => {
  const values: (number | null)[] = [];
  const checked: (number | null)[] = [];
  const { draft, open } = setup({
    input: "number",
    nullable: true,
    scale: 2,
    value: () => values.at(-1) ?? null,
    validate: (value) => {
      checked.push(value);
      return undefined;
    },
    save: async (_, value) => {
      values.push(value);
    },
  });
  expect(open()).toBe(true);
  expect(draft.raw()).toBe("");
  draft.change(" ");
  expect(draft.dirty()).toBe(false);
  draft.change("bogus");
  expect(draft.dirty()).toBe(true);
  expect(await draft.save()).toBe(false);
  draft.change("0");
  expect(draft.dirty()).toBe(true);
  expect(await draft.save()).toBe(true);
  expect(open()).toBe(true);
  expect(draft.raw()).toBe("0,00");
  draft.change("");
  expect(await draft.save()).toBe(true);
  expect(values).toEqual([0, null]);
  expect(checked).toEqual(values);
});

test("a date can be emptied only when the field offers Clear", async () => {
  const writes: string[] = [];
  const field = {
    input: "date",
    value: () => "2026-03-16",
    save: async (_: Row, value: string) => {
      writes.push(value);
    },
  } satisfies TableEditor<Row>;
  const { draft, open, setEditor } = setup(field);
  open();
  draft.change("");
  expect(await draft.save()).toBe(false);
  draft.discard();
  setEditor({ ...field, clearable: true });
  open();
  draft.change("2026-02-29");
  expect(await draft.save()).toBe(false);
  draft.change("");
  expect(await draft.save()).toBe(true);
  expect(writes).toEqual([""]);
});

test("a confirmed change may move the readable row out of the filter before save returns", async () => {
  const [rows, setRows] = createSignal([original()]);
  const visible = () => rows().filter((row) => row.title === "North");
  const field = text(async (row, title) => {
    setRows([{ title, version: { revision: row.version.revision + 1 } }]);
  });
  const draft = createRoot((stop) => {
    dispose = stop;
    return createTableDraft<Row>({ row: () => rows()[0], editor: () => field, locale: () => "en", messages });
  });
  expect(visible()).toHaveLength(1);
  draft.open("a", "b");
  draft.change("South");
  const saving = draft.save();
  expect(visible()).toHaveLength(0);
  expect(await saving).toBe(true);
  expect(draft.active()).toBeUndefined();
});

test("localized digits and decimal marks reach the save callback as finite numbers", async () => {
  const writes: number[] = [];
  const { draft, open } = setup(
    {
      input: "number",
      value: () => -1.5,
      save: async (_, value) => {
        writes.push(value);
      },
    },
    original(),
    "ar-EG",
  );
  open();
  expect(draft.raw()).toContain("١٫٥");
  draft.change(draft.raw().replace("٥", "٢٥"));
  expect(await draft.save()).toBe(true);
  expect(writes).toEqual([-1.25]);
});

test("calendar dates and enabled option values are checked before the write", async () => {
  const values: string[] = [];
  const field = {
    value: () => "2024-01-01",
    save: async (_: Row, value: string) => {
      values.push(value);
    },
  };
  const { draft, open, setEditor } = setup({ ...field, input: "date" });
  open();
  for (const raw of ["2024-02-30", "2025-02-29", "2024-2-29", "2024-02-29T00:00Z"]) {
    draft.change(raw);
    expect(await draft.save()).toBe(false);
    expect(draft.problem()?.message).toBe("Date");
  }
  draft.change("2024-02-29");
  expect(await draft.save()).toBe(true);
  setEditor({
    ...field,
    input: "select",
    value: () => "open",
    options: ["open", { value: "closed", label: "Zu" }, { value: "locked", label: "Locked", disabled: true }],
  });
  open();
  for (const raw of ["locked", "Zu"]) {
    draft.change(raw);
    expect(await draft.save()).toBe(false);
    expect(draft.problem()?.message).toBe("Choice");
  }
  draft.change("closed");
  expect(await draft.save()).toBe(true);
  expect(values).toEqual(["2024-02-29", "closed"]);
});
