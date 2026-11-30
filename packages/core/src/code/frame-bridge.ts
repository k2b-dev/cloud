import { codeOwnPath } from "@k2b/cloud/contracts";
import { z } from "zod";

/**
 * The bounds of the `cloud` bridge between a Code page's frame and the Cloud page around it. The page runs code its
 * author wrote, so every message is untrusted input: its shape, its size and how often it comes. This module runs in
 * the browser, so it repeats hosting's request limits (`CODE_REQUEST_LIMITS`); a test keeps them equal.
 */
export const CODE_FRAME_LIMITS = Object.freeze({
  /** One URL, as hosting bounds it (`urlBytes`). */
  hrefBytes: 2048,
  /** A request body, as hosting bounds it (`bodyBytes`). */
  requestBytes: 8 * 1024,
  /** A frame answer carries the page's HTML (`responseBytes`), Cloud's head and JSON escaping. */
  answerBytes: 4 * 128 * 1024,
  /** Requests at once, and in a minute; hosting's own per-visitor limit still applies behind it. */
  concurrentRequests: 4,
  requestsPerMinute: 60,
  toastText: 300,
  toastsPerMinute: 10,
  confirmText: 500,
  confirmLabel: 40,
  downloadRows: 10_000,
  downloadColumns: 100,
  downloadBytes: 2 * 1024 * 1024,
  downloadsPerMinute: 6,
  downloadName: 80,
  eventTypes: 8,
  /** Far beyond any real page; it only stops a frame from making the Cloud page endless. */
  heightPx: 100_000,
  /** Messages a frame may send that fail the contract before Cloud stops listening to it. */
  invalidMessages: 20,
});

const tone = z.enum(["info", "ok", "warn", "bad"]);
const eventType = z
  .string()
  .max(200)
  .regex(/^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9_-]*)+$/);
const cell = z.union([z.string().max(10_000), z.number(), z.boolean(), z.null()]);
const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);

/** Every message a frame may send. Anything else is dropped and counted. */
export const CodeFrameMessageSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("ready") }),
  z.strictObject({ type: z.literal("height"), px: z.number().finite().min(0).max(CODE_FRAME_LIMITS.heightPx) }),
  z.strictObject({
    type: z.literal("fetch"),
    id,
    path: z.string().max(CODE_FRAME_LIMITS.hrefBytes),
    method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
    contentType: z.enum(["text/plain", "application/json", "application/x-www-form-urlencoded"]),
    body: z.string().max(CODE_FRAME_LIMITS.requestBytes),
    form: z.boolean(),
  }),
  z.strictObject({ type: z.literal("reload") }),
  z.strictObject({ type: z.literal("open"), href: z.string().max(CODE_FRAME_LIMITS.hrefBytes) }),
  z.strictObject({ type: z.literal("toast"), text: z.string().min(1).max(CODE_FRAME_LIMITS.toastText), tone }),
  z.strictObject({
    type: z.literal("confirm"),
    id,
    text: z.string().min(1).max(CODE_FRAME_LIMITS.confirmText),
    confirm: z.string().max(CODE_FRAME_LIMITS.confirmLabel),
    tone,
  }),
  z.strictObject({
    type: z.literal("download"),
    rows: z
      .array(
        z
          .record(z.string().max(100), cell)
          .refine((row) => Object.keys(row).length <= CODE_FRAME_LIMITS.downloadColumns, "Too many columns"),
      )
      .max(CODE_FRAME_LIMITS.downloadRows),
    format: z.enum(["csv", "json"]),
    name: z.string().max(200),
  }),
  z.strictObject({ type: z.literal("on"), types: z.array(eventType).max(CODE_FRAME_LIMITS.eventTypes) }),
]);
export type CodeFrameMessage = z.infer<typeof CodeFrameMessageSchema>;

/**
 * Whether a message is no download, or a download within its bounds: rows, columns per row and its whole size,
 * counted in one pass over the raw message before the contract parses it. Anything else is not even parsed.
 */
export function frameDownloadInBounds(message: unknown): boolean {
  if (!message || typeof message !== "object" || !("type" in message) || message.type !== "download") return true;
  const rows = "rows" in message ? message.rows : undefined;
  if (!Array.isArray(rows) || rows.length > CODE_FRAME_LIMITS.downloadRows) return false;
  let bytes = 0;
  for (const row of rows) {
    if (!row || typeof row !== "object" || Array.isArray(row)) return false;
    const keys = Object.keys(row);
    if (keys.length > CODE_FRAME_LIMITS.downloadColumns) return false;
    for (const key of keys) {
      const value: unknown = (row as Record<string, unknown>)[key];
      bytes += key.length + (typeof value === "string" ? value.length : 8);
      if (bytes > CODE_FRAME_LIMITS.downloadBytes) return false;
    }
  }
  return true;
}

export type CodeFrameTarget = { kind: "own"; url: string } | { kind: "external"; url: string };

/**
 * Where a link or `cloud.open` of the page leads. A path, absolute or relative to the current page, stays inside this
 * Code (`codeOwnPath`); an `https:` address is another site, which opens only after the viewer agrees. Every other
 * scheme (`javascript:`, `data:`, `http:`, `mailto:`) and every path outside this Code leads nowhere.
 */
export function resolveFrameTarget(codeId: string, currentPath: string, href: string): CodeFrameTarget | null {
  const target = href.trim();
  if (!target || new TextEncoder().encode(target).byteLength > CODE_FRAME_LIMITS.hrefBytes) return null;
  if (/^https:\/\//i.test(target)) {
    try {
      const url = new URL(target);
      return url.protocol === "https:" && !url.username && !url.password ? { kind: "external", url: url.href } : null;
    } catch {
      return null;
    }
  }
  if (target.startsWith("//") || /^[a-z][a-z0-9+.-]*:/i.test(target) || /[\\\u0000-\u001f\u007f]/.test(target)) return null;
  const base = `/code/${encodeURIComponent(codeId)}`;
  const current = currentPath === base || currentPath.startsWith(`${base}/`) ? currentPath.slice(base.length) || "/" : "/";
  try {
    // Relative paths resolve against the current page inside this Code, never against the Cloud's root.
    const resolved = target.startsWith("/")
      ? target.split("#", 1)[0]!
      : (() => {
          const url = new URL(target, `https://code.invalid${current}`);
          return url.pathname + url.search;
        })();
    return { kind: "own", url: codeOwnPath(codeId, resolved) };
  } catch {
    return null;
  }
}

/** A file name of letters, digits, spaces, dots, dashes and underscores, with the format's extension. */
export function frameDownloadName(name: string, format: "csv" | "json"): string {
  const base = name
    .replace(/\.(csv|json)$/i, "")
    .replace(/[^\p{L}\p{N} ._-]+/gu, "_")
    .replace(/^[.\s_]+|[.\s]+$/g, "")
    .slice(0, CODE_FRAME_LIMITS.downloadName);
  return `${base || "export"}.${format}`;
}

/**
 * The file of a download. A cell that a spreadsheet would read as a formula (`=`, `+`, `-`, `@`, tab, return) gets a
 * leading apostrophe, so opening the file never runs what the page put into it.
 */
export function frameDownloadFile(rows: readonly Record<string, string | number | boolean | null>[], format: "csv" | "json") {
  if (format === "json") return { text: JSON.stringify(rows, null, 2), mediaType: "application/json" };
  const columns: string[] = [];
  for (const row of rows)
    for (const key of Object.keys(row)) if (!columns.includes(key) && columns.length < CODE_FRAME_LIMITS.downloadColumns) columns.push(key);
  const field = (value: string | number | boolean | null | undefined) => {
    if (value === null || value === undefined) return "";
    let text = String(value);
    if (typeof value === "string" && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return /[",;\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  const lines = [columns.map(field), ...rows.map((row) => columns.map((column) => field(row[column])))].map((line) => line.join(","));
  return { text: `﻿${lines.join("\r\n")}\r\n`, mediaType: "text/csv" };
}

/** At most `limit` events in a sliding window; a refused event does not count. */
export function frameRate(limit: number, windowMs: number, now: () => number = Date.now) {
  const times: number[] = [];
  return () => {
    const at = now();
    while (times.length && times[0]! <= at - windowMs) times.shift();
    if (times.length >= limit) return false;
    times.push(at);
    return true;
  };
}
