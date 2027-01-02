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
export const plainObject = (value: unknown): value is Record<string, unknown> =>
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
