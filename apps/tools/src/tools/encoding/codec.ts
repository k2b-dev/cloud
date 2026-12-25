import { encoding } from "@k2b/stdlib";

export type Format = "base64" | "hex" | "base32";

export const encode = (format: Format, text: string): string => {
  const bytes = new TextEncoder().encode(text);
  return format === "base64" ? encoding.toBase64(bytes) : format === "hex" ? encoding.toHex(bytes) : encoding.toBase32(bytes);
};

/** Whether the letters can be that format. The decoders of some runtimes would skip what they do not know. */
const valid: Record<Format, (data: string) => boolean> = {
  base64: (data) => /^[A-Za-z0-9+/]*={0,2}$/.test(data) && (data.endsWith("=") ? data.length % 4 === 0 : data.length % 4 !== 1),
  hex: (data) => /^(?:[0-9a-f]{2})*$/i.test(data),
  base32: (data) => /^[a-z2-7]*=*$/i.test(data) && ![1, 3, 6].includes(data.replace(/=+$/, "").length % 8),
};

/** `format`: these are no data of the format. `binary`: they are, but what they hold is no text. */
export type Decoded = { ok: true; text: string } | { ok: false; reason: "format" | "binary" };

export const decode = (format: Format, input: string): Decoded => {
  // a pasted value often ends with a new line, and long Base64 comes wrapped into lines
  const data = format === "base64" ? input.replace(/\s+/g, "") : input.trim();
  if (!valid[format](data)) return { ok: false, reason: "format" };
  const bytes = format === "base64" ? encoding.fromBase64(data) : format === "hex" ? encoding.fromHex(data) : encoding.fromBase32(data);
  try {
    return { ok: true, text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
  } catch {
    return { ok: false, reason: "binary" };
  }
};
