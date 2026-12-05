import { createSignal, For, Show } from "solid-js";
import { render } from "solid-js/web";
import { Button, Field, Input, Menu, Pane, RecordHead, SegmentedControl, Select, Tabs, Text, Workspace } from "../src/v2";

// A delivery opened from a filtered list of 17 (RecordHead pager): "‹ 3 von 17 ›" before its deeds, "3 von 17" leads
// back to the list. A press on a link is taken in place here (no page loads): `__k2Pages` holds the addresses pressed,
// and a step to another delivery moves the place; `__k2Place` sets it. A field in the record takes its own arrows.
// With `__k2HeadScrolls` set before mounting, the head scrolls away (`Pane headScrolls`) over a long record, under a
// way back to the list. Its tabs, a choice of view by address (`SegmentedControl`) and a `Select` keep their own arrows.
// With `__k2TwoRecords` set, a second paged record stands beside it in a pane of its own (`#b-…`). With `__k2Nested`
// set, a paged position (`#p-…`) stands inside the delivery's pane; "inner-late" mounts the position after the
// delivery's pager and "outer-late" the delivery's pager after the position, when `__k2MountLate` is called.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2HeadScrolls?: boolean;
    __k2TwoRecords?: boolean;
    __k2Nested?: "inner-late" | "outer-late";
    __k2MountLate?: () => void;
    __k2Pages?: string[];
    __k2Place?: (index: number) => void;
  }
}

const total = 17;
const [index, setIndex] = createSignal(3);
const [other, setOther] = createSignal(8);
window.__k2Pages = [];
window.__k2Place = setIndex;
document.addEventListener(
  "click",
  (event) => {
    const link = (event.target as Element).closest("a[href]");
    if (!link) return;
    event.preventDefault();
    const href = link.getAttribute("href")!;
    window.__k2Pages!.push(href);
    const to = /^#el-(\d+)$/.exec(href);
    if (to) setIndex(Number(to[1]));
    const beside = /^#b-(\d+)$/.exec(href);
    if (beside) setOther(Number(beside[1]));
    const inner = /^#p-(\d+)$/.exec(href);
    if (inner) setPosition(Number(inner[1]));
  },
  true,
);

const scrolls = window.__k2HeadScrolls === true;
const two = window.__k2TwoRecords === true;
const nested = window.__k2Nested;
const [position, setPosition] = createSignal(5);
const [innerShown, setInnerShown] = createSignal(nested === "outer-late");
const [outerPaged, setOuterPaged] = createSignal(nested !== "outer-late");
window.__k2MountLate = () => {
  setInnerShown(true);
  setOuterPaged(true);
};
const root = document.getElementById("root");
if (!root) throw new Error("record-pager: #root is missing");
render(
  () => (
    <Workspace>
      <Pane
        detail
        headScrolls={scrolls}
        back={scrolls ? { label: "Einlieferungen", href: "#liste" } : undefined}
        label={`Einlieferung ${index()}`}
        head={
          <RecordHead
            mark={{ icon: "package", color: "#0e7490" }}
            name={`Einlieferung EL-2611-000${String(index()).padStart(2, "0")}`}
            meta="Erika Brandl · Kundin 10482"
            facts={[{ label: "Stand", value: "Teilweise im Verkauf" }]}
            pager={
              outerPaged()
                ? {
                    index: index(),
                    total,
                    list: { href: "#liste" },
                    prev: index() > 1 ? { href: `#el-${index() - 1}` } : undefined,
                    next: index() < total ? { href: `#el-${index() + 1}` } : undefined,
                  }
                : undefined
            }
            actions={
              <>
                <Button icon="printer">Laufzettel</Button>
                <Menu label="Weitere Aktionen" items={[{ label: "Stornieren", icon: "x" }]} />
              </>
            }
            tabs={
              <Tabs
                label="Bereiche"
                items={[
                  { label: "Übersicht", current: true, href: "#uebersicht" },
                  { label: "Artikel", count: 34, href: "#artikel" },
                ]}
              />
            }
          />
        }
      >
        <Field name="note" label="Notiz">
          <Input value="Kante prüfen" />
        </Field>
        <SegmentedControl
          label="Ansicht"
          value="liste"
          options={[
            { value: "liste", label: "Liste", href: "#ansicht-liste" },
            { value: "karten", label: "Karten", href: "#ansicht-karten" },
          ]}
        />
        <Field name="lager" label="Lager">
          <Select options={["Halle 1", "Halle 2", "Halle 3"]} value="Halle 2" />
        </Field>
        <Text>Zwei Listen sind fertig, eine ist offen.</Text>
        <Show when={nested && innerShown()}>
          <Pane
            label={`Position ${position()}`}
            head={
              <RecordHead
                name={`Position ${position()}`}
                pager={{
                  index: position(),
                  total: 12,
                  list: { href: "#positionen" },
                  prev: { href: `#p-${position() - 1}` },
                  next: { href: `#p-${position() + 1}` },
                }}
              />
            }
          >
            <Text>Eine Position der Einlieferung.</Text>
          </Pane>
        </Show>
        <For each={scrolls ? Array.from({ length: 60 }, (_, line) => line + 1) : []}>
          {(line) => <Text>Artikel {line}: aufgenommen, ausgezeichnet, im Verkauf.</Text>}
        </For>
      </Pane>
      <Show when={two}>
        <Pane
          label={`Einlieferung B ${other()}`}
          head={
            <RecordHead
              name={`Einlieferung B-${other()}`}
              pager={{
                index: other(),
                total,
                list: { href: "#liste-b" },
                prev: { href: `#b-${other() - 1}` },
                next: { href: `#b-${other() + 1}` },
              }}
            />
          }
        >
          <Text>Die zweite Einlieferung, daneben.</Text>
        </Pane>
      </Show>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
