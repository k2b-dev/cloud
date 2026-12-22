import { createSignal, onMount, Show } from "solid-js";
import { Bar, Pane, Section, Table, Text, Tiles, Workspace } from "../src/v2";

// A windowed table of 400 rows in a pane twice: beside a section and a note, as an admin page puts a list among its
// sections (#6124), and alone, as a list page fills its pane. The first flows with the pane; the second scrolls itself.
type Base = { id: string; name: string; size: string };
const bases: Base[] = Array.from({ length: 400 }, (_, index) => ({ id: `b${index}`, name: `Basis ${index}`, size: `${index} MB` }));
const columns = [
  { title: "Basis", cell: (row: Base) => row.name },
  { title: "Größe", align: "end" as const, cell: (row: Base) => row.size },
];

declare global {
  interface Window {
    __tableFlow: { tiles: (on: boolean) => void; head: (on: boolean) => void; attempts: () => number };
  }
}
export function Demo() {
  const [tileView, setTileView] = createSignal(false);
  const [folded, setFolded] = createSignal<ReadonlySet<string>>(new Set());
  const [rows, setRows] = createSignal(bases.slice(0, 12));
  const [loadingMore, setLoadingMore] = createSignal(false);
  const [error, setError] = createSignal<Error | null>(null);
  const [head, setHead] = createSignal(true);
  let attempts = 0;
  const paging = {
    hasMore: () => rows().length < bases.length,
    loadingMore,
    error,
    async loadMore() {
      if (loadingMore()) throw new Error("overlapping pages");
      const attempt = ++attempts;
      setLoadingMore(true);
      setError(null);
      await new Promise((resolve) => setTimeout(resolve, 35));
      if (attempt === 1) setError(new Error("offline"));
      else setRows(bases.slice(0, rows().length + 90));
      setLoadingMore(false);
    },
  };
  const group = (id: string) => {
    const key = String(Math.floor(Number(id.slice(1)) / 100));
    return {
      key,
      head: () => (key === "0" ? <a href="#person">Anna Berg</a> : `Gruppe ${key}`),
      count: "100",
      meta: "24 MB",
      collapsed: folded().has(key),
      onCollapsedChange: (closed: boolean) =>
        setFolded((before) => {
          const next = new Set(before);
          closed ? next.add(key) : next.delete(key);
          return next;
        }),
    };
  };
  onMount(() => {
    window.__tableFlow = { tiles: setTileView, head: setHead, attempts: () => attempts };
  });
  return (
    <Workspace>
      <Pane.Split>
        <Pane label="Neben Inhalt" width={{ min: 360, default: 640 }}>
          <Section title="Speicher">
            <Text>Alle Basen teilen sich den Speicher dieser Cloud.</Text>
          </Section>
          <Section title="Aufbewahrung">
            <Text>Rohwerte bleiben 30 Tage, Stundenwerte ein Jahr.</Text>
            <Text>Eine Basis kann kürzer aufbewahren, nie länger.</Text>
            <Text>Was älter ist, löscht die Cloud jede Nacht.</Text>
          </Section>
          <Section title="Gesperrt">
            <Text>Zwei Basen schreiben nicht, bis ihr Speicher wieder frei ist.</Text>
            <Text>Ihre Werte bleiben lesbar.</Text>
          </Section>
          <Show
            when={tileView()}
            fallback={
              <Table
                label="Basen neben Inhalt"
                rows={bases}
                rowKey={(row) => row.id}
                virtual={{}}
                columns={columns}
                group={(row) => group(row.id)}
                head={head()}
                paging={{ hasMore: () => false, loadingMore: () => false, error: () => null, loadMore: async () => {} }}
              />
            }
          >
            <Tiles
              label="Kacheln"
              variant="media"
              items={rows().map((row) => ({ key: row.id, title: row.name, icon: "photo", href: "#" + row.id }))}
              group={(tile) => group(tile.key!)}
              paging={paging}
            />
          </Show>
          <Bar
            start={
              <Text type="meta" muted>
                Nur Beträge, keine Werte.
              </Text>
            }
          />
        </Pane>
        <Pane label="Allein">
          <Table label="Basen allein" rows={bases} rowKey={(row) => row.id} virtual={{}} columns={columns} />
        </Pane>
      </Pane.Split>
    </Workspace>
  );
}
