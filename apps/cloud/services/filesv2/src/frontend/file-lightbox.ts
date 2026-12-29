import { text } from "@k2b/stdlib";
import { fileKindLabel, toast } from "@k2b/ui";
import type { LightboxAction, LightboxFact, LightboxItem } from "@k2b/ui/v2";
import type { BaseSummary, FileEntry } from "../contracts";
import { baseLabel } from "./base-label";
import { contentLease, inlinePdfHref, previewFile, previewKind, readContent } from "./file-preview";
import { folderPath } from "./folder-path";
import { loadPreview, previewSource, previewUrl } from "./preview-client";

/** What a file in the Lightbox can do in Files; each command keeps the place it had in the preview dialog. */
export type FileLightboxActions = {
  onDownload: (entry: FileEntry) => void;
  /** Opens the file in its editor, such as Markdown; the Open button leads to it. */
  onOpen?: (entry: FileEntry) => void;
  /** The editor opens read-only, so Open says so. */
  readOnly?: (entry: FileEntry) => boolean;
  onShare?: (entry: FileEntry) => void;
};

export type FileLightboxMessages = {
  open: string;
  openReadOnly: string;
  openInTab: string;
  copyText: string;
  copied: string;
  share: string;
  failed: string;
};

/** The day of a change and the words that stand below it. */
export type FileChange = { day: string; label: string };

/**
 * Writes when a file changed in the person's language and time zone, without `timeZone` in the browser's. One writer
 * serves a whole folder; an unreadable date writes nothing.
 */
export const changeDates = (locale: string, timeZone: string | undefined, changedOn: (at: { weekday: string; time: string }) => string) => {
  const format = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, { ...options, timeZone });
  const [day, weekday, time] = [format({ dateStyle: "long" }), format({ weekday: "long" }), format({ hour: "2-digit", minute: "2-digit" })];
  return (iso: string): FileChange => {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return { day: "", label: "" };
    return { day: day.format(date), label: changedOn({ weekday: weekday.format(date), time: time.format(date) }) };
  };
};

/**
 * What Files says about a file in the details of the Lightbox: the day of its last change as the heading, who changed
 * it, and its folder at the lower edge. The name stands only where the listing gave it, which is where this reader may
 * see it.
 */
export const fileFacts = (
  base: BaseSummary,
  entry: FileEntry,
  changed: (iso: string) => FileChange,
  t: { modifiedBy: string; location: string; personal: string },
  locale: string,
): LightboxFact[] => {
  const { day, label } = changed(entry.modified);
  const folder = [baseLabel(base, t, locale), ...entry.path.split("/").slice(0, -1)];
  return [
    { label, value: day, place: "heading" },
    { label: t.modifiedBy, value: entry.facts?.author?.name, icon: "ti ti-pencil" },
    { label: t.location, value: () => folderPath(folder), icon: "ti ti-folder", place: "foot" },
  ];
};

const TEXT_KINDS = new Set(["markdown", "json", "delimited-text", "text"]);

/** An address for bytes the page already has; it ends with the read that asked for it. */
export const heldAddress = (blob: Blob, signal: AbortSignal) => {
  signal.throwIfAborted();
  const address = URL.createObjectURL(blob);
  signal.addEventListener("abort", () => URL.revokeObjectURL(address), { once: true });
  return address;
};

/**
 * How the Lightbox reads a stored file: pictures, videos and audio from a short-lived lease, PDFs from Files' own inline
 * address, texts and tables through Cloud within their bound, and Office documents through the preview service's PDF.
 * With `intent` `preview` the file does not count as opened, so a PDF comes through Cloud as well.
 */
function fileSource(
  baseId: string,
  entry: FileEntry,
  failed: string,
  intent: "open" | "preview",
): Pick<LightboxItem, "file" | "src" | "load" | "preview"> {
  const kind = previewKind(entry);
  const office = previewSource(entry) === "office";
  const table = kind === "delimited-text" || (/\.xlsx$/i.test(entry.name) && office);
  // Every read follows the Lightbox's signal, so moving on or closing stops it.
  const lease = (signal: AbortSignal) => contentLease(baseId, entry.path, signal, failed, intent).then((granted) => granted.url);
  const content = (signal: AbortSignal) => readContent(baseId, entry.path, signal, failed, intent);
  const readAddress = async (signal: AbortSignal) => heldAddress(await (await content(signal)).blob(), signal);
  return {
    file: previewFile(entry),
    src: table
      ? readAddress
      : kind === "pdf"
        ? intent === "preview"
          ? readAddress
          : inlinePdfHref(baseId, entry.path)
        : kind === "image" || kind === "video" || kind === "audio"
          ? lease
          : undefined,
    load:
      !table && kind && TEXT_KINDS.has(kind)
        ? async (signal: AbortSignal) => ({
            encoding: "utf8" as const,
            content: await (await content(signal)).text(),
            mediaType: previewFile(entry).mediaType ?? "text/plain",
          })
        : undefined,
    preview: office
      ? async (signal: AbortSignal) => {
          const result = await loadPreview(previewUrl(baseId, entry, "pdf"), signal);
          if (result.state !== "ready") throw new Error(failed);
          return result.blob;
        }
      : undefined,
  };
}

/**
 * The file in its details, where the column around it names it and holds its commands. A picture is the one the preview
 * service keeps, light enough to load with every selection. Of a PDF or text over the bound its beginning shows; null
 * when nothing of the file can be shown.
 */
export function filePreviewItem(baseId: string, entry: FileEntry, failed: string): LightboxItem | null {
  const kind = previewKind(entry);
  const source = previewSource(entry);
  const { name } = entry;
  if (source === "image" || (source === "pdf" && !kind))
    return {
      name,
      // the service answers with a picture, whatever the file is
      file: { path: `${name}.webp`, mediaType: "image/webp" },
      src: async (signal) => {
        const drawn = await loadPreview(previewUrl(baseId, entry, "large"), signal);
        if (drawn.state === "ready") return heldAddress(drawn.blob, signal);
        if (kind !== "image") throw new Error(failed);
        return (await contentLease(baseId, entry.path, signal, failed, "preview")).url;
      },
    };
  if (source === "text" && !kind)
    return {
      name,
      file: { path: `${name}.txt`, mediaType: "text/plain" },
      load: async (signal) => {
        const beginning = await loadPreview(previewUrl(baseId, entry, "text"), signal);
        if (beginning.state !== "ready") throw new Error(failed);
        return { encoding: "utf8", content: `${await beginning.blob.text()}\n…`, mediaType: "text/plain" };
      },
    };
  return kind || source ? { name, ...fileSource(baseId, entry, failed, "preview") } : null;
}

/** One stored file as the Lightbox shows it large, with what Files can do with it. */
export function fileLightboxItem(
  baseId: string,
  entry: FileEntry,
  actions: FileLightboxActions,
  t: FileLightboxMessages,
  locale: string,
): LightboxItem {
  const kind = previewKind(entry);
  const commands: LightboxAction[] = [];
  if (kind && TEXT_KINDS.has(kind))
    commands.push({
      label: t.copyText,
      icon: "ti ti-copy",
      onClick: () =>
        void readContent(baseId, entry.path, new AbortController().signal, t.failed)
          .then((content) => content.text())
          .then((content) => navigator.clipboard.writeText(content))
          .then(
            () => toast.success(t.copied),
            () => toast.error(t.failed),
          ),
    });
  if (kind === "pdf")
    commands.push({
      label: t.openInTab,
      icon: "ti ti-external-link",
      // The tab reloads from a Files page, so it signs in again when the session has expired; it gets no opener.
      onClick: () => window.open(inlinePdfHref(baseId, entry.path), "_blank", "noopener"),
    });
  if (actions.onShare) commands.push({ label: t.share, icon: "ti ti-share", onClick: () => actions.onShare!(entry) });
  const facts = [fileKindLabel({ name: entry.name }, locale), text.pprintBytes(entry.size, { locale })];
  return {
    name: entry.name,
    meta: facts.filter(Boolean).join(" · "),
    ...fileSource(baseId, entry, t.failed, "open"),
    thumbnail: previewSource(entry) && previewSource(entry) !== "text" ? previewUrl(baseId, entry, "small") : undefined,
    open: actions.onOpen ? { label: actions.readOnly?.(entry) ? t.openReadOnly : t.open, onOpen: () => actions.onOpen!(entry) } : undefined,
    actions: commands,
    onDownload: () => actions.onDownload(entry),
  };
}
