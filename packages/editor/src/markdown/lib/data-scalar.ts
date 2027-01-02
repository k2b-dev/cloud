export type NamedDataScalar = string | number | boolean;

export const DATA_MAX_STRING_LENGTH = 2_000;

/** The value behind `key:` in a data block, or null when the block cannot hold it that way. */
export const parseDataScalar = (raw: string): NamedDataScalar | null => {
  const value = raw.trim();
  if (!value) return null;
  if (value === "true") return true;
  if (value === "false") return false;
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (value.startsWith('"') && value.endsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(value);
      return typeof parsed === "string" && parsed.length <= DATA_MAX_STRING_LENGTH ? parsed : null;
    } catch {
      return null;
    }
  }
  if (value.startsWith("'") && value.endsWith("'")) {
    const parsed = value.slice(1, -1).replace(/''/g, "'");
    return parsed.length <= DATA_MAX_STRING_LENGTH ? parsed : null;
  }
  if (/^[\[\]{}&*!|>@`]/.test(value)) return null;
  return value.length <= DATA_MAX_STRING_LENGTH ? value : null;
};
