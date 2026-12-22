import { createSignal, For } from "solid-js";
import { render } from "solid-js/web";
import {
  Bar,
  Button,
  createCollectionSelection,
  Dialog,
  Input,
  List,
  Pane,
  Row,
  SelectionBar,
  Table,
  TileButton,
  Tiles,
  Workspace,
} from "../src/v2";

const ids = Array.from({ length: document.body.hasAttribute("data-table") ? 400 : 48 }, (_, i) => "Item " + (i + 1));
render(() => {
  if (document.body.hasAttribute("data-tiles"))
    return (
      <Workspace touch>
        <Pane label="Shop">
          <Tiles
            variant="media"
            label="Products"
            items={[
              {
                icon: "coffee",
                image: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 4 3'/%3E",
                title: "Coffee",
                kind: "2 in order",
                onOpen: () => {},
              },
            ]}
          />
          <TileButton icon="check" label="All good" description="Go to the next checkpoint" onClick={() => {}} />
        </Pane>
      </Workspace>
    );
  const [dialog, setDialog] = createSignal("");
  const [filter, setFilter] = createSignal("");
  const table = document.body.hasAttribute("data-table");
  const selection = createCollectionSelection({ checklist: true, ids: () => ids });
  return (
    <>
      <Workspace
        touch={{ menu: { label: "Menu", onClick: () => setDialog("Menu") }, back: { label: "Back", onClick: selection.clear } }}
        primary={{ label: "Continue", onClick: () => setDialog("Continue") }}
      >
        <Pane head={<Bar start="Inventory" />}>
          {table ? (
            <Table
              rows={ids}
              label="Stock"
              rowKey={(id) => id}
              virtual={{ lines: 2 }}
              columns={[
                { title: "Item", rest: true, cell: (id) => ({ lines: [id, "Available"] }) },
                { title: "Owner", from: 840, width: { fixed: 160 }, cell: () => "Sam" },
                { title: "Status", width: { fixed: 120 }, cell: () => "Ready" },
              ]}
              phone={(id) => ({ lines: [id, "Ready"], mark: { icon: "package" } })}
              select={{
                mode: "row",
                selected: [...selection.selected()],
                onChange: selection.replace,
                all: "All items",
                row: (id) => id,
                unavailable: (id) => (id === "Item 2" ? "Locked" : undefined),
              }}
              open={() => ({ onOpen: () => setDialog("Wrong target") })}
              rowAction={(id) => ({ icon: "chevron-right", label: "Open " + id, onClick: () => setDialog(id) })}
            />
          ) : (
            <List>
              <For each={ids}>
                {(id) => (
                  <Row
                    lines={[id, "Available"]}
                    avatar={{ name: id }}
                    select={{
                      mode: "row",
                      selected: selection.selected().has(id),
                      onChange: (_, how) => selection.select(id, { shiftKey: how.range }),
                    }}
                    end={<Button icon="chevron-right" variant="ghost" label={"Open " + id} onClick={() => setDialog(id)} />}
                  />
                )}
              </For>
            </List>
          )}
          <SelectionBar
            count={selection.count()}
            actions={[
              { label: "Review", icon: "check", primary: true, onClick: () => setDialog("Review") },
              { label: "Move", icon: "folder", onClick: () => setDialog("Move") },
            ]}
            onClear={selection.clear}
          />
          <Dialog
            title={dialog()}
            open={!!dialog()}
            onOpenChange={(open) => !open && setDialog("")}
            foot={<Button onClick={() => setDialog("")}>Exit</Button>}
          >
            <Input label="Search" value={filter()} onInput={setFilter} />
          </Dialog>
        </Pane>
      </Workspace>
      <Workspace>
        <Pane>
          <Button>Normal</Button>
        </Pane>
      </Workspace>
    </>
  );
}, document.getElementById("root")!);
