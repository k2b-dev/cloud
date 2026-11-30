import { expect, test } from "bun:test";
import { CODE_REQUEST_LIMITS } from "@k2b/cloud/code";
import {
  CODE_FRAME_LIMITS,
  CodeFrameMessageSchema,
  frameDownloadFile,
  frameDownloadInBounds,
  frameDownloadName,
  frameRate,
  resolveFrameTarget,
} from "./frame-bridge";

const codeId = "c_page";
const here = "/code/c_page/orders/A1";
const target = (href: string) => resolveFrameTarget(codeId, here, href);

test("links and cloud.open stay inside this Code, relative to the current page", () => {
  expect(target("/")).toEqual({ kind: "own", url: "/code/c_page/" });
  expect(target("/orders?status=open#top")).toEqual({ kind: "own", url: "/code/c_page/orders?status=open" });
  expect(target("A2")).toEqual({ kind: "own", url: "/code/c_page/orders/A2" });
  expect(target("../")).toEqual({ kind: "own", url: "/code/c_page/" });
  // Climbing out of the Code ends at its root, never at the Cloud's.
  expect(target("../../../../admin")).toEqual({ kind: "own", url: "/code/c_page/admin" });
  expect(target("/code/c_page/x")).toEqual({ kind: "own", url: "/code/c_page/x" });
});

test("no link leaves this Code without the viewer: other Codes, other schemes and smuggled paths lead nowhere", () => {
  for (const href of [
    "/code/c_other/",
    "//evil.example/x",
    "\\\\evil.example",
    "javascript:alert(1)",
    " JavaScript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "http://evil.example/",
    "mailto:someone@example.com",
    "/a/%2e%2e/%2e%2e/x",
    "/a%2Fb",
    "/a\nb",
    "",
    `/${"a".repeat(CODE_FRAME_LIMITS.hrefBytes)}`,
    "https://user:secret@evil.example/",
  ])
    expect(target(href)).toBeNull();
  // Another site is only ever a request to open it, which the viewer confirms.
  expect(target("https://example.com/report?q=1")).toEqual({ kind: "external", url: "https://example.com/report?q=1" });
});

test("every message is checked against the contract: shape, kind, sizes and extra fields", () => {
  const valid = [
    { type: "ready" },
    { type: "height", px: 640 },
    {
      type: "fetch",
      id: 1,
      path: "/save",
      method: "POST",
      contentType: "application/x-www-form-urlencoded",
      body: "a=1",
      form: true,
    },
    { type: "reload" },
    { type: "open", href: "/x" },
    { type: "toast", text: "Saved", tone: "ok" },
    { type: "confirm", id: 2, text: "Delete?", confirm: "Delete", tone: "bad" },
    { type: "download", rows: [{ a: 1, b: "x", c: null, d: true }], format: "csv", name: "orders" },
    { type: "on", types: ["mail.message.received"] },
  ];
  for (const message of valid) expect(CodeFrameMessageSchema.safeParse(message).success).toBe(true);
  const invalid = [
    null,
    "ready",
    { type: "unknown" },
    { type: "ready", extra: true },
    { type: "height", px: Number.NaN },
    { type: "height", px: -1 },
    { type: "height", px: CODE_FRAME_LIMITS.heightPx + 1 },
    { ...valid[2], method: "TRACE" },
    { ...valid[2], contentType: "multipart/form-data" },
    { ...valid[2], body: "x".repeat(CODE_FRAME_LIMITS.requestBytes + 1) },
    { ...valid[2], id: 1.5 },
    { ...valid[2], headers: { Cookie: "x" } },
    { type: "toast", text: "x".repeat(CODE_FRAME_LIMITS.toastText + 1), tone: "ok" },
    { type: "toast", text: "", tone: "ok" },
    { type: "toast", text: "Hi", tone: "ai" },
    { type: "confirm", id: 3, text: "Sure?", confirm: "x".repeat(CODE_FRAME_LIMITS.confirmLabel + 1), tone: "info" },
    { type: "download", rows: [{ a: { nested: true } }], format: "csv", name: "x" },
    { type: "download", rows: [], format: "xlsx", name: "x" },
    { type: "download", rows: Array.from({ length: CODE_FRAME_LIMITS.downloadRows + 1 }, () => ({})), format: "csv", name: "x" },
    { type: "on", types: ["not an event"] },
    { type: "on", types: Array.from({ length: CODE_FRAME_LIMITS.eventTypes + 1 }, (_, i) => `app.event${i}`) },
  ];
  for (const message of invalid) expect(CodeFrameMessageSchema.safeParse(message).success).toBe(false);
});

test("a download never carries a formula a spreadsheet would run, and its name stays a plain file name", () => {
  const file = frameDownloadFile(
    [
      { name: '=HYPERLINK("https://evil.example")', total: -5, note: 'say "hi", then go' },
      { name: "@SUM(A1)", other: "+1", extra: "\tTab" },
    ],
    "csv",
  );
  expect(file.mediaType).toBe("text/csv");
  expect(file.text).toBe(
    '﻿name,total,note,other,extra\r\n"\'=HYPERLINK(""https://evil.example"")",-5,"say ""hi"", then go",,\r\n\'@SUM(A1),,,\'+1,\'\tTab\r\n',
  );
  expect(frameDownloadFile([{ a: 1 }], "json")).toEqual({ text: '[\n  {\n    "a": 1\n  }\n]', mediaType: "application/json" });
  expect(frameDownloadName("../../etc/passwd", "csv")).toBe("etc_passwd.csv");
  expect(frameDownloadName("<script>.json", "json")).toBe("script_.json");
  expect(frameDownloadName("Bestellungen März", "csv")).toBe("Bestellungen März.csv");
  expect(frameDownloadName("", "json")).toBe("export.json");
  expect(frameDownloadName("x".repeat(500), "csv")).toHaveLength(CODE_FRAME_LIMITS.downloadName + 4);
});

test("rates count only what they let through, in a sliding window", () => {
  let now = 0;
  const allow = frameRate(2, 1000, () => now);
  expect([allow(), allow(), allow()]).toEqual([true, true, false]);
  now = 999;
  expect(allow()).toBe(false);
  now = 1000;
  expect([allow(), allow(), allow()]).toEqual([true, true, false]);
});

test("the bridge bounds requests exactly as hosting does", () => {
  expect(CODE_FRAME_LIMITS.hrefBytes).toBe(CODE_REQUEST_LIMITS.urlBytes);
  expect(CODE_FRAME_LIMITS.requestBytes).toBe(CODE_REQUEST_LIMITS.bodyBytes);
  expect(CODE_FRAME_LIMITS.answerBytes).toBe(4 * CODE_REQUEST_LIMITS.responseBytes);
});

test("a download is counted before it is parsed: too many rows or columns, or too many bytes, are refused at once", () => {
  const row = (columns: number, value = "x") => Object.fromEntries(Array.from({ length: columns }, (_, i) => [`c${i}`, value]));
  expect(frameDownloadInBounds({ type: "toast", text: "x" })).toBe(true);
  expect(frameDownloadInBounds({ type: "download", rows: [row(100)] })).toBe(true);
  expect(frameDownloadInBounds({ type: "download", rows: [row(300)] })).toBe(false);
  expect(frameDownloadInBounds({ type: "download", rows: Array.from({ length: 10_001 }, () => ({})) })).toBe(false);
  expect(frameDownloadInBounds({ type: "download", rows: Array.from({ length: 3000 }, () => row(1, "x".repeat(1000))) })).toBe(false);
  expect(frameDownloadInBounds({ type: "download", rows: "x" })).toBe(false);
  expect(CodeFrameMessageSchema.safeParse({ type: "download", rows: [row(101)], format: "csv", name: "x" }).success).toBe(false);
});
