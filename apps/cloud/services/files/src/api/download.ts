import type { FileContent } from "../service/files";

type Range = { start: number; endExclusive: number };

/**
 * The part of a file that a request asks for. `null` means the whole file: no range, more than one, one this server does
 * not understand, or one for another version (`If-Range`). HTTP allows that answer for each of them.
 */
export const requestedRange = (
  headers: { range?: string; ifRange?: string },
  size: number,
  etag: string,
): Range | "unsatisfiable" | null => {
  const match = headers.range?.match(/^bytes=(\d*)-(\d*)$/);
  if (!match || (headers.ifRange !== undefined && headers.ifRange !== etag)) return null;
  const [, first = "", last = ""] = match;
  if (first === "" && last === "") return null;
  if (first === "") {
    const length = Math.min(Number(last), size);
    return length > 0 ? { start: size - length, endExclusive: size } : "unsatisfiable";
  }
  const start = Number(first);
  if (last !== "" && Number(last) < start) return null;
  if (start >= size) return "unsatisfiable";
  return { start, endExclusive: last === "" ? size : Math.min(Number(last) + 1, size) };
};

/** A download with exactly this name, also for clients that know only ASCII. RFC 8187 leaves fewer characters as they are than encodeURIComponent. */
const attachment = (name: string) => {
  const ascii = name.replace(/[^\x20-\x7e]|["\\%]/g, "_");
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
};

/**
 * The headers of every answer with bytes of a file. Whatever is in it, a browser saves it: it never shows it as a page
 * of Cloud, never guesses a type, and runs nothing in it.
 */
export const downloadHeaders = (file: Pick<FileContent, "name" | "versionId">) => ({
  "Content-Type": "application/octet-stream",
  "Content-Disposition": attachment(file.name),
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; sandbox",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "private, no-store, no-transform",
  "Accept-Ranges": "bytes",
  ETag: `"${file.versionId}"`,
});
