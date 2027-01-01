/**
 * `Content-Disposition: attachment` with an ASCII `filename` for old clients and the exact UTF-8 name in `filename*`.
 * RFC 8187 allows only attr-chars unencoded, so `'()*`, which `encodeURIComponent` keeps, are encoded too.
 */
export const attachmentDisposition = (fileName: string): string => {
  const ascii = fileName.replace(/[^\x20-\x7e]|["\\]/g, "_");
  const encoded = encodeURIComponent(fileName).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
};
