import { query } from "@k2b/stdlib/solid";
import { Button, FileTypeIcon, MarkdownView, Placeholder } from "@k2b/ui";
import { Show } from "solid-js";
import type { FileEntry } from "../contracts";
import { useBrowserMessages } from "./browser-messages";
import { filePreviewItem } from "./file-lightbox";
import { previewKind, readContent } from "./file-preview";
import { previewRevision, previewSource } from "./preview-client";
import { SmallViewer } from "./v2/SmallViewer";

/** A file whose details or folder can show something of it; everything else keeps its type sign in the list. */
export const hasPreview = (entry: FileEntry) => !entry.directory && Boolean(previewSource(entry) || previewKind(entry));

/**
 * The file in its details: the Lightbox small and in place, to read, scroll, page through and enlarge. The column around
 * it names the file and holds its commands. Its height depends on the kind of file alone, so nothing moves as it loads.
 */
export default function FilePreview(props: {
  baseId: string;
  locationKey?: string;
  entry: FileEntry;
  /** A press on a picture opens it large, as the button in the head does. */
  onExpand: () => void;
  /** The page of a document in view, so the large view goes on there. */
  onPageChange?: (page: number) => void;
}) {
  const b = useBrowserMessages();
  return (
    // A file that changed is another one to show; its details may be read again at any time without starting anew.
    <Show keyed when={JSON.stringify([props.baseId, props.locationKey, props.entry.path, previewRevision(props.entry)])}>
      {(_key) => {
        const { entry } = props;
        const item = filePreviewItem(props.baseId, entry, b().previewFailed);
        const kind = previewKind(entry);
        return (
          <div class="filesv2-viewer" data-kind={item ? (kind === "video" || kind === "audio" ? kind : undefined) : "none"}>
            <Show when={item} fallback={<FileTypeIcon name={entry.name} size="lg" />}>
              {(shown) => (
                <SmallViewer item={shown()} onOpen={() => props.onExpand()} onPageChange={(page) => props.onPageChange?.(page)} />
              )}
            </Show>
          </div>
        );
      }}
    </Show>
  );
}

/** A leading YAML block describes the document to other programs; it is not part of what it says. */
const withoutMetadata = (text: string) => text.replace(/^\s*---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");

/** What a folder's README says, above its files: the whole text to read, with its links, and a round button that opens it large. */
export function FolderReadme(props: { baseId: string; entry: FileEntry; onExpand: () => void }) {
  const b = useBrowserMessages();
  return (
    <div class="filesv2-folder-readme">
      <div class="filesv2-folder-readme__text">
        {/* A query keeps what it last read; another folder's README must never stand above these files. */}
        <Show keyed when={JSON.stringify([props.baseId, props.entry.path, previewRevision(props.entry)])}>
          {(_key) => <ReadmeText baseId={props.baseId} entry={props.entry} />}
        </Show>
      </div>
      <button type="button" class="filesv2-folder-readme__expand" aria-label={b().expand} onClick={() => props.onExpand()}>
        <i class="ti ti-arrows-maximize" aria-hidden="true" />
      </button>
    </div>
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
