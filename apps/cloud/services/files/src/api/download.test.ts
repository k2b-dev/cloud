import { expect, test } from "bun:test";
import { downloadHeaders, requestedRange } from "./download";

const etag = '"v1"';
const ask = (range: string | undefined, size = 100, ifRange?: string) => requestedRange({ range, ifRange }, size, etag);

test("reads one range of bytes and answers everything else with the whole file", () => {
  expect(ask("bytes=0-0")).toEqual({ start: 0, endExclusive: 1 });
  expect(ask("bytes=10-19")).toEqual({ start: 10, endExclusive: 20 });
  expect(ask("bytes=90-")).toEqual({ start: 90, endExclusive: 100 });
  expect(ask("bytes=90-5000")).toEqual({ start: 90, endExclusive: 100 });
  expect(ask("bytes=-10")).toEqual({ start: 90, endExclusive: 100 });
  expect(ask("bytes=-5000")).toEqual({ start: 0, endExclusive: 100 });
  for (const whole of [undefined, "", "bytes=", "bytes=-", "bytes=5-1", "bytes=0-1,5-6", "items=0-1", "bytes=a-b", "bytes=1.5-3"])
    expect(ask(whole)).toBeNull();
  for (const nothing of ["bytes=100-", "bytes=100-200", "bytes=-0"]) expect(ask(nothing)).toBe("unsatisfiable");
  for (const nothing of ["bytes=0-", "bytes=0-0", "bytes=-1"]) expect(ask(nothing, 0)).toBe("unsatisfiable");
  // Part of another version is no use to somebody who continues a download.
  expect(ask("bytes=10-19", 100, etag)).toEqual({ start: 10, endExclusive: 20 });
  expect(ask("bytes=10-19", 100, '"v0"')).toBeNull();
});

test("a name of any kind stays one header and comes back exactly", () => {
  for (const [name, ascii] of [
    ["report.txt", "report.txt"],
    ['a "quoted" name\\.txt', "a _quoted_ name_.txt"],
    ["line\r\nSet-Cookie: x=1", "line__Set-Cookie: x=1"],
    ["Übersicht 📄 100%.pdf", "_bersicht __ 100_.pdf"],
    ["it's (a) *star*.txt", "it's (a) *star*.txt"],
  ] as const) {
    const header = downloadHeaders({ name, versionId: "v1" })["Content-Disposition"];
    expect(() => new Headers({ "Content-Disposition": header })).not.toThrow();
    const match = header.match(/^attachment; filename="([^"\\]*)"; filename\*=UTF-8''([A-Za-z0-9!#$&+.^_`|~%-]*)$/);
    expect(match?.[1]).toBe(ascii);
    expect(decodeURIComponent(match?.[2] ?? "")).toBe(name);
  }
});
