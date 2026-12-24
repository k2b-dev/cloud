/** The sign of a file by its type, as the reader's file tiles show it. */
export const mailV2FileIcon = (contentType: string, name: string): string => {
  if (contentType === "application/pdf" || name.toLowerCase().endsWith(".pdf")) return "file-type-pdf";
  if (contentType.startsWith("image/")) return "photo";
  if (contentType.startsWith("text/")) return "file-text";
  return "file";
};

/** A file's size in KB below a megabyte, otherwise in MB with one decimal, in the reader's language. */
export const mailV2FileSize = (bytes: number, locale: string): string =>
  bytes < 1024 * 1024
    ? `${new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(Math.max(1, Math.round(bytes / 1024)))} KB`
    : `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(bytes / (1024 * 1024))} MB`;
