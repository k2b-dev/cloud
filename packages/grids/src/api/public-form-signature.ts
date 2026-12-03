import { createHash } from "node:crypto";

/** What a visitor does not answer to: the values a question starts with, and when its records were touched. */
const ignored = new Set(["defaultValue", "createdAt", "updatedAt"]);

/**
 * Names everything a visitor answers to: the form's words, its questions in their order, their help, types, options and
 * rules. Two visits with the same signature see the same form.
 */
export const publicFormSignature = (parts: { form: unknown; fields: unknown; inlineTargetFields: unknown }): string =>
  createHash("sha256")
    .update(JSON.stringify(parts, (key, value: unknown) => (ignored.has(key) ? undefined : value)))
    .digest("hex");
