/** RFC 8187 leaves only attr-chars unencoded, so `'()*`, which `encodeURIComponent` keeps, are encoded too. */
const encodeExtendedValue = (value: string): string =>
  encodeURIComponent(value).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);

/**
 * The value of a `Content-Disposition` header for a file of any name: an ASCII `filename` for old programs and the exact
 * name in `filename*`. `inline` lets the browser show the file, `attachment` makes it save it.
 *
 * Every character outside printable ASCII, `"` and `\` become `_` in the plain name. Half of an emoji (a lone surrogate)
 * becomes U+FFFD. An empty name gives the bare disposition, and the browser then takes a name from the address.
 */
export const contentDisposition = (fileName: string, disposition: "inline" | "attachment"): string => {
  if (!fileName) return disposition;
  const name = fileName.toWellFormed();
  const plain = name.replace(/[^\x20-\x7e]|["\\]/g, "_");
  return `${disposition}; filename="${plain}"; filename*=UTF-8''${encodeExtendedValue(name)}`;
};
