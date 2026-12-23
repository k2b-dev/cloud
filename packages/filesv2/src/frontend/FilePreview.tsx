import { query } from "@k2b/stdlib/solid";
import { Button, FileTypeIcon, FileView, lightboxRenderers, Placeholder, useLocale } from "@k2b/ui";
import { Lightbox } from "@k2b/ui/v2";
import { createMemo, createSignal, For, type JSX, Match, onCleanup, onMount, Show, Switch } from "solid-js";
import type { FileEntry } from "../contracts";
import { useBrowserMessages } from "./browser-messages";
import FileThumbnail from "./FileThumbnail";
import { type FileLightboxActions, fileLightboxItem } from "./file-lightbox";
import { contentLease, previewFile, previewKind, readContent } from "./file-preview";
import { loadPreview, previewRevision, previewSource, previewUrl } from "./preview-client";

function useFileItem() {
  const b = useBrowserMessages();
  const locale = useLocale();
  return (baseId: string, entry: FileEntry, actions: FileLightboxActions) =>
    fileLightboxItem(
      baseId,
      entry,
      actions,
      {
        open: b().open,
        openReadOnly: b().openReadOnly,
        openInTab: b().openInTab,
        copyText: b().copyText,
        copied: b().copiedText,
        share: b().shareSelection,
        failed: b().previewFailed,
      },
      locale(),
    );
}

/** Hold the folder's items steady while the browser follows the current file. */
export function FolderPreview(props: {
  baseId: string;
  files: readonly FileEntry[];
  index: number;
  onIndexChange: (index: number) => void;
  onClose: () => void;
  actions: (file: FileEntry) => FileLightboxActions;
}) {
  const fileItem = useFileItem();
  const items = createMemo(() => props.files.map((file) => fileItem(props.baseId, file, props.actions(file))));
  return (
    <Lightbox
      renderers={lightboxRenderers}
      items={items()}
      index={props.index}
      onIndexChange={props.onIndexChange}
      onClose={props.onClose}
    />
  );
}

/** A file whose details or folder can show something of it; everything else keeps its type sign in the list. */
export const hasPreview = (entry: FileEntry) => !entry.directory && Boolean(previewSource(entry) || previewKind(entry));

/** The one flat frame around every small preview; the round button in its corner opens the file large. */
function PreviewFrame(props: { label: string; whole?: boolean; class?: string; onExpand: () => void; children: JSX.Element }) {
  return (
    <div class={`filesv2-glance ${props.class ?? ""}`}>
      {props.children}
      {/* The whole picture is the button; where the content itself takes links and scrolling, only its corner is. */}
      <button
        type="button"
        class="filesv2-glance__expand"
        data-whole={props.whole ? "" : undefined}
        aria-label={props.label}
        onClick={props.onExpand}
      >
        <span>
          <i class="ti ti-arrows-maximize" aria-hidden="true" />
        </span>
      </button>
    </div>
  );
}

/**
 * The small preview in a file's details, the same frame for every type: a picture, a page or a video's first frame,
 * the beginning of a text or table on its sheet, or the type sign. It takes no commands but the one that opens it large.
 */
export default function FilePreview(props: { baseId: string; locationKey?: string; entry: FileEntry; onExpand: () => void }) {
  const b = useBrowserMessages();
  return (
    <PreviewFrame whole label={b().expand} onExpand={props.onExpand}>
      <div class="filesv2-glance__content" inert aria-hidden="true">
        <Show keyed when={JSON.stringify([props.baseId, props.locationKey, props.entry.path, previewRevision(props.entry)])}>
          {(_key) => (
            <Switch fallback={<FileThumbnail baseId={props.baseId} locationKey={props.locationKey} entry={props.entry} hero />}>
              <Match when={previewSource(props.entry) === "text"}>
                <TextBeginning baseId={props.baseId} entry={props.entry} />
              </Match>
              <Match when={!previewSource(props.entry) && (previewKind(props.entry) === "video" || previewKind(props.entry) === "image")}>
                <StoredPicture baseId={props.baseId} entry={props.entry} video={previewKind(props.entry) === "video"} />
              </Match>
            </Switch>
          )}
        </Show>
      </div>
    </PreviewFrame>
  );
}

const TypeSign = (props: { entry: FileEntry }) => <FileTypeIcon name={props.entry.name} size="lg" />;

/** The first rows of a table for its miniature; the heading's most frequent separator divides it. */
const firstRows = (text: string) => {
  const lines = text.split(/\r?\n/).filter((line) => line.trim());
  const heading = lines[0] ?? "";
  const separator = [";", ",", "\t", "|"].reduce((best, next) => (heading.split(next).length > heading.split(best).length ? next : best));
  const outsideQuotes = new RegExp(`${separator === "|" ? "\\|" : separator}(?=(?:[^"]*"[^"]*")*[^"]*$)`);
  return lines.slice(0, 16).map((line) =>
    line
      .split(outsideQuotes)
      .slice(0, 8)
      .map((cell) => cell.replace(/^"|"$/g, "").replaceAll('""', '"')),
  );
};

/** The first lines the preview service keeps of a text, drawn much as the Lightbox draws the whole file. */
function TextBeginning(props: { baseId: string; entry: FileEntry }) {
  const beginning = query.create({
    source: () => previewUrl(props.baseId, props.entry, "text"),
    load: async (url, { abortSignal }) => {
      const result = await loadPreview(url, abortSignal);
      return result.state === "ready" ? await result.blob.text() : null;
    },
  });
  const table = previewKind(props.entry) === "delimited-text";
  // JSON stays the lines it is: its beginning is no document, and the outline has controls of its own.
  const file =
    previewKind(props.entry) === "json"
      ? { path: "beginning.txt", mediaType: "text/plain" }
      : { path: props.entry.name, mediaType: previewFile(props.entry).mediaType ?? "text/plain" };
  return (
    <Show
      keyed
      when={beginning.data()}
      fallback={
        <Show when={beginning.error() || beginning.data() === null || beginning.data() === ""}>
          <TypeSign entry={props.entry} />
        </Show>
      }
    >
      {(text) => (
        <div class="filesv2-glance__sheet">
          <Show
            when={table}
            fallback={
              <FileView variant="plain" file={file} load={async () => ({ encoding: "utf8", content: text, mediaType: file.mediaType })} />
            }
          >
            <table>
              <tbody>
                <For each={firstRows(text)}>
                  {(row) => (
                    <tr>
                      <For each={row}>{(cell) => <td>{cell}</td>}</For>
                    </tr>
                  )}
                </For>
              </tbody>
            </table>
          </Show>
        </div>
      )}
    </Show>
  );
}

/** A video's first frame, or a picture the preview service does not draw (SVG): both may come from the storage's own address. */
function StoredPicture(props: { baseId: string; entry: FileEntry; video: boolean }) {
  const [address, setAddress] = createSignal<string>();
  const [state, setState] = createSignal<"loading" | "ready" | "sign">("loading");
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  onMount(() => {
    contentLease(props.baseId, props.entry.path, controller.signal, "", "preview").then(
      (lease) => setAddress(lease.url),
      () => setState("sign"),
    );
  });
  return (
    <Show when={state() !== "sign"} fallback={<TypeSign entry={props.entry} />}>
      <Show when={address()}>
        {(url) => (
          <Show
            when={props.video}
            fallback={
              <img
                src={url()}
                alt=""
                decoding="async"
                data-ready={state() === "ready" ? "" : undefined}
                onLoad={() => setState("ready")}
                onError={() => setState("sign")}
              />
            }
          >
            {/* Just past the start, so Safari draws a still without playing. */}
            <video
              src={`${url()}#t=0.001`}
              muted
              playsinline
              preload="metadata"
              tabIndex={-1}
              data-ready={state() === "ready" ? "" : undefined}
              onLoadedData={() => setState("ready")}
              onError={() => setState("sign")}
            />
          </Show>
        )}
      </Show>
    </Show>
  );
}

/** What a folder's README says, above its files: the whole text to read, with its links, in the frame of every small preview. */
export function FolderReadme(props: { baseId: string; entry: FileEntry; onExpand: () => void }) {
  const b = useBrowserMessages();
  const readme = query.create({
    source: () => JSON.stringify([props.baseId, props.entry.path, previewRevision(props.entry)]),
    load: async (_source, { abortSignal }) => (await readContent(props.baseId, props.entry.path, abortSignal, b().previewFailed)).text(),
  });
  return (
    <PreviewFrame class="filesv2-folder-readme" label={b().expand} onExpand={props.onExpand}>
      <div class="filesv2-folder-readme__text">
        <Show
          keyed
          when={readme.data() === undefined ? null : { text: readme.data()! }}
          fallback={
            <Show when={readme.error()}>
              {(error) => (
                <Placeholder
                  state="error"
                  title={error().message}
                  action={
                    <Button size="sm" variant="secondary" onClick={() => readme.refresh()}>
                      {b().retry}
                    </Button>
                  }
                />
              )}
            </Show>
          }
        >
          {({ text }) => (
            <FileView
              variant="plain"
              file={previewFile(props.entry)}
              load={async () => ({ encoding: "utf8", content: text, mediaType: "text/markdown" })}
            />
          )}
        </Show>
      </div>
    </PreviewFrame>
  );
}
