import { expect, test } from "bun:test";
import { CODE_REQUEST_LIMITS } from "@k2b/cloud/code";
import { CODE_FRAME_LIMITS, CodeFrameMessageSchema, frameRate, resolveFrameTarget } from "./frame-bridge";

const origin = "https://cloud.example";
const target = (url: string) => resolveFrameTarget("c_page", origin, url);

test("an address of this Code is an own route; another site needs the viewer's yes; everything else leads nowhere", () => {
  expect(target(`${origin}/code/c_page/`)).toEqual({ kind: "own", url: "/code/c_page/" });
  expect(target(`${origin}/code/c_page/orders?status=open#top`)).toEqual({ kind: "own", url: "/code/c_page/orders?status=open" });
  expect(target("https://example.com/report?q=1")).toEqual({ kind: "external", url: "https://example.com/report?q=1" });
  for (const url of [
    `${origin}/code/c_other/receive`,
    `${origin}/code/c_pageX/x`,
    `${origin}/admin`,
    `${origin}/app/assistant/panel`,
    `${origin}/code/c_page/a/%2e%2e/%2e%2e/x`,
    `${origin}/code/c_page/a%2Fb`,
    "http://example.com/",
    "javascript:alert(1)",
    "data:text/html,x",
    "mailto:someone@example.com",
    "https://user:secret@example.com/",
    "not a url",
    `${origin}/code/c_page/${"a".repeat(CODE_FRAME_LIMITS.urlBytes)}`,
  ])
    expect(target(url)).toBeNull();
});

test("every message is checked against the contract: shape, kind, sizes and extra fields", () => {
  const fetchMessage = {
    type: "fetch",
    id: 1,
    url: `${origin}/code/c_page/x`,
    method: "POST",
    contentType: "application/json",
    body: "{}",
  };
  const valid = [
    { type: "ready" },
    { type: "height", px: 640 },
    fetchMessage,
    { type: "abort", id: 1 },
    { type: "navigate", url: `${origin}/code/c_page/`, method: "GET", contentType: "text/plain", body: "" },
    { type: "confirm", id: 2, text: "Sure?" },
    { type: "alert", text: "Saved" },
    { type: "unconfirmed" },
  ];
  for (const message of valid) expect(CodeFrameMessageSchema.safeParse(message).success).toBe(true);
  const invalid = [
    null,
    "ready",
    { type: "toast", text: "x", tone: "ok" },
    { type: "download", rows: [], format: "csv", name: "x" },
    { type: "ready", extra: true },
    { type: "height", px: Number.NaN },
    { type: "height", px: CODE_FRAME_LIMITS.heightPx + 1 },
    { ...fetchMessage, method: "TRACE" },
    { ...fetchMessage, contentType: "multipart/form-data" },
    { ...fetchMessage, body: "x".repeat(CODE_FRAME_LIMITS.requestBytes + 1) },
    { ...fetchMessage, id: 1.5 },
    { type: "confirm", id: 2, text: "x".repeat(CODE_FRAME_LIMITS.questionChars + 1) },
    { type: "confirm", text: "Sure?" },
    { type: "alert", text: "x", tone: "bad" },
    { type: "unconfirmed", text: "x" },
    { ...fetchMessage, headers: { Cookie: "x" } },
    { type: "navigate", url: "x".repeat(CODE_FRAME_LIMITS.urlBytes + 1), method: "GET", contentType: "text/plain", body: "" },
  ];
  for (const message of invalid) expect(CodeFrameMessageSchema.safeParse(message).success).toBe(false);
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

test("the proxy bounds requests exactly as hosting does", () => {
  expect(CODE_FRAME_LIMITS.urlBytes).toBe(CODE_REQUEST_LIMITS.urlBytes + 256);
  expect(CODE_FRAME_LIMITS.requestBytes).toBe(CODE_REQUEST_LIMITS.bodyBytes);
  expect(CODE_FRAME_LIMITS.uploadBytes).toBe(CODE_REQUEST_LIMITS.uploadBytes);
  expect(CODE_FRAME_LIMITS.answerBytes).toBe(4 * CODE_REQUEST_LIMITS.responseBytes);
});
