import { downloadArchive } from "@k2b/filegate/utils";
import { fileIcons, text } from "@k2b/stdlib";
import { Button, List, Notice, Row, useLocale, useToast } from "@k2b/ui/v2";
import { createSignal, For, onCleanup, Show } from "solid-js";
import { ErrorSchema, type PublicShare } from "../contracts";
import { useBrowserMessages } from "./browser-messages";
import { apiFailure } from "./file-preview";
import { useFilesMessages } from "./messages";
import { PublicFacts, PublicHead } from "./PublicFrame";
import { publicClient } from "./public-client";
import type { PublicFact } from "./public-facts";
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
const markOf = (item: { name: string; directory: boolean }) => {
  const kind = { name: item.name, type: item.directory ? ("directory" as const) : ("file" as const) };
  const icon = fileIcons.getFileIcon(kind).split(" ")[0]!.replace(/^ti-/, "");
  return { icon, color: item.directory ? "#d97706" : CATEGORY_COLORS[fileIcons.getFileCategory(kind)] };
};

/**
 * A download link for a visitor (ported from cloud-dev/w4-grids-home v3, `p-pubdoc`): the share's sign, title and
 * sentence with the one action, downloading everything as one archive; the sender's note, the facts, and then its
 * entries. A file downloads through a short lease, a folder opens in place.
 */
export default function PublicShareList(props: { token: string; share: PublicShare; facts: PublicFact[] }) {
  const b = useBrowserMessages();
  const t = useFilesMessages();
  const p = usePublicMessages();
  const locale = useLocale();
  const toast = useToast();
  const bytes = (value: number) => text.pprintBytes(value, { locale: locale() });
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
    } catch (error) {
      toast(error instanceof Error ? error.message : t().downloadFailed, { status: "bad" });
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
    } catch (error) {
      toast(error instanceof Error ? error.message : t().downloadFailed, { status: "bad" });
    } finally {
      setBusy(null);
    }
  };
  const all = () => (
    <Button variant="primary" icon="file-zip" busy={busy() === "*"} onClick={() => void downloadAll()}>
      {p().downloadAll}
    </Button>
  );
  return (
    <>
      <PublicHead
        icon="folder-share"
        title={props.share.title}
        sentence={props.share.note ?? p().downloadSentence}
        action={<div class="fp-pub-acts">{all()}</div>}
      />
      <PublicFacts facts={props.facts} />
      <section class="fp-pub-entries" aria-label={props.share.title} aria-busy={loading() ? "true" : undefined}>
        <Show when={history().length}>
          <div class="fp-pub-path">
            <Button variant="text" icon="arrow-left" disabled={loading()} onClick={() => void browse(history().at(-1) ?? "", false, true)}>
              {p().back}
            </Button>
            <span>{page().path}</span>
          </div>
        </Show>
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
        <Show when={page().items.length} fallback={<p class="fp-pub-empty">{p().empty}</p>}>
          <List label={page().path || props.share.title}>
            <For each={page().items}>
              {(item) =>
                item.directory ? (
                  <Row
                    lines={[item.name]}
                    mark={markOf(item)}
                    meta={b().folder}
                    onOpen={loading() ? undefined : () => void browse(item.path)}
                    end={<i class="ti ti-chevron-right fp-pub-forward" aria-hidden="true" />}
                  />
                ) : (
                  <Row
                    lines={[item.name]}
                    mark={markOf(item)}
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
          </List>
        </Show>
        <Show when={page().next}>
          <div class="fp-pub-more">
            <Button busy={loading()} onClick={() => void browse(page().path, true)}>
              {b().moreShares}
            </Button>
          </div>
        </Show>
      </section>
      {/* the phone: the one action under the entries, across the column */}
      <div class="fp-pub-down">{all()}</div>
    </>
  );
}
