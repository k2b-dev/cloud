import { downloadArchive } from "@k2b/filegate/utils";
import { fileIcons, text } from "@k2b/stdlib";
import { Button, Icon, Notice, useLocale, useToast } from "@k2b/ui/v2";
import { createSignal, For, onCleanup, Show } from "solid-js";
import { ErrorSchema, type PublicShare } from "../contracts";
import { entryPictureKind } from "../entry-picture";
import { useBrowserMessages } from "./browser-messages";
import { apiFailure } from "./file-preview";
import { useFilesMessages } from "./messages";
import { PublicEntries, PublicHead, PublicNote, PublicPreview, PublicRow, PublicTask } from "./public.port";
import { publicClient } from "./public-client";
import { singleFile } from "./public-facts";
import { usePublicMessages } from "./public-messages";

/** The sign of an entry: its symbol in the colour of its kind (a folder amber, a PDF red, a picture green, …). */
const CATEGORY_COLORS: Record<ReturnType<typeof fileIcons.getFileCategory>, string> = {
  image: "#059669",
  pdf: "#dc2626",
  video: "#9333ea",
  audio: "#db2777",
  text: "#52525b",
  code: "#0f766e",
  document: "#2563eb",
  archive: "#a16207",
  other: "#71717a",
};
const FOLDER = { icon: "folder", color: "#d97706" };
const markOf = (item: { name: string; directory: boolean }) => {
  const kind = { name: item.name, type: item.directory ? ("directory" as const) : ("file" as const) };
  const icon = fileIcons.getFileIcon(kind).split(" ")[0]!.replace(/^ti-/, "");
  return { icon, color: item.directory ? "#d97706" : CATEGORY_COLORS[fileIcons.getFileCategory(kind)] };
};

/** Tries of a preview that is still being drawn (the server answers 202), a few seconds apart, before the stage goes. */
const PREVIEW_TRIES = 4;

/**
 * A download link for a visitor (Empfang, cloud-dev/core-besucherseiten-v2 motifs 20 and 21): its sign, title and one
 * quiet line with the one action, the note of the person who shared it, and then either the one file with its picture
 * (its first page, or the image itself) or the entries, an image with its thumbnail. A file downloads through a short
 * lease, everything as one archive, a folder opens in place.
 */
export default function PublicShareList(props: { token: string; share: PublicShare; meta: string }) {
  const b = useBrowserMessages();
  const t = useFilesMessages();
  const p = usePublicMessages();
  const locale = useLocale();
  const toast = useToast();
  const bytes = (value: number) => text.pprintBytes(value, { mode: "si", locale: locale() });
  const [busy, setBusy] = createSignal<string | null>(null);
  const param = { token: props.token };
  const [page, setPage] = createSignal(props.share);
  const [history, setHistory] = createSignal<string[]>([]);
  const [loading, setLoading] = createSignal(false);
  const [resetNotice, setResetNotice] = createSignal(false);
  const [browseFailure, setBrowseFailure] = createSignal<string | null>(null);
  let controller: AbortController | undefined;
  onCleanup(() => controller?.abort());
  const browse = async (path: string, append = false, back = false) => {
    controller?.abort();
    const pending = new AbortController();
    controller = pending;
    setLoading(true);
    setBrowseFailure(null);
    try {
      let response = await publicClient.s[":token"].api.$get(
        { param, query: { path, ...(append && page().next ? { after: page().next! } : {}) } },
        { init: { signal: pending.signal } },
      );
      let restarted = false;
      if (!response.ok && append) {
        const error = ErrorSchema.safeParse(await response.clone().json());
        if (error.success && error.data.code === "cursor_invalid" && !pending.signal.aborted) {
          restarted = true;
          setPage((current) => ({ ...current, items: [], next: null }));
          setResetNotice(true);
          response = await publicClient.s[":token"].api.$get({ param, query: { path } }, { init: { signal: pending.signal } });
        }
      }
      if (!response.ok) await apiFailure(response, b().publicLinkUnavailableDescription);
      const result = await response.json();
      if (pending.signal.aborted) return;
      if (!append && path !== page().path) setHistory((current) => (back ? current.slice(0, -1) : [...current, page().path]));
      setPage((current) => (append && !restarted ? { ...result, items: [...current.items, ...result.items] } : result));
    } catch (error) {
      if (!pending.signal.aborted) setBrowseFailure(error instanceof Error ? error.message : b().publicLinkUnavailableDescription);
    } finally {
      if (!pending.signal.aborted) setLoading(false);
    }
  };
  const download = async (path: string) => {
    setBusy(path);
    try {
      const response = await publicClient.s[":token"].api.download.$post({ param, json: { path } });
      if (!response.ok) await apiFailure(response, t().downloadFailed);
      const lease = await response.json();
      const link = document.createElement("a");
      link.href = lease.url;
      link.download = path.split("/").at(-1)!;
      link.rel = "noreferrer";
      document.body.append(link);
      link.click();
      link.remove();
    } catch {
      toast(p().downloadNotPrepared, { status: "bad", retry: () => void download(path) });
    } finally {
      setBusy(null);
    }
  };
  const downloadAll = async () => {
    setBusy("*");
    try {
      const response = await publicClient.s[":token"].api.archive.$post({ param });
      if (!response.ok) await apiFailure(response, t().downloadFailed);
      downloadArchive(await response.json());
    } catch {
      toast(p().downloadNotPrepared, { status: "bad", retry: () => void downloadAll() });
    } finally {
      setBusy(null);
    }
  };
  const address = (route: "preview" | "thumbnail", path: string) =>
    `/share/filesv2/s/${encodeURIComponent(props.token)}/api/${route}?path=${encodeURIComponent(path)}`;
  const file = singleFile(props.share);
  // a preview still being drawn answers 202: the picture tries again a few times, then the stage goes
  const [previewTry, setPreviewTry] = createSignal(0);
  let retry: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(retry));
  const previewFailed = () => {
    if (previewTry() + 1 >= PREVIEW_TRIES) return setPreviewTry(PREVIEW_TRIES);
    retry = setTimeout(() => setPreviewTry(previewTry() + 1), 3000);
  };
  const action = () =>
    file ? (
      <Button variant="primary" icon="download" busy={busy() === file.path} onClick={() => void download(file.path)}>
        {p().download}
      </Button>
    ) : (
      <Button variant="primary" icon="file-zip" busy={busy() === "*"} onClick={() => void downloadAll()}>
        {p().downloadAll}
      </Button>
    );
  return (
    <PublicTask>
      <PublicHead sign={file ? markOf(file) : FOLDER} title={props.share.title} meta={props.meta} action={action()} />
      <Show when={props.share.note}>
        {(note) => <PublicNote who={props.share.sharedBy ? p().noteFrom({ name: props.share.sharedBy }) : p().note} text={note()} />}
      </Show>
      <Show
        when={file}
        fallback={
          <PublicEntries
            label={page().path || props.share.title}
            loading={loading()}
            open={history().length > 0}
            back={
              <Button
                variant="text"
                icon="arrow-left"
                disabled={loading()}
                onClick={() => void browse(history().at(-1) ?? "", false, true)}
              >
                {p().back}
              </Button>
            }
            path={page().path}
            notices={
              <>
                <Show when={resetNotice()}>
                  <Notice tone="note" inset>
                    {b().cursorReset}
                  </Notice>
                </Show>
                <Show when={browseFailure()}>
                  {(message) => (
                    <Notice tone="bad" inset actions={[{ label: b().retry, onClick: () => void browse(page().path) }]}>
                      {message()}
                    </Notice>
                  )}
                </Show>
              </>
            }
            filled={page().items.length > 0}
            rows={
              <For each={page().items}>
                {(item) =>
                  item.directory ? (
                    <PublicRow
                      sign={markOf(item)}
                      name={item.name}
                      meta={p().folder}
                      onOpen={loading() ? undefined : () => void browse(item.path)}
                      end={<Icon name="chevron-right" />}
                    />
                  ) : (
                    <PublicRow
                      sign={markOf(item)}
                      picture={entryPictureKind(item.name) === "image" ? address("thumbnail", item.path) : undefined}
                      name={item.name}
                      meta={bytes(item.size)}
                      end={
                        <Button
                          variant="ghost"
                          icon="download"
                          label={p().downloadFile(item.name)}
                          busy={busy() === item.path}
                          disabled={loading()}
                          onClick={() => void download(item.path)}
                        />
                      }
                    />
                  )
                }
              </For>
            }
            empty={p().empty}
            hasMore={!!page().next}
            more={
              <Button busy={loading()} onClick={() => void browse(page().path, true)}>
                {b().moreShares}
              </Button>
            }
          />
        }
      >
        {(one) => (
          <Show when={entryPictureKind(one().name) && previewTry() < PREVIEW_TRIES}>
            <PublicPreview
              label={p().preview}
              picture={
                <img
                  src={`${address("preview", one().path)}${previewTry() ? `&try=${previewTry()}` : ""}`}
                  alt=""
                  decoding="async"
                  onError={previewFailed}
                />
              }
            />
          </Show>
        )}
      </Show>
    </PublicTask>
  );
}
