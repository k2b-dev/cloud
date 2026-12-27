import { query } from "@k2b/stdlib/solid";
import { Button, ButtonLink, useLocale } from "@k2b/ui";
import { createMemo, createSignal, createUniqueId, For, Match, Show, Switch } from "solid-js";
import type { ActivityEntry, ActivityPage, ShareAccessPeriod } from "../activity-contracts";
import type { ShareView } from "../contracts";
import { isCurrentChange, isVersionChange, takeWritten } from "./activity-versions";
import { useBrowserMessages } from "./browser-messages";
import { DetailSection } from "./DetailSection";
import FileVersionRow, { type VersionFile, type VersionLine } from "./FileVersionRow";
import HistoryUnavailable, { isHistoryUnavailable } from "./HistoryUnavailable";
import { type HistoryActions, type HistoryEnvironment, type HistoryRowModel, historyRows } from "./history-actions";
import { useHistoryMessages } from "./history-messages";
import { AccessRow, HistoryRow, SkeletonRows } from "./history-rows";
import { periodHasAccess, type ShareAccess } from "./ShareHistory";
import { versionRuleLine } from "./version-rule-messages";

const RECENT = 4;

export type ItemHistoryProps = {
  env: HistoryEnvironment;
  actions?: HistoryActions;
  directory: boolean;
  file?: VersionFile;
  /** POSIX storage cannot offer an authorized activity history. */
  unavailable?: boolean;
  /** Identity of the item, such as base, location key and path; a new value starts a new history. */
  source: string;
  /** Authorized SSR snapshot of the first page for `source`. */
  initial?: { source: string; page: ActivityPage } | null;
  load: (cursor: string | null, signal: AbortSignal) => Promise<ActivityPage>;
  /**
   * Public links of the item the parent loaded, with their access queries. `loading` until the first link page
   * arrived, `partial` while further link pages are unloaded or failed. Only `complete` lets the history count.
   */
  links?: { items: readonly ShareAccess[]; state: "loading" | "partial" | "complete" };
  /** Activity filtered to this item; the link shows only when the parent has such an address. */
  activityHref?: string;
  onChanged?: () => void;
};

type Line =
  | VersionLine
  | { key: string; time: number; kind: "entry"; row: HistoryRowModel }
  | { key: string; time: number; kind: "access"; share: ShareView; period: ShareAccessPeriod };

/** One newest-first stream: what is loaded, and the time of its oldest loaded item while more may follow. */
type Stream = {
  lines: Line[];
  loaded: boolean;
  hasMore: boolean;
  /** Infinity when a loaded stream has more but nothing yet, so no other row may pass it. */
  oldest: number;
  failed: boolean;
  loadMore: () => Promise<void>;
  retry: () => Promise<void>;
};

const at = (iso: string) => Date.parse(iso);

/**
 * Show the newest four changes, versions and public link accesses together. Older rows wait until
 * every paged stream has read past them. The current file is already known independently of activity.
 */
export default function ItemHistory(props: ItemHistoryProps) {
  const h = useHistoryMessages();
  const t = useBrowserMessages();
  const locale = useLocale();
  const versions = () => props.file?.versions;
  const [opened, setOpened] = createSignal<string | null>(null);
  const rowsId = createUniqueId();
  let rows: HTMLDivElement | undefined;
  let disclosure: HTMLButtonElement | undefined;
  const history = query.createInfinite({
    source: () => props.source,
    enabled: () => !props.unavailable,
    initial:
      props.initial?.source === props.source
        ? { source: props.source, pages: [{ source: props.source, page: props.initial.page }] }
        : undefined,
    loadPage: async (source, { cursor, abortSignal }) => ({ source, page: await props.load(cursor ?? null, abortSignal) }),
    getNextCursor: (result: { source: string; page: ActivityPage }) => result.page.next,
  });
  // Last-good pages survive failed loads, but belong only to the item that produced them.
  const visiblePages = createMemo(() =>
    history
      .pages()
      .filter((result) => result.source === props.source)
      .map((result) => result.page),
  );
  const [expanded, setExpanded] = createSignal(false);
  const activity = createMemo((): Stream => {
    const pages = visiblePages();
    const entries = pages.flatMap((page) => page.items);
    const last = entries.at(-1);
    const hasMore = pages.at(-1)?.next != null;
    return {
      lines: historyRows(entries, { batches: false }).map((row) => ({ key: row.key, time: at(row.lead.time), kind: "entry", row })),
      loaded: pages.length > 0,
      hasMore,
      oldest: last ? at(last.time) : Number.POSITIVE_INFINITY,
      failed: !!history.error(),
      loadMore: () => history.loadMore(),
      retry: () => (hasMore ? history.loadMore() : history.refresh()),
    };
  });
  const access = createMemo((): Stream[] =>
    (props.links?.items ?? []).map(({ share, access: counts }) => {
      const periods = counts.pages().flatMap((page) => page.timeline.items);
      const last = periods.at(-1);
      return {
        lines: periods
          .filter(periodHasAccess)
          .map((period) => ({ key: `access:${share.id}:${period.date}`, time: at(period.date), kind: "access", share, period })),
        loaded: counts.pages().length > 0,
        hasMore: counts.hasMore(),
        oldest: last ? at(last.date) : Number.POSITIVE_INFINITY,
        failed: !!counts.error(),
        loadMore: () => counts.loadMore(),
        retry: () => (counts.pages().length > 0 && counts.hasMore() ? counts.loadMore() : counts.refresh()),
      };
    }),
  );
  // A link whose counts have not arrived joins once they do; until then the history neither counts nor says it is empty.
  const streams = createMemo(() => [activity(), ...access()].filter((stream) => stream.loaded));
  const open = createMemo(() => streams().filter((stream) => stream.hasMore));
  // A restore references its source version. Only its resulting revision identifies the current content.
  const saved = createMemo(() => [...(versions()?.items() ?? [])].sort((a, b) => at(a.created) - at(b.created)));
  const numbers = createMemo(() => new Map(saved().map((version, index) => [version.id, index + 1])));
  const lines = createMemo(() => {
    const visible = streams().flatMap((stream) =>
      stream.lines.filter((line) => open().every((other) => other === stream || line.time > other.oldest)),
    );
    const file = props.file;
    if (file && file.versions.items() && file.versions.state() !== "off") {
      // The change that wrote a version is that version's line: it says who and how, and has no line of its own.
      const written = (by: (change: ActivityEntry) => boolean) => {
        for (const [index, line] of visible.entries()) {
          const found = line.kind === "entry" ? takeWritten(line.row, by) : null;
          if (!found) continue;
          const { taken: change, rest } = found;
          visible.splice(index, 1, ...(rest ? [{ key: rest.key, time: at(rest.lead.time), kind: "entry" as const, row: rest }] : []));
          const { after } = change.lead;
          return { change, restoredFrom: after.visibility === "full" && after.versionId ? numbers().get(after.versionId) : undefined };
        }
        return {};
      };
      const identity = JSON.stringify([props.source, file.entry.resourceId, file.entry.revision, file.entry.modified]);
      // The oldest version first: of saves in a row, each one takes what came before it.
      const retained: VersionLine[] = saved().map((version, index) => {
        const origin = written((change) => isVersionChange(change, version));
        return {
          kind: "version",
          key: identity + version.id,
          // a kept version is dated by its replacement; the change that wrote it knows its own time
          time: at(origin.change?.lead.time ?? version.created),
          number: index + 1,
          saved: version,
          ...origin,
        };
      });
      retained.reverse();
      const current = written((change) => isCurrentChange(change, file.entry));
      retained.unshift({
        kind: "version",
        key: identity,
        time: at(current.change?.lead.time ?? file.entry.modified),
        number: retained.length + 1,
        ...current,
      });
      // Like link access, older versions wait behind any newer unread activity.
      visible.unshift(...retained.filter((line) => !line.saved || line.change || open().every((stream) => line.time > stream.oldest)));
    }
    return visible.sort((a, b) => b.time - a.time);
  });
  const actions = createMemo<HistoryActions | undefined>(() =>
    props.file
      ? {
          ...props.actions,
          version: (entry) => {
            const side = entry.after.visibility === "full" ? entry.after : entry.before.visibility === "full" ? entry.before : null;
            const number = side?.versionId && versions()?.state() === "ready" ? numbers().get(side.versionId) : undefined;
            return number ? { current: number, restorable: null } : null;
          },
          onShowVersions: versions()?.items()
            ? () => {
                setExpanded(true);
                queueMicrotask(() => rows?.querySelector<HTMLButtonElement>('[aria-current="true"]')?.focus());
              }
            : undefined,
        }
      : props.actions,
  );
  /** The stream that holds back the most rows: the one whose loaded items end newest. */
  const limiting = () => open().reduce<Stream | null>((best, stream) => (!best || stream.oldest > best.oldest ? stream : best), null);
  const loaded = () => activity().loaded;
  const more = () => open().length > 0;
  const accessFailed = () => access().some((stream) => stream.failed);
  const accessWaiting = () =>
    props.links?.state === "loading" ||
    (props.links?.items ?? []).some(({ access: counts }) => !counts.pages().length && (counts.loading() || counts.refreshing()));
  const loadingOlder = () => history.loadingMore() || (props.links?.items ?? []).some(({ access: counts }) => counts.loadingMore());
  const complete = () =>
    loaded() &&
    (!versions() || versions()?.state() === "off" || versions()?.state() === "ready") &&
    !more() &&
    !activity().failed &&
    (!props.links || (props.links.state === "complete" && access().every((stream) => stream.loaded && !stream.failed)));
  const shown = () => (expanded() ? lines() : lines().slice(0, RECENT));
  const byKey = createMemo(() => new Map(shown().map((line) => [line.key, line])));
  const older = () => lines().length - RECENT;
  /** The current content is a version too; without a kept one there is nothing to count. */
  const versionCount = () => {
    const kept = versions()?.state() === "ready" ? saved().length : 0;
    return kept ? h().versionCount.replace("{n}", String(kept + 1)) : null;
  };
  const loadNext = () => void limiting()?.loadMore();
  const loadOlder = async (trigger: HTMLButtonElement) => {
    const restoreFocus = trigger.ownerDocument.activeElement === trigger;
    const source = props.source;
    try {
      if (history.error()) await activity().retry();
      else await limiting()?.loadMore();
      if (props.source === source && older() > 0) setExpanded(true);
    } finally {
      // The last page can remove the load control. Keep keyboard users at the newly loaded history,
      // but do not take focus back from another control they used while the request was pending.
      const active = trigger.ownerDocument.activeElement;
      if (props.source === source && restoreFocus && (active === trigger || active === trigger.ownerDocument.body)) {
        if (trigger.isConnected && !trigger.disabled) trigger.focus();
        else (disclosure?.isConnected ? disclosure : rows)?.focus();
      }
    }
  };
  const retryAccess = () => {
    for (const stream of access()) if (stream.failed) void stream.retry();
  };
  const changed = () => {
    void history.refresh();
    props.onChanged?.();
  };
  return (
    <DetailSection
      title={h().history}
      meta={versionCount()}
      end={
        <Show when={!props.unavailable && (!props.file || !complete() || lines().length > 1) && props.activityHref}>
          {(href) => (
            <ButtonLink size="xs" variant="text" class="filesv2-history-link" href={href()}>
              {props.file ? h().allActivity : h().allInActivity}
            </ButtonLink>
          )}
        </Show>
      }
    >
      <div
        class="filesv2-item-history"
        aria-busy={
          history.loading() ||
          (!loaded() && history.refreshing()) ||
          accessWaiting() ||
          versions()?.state() === "loading" ||
          !!versions()?.refreshing()
        }
      >
        <Show when={versions()?.state() === "error"}>
          <p class="filesv2-item-history__line" role="alert">
            {h().versionsFailed}
            <Button size="xs" variant="text" class="filesv2-history-link" onClick={() => void versions()?.refresh()}>
              {h().retry}
            </Button>
          </p>
        </Show>
        <Show when={versions()?.state() === "off"}>
          <p class="filesv2-item-history__line">{t().versionsUnavailable}</p>
        </Show>
        <Show when={versions()?.state() === "loading" || versions()?.refreshing()}>
          <p class="filesv2-item-history__line" role="status">
            {t().loadingDetails}
          </p>
        </Show>
        <Show when={versions()?.state() === "ready" && versions()?.rule()}>
          {(rule) => <p class="filesv2-item-history__line">{versionRuleLine(locale(), rule())}</p>}
        </Show>
        <Switch>
          <Match when={props.unavailable || isHistoryUnavailable(history.error())}>
            <HistoryUnavailable />
          </Match>
          <Match when={!loaded() && history.error()}>
            <p class="filesv2-item-history__line" role="alert">
              <i class="ti ti-alert-triangle" aria-hidden="true" />
              {h().historyFailed}
              <Button size="xs" variant="text" class="filesv2-history-link" onClick={() => void history.refresh()}>
                {h().retry}
              </Button>
            </p>
          </Match>
          <Match when={!loaded() && !lines().length}>
            <p class="sr-only" role="status">
              {h().historyLoading}
            </p>
            <div class="k2-ui" aria-hidden="true">
              <SkeletonRows count={RECENT} />
            </div>
          </Match>
          <Match when={lines().length === 0 && (more() || history.error())}>
            <p class="filesv2-item-history__line" role={history.error() ? "alert" : undefined}>
              <Show when={history.error()}>
                <i class="ti ti-alert-triangle" aria-hidden="true" />
              </Show>
              {history.error() ? h().olderFailed : h().nothingVisibleYet}
              <Button
                size="xs"
                variant="text"
                class="filesv2-history-link"
                loading={loadingOlder()}
                loadingLabel={h().loadingOlder}
                onClick={() => (history.error() ? void activity().retry() : loadNext())}
              >
                {history.error() ? h().retry : h().showOlderUnknown}
              </Button>
            </p>
          </Match>
          <Match when={lines().length === 0 && complete()}>
            <p class="filesv2-item-history__line">{h().noEntries}</p>
          </Match>
          <Match when={lines().length === 0 && accessWaiting()}>
            <p class="sr-only" role="status">
              {h().accessLoading}
            </p>
            <div class="k2-ui" aria-hidden="true">
              <SkeletonRows count={RECENT} />
            </div>
          </Match>
          <Match when={lines().length === 0 && !accessFailed() && props.links?.state === "partial"}>
            <p class="filesv2-item-history__line">{h().linksIncomplete}</p>
          </Match>
        </Switch>
        <Show when={lines().length > 0}>
          <div ref={rows} id={rowsId} class="filesv2-history-rows k2-ui" role="list" tabindex="-1">
            <For each={Array.from(byKey().keys())}>
              {(key) => {
                const line = () => byKey().get(key);
                const row = () => {
                  const item = line();
                  return item?.kind === "entry" ? item.row : null;
                };
                const access = () => {
                  const item = line();
                  return item?.kind === "access" ? item : null;
                };
                const version = () => {
                  const item = line();
                  return item?.kind === "version" ? item : null;
                };
                return (
                  <Switch>
                    <Match when={version()}>
                      {(item) => (
                        <FileVersionRow
                          file={props.file!}
                          line={item()}
                          env={props.env}
                          open={opened() === key}
                          onActivity={() => void history.refresh()}
                          onToggle={() => setOpened(opened() === key ? null : key)}
                        />
                      )}
                    </Match>
                    <Match when={row()}>
                      {(entry) => (
                        <HistoryRow
                          row={entry()}
                          env={props.env}
                          actions={actions()}
                          context={props.directory ? "activity" : "item"}
                          directory={props.directory ? undefined : false}
                          dated={false}
                          variant="detail"
                          onChanged={changed}
                        />
                      )}
                    </Match>
                    <Match when={access()}>{(item) => <AccessRow share={item().share} period={item().period} env={props.env} />}</Match>
                  </Switch>
                );
              }}
            </For>
          </div>
          <div class="filesv2-item-history__more">
            <Show when={(expanded() || older() <= 0) && (more() || (loaded() && history.error()))}>
              <Button
                size="xs"
                variant="text"
                class="filesv2-history-link"
                loading={loadingOlder()}
                loadingLabel={h().loadingOlder}
                onClick={(event) => void loadOlder(event.currentTarget)}
              >
                {history.error() ? h().retry : h().showOlderUnknown}
              </Button>
            </Show>
            <Show when={older() > 0}>
              <Button
                size="xs"
                variant="text"
                class="filesv2-history-link"
                ref={disclosure}
                aria-expanded={expanded()}
                aria-controls={rowsId}
                onClick={() => setExpanded(!expanded())}
              >
                {expanded()
                  ? h().showLess
                  : older() > 0 && complete()
                    ? h().showOlder.replace("{count}", String(older()))
                    : h().showOlderUnknown}
              </Button>
            </Show>
          </div>
          <Show when={loaded() && history.error()}>
            <p class="filesv2-item-history__line" role="alert">
              <i class="ti ti-alert-triangle" aria-hidden="true" />
              {h().olderFailed}
            </p>
          </Show>
        </Show>
        <Show when={loaded() && accessWaiting() && lines().length > 0}>
          <p class="sr-only" role="status">
            {h().accessLoading}
          </p>
        </Show>
        <Show when={loaded() && accessFailed()}>
          <p class="filesv2-item-history__line" role="alert">
            <i class="ti ti-alert-triangle" aria-hidden="true" />
            {h().accessFailed}
            <Button size="xs" variant="text" class="filesv2-history-link" onClick={retryAccess}>
              {h().retry}
            </Button>
          </p>
        </Show>
      </div>
    </DetailSection>
  );
}
