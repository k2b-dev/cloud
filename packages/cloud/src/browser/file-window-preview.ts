import { getFileViewPreviewKind } from "@k2b/ui";
import type { LightboxItem } from "@k2b/ui/v2";
import { type FileProviderCaller, type FileProviderSource, readProviderFile } from "./file-providers";
import type { WindowFile } from "./file-window-model";

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/**
 * One entry of an application as the large view shows it. Its bytes come through the provider's read stream only while
 * the view shows the file, within the limits of the choice, so that Add can use them without a second read. A file that
 * cannot be chosen, an empty one and an SVG are not read.
 */
export const previewItem = (props: {
  entry: WindowFile;
  provider: FileProviderSource;
  caller: () => FileProviderCaller;
  maxBytes: number;
  accept?: string;
  meta: string;
  blocked: boolean;
  /** A file read earlier, which needs no second read. */
  known: () => File | undefined;
  onRead: (file: File) => void;
}): LightboxItem => {
  const { entry, provider } = props;
  const { name, size } = entry;
  const file = { path: name, mediaType: entry.mediaType, size };
  const kind = getFileViewPreviewKind(file);
  const workbook = /\.xlsx$/i.test(name) || file.mediaType === XLSX;
  const facts = { name, file, meta: props.meta, thumbnail: entry.thumbnailHref };
  if (props.blocked || size === 0 || (!kind && !workbook) || /\.svgz?$/i.test(name) || file.mediaType === "image/svg+xml") return facts;

  const text = kind === "markdown" || kind === "json" || kind === "text";
  const read = async (signal: AbortSignal) => {
    const known = props.known();
    const value =
      known ?? (await readProviderFile(provider, entry, { ...props.caller(), maxBytes: props.maxBytes, accept: props.accept, signal }));
    signal.throwIfAborted();
    if (!known) props.onRead(value);
    // Recheck the real size and the type proven by the provider stream before handing bytes to a renderer.
    if (value.type === "image/svg+xml") throw new Error("Unsupported image type");
    const path = text || kind === "delimited-text" ? name : "";
    const differs = workbook
      ? value.type !== XLSX && value.type !== "application/zip"
      : getFileViewPreviewKind({ path, mediaType: value.type, size: value.size }) !== kind;
    if (differs) throw new Error("File differs from listing");
    return value;
  };
  if (text && !workbook)
    return {
      ...facts,
      load: async (signal) => {
        const value = await read(signal);
        return { encoding: "utf8", content: await value.text(), mediaType: value.type };
      },
    };
  return { ...facts, newTab: false, src: async (signal) => addressOf(await read(signal), signal) };
};

/** An address for bytes the page holds, released as the view leaves the file. */
const addressOf = (file: File, signal: AbortSignal) => {
  signal.throwIfAborted();
  const url = URL.createObjectURL(file);
  signal.addEventListener("abort", () => URL.revokeObjectURL(url), { once: true });
  return url;
};

/** A file from this device in the large view. */
export const devicePreviewItem = (file: File, meta: string): LightboxItem => {
  const facts = { name: file.name, file: { path: file.name, mediaType: file.type || undefined, size: file.size }, meta };
  const kind = getFileViewPreviewKind(facts.file);
  if (!kind || file.size === 0 || file.type === "image/svg+xml") return facts;
  if (kind === "markdown" || kind === "json" || kind === "text")
    return { ...facts, load: async () => ({ encoding: "utf8", content: await file.text(), mediaType: file.type }) };
  return { ...facts, newTab: false, src: async (signal) => addressOf(file, signal) };
};
