const MEDIA_TYPES: Record<string, string> = {
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  json: "application/json",
  yaml: "application/yaml",
  yml: "application/yaml",
  xml: "application/xml",
  html: "text/html",
  css: "text/css",
  js: "text/javascript",
  ts: "text/typescript",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  pdf: "application/pdf",
  zip: "application/zip",
  ics: "text/calendar",
  wav: "audio/wav",
  mp3: "audio/mpeg",
  mpga: "audio/mpeg",
  mpeg: "audio/mpeg",
  flac: "audio/flac",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  opus: "audio/ogg",
  m4a: "audio/mp4",
  mp4: "video/mp4",
  webm: "video/webm",
  weba: "audio/webm",
};

export const guessAiMediaType = (path: string): string => {
  const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  return MEDIA_TYPES[ext] ?? "application/octet-stream";
};

/** Image classification includes filenames when clients send a generic media type. */
export const isAiImage = (path: string, mediaType: string): boolean =>
  mediaType.startsWith("image/") || guessAiMediaType(path).startsWith("image/");

/** Browsers report ZIP with either MIME spelling, or only its filename. */
export const normalizeAiUploadMediaType = (path: string, mediaType: string): string => {
  const type = mediaType.split(";", 1)[0]?.trim().toLowerCase();
  if (type === "application/zip" || type === "application/x-zip-compressed" || guessAiMediaType(path) === "application/zip")
    return "application/zip";
  return mediaType || guessAiMediaType(path);
};

/**
 * The name under which an uploaded file is stored: one path segment of at most 160 characters. It never ends in half a
 * character, which PostgreSQL refuses in JSON, and never in a space, which a draft takes off the path of a file. In its
 * normal form before the cut, because that form can be longer.
 */
export const aiUploadFileName = (file: File): string =>
  (file.name || "upload")
    .replaceAll("/", "_")
    .replaceAll("\\", "_")
    .replaceAll("\0", "")
    .normalize("NFC")
    .slice(0, 160)
    .replace(/[\uD800-\uDBFF]$/, "")
    .trimEnd() || "upload";
