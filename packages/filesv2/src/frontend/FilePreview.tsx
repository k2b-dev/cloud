import { files } from "@k2b/stdlib/browser";
import { query } from "@k2b/stdlib/solid";
import { Button, FileTypeIcon, MarkdownView, Placeholder, useLocale } from "@k2b/ui";
import { createSignal, For, type JSX, Match, onCleanup, onMount, Show, Switch } from "solid-js";
import type { FileEntry } from "../contracts";
import { useBrowserMessages } from "./browser-messages";
import FileThumbnail from "./FileThumbnail";
import { contentLease, previewKind, readContent } from "./file-preview";
import { loadPreview, previewRevision, previewSource, previewUrl } from "./preview-client";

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
              <Match when={readsWorkbook(props.entry)}>
                <WorkbookBeginning baseId={props.baseId} locationKey={props.locationKey} entry={props.entry} />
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

/** A leading YAML block describes the document to other programs; it is not part of what it says. */
const withoutMetadata = (text: string) => text.replace(/^\s*---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");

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

const TableBeginning = (props: { rows: readonly (readonly string[])[] }) => (
  <table>
    <tbody>
      <For each={props.rows}>
        {(row) => (
          <tr>
            <For each={row}>{(cell) => <td>{cell}</td>}</For>
          </tr>
        )}
      </For>
    </tbody>
  </table>
);

/** A workbook small enough to read for its first rows, and what it may unpack to. A larger one shows its first page. */
const WORKBOOK_BYTES = 2 * 1024 * 1024;
const WORKBOOK_UNPACKED_BYTES = 32 * 1024 * 1024;
const readsWorkbook = (entry: FileEntry) => /\.xlsx$/i.test(entry.name) && entry.size <= WORKBOOK_BYTES;

/** The first filled rows and columns of the first sheet, in the words of the Lightbox; null when there are none. */
const firstCells = async (bytes: ArrayBuffer, locale: string) => {
  const { default: read } = await import("read-excel-file/browser");
  await files.extractZip(new Uint8Array(bytes), { maxBytes: WORKBOOK_UNPACKED_BYTES });
  const dates = new Intl.DateTimeFormat(locale, { timeZone: "UTC" });
  const numbers = new Intl.NumberFormat(locale, { maximumFractionDigits: 15 });
  const words = (cell: unknown) =>
    cell instanceof Date ? dates.format(cell) : typeof cell === "number" ? numbers.format(cell) : String(cell ?? "");
  const rows = ((await read(bytes))[0]?.data ?? [])
    .map((row) => row.map(words))
    .filter((row) => row.some(Boolean))
    .slice(0, 16);
  const start = Math.min(...rows.map((row) => row.findIndex(Boolean)));
  return rows.length ? rows.map((row) => row.slice(start, start + 8)) : null;
};

/** A workbook begins like a table in a text: its cells, not the page it would print. */
function WorkbookBeginning(props: { baseId: string; locationKey?: string; entry: FileEntry }) {
  const b = useBrowserMessages();
  const locale = useLocale();
  const beginning = query.create({
    source: () => props.entry.path,
    load: async (path, { abortSignal }) => {
      const content = await readContent(props.baseId, path, abortSignal, b().previewFailed, "preview");
      return firstCells(await content.arrayBuffer(), locale());
    },
  });
  return (
    <Show
      keyed
      when={beginning.data()}
      fallback={
        <Show when={beginning.error() || beginning.data() === null}>
          <FileThumbnail baseId={props.baseId} locationKey={props.locationKey} entry={props.entry} hero />
        </Show>
      }
    >
      {(rows) => (
        <div class="filesv2-glance__sheet">
          <TableBeginning rows={rows} />
        </div>
      )}
    </Show>
  );
}

/** The first lines the preview service keeps of a text, drawn much as the Lightbox draws the whole file. */
function TextBeginning(props: { baseId: string; entry: FileEntry }) {
  const beginning = query.create({
    source: () => previewUrl(props.baseId, props.entry, "text"),
    load: async (url, { abortSignal }) => {
      const result = await loadPreview(url, abortSignal);
      return result.state === "ready" ? await result.blob.text() : null;
    },
  });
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
          <Switch fallback={<pre>{text}</pre>}>
            <Match when={previewKind(props.entry) === "markdown"}>
              <MarkdownView markdown={withoutMetadata(text)} headingScale="compact" />
            </Match>
            <Match when={previewKind(props.entry) === "delimited-text"}>
              <TableBeginning rows={firstRows(text)} />
            </Match>
          </Switch>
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
  return (
    <PreviewFrame class="filesv2-folder-readme" label={b().expand} onExpand={props.onExpand}>
      <div class="filesv2-folder-readme__text">
        {/* A query keeps what it last read; another folder's README must never stand above these files. */}
        <Show keyed when={JSON.stringify([props.baseId, props.entry.path, previewRevision(props.entry)])}>
          {(_key) => <ReadmeText baseId={props.baseId} entry={props.entry} />}
        </Show>
      </div>
    </PreviewFrame>
  );
}

function ReadmeText(props: { baseId: string; entry: FileEntry }) {
  const b = useBrowserMessages();
  const { baseId, entry } = props;
  const readme = query.create({
    source: () => entry.path,
    load: async (_source, { abortSignal }) => (await readContent(baseId, entry.path, abortSignal, b().previewFailed, "preview")).text(),
  });
  return (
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
      {({ text }) => <MarkdownView markdown={withoutMetadata(text)} headingScale="compact" />}
    </Show>
  );
}
