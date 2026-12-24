import { codeOwnPath } from "@k2b/cloud/contracts";
import { z } from "zod";

/**
 * The bounds of the proxy between a Code page's frame and the Cloud page around it. The page runs code its author
 * wrote, so every message is untrusted input: its shape, its size and how often it comes. This module runs in the
 * browser, so it repeats hosting's request limits (`CODE_REQUEST_LIMITS`); a test keeps them equal.
 */
export const CODE_FRAME_LIMITS = Object.freeze({
  /** One URL, as hosting bounds it (`urlBytes`), with room for the origin in front of the path. */
  urlBytes: 2048 + 256,
  /** A request body, as hosting bounds it (`bodyBytes`). */
  requestBytes: 8 * 1024,
  uploadBytes: 8 * 1024 * 1024,
  /** A frame answer carries the page's HTML (`responseBytes`), Cloud's head and JSON escaping. */
  answerBytes: 4 * 128 * 1024,
  /** Requests at once, and in a minute; hosting's own per-visitor limit still applies behind it. */
  concurrentRequests: 4,
  requestsPerMinute: 60,
  /** Notices Cloud draws about the page's failed navigations, in a minute. */
  noticesPerMinute: 10,
  /** Far beyond any real page; it only stops a frame from making the Cloud page endless. */
  heightPx: 100_000,
  /** The characters of a page's `confirm()` question or `alert()` text that Cloud shows. */
  questionChars: 1000,
  /** Messages a frame may send that fail the contract before Cloud stops listening to it. */
  invalidMessages: 20,
});

const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const request = {
  url: z.string().max(CODE_FRAME_LIMITS.urlBytes),
  method: z.enum(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]),
  contentType: z.enum(["text/plain", "application/json", "application/x-www-form-urlencoded"]),
  body: z.string().max(CODE_FRAME_LIMITS.requestBytes),
};

/** Every message a frame may send. Anything else is dropped and counted. */
export const CodeFrameMessageSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("ready") }),
  z.strictObject({ type: z.literal("height"), px: z.number().finite().min(0).max(CODE_FRAME_LIMITS.heightPx) }),
  /** The page's `fetch`: its answer goes back to the page as it is, a page's HTML included. */
  z.strictObject({ type: z.literal("fetch"), id, ...request }),
  z.strictObject({
    type: z.literal("upload"),
    id,
    url: request.url,
    method: z.literal("POST"),
    contentType: z.literal("application/octet-stream"),
    body: z.instanceof(Blob).refine((body) => body.size > 0 && body.size <= CODE_FRAME_LIMITS.uploadBytes),
  }),
  z.strictObject({ type: z.literal("abort"), id }),
  /** A link, a form or `form.submit()`: the answer becomes the frame's next page, or a file to save. */
  z.strictObject({ type: z.literal("navigate"), ...request }),
  /** The page's `confirm()`: Cloud asks in its own dialog and answers true or false. */
  z.strictObject({ type: z.literal("confirm"), id, text: z.string().max(CODE_FRAME_LIMITS.questionChars) }),
  /** The page changed what a confirmed click or submit sends: Cloud sends nothing and says so. */
  z.strictObject({ type: z.literal("unconfirmed") }),
  /** The page's `alert()`: a Cloud notice. */
  z.strictObject({ type: z.literal("alert"), text: z.string().max(CODE_FRAME_LIMITS.questionChars) }),
]);
export type CodeFrameMessage = z.infer<typeof CodeFrameMessageSchema>;

export type CodeFrameTarget = { kind: "own"; url: string } | { kind: "external"; url: string };

/**
 * Where an address of the page leads, resolved by the frame against its page. An address of the Cloud origin below this
 * Code is an own route (`codeOwnPath`); an `https:` address of another origin is another site, which opens only after
 * the viewer agrees. Every other address, the Cloud's other pages and other Codes included, leads nowhere.
 */
export function resolveFrameTarget(codeId: string, cloudOrigin: string, url: string): CodeFrameTarget | null {
  if (!url || new TextEncoder().encode(url).byteLength > CODE_FRAME_LIMITS.urlBytes || !URL.canParse(url)) return null;
  const address = new URL(url);
  if (address.username || address.password) return null;
  if (address.origin !== cloudOrigin) return address.protocol === "https:" ? { kind: "external", url: address.href } : null;
  const base = `/code/${encodeURIComponent(codeId)}`;
  if (address.pathname !== base && !address.pathname.startsWith(`${base}/`)) return null;
  try {
    return { kind: "own", url: codeOwnPath(codeId, address.pathname + address.search) };
  } catch {
    return null;
  }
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
