import { z } from "zod";
import { plainObject } from "./ai-request-options";

// A file of its own: only the server and the settings of a provider read the headers, and every page with a chat loads the
// other request options.
const reservedHeaders = new Set(["content-type", "content-length", "host", "connection", "transfer-encoding"]);
/** One header the server refuses: which one, where it stands among them, and what about it. Never holds the submitted value. */
export type AiRequestHeaderIssue = { name: string; at: number; problem: "name" | "duplicate" | "reserved" | "value" | "count" };
/** The most extra headers a provider has, and the most one request changes. */
export const AI_REQUEST_HEADERS_MAX = 32;
/** The headers of a request the server refuses, so a form can mark them before it sends anything. */
export const aiRequestHeaderIssues = (headers: readonly (readonly [name: string, value: unknown])[]): AiRequestHeaderIssue[] => {
  const names = new Set<string>();
  return headers.flatMap(([name, value], at) => {
    const lower = name.toLowerCase();
    const problems: AiRequestHeaderIssue["problem"][] = [];
    if (name.length > 128 || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)) problems.push("name");
    if (names.has(lower)) problems.push("duplicate");
    names.add(lower);
    if (reservedHeaders.has(lower)) problems.push("reserved");
    if (value !== null && (typeof value !== "string" || value.length > 4096 || /[^\t\x20-\x7E]/.test(value))) problems.push("value");
    if (at >= AI_REQUEST_HEADERS_MAX) problems.push("count");
    return problems.map((problem) => ({ name, at, problem }));
  });
};
const headerIssueMessages: Record<AiRequestHeaderIssue["problem"], string> = {
  name: "Header names must be HTTP tokens of at most 128 characters.",
  duplicate: "Duplicate header names are case-insensitive.",
  reserved: "This HTTP header is reserved.",
  value: "Header values must be strings of at most 4096 printable ASCII characters, spaces or tabs, or null to remove.",
  count: `At most ${AI_REQUEST_HEADERS_MAX} extra headers are allowed.`,
};
// Validate with metadata-only messages: never include a submitted header value.
export const AiRequestHeadersSchema = z
  .custom<Record<string, string | null>>(plainObject, "Extra headers must be a JSON object of names to strings or null.")
  .superRefine((headers, ctx) => {
    if (!plainObject(headers)) return;
    for (const { name, problem } of aiRequestHeaderIssues(Object.entries(headers)))
      ctx.addIssue({ code: "custom", path: [name], message: headerIssueMessages[problem] });
  })
  .meta({
    type: "object",
    maxProperties: AI_REQUEST_HEADERS_MAX,
    propertyNames: { type: "string", maxLength: 128, pattern: "^[!#$%&'*+.^_`|~0-9A-Za-z-]+$" },
    additionalProperties: { anyOf: [{ type: "string", maxLength: 4096, pattern: "^[\\t\\x20-\\x7E]*$" }, { type: "null" }] },
    writeOnly: true,
  });

export const AI_REQUEST_HEADERS_PROVIDER_ERROR = "Extra headers are only supported for vLLM and OpenAI-compatible endpoints.";
export const providerSupportsRequestHeaders = (provider: string): boolean => provider === "vllm" || provider === "openai-compatible";

/** Case-insensitive PATCH. Canonical Authorization avoids duplicate casing in nessi's Bearer overwrite. */
export const patchAiRequestHeaders = (current: Record<string, string>, patch: Record<string, string | null>): Record<string, string> => {
  AiRequestHeadersSchema.parse(patch);
  const result: Record<string, string> = Object.fromEntries(Object.entries(current));
  for (const [name, value] of Object.entries(patch)) {
    for (const stored of Object.keys(result)) if (stored.toLowerCase() === name.toLowerCase()) delete result[stored];
    if (value !== null)
      Object.defineProperty(result, name.toLowerCase() === "authorization" ? "Authorization" : name, {
        value,
        enumerable: true,
        configurable: true,
        writable: true,
      });
  }
  AiRequestHeadersSchema.parse(result);
  return result;
};
