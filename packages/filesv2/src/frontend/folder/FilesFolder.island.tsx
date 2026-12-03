import { startOfDay, text } from "@k2b/stdlib";
import { query as queries } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import { Bar, type Column, FilterBar, HeadSearch, Icon, ListOrder, Notice, Pane, Path, Table, Text, Tiles, Workspace } from "@k2b/ui/v2";
import { createMemo, createSignal, Match, Switch } from "solid-js";
import { apiClient } from "../../api/client";
import type { BaseSummary, FileEntry } from "../../contracts";
import { baseLabel } from "../base-label";
import { apiFailure } from "../file-preview";
import { useStartMessages } from "../start/start-messages";
import { filesUrl } from "../urls";
import { entrySign, pictureOf } from "../v2/entry-sign";
import { createAction, FilesNav } from "../v2/files-nav";
import { useFolderMessages } from "./folder-messages";
import type { FilesFolderProps, FolderLayout } from "./folder-model";
import { type FolderListState, folderQuery } from "./folder-query";

const parentOf = (path: string) => path.split("/").slice(0, -1).join("/");

/**
 * A folder on v2 (cloud-dev/files-v2-mockup v4, image 01): its things grouped as folders and files, with who changed
 * them, whether they are shared and how large they are; as rows, tiles or levels. The address holds the storage, the
 * path, the kind filter, the search, the order and the layout, so reload and back show the same.
 */
export default function FilesFolder(props: FilesFolderProps) {
  const t = useFolderMessages();
  const s = useStartMessages();
  const locale = useLocale();
  const query = createMemo(() => folderQuery(locale()));
  const label = (base: BaseSummary) => baseLabel(base, { personal: s().personal }, locale());
  const number = (value: number) => new Intl.NumberFormat(locale()).format(value);
  const bytes = (value: number) => text.pprintBytes(value, { mode: "si", locale: locale() });

  // ── the address: everything of the list lives in it; a change loads the folder as the server reads it ──
  const pageParams = (path: string, layout: FolderLayout) => {
    const params = new URLSearchParams({ base: props.base.id });
    if (path) params.set("path", path);
    if (layout !== "list") params.set("layout", layout);
    return params;
  };
  const href = (state: FolderListState, layout: FolderLayout = props.layout, path = props.path) =>
    `/app/filesv2?${query().serialize(state, pageParams(path, layout))}`;
  /** Another folder of the storage, in the same layout and order, without the search. */
  const folderHref = (path: string) => href({ ...props.state, search: undefined }, props.layout, path);
  const go = (state: FolderListState) => window.location.assign(href(state));

  // ── the first page came with the page; later ones load as the list reaches its end ──
  const pages = queries.createInfinite({
    source: () => href(props.state),
    initial: props.directory ? { source: href(props.state), pages: [props.directory] } : undefined,
    loadPage: async (_source, { cursor, abortSignal }) => {
      const sort = props.state.sort ?? { field: "name", direction: "asc" };
      const response = await apiClient.bases[":baseId"].entries.$get(
        {
          param: { baseId: props.base.id },
          query: {
            path: props.path,
            sort: sort.field,
            order: sort.direction,
            type: props.state.filters.type ?? "all",
            groupFolders: "true",
            facts: "1",
            ...(cursor ? { after: cursor } : {}),
          },
        },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) await apiFailure(response, t().more);
      return response.json();
    },
    getNextCursor: (page: { next: string | null }) => page.next,
  });
  const loaded = () => pages.pages().length > 0;
  const entries = createMemo(() => pages.pages().flatMap((page) => page.items));
  const results = () => {
    const count = pages.hasMore() ? `${number(entries().length)}+` : number(entries().length);
    const size = entries().reduce((sum, entry) => sum + (entry.directory ? 0 : entry.size), 0);
    return size > 0 ? t().entriesSize({ count, size: bytes(size) }) : t().entries(count);
  };

  // ── what a row says ──
  const time = (iso: string) => {
    const at = new Date(iso);
    const clock = new Intl.DateTimeFormat(locale(), { timeZone: props.timeZone, hour: "2-digit", minute: "2-digit" }).format(at);
    const today = startOfDay(new Date(props.now), { timeZone: props.timeZone });
    const yesterday = startOfDay(new Date(today.getTime() - 1), { timeZone: props.timeZone });
    if (at >= today) return t().today(clock);
    if (at >= yesterday) return t().yesterday(clock);
    return new Intl.DateTimeFormat(locale(), { timeZone: props.timeZone, day: "2-digit", month: "2-digit", year: "numeric" }).format(at);
  };
  const shared = (entry: FileEntry) => {
    const links = entry.facts?.links ?? 0;
    return links === 0 ? (
      ""
    ) : (
      <Text muted>
        <Icon name="link" /> {links === 1 ? t().link : t().links(links)}
      </Text>
    );
  };
  /** A folder opens as this page, in the same layout and order; a file beside its folder (its detail is the old page). */
  const openHref = (entry: FileEntry) =>
    entry.directory ? folderHref(entry.path) : filesUrl(props.base.id, parentOf(entry.path), null, entry.path);
  const mark = (entry: FileEntry) => ({ ...entrySign(entry), image: pictureOf(props.base.id, entry, "small") });
  const meta = (entry: FileEntry) =>
    [
      entry.facts?.author?.name.split(" ")[0],
      time(entry.modified),
      entry.directory ? undefined : bytes(entry.size),
      entry.facts?.links ? t().link : undefined,
    ]
      .filter(Boolean)
      .join(" · ");

  const columns: Column<FileEntry>[] = [
    { title: t().name, rest: true, width: { min: 220, default: 320 }, mark, cell: (entry) => entry.name },
    {
      title: t().changed,
      width: { min: 150, default: 190 },
      drop: true,
      avatar: (entry) => (entry.facts?.author ? { name: entry.facts.author.name } : undefined),
      cell: (entry) => time(entry.modified),
    },
    { title: t().shared, width: { min: 90, default: 110 }, drop: true, cell: shared },
    { title: t().size, width: { fixed: 100 }, align: "end", drop: true, cell: (entry) => (entry.directory ? "" : bytes(entry.size)) },
  ];
  const groupOf = (entry: FileEntry) => {
    const folders = entries().filter((item) => item.directory).length;
    return entry.directory
      ? { key: "folders", head: () => t().folders, meta: number(folders) }
      : { key: "files", head: () => t().files, meta: number(entries().length - folders) };
  };

  // ── levels: a folder opens its things in place, loaded the first time ──
  const [children, setChildren] = createSignal<ReadonlyMap<string, FileEntry[]>>(new Map());
  const loadChildren = async (entry: FileEntry, signal: AbortSignal) => {
    const response = await apiClient.bases[":baseId"].entries.$get(
      { param: { baseId: props.base.id }, query: { path: entry.path, groupFolders: "true", facts: "1" } },
      { init: { signal } },
    );
    if (!response.ok) await apiFailure(response, t().more);
    const page = await response.json();
    setChildren((current) => new Map(current).set(entry.path, page.items));
  };

  const pathItems = () => {
    const parts = props.path.split("/").filter(Boolean);
    return [
      { label: label(props.base), href: folderHref("") },
      ...parts.map((part, index) => ({ label: part, href: folderHref(parts.slice(0, index + 1).join("/")) })),
    ];
  };
  const layouts: FolderLayout[] = ["list", "grid", "tree"];
  const layoutWord = (layout: FolderLayout) => (layout === "grid" ? t().grid : layout === "tree" ? t().tree : t().list);

  return (
    <Workspace
      sidebar={
        <FilesNav
          bases={props.bases}
          shareCount={props.shareCount}
          current={{ baseId: props.base.id, path: props.path, pages: props.tree }}
        />
      }
      primary={createAction(props.bases, s().create)}
    >
      <Pane
        label={pathItems().at(-1)!.label}
        head={
          <Bar
            start={<Path label={t().folders} items={pathItems()} />}
            end={
              <HeadSearch
                name="q"
                label={t().search}
                value={props.state.search ?? ""}
                send={{
                  action: "/app/filesv2",
                  params: query().serialize({ ...props.state, search: undefined }, pageParams(props.path, props.layout)),
                  onSearch: (search) => go({ ...props.state, search: search || undefined }),
                }}
              />
            }
          />
        }
        status={
          <FilterBar
            query={query()}
            state={props.state}
            onChange={go}
            base={query().reset()}
            icons={{ type: "category" }}
            results={loaded() ? results() : undefined}
            end={<ListOrder query={query()} state={props.state} onChange={go} />}
            display={[
              {
                // how the folder lays out its things: one choice, kept in the address
                title: t().layout,
                items: layouts.map((layout) => ({
                  label: layoutWord(layout),
                  value: layout,
                  icon: layout === "grid" ? "layout-grid" : layout === "tree" ? "list-tree" : "list",
                })),
                choice: props.layout,
                onChoose: (value) => {
                  const layout = layouts.find((item) => item === value);
                  if (layout) window.location.assign(href(props.state, layout));
                },
              },
            ]}
          />
        }
      >
        <Switch>
          <Match when={pages.error() && !loaded()}>
            <Notice tone="bad" actions={[{ label: t().retry, onClick: () => void pages.refresh() }]}>
              {t().failed}
            </Notice>
          </Match>
          <Match when={props.layout === "grid"}>
            <Tiles
              variant="media"
              label={t().files}
              items={entries().map((entry) => {
                const sign = entrySign(entry);
                return {
                  key: entry.path,
                  icon: sign.icon,
                  color: sign.color,
                  kind: sign.kind,
                  title: entry.name,
                  meta: entry.directory ? time(entry.modified) : bytes(entry.size),
                  image: pictureOf(props.base.id, entry, "large"),
                  href: openHref(entry),
                  ...(entry.facts?.links ? { sign: { icon: "link", label: t().link } } : {}),
                };
              })}
            />
          </Match>
          <Match when={true}>
            <Table
              label={t().files}
              rowKey={(entry) => entry.path}
              columns={columns}
              rows={entries()}
              loading={!loaded() && pages.loading()}
              paging={pages}
              open={(entry) => ({ href: openHref(entry) })}
              {...(props.layout === "tree"
                ? {
                    tree: {
                      children: (entry: FileEntry) => children().get(entry.path),
                      branch: (entry: FileEntry) => entry.directory,
                      load: (entry: FileEntry, context: { signal: AbortSignal }) => loadChildren(entry, context.signal),
                    },
                  }
                : { group: groupOf })}
              empty={{ icon: "folder", text: t().empty }}
              phone={(entry) => ({ lines: [entry.name, meta(entry)], mark: mark(entry) })}
            />
          </Match>
        </Switch>
      </Pane>
    </Workspace>
  );
}
