import { describe, expect, test } from "bun:test";
import type { PublicRecordHistoryEntry } from "../../../api/public-audit";
import type { PublicField } from "../../../api/public-dto";
import { field } from "../table/database-table.fixture-data";
import { columnSum, daysUntil, historySentence, neighbours, nextOption, recordFacts, recordProblem, timeline } from "./record-page-model";

const NOW = new Date("2026-11-25T09:00:00.000Z");
const states = {
  options: [
    { id: "open", label: "Offen" },
    { id: "parts", label: "Wartet auf Teile", color: "#f97316" },
    { id: "done", label: "Abgeholt" },
  ],
};
const fields: PublicField[] = [
  field({ id: "nr", name: "Nr.", type: "id" }),
  field({ id: "title", name: "Auftrag", type: "text", presentable: true }),
  field({ id: "customer", name: "Kunde", type: "text" }),
  field({ id: "mechanic", name: "Monteur", type: "principal" }),
  field({ id: "amount", name: "Betrag", type: "number", config: { unit: "EUR" } }),
  field({ id: "created", name: "Angelegt", type: "created_at" }),
  field({ id: "due", name: "Fällig", type: "date" }),
  field({ id: "status", name: "Status", type: "select", config: states }),
];

describe("the record page model", () => {
  test("the head's four facts: state, due day, amount, person, never the title", () => {
    expect(recordFacts(fields, "title").map((fact) => `${fact.kind}:${fact.field.id}`)).toEqual([
      "status:status",
      "due:due",
      "amount:amount",
      "person:mechanic",
    ]);
  });

  test("a table without those kinds fills the four with its next one-line fields, never a system date", () => {
    const plain = [
      fields[1]!,
      fields[2]!,
      fields[5]!,
      field({ id: "phone", name: "Telefon", type: "text" }),
      field({ id: "notes", name: "Notizen", type: "longtext" }),
    ];
    expect(recordFacts(plain, "title").map((fact) => fact.field.id)).toEqual(["customer", "phone"]);
  });

  test("the follow-up is the state's next option, none after the last", () => {
    const status = fields[7]!;
    expect(nextOption(status, ["parts"])?.label).toBe("Abgeholt");
    expect(nextOption(status, "open")?.label).toBe("Wartet auf Teile");
    expect(nextOption(status, ["done"])).toBeUndefined();
    expect(nextOption(status, null)?.label).toBe("Offen");
  });

  test("days until a day count in the page's time zone", () => {
    expect(daysUntil("2026-11-30", NOW, "Europe/Berlin")).toBe(5);
    expect(daysUntil("2026-11-23", NOW, "Europe/Berlin")).toBe(-2);
    expect(daysUntil(null, NOW)).toBeUndefined();
  });

  test("the one problem: the most urgent wins, a done record is never overdue", () => {
    const due = { field: fields[6]!, value: "2026-11-23" };
    const base = { deleted: false, canResolveReview: false, now: NOW, timeZone: "Europe/Berlin" };
    expect(recordProblem({ ...base, due, done: false, missing: ["Abholung"] })).toEqual({ kind: "overdue", days: 2, field: fields[6]! });
    expect(recordProblem({ ...base, due, done: true, missing: ["Abholung"] })).toEqual({ kind: "missing", fields: ["Abholung"] });
    expect(recordProblem({ ...base, due, done: false, deleted: true })?.kind).toBe("deleted");
    expect(recordProblem({ ...base, finalizationError: "offline", deleted: true, done: false })?.kind).toBe("finalizationUnavailable");
    expect(recordProblem({ ...base, done: false })).toBeUndefined();
  });

  test("history entries read as sentences; notes and changes are one stream, newest first", () => {
    const entry = (action: string, at: string, diff: PublicRecordHistoryEntry["diff"]) =>
      ({ action, createdAt: at, diff }) as unknown as PublicRecordHistoryEntry;
    expect(historySentence(entry("updated", NOW.toISOString(), { status: { old: ["open"], new: ["parts"] } }), fields)).toMatchObject({
      kind: "set",
      field: "Status",
      value: "Wartet auf Teile",
    });
    expect(historySentence(entry("created", NOW.toISOString(), null), fields)).toEqual({ kind: "created" });
    const notes = [
      { id: "n1", createdAt: "2026-11-25T08:00:00.000Z", deletedAt: null },
      { id: "n2", createdAt: "2026-11-25T08:30:00.000Z", deletedAt: "2026-11-25T08:31:00.000Z" },
    ];
    const items = timeline(notes, [entry("created", "2026-11-24T08:00:00.000Z", null)]);
    expect(items.map((item) => item.kind)).toEqual(["note", "history"]);
  });

  test("neighbours and sums", () => {
    const list = [{ id: "a" }, { id: "b" }, { id: "c" }];
    expect(neighbours(list, "b")).toEqual({ previous: { id: "a" }, next: { id: "c" } });
    expect(neighbours(list, "x")).toEqual({});
    expect(columnSum([{ p: 24.9 }, { p: "32.50" }, { p: null }], "p")).toBeCloseTo(57.4);
    expect(columnSum([{ p: null }], "p")).toBeUndefined();
  });
});
