import { z } from "zod";

// nessi 0.15 deep-merges extraBody last. Reserve identity/content, tool/loop
// control, structured output, and profile-owned generation settings across all
// adapters so an escape hatch cannot replace Cloud's request or quota budget.
export const AI_RESERVED_EXTRA_BODY_KEYS = [
  "model",
  "models",
  "route",
  "messages",
  "system",
  "contents",
  "systemInstruction",
  "tools",
  "tool_choice",
  "toolConfig",
  "parallel_tool_calls",
  "stream",
  "stream_options",
  "response_format",
  "structured_outputs",
  "format",
  "temperature",
  "n",
  "max_tokens",
  "max_completion_tokens",
  "reasoning_effort",
  "reasoning",
] as const;
const keyName = (key: string) => key.replace(/_/g, "").toLowerCase();
const reserved = new Set(AI_RESERVED_EXTRA_BODY_KEYS.map(keyName));
const unsafeKeys = new Set(["__proto__", "constructor", "prototype"]);
const nestedReserved = new Map<string, ReadonlySet<string>>([
  [
    keyName("generationConfig"),
    new Set(["responseSchema", "responseJsonSchema", "responseMimeType", "temperature", "maxOutputTokens", "candidateCount"].map(keyName)),
  ],
  [keyName("output_config"), new Set(["format"].map(keyName))],
  [keyName("options"), new Set(["temperature", "num_predict"].map(keyName))],
]);
const plainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null &&
  typeof value === "object" &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

export const AiReasoningEffortSchema = z.preprocess(
  (value) => (typeof value === "string" && !value.trim() ? undefined : value),
  z
    .string()
    .trim()
    .min(1)
    .max(32)
    .regex(/^[a-z0-9_-]+$/)
    .optional(),
);

/** One place in extra parameters the server refuses, and what about it. */
export type AiExtraBodyIssue = {
  path: string[];
  problem: "size" | "json" | "unsafe" | "reserved" | "thinking" | "settings" | "object";
};
/** What the server refuses about extra parameters, so a form can name the parameter before it sends anything. */
export const aiExtraBodyIssues = (body: Record<string, unknown>): AiExtraBodyIssue[] => {
  try {
    if (new TextEncoder().encode(JSON.stringify(body)).byteLength > 8192) return [{ path: [], problem: "size" }];
  } catch {
    return [{ path: [], problem: "json" }];
  }
  const issues: AiExtraBodyIssue[] = [];
  let invalidJson = false;
  const seen = new Set<object>();
  const pending: { value: unknown; path: string[] }[] = [{ value: body, path: [] }];
  while (pending.length) {
    const entry = pending.pop()!;
    const { value, path } = entry;
    if (value === null || typeof value === "string" || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value)))
      continue;
    if (!Array.isArray(value) && !plainObject(value)) {
      invalidJson = true;
      continue;
    }
    if (seen.has(value)) continue;
    seen.add(value);
    for (const [key, child] of Object.entries(value)) {
      if (unsafeKeys.has(key)) issues.push({ path: [...path, key], problem: "unsafe" });
      pending.push({ value: child, path: [...path, key] });
    }
  }
  if (invalidJson) return [...issues, { path: [], problem: "json" }];
  for (const key of Object.keys(body)) {
    const normalizedKey = keyName(key);
    if (reserved.has(normalizedKey))
      issues.push({ path: [key], problem: normalizedKey === "reasoning" || normalizedKey === "reasoningeffort" ? "thinking" : "reserved" });
    const nested = body[key];
    const reservedChildren = nestedReserved.get(normalizedKey);
    if (reservedChildren && !plainObject(nested)) issues.push({ path: [key], problem: "object" });
    if (plainObject(nested))
      for (const child of Object.keys(nested))
        if (reservedChildren?.has(keyName(child))) issues.push({ path: [key, child], problem: "settings" });
  }
  return issues;
};
const extraBodyIssueMessages: Record<AiExtraBodyIssue["problem"], string> = {
  size: "Extra parameters exceed 8 KiB of UTF-8 JSON.",
  json: "Extra parameters must contain only JSON values.",
  unsafe: "Prototype keys are not allowed in extra parameters.",
  reserved: "This parameter is owned by Cloud; use the model profile fields instead.",
  thinking: "Use the thinking-level field (reasoningEffort) instead.",
  settings: "This parameter is owned by Cloud's generation or structured-output settings.",
  object: "This parameter must be a plain JSON object so Cloud can preserve its owned settings.",
};
export const AiExtraBodySchema = z
  .custom<Record<string, unknown>>(plainObject, "Extra parameters must be a plain JSON object.")
  .superRefine((body, ctx) => {
    if (!plainObject(body)) return;
    for (const { path, problem } of aiExtraBodyIssues(body))
      ctx.addIssue({ code: "custom", path, message: extraBodyIssueMessages[problem] });
  })
  .meta({
    type: "object",
    additionalProperties: true,
    description: "Extra provider parameters (at most 8192 bytes of UTF-8 JSON); Cloud-owned request keys are reserved.",
  });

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
