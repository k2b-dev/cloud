import { listenPopState } from "@k2b/ssr/nav";
import { fileIcons, text } from "@k2b/stdlib";
import { mutation, query } from "@k2b/stdlib/solid";
import {
  Button,
  Empty,
  Failed,
  Icon,
  Illustration,
  Loading,
  Notice,
  useLocale,
  useToast,
  VirtualList,
  type VirtualPaging,
} from "@k2b/ui/v2";
import { createMemo, createSignal, onCleanup, onMount, Show } from "solid-js";
import { ErrorSchema, type PublicShare } from "../contracts";
import { entryPictureKind } from "../entry-picture";
import { useBrowserMessages } from "./browser-messages";
import { startArchiveDownload, startFileDownload } from "./downloads";
import { apiFailure } from "./file-preview";
import { useFilesMessages } from "./messages";
import {
  PublicEntries,
  PublicHead,
  PublicNote,
  PublicPreview,
  PublicRow,
  PublicRowPlaceholder,
  PublicRowsLoading,
  PublicTask,
} from "./public.port";
import { publicClient } from "./public-client";
import { singleFile } from "./public-facts";
import { usePublicMessages } from "./public-messages";
import { useStateMessages } from "./state-messages";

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

/** Tries of a preview that is still being drawn (the server answers 202), a few seconds apart, before the visitor decides. */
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
  const s = useStateMessages();
  const locale = useLocale();
  const toast = useToast();
  const bytes = (value: number) => text.pprintBytes(value, { mode: "si", locale: locale() });
  const param = { token: props.token };
  const [folder, setFolder] = createSignal(props.share.path);
  const [revision, setRevision] = createSignal(0);
  const source = createMemo(() => ({ path: folder(), revision: revision() }));
  const [resetNotice, setResetNotice] = createSignal(false);
  class CursorInvalid extends Error {}
  const pages = query.createInfinite({
    source,
    initial: { source: source(), pages: [{ source: source(), page: props.share }] },
    loadPage: async (target, { cursor, abortSignal }) => {
      const response = await publicClient.s[":token"].api.$get(
        { param, query: { path: target.path, ...(cursor ? { after: cursor } : {}) } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok && cursor) {
        const error = ErrorSchema.safeParse(await response.clone().json());
        if (error.success && error.data.code === "cursor_invalid") throw new CursorInvalid();
      }
      if (!response.ok) await apiFailure(response, b().publicLinkUnavailableDescription);
      const page: PublicShare = await response.json();
      return { source: target, page };
    },
    getNextCursor: (result: { source: ReturnType<typeof source>; page: PublicShare }) => result.page.next,
  });
  const page = createMemo(() => ({
    ...(pages.pages()[0]?.page ?? props.share),
    items: pages.pages().flatMap((result) => result.page.items),
    next: pages.pages().at(-1)?.page.next ?? null,
  }));
  const current = () => pages.pages()[0]?.source === source();
  const loading = () => !current() && (pages.loading() || pages.refreshing() || pages.stale());
  const failedMessage = createMemo<string>((message) => pages.error()?.message ?? message, b().publicLinkUnavailableDescription);
  // Each history entry remembers its folder, so reload, Back and Forward return to it. The address stays the public
  // link itself: copied from the address bar, it never opens in the middle of the share.
  onMount(() => {
    const restore = (state: { filesFolder?: unknown } | null) =>
      setFolder(typeof state?.filesFolder === "string" ? state.filesFolder : props.share.path);
    restore(window.history.state);
    onCleanup(listenPopState(({ event }) => restore(event.state)));
  });
  const browse = (path: string) => {
    window.history.pushState({ ...window.history.state, filesFolder: path }, "");
    setFolder(path);
  };
  const back = () => {
    if (folder() === props.share.path) setRevision((value) => value + 1);
    else window.history.back();
  };
  // The rows load their next page near the end. A cursor the server no longer knows reads the folder again from its
  // start, with a notice; a folder that is still being read loads nothing more.
  const paging: VirtualPaging = {
    hasMore: () => !loading() && page().path === folder() && pages.hasMore(),
    loadingMore: pages.loadingMore,
    error: pages.error,
    loadMore: async () => {
      await pages.loadMore();
      if (pages.error() instanceof CursorInvalid) {
        setResetNotice(true);
        setRevision((value) => value + 1);
      }
    },
  };
  const createDownload = (row = false) =>
    mutation.create({
      // Row controls leave during navigation; the island owns their error and retry.
      onError: row ? (_error, _context, run) => toast(p().downloadNotPrepared, { status: "bad", retry: run.retry }) : undefined,
      mutation: async (path: string | null, { abortSignal }) => {
        const options = { init: { signal: abortSignal } };
        if (path === null) {
          const response = await publicClient.s[":token"].api.archive.$post({ param }, options);
          if (!response.ok) await apiFailure(response, t().downloadFailed);
          startArchiveDownload(await response.json());
        } else {
          const response = await publicClient.s[":token"].api.download.$post({ param, json: { path } }, options);
          if (!response.ok) await apiFailure(response, t().downloadFailed);
          startFileDownload((await response.json()).url, path.split("/").at(-1)!);
        }
      },
    });
  const download = createDownload();
  const downloads = new Map<string, ReturnType<typeof createDownload>>();
  const downloadFor = (path: string) => {
    let download = downloads.get(path);
    if (!download) {
      download = createDownload(true);
      downloads.set(path, download);
    }
    return download;
  };
  const picture = (size: "small" | "large", path: string) =>
    `/share/filesv2/s/${encodeURIComponent(props.token)}/api/preview?size=${size}&path=${encodeURIComponent(path)}`;
  const file = singleFile(props.share);
  // a preview still being drawn answers 202: the picture tries again a few times, then its place offers to try again
  const [previewTry, setPreviewTry] = createSignal(0);
  let retry: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(retry));
  const previewFailed = () => {
    if (previewTry() + 1 >= PREVIEW_TRIES) return setPreviewTry(PREVIEW_TRIES);
    retry = setTimeout(() => setPreviewTry(previewTry() + 1), 3000);
  };
  const action = () =>
    file ? (
      <Button
        variant="primary"
        icon="download"
        mutation={download}
        failed={p().downloadNotPrepared}
        action={() => download.mutate(file.path)}
      >
        {p().download}
      </Button>
    ) : (
      <Button variant="primary" icon="file-zip" mutation={download} failed={p().downloadNotPrepared} action={() => download.mutate(null)}>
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
          <Show
            when={current() || !pages.error()}
            fallback={
              <PublicEntries
                loading={false}
                open
                back={
                  <Button variant="text" icon="arrow-left" onClick={back}>
                    {p().back}
                  </Button>
                }
                path={folder()}
                notices={null}
                failure={
                  <div class="fp-failed">
                    <Failed
                      text={failedMessage()}
                      illustration={<Illustration name="error" />}
                      onRetry={() => setRevision((value) => value + 1)}
                    />
                  </div>
                }
                filled={false}
                rows={null}
                empty={null}
              />
            }
          >
            <PublicEntries
              loading={loading()}
              open={page().path !== props.share.path}
              back={
                <Button variant="text" icon="arrow-left" disabled={loading()} onClick={back}>
                  {p().back}
                </Button>
              }
              path={page().path}
              notices={
                <>
                  <Show when={resetNotice()}>
                    <Notice tone="note">{b().cursorReset}</Notice>
                  </Show>
                </>
              }
              filled={page().items.length > 0}
              status={loading() ? t().loadingFiles : undefined}
              rows={
                <Show when={page().items.length > 0} fallback={<PublicRowsLoading rows={1} meta end />}>
                  <VirtualList
                    items={page().items}
                    rowKey={(item) => item.path}
                    lines={2}
                    rowHeight={57}
                    loadingRow={() => (
                      <PublicRowPlaceholder lead={<Loading.Lead />} name={<Loading.Text />} meta={<Loading.Text width="45%" />} />
                    )}
                    label={loading() ? t().loadingFiles : page().path || props.share.title}
                    restoreKey={`filesv2-share:${props.token}:${page().path}`}
                    paging={paging}
                    row={(item) => {
                      const { path, name, directory } = item();
                      const slot = {
                        get last() {
                          return item() === page().items.at(-1) && !paging.hasMore();
                        },
                      };
                      if (directory)
                        return (
                          <PublicRow
                            loading={loading()}
                            slot={slot}
                            sign={markOf(item())}
                            name={name}
                            meta={p().folder}
                            onOpen={() => browse(path)}
                            end={<Icon name="chevron-right" />}
                          />
                        );
                      const download = downloadFor(path);
                      return (
                        <PublicRow
                          loading={loading()}
                          slot={slot}
                          sign={markOf(item())}
                          picture={entryPictureKind(name) === "image" ? picture("small", path) : undefined}
                          name={name}
                          meta={bytes(item().size)}
                          end={
                            <Button
                              variant="ghost"
                              icon="download"
                              label={p().downloadFile(name)}
                              mutation={download}
                              failed={false}
                              disabled={loading()}
                              action={() => download.mutate(path)}
                            />
                          }
                        />
                      );
                    }}
                  />
                </Show>
              }
              empty={<Empty text={p().empty} illustration={<Illustration name="folder" />} />}
            />
          </Show>
        }
      >
        {(one) => (
          <Show when={entryPictureKind(one().name)}>
            <Show
              when={previewTry() < PREVIEW_TRIES}
              fallback={
                <div class="fp-preview fp-preview-failed">
                  <Failed title={p().previewNotLoaded} text={s().againText} retryLabel={s().again} onRetry={() => setPreviewTry(0)} />
                </div>
              }
            >
              <PublicPreview
                label={p().preview}
                picture={
                  <img
                    src={`${picture("large", one().path)}${previewTry() ? `&try=${previewTry()}` : ""}`}
                    alt=""
                    decoding="async"
                    onError={previewFailed}
                  />
                }
              />
            </Show>
          </Show>
        )}
      </Show>
    </PublicTask>
  );
}
