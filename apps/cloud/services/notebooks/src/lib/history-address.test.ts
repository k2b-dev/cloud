import { expect, test } from "bun:test";
import { historyAddressOf, historyOf, historyTarget, withHistory, withoutHistory } from "./history-address";

const at = "2026-12-18T09:40:12.123Z";
const note = "/app/notebooks/book01/notes/note01";

test("the address of a version names its time beside everything else the address says", () => {
  expect(withHistory(note, at)).toBe(`${note}?history=${at}`);
  expect(withHistory(`${note}?mode=book&view=favorites#heading-a`, at)).toBe(`${note}?mode=book&view=favorites&history=${at}#heading-a`);
  expect(withHistory(`${note}?history=now`, at)).toBe(`${note}?history=${at}`);
  for (const href of [`${note}?mode=book`, `https://cloud.example${note}?view=tag&tag=a%2Fb#heading-a`])
    expect(withoutHistory(withHistory(href, at))).toBe(href);
});

test("only a note's address with a history leads to one, and only in this notebook", () => {
  expect(historyOf(`https://cloud.example${note}?mode=book&history=${at}`, "book01")).toEqual({ noteId: "note01", value: at });
  for (const href of [
    note,
    `${note}?mode=versions`,
    `/app/notebooks/book02/notes/note01?history=${at}`,
    `/app/notebooks/book01?history=${at}`,
  ])
    expect(historyOf(href, "book01")).toBeNull();
});

test("an address asks for a time, for now, or for something nobody knows a time for", () => {
  expect(historyTarget(undefined)).toBeNull();
  expect(historyTarget("now")).toEqual({ kind: "now" });
  expect(historyTarget("2026-12-18T09:40:12Z")).toEqual({ kind: "at", at: "2026-12-18T09:40:12.000Z" });
  for (const value of ["V9", "2026-13-40T09:40:12Z", "yesterday"]) expect(historyTarget(value)).toEqual({ kind: "unknown" });
});

test("only a saved version has a time in its address", () => {
  expect(historyAddressOf({ versionId: "v1", at })).toBe(at);
  expect(historyTarget(historyAddressOf({ versionId: null, at }))).toEqual({ kind: "now" });
});
