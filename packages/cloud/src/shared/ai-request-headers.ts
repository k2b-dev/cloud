import { z } from "zod";
import { plainObject } from "./ai-request-options";

// A file of its own: only the server reads the headers, and every page with a chat loads the other request options.
const reservedHeaders = new Set(["content-type", "content-length", "host", "connection", "transfer-encoding"]);
// Validate with metadata-only messages: never include a submitted header value.
export const AiRequestHeadersSchema = z
  .custom<Record<string, string | null>>(plainObject, "Extra headers must be a JSON object of names to strings or null.")
  .superRefine((headers, ctx) => {
    if (!plainObject(headers)) return;
    if (Object.keys(headers).length > 32) ctx.addIssue({ code: "custom", message: "At most 32 extra headers are allowed." });
    const names = new Set<string>();
    for (const [name, value] of Object.entries(headers)) {
      const lower = name.toLowerCase();
      if (name.length > 128 || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name))
        ctx.addIssue({ code: "custom", path: [name], message: "Header names must be HTTP tokens of at most 128 characters." });
      if (names.has(lower)) ctx.addIssue({ code: "custom", path: [name], message: "Duplicate header names are case-insensitive." });
      names.add(lower);
      if (reservedHeaders.has(lower)) ctx.addIssue({ code: "custom", path: [name], message: "This HTTP header is reserved." });
      if (value !== null && (typeof value !== "string" || value.length > 4096 || /[^\t\x20-\x7E]/.test(value)))
        ctx.addIssue({
          code: "custom",
          path: [name],
          message: "Header values must be strings of at most 4096 printable ASCII characters, spaces or tabs, or null to remove.",
        });
    }
  })
  .meta({
    type: "object",
    maxProperties: 32,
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
