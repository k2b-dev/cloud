import { getFileViewPreviewKind } from "@k2b/ui";
import type { LightboxItem } from "@k2b/ui/v2";
import { createMemo, type JSX, Show } from "solid-js";
import type { FileProviderEntry } from "../contracts/file-provider";
import type { fileChooserMessages } from "./file-chooser-messages";
import { type FileProviderCaller, type FileProviderSource, readProviderFile } from "./file-providers";
import { createSmallViewer } from "./small-viewer";

type Messages = ReturnType<typeof fileChooserMessages.resolve>["t"];
type FileEntry = Extract<FileProviderEntry, { kind: "file" }>;
const PREVIEW_SETTLE_MS = 250;
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** Only the visible column reads. Its viewer owns cancellation and retry, Add can reuse a finished read. */
export function FileChooserPreview(props: {
  entry: FileEntry | undefined;
  provider: FileProviderSource | undefined;
  caller: () => FileProviderCaller;
  maxBytes: number;
  accept?: string;
  /** Why the file cannot be chosen; such a file is not read. */
  blocked: boolean;
  /** A file read earlier, such as the last preview, which needs no second read. */
  known: (entry: FileEntry) => File | undefined;
  onRead: (entry: FileEntry, file: File) => void;
  t: () => Messages;
  /** The file's name and facts below the frame. */
  children?: JSX.Element;
}): JSX.Element {
  const item = createMemo((): LightboxItem | undefined => {
    const { entry, provider } = props;
    if (!entry || !provider) return;
    const { name, size } = entry;
    const file = { path: name, mediaType: entry.mediaType ?? undefined, size };
    const kind = getFileViewPreviewKind(file);
    const workbook = /\.xlsx$/i.test(name) || file.mediaType === XLSX;
    if (props.blocked || size === 0 || (!kind && !workbook) || /\.svgz?$/i.test(name) || file.mediaType === "image/svg+xml")
      return { name, file };

    const text = kind === "markdown" || kind === "json" || kind === "text";
    const read = async (signal: AbortSignal) => {
      const known = props.known(entry);
      const value =
        known ??
        (await readProviderFile(provider, entry, {
          ...props.caller(),
          maxBytes: props.maxBytes,
          accept: props.accept,
          signal,
        }));
      signal.throwIfAborted();
      if (!known) props.onRead(entry, value);
      // Recheck the real size and the type proven by the provider stream before handing bytes to a renderer.
      if (value.type === "image/svg+xml") throw new Error("Unsupported image type");
      if (
        workbook
          ? value.type !== XLSX && value.type !== "application/zip"
          : getFileViewPreviewKind({ path: text || kind === "delimited-text" ? name : "", mediaType: value.type, size: value.size }) !==
            kind
      )
        throw new Error("File differs from listing");
      return value;
    };
    if (!workbook && text)
      return {
        name,
        file,
        load: async (signal) => {
          const value = await read(signal);
          return { encoding: "utf8", content: await value.text(), mediaType: value.type };
        },
      };
    return {
      name,
      file,
      newTab: false,
      src: async (signal) => {
        const value = await read(signal);
        signal.throwIfAborted();
        const url = URL.createObjectURL(value);
        signal.addEventListener("abort", () => URL.revokeObjectURL(url), { once: true });
        return url;
      },
    };
  });
  const viewer = createSmallViewer(item, PREVIEW_SETTLE_MS);
  return (
    <div class="cloud-file-preview">
      <div class="cloud-file-preview__head">
        {props.t().previewTitle}
        <viewer.Expand />
      </div>
      <div class="cloud-file-preview__frame">
        <Show when={item()} fallback={<span>{props.t().previewEmpty}</span>}>
          <viewer.Preview />
        </Show>
      </div>
      {props.children}
    </div>
  );
}
