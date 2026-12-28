import { LocaleProvider, lightboxRenderers } from "@k2b/ui";
import { Lightbox } from "@k2b/ui/v2";
import { createMemo, createSignal, For, Show } from "solid-js";
import { render } from "solid-js/web";
import type { BaseSummary, FileEntry } from "../contracts";
import FilePreview, { FolderReadme } from "./FilePreview";
import { fileFacts, fileLightboxItem } from "./file-lightbox";
import { rowDates } from "./row-dates";

/** Opens the real Files items in the Lightbox from a browser test; the test serves every request with invented files. */
declare global {
  interface Window {
    preview: {
      open: (
        names: { name: string; size: number }[],
        start: string,
        options?: { editable?: boolean; readOnly?: boolean; author?: string },
      ) => void;
      /** Shows these files small, each in a column as wide as the details. */
      small: (files: { name: string; size: number }[]) => void;
      /** Shows this file as its folder's description; a second call is the change to another folder. */
      readme: (file: { name: string; size: number }) => void;
      downloads: string[];
      edits: string[];
      shares: string[];
    };
  }
}

const file = (name: string, size: number, readOnly?: boolean): FileEntry => ({
  name,
  path: `Summer party/${name}`,
  directory: false,
  size,
  modified: "2026-09-28T10:15:00.000Z",
  revision: `r-${name}`,
  actions: { write: !readOnly, move: true, share: true },
});
const base: BaseSummary = {
  id: "personal",
  area: "cloud",
  kind: "users",
  name: "personal",
  status: "existing",
  reason: null,
  indexEnabled: false,
  versioningEnabled: true,
};
const [small, setSmall] = createSignal<readonly FileEntry[]>([]);
const [readme, setReadme] = createSignal<FileEntry | null>(null);
const [files, setFiles] = createSignal<readonly FileEntry[] | null>(null);
const [index, setIndex] = createSignal(0);
const [options, setOptions] = createSignal<{ editable?: boolean; readOnly?: boolean; author?: string }>({});
const dates = () => rowDates(locale, { now: "2026-10-01T08:00:00.000Z", timeZone: "Europe/Berlin" }, { today: String, yesterday: String });
const locale = document.documentElement.lang || "en";
const messages = {
  open: "Open",
  openReadOnly: "Open read-only",
  openInTab: "Open in new tab",
  copyText: "Copy text",
  copied: "Text copied.",
  share: "Share publicly",
  failed: "The preview could not be loaded. Try again.",
};

const host = document.getElementById("root");
if (!host) throw new Error("Missing harness root");
window.preview = {
  downloads: [],
  edits: [],
  shares: [],
  small: (names) => setSmall(names.map(({ name, size }) => file(name, size))),
  readme: ({ name, size }) => setReadme(file(name, size)),
  open: (names, start, next = {}) => {
    const entries = names.map(({ name, size }) => file(name, size, next.readOnly));
    setOptions(next);
    setIndex(
      Math.max(
        0,
        entries.findIndex((entry) => entry.name === start),
      ),
    );
    setFiles(entries);
  },
};
render(() => {
  const items = createMemo(() =>
    (files() ?? []).map((entry) => ({
      ...fileLightboxItem(
        "personal",
        entry,
        {
          onDownload: (shown) => window.preview.downloads.push(shown.name),
          onOpen: options().editable && entry.name.endsWith(".md") ? (shown) => window.preview.edits.push(shown.name) : undefined,
          readOnly: (shown) => shown.actions?.write === false,
          onShare: (shown) => window.preview.shares.push(shown.name),
        },
        messages,
        locale,
      ),
      facts: fileFacts(
        base,
        { ...entry, facts: { author: options().author ? { userId: "u-1", name: options().author! } : null, links: 0 } },
        (iso) => dates()(iso).exact,
        { modified: "Modified", modifiedBy: "Modified by", location: "Location", personal: "Personal" },
        locale,
      ),
    })),
  );
  return (
    <LocaleProvider locale={locale}>
      <button type="button">Open</button>
      <div class="k2-ui" style={{ display: "flex", "flex-wrap": "wrap", gap: "24px", "--k2-edge": "16px" }}>
        <For each={small()}>
          {(entry) => (
            <section aria-label={entry.name} style={{ "box-sizing": "border-box", width: "min(480px, 100vw)", "padding-inline": "16px" }}>
              <FilePreview baseId="personal" entry={entry} onExpand={() => setFiles([entry])} />
            </section>
          )}
        </For>
        <Show when={readme()}>
          {(entry) => (
            <section aria-label={entry().name} style={{ width: "100%" }}>
              <FolderReadme baseId="personal" entry={entry()} onExpand={() => setFiles([entry()])} />
            </section>
          )}
        </Show>
      </div>
      <Show when={files()}>
        <Lightbox renderers={lightboxRenderers} items={items()} index={index()} onIndexChange={setIndex} onClose={() => setFiles(null)} />
      </Show>
    </LocaleProvider>
  );
}, host);
