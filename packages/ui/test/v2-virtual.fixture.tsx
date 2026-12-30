import { query } from "@k2b/stdlib/solid";
import { batch, createMemo, createSignal, DEV, onMount, Show } from "solid-js";
import { LocaleProvider } from "../src/intl/locale";
import {
  Avatar,
  Button,
  Dialog,
  Inline,
  Menu,
  Pane,
  Popover,
  Row,
  type RowsHandle,
  Section,
  Table,
  type TableHandle,
  Text,
  VirtualList,
  type VirtualListRender,
  Workspace,
} from "../src/v2";

export type VirtualScene = {
  mode: "list" | "group" | "table" | "tree";
  initial: number;
  total: number;
  paging?: boolean;
  backwards?: boolean;
  /** Another view already requested the next page when this view opens at the given key. */
  initialDuringLoad?: string;
  lines?: 1 | 2;
  grouped?: boolean;
  groupAction?: boolean;
  /** The group's action is a menu ("Group N actions") of one entry. */
  groupMenu?: boolean;
  grid?: boolean;
  selectable?: boolean;
  /** In a `popover` the list stands in the panel behind the button "Open"; with `foot`, buttons stand below it. */
  layout?: "section" | "dialog" | "document" | "split" | "popover";
  foot?: boolean;
  cachedEmpty?: boolean;
  cachedRetry?: boolean;
  pastTree?: boolean;
  nonVirtual?: boolean;
  /** Each row has a menu "…". */
  menus?: boolean;
  /** The table's first column starts with an icon. */
  marks?: boolean;
  /** Each row of a list has a context menu (`Menu.Context`), at the page's end. */
  contextMenus?: boolean;
  /** A list makes its rows with `row` (by key, reactive) instead of `children` (by object and place). */
  rows?: boolean;
  /** A two-line row's second line says its place ("Place N"), as its maker got it. */
  showIndex?: boolean;
  /** The page runs the page swap of `@k2b/ssr/nav`, installed before the list hydrates. */
  pageSwap?: boolean;
  /** The list's `restoreKey` names the source of the pages it shows ("entries:0"), as an app derives it. */
  sources?: boolean;
  /** The list's `restoreKey` is read from its rows and stays "entries" while they change, as a key from a model does. */
  keyFromRows?: boolean;
  /** The list has no `restoreKey`: its rows exist only in the browser, and it keeps no place. */
  noKey?: boolean;
  /** A list draws its rows in its own markup, 57 px each (`rowHeight`), and its loading rows in their shape (`loadingRow`). */
  own?: boolean;
  /** Each `Row` is a person with a time, and the list gives its loading rows that shape (`loadingShape`). */
  people?: boolean;
  fullDividers?: boolean;
  /**
   * The list stands in its pane's flow in a part that `hide` takes out (`display: none`) and shows again, as a record's
   * tabs do; while it is out, details of the given height stand in the same scroller instead.
   */
  hideable?: boolean;
  /** The list comes only with `arrive`, beside a box (`data-probe`) that stands one level above it, as rows that load. */
  arriving?: boolean;
  /** The list's own words in this language (`LocaleProvider`), such as the German failure at its end; English without. */
  locale?: "de";
};
type Entry = { id: string; name: string; index: number };
const entry = (index: number): Entry => ({ id: `row-${index}`, name: `Entry ${index}`, index });
const range = (start: number, end: number) => Array.from({ length: end - start }, (_, offset) => entry(start + offset));

declare global {
  interface Window {
    __virtualConfig: VirtualScene;
    __virtual: {
      calls: number;
      aborted: number;
      fail: boolean;
      invalid: boolean;
      emptyPage: boolean;
      cache: boolean;
      emptySource: boolean;
      renderedCells: number;
      cursors: string[];
      keyReads: Record<string, number>;
      setKeyPrefix: (prefix: string) => void;
      swapPaging: () => void;
      cacheFrames: number[];
      prune: (count: number) => void;
      resetQuery: () => Promise<void>;
      selected: () => readonly string[];
      release: () => void;
      replace: (count: number) => void;
      /** Puts new rows ("New 0" …) before the ones there are, as a live list does with new entries. */
      prepend: (count: number) => void;
      /** Moves the row at `index` to the start, as a live list does with an entry that changed. */
      moveToTop: (index: number) => void;
      /** Takes the rows with these IDs away, as a live list does with deleted entries. */
      drop: (ids: readonly string[]) => void;
      /** Other rows in the same list, as an app shows another page's rows without a new list. */
      show: (start: number, count: number) => void;
      /** The name of what the list shows (`restoreKey`, "entries" at first). */
      name: (key: string) => void;
      /** A new name and the list's end in one batch, as a parent's `Show` ends the list while a search changes it. */
      renameAndRemove: (key: string) => void;
      /** Asks for another source (its first page from `start`); with `holdFirst` its first page waits for `release`. */
      setSource: (start: number) => void;
      holdFirst: boolean;
      /** A fresh response: the same rows with the same keys, each a new object. */
      refresh: () => void;
      /** Puts the first row a second time at the start: a repeated key. */
      duplicate: () => void;
      remove: () => void;
      update: (index: number, name: string) => void;
      /** The list's or the table's `reveal` (`RowsHandle`). */
      reveal: (rowKey: string) => boolean;
      /** The table's `focus` (`TableHandle`). */
      focus: (rowKey: string) => boolean;
      /**
       * Takes the rows with these IDs away and puts `added` new rows ("New 0" …) first, then reveals `rowKey`, all in
       * one batch, as an app does when a refetch lands and it moves to the next row in the same update.
       */
      changeAndReveal: (ids: readonly string[], added: number, rowKey: string) => boolean;
      /** Takes the list's part out of the page (`display: none`) for details of `details` px, or shows it again. */
      hide: (hidden: boolean, details?: number) => void;
      /** Mounts the list of an `arriving` scene. */
      arrive: () => void;
    };
    __virtualHydrated: boolean;
    __virtualDev: boolean;
    __virtualCacheProbe?: { start: () => void; done: boolean; maxGap: number; tasks: number[] };
    __virtualSSRFirst?: Element;
    __virtualSSRBox?: { top: number; height: number };
    /** The scroller's height of content in the server markup, before the client measured a row. */
    __virtualSSRScroll?: number;
  }
}

type Page = { items: readonly Entry[]; nextCursor: string | null; source: number };

const VirtualContent = (props: VirtualScene & { remove: () => void }) => {
  const [keyPrefix, setKeyPrefix] = createSignal("");
  const [placeKey, setPlaceKey] = createSignal("entries");
  const [pagingVersion, setPagingVersion] = createSignal(0);
  const [pruned, setPruned] = createSignal(props.backwards ? -50 : 0);
  const [source, setSource] = createSignal(0);
  const [override, setOverride] = createSignal<readonly Entry[]>();
  const [hidden, setHidden] = createSignal(false);
  const [arrived, setArrived] = createSignal(!props.arriving);
  const [details, setDetails] = createSignal(0);
  let added = 0;
  const [selected, setSelected] = createSignal<readonly string[]>([]);
  const [patches, setPatches] = createSignal<ReadonlyMap<number, string>>(new Map());
  const [fakeError, setFakeError] = createSignal<Error | null>(null);
  // More than one viewport of children keeps the branch tail offscreen before and after the scroll.
  const children = range(1, props.pastTree ? 101 : 1);
  const cursors: string[] = [];
  let release = () => {};
  let rowsHandle: RowsHandle & Partial<TableHandle> = { reveal: () => false };
  const state = {
    calls: 0,
    aborted: 0,
    fail: false,
    invalid: false,
    emptyPage: false,
    cache: props.cachedEmpty ?? false,
    emptySource: false,
    renderedCells: 0,
    cursors,
    keyReads: {} as Record<string, number>,
    setKeyPrefix,
    swapPaging: () => setPagingVersion((before) => before + 1),
    cacheFrames: [] as number[],
    prune: setPruned,
    resetQuery: async () => {
      await Promise.resolve();
      setOverride(undefined);
      setSource(500);
    },
    selected,
    release: () => release(),
    replace: (count: number) => setOverride(range(0, count)),
    prepend: (count: number) => {
      const first = added;
      added += count;
      setOverride([
        ...Array.from({ length: count }, (_, offset) => ({
          id: `new-${first + offset}`,
          name: `New ${first + offset}`,
          index: 100000 + first + offset,
        })),
        ...rows(),
      ]);
    },
    moveToTop: (index: number) => {
      const before = rows();
      setOverride([before[index]!, ...before.slice(0, index), ...before.slice(index + 1)]);
    },
    drop: (ids: readonly string[]) => setOverride(rows().filter((row) => !ids.includes(row.id))),
    show: (start: number, count: number) => setOverride(range(start, start + count)),
    name: setPlaceKey,
    renameAndRemove: (key: string) =>
      batch(() => {
        setPlaceKey(key);
        props.remove();
      }),
    setSource: (start: number) => {
      setOverride(undefined);
      setSource(start);
    },
    holdFirst: false,
    refresh: () => setOverride(rows().map((row) => ({ ...row }))),
    duplicate: () => setOverride([rows()[0]!, ...rows()]),
    update: (index: number, name: string) => setPatches((before) => new Map([...before, [index, name]])),
    reveal: (rowKey: string) => rowsHandle.reveal(rowKey),
    focus: (rowKey: string) => rowsHandle.focus?.(rowKey) ?? false,
    changeAndReveal: (ids: readonly string[], count: number, rowKey: string) =>
      batch(() => {
        const first = added;
        added += count;
        const fresh = Array.from({ length: count }, (_, offset) => ({
          id: `new-${first + offset}`,
          name: `New ${first + offset}`,
          index: 100000 + first + offset,
        }));
        setOverride([...fresh, ...rows().filter((row) => !ids.includes(row.id))]);
        return rowsHandle.reveal(rowKey);
      }),
    remove: props.remove,
    hide: (hidden: boolean, details = 0) =>
      batch(() => {
        setDetails(details);
        setHidden(hidden);
      }),
    arrive: () => setArrived(true),
  };
  const rowKey = createMemo(() => {
    const prefix = keyPrefix();
    return (row: Entry) => {
      state.keyReads[prefix] = (state.keyReads[prefix] ?? 0) + 1;
      return `${prefix}${row.id}`;
    };
  });
  const initial = props.pastTree ? [entry(0), ...range(6000, 6200)] : range(0, props.initial);
  const q = query.createInfinite<number, Page, string>({
    source,
    initial: { source: 0, pages: [{ items: initial, nextCursor: props.paging ? String(props.initial) : null, source: 0 }] },
    getNextCursor: (page) => page.nextCursor,
    loadPage: async (start, { cursor, abortSignal: signal }) => {
      if (cursor === undefined) {
        const first: Page = { items: state.emptySource ? [] : range(start, start + 50), nextCursor: String(start + 50), source: start };
        if (!state.holdFirst) return first;
        state.holdFirst = false;
        return new Promise<Page>((resolve) => {
          release = () => resolve(first);
        });
      }
      if (state.cache) window.__virtualCacheProbe?.start();
      state.calls++;
      state.cursors.push(cursor);
      if (state.cache) {
        state.cacheFrames.push(Number(Reflect.get(window, "__virtualFrame")));
        return { items: [], nextCursor: String(Number(cursor) + 1), source: start };
      }
      return new Promise<Page>((resolve, reject) => {
        signal.addEventListener(
          "abort",
          () => {
            state.aborted++;
            reject(new Error("aborted"));
          },
          { once: true },
        );
        release = () => {
          if (state.fail) {
            state.fail = false;
            reject(new Error("offline"));
            return;
          }
          const end = Math.min(Number(cursor) + 30, props.total);
          const items = state.emptyPage ? [] : range(Number(cursor), end);
          state.emptyPage = false;
          resolve({ items, nextCursor: end < props.total ? String(end) : null, source: start });
        };
      });
    },
  });
  const rows = createMemo(() =>
    (override() ?? q.pages().flatMap((page) => page.items))
      .filter((row) => row.index >= pruned())
      .map((row) => {
        const name = patches().get(row.index);
        return name === undefined ? row : { ...row, name };
      }),
  );
  // A query-owned error (including a cursor-progress failure) must show recovery without a UI retry loop.
  const paging = createMemo(() => {
    if (props.backwards)
      return {
        hasMore: (): boolean => false,
        loadingMore: (): boolean => false,
        error: (): null => null,
        loadMore: async () => {},
        hasPrevious: () => rows()[0]?.index === 0,
        loadPrevious: async () => {
          state.calls++;
          if (state.fail) {
            state.fail = false;
            throw new Error("failed to read the previous page");
          }
          setOverride([...range(-50, 0), ...rows()]);
        },
      };
    pagingVersion();
    return props.paging
      ? {
          hasMore: q.hasMore,
          loadingMore: q.loadingMore,
          error: () => fakeError() ?? q.error(),
          loadMore: () => {
            if (state.invalid) {
              state.invalid = false;
              state.calls++;
              setFakeError(new Error("cursor did not advance"));
              return Promise.resolve();
            }
            setFakeError(null);
            return q.loadMore();
          },
        }
      : undefined;
  });
  // a group's action can change while the list stands, such as when what it leads to changes
  const [actionWord, setActionWord] = createSignal("Show group");
  const initialKey = props.initialDuringLoad ?? (props.backwards ? "row-60" : undefined);
  onMount(() => {
    window.__virtual = state;
    window.__virtualDev = Boolean(DEV);
    Reflect.set(window, "__virtualActionWord", setActionWord);
    if (props.initialDuringLoad) void q.loadMore();
  });
  /** One list row from its row and its place, read as they change (`row`) or as they were made (`children`). */
  const listRow = (row: () => Entry, index: () => number) => {
    state.renderedCells++;
    const made = () => (
      <Row
        lines={props.lines === 2 ? [row().name, props.showIndex ? `Place ${index()}` : "Second line"] : [row().name]}
        avatar={props.people ? { name: row().name } : undefined}
        time={props.people ? "12:00" : undefined}
        onOpen={() => {}}
        end={props.menus ? <Menu label={`${row().name} actions`} items={[{ label: "Rename", onClick: () => undefined }]} /> : undefined}
        select={
          props.selectable
            ? {
                selected: selected().includes(row().id),
                onChange: (on) => setSelected((before) => [...before.filter((id) => id !== row().id), ...(on ? [row().id] : [])]),
              }
            : undefined
        }
      />
    );
    return props.contextMenus ? <Menu.Context items={[{ label: "Rename", onClick: () => undefined }]}>{made()}</Menu.Context> : made();
  };
  // the app's own row: a 32 px lead and the name, flush with the list's edge; its loading row is the same shape, empty
  const ownRow = (name?: string) => (
    <div
      class="own-row"
      style={{
        display: "flex",
        "align-items": "center",
        gap: "12px",
        height: "100%",
        "box-sizing": "border-box",
        "border-bottom": "1px solid #ddd",
      }}
    >
      <span class="own-lead" style={{ width: "32px", height: "32px", background: "#eee", flex: "none" }} />
      <span style={{ background: name ? undefined : "#eee", "min-width": "120px" }}>{name ?? " "}</span>
    </div>
  );
  const render: VirtualListRender<Entry> = props.own
    ? { row: (row) => ownRow(row().name) }
    : props.rows
      ? { row: (row, index) => listRow(row, index) }
      : {
          children: (row, index) =>
            listRow(
              () => row,
              () => index,
            ),
        };
  const content = () => (
    <>
      <Show
        when={props.mode === "table" || props.mode === "tree"}
        fallback={
          <VirtualList
            items={rows()}
            rowKey={rowKey()}
            label="Entries"
            restoreKey={
              props.noKey
                ? undefined
                : props.sources
                  ? `entries:${q.pages()[0]?.source ?? source()}`
                  : props.keyFromRows
                    ? `${placeKey()}${rows().length < 0 ? ":none" : ""}`
                    : placeKey()
            }
            lines={props.lines}
            fullDividers={props.fullDividers}
            marked={props.selectable}
            initialKey={initialKey}
            paging={paging()}
            group={
              props.mode === "group"
                ? (row) => ({
                    key: String(Math.floor(row.index / 10)),
                    label: `Group ${Math.floor(row.index / 10)}`,
                    action: props.groupMenu
                      ? {
                          label: `Group ${Math.floor(row.index / 10)} actions`,
                          items: [{ label: `${actionWord()} ${Math.floor(row.index / 10)}`, onClick: () => undefined }],
                        }
                      : props.groupAction
                        ? {
                            label: `${actionWord()} ${Math.floor(row.index / 10)}`,
                            href: `#${actionWord().toLowerCase().replace(" ", "-")}-${Math.floor(row.index / 10)}`,
                          }
                        : undefined,
                  })
                : undefined
            }
            {...render}
            rowHeight={props.own ? 57 : undefined}
            loadingRow={props.own ? () => ownRow() : undefined}
            loadingShape={props.people ? { lead: "avatar", time: true } : undefined}
            ref={(handle) => {
              rowsHandle = handle;
            }}
          />
        }
      >
        <Table
          ref={(handle) => {
            rowsHandle = handle;
          }}
          rows={rows()}
          rowKey={rowKey()}
          menu={props.menus ? () => [{ label: "Rename", onClick: () => undefined }] : undefined}
          columns={[
            {
              title: "Name",
              mark: props.marks ? (row) => ({ icon: "file", label: row.name }) : undefined,
              width: { fixed: 300 },
              cell: (row) => {
                state.renderedCells++;
                if (props.people)
                  return (
                    <Inline>
                      <Avatar name={row.name} decorative />
                      <Text weight="strong">{row.name}</Text>
                    </Inline>
                  );
                return props.lines === 2 ? { lines: [row.name, "Second line"] } : row.name;
              },
            },
          ]}
          empty={{ text: "No entries" }}
          label="Entries"
          sticky={props.grid}
          virtual={props.nonVirtual ? undefined : { initialKey, restoreKey: props.noKey ? undefined : placeKey(), lines: props.lines }}
          paging={props.pastTree ? undefined : paging()}
          loadingShape={props.marks ? { lead: "mark" } : props.people ? { lead: "avatar" } : undefined}
          group={
            props.grouped
              ? (row) => ({
                  key: String(Math.floor(row.index / 10)),
                  head: () => `Group ${Math.floor(row.index / 10)}`,
                  action: props.groupAction
                    ? { label: `Show group ${Math.floor(row.index / 10)}`, href: `#group-${Math.floor(row.index / 10)}` }
                    : undefined,
                })
              : undefined
          }
          open={() => ({ onOpen: () => {} })}
          select={
            props.selectable ? { selected: selected(), onChange: setSelected, all: "All entries", row: (row) => row.name } : undefined
          }
          phone={(row) => {
            state.renderedCells++;
            return {
              lines: [row.name, "Second line"],
              mark: props.marks ? { icon: "file" } : undefined,
              avatar: props.people ? { name: row.name } : undefined,
            };
          }}
          tree={
            props.mode === "tree"
              ? {
                  children: (row) => (props.pastTree && row.index === 0 ? children : undefined),
                  branch: (row) => props.pastTree === true && row.index === 0,
                  expanded: props.pastTree ? ["row-0"] : undefined,
                  more: (row) => (props.pastTree && row.index === 0 ? true : undefined),
                  loadMore: async (_parent, { signal }) => {
                    state.calls++;
                    await new Promise<void>((resolve, reject) => {
                      signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
                      release = resolve;
                    });
                  },
                }
              : undefined
          }
        />
      </Show>
    </>
  );
  return props.layout === "document" ? (
    content()
  ) : (
    <Workspace>
      {props.layout === "split" ? (
        <Pane.Split>
          <Pane label="Entries">{content()}</Pane>
          <Pane label="Context" side={{ from: 1200 }} width={{ min: 280, default: 340 }}>
            Context
          </Pane>
        </Pane.Split>
      ) : props.layout === "popover" ? (
        <Popover label="Entries" content={content()} foot={props.foot ? <Button>Done</Button> : undefined}>
          Open
        </Popover>
      ) : props.layout === "dialog" ? (
        <Dialog title="Entries" foot={null} wide open onOpenChange={() => {}}>
          {content()}
        </Dialog>
      ) : (
        <Pane label="Entries" scrollKey="virtual-scene">
          {props.layout === "section" ? (
            <Section title="Entries">{content()}</Section>
          ) : props.hideable ? (
            <>
              <div style={{ display: hidden() ? "none" : undefined }}>{content()}</div>
              <div data-details="" style={{ display: hidden() ? undefined : "none", height: `${details()}px` }} />
            </>
          ) : props.arriving ? (
            <>
              <div data-probe="" style={{ height: "10px" }} />
              <div>
                <Show when={arrived()}>{content()}</Show>
              </div>
            </>
          ) : (
            content()
          )}
        </Pane>
      )}
    </Workspace>
  );
};

export const VirtualFixture = (props: VirtualScene) => {
  const [shown, setShown] = createSignal(true);
  return (
    <LocaleProvider locale={props.locale ?? "en"}>
      <Show when={shown()}>
        <VirtualContent {...props} remove={() => setShown(false)} />
      </Show>
    </LocaleProvider>
  );
};
