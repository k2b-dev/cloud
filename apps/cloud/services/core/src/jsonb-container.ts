/** An object or a list that is stored as JSON in a string. Null for anything else, and for characters that PostgreSQL refuses. */
export function decodeContainer(encoded: string, kind: string): object | null {
  try {
    const value: unknown = JSON.parse(encoded);
    // Inspect every JSON string token, including duplicate keys/values discarded
    // by JSON.parse. Literal backslash-u text and valid surrogate pairs stay valid.
    const unsupportedText = /\u0000|[\uD800-\uDFFF]/u;
    for (const token of encoded.matchAll(/"(?:\\.|[^"\\])*"/g)) {
      if (unsupportedText.test(JSON.parse(token[0]))) return null;
    }
    if (value === null || typeof value !== "object") return null;
    return Array.isArray(value) === (kind === "array") ? value : null;
  } catch {
    return null;
  }
}
