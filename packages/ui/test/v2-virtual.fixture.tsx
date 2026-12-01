import { createSignal, onMount, Show } from "solid-js";
import { Pane, Row, Table, VirtualList, type VirtualPage, Workspace } from "../src/v2";

export type VirtualScene = {
  mode: "list" | "group" | "table" | "tree";
  initial: number;
  total: number;
  paging?: boolean;
  lines?: 1 | 2;
  grouped?: boolean;
  selectable?: boolean;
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
      selected: () => readonly string[];
      release: () => void;
      replace: (count: number) => void;
      remove: () => void;
    };
    __virtualHydrated: boolean;
    __virtualSSRFirst?: Element;
    __virtualSSRBox?: { top: number; height: number };
  }
}

export const VirtualFixture = (props: VirtualScene) => {
  const [rows, setRows] = createSignal(range(0, props.initial));
  const [shown, setShown] = createSignal(true);
  const [selected, setSelected] = createSignal<readonly string[]>([]);
  let release = () => {};
  const state = {
    calls: 0,
    aborted: 0,
    fail: false,
    invalid: false,
    emptyPage: false,
    renderedCells: 0,
    selected,
    release: () => release(),
    replace: (count: number) => setRows(range(0, count)),
    remove: () => setShown(false),
  };
  onMount(() => {
    window.__virtual = state;
  });
  const paging = props.paging
    ? {
        cursor: String(props.initial),
        onLoadMore: ({ cursor, signal }: { cursor: string; signal: AbortSignal }): Promise<VirtualPage<Entry>> => {
          state.calls++;
          return new Promise((resolve, reject) => {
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
              if (state.invalid) {
                state.invalid = false;
                resolve({ items: [], nextCursor: cursor });
                return;
              }
              const end = Math.min(Number(cursor) + 30, props.total);
              const items = state.emptyPage ? [] : range(Number(cursor), end);
              state.emptyPage = false;
              resolve({ items, nextCursor: end < props.total ? String(end) : null });
            };
          });
        },
      }
    : undefined;
  const [treeCount, setTreeCount] = createSignal(props.initial);
  return (
    <Workspace>
      <Pane label="Entries" scrollKey="virtual-scene">
        <Show when={shown()}>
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
                    return row.name;
                  },
                },
              ]}
              empty={{ icon: "list", text: "No entries" }}
              label="Entries"
              virtual={{ restoreKey: "entries" }}
              paging={props.mode === "table" ? paging : undefined}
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
                      children: () => undefined,
                      branch: () => false,
                      more: () => (treeCount() < props.total ? true : undefined),
                      loadMore: async (_parent, { signal }) => {
                        const page = await paging!.onLoadMore({ cursor: String(treeCount()), signal });
                        setRows((before) => [...before, ...page.items]);
                        setTreeCount((before) => before + page.items.length);
                      },
                    }
                  : undefined
              }
            />
          </Show>
        </Show>
      </Pane>
    </Workspace>
  );
};
