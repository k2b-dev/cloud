import { query } from "@k2b/stdlib/solid";
import { createMemo, createSignal, onMount, Show } from "solid-js";
import { Dialog, Pane, Row, Section, Table, VirtualList, Workspace } from "../src/v2";

export type VirtualScene = {
  mode: "list" | "group" | "table" | "tree";
  initial: number;
  total: number;
  paging?: boolean;
  lines?: 1 | 2;
  grouped?: boolean;
  selectable?: boolean;
  layout?: "section" | "dialog" | "document" | "split";
  cachedEmpty?: boolean;
  pastTree?: boolean;
  nonVirtual?: boolean;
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
      renderedCells: number;
      cursors: string[];
      cacheFrames: number[];
      cacheWork: number[];
      prune: (count: number) => void;
      resetQuery: () => Promise<void>;
      selected: () => readonly string[];
      release: () => void;
      replace: (count: number) => void;
      remove: () => void;
      update: (index: number, name: string) => void;
    };
    __virtualHydrated: boolean;
    __virtualSSRFirst?: Element;
    __virtualSSRBox?: { top: number; height: number };
  }
}

type Page = { items: readonly Entry[]; nextCursor: string | null };

const VirtualContent = (props: VirtualScene & { remove: () => void }) => {
  const [pruned, setPruned] = createSignal(0);
  const [source, setSource] = createSignal(0);
  const [override, setOverride] = createSignal<readonly Entry[]>();
  const [selected, setSelected] = createSignal<readonly string[]>([]);
  const [patches, setPatches] = createSignal<ReadonlyMap<number, string>>(new Map());
  const [fakeError, setFakeError] = createSignal<Error | null>(null);
  const children = range(1, props.pastTree ? 5001 : 1);
  const cursors: string[] = [];
  let release = () => {};
  const state = {
    calls: 0,
    aborted: 0,
    fail: false,
    invalid: false,
    emptyPage: false,
    renderedCells: 0,
    cursors,
    cacheFrames: [] as number[],
    cacheWork: [] as number[],
    prune: setPruned,
    resetQuery: async () => {
      await Promise.resolve();
      setOverride(undefined);
      setSource(500);
    },
    selected,
    release: () => release(),
    replace: (count: number) => setOverride(range(0, count)),
    update: (index: number, name: string) => setPatches((before) => new Map([...before, [index, name]])),
    remove: props.remove,
  };
  const initial = props.pastTree ? [entry(0), ...range(6000, 6200)] : range(0, props.initial);
  const q = query.createInfinite<number, Page, string>({
    source,
    initial: { source: 0, pages: [{ items: initial, nextCursor: props.paging ? String(props.initial) : null }] },
    getNextCursor: (page) => page.nextCursor,
    loadPage: async (start, { cursor, abortSignal: signal }) => {
      if (cursor === undefined) return { items: range(start, start + 50), nextCursor: String(start + 50) };
      state.calls++;
      state.cursors.push(cursor);
      if (props.cachedEmpty) {
        state.cacheFrames.push(Number(Reflect.get(window, "__virtualFrame")));
        return { items: [], nextCursor: String(Number(cursor) + 1) };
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
          resolve({ items, nextCursor: end < props.total ? String(end) : null });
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
  const paging = props.paging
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
          const started = performance.now();
          const pending = q.loadMore();
          if (props.cachedEmpty) void pending.then(() => state.cacheWork.push(performance.now() - started));
          return pending;
        },
      }
    : undefined;
  onMount(() => {
    window.__virtual = state;
  });
  const content = () => (
    <>
      <Show
        when={props.mode === "table" || props.mode === "tree"}
        fallback={
          <VirtualList
            items={rows()}
            rowKey={(row) => row.id}
            label="Entries"
            restoreKey="entries"
            lines={props.lines}
            marked={props.selectable}
            paging={paging}
            group={
              props.mode === "group"
                ? (row) => ({ key: String(Math.floor(row.index / 10)), label: `Group ${Math.floor(row.index / 10)}` })
                : undefined
            }
          >
            {(row) => (
              <Row
                lines={props.lines === 2 ? [row.name, "Second line"] : [row.name]}
                onOpen={() => {}}
                select={
                  props.selectable
                    ? {
                        selected: selected().includes(row.id),
                        onChange: (on) => setSelected((before) => [...before.filter((id) => id !== row.id), ...(on ? [row.id] : [])]),
                      }
                    : undefined
                }
              />
            )}
          </VirtualList>
        }
      >
        <Table
          rows={rows()}
          rowKey={(row) => row.id}
          columns={[
            {
              title: "Name",
              width: { fixed: 300 },
              cell: (row) => {
                state.renderedCells++;
                return props.lines === 2 ? { lines: [row.name, "Second line"] } : row.name;
              },
            },
          ]}
          empty={{ icon: "list", text: "No entries" }}
          label="Entries"
          virtual={props.nonVirtual ? undefined : { restoreKey: "entries", lines: props.lines }}
          paging={props.pastTree ? undefined : paging}
          group={
            props.grouped
              ? (row) => ({ key: String(Math.floor(row.index / 10)), head: () => `Group ${Math.floor(row.index / 10)}` })
              : undefined
          }
          open={() => ({ onOpen: () => {} })}
          select={
            props.selectable ? { selected: selected(), onChange: setSelected, all: "All entries", row: (row) => row.name } : undefined
          }
          phone={(row) => ({ lines: [row.name, "Second line"] })}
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
      ) : props.layout === "dialog" ? (
        <Dialog title="Entries" foot={null} wide open onOpenChange={() => {}}>
          {content()}
        </Dialog>
      ) : (
        <Pane label="Entries" scrollKey="virtual-scene">
          {props.layout === "section" ? <Section title="Entries">{content()}</Section> : content()}
        </Pane>
      )}
    </Workspace>
  );
};

export const VirtualFixture = (props: VirtualScene) => {
  const [shown, setShown] = createSignal(true);
  return (
    <Show when={shown()}>
      <VirtualContent {...props} remove={() => setShown(false)} />
    </Show>
  );
};
